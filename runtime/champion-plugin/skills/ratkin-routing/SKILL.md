---
name: ratkin-routing
description: 在 DimensionAgent Work 中预览或招募鼠族成员，按分工和可比较的能力证据从用户允许的模型池派工。
---

用 `Ratkin(action='add')` 招募成员。为每份任务写清交付物，用 `specialty` 标记主要专长。批量招募时，把共同背景放在 `brief`，把具体分工和专长放在各个 `tasks` 对象里。单人派工可直接写 `brief`。

明确依赖某个工具时，用 `requiredTools` 列出必需的客户端工具名，例如 `{"task":"核对配置文件","requiredTools":["read_file"]}`。外层列表是默认值，分工内列表完整替换它。预览和招募都会核对成员实际获授的工具。只读成员不能写文件，主会话插件也不会自动交给成员。若工具不可用，让有该工具的主会话完成对应步骤，再把结果交给成员分析。不要仅为通过检查删掉必要条件。预检只验证工具清单，实际执行仍需核对回执。

优先选和交付物相符的评测。省略评测字段时客户端会尝试推断。明确知道公开评测不适用时，用 `benchmarkCategory: "none"`，让客户端根据设置中的专长和分配偏好选模型。批次各项使用同一评测时才在外层设置评测字段。分工自己给出评测分类或分项时，两项都以该分工为准。

| 交付物 | 专长和评测 |
| --- | --- |
| JavaScript、TypeScript 或 Python 仓库的实现、调试、审查、测试 | `frontend`、`backend`、`debugging`、`review` 或 `testing`。填写 `benchmarkTask: "javascript"`、`"typescript"` 或 `"python"`，自动对应 `Agentic Coding`。 |
| C++、Go、Rust 等仓库，原生桌面环境，设计稿或视觉验收 | 按交付物填写工程专长，评测设为 `none`。 |
| 独立算法或代码生成 | `Coding`。 |
| 逻辑规划、数学证明 | 规划用 `planning` 和 `Reasoning`。数学证明用 `Mathematics`。 |
| 表格连接、表格格式转换 | `data` 和 `Data Analysis`。表格连接用 `benchmarkTask: "tablejoin"`，CSV、JSON 等表格格式互转用 `benchmarkTask: "tablereformat"`。 |
| 语言理解、按格式改写 | `writing`。语言理解用 `Language`，按格式改写用 `IF`。 |
| 搜集资料和核对引用、开放式写作 | `research` 或 `writing`，评测设为 `none`。 |
| 一般重复任务 | `routine`。 |

客户端只从设置已勾选、当前环境可运行且未设为手动专用的路线中挑选。先匹配用户标注的专长。在同等专长下，质量优先比较评测，均衡模式用成本打破同分，省费用先比较成本档。其余并列时按池顺序。评测先看分项，覆盖不足时用分类。每一级至少需要两个不同评测型号的同版成绩才能参与排序，同一型号的多个别名共用一份成绩。`benchmarkApplied` 表示同版成绩是否参与排序。接口别名可在设置绑定到已核实的同版本、同思考档评测型号。在「扩展中枢 → 模型路由」点「刷新模型」更新榜单。

需要解释选型或先检查大批派工时，可将同样的任务参数交给 `Ratkin(action='preview')`。它返回每项的 `modelRoute`。`add` 使用当时的允许池重新核对，实际调用的接口、型号、评测分项和来源以派工回执为准。已有成员续做时沿用原路线，移出允许池或设为手动专用后须重新派工。

成员开工前首次 Work API 请求被接口明确拒绝，或确认请求未发出时，客户端可按原分工从允许池另选一个 API 模型。用 `status` 或 `history` 查看改派后的 `modelRoute`。成员返回过结果或执行过工具后，遇到接口故障时以已有交接为依据，核对成果再安排剩余工作。

若无可自动调用的条目，告诉用户到模型设置的允许池勾选可用条目。需要另一种专长时，可另招一名成员。

大批派工前可用 `Ratkin(action='status')` 查看 `available_threads`。批次超过容量、名称重复或评测分类无效时，修正整批参数再提交。若创建工作目录等环节中途失败，以回执 `added` 接续已启动成员，仅针对 `not_started` 重派。

等一名成员交接时，向 `Ratkin(action='wait')` 传入派工返回的 `agent_id`。多人用 `names`，全员用 `until='handoff'`。只等进度用 `until='event'`。收到留言或超时时，先看 `pending_members`，再等未结束的成员。`settled` 只表示工作结束，是否成功要看成员状态和交接回执。用户指定入口时，主会话沿入口和必要依赖核查，避免读取同目录的无关文件。

重启后先用 `Ratkin(action='history')` 找回本任务成员的交接。`unfinished` 里也可能已经有成功写入或核验的回执。按回执中的路径检查磁盘，再派剩余工作。`unsettled_call` 表示只记录了开始，须先核对该操作是否已生效。翻页用返回的 `next_after_seq` 和同一 `through_seq`。

自动派工读取 LiveBench 同版分类和成绩。校准本客户端时，SWE-bench Verified 用于参考仓库问题验收，SWE-bench Multilingual 和 Aider Polyglot 用于参考跨语言评测，Berkeley BFCL 用于参考工具选择和多轮参数，Terminal-Bench 2.0 用于参考终端交付。各榜单的任务、计分口径和代理工具环境各有条件。固定项目初态、接口、型号、思考档、工具和重试条件，记录首次通过、工具错误和耗时。 [LiveBench](https://github.com/LiveBench/LiveBench.github.io/tree/main/public) · [SWE-bench Verified](https://www.swebench.com/verified.html) · [SWE-bench Multilingual](https://www.swebench.com/multilingual.html) · [Aider Polyglot](https://aider.chat/docs/leaderboards/) · [Berkeley BFCL](https://gorilla.cs.berkeley.edu/leaderboard.html) · [Terminal-Bench 2.0](https://www.tbench.ai/leaderboard/terminal-bench/2.0)
