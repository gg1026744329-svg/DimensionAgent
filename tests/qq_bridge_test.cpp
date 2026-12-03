#include "dimension/qq_bridge.hpp"

#include <cassert>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace fs = std::filesystem;

namespace {

void require(bool cond, const char* msg) {
    if (!cond) {
        std::cerr << "[FAIL] " << msg << "\n";
        std::exit(1);
    }
}

// Valid 1x1 red RGBA PNG encoded in base64 (69 bytes decoded)
constexpr const char* kTinyValidPngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

std::string decode_b64_for_fixture(std::string_view input) {
    static const int kDec[256] = {
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,62,-1,-1,-1,63,52,53,54,55,56,57,58,59,60,61,-1,-1,-1,-1,-1,-1,
        -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,-1,-1,-1,-1,-1,
        -1,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1
    };
    std::string out;
    int val = 0, valb = -8;
    for (unsigned char c : input) {
        if (c == '=') break;
        const int d = kDec[c];
        if (d < 0) continue;
        val = (val << 6) + d;
        valb += 6;
        if (valb >= 0) {
            out.push_back(static_cast<char>((val >> valb) & 0xFF));
            valb -= 8;
        }
    }
    return out;
}

void test_sanitize_and_chunking() {
    const std::string raw =
        "[happy] 你好呀！\r\n[sticker:wave]\n[chat-image:qqimg-0123456789abcdef]\n[思考]\n\n\n"
        "[INFO] 服务就绪 arr[0]=ok [ERROR] 超时重试\n"
        "看看[这个链接](https://example.com)和[图片]吧 [gentle]";
    const std::string clean = dimension::sanitize_qq_reply_text(raw);
    require(clean.find("[happy]") == std::string::npos, "mood tag [happy] should be stripped");
    require(clean.find("[gentle]") == std::string::npos, "mood tag [gentle] should be stripped");
    require(clean.find("[sticker:wave]") == std::string::npos, "sticker tag should be stripped");
    require(clean.find("[chat-image:") == std::string::npos, "internal [chat-image:...] tag should be stripped");
    require(clean.find("[思考]") == std::string::npos, "internal [思考] tag should be stripped");
    require(clean.find("[INFO]") != std::string::npos, "technical tag [INFO] must be preserved");
    require(clean.find("[ERROR]") != std::string::npos, "technical tag [ERROR] must be preserved");
    require(clean.find("[0]") != std::string::npos, "array index [0] must be preserved");
    require(clean.find("[这个链接](https://example.com)") != std::string::npos, "markdown link must be preserved");
    require(clean.find("[图片]") != std::string::npos, "chinese bracket text [图片] must be preserved");
    require(clean.find("\n\n\n") == std::string::npos, "excessive newlines should collapse");

    // UTF-8 Chinese smart chunking without corrupting multibyte characters
    std::string long_zh;
    for (int i = 0; i < 40; ++i) {
        long_zh += "这是第" + std::to_string(i + 1) + "句中文测试文本，用来验证长回复按句号安全切分。";
    }
    const auto chunks = dimension::split_qq_reply_chunks(long_zh, 180);
    require(chunks.size() >= 3, "long chinese text should split into multiple chunks");
    for (const auto& c : chunks) {
        require(!c.empty(), "chunk must not be empty");
        std::size_t pos = 0;
        while (pos < c.size()) {
            const unsigned char ch = static_cast<unsigned char>(c[pos]);
            std::size_t len = 1;
            if ((ch & 0x80) == 0) len = 1;
            else if ((ch & 0xE0) == 0xC0) len = 2;
            else if ((ch & 0xF0) == 0xE0) len = 3;
            else if ((ch & 0xF8) == 0xF0) len = 4;
            else require(false, "invalid utf8 leading byte in chunk");
            require(pos + len <= c.size(), "truncated utf8 codepoint in chunk");
            for (std::size_t k = 1; k < len; ++k) {
                require((static_cast<unsigned char>(c[pos + k]) & 0xC0) == 0x80, "invalid utf8 continuation byte");
            }
            pos += len;
        }
    }
}

void test_new_config_serialization_and_backcompat() {
    // 1. Legacy JSON lacking all 14 new fields must load cleanly with contract defaults
    const auto legacy_cfg = dimension::QqBridgeConfig::from_json(dimension::Json::Object{
        {"enabled", true},
        {"mode", "onebot_ws"},
        {"onebotWsUrl", "ws://127.0.0.1:3001"},
    });
    require(legacy_cfg.runtime_mode == "auto", "default runtimeMode must be auto");
    require(legacy_cfg.onebot_vendor == "auto", "default onebotVendor must be auto");
    require(legacy_cfg.onebot_auth_style == "both", "default onebotAuthStyle must be both");
    require(legacy_cfg.heartbeat_interval_ms == 15000, "default heartbeatIntervalMs must be 15000");
    require(legacy_cfg.heartbeat_timeout_ms == 20000, "default heartbeatTimeoutMs must be 20000");
    require(legacy_cfg.ignore_at_all, "default ignoreAtAll must be true");
    require(legacy_cfg.enable_image_scan, "default enableImageScan must be true");
    require(legacy_cfg.max_images_per_message == 2, "default maxImagesPerMessage must be 2");
    require(legacy_cfg.enable_voice_transcript, "default enableVoiceTranscript must be true");
    require(legacy_cfg.enable_reply_context, "default enableReplyContext must be true");
    require(legacy_cfg.enable_forward_expand, "default enableForwardExpand must be true");
    require(legacy_cfg.reply_with_quote, "default replyWithQuote must be true");
    require(legacy_cfg.napcat_root_dir.empty(), "default napcatRootDir must be empty");
    require(legacy_cfg.napcat_webui_port == 6099, "default napcatWebuiPort must be 6099");

    // 2. Round-trip with custom values + range clamping
    const auto custom_cfg = dimension::QqBridgeConfig::from_json(dimension::Json::Object{
        {"runtimeMode", "windows_native"},
        {"onebotVendor", "llbot"},
        {"onebotAuthStyle", "header"},
        {"heartbeatIntervalMs", 2000}, // clamped to 5000
        {"heartbeatTimeoutMs", 999999}, // clamped to 180000
        {"ignoreAtAll", false},
        {"enableImageScan", false},
        {"maxImagesPerMessage", 9}, // clamped to 2
        {"enableVoiceTranscript", false},
        {"enableReplyContext", false},
        {"enableForwardExpand", false},
        {"replyWithQuote", false},
        {"napcatRootDir", "  D:\\napcat  "},
        {"napcatWebuiPort", 7099},
    });
    const auto j = custom_cfg.to_json(true);
    require(j.at("runtimeMode").as_string() == "windows_native", "runtimeMode roundtrip");
    require(j.at("onebotVendor").as_string() == "llbot", "onebotVendor roundtrip");
    require(j.at("onebotAuthStyle").as_string() == "header", "onebotAuthStyle roundtrip");
    require(static_cast<int>(j.at("heartbeatIntervalMs").as_number()) == 5000, "heartbeatIntervalMs lower clamp");
    require(static_cast<int>(j.at("heartbeatTimeoutMs").as_number()) == 180000, "heartbeatTimeoutMs upper clamp");
    require(!j.at("ignoreAtAll").as_bool(), "ignoreAtAll false");
    require(!j.at("enableImageScan").as_bool(), "enableImageScan false");
    require(static_cast<int>(j.at("maxImagesPerMessage").as_number()) == 2, "maxImagesPerMessage upper clamp");
    require(j.at("napcatRootDir").as_string() == "D:\\napcat", "napcatRootDir trimmed");
    require(static_cast<int>(j.at("napcatWebuiPort").as_number()) == 7099, "napcatWebuiPort roundtrip");

    // 3. heartbeatIntervalMs == 0 means disabled
    const auto disabled_hb = dimension::QqBridgeConfig::from_json(dimension::Json::Object{
        {"heartbeatIntervalMs", 0},
    });
    require(disabled_hb.heartbeat_interval_ms == 0, "heartbeatIntervalMs=0 should stay 0 (disabled)");
}

void test_service_governance_and_commands(const fs::path& root) {
    fs::remove_all(root);
    fs::create_directories(root);

    std::vector<std::string> calls;
    dimension::QqBridgeCallbacks cbs;
    cbs.list_bots = []() {
        return std::vector<dimension::QqBridgeBotInfo>{
            {"ai-claude", "Claude", "cld 克劳德 大小姐"},
            {"ai-deepseek", "DeepSeek", "ds 蓝鲸 蓝鲸娘"},
            {"ai-gemini", "Gemini", "gmn 猫娘 小猫娘"},
        };
    };
    cbs.respond_chat = [&](const std::string& bot_id,
                           const std::string& sender,
                           const std::string& text,
                           const std::string& req_id,
                           bool sync_to_chat,
                           std::stop_token) -> std::string {
        calls.push_back(bot_id + "|" + sender + "|" + text + "|" + (sync_to_chat ? "sync" : "nosync") + "|" + req_id);
        return "[happy] 收到啦：" + bot_id + " 回复「" + text + "」";
    };

    {
        dimension::QqBridgeService svc(root, {}, "", {}, cbs);

        // 1. Update config with secrets, verify redaction & preservation on empty secret patch
        auto st = svc.update_config(dimension::Json::Object{
            {"enabled", true},
            {"mode", "onebot_reverse_ws"},
            {"runtimeMode", "windows_native"},
            {"onebotVendor", "napcat"},
            {"onebotAccessToken", "secret-ob-123"},
            {"qqAppId", "102030"},
            {"qqAppSecret", "secret-qq-456"},
            {"webhookToken", "hook-tok-789"},
            {"whitelistOnly", true},
            {"allowedUsers", dimension::Json::Array{"10001"}},
            {"allowedGroups", dimension::Json::Array{"20002"}},
            {"groupTriggerMode", "at_only"},
            {"defaultBotId", "ai-claude"},
            {"syncToChat", true},
        });
        const auto& cfg_json = st.at("config");
        require(cfg_json.at("onebotAccessToken").as_string().empty(), "onebotAccessToken must be redacted in status");
        require(cfg_json.at("hasOnebotAccessToken").as_bool(), "hasOnebotAccessToken must be true");
        require(cfg_json.at("qqAppSecret").as_string().empty(), "qqAppSecret must be redacted in status");
        require(cfg_json.at("hasQqAppSecret").as_bool(), "hasQqAppSecret must be true");
        require(st.find("runtimeMode") != nullptr && st.find("monitorCount") != nullptr &&
                    st.find("scannedImageCount") != nullptr && st.find("receiptOkCount") != nullptr,
                "status_json must expose extended telemetry fields");
        require(svc.verify_webhook_token("hook-tok-789"), "webhook token should match");
        require(!svc.verify_webhook_token("wrong"), "wrong webhook token should be rejected");

        // Patching unrelated field with empty secret string should keep existing secrets intact
        (void)svc.update_config(dimension::Json::Object{
            {"maxChunkChars", 500},
            {"webhookToken", ""},
        });
        require(svc.verify_webhook_token("hook-tok-789"), "empty secret patch must preserve existing token");

        // 2. Whitelist blocks non-allowed private user & records ignored_whitelist in monitor
        dimension::QqInboundMessage m_block;
        m_block.scene = "private";
        m_block.user_id = "99999";
        m_block.text = "你好";
        auto r_block = svc.handle_inbound(m_block);
        require(!r_block.handled && r_block.ignored_reason == "user_not_in_whitelist",
                "non-whitelisted user must be blocked");

        const auto mon_blocked = svc.list_monitor_messages(10, "ignored");
        require(mon_blocked.at("items").as_array().size() == 1, "blocked message must appear in monitor");
        require(mon_blocked.at("items").as_array()[0].at("handledStatus").as_string() == "ignored_whitelist",
                "whitelist-blocked entry must have handledStatus=ignored_whitelist");

        // Quick-add whitelist makes user 99999 pass immediately
        auto st_after_qa = svc.quick_add_whitelist("private", "99999");
        bool found_99999 = false;
        for (const auto& u : st_after_qa.at("config").at("allowedUsers").as_array()) {
            if (u.as_string() == "99999") found_99999 = true;
        }
        require(found_99999, "quick_add_whitelist must add user to allowedUsers");
        m_block.message_id = "msg-99999-after-qa";
        auto r_after_qa = svc.handle_inbound(m_block);
        require(r_after_qa.handled, "user must be allowed immediately after quick_add_whitelist");

        // 3. Allowed private user gets Chat reply with default bot & mood tag stripped
        dimension::QqInboundMessage m_ok;
        m_ok.scene = "private";
        m_ok.user_id = "10001";
        m_ok.user_name = "阿谷";
        m_ok.message_id = "msg-1";
        m_ok.text = "你好蓝鲸娘，这是一条超过六十个UTF8字节的长中文测试消息用来确认日志截断不会切坏汉字编码！";
        auto r_ok = svc.handle_inbound(m_ok);
        require(r_ok.handled && !r_ok.is_command, "allowed private message must be handled");
        const auto dumped_status = svc.status_json().dump();
        const auto reparsed_status = dimension::Json::parse(dumped_status);
        require(reparsed_status.at("ok").as_bool(), "status_json must remain valid UTF-8 after long Chinese inbound log");
        require(r_ok.bot_id == "ai-claude", "default bot should be ai-claude");
        require(r_ok.reply_text.find("[happy]") == std::string::npos, "reply should be sanitized");
        require(r_ok.reply_text.find("ai-claude") != std::string::npos, "reply should come from callback");
        require(calls.back().find("|sync|") != std::string::npos, "sync_to_chat should propagate");

        // 4. Duplicate message_id must be ignored
        auto r_dup = svc.handle_inbound(m_ok);
        require(!r_dup.handled && r_dup.ignored_reason == "duplicate", "duplicate message_id must be deduplicated");

        // 5. Slash commands: /角色 and /切换 by Chinese alias
        dimension::QqInboundMessage m_roles;
        m_roles.scene = "private";
        m_roles.user_id = "10001";
        m_roles.text = "/角色";
        auto r_roles = svc.handle_inbound(m_roles);
        require(r_roles.handled && r_roles.is_command, "/角色 should be handled as command");
        require(r_roles.reply_text.find("DeepSeek") != std::string::npos, "/角色 should list bots");

        dimension::QqInboundMessage m_sw;
        m_sw.scene = "private";
        m_sw.user_id = "10001";
        m_sw.text = "/切换 蓝鲸娘";
        auto r_sw = svc.handle_inbound(m_sw);
        require(r_sw.handled && r_sw.is_command && r_sw.bot_id == "ai-deepseek",
                "/切换 蓝鲸娘 should switch to ai-deepseek");

        // 6. Group chat @all filtering, at_only enforcement & independent peer binding
        dimension::QqInboundMessage m_at_all;
        m_at_all.scene = "group";
        m_at_all.group_id = "20002";
        m_at_all.user_id = "88888";
        m_at_all.text = "@全体成员 晚上八点开会";
        m_at_all.is_at = true;
        m_at_all.is_at_all = true;
        auto r_at_all = svc.handle_inbound(m_at_all);
        require(!r_at_all.handled && r_at_all.ignored_reason == "ignored_at_all",
                "group @all message must be ignored when ignoreAtAll=true");

        dimension::QqInboundMessage m_grp_no_at;
        m_grp_no_at.scene = "group";
        m_grp_no_at.group_id = "20002";
        m_grp_no_at.user_id = "88888";
        m_grp_no_at.text = "大家好";
        m_grp_no_at.is_at = false;
        auto r_grp_no_at = svc.handle_inbound(m_grp_no_at);
        require(!r_grp_no_at.handled && r_grp_no_at.ignored_reason == "group_requires_at",
                "group chat at_only must ignore non-@ messages");

        m_grp_no_at.is_at = true;
        m_grp_no_at.message_id = "grp-msg-1";
        auto r_grp_at = svc.handle_inbound(m_grp_no_at);
        require(r_grp_at.handled && r_grp_at.bot_id == "ai-claude",
                "group should keep its own default bot independent of private user binding");

        // 7. Prefix trigger mode strips prefix cleanly
        (void)svc.update_config(dimension::Json::Object{
            {"groupTriggerMode", "prefix"},
            {"groupTriggerPrefix", "#"},
            {"minReplyIntervalMs", 0},
        });
        dimension::QqInboundMessage m_grp_pfx;
        m_grp_pfx.scene = "group";
        m_grp_pfx.group_id = "20002";
        m_grp_pfx.user_id = "88888";
        m_grp_pfx.message_id = "grp-msg-2";
        m_grp_pfx.text = "#帮我查个资料";
        m_grp_pfx.is_at = false;
        auto r_grp_pfx = svc.handle_inbound(m_grp_pfx);
        require(r_grp_pfx.handled, "group prefix trigger should fire");
        require(r_grp_pfx.reply_text.find("帮我查个资料") != std::string::npos, "prefix should be stripped");

        // 8. Image-only inbound (empty text) -> WIC transcode -> PNG saved + [chat-image:<cid>] injected
        dimension::QqInboundMessage m_img_only;
        m_img_only.scene = "private";
        m_img_only.user_id = "10001";
        m_img_only.user_name = "阿谷";
        m_img_only.message_id = "img-only-1";
        m_img_only.text = "";
        dimension::QqInboundImage img;
        img.file_id = "f-1";
        img.mime_type = "image/png";
        img.base64_data = kTinyValidPngBase64;
        m_img_only.images.push_back(img);
        auto r_img = svc.handle_inbound(m_img_only);
        require(r_img.handled, "image-only message with empty text must be handled");
        require(r_img.scanned_images.size() == 1, "one image should be scanned");
        require(r_img.scanned_images[0].scan_status == "scanned", "image scanStatus must be scanned");
        const std::string cid = r_img.scanned_images[0].cid;
        require(cid.starts_with("qqimg-"), "scanned cid must start with qqimg-");
        require(r_img.scanned_images[0].url == "/api/dimension/chat/images/" + cid,
                "scanned image url must match /api/dimension/chat/images/<cid>");
        require(fs::is_regular_file(root / "chat-images" / (cid + ".png")),
                "canonical PNG file must be persisted under data/chat-images/");
        require(calls.back().find("[chat-image:" + cid + "]") != std::string::npos,
                "inbound prompt passed to respond_chat must include [chat-image:<cid>]");

        // Second identical image hits deduplication cache without increasing scanned_image_count
        const auto count_before_dup_img = static_cast<std::uint64_t>(svc.status_json().at("scannedImageCount").as_number());
        m_img_only.message_id = "img-only-2";
        auto r_img_cache = svc.handle_inbound(m_img_only);
        require(r_img_cache.handled && r_img_cache.scanned_images[0].cid == cid, "identical image must reuse same cid");
        const auto count_after_dup_img = static_cast<std::uint64_t>(svc.status_json().at("scannedImageCount").as_number());
        require(count_after_dup_img == count_before_dup_img, "cached image must not double-count scannedImageCount");

        // 9. Voice-only inbound (empty text, non-empty voice_text) must be handled
        dimension::QqInboundMessage m_voice;
        m_voice.scene = "private";
        m_voice.user_id = "10001";
        m_voice.message_id = "voice-only-1";
        m_voice.text = "";
        m_voice.voice_text = "明天帮我提醒一下开会";
        auto r_voice = svc.handle_inbound(m_voice);
        require(r_voice.handled, "voice-only message must be handled");
        require(calls.back().find("语音转写：明天帮我提醒一下开会") != std::string::npos,
                "voice transcript must be injected into prompt");

        // 10. Monitor ring buffer cap (120) & clear
        for (int i = 0; i < 130; ++i) {
            dimension::QqInboundMessage m_ring;
            m_ring.scene = "private";
            m_ring.user_id = "10001";
            m_ring.message_id = "ring-" + std::to_string(i);
            m_ring.text = "环形缓冲测试消息 #" + std::to_string(i);
            (void)svc.handle_inbound(m_ring);
        }
        const auto all_mon = svc.list_monitor_messages(200, "all");
        require(all_mon.at("items").as_array().size() == 120, "monitor ring buffer must cap at 120 entries");
        require(all_mon.at("items").as_array()[0].at("text").as_string().find("#129") != std::string::npos,
                "newest monitor entry should appear first");
        (void)svc.clear_monitor_messages();
        require(svc.list_monitor_messages(50, "all").at("items").as_array().empty(),
                "clear_monitor_messages must empty monitor buffer");

        // 11. NapCat environment scan (QR png + ANSI boot log decode URL + login state + recent scanned images)
        const fs::path fake_napcat = root / "vendor" / "napcat";
        fs::create_directories(fake_napcat / "napcat" / "cache");
        fs::create_directories(root / "qq" / "logs");
        {
            std::ofstream qf(fake_napcat / "napcat" / "cache" / "qrcode.png", std::ios::binary);
            const std::string png_raw = decode_b64_for_fixture(kTinyValidPngBase64);
            qf.write(png_raw.data(), static_cast<std::streamsize>(png_raw.size()));
        }
        {
            std::ofstream lf(root / "qq" / "logs" / "napcat-boot.log", std::ios::binary);
            lf << "\x1b[32m[NapCat] 请扫描下面的二维码\x1b[0m\n"
               << "\x1b[36m[NapCat] 二维码解码URL: https://xui.ptlogin2.qq.com/ssl/ptqrshow?t=test123\x1b[0m\n";
        }
        {
            std::ofstream sf(root / "qq" / ".napcat-login-state.json", std::ios::binary);
            sf << R"({"online": false, "waitingQr": true, "secretCookie": "must-not-leak"})";
        }
        const auto scan = svc.scan_napcat_environment(fake_napcat.string(), 6099, root);
        require(scan.at("ok").as_bool(), "napcat scan ok");
        require(scan.at("ports").as_array().size() >= 6, "napcat scan must probe default 6 ports");
        require(scan.at("loginState").as_string() == "waiting_qr", "napcat scan should detect waiting_qr");
        require(scan.at("qrImageDataUrl").as_string().starts_with("data:image/png;base64,"),
                "napcat scan should return PNG data URL");
        require(scan.at("qrDecodeUrl").as_string() == "https://xui.ptlogin2.qq.com/ssl/ptqrshow?t=test123",
                "napcat scan should extract ANSI-stripped QR decode URL");
        require(!scan.at("recentScannedImages").as_array().empty(),
                "napcat scan should return recentScannedImages gallery");
        require(scan.dump().find("must-not-leak") == std::string::npos,
                "napcat scan must never leak unrelated secret fields from state file");
    }

    // 12. Re-instantiate service from disk and confirm peer binding + new config + gallery persisted
    {
        dimension::QqBridgeService reloaded(root, {}, "", {}, cbs);
        const auto st_reloaded = reloaded.status_json();
        require(st_reloaded.at("config").at("runtimeMode").as_string() == "windows_native",
                "runtimeMode must survive restart");
        require(st_reloaded.at("config").at("onebotVendor").as_string() == "napcat",
                "onebotVendor must survive restart");
        require(static_cast<std::uint64_t>(st_reloaded.at("scannedImageCount").as_number()) >= 1,
                "scannedImageCount should seed from persisted qqimg-*.png on disk");

        dimension::QqInboundMessage m_after;
        m_after.scene = "private";
        m_after.user_id = "10001";
        m_after.message_id = "msg-after-reload";
        m_after.text = "重新加载后还是蓝鲸娘吗";
        auto r_after = reloaded.handle_inbound(m_after);
        require(r_after.handled && r_after.bot_id == "ai-deepseek",
                "peer binding ai-deepseek must survive restart");

        (void)reloaded.unbind_peer("user:10001");
        dimension::QqInboundMessage m_unbind;
        m_unbind.scene = "private";
        m_unbind.user_id = "10001";
        m_unbind.message_id = "msg-after-unbind";
        m_unbind.text = "解绑后恢复默认";
        auto r_unbind = reloaded.handle_inbound(m_unbind);
        require(r_unbind.handled && r_unbind.bot_id == "ai-claude",
                "unbind_peer must restore default bot");
    }
}

} // namespace

int main(int argc, char** argv) {
    const fs::path root = argc > 1 ? fs::path(argv[1]) : (fs::temp_directory_path() / "dimension_qq_bridge_test");
    test_sanitize_and_chunking();
    test_new_config_serialization_and_backcompat();
    test_service_governance_and_commands(root);
    std::cout << "qq_bridge_test passed\n";
    return 0;
}
