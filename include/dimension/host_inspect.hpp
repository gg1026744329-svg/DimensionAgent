#pragma once

#include "dimension/json.hpp"

#include <cstddef>
#include <filesystem>
#include <string>
#include <string_view>
#include <vector>

namespace dimension {

struct RedactionResult {
    std::string text;
    std::size_t redacted_count = 0;
};

struct HostInspectRequest {
    std::string target;              // Target application / process keyword, e.g. "v2rayN", "sing-box", "napcat"
    std::vector<std::string> checks; // Allowed: "software", "processes", "ports", "system_proxy", "logs"
    int log_lines = 40;              // Clamped to 1..80
    std::string log_path;            // Optional file within the target application’s identified log directories
};

// Returns true if the given path points to sensitive credential, browser, SSH, wallet,
// proxy node database/config, or secret storage that must never be read by host inspection.
bool is_sensitive_host_path(const std::filesystem::path& path);

// Deterministically redacts proxy share URIs, subscription URLs, UUIDs, auth tokens/passwords,
// cookies, JWTs, private keys, and sensitive query parameters before text enters LLM context or snapshots.
RedactionResult redact_sensitive_text(std::string_view input);

// Reads bounded tail lines from a single allowed log file (.log/.txt/.jsonl/.out),
// enforcing reparse/sensitive-path rejection and local redaction before returning.
Json inspect_single_log_file(const std::filesystem::path& path, int max_lines = 40);

// Executes structured, zero-shell Windows read-only diagnostics (software/version, processes,
// listening ports, system proxy state, and locally redacted log summaries).
Json run_windows_host_inspect(const HostInspectRequest& req);

// Parses tool JSON arguments and runs run_windows_host_inspect.
Json run_windows_host_inspect_json(const Json& args);

} // namespace dimension
