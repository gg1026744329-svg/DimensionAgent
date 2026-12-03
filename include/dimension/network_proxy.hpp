#pragma once

#include "dimension/json.hpp"

#include <cstdint>
#include <filesystem>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <winhttp.h>
#endif

namespace dimension {

// Global network proxy configuration persisted in DimensionAgent metadata.
// mode:
//   "auto"   - Automatically detect and distribute the Windows system / OS proxy settings.
//   "global" - Force all network traffic and child CLI processes through custom proxy_url.
//   "none"   - Direct connection; explicitly bypass system proxy and clear proxy env vars.
struct NetworkProxySettings {
    std::string mode = "auto";
    std::string proxy_url;                              // Used when mode == "global"
    std::string bypass = "localhost,127.0.0.1,::1";     // Comma/semicolon separated no-proxy hosts
    bool apply_to_sandbox = true;                       // Forward reachable (non-loopback) proxy into WSL sandbox

    Json to_json() const;
    static NetworkProxySettings from_json(const Json& j);
};

// Probe and latency benchmark result for a single proxy candidate.
struct ProxyCandidateProbe {
    std::string proxy_url;       // e.g. "http://127.0.0.1:10808"
    std::string protocol;        // "http" | "https" | "socks5"
    std::string source;          // "windows-system" | "windows-registry" | "environment" | "local-probe" | "custom"
    bool port_alive = false;     // Local/remote proxy port answered protocol handshake
    bool reachable = false;      // End-to-end probe through proxy succeeded
    int latency_ms = -1;         // Measured end-to-end latency in milliseconds (-1 when unreachable)
    std::string test_target;     // Target used for benchmark (e.g. "cp.cloudflare.com:80")
    std::string error;           // Concise Chinese reason if unreachable

    Json to_json() const;
};

// Snapshot of the computer's OS proxy configuration (Windows Internet Settings / WinHTTP / Env / Local probe + latency).
struct SystemProxyInfo {
    bool enabled = false;
    bool auto_detect = false;
    std::string auto_config_url; // PAC URL if configured
    std::string source;          // "windows-system" | "windows-registry" | "windows-pac" | "environment" | "local-probe" | "none"
    std::string proxy_url;       // Primary normalized URL (e.g. "http://127.0.0.1:10808")
    std::string http_proxy;
    std::string https_proxy;
    std::string bypass;
    std::vector<std::string> detected_local_proxies; // Active local proxies verified by HTTP CONNECT / SOCKS5 handshake
    std::vector<ProxyCandidateProbe> proxy_candidates; // Ranked candidate proxies with live latency test results
    std::string best_proxy_url;  // Fastest reachable proxy selected automatically
    int best_proxy_latency_ms = -1;
    bool direct_domestic_ok = false;
    int direct_domestic_latency_ms = -1;
    bool direct_overseas_ok = false;
    int direct_overseas_latency_ms = -1;
    bool latency_tested = false;

    Json to_json() const;
};

// Intelligent routing decision for a target URL in "auto" proxy mode.
enum class AutoRouteDecision {
    Direct,          // Definitely direct (loopback, private IP, domestic direct, user bypass, or learned direct)
    Proxy,           // Definitely needs proxy (known overseas domain or learned unreachable directly)
    TryDirectFirst   // Unknown third-party host: try direct first, automatically fall back to proxy & remember if blocked
};

// Resolved runtime proxy decision used across WinHTTP, host CLIs, downloaders, and WSL sandbox.
struct ResolvedNetworkProxy {
    std::string mode = "auto";           // "auto" | "global" | "none"
    bool use_proxy = false;
    bool use_winhttp_auto = false;       // True when mode == "auto" and Windows WinHTTP automatic proxy handles it
    std::string active_proxy_url;        // Normalized URL for curl / env vars (e.g. "http://127.0.0.1:10808")
    std::string winhttp_proxy_spec;      // WinHTTP lpszProxy syntax (e.g. "127.0.0.1:10808")
    std::string winhttp_bypass_spec;     // WinHTTP lpszProxyBypass syntax (semicolon separated + <local>)
    std::string no_proxy_csv;            // Standard comma-separated NO_PROXY list
    std::string sandbox_proxy_url;       // Reachable proxy URL safe to inject into WSL NAT sandbox (empty if loopback)
    std::string summary;                 // Concise Chinese summary for UI display
    SystemProxyInfo system_info;

