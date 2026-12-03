#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#endif

#include "dimension/network_proxy.hpp"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <mutex>
#include <set>
#include <sstream>
#include <thread>
#include <unordered_map>

namespace dimension {
namespace {

using O = Json::Object;

std::mutex& state_mutex() {
    static std::mutex m;
    return m;
}

NetworkProxySettings& global_settings() {
    static NetworkProxySettings s;
    return s;
}

std::atomic<std::uint64_t> g_proxy_generation{1};

std::string trim_copy(std::string_view s) {
    std::size_t b = 0;
    std::size_t e = s.size();
    while (b < e && static_cast<unsigned char>(s[b]) <= 0x20U) ++b;
    while (e > b && static_cast<unsigned char>(s[e - 1]) <= 0x20U) --e;
    return std::string(s.substr(b, e - b));
}

std::string ascii_lower(std::string_view s) {
    std::string out(s);
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return out;
}

std::string jstr(const Json& j, std::string_view key, std::string def = {}) {
    if (!j.is_object()) return def;
    const auto* p = j.find(key);
    return (p && p->is_string()) ? p->as_string() : def;
}

bool jbool(const Json& j, std::string_view key, bool def = false) {
    if (!j.is_object()) return def;
    const auto* p = j.find(key);
    return (p && p->is_bool()) ? p->as_bool() : def;
}

#ifdef _WIN32
std::wstring utf8_to_wide(std::string_view s) {
    if (s.empty()) return {};
    const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
    if (n <= 0) return {};
    std::wstring w(static_cast<std::size_t>(n), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), w.data(), n);
    return w;
}

std::string wide_to_utf8(std::wstring_view w) {
    if (w.empty()) return {};
    const int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
    if (n <= 0) return {};
    std::string s(static_cast<std::size_t>(n), '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), s.data(), n, nullptr, nullptr);
    return s;
}

std::string env_var_utf8(const wchar_t* name) {
    const DWORD need = GetEnvironmentVariableW(name, nullptr, 0);
    if (need == 0) return {};
    std::wstring buf(need, L'\0');
    const DWORD got = GetEnvironmentVariableW(name, buf.data(), need);
    if (got == 0) return {};
    buf.resize(got);
    return wide_to_utf8(buf);
}

// Snapshot the startup process environment once BEFORE DimensionAgent mutates its own env vars,
// so switching from "none" back to "auto" never loses original process-level proxy env vars.
struct StartupEnvProxySnapshot {
    std::string http_proxy;
    std::string https_proxy;
    std::string all_proxy;
    std::string no_proxy;
};

const StartupEnvProxySnapshot& startup_env_proxy() {
    static const StartupEnvProxySnapshot snap = []() {
        StartupEnvProxySnapshot s;
        s.https_proxy = trim_copy(env_var_utf8(L"HTTPS_PROXY"));
        if (s.https_proxy.empty()) s.https_proxy = trim_copy(env_var_utf8(L"https_proxy"));
        s.http_proxy = trim_copy(env_var_utf8(L"HTTP_PROXY"));
        if (s.http_proxy.empty()) s.http_proxy = trim_copy(env_var_utf8(L"http_proxy"));
        s.all_proxy = trim_copy(env_var_utf8(L"ALL_PROXY"));
        if (s.all_proxy.empty()) s.all_proxy = trim_copy(env_var_utf8(L"all_proxy"));
        s.no_proxy = trim_copy(env_var_utf8(L"NO_PROXY"));
        if (s.no_proxy.empty()) s.no_proxy = trim_copy(env_var_utf8(L"no_proxy"));
        return s;
    }();
    return snap;
}

void set_or_clear_env(const wchar_t* name, std::string_view val) {
    if (val.empty()) {
        SetEnvironmentVariableW(name, nullptr);
    } else {
        const std::wstring w = utf8_to_wide(val);
        SetEnvironmentVariableW(name, w.c_str());
    }
}

std::string build_adaptive_no_proxy_csv(std::string_view base_csv);

void sync_process_env_for_resolved(const ResolvedNetworkProxy& resolved) {
    if (resolved.use_proxy && !resolved.active_proxy_url.empty()) {
        // 自动代理模式下自动附带国内直连域名到 NO_PROXY，确保继承进程环境的子进程直连国内、仅海外走代理
        const std::string eff_no_proxy = (resolved.mode == "auto")
            ? build_adaptive_no_proxy_csv(resolved.no_proxy_csv)
            : resolved.no_proxy_csv;
        set_or_clear_env(L"HTTP_PROXY", resolved.active_proxy_url);
        set_or_clear_env(L"HTTPS_PROXY", resolved.active_proxy_url);
        set_or_clear_env(L"ALL_PROXY", resolved.active_proxy_url);
        set_or_clear_env(L"http_proxy", resolved.active_proxy_url);
        set_or_clear_env(L"https_proxy", resolved.active_proxy_url);
        set_or_clear_env(L"all_proxy", resolved.active_proxy_url);
        set_or_clear_env(L"NO_PROXY", eff_no_proxy);
        set_or_clear_env(L"no_proxy", eff_no_proxy);
    } else {
        set_or_clear_env(L"HTTP_PROXY", "");
        set_or_clear_env(L"HTTPS_PROXY", "");
        set_or_clear_env(L"ALL_PROXY", "");
        set_or_clear_env(L"http_proxy", "");
        set_or_clear_env(L"https_proxy", "");
        set_or_clear_env(L"all_proxy", "");
        set_or_clear_env(L"NO_PROXY", "");
        set_or_clear_env(L"no_proxy", "");
    }
}
#endif

// Parses a Windows multi-protocol ProxyServer string such as:
//   "127.0.0.1:10808"
//   "http=127.0.0.1:7890;https=127.0.0.1:7890"
//   "socks=127.0.0.1:10808"
void parse_windows_proxy_server_string(std::string_view raw,
                                       std::string& out_http,
                                       std::string& out_https,
                                       std::string& out_primary) {
    out_http.clear();
    out_https.clear();
    out_primary.clear();
    const std::string s = trim_copy(raw);
    if (s.empty()) return;

    if (s.find('=') == std::string::npos) {
        const std::string norm = normalize_proxy_url(s);
        out_http = norm;
        out_https = norm;
        out_primary = norm;
        return;
    }

    std::string socks_fallback;
    std::size_t pos = 0;
    while (pos < s.size()) {
        const auto sep = s.find_first_of(";,", pos);
        const auto part = trim_copy(s.substr(pos, sep == std::string::npos ? std::string::npos : sep - pos));
        const auto eq = part.find('=');
        if (eq != std::string::npos) {
            const auto scheme = ascii_lower(trim_copy(part.substr(0, eq)));
            const auto val = trim_copy(part.substr(eq + 1));
            if (!val.empty()) {
                if (scheme == "http") {
                    out_http = normalize_proxy_url(val);
                } else if (scheme == "https") {
                    out_https = normalize_proxy_url(val);
                } else if (scheme == "socks" || scheme == "socks5" || scheme == "socks5h") {
                    if (val.find("://") == std::string::npos) socks_fallback = "socks5://" + val;
                    else socks_fallback = val;
                }
            }
        }
        if (sep == std::string::npos) break;
        pos = sep + 1;
    }

    if (!out_https.empty()) out_primary = out_https;
    else if (!out_http.empty()) out_primary = out_http;
    else if (!socks_fallback.empty()) out_primary = socks_fallback;

    if (out_http.empty()) out_http = out_primary;
    if (out_https.empty()) out_https = out_primary;
}

std::string extract_host_from_url(std::string_view url) {
    std::string s = trim_copy(url);
    if (s.empty()) return {};
    const auto scheme_end = s.find("://");
    if (scheme_end != std::string::npos) {
        s = s.substr(scheme_end + 3U);
    }
    const auto sep = s.find_first_of("/?#");
    if (sep != std::string::npos) s.resize(sep);
    const auto at = s.rfind('@');
    if (at != std::string::npos) s = s.substr(at + 1U);
    if (s.empty()) return {};
    if (s.front() == '[') {
        const auto rb = s.find(']');
        if (rb != std::string::npos) {
            s = s.substr(1U, rb - 1U);
        } else {
            return {};
        }
    } else {
        const auto first_colon = s.find(':');
        const auto last_colon = s.rfind(':');
        if (first_colon != std::string::npos && first_colon == last_colon) {
            s.resize(first_colon);
        }
    }
    while (!s.empty() && s.back() == '.') s.pop_back();
    return ascii_lower(s);
}

// 国内直连模型、云服务与常见可直连站点域名（支持子域名后缀匹配；自适应模式下强制直连并自动追加进 NO_PROXY）
constexpr std::string_view kChinaDirectDomains[] = {
    "deepseek.com",
    "deepseek.cn",
    "moonshot.cn",
    "kimi.com",
    "dashscope.aliyuncs.com",
    "aliyuncs.com",
    "aliyun.com",
    "bigmodel.cn",
    "zhipuai.cn",
    "volces.com",
    "volcengine.com",
    "doubao.com",
    "siliconflow.cn",
    "baidubce.com",
    "bcebos.com",
    "baidu.com",
    "tencentcloudapi.com",
    "hunyuan.cloud.tencent.com",
    "tencent.com",
    "qq.com",
    "minimax.chat",
    "minimaxi.com",
    "xf-yun.com",
    "baichuan-ai.com",
    "stepfun.com",
    "lingyiwanwu.com",
    "modelscope.cn",
    "01.ai",
    "gitee.com",
    "bing.com",
    "zhihu.com",
    "bilibili.com",
    "jd.com",
    "taobao.com",
    "163.com",
    "sina.com.cn",
    "hicloud.com",
    "huawei.com",
    "xiaomi.com",
    "bytedance.com",
    "feishu.cn",
    "dingtalk.com"
};

// 海外主流模型、AI 聚合与代码/搜索平台域名（支持子域名后缀匹配；自适应模式下自动接入延迟最低的可用代理）
constexpr std::string_view kProxyRequiredDomains[] = {
    "openai.com",
    "chatgpt.com",
    "anthropic.com",
    "claude.ai",
    "googleapis.com",
    "generativelanguage.googleapis.com",
    "cloudcode-pa.googleapis.com",
    "aiplatform.googleapis.com",
    "google.com",
    "gstatic.com",
    "x.ai",
    "openrouter.ai",
    "groq.com",
    "perplexity.ai",
    "together.xyz",
    "fireworks.ai",
    "mistral.ai",
    "cohere.com",
    "huggingface.co",
    "github.com",
    "githubusercontent.com",
    "githubcopilot.com",
    "copilot.github.com",
    "cursor.sh",
    "replicate.com",
    "deepinfra.com",
    "cerebras.ai",
    "sambanova.ai",
    "azure.com",
    "amazonaws.com",
    "cloudflare.com",
    "duckduckgo.com",
    "wikipedia.org",
    "stackoverflow.com",
    "npmjs.org",
    "pypi.org",
    "crates.io",
    "youtube.com",
    "x.com",
    "twitter.com",
    "reddit.com",
    "notion.so"
};

bool host_matches_domain(std::string_view host, std::string_view domain) {
    if (host.empty() || domain.empty()) return false;
    if (host == domain) return true;
    return host.size() > domain.size() &&
           host.ends_with(domain) &&
           host[host.size() - domain.size() - 1U] == '.';
}

bool parse_ipv4_octets(std::string_view host, int (&octets)[4]) {
    int idx = 0;
    std::size_t pos = 0;
    while (pos <= host.size() && idx < 4) {
        const auto dot = host.find('.', pos);
        const std::string_view part = (dot == std::string_view::npos)
            ? host.substr(pos)
            : host.substr(pos, dot - pos);
        if (part.empty() || part.size() > 3U) return false;
        int val = 0;
        for (char c : part) {
            if (c < '0' || c > '9') return false;
            val = val * 10 + (c - '0');
        }
        if (val < 0 || val > 255) return false;
        octets[idx++] = val;
        if (dot == std::string_view::npos) break;
        pos = dot + 1U;
    }
    return idx == 4 && host.find('.', pos) == std::string_view::npos && !host.ends_with('.');
}

bool is_local_or_private_host(std::string_view host) {
    if (host.empty()) return true;
    if (host == "localhost" || host == "::1" || host == "::" || host == "0.0.0.0") return true;
    if (host.ends_with(".localhost") || host.ends_with(".local") ||
        host.ends_with(".lan") || host.ends_with(".internal")) {
        return true;
    }
    int ip[4]{};
    if (parse_ipv4_octets(host, ip)) {
        if (ip[0] == 127 || ip[0] == 10 || ip[0] == 0) return true;
        if (ip[0] == 192 && ip[1] == 168) return true;
        if (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31) return true;
        if (ip[0] == 169 && ip[1] == 254) return true;
        return false;
    }
    if (host.find(':') != std::string_view::npos) {
        if (host.starts_with("fe80:") || host.starts_with("fc") || host.starts_with("fd")) {
            return true;
        }
    }
    return false;
}

bool is_china_direct_host(std::string_view host) {
    if (host.ends_with(".cn")) return true;
    for (std::string_view d : kChinaDirectDomains) {
        if (host_matches_domain(host, d)) return true;
    }
    return false;
}

bool is_proxy_required_host(std::string_view host) {
    for (std::string_view d : kProxyRequiredDomains) {
        if (host_matches_domain(host, d)) return true;
    }
    return false;
}

std::vector<std::string> split_hint_tokens(std::string_view raw) {
    const std::string low = ascii_lower(trim_copy(raw));
    std::vector<std::string> tokens;
    std::string cur;
    for (unsigned char c : low) {
        if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
            cur.push_back(static_cast<char>(c));
        } else if (!cur.empty()) {
            tokens.push_back(std::move(cur));
            cur.clear();
        }
    }
    if (!cur.empty()) tokens.push_back(std::move(cur));
    return tokens;
}

bool is_overseas_provider_hint(std::string_view hint) {
    const std::string low = ascii_lower(trim_copy(hint));
    if (low.empty()) return false;
    if (low.find("x.ai") != std::string::npos || low.find("openrouter") != std::string::npos ||
        low.find("anthropic") != std::string::npos || low.find("openai") != std::string::npos ||
        low.find("googleapis") != std::string::npos || low.find("huggingface") != std::string::npos ||
        low.find("perplexity") != std::string::npos || low.find("fireworks") != std::string::npos ||
        low.find("deepinfra") != std::string::npos || low.find("cerebras") != std::string::npos ||
        low.find("sambanova") != std::string::npos || low.find("antigravity") != std::string::npos ||
        low.find("copilot") != std::string::npos || low.find("github") != std::string::npos) {
        return true;
    }
    static constexpr std::string_view kOverseasTokens[] = {
        "openai", "chatgpt", "gpt", "anthropic", "claude", "google", "gemini", "vertex",
        "openrouter", "xai", "grok", "groq", "perplexity", "together", "fireworks",
        "mistral", "cohere", "huggingface", "hf", "github", "copilot", "cursor",
        "replicate", "deepinfra", "cerebras", "sambanova", "azure", "aws", "bedrock",
        "cloudflare", "antigravity"
    };
    const auto tokens = split_hint_tokens(low);
    for (const auto& t : tokens) {
        for (std::string_view k : kOverseasTokens) {
            if (t == k) return true;
        }
    }
    return false;
}

bool is_domestic_provider_hint(std::string_view hint) {
    const std::string low = ascii_lower(trim_copy(hint));
    if (low.empty()) return false;
    if (low.find("deepseek") != std::string::npos || low.find("moonshot") != std::string::npos ||
        low.find("dashscope") != std::string::npos || low.find("bigmodel") != std::string::npos ||
        low.find("zhipu") != std::string::npos || low.find("siliconflow") != std::string::npos ||
        low.find("volcengine") != std::string::npos || low.find("volces") != std::string::npos ||
        low.find("doubao") != std::string::npos || low.find("minimax") != std::string::npos ||
        low.find("baichuan") != std::string::npos || low.find("stepfun") != std::string::npos ||
        low.find("lingyi") != std::string::npos || low.find("modelscope") != std::string::npos ||
        low.find("hunyuan") != std::string::npos || low.find("qianfan") != std::string::npos ||
        low.find("aliyun") != std::string::npos || low.find("ollama") != std::string::npos ||
        low.find("lmstudio") != std::string::npos || low.find("localhost") != std::string::npos) {
        return true;
    }
    static constexpr std::string_view kDomesticTokens[] = {
        "deepseek", "kimi", "moonshot", "qwen", "dashscope", "aliyun", "zhipu", "glm",
        "bigmodel", "volc", "volcengine", "doubao", "ark", "siliconflow", "minimax",
        "minimaxi", "baidu", "qianfan", "hunyuan", "tencent", "xfyun", "spark",
        "baichuan", "stepfun", "lingyi", "modelscope", "ollama", "lmstudio", "vllm", "local"
    };
    const auto tokens = split_hint_tokens(low);
    for (const auto& t : tokens) {
        for (std::string_view k : kDomesticTokens) {
            if (t == k) return true;
        }
    }
    return false;
}

std::string build_adaptive_no_proxy_csv(std::string_view base_csv) {
    std::string combined = trim_copy(base_csv);
    for (std::string_view d : kChinaDirectDomains) {
        if (!combined.empty()) combined.push_back(',');
        combined.append(d);
    }
    return normalize_no_proxy_csv(combined);
}

std::string build_adaptive_winhttp_bypass_spec(std::string_view base_csv) {
    std::string combined = trim_copy(base_csv);
    for (std::string_view d : kChinaDirectDomains) {
        if (!combined.empty()) combined.push_back(',');
        combined.append(d);
        combined.append(",*.");
        combined.append(d);
    }
    return to_winhttp_bypass_spec(combined);
}

std::vector<std::pair<std::string, std::string>> cleared_proxy_env_overrides() {
    return {
        {"HTTP_PROXY", ""},
        {"HTTPS_PROXY", ""},
        {"ALL_PROXY", ""},
        {"http_proxy", ""},
        {"https_proxy", ""},
        {"all_proxy", ""},
        {"NO_PROXY", ""},
        {"no_proxy", ""}
    };
}

std::vector<std::pair<std::string, std::string>> active_proxy_env_overrides(
    const std::string& proxy_url,
    const std::string& no_proxy_csv) {
    return {
        {"HTTP_PROXY", proxy_url},
        {"HTTPS_PROXY", proxy_url},
        {"ALL_PROXY", proxy_url},
        {"http_proxy", proxy_url},
        {"https_proxy", proxy_url},
        {"all_proxy", proxy_url},
        {"NO_PROXY", no_proxy_csv},
        {"no_proxy", no_proxy_csv}
    };
}

} // namespace

