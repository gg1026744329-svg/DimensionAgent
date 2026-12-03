#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#endif

#include "dimension/isolated_bot_pool.hpp"
#include "dimension/network_proxy.hpp"

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <deque>
#include <memory>
#include <mutex>
#include <set>
#include <sstream>
#include <stdexcept>
#include <thread>

namespace dimension {
namespace {

using O = Json::Object;
using A = Json::Array;

std::int64_t now_epoch_ms() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
               std::chrono::system_clock::now().time_since_epoch())
        .count();
}

std::string trim_s(std::string_view s) {
    std::size_t b = 0;
    std::size_t e = s.size();
    while (b < e && static_cast<unsigned char>(s[b]) <= 0x20U) ++b;
    while (e > b && static_cast<unsigned char>(s[e - 1U]) <= 0x20U) --e;
    return std::string(s.substr(b, e - b));
}

std::string lower_ascii(std::string_view s) {
    std::string out(s);
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return out;
}

std::string jstr(const Json& j, std::string_view key, std::string def = {}) {
    if (!j.is_object()) return def;
    const auto* p = j.find(key);
    return (p && p->is_string()) ? p->as_string() : def;
}

bool jbool(const Json& j, std::string_view key, bool def = false) {
    if (!j.is_object()) return def;
    const auto* p = j.find(key);
    return (p && p->is_bool()) ? p->as_bool() : def;
}

double jnum(const Json& j, std::string_view key, double def = 0.0) {
    if (!j.is_object()) return def;
    const auto* p = j.find(key);
    return (p && p->is_number()) ? p->as_number() : def;
}

bool parse_proxy_parts(std::string_view url, std::string& scheme, std::string& host, int& port) {
    scheme.clear();
    host.clear();
    port = 0;
    const std::string norm = normalize_proxy_url(url);
    const auto sep = norm.find("://");
    if (sep == std::string::npos) return false;
    scheme = lower_ascii(norm.substr(0, sep));
    std::string auth = norm.substr(sep + 3U);
    if (const auto slash = auth.find('/'); slash != std::string::npos) auth.resize(slash);
    if (const auto at = auth.rfind('@'); at != std::string::npos) auth = auth.substr(at + 1U);
    if (auth.empty()) return false;
    std::size_t colon = std::string::npos;
    if (auth.front() == '[') {
        const auto rb = auth.find(']');
        if (rb == std::string::npos || rb + 1U >= auth.size() || auth[rb + 1U] != ':') return false;
        host = auth.substr(1U, rb - 1U);
        colon = rb + 1U;
    } else {
        colon = auth.rfind(':');
        if (colon == std::string::npos) return false;
        host = auth.substr(0, colon);
    }
    const std::string ps = auth.substr(colon + 1U);
    if (ps.empty() || ps.size() > 5U) return false;
    for (unsigned char c : ps) {
        if (c < '0' || c > '9') return false;
    }
    port = std::stoi(ps);
    return !host.empty() && port >= 1 && port <= 65535;
}

bool parse_ipv4(std::string_view host, std::uint32_t& out_ip) {
    out_ip = 0;
    std::uint32_t acc = 0;
    int parts = 0;
    std::size_t pos = 0;
    while (pos < host.size()) {
        if (parts >= 4) return false;
        const auto dot = host.find('.', pos);
        const auto seg = host.substr(pos, dot == std::string_view::npos ? std::string_view::npos : dot - pos);
        if (seg.empty() || seg.size() > 3U) return false;
        int val = 0;
        for (unsigned char c : seg) {
            if (c < '0' || c > '9') return false;
            val = val * 10 + (c - '0');
        }
        if (val < 0 || val > 255) return false;
        acc = (acc << 8U) | static_cast<std::uint32_t>(val);
        ++parts;
        if (dot == std::string_view::npos) break;
        pos = dot + 1U;
    }
    if (parts != 4) return false;
    out_ip = acc;
    return true;
}

bool is_private_ipv4(std::uint32_t ip) {
    const std::uint32_t a = (ip >> 24U) & 0xFFU;
    const std::uint32_t b = (ip >> 16U) & 0xFFU;
    const std::uint32_t c = (ip >> 8U) & 0xFFU;
    if (a == 0U || a == 10U || a == 127U) return true;
    if (a == 100U && b >= 64U && b <= 127U) return true;         // CGNAT 100.64.0.0/10
    if (a == 169U && b == 254U) return true;                     // Link-local / Cloud metadata 169.254.0.0/16
    if (a == 172U && b >= 16U && b <= 31U) return true;          // RFC1918 172.16.0.0/12
    if (a == 192U && b == 168U) return true;                     // RFC1918 192.168.0.0/16
    if (a == 192U && b == 0U && (c == 0U || c == 2U)) return true;
    if (a == 198U && (b == 18U || b == 19U)) return true;        // Benchmarking 198.18.0.0/15
    if (a == 198U && b == 51U && c == 100U) return true;
    if (a == 203U && b == 0U && c == 113U) return true;
    if (a >= 224U) return true;                                  // Multicast & reserved
    return false;
}

#ifdef _WIN32
std::wstring utf8_to_wide(std::string_view s) {
    if (s.empty()) return {};
    const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
    if (n <= 0) return {};
    std::wstring w(static_cast<std::size_t>(n), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), w.data(), n);
    return w;
}

std::wstring quote_win_arg(const std::wstring& arg) {
    if (!arg.empty() && arg.find_first_of(L" \t\n\v\"") == std::wstring::npos) return arg;
    std::wstring out = L"\"";
    for (std::size_t i = 0;; ++i) {
        std::size_t bs = 0;
        while (i < arg.size() && arg[i] == L'\\') { ++i; ++bs; }
        if (i == arg.size()) {
            out.append(bs * 2, L'\\');
            break;
        } else if (arg[i] == L'"') {
            out.append(bs * 2 + 1, L'\\');
            out.push_back(L'"');
        } else {
            out.append(bs, L'\\');
            out.push_back(arg[i]);
        }
    }
    out.push_back(L'"');
    return out;
}

std::filesystem::path resolve_wsl_exe(const std::filesystem::path& configured) {
    std::error_code ec;
    if (!configured.empty() && std::filesystem::is_regular_file(configured, ec)) return configured;
    wchar_t buf[4096]{};
    const DWORD len = SearchPathW(nullptr, L"wsl.exe", nullptr, 4096, buf, nullptr);
    if (len > 0 && len < 4096) {
        std::filesystem::path p(std::wstring_view(buf, len));
        if (std::filesystem::is_regular_file(p, ec)) return p;
    }
    const std::filesystem::path sys32 = L"C:\\Windows\\System32\\wsl.exe";
    if (std::filesystem::is_regular_file(sys32, ec)) return sys32;
    return {};
}

void ensure_wsa() {
    static const bool ok = []() {
        WSADATA wsa{};
        return WSAStartup(MAKEWORD(2, 2), &wsa) == 0;
    }();
    (void)ok;
}

SOCKET connect_tcp_with_timeout(const std::string& host, int port, int timeout_ms, std::string& err_out) {
    ensure_wsa();
    err_out.clear();
    addrinfo hints{};
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_protocol = IPPROTO_TCP;
    addrinfo* res = nullptr;
    const std::string port_s = std::to_string(port);
    if (getaddrinfo(host.c_str(), port_s.c_str(), &hints, &res) != 0 || !res) {
        err_out = "无法解析代理主机：" + host;
        return INVALID_SOCKET;
    }
    SOCKET connected = INVALID_SOCKET;
    int last_wsa_err = 0;
    for (addrinfo* rp = res; rp; rp = rp->ai_next) {
        SOCKET s = socket(rp->ai_family, rp->ai_socktype, rp->ai_protocol);
        if (s == INVALID_SOCKET) continue;
        u_long nb = 1;
        ioctlsocket(s, FIONBIO, &nb);
        const int rc = connect(s, rp->ai_addr, static_cast<int>(rp->ai_addrlen));
        if (rc == 0) {
            nb = 0;
            ioctlsocket(s, FIONBIO, &nb);
            BOOL nodelay = TRUE;
            setsockopt(s, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&nodelay), sizeof(nodelay));
            connected = s;
            break;
        }
        const int werr = WSAGetLastError();
        if (werr == WSAEWOULDBLOCK || werr == WSAEINPROGRESS) {
            fd_set wfds{}, efds{};
            FD_ZERO(&wfds);
            FD_ZERO(&efds);
            FD_SET(s, &wfds);
            FD_SET(s, &efds);
            timeval tv{};
            tv.tv_sec = timeout_ms / 1000;
            tv.tv_usec = (timeout_ms % 1000) * 1000;
            const int sel = select(0, nullptr, &wfds, &efds, &tv);
            if (sel > 0 && FD_ISSET(s, &wfds)) {
                int so_err = 0;
                int so_len = sizeof(so_err);
                if (getsockopt(s, SOL_SOCKET, SO_ERROR, reinterpret_cast<char*>(&so_err), &so_len) == 0 && so_err == 0) {
                    nb = 0;
                    ioctlsocket(s, FIONBIO, &nb);
                    BOOL nodelay = TRUE;
                    setsockopt(s, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&nodelay), sizeof(nodelay));
                    connected = s;
                    break;
                }
                last_wsa_err = so_err;
            } else if (sel == 0) {
                last_wsa_err = WSAETIMEDOUT;
            } else {
                last_wsa_err = WSAGetLastError();
            }
        } else {
            last_wsa_err = werr;
        }
        closesocket(s);
    }
    freeaddrinfo(res);
    if (connected == INVALID_SOCKET) {
        if (last_wsa_err == WSAETIMEDOUT) {
            err_out = "连接固定代理超时（" + host + ":" + std::to_string(port) + "）";
        } else if (last_wsa_err == WSAECONNREFUSED) {
            err_out = "固定代理端口拒绝连接（" + host + ":" + std::to_string(port) + "），请确认代理软件已启动";
        } else {
            err_out = "固定代理不可达（" + host + ":" + std::to_string(port) + "，错误码 " + std::to_string(last_wsa_err) + "）";
        }
    }
    return connected;
}
#endif