    Json to_json() const;
};

// Normalizes user-entered or OS-reported proxy strings into a clean URL (e.g. "127.0.0.1:10808" -> "http://127.0.0.1:10808").
// Also parses Windows multi-protocol ProxyServer strings ("http=127.0.0.1:7890;https=127.0.0.1:7890").
std::string normalize_proxy_url(std::string_view raw);

// Validates a proxy URL for "global" mode; returns empty string if valid, otherwise a Chinese error message.
std::string validate_global_proxy_url(std::string_view raw);

// Normalizes a comma/semicolon bypass list into standard NO_PROXY CSV (always ensuring loopback safety).
std::string normalize_no_proxy_csv(std::string_view raw);

// Converts a bypass list to WinHTTP semicolon-separated format with <local>.
std::string to_winhttp_bypass_spec(std::string_view raw_csv);

// Extracts WinHTTP named proxy host:port spec from a normalized proxy URL (empty for unsupported schemes like socks5).
std::string to_winhttp_proxy_spec(std::string_view normalized_url);

// Returns true if the URL host refers to localhost / 127.0.0.1 / ::1 (unreachable directly from WSL2 NAT).
bool is_loopback_proxy_url(std::string_view normalized_url);

// 按目标 URL 或主机名智能判断是否需要走代理：
// - 本地回环、私网 IP、国内直连模型/云服务域名返回 false（直连）
// - 海外主流模型、AI 聚合与代码平台域名返回 true（需要代理）
bool url_requires_proxy(std::string_view url_or_host);

// 判断目标 URL 或主机名是否明确属于本地回环/私网 IP/国内直连白名单（自适应模式下强制直连，绕过代理）。
bool url_prefers_direct(std::string_view url_or_host);

// 判断目标 URL 或主机名是否命中用户配置的 bypass 绕过规则。
bool url_matches_bypass(std::string_view url_or_host, std::string_view bypass_csv);

// 自动代理模式下的按目标智能路由决策：
// - 回环/私网/国内直连/用户 bypass/已学习可直连 -> Direct
// - 海外需代理名单/已学习直连受阻 -> Proxy
// - 未知第三方域名 -> TryDirectFirst（优先直连，若连接失败/超时再自动切代理并记忆）
AutoRouteDecision decide_auto_proxy_route(std::string_view target_url,
                                          std::string_view bypass_csv = "");

// 记录未知域名在自动代理模式下的实测结果（true=需要代理，false=可直接直连），缓存 10 分钟。
void record_auto_proxy_host_outcome(std::string_view target_url, bool requires_proxy);

// 清空已学习的域名路由缓存（代理配置切换或强制重新测速时调用）。
void clear_auto_proxy_route_cache();

// 对单个代理地址进行真实端到端连通性与延迟测试（支持 http/https/socks5/socks5h，可自定义测速目标，默认外网 204 端点）。
ProxyCandidateProbe benchmark_single_proxy(std::string_view proxy_url,
                                           std::string_view source = "custom",
                                           int timeout_ms = 2200,
                                           std::string_view target_host = "",
                                           int target_port = 0);

// 自动识别系统与本机全部可用代理，并对所有候选代理与直连基准执行并发延迟测试，自动按延迟择优。
SystemProxyInfo probe_network_proxy_with_latency(const std::vector<std::string>& extra_candidates = {},
                                                 bool force_refresh = true);

// 按 Code CLI 引擎与可选 provider_hint / base_url 智能判断是否需要走代理：
// - 非空 base_url 优先以 url_requires_proxy(base_url) 判定
// - 海外原生 CLI（codex / claude-code / gemini-cli / antigravity）返回 true
// - 国内原生 CLI（deepseek-harness / kimi-code / qwen-code）默认返回 false（除非 provider_hint 显式指向海外）
// - 多源聚合 CLI（hermes / opencode）按 provider_hint 区分国内/海外，默认返回 true
bool cli_engine_requires_proxy(std::string_view engine_id,
                               std::string_view provider_hint = "",
                               std::string_view base_url = "");

// 返回当前线程是否激活了独立的 Bot 代理覆盖（ScopedBotProxyOverride）。
bool has_active_bot_proxy_override();

// Concurrently probes localhost candidate proxy ports (priority_urls first, then common desktop proxy ports)
// using fast protocol-level HTTP CONNECT and SOCKS5 handshakes so non-proxy web servers are never misidentified.
std::vector<std::string> probe_active_local_proxies(const std::vector<std::string>& priority_urls = {},
                                                    bool force_refresh = false);

// Probes the computer's current OS proxy settings (Windows Internet Settings registry, WinHTTP IE config,
// env fallback, and active local proxy auto-detection).
SystemProxyInfo detect_system_proxy_info(bool force_probe = false);

// Pure resolver (testable without touching global state or real registry).
ResolvedNetworkProxy resolve_network_proxy(const NetworkProxySettings& settings,
                                           const SystemProxyInfo& system_info);

// Global process-wide configuration accessors (thread-safe).
NetworkProxySettings get_network_proxy_settings();
ResolvedNetworkProxy resolve_active_network_proxy();
std::uint64_t network_proxy_generation();

// Applies new global proxy settings, increments generation (triggering WinHTTP session hot-reload),
// synchronizes the current process's HTTP_PROXY / HTTPS_PROXY / ALL_PROXY / NO_PROXY environment variables,
// and ensures/stops the built-in WSL loopback proxy bridge as needed.
ResolvedNetworkProxy apply_network_proxy_settings(const NetworkProxySettings& settings,
                                                  bool force_probe = false);

// Registers the WSL executable & sandbox distribution so loopback host proxies (e.g. 127.0.0.1:10808)
// are transparently bridged into WSL2 NAT via a stdio-multiplexed tunnel without firewall/Allow-LAN changes.
void configure_network_proxy_sandbox(const std::filesystem::path& wsl_executable,
                                     const std::string& sandbox_distribution);

// Cleanly stops the built-in WSL proxy bridge (called on application shutdown; also covered by static destructor).
void shutdown_network_proxy_bridge();

// Builds environment variable overrides for child host CLI processes.
// When mode == "none" (or no proxy active), entries carry empty values so build_environment_block removes/clears them.
std::vector<std::pair<std::string, std::string>> build_host_proxy_env_overrides();

// 按目标 Code CLI 引擎自适应构建宿主机代理环境变量（纯函数版本，便于单测）。
std::vector<std::pair<std::string, std::string>> build_host_proxy_env_overrides_for_cli(
    const NetworkProxySettings& settings,
    const SystemProxyInfo& system_info,
    std::string_view engine_id,
    std::string_view provider_hint = "",
    std::string_view base_url = "");

// 按目标 Code CLI 引擎自适应构建宿主机代理环境变量（读取全局设置与当前活跃系统/本机代理）。
std::vector<std::pair<std::string, std::string>> build_host_proxy_env_overrides_for_cli(
    std::string_view engine_id,
    std::string_view provider_hint = "",
    std::string_view base_url = "");

// Builds environment variable overrides safe to pass into WSL Bubblewrap sandbox (--setenv).
std::vector<std::pair<std::string, std::string>> build_sandbox_proxy_env_overrides();

#ifdef _WIN32
// Opens a WinHTTP session configured according to the currently active global/auto/none proxy policy
// (or a thread-local per-Bot pinned proxy override when executing on behalf of an Isolated Bot Pool member).
HINTERNET open_configured_winhttp_session(const wchar_t* user_agent, DWORD flags);

// 按目标 URL 打开自适应配置的 WinHTTP 会话：
// - mode == "none" 强制直连；mode == "global" 沿用全局代理
// - mode == "auto" 时，国内直连/回环/私网/用户绕过/可直连未知域名优先直连，
//   海外需代理目标或直连受阻回退（prefer_proxy_fallback=true）自动接入延迟最低的可用代理
HINTERNET open_configured_winhttp_session_for_url(const wchar_t* user_agent,
                                                  DWORD flags,
                                                  std::string_view target_url,
                                                  bool force_probe = false,
                                                  bool prefer_proxy_fallback = false);
#endif

// Thread-local RAII proxy override for Isolated Bot Pool HTTP requests (e.g., model API calls).
// Never touches global proxy state; non-isolated Bots never activate this guard.
class ScopedBotProxyOverride {
public:
    ScopedBotProxyOverride(bool active,
                           std::string egress_mode,
                           std::string proxy_url,
                           bool fail_closed = true);
    ~ScopedBotProxyOverride();
    ScopedBotProxyOverride(const ScopedBotProxyOverride&) = delete;
    ScopedBotProxyOverride& operator=(const ScopedBotProxyOverride&) = delete;

private:
    bool active_ = false;
    bool prev_active_ = false;
    std::string prev_mode_;
    std::string prev_url_;
    bool prev_fail_closed_ = true;
};

} // namespace dimension