Json NetworkProxySettings::to_json() const {
    return O{
        {"mode", mode},
        {"proxyUrl", proxy_url},
        {"bypass", bypass},
        {"applyToSandbox", apply_to_sandbox}
    };
}

NetworkProxySettings NetworkProxySettings::from_json(const Json& j) {
    NetworkProxySettings out;
    if (!j.is_object()) return out;
    const std::string m = ascii_lower(trim_copy(jstr(j, "mode", "auto")));
    if (m == "global" || m == "none" || m == "auto") {
        out.mode = m;
    }
    out.proxy_url = normalize_proxy_url(jstr(j, "proxyUrl"));
    const std::string raw_bypass = jstr(j, "bypass");
    out.bypass = raw_bypass.empty() ? std::string("localhost,127.0.0.1,::1") : normalize_no_proxy_csv(raw_bypass);
    out.apply_to_sandbox = jbool(j, "applyToSandbox", false);
    return out;
}

Json ProxyCandidateProbe::to_json() const {
    return O{
        {"proxyUrl", proxy_url},
        {"protocol", protocol},
        {"source", source},
        {"portAlive", port_alive},
        {"reachable", reachable},
        {"latencyMs", latency_ms},
        {"testTarget", test_target},
        {"error", error}
    };
}

Json SystemProxyInfo::to_json() const {
    Json::Array detected;
    for (const auto& u : detected_local_proxies) detected.emplace_back(u);
    Json::Array candidates;
    for (const auto& c : proxy_candidates) candidates.emplace_back(c.to_json());
    return O{
        {"enabled", enabled},
        {"autoDetect", auto_detect},
        {"autoConfigUrl", auto_config_url},
        {"source", source},
        {"proxyUrl", proxy_url},
        {"httpProxy", http_proxy},
        {"httpsProxy", https_proxy},
        {"bypass", bypass},
        {"detectedLocalProxies", std::move(detected)},
        {"proxyCandidates", std::move(candidates)},
        {"bestProxyUrl", best_proxy_url},
        {"bestProxyLatencyMs", best_proxy_latency_ms},
        {"directDomesticOk", direct_domestic_ok},
        {"directDomesticLatencyMs", direct_domestic_latency_ms},
        {"directOverseasOk", direct_overseas_ok},
        {"directOverseasLatencyMs", direct_overseas_latency_ms},
        {"latencyTested", latency_tested}
    };
}

Json ResolvedNetworkProxy::to_json() const {
    return O{
        {"mode", mode},
        {"useProxy", use_proxy},
        {"useWinHttpAuto", use_winhttp_auto},
        {"activeProxyUrl", active_proxy_url},
        {"winhttpProxySpec", winhttp_proxy_spec},
        {"noProxyCsv", no_proxy_csv},
        {"sandboxProxyUrl", sandbox_proxy_url},
        {"summary", summary}
    };
}

