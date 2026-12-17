#define NOMINMAX
#include "dimension/work_checkpoints.hpp"
#include "dimension/atomic_file.hpp"
#include <windows.h>
#include <wincrypt.h>
#include <bcrypt.h>

#include <algorithm>
#include <chrono>
#include <fstream>
#include <set>
#include <sstream>

namespace dimension {
namespace {
namespace fs = std::filesystem;
using O = Json::Object;
using A = Json::Array;

constexpr std::size_t kMaxFilesPerCheckpoint = 320;
constexpr std::uintmax_t kMaxSingleFileBytes = 2U * 1024U * 1024U;     // 2 MiB per file
constexpr std::uintmax_t kMaxTotalSnapshotBytes = 24U * 1024U * 1024U; // 24 MiB total cap
constexpr std::size_t kMaxCheckpointsPerRun = 24;

std::int64_t now_epoch_ms() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
               std::chrono::system_clock::now().time_since_epoch())
        .count();
}

std::string to_utf8(const fs::path& p) {
    const auto u = p.u8string();
    return {reinterpret_cast<const char*>(u.data()), u.size()};
}

fs::path from_utf8(std::string_view s) {
    const std::u8string u8(reinterpret_cast<const char8_t*>(s.data()), s.size());
    return fs::path(u8);
}

std::string ascii_low(std::string_view s) {
    std::string out(s);
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return out;
}

std::string safe_clip(std::string_view s, std::size_t max_bytes) {
    if (s.size() <= max_bytes) return std::string(s);
    std::size_t end = max_bytes;
    while (end > 0 && (static_cast<unsigned char>(s[end]) & 0xC0U) == 0x80U) --end;
    return std::string(s.substr(0, end)) + "…";
}

std::string normalize_rel(std::string s) {
    std::replace(s.begin(), s.end(), '\\', '/');
    while (s.starts_with("./")) s.erase(0, 2);
    while (!s.empty() && s.front() == '/') s.erase(0, 1);
    return s;
}

bool is_safe_relative(std::string_view rel) {
    if (rel.empty() || rel.find(':') != std::string_view::npos) return false;
    if (rel.starts_with("/") || rel.starts_with("\\") || rel.find("..") != std::string_view::npos) return false;
    return true;
}

bool plain_entry(const fs::path& path) {
    const auto attrs = GetFileAttributesW(path.c_str());
    return attrs != INVALID_FILE_ATTRIBUTES && !(attrs & FILE_ATTRIBUTE_REPARSE_POINT);
}

// Inputs are normalized absolute paths. Compare Windows components, so a sibling
// named "data-project" is still user data, and differently cased paths agree.
bool within_dir(const fs::path& file, const fs::path& dir) {
    if (dir.empty()) return false;
    auto part = file.begin();
    for (const auto& component : dir) {
        if (component.empty()) continue;
        if (part == file.end() ||
            CompareStringOrdinal(part->c_str(), -1, component.c_str(), -1, TRUE) != CSTR_EQUAL)
            return false;
        ++part;
    }
    return true;
}

bool plain_parents(const fs::path& root, const fs::path& rel) {
    auto p=root;
    for(const auto& part:rel.parent_path()) {
        p/=part;
        std::error_code ec;
        if (!fs::exists(p,ec)) return !ec;
        if(ec || !plain_entry(p) || !fs::is_directory(p,ec)) return false;
    }
    return true;
}

// A failed read is never an empty, valid restore payload.
std::optional<std::string> snapshot_bytes(const fs::path& p) {
    std::error_code ec;
    if (!plain_entry(p) || !fs::is_regular_file(p,ec)) return std::nullopt;
    const auto size=fs::file_size(p,ec);
    if(ec || size>kMaxSingleFileBytes) return std::nullopt;
    std::ifstream in(p,std::ios::binary);
    std::string bytes(static_cast<std::size_t>(size),'\0');
    if(!in || !in.read(bytes.data(),static_cast<std::streamsize>(size)) ||
       in.peek()!=std::char_traits<char>::eof() || in.bad()) return std::nullopt;
    return bytes;
}

