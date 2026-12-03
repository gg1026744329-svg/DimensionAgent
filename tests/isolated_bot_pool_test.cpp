#include "dimension/isolated_bot_pool.hpp"
#include "dimension/network_proxy.hpp"
#include "dimension/work_cli_broker.hpp"

#include <algorithm>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <set>
#include <string>
#include <vector>

using namespace dimension;
namespace fs = std::filesystem;

namespace {

int g_checks = 0;

void check(bool cond, const char* msg) {
    ++g_checks;
    if (!cond) {
        std::cerr << "FAIL: " << msg << "\n";
        std::exit(1);
    }
}

bool has_arg(const std::vector<std::string>& args, const std::string& needle) {
    return std::find(args.begin(), args.end(), needle) != args.end();
}

bool has_triple(const std::vector<std::string>& args,
                const std::string& a,
                const std::string& b,
                const std::string& c) {
    for (std::size_t i = 0; i + 2 < args.size(); ++i) {
        if (args[i] == a && args[i + 1] == b && args[i + 2] == c) return true;
    }
    return false;
}

} // namespace

int run_all() {
    // 1. Storage key determinism & safe format
    {
        const auto k1 = isolated_bot_storage_key("bot-alpha");
        const auto k2 = isolated_bot_storage_key("bot-alpha");
        const auto k3 = isolated_bot_storage_key("bot-beta");
        check(k1 == k2, "isolated_bot_storage_key is deterministic");
        check(k1 != k3, "distinct bot IDs produce distinct storage keys");
        check(k1.rfind("bot-", 0) == 0 && k1.size() == 36, "storage key matches bot-<32hex> format");
        for (std::size_t i = 4; i < k1.size(); ++i) {
            const char c = k1[i];
            check((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'), "storage key body is lowercase hex");
        }
    }

    // 2. Profile validation & JSON round-trip
    {
        IsolatedBotProfile p;
        p.bot_id = "bot-iso-1";
        p.enabled = true;
        p.egress_mode = "pinned_proxy";
        p.proxy_url = "127.0.0.1:7890";
        p.fail_closed = true;
        p.block_private_net = true;
        p.uid_slot = 3;
        p.notes = "fixed node";
        check(p.validate().empty(), "valid pinned_proxy profile passes validation");
        check(p.linux_uid() == 2003 && p.linux_gid() == 1002, "uid_slot=3 maps to UID 2003 / GID 1002");

        const Json serialized = p.to_json();
        const auto restored = IsolatedBotProfile::from_json("bot-iso-1", serialized);
        check(restored.bot_id == "bot-iso-1" && restored.enabled &&
              restored.egress_mode == "pinned_proxy" &&
              restored.proxy_url == "http://127.0.0.1:7890" &&
              restored.uid_slot == 3 && restored.notes == "fixed node",
              "profile JSON round-trip normalizes proxy_url and preserves all fields");

        IsolatedBotProfile bad_empty_proxy = p;
        bad_empty_proxy.proxy_url.clear();
        check(!bad_empty_proxy.validate().empty(), "pinned_proxy rejects empty proxy_url");

        IsolatedBotProfile bad_scheme = p;
        bad_scheme.proxy_url = "ftp://127.0.0.1:21";
        check(!bad_scheme.validate().empty(), "pinned_proxy rejects unsupported ftp:// scheme");

        IsolatedBotProfile allow_bad = p;
        allow_bad.egress_mode = "allowlist_proxy";
        allow_bad.allowed_domains.clear();
        check(!allow_bad.validate().empty(), "allowlist_proxy rejects empty allowed_domains");

        allow_bad.allowed_domains = {"api.anthropic.com", "*.github.com"};
        check(allow_bad.validate().empty(), "allowlist_proxy passes with valid domains");

        IsolatedBotProfile off;
        off.bot_id = "bot-offline";
        off.enabled = true;
        off.egress_mode = "offline";
        off.proxy_url.clear();
        check(off.validate().empty(), "offline mode passes validation without proxy_url");
    }

    // 3. UID slot allocation stays in 1..64 and avoids collisions
    {
        IsolatedBotPoolConfig cfg;
        std::set<int> used_slots;
        for (int i = 0; i < 20; ++i) {
            const std::string bid = "worker-bot-" + std::to_string(i);
            const int slot = cfg.allocate_uid_slot(bid);
            check(slot >= 1 && slot <= 64, "allocated uid_slot stays within 1..64");
            check(used_slots.insert(slot).second, "allocated uid_slot does not collide with existing bots");
            IsolatedBotProfile prof;
            prof.bot_id = bid;
            prof.egress_mode = "offline";
            prof.uid_slot = slot;
            cfg.bots[bid] = prof;
        }
        check(cfg.allocate_uid_slot("worker-bot-5") == cfg.bots["worker-bot-5"].uid_slot,
              "re-allocating existing bot keeps its stable UID slot");
    }

    // 4. Domain & private-network security checks
    {
        check(normalize_domain_pattern("  HTTPS://Api.Anthropic.COM/v1/messages ") == "api.anthropic.com",
              "normalize_domain_pattern strips scheme, path, whitespace and lowercases");
        check(normalize_domain_pattern("*.GitHub.com") == "github.com",
              "normalize_domain_pattern strips leading wildcard cleanly");
        check(is_safe_egress_hostname("api.anthropic.com"), "valid public hostname accepted");
        check(!is_safe_egress_hostname("bad host.com") && !is_safe_egress_hostname(""),
              "malformed/empty hostnames rejected");
        check(!is_safe_egress_hostname(std::string_view("evil.com\0extra", 14)),
              "NUL-byte hostname rejected");

        // Private / loopback / metadata hosts
        check(is_private_or_loopback_host("localhost"), "localhost blocked as private");
        check(is_private_or_loopback_host("sub.localhost"), "*.localhost blocked as private");
        check(is_private_or_loopback_host("127.0.0.1"), "127.0.0.1 blocked as private");
        check(is_private_or_loopback_host("10.0.0.1"), "RFC1918 10/8 blocked");
        check(is_private_or_loopback_host("172.16.5.9"), "RFC1918 172.16/12 blocked");
        check(is_private_or_loopback_host("192.168.1.1"), "RFC1918 192.168/16 blocked");
        check(is_private_or_loopback_host("169.254.169.254"), "cloud metadata 169.254.169.254 blocked");
        check(is_private_or_loopback_host("100.64.0.1"), "CGNAT 100.64/10 blocked");
        check(is_private_or_loopback_host("::1"), "IPv6 loopback ::1 blocked");
        check(is_private_or_loopback_host("fe80::1"), "IPv6 link-local fe80:: blocked");
        check(is_private_or_loopback_host("fc00::1"), "IPv6 ULA fc00:: blocked");
        check(is_private_or_loopback_host("::ffff:127.0.0.1"), "IPv4-mapped IPv6 loopback blocked");
        check(is_private_or_loopback_host("printer.local"), "*.local mDNS hostname blocked");
        check(is_private_or_loopback_host("service.internal"), "*.internal hostname blocked");

        // Public hosts allowed
        check(!is_private_or_loopback_host("1.1.1.1"), "public IPv4 1.1.1.1 not private");
        check(!is_private_or_loopback_host("api.anthropic.com"), "public domain not private");
        check(!is_private_or_loopback_host("2606:4700:4700::1111"), "public IPv6 not private");

        // Allowlist matching
        const std::vector<std::string> allow = {"api.anthropic.com", "*.github.com"};
        check(matches_domain_allowlist("api.anthropic.com", allow), "exact allowlist match succeeds");
        check(matches_domain_allowlist("sub.api.anthropic.com", allow), "subdomain match succeeds");
        check(matches_domain_allowlist("raw.github.com", allow), "wildcard subdomain match succeeds");
        check(matches_domain_allowlist("github.com", allow), "apex domain of wildcard rule matches");
        check(!matches_domain_allowlist("badgithub.com", allow), "suffix-spoofed domain rejected");
        check(!matches_domain_allowlist("evil.com", allow), "unlisted domain rejected");
    }

    // 5. HTTP proxy & SOCKS5 request target parsers
    {
        const auto h1 = parse_http_proxy_target("CONNECT api.anthropic.com:443 HTTP/1.1\r\nHost: api.anthropic.com:443\r\n\r\n");
        check(h1.parsed && !h1.is_socks5 && h1.method == "CONNECT" &&
              h1.host == "api.anthropic.com" && h1.port == 443,
              "HTTP CONNECT parser extracts host and port");

        const auto h2 = parse_http_proxy_target("GET http://example.org:8080/path HTTP/1.1\r\nHost: example.org:8080\r\n\r\n");
        check(h2.parsed && h2.method == "GET" && h2.host == "example.org" && h2.port == 8080,
              "HTTP absolute-URI GET parser extracts host and port");

        const auto h3 = parse_http_proxy_target("CONNECT [2606:4700::1]:443 HTTP/1.1\r\n\r\n");
        check(h3.parsed && h3.host == "2606:4700::1" && h3.port == 443,
              "HTTP CONNECT parser handles bracketed IPv6 literal");

        const auto h_bad = parse_http_proxy_target("GARBAGE\r\n");
        check(!h_bad.parsed, "malformed HTTP request rejected");

        // SOCKS5 IPv4: 1.1.1.1:443
        std::string s5_v4;
        s5_v4.push_back(0x05); s5_v4.push_back(0x01); s5_v4.push_back(0x00); s5_v4.push_back(0x01);
        s5_v4.push_back(1); s5_v4.push_back(1); s5_v4.push_back(1); s5_v4.push_back(1);
        s5_v4.push_back(0x01); s5_v4.push_back(static_cast<char>(0xBB));
        const auto r_v4 = parse_socks5_connect_target(s5_v4);
        check(r_v4.parsed && r_v4.is_socks5 && r_v4.host == "1.1.1.1" && r_v4.port == 443,
              "SOCKS5 IPv4 CONNECT packet parsed accurately");

        // SOCKS5 Domain: api.github.com:443
        const std::string dom = "api.github.com";
        std::string s5_dom;
        s5_dom.push_back(0x05); s5_dom.push_back(0x01); s5_dom.push_back(0x00); s5_dom.push_back(0x03);
        s5_dom.push_back(static_cast<char>(dom.size()));
        s5_dom += dom;
        s5_dom.push_back(0x01); s5_dom.push_back(static_cast<char>(0xBB));
        const auto r_dom = parse_socks5_connect_target(s5_dom);
        check(r_dom.parsed && r_dom.is_socks5 && r_dom.host == "api.github.com" && r_dom.port == 443,
              "SOCKS5 domain CONNECT packet parsed accurately");

        // SOCKS5 BIND (cmd=0x02) must be rejected
        std::string s5_bind = s5_v4;
        s5_bind[1] = 0x02;
        check(!parse_socks5_connect_target(s5_bind).parsed, "SOCKS5 non-CONNECT command rejected");
    }

    // 6. Egress policy evaluator across offline / pinned_proxy / allowlist_proxy
    {
        IsolatedBotProfile p;
        p.bot_id = "bot-eval";
        p.enabled = true;
        p.egress_mode = "allowlist_proxy";
        p.proxy_url = "http://127.0.0.1:7890";
        p.block_private_net = true;
        p.allowed_domains = {"api.anthropic.com"};

        check(evaluate_egress_target(p, "api.anthropic.com", 443).allowed,
              "allowlist_proxy allows listed public domain");
        check(evaluate_egress_target(p, "github.com", 443).reason == "blocked_domain",
              "allowlist_proxy blocks unlisted domain");
        check(evaluate_egress_target(p, "127.0.0.1", 8080).reason == "blocked_private",
              "private IP blocked before allowlist");
        check(evaluate_egress_target(p, "169.254.169.254", 80).reason == "blocked_private",
              "metadata IP blocked");

        p.egress_mode = "pinned_proxy";
        check(evaluate_egress_target(p, "github.com", 443).allowed,
              "pinned_proxy allows public domain");
        check(evaluate_egress_target(p, "192.168.1.10", 80).reason == "blocked_private",
              "pinned_proxy still blocks private net when block_private_net=true");

        p.egress_mode = "offline";
        check(!evaluate_egress_target(p, "api.anthropic.com", 443).allowed &&
              evaluate_egress_target(p, "api.anthropic.com", 443).reason == "offline",
              "offline mode denies all outbound targets");
    }

    // 7. Manager lifecycle, zero-impact for unpooled Bots, Fail-Closed probe & audit ring buffer
    {
        auto& mgr = IsolatedBotPoolManager::instance();
        mgr.load_config(IsolatedBotPoolConfig{});

        // Unpooled bot: zero impact
        check(!mgr.active_profile("normal-bot").has_value(), "unpooled bot has no active isolation profile");
        const auto noop_handle = mgr.prepare_bot_egress("normal-bot");
        check(!noop_handle.active && !noop_handle.offline && noop_handle.socket_linux_path.empty(),
              "prepare_bot_egress is a zero-cost no-op for unpooled bots");

        // Offline pooled bot succeeds cleanly without proxy or WSL bridge
        IsolatedBotProfile off;
        off.bot_id = "iso-offline";
        off.enabled = true;
        off.egress_mode = "offline";
        const auto saved_off = mgr.upsert_profile(off);
        check(saved_off.uid_slot >= 1 && saved_off.uid_slot <= 64, "upsert allocates dedicated UID slot");
        const auto off_handle = mgr.prepare_bot_egress("iso-offline");
        check(off_handle.active && off_handle.offline && off_handle.socket_linux_path.empty() &&
              off_handle.linux_uid == saved_off.linux_uid(),
              "offline pooled bot activates cleanly without creating outbound socket");

        // Fail-Closed check against closed loopback port
        IsolatedBotProfile closed_prof;
        closed_prof.bot_id = "iso-failclosed";
        closed_prof.enabled = true;
        closed_prof.egress_mode = "pinned_proxy";
        closed_prof.proxy_url = "http://127.0.0.1:1"; // Port 1 refuses TCP immediately
        closed_prof.fail_closed = true;
        (void)mgr.upsert_profile(closed_prof);

        const auto probe_res = probe_pinned_proxy("http://127.0.0.1:1", 400);
        check(!probe_res.reachable && !probe_res.error.empty(),
              "probe_pinned_proxy detects unreachable closed proxy port");

        bool fail_closed_threw = false;
        try {
            (void)mgr.prepare_bot_egress("iso-failclosed");
        } catch (const std::exception& ex) {
            fail_closed_threw = std::string(ex.what()).find("Fail-Closed") != std::string::npos ||
                                std::string(ex.what()).find("不可达") != std::string::npos;
        }
        check(fail_closed_threw, "prepare_bot_egress enforces Fail-Closed and refuses launch on dead proxy");

        // Pausing a pooled bot disables active_profile without losing config
        closed_prof.enabled = false;
        (void)mgr.upsert_profile(closed_prof);
        check(!mgr.active_profile("iso-failclosed").has_value() && mgr.find_profile("iso-failclosed").has_value(),
              "paused bot returns no active_profile while preserving saved profile");

        // Local audit buffer record / snapshot / clear
        mgr.record_audit_event("iso-offline", "api.anthropic.com", 443, "allowed", "test-ok");
        mgr.record_audit_event("iso-offline", "169.254.169.254", 80, "blocked_private", "metadata");
        mgr.add_audit_bytes("iso-offline", 1024, 512);
        const auto snap = mgr.audit_snapshot("iso-offline");
        check(static_cast<int>(snap.at("allowedCount").as_number()) == 1 &&
              static_cast<int>(snap.at("blockedCount").as_number()) == 1 &&
              static_cast<int>(snap.at("bytesIn").as_number()) == 1024 &&
              static_cast<int>(snap.at("bytesOut").as_number()) == 512 &&
              snap.at("events").as_array().size() == 2,
              "audit snapshot accurately tracks allowed/blocked counts, bytes, and recent events");
        mgr.clear_audit("iso-offline");
        const auto cleared = mgr.audit_snapshot("iso-offline");
        check(static_cast<int>(cleared.at("allowedCount").as_number()) == 0 &&
              static_cast<int>(cleared.at("blockedCount").as_number()) == 0 &&
              cleared.at("events").as_array().empty(),
              "clear_audit resets counters and recent ring buffer");

        check(mgr.remove_profile("iso-offline") && !mgr.find_profile("iso-offline").has_value(),
              "remove_profile cleanly removes bot from pool");
        mgr.shutdown();
    }

    // 8. CLI sandbox broker isolated_pool_mode vs normal mode verification
    {
        const fs::path tmp = fs::temp_directory_path() / "dimension_iso_pool_test";
        std::error_code ec;
        fs::remove_all(tmp, ec);
        const fs::path scripts_dir = tmp / "linux";
        fs::create_directories(scripts_dir, ec);
        // Create minimal dummy script markers so prepare_cli_invocation enables userns+seccomp & shim
        {
            std::ofstream f1(scripts_dir / "dimension-userns.py");
            f1 << "# marker\n";
            std::ofstream f2(scripts_dir / "dimension-proxy-shim.py");
            f2 << "# marker\n";
        }

        CliHarnessDescriptor sb_claude;
        sb_claude.id = "claude-code";
        sb_claude.name = "Claude Code (Sandbox)";
        sb_claude.platform = "wsl";
        sb_claude.binary_path = "/opt/dimension-tools/bin/claude";
        sb_claude.installed = true;
        sb_claude.sandbox_installed = true;
        sb_claude.sandbox_binary_path = "/opt/dimension-tools/bin/claude";
        sb_claude.execution_mode = "sandbox";
        std::vector<CliHarnessDescriptor> harnesses{sb_claude};

        // 8a. Isolated pinned_proxy mode: NO --share-net, strict --unshare-net, dedicated UID, isolated CLI home & proxy shim
        {
            CliHarnessRunRequest req;
            req.engine_id = "claude-code";
            req.model_source = "native";
            req.bot_id = "canvas-bot-iso-a";
            req.isolated_bot_key = isolated_bot_storage_key("bot-iso-a");
            req.session_key = "iso-sess-1";
            req.prompt = "hello isolated sandbox";
            req.workspace_dir = tmp / "ws_a";
            req.data_root = tmp / "data";
            req.sandbox_distribution = "dimension-sandbox";
            req.require_sandbox = true;
            req.isolated_pool_mode = true;
            req.isolated_linux_uid = 2007;
            req.isolated_linux_gid = 1002;
            req.isolated_egress_mode = "pinned_proxy";
            req.isolated_proxy_socket = "/run/dimension-bot-proxies/" + req.isolated_bot_key + ".sock";
            req.isolated_proxy_scheme = "socks5";
            req.linux_scripts_dir = scripts_dir;

            const auto inv = prepare_cli_invocation(req, harnesses);
            check(inv.use_bwrap_sandbox && inv.isolated_pool_mode && inv.use_userns_seccomp,
                  "isolated CLI activates bwrap + userns/seccomp wrapper");
            check(!has_arg(inv.bwrap_args, "--share-net"),
                  "isolated CLI NEVER passes --share-net");
            check(has_arg(inv.bwrap_args, "--unshare-net"),
                  "isolated CLI explicitly enforces --unshare-net");
            check(inv.bwrap_uid == 2007 && inv.bwrap_gid == 1002,
                  "isolated CLI uses dedicated UID 2007 and GID 1002");
            const std::string expected_home = "/var/lib/dimension-cli-homes/isolated/" + req.isolated_bot_key + "/claude-code";
            check(inv.linux_home_path == expected_home &&
                  has_triple(inv.bwrap_args, "--bind", expected_home, "/home/dimension"),
                  "isolated CLI binds dedicated per-Bot isolated CLI home using canonical isolated_bot_key");
            check(has_triple(inv.bwrap_args, "--bind", req.isolated_proxy_socket, "/run/dim-proxy.sock"),
                  "isolated CLI bind-mounts only the Bot's pinned Unix proxy socket");
            check(has_arg(inv.bwrap_args, "/dimension-proxy-shim.py") &&
                  has_arg(inv.bwrap_args, "socks5"),
                  "isolated CLI wraps target binary through dimension-proxy-shim.py with pinned scheme");
            fs::remove(inv.temp_query_file, ec);
        }

        // 8b. Isolated offline mode: NO --share-net, NO proxy socket, NO proxy shim
        {
            CliHarnessRunRequest req;
            req.engine_id = "claude-code";
            req.model_source = "native";
            req.bot_id = "bot-iso-off";
            req.session_key = "iso-sess-2";
            req.prompt = "offline check";
            req.workspace_dir = tmp / "ws_off";
            req.data_root = tmp / "data";
            req.sandbox_distribution = "dimension-sandbox";
            req.require_sandbox = true;
            req.isolated_pool_mode = true;
            req.isolated_linux_uid = 2009;
            req.isolated_linux_gid = 1002;
            req.isolated_egress_mode = "offline";
            req.linux_scripts_dir = scripts_dir;

            const auto inv = prepare_cli_invocation(req, harnesses);
            check(!has_arg(inv.bwrap_args, "--share-net") && has_arg(inv.bwrap_args, "--unshare-net"),
                  "offline isolated CLI enforces --unshare-net without --share-net");
            check(!has_arg(inv.bwrap_args, "/run/dim-proxy.sock") &&
                  !has_arg(inv.bwrap_args, "/dimension-proxy-shim.py"),
                  "offline isolated CLI mounts zero outbound proxy socket or shim");
            fs::remove(inv.temp_query_file, ec);
        }

        fs::remove_all(tmp, ec);
    }

    // 9. Thread-local ScopedBotProxyOverride sanity (does not disturb global proxy mode)
    {
        const auto before_mode = get_network_proxy_settings().mode;
        {
            ScopedBotProxyOverride guard(true, "pinned_proxy", "http://127.0.0.1:7890", true);
            check(get_network_proxy_settings().mode == before_mode,
                  "ScopedBotProxyOverride leaves global network proxy settings untouched");
        }
        check(get_network_proxy_settings().mode == before_mode,
              "ScopedBotProxyOverride cleanly unwinds on scope exit");
    }

    std::cout << "isolated_bot_pool: " << g_checks << " checks passed\n";
    return 0;
}

int main() {
    try {
        return run_all();
    } catch (const std::exception& ex) {
        std::cerr << "UNCAUGHT EXCEPTION: " << ex.what() << "\n";
        return 1;
    }
}