std::string normalize_proxy_url(std::string_view raw) {
    std::string s = trim_copy(raw);
    if (s.empty()) return {};
    // Strip control chars / stray trailing slash
    for (unsigned char c : s) {
        if (c < 0x21U || c == 0x7FU) return {};
    }
    if (s.find('=') != std::string::npos && s.find("://") == std::string::npos) {
        std::string h, hs, prim;
        parse_windows_proxy_server_string(s, h, hs, prim);
        return prim;
    }
    if (s.find("://") == std::string::npos) {
        s = "http://" + s;
    }
    while (s.size() > 8U && s.back() == '/') s.pop_back();
    return s;
}

std::string validate_global_proxy_url(std::string_view raw) {
    const std::string norm = normalize_proxy_url(raw);
    if (norm.empty()) {
        return "全局代理模式下请填写有效的代理地址（例如 http://127.0.0.1:10808）";
    }
    const auto sep = norm.find("://");
    if (sep == std::string::npos) {
        return "代理地址格式无效，请使用 http://host:port 或 socks5://host:port";
    }
    const std::string scheme = ascii_lower(norm.substr(0, sep));
    if (scheme != "http" && scheme != "https" && scheme != "socks5" && scheme != "socks5h") {
        return "仅支持 http://、https://、socks5:// 或 socks5h:// 代理协议";
    }
    const std::string rest = norm.substr(sep + 3U);
    if (rest.empty()) {
        return "代理地址缺少主机与端口";
    }
    const std::string host = extract_host_from_url(norm);
    if (host.empty()) {
        return "代理地址中的主机名无效";
    }
    // Verify port presence & valid range 1..65535
    std::string authority = rest;
    if (const auto slash = authority.find('/'); slash != std::string::npos) authority.resize(slash);
    if (const auto at = authority.rfind('@'); at != std::string::npos) authority = authority.substr(at + 1U);
    std::size_t colon = std::string::npos;
    if (!authority.empty() && authority.front() == '[') {
        const auto rb = authority.find(']');
        if (rb != std::string::npos && rb + 1U < authority.size() && authority[rb + 1U] == ':') {
            colon = rb + 1U;
        }
    } else {
        colon = authority.rfind(':');
    }
    if (colon == std::string::npos || colon + 1U >= authority.size()) {
        return "请填写完整的代理端口（例如 http://127.0.0.1:10808）";
    }
    const std::string port_str = authority.substr(colon + 1U);
    if (port_str.size() > 5U || !std::all_of(port_str.begin(), port_str.end(),
                                             [](unsigned char c) { return c >= '0' && c <= '9'; })) {
        return "代理端口必须是 1~65535 的数字";
    }
    const int port = std::stoi(port_str);
    if (port < 1 || port > 65535) {
        return "代理端口必须在 1~65535 之间";
    }
    return {};
}

std::string normalize_no_proxy_csv(std::string_view raw) {
    std::vector<std::string> items;
    std::set<std::string> seen;
    auto push_item = [&](std::string_view token) {
        std::string t = trim_copy(token);
        if (t.empty()) return;
        const std::string low = ascii_lower(t);
        if (low == "<local>") return;
        if (seen.insert(low).second) {
            items.push_back(t);
        }
    };
    push_item("localhost");
    push_item("127.0.0.1");
    push_item("::1");

    std::size_t pos = 0;
    while (pos < raw.size()) {
        const auto sep = raw.find_first_of(",; \t\r\n", pos);
        const auto piece = raw.substr(pos, sep == std::string_view::npos ? std::string_view::npos : sep - pos);
        push_item(piece);
        if (sep == std::string_view::npos) break;
        pos = sep + 1U;
    }

    std::ostringstream oss;
    for (std::size_t i = 0; i < items.size(); ++i) {
        if (i > 0) oss << ',';
        oss << items[i];
    }
    return oss.str();
}

std::string to_winhttp_bypass_spec(std::string_view raw_csv) {
    const std::string norm = normalize_no_proxy_csv(raw_csv);
    std::ostringstream oss;
    std::size_t pos = 0;
    bool first = true;
    while (pos <= norm.size()) {
        const auto comma = norm.find(',', pos);
        const std::string_view token = (comma == std::string_view::npos)
            ? std::string_view(norm).substr(pos)
            : std::string_view(norm).substr(pos, comma - pos);
        if (!token.empty()) {
            if (!first) oss << ';';
            first = false;
            // WinHttpOpen(WINHTTP_ACCESS_TYPE_NAMED_PROXY) rejects bare IPv6 literals like "::1"
            // with ERROR_INVALID_PARAMETER (87); wrap unbracketed IPv6 literals in "[...]".
            const auto first_colon = token.find(':');
            const bool is_bare_ipv6 = first_colon != std::string_view::npos &&
                                      token.rfind(':') != first_colon &&
                                      token.front() != '[';
            if (is_bare_ipv6) {
                oss << '[' << token << ']';
            } else {
                oss << token;
            }
        }
        if (comma == std::string_view::npos) break;
        pos = comma + 1U;
    }
    if (!first) oss << ';';
    oss << "<local>";
    return oss.str();
}

std::string to_winhttp_proxy_spec(std::string_view normalized_url) {
    const std::string norm = normalize_proxy_url(normalized_url);
    const auto sep = norm.find("://");
    if (sep == std::string::npos) return {};
    const std::string scheme = ascii_lower(norm.substr(0, sep));
    if (scheme != "http" && scheme != "https") {
        // WinHTTP named proxy only supports HTTP/HTTPS proxy tunnels natively.
        return {};
    }
    std::string authority = norm.substr(sep + 3U);
    if (const auto slash = authority.find('/'); slash != std::string::npos) authority.resize(slash);
    if (const auto at = authority.rfind('@'); at != std::string::npos) authority = authority.substr(at + 1U);
    return authority;
}

bool is_loopback_proxy_url(std::string_view normalized_url) {
    const std::string host = extract_host_from_url(normalized_url);
    return host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "0.0.0.0" || host.starts_with("127.");
}

bool url_prefers_direct(std::string_view url_or_host) {
    const std::string host = extract_host_from_url(url_or_host);
    if (host.empty()) return false;
    return is_local_or_private_host(host) || is_china_direct_host(host);
}

bool url_requires_proxy(std::string_view url_or_host) {
    const std::string host = extract_host_from_url(url_or_host);
    if (host.empty()) return false;
    if (is_local_or_private_host(host)) return false;
    if (is_china_direct_host(host)) return false;
    return is_proxy_required_host(host);
}

bool url_matches_bypass(std::string_view url_or_host, std::string_view bypass_csv) {
    const std::string host = extract_host_from_url(url_or_host);
    if (host.empty() || bypass_csv.empty()) return false;
    std::size_t pos = 0;
    while (pos < bypass_csv.size()) {
        const auto sep = bypass_csv.find_first_of(",; \t\r\n", pos);
        std::string token = ascii_lower(trim_copy(
            bypass_csv.substr(pos, sep == std::string_view::npos ? std::string_view::npos : sep - pos)));
        if (!token.empty()) {
            if (token == "<local>") {
                if (is_local_or_private_host(host) || host.find('.') == std::string::npos) return true;
            } else {
                if (token.size() >= 2U && token.front() == '[' && token.back() == ']') {
                    token = token.substr(1U, token.size() - 2U);
                }
                if (token.starts_with("*.")) {
                    const std::string_view suffix = std::string_view(token).substr(2U);
                    if (host_matches_domain(host, suffix)) return true;
                } else if (token.front() == '.') {
                    const std::string_view suffix = std::string_view(token).substr(1U);
                    if (host_matches_domain(host, suffix)) return true;
                } else if (host == token || host_matches_domain(host, token)) {
                    return true;
                }
            }
        }
        if (sep == std::string_view::npos) break;
        pos = sep + 1U;
    }
    return false;
}

namespace {
struct LearnedHostRoute {
    bool requires_proxy = false;
    std::chrono::steady_clock::time_point updated_at{};
};

std::mutex& route_cache_mutex() {
    static std::mutex m;
    return m;
}

std::unordered_map<std::string, LearnedHostRoute>& route_cache_map() {
    static std::unordered_map<std::string, LearnedHostRoute> cache;
    return cache;
}
} // namespace

AutoRouteDecision decide_auto_proxy_route(std::string_view target_url,
                                          std::string_view bypass_csv) {
    const std::string host = extract_host_from_url(target_url);
    if (host.empty()) return AutoRouteDecision::Direct;
    if (is_local_or_private_host(host)) return AutoRouteDecision::Direct;
    if (!bypass_csv.empty() && url_matches_bypass(host, bypass_csv)) return AutoRouteDecision::Direct;
    if (is_china_direct_host(host)) return AutoRouteDecision::Direct;
    if (is_proxy_required_host(host)) return AutoRouteDecision::Proxy;

    {
        std::lock_guard lk(route_cache_mutex());
        auto& m = route_cache_map();
        if (const auto it = m.find(host); it != m.end()) {
            if (std::chrono::steady_clock::now() - it->second.updated_at < std::chrono::minutes(10)) {
                return it->second.requires_proxy ? AutoRouteDecision::Proxy : AutoRouteDecision::Direct;
            }
            m.erase(it);
        }
    }
    return AutoRouteDecision::TryDirectFirst;
}

void record_auto_proxy_host_outcome(std::string_view target_url, bool requires_proxy) {
    const std::string host = extract_host_from_url(target_url);
    if (host.empty() || is_local_or_private_host(host)) return;
    std::lock_guard lk(route_cache_mutex());
    auto& m = route_cache_map();
    if (m.size() >= 512U && m.find(host) == m.end()) {
        m.clear();
    }
    m[host] = LearnedHostRoute{requires_proxy, std::chrono::steady_clock::now()};
}

void clear_auto_proxy_route_cache() {
    std::lock_guard lk(route_cache_mutex());
    route_cache_map().clear();
}

bool cli_engine_requires_proxy(std::string_view engine_id,
                               std::string_view provider_hint,
                               std::string_view base_url) {
    const std::string clean_base = trim_copy(base_url);
    if (!clean_base.empty()) {
        // Custom gateways follow the operator's available proxy and NO_PROXY,
        // just as unknown domains do on the native HTTP path.
        return !url_prefers_direct(clean_base);
    }
    const std::string eng = ascii_lower(trim_copy(engine_id));
    const std::string hint = trim_copy(provider_hint);

    // 海外原生 Code CLI：默认需要代理
    if (eng == "codex" || eng == "claude-code" || eng == "gemini-cli" || eng == "antigravity") {
        return true;
    }
    // 国内原生 Code CLI：默认直连，除非 provider_hint 显式指向海外厂商
    if (eng == "deepseek-harness" || eng == "kimi-code" || eng == "qwen-code") {
        return !hint.empty() && is_overseas_provider_hint(hint);
    }
    // 多源聚合 CLI（Hermes / OpenCode）：若 provider_hint 明确匹配国内厂商则直连，否则默认走代理（并把国内域名写入 NO_PROXY）
    if (eng == "hermes" || eng == "opencode") {
        if (!hint.empty() && is_domestic_provider_hint(hint) && !is_overseas_provider_hint(hint)) {
            return false;
        }
        return true;
    }
    // 兜底：未知引擎按 provider_hint 判断
    if (!hint.empty()) {
        if (is_domestic_provider_hint(hint) && !is_overseas_provider_hint(hint)) return false;
        if (is_overseas_provider_hint(hint)) return true;
    }
    return false;
}

