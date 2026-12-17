#pragma once
#include <string_view>

namespace dimension {

// Recognize only the literal line inserted by Work's skill picker. A quoted
// skill name in a file, an assistant reply or a later paragraph is not a pick.
inline std::string_view take_work_skill(std::string_view& text) {
    constexpr std::string_view prefix="使用技能 `",suffix="`。";
    if (!text.starts_with(prefix)) return {};
    auto line = text.substr(0, text.find('\n'));
    const auto consumed = line.size() + (line.size() < text.size());
    if (line.ends_with('\r')) line.remove_suffix(1);
    line.remove_prefix(prefix.size());
    if (!line.ends_with(suffix)) return {};
    line.remove_suffix(suffix.size());
    if ((!line.starts_with("codex:") && !line.starts_with("dimension:") && !line.starts_with("project:")) ||
        line.size() > 200 || line.ends_with(':') || line.find_first_not_of(
            "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.:/") != line.npos) return {};
    text.remove_prefix(consumed);
    return line;
}

} // namespace dimension
