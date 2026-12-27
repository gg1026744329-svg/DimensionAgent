# DimensionAgent

DimensionAgent 是一款 Windows 桌面客户端。你可以在 Chat 跟角色聊日常，在伙伴里查资料、算预算、整理待办，也可以到 Work 里让模型读代码、修改文件、运行测试。各个角色都可以使用你配置的模型。

[下载 Windows x64 安装包 (v0.7.38)](https://github.com/gg1026744329-svg/DimensionAgent/releases/download/v0.7.38/DimensionAgent-0.7.38-Windows-x64-Setup.exe) · [扩展、发布说明与校验文件](https://github.com/gg1026744329-svg/DimensionAgent/releases/tag/v0.7.38) · [国内下载页（版本以页面为准）](https://www.lzum1guce.cn/downloads/)

## v0.7.38

本版把伙伴放进了侧栏。点左上角的角色名切换伙伴，就能回到各自的对话和草稿。你可以让伙伴查一份资料、核对一笔钱，或请它读懂 Work 的进度，再决定下一步交给 Work 做什么。

- **伙伴**新增 9 项日常技能。点击输入框旁的「＋」，选择「选用技能」，就能安排一天、整理待办、倒推日期、比价分摊、准备出行、拟回复、核对资料、对照文件或整理工作交接。切换技能时会保留你已编辑的文字。
- **Chat** 改进了单聊与群聊的轮次衔接、记忆归属和历史恢复。你可以在记忆面板核对角色记住的内容。
- **Work** 改进了任务续接、工具回执和交付核对。技能选择器支持查找内置技能和项目技能，已配置的 Codex 技能和插件按实际可用情况显示。
- **小窗**保留输入框和未发草稿。按 `Ctrl+Shift+K` 打开伙伴快捷聊天，查完进度可以回到原任务。

## v0.7.37

在 Work 输入 `/ratkinforgame` 或点击输入框旁的「＋」进入游戏测试。可选开启按键记录，标记问题后按操作、画面、日志和硬件读数同步回查。新增逐帧定位、复核草稿、后台导出与跨版本回归。默认在本机保存。详情请看[本版说明](https://github.com/gg1026744329-svg/DimensionAgent/releases/tag/v0.7.37)。

## v0.7.36

Windows 主程序默认只提供应用内对话。需要 QQ / TIM 和 OneBot 时，从同版发布页下载 QQ 扩展 ZIP，解压后关闭客户端，双击「添加扩展.cmd」，完成后重新打开客户端。鼠族资源仍内置，另提供独立资源包。

## v0.7.35

新增附件内容读取，供 Work、桌宠旁聊、单聊和群聊按会话权限查阅；改进浏览器会话恢复、附件交互与桌宠翻译状态的保留。Windows 安装包内含鼠族资源，另提供独立扩展包。

## v0.7.34

在右侧浏览器点击「接管此页」即可操作代理正在使用的 WebView2 页面，保留表单和滚动位置。完成后点击「交还代理」。此版本保留 v0.7.33 的鼠族扩展。

## v0.7.33

Work 支持 Ratkin 多代理协作、任务交接和按 API 线路设置每个模型的上下文窗口。默认模型窗口、线路声明及自定义容量在上下文面板中分别显示。顾问桌宠进出鼠群时使用双向传送动画，支持减少动态效果。Windows 安装包已集成鼠族扩展。单独的资源包可在本版 Release 下载，源码仓库提供加载与渲染代码，游戏与 Mod 素材保留原作者权利。

## v0.7.32 的工作环境

Work 任务默认直接调用 Windows 本机已安装的 CLI（Codex、Claude Code、Gemini CLI、Kimi Code、DeepSeek Harness、Hermes 等）在选定项目目录中执行，并取消单次长任务的默认超时截断。网页读取改由内置 WebView2 浏览引擎提供，不再强制依赖 WSL 网页沙盒；界面支持中英双语一键切换、`Ctrl+K` 命令面板与桌宠只读状态陪伴。执行策略可在「客户端设置 → 工坊 CLI 与沙盒」中调整。

## 伙伴 · 日常咨询与工作交接

从左侧「伙伴」进入。不同伙伴分别保留对话和未发草稿，普通聊天不会在 Work 创建新任务。可以先按 `Ctrl+Shift+K` 打开快捷聊天，再回到工作区继续编辑。

- **查资料或比价**时，先在设置里启用搜索源。输入框旁的「＋」里有「选用技能」和「本机密码库」。付款在商家页面完成，密码请在独立窗口里管理。
- **换人看进度**时，用「查看伙伴的任务」选中要讨论的工作，或选择一段原文交给另一位伙伴。你可以让它解释报错或拟下一步的工作草稿。核对后再从 Work 发送。
- **留住结果**时，可以收藏消息、整理清单。选中需要的条目，修改后保存。

## Chat · 和八位角色一起聊天

首次打开会看到 **DeepSeek、GPT、Claude、GLM、Grok、Gemini、Kimi、Qwen**，以及一个空的「AI 娘茶话会」。每位角色都有自己的人设、说话风格和立绘。实际生成回复的模型由你配置，同一个模型也可以扮演不同角色。

单聊时，可以切到沉浸模式，跟着立绘和对白框逐句阅读。群聊时，可以让几位角色各自出主意，再把想法整理成共同的决定。第一次试用，可以在茶话会发一句：

> 周末去露营，每个人只能带一样东西。你们各带什么？最后一起列一份清单。

角色记忆让对话可以接续之前的话题。想听角色说话时，可以再连接自己的 Breeze 语音服务。[查看内置角色设定](include/dimension/default_roster.hpp)

## Work · 把项目交给角色协作

在 Work 里点「新建任务」，选好项目目录和执行模型，写下要求后发送。主会话可以使用你配置的 API，也可以连接本机已安装并登录的 CLI。使用蓝图时，可以先核对成员、分工与验收条件，再开始执行。涉及工具权限的操作遵循当前设置。

选择一个本地项目目录，就能在 Windows 原生工位里给角色派活。可以从一个只读任务开始：

> 帮我找出项目的启动入口和测试命令，告诉我它们分别在哪个文件里，先不要改代码。

- **单人工作**：让一个角色读取项目、编辑文件或运行命令，在客户端查看进度和改动。
- **群聊分工**：让一位成员排查启动问题，另一位检查测试覆盖。群主会先汇报职责、模型和选择理由，再派发任务。模型池由你勾选，可以包含 API 模型和本机 CLI 型号。
- **CLI 与 GitHub**：已安装并登录的 Kimi Code、DeepSeek Harness、Codex、Claude Code 等可以参与执行。在「扩展中枢 → GitHub 连接」确认账号和仓库权限后，可以让成员查 Issue、创建 PR 或核对 CI。

## 第一次使用

1. 在 Windows 10/11 x64 上安装客户端。缺少 WebView2 的电脑首次安装需要联网。当前已发布安装包未签名，Windows 可能显示 SmartScreen 提示。
2. 从开始菜单打开 DimensionAgent，在模型设置中填写自己的服务地址、模型名和密钥。选一个角色发出第一条消息，或进入「AI 娘茶话会」开始群聊。
3. 需要编程协作时，再选择项目目录和 Work 工位。外部 CLI、GitHub、外部 MCP 扩展和语音服务按需配置。

新安装从空白聊天记录开始。模型调用使用你自己的账号和配额，安装包不含开发者的密钥、聊天记录或个人工作区。

## 在 Windows 上从源码运行

准备 Windows 10/11 x64、Visual Studio 2022 Build Tools 的「使用 C++ 的桌面开发」和 Windows SDK，以及 CMake 3.24 或更新版本、Ninja、Node.js 22 或更新版本（含 npm）和 Microsoft Edge WebView2 Evergreen Runtime。在 **x64 Native Tools Command Prompt for VS 2022** 中进入仓库根目录，执行以下命令。

```bat
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build --target DImensionagent DImensionagent-native
npm ci --prefix runtime --ignore-scripts
powershell -NoProfile -File tools/start-client.ps1
```

启动脚本首次从微软的 NuGet 包获取固定版本的 x64 WebView2Loader.dll 并核对 SHA-256。在离线环境中，可通过 `-LoaderPath` 提供相同版本的 DLL。WebView2 SDK 头文件和声明位于 `third_party/webview2`。开发版的账号配置、聊天记录、记忆和浏览器缓存保存在已加入 Git 忽略列表的 `.local-client/` 中。

**运行基础测试**

```bat
cmake --build build --target json_test scheduler_test model_test runs_test
ctest --test-dir build --output-on-failure -R "^(json|scheduler|model|runs)$"
```

## 目录

| 路径 | 内容 |
| --- | --- |
| `src/`、`include/` | C++ 桌面宿主、后端、角色数据模型、任务和工具执行 |
| `ui/` | WebView2 前端、默认角色头像、立绘及其他界面资源 |
| `runtime/` | Node 插件宿主、CLI 桥接、浏览工具及 npm 依赖锁 |
| `linux/` | 可选 WSL 助手源码、脚本和运行环境说明 |
| `tests/` | C++ 单元测试与集成测试；部分集成测试要求额外运行时、沙盒或测试夹具 |

桌面聊天和 Windows 本机 Work 可以独立运行。构建 Windows 目标不会自动安装 WSL 发行版、第三方 CLI 或语音服务。需要沙盒时，参阅 `linux/README.txt` 并配置对应环境。

## 许可及署名

原创程序代码沿用项目根目录的 [MIT License](LICENSE)。改编的前端组件保留上游许可与署名，见 [前端第三方声明](ui/THIRD_PARTY_NOTICES.txt) 和 `ui/LICENSES/`。WebView2 SDK 头文件附带微软的 LICENSE 和 NOTICE。第三方依赖按各自许可使用。

部分角色素材由 AI 制作。安装包与鼠族资源包中的游戏和 Mod 素材保留原作者权利，不适用客户端源码许可证。