#ifdef _WIN32
namespace {

bool extract_loopback_port(std::string_view url, int& out_port) {
    const std::string norm = normalize_proxy_url(url);
    if (norm.empty() || !is_loopback_proxy_url(norm)) return false;
    const auto sep = norm.find("://");
    if (sep == std::string::npos) return false;
    std::string auth = norm.substr(sep + 3U);
    if (const auto slash = auth.find('/'); slash != std::string::npos) auth.resize(slash);
    if (const auto at = auth.rfind('@'); at != std::string::npos) auth = auth.substr(at + 1U);
    const auto colon = auth.rfind(':');
    if (colon == std::string::npos || colon + 1U >= auth.size()) return false;
    const std::string ps = auth.substr(colon + 1U);
    if (ps.size() > 5U || !std::all_of(ps.begin(), ps.end(), [](unsigned char c) { return c >= '0' && c <= '9'; })) {
        return false;
    }
    const int p = std::stoi(ps);
    if (p < 1 || p > 65535) return false;
    out_port = p;
    return true;
}

SOCKET connect_loopback_nonblocking(int port, int timeout_ms) {
    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) return INVALID_SOCKET;
    u_long nb = 1;
    ioctlsocket(s, FIONBIO, &nb);
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<u_short>(port));
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    int rc = connect(s, reinterpret_cast<const sockaddr*>(&addr), sizeof(addr));
    if (rc == SOCKET_ERROR) {
        const int err = WSAGetLastError();
        if (err != WSAEWOULDBLOCK && err != WSAEINPROGRESS) {
            closesocket(s);
            return INVALID_SOCKET;
        }
        fd_set wfds, efds;
        FD_ZERO(&wfds);
        FD_ZERO(&efds);
        FD_SET(s, &wfds);
        FD_SET(s, &efds);
        timeval tv{};
        tv.tv_sec = timeout_ms / 1000;
        tv.tv_usec = (timeout_ms % 1000) * 1000;
        const int sel = select(0, nullptr, &wfds, &efds, &tv);
        if (sel <= 0 || FD_ISSET(s, &efds) || !FD_ISSET(s, &wfds)) {
            closesocket(s);
            return INVALID_SOCKET;
        }
        int so_err = 0;
        int so_len = sizeof(so_err);
        if (getsockopt(s, SOL_SOCKET, SO_ERROR, reinterpret_cast<char*>(&so_err), &so_len) != 0 || so_err != 0) {
            closesocket(s);
            return INVALID_SOCKET;
        }
    }
    nb = 0;
    ioctlsocket(s, FIONBIO, &nb);
    DWORD io_to = static_cast<DWORD>(std::max(50, timeout_ms));
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&io_to), sizeof(io_to));
    setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, reinterpret_cast<const char*>(&io_to), sizeof(io_to));
    return s;
}

std::string probe_single_loopback_proxy_port(int port) {
    // 1. Test HTTP / mixed proxy via CONNECT handshake (200 / 407 / 502 / 503 / 504 / 403; excludes normal web servers returning 400/404/405).
    {
        SOCKET s = connect_loopback_nonblocking(port, 90);
        if (s == INVALID_SOCKET) return {};
        static constexpr const char kConnectReq[] =
            "CONNECT 127.0.0.1:1 HTTP/1.1\r\nHost: 127.0.0.1:1\r\n\r\n";
        const int sent = send(s, kConnectReq, static_cast<int>(sizeof(kConnectReq) - 1U), 0);
        char buf[256]{};
        int got = 0;
        if (sent > 0) {
            got = recv(s, buf, static_cast<int>(sizeof(buf) - 1U), 0);
        }
        closesocket(s);
        if (got >= 12) {
            std::string_view resp(buf, static_cast<std::size_t>(got));
            if (resp.starts_with("HTTP/1.1 ") || resp.starts_with("HTTP/1.0 ")) {
                const std::string_view code = resp.substr(9, 3);
                if (code == "200" || code == "407" || code == "502" || code == "503" || code == "504" || code == "403") {
                    return "http://127.0.0.1:" + std::to_string(port);
                }
            }
        }
    }

    // 2. Test pure SOCKS5 proxy handshake (\x05\x01\x00 -> \x05 <method != 0xFF>).
    {
        SOCKET s = connect_loopback_nonblocking(port, 90);
        if (s == INVALID_SOCKET) return {};
        static constexpr unsigned char kSocksHello[3] = {0x05, 0x01, 0x00};
        const int sent = send(s, reinterpret_cast<const char*>(kSocksHello), sizeof(kSocksHello), 0);
        unsigned char resp[8]{};
        int got = 0;
        if (sent == sizeof(kSocksHello)) {
            got = recv(s, reinterpret_cast<char*>(resp), sizeof(resp), 0);
        }
        closesocket(s);
        if (got >= 2 && resp[0] == 0x05 && resp[1] != 0xFF) {
            return "socks5://127.0.0.1:" + std::to_string(port);
        }
    }
    return {};
}

} // namespace
#endif

std::vector<std::string> probe_active_local_proxies(const std::vector<std::string>& priority_urls,
                                                    bool force_refresh) {
#ifdef _WIN32
    static const bool wsa_ok = []() {
        WSADATA wsa{};
        return WSAStartup(MAKEWORD(2, 2), &wsa) == 0;
    }();
    if (!wsa_ok) return {};

    static std::mutex cache_mu;
    static std::vector<std::string> cached_results;
    static std::string cached_priority_sig;
    static std::chrono::steady_clock::time_point cached_at{};

    std::string priority_sig;
    for (const auto& u : priority_urls) {
        priority_sig += u;
        priority_sig.push_back('|');
    }
    const auto now = std::chrono::steady_clock::now();
    if (!force_refresh) {
        std::lock_guard lk(cache_mu);
        if (cached_at.time_since_epoch().count() != 0 &&
            cached_priority_sig == priority_sig &&
            now - cached_at < std::chrono::seconds(5)) {
            return cached_results;
        }
    }

    std::vector<int> ports;
    auto push_port = [&](int p) {
        if (p < 1 || p > 65535) return;
        if (std::find(ports.begin(), ports.end(), p) == ports.end()) {
            ports.push_back(p);
        }
    };
    for (const auto& u : priority_urls) {
        int p = 0;
        if (extract_loopback_port(u, p)) push_port(p);
    }
    // 常见本地代理客户端默认端口：
    // v2rayN (10808/10809/10810), Clash/Mihomo/Clash Verge (7890/7897/7891/7893/7899),
    // Sing-box/NekoRay (2080/2081), Shadowsocks/V2Ray (1080/1081/10800/10801/10802),
    // FlClash/Hiddify/v2rayA (12334/20171/20172/9910).
    static constexpr int kCommonPorts[] = {
        10808, 7897, 7890, 10809, 10810, 7891, 7893, 2080, 2081,
        1080, 1081, 10801, 10802, 20171, 20172, 9910, 12334, 7899, 10800
    };
    for (int p : kCommonPorts) push_port(p);

    std::vector<std::string> slot_results(ports.size());
    std::vector<std::jthread> workers;
    workers.reserve(ports.size());
    for (std::size_t i = 0; i < ports.size(); ++i) {
        workers.emplace_back([port = ports[i], &slot_results, i]() {
            slot_results[i] = probe_single_loopback_proxy_port(port);
        });
    }
    workers.clear(); // Join all probes concurrently (~100-180ms total wall time).

    std::vector<std::string> found;
    for (auto& r : slot_results) {
        if (!r.empty() && std::find(found.begin(), found.end(), r) == found.end()) {
            found.push_back(std::move(r));
        }
    }
    {
        std::lock_guard lk(cache_mu);
        cached_results = found;
        cached_priority_sig = std::move(priority_sig);
        cached_at = std::chrono::steady_clock::now();
    }
    return found;
#else
    (void)priority_urls;
    (void)force_refresh;
    return {};
#endif
}

