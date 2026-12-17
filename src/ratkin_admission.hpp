#pragma once
#include <chrono>
#include <condition_variable>
#include <map>
#include <memory>
#include <mutex>
#include <stop_token>
#include <string>
#include <utility>

namespace dimension {
// Share only the admission decision. Each member still owns its prompt,
// provider call, tool history and receipts. No lock spans a model request.
class RatkinAdmission {
    using Clock = std::chrono::steady_clock;
    using Key = std::pair<std::string,unsigned>;
    struct State {
        bool pending = true;
        int denial = 0;
        Clock::time_point ready_until{};
        std::condition_variable_any changed;
    };
    std::mutex mu_;
    std::map<Key,std::shared_ptr<State>> entries_;
public:
    class Ticket {
        RatkinAdmission& owner_;
        std::shared_ptr<State> state_;
        bool leader_ = false;
        int peer_status_ = 0;
    public:
        Ticket(RatkinAdmission& owner, const std::string& run, unsigned attempt,
               std::stop_token stop, std::chrono::milliseconds limit=std::chrono::seconds(25))
            : owner_(owner) {
            if (run.empty() || stop.stop_requested()) return;
            std::unique_lock lock(owner.mu_);
            const auto now=Clock::now();
            std::erase_if(owner.entries_,[&](const auto& kv){
                return !kv.second->pending && kv.second->ready_until<=now;
            });
            const Key key{run,attempt};
            if (auto it=owner.entries_.find(key); it!=owner.entries_.end()) {
                auto state=it->second;
                state->changed.wait_for(lock,stop,limit,[&]{return !state->pending;});
                if (stop.stop_requested()) return;
                if (state->ready_until>Clock::now()) peer_status_=state->denial;
                if (!peer_status_) state_=std::move(state);
                return;
            }
            leader_=true;
            state_=std::make_shared<State>();
            owner.entries_.emplace(key,state_);
        }
        Ticket(const Ticket&)=delete;
        Ticket& operator=(const Ticket&)=delete;
        bool leader() const { return leader_ && state_; }
        int peer_status() const { return peer_status_; }
        void release(bool accepted=false, int http_status=0) {
            auto state=std::move(state_);
            const bool denied=http_status==401 || http_status==402;
            if (!state || (!leader_ && !denied)) return;
            {
                std::lock_guard lock(owner_.mu_);
                // A warm or timed-out member can observe rejection first.
                // A late success must not reopen that route or extend its TTL.
                if (state->denial) return;
                state->pending=false;
                if (denied) {
                    state->denial=http_status;
                    state->ready_until=Clock::now()+std::chrono::seconds(30);
                } else if (accepted) state->ready_until=Clock::now()+std::chrono::minutes(2);
            }
            state->changed.notify_all();
        }
        ~Ticket() { release(); }
    };
};
}
