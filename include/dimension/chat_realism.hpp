#pragma once

#include "dimension/image_assets.hpp"
#include "dimension/json.hpp"
#include "dimension/model.hpp"

#include <cstddef>
#include <cstdint>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

namespace dimension {

// Budget only the local message array. A CLI can prepend its own prompt,
// so its provider-reported input is kept separately for cache accounting.
struct ChatRequestWindow {
    std::size_t prefix{}, first{}, skip_bytes{}, input_tokens{}, output_tokens{};
};
std::optional<ChatRequestWindow> chat_request_window(
    const std::vector<ModelMessage>& messages, const std::vector<ModelTool>& tools,
    std::size_t capacity, std::size_t output_limit);

struct GroupChatTurnItem {
    std::string actor;     // "user" | "bot" | "system"
    std::string bot_id;
    std::string speaker_name;
    std::string text;
    std::int64_t created_at_ms = 0;
};

struct GroupMemberBrief {
    std::string id;
    std::string name;
    std::string persona_excerpt;
    bool spoke_recently = false;
};

struct GroupDesireMember {
    std::string id;
    std::string name;
    std::string persona;
    int turns_since_last_spoke = 3; // how many bot messages since this member last spoke
    int consecutive_turns = 0;      // how many consecutive recent bot messages were by this member
    bool mentioned_by_user = false;
    bool mentioned_by_peer = false;
    bool active_dyad_partner = false; // user is continuing a live 1-on-1 thread with this member
};

struct GroupDesireConfig {
    int speak_threshold = 22;
    int silence_step = 4;
    int silence_cap = 20;
    int user_mention_bonus = 55;
    int peer_mention_bonus = 30;
    int broadcast_bonus = 14;
    int just_spoke_penalty = 36;
    int consecutive_penalty = 24;
    int random_jitter_max = 10;
    bool fallback_to_best = false; // Ordinary turn opener or explicitly invited round only.
};

struct GroupDesireDecision {
    std::string bot_id;
    int score = 0;
    int baseline = 16;
    std::string debug_summary;
};

// Returns a concise local weekday + time-of-day anchor in Simplified Chinese.
std::string current_local_time_anchor();

// True when the user explicitly asks the whole group to weigh in.
bool is_group_broadcast_call(std::string_view user_text, bool story = false);

// Only explicit conversational signals affect routing. Quoted phrases and
// ambiguous prose should still reach the model as normal conversation.
struct ChatTurnSignals {
    bool no_reply = false;
    bool closing = false;
    bool listen_only = false;
    bool no_questions = false;
    bool topic_change = false;
    bool invite_each = false;
    bool recalling = false;
    bool drop_topic = false;
    bool almost = false;
    bool strict_reply = false;
    bool one_voice = false;
    bool asks_advice = false;
    bool invites_questions = false;
    bool objects_to_style = false;
    bool brief_ack = false;
    bool writing = false;
    bool naming = false;
    bool exact_text = false;
    bool asks_experience = false;
    bool personal_choice = false; // A preference the user asks the speaker to give, not a saved fact.
    bool shares_preference = false;
    bool wants_detail = false;
    bool discusses_formula = false;
    bool distinct_suggestions = false;
    bool setback = false;
    bool resuming = false;
    bool needs_pause = false;
    bool no_consolation = false;
    bool feeling_correction = false;
    bool finding_words = false;
    bool observed_reaction = false;
    bool direct_question = false; // Affects expression after listening, never speaker selection.
    // Ephemeral cues for how to listen. Never change routing or promote
    // an inferred feeling, intention or outcome into the user's memory.
    enum class Sharing { none, incident, dilemma, continuing };
    Sharing sharing = Sharing::none;
    // Changes the current reply's emphasis only, never recall or routing.
    enum class Concern { none, preparation, reception };
    Concern concern = Concern::none;
    // Ephemeral, only for the current declarative turn. Never includes user text.
    enum class Update { none, calendar, health_visit, read_together, read_alone, read_both };
    Update update = Update::none;
    std::size_t schedule_index{}; // One-based ID for a single explicitly queried event, never raw input.
    std::size_t short_answer_limit{};
    std::size_t invited_speakers{}; // Live group turn only, zero leaves the room policy in charge.
    bool single_reply() const { return !invite_each && (one_voice || closing || listen_only || drop_topic || brief_ack || objects_to_style || feeling_correction); }
    bool leave_space() const { return single_reply() || no_questions || recalling || strict_reply || writing || exact_text; }
};
std::size_t invited_speaker_count(std::string_view input);
// Short-lived, opt-in turns only. A bare "不用回复" has no future count.
unsigned requested_chat_pause(std::string_view input);
bool resumes_chat_pause(std::string_view input);
std::string chat_direct_text(std::string_view text);
ChatTurnSignals chat_turn_signals(std::string_view text);

// Only flags leave the recent conversation, never the user's or a peer's words.
struct ChatVoiceContext {
    bool previous_question{};
    bool repeated_opening{};
    bool repeated_salutation{};
    bool repeated_comparison{};
    bool repeated_reframe{};
    bool repeated_gesture{};
    bool repeated_structure{};
    bool repeated_coda{};
    bool recent_boundary{};
    bool recent_listening{};
    bool recent_no_questions{};
    bool previous_near_miss{};
    bool previous_hypothesis{};
    bool previous_receipt{};
    bool repeated_pause{};
    bool repeated_echo{};
    bool changed_subject{};
    bool repeated_questions{};
};
ChatVoiceContext chat_voice_context(const std::vector<GroupChatTurnItem>& history,
                                    std::string_view speaker_id, bool group);
// Tiny request-only reminder for models sensitive to the last example.
// Carries no user text and must never enter persisted messages.
std::string chat_turn_reminder(const ChatTurnSignals& signals, const ChatVoiceContext& voice,
                               bool optional_group_reply=false, std::string_view direct_group_request={});
bool exceeds_group_answer_limit(const ChatTurnSignals& signals, std::string_view text);
// Only applies to an explicitly creative round. Never veto a matching vote or a fact.
bool repeats_group_suggestion(const ChatTurnSignals& signals, std::string_view text,
                              const std::set<std::string>& previous_keys);
bool chat_asks_question(std::string_view text);
bool group_echoes_reply(std::string_view text, std::string_view prior);

// These keys are only for comparing replies within the same group turn.
// Message text, markup and punctuation are retained for display and history.
std::string group_reply_key(std::string_view text);
bool is_empty_group_reaction(std::string_view key);
// An unaddressed follow-up may hand the floor back to the person who spoke.
// The caller handles explicit invitations and named peers.
bool group_reply_leaves_pause(std::string_view text, std::string_view previous = {},
                              bool similar_to_previous = false, std::string_view shared_story = {});

// Builds a bounded sticker reference snippet (`[sticker:id](名称)`) from the shared library.
std::string build_sticker_palette_prompt(const std::vector<ImageAsset>& stickers,
                                         std::size_t max_stickers = 24);

// One conversational turn, optionally annotated for the character UI.
std::string build_private_chat_prompt(const std::string& bot_name,
                                      const std::string& raw_persona,
                                      std::string_view latest_user_text,
                                      const std::string& time_anchor,
                                      const std::string& sticker_prompt,
                                      bool web_lookup_enabled = false,
                                      bool previous_question = false,
                                      const ChatVoiceContext& voice = {});

// Role-casting entry mapping a group Bot onto an original story character so the Bot performs
// that character's role with its own distinctive personality & voice.
struct StoryCastEntry {
    std::string bot_id;
    std::string bot_name;
    std::string role_name;
    std::string tier; // "lead" | "supporting" | "antagonist" | "cameo"
};

struct StoryForkChoice {
    std::string id;
    std::string label;
};

struct StoryStageCue {
    std::string scene; // "observatory" | "classroom" | "study" | "cafe" | ""
    std::string mood;  // "daily" | "tense" | "battle" | "warm" | "night" | ""
    std::string fx;    // "none" | "rain" | "shake" | "flash" | "petals" | ""
};

struct StoryEndingParsed {
    bool has_ending = false;
    std::string title;
    std::string rank; // "True End" | "Normal End" | "混沌 Bad End" | "隐藏 Secret End"
    std::string summary;
    std::vector<std::pair<std::string, std::string>> epilogues; // (speaker_name, line)
};

struct StoryActorExtras {
    std::string story_bible;
    std::string secret_note;
    bool inner_voice_enabled = false;
    std::string dice_context;
};

struct StoryNarratorExtras {
    std::string story_bible;
    std::vector<std::pair<std::string, std::string>> secret_notes; // (bot_name, secret_note)
    bool emit_stage_cue = false;
    std::string dice_context;
    bool is_finale = false;
};

struct StoryNarratorParsed {
    std::string narration;
    std::string node_title;
    std::string fork_prompt;
    std::vector<StoryForkChoice> choices;
    StoryStageCue stage_cue;
    StoryEndingParsed ending;
};

// Builds a group-chat system prompt for one member (`is_followup == true` when reacting to a peer Bot).
// spotlight_mode: "zero" (observer-only, ignore user) | "semi" (default, care about user + group vibe) | "lead" (user is center)
// story_premise: non-empty when the group is running in Story Theater / Roleplay mode.
std::string build_group_chat_prompt(const std::string& bot_name,
                                    const std::string& raw_persona,
                                    const std::string& remembered_context,
                                    const std::string& time_anchor,
                                    const std::string& sticker_prompt,
                                    bool was_explicitly_mentioned,
                                    bool is_followup,
                                    std::string_view reply_target_anchor = {},
                                    std::string_view length_hint = {},
                                    bool anti_repeat_warning = false,
                                    const std::vector<std::string>& stale_keywords = {},
                                    bool cue_user_in = false,
                                    bool spark_new_idea = false,
                                    std::string_view spotlight_mode = "semi",
                                    std::string_view story_premise = {},
                                    const std::vector<StoryCastEntry>& story_cast = {},
                                    std::string_view self_bot_id = {},
                                    std::string_view active_directive = {},
                                    bool web_lookup_enabled = false,
                                    const StoryActorExtras& story_extras = {},
                                    const ChatTurnSignals& signals = {},
                                    const ChatVoiceContext& voice = {});

// Builds the Director/Narrator system prompt for Story Theater mode (supports both standalone System Narrator
// and designating a group Bot as temporary DM/Narrator, plus role-casting, fate-fork nodes, plot rewrites,
// story bible, secret notes, automatic stage cues, TRPG D20 dice checks & finale convergence).
std::string build_story_narrator_prompt(std::string_view story_premise,
                                        std::string_view spotlight_mode,
                                        const std::vector<std::string>& actor_names,
                                        bool is_opening,
                                        std::string_view narrator_bot_name = {},
                                        std::string_view narrator_persona = {},
                                        const std::vector<StoryCastEntry>& story_cast = {},
                                        std::string_view rewrite_directive = {},
                                        bool request_fork = true,
                                        int chapter_number = 1,
                                        const StoryNarratorExtras& extras = {});

// Builds compact summarization messages to distill/update the persistent Story Bible (foreshadowing ledger).
std::vector<ModelMessage> build_story_bible_distill_messages(std::string_view story_premise,
                                                             std::string_view existing_bible,
                                                             std::string_view recent_transcript,
                                                             int chapter_number);

// Parses `[[STAGE ...]]`, `[[FORK]]...[[/FORK]]`, and `[[ENDING]]...[[/ENDING]]` metadata emitted by the
// Story Narrator, stripping markup from the clean narration text.
StoryNarratorParsed parse_story_narrator_output(std::string_view raw);

// Strips the work-only `【CRAFT.md】` section from persona text during casual Chat so characters relax.
std::string strip_persona_craft_section(std::string_view raw_persona);

// True when text addresses a bot by full name, pre-dot given name (e.g. "艾莉丝" for "艾莉丝·格雷拉特"),
// or 2-char suffix given name (e.g. "三玖" for "中野三玖").
bool matches_bot_name(std::string_view text, std::string_view full_name);

// Detects overused Chinese 2-gram keywords appearing >= 3 times in recent bot replies
// that the user did NOT mention in their latest message (e.g. stale "咖喱" loops).
std::vector<std::string> detect_stale_group_keywords(const std::vector<std::string>& recent_bot_texts,
                                                     std::string_view latest_user_text);

// Formats a concise Simplified Chinese time-gap divider when two adjacent turns are >= threshold_minutes apart
// or cross a calendar day; returns empty string when messages are close in time.
std::string format_time_gap_divider(std::int64_t prev_ms, std::int64_t cur_ms, int threshold_minutes = 120);

// Infers a character's talkativeness baseline (8..26) directly from existing persona markdown.
int infer_talkativeness_baseline(std::string_view persona);

// Computes lightweight Chinese 2-gram + topic cluster resonance score (0..25) between text and persona.
int topic_resonance_score(std::string_view text, std::string_view persona);

// Computes Chinese UTF-8 character 2-gram Jaccard overlap (0.0..1.0) for fast anti-repeat detection.
double chinese_bigram_overlap(std::string_view a, std::string_view b);

// Rolls a natural reply-length instruction based on baseline & recent message lengths.
std::string roll_group_length_hint(int baseline,
                                   bool is_question,
                                   bool prev_was_long,
                                   bool two_prev_long,
                                   std::uint64_t seed);

// Scores all eligible group members and picks one via Top-2 weighted random sampling.
// Returns std::nullopt when no eligible member clears the threshold.
std::optional<GroupDesireDecision> pick_next_group_speaker(
    const std::vector<GroupDesireMember>& members,
    std::string_view trigger_text,
    bool is_broadcast,
    const std::set<std::string>& already_spoke_this_turn,
    std::uint64_t seed,
    const GroupDesireConfig& cfg = {});

// Assembles strict alternating `user` / `assistant` messages from a member's own POV:
// - Own past messages -> `assistant` (no name prefix, preventing persona bleed)
// - User & other Bots' messages -> merged into `user` blocks with `[用户]:` / `[群友 名]:` labels.
std::vector<ModelMessage> build_group_pov_messages(const std::string& self_bot_id,
                                                   const std::string& system_prompt,
                                                   const std::vector<GroupChatTurnItem>& history,
                                                   bool mark_current_turn = false,
                                                   std::string_view turn_reminder = {});

// Strips accidental leading `"名字: "` / `"[名字]："` prefixes echoed by the model.
std::string strip_speaker_prefix(std::string_view text, std::string_view bot_name);

// Builds the lightweight Group Director prompt to pick 1..2 most natural responders.
std::vector<ModelMessage> build_group_director_messages(const std::vector<GroupMemberBrief>& roster,
                                                        std::string_view latest_user_text,
                                                        std::string_view recent_transcript);

// Parses 1..max_pick valid botIds from the Group Director output, with deterministic fallback.
std::vector<std::string> parse_group_director_picks(std::string_view raw_output,
                                                    const std::vector<GroupMemberBrief>& roster,
                                                    std::string_view latest_user_text,
                                                    std::size_t max_pick = 2);

} // namespace dimension
