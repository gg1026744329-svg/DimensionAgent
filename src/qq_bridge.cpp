#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <objbase.h>
#include <wincodec.h>
#include <bcrypt.h>
#endif

#include "dimension/qq_bridge.hpp"

#include "dimension/atomic_file.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <ctime>
#include <deque>
#include <fstream>
#include <iomanip>
#include <set>
#include <sstream>
#include <stdexcept>
#include <unordered_set>

namespace dimension {
namespace {

using O = Json::Object;
using A = Json::Array;
namespace fs = std::filesystem;

constexpr std::size_t kMaxMonitorEntries = 120;
constexpr std::size_t kMaxRecentScannedImages = 60;
constexpr std::size_t kMaxPngBytes = 4U * 1024U * 1024U + 512U * 1024U; // 4.5 MiB
constexpr std::size_t kMaxRawInboundImageBytes = 12U * 1024U * 1024U;   // 12 MiB
constexpr int kMaxAutoRestartAttempts = 5;

std::string trim_str(std::string_view s) {
    std::size_t b = 0;
    while (b < s.size() && static_cast<unsigned char>(s[b]) <= 0x20) ++b;
    std::size_t e = s.size();
    while (e > b && static_cast<unsigned char>(s[e - 1]) <= 0x20) --e;
    return std::string(s.substr(b, e - b));
}

std::string low_ascii(std::string_view s) {
    std::string out;
    out.reserve(s.size());
    for (unsigned char c : s) {
        out.push_back(static_cast<char>(c >= 'A' && c <= 'Z' ? (c - 'A' + 'a') : c));
    }
    return out;
}

std::string json_str(const Json& j, std::string_view key, std::string def = {}) {
    if (const auto* v = j.find(key); v && v->is_string()) return v->as_string();
    return def;
}

bool json_bool(const Json& j, std::string_view key, bool def = false) {
    if (const auto* v = j.find(key); v && v->is_bool()) return v->as_bool();
    return def;
}

int json_int(const Json& j, std::string_view key, int def = 0) {
    if (const auto* v = j.find(key); v && v->is_number()) return static_cast<int>(v->as_number());
    return def;
}

std::uint64_t json_u64(const Json& j, std::string_view key, std::uint64_t def = 0) {
    if (const auto* v = j.find(key); v && v->is_number()) {
        const double d = v->as_number();
        return d > 0.0 ? static_cast<std::uint64_t>(d) : 0ULL;
    }
    return def;
}

std::vector<std::string> normalize_id_list(const std::vector<std::string>& raw) {
    std::vector<std::string> out;
    std::unordered_set<std::string> seen;
    for (const auto& item : raw) {
        const auto cleaned = trim_str(item);
        if (cleaned.empty()) continue;
        if (seen.insert(cleaned).second) out.push_back(cleaned);
    }
    return out;
}

std::vector<std::string> parse_id_list_json(const Json& val) {
    std::vector<std::string> raw;
    if (val.is_array()) {
        for (const auto& el : val.as_array()) {
            if (el.is_string()) raw.push_back(el.as_string());
            else if (el.is_number()) raw.push_back(std::to_string(static_cast<std::int64_t>(el.as_number())));
        }
    } else if (val.is_string()) {
        const std::string& s = val.as_string();
        std::string cur;
        for (char c : s) {
            if (c == ',' || c == ';' || c == '\n' || c == '\r' || c == ' ' || c == '\t') {
                if (!cur.empty()) {
                    raw.push_back(cur);
                    cur.clear();
                }
            } else {
                cur.push_back(c);
            }
        }
        if (!cur.empty()) raw.push_back(cur);
    }
    return normalize_id_list(raw);
}

std::string normalize_mode(std::string_view raw) {
    if (raw == "onebot_ws" || raw == "onebot_reverse_ws" || raw == "qq_official" || raw == "webhook") {
        return std::string(raw);
    }
    return "onebot_ws";
}

std::string normalize_runtime_mode(std::string_view raw) {
    if (raw == "auto" || raw == "windows_native" || raw == "wsl_sandbox") {
        return std::string(raw);
    }
    return "auto";
}

std::string normalize_onebot_vendor(std::string_view raw) {
    if (raw == "auto" || raw == "llbot" || raw == "napcat" || raw == "generic") {
        return std::string(raw);
    }
    return "auto";
}

std::string normalize_onebot_auth_style(std::string_view raw) {
    if (raw == "both" || raw == "header" || raw == "query") {
        return std::string(raw);
    }
    return "both";
}

std::string normalize_transport(std::string_view raw) {
    return raw == "webhook" ? "webhook" : "websocket";
}

std::string normalize_trigger_mode(std::string_view raw) {
    if (raw == "at_only" || raw == "prefix" || raw == "all") return std::string(raw);
    return "at_only";
}

int normalize_heartbeat_interval_ms(int v) {
    if (v <= 0) return 0;
    return std::clamp(v, 5000, 120000);
}

std::string iso_time_now() {
    const auto now = std::chrono::system_clock::now();
    const auto t = std::chrono::system_clock::to_time_t(now);
    std::tm tm_buf{};
#ifdef _WIN32
    localtime_s(&tm_buf, &t);
#else
    localtime_r(&t, &tm_buf);
#endif
    std::ostringstream oss;
    oss << std::put_time(&tm_buf, "%Y-%m-%d %H:%M:%S");
    return oss.str();
}

std::int64_t now_epoch_ms() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
               std::chrono::system_clock::now().time_since_epoch())
        .count();
}

// Strict internal control / mood tag matcher so legitimate technical brackets
// such as [INFO], [ERROR], [WARN], [0], [TODO], [key] are never stripped.
bool is_internal_reply_tag(std::string_view raw_body) {
    const std::string body = trim_str(raw_body);
    if (body.empty() || body.size() > 96) return false;

    // 1. Explicit Chinese internal control tags (keep [图片], [语音], [文件], etc.)
    if (body == "思考" || body == "内心" || body == "心声" || body == "旁白" || body == "系统" ||
        body == "思考中" || body.starts_with("思考:") || body.starts_with("思考：")) {
        return true;
    }

    const std::string lower = low_ascii(body);

    // 2. Prefixed internal tags: [chat-image:...], [sticker:...], [mood:...], etc.
    static constexpr std::array<std::string_view, 12> kPrefixes{
        "chat-image:", "sticker:", "mood:", "emotion:", "expr:", "expression:",
        "bgm:", "sfx:", "cg:", "stage:", "cue:", "action:"
    };
    for (const auto pfx : kPrefixes) {
        if (lower.starts_with(pfx) && lower.size() > pfx.size()) return true;
    }

    // 3. Galgame lowercase mood tags (reject ALL-CAPS tags like [INFO], [ERROR], [WARN], [OK])
    bool has_upper = false;
    for (unsigned char c : body) {
        if (c >= 'A' && c <= 'Z') {
            has_upper = true;
            break;
        }
    }
    if (has_upper) return false;

    static const std::unordered_set<std::string_view> kMoodTags{
        "happy", "gentle", "shy", "angry", "sad", "surprised", "smug", "serious",
        "proud", "curious", "worried", "excited", "calm", "blush", "smile", "laugh",
        "cry", "pout", "wink", "sleepy", "tired", "confused", "nervous", "relieved",
        "neutral", "thinking", "playful", "teasing", "affectionate", "tender",
        "determined", "embarrassed", "shocked", "annoyed", "bored", "focused",
        "cheerful", "melancholy", "nostalgic", "warm", "cold", "soft", "firm",
        "smirk", "giggle", "sigh", "love", "tsundere", "cozy", "dreamy", "grateful",
        "sorry", "apologetic", "caring", "delighted", "flustered", "grin", "hum"
    };
    return kMoodTags.contains(body);
}

// Returns byte length of one UTF-8 codepoint starting at s[pos].
std::size_t utf8_char_len(std::string_view s, std::size_t pos) {
    if (pos >= s.size()) return 0;
    const unsigned char c = static_cast<unsigned char>(s[pos]);
    std::size_t len = 1;
    if ((c & 0x80) == 0) len = 1;
    else if ((c & 0xE0) == 0xC0) len = 2;
    else if ((c & 0xF0) == 0xE0) len = 3;
    else if ((c & 0xF8) == 0xF0) len = 4;
    if (pos + len > s.size()) return s.size() - pos;
    return len;
}

std::string utf8_truncate(std::string_view s, std::size_t max_codepoints) {
    std::size_t pos = 0;
    std::size_t count = 0;
    while (pos < s.size() && count < max_codepoints) {
        pos += utf8_char_len(s, pos);
        ++count;
    }
    if (pos >= s.size()) return std::string(s);
    return std::string(s.substr(0, pos)) + "…";
}

std::string encode_base64(std::string_view raw) {
    static constexpr char kTab[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve(((raw.size() + 2U) / 3U) * 4U);
    std::size_t i = 0;
    while (i + 2U < raw.size()) {
        const std::uint32_t n = (static_cast<std::uint32_t>(static_cast<unsigned char>(raw[i])) << 16) |
                                (static_cast<std::uint32_t>(static_cast<unsigned char>(raw[i + 1])) << 8) |
                                static_cast<std::uint32_t>(static_cast<unsigned char>(raw[i + 2]));
        out.push_back(kTab[(n >> 18) & 63U]);
        out.push_back(kTab[(n >> 12) & 63U]);
        out.push_back(kTab[(n >> 6) & 63U]);
        out.push_back(kTab[n & 63U]);
        i += 3U;
    }
    if (i < raw.size()) {
        const std::uint32_t b0 = static_cast<unsigned char>(raw[i]);
        const std::uint32_t b1 = (i + 1U < raw.size()) ? static_cast<unsigned char>(raw[i + 1U]) : 0U;
        const std::uint32_t n = (b0 << 16) | (b1 << 8);
        out.push_back(kTab[(n >> 18) & 63U]);
        out.push_back(kTab[(n >> 12) & 63U]);
        out.push_back((i + 1U < raw.size()) ? kTab[(n >> 6) & 63U] : '=');
        out.push_back('=');
    }
    return out;
}

std::optional<std::string> decode_base64(std::string_view input) {
    if (input.starts_with("data:")) {
        const auto comma = input.find(',');
        if (comma != std::string_view::npos) input = input.substr(comma + 1);
    }
    static const int kDec[256] = {
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,62,-1,62,-1,63,52,53,54,55,56,57,58,59,60,61,-1,-1,-1,-1,-1,-1,
        -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,-1,-1,-1,-1,63,
        -1,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1
    };
    std::string out;
    out.reserve((input.size() * 3U) / 4U);
    int val = 0;
    int valb = -8;
    for (const unsigned char c : input) {
        if (c == ' ' || c == '\r' || c == '\n' || c == '\t') continue;
        if (c == '=') break;
        const int d = kDec[c];
        if (d < 0) return std::nullopt;
        val = (val << 6) + d;
        valb += 6;
        if (valb >= 0) {
            out.push_back(static_cast<char>((val >> valb) & 0xFF));
            valb -= 8;
        }
    }
    return out;
}

std::string strip_ansi_codes(std::string_view input) {
    std::string out;
    out.reserve(input.size());
    std::size_t i = 0;
    while (i < input.size()) {
        if (input[i] == '\x1b' && i + 1 < input.size() && input[i + 1] == '[') {
            i += 2;
            while (i < input.size()) {
                const unsigned char ch = static_cast<unsigned char>(input[i++]);
                if (ch >= 0x40 && ch <= 0x7E) break;
            }
            continue;
        }
        if (input[i] != '\r') out.push_back(input[i]);
        ++i;
    }
    return out;
}

std::string merge_no_proxy_with_wsl_subnets(std::string_view existing) {
    static constexpr std::array<std::string_view, 6> kRequired{
        "127.0.0.1", "localhost", "::1", "172.16.0.0/12", "10.0.0.0/8", "192.168.0.0/16"
    };
    std::vector<std::string> items;
    std::unordered_set<std::string> seen;
    auto push_token = [&](std::string_view raw) {
        const std::string t = trim_str(raw);
        if (t.empty()) return;
        const std::string k = low_ascii(t);
        if (seen.insert(k).second) items.push_back(t);
    };
    std::size_t pos = 0;
    while (pos < existing.size()) {
        const auto comma = existing.find(',', pos);
        if (comma == std::string_view::npos) {
            push_token(existing.substr(pos));
            break;
        }
        push_token(existing.substr(pos, comma - pos));
        pos = comma + 1;
    }
    for (const auto req : kRequired) push_token(req);
    std::string joined;
    for (std::size_t i = 0; i < items.size(); ++i) {
        if (i > 0) joined.push_back(',');
        joined += items[i];
    }
    return joined;
}

std::string chat_image_public_url(std::string_view cid) {
    return std::string("/api/dimension/chat/images/") + std::string(cid);
}

#ifdef _WIN32
std::wstring utf8_to_wide(std::string_view s) {
    if (s.empty()) return {};
    const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
    if (n <= 0) return {};
    std::wstring out(static_cast<std::size_t>(n), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), out.data(), n);
    return out;
}

