#include "dimension/work_checkpoints.hpp"

#define NOMINMAX
#include <windows.h>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>

namespace fs = std::filesystem;
using namespace dimension;

namespace {

int g_checks = 0;

void check(bool cond, const char* msg) {
    if (!cond) {
        std::cerr << "FAIL: " << msg << "\n";
        std::exit(1);
    }
    ++g_checks;
}

void write_str(const fs::path& p, const std::string& content) {
    fs::create_directories(p.parent_path());
    std::ofstream ofs(p, std::ios::binary | std::ios::trunc);
    ofs << content;
}

std::string read_str(const fs::path& p) {
    std::ifstream ifs(p, std::ios::binary);
    std::ostringstream oss;
    oss << ifs.rdbuf();
    return oss.str();
}

} // namespace

int main(int argc, char** argv) {
    const fs::path root = argc > 1
        ? fs::path(argv[1])
        : (fs::temp_directory_path() / "dimension_work_checkpoints_test");
    std::error_code ec;
    fs::remove_all(root, ec);
    fs::create_directories(root, ec);

    const fs::path cp_store = root / "checkpoints";
    const fs::path ws = root / "workspace";
    WorkCheckpointService svc(cp_store);

    // Turn 1: Create initial v1 pelican animation
    write_str(ws / "deliverables" / "index.html", "<html><body>Pelican v1 - Retro Paper</body></html>");
    write_str(ws / "deliverables" / "style.css", "body { background: #f2eee0; }");
    write_str(ws / "scratch" / "draft.md", "temporary scratch note that should be skipped");
    write_str(ws / "incoming" / "ref.png", "PNG_BYTES_PRESERVED");

    const auto cp1 = svc.capture("run-demo-1", "第一版：博物学旧图鉴风鹈鹕骑车", ws);
    check(cp1.has_value(), "v1 checkpoint captured");
    check(cp1->version_number == 1, "version is v1");
    check(cp1->file_count == 2, "captured 2 deliverable files and skipped scratch/ & incoming/");
    check(cp1->primary_html_rel == "deliverables/index.html", "detected primary HTML deliverable");

    // Turn 2: Modify index.html and add extra broken script
    write_str(ws / "deliverables" / "index.html", "<html><body>Pelican v2 - Broken Neon</body></html>");
    write_str(ws / "deliverables" / "broken.js", "throw new Error('oops');");

    const auto cp2 = svc.capture("run-demo-1", "第二版：尝试加霓虹特效", ws);
    check(cp2.has_value() && cp2->version_number == 2, "v2 checkpoint captured");

    const auto listed = svc.list("run-demo-1");
    check(listed.size() == 2, "two user-visible checkpoints listed");

    // Read historical v1 HTML without touching live workspace (for Live Canvas v1/v2 preview)
    const auto v1_html = svc.read_checkpoint_file("run-demo-1", cp1->id, "deliverables/index.html");
    check(v1_html.has_value() && v1_html->find("Retro Paper") != std::string::npos,
          "historical v1 HTML readable for side-by-side preview");
    check(read_str(ws / "deliverables" / "index.html").find("Broken Neon") != std::string::npos,
          "live workspace still at v2 before restore");

    // Time-Machine Restore back to v1!
    const auto restored = svc.restore("run-demo-1", cp1->id, ws);
    check(restored.ok, "restore to v1 succeeded");
    check(restored.restored_files == 2, "2 files restored");
    check(restored.removed_extra_files == 1, "extra broken.js from v2 removed cleanly");
    check(!fs::exists(ws / "deliverables" / "broken.js"), "broken.js no longer exists on disk");
    check(read_str(ws / "deliverables" / "index.html") == "<html><body>Pelican v1 - Retro Paper</body></html>",
          "index.html rolled back byte-for-byte to v1");
    check(fs::exists(ws / "incoming" / "ref.png"), "incoming/ user attachments untouched during restore");
    check(!restored.backup_checkpoint_id.empty(), "automatic safety backup created prior to restore");

    const auto review=root/"review";
    write_str(review/"a.txt","A1"); write_str(review/"b.txt","B1");
    auto base=svc.capture("review","base",review);
    write_str(review/"a.txt","A2"); write_str(review/"b.txt","B2");
    write_str(review/"extra.txt","extra");
    const auto review_index=cp_store/"review"/"index.json";
    const auto previous=read_str(review_index);
    auto preview=[&]{ return svc.restore("review",base->id,review,{},true); };
    auto confirm=[&](const auto& rev){ return svc.restore("review",base->id,review,{},false,rev); };
    auto first_review=preview();
    check(first_review.ok && first_review.replacements.size()==2 && first_review.removals.size()==1 &&
        first_review.revision.size()==64 && read_str(review_index)==previous,"preview lists mutations without modifying history");
    const auto stamp=fs::last_write_time(review/"b.txt");
    write_str(review/"b.txt","B3");fs::last_write_time(review/"b.txt",stamp);
    check(!confirm(first_review.revision).ok && read_str(review/"a.txt")=="A2" &&
        read_str(review/"b.txt")=="B3" && read_str(review_index)==previous,"same size/stamp edit rejects entire restore");
    auto second_review=preview();
    write_str(review/"late.txt","new");
    check(!confirm(second_review.revision).ok && read_str(review/"late.txt")=="new" &&
          read_str(review_index)==previous,"new unreviewed file prevents restore");
    auto third=preview();
    const auto locked=CreateFileW((review/"b.txt").c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,0,nullptr);
    check(locked!=INVALID_HANDLE_VALUE,"hold second file against replacement");
    auto denied=confirm(third.revision);
    CloseHandle(locked);
    check(!denied.ok && !denied.backup_checkpoint_id.empty() && read_str(review/"a.txt")=="A2" &&
        read_str(review/"b.txt")=="B3" && read_str(review/"extra.txt")=="extra","undo earlier writes on locked file");
    write_str(review/"z-last.txt","locked extra");
    fs::remove(review/"b.txt");
    const auto deletion_review=preview();
    const auto protected_file=CreateFileW((review/"z-last.txt").c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,0,nullptr);
    check(protected_file!=INVALID_HANDLE_VALUE,"hold last extra file against deletion");
    const auto failed_delete=confirm(deletion_review.revision);
    CloseHandle(protected_file);
    check(!failed_delete.ok && !failed_delete.backup_checkpoint_id.empty() &&
        read_str(review/"a.txt")=="A2" && !fs::exists(review/"b.txt") &&
        read_str(review/"extra.txt")=="extra" && read_str(review/"late.txt")=="new" &&
        read_str(review/"z-last.txt")=="locked extra","deletion failure reverses earlier removals, creation and overwrite");
    check(confirm(preview().revision).ok && read_str(review/"a.txt")=="A1" &&
        read_str(review/"b.txt")=="B1" && !fs::exists(review/"extra.txt"),"confirmed restore applies reviewed plan");

    const auto limited = root/"limited";
    const std::string large(2*1024*1024+1, 'b');
    write_str(limited/"file.txt","before");
    write_str(limited/"original.bin",large);
    auto partial=svc.capture("limited","partial",limited);
    check(partial.has_value(),"partial checkpoint still saves small files");
    write_str(limited/"file.txt","after");
    write_str(limited/"original.bin","pre-existing large file, now smaller");
    write_str(limited/"untracked.txt","not in the old list");
    auto limited_restore=svc.restore("limited",partial->id,limited);
    check(limited_restore.ok && read_str(limited/"file.txt")=="before","covered files restore from partial checkpoint");
    check(read_str(limited/"original.bin")=="pre-existing large file, now smaller" &&
          read_str(limited/"untracked.txt")=="not in the old list","partial snapshot must not infer deletions from absence");

    const auto grown=root/"grown";
    write_str(grown/"old.txt","small");write_str(grown/"other.txt","before");
    auto cp=svc.capture("grown","initial",grown);
    write_str(grown/"old.txt",large);write_str(grown/"new.bin",large);write_str(grown/"other.txt","after");
    auto safe=svc.restore("grown",cp->id,grown);
    check(safe.ok && read_str(grown/"old.txt")==large && read_str(grown/"new.bin")==large &&
          read_str(grown/"other.txt")=="before","files beyond the safety backup survive restore");
    auto bad=svc.restore("grown","missing",grown);
    check(!bad.ok && bad.backup_checkpoint_id.empty(),"unknown version does not create a backup or prune history");

    const auto oldws=root/"old-format";
    write_str(oldws/"file.txt","old");
    auto old=svc.capture("old","v1",oldws);
    const auto idx=cp_store/"old"/"index.json";
    auto index=Json::parse(read_str(idx)).as_object();
    auto items=index.at("checkpoints").as_array();
    auto oldrow=items.at(0).as_object();oldrow.erase("complete");oldrow.erase("workspaceRoot");
    items[0]=oldrow;index["checkpoints"]=items;write_str(idx,Json(index).dump());
    write_str(oldws/"new.txt","keep me");write_str(oldws/"file.txt","new");
    check(svc.restore("old",old->id,oldws).ok && read_str(oldws/"new.txt")=="keep me" &&
          read_str(oldws/"file.txt")=="old","legacy snapshots restore only the files listed");

    const auto many=root/"many";write_str(many/"file.txt","0");
    auto first=svc.capture("many","first",many);
    for(int i=1;i<24;++i){write_str(many/"file.txt",std::to_string(i));svc.capture("many","later",many);}
    check(svc.restore("many",first->id,many).ok && read_str(many/"file.txt")=="0",
          "safety backup at retention limit must not prune the version being restored");

    write_str(many/"file.txt","latest");write_str(grown/"file.txt","different project");
    check(!svc.restore("many",first->id,grown).ok && read_str(grown/"file.txt")=="different project",
          "reject a different workspace without touching it");
    check(svc.restore("many",first->id,grown,{many}).ok && read_str(many/"file.txt")=="0" &&
          read_str(grown/"file.txt")=="different project","use the original workspace among this run's bound roots");

    const auto crowded=root/"crowded";
    for(int i=0;i<321;++i)write_str(crowded/(std::to_string(i)+".txt"),"keep");
    auto capped=svc.capture("crowded","too many",crowded);
    check(capped && capped->file_count==320 && !capped->complete,"count limit is reported as partial");
    write_str(crowded/"late.txt","also keep");
    auto bounded=svc.restore("crowded",capped->id,crowded);
    check(bounded.ok && bounded.kept_unlisted && fs::exists(crowded/"late.txt") &&
          std::distance(fs::directory_iterator(crowded),fs::directory_iterator{})==322,"count-limited restore retains all unlisted files");
    const auto damaged=root/"damaged";
    write_str(damaged/"a.txt","A");write_str(damaged/"b.txt","B");
    auto broken=svc.capture("damaged","original",damaged);
    write_str(damaged/"a.txt","new A");
    fs::remove(cp_store/"damaged"/broken->id/"files"/"b.txt");
    check(!svc.restore("damaged",broken->id,damaged).ok && read_str(damaged/"a.txt")=="new A",
          "missing payload fails before any file is changed");

    const auto project = root/"contains-client", state = project/"data", store = state/"work-checkpoints";
    write_str(project/"data-project"/"notes.txt","user project");
    write_str(state/"settings.json","private v1");
    WorkCheckpointService with_client(store, state);
    auto clean = with_client.capture("nested","enclosing project",project);
    auto next = with_client.capture("nested","enclosing project again",project);
    check(clean && next && clean->complete && next->complete && clean->file_count==1 &&
          next->file_count==1 && next->total_bytes==clean->total_bytes,
          "enclosing project does not capture client state or grow by copying old snapshots");
    check(with_client.read_checkpoint_file("nested",clean->id,"data-project/notes.txt")=="user project" &&
          !with_client.read_checkpoint_file("nested",clean->id,"data/settings.json"),
          "a sibling with the same name prefix remains part of the project");
    check(!with_client.capture("bad-root","client private data",state) &&
          !with_client.capture("bad-root","snapshot store",store/"nested"),
          "the client data root and snapshot store cannot be checked into themselves");
    auto task=state/"workspaces"/"task";
    write_str(task/"artifact.txt","delivery");
    auto owned=with_client.capture("managed","client-owned task workspace",task);
    check(owned && owned->file_count==1 &&
          with_client.read_checkpoint_file("managed",owned->id,"artifact.txt")=="delivery",
          "a managed task workspace inside the client still has its own history");
    WorkCheckpointService old_policy(store);
    auto legacy_nested=old_policy.capture("nested-old","older snapshot containing private state",project);
    check(legacy_nested && legacy_nested->file_count==3,
          "the snapshot store itself is always excluded even without a configured client data directory");
    check(!with_client.read_checkpoint_file("nested-old",legacy_nested->id,"data/settings.json") &&
          with_client.read_checkpoint_file("nested-old",legacy_nested->id,"data-project/notes.txt")=="user project",
          "historical project previews never expose client state captured by an older release");
    fs::remove(state/"settings.json");
    write_str(project/"data-project"/"notes.txt","new user text");
    auto safe_legacy=with_client.restore("nested-old",legacy_nested->id,project);
    check(safe_legacy.ok && safe_legacy.skipped_files==2 && safe_legacy.kept_unlisted &&
          !fs::exists(state/"settings.json") && read_str(project/"data-project"/"notes.txt")=="user project",
          "restoring an older enclosing snapshot never recreates client state");

    const auto casing=root/"casing";
    write_str(casing/"Notes.txt","first");
    auto named=svc.capture("case-name","before case change",casing);
    fs::rename(casing/"Notes.txt",casing/"temporary");
    fs::rename(casing/"temporary",casing/"notes.txt");
    write_str(casing/"notes.txt","second");
    auto restored_case=svc.restore("case-name",named->id,casing);
    check(restored_case.ok && restored_case.removed_extra_files==0 &&
          read_str(casing/"notes.txt")=="first",
          "a filename changed only in case cannot be deleted as a new file on Windows");

    fs::remove_all(root, ec);
    std::cout << "work_checkpoints: " << g_checks << " checks passed\n";
    return 0;
}
