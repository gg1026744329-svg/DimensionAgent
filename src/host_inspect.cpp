#define NOMINMAX
#include "dimension/host_inspect.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <chrono>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <map>
#include <set>
#include <sstream>
#include <unordered_map>

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <iphlpapi.h>
#include <tlhelp32.h>
#include <winver.h>
#endif

namespace dimension {
namespace {
namespace fs = std::filesystem;
using O = Json::Object;
using A = Json::Array;

std::string ascii_lower(std::string_view s) {
    std::string out(s);
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return out;
}

std::string path_to_utf8(const fs::path& p) {
    const auto u = p.u8string();
    return {reinterpret_cast<const char*>(u.data()), u.size()};
}

fs::path utf8_to_path(std::string_view s) {
    return fs::path(std::u8string_view(reinterpret_cast<const char8_t*>(s.data()), s.size()));
}

#ifdef _WIN32
std::string wide_to_utf8(std::wstring_view w) {
    if (w.empty()) return {};
    const int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
    if (n <= 0) return {};
    std::string out(static_cast<std::size_t>(n), '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), out.data(), n, nullptr, nullptr);
    return out;
}

std::wstring utf8_to_wide(std::string_view s) {
    if (s.empty()) return {};
    const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
    if (n <= 0) return {};
    std::wstring out(static_cast<std::size_t>(n), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), out.data(), n);
    return out;
}
#endif

bool is_hex(char c) {
    return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

bool is_url_char(char c) {
    const unsigned char u = static_cast<unsigned char>(c);
    if (u <= 0x20 || u >= 0x7f) return false;
    switch (c) {
        case '"': case '\'': case '<': case '>': case '`':
        case '(': case ')': case '[': case ']': case '{': case '}':
        case ',': case ';':
            return false;
        default:
            return true;
    }
}

bool is_token_char(char c) {
    const unsigned char u = static_cast<unsigned char>(c);
    return (u >= 'A' && u <= 'Z') || (u >= 'a' && u <= 'z') || (u >= '0' && u <= '9') ||
           c == '-' || c == '_' || c == '.' || c == '+' || c == '/' || c == '=' || c == ':';
}

bool is_uuid_at(std::string_view s, std::size_t pos) {
    if (pos + 36 > s.size()) return false;
    if (pos > 0 && (std::isalnum(static_cast<unsigned char>(s[pos - 1])) || s[pos - 1] == '-')) return false;
    if (pos + 36 < s.size() && (std::isalnum(static_cast<unsigned char>(s[pos + 36])) || s[pos + 36] == '-')) return false;
    for (std::size_t i = 0; i < 36; ++i) {
        if (i == 8 || i == 13 || i == 18 || i == 23) {
            if (s[pos + i] != '-') return false;
        } else {
            if (!is_hex(s[pos + i])) return false;
        }
    }
    return true;
}

bool starts_with_ci(std::string_view text, std::size_t pos, std::string_view prefix) {
    if (pos + prefix.size() > text.size()) return false;
    for (std::size_t i = 0; i < prefix.size(); ++i) {
        char a = text[pos + i];
        char b = prefix[i];
        if (a >= 'A' && a <= 'Z') a = static_cast<char>(a - 'A' + 'a');
        if (b >= 'A' && b <= 'Z') b = static_cast<char>(b - 'A' + 'a');
        if (a != b) return false;
    }
    return true;
}

std::string redact_url_in_place(std::string_view url, std::size_t& count) {
    const std::string low = ascii_lower(url);
    const std::size_t scheme_end = low.find("://");
    if (scheme_end == std::string::npos) return std::string(url);
    const std::size_t authority_start = scheme_end + 3;
    const std::size_t path_start = low.find('/', authority_start);
    const std::size_t query_start = low.find('?', authority_start);
    const std::size_t authority_end = std::min(path_start, query_start);
    const std::string_view authority = url.substr(authority_start,
        authority_end == std::string::npos ? url.size() - authority_start : authority_end - authority_start);

    // Strip embedded userinfo user:pass@host
    const std::size_t at_pos = authority.rfind('@');
    const std::string clean_host = (at_pos != std::string_view::npos)
        ? std::string("[REDACTED_AUTH]@") + std::string(authority.substr(at_pos + 1))
        : std::string(authority);
    bool modified = (at_pos != std::string_view::npos);

    // Detect subscription endpoints (e.g. /sub, /subscribe, /link/, subconverter, clash/v2ray sub params)
    static constexpr std::string_view sub_markers[] = {
        "/sub", "subscribe", "subconverter", "/api/v1/client/", "/link/", "airport",
        "clash=", "v2ray=", "singbox=", "flag=", "target=clash", "target=singbox", "target=v2ray"
    };
    bool is_subscription = false;
    for (const auto m : sub_markers) {
        if (low.find(m, authority_start) != std::string::npos) {
            is_subscription = true;
            break;
        }
    }
    if (is_subscription) {
        ++count;
        return std::string(url.substr(0, authority_start)) + clean_host + "/[REDACTED_SUBSCRIPTION_URL]";
    }

    // Check query parameters for credentials/tokens/secrets
    if (query_start != std::string::npos) {
        static constexpr std::string_view secret_params[] = {
            "token", "key", "apikey", "api_key", "secret", "password", "passwd", "pwd",
            "auth", "uuid", "id", "access_token", "refresh_token", "session", "cookie",
            "sig", "signature", "credential", "sub", "url"
        };
        const std::string_view head = url.substr(authority_end, query_start - authority_end);
        std::string rebuilt_query;
        std::size_t cur = query_start + 1;
        while (cur <= url.size()) {
            std::size_t amp = url.find('&', cur);
            if (amp == std::string_view::npos) amp = url.size();
            const std::string_view pair = url.substr(cur, amp - cur);
            if (!rebuilt_query.empty()) rebuilt_query.push_back('&');
            const std::size_t eq = pair.find('=');
            if (eq != std::string_view::npos) {
                const std::string klow = ascii_lower(pair.substr(0, eq));
                bool secret_key = false;
                for (const auto sp : secret_params) {
                    if (klow == sp || klow.find(sp) != std::string::npos) {
                        secret_key = true;
                        break;
                    }
                }
                if (secret_key) {
                    rebuilt_query.append(pair.substr(0, eq + 1));
                    rebuilt_query.append("[REDACTED]");
                    modified = true;
                } else {
                    rebuilt_query.append(pair);
                }
            } else {
                rebuilt_query.append(pair);
            }
            if (amp == url.size()) break;
            cur = amp + 1;
        }
        if (modified) {
            ++count;
            return std::string(url.substr(0, authority_start)) + clean_host + std::string(head) + "?" + rebuilt_query;
        }
    } else if (modified) {
        ++count;
        const std::string_view tail = (authority_end == std::string::npos) ? std::string_view{} : url.substr(authority_end);
        return std::string(url.substr(0, authority_start)) + clean_host + std::string(tail);
    }

    return std::string(url);
}

bool is_sensitive_kv_key(std::string_view raw_key) {
    const std::string k = ascii_lower(raw_key);
    static constexpr std::string_view keys[] = {
        "uuid", "password", "passwd", "pwd", "secret", "token", "access_token", "refresh_token",
        "api_key", "apikey", "x-api-key", "authorization", "cookie", "set-cookie",
        "private_key", "privatekey", "public_key", "publickey", "short_id", "shortid",
        "psk", "auth", "auth_str", "obfs_password", "subscribe", "subscription",
        "sub_url", "subscribe_url", "subid", "credential", "client_secret", "session_id"
    };
    for (const auto item : keys) {
        if (k == item) return true;
    }
    return false;
}

bool is_error_or_warn_line(std::string_view line) {
    const std::string low = ascii_lower(line);
    static constexpr std::string_view needles[] = {
        "error", "err]", "warn", "timeout", "timed out", "deadline", "failed", "failure",
        "refused", "reset by peer", "eof", "unreachable", "handshake", "tls", "x509",
        "dns", "dial ", "i/o timeout", "context canceled", "no such host", "forbidden",
        "403", "502", "503", "exception", "fatal", "crash", "失败", "超时", "错误", "拒绝"
    };
    for (const auto n : needles) {
        if (low.find(n) != std::string::npos) return true;
    }
    return false;
}

std::string normalize_path_for_match(const fs::path& p) {
    std::string s = ascii_lower(path_to_utf8(p.lexically_normal()));
    std::replace(s.begin(), s.end(), '\\', '/');
    return s;
}

bool is_allowed_log_extension(const fs::path& p) {
    const std::string ext = ascii_lower(path_to_utf8(p.extension()));
    return ext == ".log" || ext == ".txt" || ext == ".jsonl" || ext == ".out";
}

#ifdef _WIN32
std::string query_pe_file_version(const fs::path& exe_path) {
    const std::wstring wpath = exe_path.wstring();
    DWORD handle = 0;
    const DWORD size = GetFileVersionInfoSizeW(wpath.c_str(), &handle);
    if (size == 0 || size > 4U * 1024U * 1024U) return {};
    std::vector<unsigned char> buf(size);
    if (!GetFileVersionInfoW(wpath.c_str(), handle, size, buf.data())) return {};

    // Try StringFileInfo ProductVersion / FileVersion first
    struct LangAndCodePage { WORD lang; WORD codepage; };
    LangAndCodePage* translate = nullptr;
    UINT trans_len = 0;
    if (VerQueryValueW(buf.data(), L"\\VarFileInfo\\Translation", reinterpret_cast<LPVOID*>(&translate), &trans_len) &&
        translate && trans_len >= sizeof(LangAndCodePage)) {
        for (const wchar_t* field : {L"ProductVersion", L"FileVersion"}) {
            wchar_t subblock[128]{};
            swprintf_s(subblock, L"\\StringFileInfo\\%04x%04x\\%s", translate[0].lang, translate[0].codepage, field);
            wchar_t* val = nullptr;
            UINT val_len = 0;
            if (VerQueryValueW(buf.data(), subblock, reinterpret_cast<LPVOID*>(&val), &val_len) && val && val_len > 0) {
                std::string ver = wide_to_utf8(std::wstring_view(val, wcsnlen(val, val_len)));
                while (!ver.empty() && (ver.back() == ' ' || ver.back() == '\0' || ver.back() == '\r' || ver.back() == '\n'))
                    ver.pop_back();
                if (!ver.empty()) return ver;
            }
        }
    }

    VS_FIXEDFILEINFO* ffi = nullptr;
    UINT ffi_len = 0;
    if (VerQueryValueW(buf.data(), L"\\", reinterpret_cast<LPVOID*>(&ffi), &ffi_len) && ffi && ffi_len >= sizeof(VS_FIXEDFILEINFO)) {
        std::ostringstream oss;
        oss << HIWORD(ffi->dwFileVersionMS) << "." << LOWORD(ffi->dwFileVersionMS) << "."
            << HIWORD(ffi->dwFileVersionLS) << "." << LOWORD(ffi->dwFileVersionLS);
        return oss.str();
    }
    return {};
}

struct ProcessInfo {
    DWORD pid = 0;
    DWORD ppid = 0;
    std::string name;
    std::string path;
    std::string version;
};

std::vector<ProcessInfo> enumerate_processes() {
    std::vector<ProcessInfo> list;
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) return list;

    PROCESSENTRY32W pe{};
    pe.dwSize = sizeof(pe);
    if (Process32FirstW(snap, &pe)) {
        do {
            ProcessInfo info;
            info.pid = pe.th32ProcessID;
            info.ppid = pe.th32ParentProcessID;
            info.name = wide_to_utf8(pe.szExeFile);
            if (info.pid > 4) {
                HANDLE hproc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, info.pid);
                if (hproc) {
                    wchar_t buf[32768];
                    DWORD len = static_cast<DWORD>(std::size(buf));
                    if (QueryFullProcessImageNameW(hproc, 0, buf, &len) && len > 0) {
                        info.path = wide_to_utf8(std::wstring_view(buf, len));
                    }
                    CloseHandle(hproc);
                }
            }
            list.push_back(std::move(info));
        } while (Process32NextW(snap, &pe));
    }
    CloseHandle(snap);
    return list;
}

struct PortEntry {
    std::string protocol; // "tcp" | "udp"
    std::string address;
    std::uint16_t port = 0;
    DWORD pid = 0;
};

std::string format_ipv4(DWORD addr) {
    char buf[INET_ADDRSTRLEN]{};
    IN_ADDR in{};
    in.S_un.S_addr = addr;
    if (inet_ntop(AF_INET, &in, buf, sizeof(buf))) return buf;
    return "0.0.0.0";
}

std::string format_ipv6(const UCHAR addr[16]) {
    char buf[INET6_ADDRSTRLEN]{};
    IN6_ADDR in6{};
    std::memcpy(&in6, addr, 16);
    if (inet_ntop(AF_INET6, &in6, buf, sizeof(buf))) return buf;
    return "::";
}

std::vector<PortEntry> enumerate_listening_ports() {
    std::vector<PortEntry> entries;

    // TCP IPv4 LISTEN
    {
        ULONG sz = 0;
        if (GetExtendedTcpTable(nullptr, &sz, FALSE, AF_INET, TCP_TABLE_OWNER_PID_LISTENER, 0) == ERROR_INSUFFICIENT_BUFFER && sz > 0) {
            std::vector<unsigned char> buf(sz);
            if (GetExtendedTcpTable(buf.data(), &sz, FALSE, AF_INET, TCP_TABLE_OWNER_PID_LISTENER, 0) == NO_ERROR) {
                const auto* tbl = reinterpret_cast<const MIB_TCPTABLE_OWNER_PID*>(buf.data());
                for (DWORD i = 0; i < tbl->dwNumEntries; ++i) {
                    const auto& row = tbl->table[i];
                    entries.push_back({"tcp", format_ipv4(row.dwLocalAddr),
                        ntohs(static_cast<u_short>(row.dwLocalPort)), row.dwOwningPid});
                }
            }
        }
    }
    // TCP IPv6 LISTEN
    {
        ULONG sz = 0;
        if (GetExtendedTcpTable(nullptr, &sz, FALSE, AF_INET6, TCP_TABLE_OWNER_PID_LISTENER, 0) == ERROR_INSUFFICIENT_BUFFER && sz > 0) {
            std::vector<unsigned char> buf(sz);
            if (GetExtendedTcpTable(buf.data(), &sz, FALSE, AF_INET6, TCP_TABLE_OWNER_PID_LISTENER, 0) == NO_ERROR) {
                const auto* tbl = reinterpret_cast<const MIB_TCP6TABLE_OWNER_PID*>(buf.data());
                for (DWORD i = 0; i < tbl->dwNumEntries; ++i) {
                    const auto& row = tbl->table[i];
                    entries.push_back({"tcp6", format_ipv6(row.ucLocalAddr),
                        ntohs(static_cast<u_short>(row.dwLocalPort)), row.dwOwningPid});
                }
            }
        }
    }
    // UDP IPv4
    {
        ULONG sz = 0;
        if (GetExtendedUdpTable(nullptr, &sz, FALSE, AF_INET, UDP_TABLE_OWNER_PID, 0) == ERROR_INSUFFICIENT_BUFFER && sz > 0) {
            std::vector<unsigned char> buf(sz);
            if (GetExtendedUdpTable(buf.data(), &sz, FALSE, AF_INET, UDP_TABLE_OWNER_PID, 0) == NO_ERROR) {
                const auto* tbl = reinterpret_cast<const MIB_UDPTABLE_OWNER_PID*>(buf.data());
                for (DWORD i = 0; i < tbl->dwNumEntries; ++i) {
                    const auto& row = tbl->table[i];
                    entries.push_back({"udp", format_ipv4(row.dwLocalAddr),
                        ntohs(static_cast<u_short>(row.dwLocalPort)), row.dwOwningPid});
                }
            }
        }
    }
    return entries;
}

std::string reg_read_string(HKEY key, const wchar_t* name) {
    DWORD type = 0;
    DWORD bytes = 0;
    if (RegQueryValueExW(key, name, nullptr, &type, nullptr, &bytes) != ERROR_SUCCESS ||
        (type != REG_SZ && type != REG_EXPAND_SZ) || bytes == 0 || bytes > 65536) {
        return {};
    }
    std::wstring buf(bytes / sizeof(wchar_t), L'\0');
    if (RegQueryValueExW(key, name, nullptr, &type, reinterpret_cast<LPBYTE>(buf.data()), &bytes) != ERROR_SUCCESS) {
        return {};
    }
    while (!buf.empty() && buf.back() == L'\0') buf.pop_back();
    return wide_to_utf8(buf);
}

DWORD reg_read_dword(HKEY key, const wchar_t* name, DWORD fallback = 0) {
    DWORD type = 0;
    DWORD val = fallback;
    DWORD bytes = sizeof(val);
    if (RegQueryValueExW(key, name, nullptr, &type, reinterpret_cast<LPBYTE>(&val), &bytes) == ERROR_SUCCESS &&
        type == REG_DWORD) {
        return val;
    }
    return fallback;
}

std::vector<std::uint16_t> extract_ports_from_proxy_server(std::string_view proxy_server) {
    std::vector<std::uint16_t> ports;
    std::size_t pos = 0;
    while (pos < proxy_server.size()) {
        std::size_t end = proxy_server.find(';', pos);
        if (end == std::string_view::npos) end = proxy_server.size();
        std::string_view item = proxy_server.substr(pos, end - pos);
        const std::size_t colon = item.rfind(':');
        if (colon != std::string_view::npos && colon + 1 < item.size()) {
            try {
                const int p = std::stoi(std::string(item.substr(colon + 1)));
                if (p > 0 && p <= 65535) ports.push_back(static_cast<std::uint16_t>(p));
            } catch (...) {}
        }
        if (end == proxy_server.size()) break;
        pos = end + 1;
    }
    return ports;
}
#endif

std::vector<std::string> expand_target_keywords(std::string_view raw_target) {
    const std::string t = ascii_lower(raw_target);
    std::vector<std::string> keys;
    if (!t.empty()) keys.push_back(t);

    auto add_unique = [&](std::string_view kw) {
        std::string s(kw);
        if (std::find(keys.begin(), keys.end(), s) == keys.end()) keys.push_back(std::move(s));
    };

    if (t.find("v2ray") != std::string::npos || t.find("xray") != std::string::npos ||
        t.find("sing") != std::string::npos || t.find("代理") != std::string::npos ||
        t.find("proxy") != std::string::npos) {
        for (const char* k : {"v2rayn", "xray", "v2ray", "sing-box", "sing_box", "mihomo", "clash", "hysteria", "tuic", "tun2socks"}) {
            add_unique(k);
        }
    } else if (t.find("clash") != std::string::npos || t.find("mihomo") != std::string::npos || t.find("verge") != std::string::npos) {
        for (const char* k : {"clash", "mihomo", "clash-verge", "verge-mihomo"}) add_unique(k);
    } else if (t.find("napcat") != std::string::npos || t.find("llbot") != std::string::npos || t.find("onebot") != std::string::npos) {
        for (const char* k : {"napcat", "qq", "llbot", "onebot"}) add_unique(k);
    } else if (t.find("aseprite") != std::string::npos) {
        add_unique("aseprite");
    }
    return keys;
}

bool process_matches_keywords(const std::string& name, const std::string& path, const std::vector<std::string>& keys) {
    if (keys.empty()) return false;
    const std::string nlow = ascii_lower(name);
    const std::string plow = ascii_lower(path);
    for (const auto& k : keys) {
        if (k.empty()) continue;
        if (nlow.find(k) != std::string::npos || plow.find(k) != std::string::npos) return true;
    }
    return false;
}

std::string format_file_time(const fs::file_time_type& ft) {
    try {
        const auto sctp = std::chrono::time_point_cast<std::chrono::system_clock::duration>(
            ft - fs::file_time_type::clock::now() + std::chrono::system_clock::now());
        const std::time_t tt = std::chrono::system_clock::to_time_t(sctp);
        std::tm tm_val{};
#ifdef _WIN32
        localtime_s(&tm_val, &tt);
#else
        localtime_r(&tt, &tm_val);
#endif
        std::ostringstream oss;
        oss << std::put_time(&tm_val, "%Y-%m-%d %H:%M:%S");
        return oss.str();
    } catch (...) {
        return {};
    }
}

std::vector<fs::path> discover_recent_log_files(const std::vector<fs::path>& app_roots,
                                                std::string_view primary_target,
                                                std::string_view requested_path) {
    struct Candidate {
        fs::path path;
        bool primary_hit = false;
        fs::file_time_type mtime;
    };
    const std::string primary_low = ascii_lower(primary_target);
    std::vector<Candidate> candidates;
    std::set<std::string> seen_dirs;

    auto scan_log_dir = [&](const fs::path& dir) {
        std::error_code ec;
        if (dir.empty() || !fs::is_directory(dir, ec)) return;
        const std::string key = normalize_path_for_match(dir);
        if (!seen_dirs.insert(key).second) return;
        if (is_sensitive_host_path(dir)) return;

        for (const auto& entry : fs::directory_iterator(dir, fs::directory_options::skip_permission_denied, ec)) {
            if (ec) break;
            std::error_code st_ec;
            if (!entry.is_regular_file(st_ec) || entry.is_symlink(st_ec)) continue;
            const fs::path p = entry.path();
            if (!is_allowed_log_extension(p) || is_sensitive_host_path(p)) continue;
            const auto mt = entry.last_write_time(st_ec);
            if (!st_ec) {
                const bool phit = !primary_low.empty() && normalize_path_for_match(p).find(primary_low) != std::string::npos;
                candidates.push_back({p, phit, mt});
            }
        }
    };

    for (const auto& root : app_roots) {
        if (root.empty()) continue;
        for (const wchar_t* sub : {L"guiLogs", L"logs", L"log", L"Log", L"Logs"}) {
            scan_log_dir(root / sub);
        }

    }

    std::sort(candidates.begin(), candidates.end(), [](const Candidate& a, const Candidate& b) {
        if (a.primary_hit != b.primary_hit) return a.primary_hit > b.primary_hit;
        return a.mtime > b.mtime;
    });

    std::vector<fs::path> result;
    std::set<std::string> seen_files;
    const auto requested = requested_path.empty() ? std::string{} : normalize_path_for_match(utf8_to_path(requested_path));
    for (const auto& c : candidates) {
        const std::string key = normalize_path_for_match(c.path);
        if ((!requested.empty() && key != requested) || !seen_files.insert(key).second) continue;
        result.push_back(c.path);
        if (result.size() >= 2) break;
    }
    return result;
}

} // namespace

