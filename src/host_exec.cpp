#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include "dimension/host_exec.hpp"

#include <windows.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <condition_variable>
#include <cctype>
#include <cwctype>
#include <filesystem>
#include <mutex>
#include <set>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

namespace dimension {
namespace {
namespace fs = std::filesystem;
using O = Json::Object;

constexpr std::size_t kMaxStreamCaptureBytes = 4U * 1024U * 1024U;

struct HandleGuard {
    HANDLE h = nullptr;
    explicit HandleGuard(HANDLE v = nullptr) : h(v) {}
    ~HandleGuard() {
        if (h && h != INVALID_HANDLE_VALUE) CloseHandle(h);
    }
    HandleGuard(HandleGuard&& o) noexcept : h(o.h) { o.h = nullptr; }
    HandleGuard& operator=(HandleGuard&& o) noexcept {
        if (this != &o) {
            if (h && h != INVALID_HANDLE_VALUE) CloseHandle(h);
            h = o.h;
            o.h = nullptr;
        }
        return *this;
    }
    HandleGuard(const HandleGuard&) = delete;
    HandleGuard& operator=(const HandleGuard&) = delete;
};

std::string lower_ascii(std::string_view s) {
    std::string out(s);
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return out;
}

std::wstring utf8_to_wide(std::string_view s) {
    if (s.empty()) return {};
    const int needed = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
    if (needed <= 0) throw std::runtime_error("命令字符串 UTF-8 编码无效");
    std::wstring out(static_cast<std::size_t>(needed), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), out.data(), needed);
    return out;
}

std::string decode_output(std::string_view bytes, bool truncated) {
    if (bytes.empty()) return {};
    UINT page = CP_UTF8;
    DWORD flags = MB_ERR_INVALID_CHARS;
    auto wide_size = [&] {
        return MultiByteToWideChar(page, flags, bytes.data(), static_cast<int>(bytes.size()), nullptr, 0);
    };
    int count = wide_size();
    if (!count && truncated) {
        // A full capture buffer can end partway through a UTF-8 character.
        const auto original = bytes;
        for (int tail = 1; !count && tail <= 3 && bytes.size() > 1; ++tail) {
            bytes.remove_suffix(1);
            count = wide_size();
        }
        if (!count) bytes = original;
    }
    if (!count) {
        page = GetOEMCP();
        flags = 0;
        count = wide_size();
    }
    std::wstring wide(count, L'\0');
    MultiByteToWideChar(page, flags, bytes.data(), static_cast<int>(bytes.size()), wide.data(), count);
    const int size = WideCharToMultiByte(CP_UTF8, 0, wide.data(), count, nullptr, 0, nullptr, nullptr);
    std::string result(size, '\0');
    WideCharToMultiByte(CP_UTF8, 0, wide.data(), count, result.data(), size, nullptr, nullptr);
    std::erase_if(result, [](unsigned char c) { return c < 32 && c != '\r' && c != '\n' && c != '\t'; });
    if (truncated) result += "\n...[输出已截断至 4 MiB]";
    return result;
}

bool contains_word_or_prefix(std::string_view low, std::string_view token) {
    std::size_t pos = 0;
    while ((pos = low.find(token, pos)) != std::string_view::npos) {
        const bool left_ok = (pos == 0) ||
            !(std::isalnum(static_cast<unsigned char>(low[pos - 1])) || low[pos - 1] == '_' || low[pos - 1] == '-');
        const std::size_t end = pos + token.size();
        const bool right_ok = (end >= low.size()) ||
            !(std::isalnum(static_cast<unsigned char>(low[end])) || low[end] == '_' || low[end] == '-');
        if (left_ok && right_ok) return true;
        pos += token.size();
    }
    return false;
}

std::vector<wchar_t> build_filtered_environment() {
    // Inherit developer toolchain variables (PATH, VC, SDK, Rust/Cargo, Go, Python, Node, User dirs)
    // while stripping any secret API key variables.
    std::vector<wchar_t> block;
    LPWCH raw = GetEnvironmentStringsW();
    if (!raw) {
        block.push_back(L'\0');
        return block;
    }
    struct EnvFree {
        LPWCH p;
        ~EnvFree() { if (p) FreeEnvironmentStringsW(p); }
    } guard{raw};

    for (const wchar_t* cur = raw; *cur != L'\0';) {
        const std::wstring entry(cur);
        cur += entry.size() + 1;
        const auto eq = entry.find(L'=');
        if (eq == 0) continue; // Skip hidden drive current-dir pseudo vars
        if (eq == std::wstring::npos) continue;
        std::wstring key_low = entry.substr(0, eq);
        for (auto& ch : key_low) ch = static_cast<wchar_t>(std::towlower(ch));
        if (key_low.find(L"api_key") != std::wstring::npos ||
            key_low.find(L"apikey") != std::wstring::npos ||
            key_low.find(L"secret") != std::wstring::npos ||
            key_low.find(L"token") != std::wstring::npos ||
            key_low.starts_with(L"dimension_session")) {
            continue;
        }
        block.insert(block.end(), entry.begin(), entry.end());
        block.push_back(L'\0');
    }
    block.push_back(L'\0');
    return block;
}

std::wstring quote_powershell_encoded(std::string_view script) {
    // Wrap script with UTF-8 output encoding and pass via -EncodedCommand (UTF-16LE Base64)
    // so arbitrary quotes, newlines, and Unicode never suffer shell escaping bugs!
    std::string full = "$ProgressPreference = 'SilentlyContinue'; [Console]::InputEncoding = [Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8;\n"
        "$env:PSModulePath = (Join-Path $PSHOME 'Modules') + ';' + $env:PSModulePath\n";
    // Windows PowerShell's default-parameter block only sees the *names* of
    // bound cmdlet arguments. Use its actual parameter metadata so each call
    // can choose between console and GUI without parsing or rewriting source.
    // SW_HIDE alone can still cause Windows Terminal to open a window.
    const auto lower=lower_ascii(script);
    if (lower.find("start")!=lower.npos || lower.find("saps")!=lower.npos) {
        full += R"PS(& {
 $meta = [System.Management.Automation.CommandMetadata](Get-Command 'Microsoft.PowerShell.Management\Start-Process' -CommandType Cmdlet)
 $proxy = [System.Management.Automation.ProxyCommand]
 $body = $proxy::GetCmdletBindingAttribute($meta) + 'param(' + $proxy::GetParamBlock($meta) + ')' + @'
 process {
   if (-not $PSBoundParameters.ContainsKey('WindowStyle') -and -not $PSBoundParameters.ContainsKey('NoNewWindow') -and
       -not $PSBoundParameters.ContainsKey('Verb') -and
       $FilePath -match '(?:^|[\\/])(?:cmd|powershell|pwsh|node|python(?:3(?:\.\d+)?)?|py|npm|npx|pnpm|yarn|bun|git|cargo|go|cmake|dotnet|msbuild|ninja|tsc|pytest|pip|pip3|uv|deno|java|javac|gradle|mvn|rustc|gcc|g\+\+|clang|curl|rg|ffmpeg)(?:\.exe|\.cmd|\.bat)?$') {
     $PSBoundParameters['NoNewWindow']=$true
   }
   Microsoft.PowerShell.Management\Start-Process @PSBoundParameters
 }
'@
 Set-Item function:global:Start-Process ([ScriptBlock]::Create($body))
}
)PS";
    }
    const auto source = node_check_source(script);
    if (source.empty()) full.append(script);
    else {
        // Windows PowerShell 5 strips embedded double quotes from native argv.
        // Pass the literal here-string as one correctly quoted Win32 argument.
        full += "$source = @'\n";
        full.append(source);
        full += R"PS(
'@
$info = [Diagnostics.ProcessStartInfo]::new()
$info.FileName = (Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
$info.RedirectStandardOutput = $true
$info.RedirectStandardError = $true
$info.Arguments = '-e "' + (($source -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
$process = [Diagnostics.Process]::Start($info)
$outCopy = $process.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput())
$errCopy = $process.StandardError.BaseStream.CopyToAsync([Console]::OpenStandardError())
$process.WaitForExit()
$outCopy.GetAwaiter().GetResult() | Out-Null
$errCopy.GetAwaiter().GetResult() | Out-Null
exit $process.ExitCode
)PS";
    }
    const std::wstring utf16 = utf8_to_wide(full);
    const auto* bytes = reinterpret_cast<const unsigned char*>(utf16.data());
    const std::size_t len = utf16.size() * sizeof(wchar_t);

    static constexpr wchar_t kB64[] = L"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::wstring b64;
    b64.reserve(((len + 2) / 3) * 4);
    for (std::size_t i = 0; i < len; i += 3) {
        const unsigned int a = bytes[i];
        const unsigned int b = (i + 1 < len) ? bytes[i + 1] : 0U;
        const unsigned int c = (i + 2 < len) ? bytes[i + 2] : 0U;
        b64.push_back(kB64[a >> 2]);
        b64.push_back(kB64[((a & 3U) << 4) | (b >> 4)]);
        b64.push_back(i + 1 < len ? kB64[((b & 15U) << 2) | (c >> 6)] : L'=');
        b64.push_back(i + 2 < len ? kB64[c & 63U] : L'=');
    }
    return b64;
}

} // namespace