// Per-Bot isolated Unix-socket multiplexed proxy bridge (one dedicated WSL listener + host relay per Bot).
class BotUnixProxyBridge {
public:
    explicit BotUnixProxyBridge(std::string bot_id) : bot_id_(std::move(bot_id)) {}
    ~BotUnixProxyBridge() { stop(); }

    bool is_running() const {
        std::lock_guard lk(mu_);
#ifdef _WIN32
        return active_ && proc_h_ && WaitForSingleObject(proc_h_, 0) == WAIT_TIMEOUT;
#else
        return false;
#endif
    }

    std::string active_socket_path() const {
        std::lock_guard lk(mu_);
        return active_ ? socket_path_ : std::string{};
    }

    std::string active_key() const {
        std::lock_guard lk(mu_);
        return active_ ? active_key_ : std::string{};
    }

    bool ensure_started(const std::filesystem::path& wsl_cfg,
                        const std::string& distro,
                        const std::string& bot_key,
                        const IsolatedBotProfile& profile,
                        std::string& err_out) {
        err_out.clear();
#ifndef _WIN32
        (void)wsl_cfg; (void)distro; (void)bot_key; (void)profile;
        err_out = "当前平台不支持 WSL 隔离代理通道";
        return false;
#else
        std::string scheme, host;
        int port = 0;
        if (!parse_proxy_parts(profile.proxy_url, scheme, host, port)) {
            err_out = "固定代理地址格式无效：" + profile.proxy_url;
            return false;
        }
        const auto wsl_exe = resolve_wsl_exe(wsl_cfg);
        if (wsl_exe.empty() || distro.empty()) {
            err_out = "WSL 沙盒发行版未就绪，无法建立隔离代理通道";
            return false;
        }

        const std::string sock_path = "/run/dimension-bot-proxies/" + bot_key + ".sock";
        const int uid = profile.linux_uid();
        const int gid = profile.linux_gid();
        const std::string desired_key = distro + "|" + sock_path + "|" + std::to_string(uid) + "|" +
                                        scheme + "|" + host + "|" + std::to_string(port);
        {
            std::lock_guard lk(mu_);
            profile_ = profile;
            if (active_ && active_key_ == desired_key && proc_h_ && WaitForSingleObject(proc_h_, 0) == WAIT_TIMEOUT) {
                return true;
            }
        }

        stop();

        std::lock_guard start_lk(start_mu_);
        {
            std::lock_guard lk(mu_);
            profile_ = profile;
            if (active_ && active_key_ == desired_key && proc_h_ && WaitForSingleObject(proc_h_, 0) == WAIT_TIMEOUT) {
                return true;
            }
        }

        ensure_wsa();
        if (!start_process(wsl_exe, distro, sock_path, uid, gid, scheme, host, port, desired_key, err_out)) {
            stop();
            return false;
        }
        return true;
#endif
    }

    void update_profile_live(const IsolatedBotProfile& profile) {
        std::lock_guard lk(mu_);
        profile_ = profile;
    }

    void stop() {
#ifdef _WIN32
        HANDLE proc = nullptr;
        HANDLE job = nullptr;
        std::jthread reader;
        std::jthread err_drainer;
        std::map<std::uint32_t, std::shared_ptr<Conn>> conns_copy;
        {
            std::lock_guard lk(mu_);
            active_ = false;
            ready_ = false;
            active_key_.clear();
            {
                std::lock_guard wlk(write_mu_);
                if (in_write_) { CloseHandle(in_write_); in_write_ = nullptr; }
            }
            proc = proc_h_;
            job = job_h_;
            reader = std::move(stdout_reader_);
            err_drainer = std::move(stderr_drainer_);
        }
        {
            std::lock_guard clk(conns_mu_);
            conns_copy.swap(conns_);
        }
        for (auto& [_, c] : conns_copy) c->close_socket();
        for (auto& [_, c] : conns_copy) {
            if (c->reader.joinable()) c->reader.join();
        }
        if (job) TerminateJobObject(job, 0);
        else if (proc) TerminateProcess(proc, 0);
        if (proc) WaitForSingleObject(proc, 500);
        if (reader.joinable()) {
            CancelSynchronousIo(static_cast<HANDLE>(reader.native_handle()));
            reader.join();
        }
        if (err_drainer.joinable()) {
            CancelSynchronousIo(static_cast<HANDLE>(err_drainer.native_handle()));
            err_drainer.join();
        }
        std::lock_guard lk(mu_);
        if (out_read_) { CloseHandle(out_read_); out_read_ = nullptr; }
        if (err_read_) { CloseHandle(err_read_); err_read_ = nullptr; }
        if (proc_h_) { CloseHandle(proc_h_); proc_h_ = nullptr; }
        if (job_h_) { CloseHandle(job_h_); job_h_ = nullptr; }
#endif
    }

private:
#ifdef _WIN32
    struct Conn {
        std::mutex sock_mu;
        SOCKET sock = INVALID_SOCKET;
        bool inspected = false;
        bool blocked = false;
        bool is_socks5 = false;
        int socks5_stage = 0; // 0 = greeting, 1 = connect request, 2 = established
        std::string pending;
        std::thread reader;

        void close_socket() {
            std::lock_guard lk(sock_mu);
            if (sock != INVALID_SOCKET) {
                shutdown(sock, SD_BOTH);
                closesocket(sock);
                sock = INVALID_SOCKET;
            }
        }
    };

    static void encode_be32(unsigned char* p, std::uint32_t v) {
        p[0] = static_cast<unsigned char>((v >> 24) & 0xFFU);
        p[1] = static_cast<unsigned char>((v >> 16) & 0xFFU);
        p[2] = static_cast<unsigned char>((v >> 8) & 0xFFU);
        p[3] = static_cast<unsigned char>(v & 0xFFU);
    }

    static std::uint32_t decode_be32(const unsigned char* p) {
        return (static_cast<std::uint32_t>(p[0]) << 24) |
               (static_cast<std::uint32_t>(p[1]) << 16) |
               (static_cast<std::uint32_t>(p[2]) << 8) |
               static_cast<std::uint32_t>(p[3]);
    }

    bool send_frame(std::uint8_t type, std::uint32_t conn_id, const char* data, std::uint32_t len) {
        unsigned char hdr[9];
        hdr[0] = type;
        encode_be32(hdr + 1, conn_id);
        encode_be32(hdr + 5, len);
        std::lock_guard lk(write_mu_);
        if (!in_write_) return false;
        auto write_all = [&](const char* buf, std::size_t rem) -> bool {
            while (rem > 0) {
                DWORD written = 0;
                const DWORD chunk = static_cast<DWORD>(std::min<std::size_t>(rem, 65536U));
                if (!WriteFile(in_write_, buf, chunk, &written, nullptr) || written == 0) return false;
                buf += written;
                rem -= written;
            }
            return true;
        };
        if (!write_all(reinterpret_cast<const char*>(hdr), sizeof(hdr))) return false;
        if (len > 0 && data && !write_all(data, len)) return false;
        return true;
    }