std::string checkpoint_digest(const std::string& data) {
    BYTE bytes[32];
    DWORD size = sizeof bytes;
    if (!CryptHashCertificate2(BCRYPT_SHA256_ALGORITHM, 0, nullptr,
            reinterpret_cast<const BYTE*>(data.data()), static_cast<DWORD>(data.size()), bytes, &size))
        throw std::runtime_error("无法计算版本指纹");
    constexpr char hex[]="0123456789abcdef";
    std::string result;
    for (BYTE byte : bytes) { result += hex[byte >> 4]; result += hex[byte & 15]; }
    return result;
}

bool should_skip_dir(std::string_view name) {
    const auto low = ascii_low(name);
    return low == ".git" || low == "node_modules" || low == "build" || low == "dist-cache" ||
           low == ".venv" || low == "venv" || low == "__pycache__" || low == "target" ||
           low == ".next" || low == "scratch" || low == "sandbox-snapshots" ||
           low == "plugin-adaptation" || low == ".dimension-cli-tmp" || low == ".agent-tools";
}

std::string read_bytes_file(const fs::path& p) {
    std::ifstream ifs(p, std::ios::binary);
    if (!ifs) return {};
    std::ostringstream oss;
    oss << ifs.rdbuf();
    return oss.str();
}

void write_bytes_atomic(const fs::path& p, std::string_view data) {
    std::error_code ec;
    fs::create_directories(p.parent_path(), ec);
    const auto abs_p = fs::absolute(p, ec);
    atomic_write_file(ec ? p : abs_p, data);
}

std::string jstr(const Json& j, std::string_view k, std::string def = {}) {
    if (!j.is_object()) return def;
    const auto* p = j.find(k);
    return (p && p->is_string()) ? p->as_string() : def;
}

double jnum(const Json& j, std::string_view k, double def = 0.0) {
    if (!j.is_object()) return def;
    const auto* p = j.find(k);
    return (p && p->is_number()) ? p->as_number() : def;
}

bool jbool(const Json& j, std::string_view k, bool def = false) {
    if (!j.is_object()) return def;
    const auto* p = j.find(k);
    return (p && p->is_bool()) ? p->as_bool() : def;
}

} // namespace

Json CheckpointEntryInfo::to_json() const {
    return O{
        {"id", id},
        {"version", static_cast<double>(version_number)},
        {"versionTag", recovery ? "恢复中断的回退" : "v" + std::to_string(version_number)}, {"recovery",recovery},
        {"label", label},
        {"createdAtMs", static_cast<double>(created_at_ms)},
        {"fileCount", static_cast<double>(file_count)},
        {"complete", complete},
        {"totalBytes", static_cast<double>(total_bytes)},
        {"primaryHtmlRel", primary_html_rel}
    };
}

Json CheckpointRestoreResult::to_json() const {
    return O{
        {"ok", ok},
        {"checkpointId", checkpoint_id},
        {"version", static_cast<double>(version_number)},
        {"restoredFiles", static_cast<double>(restored_files)},
        {"removedExtraFiles", static_cast<double>(removed_extra_files)},
        {"keptUnlisted", kept_unlisted}, {"skippedFiles", static_cast<double>(skipped_files)},
        {"backupCheckpointId", backup_checkpoint_id}, {"revision",revision},
        {"replacements",replacements},{"removals",removals},{"conflicts",conflicts}
    };
}

WorkCheckpointService::WorkCheckpointService(fs::path storage_root, fs::path client_data)
    : storage_root_(fs::weakly_canonical(fs::absolute(storage_root))),
      client_data_(client_data.empty() ? fs::path{} : fs::weakly_canonical(fs::absolute(client_data))) {
    std::error_code ec;
    fs::create_directories(storage_root_, ec);
}

std::optional<CheckpointEntryInfo> WorkCheckpointService::capture(
    const std::string& root_run_id,
    std::string_view label,
    const std::filesystem::path& workspace_dir,
    bool is_auto_backup) {
    std::lock_guard lk(mutex_);
    return capture_locked(root_run_id,label,workspace_dir,is_auto_backup,{});
}