std::string_view node_check_source(std::string_view command) {
    const auto first = command.find('\n');
    if (first == command.npos || !command.starts_with('$')) return {};
    auto head = command.substr(0, first);
    if (head.ends_with('\r')) head.remove_suffix(1);
    const auto end_name = head.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_", 1);
    if (end_name == head.npos || end_name <= 1) return {};
    const auto name = head.substr(0, end_name);
    const auto assignment = head.substr(end_name);
    if (assignment != " = @'" && assignment != "=@'") return {};
    const auto end = command.find("\n'@", first);
    if (end == command.npos) return {};
    auto tail = command.substr(end + 3);
    if (tail.starts_with("\r\n")) tail.remove_prefix(2);
    else if (tail.starts_with('\n')) tail.remove_prefix(1);
    else return {};
    while (!tail.empty() && (tail.back() == '\r' || tail.back() == '\n')) tail.remove_suffix(1);
    if (tail.starts_with("node -e ")) tail.remove_prefix(8);
    else if (tail.starts_with("node --eval ")) tail.remove_prefix(12);
    else return {};
    if (tail != name || end <= first) return {};
    auto source = command.substr(first + 1, end-first-1);
    if (source.ends_with('\r')) source.remove_suffix(1);
    return source;
}

HostCommandRisk classify_host_command(std::string_view command,
                                      const fs::path& project_root,
                                      bool confined_to_project) {
    if (!confined_to_project || project_root.empty()) {
        return {true, "elevated_review", "当前命令未限制在绑定的项目目录内，需人工确认"};
    }
    const std::string low = lower_ascii(command);

    // 1. Destructive deletion / disk commands (use host_recycle_file for safe deletion instead)
    for (const char* danger : {
        "remove-item", "del ", "erase ", "rmdir", "rd /s", "rm -rf", "rm -r", "rm -fo",
        "format-volume", "clear-disk", "diskpart", "cipher /w", "sdelete"
    }) {
        if (low.find(danger) != std::string::npos) {
            return {true, "elevated_review", "包含文件/磁盘删除指令（建议改用进回收站的 host_recycle_file，或经人工确认后执行）"};
        }
    }

    // 2. Process termination, registry, services, startup, firewall, shutdown
    for (const char* sys_kw : {
        "stop-process", "taskkill", "reg add", "reg delete", "reg import", "regedit",
        "set-itemproperty", "remove-itemproperty", "new-itemproperty", "hklm:", "hkcu:",
        "sc.exe", "stop-service", "set-service", "new-service", "schtasks", "register-scheduledtask",
        "netsh", "bcdedit", "shutdown", "restart-computer", "stop-computer",
        "set-executionpolicy", "setx ", "[environment]::setenvironmentvariable"
    }) {
        if (low.find(sys_kw) != std::string::npos) {
            return {true, "elevated_review", "涉及系统进程、注册表、服务、计划任务或全局环境变量修改，需人工确认"};
        }
    }

    // 3. Explicit system directory references or parent-traversal escaping
    for (const char* sys_path : {
        "c:\\windows", "c:/windows", "system32", "appdata\\roaming\\microsoft\\windows\\start menu"
    }) {
        if (low.find(sys_path) != std::string::npos) {
            return {true, "elevated_review", "命令引用了系统敏感目录路径，需人工确认"};
        }
    }
    if (low.find("..\\..") != std::string::npos || low.find("../..") != std::string::npos) {
        return {true, "elevated_review", "命令包含多层上级目录跳转，需人工确认路径边界"};
    }
    if (contains_word_or_prefix(low, "winget") || contains_word_or_prefix(low, "choco") ||
        contains_word_or_prefix(low, "msiexec")) {
        return {true, "elevated_review", "涉及在宿主系统全局安装/卸载软件包，需人工确认"};
    }

    return {false, "safe_in_project", "项目目录内常规构建/脚本/查询命令，按策略免弹窗直跑"};
}