bool is_sensitive_host_path(const fs::path& path) {
    if (path.empty()) return false;
    const std::string norm = normalize_path_for_match(path);
    const std::string fname = ascii_lower(path_to_utf8(path.filename()));
    const std::string ext = ascii_lower(path_to_utf8(path.extension()));

    // High-risk directories (credentials, browser profiles, SSH/cloud keys, wallets, proxy node DBs/configs)
    static constexpr std::string_view blocked_segments[] = {
        "/.ssh/", "/.gnupg/", "/.aws/", "/.kube/", "/.azure/", "/.gcloud/",
        "/chrome/user data/", "/edge/user data/", "/brave-browser/user data/",
        "/firefox/profiles/", "/opera software/", "/vivaldi/user data/",
        "/microsoft/credentials/", "/microsoft/vault/", "/microsoft/protect/",
        "/guiconfigs/", "/binconfigs/", "/profiles/",
        "/metamask/", "/exodus/", "/electrum/", "/ethereum/keystore/", "/solana/",
        "/1password/", "/bitwarden/", "/keepass/", "/lastpass/"
    };
    const std::string padded = "/" + norm + "/";
    for (const auto seg : blocked_segments) {
        if (padded.find(seg) != std::string::npos) return true;
    }

    // High-risk filenames
    static constexpr std::string_view blocked_names[] = {
        ".env", "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa", "known_hosts",
        "cookies", "login data", "web data", "local state", "history",
        "guindb.db", "guinconfig.json", "config.json", "credentials", "credentials.json",
        "secrets.json", "secrets.yaml", "secrets.yml", "auth.json", "tokens.json",
        "wallet.dat", "keychain.db", "ntuser.dat", "sam", "security"
    };
    for (const auto bn : blocked_names) {
        if (fname == bn) return true;
    }
    if (fname.starts_with(".env.") || fname.starts_with("guinconfig.") ||
        fname.starts_with("configtest") || fname.find("secret") != std::string::npos ||
        fname.find("credential") != std::string::npos || fname.find("token") != std::string::npos ||
        fname.find("password") != std::string::npos) {
        return true;
    }

    // High-risk extensions (keys, certificates, databases, vaults)
    static constexpr std::string_view blocked_exts[] = {
        ".pem", ".key", ".pfx", ".p12", ".jks", ".kdbx", ".wallet", ".keystore",
        ".sqlite", ".sqlite3", ".db", ".ldb", ".ppk"
    };
    for (const auto be : blocked_exts) {
        if (ext == be) return true;
    }

    return false;
}