std::optional<CheckpointEntryInfo> WorkCheckpointService::capture_locked(
    const std::string& root_run_id, std::string_view label, const fs::path& workspace_dir,
    bool is_auto_backup, std::string_view retain_id, std::map<std::string,std::string>* inspect) {
    if (!is_safe_relative(root_run_id) || workspace_dir.empty()) return std::nullopt;
    std::error_code ec;
    if (!fs::is_directory(workspace_dir, ec)) return std::nullopt;
    const auto workspace = fs::canonical(workspace_dir, ec);
    if (ec) return std::nullopt;
    // An explicitly selected task workspace may itself live below client_data_.
    // When the project encloses the client, skip its entire private data tree.
    const bool encloses_client = within_dir(client_data_, workspace);
    const auto excluded = [&](const fs::path& p) {
        return within_dir(p, storage_root_) || (encloses_client && within_dir(p, client_data_));
    };
    if (excluded(workspace)) return std::nullopt;

    struct CapturedFile {
        std::string rel;
        fs::path src_path;
        std::uintmax_t size = 0;
    };
    std::vector<CapturedFile> collected;
    std::uintmax_t total_sz = 0;

    bool complete=true;
    for (fs::recursive_directory_iterator it(workspace, ec), end;
         !ec && it != end;
         it.increment(ec)) {
        if (excluded(it->path())) { it.disable_recursion_pending(); continue; }
        if(!plain_entry(it->path())) {it.disable_recursion_pending(); complete=false; continue;}
        const auto rel=normalize_rel(to_utf8(it->path().lexically_relative(workspace)));
        if (it->is_directory(ec)) {
            if (should_skip_dir(to_utf8(it->path().filename())) || ascii_low(rel)=="incoming") {
                it.disable_recursion_pending();
            }
            continue;
        }
        if (!it->is_regular_file(ec)) { if(ec) complete=false; continue; }
        const auto sz = it->file_size(ec);
        if (ec || sz>kMaxSingleFileBytes || !is_safe_relative(rel)) { complete=false; continue; }
        if (collected.size()>=kMaxFilesPerCheckpoint || total_sz+sz>kMaxTotalSnapshotBytes) {complete=false; break;}

        total_sz += sz;
        collected.push_back({rel, it->path(), sz});
    }
    if(ec) complete=false;

    if (inspect) {
        // A confirmation preview must never create a backup or evict history.
        CheckpointEntryInfo info;
        info.complete=complete;
        for (const auto& cf:collected) {
            auto content=snapshot_bytes(cf.src_path);
            if (!content || content->size()!=cf.size) { info.complete=false; continue; }
            inspect->emplace(cf.rel,std::move(*content));
        }
        return info;
    }
    if (collected.empty() && !is_auto_backup) {
        return std::nullopt;
    }

    const fs::path run_dir = storage_root_ / from_utf8(root_run_id);
    const fs::path index_path = run_dir / L"index.json";
    fs::create_directories(run_dir, ec);

    A existing_items;
    int max_ver = 0;
    int seq_counter = 0;
    if (fs::is_regular_file(index_path, ec)) {
        try {
            const auto doc = Json::parse(read_bytes_file(index_path));
            seq_counter = static_cast<int>(jnum(doc, "nextSeq", 0));
            if (const auto* arr = doc.find("checkpoints"); arr && arr->is_array()) {
                existing_items = arr->as_array();
                for (const auto& item : existing_items) {
                    if (!jbool(item, "autoBackup", false)) {
                        max_ver = std::max(max_ver, static_cast<int>(jnum(item, "version", 0)));
                    }
                }
            }
        } catch (...) {return std::nullopt;}
    }

    ++seq_counter;
    const std::string cp_id = (is_auto_backup ? "backup-" : "cp-") + std::to_string(seq_counter);
    const int ver_num = is_auto_backup ? 0 : (max_ver + 1);
    const fs::path files_store = run_dir / from_utf8(cp_id) / L"files";
    fs::create_directories(files_store, ec);
    if(ec) return std::nullopt;

    std::string primary_html;
    A manifest_files;
    std::uintmax_t stored_bytes=0;
    for (const auto& cf : collected) {
        const fs::path dst = files_store / from_utf8(cf.rel);
        fs::create_directories(dst.parent_path(), ec);
        auto contents=snapshot_bytes(cf.src_path);
        if(!contents || contents->size()!=cf.size || ec){complete=false;continue;}
        write_bytes_atomic(dst,*contents);
        stored_bytes+=contents->size();
        manifest_files.push_back(cf.rel);

        const auto low_rel = ascii_low(cf.rel);
        if (low_rel.ends_with(".html") || low_rel.ends_with(".htm") || low_rel.ends_with(".svg")) {
            if (primary_html.empty() || low_rel.ends_with("index.html")) {
                primary_html = cf.rel;
            }
        }
    }

    CheckpointEntryInfo info;
    info.id = cp_id;
    info.version_number = ver_num;
    info.label = safe_clip(label, 120);
    info.created_at_ms = now_epoch_ms();
    info.file_count = manifest_files.size();
    info.total_bytes = stored_bytes;
    info.complete = complete;
    info.primary_html_rel = primary_html;

    O record = info.to_json().as_object();
    record["autoBackup"] = is_auto_backup;
    record["workspaceRoot"] = to_utf8(workspace);
    record["files"] = std::move(manifest_files);
    existing_items.push_back(std::move(record));

    // Retain the one pre-crash backup until recovery has been reviewed.
    const auto marker=run_dir/L"restore-pending.json";
    const auto pinned=fs::exists(marker) ? jstr(Json::parse(read_bytes_file(marker)),"backup") : "";
    // Prune oldest checkpoints if exceeding cap
    while (existing_items.size() > kMaxCheckpointsPerRun) {
        const auto victim=std::find_if(existing_items.begin(),existing_items.end(),[&](const Json& item){
            return jstr(item,"id")!=retain_id && jstr(item,"id")!=pinned;
        });
        if(victim==existing_items.end()) break;
        const auto oldest_id = jstr(*victim, "id");
        if (is_safe_relative(oldest_id) && from_utf8(oldest_id).filename()==from_utf8(oldest_id)) {
            fs::remove_all(run_dir / from_utf8(oldest_id), ec);
        }
        existing_items.erase(victim);
    }

    write_bytes_atomic(index_path, Json(O{
        {"runId", root_run_id},
        {"nextSeq", static_cast<double>(seq_counter)},
        {"checkpoints", std::move(existing_items)}
    }).dump());

    return info;
}

