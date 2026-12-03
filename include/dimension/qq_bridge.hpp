#pragma once

#include "dimension/json.hpp"

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

namespace dimension {

struct QqBridgeBotInfo {
    std::string id;
    std::string name;
    std::string aliases;
};

struct QqBridgeConfig {
    bool enabled = false;
    bool auto_start = false;
    // "onebot_ws" | "onebot_reverse_ws" | "qq_official" | "webhook"
    std::string mode = "onebot_ws";

    // Runtime & protocol enhancement settings
    // "auto" | "windows_native" | "wsl_sandbox"
    std::string runtime_mode = "auto";
    // "auto" | "llbot" | "napcat" | "generic"
    std::string onebot_vendor = "auto";
    // "both" | "header" | "query"
    std::string onebot_auth_style = "both";
    int heartbeat_interval_ms = 15000; // 0 = disabled, or 5000..120000
    int heartbeat_timeout_ms = 20000;  // 8000..180000
    bool ignore_at_all = true;
    bool enable_image_scan = true;
    int max_images_per_message = 2; // 1..2
    bool enable_voice_transcript = true;
    bool enable_reply_context = true;
    bool enable_forward_expand = true;
    bool reply_with_quote = true;
    std::string napcat_root_dir;
    int napcat_webui_port = 6099; // 1024..65535

    // OneBot v11 settings
    std::string onebot_ws_url = "ws://127.0.0.1:3001";
    std::string onebot_access_token;
    int onebot_listen_port = 18765;
    std::string onebot_listen_path = "/onebot/v11/ws";

    // Official Tencent QQ Bot OpenAPI v2 settings
    std::string qq_app_id;
    std::string qq_app_secret;
    std::string qq_official_transport = "websocket"; // "websocket" | "webhook"
    bool qq_sandbox_api = true;
    int qq_webhook_port = 18766;
    std::string qq_webhook_path = "/qq/webhook";

    // Generic Webhook mode settings
    std::string webhook_token;
    std::string webhook_reply_url;

    // Chat integration & governance
    std::string default_bot_id = "ai-claude";
    bool sync_to_chat = true;
    bool whitelist_only = true;
    std::vector<std::string> allowed_users;
    std::vector<std::string> allowed_groups;
    std::string group_trigger_mode = "at_only"; // "at_only" | "prefix" | "all"
    std::string group_trigger_prefix = "#";
    int max_chunk_chars = 800;
    int min_reply_interval_ms = 600;

    // Per-peer ("user:<id>" / "group:<id>") Chat bot bindings switched via /切换
    std::map<std::string, std::string> peer_bindings;

    Json to_json(bool redact_secrets = false) const;
    static QqBridgeConfig from_json(const Json& j);
};

struct QqInboundImage {
    std::string file_id;
    std::string url;
    std::string mime_type;
    std::string base64_data;
    std::size_t size_bytes = 0;
};

struct QqInboundMessage {
    std::string req_id;
    std::string channel = "webhook"; // "onebot_ws" | "onebot_reverse_ws" | "qq_official" | "webhook" | "simulate"
    std::string scene = "private";   // "private" | "group"
    std::string user_id;
    std::string user_name;
    std::string group_id;
    std::string group_name;
    std::string message_id;
    std::string text;
    std::string reply_summary;
    std::string voice_text;
    int forward_count = 0;
    std::vector<QqInboundImage> images;
    bool is_at = false;
    bool is_at_all = false;
    bool simulated = false;
    bool bypass_whitelist = false;
};

struct QqMonitorImage {
    std::string cid;
    std::string url;
    std::string mime_type;
    std::size_t size_bytes = 0;
    std::string scan_status; // "scanned" | "disabled" | "skipped" | "failed"
    std::string scan_note;

    Json to_json() const;
};

struct QqMonitorEntry {
    std::string id;
    std::string req_id;
    std::string ts;
    std::string direction = "inbound"; // "inbound" | "outbound" | "notice"
    std::string scene = "private";     // "private" | "group" | "notice"
    std::string user_id;
    std::string user_name;
    std::string group_id;
    std::string group_name;
    std::string message_id;
    std::string text;
    std::string reply_summary;
    std::string voice_text;
    int forward_count = 0;
    std::vector<QqMonitorImage> images;
    bool is_at = false;
    std::string handled_status; // "replied" | "command" | "ignored_whitelist" | "ignored" | "error" | "notice"
    std::string handled_reason;
    std::string bot_id;
    std::string bot_name;
    std::string reply_preview;
    std::optional<bool> delivery_ok;
    std::string delivery_error;

    Json to_json() const;
};

struct QqInboundResult {
    bool handled = false;
    bool is_command = false;
    std::string ignored_reason;
    std::string bot_id;
    std::string bot_name;
    std::string peer_key;
    std::string reply_text;
    std::vector<std::string> chunks;
    std::vector<QqMonitorImage> scanned_images;

    Json to_json() const;
};

struct QqBridgeCallbacks {
    // Lists Chat-available bots (used for /角色 and /切换).
    std::function<std::vector<QqBridgeBotInfo>()> list_bots;
    // Executes a real Chat turn for (bot_id, message_text) and returns assistant reply text.
    // When sync_to_chat == true, the implementation persists & broadcasts into desktop Chat.
    std::function<std::string(const std::string& bot_id,
                              const std::string& sender_label,
                              const std::string& text,
                              const std::string& request_id,
                              bool sync_to_chat,
                              std::stop_token stop)> respond_chat;
    // Optional proxy env overrides for the WSL sandbox relay.
    std::function<std::vector<std::pair<std::string, std::string>>()> sandbox_proxy_env;
};

// Strips internal galgame mood tags ([happy], [gentle], [chat-image:...], [思考], etc.)
// while preserving legitimate technical brackets such as [INFO], [ERROR], [0].
std::string sanitize_qq_reply_text(std::string_view raw);

// UTF-8 safe chunking preferring paragraph/newline/sentence boundaries.
std::vector<std::string> split_qq_reply_chunks(std::string_view text, std::size_t max_chars = 800);

class QqBridgeService {
public:
    QqBridgeService(std::filesystem::path data_dir,
                    std::filesystem::path wsl_executable,
                    std::string sandbox_distribution,
                    std::filesystem::path relay_script_path,
                    QqBridgeCallbacks callbacks,
                    std::filesystem::path node_executable = {});
    ~QqBridgeService();

    QqBridgeService(const QqBridgeService&) = delete;
    QqBridgeService& operator=(const QqBridgeService&) = delete;

    void maybe_auto_start();
    void shutdown();

    Json status_json() const;
    Json update_config(const Json& patch);
    Json unbind_peer(const std::string& peer_key);

    Json start_gateway();
    Json stop_gateway();
    Json restart_gateway();

    // Real-time message monitor & quick governance helpers
    Json list_monitor_messages(std::size_t limit = 80, std::string_view scene = "all") const;
    Json clear_monitor_messages();
    Json quick_add_whitelist(std::string_view scene, std::string_view id);

    // NapCat / LLBot local ports, QR code & recent QQ scanned images probe
    Json scan_napcat_environment(const std::string& root_dir_override = {},
                                 int webui_port_override = 0,
                                 const std::filesystem::path& app_dir_hint = {}) const;

    // Processes an inbound QQ/TIM message (from sandbox relay, webhook API, or UI simulator).
    QqInboundResult handle_inbound(const QqInboundMessage& msg, std::stop_token stop = {});

    // Validates incoming generic webhook Bearer token (passes when webhook_token is empty).
    bool verify_webhook_token(std::string_view provided_token) const;

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

} // namespace dimension
