#pragma once

#include "dimension/process.hpp"

namespace dimension::detail {

// npm enables Node's on-disk compile cache under TEMP. The version and
// temporary file suffixes can exceed MAX_PATH before npm runs any script.
// Keep the job-local directory and leave explicit worker settings intact.
inline void set_process_temp(ProcessEnvironment& variables, const std::wstring& temp) {
    variables[L"TEMP"] = temp;
    variables[L"TMP"] = temp;
    const auto prefix = temp.starts_with(L"\\\\?\\UNC\\") ? 6u : temp.starts_with(L"\\\\?\\") ? 4u : 0u;
    constexpr std::size_t max_path = 260, cache_suffix_space = 64;
    if (temp.size() - prefix + cache_suffix_space >= max_path && !variables.contains(L"NODE_COMPILE_CACHE"))
        variables.try_emplace(L"NODE_DISABLE_COMPILE_CACHE", L"1");
}

} // namespace dimension::detail