std::vector<CheckpointEntryInfo> WorkCheckpointService::list(const std::string& root_run_id) const {
    std::vector<CheckpointEntryInfo> out;
    if (root_run_id.empty()) return out;
    std::lock_guard lk(mutex_);
    const fs::path index_path = storage_root_ / from_utf8(root_run_id) / L"index.json";
    std::error_code ec;
    if (!fs::is_regular_file(index_path, ec)) return out;
    try {
        const auto doc = Json::parse(read_bytes_file(index_path));
        if (const auto* arr = doc.find("checkpoints"); arr && arr->is_array()) {
            for (const auto& item : arr->as_array()) {
                CheckpointEntryInfo info;
                if (jbool(item,"autoBackup")) {
                    const auto marker=index_path.parent_path()/L"restore-pending.json";
                    if(!fs::exists(marker) || jstr(Json::parse(read_bytes_file(marker)),"backup")!=jstr(item,"id")) continue;
                    info.recovery=true;
                }
                info.id = jstr(item, "id");
                info.version_number = static_cast<int>(jnum(item, "version", 1));
                info.label = jstr(item, "label");
                info.created_at_ms = static_cast<std::int64_t>(jnum(item, "createdAtMs", 0));
                info.file_count = static_cast<std::size_t>(jnum(item, "fileCount", 0));
                info.total_bytes = static_cast<std::uintmax_t>(jnum(item, "totalBytes", 0));
                info.complete = jbool(item,"complete");
                info.primary_html_rel = jstr(item, "primaryHtmlRel");
                out.push_back(std::move(info));
            }
        }
    } catch (...) {}
    return out;
}