    bool start_process(const std::filesystem::path& wsl_exe,
                       const std::string& distro,
                       const std::string& sock_path,
                       int uid,
                       int gid,
                       const std::string& scheme,
                       const std::string& host,
                       int port,
                       const std::string& desired_key,
                       std::string& err_out) {
        static constexpr const char* kUnixBridgeNode =
            "const net=require('net'),fs=require('fs'),path=require('path');"
            "const sp=process.argv[1],uid=Number(process.argv[2]),gid=Number(process.argv[3]);"
            "const dir=path.dirname(sp);"
            "fs.mkdirSync(dir,{recursive:true,mode:0o750});"
            "try{fs.chownSync(dir,0,gid);}catch{}"
            "try{fs.chmodSync(dir,0o750);}catch{}"
            "try{fs.unlinkSync(sp);}catch{}"
            "const conns=new Map();let nextId=1;"
            "function send(t,id,buf){const h=Buffer.allocUnsafe(9);h[0]=t;h.writeUInt32BE(id>>>0,1);const l=buf?buf.length:0;h.writeUInt32BE(l>>>0,5);process.stdout.write(h);if(l)process.stdout.write(buf);}"
            "let ib=Buffer.alloc(0);"
            "process.stdin.on('data',(c)=>{ib=Buffer.concat([ib,c]);while(ib.length>=9){const t=ib[0],id=ib.readUInt32BE(1),l=ib.readUInt32BE(5);if(ib.length<9+l)break;const p=l?ib.subarray(9,9+l):null;ib=ib.subarray(9+l);const s=conns.get(id);if(!s)continue;if(t===2&&p){try{s.write(p);}catch{}}else if(t===3){try{s.end();}catch{}}else if(t===4){conns.delete(id);try{s.destroy();}catch{}}}});"
            "process.stdin.on('end',()=>{try{fs.unlinkSync(sp);}catch{}process.exit(0);});"
            "const srv=net.createServer((s)=>{const id=nextId++;conns.set(id,s);send(1,id,null);"
            "s.on('data',(d)=>{for(let o=0;o<d.length;o+=32768)send(2,id,d.subarray(o,o+32768));});"
            "s.on('end',()=>send(3,id,null));"
            "s.on('error',()=>{});"
            "s.on('close',()=>{if(conns.delete(id))send(4,id,null);});});"
            "srv.listen(sp,()=>{try{fs.chownSync(sp,uid,gid);}catch{}try{fs.chmodSync(sp,0o600);}catch{}process.stdout.write(Buffer.from('DBPX'));send(0,1,null);});";

        std::wstring cmd = quote_win_arg(wsl_exe.wstring())
            + L" -d " + quote_win_arg(utf8_to_wide(distro))
            + L" -u root --exec /usr/bin/node -e " + quote_win_arg(utf8_to_wide(kUnixBridgeNode))
            + L" " + quote_win_arg(utf8_to_wide(sock_path))
            + L" " + std::to_wstring(uid)
            + L" " + std::to_wstring(gid);

        SECURITY_ATTRIBUTES sa{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
        HANDLE out_r = nullptr, out_w = nullptr, err_r = nullptr, err_w = nullptr, in_r = nullptr, in_w = nullptr;
        if (!CreatePipe(&out_r, &out_w, &sa, 0)) { err_out = "创建代理通道管道失败"; return false; }
        if (!CreatePipe(&err_r, &err_w, &sa, 0)) { CloseHandle(out_r); CloseHandle(out_w); err_out = "创建代理错误管道失败"; return false; }
        if (!CreatePipe(&in_r, &in_w, &sa, 0)) {
            CloseHandle(out_r); CloseHandle(out_w); CloseHandle(err_r); CloseHandle(err_w);
            err_out = "创建代理输入管道失败";
            return false;
        }
        SetHandleInformation(out_r, HANDLE_FLAG_INHERIT, 0);
        SetHandleInformation(err_r, HANDLE_FLAG_INHERIT, 0);
        SetHandleInformation(in_w, HANDLE_FLAG_INHERIT, 0);

        HANDLE job = CreateJobObjectW(nullptr, nullptr);
        if (job) {
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{};
            jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            SetInformationJobObject(job, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli));
        }

        STARTUPINFOW si{};
        si.cb = sizeof(si);
        si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
        si.wShowWindow = SW_HIDE;
        si.hStdInput = in_r;
        si.hStdOutput = out_w;
        si.hStdError = err_w;

        std::vector<wchar_t> mutable_cmd(cmd.begin(), cmd.end());
        mutable_cmd.push_back(L'\0');
        PROCESS_INFORMATION pi{};
        const BOOL ok = CreateProcessW(nullptr, mutable_cmd.data(), nullptr, nullptr, TRUE,
                                       CREATE_NO_WINDOW | CREATE_SUSPENDED | CREATE_NEW_PROCESS_GROUP,
                                       nullptr, nullptr, &si, &pi);
        CloseHandle(in_r);
        CloseHandle(out_w);
        CloseHandle(err_w);
        if (!ok) {
            CloseHandle(in_w); CloseHandle(out_r); CloseHandle(err_r);
            if (job) CloseHandle(job);
            err_out = "无法启动 WSL 隔离代理监听进程";
            return false;
        }

        if (job) AssignProcessToJobObject(job, pi.hProcess);
        ResumeThread(pi.hThread);
        CloseHandle(pi.hThread);

        {
            std::lock_guard lk(mu_);
            job_h_ = job;
            proc_h_ = pi.hProcess;
            out_read_ = out_r;
            err_read_ = err_r;
            {
                std::lock_guard wlk(write_mu_);
                in_write_ = in_w;
            }
            socket_path_ = sock_path;
            target_scheme_ = scheme;
            target_host_ = host;
            target_port_ = port;
            active_key_ = desired_key;
            ready_ = false;
            active_ = true;
            stderr_drainer_ = std::jthread([err_r]() {
                char buf[1024];
                DWORD n = 0;
                while (ReadFile(err_r, buf, sizeof(buf), &n, nullptr) && n > 0) {}
            });
            stdout_reader_ = std::jthread([this, out_r]() { reader_loop(out_r); });
        }

        std::unique_lock lk(ready_mu_);
        const bool got = ready_cv_.wait_for(lk, std::chrono::seconds(8), [&]() {
            std::lock_guard slk(mu_);
            return !active_ || ready_;
        });
        std::lock_guard slk(mu_);
        if (!got || !active_ || !ready_) {
            err_out = "WSL 隔离代理 Unix Socket 监听就绪超时";
            return false;
        }
        return true;
    }

    void reader_loop(HANDLE out_r) {
        auto read_exact = [&](unsigned char* dst, std::size_t need) -> bool {
            std::size_t got = 0;
            while (got < need) {
                DWORD n = 0;
                if (!ReadFile(out_r, dst + got, static_cast<DWORD>(need - got), &n, nullptr) || n == 0) return false;
                got += n;
            }
            return true;
        };
        static constexpr unsigned char kMagic[4] = {'D', 'B', 'P', 'X'};
        std::size_t matched = 0;
        unsigned char b = 0;
        while (matched < 4U) {
            DWORD n = 0;
            if (!ReadFile(out_r, &b, 1, &n, nullptr) || n == 0) {
                { std::lock_guard lk(mu_); active_ = false; }
                ready_cv_.notify_all();
                return;
            }
            if (b == kMagic[matched]) ++matched;
            else matched = (b == kMagic[0]) ? 1U : 0U;
        }
        unsigned char hdr[9];
        std::vector<char> payload;
        while (read_exact(hdr, sizeof(hdr))) {
            const std::uint8_t type = hdr[0];
            const std::uint32_t conn_id = decode_be32(hdr + 1);
            const std::uint32_t len = decode_be32(hdr + 5);
            if (len > 4U * 1024U * 1024U) break;
            payload.resize(len);
            if (len > 0 && !read_exact(reinterpret_cast<unsigned char*>(payload.data()), len)) break;
            if (type == 0) {
                { std::lock_guard lk(mu_); ready_ = true; }
                ready_cv_.notify_all();
            } else if (type == 1) {
                handle_open(conn_id);
            } else if (type == 2) {
                handle_data(conn_id, payload.data(), len);
            } else if (type == 3) {
                handle_eof(conn_id);
            } else if (type == 4) {
                handle_close(conn_id);
            }
        }
        { std::lock_guard lk(mu_); active_ = false; }
        ready_cv_.notify_all();
    }

    void handle_open(std::uint32_t conn_id) {
        std::string scheme;
        {
            std::lock_guard lk(mu_);
            scheme = target_scheme_;
        }
        auto conn = std::make_shared<Conn>();
        conn->is_socks5 = (scheme == "socks5" || scheme == "socks5h");
        std::lock_guard clk(conns_mu_);
        conns_[conn_id] = std::move(conn);
    }

    bool connect_upstream_locked(std::uint32_t conn_id, const std::shared_ptr<Conn>& conn) {
        if (conn->sock != INVALID_SOCKET) return true;
        std::string host;
        int port = 0;
        {
            std::lock_guard lk(mu_);
            host = target_host_;
            port = target_port_;
        }
        std::string err;
        SOCKET s = connect_tcp_with_timeout(host, port, 4000, err);
        if (s == INVALID_SOCKET) {
            IsolatedBotPoolManager::instance().record_audit_event(bot_id_, host, port, "proxy_error", err);
            return false;
        }
        conn->sock = s;
        conn->reader = std::thread([this, conn_id, conn]() {
            char buf[32768];
            while (true) {
                SOCKET cur_s = INVALID_SOCKET;
                {
                    std::lock_guard slk(conn->sock_mu);
                    cur_s = conn->sock;
                }
                if (cur_s == INVALID_SOCKET) break;
                const int n = recv(cur_s, buf, sizeof(buf), 0);
                if (n > 0) {
                    IsolatedBotPoolManager::instance().add_audit_bytes(bot_id_, static_cast<std::uint64_t>(n), 0);
                    if (!send_frame(2, conn_id, buf, static_cast<std::uint32_t>(n))) break;
                } else if (n == 0) {
                    (void)send_frame(3, conn_id, nullptr, 0);
                    break;
                } else {
                    (void)send_frame(4, conn_id, nullptr, 0);
                    break;
                }
            }
            conn->close_socket();
        });
        return true;
    }

    bool send_raw_locked(std::uint32_t conn_id, const std::shared_ptr<Conn>& conn, const char* data, std::size_t len) {
        if (conn->sock == INVALID_SOCKET) return false;
        std::size_t off = 0;
        while (off < len) {
            const int sent = send(conn->sock, data + off, static_cast<int>(len - off), 0);
            if (sent <= 0) {
                closesocket(conn->sock);
                conn->sock = INVALID_SOCKET;
                (void)send_frame(4, conn_id, nullptr, 0);
                return false;
            }
            off += static_cast<std::size_t>(sent);
        }
        IsolatedBotPoolManager::instance().add_audit_bytes(bot_id_, 0, static_cast<std::uint64_t>(len));
        return true;
    }

    void reject_http_and_close(std::uint32_t conn_id, const std::shared_ptr<Conn>& conn, std::string_view reason) {
        conn->blocked = true;
        const std::string body = "Blocked by DimensionAgent Isolated Bot Pool (" + std::string(reason) + ")\r\n";
        const std::string resp =
            "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: " +
            std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body;
        (void)send_frame(2, conn_id, resp.data(), static_cast<std::uint32_t>(resp.size()));
        (void)send_frame(4, conn_id, nullptr, 0);
    }