std::string wide_to_utf8(std::wstring_view w) {
    if (w.empty()) return {};
    const int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
    if (n <= 0) return {};
    std::string out(static_cast<std::size_t>(n), '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), out.data(), n, nullptr, nullptr);
    return out;
}

std::wstring quote_win_arg(const std::wstring& arg) {
    if (!arg.empty() && arg.find_first_of(L" \t\n\v\"") == std::wstring::npos) return arg;
    std::wstring out;
    out.push_back(L'"');
    std::size_t backslashes = 0;
    for (wchar_t ch : arg) {
        if (ch == L'\\') {
            ++backslashes;
        } else if (ch == L'"') {
            out.append(backslashes * 2 + 1, L'\\');
            out.push_back(L'"');
            backslashes = 0;
        } else {
            out.append(backslashes, L'\\');
            backslashes = 0;
            out.push_back(ch);
        }
    }
    out.append(backslashes * 2, L'\\');
    out.push_back(L'"');
    return out;
}

std::string win_to_wsl_path(const fs::path& p) {
    std::string s = wide_to_utf8(p.lexically_normal().wstring());
    std::replace(s.begin(), s.end(), '\\', '/');
    if (s.size() >= 3 && s[1] == ':' && s[2] == '/' &&
        std::isalpha(static_cast<unsigned char>(s[0]))) {
        const char drive = static_cast<char>(std::tolower(static_cast<unsigned char>(s[0])));
        return std::string("/mnt/") + drive + s.substr(2);
    }
    return s;
}

fs::path resolve_wsl_exe(const fs::path& configured) {
    std::error_code ec;
    if (!configured.empty() && fs::is_regular_file(configured, ec)) return configured;
    wchar_t buf[4096]{};
    const DWORD len = SearchPathW(nullptr, L"wsl.exe", nullptr, 4096, buf, nullptr);
    if (len > 0 && len < 4096) return fs::path(buf);
    const fs::path sys32 = L"C:\\Windows\\System32\\wsl.exe";
    if (fs::is_regular_file(sys32, ec)) return sys32;
    return {};
}

fs::path resolve_node_exe(const fs::path& configured, const fs::path& relay_script_path) {
    std::error_code ec;
    if (!configured.empty() && fs::is_regular_file(configured, ec)) return configured;
    if (!relay_script_path.empty()) {
        const fs::path bundled = relay_script_path.parent_path() / L"node" / L"node.exe";
        if (fs::is_regular_file(bundled, ec)) return bundled;
    }
    wchar_t buf[4096]{};
    const DWORD len = SearchPathW(nullptr, L"node.exe", nullptr, 4096, buf, nullptr);
    if (len > 0 && len < 4096) {
        fs::path found(std::wstring_view(buf, len));
        if (fs::is_regular_file(found, ec)) return found;
    }
    return {};
}

std::string sha256_hex_win32(std::string_view data) {
    BCRYPT_ALG_HANDLE alg = nullptr;
    BCRYPT_HASH_HANDLE hash = nullptr;
    if (!BCRYPT_SUCCESS(BCryptOpenAlgorithmProvider(&alg, BCRYPT_SHA256_ALGORITHM, nullptr, 0))) {
        return {};
    }
    DWORD hash_len = 0;
    DWORD cb = 0;
    std::string hex;
    if (BCRYPT_SUCCESS(BCryptGetProperty(alg, BCRYPT_HASH_LENGTH, reinterpret_cast<PUCHAR>(&hash_len), sizeof(hash_len), &cb, 0)) &&
        hash_len == 32U &&
        BCRYPT_SUCCESS(BCryptCreateHash(alg, &hash, nullptr, 0, nullptr, 0, 0))) {
        std::array<unsigned char, 32> digest{};
        const NTSTATUS st1 = data.empty()
                                 ? 0
                                 : BCryptHashData(hash,
                                                  reinterpret_cast<PUCHAR>(const_cast<char*>(data.data())),
                                                  static_cast<ULONG>(data.size()),
                                                  0);
        if (BCRYPT_SUCCESS(st1) &&
            BCRYPT_SUCCESS(BCryptFinishHash(hash, digest.data(), static_cast<ULONG>(digest.size()), 0))) {
            static constexpr char kHex[] = "0123456789abcdef";
            hex.reserve(64);
            for (unsigned char b : digest) {
                hex.push_back(kHex[(b >> 4) & 0x0F]);
                hex.push_back(kHex[b & 0x0F]);
            }
        }
        BCryptDestroyHash(hash);
    }
    BCryptCloseAlgorithmProvider(alg, 0);
    return hex;
}

template <class T>
struct ComPtrGuard {
    T* ptr = nullptr;
    ~ComPtrGuard() {
        if (ptr) ptr->Release();
    }
    ComPtrGuard() = default;
    ComPtrGuard(const ComPtrGuard&) = delete;
    ComPtrGuard& operator=(const ComPtrGuard&) = delete;
    T** out() { return &ptr; }
    T* operator->() const { return ptr; }
};

struct ComInitGuard {
    HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    bool ok() const { return SUCCEEDED(hr) || hr == RPC_E_CHANGED_MODE; }
    ~ComInitGuard() {
        if (SUCCEEDED(hr)) CoUninitialize();
    }
};

struct PngTranscodeOutcome {
    bool ok = false;
    std::string png_bytes;
    UINT width = 0;
    UINT height = 0;
    std::string error;
};

PngTranscodeOutcome transcode_image_to_png_win32(std::string_view raw_bytes) {
    PngTranscodeOutcome out;
    if (raw_bytes.empty() || raw_bytes.size() > kMaxRawInboundImageBytes) {
        out.error = "图片数据为空或超过 12MB 上限";
        return out;
    }

    ComInitGuard com;
    if (!com.ok()) {
        out.error = "COM 初始化失败";
        return out;
    }

    ComPtrGuard<IWICImagingFactory> factory;
    if (FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(factory.out())))) {
        out.error = "无法创建 WIC 图像工厂";
        return out;
    }

    ComPtrGuard<IWICStream> in_stream;
    if (FAILED(factory->CreateStream(in_stream.out()))) {
        out.error = "无法创建 WIC 输入流";
        return out;
    }
    std::vector<BYTE> input_buf(raw_bytes.begin(), raw_bytes.end());
    if (FAILED(in_stream->InitializeFromMemory(input_buf.data(), static_cast<DWORD>(input_buf.size())))) {
        out.error = "无法装载图片字节流";
        return out;
    }

    ComPtrGuard<IWICBitmapDecoder> decoder;
    if (FAILED(factory->CreateDecoderFromStream(in_stream.ptr, nullptr, WICDecodeMetadataCacheOnDemand, decoder.out()))) {
        out.error = "WIC 无法解码该图片格式";
        return out;
    }

    ComPtrGuard<IWICBitmapFrameDecode> frame;
    if (FAILED(decoder->GetFrame(0, frame.out()))) {
        out.error = "读取图片首帧失败";
        return out;
    }

    UINT src_w = 0;
    UINT src_h = 0;
    if (FAILED(frame->GetSize(&src_w, &src_h)) || src_w == 0 || src_h == 0 ||
        src_w > 16384U || src_h > 16384U ||
        static_cast<std::uint64_t>(src_w) * static_cast<std::uint64_t>(src_h) > 64ULL * 1024ULL * 1024ULL) {
        out.error = "图片分辨率异常或超过安全限制";
        return out;
    }

    struct PassSpec {
        UINT max_edge;
        bool opaque_24bpp;
    };
    static constexpr std::array<PassSpec, 4> kPasses{{
        {1920U, false},
        {1280U, true},
        {960U, true},
        {720U, true},
    }};

    for (const auto& pass : kPasses) {
        UINT dst_w = src_w;
        UINT dst_h = src_h;
        const UINT longest = std::max(src_w, src_h);
        if (longest > pass.max_edge) {
            const double scale = static_cast<double>(pass.max_edge) / static_cast<double>(longest);
            dst_w = std::max<UINT>(1U, static_cast<UINT>(static_cast<double>(src_w) * scale + 0.5));
            dst_h = std::max<UINT>(1U, static_cast<UINT>(static_cast<double>(src_h) * scale + 0.5));
        }

        IWICBitmapSource* stage_source = frame.ptr;
        ComPtrGuard<IWICBitmapScaler> scaler;
        if (dst_w != src_w || dst_h != src_h) {
            if (FAILED(factory->CreateBitmapScaler(scaler.out())) ||
                FAILED(scaler->Initialize(frame.ptr, dst_w, dst_h, WICBitmapInterpolationModeFant))) {
                out.error = "图片缩放失败";
                return out;
            }
            stage_source = scaler.ptr;
        }

        ComPtrGuard<IWICFormatConverter> converter;
        WICPixelFormatGUID target_fmt = pass.opaque_24bpp ? GUID_WICPixelFormat24bppBGR : GUID_WICPixelFormat32bppBGRA;
        if (FAILED(factory->CreateFormatConverter(converter.out())) ||
            FAILED(converter->Initialize(stage_source, target_fmt, WICBitmapDitherTypeNone, nullptr, 0.0,
                                         WICBitmapPaletteTypeCustom))) {
            out.error = "图片像素格式转换失败";
            return out;
        }

        ComPtrGuard<IStream> mem_stream;
        if (FAILED(CreateStreamOnHGlobal(nullptr, TRUE, mem_stream.out()))) {
            out.error = "无法分配 PNG 输出内存流";
            return out;
        }

        ComPtrGuard<IWICBitmapEncoder> encoder;
        if (FAILED(CoCreateInstance(CLSID_WICPngEncoder, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(encoder.out()))) ||
            FAILED(encoder->Initialize(mem_stream.ptr, WICBitmapEncoderNoCache))) {
            out.error = "无法初始化 WIC PNG 编码器";
            return out;
        }

        ComPtrGuard<IWICBitmapFrameEncode> enc_frame;
        if (FAILED(encoder->CreateNewFrame(enc_frame.out(), nullptr)) ||
            FAILED(enc_frame->Initialize(nullptr)) ||
            FAILED(enc_frame->SetSize(dst_w, dst_h))) {
            out.error = "初始化 PNG 编码帧失败";
            return out;
        }
        WICPixelFormatGUID enc_fmt = target_fmt;
        if (FAILED(enc_frame->SetPixelFormat(&enc_fmt)) ||
            FAILED(enc_frame->WriteSource(converter.ptr, nullptr)) ||
            FAILED(enc_frame->Commit()) ||
            FAILED(encoder->Commit())) {
            out.error = "PNG 编码写入失败";
            return out;
        }

        STATSTG stg{};
        if (FAILED(mem_stream->Stat(&stg, STATFLAG_NONAME))) {
            out.error = "读取 PNG 输出流大小失败";
            return out;
        }
        const std::size_t png_size = static_cast<std::size_t>(stg.cbSize.QuadPart);
        if (png_size < 8U) {
            out.error = "编码输出的 PNG 字节过短";
            return out;
        }
        if (png_size > kMaxPngBytes) {
            continue; // Try next downscaled pass
        }

        HGLOBAL hmem = nullptr;
        if (FAILED(GetHGlobalFromStream(mem_stream.ptr, &hmem)) || !hmem) {
            out.error = "无法提取 PNG 内存句柄";
            return out;
        }
        const void* locked = GlobalLock(hmem);
        if (!locked) {
            out.error = "无法锁定 PNG 内存缓冲区";
            return out;
        }
        std::string encoded(static_cast<const char*>(locked), png_size);
        GlobalUnlock(hmem);

        if (encoded.substr(0, 8) != std::string("\x89PNG\r\n\x1a\n", 8)) {
            out.error = "PNG 编码魔数校验失败";
            return out;
        }

        out.ok = true;
        out.png_bytes = std::move(encoded);
        out.width = dst_w;
        out.height = dst_h;
        return out;
    }

    out.error = "缩放后 PNG 体积仍超过 4.5MiB 上限";
    return out;
}

void ensure_winsock_ready() {
    static struct WsaOnce {
        WSADATA data{};
        bool ok = false;
        WsaOnce() { ok = (WSAStartup(MAKEWORD(2, 2), &data) == 0); }
    } wsa;
    (void)wsa;
}

struct PortProbeResult {
    int port = 0;
    std::string host = "127.0.0.1";
    bool open = false;
    std::string role;
    std::string note;
};

void probe_local_tcp_ports_win32(std::vector<PortProbeResult>& targets, int timeout_ms = 180) {
    ensure_winsock_ready();
    if (targets.empty()) return;

    struct SockEntry {
        SOCKET sock = INVALID_SOCKET;
        bool pending = false;
    };
    std::vector<SockEntry> entries(targets.size());

    for (std::size_t i = 0; i < targets.size(); ++i) {
        SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
        if (s == INVALID_SOCKET) continue;
        u_long nonblock = 1;
        ioctlsocket(s, FIONBIO, &nonblock);
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_port = htons(static_cast<u_short>(targets[i].port));
        inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
        const int rc = connect(s, reinterpret_cast<const sockaddr*>(&addr), sizeof(addr));
        if (rc == 0) {
            targets[i].open = true;
            closesocket(s);
        } else {
            const int err = WSAGetLastError();
            if (err == WSAEWOULDBLOCK || err == WSAEINPROGRESS) {
                entries[i].sock = s;
                entries[i].pending = true;
            } else {
                closesocket(s);
            }
        }
    }

    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
    while (true) {
        fd_set wfds;
        fd_set efds;
        FD_ZERO(&wfds);
        FD_ZERO(&efds);
        int pending_count = 0;
        for (const auto& e : entries) {
            if (e.pending && e.sock != INVALID_SOCKET) {
                FD_SET(e.sock, &wfds);
                FD_SET(e.sock, &efds);
                ++pending_count;
            }
        }
        if (pending_count == 0) break;

        const auto now = std::chrono::steady_clock::now();
        if (now >= deadline) break;
        const auto remain_us = std::chrono::duration_cast<std::chrono::microseconds>(deadline - now).count();
        timeval tv{};
        tv.tv_sec = static_cast<long>(remain_us / 1000000LL);
        tv.tv_usec = static_cast<long>(remain_us % 1000000LL);

        const int ready = select(0, nullptr, &wfds, &efds, &tv);
        if (ready <= 0) break;

        for (std::size_t i = 0; i < entries.size(); ++i) {
            if (!entries[i].pending || entries[i].sock == INVALID_SOCKET) continue;
            if (FD_ISSET(entries[i].sock, &wfds) || FD_ISSET(entries[i].sock, &efds)) {
                int so_err = 0;
                int opt_len = sizeof(so_err);
                if (FD_ISSET(entries[i].sock, &wfds) &&
                    getsockopt(entries[i].sock, SOL_SOCKET, SO_ERROR, reinterpret_cast<char*>(&so_err), &opt_len) == 0 &&
                    so_err == 0) {
                    targets[i].open = true;
                }
                closesocket(entries[i].sock);
                entries[i].sock = INVALID_SOCKET;
                entries[i].pending = false;
            }
        }
    }

    for (auto& e : entries) {
        if (e.sock != INVALID_SOCKET) closesocket(e.sock);
    }
}

std::string format_file_mtime_local(const fs::path& p, std::int64_t& out_age_sec) {
    out_age_sec = -1;
    WIN32_FILE_ATTRIBUTE_DATA fad{};
    if (!GetFileAttributesExW(p.c_str(), GetFileExInfoStandard, &fad)) return {};

    FILETIME now_ft{};
    GetSystemTimeAsFileTime(&now_ft);
    ULARGE_INTEGER u_file{};
    u_file.LowPart = fad.ftLastWriteTime.dwLowDateTime;
    u_file.HighPart = fad.ftLastWriteTime.dwHighDateTime;
    ULARGE_INTEGER u_now{};
    u_now.LowPart = now_ft.dwLowDateTime;
    u_now.HighPart = now_ft.dwHighDateTime;
    if (u_now.QuadPart >= u_file.QuadPart) {
        out_age_sec = static_cast<std::int64_t>((u_now.QuadPart - u_file.QuadPart) / 10000000ULL);
    } else {
        out_age_sec = 0;
    }

    FILETIME local_ft{};
    SYSTEMTIME st{};
    if (!FileTimeToLocalFileTime(&fad.ftLastWriteTime, &local_ft) || !FileTimeToSystemTime(&local_ft, &st)) {
        return {};
    }
    std::ostringstream oss;
    oss << std::setfill('0') << std::setw(4) << st.wYear << '-'
        << std::setw(2) << st.wMonth << '-'
        << std::setw(2) << st.wDay << ' '
        << std::setw(2) << st.wHour << ':'
        << std::setw(2) << st.wMinute << ':'
        << std::setw(2) << st.wSecond;
    return oss.str();
}
#endif

std::string read_tail_file(const fs::path& p, std::size_t max_bytes) {
    std::ifstream ifs(p, std::ios::binary | std::ios::ate);
    if (!ifs) return {};
    const auto end_pos = ifs.tellg();
    if (end_pos <= 0) return {};
    const std::size_t total = static_cast<std::size_t>(end_pos);
    const std::size_t to_read = std::min(total, max_bytes);
    ifs.seekg(static_cast<std::streamoff>(total - to_read), std::ios::beg);
    std::string buf(to_read, '\0');
    ifs.read(buf.data(), static_cast<std::streamsize>(to_read));
    buf.resize(static_cast<std::size_t>(ifs.gcount()));
    return buf;
}

std::string extract_qr_decode_url_from_log(const std::string& raw_log) {
    const std::string clean = strip_ansi_codes(raw_log);
    std::vector<std::string> lines;
    std::size_t pos = 0;
    while (pos <= clean.size()) {
        const auto nl = clean.find('\n', pos);
        if (nl == std::string::npos) {
            lines.push_back(clean.substr(pos));
            break;
        }
        lines.push_back(clean.substr(pos, nl - pos));
        pos = nl + 1;
    }

    auto extract_url = [](std::string_view line) -> std::string {
        std::size_t u = line.find("https://");
        if (u == std::string_view::npos) u = line.find("http://");
        if (u == std::string_view::npos) return {};
        std::size_t end = u;
        while (end < line.size()) {
            const unsigned char c = static_cast<unsigned char>(line[end]);
            if (c <= 0x20 || c == '"' || c == '\'' || c == '<' || c == '>' || c == ')') break;
            ++end;
        }
        return std::string(line.substr(u, end - u));
    };

    // Pass 1: explicit "二维码解码URL" marker (newest first)
    for (auto it = lines.rbegin(); it != lines.rend(); ++it) {
        if (it->find("二维码解码URL") != std::string::npos || it->find("qrcode") != std::string::npos) {
            if (auto url = extract_url(*it); !url.empty()) return url;
        }
    }
    // Pass 2: QQ ptlogin2 / ti.qq.com QR URL fallback
    for (auto it = lines.rbegin(); it != lines.rend(); ++it) {
        if (it->find("ptlogin2.qq.com") != std::string::npos || it->find("ti.qq.com") != std::string::npos) {
            if (auto url = extract_url(*it); !url.empty()) return url;
        }
    }
    return {};
}

} // namespace

