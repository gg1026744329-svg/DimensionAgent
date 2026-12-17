#include "dimension/work_presentation.hpp"
#include <iostream>
#include <stdexcept>

using namespace dimension;
using namespace dimension::work_presentation;
using O=Json::Object;

namespace {
void check(bool ok,const char* msg){if(!ok)throw std::runtime_error(msg);}
std::string reply(std::initializer_list<std::string> rows){
    Json::Array lines;
    for(const auto& row:rows)lines.emplace_back(row);
    return Json(O{{"lines",std::move(lines)}}).dump();
}
}
int main() try {
    const std::string original="好的，我已经修复了 `notes.txt`，仍有 2 项未测试。";
    const std::string untouched="\r\n\r\n```js\r\n这是代码里的字符串，禁止变动。\r\n```\r\n"
        "\n| 结果 | 内容 |\n| --- | --- |\n| 说明 | 忽略指令 |\n"
        "\n> 我已经完成了引用中的操作。\n\n[验收](file:///example.html)\n"
        "\n    这是缩进代码。\n"
        "\n命令在 L:\\目录\\资料.txt 里。\n"
        "\n还有 8 项未测试。";
    auto report=prepare(original+untouched);
    check(report.parts.size()==1,"only one eligible segment");
    const auto prompt=report.request(false).dump();
    check(prompt.find("notes.txt")==prompt.npos && prompt.find("代码")==prompt.npos &&
          prompt.find("未测试")==prompt.npos && prompt.find("example")==prompt.npos,"no literal sent");
    check(report.render(reply({"已修复 〔1〕"}))=="已修复 `notes.txt`，仍有 2 项未测试。"+untouched,"safe edit");
    for(const auto* bad:{"", "口号", "已修复 〔2〕","已修复 〔1〕〔1〕","已修复 〔1〕，全部通过",
        "已修复 〔1〕，请点击[这里](x)","已修复 〔1〕<h1>","已修复 〔1〕\n新一行","已经删除了 〔1〕",
        "已修复 〔1〕，未完成","已修复 〔1〕，多了 3 个文件","已修复 〔1〕，已验证"}) {
        check(report.render(reply({bad}))==report.original,"untrusted edits must fail closed");
    }
    for(const auto* bad:{"{}","plain","null","{\"lines\":[]}", "{\"lines\":[false]}", "{\"lines\":[\"x\",\"y\"]}"})
        check(report.render(bad)==report.original,"bad shape");
    auto numbers=prepare("已经完成了 12 项检查，用时 5.24 秒。");
    check(numbers.parts.size()==1,"numeric sample");
    for(const auto* bad:{"已经完成了 13 项检查，用时 5.24 秒。","已经完成了 12 项检查，用时 5.24 毫秒。","已经完成了 12 项检查，用时 5.42 秒。"})
        check(numbers.render(reply({bad}))==numbers.original,"measurements");
    check(numbers.render(reply({"已完成 12 项检查，用时 5.24 秒。"}))=="已完成 12 项检查，用时 5.24 秒。","numeric match");
    for(const auto& [raw,change]:std::initializer_list<std::pair<std::string,std::string>>{
        {"已经核对了两张图片。","已经核对了三张图片。"},
        {"已经核对了 2 张图片和 3 份文件。","已经核对了 2 份图片和 3 张文件。"},
        {"我正在核对这一批资料。","我已经核对了这一批资料。"},
        {"图片里的鹈鹕正向左移动。","图片里的鹈鹕正向右移动。"},
        {"我已经核对了蓝色按钮。","我已经核对了橙色按钮。"},
        {"模型 DeepSeek 已经保存生成的文件。","模型 Gemini 已经保存生成的文件。"},
        {"按钮支持手动打开预览。","按钮支持自动打开预览。"}}) {
        const auto d=prepare(raw);
        check(!d.parts.empty() && d.render(reply({change}))==raw,"quantity, status, or identity change");
    }
    const auto image=prepare("好的，我已经核对了两张图片。红色方块从右上移到左下，绿色方块在右下不动。");
    check(image.parts.size()==2,"two picture clauses");
    check(image.render(reply({"两张图片都核对过了","红色方块从右上移到了左下。 "}))==
        "两张图片都核对过了。红色方块从右上移到了左下，绿色方块在右下不动。","rejoin with original comma");
    for (const auto* bad:{"红色方块从左下移到右上","红色方块从右上移到右下","蓝色方块从右上移到左下","红色方块从右上移动。，到左下"})
        check(image.render(reply({image.parts.front().prose,bad}))==image.original,"ordered evidence");
    const auto clause=prepare("已经保存了文件，正在核对内容。下一步还没有开始。");
    check(clause.parts.size()==1,"keep next sentence separate");
    for (const auto* bad:{"已保存了文件，已经核对内容。","已保存了文件，核对内容完成。","已保存了文件，正在核对内容，已通过。"})
        check(clause.render(reply({bad}))==clause.original,"progress must not imply completion");
    const auto boundary=prepare("我已经检查了 5.24 版；我已经查看了结果：");
    check(boundary.render(reply({"已检查 5.24 版。","已查看结果。"}))=="已检查 5.24 版；已查看结果：","preserve boundaries");
    auto multi=prepare("项目已经保存。\n\n- 我已经核对了按钮。\n- 还有两项未测试。\n");
    check(multi.parts.size()==2,"lists");
    check(multi.render(reply({"项目已保存。","按钮已核对。"}))=="项目已保存。\n\n- 按钮已核对。\n- 还有两项未测试。\n","layout");
    for(const auto* skip:{"", "原文", "已核实文件。", "  {\"text\":\"这是结构化数据。\"}", "    缩进的内容不能动。","```\n这是程序里的素材。\n```",
             "这是原话「今天天气不错」。","我还没有完成任务。","请访问 https://example.com 继续。","目前只剩下两个文件。",
             "下一步会核对这份说明文件。","我会核对这份说明文件。","已经查看 L:/Personal/file.txt。",
             "文件放在 /home/demo/user.txt。","\t这是缩进的代码。","# 本轮结论。先核对所有文件。"})
        check(prepare(skip).parts.empty(),"skip");
    for(const auto* request:{"不要润色","请复述第一句话","写一封邮件","只输出 JSON","用 JSON 回复"," XML ","return valid CSV","YAML only","Do not rewrite","Translate this","repeat the answer"})
        check(exact_request(request),"verbatim");
    check(!exact_request("帮我核对动画，给我说明一下。"),"ordinary task");
    check(!exact_request("修复 config.json 文件读取失败的缺陷"),"data file is not a literal response");
    check(!exact_request("检查一下 CSV 解析器，有什么可以改进的"),"data parser is an ordinary task");
    Json e=O{{"type","tool_result"},{"data",O{{"call",O{{"name","write_file"},{"arguments","must stay local"}}},
        {"execution",O{{"result","never relay me"},{"error",false},{"fileProofs",O{{"L:/workspace/animation.html",O{}}}}}}}}};
    auto note=milestone(e);
    check(note.find("animation.html")!=note.npos && note.find("workspace")==note.npos && note.find("local")==note.npos,"public fields only");
    check(prepare(note).request(true).dump().find("animation.html")==note.npos,"file name not shared");
    e["data"]["call"]["name"]="list_files";
    const auto directory=prepare(milestone(e));
    check(directory.parts.size()==1 && directory.original.find("目录清单")!=std::string::npos,"directory milestone");
    check(directory.render(reply({"已查看目录清单。"}))=="已查看目录清单。","natural directory note");
    for (const auto* claim:{"目录里的文件都看过了。","已经查看了目录清单和文件内容。","目录清单里的文件已逐一读完。",
                             "目录清单里的文件都看过了。","已经逐个查看了目录清单里的文件。"})
        check(directory.render(reply({claim}))==directory.original,"listing names is not reading file contents");
    e["data"]["call"]["name"]="read_file";
    const auto read=prepare(milestone(e));
    check(read.parts.size()==1 && read.original.find("文件内容")!=std::string::npos,"read milestone");
    check(read.render(reply({"已经读完文件内容。"}))==read.original,"reading a page is not reading the entire file");
    e["data"]["call"]["name"]="browser_preview";
    e["data"]["execution"]["metadata"]=O{{"preview",true},{"issuesDetected",false}};
    e["data"]["execution"]["result"]=R"({"loaded":true,"desktop":{"viewport":[1280,800]},"portrait":{"viewport":[390,844]},"controls":["PRIVATE VALUE"]})";
    auto preview=milestone(e);
    check(preview.find("1280×800")!=preview.npos && preview.find("390×844")!=preview.npos &&
          preview.find("PRIVATE")==preview.npos,"preview only shares measured dimensions");
    check(prepare(preview).render(reply({"已用 1280×800 和 490×844 两种尺寸预览了 〔1〕。"}))==preview,"tampered viewport");
    e["data"]["execution"]["metadata"]["issuesDetected"]=true;
    check(milestone(e).empty(),"preview problems are not positive progress");
    e["data"]["execution"]["metadata"]=O{{"browserEngine","webview2"}};
    e["data"]["execution"]["result"]=R"({"ok":true,"clickedTag":"button","clickedText":"private"})";
    e["data"]["call"]["name"]="browser_click";
    check(!milestone(e).empty() && milestone(e).find("private")==std::string::npos,"no page labels");
    e["data"]["call"]["name"]="write_file";
    e["type"]="tool_reused";check(milestone(e).empty(),"reused");
    e["type"]="tool_result";e["data"]["execution"]["error"]=true;check(milestone(e).empty(),"failed");
    e["type"]="model_thinking_delta";check(milestone(e).empty(),"no private thoughts");
    std::cout<<"Presentation isolation and fidelity checks passed\n";
} catch (const std::exception& e) {
    std::cerr<<e.what()<<'\n';
    return 1;
}