RedactionResult redact_sensitive_text(std::string_view input) {
    RedactionResult res;
    if (input.empty()) return res;

    // Pass 1: PEM private key blocks, proxy share URIs, HTTP(S) subscription/secret URLs, Bearer/Basic/JWT, bare UUIDs
    std::string pass1;
    pass1.reserve(input.size());
    std::size_t i = 0;
    while (i < input.size()) {
        // 1a. PEM private key block
        if (starts_with_ci(input, i, "-----begin ") && input.find("PRIVATE KEY-----", i) != std::string_view::npos) {
            const std::size_t line_end = input.find("PRIVATE KEY-----", i);
            if (line_end - i < 80) {
                const std::size_t end_marker = input.find("-----END ", line_end);
                if (end_marker != std::string_view::npos) {
                    const std::size_t end_close = input.find("-----", end_marker + 9);
                    i = (end_close != std::string_view::npos) ? (end_close + 5) : input.size();
                } else {
                    i = line_end + 16;
                }
                pass1.append("[REDACTED_PRIVATE_KEY]");
                ++res.redacted_count;
                continue;
            }
        }

        // 1b. Proxy node share URIs
        static constexpr std::string_view proxy_schemes[] = {
            "vmess://", "vless://", "trojan://", "ss://", "ssr://",
            "hysteria2://", "hysteria://", "hy2://", "tuic://", "wireguard://", "wg://"
        };
        bool matched_proxy = false;
        for (const auto scheme : proxy_schemes) {
            if (starts_with_ci(input, i, scheme)) {
                std::size_t j = i + scheme.size();
                while (j < input.size() && is_url_char(input[j])) ++j;
                pass1.append("[REDACTED_PROXY_URI]");
                ++res.redacted_count;
                i = j;
                matched_proxy = true;
                break;
            }
        }
        if (matched_proxy) continue;

        // 1c. HTTP(S)/WS(S)/SOCKS URLs (filter userinfo, subscriptions, secret query params)
        if (starts_with_ci(input, i, "https://") || starts_with_ci(input, i, "http://") ||
            starts_with_ci(input, i, "wss://") || starts_with_ci(input, i, "ws://") ||
            starts_with_ci(input, i, "socks5://") || starts_with_ci(input, i, "socks5h://")) {
            std::size_t j = i;
            while (j < input.size() && is_url_char(input[j])) ++j;
            pass1.append(redact_url_in_place(input.substr(i, j - i), res.redacted_count));
            i = j;
            continue;
        }

        // 1d. Bearer / Basic Authorization headers
        if ((starts_with_ci(input, i, "bearer ") || starts_with_ci(input, i, "basic ")) &&
            (i == 0 || !std::isalnum(static_cast<unsigned char>(input[i - 1])))) {
            const std::size_t prefix_len = starts_with_ci(input, i, "bearer ") ? 7U : 6U;
            std::size_t j = i + prefix_len;
            while (j < input.size() && input[j] == ' ') ++j;
            const std::size_t tok_start = j;
            while (j < input.size() && is_token_char(input[j])) ++j;
            if (j - tok_start >= 8) {
                pass1.append(input.substr(i, prefix_len));
                pass1.append("[REDACTED_CREDENTIAL]");
                ++res.redacted_count;
                i = j;
                continue;
            }
        }

        // 1e. JWT tokens (eyJ... . ... . ...)
        if (input.substr(i, 3) == "eyJ" && (i == 0 || !std::isalnum(static_cast<unsigned char>(input[i - 1])))) {
            std::size_t j = i;
            int dots = 0;
            while (j < input.size() && (std::isalnum(static_cast<unsigned char>(input[j])) ||
                                        input[j] == '-' || input[j] == '_' || input[j] == '.')) {
                if (input[j] == '.') ++dots;
                ++j;
            }
            if (dots == 2 && j - i >= 30) {
                pass1.append("[REDACTED_JWT]");
                ++res.redacted_count;
                i = j;
                continue;
            }
        }

        // 1f. Bare UUIDs (e.g. VMess/VLESS node UUIDs in logs)
        if (is_uuid_at(input, i)) {
            pass1.append("[REDACTED_UUID]");
            ++res.redacted_count;
            i += 36;
            continue;
        }

        pass1.push_back(input[i]);
        ++i;
    }

    // Pass 2: Key=Value or JSON "key": "value" credential fields
    std::string pass2;
    pass2.reserve(pass1.size());
    i = 0;
    while (i < pass1.size()) {
        // Detect identifier or quoted key
        if (pass1[i] == '"' || std::isalpha(static_cast<unsigned char>(pass1[i]))) {
            const bool quoted = (pass1[i] == '"');
            const std::size_t key_start = quoted ? i + 1 : i;
            std::size_t key_end = key_start;
            while (key_end < pass1.size() &&
                   (std::isalnum(static_cast<unsigned char>(pass1[key_end])) ||
                    pass1[key_end] == '_' || pass1[key_end] == '-')) {
                ++key_end;
            }
            const bool valid_key_end = quoted
                ? (key_end < pass1.size() && pass1[key_end] == '"' && key_end > key_start)
                : (key_end > key_start && (i == 0 || (!std::isalnum(static_cast<unsigned char>(pass1[i - 1])) && pass1[i - 1] != '_' && pass1[i - 1] != '-')));

            if (valid_key_end && is_sensitive_kv_key(std::string_view(pass1).substr(key_start, key_end - key_start))) {
                std::size_t after_key = quoted ? key_end + 1 : key_end;
                std::size_t sep = after_key;
                while (sep < pass1.size() && (pass1[sep] == ' ' || pass1[sep] == '\t')) ++sep;
                if (sep < pass1.size() && (pass1[sep] == ':' || pass1[sep] == '=')) {
                    std::size_t val_start = sep + 1;
                    while (val_start < pass1.size() && (pass1[val_start] == ' ' || pass1[val_start] == '\t')) ++val_start;
                    if (val_start < pass1.size()) {
                        if (pass1[val_start] == '"' || pass1[val_start] == '\'') {
                            const char q = pass1[val_start];
                            std::size_t val_end = val_start + 1;
                            while (val_end < pass1.size() && pass1[val_end] != q && pass1[val_end] != '\n' && pass1[val_end] != '\r') {
                                if (pass1[val_end] == '\\' && val_end + 1 < pass1.size()) val_end += 2;
                                else ++val_end;
                            }
                            if (val_end < pass1.size() && pass1[val_end] == q) {
                                const std::string_view val = std::string_view(pass1).substr(val_start + 1, val_end - val_start - 1);
                                if (!val.empty() && !val.starts_with("[REDACTED")) {
                                    pass2.append(pass1.substr(i, val_start + 1 - i));
                                    pass2.append("[REDACTED]");
                                    pass2.push_back(q);
                                    ++res.redacted_count;
                                    i = val_end + 1;
                                    continue;
                                }
                            }
                        } else {
                            std::size_t val_end = val_start;
                            while (val_end < pass1.size() && !std::isspace(static_cast<unsigned char>(pass1[val_end])) &&
                                   pass1[val_end] != ',' && pass1[val_end] != ';' && pass1[val_end] != '}' && pass1[val_end] != ']') {
                                ++val_end;
                            }
                            const std::string_view val = std::string_view(pass1).substr(val_start, val_end - val_start);
                            if (!val.empty() && !val.starts_with("[REDACTED") && val != "null" && val != "false" && val != "true") {
                                pass2.append(pass1.substr(i, val_start - i));
                                pass2.append("[REDACTED]");
                                ++res.redacted_count;
                                i = val_end;
                                continue;
                            }
                        }
                    }
                }
            }
        }
        pass2.push_back(pass1[i]);
        ++i;
    }

    res.text = std::move(pass2);
    return res;
}

