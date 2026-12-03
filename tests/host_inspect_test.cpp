#include "dimension/host_inspect.hpp"

#include <stdexcept>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>

namespace fs = std::filesystem;

#define CHECK(condition) do { if (!(condition)) throw std::runtime_error("Failed check: " #condition); } while (false)

static void test_sensitive_path_denylist() {
    using dimension::is_sensitive_host_path;
    CHECK(is_sensitive_host_path(fs::path(L"C:\\Users\\Alice\\.ssh\\id_rsa")));
    CHECK(is_sensitive_host_path(fs::path(L"C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cookies")));
    CHECK(is_sensitive_host_path(fs::path(L"F:\\v2rayN\\guiConfigs\\guiNConfig.json")));
    CHECK(is_sensitive_host_path(fs::path(L"F:\\v2rayN\\guiConfigs\\guiNDB.db")));
    CHECK(is_sensitive_host_path(fs::path(L"F:\\v2rayN\\binConfigs\\config.json")));
    CHECK(is_sensitive_host_path(fs::path(L"F:\\v2rayN\\binConfigs\\configTest12345.json")));
    CHECK(is_sensitive_host_path(fs::path(L"D:\\proj\\.env")));
    CHECK(is_sensitive_host_path(fs::path(L"D:\\proj\\.env.production")));
    CHECK(is_sensitive_host_path(fs::path(L"D:\\certs\\server.pem")));

    // Ordinary log files must be allowed
    CHECK(!is_sensitive_host_path(fs::path(L"F:\\v2rayN\\guiLogs\\2026-11-29.txt")));
    CHECK(!is_sensitive_host_path(fs::path(L"L:\\DimensionAgent\\workspaces\\run-1\\app.log")));
}

static void test_local_redaction_rules() {
    using dimension::redact_sensitive_text;

    const std::string sample =
        "2026-11-29 15:01:02 ERROR dial vless://550e8400-e29b-41d4-a716-446655440000@node.example.com:443?security=reality#HK\n"
        "2026-11-29 15:01:03 WARN update sub https://sub.airport.example/api/v1/client/subscribe?token=abc123456789xyz\n"
        "2026-11-29 15:01:04 INFO auth Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTYifQ.sigvalue123456\n"
        "2026-11-29 15:01:05 DEBUG {\"uuid\": \"123e4567-e89b-12d3-a456-426614174000\", \"password\": \"mySecretPass99\", \"host\": \"127.0.0.1\"}\n"
        "2026-11-29 15:01:06 WARN socks5://alice:superpass@127.0.0.1:10808 timeout\n"
        "2026-11-29 15:01:07 ERROR query https://api.example.com/check?token=SECRET_TOK&region=jp\n";

    const auto res = redact_sensitive_text(sample);
    CHECK(res.redacted_count >= 6);
    CHECK(res.text.find("550e8400-e29b-41d4-a716-446655440000") == std::string::npos);
    CHECK(res.text.find("123e4567-e89b-12d3-a456-426614174000") == std::string::npos);
    CHECK(res.text.find("abc123456789xyz") == std::string::npos);
    CHECK(res.text.find("eyJhbGciOi") == std::string::npos);
    CHECK(res.text.find("mySecretPass99") == std::string::npos);
    CHECK(res.text.find("superpass") == std::string::npos);
    CHECK(res.text.find("SECRET_TOK") == std::string::npos);

    // Non-sensitive diagnostic info must remain intact
    CHECK(res.text.find("ERROR") != std::string::npos);
    CHECK(res.text.find("127.0.0.1") != std::string::npos);
    CHECK(res.text.find("region=jp") != std::string::npos);
    CHECK(res.text.find("[REDACTED_PROXY_URI]") != std::string::npos);
    CHECK(res.text.find("[REDACTED_SUBSCRIPTION_URL]") != std::string::npos);
}

static void test_single_log_file_inspection(const fs::path& root) {
    fs::create_directories(root);
    const fs::path log_file = root / L"sample-proxy.txt";
    {
        std::ofstream ofs(log_file, std::ios::binary);
        ofs << "2026-11-29 10:00:01 INFO started sing-box on 127.0.0.1:10808\n";
        ofs << "2026-11-29 10:00:02 ERROR dial tcp i/o timeout uuid=550e8400-e29b-41d4-a716-446655440000\n";
        ofs << "2026-11-29 10:00:03 WARN fetch https://example.com/sub?token=topsecret999 failed\n";
    }
    dimension::HostInspectRequest unrelated;
    unrelated.target = "dimension-nonexistent-diagnostic-target";
    unrelated.checks = {"logs"};
    const auto path_bytes = log_file.u8string();
    unrelated.log_path.assign(path_bytes.begin(), path_bytes.end());
    const auto refused = dimension::run_windows_host_inspect(unrelated);
    CHECK(refused.at("logs").as_array().at(0).at("blocked").as_bool());
    const auto out = dimension::inspect_single_log_file(log_file, 20);
    CHECK(out.at("ok").as_bool());
    CHECK(out.at("localRedactionApplied").as_bool());
    CHECK(out.at("redactedCount").as_number() >= 2.0);
    const std::string dumped = out.dump();
    CHECK(dumped.find("550e8400") == std::string::npos);
    CHECK(dumped.find("topsecret999") == std::string::npos);
    CHECK(dumped.find("i/o timeout") != std::string::npos);
    CHECK(out.at("keyErrorLines").as_array().size() == 2);

    // Reject sensitive config file even if explicitly passed
    const fs::path cfg_file = root / L"guiNConfig.json";
    { std::ofstream ofs(cfg_file); ofs << "{\"uuid\":\"secret\"}"; }
    const auto blocked = dimension::inspect_single_log_file(cfg_file, 20);
    CHECK(!blocked.at("ok").as_bool());
    CHECK(blocked.at("blocked").as_bool());
}

static void test_structured_host_inspect_contract() {
    dimension::HostInspectRequest req;
    req.target = "nonexistent-probe-app-xyz";
    req.checks = {"software", "processes", "ports", "system_proxy", "logs"};
    req.log_lines = 15;
    const auto res = dimension::run_windows_host_inspect(req);
    CHECK(res.at("ok").as_bool());
    CHECK(res.at("probeType").as_string() == "windows_structured_readonly");
    CHECK(!res.at("arbitraryShellUsed").as_bool());
    CHECK(res.at("capabilities").at("windowsReadOnlyInspect").as_bool());
    CHECK(!res.at("capabilities").at("windowsGuiControl").as_bool());
    CHECK(!res.at("capabilities").at("arbitraryPowershell").as_bool());
    CHECK(res.at("redaction").at("localOnlyFiltered").as_bool());
    CHECK(res.find("systemProxy") != nullptr);
    CHECK(res.find("listeningPorts") != nullptr);
}

int wmain(int argc, wchar_t** argv) try {
    const fs::path root = (argc > 1) ? fs::path(argv[1]) : (fs::temp_directory_path() / L"dimension-host-inspect-test");
    test_sensitive_path_denylist();
    test_local_redaction_rules();
    test_single_log_file_inspection(root);
    test_structured_host_inspect_contract();
    std::cout << "host_inspect_test OK\n";
    return 0;
} catch (const std::exception& error) {
    std::cerr << error.what() << "\n";
    return 1;
}
