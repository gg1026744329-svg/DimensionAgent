#pragma once

#include "dimension/json.hpp"

#include <filesystem>
#include <memory>
#include <stop_token>
#include <string>
#include <string_view>
#include <vector>

namespace dimension {

struct HostCommandRisk {
    bool requires_approval = true;
    std::string risk_level; // "safe_in_project" | "elevated_review"
    std::string reason;
};

// Classifies a Windows native command according to user policy:
// In-project build/test/read/script commands run without popups in `auto` mode;
// destructive deletions, OS/registry/process mutations, or unconfined paths
// require explicit user approval.
HostCommandRisk classify_host_command(std::string_view command,
                                      const std::filesystem::path& project_root,
                                      bool confined_to_project);

struct HostExecRequest {
    std::filesystem::path cwd;
    std::string command;
    std::string shell = "powershell"; // "powershell" or "cmd"
    int timeout_seconds = 120;
    std::vector<std::filesystem::path> preserve_in_place{};
};
bool requests_preserved_bytes(std::string_view task);
// Give unattended launchers a managed alternative before starting a process.
std::string host_background_guidance(std::string_view command, std::string_view shell);

// Recognize standalone, literal Node checks transported through PowerShell.
// The test body stays byte-for-byte identical across equivalent -e retries.
std::string_view node_check_source(std::string_view command);

// Executes a native Windows command inside a hidden process tree managed by a
// Kill-on-Close Job Object. Captures bounded UTF-8 stdout/stderr and terminates
// the entire process tree on timeout or cancellation.
Json execute_host_command(const HostExecRequest& request, std::stop_token stop = {});

// The same hidden Windows process tree as execute_host_command, with a
// bounded delta stream and optional pipe input. No inherited console or PTY.
// Only the final log carries a completion status. A poll never resends input.
class HostCommandSession final {
public:
    HostCommandSession(HostExecRequest request, bool interactive);
    ~HostCommandSession();
    HostCommandSession(const HostCommandSession&) = delete;
    HostCommandSession& operator=(const HostCommandSession&) = delete;
    void request_stop() noexcept;
    Json next(std::string_view chars, bool eof, int wait_ms, std::stop_token stop = {});
    // Observe readiness without consuming the output or closing the session.
    bool finished() const;
    Json final_log() const;
private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

} // namespace dimension