// =========================================================================
// Config & Model Serialization
// =========================================================================
Json QqBridgeConfig::to_json(bool redact_secrets) const {
    A users_arr;
    for (const auto& u : allowed_users) users_arr.emplace_back(u);
    A groups_arr;
    for (const auto& g : allowed_groups) groups_arr.emplace_back(g);
    O bindings_obj;
    for (const auto& [k, v] : peer_bindings) bindings_obj[k] = v;

    return O{
        {"enabled", enabled},
        {"autoStart", auto_start},
        {"mode", mode},
        {"runtimeMode", runtime_mode},
        {"onebotVendor", onebot_vendor},
        {"onebotAuthStyle", onebot_auth_style},
        {"heartbeatIntervalMs", heartbeat_interval_ms},
        {"heartbeatTimeoutMs", heartbeat_timeout_ms},
        {"ignoreAtAll", ignore_at_all},
        {"enableImageScan", enable_image_scan},
        {"maxImagesPerMessage", max_images_per_message},
        {"enableVoiceTranscript", enable_voice_transcript},
        {"enableReplyContext", enable_reply_context},
        {"enableForwardExpand", enable_forward_expand},
        {"replyWithQuote", reply_with_quote},
        {"napcatRootDir", napcat_root_dir},
        {"napcatWebuiPort", napcat_webui_port},
        {"onebotWsUrl", onebot_ws_url},
        {"onebotAccessToken", redact_secrets ? std::string{} : onebot_access_token},
        {"hasOnebotAccessToken", !onebot_access_token.empty()},
        {"onebotListenPort", onebot_listen_port},
        {"onebotListenPath", onebot_listen_path},
        {"qqAppId", qq_app_id},
        {"qqAppSecret", redact_secrets ? std::string{} : qq_app_secret},
        {"hasQqAppSecret", !qq_app_secret.empty()},
        {"qqOfficialTransport", qq_official_transport},
        {"qqSandboxApi", qq_sandbox_api},
        {"qqWebhookPort", qq_webhook_port},
        {"qqWebhookPath", qq_webhook_path},
        {"webhookToken", redact_secrets ? std::string{} : webhook_token},
        {"hasWebhookToken", !webhook_token.empty()},
        {"webhookReplyUrl", webhook_reply_url},
        {"defaultBotId", default_bot_id},
        {"syncToChat", sync_to_chat},
        {"whitelistOnly", whitelist_only},
        {"allowedUsers", std::move(users_arr)},
        {"allowedGroups", std::move(groups_arr)},
        {"groupTriggerMode", group_trigger_mode},
        {"groupTriggerPrefix", group_trigger_prefix},
        {"maxChunkChars", max_chunk_chars},
        {"minReplyIntervalMs", min_reply_interval_ms},
        {"peerBindings", std::move(bindings_obj)},
    };
}

QqBridgeConfig QqBridgeConfig::from_json(const Json& j) {
    QqBridgeConfig cfg;
    if (!j.is_object()) return cfg;
    cfg.enabled = json_bool(j, "enabled", cfg.enabled);
    cfg.auto_start = json_bool(j, "autoStart", cfg.auto_start);
    cfg.mode = normalize_mode(json_str(j, "mode", cfg.mode));

    cfg.runtime_mode = normalize_runtime_mode(json_str(j, "runtimeMode", cfg.runtime_mode));
    cfg.onebot_vendor = normalize_onebot_vendor(json_str(j, "onebotVendor", cfg.onebot_vendor));
    cfg.onebot_auth_style = normalize_onebot_auth_style(json_str(j, "onebotAuthStyle", cfg.onebot_auth_style));
    cfg.heartbeat_interval_ms = normalize_heartbeat_interval_ms(json_int(j, "heartbeatIntervalMs", cfg.heartbeat_interval_ms));
    cfg.heartbeat_timeout_ms = std::clamp(json_int(j, "heartbeatTimeoutMs", cfg.heartbeat_timeout_ms), 8000, 180000);
    cfg.ignore_at_all = json_bool(j, "ignoreAtAll", cfg.ignore_at_all);
    cfg.enable_image_scan = json_bool(j, "enableImageScan", cfg.enable_image_scan);
    cfg.max_images_per_message = std::clamp(json_int(j, "maxImagesPerMessage", cfg.max_images_per_message), 1, 2);
    cfg.enable_voice_transcript = json_bool(j, "enableVoiceTranscript", cfg.enable_voice_transcript);
    cfg.enable_reply_context = json_bool(j, "enableReplyContext", cfg.enable_reply_context);
    cfg.enable_forward_expand = json_bool(j, "enableForwardExpand", cfg.enable_forward_expand);
    cfg.reply_with_quote = json_bool(j, "replyWithQuote", cfg.reply_with_quote);
    cfg.napcat_root_dir = trim_str(json_str(j, "napcatRootDir", cfg.napcat_root_dir));
    cfg.napcat_webui_port = std::clamp(json_int(j, "napcatWebuiPort", cfg.napcat_webui_port), 1024, 65535);

    cfg.onebot_ws_url = trim_str(json_str(j, "onebotWsUrl", cfg.onebot_ws_url));
    if (cfg.onebot_ws_url.empty()) cfg.onebot_ws_url = "ws://127.0.0.1:3001";
    cfg.onebot_access_token = trim_str(json_str(j, "onebotAccessToken", cfg.onebot_access_token));
    cfg.onebot_listen_port = std::clamp(json_int(j, "onebotListenPort", cfg.onebot_listen_port), 1024, 65535);
    cfg.onebot_listen_path = trim_str(json_str(j, "onebotListenPath", cfg.onebot_listen_path));
    if (cfg.onebot_listen_path.empty()) cfg.onebot_listen_path = "/onebot/v11/ws";
    if (cfg.onebot_listen_path.front() != '/') cfg.onebot_listen_path.insert(cfg.onebot_listen_path.begin(), '/');

    cfg.qq_app_id = trim_str(json_str(j, "qqAppId", cfg.qq_app_id));
    cfg.qq_app_secret = trim_str(json_str(j, "qqAppSecret", cfg.qq_app_secret));
    cfg.qq_official_transport = normalize_transport(json_str(j, "qqOfficialTransport", cfg.qq_official_transport));
    cfg.qq_sandbox_api = json_bool(j, "qqSandboxApi", cfg.qq_sandbox_api);
    cfg.qq_webhook_port = std::clamp(json_int(j, "qqWebhookPort", cfg.qq_webhook_port), 1024, 65535);
    cfg.qq_webhook_path = trim_str(json_str(j, "qqWebhookPath", cfg.qq_webhook_path));
    if (cfg.qq_webhook_path.empty()) cfg.qq_webhook_path = "/qq/webhook";
    if (cfg.qq_webhook_path.front() != '/') cfg.qq_webhook_path.insert(cfg.qq_webhook_path.begin(), '/');

    cfg.webhook_token = trim_str(json_str(j, "webhookToken", cfg.webhook_token));
    cfg.webhook_reply_url = trim_str(json_str(j, "webhookReplyUrl", cfg.webhook_reply_url));

    cfg.default_bot_id = trim_str(json_str(j, "defaultBotId", cfg.default_bot_id));
    if (cfg.default_bot_id.empty()) cfg.default_bot_id = "ai-claude";
    cfg.sync_to_chat = json_bool(j, "syncToChat", cfg.sync_to_chat);
    cfg.whitelist_only = json_bool(j, "whitelistOnly", cfg.whitelist_only);
    if (const auto* au = j.find("allowedUsers")) cfg.allowed_users = parse_id_list_json(*au);
    if (const auto* ag = j.find("allowedGroups")) cfg.allowed_groups = parse_id_list_json(*ag);
    cfg.group_trigger_mode = normalize_trigger_mode(json_str(j, "groupTriggerMode", cfg.group_trigger_mode));
    cfg.group_trigger_prefix = trim_str(json_str(j, "groupTriggerPrefix", cfg.group_trigger_prefix));
    if (cfg.group_trigger_prefix.empty()) cfg.group_trigger_prefix = "#";
    cfg.max_chunk_chars = std::clamp(json_int(j, "maxChunkChars", cfg.max_chunk_chars), 120, 4000);
    cfg.min_reply_interval_ms = std::clamp(json_int(j, "minReplyIntervalMs", cfg.min_reply_interval_ms), 0, 10000);

    if (const auto* pb = j.find("peerBindings"); pb && pb->is_object()) {
        for (const auto& [k, v] : pb->as_object()) {
            if (v.is_string() && !k.empty() && !v.as_string().empty()) {
                cfg.peer_bindings[k] = v.as_string();
            }
        }
    }
    return cfg;
}

Json QqMonitorImage::to_json() const {
    return O{
        {"cid", cid},
        {"url", url},
        {"mimeType", mime_type},
        {"sizeBytes", static_cast<double>(size_bytes)},
        {"scanStatus", scan_status},
        {"scanNote", scan_note},
    };
}

Json QqMonitorEntry::to_json() const {
    A img_arr;
    for (const auto& img : images) img_arr.push_back(img.to_json());
    Json deliv_ok_val = nullptr;
    if (delivery_ok.has_value()) deliv_ok_val = *delivery_ok;

    return O{
        {"id", id},
        {"ts", ts},
        {"direction", direction},
        {"scene", scene},
        {"userId", user_id},
        {"userName", user_name},
        {"groupId", group_id},
        {"groupName", group_name},
        {"messageId", message_id},
        {"text", text},
        {"replySummary", reply_summary},
        {"voiceText", voice_text},
        {"forwardCount", forward_count},
        {"images", std::move(img_arr)},
        {"isAt", is_at},
        {"handledStatus", handled_status},
        {"handledReason", handled_reason},
        {"botId", bot_id},
        {"botName", bot_name},
        {"replyPreview", reply_preview},
        {"deliveryOk", std::move(deliv_ok_val)},
        {"deliveryError", delivery_error},
    };
}

Json QqInboundResult::to_json() const {
    A chunk_arr;
    for (const auto& c : chunks) chunk_arr.emplace_back(c);
    A img_arr;
    for (const auto& img : scanned_images) img_arr.push_back(img.to_json());
    return O{
        {"handled", handled},
        {"isCommand", is_command},
        {"ignoredReason", ignored_reason},
        {"botId", bot_id},
        {"botName", bot_name},
        {"peerKey", peer_key},
        {"replyText", reply_text},
        {"chunks", std::move(chunk_arr)},
        {"scannedImages", std::move(img_arr)},
    };
}

// =========================================================================
// Text Sanitization & UTF-8 Safe Chunking
// =========================================================================
std::string sanitize_qq_reply_text(std::string_view raw) {
    std::string cleaned;
    cleaned.reserve(raw.size());

    std::size_t i = 0;
    while (i < raw.size()) {
        if (raw[i] == '\r') {
            ++i;
            continue;
        }
        if (raw[i] == '[') {
            const std::size_t close = raw.find(']', i + 1);
            if (close != std::string_view::npos && close > i + 1) {
                const bool followed_by_paren = (close + 1 < raw.size() && raw[close + 1] == '(');
                const std::string_view inside = raw.substr(i + 1, close - i - 1);
                if (!followed_by_paren && is_internal_reply_tag(inside)) {
                    i = close + 1;
                    // Swallow one trailing space if we just removed a leading tag
                    if (i < raw.size() && raw[i] == ' ' &&
                        (cleaned.empty() || cleaned.back() == '\n' || cleaned.back() == ' ')) {
                        ++i;
                    }
                    continue;
                }
            }
        }
        cleaned.push_back(raw[i]);
        ++i;
    }

    // Normalize excessive blank lines (>=3 newlines -> 2 newlines)
    std::string collapsed;
    collapsed.reserve(cleaned.size());
    int newline_run = 0;
    for (char c : cleaned) {
        if (c == '\n') {
            ++newline_run;
            if (newline_run <= 2) collapsed.push_back(c);
        } else {
            newline_run = 0;
            collapsed.push_back(c);
        }
    }
    return trim_str(collapsed);
}

std::vector<std::string> split_qq_reply_chunks(std::string_view text, std::size_t max_chars) {
    const std::string normalized = trim_str(text);
    if (normalized.empty()) return {};
    const std::size_t limit = std::max<std::size_t>(60, max_chars);

    // Precompute byte offsets of every UTF-8 codepoint boundary
    std::vector<std::size_t> cp_offsets;
    cp_offsets.reserve(normalized.size() + 1);
    for (std::size_t pos = 0; pos < normalized.size();) {
        cp_offsets.push_back(pos);
        pos += utf8_char_len(normalized, pos);
    }
    cp_offsets.push_back(normalized.size());

    const std::size_t total_cps = cp_offsets.size() - 1;
    if (total_cps <= limit) return {normalized};

    std::vector<std::string> chunks;
    std::size_t start_cp = 0;
    while (start_cp < total_cps) {
        const std::size_t remain = total_cps - start_cp;
        if (remain <= limit) {
            auto part = trim_str(std::string_view(normalized).substr(cp_offsets[start_cp]));
            if (!part.empty()) chunks.push_back(std::move(part));
            break;
        }

        const std::size_t hard_end_cp = start_cp + limit;
        const std::size_t min_split_cp = start_cp + (limit / 2);
        std::size_t chosen_cp = 0;

        auto slice_at = [&](std::size_t cp_idx) -> std::string_view {
            const std::size_t b = cp_offsets[cp_idx];
            const std::size_t e = cp_offsets[cp_idx + 1];
            return std::string_view(normalized).substr(b, e - b);
        };

        // 1) Paragraph break "\n\n"
        for (std::size_t cp = hard_end_cp; cp > min_split_cp + 1; --cp) {
            if (slice_at(cp - 1) == "\n" && slice_at(cp - 2) == "\n") {
                chosen_cp = cp;
                break;
            }
        }
        // 2) Single newline "\n"
        if (chosen_cp == 0) {
            for (std::size_t cp = hard_end_cp; cp > min_split_cp; --cp) {
                if (slice_at(cp - 1) == "\n") {
                    chosen_cp = cp;
                    break;
                }
            }
        }
        // 3) Sentence punctuation (Chinese or ASCII)
        if (chosen_cp == 0) {
            for (std::size_t cp = hard_end_cp; cp > min_split_cp; --cp) {
                const auto ch = slice_at(cp - 1);
                if (ch == "。" || ch == "！" || ch == "？" || ch == "；" ||
                    ch == "." || ch == "!" || ch == "?" || ch == ";") {
                    chosen_cp = cp;
                    break;
                }
            }
        }
        // 4) Hard codepoint boundary
        if (chosen_cp == 0) chosen_cp = hard_end_cp;

        const std::size_t b = cp_offsets[start_cp];
        const std::size_t e = cp_offsets[chosen_cp];
        auto part = trim_str(std::string_view(normalized).substr(b, e - b));
        if (!part.empty()) chunks.push_back(std::move(part));
        start_cp = chosen_cp;
        while (start_cp < total_cps) {
            const auto ch = slice_at(start_cp);
            if (ch == " " || ch == "\t" || ch == "\n" || ch == "\r") ++start_cp;
            else break;
        }
    }
    return chunks;
}

// =========================================================================
// QqBridgeService::Impl
// =========================================================================
struct QqBridgeService::Impl {
    struct LogEntry {
        std::string time;
        std::string level;
        std::string text;
    };

    struct ScannedImageRecord {
        std::string cid;
        std::string url;
        std::string ts;
        std::string from;
        std::string scene;
        std::string scan_note;
    };

    struct InboundWorker {
        std::shared_ptr<std::atomic_bool> done = std::make_shared<std::atomic_bool>(false);
        std::jthread thread;
    };

    fs::path data_dir;
    fs::path config_path;
    fs::path wsl_executable;
    std::string sandbox_distribution;
    fs::path relay_script_path;
    fs::path node_executable;
    QqBridgeCallbacks callbacks;

    mutable std::mutex mu;
    QqBridgeConfig config;
    std::string gateway_state = "stopped"; // stopped | starting | connecting | listening | connected | reconnecting | error
    bool running = false;
    bool connected = false;
    bool desired_running = false;
    bool sandbox_isolated = false;
    std::string sandbox_engine = "none"; // "windows-native" | "wsl-bwrap" | "wsl" | "none"
    std::string active_runtime_mode;     // "windows_native" | "wsl_sandbox" | ""
    std::string status_detail = "尚未启动";
    std::string last_error;
    std::string self_id;
    std::string self_name;
    std::string vendor_hint;
    bool heartbeat_ok = false;
    std::string last_heartbeat_at;
    int last_rtt_ms = -1;
    std::uint64_t receipt_ok_count = 0;
    std::uint64_t receipt_fail_count = 0;
    std::uint64_t scanned_image_count = 0;
    std::uint64_t inbound_count = 0;
    std::uint64_t outbound_count = 0;
    std::string last_activity_at;
    std::deque<LogEntry> logs;