std::string host_background_guidance(std::string_view command, std::string_view shell) {
    const auto low = lower_ascii(command);
    const auto has = [&](std::string_view s) { return low.find(s) != low.npos; };
    const bool wmi = has("win32_process") && has("create") &&
        (has("invoke-cimmethod") || has("invoke-wmimethod") || has("wmic") || has("wmiclass"));
    const bool preview = has("http.server") || has("http-server") || has("npx serve") || has("live-server");
    const auto service_hint = "未启动临时网页服务。host_exec 返回时会清理子进程。静态网页请用 browser_preview 传 scope 和 HTML 相对路径，再用 browser_read、browser_click 检查。动态页面可用已有本地服务或运行项目构建、测试。";
    if (wmi && preview) return service_hint;
    if (wmi && (has("python") || has("node") || has("cmd") || has("powershell") || has("pwsh") ||
                has("npm") || has(".bat") || has(".cmd"))) {
        return "未通过 WMI 创建独立控制台。请在 host_exec 中直接运行命令，读取退出码和标准输出。";
    }
    auto text = std::string_view(low);
    const auto trim = [&] {
        const auto i = text.find_first_not_of(" \t\r\n");
        text.remove_prefix(i==text.npos ? text.size() : i);
    };
    trim();
    const auto after_switch = text.find("/c ");
    if ((text.starts_with("cmd ") || text.starts_with("cmd.exe ")) && after_switch != text.npos) {
        text.remove_prefix(after_switch + 3);
        trim();
        if (text.starts_with("\"start ")) text.remove_prefix(1);
    } else if (shell != "cmd") {
        // Source and output strings containing "start" aren't launches.
        if (preview && (text.starts_with("start-process ") || text.starts_with("start-job ") ||
                        text.starts_with("saps ") || text.starts_with("start "))) return service_hint;
        return {};
    }
    if (!text.starts_with("start ") && !text.starts_with("start\t")) return {};
    text.remove_prefix(6);
    // START accepts an optional quoted title and switches before the actual
    // executable. Never infer the executable from a document or URL argument.
    auto token = [&]() -> std::string_view {
        trim();
        if (text.empty()) return {};
        const bool quoted = text.front()=='"';
        if (quoted) text.remove_prefix(1);
        const auto end = text.find_first_of(quoted ? "\"" : " \t\r\n&|");
        const auto part = text.substr(0,end);
        text.remove_prefix(end==text.npos ? text.size() : end+(quoted?1:0));
        return part;
    };
    bool title=false;
    for (;;) {
        trim();
        if (text.empty()) return {};
        if (!title && text.front()=='"') { token(); title=true; continue; }
        auto exe=token();
        if (exe.empty() || exe=="/b") return {};
        if (exe.starts_with('/')) {
            if (exe=="/d" || exe=="/node" || exe=="/affinity" || exe=="/machine") token();
            continue;
        }
        const auto sep=exe.find_last_of("\\/");
        if (sep!=exe.npos) exe.remove_prefix(sep+1);
        for (auto suffix : {".exe",".bat",".cmd"}) if (exe.ends_with(suffix)) { exe.remove_suffix(4); break; }
        for (auto name : {"cmd","node","powershell","pwsh","python","python3","py","npm","npx","pnpm","yarn","bun",
                          "git","dotnet","cmake","cargo","go","msbuild","ninja","java","javac","rustc","gcc","clang","rg","deno","ffmpeg"}) {
            if (exe==name) return preview ? service_hint : "未打开独立 CMD 窗口。请去掉 start，直接在 host_exec 中运行控制台命令并等待退出。";
        }
        break;
    }
    return {};
}