std::optional<std::string> WorkCheckpointService::read_checkpoint_file(
    const std::string& root_run_id,
    const std::string& checkpoint_id,
    std::string_view relative_path, const fs::path& legacy_workspace) const {
    const std::string norm = normalize_rel(std::string(relative_path));
    if (!is_safe_relative(root_run_id) || !is_safe_relative(checkpoint_id) || !is_safe_relative(norm)) {
        return std::nullopt;
    }
    std::lock_guard lk(mutex_);
    const auto history = storage_root_ / from_utf8(root_run_id);
    const auto relative = from_utf8(norm);
    try {
        const auto doc = Json::parse(read_bytes_file(history / L"index.json"));
        for (const auto& entry : doc.at("checkpoints").as_array()) {
            if (jstr(entry, "id") != checkpoint_id) continue;
            const auto origin = jstr(entry, "workspaceRoot");
            const auto workspace = origin.empty() ? legacy_workspace : from_utf8(origin);
            if (!workspace.empty()) {
                const auto root = fs::weakly_canonical(fs::absolute(workspace));
                if (within_dir(root / relative, storage_root_) ||
                    (within_dir(client_data_, root) && within_dir(root / relative, client_data_))) return std::nullopt;
            }
            const auto& files = entry.at("files").as_array();
            if (std::none_of(files.begin(), files.end(), [&](const auto& f){ return f.is_string() && f.as_string()==norm; }))
                return std::nullopt;
            const auto archive = history / from_utf8(checkpoint_id) / L"files";
            if (plain_parents(archive, relative)) return snapshot_bytes(archive / relative);
            return std::nullopt;
        }
    } catch (...) {}
    return std::nullopt;
}

