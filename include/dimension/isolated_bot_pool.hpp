#pragma once

#include "dimension/json.hpp"

#include <cstdint>
#include <filesystem>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace dimension {

// Per-Bot configuration inside "Settings -> Isolated Bot Pool".
// Bots NOT present in the pool (or with enabled == false) keep 100% existing behavior with zero overhead.
struct IsolatedBotProfile {
    std::string bot_id;
    bool enabled = true;

    // "pinned_proxy"    - Allow public internet strictly via pinned proxy_url (ignores host/global proxy changes).
    // "allowlist_proxy" - Same as pinned_proxy, plus strict per-Bot domain allowlist enforcement.
    // "offline"         - Pure isolated loopback (--unshare-net) with no outbound proxy bridge at all.
    std::string egress_mode = "pinned_proxy";
    std::string proxy_url;
    bool fail_closed = true;                    // Refuse launch / block egress if pinned proxy is unreachable.
    bool block_private_net = true;              // Block loopback, RFC1918, link-local, metadata, and *.local hosts.
    std::vector<std::string> allowed_domains;   // Active when egress_mode == "allowlist_proxy".

    bool cli_sandbox_only = true;               // Hard-enforce Bubblewrap sandbox_only + per-Bot isolated CLI home.
    bool workspace_isolation = true;            // Force managed ext4 workspace; block Windows drive binding & host_exec.
    bool forbid_shared_software_install = true; // Block root apt-get installs into shared WSL distro.
    bool forbid_shared_app_bridge = true;       // Block shared application_* accounts.
    bool ephemeral_desktop = false;             // Reset isolated desktop home cleanly on desktop stop.

    int uid_slot = 0;                           // 1..64 -> dedicated Linux UID 2000 + uid_slot (GID remains 1002).
    std::string notes;
    std::int64_t updated_at_ms = 0;

    int linux_uid() const { return (uid_slot >= 1 && uid_slot <= 64) ? (2000 + uid_slot) : 2001; }
    int linux_gid() const { return 1002; }

    Json to_json() const;
    static IsolatedBotProfile from_json(const std::string& bot_id, const Json& j);

    // Returns empty string if valid, otherwise a clear Chinese error message.
    std::string validate() const;
};

struct IsolatedBotPoolConfig {
    std::map<std::string, IsolatedBotProfile> bots;

    Json to_json() const;
    static IsolatedBotPoolConfig from_json(const Json& j);
    int allocate_uid_slot(const std::string& bot_id) const;
};

// Pure security parsing & policy helpers (deterministic & unit-testable).
std::string isolated_bot_storage_key(std::string_view bot_id);
std::string normalize_domain_pattern(std::string_view raw);
bool is_safe_egress_hostname(std::string_view host);
bool is_private_or_loopback_host(std::string_view host);
bool matches_domain_allowlist(std::string_view host, const std::vector<std::string>& allowed_domains);

struct ProxyRequestTarget {
    bool parsed = false;
    bool is_socks5 = false;
    std::string host;
    int port = 0;
    std::string method;
};

ProxyRequestTarget parse_http_proxy_target(std::string_view first_packet);
ProxyRequestTarget parse_socks5_connect_target(std::string_view packet);

struct EgressDecision {
    bool allowed = false;
    std::string reason;          // "allowed" | "offline" | "invalid_host" | "blocked_private" | "blocked_domain"
    std::string normalized_host;
};

EgressDecision evaluate_egress_target(const IsolatedBotProfile& profile, std::string_view host, int port);

struct ProxyProbeResult {
    bool ok = false;
    bool reachable = false;
    int latency_ms = -1;
    std::string scheme;
    std::string host;
    int port = 0;
    std::string error;

    Json to_json() const;
};

// Performs a direct non-blocking TCP reachability probe on Windows host against proxy_url.
ProxyProbeResult probe_pinned_proxy(std::string_view proxy_url, int timeout_ms = 2000);

struct EgressAuditEvent {
    std::int64_t at_ms = 0;
    std::string host;
    int port = 0;
    std::string result; // "allowed" | "blocked_private" | "blocked_domain" | "invalid_host" | "proxy_error"
    std::string detail;
};

struct IsolatedBotBridgeHandle {
    bool active = false;
    bool offline = false;
    std::string socket_linux_path; // e.g. /run/dimension-bot-proxies/bot-<hex>.sock
    std::string scheme;            // "http" | "https" | "socks5" | "socks5h"
    std::string proxy_url;
    int linux_uid = 2001;
    int linux_gid = 1002;
    std::string error;
};

// Runtime manager for the Isolated Bot Pool: stores active pool config, manages per-Bot
// Unix-socket proxy bridges into WSL, runs preflight probes, and keeps purely local audit logs.
class IsolatedBotPoolManager {
public:
    static IsolatedBotPoolManager& instance();

    void configure_sandbox(const std::filesystem::path& wsl_executable,
                           const std::string& sandbox_distribution,
                           const std::filesystem::path& linux_scripts_dir);

    void load_config(const IsolatedBotPoolConfig& cfg);
    IsolatedBotPoolConfig snapshot_config() const;

    // Returns active profile only if bot is in pool AND enabled == true.
    std::optional<IsolatedBotProfile> active_profile(std::string_view bot_id) const;
    // Returns profile even if paused (enabled == false).
    std::optional<IsolatedBotProfile> find_profile(std::string_view bot_id) const;

    IsolatedBotProfile upsert_profile(const IsolatedBotProfile& profile);
    bool remove_profile(const std::string& bot_id);

    // Ensures a Bot's pinned Unix-socket bridge is up and healthy (or returns offline handle).
    // Throws std::runtime_error with clear Chinese diagnostic on Fail-Closed block.
    IsolatedBotBridgeHandle prepare_bot_egress(const std::string& bot_id);

    // Runs a structured preflight probe for one pooled Bot without mutating settings.
    Json probe_bot(const std::string& bot_id);

    // Returns structured status + local audit summary for one Bot (or all pooled Bots).
    Json bot_status(const std::string& bot_id, bool run_live_probe = false);
    Json full_status(bool run_live_probe = false);

    // Local egress audit records (in-memory per-Bot ring buffer, never sent externally).
    void record_audit_event(const std::string& bot_id,
                            std::string_view host,
                            int port,
                            std::string_view result,
                            std::string_view detail = {});
    void add_audit_bytes(const std::string& bot_id, std::uint64_t bytes_in, std::uint64_t bytes_out);
    Json audit_snapshot(const std::string& bot_id) const;
    void clear_audit(const std::string& bot_id);

    // Resets a pooled Bot's isolated Linux desktop home (and optionally isolated CLI homes).
    Json reset_bot_environment(const std::string& bot_id, bool reset_cli_homes = false);

    void stop_bot_bridge(const std::string& bot_id);
    void shutdown();

private:
    IsolatedBotPoolManager() = default;
    ~IsolatedBotPoolManager();
    IsolatedBotPoolManager(const IsolatedBotPoolManager&) = delete;
    IsolatedBotPoolManager& operator=(const IsolatedBotPoolManager&) = delete;
};

} // namespace dimension
