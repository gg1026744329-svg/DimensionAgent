#include "dimension/file_ops.hpp"
#include "dimension/work_patch.hpp"
#include "dimension/host_exec.hpp"
#include "dimension/atomic_file.hpp"

#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <thread>
#include <vector>

namespace {
using namespace dimension;
namespace fs = std::filesystem;

int checks = 0;
void check(bool cond, const char* msg) {
    if (!cond) throw std::runtime_error(msg);
    ++checks;
}

std::string read_bytes(const fs::path& p) {
    std::ifstream in(p, std::ios::binary);
    return std::string(std::istreambuf_iterator<char>(in), {});
}
} // namespace

int wmain(int argc, wchar_t** argv) {
    try {
        const fs::path root = argc > 1 ? fs::absolute(argv[1]) : fs::temp_directory_path() / L"dimension-file-ops-test";
        std::error_code ec;
        fs::remove_all(root, ec);
        fs::create_directories(root);

        // The update format keeps untouched line endings, a leading BOM,
        // disambiguating anchors, and an unterminated final line.
        const auto patch=work_patch::parse(
            "*** Begin Patch\n*** Update File: src/旧.txt\n@@\n 头\n-旧\n+新\n+插入\n 保留\n@@\n-末尾\n+下一行\n"
            "*** End of File\n*** Add File: src/new.txt\n+hello\n+\n+world\n*** End Patch\n");
        check(patch.size()==2 && patch[0].hunks.size()==2 && patch[1].add,"multi-file/multi-hunk");
        check(work_patch::apply_file(patch[0],"\xEF\xBB\xBF头\r\n旧\n保留\r\n夹行\n末尾")==
              "\xEF\xBB\xBF头\r\n新\n插入\n保留\r\n夹行\n下一行","mixed line endings, unicode and BOM");
        check(work_patch::apply_file(patch[1],"")=="hello\n\nworld\n","added file with empty line");
        const auto replace=[](std::string h,std::string original) {
            return work_patch::apply_file(work_patch::parse("*** Begin Patch\n*** Update File: a\n"+h+"\n*** End Patch")[0],original);
        };
        check(replace("@@ section two\n-old\n+new","old\nsection two\nold")=="old\nsection two\nnew","anchor");
        check(replace("@@\n-old\n+new\n*** End of File","old\nold\n")=="old\nnew\n","EOF anchor");
        check(replace("@@\n last\n+plus","first\r\nlast")=="first\r\nlast\r\nplus","append to unterminated");
        check(replace("@@\n-old\n+new","old\r\n")=="new\r\n","CRLF final line");
        for(const auto& bad:std::vector<std::string>{"-missing\n+new","-old\n+new","@@\n+x","@@\n old","@@",
                "@@\n-old\n+new\n*** Update File: A\n-old\n+twice","@@\n-old\n+new\n*** Add File: ../x\n+y",
                "@@\n-old\n+new\n*** Delete File: path","@@\n-old\n+new\n*** Add File: x:stream\n+y"}){
            bool rejected=false;
            try{replace(bad,"old\nold\n");}catch(const std::invalid_argument&){rejected=true;}
            check(rejected,"reject a malformed or ambiguous patch");
        }
        const fs::path competing=root/L"competing.txt";
        bool create_conflict=false;
        try{
            write_file_locked(root,competing,"ours",[&](auto,auto){
                atomic_write_file(competing,"concurrent");
            },{},std::string_view{});
        }catch(const AtomicFileError& e){create_conflict=e.kind==AtomicFileFailure::AlreadyExists;}
        check(create_conflict && read_bytes(competing)=="concurrent","create-only write cannot overwrite concurrent new file");
        // 1. CRLF preservation when LLM passes LF target & replacement
        const fs::path src = root / L"sample.cpp";
        atomic_write_file(src, "int alpha() {\r\n    return 1;\r\n}\r\n\r\nint beta() {\r\n    return 2;\r\n}\r\n");
        const auto res1 = edit_file_locked({root, src, "sample.cpp", "int alpha() {\n    return 1;\n}", "int alpha() {\n    return 42;\n}", false});
        check(res1.ok && res1.replacements == 1 && res1.line_ending == "CRLF", "CRLF file edited via LF target");
        const std::string after1 = read_bytes(src);
        check(after1.find("return 42;\r\n") != std::string::npos && after1.find("return 2;\r\n") != std::string::npos,
              "CRLF line endings preserved cleanly");

        // 2. Ambiguous target rejection unless replace_all = true
        atomic_write_file(root / L"dup.txt", "foo = 1\nbar = 2\nfoo = 1\n");
        const auto amb = edit_file_locked({root, root / L"dup.txt", "dup.txt", "foo = 1", "foo = 9", false});
        check(!amb.ok, "Ambiguous match rejected when replace_all is false");
        const auto all_ok = edit_file_locked({root, root / L"dup.txt", "dup.txt", "foo = 1", "foo = 9", true});
        check(all_ok.ok && all_ok.replacements == 2, "replace_all replaces all matches");

        // Sibling tool calls can share the original SHA only for provably
        // independent spans. Prove both expansion and contraction, out of order.
        {
            const auto dest = root / L"batch.txt";
            const std::string bytes = "A\r\nB\r\nC\r\nD\r\nE\r\n";
            const auto base = sha256_hex(bytes);
            atomic_write_file(dest, bytes);
            FileEditBatch edits;
            auto apply = [&](std::string from, std::string to, std::string latest, bool all = false) {
                return edit_file_locked({root, dest, "batch.txt", from, to, all, base, &edits, latest});
            };
            auto a = apply("C\n", "new-C\n", base);
            auto b = apply("A\n", "", a.after_sha256);
            auto c = apply("E\n", "longer-E\n", b.after_sha256);
            auto d = apply("B\n", "new-B\n", c.after_sha256);
            check(a.ok && b.ok && c.ok && d.ok &&
                  read_bytes(dest) == "new-B\r\nnew-C\r\nD\r\nlonger-E\r\n",
                  "Independent edits against one snapshot preserve unaffected bytes, offsets and CRLF");
            check(!apply("new-C", "wrong", d.after_sha256).ok &&
                  !apply("C", "wrong", d.after_sha256).ok &&
                  !apply("D", "wrong", d.after_sha256, true).ok,
                  "No stale digest can edit new content, an overlapping substring or replace all");
            check(!edit_file_locked({root,dest,"batch.txt","D","wrong",false,base}).ok,
                  "The same stale digest cannot cross response boundaries");
            const auto copied = root / L"copy.txt";
            atomic_write_file(copied, read_bytes(dest));
            check(!edit_file_locked({root,copied,"copy.txt","D","wrong",false,base,&edits,d.after_sha256}).ok,
                  "A different file with the same hash cannot borrow a batch");
            atomic_write_file(dest, "someone else's change\r\n" + read_bytes(dest));
            check(!apply("D","wrong",d.after_sha256).ok && read_bytes(dest).starts_with("someone"),
                  "External updates invalidate even disjoint sibling targets");
            atomic_write_file(dest, bytes);
            check(!apply("D","wrong",d.after_sha256).ok && read_bytes(dest)==bytes,
                  "An external restore to the old digest does not authorize stale sibling edits");
            const std::string ambiguous = "dup\ndup second\n";
            const auto old = sha256_hex(ambiguous);
            atomic_write_file(dest, ambiguous);
            auto remove = edit_file_locked({root,dest,"batch.txt","dup second","unique",false,old,&edits,old});
            check(remove.ok && !edit_file_locked({root,dest,"batch.txt","dup","wrong",false,old,&edits,remove.after_sha256}).ok,
                  "The original must also have a unique occurrence");
        }

        // 3. Multi-Bot concurrent per-file lock safety on distinct regions of the same file
        const fs::path shared = root / L"concurrent.js";
        atomic_write_file(shared, "const A = 'initA';\nconst B = 'initB';\nconst C = 'initC';\nconst D = 'initD';\n");
        std::vector<std::thread> workers;
        bool t_ok[4]{};
        const char* targets[4] = {"const A = 'initA';", "const B = 'initB';", "const C = 'initC';", "const D = 'initD';"};
        const char* repls[4]   = {"const A = 'doneA';", "const B = 'doneB';", "const C = 'doneC';", "const D = 'doneD';"};
        for (int i = 0; i < 4; ++i) {
            workers.emplace_back([&, i] {
                const auto r = edit_file_locked({root, shared, "concurrent.js", targets[i], repls[i], false});
                t_ok[i] = r.ok;
            });
        }
        for (auto& th : workers) th.join();
        const std::string merged = read_bytes(shared);
        check(t_ok[0] && t_ok[1] && t_ok[2] && t_ok[3], "All 4 concurrent Bot edits succeeded");
        check(merged.find("doneA") != std::string::npos && merged.find("doneB") != std::string::npos &&
              merged.find("doneC") != std::string::npos && merged.find("doneD") != std::string::npos,
              "No concurrent edit was lost under per-file lock");

        // 4. grep_files skips node_modules and finds source matches
        fs::create_directories(root / L"node_modules" / L"pkg");
        atomic_write_file(root / L"node_modules" / L"pkg" / L"ignored.js", "MAGIC_NEEDLE_XYZ\n");
        atomic_write_file(root / L"real_code.js", "// header\nfunction MAGIC_NEEDLE_XYZ() {}\n");
        const auto grep_res = grep_files(root, {"MAGIC_NEEDLE_XYZ"});
        check(grep_res.at("count").as_number() == 1 &&
              grep_res.at("matches").as_array().front().at("path").as_string() == "real_code.js",
              "grep_files skips node_modules and returns exact match");

        // Single-file lookups must not inherit the recursive file limit.
        {
            const auto dir=root/"logs";
            fs::create_directories(dir);
            const auto bytes=std::string(2100000,'z')+"极长前缀 HIT 终点\r\n\rHIT two\nhit three";
            atomic_write_file(dir/"build.log",bytes);
            GrepOptions g{"HIT","logs/build.log"};
            const auto full=grep_files(root,g);
            check(full.at("sha256").as_string()==sha256_hex(bytes) &&
                full.at("lineCount").as_number()==4 && full.at("count").as_number()==2,"search exact snapshot");
            const auto& first=full.at("matches").as_array().front();
            check(first.at("text").as_string().find("HIT 终点")!=std::string::npos &&
                  first.at("offset").as_number()>2099000,"long line preview includes match");
            check(full.at("matches").as_array().back().at("line").as_number()==3,"CR and CRLF");
            g.max_matches=2;
            check(!grep_files(root,g).at("truncated").as_bool(),"exact search limit");
            g.case_sensitive=false;
            const auto page=grep_files(root,g);
            check(page.at("truncated").as_bool() && page.at("nextLine").as_number()==4,"first unreported hit");
            g.start_line=4;
            g.expected_sha256=page.at("sha256").as_string();
            check(grep_files(root,g).at("count").as_number()==1,"version locked search");
            const auto folder=grep_files(root,{"HIT","logs"});
            check(!folder.at("complete").as_bool() && folder.at("skippedLarge").as_number()==1,
                  "directory makes omitted large files explicit");
            const auto fails=[&](const GrepOptions& opts,std::stop_token token={}){
                try{grep_files(root,opts,token);return false;}catch(const std::runtime_error&){return true;}
            };
            atomic_write_file(dir/"build.log","HIT\n");
            check(fails(g),"reject stale cursor");
            GrepOptions rx{"(?i)hit","logs/build.log"};rx.use_regex=true;
            check(grep_files(root,rx).at("count").as_number()==1,"inline case-insensitive flag");
            rx.use_regex=false;
            check(grep_files(root,rx).at("count").as_number()==0,"literal inline flag");
            rx.use_regex=true;rx.pattern="(?i)";
            check(fails(rx),"bare inline flag rejected");
            check(fails({"HIT","logs/absent.log"}),"missing path not a clean zero");
            check(fails({"HIT","logs/build.log","excluded"}),"filter cannot silently hide a named file");
            check(fails({"HIT","../outside"}),"search restricted to workspace");
            atomic_write_file(dir/"bad.log",std::string(20000,'a')+std::string(1,0)+"HIT");
            check(fails({"HIT","logs/bad.log"}),"detect binary after probe");
            atomic_write_file(dir/"bad.log",std::string("HIT\xff"));
            check(fails({"HIT","logs/bad.log"}),"invalid UTF-8 rejected");
            atomic_write_file(dir/"empty.log","");
            const auto empty=grep_files(root,{"HIT","logs/empty.log"});
            check(empty.at("complete").as_bool() && empty.at("count").as_number()==0 &&
                  empty.at("filesScanned").as_number()==1,"empty file was actually scanned");
            std::stop_source cancelled;
            cancelled.request_stop();
            check(fails({"HIT","logs"},cancelled.get_token()),"cancelled search not an empty search");
            std::string escaped;
            for (int i=0;i<200;++i) escaped+="HIT"+std::string(260,'\t')+"\n";
            atomic_write_file(dir/"many.log",escaped);
            g=GrepOptions{"HIT","logs/many.log"};g.max_matches=200;
            const auto bounded=grep_files(root,g);
            check(bounded.at("truncated").as_bool() && bounded.at("nextLine").as_number()==bounded.at("count").as_number()+1 &&
                  Json(bounded.dump()).dump().size()<120000,"receipt remains parseable with escaped text");
        }

        // 5. Host command classifier & JobObject execution
        const auto safe_risk = classify_host_command("cmake --version", root, true);
        check(!safe_risk.requires_approval && safe_risk.risk_level == "safe_in_project",
              "In-project build command auto-approved");
        const auto danger_del = classify_host_command("Remove-Item -Recurse -Force foo", root, true);
        check(danger_del.requires_approval, "Destructive Remove-Item requires approval");
        const auto danger_sys = classify_host_command("reg add HKCU\\Software\\Test", root, true);
        check(danger_sys.requires_approval, "Registry modification requires approval");
        const auto danger_unconfined = classify_host_command("git status", root, false);
        check(danger_unconfined.requires_approval, "Unconfined cwd requires approval");

        {
            std::ofstream(root/"interactive.cjs")<<R"JS(
process.stdout.write('ready:');
process.stdin.on('data',s=>process.stdout.write(s));
process.stdin.on('end',()=>{process.stderr.write('done');});
)JS";
            for(const auto* shell:{"cmd","powershell"}) {
                HostCommandSession p({root,"node interactive.cjs",shell,15},true);
                auto first=p.next("",false,4000);
                if (!first.at("running").as_bool()||first.at("stdout").as_string()!="ready:")
                    std::cerr<<shell<<": "<<first.dump()<<std::endl;
                check(first.at("running").as_bool()&&first.at("stdinOpen").as_bool()&&
                      first.at("stdout").as_string()=="ready:","interactive command must stay alive");
                check(p.final_log().is_null(),"no evidence while running");
                auto second=p.next("第一行🐟\n",false,3500);
                check(second.at("stdout").as_string()=="第一行🐟\n","UTF8 delta without replay");
                auto end=p.next("last",true,3500);
                std::string tail=end.at("stdout").as_string();
                for(int i=0;i<5&&end.at("running").as_bool();++i) {
                    end=p.next("",false,1000);
                    tail+=end.at("stdout").as_string();
                }
                check(!end.at("running").as_bool()&&end.at("ok").as_bool()&&tail=="last","EOF and zero exit");
                const auto log=p.final_log();
                check(log.at("stdout").as_string()=="ready:第一行🐟\nlast"&&log.at("stderr").as_string()=="done","full log");
                bool blocked=false;
                try {(void)p.next("late",false,10);}catch(const std::exception&){blocked=true;}
                check(blocked,"late input is rejected");
            }
            HostCommandSession timed({root,"node interactive.cjs","cmd",1},true);
            auto data=timed.next("",false,2000);
            if(data.at("running").as_bool())data=timed.next("",false,2200);
            check(!data.at("running").as_bool()&&data.at("timedOut").as_bool()&&!data.at("ok").as_bool(),"timeout is not success");
            HostCommandSession cancel({root,"node interactive.cjs","cmd",20},true);
            check(cancel.next("",false,2500).at("running").as_bool(),"wait for stdin before cancellation");
            cancel.request_stop();
            check(cancel.next("",false,2800).at("cancelled").as_bool(),"kill the managed process tree");
            HostCommandSession shortcmd({root,"node interactive.cjs","cmd",10},false);
            for(int i=0;i<4&&shortcmd.final_log().is_null();++i)(void)shortcmd.next("",false,1000);
            check(shortcmd.final_log().at("ok").as_bool(),"implicit EOF on noninteractive session");
            HostCommandSession huge({root,"node -e \"process.stdout.write('x'.repeat(160000))\"","cmd",10},false);
            auto text=huge.next("",false,3000);
            check(text.at("stdout").as_string().size()<=12288&&text.at("outputOmitted").as_bool(),"bounded output per poll");
            for(int i=0;i<4&&huge.final_log().is_null();++i)(void)huge.next("",false,1000);
            check(huge.final_log().at("stdout").as_string().size()==160000,"full output available by call id");
        }
        const auto exec_res = execute_host_command({root, "Write-Output 'HELLO_HOST_044'", "powershell", 15});
        const std::string node_check = "$code = @'\nconst a = require(\"node:assert/strict\");\na.equal(\"a\\\\b\", 'a\\\\b');\nconsole.log(\"checked\");\n'@\nnode -e $code";
        check(node_check_source(node_check).starts_with("const a"), "literal inline Node acceptance body recognized");
        check(node_check_source(node_check + "\nexit 0").empty(), "shell trailer is a distinct acceptance command");
        const auto node_result = execute_host_command({root,node_check,"powershell",15});
        if (!node_result.at("ok").as_bool() || node_result.at("stdout").as_string().empty()) std::cerr<<node_result.dump()<<"\n";
        check(node_result.at("ok").as_bool() && node_result.at("stdout").as_string().find("checked") != std::string::npos,
              "legacy PowerShell transports literal Node quotes and backslashes");
        const std::string large_script = "$text = @'\n" + std::string(28000,'v') +
            "中文引号“”\n'@\nWrite-Output ($text.Length); Write-Output 'LONG_OK'; exit 17";
        const auto long_result = execute_host_command({root,large_script,"powershell",15});
        check(long_result.at("exitCode").as_number() == 17 &&
              long_result.at("stdout").as_string().find("28006") != std::string::npos &&
              long_result.at("stdout").as_string().find("LONG_OK") != std::string::npos &&
              !long_result.at("inputFailed").as_bool(), "long PowerShell runs once with Unicode and propagates exit status");
        const std::string long_node = "$code = @'\nimport assert from 'node:assert/strict';\n//" +
            std::string(20480,'x') + "\nassert.equal(3+4,7);console.log('large-module-ok');\n'@\n$code | node --input-type=module";
        const auto long_module = execute_host_command({root,long_node,"powershell",15});
        check(long_module.at("ok").as_bool() && long_module.at("stdout").as_string().find("large-module-ok") != std::string::npos,
              "multiline ESM via PowerShell pipe exceeds the CreateProcessW command limit");
        const std::string giant_cmd = "Write-Output 'LIMIT'\n#";
        const auto limit = execute_host_command({root,giant_cmd+std::string(32768-giant_cmd.size(),'x'),"powershell",15});
        check(limit.at("ok").as_bool() && limit.at("stdout").as_string().find("LIMIT") != std::string::npos,"32 KiB command fits");
        const auto child = execute_host_command({root,"$p = Start-Process -FilePath node -ArgumentList '--version' -Wait -PassThru; exit $p.ExitCode","powershell",15});
        check(child.at("ok").as_bool() && child.at("stdout").as_string().starts_with("v"),
              "default Start-Process reuses the host's console pipes");
        check(!host_background_guidance("$cmd='python -m http.server'; Invoke-CimMethod -ClassName Win32_Process -MethodName Create","powershell").empty(),
              "detached web service redirected to managed preview");
        check(!host_background_guidance("cmd /d /c start \"\" node server.js","powershell").empty() &&
              !host_background_guidance("START /wait cmd.exe /c echo ready","cmd").empty(),"no unmanaged console launches");
        check(host_background_guidance("npm start","powershell").empty() &&
              host_background_guidance("Get-CimInstance Win32_Process","powershell").empty() &&
              host_background_guidance("start /b /wait node --version","cmd").empty() &&
              host_background_guidance("Start-Process notepad.exe","powershell").empty(), "routine build, query and GUI requests are unchanged");
        check(host_background_guidance("start \"\" notepad.exe node.txt","cmd").empty() &&
              host_background_guidance("npm start -- http-server","powershell").empty() &&
              host_background_guidance("Write-Output 'start python -m http.server'","powershell").empty() &&
              !host_background_guidance("start \"jobs\" /wait \"C:\\Program Files\\nodejs\\node.exe\" -v","cmd").empty(),
              "GUI documents and source strings are not console launchers");
        const auto style=execute_host_command({root,R"PS(
function Test-DimensionStyleBinding {
 [CmdletBinding()]param(
 [Parameter(Position=0)][string]$FilePath,
 [System.Diagnostics.ProcessWindowStyle]$WindowStyle,
 [switch]$NoNewWindow,[string]$Verb)
 if ($NoNewWindow) {return 'inherited'}
 if ($PSBoundParameters.ContainsKey('WindowStyle')) { return $WindowStyle.ToString() }
 return 'unspecified'
}
$proxy = (Get-Command Start-Process -CommandType Function).ScriptBlock.ToString()
if (!$proxy.Contains('Microsoft.PowerShell.Management\Start-Process @PSBoundParameters')) {exit 2}
Set-Item function:Test-DimensionStart ([ScriptBlock]::Create($proxy.Replace('Microsoft.PowerShell.Management\Start-Process @PSBoundParameters','Test-DimensionStyleBinding @PSBoundParameters')))
@((Test-DimensionStart node),(Test-DimensionStart notepad.exe),(Test-DimensionStart 'C:\Program Files\Node.exe'),
 (Test-DimensionStart node -WindowStyle Normal),(Test-DimensionStart node -NoNewWindow),
 (Test-DimensionStart node -Verb RunAs),(Test-DimensionStart node -NoNewWindow:$false)) -join '|'
)PS","powershell",15});
        check(style.at("ok").as_bool() &&
              style.at("stdout").as_string().find("inherited|unspecified|inherited|Normal|inherited|unspecified|unspecified")!=std::string::npos,
              "per-invocation console defaults preserve GUI and explicit window requests");
        const auto watched = root / L"protected.ini";
        const std::string original = "\xEF\xBB\xBF[release]\r\ntimeout=8\r\n";
        atomic_write_file(watched, original);
        const auto truncation = execute_host_command({root,
            "$ErrorActionPreference='Stop'; [IO.File]::WriteAllBytes((Join-Path (Get-Location) 'protected.ini'), [byte[]](1,2))",
            "powershell",15,{watched}});
        check(!truncation.at("ok").as_bool() && read_bytes(watched)==original,
              "native shell cannot truncate a protected source even before edit_file runs");
        const auto observed = execute_host_command({root,"(Get-FileHash -LiteralPath protected.ini).Hash","powershell",15,{watched}});
        check(observed.at("ok").as_bool() && observed.at("stdout").as_string().size() >= 64,
              "built-in Windows PowerShell hash verifier can read protected source");
        check(exec_res.at("ok").as_bool() && exec_res.at("stdout").as_string().find("HELLO_HOST_044") != std::string::npos,
              "execute_host_command runs hidden PowerShell and captures UTF-8 stdout");

        fs::remove_all(root, ec);
        std::cout << "file_ops: " << checks << " checks passed\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "file_ops_test FAILED: " << e.what() << '\n';
        return 1;
    }
}