CheckpointRestoreResult WorkCheckpointService::restore(
    const std::string& root_run_id,
    const std::string& checkpoint_id,
    const fs::path& preferred_workspace, const std::vector<fs::path>& related_workspaces,
    bool preview, std::string_view expected_revision) {
    auto workspace_dir=preferred_workspace;
    CheckpointRestoreResult res;
    res.checkpoint_id = checkpoint_id;
    if (root_run_id.empty() || checkpoint_id.empty() || !is_safe_relative(checkpoint_id) || workspace_dir.empty()) {
        return res;
    }

    std::lock_guard lk(mutex_);
    const fs::path run_dir = storage_root_ / from_utf8(root_run_id);
    const auto index_path = run_dir / L"index.json";
    const auto files_store = run_dir / from_utf8(checkpoint_id) / L"files";
    auto read_entry = [&](const std::string& id) -> std::optional<Json> {
        const auto doc=Json::parse(read_bytes_file(index_path));
        if(const auto* entries=doc.find("checkpoints"); entries && entries->is_array())
            for(const auto& entry:entries->as_array()) if(jstr(entry,"id")==id) return entry;
        return std::nullopt;
    };
    std::error_code ec;
    if (!fs::is_regular_file(index_path,ec)) return res;
    auto entry=read_entry(checkpoint_id);
    if(!entry) return res;
    const auto marker=run_dir/L"restore-pending.json";
    const bool recovering=jbool(*entry,"autoBackup");
    Json journal;
    if(fs::exists(marker)){
        journal=Json::parse(read_bytes_file(marker));
        if(!recovering || jstr(journal,"backup")!=checkpoint_id || jstr(journal,"run")!=root_run_id){
            res.error="上次回退未完成，请先在任务概览中核对恢复清单。";
            return res;
        }
    } else if(recovering) return res;
    const auto origin=jstr(*entry,"workspaceRoot");
    if(!origin.empty() && !fs::equivalent(from_utf8(origin),workspace_dir,ec)){
        const auto match=std::find_if(related_workspaces.begin(),related_workspaces.end(),[&](const fs::path& p){
            return !p.empty() && fs::equivalent(from_utf8(origin),p,ec);
        });
        if(match==related_workspaces.end()){
            res.error="这个版本属于另一个工作目录，已保留当前目录中的文件。";
            return res;
        }
        workspace_dir=*match;
    }
    const auto workspace = fs::canonical(workspace_dir, ec);
    if (ec) return res;
    const bool encloses_client = within_dir(client_data_, workspace);
    const auto excluded = [&](const fs::path& rel) {
        const auto file = workspace / rel;
        return within_dir(file, storage_root_) || (encloses_client && within_dir(file, client_data_));
    };
    if (excluded(fs::path{})) return res;
    // Validate every saved payload before the first workspace mutation.
    auto files=entry->find("files");
    std::map<std::string,std::string> originals;
    std::size_t bytes=0;
    res.error="快照文件不完整，未开始回退。";
    if(!files || !files->is_array() || files->as_array().size()>kMaxFilesPerCheckpoint ||
       files->as_array().size()!=jnum(*entry,"fileCount",-1)) return res;
    for(const auto& f:files->as_array()){
        if(!f.is_string() || !is_safe_relative(f.as_string())) return res;
        const auto rel=normalize_rel(f.as_string());
        const auto relative=from_utf8(rel);
        if(!plain_parents(files_store,relative)) return res;
        auto data=snapshot_bytes(files_store/relative);
        if(!data || (bytes+=data->size())>kMaxTotalSnapshotBytes) return res;
        // Older releases could include the client's settings or backups when a
        // parent directory was selected. Never restore or recreate those files.
        if (excluded(relative)) { ++res.skipped_files; continue; }
        if(!originals.emplace(rel,std::move(*data)).second) return res;
    }
    if(bytes!=jnum(*entry,"totalBytes",-1)) return res;

    res.version_number=static_cast<int>(jnum(*entry,"version",0));
    res.error="无法保存回退前的文件，未开始回退。";
    std::map<std::string,std::string> live;
    auto scan=capture_locked(root_run_id,"",workspace_dir,true,checkpoint_id,&live);
    if(!scan) return res;
    const auto same_name=[](const std::string& a,const std::string& b) {
        return CompareStringOrdinal(from_utf8(a).c_str(),-1,from_utf8(b).c_str(),-1,TRUE)==CSTR_EQUAL;
    };
    const auto lookup=[&](const auto& map,const std::string& name) {
        auto it=map.find(name);
        if(it!=map.end()) return it;
        return std::find_if(map.begin(),map.end(),[&](const auto& v){return same_name(v.first,name);});
    };
    struct Change { std::string name; const std::string *before, *after; };
    std::vector<Change> plan;
    const auto matches=[&](const std::string& name,const std::string* expected){
        const auto file=from_utf8(name);
        if(!plain_parents(workspace_dir,file)) return false;
        if(!expected) return fs::symlink_status(workspace_dir/file,ec).type()==fs::file_type::not_found;
        const auto actual=snapshot_bytes(workspace_dir/file);
        return actual && *actual==*expected;
    };
    res.kept_unlisted=res.skipped_files!=0 || !jbool(*entry,"complete") || !scan->complete;
    A inputs;
    for(const auto& [rel,data]:originals){
        const auto it=lookup(live,rel);
        const auto* before=it==live.end()?nullptr:&it->second;
        if(!before && !matches(rel,nullptr)) {
            ++res.skipped_files;
            res.kept_unlisted=true;
            continue;
        }
        plan.push_back({rel,before,&data});
        if(!before || *before!=data) res.replacements.push_back(rel);
        inputs.push_back(A{rel,checkpoint_digest(data)});
    }
    for(const auto& [rel,data]:live){
        inputs.push_back(A{rel,checkpoint_digest(data)});
        if(!res.kept_unlisted && lookup(originals,rel)==originals.end()){
            plan.push_back({rel,&data,nullptr});
            res.removals.push_back(rel);
        }
    }
    if(recovering){
        // Never replay a full directory snapshot after a crash. Reverse only
        // attempted operations whose exact post-image is still on disk.
        plan.clear();
        res.replacements.clear();res.removals.clear();
        res.kept_unlisted=true;
        res.error="回退记录与保护快照不一致，已保留当前文件。";
        if(jstr(journal,"workspace")!=to_utf8(workspace) || !journal.find("steps") ||
           !journal.at("steps").is_array()) return res;
        const auto& steps=journal.at("steps").as_array();
        const auto progress=files_store.parent_path()/L"attempted.json";
        const auto count=fs::exists(progress)?jnum(Json::parse(read_bytes_file(progress)),"count",-1):0;
        if(count<0 || count>steps.size() || steps.size()>2*kMaxFilesPerCheckpoint) return res;
        for(std::size_t i=0;i<count;++i){
            const auto& step=steps[i];
            const auto name=jstr(step,"name");
            if(!is_safe_relative(name) || excluded(from_utf8(name))) return res;
            const auto old=lookup(originals,name),now=lookup(live,name);
            const auto* saved=old==originals.end()?nullptr:&old->second;
            const auto* current=now==live.end()?nullptr:&now->second;
            const auto before=saved?checkpoint_digest(*saved):"absent";
            const auto after=current?checkpoint_digest(*current):"absent";
            if(before!=jstr(step,"before")) return res;
            if(!current && !matches(name,nullptr)){
                res.conflicts.push_back(name); continue;
            }
            if(after==before) continue;
            if(after!=jstr(step,"after")){
                res.conflicts.push_back(name); continue;
            }
            plan.push_back({name,current,saved});
            (saved?res.replacements:res.removals).push_back(name);
        }
        inputs.push_back(res.conflicts);
    }
    res.revision=checkpoint_digest(Json(A{root_run_id,checkpoint_id,to_utf8(workspace),
        entry->dump(),res.kept_unlisted,res.replacements,res.removals,std::move(inputs)}).dump());
    if(preview) {res.ok=true;res.error.clear();return res;}
    const std::string conflict="预览后文件发生变化，未开始回退。请重新核对文件列表。";
    if(!expected_revision.empty() && expected_revision!=res.revision) {res.error=conflict;return res;}
    auto safety=capture_locked(root_run_id,"回退前自动保护快照",workspace_dir,true,checkpoint_id);
    if(!safety) return res;
    res.backup_checkpoint_id=safety->id;
    const auto backup_root=run_dir/from_utf8(safety->id)/L"files";
    res.error=conflict;
    if(safety->file_count!=live.size() || safety->complete!=scan->complete) return res;
    for(const auto& [name,data]:live){
        const auto copy=snapshot_bytes(backup_root/from_utf8(name));
        if(!copy || *copy!=data) return res;
    }
    for(const auto& change:plan) if(!matches(change.name,change.before)) return res;

    // Write the immutable intent list once. A small atomic cursor advances
    // before each mutation. Repeating recovery uses the same original journal.
    const auto cursor=backup_root.parent_path()/L"attempted.json";
    if(!recovering){
        A steps;
        for(const auto& change:plan){
            if(change.before && change.after && *change.before==*change.after) continue;
            steps.push_back(O{{"name",change.name},
                {"before",change.before?checkpoint_digest(*change.before):"absent"},
                {"after",change.after?checkpoint_digest(*change.after):"absent"}});
        }
        write_bytes_atomic(marker,Json(O{{"run",root_run_id},{"backup",safety->id},
            {"workspace",to_utf8(workspace)},{"steps",std::move(steps)}}).dump());
    }
    AtomicWriteOptions options;
    options.existing_root=fs::absolute(workspace_dir);
    options.discard_interrupted_stage=true;
    auto apply=[&](const Change& change,bool undo){
        const auto* before=undo?change.after:change.before;
        const auto* after=undo?change.before:change.after;
        if(!matches(change.name,before)) throw std::runtime_error("changed");
        const auto path=fs::absolute(workspace_dir/from_utf8(change.name));
        if(after){
            options.replace_existing=before!=nullptr;
            atomic_write_file(path,*after,options);
        } else if(!fs::remove(path,ec)) throw std::runtime_error("remove failed");
    };
    std::vector<const Change*> applied;
    applied.reserve(plan.size());
    try {
        for(const auto& change:plan){
            if(change.before && change.after && *change.before==*change.after){
                ++res.restored_files;
                continue;
            }
            if(!recovering)
                write_bytes_atomic(cursor,Json(O{{"count",double(applied.size()+1)}}).dump());
            try { apply(change,false); }
            catch(const AtomicFileError& err) {
                if(err.committed) applied.push_back(&change);
                throw;
            }
            applied.push_back(&change);
            if(change.after) ++res.restored_files;
            else ++res.removed_extra_files;
        }
        if(!fs::remove(marker,ec)) throw std::runtime_error("could not close restore journal");
    } catch(...) {
        bool reverted=true;
        // Never undo over a concurrent writer. Keep the safety copy in that case.
        for(auto i=applied.rbegin();i!=applied.rend();++i){
            try {apply(**i,true);} catch(...) {reverted=false;}
        }
        if(reverted && !recovering) fs::remove(marker,ec);
        res.restored_files=res.removed_extra_files=0;
        res.error=reverted ? "文件被占用或内容有变化，已撤销本次回退的文件改动。" :
            "回退中断，部分文件无法自动还原。请检查文件和保护快照 "+safety->id;
        return res;
    }
    res.error.clear();
    res.ok = true;
    return res;
}

} // namespace dimension