    // Real-time monitor ring buffer & scanned image gallery
    std::uint64_t monitor_seq = 0;
    std::deque<QqMonitorEntry> monitor_entries;
    std::deque<ScannedImageRecord> recent_scanned_images;

    // Auto-restart supervisor state
    int consecutive_crash_restarts = 0;
    bool auto_restart_pending = false;
    int pending_restart_delay_ms = 3000;
    std::condition_variable supervisor_cv;
    std::jthread supervisor_thread;

    // Deduplication & rate-limiting state
    std::deque<std::string> recent_msg_ids;
    std::unordered_set<std::string> recent_msg_id_set;
    std::deque<std::pair<std::string, std::int64_t>> recent_signatures;
    std::map<std::string, std::int64_t> last_peer_reply_ms;

    // Active background inbound handlers (properly reaped via done flag)
    std::atomic_bool stopping{false};
    std::mutex worker_mu;
    std::stop_source worker_stop;
    std::vector<InboundWorker> inbound_workers;

    // Process handles & reader threads
    std::mutex io_write_mu;
    std::mutex proc_lifecycle_mu;
    std::uint64_t process_gen = 0;
    std::condition_variable ready_cv;
    bool got_first_status = false;
#ifdef _WIN32
    HANDLE job_h = nullptr;
    HANDLE proc_h = nullptr;
    HANDLE stdin_w = nullptr;
    HANDLE stdout_r = nullptr;
    HANDLE stderr_r = nullptr;
#endif
    std::jthread stdout_thread;
    std::jthread stderr_thread;

    Impl(fs::path data,
         fs::path wsl,
         std::string distro,
         fs::path relay,
         QqBridgeCallbacks cbs,
         fs::path node_exe)
        : data_dir(std::move(data)),
          config_path(data_dir / L"qq-bridge" / L"config.json"),
          wsl_executable(std::move(wsl)),
          sandbox_distribution(std::move(distro)),
          relay_script_path(std::move(relay)),
          node_executable(std::move(node_exe)),
          callbacks(std::move(cbs)) {
        load_config_from_disk();
        seed_recent_scanned_images_from_disk();
        start_supervisor_thread();
    }

    ~Impl() { shutdown(); }

    void start_supervisor_thread() {
        supervisor_thread = std::jthread([this]() {
            while (!stopping.load()) {
                int delay_ms = 3000;
                {
                    std::unique_lock lk(mu);
                    supervisor_cv.wait(lk, [&]() {
                        return stopping.load() || (auto_restart_pending && desired_running && !running);
                    });
                    if (stopping.load()) break;
                    delay_ms = pending_restart_delay_ms;
                    // Interruptible backoff wait
                    const bool interrupted = supervisor_cv.wait_for(
                        lk, std::chrono::milliseconds(delay_ms), [&]() {
                            return stopping.load() || !desired_running || running || !auto_restart_pending;
                        });
                    if (interrupted || stopping.load() || !desired_running || running || !auto_restart_pending) {
                        continue;
                    }
                    auto_restart_pending = false;
                }
                if (stopping.load()) break;
                (void)start_gateway_internal(true);
            }
        });
    }

    void seed_recent_scanned_images_from_disk() {
        const fs::path img_dir = data_dir / L"chat-images";
        std::error_code ec;
        if (!fs::is_directory(img_dir, ec)) return;
        struct DiskImg {
            std::string cid;
            std::string ts;
            fs::file_time_type mtime;
        };
        std::vector<DiskImg> found;
        for (const auto& entry : fs::directory_iterator(img_dir, ec)) {
            if (ec) {
                ec.clear();
                continue;
            }
            if (!entry.is_regular_file(ec)) continue;
            const std::string stem = entry.path().stem().string();
            const std::string ext = low_ascii(entry.path().extension().string());
            if (ext != ".png" || !stem.starts_with("qqimg-")) continue;
            std::string ts;
#ifdef _WIN32
            std::int64_t age = 0;
            ts = format_file_mtime_local(entry.path(), age);
#endif
            found.push_back(DiskImg{stem, std::move(ts), entry.last_write_time(ec)});
        }
        std::sort(found.begin(), found.end(), [](const DiskImg& a, const DiskImg& b) {
            return a.mtime > b.mtime;
        });
        std::lock_guard lk(mu);
        scanned_image_count = found.size();
        const std::size_t take = std::min<std::size_t>(found.size(), kMaxRecentScannedImages);
        for (std::size_t i = 0; i < take; ++i) {
            recent_scanned_images.push_back(ScannedImageRecord{
                found[i].cid,
                chat_image_public_url(found[i].cid),
                found[i].ts,
                "历史 QQ 入站",
                "private",
                "已缓存 PNG 识图资产",
            });
        }
    }

    void append_log_locked(std::string level, std::string text) {
        if (text.empty()) return;
        logs.push_back(LogEntry{iso_time_now(), std::move(level), std::move(text)});
        while (logs.size() > 80) logs.pop_front();
    }

    void append_log(std::string level, std::string text) {
        std::lock_guard lk(mu);
        append_log_locked(std::move(level), std::move(text));
    }

    void push_monitor_entry_locked(QqMonitorEntry entry) {
        if (entry.id.empty()) entry.id = "m-" + std::to_string(++monitor_seq);
        if (entry.ts.empty()) entry.ts = iso_time_now();
        monitor_entries.push_back(std::move(entry));
        while (monitor_entries.size() > kMaxMonitorEntries) {
            monitor_entries.pop_front();
        }
    }

    void push_monitor_entry(QqMonitorEntry entry) {
        std::lock_guard lk(mu);
        push_monitor_entry_locked(std::move(entry));
    }

    void record_scanned_image_locked(const ScannedImageRecord& rec, bool increment_counter) {
        if (increment_counter) ++scanned_image_count;
        for (auto it = recent_scanned_images.begin(); it != recent_scanned_images.end(); ++it) {
            if (it->cid == rec.cid) {
                recent_scanned_images.erase(it);
                break;
            }
        }
        recent_scanned_images.push_front(rec);
        while (recent_scanned_images.size() > kMaxRecentScannedImages) {
            recent_scanned_images.pop_back();
        }
    }

