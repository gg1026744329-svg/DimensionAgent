#pragma once

#include "dimension/json.hpp"

#include <cstdint>
#include <filesystem>
#include <memory>
#include <stop_token>
#include <string>
#include <string_view>

namespace dimension {

struct NativeBrowserOptions {
    std::filesystem::path profile_dir;         // Isolated WebView2 UserDataFolder (never touches user Edge/Chrome profile)
    std::filesystem::path loader_dll;          // Optional explicit path to WebView2Loader.dll (auto-discovered when empty)
    std::uint16_t blocked_backend_port = 0;    // Main backend loopback port hard-blocked from untrusted web pages
    bool consultation = false;
    std::uintptr_t pane_window = 0;           // Trusted desktop viewport passed at backend startup
};

struct BrowserScreenshotResult {
    bool ok = false;
    std::string error;
    std::string url;
    std::string title;
    std::string png_bytes;                     // Raw PNG binary bytes (never serialized as base64 into snapshots)
    int width = 1280;
    int height = 800;
};

// Native Windows WebView2 (Chromium) isolated browser engine for Work agents and blueprints.
// Runs on a dedicated STA UI thread with an off-screen host and an optional desktop viewport,
// zero WSL/Linux/VNC dependencies, and strict loopback backend API isolation.
class NativeBrowserEngine {
public:
    explicit NativeBrowserEngine(NativeBrowserOptions options);
    ~NativeBrowserEngine();
    NativeBrowserEngine(const NativeBrowserEngine&) = delete;
    NativeBrowserEngine& operator=(const NativeBrowserEngine&) = delete;

    // Allows only http(s) URLs and blocks loopback requests targeting the main DimensionAgent backend API port.
    static bool is_safe_url(std::string_view url, std::uint16_t blocked_backend_port = 0);

    // Probes whether WebView2 Runtime + WebView2Loader.dll are present on this Windows machine.
    static Json probe_runtime(const std::filesystem::path& loader_hint = {});

    bool available() const;
    Json status() const;
    void set_blocked_backend_port(std::uint16_t port);

    Json navigate(const std::string& session_id, const std::string& url,
                  int timeout_sec = 25, std::stop_token stop = {});
    Json read_page(const std::string& session_id, const std::string& selector = {},
                   int max_chars = 12000, std::stop_token stop = {});
    Json click(const std::string& session_id, const std::string& selector_or_text,
               double x = -1.0, double y = -1.0, std::stop_token stop = {});
    Json type_text(const std::string& session_id, const std::string& selector,
                   const std::string& text, bool press_enter = false, std::stop_token stop = {});
    Json eval_script(const std::string& session_id, const std::string& script,
                     std::stop_token stop = {}, bool read_only = false);
    BrowserScreenshotResult screenshot(const std::string& session_id, std::stop_token stop = {});
    bool preview_viewport(const std::string& session_id, bool portrait);
    Json set_takeover_visible(const std::string& session_id, bool visible);
    Json pane_command(const std::string& session_id, std::string_view command, const std::string& url = {});
    Json close_session(const std::string& session_id);
    void shutdown();

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

} // namespace dimension
