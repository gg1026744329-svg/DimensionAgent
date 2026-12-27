#pragma once

#include "dimension/json.hpp"
#include "dimension/model.hpp"
#include "dimension/store.hpp"

#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

namespace dimension {

enum class MemoryVisibility {
    PublicSelf,    // Safe general preferences/facts that this Bot can carry into group chats
    PrivateSecret  // Strictly 1v1 private confidences; never recalled into group prompts
};

// Automatic task summaries are for conversation, never implicit input to another job.
enum class WorkEpisodeRecall { Conversation, Exclude };
// Read policy applies to Chat enrichment only. Capture and ordinary chat
// history have their own independent lifecycles.
enum class ChatMemoryUse { Topic, ConfirmedFacts, Off };

// Output of one live Chat lookup. The raw history bridge must use the
// same scope decision as the episode and Work bridges, never re-route.
struct ChatRecallRoute {
    bool local_only{};
    bool asks_group{};
    bool recent_chat{};
    std::vector<Group> rooms;
    [[nodiscard]] const Group* room(std::string_view id, Mode mode) const;
};

struct WorkBridgeEpisode {
    std::string run_id;
    std::string bot_id;
    std::string group_id;
    std::string group_name;
    std::string participants;
    std::string task_brief;
    std::string outcome_summary;
    std::int64_t completed_at_ms{0};
};

struct AffectRapportState {
    std::string mood_warmth;    // Natural-language emotional afterglow (~100 chars, auto-calms over time)
    std::string rapport_notes;  // Shared banter, communication rhythm & unspoken rapport (~160 chars)
    std::int64_t updated_at_ms{0};
};

struct CoreMindSnapshot {
    std::string perception;     // 1. 当下感知与潜台词
    std::string memory_digest;  // 2. 记忆提炼与冲突归并
    std::string relation_shift; // 3. 关系与群友印象演化
    std::string reflection;     // 4. 复盘自省
    std::int64_t updated_at_ms{0};
};

struct DistillationResult {
    std::size_t facts_proposed{0};
    std::size_t mid_added{0};
    std::size_t private_tagged{0};
    std::size_t filtered_retracted{0};
    bool mood_updated{false};
    bool used_model{false};
};

struct ConsolidationReport {
    std::size_t promoted_mid_count{0};
    std::size_t merged_duplicate_count{0};
    std::size_t expired_mid_cleaned{0};
    std::size_t conflicts_resolved{0};
    bool mind_refreshed{false};
};

class LivingMemoryEngine final {
public:
    using ModelFn = std::function<std::string(const std::string& system_prompt, const std::string& user_prompt)>;

    LivingMemoryEngine(Store& store, std::filesystem::path state_root);
    ~LivingMemoryEngine();

    LivingMemoryEngine(const LivingMemoryEngine&) = delete;
    LivingMemoryEngine& operator=(const LivingMemoryEngine&) = delete;

    // Builds the complete L0 (Core Relation + Mood/Rapport) + L1 (Hybrid Semantic/BM25/Decay
    // + Dual-Scope Privacy Bridging + Work Episode Bridge) prompt with natural relative time tags.
    [[nodiscard]] std::string build_prompt(
        const std::string& bot_id,
        const std::string& group_id,
        const std::string& query,
        const std::set<Id>& muted_ids = {},
        std::optional<std::int64_t> now_ms = {},
        bool chat_affect_softening = false,
        WorkEpisodeRecall work_episodes = WorkEpisodeRecall::Conversation,
        Id chat_message_id = 0,
        ChatMemoryUse use = ChatMemoryUse::Topic,
        ChatRecallRoute* resolved_route = nullptr) const;
    [[nodiscard]] static bool skip_chat_recall(std::string_view query);
    [[nodiscard]] static bool retracts_chat_turn(std::string_view query);

