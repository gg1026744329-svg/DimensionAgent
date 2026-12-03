#include "dimension/browser_engine.hpp"
#include "dimension/http.hpp"

#include <cassert>
#include <filesystem>
#include <iostream>
#include <string>

namespace fs = std::filesystem;

static void test_url_safety_guards() {
    using dimension::NativeBrowserEngine;
    assert(NativeBrowserEngine::is_safe_url("https://example.com/docs", 18788));
    assert(NativeBrowserEngine::is_safe_url("http://127.0.0.1:3000/app", 18788));

    // Must block unsafe schemes
    assert(!NativeBrowserEngine::is_safe_url("file:///C:/Windows/System32/cmd.exe", 18788));
    assert(!NativeBrowserEngine::is_safe_url("javascript:alert(1)", 18788));
    assert(!NativeBrowserEngine::is_safe_url("chrome://settings", 18788));
    assert(!NativeBrowserEngine::is_safe_url("edge://settings", 18788));

    // Must hard-block main backend loopback API port
    assert(!NativeBrowserEngine::is_safe_url("http://127.0.0.1:18788/api/dimension/settings", 18788));
    assert(!NativeBrowserEngine::is_safe_url("http://localhost:18788/api/providers", 18788));
    assert(!NativeBrowserEngine::is_safe_url("http://[::1]:18788/", 18788));
}

static void test_live_webview2_navigation_and_screenshot(const fs::path& root) {
    const auto probe = dimension::NativeBrowserEngine::probe_runtime();
    if (!probe.at("available").as_bool()) {
        std::cout << "SKIP live WebView2 test (runtime/loader unavailable): " << probe.dump() << "\n";
        return;
    }

    // Spin up a local loopback HTTP fixture page to test real JS execution, click, type & PNG screenshot!
    dimension::HttpServer server(0, [](const dimension::HttpRequest& req) {
        dimension::HttpResponse res;
        res.status = 200;
        res.headers["content-type"] = "text/html; charset=utf-8";
        if (req.path == "/") {
            res.body =
                "<!doctype html><html><head><title>WebView2 Native Fixture</title></head>"
                "<body style='background:#102030;color:#fff;font-family:sans-serif;padding:24px'>"
                "<h1 id='title'>Dimension Native Browser OK</h1>"
                "<input id='q' placeholder='输入关键字' />"
                "<button id='go' onclick=\"document.getElementById('out').textContent='CLICKED:' + document.getElementById('q').value\">触发测试</button>"
                "<div id='out'>READY</div>"
                "<a href='/page2'>下一页</a>"
                "</body></html>";
        } else {
            res.body = "<!doctype html><html><head><title>Page 2</title></head><body><p>Second page</p></body></html>";
        }
        return res;
    });
    server.start();
    const unsigned short port = server.port();

    dimension::NativeBrowserOptions opts;
    opts.profile_dir = root / L"wv2-profile";
    opts.blocked_backend_port = 18788;
    dimension::NativeBrowserEngine engine(opts);

    const std::string base_url = "http://127.0.0.1:" + std::to_string(port) + "/";
    const auto nav = engine.navigate("sess-1", base_url, 25);
    assert(nav.at("ok").as_bool());
    assert(nav.at("title").as_string() == "WebView2 Native Fixture");
    assert(nav.at("text").as_string().find("Dimension Native Browser OK") != std::string::npos);

    const auto typed = engine.type_text("sess-1", "#q", "hello-wv2", false);
    assert(typed.at("ok").as_bool());

    const auto clicked = engine.click("sess-1", "#go");
    assert(clicked.at("ok").as_bool());

    const auto after = engine.read_page("sess-1", "#out", 2000);
    assert(after.at("ok").as_bool());
    assert(after.at("text").as_string().find("CLICKED:hello-wv2") != std::string::npos);

    const auto shot = engine.screenshot("sess-1");
    assert(shot.ok);
    // Verify real PNG magic signature
    assert(shot.png_bytes.size() > 200);
    assert(static_cast<unsigned char>(shot.png_bytes[0]) == 0x89 &&
           shot.png_bytes[1] == 'P' && shot.png_bytes[2] == 'N' && shot.png_bytes[3] == 'G');

    const auto closed = engine.close_session("sess-1");
    assert(closed.at("ok").as_bool());
    engine.shutdown();
    std::cout << "live WebView2 navigation/click/type/PNG screenshot (" << shot.png_bytes.size() << " bytes) OK\n";
}

int main(int argc, char** argv) {
    const fs::path root = (argc > 1) ? fs::path(argv[1]) : (fs::temp_directory_path() / L"dimension-browser-engine-test");
    fs::create_directories(root);
    test_url_safety_guards();
    test_live_webview2_navigation_and_screenshot(root);
    std::cout << "browser_engine_test OK\n";
    return 0;
}
