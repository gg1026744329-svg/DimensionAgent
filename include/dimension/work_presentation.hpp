#pragma once

#include "dimension/json.hpp"
#include <string>
#include <vector>

namespace dimension::work_presentation {

// A short-lived rendering request. It is never a run message, event or receipt.
struct Part {
    std::size_t start, bytes;
    std::string prose;
    std::vector<std::string> literals;
};
struct Draft {
    std::string original;
    std::vector<Part> parts;
    Json request(bool progress) const;
    std::string render(const std::string& reply) const;
};

Draft prepare(std::string original);
std::string milestone(const Json& event);
bool exact_request(std::string request);

} // namespace dimension::work_presentation