bool requests_preserved_bytes(std::string_view task) {
    return task.find("每个字节") != task.npos || task.find("逐字节保留") != task.npos ||
        ((task.find("BOM") != task.npos || task.find("CRLF") != task.npos) &&
         (task.find("原样保留") != task.npos || task.find("保持原样") != task.npos));
}

#include "host_stream.inc"

static Json run_host_command(const HostExecRequest& request, std::stop_token stop, HostPipeFeed* live) {
    if (request.command.empty() || request.command.size() > 32768)
        throw std::runtime_error("host_exec 命令长度须在 1 到 32768 字节之间");
    if (request.cwd.empty() || !request.cwd.is_absolute() || !fs::is_directory(request.cwd))
        throw std::runtime_error("host_exec 工作目录必须是已存在的本机绝对目录");

    const int timeout_sec = std::clamp(request.timeout_seconds, 1, 600);
    // Readers and atomic renames remain available; in-place truncation of
    // the original file is denied even if the child terminates mid-command.
    std::vector<HandleGuard> protected_files;
    for (const auto& file : request.preserve_in_place) {
        protected_files.emplace_back(CreateFileW(file.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE,
            nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
        if (protected_files.back().h == INVALID_HANDLE_VALUE)
            throw std::runtime_error("无法保护原文件，请使用 edit_file 执行原子局部修改。");
    }
    wchar_t sys_dir[MAX_PATH]{};
    const UINT sys_len = GetSystemDirectoryW(sys_dir, MAX_PATH);
    if (sys_len == 0 || sys_len >= MAX_PATH)
        throw std::runtime_error("无法定位 Windows System32 目录");
    const fs::path system32(sys_dir);

    std::wstring app_path;
    std::wstring cmd_line;
    std::string stdin_payload;
    if (request.shell == "cmd") {
        app_path = (system32 / L"cmd.exe").wstring();
        cmd_line = L"\"" + app_path + L"\" /d /s /c \"" + utf8_to_wide(request.command) + L"\"";
    } else {
        app_path = (system32 / L"WindowsPowerShell\\v1.0\\powershell.exe").wstring();
        const auto encoded = quote_powershell_encoded(request.command);
        cmd_line = L"\"" + app_path + L"\" -NoLogo -NoProfile -NonInteractive -OutputFormat Text -ExecutionPolicy Bypass ";
        // UTF-16LE plus Base64 may expand a valid 32 KiB tool command beyond
        // CreateProcessW's 32767 WCHAR limit. Feed the same script as one unit;
        // -Command - would parse multiline source as separate interactive lines.
        if (cmd_line.size() + 16 + encoded.size() < 32767) {
            cmd_line += L"-EncodedCommand " + encoded;
        } else {
            stdin_payload.reserve(encoded.size());
            for (const auto ch : encoded) stdin_payload.push_back(static_cast<char>(ch));
            cmd_line += LR"PS(-Command ". ([ScriptBlock]::Create([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))))")PS";
        }
    }

    SECURITY_ATTRIBUTES sa{};
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = TRUE;

    HANDLE out_read_raw = nullptr, out_write_raw = nullptr;
    HANDLE err_read_raw = nullptr, err_write_raw = nullptr;
    HANDLE in_read_raw = nullptr, in_write_raw = nullptr;

    if (!CreatePipe(&out_read_raw, &out_write_raw, &sa, 0))
        throw std::runtime_error("无法创建标准输出管道");
    HandleGuard out_read(out_read_raw), out_write(out_write_raw);
    SetHandleInformation(out_read.h, HANDLE_FLAG_INHERIT, 0);

    if (!CreatePipe(&err_read_raw, &err_write_raw, &sa, 0))
        throw std::runtime_error("无法创建标准错误管道");
    HandleGuard err_read(err_read_raw), err_write(err_write_raw);
    SetHandleInformation(err_read.h, HANDLE_FLAG_INHERIT, 0);

    if (!CreatePipe(&in_read_raw, &in_write_raw, &sa, 0))
        throw std::runtime_error("无法创建标准输入管道");
    HandleGuard in_read(in_read_raw), in_write(in_write_raw);
    SetHandleInformation(in_write.h, HANDLE_FLAG_INHERIT, 0);
    // Ordinary commands must see immediate EOF. Long PowerShell commands
    // receive the full source and EOF before any user code gets control.
    const bool interactive=live&&live->interactive;
    if(interactive&&!stdin_payload.empty())
        throw std::runtime_error("交互式 PowerShell 命令过长，请使用项目中的脚本文件或关闭 interactive。");
    if (stdin_payload.empty()&&!interactive) in_write = HandleGuard{};

    HandleGuard job(CreateJobObjectW(nullptr, nullptr));
    if (!job.h) throw std::runtime_error("无法创建进程托管 JobObject");
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{};
    jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
    if (!SetInformationJobObject(job.h, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli)))
        throw std::runtime_error("无法配置 JobObject 进程树清理规则");

    SIZE_T attr_bytes = 0;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &attr_bytes);
    std::vector<unsigned char> attr_storage(attr_bytes);
    auto attrs = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attr_storage.data());
    if (!InitializeProcThreadAttributeList(attrs, 1, 0, &attr_bytes))
        throw std::runtime_error("无法初始化命令管道");
    struct AttributeGuard {
        LPPROC_THREAD_ATTRIBUTE_LIST list;
        ~AttributeGuard() { DeleteProcThreadAttributeList(list); }
    } attr_guard{attrs};
    HANDLE inherited[]{in_read.h, out_write.h, err_write.h};
    if (!UpdateProcThreadAttribute(attrs, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherited,
                                   sizeof(inherited), nullptr, nullptr))
        throw std::runtime_error("无法绑定命令管道");
    STARTUPINFOEXW startup{};
    startup.lpAttributeList = attrs;
    auto& si = startup.StartupInfo;
    si.cb = sizeof(startup);
    si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    si.hStdInput = in_read.h;
    si.hStdOutput = out_write.h;
    si.hStdError = err_write.h;

    std::vector<wchar_t> env_block = build_filtered_environment();
    std::vector<wchar_t> mutable_cmd(cmd_line.begin(), cmd_line.end());
    mutable_cmd.push_back(L'\0');
    std::wstring cwd_w = fs::absolute(request.cwd).lexically_normal().wstring();

    if (request.shell == "cmd") {
        if (cwd_w.starts_with(LR"(\\?\)")) cwd_w.erase(0, 4);
        if (cwd_w.size() < 3 || cwd_w[1] != L':' || cwd_w[2] != L'\\' || cwd_w.size() >= MAX_PATH)
            throw std::runtime_error("CMD 工作目录需要使用受支持的本地盘符路径");
    }
    PROCESS_INFORMATION pi{};
    const DWORD flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NEW_PROCESS_GROUP;
    if (!CreateProcessW(app_path.c_str(), mutable_cmd.data(), nullptr, nullptr, TRUE,
                        flags, env_block.data(), cwd_w.c_str(), &si, &pi)) {
        throw std::runtime_error("启动原生 Windows 子进程失败（错误码 " + std::to_string(GetLastError()) + "）");
    }
    HandleGuard proc_h(pi.hProcess), thread_h(pi.hThread);

    // Close parent's copies of child pipe handles before reading
    in_read = HandleGuard{};
    out_write = HandleGuard{};
    err_write = HandleGuard{};

    if (!AssignProcessToJobObject(job.h, proc_h.h)) {
        TerminateProcess(proc_h.h, 1);
        throw std::runtime_error("无法将子进程绑定至安全托管 JobObject");
    }
    if (stop.stop_requested()) throw std::runtime_error("命令已取消");
    if (ResumeThread(thread_h.h) == static_cast<DWORD>(-1))
        throw std::runtime_error("无法启动命令线程");

    std::string stdout_raw, stderr_raw;
    bool stdout_trunc = false, stderr_trunc = false;

    auto drain_pipe = [live](HANDLE pipe, std::string& dest, bool& trunc, bool is_err) {
        std::array<char, 4096> buf{};
        DWORD got = 0;
        while (ReadFile(pipe, buf.data(), static_cast<DWORD>(buf.size()), &got, nullptr) && got > 0) {
            if (live) live->append(is_err,{buf.data(),static_cast<std::size_t>(got)});
            if (dest.size() < kMaxStreamCaptureBytes) {
                const auto room = kMaxStreamCaptureBytes - dest.size();
                const auto take = std::min<std::size_t>(got, room);
                dest.append(buf.data(), take);
                if (take < got) trunc = true;
            } else {
                trunc = true;
            }
        }
    };

    bool input_failed = false;
    std::jthread writer, out_reader, err_reader;
    // Terminate the job before joining readers if thread creation fails.
    struct JobFailureGuard {
        HANDLE job;
        ~JobFailureGuard(){if(job)TerminateJobObject(job,1);}
    } failure{job.h};
    if (interactive) {
        writer=std::jthread([pipe=std::move(in_write),live,&input_failed](std::stop_token token) mutable {
            live->write_input(pipe.h,input_failed,token);
            pipe=HandleGuard{};
        });
    } else if (!stdin_payload.empty()) {
        writer = std::jthread([pipe = std::move(in_write), &stdin_payload, &input_failed]() mutable {
            std::size_t pos = 0;
            while (pos < stdin_payload.size()) {
                DWORD sent = 0;
                if (!WriteFile(pipe.h, stdin_payload.data() + pos,
                               static_cast<DWORD>(stdin_payload.size() - pos), &sent, nullptr) || !sent) {
                    input_failed = true;
                    break;
                }
                pos += sent;
            }
            pipe = HandleGuard{};
        });
    }
    out_reader=std::jthread(drain_pipe, out_read.h, std::ref(stdout_raw), std::ref(stdout_trunc),false);
    err_reader=std::jthread(drain_pipe, err_read.h, std::ref(stderr_raw), std::ref(stderr_trunc),true);

    const auto started = std::chrono::steady_clock::now();
    const auto deadline = started + std::chrono::seconds(timeout_sec);
    bool timed_out = false;
    bool cancelled = false;

    while (true) {
        const DWORD wait_rc = WaitForSingleObject(proc_h.h, 50);
        if (wait_rc == WAIT_OBJECT_0) break;
        if (stop.stop_requested()) {
            cancelled = true;
            TerminateJobObject(job.h, 130);
            break;
        }
        if (std::chrono::steady_clock::now() >= deadline) {
            timed_out = true;
            TerminateJobObject(job.h, 124);
            break;
        }
    }

    // The command owns its children even if the shell exits ahead of them.
    TerminateJobObject(job.h, cancelled ? 130 : timed_out ? 124 : 0);
    WaitForSingleObject(proc_h.h, INFINITE);
    failure.job=nullptr;
    if (live) {
        std::lock_guard guard(live->mutex);
        live->shutdown=true;
        live->ready.notify_all();
    }
    if (writer.joinable()) writer.join();
    if(live) {
        std::lock_guard guard(live->mutex);
        if(!live->input.empty())input_failed=true;
    }
    if (out_reader.joinable()) out_reader.join();
    if (err_reader.joinable()) err_reader.join();

    DWORD exit_code = 1;
    GetExitCodeProcess(proc_h.h, &exit_code);
    const auto elapsed_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - started).count();

    return O{
        {"ok", !cancelled && !timed_out && !input_failed && exit_code == 0},
        {"inputFailed", input_failed},
        {"exitCode", static_cast<double>(exit_code)},
        {"timedOut", timed_out},
        {"cancelled", cancelled},
        {"durationMs", static_cast<double>(elapsed_ms)},
        {"stdout", decode_output(stdout_raw, stdout_trunc)},
        {"stderr", decode_output(stderr_raw, stderr_trunc)},
        {"stdoutTruncated", stdout_trunc},
        {"stderrTruncated", stderr_trunc}
    };
}