    void reject_socks5_and_close(std::uint32_t conn_id, const std::shared_ptr<Conn>& conn) {
        conn->blocked = true;
        static constexpr char kDeny[10] = {0x05, 0x02, 0x00, 0x01, 0, 0, 0, 0, 0, 0};
        (void)send_frame(2, conn_id, kDeny, sizeof(kDeny));
        (void)send_frame(4, conn_id, nullptr, 0);
    }

    void handle_data(std::uint32_t conn_id, const char* data, std::uint32_t len) {
        std::shared_ptr<Conn> conn;
        {
            std::lock_guard clk(conns_mu_);
            if (auto it = conns_.find(conn_id); it != conns_.end()) conn = it->second;
        }
        if (!conn) return;
        IsolatedBotProfile prof;
        {
            std::lock_guard lk(mu_);
            prof = profile_;
        }

        std::lock_guard slk(conn->sock_mu);
        if (conn->blocked) return;

        if (!conn->inspected) {
            if (conn->is_socks5) {
                if (conn->socks5_stage == 0) {
                    // Relay SOCKS5 greeting to upstream pinned proxy first, then inspect CONNECT request.
                    if (!connect_upstream_locked(conn_id, conn)) {
                        reject_socks5_and_close(conn_id, conn);
                        return;
                    }
                    conn->socks5_stage = 1;
                    (void)send_raw_locked(conn_id, conn, data, len);
                    return;
                }
                if (conn->socks5_stage == 1) {
                    conn->pending.append(data, len);
                    const auto target = parse_socks5_connect_target(conn->pending);
                    if (!target.parsed) {
                        if (conn->pending.size() < 300U) return;
                        // Non-CONNECT or unrecognized SOCKS5 sub-command: fail closed if allowlist/private block active.
                        IsolatedBotPoolManager::instance().record_audit_event(
                            bot_id_, "(socks5)", 0, "invalid_host", "无法解析 SOCKS5 目标地址，已阻断");
                        reject_socks5_and_close(conn_id, conn);
                        return;
                    }
                    const auto dec = evaluate_egress_target(prof, target.host, target.port);
                    IsolatedBotPoolManager::instance().record_audit_event(
                        bot_id_, dec.normalized_host.empty() ? target.host : dec.normalized_host,
                        target.port, dec.reason, dec.allowed ? "固定代理放行 (SOCKS5)" : "策略拦截 (SOCKS5)");
                    if (!dec.allowed) {
                        reject_socks5_and_close(conn_id, conn);
                        return;
                    }
                    conn->inspected = true;
                    conn->socks5_stage = 2;
                    std::string to_send = std::move(conn->pending);
                    conn->pending.clear();
                    (void)send_raw_locked(conn_id, conn, to_send.data(), to_send.size());
                    return;
                }
            } else {
                // HTTP/HTTPS proxy inspection: buffer first request line (up to 16 KiB).
                conn->pending.append(data, len);
                const auto crlf = conn->pending.find("\r\n");
                if (crlf == std::string::npos) {
                    if (conn->pending.size() > 16384U) {
                        IsolatedBotPoolManager::instance().record_audit_event(
                            bot_id_, "(oversized)", 0, "invalid_host", "HTTP 代理请求头超限");
                        reject_http_and_close(conn_id, conn, "invalid_host");
                    }
                    return;
                }
                const auto target = parse_http_proxy_target(conn->pending);
                if (!target.parsed) {
                    IsolatedBotPoolManager::instance().record_audit_event(
                        bot_id_, "(invalid)", 0, "invalid_host", "HTTP 代理目标格式无效");
                    reject_http_and_close(conn_id, conn, "invalid_host");
                    return;
                }
                const auto dec = evaluate_egress_target(prof, target.host, target.port);
                IsolatedBotPoolManager::instance().record_audit_event(
                    bot_id_, dec.normalized_host.empty() ? target.host : dec.normalized_host,
                    target.port, dec.reason, dec.allowed ? ("固定代理放行 (" + target.method + ")") : "策略拦截");
                if (!dec.allowed) {
                    reject_http_and_close(conn_id, conn, dec.reason);
                    return;
                }
                if (!connect_upstream_locked(conn_id, conn)) {
                    reject_http_and_close(conn_id, conn, "proxy_unreachable");
                    return;
                }
                conn->inspected = true;
                std::string to_send = std::move(conn->pending);
                conn->pending.clear();
                (void)send_raw_locked(conn_id, conn, to_send.data(), to_send.size());
                return;
            }
        }

        (void)send_raw_locked(conn_id, conn, data, len);
    }

    void handle_eof(std::uint32_t conn_id) {
        std::shared_ptr<Conn> conn;
        {
            std::lock_guard clk(conns_mu_);
            if (auto it = conns_.find(conn_id); it != conns_.end()) conn = it->second;
        }
        if (!conn) return;
        std::lock_guard slk(conn->sock_mu);
        if (conn->sock != INVALID_SOCKET) shutdown(conn->sock, SD_SEND);
    }

    void handle_close(std::uint32_t conn_id) {
        std::shared_ptr<Conn> conn;
        {
            std::lock_guard clk(conns_mu_);
            if (auto it = conns_.find(conn_id); it != conns_.end()) {
                conn = std::move(it->second);
                conns_.erase(it);
            }
        }
        if (conn) {
            conn->close_socket();
            if (conn->reader.joinable()) conn->reader.detach();
        }
    }
#endif

    std::string bot_id_;
    mutable std::mutex start_mu_;
    mutable std::mutex mu_;
    mutable std::mutex write_mu_;
    mutable std::mutex ready_mu_;
    std::condition_variable ready_cv_;
    bool active_ = false;
    bool ready_ = false;
    std::string active_key_;
    std::string socket_path_;
    std::string target_scheme_;
    std::string target_host_;
    int target_port_ = 0;
    IsolatedBotProfile profile_;
#ifdef _WIN32
    HANDLE job_h_ = nullptr;
    HANDLE proc_h_ = nullptr;
    HANDLE in_write_ = nullptr;
    HANDLE out_read_ = nullptr;
    HANDLE err_read_ = nullptr;
    std::jthread stdout_reader_;
    std::jthread stderr_drainer_;
    std::mutex conns_mu_;
    std::map<std::uint32_t, std::shared_ptr<Conn>> conns_;
#endif
};

struct BotAuditBucket {
    std::deque<EgressAuditEvent> events;
    std::uint64_t allowed_count = 0;
    std::uint64_t blocked_count = 0;
    std::uint64_t error_count = 0;
    std::uint64_t bytes_in = 0;
    std::uint64_t bytes_out = 0;
    std::string last_error;
    std::int64_t last_probe_ms = 0;
    bool has_probe = false;
    ProxyProbeResult last_probe;
};

std::atomic<bool> g_pool_state_alive{false};

struct PoolRuntimeState {
    mutable std::mutex mu;
    std::filesystem::path wsl_executable;
    std::string sandbox_distribution;
    std::filesystem::path linux_scripts_dir;
    IsolatedBotPoolConfig config;
    std::map<std::string, std::shared_ptr<BotUnixProxyBridge>> bridges;
    mutable std::mutex audit_mu;
    std::map<std::string, BotAuditBucket> audits;

    PoolRuntimeState() { g_pool_state_alive.store(true, std::memory_order_release); }
    ~PoolRuntimeState() {
        g_pool_state_alive.store(false, std::memory_order_release);
        std::map<std::string, std::shared_ptr<BotUnixProxyBridge>> all;
        {
            std::lock_guard lk(mu);
            all.swap(bridges);
        }
        for (auto& [_, b] : all) {
            if (b) b->stop();
        }
    }
};

PoolRuntimeState& pool_state() {
    static PoolRuntimeState st;
    return st;
}

} // namespace

// ---------- Pure helpers ----------

std::string isolated_bot_storage_key(std::string_view bot_id) {
    // Stable FNV-1a 128-bit style double-hash into "bot-<32 lowercase hex>" matching managed workspace key grammar.
    std::uint64_t h1 = 14695981039346656037ULL;
    std::uint64_t h2 = 1099511628211ULL ^ 0x9e3779b97f4a7c15ULL;
    for (unsigned char c : bot_id) {
        h1 ^= c;
        h1 *= 1099511628211ULL;
        h2 ^= static_cast<std::uint64_t>(c) + 0x517cc1b727220a95ULL + (h2 << 6U) + (h2 >> 2U);
    }
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out = "bot-";
    out.reserve(36);
    for (int shift = 60; shift >= 0; shift -= 4) out.push_back(kHex[(h1 >> shift) & 0xFU]);
    for (int shift = 60; shift >= 0; shift -= 4) out.push_back(kHex[(h2 >> shift) & 0xFU]);
    return out;
}

std::string normalize_domain_pattern(std::string_view raw) {
    std::string s = lower_ascii(trim_s(raw));
    if (const auto sep = s.find("://"); sep != std::string::npos) s.erase(0, sep + 3U);
    if (const auto slash = s.find('/'); slash != std::string::npos) s.resize(slash);
    if (const auto colon = s.find(':'); colon != std::string::npos) s.resize(colon);
    if (s.starts_with("*.")) s.erase(0, 2);
    while (!s.empty() && s.front() == '.') s.erase(0, 1);
    while (!s.empty() && s.back() == '.') s.pop_back();
    return s;
}

