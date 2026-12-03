#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#endif

#include "dimension/network_proxy.hpp"

#include <cstdlib>
#include <iostream>
#include <string>
#include <thread>

using namespace dimension;

namespace {

int g_checks = 0;

void check(bool cond, const char* msg) {
    ++g_checks;
    if (!cond) {
        std::cerr << "FAIL: " << msg << "\n";
        std::exit(1);
    }
}

} // namespace

int main() {
    // 1. Proxy URL normalization & validation
    check(normalize_proxy_url("127.0.0.1:10808") == "http://127.0.0.1:10808",
          "Bare host:port normalizes to http://");
    check(normalize_proxy_url("http=127.0.0.1:7890;https=127.0.0.1:7891") == "http://127.0.0.1:7891",
          "Windows multi-protocol ProxyServer prefers https endpoint");
    check(normalize_proxy_url("socks5://127.0.0.1:10808/") == "socks5://127.0.0.1:10808",
          "Trailing slash stripped cleanly");
    check(validate_global_proxy_url("http://127.0.0.1:10808").empty(),
          "Valid HTTP proxy URL passes validation");
    check(validate_global_proxy_url("127.0.0.1:7890").empty(),
          "Bare host:port passes validation");
    check(validate_global_proxy_url("socks5://192.168.1.10:1080").empty(),
          "Valid SOCKS5 proxy URL passes validation");
    check(!validate_global_proxy_url("").empty(),
          "Empty global proxy URL rejected");
    check(!validate_global_proxy_url("ftp://127.0.0.1:21").empty(),
          "Unsupported scheme rejected");
    check(!validate_global_proxy_url("http://127.0.0.1").empty(),
          "Missing port rejected");
    check(!validate_global_proxy_url("http://127.0.0.1:99999").empty(),
          "Out-of-range port rejected");

    // 2. Bypass list & WinHTTP spec helpers
    const std::string csv = normalize_no_proxy_csv("*.local;10.0.0.1, localhost");
    check(csv.find("localhost") != std::string::npos && csv.find("127.0.0.1") != std::string::npos &&
          csv.find("::1") != std::string::npos && csv.find("*.local") != std::string::npos &&
          csv.find("10.0.0.1") != std::string::npos,
          "normalize_no_proxy_csv preserves custom hosts and enforces loopback safety");
    const std::string wh_bypass = to_winhttp_bypass_spec(csv);
    check(wh_bypass.find("<local>") != std::string::npos && wh_bypass.find(';') != std::string::npos &&
          wh_bypass.find("[::1]") != std::string::npos && wh_bypass.find(";::1;") == std::string::npos,
          "to_winhttp_bypass_spec formats semicolon list with <local> and bracketed [::1] for WinHTTP");
    check(to_winhttp_proxy_spec("http://127.0.0.1:10808") == "127.0.0.1:10808",
          "to_winhttp_proxy_spec extracts host:port for HTTP proxy");
    check(to_winhttp_proxy_spec("socks5://127.0.0.1:10808").empty(),
          "to_winhttp_proxy_spec safely skips unsupported socks5 scheme for WinHTTP");
    check(is_loopback_proxy_url("http://127.0.0.1:10808") && is_loopback_proxy_url("http://localhost:7890"),
          "Loopback proxy URLs accurately detected");
    check(!is_loopback_proxy_url("http://192.168.1.8:7890"),
          "LAN proxy URLs recognized as reachable from WSL sandbox");

    // 3. Resolution across auto / global / none modes
    SystemProxyInfo sys_on;
    sys_on.enabled = true;
    sys_on.source = "windows-system";
    sys_on.proxy_url = "http://127.0.0.1:10808";
    sys_on.http_proxy = sys_on.proxy_url;
    sys_on.https_proxy = sys_on.proxy_url;
    sys_on.bypass = "localhost,127.0.0.1,::1";

    {
        NetworkProxySettings s;
        s.mode = "auto";
        const auto r = resolve_network_proxy(s, sys_on);
        check(r.mode == "auto" && r.use_proxy && r.use_winhttp_auto &&
              r.active_proxy_url == "http://127.0.0.1:10808" && r.sandbox_proxy_url.empty(),
              "Auto mode reads Windows system proxy and keeps loopback out of WSL NAT");
    }
    {
        NetworkProxySettings s;
        s.mode = "global";
        s.proxy_url = "http://192.168.1.50:7890";
        s.apply_to_sandbox = true;
        const auto r = resolve_network_proxy(s, sys_on);
        check(r.mode == "global" && r.use_proxy && !r.use_winhttp_auto &&
              r.winhttp_proxy_spec == "192.168.1.50:7890" &&
              r.sandbox_proxy_url == "http://192.168.1.50:7890",
              "Global mode distributes LAN proxy to both WinHTTP and WSL sandbox");
    }
    {
        NetworkProxySettings s;
        s.mode = "none";
        s.proxy_url = "http://192.168.1.50:7890";
        const auto r = resolve_network_proxy(s, sys_on);
        check(r.mode == "none" && !r.use_proxy && !r.use_winhttp_auto &&
              r.active_proxy_url.empty() && r.sandbox_proxy_url.empty(),
              "None mode forces direct connection and clears all active proxies");
    }
    {
        // 3b. Active local proxy auto-detection (e.g. TUN mode where Windows ProxyEnable=0)
        SystemProxyInfo sys_local;
        sys_local.enabled = true;
        sys_local.source = "local-probe";
        sys_local.proxy_url = "http://127.0.0.1:10808";
        sys_local.http_proxy = sys_local.proxy_url;
        sys_local.https_proxy = sys_local.proxy_url;
        sys_local.detected_local_proxies = {"http://127.0.0.1:10808", "http://127.0.0.1:7897"};

        NetworkProxySettings s_auto_local;
        s_auto_local.mode = "auto";
        const auto r_auto = resolve_network_proxy(s_auto_local, sys_local);
        check(r_auto.use_proxy && !r_auto.use_winhttp_auto &&
              r_auto.active_proxy_url == "http://127.0.0.1:10808" &&
              r_auto.winhttp_proxy_spec == "127.0.0.1:10808",
              "Auto mode adopts local-probe proxy via NAMED_PROXY when Windows system proxy is disabled");

        NetworkProxySettings s_glob_auto;
        s_glob_auto.mode = "global";
        s_glob_auto.proxy_url = ""; // Empty URL -> auto-pick detected active local proxy
        const auto r_glob = resolve_network_proxy(s_glob_auto, sys_local);
        check(r_glob.use_proxy && !r_glob.use_winhttp_auto &&
              r_glob.active_proxy_url == "http://127.0.0.1:10808" &&
              r_glob.winhttp_proxy_spec == "127.0.0.1:10808",
              "Global mode with blank URL automatically adopts detected active local proxy");

        NetworkProxySettings s_none_local;
        s_none_local.mode = "none";
        const auto r_none = resolve_network_proxy(s_none_local, sys_local);
        check(!r_none.use_proxy && r_none.active_proxy_url.empty(),
              "None mode strictly ignores local-probe detected proxies");
    }

    // 4. Generation bumps on apply and host env overrides reflect none vs global cleanly
    const auto g0 = network_proxy_generation();
    NetworkProxySettings s_none;
    s_none.mode = "none";
    (void)apply_network_proxy_settings(s_none);
    const auto g1 = network_proxy_generation();
    check(g1 == g0 + 1, "apply_network_proxy_settings bumps generation for hot WinHTTP reload");
    const auto env_none = build_host_proxy_env_overrides();
    bool all_cleared = !env_none.empty();
    for (const auto& [k, v] : env_none) {
        if (!v.empty()) all_cleared = false;
    }
    check(all_cleared, "None mode produces explicit empty proxy overrides to clear inherited env");

    NetworkProxySettings s_global;
    s_global.mode = "global";
    s_global.proxy_url = "http://127.0.0.1:10808";
    (void)apply_network_proxy_settings(s_global);
    const auto env_glob = build_host_proxy_env_overrides();
    bool saw_https = false;
    for (const auto& [k, v] : env_glob) {
        if (k == "HTTPS_PROXY" && v == "http://127.0.0.1:10808") saw_https = true;
    }
    check(saw_https, "Global mode distributes HTTPS_PROXY to child host CLIs");

    // 5. URL-based intelligent proxy detection (overseas vs domestic direct vs local/private)
    check(!url_requires_proxy("") && !url_requires_proxy("   "),
          "Empty URL/host never requires proxy");
    check(!url_requires_proxy("localhost") && !url_requires_proxy("http://localhost:18788/api") &&
          !url_requires_proxy("127.0.0.1") && !url_requires_proxy("http://127.0.0.1:8080/v1") &&
          !url_requires_proxy("::1") && !url_requires_proxy("http://[::1]:10808/v1") &&
          !url_requires_proxy("http://10.0.0.8:8000/v1") &&
          !url_requires_proxy("http://192.168.1.50:11434/v1") &&
          !url_requires_proxy("http://172.16.0.1:8000/v1") &&
          !url_requires_proxy("http://172.31.255.1:8000/v1"),
          "Loopback and RFC1918 private IPs always connect directly");
    check(url_prefers_direct("127.0.0.1") && url_prefers_direct("::1") &&
          url_prefers_direct("http://192.168.1.2:3000") && !url_prefers_direct("http://172.32.0.1/v1"),
          "url_prefers_direct accurately distinguishes private vs public IPv4 ranges");

    // Domestic direct providers (exact & subdomain suffix matching)
    for (const char* dom_url : {
             "https://api.deepseek.com/v1", "deepseek.com",
             "https://api.moonshot.cn/v1", "https://api.kimi.com/coding/v1",
             "https://dashscope.aliyuncs.com/compatible-mode/v1", "https://sub.aliyuncs.com",
             "https://open.bigmodel.cn/api/paas/v4", "https://api.zhipuai.cn/v4",
             "https://ark.cn-beijing.volces.com/api/v3", "https://api.volcengine.com",
             "https://api.siliconflow.cn/v1", "https://qianfan.baidubce.com/v2",
             "https://bucket.bcebos.com", "https://api.tencentcloudapi.com",
             "https://hunyuan.cloud.tencent.com/v1", "https://api.minimax.chat/v1",
             "https://api.minimaxi.com/v1", "https://spark-api-open.xf-yun.com/v1",
             "https://api.baichuan-ai.com/v1", "https://api.stepfun.com/v1",
             "https://api.lingyiwanwu.com/v1", "https://api-inference.modelscope.cn/v1",
             "https://api.01.ai/v1"}) {
        check(!url_requires_proxy(dom_url) && url_prefers_direct(dom_url),
              "Domestic model/cloud endpoint connects directly without proxy");
    }

    // Overseas model, AI aggregator & code platform endpoints
    for (const char* ov_url : {
             "https://api.openai.com/v1", "https://chatgpt.com/backend-api",
             "https://api.anthropic.com/v1/messages", "https://claude.ai",
             "https://generativelanguage.googleapis.com/v1beta",
             "https://cloudcode-pa.googleapis.com", "https://us-central1-aiplatform.googleapis.com",
             "https://www.google.com", "https://api.x.ai/v1",
             "https://openrouter.ai/api/v1", "https://api.groq.com/openai/v1",
             "https://api.perplexity.ai", "https://api.together.xyz/v1",
             "https://api.fireworks.ai/inference/v1", "https://api.mistral.ai/v1",
             "https://api.cohere.com/v2", "https://huggingface.co",
             "https://api.github.com", "https://raw.githubusercontent.com",
             "https://api.githubcopilot.com", "https://copilot.github.com",
             "https://api.cursor.sh", "https://api.replicate.com",
             "https://api.deepinfra.com/v1/openai", "https://api.cerebras.ai/v1",
             "https://api.sambanova.ai/v1", "https://demo.openai.azure.com",
             "https://bedrock-runtime.us-east-1.amazonaws.com", "https://api.cloudflare.com"}) {
        check(url_requires_proxy(ov_url) && !url_prefers_direct(ov_url),
              "Overseas model/platform endpoint is recognized as requiring proxy");
    }
    check(!url_requires_proxy("https://notopenai.com/v1") && !url_prefers_direct("https://notdeepseek.com/v1"),
          "Domain suffix matching enforces dot boundary and avoids partial label collisions");

    // 6. Code CLI engine intelligent proxy classification
    check(cli_engine_requires_proxy("codex") && cli_engine_requires_proxy("claude-code") &&
          cli_engine_requires_proxy("gemini-cli") && cli_engine_requires_proxy("antigravity"),
          "Overseas native Code CLIs require proxy by default");
    check(!cli_engine_requires_proxy("deepseek-harness") &&
          !cli_engine_requires_proxy("kimi-code") &&
          !cli_engine_requires_proxy("qwen-code"),
          "Domestic native Code CLIs connect directly by default");
    check(cli_engine_requires_proxy("deepseek-harness", "openai") &&
          cli_engine_requires_proxy("kimi-code", "anthropic") &&
          cli_engine_requires_proxy("qwen-code", "openrouter"),
          "Domestic Code CLIs switch to proxy when provider_hint explicitly targets overseas");
    check(cli_engine_requires_proxy("hermes") && cli_engine_requires_proxy("opencode") &&
          cli_engine_requires_proxy("hermes", "openrouter") && cli_engine_requires_proxy("opencode", "anthropic/claude-sonnet-4"),
          "Multi-provider aggregator CLIs default to proxy for unknown or overseas providers");
    for (const char* dom_hint : {
             "deepseek", "kimi", "moonshot", "qwen", "dashscope", "zhipu", "glm",
             "bigmodel", "volc", "doubao", "siliconflow", "minimax", "ollama", "local",
             "deepseek/deepseek-reasoner"}) {
        check(!cli_engine_requires_proxy("hermes", dom_hint) &&
              !cli_engine_requires_proxy("opencode", dom_hint),
              "Multi-provider aggregator CLIs connect directly for domestic/local provider hints");
    }
    check(!cli_engine_requires_proxy("codex", "openai", "https://api.deepseek.com/v1") &&
          cli_engine_requires_proxy("deepseek-harness", "deepseek", "https://api.openai.com/v1") &&
          !cli_engine_requires_proxy("claude-code", "anthropic", "http://127.0.0.1:8080/v1"),
          "Explicit base_url takes highest priority in cli_engine_requires_proxy");

    // 7. Adaptive per-CLI host proxy env overrides across auto / global / none modes
    auto find_env = [](const std::vector<std::pair<std::string, std::string>>& kvs, std::string_view key) -> std::string {
        for (const auto& [k, v] : kvs) {
            if (k == key) return v;
        }
        return "__MISSING__";
    };
    auto all_env_cleared = [](const std::vector<std::pair<std::string, std::string>>& kvs) -> bool {
        if (kvs.empty()) return false;
        for (const auto& [k, v] : kvs) {
            if (!v.empty()) return false;
        }
        return true;
    };
    {
        NetworkProxySettings s_auto_cfg;
        s_auto_cfg.mode = "auto";

        // Overseas CLI gets active proxy + domestic direct NO_PROXY bypass list
        const auto env_codex = build_host_proxy_env_overrides_for_cli(s_auto_cfg, sys_on, "codex");
        const auto custom_gateway = build_host_proxy_env_overrides_for_cli(
            s_auto_cfg, sys_on, "codex", "openai", "https://gateway.example.org/v1");
        check(find_env(custom_gateway, "HTTPS_PROXY") == "http://127.0.0.1:10808",
              "A custom external Work gateway honors the available host proxy");
        check(find_env(env_codex, "HTTPS_PROXY") == "http://127.0.0.1:10808" &&
              find_env(env_codex, "https_proxy") == "http://127.0.0.1:10808" &&
              find_env(env_codex, "HTTP_PROXY") == "http://127.0.0.1:10808" &&
              find_env(env_codex, "ALL_PROXY") == "http://127.0.0.1:10808" &&
              find_env(env_codex, "NO_PROXY").find("deepseek.com") != std::string::npos &&
              find_env(env_codex, "NO_PROXY").find("kimi.com") != std::string::npos &&
              find_env(env_codex, "NO_PROXY").find("localhost") != std::string::npos,
              "Auto mode injects active proxy and domestic direct NO_PROXY for overseas CLIs");

        // Domestic CLI clears proxy vars to connect directly even when system proxy is on
        const auto env_dsh = build_host_proxy_env_overrides_for_cli(s_auto_cfg, sys_on, "deepseek-harness");
        const auto env_kimi = build_host_proxy_env_overrides_for_cli(s_auto_cfg, sys_on, "kimi-code");
        const auto env_hermes_cn = build_host_proxy_env_overrides_for_cli(s_auto_cfg, sys_on, "hermes", "deepseek");
        check(all_env_cleared(env_dsh) && all_env_cleared(env_kimi) && all_env_cleared(env_hermes_cn),
              "Auto mode clears proxy env for domestic CLIs and domestic Hermes/OpenCode providers");

        // Multi-provider aggregator CLI with default/overseas provider gets proxy + domestic bypass
        const auto env_hermes_ov = build_host_proxy_env_overrides_for_cli(s_auto_cfg, sys_on, "hermes", "openrouter");
        check(find_env(env_hermes_ov, "HTTPS_PROXY") == "http://127.0.0.1:10808" &&
              find_env(env_hermes_ov, "no_proxy").find("deepseek.com") != std::string::npos,
              "Auto mode injects proxy + domestic NO_PROXY for overseas Hermes/OpenCode");

        // Local-probe detected proxy is also adopted in auto mode
        SystemProxyInfo sys_local_only;
        sys_local_only.enabled = true;
        sys_local_only.source = "local-probe";
        sys_local_only.proxy_url = "http://127.0.0.1:7897";
        sys_local_only.detected_local_proxies = {"http://127.0.0.1:7897"};
        const auto env_agy_local = build_host_proxy_env_overrides_for_cli(s_auto_cfg, sys_local_only, "antigravity");
        check(find_env(env_agy_local, "HTTPS_PROXY") == "http://127.0.0.1:7897",
              "Auto mode adopts local-probe detected proxy for Antigravity CLI");

        // Auto mode with no proxy available clears env cleanly
        SystemProxyInfo sys_off;
        sys_off.enabled = false;
        sys_off.source = "none";
        const auto env_codex_off = build_host_proxy_env_overrides_for_cli(s_auto_cfg, sys_off, "codex");
        check(all_env_cleared(env_codex_off),
              "Auto mode clears proxy env when no system or local proxy is active");

        // Global mode applies proxy even to domestic CLIs
        NetworkProxySettings s_glob_cfg;
        s_glob_cfg.mode = "global";
        s_glob_cfg.proxy_url = "http://127.0.0.1:7890";
        const auto env_dsh_glob = build_host_proxy_env_overrides_for_cli(s_glob_cfg, sys_off, "deepseek-harness");
        check(find_env(env_dsh_glob, "HTTPS_PROXY") == "http://127.0.0.1:7890",
              "Global mode forces configured proxy onto all CLIs");

        // None mode clears proxy even for overseas CLIs
        NetworkProxySettings s_none_cfg;
        s_none_cfg.mode = "none";
        const auto env_codex_none = build_host_proxy_env_overrides_for_cli(s_none_cfg, sys_on, "codex");
        check(all_env_cleared(env_codex_none),
              "None mode strictly clears proxy env for all CLIs including overseas ones");
    }

    // Verify global-state overload respects none & global settings
    (void)apply_network_proxy_settings(s_none);
    check(all_env_cleared(build_host_proxy_env_overrides_for_cli("codex")),
          "Global-state CLI proxy helper clears env in none mode");
    (void)apply_network_proxy_settings(s_global);
    check(find_env(build_host_proxy_env_overrides_for_cli("kimi-code"), "HTTPS_PROXY") == "http://127.0.0.1:10808",
          "Global-state CLI proxy helper injects proxy in global mode");

    // 8. Bypass matching + adaptive route decision & learned host outcome cache
    check(url_matches_bypass("https://api.corp.internal/v1", "localhost,*.corp.internal"),
          "url_matches_bypass matches wildcard suffix rules");
    check(url_matches_bypass("https://relay.example.org/v1", "localhost,relay.example.org"),
          "url_matches_bypass matches exact host rules");
    check(!url_matches_bypass("https://api.openai.com/v1", "localhost,*.corp.internal"),
          "url_matches_bypass does not false-match unrelated hosts");

    clear_auto_proxy_route_cache();
    check(decide_auto_proxy_route("https://api.deepseek.com/v1") == AutoRouteDecision::Direct,
          "Domestic direct host resolves to Direct in auto mode");
    check(decide_auto_proxy_route("https://www.example.cn/api") == AutoRouteDecision::Direct,
          ".cn top-level domain resolves to Direct in auto mode");
    check(decide_auto_proxy_route("https://api.openai.com/v1") == AutoRouteDecision::Proxy,
          "Overseas host resolves to Proxy in auto mode");
    check(decide_auto_proxy_route("https://api.openai.com/v1", "localhost,openai.com") == AutoRouteDecision::Direct,
          "User bypass overrides overseas host to Direct");
    check(decide_auto_proxy_route("https://custom-relay.example.net/v1") == AutoRouteDecision::TryDirectFirst,
          "Unknown third-party host tries direct first in auto mode");
    record_auto_proxy_host_outcome("https://custom-relay.example.net/v1", false);
    check(decide_auto_proxy_route("https://custom-relay.example.net/v1") == AutoRouteDecision::Direct,
          "Unknown host learned as directly reachable stays Direct");
    record_auto_proxy_host_outcome("https://custom-relay.example.net/v1", true);
    check(decide_auto_proxy_route("https://custom-relay.example.net/v1") == AutoRouteDecision::Proxy,
          "Unknown host learned as blocked switches to Proxy");
    clear_auto_proxy_route_cache();
    check(decide_auto_proxy_route("https://custom-relay.example.net/v1") == AutoRouteDecision::TryDirectFirst,
          "Clearing learned route cache resets unknown host back to TryDirectFirst");

    // 9. Best latency proxy selection inside resolve_network_proxy
    {
        SystemProxyInfo sys_ranked;
        sys_ranked.enabled = true;
        sys_ranked.source = "windows-system";
        sys_ranked.proxy_url = "http://127.0.0.1:7890";
        sys_ranked.best_proxy_url = "http://127.0.0.1:10808";
        sys_ranked.best_proxy_latency_ms = 112;
        sys_ranked.latency_tested = true;
        NetworkProxySettings s_auto_rank;
        s_auto_rank.mode = "auto";
        const auto r = resolve_network_proxy(s_auto_rank, sys_ranked);
        check(r.use_proxy && r.active_proxy_url == "http://127.0.0.1:10808" &&
              r.summary.find("112 ms") != std::string::npos,
              "Auto mode adopts lowest-latency verified proxy and includes latency in summary");
    }

#ifdef _WIN32
    // 10. Real loopback mock proxy latency benchmark (204 reachable vs 502 dead upstream)
    {
        WSADATA wsa{};
        check(WSAStartup(MAKEWORD(2, 2), &wsa) == 0, "WSAStartup succeeds for mock proxy test");
        auto run_mock_proxy_test = [](const char* raw_response) -> ProxyCandidateProbe {
            SOCKET ls = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
            check(ls != INVALID_SOCKET, "Mock proxy listen socket created");
            sockaddr_in addr{};
            addr.sin_family = AF_INET;
            addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
            addr.sin_port = 0;
            check(bind(ls, reinterpret_cast<const sockaddr*>(&addr), sizeof(addr)) == 0, "Mock proxy bind");
            check(listen(ls, 2) == 0, "Mock proxy listen");
            int alen = sizeof(addr);
            check(getsockname(ls, reinterpret_cast<sockaddr*>(&addr), &alen) == 0, "Mock proxy getsockname");
            const int port = ntohs(addr.sin_port);

            std::jthread srv([ls, raw_response]() {
                SOCKET c = accept(ls, nullptr, nullptr);
                if (c != INVALID_SOCKET) {
                    char buf[512]{};
                    (void)recv(c, buf, sizeof(buf), 0);
                    (void)send(c, raw_response, static_cast<int>(std::char_traits<char>::length(raw_response)), 0);
                    closesocket(c);
                }
                closesocket(ls);
            });
            const std::string proxy_url = "http://127.0.0.1:" + std::to_string(port);
            return benchmark_single_proxy(proxy_url, "local-probe", 1500, "probe.test", 80);
        };

        const auto good = run_mock_proxy_test("HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        check(good.port_alive && good.reachable && good.latency_ms >= 1 && good.protocol == "http",
              "benchmark_single_proxy measures reachable HTTP proxy with positive latency_ms");

        const auto bad = run_mock_proxy_test("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        check(bad.port_alive && !bad.reachable && bad.latency_ms == -1 && !bad.error.empty(),
              "benchmark_single_proxy flags 502 upstream proxy as port_alive but unreachable");
    }
#endif

    // Restore clean auto mode before exiting
    NetworkProxySettings s_auto;
    s_auto.mode = "auto";
    (void)apply_network_proxy_settings(s_auto);

    std::cout << "network_proxy: " << g_checks << " checks passed\n";
    return 0;
}