    void load_config_from_disk() {
        try {
            if (!fs::is_regular_file(config_path)) return;
            std::ifstream ifs(config_path, std::ios::binary);
            if (!ifs) return;
            std::string raw((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
            if (raw.empty()) return;
            const auto parsed = Json::parse(raw);
            std::lock_guard lk(mu);
            config = QqBridgeConfig::from_json(parsed);
        } catch (const std::exception& e) {
            append_log("warn", std::string("读取 QQ 桥接配置失败，将使用默认配置：") + e.what());
        }
    }

    void save_config_locked() {
        std::error_code ec;
        fs::create_directories(config_path.parent_path(), ec);
        const std::string payload = config.to_json(false).dump();
        atomic_write_file(config_path, payload);
    }

    std::vector<QqBridgeBotInfo> list_available_bots() const {
        if (callbacks.list_bots) {
            try {
                return callbacks.list_bots();
            } catch (...) {}
        }
        return {};
    }

    std::optional<QqBridgeBotInfo> match_bot_by_query(const std::vector<QqBridgeBotInfo>& bots,
                                                      std::string_view query) const {
        const auto q = low_ascii(trim_str(query));
        if (q.empty()) return std::nullopt;
        // 1. Exact id or name
        for (const auto& b : bots) {
            if (low_ascii(b.id) == q || low_ascii(b.name) == q) return b;
        }
        // 2. Exact alias token
        for (const auto& b : bots) {
            std::istringstream iss(low_ascii(b.aliases));
            std::string tok;
            while (iss >> tok) {
                if (tok == q) return b;
            }
        }
        // 3. Substring match on name, id or aliases
        for (const auto& b : bots) {
            const std::string hay = low_ascii(b.name + " " + b.id + " " + b.aliases);
            if (hay.find(q) != std::string::npos) return b;
        }
        return std::nullopt;
    }

    std::optional<QqBridgeBotInfo> resolve_bot_for_peer(const QqBridgeConfig& cfg,
                                                        const std::string& peer_key,
                                                        const std::vector<QqBridgeBotInfo>& bots) const {
        auto find_id = [&](const std::string& id) -> std::optional<QqBridgeBotInfo> {
            for (const auto& b : bots) {
                if (b.id == id) return b;
            }
            return std::nullopt;
        };
        if (auto it = cfg.peer_bindings.find(peer_key); it != cfg.peer_bindings.end()) {
            if (auto found = find_id(it->second)) return found;
        }
        if (auto found = find_id(cfg.default_bot_id)) return found;
        if (!bots.empty()) return bots.front();
        return std::nullopt;
    }

    bool write_stdin_json(const Json& payload) {
#ifdef _WIN32
        std::lock_guard lk(io_write_mu);
        if (!stdin_w) return false;
        const std::string line = payload.dump() + "\n";
        std::size_t off = 0;
        while (off < line.size()) {
            DWORD written = 0;
            if (!WriteFile(stdin_w, line.data() + off, static_cast<DWORD>(line.size() - off), &written, nullptr) ||
                written == 0) {
                return false;
            }
            off += written;
        }
        return true;
#else
        (void)payload;
        return false;
#endif
    }

    // Moves completed workers out of inbound_workers so their std::jthread handles
    // are actually joined and closed outside worker_mu (fixes thread handle leak).
    void reap_finished_workers_locked(std::vector<InboundWorker>& to_reap) {
        if (inbound_workers.empty()) return;
        std::vector<InboundWorker> still_running;
        still_running.reserve(inbound_workers.size());
        for (auto& w : inbound_workers) {
            if (!w.done || w.done->load(std::memory_order_acquire) || !w.thread.joinable()) {
                to_reap.push_back(std::move(w));
            } else {
                still_running.push_back(std::move(w));
            }
        }
        inbound_workers.swap(still_running);
    }

    void spawn_inbound_worker(QqInboundMessage msg) {
        if (stopping.load()) return;
        std::vector<InboundWorker> finished_to_join;
        {
            std::lock_guard lk(worker_mu);
            reap_finished_workers_locked(finished_to_join);
            const auto token = worker_stop.get_token();
            auto done_flag = std::make_shared<std::atomic_bool>(false);
            InboundWorker w;
            w.done = done_flag;
            w.thread = std::jthread([this, m = std::move(msg), token, done_flag]() {
                struct DoneGuard {
                    std::shared_ptr<std::atomic_bool> flag;
                    ~DoneGuard() {
                        if (flag) flag->store(true, std::memory_order_release);
                    }
                } guard{done_flag};

                if (token.stop_requested() || stopping.load()) return;
                const auto res = handle_inbound(m, token);
                if (!res.handled || res.chunks.empty()) return;

                bool reply_with_quote = true;
                {
                    std::lock_guard lk(mu);
                    reply_with_quote = config.reply_with_quote;
                }

                A chunks_arr;
                for (const auto& c : res.chunks) chunks_arr.emplace_back(c);

                O cmd{
                    {"cmd", "reply"},
                    {"reqId", m.req_id},
                    {"scene", m.scene},
                    {"userId", m.user_id},
                    {"groupId", m.group_id},
                    {"botId", res.bot_id},
                    {"botName", res.bot_name},
                    {"chunks", std::move(chunks_arr)},
                    {"images", A{}},
                };
                if (reply_with_quote && !m.message_id.empty()) {
                    cmd["replyToMessageId"] = m.message_id;
                }
                if (m.scene == "group" && !m.user_id.empty()) {
                    cmd["atUserId"] = m.user_id;
                }
                (void)write_stdin_json(std::move(cmd));
            });
            inbound_workers.push_back(std::move(w));
        }
        // Joining finished workers outside worker_mu prevents lock inversion / stalls.
        finished_to_join.clear();
    }

    void handle_relay_line(const std::string& line, std::uint64_t gen) {
        const auto trimmed = trim_str(line);
        if (trimmed.empty()) return;
        Json msg;
        try {
            msg = Json::parse(trimmed);
        } catch (...) {
            append_log("info", trimmed);
            return;
        }
        if (!msg.is_object()) return;
        const std::string ev = json_str(msg, "ev");
        if (ev == "status") {
            {
                std::lock_guard lk(mu);
                if (gen != process_gen) return;
                gateway_state = json_str(msg, "state", gateway_state);
                connected = json_bool(msg, "connected", connected);
                status_detail = json_str(msg, "detail", status_detail);

                if (const auto* v = msg.find("selfId"); v && v->is_string()) self_id = v->as_string();
                if (const auto* v = msg.find("selfName"); v && v->is_string()) self_name = v->as_string();
                if (const auto* v = msg.find("vendorHint"); v && v->is_string()) vendor_hint = v->as_string();
                if (const auto* v = msg.find("heartbeatOk"); v && v->is_bool()) heartbeat_ok = v->as_bool();
                if (const auto* v = msg.find("lastHeartbeatAt"); v && v->is_string()) last_heartbeat_at = v->as_string();
                if (const auto* v = msg.find("lastRttMs"); v && v->is_number()) {
                    last_rtt_ms = static_cast<int>(v->as_number());
                }
                if (msg.find("receiptOkCount")) receipt_ok_count = json_u64(msg, "receiptOkCount", receipt_ok_count);
                if (msg.find("receiptFailCount")) receipt_fail_count = json_u64(msg, "receiptFailCount", receipt_fail_count);

                if (gateway_state == "error") {
                    last_error = status_detail;
                } else if (connected || gateway_state == "listening") {
                    last_error.clear();
                    consecutive_crash_restarts = 0;
                }
                got_first_status = true;
            }
            ready_cv.notify_all();
        } else if (ev == "log") {
            append_log(json_str(msg, "level", "info"), json_str(msg, "text"));
        } else if (ev == "inbound") {
            QqInboundMessage in;
            in.req_id = json_str(msg, "reqId");
            in.channel = json_str(msg, "channel", "webhook");
            in.scene = json_str(msg, "scene", "private");
            in.user_id = json_str(msg, "userId");
            in.user_name = json_str(msg, "userName");
            in.group_id = json_str(msg, "groupId");
            in.group_name = json_str(msg, "groupName");
            in.message_id = json_str(msg, "messageId");
            in.text = json_str(msg, "text");
            in.reply_summary = json_str(msg, "replySummary");
            in.voice_text = json_str(msg, "voiceText");
            in.forward_count = std::max(0, json_int(msg, "forwardCount", 0));
            in.is_at = json_bool(msg, "isAt", false);
            in.is_at_all = json_bool(msg, "isAtAll", false);
            if (const auto* imgs = msg.find("images"); imgs && imgs->is_array()) {
                for (const auto& item : imgs->as_array()) {
                    if (!item.is_object()) continue;
                    QqInboundImage img;
                    img.file_id = json_str(item, "fileId");
                    img.url = json_str(item, "url");
                    img.mime_type = json_str(item, "mimeType");
                    img.base64_data = json_str(item, "base64", json_str(item, "base64Data"));
                    img.size_bytes = static_cast<std::size_t>(json_u64(item, "sizeBytes", 0));
                    if (!img.base64_data.empty() || !img.url.empty() || !img.file_id.empty()) {
                        in.images.push_back(std::move(img));
                    }
                }
            }
            spawn_inbound_worker(std::move(in));
        } else if (ev == "delivery") {
            const std::string req_id = json_str(msg, "reqId");
            const bool ok = json_bool(msg, "ok", false);
            const int retcode = json_int(msg, "retcode", ok ? 0 : -1);
            const std::string status = json_str(msg, "status");
            std::string err = json_str(msg, "error");
            if (!ok && err.empty()) {
                err = "发送回执异常 (retcode=" + std::to_string(retcode) +
                      (status.empty() ? "" : (", status=" + status)) + ")";
            }
            std::lock_guard lk(mu);
            if (!req_id.empty()) {
                for (auto it = monitor_entries.rbegin(); it != monitor_entries.rend(); ++it) {
                    if (it->req_id == req_id) {
                        it->delivery_ok = ok;
                        it->delivery_error = ok ? std::string{} : err;
                        break;
                    }
                }
            }
            if (!ok) {
                append_log_locked("warn", "出站消息回执失败 (" + req_id + ")：" + err);
            }
        } else if (ev == "notice") {
            const std::string notice_scene = json_str(msg, "scene", "group");
            const std::string gid = json_str(msg, "groupId");
            const std::string uid = json_str(msg, "userId");
            const std::string notice_type = json_str(msg, "noticeType", "notice");
            const std::string summary = json_str(msg, "summary");
            if (summary.empty()) return;

            QqMonitorEntry entry;
            entry.direction = "notice";
            entry.scene = "notice";
            entry.group_id = gid;
            entry.user_id = uid;
            entry.text = summary;
            entry.handled_status = "notice";
            entry.handled_reason = notice_type;
            {
                std::lock_guard lk(mu);
                push_monitor_entry_locked(std::move(entry));
                last_activity_at = iso_time_now();
                append_log_locked("info", "[通知/" + notice_scene + "] " + summary);
            }
        }
    }

#ifdef _WIN32
    bool attach_pipes_and_wait_handshake(const std::wstring& cmdline,
                                         const fs::path& work_dir,
                                         std::uint64_t gen,
                                         const std::string& engine_label,
                                         const std::string& runtime_label,
                                         bool isolated,
                                         const std::string& starting_detail,
                                         const std::string& fail_handshake_msg,
                                         std::string& launch_err) {
        SECURITY_ATTRIBUTES sa{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
        HANDLE out_r = nullptr, out_w = nullptr, err_r = nullptr, err_w = nullptr, in_r = nullptr, in_w = nullptr;
        if (!CreatePipe(&out_r, &out_w, &sa, 0)) {
            launch_err = "无法创建 stdout 管道";
            return false;
        }
        if (!CreatePipe(&err_r, &err_w, &sa, 0)) {
            CloseHandle(out_r);
            CloseHandle(out_w);
            launch_err = "无法创建 stderr 管道";
            return false;
        }
        if (!CreatePipe(&in_r, &in_w, &sa, 0)) {
            CloseHandle(out_r);
            CloseHandle(out_w);
            CloseHandle(err_r);
            CloseHandle(err_w);
            launch_err = "无法创建 stdin 管道";
            return false;
        }
        SetHandleInformation(out_r, HANDLE_FLAG_INHERIT, 0);
        SetHandleInformation(err_r, HANDLE_FLAG_INHERIT, 0);
        SetHandleInformation(in_w, HANDLE_FLAG_INHERIT, 0);

        HANDLE job = CreateJobObjectW(nullptr, nullptr);
        if (job) {
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{};
            jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            SetInformationJobObject(job, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli));
        }

        STARTUPINFOW si{};
        si.cb = sizeof(si);
        si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
        si.wShowWindow = SW_HIDE;
        si.hStdInput = in_r;
        si.hStdOutput = out_w;
        si.hStdError = err_w;

        std::vector<wchar_t> mutable_cmd(cmdline.begin(), cmdline.end());
        mutable_cmd.push_back(L'\0');
        const std::wstring cwd_str = work_dir.empty() ? std::wstring{} : work_dir.wstring();
        const wchar_t* cwd_ptr = cwd_str.empty() ? nullptr : cwd_str.c_str();

        PROCESS_INFORMATION pi{};
        const BOOL ok = CreateProcessW(nullptr, mutable_cmd.data(), nullptr, nullptr, TRUE,
                                       CREATE_NO_WINDOW | CREATE_SUSPENDED | CREATE_NEW_PROCESS_GROUP,
                                       nullptr, cwd_ptr, &si, &pi);
        CloseHandle(in_r);
        CloseHandle(out_w);
        CloseHandle(err_w);
        if (!ok) {
            CloseHandle(in_w);
            CloseHandle(out_r);
            CloseHandle(err_r);
            if (job) CloseHandle(job);
            launch_err = "CreateProcessW 启动中继进程失败 (err=" + std::to_string(GetLastError()) + ")";
            return false;
        }

        if (job) AssignProcessToJobObject(job, pi.hProcess);
        ResumeThread(pi.hThread);
        CloseHandle(pi.hThread);

        {
            std::lock_guard lk(mu);
            job_h = job;
            proc_h = pi.hProcess;
            stdout_r = out_r;
            stderr_r = err_r;
            {
                std::lock_guard wlk(io_write_mu);
                stdin_w = in_w;
            }
            running = true;
            connected = false;
            got_first_status = false;
            sandbox_isolated = isolated;
            sandbox_engine = engine_label;
            active_runtime_mode = runtime_label;
            gateway_state = "starting";
            status_detail = starting_detail;
        }

        stderr_thread = std::jthread([this, err_r, gen]() {
            char buf[1024];
            std::string pending;
            DWORD n = 0;
            while (ReadFile(err_r, buf, sizeof(buf), &n, nullptr) && n > 0) {
                pending.append(buf, n);
                std::size_t nl = 0;
                while ((nl = pending.find('\n')) != std::string::npos) {
                    const auto line = trim_str(std::string_view(pending).substr(0, nl));
                    pending.erase(0, nl + 1);
                    if (!line.empty()) append_log("warn", "[relay stderr] " + line);
                }
            }
            const auto rem = trim_str(pending);
            if (!rem.empty()) append_log("warn", "[relay stderr] " + rem);
            (void)gen;
        });

        stdout_thread = std::jthread([this, out_r, gen]() {
            char buf[4096];
            std::string pending;
            DWORD n = 0;
            while (ReadFile(out_r, buf, sizeof(buf), &n, nullptr) && n > 0) {
                pending.append(buf, n);
                std::size_t nl = 0;
                while ((nl = pending.find('\n')) != std::string::npos) {
                    std::string line = pending.substr(0, nl);
                    pending.erase(0, nl + 1);
                    handle_relay_line(line, gen);
                }
            }
            if (!pending.empty()) handle_relay_line(pending, gen);

            bool should_notify_supervisor = false;
            {
                std::lock_guard lk(mu);
                if (gen == process_gen) {
                    const bool was_desired = desired_running && !stopping.load();
                    running = false;
                    connected = false;
                    heartbeat_ok = false;
                    if (was_desired && got_first_status) {
                        if (consecutive_crash_restarts < kMaxAutoRestartAttempts) {
                            ++consecutive_crash_restarts;
                            pending_restart_delay_ms =
                                std::min(10000, 3000 + (consecutive_crash_restarts - 1) * 2000);
                            auto_restart_pending = true;
                            gateway_state = "reconnecting";
                            status_detail = "中继子进程意外退出，将在 " +
                                            std::to_string(pending_restart_delay_ms / 1000) +
                                            " 秒后自动重启（第 " + std::to_string(consecutive_crash_restarts) +
                                            "/" + std::to_string(kMaxAutoRestartAttempts) + " 次）";
                            append_log_locked("warn", status_detail);
                            should_notify_supervisor = true;
                        } else {
                            desired_running = false;
                            auto_restart_pending = false;
                            gateway_state = "error";
                            last_error = "中继子进程连续异常退出已达 5 次上限，已停止自动重启";
                            status_detail = last_error;
                            append_log_locked("error", last_error);
                        }
                    } else if (gateway_state != "stopped") {
                        gateway_state = "stopped";
                        status_detail = "中继网关进程已退出";
                    }
                }
            }
            ready_cv.notify_all();
            if (should_notify_supervisor) supervisor_cv.notify_all();
        });

        // Wait briefly for initial "starting" handshake from Node relay
        {
            std::unique_lock lk(mu);
            ready_cv.wait_for(lk, std::chrono::milliseconds(4500), [&]() {
                return gen != process_gen || got_first_status || !running;
            });
            if (!got_first_status || !running) {
                launch_err = fail_handshake_msg;
                return false;
            }
        }
        return true;
    }

    bool launch_windows_native_process(const fs::path& node_exe, std::uint64_t gen, std::string& launch_err) {
        if (node_exe.empty() || !fs::is_regular_file(node_exe)) {
            launch_err = "未检测到本机 node.exe，无法启动 Windows 原生直连网关";
            return false;
        }
        if (relay_script_path.empty() || !fs::is_regular_file(relay_script_path)) {
            launch_err = "找不到网关脚本 qq-bridge-sandbox.mjs";
            return false;
        }

        const std::wstring cmdline =
            quote_win_arg(node_exe.wstring()) + L" " + quote_win_arg(relay_script_path.wstring());

        return attach_pipes_and_wait_handshake(
            cmdline,
            relay_script_path.parent_path(),
            gen,
            "windows-native",
            "windows_native",
            false,
            "正在启动 Windows 原生 Node 直连网关…",
            "Windows 原生 Node 中继进程启动握手超时",
            launch_err);
    }

    bool launch_wsl_relay_process(bool use_bwrap, std::uint64_t gen, std::string& launch_err) {
        const auto wsl = resolve_wsl_exe(wsl_executable);
        if (wsl.empty()) {
            launch_err = "未检测到 wsl.exe，请先初始化沙盒环境";
            return false;
        }
        if (sandbox_distribution.empty()) {
            launch_err = "未配置 WSL 沙盒发行版名称";
            return false;
        }
        if (relay_script_path.empty() || !fs::is_regular_file(relay_script_path)) {
            launch_err = "找不到沙盒网关脚本 qq-bridge-sandbox.mjs";
            return false;
        }

        const std::string wsl_script = win_to_wsl_path(relay_script_path);
        const std::string wsl_script_dir = win_to_wsl_path(relay_script_path.parent_path());
        const std::string script_name = wide_to_utf8(relay_script_path.filename().wstring());

        std::vector<std::pair<std::string, std::string>> proxy_envs;
        if (callbacks.sandbox_proxy_env) {
            try {
                proxy_envs = callbacks.sandbox_proxy_env();
            } catch (...) {}
        }

        // Ensure WSL gateway & private host subnets bypass any HTTP proxy inside WSL2.
        bool found_upper_no_proxy = false;
        bool found_lower_no_proxy = false;
        for (auto& [k, v] : proxy_envs) {
            if (k == "NO_PROXY") {
                v = merge_no_proxy_with_wsl_subnets(v);
                found_upper_no_proxy = true;
            } else if (k == "no_proxy") {
                v = merge_no_proxy_with_wsl_subnets(v);
                found_lower_no_proxy = true;
            }
        }
        if (!found_upper_no_proxy) {
            proxy_envs.emplace_back("NO_PROXY", merge_no_proxy_with_wsl_subnets({}));
        }
        if (!found_lower_no_proxy) {
            proxy_envs.emplace_back("no_proxy", merge_no_proxy_with_wsl_subnets({}));
        }

        std::vector<std::wstring> args;
        args.push_back(wsl.wstring());
        args.push_back(L"-d");
        args.push_back(utf8_to_wide(sandbox_distribution));

        if (use_bwrap) {
            args.push_back(L"-u");
            args.push_back(L"root");
            args.push_back(L"--exec");
            args.push_back(L"/usr/bin/bwrap");
            args.push_back(L"--unshare-all");
            args.push_back(L"--share-net");
            args.push_back(L"--die-with-parent");
            args.push_back(L"--new-session");
            args.push_back(L"--as-pid-1");
            for (const wchar_t* f : {L"/etc/passwd", L"/etc/group", L"/etc/hosts", L"/etc/nsswitch.conf",
                                     L"/etc/resolv.conf", L"/etc/ssl", L"/etc/ca-certificates",
                                     L"/etc/alternatives", L"/etc/ld.so.cache", L"/etc/localtime"}) {
                args.push_back(L"--ro-bind-try");
                args.push_back(f);
                args.push_back(f);
            }
            args.push_back(L"--ro-bind");
            args.push_back(L"/usr");
            args.push_back(L"/usr");
            args.push_back(L"--symlink");
            args.push_back(L"usr/bin");
            args.push_back(L"/bin");
            args.push_back(L"--symlink");
            args.push_back(L"usr/sbin");
            args.push_back(L"/sbin");
            args.push_back(L"--symlink");
            args.push_back(L"usr/lib");
            args.push_back(L"/lib");
            args.push_back(L"--symlink");
            args.push_back(L"usr/lib64");
            args.push_back(L"/lib64");
            args.push_back(L"--proc");
            args.push_back(L"/proc");
            args.push_back(L"--dev");
            args.push_back(L"/dev");
            args.push_back(L"--tmpfs");
            args.push_back(L"/tmp");
            args.push_back(L"--tmpfs");
            args.push_back(L"/home");
            args.push_back(L"--dir");
            args.push_back(L"/home/bot");
            args.push_back(L"--ro-bind");
            args.push_back(utf8_to_wide(wsl_script_dir));
            args.push_back(L"/opt/qq-bridge");
            args.push_back(L"--uid");
            args.push_back(L"1000");
            args.push_back(L"--gid");
            args.push_back(L"1000");
            args.push_back(L"--cap-drop");
            args.push_back(L"ALL");
            args.push_back(L"--clearenv");
            args.push_back(L"--setenv");
            args.push_back(L"PATH");
            args.push_back(L"/usr/bin:/bin");
            args.push_back(L"--setenv");
            args.push_back(L"HOME");
            args.push_back(L"/home/bot");
            args.push_back(L"--setenv");
            args.push_back(L"LANG");
            args.push_back(L"C.UTF-8");
            for (const auto& [k, v] : proxy_envs) {
                if (k.empty() || v.empty()) continue;
                args.push_back(L"--setenv");
                args.push_back(utf8_to_wide(k));
                args.push_back(utf8_to_wide(v));
            }
            args.push_back(L"--chdir");
            args.push_back(L"/tmp");
            args.push_back(L"/usr/bin/node");
            args.push_back(utf8_to_wide("/opt/qq-bridge/" + script_name));
        } else {
            args.push_back(L"--exec");
            args.push_back(L"/usr/bin/env");
            for (const auto& [k, v] : proxy_envs) {
                if (k.empty() || v.empty()) continue;
                args.push_back(utf8_to_wide(k + "=" + v));
            }
            args.push_back(L"/usr/bin/node");
            args.push_back(utf8_to_wide(wsl_script));
        }

        std::wstring cmdline;
        for (std::size_t idx = 0; idx < args.size(); ++idx) {
            if (idx > 0) cmdline.push_back(L' ');
            cmdline += quote_win_arg(args[idx]);
        }

        return attach_pipes_and_wait_handshake(
            cmdline,
            {},
            gen,
            use_bwrap ? "wsl-bwrap" : "wsl",
            "wsl_sandbox",
            use_bwrap,
            use_bwrap ? "正在启动 WSL2 + Bubblewrap 隔离沙盒网关…" : "正在启动 WSL2 沙盒网关…",
            use_bwrap ? "Bubblewrap 隔离容器未能就绪" : "WSL Node 中继进程启动失败",
            launch_err);
    }
#endif

    void stop_process_internal(bool update_stopped_label) {
        {
            std::lock_guard lk(mu);
            ++process_gen;
            if (update_stopped_label) {
                gateway_state = "stopped";
                status_detail = "已停止";
            }
            running = false;
            connected = false;
            heartbeat_ok = false;
            sandbox_isolated = false;
            sandbox_engine = "none";
            active_runtime_mode.clear();
        }

        (void)write_stdin_json(O{{"cmd", "stop"}});

#ifdef _WIN32
        HANDLE local_in = nullptr;
        {
            std::lock_guard wlk(io_write_mu);
            local_in = stdin_w;
            stdin_w = nullptr;
        }
        if (local_in) CloseHandle(local_in);

        HANDLE local_proc = nullptr, local_job = nullptr, local_out = nullptr, local_err = nullptr;
        {
            std::lock_guard lk(mu);
            local_proc = proc_h;
            proc_h = nullptr;
            local_job = job_h;
            job_h = nullptr;
            local_out = stdout_r;
            stdout_r = nullptr;
            local_err = stderr_r;
            stderr_r = nullptr;
        }
        if (local_proc) {
            if (WaitForSingleObject(local_proc, 1200) == WAIT_TIMEOUT) {
                if (local_job) TerminateJobObject(local_job, 0);
                TerminateProcess(local_proc, 0);
                WaitForSingleObject(local_proc, 1000);
            }
            CloseHandle(local_proc);
        }
        if (local_job) CloseHandle(local_job);
        if (local_out) {
            CancelIoEx(local_out, nullptr);
            CloseHandle(local_out);
        }
        if (local_err) {
            CancelIoEx(local_err, nullptr);
            CloseHandle(local_err);
        }
#endif
        if (stdout_thread.joinable()) stdout_thread.join();
        if (stderr_thread.joinable()) stderr_thread.join();
    }

    Json start_gateway_internal(bool is_auto_restart) {
        std::lock_guard lifecycle(proc_lifecycle_mu);
        std::string desired_mode;
        {
            std::lock_guard lk(mu);
            if (running) return status_json_locked();
            if (stopping.load()) return status_json_locked();
            if (!is_auto_restart) {
                desired_running = true;
                consecutive_crash_restarts = 0;
                auto_restart_pending = false;
            } else if (!desired_running) {
                return status_json_locked();
            }
            last_error.clear();
            desired_mode = config.runtime_mode;
        }
        stop_process_internal(false);

#ifdef _WIN32
        auto next_gen = [&]() {
            std::lock_guard lk(mu);
            return ++process_gen;
        };

        const fs::path resolved_node = resolve_node_exe(node_executable, relay_script_path);
        bool started = false;
        std::string final_err;

        const bool try_native = (desired_mode == "windows_native") ||
                                (desired_mode == "auto" && !resolved_node.empty());
        if (try_native) {
            std::string native_err;
            started = launch_windows_native_process(resolved_node, next_gen(), native_err);
            if (!started) {
                stop_process_internal(false);
                if (desired_mode == "windows_native") {
                    final_err = native_err;
                } else {
                    append_log("warn", "Windows 原生 Node 启动失败（" + native_err + "），自动回退到 WSL2 沙盒模式");
                }
            }
        }

        if (!started && desired_mode != "windows_native") {
            std::string err1;
            started = launch_wsl_relay_process(true, next_gen(), err1);
            if (!started) {
                append_log("warn", "Bubblewrap 隔离启动未通过（" + err1 + "），自动回退到 WSL2 沙盒模式");
                stop_process_internal(false);
                std::string err2;
                started = launch_wsl_relay_process(false, next_gen(), err2);
                if (!started) {
                    stop_process_internal(false);
                    final_err = err2;
                }
            }
        }

        if (!started) {
            std::lock_guard lk(mu);
            gateway_state = "error";
            last_error = final_err.empty() ? "无法启动 QQ / TIM 中继网关" : final_err;
            status_detail = last_error;
            if (!is_auto_restart) desired_running = false;
            append_log_locked("error", "QQ / TIM 中继网关启动失败：" + last_error);
            return status_json_locked();
        }

        Json cfg_full;
        {
            std::lock_guard lk(mu);
            cfg_full = config.to_json(false);
            if (sandbox_engine == "windows-native") {
                append_log_locked("info", "已以 Windows 原生 Node 直连模式启动 QQ / TIM 网关（" +
                                              wide_to_utf8(resolved_node.wstring()) + "）");
            } else {
                append_log_locked("info", sandbox_isolated
                                              ? "已在 WSL2 + Bubblewrap 隔离沙盒中启动 QQ / TIM 中继网关"
                                              : "已在 WSL2 沙盒中启动 QQ / TIM 中继网关");
            }
        }
        if (!write_stdin_json(O{{"cmd", "configure"}, {"config", std::move(cfg_full)}})) {
            append_log("error", "向中继网关下发配置失败");
        }
#else
        {
            std::lock_guard lk(mu);
            gateway_state = "error";
            last_error = "当前平台不支持启动 QQ 中继网关";
            status_detail = last_error;
            desired_running = false;
        }
#endif
        return status_json();
    }

    Json start_gateway() { return start_gateway_internal(false); }

    Json stop_gateway() {
        {
            std::lock_guard lk(mu);
            desired_running = false;
            auto_restart_pending = false;
            consecutive_crash_restarts = 0;
        }
        supervisor_cv.notify_all();
        std::lock_guard lifecycle(proc_lifecycle_mu);
        stop_process_internal(true);
        append_log("info", "QQ / TIM 网关已停止");
        return status_json();
    }

    Json restart_gateway() {
        (void)stop_gateway();
        return start_gateway();
    }

    void maybe_auto_start() {
        bool should = false;
        {
            std::lock_guard lk(mu);
            should = config.enabled && config.auto_start;
        }
        if (should) {
            append_log("info", "检测到已开启随软件自动启动，正在拉起 QQ / TIM 网关…");
            (void)start_gateway();
        }
    }

    void shutdown() {
        if (stopping.exchange(true)) return;
        worker_stop.request_stop();
        {
            std::lock_guard lk(mu);
            desired_running = false;
            auto_restart_pending = false;
        }
        supervisor_cv.notify_all();
        if (supervisor_thread.joinable()) supervisor_thread.join();
        {
            std::lock_guard lifecycle(proc_lifecycle_mu);
            stop_process_internal(true);
        }
        std::vector<InboundWorker> joining;
        {
            std::lock_guard lk(worker_mu);
            joining.swap(inbound_workers);
        }
        joining.clear();
    }

    Json status_json_locked() const {
        A logs_arr;
        for (const auto& e : logs) {
            logs_arr.push_back(O{{"time", e.time}, {"level", e.level}, {"text", e.text}});
        }
        A bots_arr;
        const auto bots = list_available_bots();
        for (const auto& b : bots) {
            bots_arr.push_back(O{{"id", b.id}, {"name", b.name}, {"aliases", b.aliases}});
        }
        std::string node_path_utf8;
#ifdef _WIN32
        const fs::path resolved_node = resolve_node_exe(node_executable, relay_script_path);
        if (!resolved_node.empty()) node_path_utf8 = wide_to_utf8(resolved_node.wstring());
#endif
        const std::string effective_rt = active_runtime_mode.empty() ? config.runtime_mode : active_runtime_mode;

        return O{
            {"ok", true},
            {"running", running},
            {"connected", connected},
            {"state", gateway_state},
            {"detail", status_detail},
            {"lastError", last_error},
            {"runtimeMode", effective_rt},
            {"nodePath", node_path_utf8},
            {"sandboxIsolated", sandbox_isolated},
            {"sandboxEngine", sandbox_engine},
            {"sandboxDistribution", sandbox_distribution},
            {"relayScriptReady", !relay_script_path.empty() && fs::is_regular_file(relay_script_path)},
            {"selfId", self_id},
            {"selfName", self_name},
            {"vendorHint", vendor_hint},
            {"heartbeatOk", heartbeat_ok},
            {"lastHeartbeatAt", last_heartbeat_at},
            {"lastRttMs", last_rtt_ms},
            {"receiptOkCount", static_cast<double>(receipt_ok_count)},
            {"receiptFailCount", static_cast<double>(receipt_fail_count)},
            {"scannedImageCount", static_cast<double>(scanned_image_count)},
            {"monitorCount", static_cast<double>(monitor_entries.size())},
            {"inboundCount", static_cast<double>(inbound_count)},
            {"outboundCount", static_cast<double>(outbound_count)},
            {"lastActivityAt", last_activity_at},
            {"config", config.to_json(true)},
            {"bots", std::move(bots_arr)},
            {"logs", std::move(logs_arr)},
        };
    }

    Json status_json() const {
        std::lock_guard lk(mu);
        return status_json_locked();
    }

    Json update_config(const Json& patch) {
        if (!patch.is_object()) throw std::invalid_argument("配置必须是 JSON 对象");
        bool need_reconfigure = false;
        bool need_restart = false;
        bool need_stop = false;
        Json full_cfg_for_relay;
        {
            std::lock_guard lk(mu);
            const auto prev_enabled = config.enabled;
            const auto prev_runtime_mode = config.runtime_mode;
            auto merged = config.to_json(false).as_object();
            for (const auto& [k, v] : patch.as_object()) {
                if (k == "onebotAccessToken") {
                    if (v.is_string() && !trim_str(v.as_string()).empty()) merged[k] = v;
                    continue;
                }
                if (k == "qqAppSecret") {
                    if (v.is_string() && !trim_str(v.as_string()).empty()) merged[k] = v;
                    continue;
                }
                if (k == "webhookToken") {
                    if (v.is_string() && !trim_str(v.as_string()).empty()) merged[k] = v;
                    continue;
                }
                if (k == "clearOnebotAccessToken" && v.is_bool() && v.as_bool()) {
                    merged["onebotAccessToken"] = "";
                    continue;
                }
                if (k == "clearQqAppSecret" && v.is_bool() && v.as_bool()) {
                    merged["qqAppSecret"] = "";
                    continue;
                }
                if (k == "clearWebhookToken" && v.is_bool() && v.as_bool()) {
                    merged["webhookToken"] = "";
                    continue;
                }
                if (k == "peerBindings") continue; // Managed via /切换 and unbind_peer
                merged[k] = v;
            }
            config = QqBridgeConfig::from_json(Json(std::move(merged)));
            save_config_locked();
            append_log_locked("info", "已保存 QQ / TIM 通道配置（模式：" + config.mode + "，引擎：" + config.runtime_mode + "）");
            if (running) {
                if (!config.enabled && prev_enabled) {
                    need_stop = true;
                } else if (config.runtime_mode != prev_runtime_mode) {
                    need_restart = true;
                } else {
                    need_reconfigure = true;
                    full_cfg_for_relay = config.to_json(false);
                }
            }
        }
        if (need_stop) return stop_gateway();
        if (need_restart) return restart_gateway();
        if (need_reconfigure) {
            if (!write_stdin_json(O{{"cmd", "configure"}, {"config", std::move(full_cfg_for_relay)}})) {
                append_log("warn", "热重载中继配置失败，可点击「重启网关」生效");
            }
        }
        return status_json();
    }

    Json unbind_peer(const std::string& peer_key) {
        {
            std::lock_guard lk(mu);
            if (config.peer_bindings.erase(peer_key) > 0) {
                save_config_locked();
                append_log_locked("info", "已解除会话角色绑定：" + peer_key);
            }
        }
        return status_json();
    }

    Json list_monitor_messages(std::size_t limit, std::string_view scene_filter) const {
        const std::size_t capped = std::clamp<std::size_t>(limit == 0 ? 80 : limit, 1, kMaxMonitorEntries);
        const std::string filt = low_ascii(trim_str(scene_filter));
        std::lock_guard lk(mu);
        A items;
        std::size_t matched_total = 0;
        // Newest first for live feed readability
        for (auto it = monitor_entries.rbegin(); it != monitor_entries.rend(); ++it) {
            bool keep = true;
            if (!filt.empty() && filt != "all") {
                if (filt == "group") keep = (it->scene == "group");
                else if (filt == "private") keep = (it->scene == "private");
                else if (filt == "notice") keep = (it->scene == "notice" || it->direction == "notice");
                else if (filt == "ignored" || filt == "blocked") {
                    keep = it->handled_status.starts_with("ignored");
                }
            }
            if (!keep) continue;
            ++matched_total;
            if (items.size() < capped) {
                items.push_back(it->to_json());
            }
        }
        return O{
            {"ok", true},
            {"total", static_cast<double>(matched_total)},
            {"items", std::move(items)},
        };
    }

    Json clear_monitor_messages() {
        std::lock_guard lk(mu);
        monitor_entries.clear();
        return O{{"ok", true}};
    }

    Json quick_add_whitelist(std::string_view scene_raw, std::string_view id_raw) {
        const std::string scene = low_ascii(trim_str(scene_raw));
        const std::string target_id = trim_str(id_raw);
        if (target_id.empty()) throw std::invalid_argument("缺少白名单号码 id");
        if (scene != "private" && scene != "group") {
            throw std::invalid_argument("scene 必须为 private 或 group");
        }

        bool need_reconfigure = false;
        Json full_cfg;
        {
            std::lock_guard lk(mu);
            auto& vec = (scene == "group") ? config.allowed_groups : config.allowed_users;
            if (std::find(vec.begin(), vec.end(), target_id) == vec.end()) {
                vec.push_back(target_id);
                save_config_locked();
                append_log_locked("info", std::string("已一键加入") + (scene == "group" ? "群" : "好友") +
                                              "白名单：" + target_id);
                if (running) {
                    need_reconfigure = true;
                    full_cfg = config.to_json(false);
                }
            }
        }
        if (need_reconfigure) {
            (void)write_stdin_json(O{{"cmd", "configure"}, {"config", std::move(full_cfg)}});
        }
        return status_json();
    }

    // Decodes, normalizes via WIC to canonical PNG (<=1920px, <=4.5MiB), writes into
    // data/chat-images/qqimg-<sha256[:16]>.png with automatic deduplication cache.
    QqMonitorImage process_inbound_image(const QqInboundImage& src,
                                         const std::string& from_label,
                                         const std::string& scene) {
        QqMonitorImage out;
        out.mime_type = src.mime_type.empty() ? "image/png" : src.mime_type;
        out.size_bytes = src.size_bytes;

        if (src.base64_data.empty()) {
            out.scan_status = "failed";
            out.scan_note = "协议端未提供图片字节数据（可能原链接已过期）";
            return out;
        }

        const auto decoded_opt = decode_base64(src.base64_data);
        if (!decoded_opt || decoded_opt->empty()) {
            out.scan_status = "failed";
            out.scan_note = "图片 Base64 解码失败";
            return out;
        }
        const std::string& raw = *decoded_opt;
        if (raw.size() > kMaxRawInboundImageBytes) {
            out.scan_status = "failed";
            out.scan_note = "入站图片体积超过 12MB 限制";
            return out;
        }

#ifdef _WIN32
        const std::string hex = sha256_hex_win32(raw);
        if (hex.size() < 16U) {
            out.scan_status = "failed";
            out.scan_note = "图片 SHA-256 摘要计算失败";
            return out;
        }
        const std::string cid = "qqimg-" + hex.substr(0, 16);
        const fs::path img_dir = data_dir / L"chat-images";
        const fs::path dest_path = img_dir / (cid + ".png");
        const std::string public_url = chat_image_public_url(cid);

        std::error_code ec;
        if (fs::is_regular_file(dest_path, ec)) {
            const auto sz = static_cast<std::size_t>(fs::file_size(dest_path, ec));
            if (!ec && sz > 0 && sz <= kMaxPngBytes) {
                out.cid = cid;
                out.url = public_url;
                out.mime_type = "image/png";
                out.size_bytes = sz;
                out.scan_status = "scanned";
                out.scan_note = "命中同图去重缓存 PNG，已接入多模态识图";
                {
                    std::lock_guard lk(mu);
                    record_scanned_image_locked(
                        ScannedImageRecord{cid, public_url, iso_time_now(), from_label, scene, out.scan_note},
                        false);
                }
                return out;
            }
        }

        const auto trans = transcode_image_to_png_win32(raw);
        if (!trans.ok) {
            out.scan_status = "failed";
            out.scan_note = "WIC 转码失败：" + trans.error;
            return out;
        }

        try {
            fs::create_directories(img_dir, ec);
            atomic_write_file(dest_path, trans.png_bytes);
        } catch (const std::exception& e) {
            out.scan_status = "failed";
            out.scan_note = std::string("PNG 落盘失败：") + e.what();
            return out;
        }

        out.cid = cid;
        out.url = public_url;
        out.mime_type = "image/png";
        out.size_bytes = trans.png_bytes.size();
        out.scan_status = "scanned";
        out.scan_note = "已转码规范 PNG (" + std::to_string(trans.width) + "×" +
                        std::to_string(trans.height) + ") 并接入多模态识图";
        {
            std::lock_guard lk(mu);
            record_scanned_image_locked(
                ScannedImageRecord{cid, public_url, iso_time_now(), from_label, scene, out.scan_note},
                true);
        }
        return out;
#else
        (void)from_label;
        (void)scene;
        out.scan_status = "failed";
        out.scan_note = "当前平台不支持 Windows WIC 转码";
        return out;
#endif
    }

    Json scan_napcat_environment(const std::string& root_dir_override,
                                 int webui_port_override,
                                 const fs::path& app_dir_hint) const {
        QqBridgeConfig cfg_snap;
        bool bridge_connected = false;
        std::string cur_self_id;
        std::string cur_self_name;
        std::vector<ScannedImageRecord> recent_imgs_snap;
        {
            std::lock_guard lk(mu);
            cfg_snap = config;
            bridge_connected = connected;
            cur_self_id = self_id;
            cur_self_name = self_name;
            const std::size_t n = std::min<std::size_t>(recent_scanned_images.size(), 24);
            recent_imgs_snap.assign(recent_scanned_images.begin(), recent_scanned_images.begin() + static_cast<std::ptrdiff_t>(n));
        }

        const int webui_port = (webui_port_override >= 1024 && webui_port_override <= 65535)
                                   ? webui_port_override
                                   : cfg_snap.napcat_webui_port;

        // 1. Non-blocking short-timeout (180ms) local TCP port probe
        std::vector<PortProbeResult> ports{
            {3000, "127.0.0.1", false, "OneBot HTTP API", "OneBot v11 HTTP 接口常用端口（NapCat / LLBot）"},
            {3001, "127.0.0.1", false, "OneBot 正向 WS", "OneBot v11 正向 WebSocket 默认端口（ws://127.0.0.1:3001）"},
            {3002, "127.0.0.1", false, "OneBot 备用 WS", "OneBot v11 备用 WebSocket 端口（避开 3001 冲突）"},
            {6099, "127.0.0.1", false, "NapCat WebUI", "NapCat v4 管理面板与扫码登录默认端口"},
            {3080, "127.0.0.1", false, "LLBot WebUI", "LuckyLilliaBot (LLBot) 管理面板常用端口"},
            {8080, "127.0.0.1", false, "本地代理 / HTTP", "OneBot 调试或本地 HTTP 服务常用端口"},
        };
        const bool has_custom_webui = std::any_of(ports.begin(), ports.end(), [&](const PortProbeResult& p) {
            return p.port == webui_port;
        });
        if (!has_custom_webui && webui_port >= 1024 && webui_port <= 65535) {
            ports.push_back(PortProbeResult{
                webui_port, "127.0.0.1", false, "自定义 WebUI", "用户指定的协议端 WebUI 端口"
            });
        }

#ifdef _WIN32
        probe_local_tcp_ports_win32(ports, 180);
#endif

        // 2. Auto-detect NapCat / LLBot root directory
        std::vector<fs::path> root_candidates;
        if (!trim_str(root_dir_override).empty()) {
#ifdef _WIN32
            root_candidates.emplace_back(utf8_to_wide(trim_str(root_dir_override)));
#else
            root_candidates.emplace_back(trim_str(root_dir_override));
#endif
        }
        if (!cfg_snap.napcat_root_dir.empty()) {
#ifdef _WIN32
            root_candidates.emplace_back(utf8_to_wide(cfg_snap.napcat_root_dir));
#else
            root_candidates.emplace_back(cfg_snap.napcat_root_dir);
#endif
        }
        if (!app_dir_hint.empty()) {
            root_candidates.push_back(app_dir_hint / L"vendor" / L"napcat");
        }
        if (!data_dir.empty()) {
            root_candidates.push_back(data_dir.parent_path() / L"vendor" / L"napcat");
        }

        fs::path detected_root;
        std::error_code ec;
        for (const auto& cand : root_candidates) {
            if (!cand.empty() && fs::is_directory(cand, ec)) {
                detected_root = cand.lexically_normal();
                break;
            }
        }

        // 3. Scan QR code PNG (<= 1MB)
        std::string qr_data_url;
        std::string qr_source_path;
        std::string qr_updated_at;
        std::int64_t qr_age_sec = -1;

        std::vector<fs::path> qr_candidates;
        if (!detected_root.empty()) {
            qr_candidates.push_back(detected_root / L"napcat" / L"cache" / L"qrcode.png");
            qr_candidates.push_back(detected_root / L"cache" / L"qrcode.png");
            qr_candidates.push_back(detected_root / L"qrcode.png");
            qr_candidates.push_back(detected_root.parent_path() / L"qq" / L"二维码-请扫.png");
            qr_candidates.push_back(detected_root.parent_path().parent_path() / L"qq" / L"二维码-请扫.png");
        }
        if (!app_dir_hint.empty()) {
            qr_candidates.push_back(app_dir_hint / L"qq" / L"二维码-请扫.png");
        }

        fs::path best_qr;
        fs::file_time_type best_qr_mtime{};
        bool found_qr = false;
        for (const auto& qcand : qr_candidates) {
            ec.clear();
            if (!fs::is_regular_file(qcand, ec)) continue;
            const auto sz = fs::file_size(qcand, ec);
            if (ec || sz < 8U || sz > 1024U * 1024U) continue;
            const auto mt = fs::last_write_time(qcand, ec);
            if (ec) continue;
            if (!found_qr || mt > best_qr_mtime) {
                best_qr = qcand;
                best_qr_mtime = mt;
                found_qr = true;
            }
        }
        if (found_qr) {
            std::ifstream ifs(best_qr, std::ios::binary);
            std::string qr_bytes((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
            if (qr_bytes.size() >= 8U && qr_bytes.size() <= 1024U * 1024U &&
                qr_bytes.substr(0, 8) == std::string("\x89PNG\r\n\x1a\n", 8)) {
                qr_data_url = "data:image/png;base64," + encode_base64(qr_bytes);
#ifdef _WIN32
                qr_source_path = wide_to_utf8(best_qr.lexically_normal().wstring());
                qr_updated_at = format_file_mtime_local(best_qr, qr_age_sec);
#else
                qr_source_path = best_qr.string();
#endif
            }
        }

        // 4. Tail-read napcat-boot.log (last 64KB) & sanitized .napcat-login-state.json
        std::string qr_decode_url;
        std::vector<fs::path> log_candidates;
        std::vector<fs::path> state_candidates;
        if (!detected_root.empty()) {
            log_candidates.push_back(detected_root.parent_path() / L"qq" / L"logs" / L"napcat-boot.log");
            log_candidates.push_back(detected_root.parent_path().parent_path() / L"qq" / L"logs" / L"napcat-boot.log");
            log_candidates.push_back(detected_root / L"logs" / L"napcat-boot.log");
            log_candidates.push_back(detected_root / L"napcat" / L"logs" / L"napcat-boot.log");

            state_candidates.push_back(detected_root / L".napcat-login-state.json");
            state_candidates.push_back(detected_root / L"napcat" / L".napcat-login-state.json");
            state_candidates.push_back(detected_root.parent_path() / L"qq" / L".napcat-login-state.json");
            state_candidates.push_back(detected_root.parent_path().parent_path() / L"qq" / L".napcat-login-state.json");
        }
        if (!app_dir_hint.empty()) {
            log_candidates.push_back(app_dir_hint / L"qq" / L"logs" / L"napcat-boot.log");
            state_candidates.push_back(app_dir_hint / L"qq" / L".napcat-login-state.json");
        }

        for (const auto& lcand : log_candidates) {
            ec.clear();
            if (!fs::is_regular_file(lcand, ec)) continue;
            const std::string tail = read_tail_file(lcand, 64U * 1024U);
            if (!tail.empty()) {
                qr_decode_url = extract_qr_decode_url_from_log(tail);
                if (!qr_decode_url.empty()) break;
            }
        }

        std::optional<bool> state_file_online;
        std::optional<bool> state_file_waiting_qr;
        for (const auto& scand : state_candidates) {
            ec.clear();
            if (!fs::is_regular_file(scand, ec)) continue;
            const std::string raw = read_tail_file(scand, 16U * 1024U);
            if (raw.empty()) continue;
            try {
                const Json sj = Json::parse(raw);
                if (sj.is_object()) {
                    if (const auto* v = sj.find("online"); v && v->is_bool()) state_file_online = v->as_bool();
                    if (const auto* v = sj.find("waitingQr"); v && v->is_bool()) state_file_waiting_qr = v->as_bool();
                    if (!state_file_online.has_value()) {
                        const std::string st = low_ascii(json_str(sj, "state", json_str(sj, "status")));
                        if (st == "online" || st == "logged_in" || st == "connected") state_file_online = true;
                        else if (st == "waiting_qr" || st == "qr") state_file_waiting_qr = true;
                    }
                    break;
                }
            } catch (...) {}
        }

        auto is_port_open = [&](int port) {
            for (const auto& p : ports) {
                if (p.port == port) return p.open;
            }
            return false;
        };
        const bool ws_open = is_port_open(3001) || is_port_open(3002);
        const bool webui_open = is_port_open(6099) || is_port_open(3080) || is_port_open(webui_port);

        std::string login_state = "unknown";
        std::string login_detail;
        if (bridge_connected && !cur_self_id.empty()) {
            login_state = "online";
            login_detail = "QQ 桥接已在线：" + (cur_self_name.empty() ? cur_self_id : (cur_self_name + " (" + cur_self_id + ")"));
        } else if (state_file_online.value_or(false)) {
            login_state = "online";
            login_detail = "协议端登录状态文件显示已在线";
        } else if (state_file_waiting_qr.value_or(false) || (!qr_data_url.empty() && qr_age_sec >= 0 && qr_age_sec <= 300)) {
            login_state = "waiting_qr";
            login_detail = qr_age_sec > 110
                               ? "检测到登录二维码，但已超过 110 秒可能过期，建议刷新协议端重新获取二维码"
                               : "检测到可用登录二维码，请使用手机 QQ 扫码确认登录";
        } else if (ws_open) {
            login_state = "online";
            login_detail = "检测到本机 OneBot WebSocket 端口已监听，可直接点击「启动网关」连接";
        } else if (webui_open) {
            login_state = !qr_data_url.empty() ? "waiting_qr" : "offline";
            login_detail = "检测到协议端 WebUI 端口已开放，可在 WebUI 中确认扫码登录与 OneBot WS 服务状态";
        } else if (!detected_root.empty()) {
            login_state = "offline";
            login_detail = "已发现本地协议端目录，但未检测到常用端口监听，请先启动 NapCat / LLBot";
        } else {
            login_state = "unknown";
            login_detail = "未检测到本机运行的 OneBot 协议端端口，也未定位到默认 NapCat 目录（可手动指定目录）";
        }

        A ports_arr;
        for (const auto& p : ports) {
            ports_arr.push_back(O{
                {"port", p.port},
                {"host", p.host},
                {"open", p.open},
                {"role", p.role},
                {"note", p.note},
            });
        }

        A recent_arr;
        for (const auto& r : recent_imgs_snap) {
            recent_arr.push_back(O{
                {"cid", r.cid},
                {"url", r.url},
                {"ts", r.ts},
                {"from", r.from},
                {"scene", r.scene},
                {"scanNote", r.scan_note},
            });
        }

        std::string detected_root_utf8;
#ifdef _WIN32
        if (!detected_root.empty()) detected_root_utf8 = wide_to_utf8(detected_root.wstring());
#else
        if (!detected_root.empty()) detected_root_utf8 = detected_root.string();
#endif

        return O{
            {"ok", true},
            {"scannedAt", iso_time_now()},
            {"ports", std::move(ports_arr)},
            {"detectedRootDir", detected_root_utf8},
            {"loginState", login_state},
            {"loginDetail", login_detail},
            {"qrImageDataUrl", qr_data_url},
            {"qrDecodeUrl", qr_decode_url},
            {"qrSourcePath", qr_source_path},
            {"qrUpdatedAt", qr_updated_at},
            {"qrAgeSec", static_cast<double>(qr_age_sec)},
            {"recentScannedImages", std::move(recent_arr)},
        };
    }

    bool verify_webhook_token(std::string_view provided_token) const {
        std::lock_guard lk(mu);
        if (config.webhook_token.empty()) return true;
        return trim_str(provided_token) == config.webhook_token;
    }

    QqInboundResult handle_inbound(const QqInboundMessage& msg, std::stop_token stop) {
        QqInboundResult res;
        const std::string scene = (msg.scene == "group") ? "group" : "private";
        const std::string user_id = trim_str(msg.user_id);
        const std::string group_id = (scene == "group") ? trim_str(msg.group_id) : std::string{};
        const std::string peer_key = (scene == "group" && !group_id.empty()) ? ("group:" + group_id) : ("user:" + user_id);
        res.peer_key = peer_key;

        std::string text = trim_str(msg.text);
        const std::string reply_summary = trim_str(msg.reply_summary);
        const std::string voice_text = trim_str(msg.voice_text);
        const bool has_images = !msg.images.empty();
        const bool has_voice = !voice_text.empty();
        const bool has_forward = msg.forward_count > 0;

        // Allow image-only, voice-only, or forward-only inbound messages when text is empty.
        if (user_id.empty() || (text.empty() && !has_images && !has_voice && !has_forward)) {
            res.ignored_reason = "empty";
            return res;
        }

        QqBridgeConfig cfg_snap;
        {
            std::lock_guard lk(mu);
            cfg_snap = config;
        }

        QqMonitorEntry mon;
        mon.req_id = msg.req_id;
        mon.ts = iso_time_now();
        mon.direction = "inbound";
        mon.scene = scene;
        mon.user_id = user_id;
        mon.user_name = msg.user_name.empty() ? user_id : msg.user_name;
        mon.group_id = group_id;
        mon.group_name = msg.group_name;
        mon.message_id = msg.message_id;
        mon.text = text;
        mon.reply_summary = reply_summary;
        mon.voice_text = voice_text;
        mon.forward_count = msg.forward_count;
        mon.is_at = msg.is_at;

        auto attach_unscanned_image_stubs = [&](std::string_view status, std::string_view note) {
            mon.images.clear();
            for (const auto& img : msg.images) {
                QqMonitorImage mi;
                mi.mime_type = img.mime_type;
                mi.size_bytes = img.size_bytes;
                mi.scan_status = std::string(status);
                mi.scan_note = std::string(note);
                mon.images.push_back(std::move(mi));
            }
        };

        // 1. Whitelist enforcement
        if (cfg_snap.whitelist_only && !(msg.simulated && msg.bypass_whitelist)) {
            if (scene == "group") {
                const bool ok_group = std::find(cfg_snap.allowed_groups.begin(), cfg_snap.allowed_groups.end(), group_id) !=
                                      cfg_snap.allowed_groups.end();
                if (!ok_group) {
                    res.ignored_reason = "group_not_in_whitelist";
                    mon.handled_status = "ignored_whitelist";
                    mon.handled_reason = res.ignored_reason;
                    attach_unscanned_image_stubs("skipped", "群聊未在白名单内，跳过识图");
                    push_monitor_entry(std::move(mon));
                    append_log("info", "已拦截非白名单群消息：" + group_id);
                    return res;
                }
            } else {
                const bool ok_user = std::find(cfg_snap.allowed_users.begin(), cfg_snap.allowed_users.end(), user_id) !=
                                     cfg_snap.allowed_users.end();
                if (!ok_user) {
                    res.ignored_reason = "user_not_in_whitelist";
                    mon.handled_status = "ignored_whitelist";
                    mon.handled_reason = res.ignored_reason;
                    attach_unscanned_image_stubs("skipped", "好友未在白名单内，跳过识图");
                    push_monitor_entry(std::move(mon));
                    append_log("info", "已拦截非白名单好友消息：" + user_id);
                    return res;
                }
            }
        }

        // 2. Group @all filter & trigger policy (at_only / prefix / all)
        if (scene == "group") {
            const bool mentions_all =
                msg.is_at_all ||
                text.find("[CQ:at,qq=all]") != std::string::npos ||
                text.find("@全体成员") != std::string::npos;
            if (cfg_snap.ignore_at_all && mentions_all) {
                res.ignored_reason = "ignored_at_all";
                mon.handled_status = "ignored";
                mon.handled_reason = res.ignored_reason;
                attach_unscanned_image_stubs("skipped", "已开启忽略 @全体成员");
                push_monitor_entry(std::move(mon));
                return res;
            }
            if (cfg_snap.group_trigger_mode == "at_only") {
                if (!msg.is_at) {
                    res.ignored_reason = "group_requires_at";
                    mon.handled_status = "ignored";
                    mon.handled_reason = res.ignored_reason;
                    attach_unscanned_image_stubs("skipped", "群聊需 @机器人 才触发回复");
                    push_monitor_entry(std::move(mon));
                    return res;
                }
            } else if (cfg_snap.group_trigger_mode == "prefix") {
                const std::string& pfx = cfg_snap.group_trigger_prefix;
                if (!msg.is_at) {
                    if (!pfx.empty() && text.starts_with(pfx)) {
                        text = trim_str(std::string_view(text).substr(pfx.size()));
                        if (text.empty() && !has_images && !has_voice && !has_forward) {
                            res.ignored_reason = "empty_after_prefix";
                            mon.handled_status = "ignored";
                            mon.handled_reason = res.ignored_reason;
                            push_monitor_entry(std::move(mon));
                            return res;
                        }
                    } else {
                        res.ignored_reason = "group_requires_prefix";
                        mon.handled_status = "ignored";
                        mon.handled_reason = res.ignored_reason;
                        attach_unscanned_image_stubs("skipped", "群聊未命中触发前缀");
                        push_monitor_entry(std::move(mon));
                        return res;
                    }
                }
            }
        }

        // 3. Deduplication & rate-limiting (skip for UI simulator)
        const bool is_slash_cmd = !text.empty() && (text[0] == '/' || text.starts_with("／"));
        if (!msg.simulated) {
            std::lock_guard lk(mu);
            const auto now = now_epoch_ms();
            if (!msg.message_id.empty()) {
                if (recent_msg_id_set.contains(msg.message_id)) {
                    res.ignored_reason = "duplicate";
                    return res;
                }
                recent_msg_id_set.insert(msg.message_id);
                recent_msg_ids.push_back(msg.message_id);
                while (recent_msg_ids.size() > 160) {
                    recent_msg_id_set.erase(recent_msg_ids.front());
                    recent_msg_ids.pop_front();
                }
            } else {
                std::string img_sig;
                for (const auto& im : msg.images) {
                    img_sig += "|";
                    if (!im.file_id.empty()) img_sig += im.file_id;
                    else if (!im.url.empty()) img_sig += im.url;
                    else img_sig += im.base64_data.substr(0, 48);
                }
                const std::string sig = msg.channel + "|" + peer_key + "|" + user_id + "|" + text + "|" +
                                        voice_text + "|" + std::to_string(msg.images.size()) + img_sig;
                while (!recent_signatures.empty() && now - recent_signatures.front().second > 3000) {
                    recent_signatures.pop_front();
                }
                for (const auto& [old_sig, _] : recent_signatures) {
                    if (old_sig == sig) {
                        res.ignored_reason = "duplicate";
                        return res;
                    }
                }
                recent_signatures.emplace_back(sig, now);
            }

            if (!is_slash_cmd && cfg_snap.min_reply_interval_ms > 0) {
                if (auto it = last_peer_reply_ms.find(peer_key); it != last_peer_reply_ms.end()) {
                    if (now - it->second < cfg_snap.min_reply_interval_ms) {
                        res.ignored_reason = "rate_limited";
                        mon.handled_status = "ignored";
                        mon.handled_reason = res.ignored_reason;
                        push_monitor_entry_locked(std::move(mon));
                        return res;
                    }
                }
                last_peer_reply_ms[peer_key] = now;
            }
        }

        const auto bots = list_available_bots();
        const auto current_bot = resolve_bot_for_peer(cfg_snap, peer_key, bots);
        if (current_bot) {
            res.bot_id = current_bot->id;
            res.bot_name = current_bot->name;
            mon.bot_id = current_bot->id;
            mon.bot_name = current_bot->name;
        }

        // 4. Built-in slash commands
        if (is_slash_cmd) {
            std::string cmd_body = text.starts_with("／") ? text.substr(3) : text.substr(1);
            cmd_body = trim_str(cmd_body);
            std::string verb = cmd_body;
            std::string arg;
            const auto sp = cmd_body.find_first_of(" \t");
            if (sp != std::string::npos) {
                verb = cmd_body.substr(0, sp);
                arg = trim_str(std::string_view(cmd_body).substr(sp + 1));
            }
            const std::string verb_low = low_ascii(verb);

            auto make_cmd_reply = [&](std::string reply) -> QqInboundResult {
                res.handled = true;
                res.is_command = true;
                res.reply_text = std::move(reply);
                res.chunks = split_qq_reply_chunks(res.reply_text, static_cast<std::size_t>(cfg_snap.max_chunk_chars));
                mon.handled_status = "command";
                mon.bot_id = res.bot_id;
                mon.bot_name = res.bot_name;
                mon.reply_preview = utf8_truncate(res.reply_text, 140);
                if (msg.simulated || msg.channel == "webhook") mon.delivery_ok = true;
                std::lock_guard lk(mu);
                ++inbound_count;
                ++outbound_count;
                last_activity_at = iso_time_now();
                push_monitor_entry_locked(std::move(mon));
                return res;
            };

            if (verb == "帮助" || verb_low == "help") {
                std::ostringstream oss;
                oss << "DimensionAgent QQ / TIM 通道指令：\n"
                    << "• /角色 — 查看全部可切换的 Chat 角色\n"
                    << "• /切换 <角色名> — 切换当前" << (scene == "group" ? "群" : "会话") << "对话角色（如 /切换 Claude）\n"
                    << "• /默认 — 恢复默认角色\n"
                    << "• /状态 — 查看当前绑定角色与同步设置\n"
                    << "当前对话角色：" << (current_bot ? current_bot->name : "未找到可用角色");
                return make_cmd_reply(oss.str());
            }

            if (verb == "角色" || verb_low == "bots" || verb_low == "list" || verb_low == "roles") {
                if (bots.empty()) {
                    return make_cmd_reply("当前 Chat 列表里暂无可用角色，请先在桌面端开启至少一位 Chat 角色。");
                }
                std::ostringstream oss;
                oss << "当前可切换的 Chat 角色（发送「/切换 角色名」即可切换）：\n";
                for (const auto& b : bots) {
                    const bool is_cur = current_bot && current_bot->id == b.id;
                    oss << (is_cur ? "★ " : "• ") << b.name << " (" << b.id << ")" << (is_cur ? " [当前]" : "") << "\n";
                }
                return make_cmd_reply(trim_str(oss.str()));
            }

            if (verb == "切换" || verb_low == "bot" || verb_low == "switch" || verb_low == "use") {
                if (arg.empty()) {
                    return make_cmd_reply("请指定角色名称，例如：/切换 Claude 或 /切换 蓝鲸娘。发送 /角色 可查看全部角色。");
                }
                const auto matched = match_bot_by_query(bots, arg);
                if (!matched) {
                    std::ostringstream oss;
                    oss << "未找到名为「" << arg << "」的 Chat 角色。可选角色：";
                    for (std::size_t i = 0; i < bots.size(); ++i) {
                        if (i > 0) oss << "、";
                        oss << bots[i].name;
                    }
                    return make_cmd_reply(oss.str());
                }
                {
                    std::lock_guard lk(mu);
                    config.peer_bindings[peer_key] = matched->id;
                    try { save_config_locked(); } catch (...) {}
                    append_log_locked("info", "会话 " + peer_key + " 已切换角色为 " + matched->name + " (" + matched->id + ")");
                }
                res.bot_id = matched->id;
                res.bot_name = matched->name;
                return make_cmd_reply("已将当前" + std::string(scene == "group" ? "群聊" : "私聊") +
                                      "角色切换为「" + matched->name + "」，接下来的消息都会由她来回复" +
                                      (cfg_snap.sync_to_chat ? "，并实时同步进桌面端 Chat。" : "。"));
            }

            if (verb == "默认" || verb_low == "reset" || verb_low == "default") {
                {
                    std::lock_guard lk(mu);
                    config.peer_bindings.erase(peer_key);
                    try { save_config_locked(); } catch (...) {}
                    cfg_snap = config;
                }
                const auto fallback = resolve_bot_for_peer(cfg_snap, peer_key, bots);
                if (fallback) {
                    res.bot_id = fallback->id;
                    res.bot_name = fallback->name;
                }
                return make_cmd_reply("已恢复默认对话角色：" + (fallback ? fallback->name : cfg_snap.default_bot_id));
            }

            if (verb == "状态" || verb_low == "status") {
                std::ostringstream oss;
                oss << "当前对话角色：" << (current_bot ? current_bot->name : "无")
                    << "\n会话标识：" << peer_key
                    << "\n双向同步桌面 Chat：" << (cfg_snap.sync_to_chat ? "已开启" : "已关闭")
                    << "\n协议模式：" << cfg_snap.mode
                    << "\n运行引擎：" << (sandbox_engine.empty() ? "none" : sandbox_engine);
                return make_cmd_reply(oss.str());
            }
        }

        // 5. Inbound image scanning (WIC -> canonical PNG -> data/chat-images/qqimg-*.png)
        std::vector<std::string> scanned_cids;
        const std::string from_label =
            (scene == "group")
                ? ((msg.group_name.empty() ? ("群 " + group_id) : msg.group_name) + " · " + mon.user_name)
                : mon.user_name;
        if (has_images) {
            const std::size_t max_scan = static_cast<std::size_t>(std::clamp(cfg_snap.max_images_per_message, 1, 2));
            for (std::size_t idx = 0; idx < msg.images.size(); ++idx) {
                const auto& img = msg.images[idx];
                if (!cfg_snap.enable_image_scan) {
                    QqMonitorImage mi;
                    mi.mime_type = img.mime_type;
                    mi.size_bytes = img.size_bytes;
                    mi.scan_status = "disabled";
                    mi.scan_note = "图片扫描已关闭";
                    mon.images.push_back(std::move(mi));
                } else if (scanned_cids.size() >= max_scan) {
                    QqMonitorImage mi;
                    mi.mime_type = img.mime_type;
                    mi.size_bytes = img.size_bytes;
                    mi.scan_status = "skipped";
                    mi.scan_note = "超过单条消息识图数量上限 (" + std::to_string(max_scan) + ")";
                    mon.images.push_back(std::move(mi));
                } else {
                    QqMonitorImage mi = process_inbound_image(img, from_label, scene);
                    if (mi.scan_status == "scanned" && !mi.cid.empty()) {
                        scanned_cids.push_back(mi.cid);
                    }
                    mon.images.push_back(std::move(mi));
                }
            }
            res.scanned_images = mon.images;
        }

        // 6. Normal Chat turn
        if (!current_bot) {
            res.ignored_reason = "no_bot_available";
            mon.handled_status = "error";
            mon.handled_reason = res.ignored_reason;
            push_monitor_entry(std::move(mon));
            append_log("error", "无法响应 QQ 消息：未找到任何可用的 Chat 角色");
            return res;
        }
        if (!callbacks.respond_chat) {
            res.ignored_reason = "no_chat_callback";
            mon.handled_status = "error";
            mon.handled_reason = res.ignored_reason;
            push_monitor_entry(std::move(mon));
            return res;
        }

        // Compose rich multimodal message text for Chat (including [chat-image:<cid>])
        std::ostringstream composed_oss;
        if (cfg_snap.enable_reply_context && !reply_summary.empty()) {
            composed_oss << "[引用回复：" << reply_summary << "]\n";
        }
        if (!text.empty()) {
            composed_oss << text;
        }
        if (cfg_snap.enable_voice_transcript && has_voice) {
            if (composed_oss.tellp() > 0) composed_oss << "\n";
            composed_oss << "[语音转写：" << voice_text << "]";
        }
        if (cfg_snap.enable_forward_expand && has_forward && text.find("合并转发") == std::string::npos) {
            if (composed_oss.tellp() > 0) composed_oss << "\n";
            composed_oss << "[附带 " << msg.forward_count << " 条合并转发记录]";
        }
        if (!scanned_cids.empty()) {
            if (composed_oss.tellp() == 0) {
                composed_oss << "（发来 " << scanned_cids.size() << " 张图片，请查看并回应）";
            }
            for (const auto& cid : scanned_cids) {
                composed_oss << "\n[chat-image:" << cid << "]";
            }
        } else if (composed_oss.tellp() == 0 && has_images) {
            composed_oss << "（发来 " << msg.images.size() << " 张图片，当前未能解析图片像素）";
        }
        const std::string composed_text = trim_str(composed_oss.str());

        const std::string log_preview = !text.empty()
                                            ? utf8_truncate(text, 36)
                                            : (!voice_text.empty()
                                                   ? ("[语音] " + utf8_truncate(voice_text, 28))
                                                   : ("[图片×" + std::to_string(msg.images.size()) + "]"));

        {
            std::lock_guard lk(mu);
            ++inbound_count;
            last_activity_at = iso_time_now();
            append_log_locked("info",
                              std::string(msg.simulated ? "[模拟] " : "") +
                                  (scene == "group" ? ("群 " + group_id + " · ") : "私聊 ") +
                                  mon.user_name + " → " + current_bot->name + "：" + log_preview);
        }

        const std::string sender_label =
            (scene == "group")
                ? ("QQ群 " + (msg.group_name.empty() ? group_id : (msg.group_name + "(" + group_id + ")")) + " · " + mon.user_name)
                : ("QQ · " + mon.user_name);
        const std::string request_id = !msg.req_id.empty()
                                           ? ("qq:" + msg.req_id)
                                           : ("qq:" + peer_key + ":" + std::to_string(now_epoch_ms()));

        std::string raw_reply;
        try {
            raw_reply = callbacks.respond_chat(current_bot->id, sender_label, composed_text, request_id,
                                               cfg_snap.sync_to_chat, stop);
        } catch (const std::exception& e) {
            append_log("error", "Chat 生成回复失败 (" + current_bot->name + ")：" + e.what());
            res.handled = true;
            res.reply_text = std::string("（回复生成遇到一点问题：") + e.what() + "）";
            res.chunks = {res.reply_text};
            mon.handled_status = "error";
            mon.handled_reason = e.what();
            mon.reply_preview = utf8_truncate(res.reply_text, 140);
            push_monitor_entry(std::move(mon));
            return res;
        }

        const std::string sanitized = sanitize_qq_reply_text(raw_reply);
        if (sanitized.empty()) {
            res.ignored_reason = "empty_reply";
            mon.handled_status = "ignored";
            mon.handled_reason = res.ignored_reason;
            push_monitor_entry(std::move(mon));
            return res;
        }

        res.handled = true;
        res.reply_text = sanitized;
        res.chunks = split_qq_reply_chunks(sanitized, static_cast<std::size_t>(cfg_snap.max_chunk_chars));

        mon.handled_status = "replied";
        mon.reply_preview = utf8_truncate(sanitized, 140);
        if (msg.simulated || msg.channel == "webhook") mon.delivery_ok = true;
        {
            std::lock_guard lk(mu);
            ++outbound_count;
            last_activity_at = iso_time_now();
            push_monitor_entry_locked(std::move(mon));
        }
        return res;
    }
};

// =========================================================================
// QqBridgeService Public Forwarding
// =========================================================================
QqBridgeService::QqBridgeService(std::filesystem::path data_dir,
                                 std::filesystem::path wsl_executable,
                                 std::string sandbox_distribution,
                                 std::filesystem::path relay_script_path,
                                 QqBridgeCallbacks callbacks,
                                 std::filesystem::path node_executable)
    : impl_(std::make_unique<Impl>(std::move(data_dir),
                                   std::move(wsl_executable),
                                   std::move(sandbox_distribution),
                                   std::move(relay_script_path),
                                   std::move(callbacks),
                                   std::move(node_executable))) {}

QqBridgeService::~QqBridgeService() = default;

void QqBridgeService::maybe_auto_start() { impl_->maybe_auto_start(); }
void QqBridgeService::shutdown() { impl_->shutdown(); }
Json QqBridgeService::status_json() const { return impl_->status_json(); }
Json QqBridgeService::update_config(const Json& patch) { return impl_->update_config(patch); }
Json QqBridgeService::unbind_peer(const std::string& peer_key) { return impl_->unbind_peer(peer_key); }
Json QqBridgeService::start_gateway() { return impl_->start_gateway(); }
Json QqBridgeService::stop_gateway() { return impl_->stop_gateway(); }
Json QqBridgeService::restart_gateway() { return impl_->restart_gateway(); }

Json QqBridgeService::list_monitor_messages(std::size_t limit, std::string_view scene) const {
    return impl_->list_monitor_messages(limit, scene);
}

Json QqBridgeService::clear_monitor_messages() {
    return impl_->clear_monitor_messages();
}

Json QqBridgeService::quick_add_whitelist(std::string_view scene, std::string_view id) {
    return impl_->quick_add_whitelist(scene, id);
}

Json QqBridgeService::scan_napcat_environment(const std::string& root_dir_override,
                                              int webui_port_override,
                                              const std::filesystem::path& app_dir_hint) const {
    return impl_->scan_napcat_environment(root_dir_override, webui_port_override, app_dir_hint);
}

QqInboundResult QqBridgeService::handle_inbound(const QqInboundMessage& msg, std::stop_token stop) {
    return impl_->handle_inbound(msg, stop);
}

bool QqBridgeService::verify_webhook_token(std::string_view provided_token) const {
    return impl_->verify_webhook_token(provided_token);
}

} // namespace dimension