bool is_safe_egress_hostname(std::string_view host) {
    if (host.empty() || host.size() > 253U) return false;
    std::string_view h = host;
    if (h.size() >= 2U && h.front() == '[' && h.back() == ']') {
        h = h.substr(1U, h.size() - 2U);
        if (h.empty()) return false;
        for (unsigned char c : h) {
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F') || c == ':' || c == '.')) {
                return false;
            }
        }
        return true;
    }
    if (h.front() == '.' || h.back() == '.') return false;
    bool prev_dot = false;
    for (unsigned char c : h) {
        if (c == 0 || c <= 0x20U || c >= 0x7FU) return false;
        const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                        (c >= '0' && c <= '9') || c == '-' || c == '.';
        if (!ok) return false;
        if (c == '.') {
            if (prev_dot) return false;
            prev_dot = true;
        } else {
            prev_dot = false;
        }
    }
    return true;
}

bool is_private_or_loopback_host(std::string_view raw_host) {
    std::string h = lower_ascii(trim_s(raw_host));
    if (h.size() >= 2U && h.front() == '[' && h.back() == ']') h = h.substr(1U, h.size() - 2U);
    while (!h.empty() && h.back() == '.') h.pop_back();
    if (h.empty()) return true;

    if (h == "localhost" || h.ends_with(".localhost") || h.ends_with(".local") ||
        h.ends_with(".lan") || h.ends_with(".internal") || h.ends_with(".home") ||
        h.ends_with(".arpa") || h == "metadata.google.internal" || h == "host.docker.internal") {
        return true;
    }

    std::uint32_t ipv4 = 0;
    if (parse_ipv4(h, ipv4)) {
        return is_private_ipv4(ipv4);
    }

    // IPv6 loopback / unspecified / ULA (fc00::/7) / link-local (fe80::/10) / IPv4-mapped loopback or private
    if (h.find(':') != std::string::npos) {
        if (h == "::" || h == "::1" || h == "0:0:0:0:0:0:0:1" || h == "0:0:0:0:0:0:0:0") return true;
        if (h.starts_with("fc") || h.starts_with("fd") || h.starts_with("fe8") ||
            h.starts_with("fe9") || h.starts_with("fea") || h.starts_with("feb") || h.starts_with("ff")) {
            return true;
        }
        if (h.starts_with("::ffff:")) {
            const std::string mapped = h.substr(7U);
            std::uint32_t mapped_v4 = 0;
            if (parse_ipv4(mapped, mapped_v4)) return is_private_ipv4(mapped_v4);
            return true;
        }
    }
    return false;
}

bool matches_domain_allowlist(std::string_view raw_host, const std::vector<std::string>& allowed_domains) {
    std::string host = lower_ascii(trim_s(raw_host));
    while (!host.empty() && host.back() == '.') host.pop_back();
    if (host.empty()) return false;
    for (const auto& entry : allowed_domains) {
        const std::string pat = normalize_domain_pattern(entry);
        if (pat.empty()) continue;
        if (host == pat) return true;
        if (host.size() > pat.size() + 1U &&
            host.ends_with(pat) &&
            host[host.size() - pat.size() - 1U] == '.') {
            return true;
        }
    }
    return false;
}

ProxyRequestTarget parse_http_proxy_target(std::string_view first_packet) {
    ProxyRequestTarget out;
    const auto crlf = first_packet.find("\r\n");
    const std::string_view line = (crlf == std::string_view::npos) ? first_packet : first_packet.substr(0, crlf);
    const auto sp1 = line.find(' ');
    if (sp1 == std::string_view::npos || sp1 == 0) return out;
    const auto sp2 = line.find(' ', sp1 + 1U);
    if (sp2 == std::string_view::npos || sp2 <= sp1 + 1U) return out;

    const std::string_view method = line.substr(0, sp1);
    const std::string_view target = line.substr(sp1 + 1U, sp2 - sp1 - 1U);
    const std::string_view version = line.substr(sp2 + 1U);
    if (!version.starts_with("HTTP/")) return out;
    if (target.find('\0') != std::string_view::npos) return out;

    out.method = std::string(method);
    if (method == "CONNECT") {
        std::string authority(target);
        std::size_t colon = std::string::npos;
        if (!authority.empty() && authority.front() == '[') {
            const auto rb = authority.find(']');
            if (rb == std::string::npos || rb + 1U >= authority.size() || authority[rb + 1U] != ':') return out;
            out.host = authority.substr(1U, rb - 1U);
            colon = rb + 1U;
        } else {
            colon = authority.rfind(':');
            if (colon == std::string::npos) return out;
            out.host = authority.substr(0, colon);
        }
        const std::string ps = authority.substr(colon + 1U);
        if (ps.empty() || ps.size() > 5U) return out;
        for (unsigned char c : ps) if (c < '0' || c > '9') return out;
        out.port = std::stoi(ps);
        out.parsed = !out.host.empty() && out.port >= 1 && out.port <= 65535;
        return out;
    }

    // Plain HTTP proxy request: GET http://host[:port]/path HTTP/1.1
    const auto scheme_sep = target.find("://");
    if (scheme_sep == std::string_view::npos) return out;
    const std::string scheme = lower_ascii(target.substr(0, scheme_sep));
    if (scheme != "http" && scheme != "https") return out;
    std::string rest(target.substr(scheme_sep + 3U));
    if (const auto slash = rest.find('/'); slash != std::string::npos) rest.resize(slash);
    if (const auto at = rest.rfind('@'); at != std::string::npos) rest = rest.substr(at + 1U);
    if (rest.empty()) return out;

    int default_port = (scheme == "https") ? 443 : 80;
    if (rest.front() == '[') {
        const auto rb = rest.find(']');
        if (rb == std::string::npos) return out;
        out.host = rest.substr(1U, rb - 1U);
        if (rb + 1U < rest.size() && rest[rb + 1U] == ':') {
            const std::string ps = rest.substr(rb + 2U);
            if (ps.empty() || ps.size() > 5U) return out;
            for (unsigned char c : ps) if (c < '0' || c > '9') return out;
            out.port = std::stoi(ps);
        } else {
            out.port = default_port;
        }
    } else if (const auto colon = rest.rfind(':'); colon != std::string::npos) {
        out.host = rest.substr(0, colon);
        const std::string ps = rest.substr(colon + 1U);
        if (ps.empty() || ps.size() > 5U) return out;
        for (unsigned char c : ps) if (c < '0' || c > '9') return out;
        out.port = std::stoi(ps);
    } else {
        out.host = rest;
        out.port = default_port;
    }
    out.parsed = !out.host.empty() && out.port >= 1 && out.port <= 65535;
    return out;
}

ProxyRequestTarget parse_socks5_connect_target(std::string_view packet) {
    ProxyRequestTarget out;
    out.is_socks5 = true;
    out.method = "SOCKS5_CONNECT";
    if (packet.size() < 7U) return out;
    const auto* b = reinterpret_cast<const unsigned char*>(packet.data());
    if (b[0] != 0x05 || b[1] != 0x01 || b[2] != 0x00) return out;
    const unsigned char atyp = b[3];
    if (atyp == 0x01) {
        if (packet.size() < 10U) return out;
        out.host = std::to_string(b[4]) + "." + std::to_string(b[5]) + "." +
                   std::to_string(b[6]) + "." + std::to_string(b[7]);
        out.port = (static_cast<int>(b[8]) << 8) | static_cast<int>(b[9]);
        out.parsed = out.port >= 1 && out.port <= 65535;
        return out;
    }
    if (atyp == 0x03) {
        const std::size_t dlen = b[4];
        if (dlen == 0 || packet.size() < 5U + dlen + 2U) return out;
        std::string_view dom(packet.data() + 5U, dlen);
        if (dom.find('\0') != std::string_view::npos) return out;
        out.host = std::string(dom);
        out.port = (static_cast<int>(b[5U + dlen]) << 8) | static_cast<int>(b[6U + dlen]);
        out.parsed = out.port >= 1 && out.port <= 65535;
        return out;
    }
    if (atyp == 0x04) {
        if (packet.size() < 22U) return out;
        std::ostringstream oss;
        oss << std::hex;
        for (int i = 0; i < 8; ++i) {
            if (i > 0) oss << ':';
            const unsigned int word = (static_cast<unsigned int>(b[4 + i * 2]) << 8U) | b[5 + i * 2];
            oss << word;
        }
        out.host = oss.str();
        out.port = (static_cast<int>(b[20]) << 8) | static_cast<int>(b[21]);
        out.parsed = out.port >= 1 && out.port <= 65535;
        return out;
    }
    return out;
}

EgressDecision evaluate_egress_target(const IsolatedBotProfile& profile, std::string_view host, int port) {
    EgressDecision dec;
    if (profile.egress_mode == "offline") {
        dec.allowed = false;
        dec.reason = "offline";
        return dec;
    }
    std::string h = lower_ascii(trim_s(host));
    while (!h.empty() && h.back() == '.') h.pop_back();
    dec.normalized_host = h;
    if (!is_safe_egress_hostname(h) || port < 1 || port > 65535) {
        dec.allowed = false;
        dec.reason = "invalid_host";
        return dec;
    }
    if (profile.block_private_net && is_private_or_loopback_host(h)) {
        dec.allowed = false;
        dec.reason = "blocked_private";
        return dec;
    }
    if (profile.egress_mode == "allowlist_proxy" && !matches_domain_allowlist(h, profile.allowed_domains)) {
        dec.allowed = false;
        dec.reason = "blocked_domain";
        return dec;
    }
    dec.allowed = true;
    dec.reason = "allowed";
    return dec;
}