Json execute_host_command(const HostExecRequest& request, std::stop_token stop) {
    return run_host_command(request,stop,nullptr);
}

struct HostCommandSession::Impl {
    HostPipeFeed state;
    // Declared last so destruction requests stop and joins before state dies.
    std::jthread worker;
    Impl(HostExecRequest request,bool interactive) {
        state.interactive=interactive;
        worker=std::jthread([this,req=std::move(request)](std::stop_token stop) {
            Json result;
            try {
                result=run_host_command(req,stop,&state);
            } catch(const std::exception& ex) {
                result=O{{"ok",false},{"error",ex.what()},{"cancelled",stop.stop_requested()}};
            } catch (...) {
                result=O{{"ok",false},{"error","Windows 命令会话异常"}};
            }
            std::lock_guard guard(state.mutex);
            state.final=std::move(result);
            state.closed=true;
            state.ready.notify_all();
        });
    }
};

HostCommandSession::HostCommandSession(HostExecRequest request,bool interactive)
    :impl_(std::make_unique<Impl>(std::move(request),interactive)){}
HostCommandSession::~HostCommandSession()=default;
void HostCommandSession::request_stop() noexcept {
    impl_->worker.request_stop();
    impl_->state.ready.notify_all();
}
bool HostCommandSession::finished() const {
    auto& s=impl_->state;
    std::lock_guard guard(s.mutex);
    return s.closed;
}
Json HostCommandSession::final_log() const {
    auto& s=impl_->state;
    std::lock_guard guard(s.mutex);
    return s.final;
}
Json HostCommandSession::next(std::string_view chars,bool eof,int wait_ms,std::stop_token stop) {
    auto& s=impl_->state;
    std::unique_lock lock(s.mutex);
    if(stop.stop_requested())request_stop();
    if(!chars.empty()||eof) {
        if(s.closed||s.shutdown||s.close_input||!s.interactive||stop.stop_requested())
            throw std::runtime_error("当前会话不可输入。用空 chars 查询状态，需交互时在启动时传 interactive=true。");
        if(chars.size()>HostPipeFeed::input_limit-s.input.size())
            throw std::runtime_error("待发送输入超过 64 KiB。请分段输入并等候程序读取。");
        s.input.append(chars);
        s.close_input=eof;
        s.ready.notify_all();
    }
    const auto deadline=std::chrono::steady_clock::now()+std::chrono::milliseconds(std::clamp(wait_ms,0,30000));
    // EOF is usually followed by process exit. Wait up to the requested
    // deadline for the final receipt instead of returning on the last echo.
    s.ready.wait_until(lock,stop,deadline,[&]{return s.closed||(!eof&&(!s.out.empty()||!s.err.empty()));});
    // Capture the exit that usually immediately follows the last output.
    if(!s.closed&&(!s.out.empty()||!s.err.empty()))
        s.ready.wait_until(lock,stop,std::min(deadline,std::chrono::steady_clock::now()+std::chrono::milliseconds(40)),
                           [&]{return s.closed;});
    if(stop.stop_requested())request_stop();
    const bool flush=s.omitted||s.closed;
    O page{{"running",!s.closed},{"stdinOpen",s.interactive&&!s.close_input&&!s.closed&&!s.shutdown},
           {"stdout",HostPipeFeed::consume(s.out,flush)},{"stderr",HostPipeFeed::consume(s.err,flush)},
           {"outputOmitted",s.omitted}};
    s.omitted=false;
    if(s.closed)for(const auto& [k,v]:s.final.as_object())
        if(k!="stdout"&&k!="stderr")page[k]=v;
    return page;
}

} // namespace dimension
