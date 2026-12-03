#include "dimension/windows_computer.hpp"
#include "dimension/process_session.hpp"
#include <windows.h>
#include <condition_variable>
#include <optional>
#include <utility>

namespace dimension {
namespace {
using O=Json::Object;
using A=Json::Array;
namespace fs=std::filesystem;
fs::path helper() {
    wchar_t path[32768];
    auto n=GetModuleFileNameW(nullptr,path,32768);
    if (!n || n>=32768) throw std::runtime_error("Cannot locate Windows Computer helper");
    return fs::path(std::wstring(path,n)).parent_path()/L"DimensionAgent-computer.exe";
}
std::string field(const Json& value,std::string_view key) {
    auto p=value.find(key);return p && p->is_string()?p->as_string():std::string{};
}
ToolExecution failure(const std::string& message,bool no_side_effects=false) {
    return {Json(O{{"ok",false},{"error",message}}).dump(),true,
        no_side_effects ? Json(O{{"no_side_effects",true}}) : Json{}};
}
struct Wire {
    std::mutex mutex;
    std::condition_variable_any changed;
    std::optional<Json> reply;
    bool closed=false;
};
}
struct WindowsComputer::Client {
    std::string run;
    unsigned attempt;
    std::string full_access_owner;
    std::shared_ptr<Wire> wire=std::make_shared<Wire>();
    JsonProcessSession process;
    Client(const RunExecutionContext& ctx,const fs::path& cwd,const std::string& owner,std::shared_ptr<std::atomic_bool> stopped):
        run(ctx.run_id),attempt(ctx.attempt),full_access_owner(owner),
        process(helper(),owner.empty()?std::vector<std::wstring>{}:std::vector<std::wstring>{L"--work-full-access"},cwd,
        [channel=wire,stopped](const Json& msg){
            std::lock_guard lock(channel->mutex);
            if(field(msg,"eventName")=="closed" && field(msg,"reason")=="user_stop")stopped->store(true);
            if(auto r=msg.find("reply")){
                channel->reply=*r;
                if(field(*r,"error")=="desktop_stopped_by_user")stopped->store(true);
            }
            if(field(msg,"eventName")=="closed" || field(msg,"event")=="exit") channel->closed=true;
            channel->changed.notify_all();
        }){}
    void close(){
        {std::lock_guard lock(wire->mutex);wire->closed=true;wire->changed.notify_all();}
        process.close();
    }
};
bool WindowsComputer::available() {
    std::error_code ec;return fs::is_regular_file(helper(),ec);
}
std::vector<ModelTool> WindowsComputer::tools() {
    const Json text=O{{"type","string"},{"maxLength",2048}},id=O{{"type","string"},{"maxLength",48}};
    const Json number=O{{"type","integer"},{"minimum",0},{"maximum",1279}};
    return {
        {"windows_computer","操作真实 Windows 应用。open 的 app 填任务目标的窗口标题或进程名。完全访问时自动连接唯一匹配窗口，重名时用 matches 中的完整标题重试。其他模式由用户选窗口。用户停止后须尊重停止决定。取得 session 后用 windows_computer_observe 看截图和控件。每次输入带最新 frame。click 用截图像素 x/y，invoke 用 element，scroll 的正 steps 向上，drag 拖到 toX/toY。press_key 支持 Enter/Tab/Shift+Tab/Escape、方向键和 Ctrl+A/C/F/Z/Y 等。完成后 release；外发或不可逆动作先取得用户确认。",
            O{{"type","object"},{"properties",O{
                {"action",O{{"type","string"},{"enum",A{"open","click","invoke","type_text","press_key","scroll","drag","release"}}}},
                {"app",O{{"type","string"},{"maxLength",384}}},{"session",id},{"frame",id},{"x",number},{"y",number},
                {"toX",number},{"toY",number},{"steps",O{{"type","integer"},{"minimum",-10},{"maximum",10}}},
                {"element",O{{"type","integer"},{"minimum",1},{"maximum",80}}},
                {"button",O{{"type","string"},{"enum",A{"left","double","right"}}}},{"text",text},{"key",text}}},
                {"required",A{"action"}},{"additionalProperties",false}}},
        {"windows_computer_observe","观察已授权的 Windows 窗口。返回真实窗口截图、当前 frame 和 UI Automation 控件。点击或输入后重新观察。窗口不是前台时需要用户将它切回前台才能输入。",
            O{{"type","object"},{"properties",O{{"session",id}}},{"required",A{"session"}},{"additionalProperties",false}}}
    };
}
void WindowsComputer::end(const std::string& run) {
    std::shared_ptr<Client> old;
    {std::lock_guard lock(state_);stops_.erase(run);if(client_ && client_->run==run)old=std::move(client_);}
    if(old)old->close();
}
void WindowsComputer::revoke_full_access(const std::string& bot){
    std::shared_ptr<Client> old;
    {std::lock_guard lock(state_);if(client_ && client_->full_access_owner==bot)old=std::move(client_);}
    if(old)old->close();
}
void WindowsComputer::close_client(const std::shared_ptr<Client>& active){
    {std::lock_guard lock(state_);if(client_==active)client_.reset();}
    active->close();
}
ToolExecution WindowsComputer::call(const ToolCall& tool,const RunExecutionContext& ctx,const fs::path& cwd,
                                    const FullAccessOwner& full_access_owner,std::stop_token stop) {
    auto args=Json::parse(tool.arguments);
    if(!args.is_object())return failure("invalid_arguments",true);
    if(tool.name=="windows_computer_observe")args["action"]="observe";
    else if(field(args,"action")=="observe")return failure("use_windows_computer_observe",true);
    const auto action=field(args,"action");
    std::unique_lock operation(operation_,std::try_to_lock);
    if(!operation.owns_lock())return failure("desktop_busy",true);
    if(stop.stop_requested())return failure("cancelled",true);
    std::shared_ptr<Client> current;
    const auto owner=action=="open"?full_access_owner():std::string{};
    {
        std::lock_guard state(state_);
        if(stop.stop_requested())return failure("cancelled",true);
        if(client_){
            bool closed;
            {std::lock_guard lock(client_->wire->mutex);closed=client_->wire->closed;}
            if(closed || (client_->run==ctx.run_id && client_->attempt!=ctx.attempt))client_.reset();
        }
        if(action=="open" && !client_){
            auto& grant=stops_[ctx.run_id];
            if(!grant.stopped || grant.attempt!=ctx.attempt)
                grant={ctx.attempt,std::make_shared<std::atomic_bool>(false)};
            if(!owner.empty() && grant.stopped->load())return failure("desktop_stopped_by_user",true);
            fs::create_directories(cwd);
            client_=std::make_shared<Client>(ctx,cwd,owner,grant.stopped);
        }else if(action=="open")return failure("desktop_busy",true);
        if(!client_ || client_->run!=ctx.run_id || client_->attempt!=ctx.attempt)return failure("no_authorized_session",true);
        current=client_;
    }
    // Recheck after attaching the worker. A racing policy downgrade can now also close it via revoke_full_access.
    if(!current->full_access_owner.empty() && full_access_owner()!=current->full_access_owner){
        close_client(current);
        return failure("desktop_access_changed",true);
    }
    if(stop.stop_requested()){
        close_client(current);
        return failure("cancelled",true);
    }
    if(action=="open")args["task"]=ctx.run_id;
    auto channel=current->wire;
    std::unique_lock lock(channel->mutex);
    channel->reply.reset();
    const bool sent=current->process.send(args);
    const auto wait=std::chrono::seconds(action=="open"?70:15);
    const bool got=sent && channel->changed.wait_for(lock,stop,wait,[&]{return channel->reply.has_value() || channel->closed;});
    auto response=std::move(channel->reply);
    lock.unlock();
    if(stop.stop_requested() || !got || !response){
        close_client(current);
        return failure(stop.stop_requested()?"cancelled":got?"permission_ended":"desktop_response_unconfirmed");
    }
    auto& body=*response;
    auto ok=body.find("ok");
    if(!ok || !ok->is_bool() || !ok->as_bool()){
        const auto reason=field(body,"error");
        if(action=="open" || reason=="permission_ended" || reason=="desktop_stopped_by_user")close_client(current);
        auto refused=body.find("noSideEffects");
        auto result=failure(reason,refused && refused->is_bool() && refused->as_bool());
        if(reason=="window_target_ambiguous" && !current->full_access_owner.empty())
            result.result=body.dump();
        return result;
    }
    ToolExecution result;
    if(tool.name=="windows_computer_observe"){
        const auto dimension=[&](const char* key){
            auto p=body.find(key);
            if(!p || !p->is_number() || p->as_number()<1 || p->as_number()>1280)throw std::runtime_error("Invalid desktop frame");
            return static_cast<unsigned>(p->as_number());
        };
        auto png=body.as_object().extract("png");
        if(png.empty()||!png.mapped().is_string())throw std::runtime_error("Missing desktop frame");
        ModelImage image{"image/png",std::move(png.mapped()).as_string(),dimension("width"),dimension("height")};
        validate_model_image(image,stop);
        result.images.push_back(std::move(image));
        result.verification="Observed authorized Windows window; validated PNG "+std::to_string(result.images[0].width)+"x"+
            std::to_string(result.images[0].height)+"; frame="+field(body,"frame");
    }
    if(action=="release")close_client(current);
    result.result=body.dump();
    return result;
}
}