SystemProxyInfo detect_system_proxy_info(bool force_probe) {
    SystemProxyInfo info;
    info.source = "none";
#ifdef _WIN32
    // Ensure startup environment snapshot is captured before any process-env mutation.
    const auto& init_env = startup_env_proxy();
    std::vector<std::string> priority_local_urls;

    // 1. Official WinHTTP IE / Windows System Proxy API (reads manual proxy + PAC + WPAD auto-detect).
    WINHTTP_CURRENT_USER_IE_PROXY_CONFIG ie_cfg{};
    if (WinHttpGetIEProxyConfigForCurrentUser(&ie_cfg)) {
        info.auto_detect = (ie_cfg.fAutoDetect != FALSE);
        if (ie_cfg.lpszAutoConfigUrl) {
            info.auto_config_url = trim_copy(wide_to_utf8(ie_cfg.lpszAutoConfigUrl));
            GlobalFree(ie_cfg.lpszAutoConfigUrl);
        }
        if (ie_cfg.lpszProxy) {
            const std::string raw_proxy = trim_copy(wide_to_utf8(ie_cfg.lpszProxy));
            GlobalFree(ie_cfg.lpszProxy);
            if (!raw_proxy.empty()) {
                parse_windows_proxy_server_string(raw_proxy, info.http_proxy, info.https_proxy, info.proxy_url);
                if (!info.proxy_url.empty()) {
                    info.enabled = true;
                    info.source = "windows-system";
                    priority_local_urls.push_back(info.proxy_url);
                }
            }
        }
        if (ie_cfg.lpszProxyBypass) {
            info.bypass = normalize_no_proxy_csv(wide_to_utf8(ie_cfg.lpszProxyBypass));
            GlobalFree(ie_cfg.lpszProxyBypass);
        }
        if (!info.enabled && !info.auto_config_url.empty()) {
            info.enabled = true;
            info.source = "windows-pac";
        }
    }

    // 2. Direct HKCU Internet Settings inspection:
    //    - If ProxyEnable == 1, adopt immediately as windows-registry.
    //    - Even if ProxyEnable == 0 (e.g. proxy client switched to TUN mode), remember ProxyServer as top probe priority!
    {
        HKEY hkey = nullptr;
        if (RegOpenKeyExW(HKEY_CURRENT_USER,
                          L"Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
                          0, KEY_READ, &hkey) == ERROR_SUCCESS) {
            DWORD enabled = 0;
            DWORD sz = sizeof(enabled);
            const bool has_enable = (RegQueryValueExW(hkey, L"ProxyEnable", nullptr, nullptr,
                                                      reinterpret_cast<LPBYTE>(&enabled), &sz) == ERROR_SUCCESS);
            wchar_t buf[1024]{};
            DWORD bsz = sizeof(buf);
            const bool has_server = (RegQueryValueExW(hkey, L"ProxyServer", nullptr, nullptr,
                                                      reinterpret_cast<LPBYTE>(buf), &bsz) == ERROR_SUCCESS && buf[0] != L'\0');
            if (has_server) {
                std::string reg_http, reg_https, reg_prim;
                parse_windows_proxy_server_string(wide_to_utf8(buf), reg_http, reg_https, reg_prim);
                if (!reg_prim.empty()) {
                    priority_local_urls.push_back(reg_prim);
                    if (!info.enabled && has_enable && enabled == 1) {
                        info.http_proxy = reg_http;
                        info.https_proxy = reg_https;
                        info.proxy_url = reg_prim;
                        info.enabled = true;
                        info.source = "windows-registry";
                    }
                }
            }
            if (!info.enabled && has_enable && enabled == 1) {
                wchar_t bypass_buf[2048]{};
                DWORD bp_sz = sizeof(bypass_buf);
                if (RegQueryValueExW(hkey, L"ProxyOverride", nullptr, nullptr,
                                     reinterpret_cast<LPBYTE>(bypass_buf), &bp_sz) == ERROR_SUCCESS && bypass_buf[0] != L'\0') {
                    info.bypass = normalize_no_proxy_csv(wide_to_utf8(bypass_buf));
                }
            }
            RegCloseKey(hkey);
        }
    }

    // 3. Fallback to startup OS environment variables (HTTP_PROXY / HTTPS_PROXY / ALL_PROXY).
    if (!info.enabled) {
        const std::string env_p = !init_env.https_proxy.empty() ? init_env.https_proxy
            : (!init_env.http_proxy.empty() ? init_env.http_proxy : init_env.all_proxy);
        if (!env_p.empty()) {
            const std::string norm = normalize_proxy_url(env_p);
            if (!norm.empty()) {
                info.enabled = true;
                info.source = "environment";
                info.proxy_url = norm;
                info.http_proxy = !init_env.http_proxy.empty() ? normalize_proxy_url(init_env.http_proxy) : norm;
                info.https_proxy = !init_env.https_proxy.empty() ? normalize_proxy_url(init_env.https_proxy) : norm;
                priority_local_urls.push_back(norm);
                if (!init_env.no_proxy.empty()) {
                    info.bypass = normalize_no_proxy_csv(init_env.no_proxy);
                }
            }
        }
    }

    // 4. Probe active local desktop proxies (v2rayN / Clash Verge / Mihomo / etc.) via fast HTTP CONNECT / SOCKS5 handshake.
    //    Always populate detected_local_proxies for UI selection, and auto-adopt when Windows system proxy is off (e.g. TUN mode).
    info.detected_local_proxies = probe_active_local_proxies(priority_local_urls, force_probe);
    if (!info.enabled && !info.detected_local_proxies.empty()) {
        info.enabled = true;
        info.source = "local-probe";
        info.proxy_url = info.detected_local_proxies.front();
        info.http_proxy = info.proxy_url;
        info.https_proxy = info.proxy_url;
    }
#else
    (void)force_probe;
#endif
    if (info.bypass.empty()) {
        info.bypass = "localhost,127.0.0.1,::1";
    }
    return info;
}

#ifdef _WIN32
namespace {

bool ensure_winsock_initialized() {
    static const bool ok = []() {
        WSADATA wsa{};
        return WSAStartup(MAKEWORD(2, 2), &wsa) == 0;
    }();
    return ok;
}

bool parse_proxy_endpoint_parts(std::string_view raw_url,
                                std::string& out_scheme,
                                std::string& out_host,
                                int& out_port) {
    const std::string norm = normalize_proxy_url(raw_url);
    const auto sep = norm.find("://");
    if (sep == std::string::npos) return false;
    out_scheme = ascii_lower(norm.substr(0, sep));
    if (out_scheme != "http" && out_scheme != "https" && out_scheme != "socks5" && out_scheme != "socks5h") {
        return false;
    }
    std::string auth = norm.substr(sep + 3U);
    if (const auto slash = auth.find('/'); slash != std::string::npos) auth.resize(slash);
    if (const auto at = auth.rfind('@'); at != std::string::npos) auth = auth.substr(at + 1U);
    if (auth.empty()) return false;
    std::size_t colon = std::string::npos;
    if (auth.front() == '[') {
        const auto rb = auth.find(']');
        if (rb == std::string::npos || rb + 1U >= auth.size() || auth[rb + 1U] != ':') return false;
        out_host = auth.substr(1U, rb - 1U);
        colon = rb + 1U;
    } else {
        colon = auth.rfind(':');
        if (colon == std::string::npos) return false;
        out_host = auth.substr(0, colon);
    }
    const std::string ps = auth.substr(colon + 1U);
    if (out_host.empty() || ps.empty() || ps.size() > 5U ||
        !std::all_of(ps.begin(), ps.end(), [](unsigned char c) { return c >= '0' && c <= '9'; })) {
        return false;
    }
    const int p = std::stoi(ps);
    if (p < 1 || p > 65535) return false;
    out_port = p;
    return true;
}

SOCKET connect_tcp_nonblocking(const std::string& host, int port, int timeout_ms) {
    if (!ensure_winsock_initialized()) return INVALID_SOCKET;
    addrinfo hints{};
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_protocol = IPPROTO_TCP;
    hints.ai_family = AF_UNSPEC;
    addrinfo* res = nullptr;
    const std::string port_str = std::to_string(port);
    if (getaddrinfo(host.c_str(), port_str.c_str(), &hints, &res) != 0 || !res) {
        return INVALID_SOCKET;
    }

    SOCKET connected = INVALID_SOCKET;
    const int clamped_to = std::clamp(timeout_ms, 100, 8000);
    for (addrinfo* ai = res; ai != nullptr; ai = ai->ai_next) {
        SOCKET s = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
        if (s == INVALID_SOCKET) continue;
        u_long nb = 1;
        ioctlsocket(s, FIONBIO, &nb);
        int rc = connect(s, ai->ai_addr, static_cast<int>(ai->ai_addrlen));
        bool ok = (rc == 0);
        if (!ok) {
            const int err = WSAGetLastError();
            if (err == WSAEWOULDBLOCK || err == WSAEINPROGRESS) {
                fd_set wfds, efds;
                FD_ZERO(&wfds);
                FD_ZERO(&efds);
                FD_SET(s, &wfds);
                FD_SET(s, &efds);
                timeval tv{};
                tv.tv_sec = clamped_to / 1000;
                tv.tv_usec = (clamped_to % 1000) * 1000;
                const int sel = select(0, nullptr, &wfds, &efds, &tv);
                if (sel > 0 && FD_ISSET(s, &wfds) && !FD_ISSET(s, &efds)) {
                    int so_err = 0;
                    int so_len = sizeof(so_err);
                    if (getsockopt(s, SOL_SOCKET, SO_ERROR, reinterpret_cast<char*>(&so_err), &so_len) == 0 && so_err == 0) {
                        ok = true;
                    }
                }
            }
        }
        if (ok) {
            nb = 0;
            ioctlsocket(s, FIONBIO, &nb);
            DWORD io_to = static_cast<DWORD>(clamped_to);
            setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&io_to), sizeof(io_to));
            setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, reinterpret_cast<const char*>(&io_to), sizeof(io_to));
            connected = s;
            break;
        }
        closesocket(s);
    }
    freeaddrinfo(res);
    return connected;
}

std::pair<bool, int> probe_direct_http_endpoint(const std::string& host, int port,
                                                std::string_view path, int timeout_ms) {
    const auto t0 = std::chrono::steady_clock::now();
    SOCKET s = connect_tcp_nonblocking(host, port, timeout_ms);
    if (s == INVALID_SOCKET) return {false, -1};
    std::string req = "HEAD ";
    req.append(path);
    req += " HTTP/1.1\r\nHost: ";
    req += host;
    req += "\r\nUser-Agent: DimensionAgent/0.7\r\nConnection: close\r\n\r\n";
    const int sent = send(s, req.data(), static_cast<int>(req.size()), 0);
    char buf[256]{};
    int got = 0;
    if (sent == static_cast<int>(req.size())) {
        got = recv(s, buf, static_cast<int>(sizeof(buf) - 1U), 0);
    }
    closesocket(s);
    if (got >= 12) {
        std::string_view resp(buf, static_cast<std::size_t>(got));
        if (resp.starts_with("HTTP/1.")) {
            const int elapsed = static_cast<int>(std::chrono::duration_cast<std::chrono::milliseconds>(
                std::chrono::steady_clock::now() - t0).count());
            return {true, std::max(1, elapsed)};
        }
    }
    return {false, -1};
}

struct LatencyProbeCache {
    std::mutex mu;
    bool valid = false;
    SystemProxyInfo info;
    std::chrono::steady_clock::time_point updated_at{};
};

LatencyProbeCache& latency_probe_cache() {
    static LatencyProbeCache c;
    return c;
}

void invalidate_latency_probe_cache() {
    auto& c = latency_probe_cache();
    std::lock_guard lk(c.mu);
    c.valid = false;
}

} // namespace
#endif