Json inspect_single_log_file(const fs::path& path, int max_lines) {
    const int capped_lines = std::clamp(max_lines, 1, 80);
    if (path.empty() || !path.is_absolute()) {
        return O{{"ok", false}, {"blocked", true}, {"error", "日志路径必须为绝对路径"}};
    }
    if (is_sensitive_host_path(path)) {
        return O{{"ok", false}, {"blocked", true}, {"path", path_to_utf8(path)},
                 {"error", "路径命中本地敏感凭据/节点配置黑名单，只读诊断探针已拒绝读取"}};
    }
    if (!is_allowed_log_extension(path)) {
        return O{{"ok", false}, {"blocked", true}, {"path", path_to_utf8(path)},
                 {"error", "只读日志探针仅允许读取 .log / .txt / .jsonl / .out 日志文件"}};
    }
    constexpr std::uintmax_t max_tail_bytes = 65536;
    std::uintmax_t start_offset = 0;
    std::string raw;
    std::error_code ec;
#ifdef _WIN32
    const auto expected = path.lexically_normal().wstring();
    const auto drive = path.root_name().wstring();
    if (drive.size() != 2 || drive[1] != L':') {
        return O{{"ok", false}, {"blocked", true}, {"error", "仅允许读取本机日志"}};
    }
    struct LogHandle {
        HANDLE value;
        ~LogHandle() { if (value != INVALID_HANDLE_VALUE) CloseHandle(value); }
    } file{CreateFileW(expected.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                       nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, nullptr)};
    if (file.value == INVALID_HANDLE_VALUE) {
        return O{{"ok", false}, {"error", "无法打开日志文件"}};
    }
    BY_HANDLE_FILE_INFORMATION info{};
    std::wstring final_path(32768, L'\0');
    const DWORD count = GetFinalPathNameByHandleW(file.value, final_path.data(),
                                                  static_cast<DWORD>(final_path.size()), FILE_NAME_NORMALIZED);
    if (!count || count >= final_path.size() || GetFileType(file.value) != FILE_TYPE_DISK ||
        !GetFileInformationByHandle(file.value, &info) ||
        (info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) ||
        info.nNumberOfLinks != 1) {
        return O{{"ok", false}, {"blocked", true}, {"error", "日志文件类型或链接状态不受支持"}};
    }
    final_path.resize(count);
    if (final_path.starts_with(LR"(\\?\)")) final_path.erase(0, 4);
    if (CompareStringOrdinal(final_path.c_str(), -1, expected.c_str(), -1, TRUE) != CSTR_EQUAL ||
        is_sensitive_host_path(fs::path(final_path))) {
        return O{{"ok", false}, {"blocked", true}, {"error", "日志实际路径与允许路径不一致"}};
    }
    LARGE_INTEGER size{};
    if (!GetFileSizeEx(file.value, &size) || size.QuadPart < 0) {
        return O{{"ok", false}, {"error", "无法获取日志文件大小"}};
    }
    const auto file_size = static_cast<std::uint64_t>(size.QuadPart);
    const auto tail_size = std::min<std::uintmax_t>(file_size, max_tail_bytes);
    start_offset = file_size - tail_size;
    LARGE_INTEGER offset{};
    offset.QuadPart = static_cast<LONGLONG>(start_offset);
    raw.resize(static_cast<std::size_t>(tail_size));
    DWORD bytes_read = 0;
    if (!SetFilePointerEx(file.value, offset, nullptr, FILE_BEGIN) ||
        !ReadFile(file.value, raw.data(), static_cast<DWORD>(raw.size()), &bytes_read, nullptr)) {
        return O{{"ok", false}, {"error", "无法读取日志尾部"}};
    }
    raw.resize(bytes_read);
#else
    if (!fs::is_regular_file(path, ec) || fs::canonical(path, ec) != path.lexically_normal() || ec) {
        return O{{"ok", false}, {"blocked", true}, {"error", "日志实际路径与允许路径不一致"}};
    }
    const auto file_size = fs::file_size(path, ec);
    if (ec) return O{{"ok", false}, {"error", "无法获取日志文件大小"}};
    const auto tail_size = std::min(file_size, max_tail_bytes);
    start_offset = file_size - tail_size;
    std::ifstream file(path, std::ios::binary);
    if (!file) return O{{"ok", false}, {"error", "无法打开日志文件"}};
    file.seekg(static_cast<std::streamoff>(start_offset), std::ios::beg);
    raw.resize(static_cast<std::size_t>(tail_size));
    file.read(raw.data(), static_cast<std::streamsize>(raw.size()));
    raw.resize(static_cast<std::size_t>(file.gcount()));
#endif
    if (raw.find('\0') != raw.npos) {
        return O{{"ok", false}, {"blocked", true}, {"error", "只读探针只处理 UTF-8 文本日志"}};
    }

    // Drop partial first line if we started mid-file
    if (start_offset > 0) {
        const std::size_t nl = raw.find('\n');
        if (nl != std::string::npos) raw.erase(0, nl + 1);
    }

    // Split lines & strip CR
    std::vector<std::string> lines;
    std::size_t pos = 0;
    while (pos < raw.size()) {
        std::size_t nl = raw.find('\n', pos);
        if (nl == std::string::npos) nl = raw.size();
        std::string line = raw.substr(pos, nl - pos);
        while (!line.empty() && line.back() == '\r') line.pop_back();
        if (!line.empty()) lines.push_back(std::move(line));
        pos = (nl < raw.size()) ? (nl + 1) : raw.size();
    }

    std::size_t total_redacted = 0;
    A tail_lines;
    const std::size_t tail_begin = (lines.size() > static_cast<std::size_t>(capped_lines))
        ? (lines.size() - static_cast<std::size_t>(capped_lines))
        : 0;
    for (std::size_t idx = tail_begin; idx < lines.size(); ++idx) {
        auto cleaned = redact_sensitive_text(lines[idx]);
        total_redacted += cleaned.redacted_count;
        if (cleaned.text.size() > 600) cleaned.text = cleaned.text.substr(0, 600) + "...";
        tail_lines.emplace_back(std::move(cleaned.text));
    }

    A key_errors;
    for (auto it = lines.rbegin(); it != lines.rend() && key_errors.size() < 20; ++it) {
        if (!is_error_or_warn_line(*it)) continue;
        auto cleaned = redact_sensitive_text(*it);
        total_redacted += cleaned.redacted_count;
        if (cleaned.text.size() > 600) cleaned.text = cleaned.text.substr(0, 600) + "...";
        key_errors.emplace_back(std::move(cleaned.text));
    }
    std::reverse(key_errors.begin(), key_errors.end());

    const auto mtime = fs::last_write_time(path, ec);
    return O{
        {"ok", true},
        {"path", path_to_utf8(path)},
        {"sizeBytes", static_cast<double>(file_size)},
        {"modifiedAt", ec ? std::string{} : format_file_time(mtime)},
        {"sampledLines", static_cast<double>(lines.size())},
        {"redactedCount", static_cast<double>(total_redacted)},
        {"localRedactionApplied", true},
        {"keyErrorLines", std::move(key_errors)},
        {"tailLines", std::move(tail_lines)}
    };
}

