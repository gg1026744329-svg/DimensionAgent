#pragma once
#include "dimension/runs.hpp"
#include <atomic>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>

namespace dimension {
class WindowsComputer {
public:
    static bool available();
    static std::vector<ModelTool> tools();
    using FullAccessOwner = std::function<std::string()>;
    ToolExecution call(const ToolCall&, const RunExecutionContext&, const std::filesystem::path&, const FullAccessOwner&, std::stop_token);
    void end(const std::string& run);
    void revoke_full_access(const std::string& bot);
private:
    struct Client;
    struct AttemptStop {
        unsigned attempt;
        std::shared_ptr<std::atomic_bool> stopped;
    };
    void close_client(const std::shared_ptr<Client>&);
    std::mutex state_, operation_;
    std::shared_ptr<Client> client_;
    std::map<std::string,AttemptStop> stops_;
};
}