    // Record one persisted, user-authored Chat turn. Capture never calls the
    // provider. References are scoped to an exact bot and conversation.
    DistillationResult record_chat_turn(const std::string& bot_id, const Message& message,
                                        bool skip = false, std::optional<std::int64_t> now_ms = {});
    // Explicit note from the editor or message menu. A linked source is
    // for the user to inspect only, never a route around confirmation.
    [[nodiscard]] Memory propose_chat_note(const std::string& bot_id, const std::string& group_id,
        const std::string& text, Id source_id, bool& inserted);
    // A confirmation with a conflicting old fact means "keep both".
    // Consolidation must respect that decision after a restart as well.
    void confirm_chat_fact(const Memory& candidate, std::int64_t expected_revision);
    void skip_history_through(const std::string& bot_id, const std::string& group_id, Id message_id);
    struct ChatSource {
        Id message_id{};
        bool can_revisit{};
        std::int64_t expires_at_ms{};
        Id superseded_by{};
    };
    [[nodiscard]] std::map<Id, ChatSource> chat_sources(const std::string& bot_id,
        const std::string& group_id, std::optional<std::int64_t> now_ms = {}, bool mid = false) const;
    [[nodiscard]] std::map<Id,Memory> candidate_conflicts(const std::string& bot_id,
        const std::string& group_id, const std::vector<Memory>& page) const;
    // A fulfilled plan is history, not an invitation. Keep the confirmed
    // record user-editable, and never revise it to manufacture an outcome.
    [[nodiscard]] std::set<Id> finished_chat_plans(const std::string& bot_id, const std::string& group_id,
        const std::vector<Memory>& rows, const std::set<Id>& muted_ids, bool include_cues,
        std::optional<std::int64_t> now_ms = {}, Id through = 0) const;
    // Stable UI category of a supported conversational fact. Empty for free text.
    [[nodiscard]] static std::string chat_fact_context(std::string_view text);
    [[nodiscard]] static bool facts_conflict(std::string_view a, std::string_view b);
    [[nodiscard]] static bool exclude_from_learning(std::string_view text);

    // Records a completed Work collaboration into the Bot's cross-mode episodic memory bridge.
    void record_work_episode(const WorkBridgeEpisode& episode);

    // Distills recent Chat turns into clean atomic facts, TTL-bounded MidMemories, privacy tags,
    // and subtle mood/rapport updates.
    [[nodiscard]] DistillationResult distill_recent_chat(
        const std::string& bot_id,
        const std::string& group_id,
        const ModelFn& model_fn = {},
        std::optional<std::int64_t> now_ms = {});

    // Sleep-cycle memory metabolism: promotes high-strength MidMemories, deduplicates redundant
    // confirmed memories, resolves contradictions, cleans stale expired MidMemories,
    // and refreshes the 4-Core Mind Loop snapshot.
    [[nodiscard]] ConsolidationReport consolidate(
        const std::string& bot_id,
        const std::string& group_id,
        const ModelFn& model_fn = {},
        std::optional<std::int64_t> now_ms = {});

    [[nodiscard]] MemoryVisibility visibility_of(
        const std::string& bot_id, Id memory_id, std::string_view text_hint = {}) const;

    void set_visibility(const std::string& bot_id, Id memory_id, MemoryVisibility visibility);

    [[nodiscard]] AffectRapportState affect_state(const std::string& bot_id) const;

    AffectRapportState update_affect_state(
        const std::string& bot_id,
        std::optional<std::string> mood_warmth,
        std::optional<std::string> rapport_notes,
        std::optional<std::int64_t> now_ms = {});

    [[nodiscard]] CoreMindSnapshot mind_snapshot(const std::string& bot_id) const;

    // Full state payload for UI inspection & management (Memory modal + 4-Core Mind Loop modal).
    [[nodiscard]] Json inspect_json(
        const std::string& bot_id,
        const std::string& group_id = "",
        std::optional<std::int64_t> now_ms = {}) const;

    // Helpers exposed for deterministic unit testing.
    [[nodiscard]] static double semantic_relevance(std::string_view query, std::string_view document);
    [[nodiscard]] static std::string format_relative_time_zh(std::int64_t target_ms, std::int64_t now_ms);

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

} // namespace dimension