ProxyCandidateProbe benchmark_single_proxy(std::string_view proxy_url,
                                           std::string_view source,
                                           int timeout_ms,
                                           std::string_view target_host,
                                           int target_port) {
    ProxyCandidateProbe out;
    out.proxy_url = normalize_proxy_url(proxy_url);
    out.source = source.empty() ? std::string("custom") : std::string(source);

#ifdef _WIN32
    std::string scheme, host;
    int port = 0;
    if (!parse_proxy_endpoint_parts(out.proxy_url, scheme, host, port)) {
        out.error = "代理地址格式无效";
        return out;
    }
    out.protocol = (scheme == "socks5" || scheme == "socks5h") ? "socks5" : scheme;

    const std::string t_host = target_host.empty() ? std::string("cp.cloudflare.com") : std::string(target_host);
    const int t_port = (target_port > 0 && target_port <= 65535) ? target_port : 80;
    out.test_target = t_host + ":" + std::to_string(t_port);
    const int eff_to = std::clamp(timeout_ms, 200, 6000);

    if (out.protocol == "socks5") {
        const auto t0 = std::chrono::steady_clock::now();
        SOCKET s = connect_tcp_nonblocking(host, port, eff_to);
        if (s == INVALID_SOCKET) {
            out.error = "代理端口未响应";
            return out;
        }
        static constexpr unsigned char kHello[3] = {0x05, 0x01, 0x00};
        unsigned char hresp[4]{};
        if (send(s, reinterpret_cast<const char*>(kHello), 3, 0) != 3 ||
            recv(s, reinterpret_cast<char*>(hresp), 2, 0) < 2 || hresp[0] != 0x05) {
            closesocket(s);
            out.error = "SOCKS5 握手失败";
            return out;
        }
        out.port_alive = true;
        if (hresp[1] != 0x00) {
            closesocket(s);
            out.error = "SOCKS5 代理需要认证";
            return out;
        }
        // Build SOCKS5 CONNECT domain request
        if (t_host.size() > 255U) {
            closesocket(s);
            out.error = "测试目标域名过长";
            return out;
        }
        std::vector<unsigned char> req;
        req.reserve(7U + t_host.size());
        req.push_back(0x05);
        req.push_back(0x01);
        req.push_back(0x00);
        req.push_back(0x03);
        req.push_back(static_cast<unsigned char>(t_host.size()));
        for (char c : t_host) req.push_back(static_cast<unsigned char>(c));
        req.push_back(static_cast<unsigned char>((t_port >> 8) & 0xFF));
        req.push_back(static_cast<unsigned char>(t_port & 0xFF));
        unsigned char cresp[32]{};
        if (send(s, reinterpret_cast<const char*>(req.data()), static_cast<int>(req.size()), 0) != static_cast<int>(req.size()) ||
            recv(s, reinterpret_cast<char*>(cresp), static_cast<int>(sizeof(cresp)), 0) < 4 ||
            cresp[0] != 0x05 || cresp[1] != 0x00) {
            closesocket(s);
            out.error = "SOCKS5 转发连接外网失败";
            return out;
        }
        const std::string http_probe =
            "GET /generate_204 HTTP/1.1\r\nHost: " + t_host + "\r\nUser-Agent: DimensionAgent/0.7\r\nConnection: close\r\n\r\n";
        char rbuf[256]{};
        int got = 0;
        if (send(s, http_probe.data(), static_cast<int>(http_probe.size()), 0) == static_cast<int>(http_probe.size())) {
            got = recv(s, rbuf, static_cast<int>(sizeof(rbuf) - 1U), 0);
        }
        closesocket(s);
        if (got >= 12 && std::string_view(rbuf, static_cast<std::size_t>(got)).starts_with("HTTP/1.")) {
            out.reachable = true;
            const int ms = static_cast<int>(std::chrono::duration_cast<std::chrono::milliseconds>(
                std::chrono::steady_clock::now() - t0).count());
            out.latency_ms = std::max(1, ms);
            return out;
        }
        out.error = "SOCKS5 代理上游超时无响应";
        return out;
    }

    // HTTP / HTTPS proxy probe: fast single-RTT GET /generate_204 via proxy, fallback to CONNECT tunnel
    {
        const auto t0 = std::chrono::steady_clock::now();
        SOCKET s = connect_tcp_nonblocking(host, port, eff_to);
        if (s == INVALID_SOCKET) {
            out.error = "代理端口未响应";
            return out;
        }
        const std::string host_hdr = (t_port == 80) ? t_host : (t_host + ":" + std::to_string(t_port));
        const std::string req =
            "GET http://" + host_hdr + "/generate_204 HTTP/1.1\r\n"
            "Host: " + host_hdr + "\r\n"
            "User-Agent: DimensionAgent/0.7\r\n"
            "Proxy-Connection: close\r\n"
            "Connection: close\r\n\r\n";
        char rbuf[512]{};
        int got = 0;
        if (send(s, req.data(), static_cast<int>(req.size()), 0) == static_cast<int>(req.size())) {
            got = recv(s, rbuf, static_cast<int>(sizeof(rbuf) - 1U), 0);
        }
        closesocket(s);
        if (got >= 12) {
            std::string_view resp(rbuf, static_cast<std::size_t>(got));
            if (resp.starts_with("HTTP/1.1 ") || resp.starts_with("HTTP/1.0 ")) {
                const std::string code(resp.substr(9, 3));
                if (code == "204" || code == "200" || code == "301" || code == "302" || code == "304") {
                    out.port_alive = true;
                    out.reachable = true;
                    const int ms = static_cast<int>(std::chrono::duration_cast<std::chrono::milliseconds>(
                        std::chrono::steady_clock::now() - t0).count());
                    out.latency_ms = std::max(1, ms);
                    return out;
                }
                if (code == "407") {
                    out.port_alive = true;
                    out.error = "代理需要身份认证 (HTTP 407)";
                    return out;
                }
                if (code == "502" || code == "503" || code == "504") {
                    out.port_alive = true;
                    out.error = "代理上游节点不可达 (HTTP " + code + ")";
                    return out;
                }
            }
        }
    }

    // Fallback: HTTP CONNECT tunnel check (for CONNECT-only proxies)
    {
        const std::string connect_host = target_host.empty() ? std::string("www.gstatic.com") : t_host;
        const int connect_port = (target_port > 0 && target_port <= 65535) ? target_port : 443;
        const auto t0 = std::chrono::steady_clock::now();
        SOCKET s = connect_tcp_nonblocking(host, port, eff_to);
        if (s == INVALID_SOCKET) {
            out.error = "代理端口未响应";
            return out;
        }
        const std::string authority = connect_host + ":" + std::to_string(connect_port);
        const std::string req =
            "CONNECT " + authority + " HTTP/1.1\r\n"
            "Host: " + authority + "\r\n"
            "Proxy-Connection: close\r\n\r\n";
        char rbuf[256]{};
        int got = 0;
        if (send(s, req.data(), static_cast<int>(req.size()), 0) == static_cast<int>(req.size())) {
            got = recv(s, rbuf, static_cast<int>(sizeof(rbuf) - 1U), 0);
        }
        closesocket(s);
        if (got >= 12) {
            std::string_view resp(rbuf, static_cast<std::size_t>(got));
            if (resp.starts_with("HTTP/1.1 ") || resp.starts_with("HTTP/1.0 ")) {
                const std::string code(resp.substr(9, 3));
                if (code == "200") {
                    out.port_alive = true;
                    out.reachable = true;
                    out.test_target = authority;
                    const int ms = static_cast<int>(std::chrono::duration_cast<std::chrono::milliseconds>(
                        std::chrono::steady_clock::now() - t0).count());
                    out.latency_ms = std::max(1, ms);
                    return out;
                }
                if (code == "407") {
                    out.port_alive = true;
                    out.error = "代理需要身份认证 (HTTP 407)";
                    return out;
                }
                if (code == "502" || code == "503" || code == "504" || code == "403") {
                    out.port_alive = true;
                    out.error = "代理连接外网失败 (HTTP " + code + ")";
                    return out;
                }
            }
        }
        if (out.error.empty()) {
            out.error = out.port_alive ? "代理测试超时或上游无响应" : "未识别为有效代理端口";
        }
    }
    return out;
#else
    (void)timeout_ms;
    (void)target_host;
    (void)target_port;
    out.error = "当前平台不支持代理测速";
    return out;
#endif
}

SystemProxyInfo probe_network_proxy_with_latency(const std::vector<std::string>& extra_candidates,
                                                 bool force_refresh) {
#ifdef _WIN32
    const auto now = std::chrono::steady_clock::now();
    if (!force_refresh && extra_candidates.empty()) {
        auto& c = latency_probe_cache();
        std::lock_guard lk(c.mu);
        if (c.valid && now - c.updated_at < std::chrono::seconds(30)) {
            return c.info;
        }
    }

    SystemProxyInfo info = detect_system_proxy_info(force_refresh);

    // Collect deduplicated proxy candidates preserving their original source
    struct CandidateInput {
        std::string url;
        std::string source;
    };
    std::vector<CandidateInput> inputs;
    std::set<std::string> seen;
    auto add_candidate = [&](std::string_view raw_url, std::string_view src) {
        const std::string norm = normalize_proxy_url(raw_url);
        if (norm.empty()) return;
        const std::string key = ascii_lower(norm);
        if (seen.insert(key).second) {
            inputs.push_back({norm, std::string(src)});
        }
    };

    if (!info.proxy_url.empty()) {
        add_candidate(info.proxy_url, info.source.empty() ? "windows-system" : info.source);
    }
    for (const auto& u : info.detected_local_proxies) {
        add_candidate(u, "local-probe");
    }
    for (const auto& u : extra_candidates) {
        add_candidate(u, "custom");
    }

    // Run all proxy latency tests + direct domestic/overseas reachability baselines concurrently
    std::vector<ProxyCandidateProbe> results(inputs.size());
    std::pair<bool, int> dom_direct{false, -1};
    std::pair<bool, int> ov_direct{false, -1};

    {
        std::vector<std::jthread> workers;
        workers.reserve(inputs.size() + 2U);
        for (std::size_t i = 0; i < inputs.size(); ++i) {
            workers.emplace_back([&, i]() {
                results[i] = benchmark_single_proxy(inputs[i].url, inputs[i].source, 2200);
            });
        }
        workers.emplace_back([&]() {
            dom_direct = probe_direct_http_endpoint("connectivitycheck.platform.hicloud.com", 80, "/generate_204", 1500);
            if (!dom_direct.first) {
                dom_direct = probe_direct_http_endpoint("www.baidu.com", 80, "/", 1500);
            }
        });
        workers.emplace_back([&]() {
            ov_direct = probe_direct_http_endpoint("cp.cloudflare.com", 80, "/generate_204", 1500);
        });
    }

    // Sort candidates: reachable first -> lowest latency (small 25ms preference for WinHTTP-native http over socks5) -> port_alive
    std::stable_sort(results.begin(), results.end(), [](const ProxyCandidateProbe& a, const ProxyCandidateProbe& b) {
        if (a.reachable != b.reachable) return a.reachable > b.reachable;
        if (a.reachable && b.reachable) {
            const int score_a = a.latency_ms + (a.protocol == "socks5" ? 25 : 0);
            const int score_b = b.latency_ms + (b.protocol == "socks5" ? 25 : 0);
            if (score_a != score_b) return score_a < score_b;
            return a.latency_ms < b.latency_ms;
        }
        if (a.port_alive != b.port_alive) return a.port_alive > b.port_alive;
        return false;
    });

    info.proxy_candidates = results;
    info.direct_domestic_ok = dom_direct.first;
    info.direct_domestic_latency_ms = dom_direct.second;
    info.direct_overseas_ok = ov_direct.first;
    info.direct_overseas_latency_ms = ov_direct.second;
    info.latency_tested = true;

    // Rebuild detected_local_proxies ordered by fastest reachable first
    std::vector<std::string> ordered_detected;
    for (const auto& c : results) {
        if (c.reachable || c.port_alive) {
            if (std::find(ordered_detected.begin(), ordered_detected.end(), c.proxy_url) == ordered_detected.end()) {
                ordered_detected.push_back(c.proxy_url);
            }
        }
    }
    if (!ordered_detected.empty()) {
        info.detected_local_proxies = std::move(ordered_detected);
    }

    // Pick fastest reachable proxy (prefer HTTP for full WinHTTP + CLI compatibility; fall back to SOCKS5 if only SOCKS5 reachable)
    const ProxyCandidateProbe* best = nullptr;
    for (const auto& c : results) {
        if (c.reachable) {
            best = &c;
            break;
        }
    }

    if (best) {
        info.best_proxy_url = best->proxy_url;
        info.best_proxy_latency_ms = best->latency_ms;
        // If the original OS proxy was dead/unreachable, automatically adopt the fastest working proxy!
        bool orig_is_reachable = false;
        if (!info.proxy_url.empty()) {
            const std::string orig_low = ascii_lower(info.proxy_url);
            for (const auto& c : results) {
                if (ascii_lower(c.proxy_url) == orig_low && c.reachable) {
                    orig_is_reachable = true;
                    break;
                }
            }
        }
        if (!orig_is_reachable || !info.enabled || info.proxy_url.empty()) {
            info.enabled = true;
            info.proxy_url = best->proxy_url;
            info.http_proxy = best->proxy_url;
            info.https_proxy = best->proxy_url;
            info.source = best->source.empty() ? std::string("local-probe") : best->source;
        } else {
            // Even if original OS proxy is reachable, prefer the fastest candidate automatically
            info.proxy_url = best->proxy_url;
            info.http_proxy = best->proxy_url;
            info.https_proxy = best->proxy_url;
            info.source = best->source.empty() ? info.source : best->source;
        }
    } else if (info.enabled && !info.proxy_url.empty() && info.auto_config_url.empty()) {
        // Check if the configured OS proxy port isn't even listening (stale registry entry) -> avoid routing into dead blackhole
        bool any_alive = false;
        const std::string orig_low = ascii_lower(info.proxy_url);
        for (const auto& c : results) {
            if (ascii_lower(c.proxy_url) == orig_low && c.port_alive) {
                any_alive = true;
                break;
            }
        }
        if (!any_alive) {
            info.enabled = false;
            info.proxy_url.clear();
            info.http_proxy.clear();
            info.https_proxy.clear();
            info.source = "none";
        }
    }

    if (extra_candidates.empty()) {
        auto& c = latency_probe_cache();
        std::lock_guard lk(c.mu);
        c.info = info;
        c.updated_at = std::chrono::steady_clock::now();
        c.valid = true;
    }
    return info;
#else
    (void)extra_candidates;
    (void)force_refresh;
    return detect_system_proxy_info(force_refresh);
#endif
}