// ---------- Profile & Pool Config ----------

Json IsolatedBotProfile::to_json() const {
    A doms;
    for (const auto& d : allowed_domains) doms.push_back(d);
    return O{
        {"botId", bot_id},
        {"enabled", enabled},
        {"egressMode", egress_mode},
        {"proxyUrl", proxy_url},
        {"failClosed", fail_closed},
        {"blockPrivateNet", block_private_net},
        {"allowedDomains", std::move(doms)},
        {"cliSandboxOnly", cli_sandbox_only},
        {"workspaceIsolation", workspace_isolation},
        {"forbidSharedSoftwareInstall", forbid_shared_software_install},
        {"forbidSharedAppBridge", forbid_shared_app_bridge},
        {"ephemeralDesktop", ephemeral_desktop},
        {"uidSlot", uid_slot},
        {"linuxUid", linux_uid()},
        {"linuxGid", linux_gid()},
        {"notes", notes},
        {"updatedAtMs", static_cast<double>(updated_at_ms)}
    };
}

IsolatedBotProfile IsolatedBotProfile::from_json(const std::string& id, const Json& j) {
    IsolatedBotProfile p;
    p.bot_id = id;
    if (!j.is_object()) return p;
    p.enabled = jbool(j, "enabled", true);
    const std::string em = lower_ascii(trim_s(jstr(j, "egressMode", "pinned_proxy")));
    if (em == "offline" || em == "allowlist_proxy" || em == "pinned_proxy") {
        p.egress_mode = em;
    }
    p.proxy_url = normalize_proxy_url(jstr(j, "proxyUrl"));
    p.fail_closed = jbool(j, "failClosed", true);
    p.block_private_net = jbool(j, "blockPrivateNet", true);
    if (const auto* ad = j.find("allowedDomains"); ad && ad->is_array()) {
        std::set<std::string> seen;
        for (const auto& item : ad->as_array()) {
            if (!item.is_string()) continue;
            const std::string norm = normalize_domain_pattern(item.as_string());
            if (!norm.empty() && is_safe_egress_hostname(norm) && seen.insert(norm).second) {
                p.allowed_domains.push_back(norm);
            }
        }
    }
    p.cli_sandbox_only = jbool(j, "cliSandboxOnly", true);
    p.workspace_isolation = jbool(j, "workspaceIsolation", true);
    p.forbid_shared_software_install = jbool(j, "forbidSharedSoftwareInstall", true);
    p.forbid_shared_app_bridge = jbool(j, "forbidSharedAppBridge", true);
    p.ephemeral_desktop = jbool(j, "ephemeralDesktop", false);
    const int slot = static_cast<int>(jnum(j, "uidSlot", 0));
    if (slot >= 1 && slot <= 64) p.uid_slot = slot;
    p.notes = trim_s(jstr(j, "notes"));
    if (p.notes.size() > 240U) p.notes.resize(240U);
    p.updated_at_ms = static_cast<std::int64_t>(jnum(j, "updatedAtMs", 0));
    return p;
}

std::string IsolatedBotProfile::validate() const {
    if (bot_id.empty() || bot_id.size() > 120U) return "Bot 标识无效";
    if (egress_mode != "pinned_proxy" && egress_mode != "allowlist_proxy" && egress_mode != "offline") {
        return "隔离出口模式仅支持 pinned_proxy（固定代理）、allowlist_proxy（域名白名单）或 offline（纯离线）";
    }
    if (egress_mode != "offline") {
        if (proxy_url.empty()) {
            return "固定代理或白名单模式下必须填写该 Bot 专属的固定代理地址（例如 http://127.0.0.1:10808）";
        }
        const std::string err = validate_global_proxy_url(proxy_url);
        if (!err.empty()) return err;
    }
    if (egress_mode == "allowlist_proxy") {
        if (allowed_domains.empty()) {
            return "域名白名单模式下请至少填写一个允许访问的域名（例如 api.anthropic.com、github.com）";
        }
        if (allowed_domains.size() > 200U) {
            return "单 Bot 域名白名单最多支持 200 条";
        }
        for (const auto& d : allowed_domains) {
            const std::string norm = normalize_domain_pattern(d);
            if (norm.empty() || !is_safe_egress_hostname(norm)) return "白名单域名格式无效：" + d;
        }
    }
    return {};
}

Json IsolatedBotPoolConfig::to_json() const {
    O map;
    for (const auto& [id, prof] : bots) {
        map[id] = prof.to_json();
    }
    return O{{"schema", 1}, {"bots", std::move(map)}};
}

IsolatedBotPoolConfig IsolatedBotPoolConfig::from_json(const Json& j) {
    IsolatedBotPoolConfig cfg;
    if (!j.is_object()) return cfg;
    const auto* bots_val = j.find("bots");
    if (!bots_val || !bots_val->is_object()) return cfg;
    for (const auto& [id, entry] : bots_val->as_object()) {
        if (id.empty() || !entry.is_object()) continue;
        auto prof = IsolatedBotProfile::from_json(id, entry);
        if (prof.uid_slot < 1 || prof.uid_slot > 64) {
            prof.uid_slot = cfg.allocate_uid_slot(id);
        }
        cfg.bots[id] = std::move(prof);
    }
    return cfg;
}

int IsolatedBotPoolConfig::allocate_uid_slot(const std::string& bot_id) const {
    if (auto it = bots.find(bot_id); it != bots.end() && it->second.uid_slot >= 1 && it->second.uid_slot <= 64) {
        return it->second.uid_slot;
    }
    std::array<bool, 65> used{};
    for (const auto& [id, p] : bots) {
        (void)id;
        if (p.uid_slot >= 1 && p.uid_slot <= 64) used[static_cast<std::size_t>(p.uid_slot)] = true;
    }
    std::uint32_t h = 2166136261U;
    for (unsigned char c : bot_id) { h ^= c; h *= 16777619U; }
    const int preferred = static_cast<int>(h % 64U) + 1;
    for (int i = 0; i < 64; ++i) {
        const int cand = ((preferred - 1 + i) % 64) + 1;
        if (!used[static_cast<std::size_t>(cand)]) return cand;
    }
    return preferred;
}

// ---------- TCP Probe ----------

Json ProxyProbeResult::to_json() const {
    return O{
        {"ok", ok},
        {"reachable", reachable},
        {"latencyMs", latency_ms},
        {"scheme", scheme},
        {"host", host},
        {"port", port},
        {"error", error}
    };
}

ProxyProbeResult probe_pinned_proxy(std::string_view proxy_url, int timeout_ms) {
    ProxyProbeResult res;
    if (!parse_proxy_parts(proxy_url, res.scheme, res.host, res.port)) {
        res.error = "固定代理地址格式无效";
        return res;
    }
#ifdef _WIN32
    const auto t0 = std::chrono::steady_clock::now();
    std::string err;
    SOCKET s = connect_tcp_with_timeout(res.host, res.port, std::clamp(timeout_ms, 200, 10000), err);
    const auto dt = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - t0).count();
    if (s != INVALID_SOCKET) {
        closesocket(s);
        res.ok = true;
        res.reachable = true;
        res.latency_ms = static_cast<int>(dt);
    } else {
        res.ok = false;
        res.reachable = false;
        res.latency_ms = static_cast<int>(dt);
        res.error = err;
    }
#else
    (void)timeout_ms;
    res.error = "当前平台不支持 TCP 代理探活";
#endif
    return res;
}

// ---------- Manager ----------

IsolatedBotPoolManager& IsolatedBotPoolManager::instance() {
    // Ensure PoolRuntimeState is constructed BEFORE IsolatedBotPoolManager so it is destroyed AFTER it.
    (void)pool_state();
    static IsolatedBotPoolManager mgr;
    return mgr;
}

IsolatedBotPoolManager::~IsolatedBotPoolManager() {
    if (g_pool_state_alive.load(std::memory_order_acquire)) {
        shutdown();
    }
}

void IsolatedBotPoolManager::configure_sandbox(const std::filesystem::path& wsl_executable,
                                               const std::string& sandbox_distribution,
                                               const std::filesystem::path& linux_scripts_dir) {
    auto& st = pool_state();
    std::lock_guard lk(st.mu);
    st.wsl_executable = wsl_executable;
    st.sandbox_distribution = sandbox_distribution;
    st.linux_scripts_dir = linux_scripts_dir;
}

void IsolatedBotPoolManager::load_config(const IsolatedBotPoolConfig& cfg) {
    auto& st = pool_state();
    std::lock_guard lk(st.mu);
    st.config = cfg;
    for (auto& [id, p] : st.config.bots) {
        if (p.uid_slot < 1 || p.uid_slot > 64) {
            p.uid_slot = st.config.allocate_uid_slot(id);
        }
    }
}

IsolatedBotPoolConfig IsolatedBotPoolManager::snapshot_config() const {
    const auto& st = pool_state();
    std::lock_guard lk(st.mu);
    return st.config;
}

std::optional<IsolatedBotProfile> IsolatedBotPoolManager::active_profile(std::string_view bot_id) const {
    const auto& st = pool_state();
    std::lock_guard lk(st.mu);
    if (auto it = st.config.bots.find(std::string(bot_id)); it != st.config.bots.end() && it->second.enabled) {
        return it->second;
    }
    return std::nullopt;
}