Json run_windows_host_inspect(const HostInspectRequest& req) {
    std::set<std::string> wanted;
    if (req.checks.empty()) {
        wanted = {"software", "processes", "ports", "system_proxy", "logs"};
    } else {
        for (const auto& c : req.checks) {
            const std::string lc = ascii_lower(c);
            if (lc == "software" || lc == "processes" || lc == "ports" || lc == "system_proxy" || lc == "logs") {
                wanted.insert(lc);
            }
        }
        if (wanted.empty()) wanted = {"software", "processes", "ports", "system_proxy", "logs"};
    }

    const int capped_lines = std::clamp(req.log_lines, 1, 80);
    const std::vector<std::string> keywords = expand_target_keywords(req.target);

    O report;
    report["ok"] = true;
    report["probeType"] = "windows_structured_readonly";
    report["target"] = req.target;
    report["arbitraryShellUsed"] = false;
    report["capabilities"] = O{
        {"windowsReadOnlyInspect", true},
        {"windowsGuiControl", false},
        {"arbitraryPowershell", false},
        {"localRedactionEnforced", true},
        {"guiNotice", "当前不具备 Windows GUI 键鼠控制能力，无法代点本机软件界面中的按钮（如真连接延迟测试）。"}
    };

#ifndef _WIN32
    report["ok"] = false;
    report["error"] = "当前运行环境非 Windows 宿主机";
    return report;
#else
    std::size_t total_redactions = 0;

    // 1. Processes & versions
    const auto all_procs = enumerate_processes();
    std::unordered_map<DWORD, const ProcessInfo*> pid_map;
    for (const auto& p : all_procs) pid_map[p.pid] = &p;

    std::vector<ProcessInfo> matched_procs;
    std::set<DWORD> matched_pids;
    std::vector<fs::path> discovered_app_roots;
    std::set<std::string> seen_roots;
    const auto target_name = ascii_lower(req.target);

    for (auto p : all_procs) {
        const bool hit = keywords.empty() ? false : process_matches_keywords(p.name, p.path, keywords);
        if (!hit) continue;
        if (!p.path.empty()) {
            const fs::path exe_p = utf8_to_path(p.path);
            p.version = query_pe_file_version(exe_p);
            const fs::path dir = exe_p.parent_path();
            const auto exe_name = ascii_lower(path_to_utf8(exe_p.filename()));
            const auto exe_stem = ascii_lower(path_to_utf8(exe_p.stem()));
            if (!dir.empty() && (target_name == exe_name || target_name == exe_stem)) {
                const std::string rkey = normalize_path_for_match(dir);
                if (seen_roots.insert(rkey).second) discovered_app_roots.push_back(dir);
            }
        }
        matched_pids.insert(p.pid);
        matched_procs.push_back(std::move(p));
    }

    if (wanted.contains("processes") || wanted.contains("software")) {
        A proc_arr;
        A sw_arr;
        std::set<std::string> seen_exe;
        for (const auto& p : matched_procs) {
            proc_arr.emplace_back(O{
                {"name", p.name},
                {"pid", static_cast<double>(p.pid)},
                {"parentPid", static_cast<double>(p.ppid)},
                {"path", p.path},
                {"fileVersion", p.version}
            });
            const std::string ekey = ascii_lower(p.path.empty() ? p.name : p.path);
            if (seen_exe.insert(ekey).second) {
                O sw_item{
                    {"name", p.name},
                    {"executablePath", p.path},
                    {"version", p.version.empty() ? std::string("未写入 PE 版本字段") : p.version},
                    {"running", true}
                };
                if (!p.path.empty()) {
                    const fs::path dir = utf8_to_path(p.path).parent_path();
                    sw_item["installDir"] = path_to_utf8(dir);
                    std::error_code ec;
                    sw_item["hasGuiLogsDir"] = fs::is_directory(dir / L"guiLogs", ec);
                    sw_item["hasLogsDir"] = fs::is_directory(dir / L"logs", ec) || fs::is_directory(dir / L"log", ec);
                }
                sw_arr.emplace_back(std::move(sw_item));
            }
        }
        if (wanted.contains("processes")) report["processes"] = std::move(proc_arr);
        if (wanted.contains("software")) report["software"] = std::move(sw_arr);
    }

    // 2. System Proxy (read-only HKCU Internet Settings)
    std::vector<std::uint16_t> proxy_ports;
    O sys_proxy;
    if (wanted.contains("system_proxy") || wanted.contains("ports")) {
        HKEY hkey = nullptr;
        bool proxy_enable = false;
        std::string proxy_server, proxy_override, pac_url;
        if (RegOpenKeyExW(HKEY_CURRENT_USER,
                          L"Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
                          0, KEY_READ, &hkey) == ERROR_SUCCESS) {
            proxy_enable = reg_read_dword(hkey, L"ProxyEnable", 0) != 0;
            proxy_server = reg_read_string(hkey, L"ProxyServer");
            proxy_override = reg_read_string(hkey, L"ProxyOverride");
            pac_url = reg_read_string(hkey, L"AutoConfigURL");
            RegCloseKey(hkey);
        }
        auto red_server = redact_sensitive_text(proxy_server);
        auto red_pac = redact_sensitive_text(pac_url);
        total_redactions += red_server.redacted_count + red_pac.redacted_count;
        proxy_ports = extract_ports_from_proxy_server(proxy_server);

        sys_proxy = O{
            {"enabled", proxy_enable},
            {"proxyServer", red_server.text},
            {"proxyOverride", proxy_override},
            {"autoConfigUrl", red_pac.text}
        };
    }

    // 3. Listening ports correlated to matched processes & system proxy ports
    if (wanted.contains("ports") || wanted.contains("system_proxy")) {
        const auto all_ports = enumerate_listening_ports();
        std::set<std::uint16_t> common_proxy_ports{1080, 10808, 10809, 10810, 10811, 2080, 2081, 7890, 7891, 7897, 8080, 8888, 9090};
        for (const auto pp : proxy_ports) common_proxy_ports.insert(pp);

        A matched_ports;
        std::map<std::uint16_t, std::string> proxy_port_owners;
        std::set<std::string> dedup_port;
        for (const auto& pe : all_ports) {
            const bool pid_hit = matched_pids.contains(pe.pid);
            const bool proxy_port_hit = std::find(proxy_ports.begin(), proxy_ports.end(), pe.port) != proxy_ports.end();
            const bool common_hit = keywords.empty() && common_proxy_ports.contains(pe.port);

            std::string pname;
            std::string ppath;
            if (const auto it = pid_map.find(pe.pid); it != pid_map.end() && it->second) {
                pname = it->second->name;
                ppath = it->second->path;
            }
            if (proxy_port_hit && pe.protocol.starts_with("tcp")) {
                proxy_port_owners[pe.port] = pname.empty() ? ("PID " + std::to_string(pe.pid)) : (pname + " (PID " + std::to_string(pe.pid) + ")");
            }
            if (!pid_hit && !proxy_port_hit && !common_hit) continue;
            const std::string dkey = pe.protocol + ":" + pe.address + ":" + std::to_string(pe.port) + ":" + std::to_string(pe.pid);
            if (!dedup_port.insert(dkey).second) continue;
            matched_ports.emplace_back(O{
                {"protocol", pe.protocol},
                {"address", pe.address},
                {"port", static_cast<double>(pe.port)},
                {"pid", static_cast<double>(pe.pid)},
                {"processName", pname},
                {"processPath", ppath},
                {"matchesSystemProxyPort", proxy_port_hit}
            });
            if (matched_ports.size() >= 64) break;
        }
        if (wanted.contains("ports")) report["listeningPorts"] = std::move(matched_ports);
        if (wanted.contains("system_proxy")) {
            A port_checks;
            for (const auto pp : proxy_ports) {
                const auto it = proxy_port_owners.find(pp);
                port_checks.emplace_back(O{
                    {"port", static_cast<double>(pp)},
                    {"listening", it != proxy_port_owners.end()},
                    {"owner", it != proxy_port_owners.end() ? it->second : std::string("无进程监听该端口")}
                });
            }
            sys_proxy["portReachability"] = std::move(port_checks);
            report["systemProxy"] = std::move(sys_proxy);
        }
    }

    // 4. Redacted Log Summary
    if (wanted.contains("logs")) {
        A log_items;
        const auto recent_logs = discover_recent_log_files(discovered_app_roots, req.target, req.log_path);
        if (recent_logs.empty() && !req.log_path.empty()) {
            log_items.emplace_back(O{{"ok", false}, {"blocked", true},
                                     {"error", "指定文件不在目标软件已识别的日志目录中"}});
        }
        for (const auto& path : recent_logs) {
            auto one = inspect_single_log_file(path, capped_lines);
            if (const auto* rc = one.find("redactedCount"); rc && rc->is_number()) {
                total_redactions += static_cast<std::size_t>(rc->as_number());
            }
            log_items.push_back(std::move(one));
        }
        report["logs"] = std::move(log_items);
    }

    report["redaction"] = O{
        {"localOnlyFiltered", true},
        {"redactedCount", static_cast<double>(total_redactions)},
        {"sensitiveConfigFilesSkipped", true},
        {"policy", "订阅链接、节点分享 URI、UUID、认证字段、Cookie 与私钥已在本地过滤，节点数据库/配置文件禁止直接读取。"}
    };
    return report;
#endif
}

Json run_windows_host_inspect_json(const Json& args) {
    HostInspectRequest req;
    if (args.is_object()) {
        if (const auto* t = args.find("target"); t && t->is_string()) req.target = t->as_string();
        if (const auto* lp = args.find("logPath"); lp && lp->is_string()) req.log_path = lp->as_string();
        if (const auto* ll = args.find("logLines"); ll && ll->is_number()) req.log_lines = static_cast<int>(ll->as_number());
        if (const auto* ch = args.find("checks"); ch && ch->is_array()) {
            for (const auto& item : ch->as_array()) {
                if (item.is_string()) req.checks.push_back(item.as_string());
            }
        }
    }
    return run_windows_host_inspect(req);
}

} // namespace dimension