namespace {
SystemProxyInfo get_cached_or_detected_system_proxy(bool force_probe) {
#ifdef _WIN32
    if (!force_probe) {
        auto& c = latency_probe_cache();
        std::lock_guard lk(c.mu);
        if (c.valid && std::chrono::steady_clock::now() - c.updated_at < std::chrono::seconds(30)) {
            return c.info;
        }
    }
#endif
    return detect_system_proxy_info(force_probe);
}
} // namespace

ResolvedNetworkProxy resolve_network_proxy(const NetworkProxySettings& settings,
                                           const SystemProxyInfo& system_info) {
    ResolvedNetworkProxy out;
    out.mode = (settings.mode == "global" || settings.mode == "none") ? settings.mode : std::string("auto");
    out.system_info = system_info;

    const std::string merged_bypass = normalize_no_proxy_csv(
        settings.bypass.empty() ? system_info.bypass : settings.bypass);
    out.no_proxy_csv = merged_bypass;
    out.winhttp_bypass_spec = to_winhttp_bypass_spec(merged_bypass);

    if (out.mode == "none") {
        out.use_proxy = false;
        out.use_winhttp_auto = false;
        out.summary = "无代理（全软件直连，已屏蔽系统代理与本机代理探测）";
        return out;
    }

    if (out.mode == "global") {
        std::string norm = normalize_proxy_url(settings.proxy_url);
        bool auto_picked = false;
        int picked_ms = -1;
        if (norm.empty()) {
            if (!system_info.best_proxy_url.empty()) {
                norm = normalize_proxy_url(system_info.best_proxy_url);
                picked_ms = system_info.best_proxy_latency_ms;
                auto_picked = !norm.empty();
            } else if (!system_info.proxy_url.empty()) {
                norm = normalize_proxy_url(system_info.proxy_url);
                auto_picked = !norm.empty();
            } else if (!system_info.detected_local_proxies.empty()) {
                norm = normalize_proxy_url(system_info.detected_local_proxies.front());
                auto_picked = !norm.empty();
            }
        }
        if (!norm.empty()) {
            out.use_proxy = true;
            out.use_winhttp_auto = false;
            out.active_proxy_url = norm;
            out.winhttp_proxy_spec = to_winhttp_proxy_spec(norm);
            if (settings.apply_to_sandbox && !is_loopback_proxy_url(norm)) {
                out.sandbox_proxy_url = norm;
            }
            const std::string lat_suffix = (picked_ms > 0) ? (" · " + std::to_string(picked_ms) + " ms") : "";
            out.summary = auto_picked
                ? ("全局代理（已自动优选可用代理：" + norm + lat_suffix + "）")
                : ("全局代理：" + norm);
        } else {
            out.use_proxy = false;
            out.use_winhttp_auto = false;
            out.summary = "全局代理未检测到本机活跃代理，请开启代理软件或手动填写地址";
        }
        return out;
    }

    // mode == "auto"（智能分流：需代理的目标接入最优可用代理，能够直连的目标优先直连）
    out.use_winhttp_auto = true;
    const bool has_best = !system_info.best_proxy_url.empty();
    const std::string chosen_url = has_best ? system_info.best_proxy_url : system_info.proxy_url;
    const int chosen_ms = has_best ? system_info.best_proxy_latency_ms : -1;

    if ((system_info.enabled || has_best) && !chosen_url.empty()) {
        out.use_proxy = true;
        out.active_proxy_url = chosen_url;
        out.winhttp_proxy_spec = to_winhttp_proxy_spec(chosen_url);
        if (system_info.source == "environment" || system_info.source == "local-probe" || has_best) {
            // 优先以 NAMED_PROXY + 自适应国内直连 bypass 精确控制代理目标，确保可直连目标永远不误走代理
            if (system_info.source == "environment" || system_info.source == "local-probe" ||
                (has_best && chosen_url != system_info.proxy_url)) {
                out.use_winhttp_auto = false;
            }
        }
        if (settings.apply_to_sandbox && !is_loopback_proxy_url(chosen_url)) {
            out.sandbox_proxy_url = chosen_url;
        }
        const std::string lat_tag = (chosen_ms > 0) ? (" · " + std::to_string(chosen_ms) + " ms") : "";
        out.summary = "智能分流（需代理走 " + chosen_url + lat_tag + "，可直连自动直连）";
    } else if (system_info.enabled && !system_info.auto_config_url.empty()) {
        out.use_proxy = true;
        out.summary = "智能分流（跟随系统 PAC：" + system_info.auto_config_url + "，可直连自动直连）";
    } else if (system_info.direct_overseas_ok) {
        out.use_proxy = false;
        const std::string ov_tag = (system_info.direct_overseas_latency_ms > 0)
            ? (" · " + std::to_string(system_info.direct_overseas_latency_ms) + " ms")
            : "";
        out.summary = "智能分流（当前网络可直接访问海外" + ov_tag + "，全流量直连）";
    } else if (system_info.auto_detect) {
        out.use_proxy = false;
        out.summary = "智能分流（未检测到可用代理，当前全流量直连）";
    } else {
        out.use_proxy = false;
        out.summary = "智能分流（当前未检测到可用代理，优先直连）";
    }
    return out;
}

NetworkProxySettings get_network_proxy_settings() {
    std::lock_guard lk(state_mutex());
    return global_settings();
}

ResolvedNetworkProxy resolve_active_network_proxy() {
    NetworkProxySettings cur;
    {
        std::lock_guard lk(state_mutex());
        cur = global_settings();
    }
    const SystemProxyInfo sys = get_cached_or_detected_system_proxy(false);
    // Pure Windows native proxy resolution — WSL sandbox has been removed, never wake wsl.exe.
    return resolve_network_proxy(cur, sys);
}

std::uint64_t network_proxy_generation() {
    return g_proxy_generation.load(std::memory_order_acquire);
}

void configure_network_proxy_sandbox(const std::filesystem::path& wsl_executable,
                                     const std::string& sandbox_distribution) {
    // WSL sandbox has been retired; intentionally a safe no-op to guarantee zero wsl.exe wakeups.
    (void)wsl_executable;
    (void)sandbox_distribution;
}

void shutdown_network_proxy_bridge() {
    // No WSL bridge process is ever started in pure Windows native mode.
}

ResolvedNetworkProxy apply_network_proxy_settings(const NetworkProxySettings& settings,
                                                  bool force_probe) {
#ifdef _WIN32
    (void)startup_env_proxy();
    if (force_probe) {
        invalidate_latency_probe_cache();
    }
#endif
    NetworkProxySettings clean = settings;
    if (clean.mode != "global" && clean.mode != "none") clean.mode = "auto";
    clean.proxy_url = normalize_proxy_url(clean.proxy_url);
    clean.bypass = normalize_no_proxy_csv(clean.bypass);
    {
        std::lock_guard lk(state_mutex());
        global_settings() = clean;
    }
    clear_auto_proxy_route_cache();
    g_proxy_generation.fetch_add(1, std::memory_order_acq_rel);

    const SystemProxyInfo sys = get_cached_or_detected_system_proxy(force_probe);
    ResolvedNetworkProxy resolved = resolve_network_proxy(clean, sys);
#ifdef _WIN32
    sync_process_env_for_resolved(resolved);
#endif
    return resolved;
}

std::vector<std::pair<std::string, std::string>> build_host_proxy_env_overrides() {
    const auto r = resolve_network_proxy(get_network_proxy_settings(), detect_system_proxy_info(false));
    if (r.use_proxy && !r.active_proxy_url.empty()) {
        return active_proxy_env_overrides(r.active_proxy_url, r.no_proxy_csv);
    }
    // Explicit empty values signal build_environment_block to strip inherited proxy env vars cleanly.
    return cleared_proxy_env_overrides();
}