std::optional<IsolatedBotProfile> IsolatedBotPoolManager::find_profile(std::string_view bot_id) const {
    const auto& st = pool_state();
    std::lock_guard lk(st.mu);
    if (auto it = st.config.bots.find(std::string(bot_id)); it != st.config.bots.end()) {
        return it->second;
    }
    return std::nullopt;
}

IsolatedBotProfile IsolatedBotPoolManager::upsert_profile(const IsolatedBotProfile& input) {
    IsolatedBotProfile clean = input;
    clean.proxy_url = normalize_proxy_url(clean.proxy_url);
    clean.updated_at_ms = now_epoch_ms();
    if (clean.enabled) {
        const std::string err = clean.validate();
        if (!err.empty()) throw std::runtime_error(err);
    }

    std::shared_ptr<BotUnixProxyBridge> old_bridge;
    {
        auto& st = pool_state();
        std::lock_guard lk(st.mu);
        if (clean.uid_slot < 1 || clean.uid_slot > 64) {
            clean.uid_slot = st.config.allocate_uid_slot(clean.bot_id);
        }
        bool need_restart_bridge = false;
        if (auto old = st.config.bots.find(clean.bot_id); old != st.config.bots.end()) {
            need_restart_bridge = (!clean.enabled) ||
                                  (clean.egress_mode == "offline") ||
                                  (old->second.proxy_url != clean.proxy_url) ||
                                  (old->second.uid_slot != clean.uid_slot);
        }
        st.config.bots[clean.bot_id] = clean;
        if (auto bit = st.bridges.find(clean.bot_id); bit != st.bridges.end()) {
            if (need_restart_bridge) {
                old_bridge = std::move(bit->second);
                st.bridges.erase(bit);
            } else {
                bit->second->update_profile_live(clean);
            }
        }
    }
    if (old_bridge) old_bridge->stop();
    return clean;
}

bool IsolatedBotPoolManager::remove_profile(const std::string& bot_id) {
    std::shared_ptr<BotUnixProxyBridge> old_bridge;
    bool removed = false;
    {
        auto& st = pool_state();
        std::lock_guard lk(st.mu);
        removed = st.config.bots.erase(bot_id) > 0;
        if (auto bit = st.bridges.find(bot_id); bit != st.bridges.end()) {
            old_bridge = std::move(bit->second);
            st.bridges.erase(bit);
        }
    }
    if (old_bridge) old_bridge->stop();
    return removed;
}

IsolatedBotBridgeHandle IsolatedBotPoolManager::prepare_bot_egress(const std::string& bot_id) {
    IsolatedBotBridgeHandle out;
    IsolatedBotProfile prof;
    std::filesystem::path wsl_exe;
    std::string distro;
    std::shared_ptr<BotUnixProxyBridge> bridge;
    {
        auto& st = pool_state();
        std::lock_guard lk(st.mu);
        auto it = st.config.bots.find(bot_id);
        if (it == st.config.bots.end() || !it->second.enabled) {
            return out; // Not isolated -> zero impact
        }
        prof = it->second;
        wsl_exe = st.wsl_executable;
        distro = st.sandbox_distribution;
        if (prof.egress_mode != "offline") {
            auto& slot = st.bridges[bot_id];
            if (!slot) slot = std::make_shared<BotUnixProxyBridge>(bot_id);
            bridge = slot;
        }
    }

    out.linux_uid = prof.linux_uid();
    out.linux_gid = prof.linux_gid();
    if (prof.egress_mode == "offline") {
        out.active = true;
        out.offline = true;
        return out;
    }

    const std::string verr = prof.validate();
    if (!verr.empty()) {
        throw std::runtime_error("隔离 Bot 配置未就绪：" + verr);
    }

    const ProxyProbeResult probe = probe_pinned_proxy(prof.proxy_url, 2000);
    {
        auto& st = pool_state();
        std::lock_guard lk(st.audit_mu);
        auto& bucket = st.audits[bot_id];
        bucket.has_probe = true;
        bucket.last_probe = probe;
        bucket.last_probe_ms = now_epoch_ms();
        if (!probe.reachable) bucket.last_error = probe.error;
        else bucket.last_error.clear();
    }

    if (!probe.reachable && prof.fail_closed) {
        record_audit_event(bot_id, probe.host.empty() ? prof.proxy_url : probe.host, probe.port,
                           "proxy_error", "启动前探活失败（已断线阻断）：" + probe.error);
        throw std::runtime_error("隔离 Bot 固定代理不可达，已按 Fail-Closed 策略阻断启动（绝不回退直连）：" + probe.error);
    }

    std::string bridge_err;
    const std::string key = isolated_bot_storage_key(bot_id);
    if (!bridge->ensure_started(wsl_exe, distro, key, prof, bridge_err)) {
        {
            auto& st = pool_state();
            std::lock_guard lk(st.audit_mu);
            st.audits[bot_id].last_error = bridge_err;
        }
        if (prof.fail_closed) {
            throw std::runtime_error("隔离 Bot 代理隧道启动失败（已阻断）：" + bridge_err);
        }
        out.error = bridge_err;
        return out;
    }

    std::string scheme, host;
    int port = 0;
    parse_proxy_parts(prof.proxy_url, scheme, host, port);
    out.active = true;
    out.offline = false;
    out.socket_linux_path = bridge->active_socket_path();
    out.scheme = scheme;
    out.proxy_url = prof.proxy_url;
    return out;
}

Json IsolatedBotPoolManager::probe_bot(const std::string& bot_id) {
    return bot_status(bot_id, true);
}

Json IsolatedBotPoolManager::bot_status(const std::string& bot_id, bool run_live_probe) {
    IsolatedBotProfile prof;
    bool in_pool = false;
    bool bridge_running = false;
    std::string socket_path;
    std::filesystem::path wsl_exe;
    std::string distro;
    std::filesystem::path scripts_dir;
    {
        auto& st = pool_state();
        std::lock_guard lk(st.mu);
        wsl_exe = st.wsl_executable;
        distro = st.sandbox_distribution;
        scripts_dir = st.linux_scripts_dir;
        if (auto it = st.config.bots.find(bot_id); it != st.config.bots.end()) {
            in_pool = true;
            prof = it->second;
        }
        if (auto bit = st.bridges.find(bot_id); bit != st.bridges.end() && bit->second) {
            bridge_running = bit->second->is_running();
            socket_path = bit->second->active_socket_path();
        }
    }

    if (!in_pool) {
        return O{
            {"botId", bot_id},
            {"inPool", false},
            {"status", "unmanaged"},
            {"detail", "未加入隔离 Bot 池，按默认模式运行（零额外开销）"}
        };
    }

    std::error_code ec;
    const bool sandbox_ok = !distro.empty() && !wsl_exe.empty() && std::filesystem::is_regular_file(wsl_exe, ec);
    const bool shim_ok = !scripts_dir.empty() &&
                         std::filesystem::is_regular_file(scripts_dir / L"dimension-proxy-shim.py", ec);

    std::string status = "isolated_ready";
    std::string detail;
    ProxyProbeResult probe;
    bool has_probe = false;
    std::int64_t last_probe_ms = 0;

    if (!prof.enabled) {
        status = "paused";
        detail = "已暂停隔离（配置已保留，当前按普通 Bot 运行）";
    } else if (!sandbox_ok) {
        status = "sandbox_unavailable";
        detail = "WSL 沙盒发行版尚未就绪，隔离环境不可用";
    } else if (prof.egress_mode == "offline") {
        status = "offline_ready";
        detail = "纯离线强隔离就绪（无外网网卡、无代理通道、仅独立回环）";
    } else {
        const std::string verr = prof.validate();
        if (!verr.empty()) {
            status = "needs_config";
            detail = verr;
        } else {
            if (run_live_probe) {
                probe = probe_pinned_proxy(prof.proxy_url, 2000);
                has_probe = true;
                last_probe_ms = now_epoch_ms();
                auto& st = pool_state();
                std::lock_guard lk(st.audit_mu);
                auto& bucket = st.audits[bot_id];
                bucket.has_probe = true;
                bucket.last_probe = probe;
                bucket.last_probe_ms = last_probe_ms;
                bucket.last_error = probe.reachable ? "" : probe.error;
            } else {
                auto& st = pool_state();
                std::lock_guard lk(st.audit_mu);
                if (auto it = st.audits.find(bot_id); it != st.audits.end() && it->second.has_probe) {
                    has_probe = true;
                    probe = it->second.last_probe;
                    last_probe_ms = it->second.last_probe_ms;
                }
            }

            if (has_probe && !probe.reachable) {
                status = "proxy_unreachable";
                detail = prof.fail_closed
                    ? ("固定代理不可达（Fail-Closed 已阻断启动，绝不回退直连）：" + probe.error)
                    : ("固定代理当前不可达：" + probe.error);
            } else if (!shim_ok) {
                status = "needs_repair";
                detail = "缺少 Linux 代理转发脚本 dimension-proxy-shim.py，请重新部署发布包";
            } else {
                status = "isolated_ready";
                detail = has_probe
                    ? ("固定代理在线（" + std::to_string(probe.latency_ms) + " ms）· 仅经专属 Unix Socket 出网")
                    : ("隔离策略已就绪 · 启动时自动探活并走固定出口：" + prof.proxy_url);
            }
        }
    }

    A limitations{
        "所有隔离 Bot 共享同一个 WSL2 Linux 内核（通过独立 UID " + std::to_string(prof.linux_uid()) +
            "、独立 ext4 工作区、Bubblewrap 命名空间、--unshare-net 与 seccomp-bpf 隔离）。",
        prof.egress_mode == "offline"
            ? "当前为纯离线模式：沙盒内无外网网卡，无法访问任何外部网络。"
            : (prof.fail_closed
                   ? "已开启 Fail-Closed：固定代理断开时直接阻断，绝不回退直连或跟随 Windows 系统代理。"
                   : "注意：已关闭 Fail-Closed，代理异常时不会自动阻断启动，建议保持开启。"),
        "出口审计仅保存在本机内存中，不上传任何第三方服务器。"
    };

    O out{
        {"botId", bot_id},
        {"inPool", true},
        {"storageKey", isolated_bot_storage_key(bot_id)},
        {"profile", prof.to_json()},
        {"status", status},
        {"detail", detail},
        {"bridgeRunning", bridge_running},
        {"socketPath", socket_path},
        {"sandboxReady", sandbox_ok},
        {"shimReady", shim_ok},
        {"hasProbe", has_probe},
        {"lastProbeMs", static_cast<double>(last_probe_ms)},
        {"probe", has_probe ? probe.to_json() : Json(nullptr)},
        {"audit", audit_snapshot(bot_id)},
        {"limitations", std::move(limitations)}
    };
    return out;
}

Json IsolatedBotPoolManager::full_status(bool run_live_probe) {
    std::vector<std::string> ids;
    std::filesystem::path wsl_exe;
    std::string distro;
    std::filesystem::path scripts_dir;
    {
        auto& st = pool_state();
        std::lock_guard lk(st.mu);
        wsl_exe = st.wsl_executable;
        distro = st.sandbox_distribution;
        scripts_dir = st.linux_scripts_dir;
        for (const auto& [id, _] : st.config.bots) ids.push_back(id);
    }

    std::error_code ec;
    const bool wsl_ready = !wsl_exe.empty() && std::filesystem::is_regular_file(wsl_exe, ec) && !distro.empty();
    const bool shim_ready = !scripts_dir.empty() &&
                            std::filesystem::is_regular_file(scripts_dir / L"dimension-proxy-shim.py", ec);
    const bool userns_ready = !scripts_dir.empty() &&
                              std::filesystem::is_regular_file(scripts_dir / L"dimension-userns.py", ec);

    A entries;
    int active_count = 0;
    for (const auto& id : ids) {
        auto item = bot_status(id, run_live_probe);
        if (jbool(item.at("profile"), "enabled", false)) ++active_count;
        entries.push_back(std::move(item));
    }

    return O{
        {"ok", true},
        {"environment", O{
            {"wslReady", wsl_ready},
            {"distro", distro},
            {"proxyShimReady", shim_ready},
            {"usernsReady", userns_ready},
            {"ready", wsl_ready && shim_ready && userns_ready},
            {"detail", (wsl_ready && shim_ready && userns_ready)
                ? ("隔离运行底座已就绪（WSL " + distro + " · Bubblewrap + seccomp + 专属 Unix Socket 代理）")
                : "WSL 隔离底座未完全就绪，请检查 dimension-sandbox 发行版与 Linux 沙盒脚本"}
        }},
        {"totalCount", static_cast<double>(ids.size())},
        {"activeCount", static_cast<double>(active_count)},
        {"entries", std::move(entries)}
    };
}

void IsolatedBotPoolManager::record_audit_event(const std::string& bot_id,
                                                std::string_view host,
                                                int port,
                                                std::string_view result,
                                                std::string_view detail) {
    auto& st = pool_state();
    std::lock_guard lk(st.audit_mu);
    auto& b = st.audits[bot_id];
    EgressAuditEvent ev;
    ev.at_ms = now_epoch_ms();
    ev.host = std::string(host);
    ev.port = port;
    ev.result = std::string(result);
    ev.detail = std::string(detail);
    if (b.events.size() >= 100U) b.events.pop_front();
    b.events.push_back(std::move(ev));
    if (result == "allowed") ++b.allowed_count;
    else if (result == "proxy_error") { ++b.error_count; b.last_error = std::string(detail); }
    else ++b.blocked_count;
}

void IsolatedBotPoolManager::add_audit_bytes(const std::string& bot_id,
                                             std::uint64_t bytes_in,
                                             std::uint64_t bytes_out) {
    auto& st = pool_state();
    std::lock_guard lk(st.audit_mu);
    auto& b = st.audits[bot_id];
    b.bytes_in += bytes_in;
    b.bytes_out += bytes_out;
}

Json IsolatedBotPoolManager::audit_snapshot(const std::string& bot_id) const {
    const auto& st = pool_state();
    std::lock_guard lk(st.audit_mu);
    auto it = st.audits.find(bot_id);
    if (it == st.audits.end()) {
        return O{
            {"allowedCount", 0.0},
            {"blockedCount", 0.0},
            {"errorCount", 0.0},
            {"bytesIn", 0.0},
            {"bytesOut", 0.0},
            {"lastError", ""},
            {"events", A{}}
        };
    }
    const auto& b = it->second;
    A evs;
    for (auto rit = b.events.rbegin(); rit != b.events.rend(); ++rit) {
        evs.push_back(O{
            {"atMs", static_cast<double>(rit->at_ms)},
            {"host", rit->host},
            {"port", rit->port},
            {"result", rit->result},
            {"detail", rit->detail}
        });
    }
    return O{
        {"allowedCount", static_cast<double>(b.allowed_count)},
        {"blockedCount", static_cast<double>(b.blocked_count)},
        {"errorCount", static_cast<double>(b.error_count)},
        {"bytesIn", static_cast<double>(b.bytes_in)},
        {"bytesOut", static_cast<double>(b.bytes_out)},
        {"lastError", b.last_error},
        {"events", std::move(evs)}
    };
}

void IsolatedBotPoolManager::clear_audit(const std::string& bot_id) {
    auto& st = pool_state();
    std::lock_guard lk(st.audit_mu);
    if (auto it = st.audits.find(bot_id); it != st.audits.end()) {
        it->second.events.clear();
        it->second.allowed_count = 0;
        it->second.blocked_count = 0;
        it->second.error_count = 0;
        it->second.bytes_in = 0;
        it->second.bytes_out = 0;
        it->second.last_error.clear();
    }
}

Json IsolatedBotPoolManager::reset_bot_environment(const std::string& bot_id, bool reset_cli_homes) {
    stop_bot_bridge(bot_id);
    std::filesystem::path wsl_exe;
    std::string distro;
    {
        auto& st = pool_state();
        std::lock_guard lk(st.mu);
        wsl_exe = st.wsl_executable;
        distro = st.sandbox_distribution;
    }
    const std::string key = isolated_bot_storage_key(bot_id);
#ifdef _WIN32
    const auto resolved_wsl = resolve_wsl_exe(wsl_exe);
    if (resolved_wsl.empty() || distro.empty()) {
        return O{{"ok", false}, {"error", "WSL 沙盒未配置，无法清理隔离目录"}};
    }
    std::string sh = "set -e; rm -rf \"/var/lib/dimension/isolated-homes/$1\" \"/run/dimension-bot-proxies/$1.sock\"";
    if (reset_cli_homes) {
        sh += " \"/var/lib/dimension-cli-homes/isolated/$1\"";
    }
    std::wstring cmd = quote_win_arg(resolved_wsl.wstring())
        + L" -d " + quote_win_arg(utf8_to_wide(distro))
        + L" -u root --exec /bin/sh -c " + quote_win_arg(utf8_to_wide(sh))
        + L" _ " + quote_win_arg(utf8_to_wide(key));

    STARTUPINFOW si{};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    std::vector<wchar_t> mcmd(cmd.begin(), cmd.end());
    mcmd.push_back(L'\0');
    PROCESS_INFORMATION pi{};
    if (!CreateProcessW(nullptr, mcmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi)) {
        return O{{"ok", false}, {"error", "无法启动 WSL 清理进程"}};
    }
    WaitForSingleObject(pi.hProcess, 15000);
    DWORD exit_code = 1;
    GetExitCodeProcess(pi.hProcess, &exit_code);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    if (exit_code != 0) {
        return O{{"ok", false}, {"error", "隔离环境清理返回非零退出码：" + std::to_string(exit_code)}};
    }
    return O{
        {"ok", true},
        {"botId", bot_id},
        {"storageKey", key},
        {"resetCliHomes", reset_cli_homes},
        {"detail", reset_cli_homes
            ? "已清空该 Bot 的隔离桌面数据与独立 CLI 配置目录，下次启动将从全新状态运行"
            : "已清空该 Bot 的隔离桌面与浏览器状态（独立 CLI 登录态已保留）"}
    };
#else
    (void)reset_cli_homes; (void)key;
    return O{{"ok", false}, {"error", "当前平台不支持 WSL 清理"}};
#endif
}

void IsolatedBotPoolManager::stop_bot_bridge(const std::string& bot_id) {
    std::shared_ptr<BotUnixProxyBridge> bridge;
    {
        auto& st = pool_state();
        std::lock_guard lk(st.mu);
        if (auto it = st.bridges.find(bot_id); it != st.bridges.end()) {
            bridge = std::move(it->second);
            st.bridges.erase(it);
        }
    }
    if (bridge) bridge->stop();
}

void IsolatedBotPoolManager::shutdown() {
    std::map<std::string, std::shared_ptr<BotUnixProxyBridge>> all;
    {
        auto& st = pool_state();
        std::lock_guard lk(st.mu);
        all.swap(st.bridges);
    }
    for (auto& [_, b] : all) {
        if (b) b->stop();
    }
}

} // namespace dimension