std::vector<std::pair<std::string, std::string>> build_host_proxy_env_overrides_for_cli(
    const NetworkProxySettings& settings,
    const SystemProxyInfo& system_info,
    std::string_view engine_id,
    std::string_view provider_hint,
    std::string_view base_url) {
    const auto r = resolve_network_proxy(settings, system_info);
    if (r.mode == "none") {
        return cleared_proxy_env_overrides();
    }
    if (r.mode == "global") {
        if (r.use_proxy && !r.active_proxy_url.empty()) {
            return active_proxy_env_overrides(r.active_proxy_url, r.no_proxy_csv);
        }
        return cleared_proxy_env_overrides();
    }
    // mode == "auto"：按目标 Code CLI / provider / base_url 自适应判定
    if (!cli_engine_requires_proxy(engine_id, provider_hint, base_url)) {
        return cleared_proxy_env_overrides();
    }
    std::string proxy_url = r.active_proxy_url;
    if (proxy_url.empty() && !system_info.detected_local_proxies.empty()) {
        proxy_url = normalize_proxy_url(system_info.detected_local_proxies.front());
    }
    if (proxy_url.empty()) {
        return cleared_proxy_env_overrides();
    }
    // 自动把国内直连域名与回环地址追加到 NO_PROXY，确保多源聚合 CLI 同一进程访问海外走代理、访问国内直连
    const std::string adaptive_no_proxy = build_adaptive_no_proxy_csv(r.no_proxy_csv);
    return active_proxy_env_overrides(proxy_url, adaptive_no_proxy);
}

std::vector<std::pair<std::string, std::string>> build_host_proxy_env_overrides_for_cli(
    std::string_view engine_id,
    std::string_view provider_hint,
    std::string_view base_url) {
    const NetworkProxySettings cur = get_network_proxy_settings();
    if (cur.mode == "none") {
        return cleared_proxy_env_overrides();
    }
    if (cur.mode == "auto" && !cli_engine_requires_proxy(engine_id, provider_hint, base_url)) {
        // 国内直连 CLI 在自适应模式下无需探测本地代理端口，直接清理代理环境变量走直连
        return cleared_proxy_env_overrides();
    }
    const SystemProxyInfo sys = detect_system_proxy_info(false);
    return build_host_proxy_env_overrides_for_cli(cur, sys, engine_id, provider_hint, base_url);
}

std::vector<std::pair<std::string, std::string>> build_sandbox_proxy_env_overrides() {
    const ResolvedNetworkProxy r = resolve_active_network_proxy();
    if (!r.sandbox_proxy_url.empty()) {
        return {
            {"HTTP_PROXY", r.sandbox_proxy_url},
            {"HTTPS_PROXY", r.sandbox_proxy_url},
            {"ALL_PROXY", r.sandbox_proxy_url},
            {"http_proxy", r.sandbox_proxy_url},
            {"https_proxy", r.sandbox_proxy_url},
            {"all_proxy", r.sandbox_proxy_url},
            {"NO_PROXY", r.no_proxy_csv},
            {"no_proxy", r.no_proxy_csv}
        };
    }
    return {};
}

namespace {
struct ThreadBotProxyState {
    bool active = false;
    std::string egress_mode;
    std::string proxy_url;
    bool fail_closed = true;
};

thread_local ThreadBotProxyState tls_bot_proxy;
} // namespace

ScopedBotProxyOverride::ScopedBotProxyOverride(bool active,
                                               std::string egress_mode,
                                               std::string proxy_url,
                                               bool fail_closed)
    : active_(active) {
    if (!active_) return;
    prev_active_ = tls_bot_proxy.active;
    prev_mode_ = tls_bot_proxy.egress_mode;
    prev_url_ = tls_bot_proxy.proxy_url;
    prev_fail_closed_ = tls_bot_proxy.fail_closed;
    tls_bot_proxy.active = true;
    tls_bot_proxy.egress_mode = std::move(egress_mode);
    tls_bot_proxy.proxy_url = normalize_proxy_url(proxy_url);
    tls_bot_proxy.fail_closed = fail_closed;
}

ScopedBotProxyOverride::~ScopedBotProxyOverride() {
    if (!active_) return;
    tls_bot_proxy.active = prev_active_;
    tls_bot_proxy.egress_mode = std::move(prev_mode_);
    tls_bot_proxy.proxy_url = std::move(prev_url_);
    tls_bot_proxy.fail_closed = prev_fail_closed_;
}

bool has_active_bot_proxy_override() {
    return tls_bot_proxy.active;
}

#ifdef _WIN32
namespace {
HINTERNET open_bot_override_winhttp_session(const wchar_t* user_agent, DWORD flags) {
    if (tls_bot_proxy.egress_mode == "offline") {
        SetLastError(ERROR_WINHTTP_CANNOT_CONNECT);
        return nullptr;
    }
    const std::string spec = to_winhttp_proxy_spec(tls_bot_proxy.proxy_url);
    if (!spec.empty()) {
        const std::wstring wproxy = utf8_to_wide(spec);
        return WinHttpOpen(user_agent, WINHTTP_ACCESS_TYPE_NAMED_PROXY,
                           wproxy.c_str(), L"localhost;127.0.0.1;[::1];<local>", flags);
    }
    if (tls_bot_proxy.fail_closed) {
        SetLastError(ERROR_WINHTTP_CANNOT_CONNECT);
        return nullptr;
    }
    return nullptr;
}
} // namespace

HINTERNET open_configured_winhttp_session(const wchar_t* user_agent, DWORD flags) {
    if (tls_bot_proxy.active) {
        HINTERNET bh = open_bot_override_winhttp_session(user_agent, flags);
        if (bh || tls_bot_proxy.egress_mode == "offline" || tls_bot_proxy.fail_closed) {
            return bh;
        }
    }
    const ResolvedNetworkProxy r = resolve_active_network_proxy();
    if (r.mode == "none") {
        return WinHttpOpen(user_agent, WINHTTP_ACCESS_TYPE_NO_PROXY,
                           WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, flags);
    }
    if (!r.use_winhttp_auto && r.use_proxy && !r.winhttp_proxy_spec.empty()) {
        const std::wstring wproxy = utf8_to_wide(r.winhttp_proxy_spec);
        const std::wstring wbypass = utf8_to_wide(r.winhttp_bypass_spec);
        return WinHttpOpen(user_agent, WINHTTP_ACCESS_TYPE_NAMED_PROXY,
                           wproxy.c_str(), wbypass.empty() ? WINHTTP_NO_PROXY_BYPASS : wbypass.c_str(), flags);
    }
    if (r.mode == "global" && !r.use_proxy) {
        return WinHttpOpen(user_agent, WINHTTP_ACCESS_TYPE_NO_PROXY,
                           WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, flags);
    }
    return WinHttpOpen(user_agent, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                       WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, flags);
}

HINTERNET open_configured_winhttp_session_for_url(const wchar_t* user_agent,
                                                  DWORD flags,
                                                  std::string_view target_url,
                                                  bool force_probe,
                                                  bool prefer_proxy_fallback) {
    if (tls_bot_proxy.active) {
        HINTERNET bh = open_bot_override_winhttp_session(user_agent, flags);
        if (bh || tls_bot_proxy.egress_mode == "offline" || tls_bot_proxy.fail_closed) {
            return bh;
        }
    }

    const NetworkProxySettings cur = get_network_proxy_settings();
    if (cur.mode == "none") {
        return WinHttpOpen(user_agent, WINHTTP_ACCESS_TYPE_NO_PROXY,
                           WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, flags);
    }

    if (cur.mode == "global") {
        const SystemProxyInfo sys = get_cached_or_detected_system_proxy(force_probe);
        const ResolvedNetworkProxy r = resolve_network_proxy(cur, sys);
        if (r.use_proxy && !r.winhttp_proxy_spec.empty()) {
            const std::wstring wproxy = utf8_to_wide(r.winhttp_proxy_spec);
            const std::wstring wbypass = utf8_to_wide(r.winhttp_bypass_spec);
            return WinHttpOpen(user_agent, WINHTTP_ACCESS_TYPE_NAMED_PROXY,
                               wproxy.c_str(), wbypass.empty() ? WINHTTP_NO_PROXY_BYPASS : wbypass.c_str(), flags);
        }
        return WinHttpOpen(user_agent, WINHTTP_ACCESS_TYPE_NO_PROXY,
                           WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, flags);
    }

    // mode == "auto"（智能分流：能够直连的优先直连，需要代理的请求接入实测最快可用代理）
    const AutoRouteDecision route = decide_auto_proxy_route(target_url, cur.bypass);
    if (route == AutoRouteDecision::Direct) {
        // 回环 / 私网 / 国内直连 / 用户 bypass / 已验证可直连的第三方域名：强制直连
        return WinHttpOpen(user_agent, WINHTTP_ACCESS_TYPE_NO_PROXY,
                           WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, flags);
    }
    if (route == AutoRouteDecision::TryDirectFirst && !prefer_proxy_fallback) {
        // 未知第三方域名首次优先直连，只有直连受阻时才自动切入可用代理并记忆
        return WinHttpOpen(user_agent, WINHTTP_ACCESS_TYPE_NO_PROXY,
                           WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, flags);
    }

    // 需要代理的请求（明确海外目标 / 已学习需代理 / 未知域名直连失败回退）
    const SystemProxyInfo sys = force_probe
        ? probe_network_proxy_with_latency({}, true)
        : get_cached_or_detected_system_proxy(false);
    const ResolvedNetworkProxy r = resolve_network_proxy(cur, sys);

    // 优先选择延迟测试确认可达的 HTTP/HTTPS 代理（WinHTTP 原生支持）
    std::string winhttp_spec;
    for (const auto& cand : sys.proxy_candidates) {
        if (cand.reachable) {
            const std::string spec = to_winhttp_proxy_spec(cand.proxy_url);
            if (!spec.empty()) {
                winhttp_spec = spec;
                break;
            }
        }
    }
    if (winhttp_spec.empty()) {
        winhttp_spec = r.winhttp_proxy_spec;
    }
    if (winhttp_spec.empty()) {
        for (const auto& candidate : sys.detected_local_proxies) {
            winhttp_spec = to_winhttp_proxy_spec(candidate);
            if (!winhttp_spec.empty()) break;
        }
    }
    if (!winhttp_spec.empty()) {
        const std::wstring wproxy = utf8_to_wide(winhttp_spec);
        const std::wstring wbypass = utf8_to_wide(build_adaptive_winhttp_bypass_spec(r.no_proxy_csv));
        return WinHttpOpen(user_agent, WINHTTP_ACCESS_TYPE_NAMED_PROXY,
                           wproxy.c_str(), wbypass.empty() ? WINHTTP_NO_PROXY_BYPASS : wbypass.c_str(), flags);
    }
    if (!sys.auto_config_url.empty() || sys.auto_detect) {
        return WinHttpOpen(user_agent, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                           WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, flags);
    }
    return WinHttpOpen(user_agent, WINHTTP_ACCESS_TYPE_NO_PROXY,
                       WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, flags);
}
#endif

} // namespace dimension
