---
name: work-file-verification
description: 在 DimensionAgent Work 排查代码、修改多个文件、处理并发冲突或中断后续做时使用。按实际文件版本写入，复测并绑定本次验收凭据。
---

## 内置 API

1. 核实项目根和用户要求。项目用 `scope=project`，独立成果用 `scope=task`。用 `grep_files` 定位，独立的 `read_file` 可以同批提交，保留每份文件的 sha256。
2. 一处替换用 `edit_file` 的 path、target、replacement、expectedSha256。多处改动可用 `apply_patch`，同一作用域、相对路径，先读全部已有文件。每块选择能唯一定位的上下文。示例只展示格式。

```diff
*** Begin Patch
*** Update File: src/example.js
@@
 export function total(items) {
-  return items.length;
+  return items.reduce((sum, item) => sum + item.quantity, 0);
 }
*** End Patch
```

3. 遇到版本冲突，先核对回执列出的已写文件，重读冲突文件，保留其他人的修改，只重做尚未落盘的部分。超时先用 `work_call_status` 和读回结果确认状态。
4. 用 `work_project_checks` 空参数发现检查，按返回的 id 逐项执行，查看 passed、失败、跳过和空测。修复或再改文件后，在同目录按原 id 复测。长日志按 logId 和 keyword 或 line 回查。其他命令用 `work_log_lookup` 查调用 ID。核实最终成果可用 `verify_file`。通过后用 `task_finish` 提交 summary 和 deliveryMode，自动绑定本轮核验凭据。仅在需要指定部分凭据时，逐字复制对应的 evidenceCallId，注意大小写。
5. 阶段结束时调用 `work_save_progress`，填 completed、next 和已成功的 evidenceCallIds。中断或压缩后用 `work_read_progress` 取回，先复核文件版本和待办。

## CLI 兼容

仅在接口已提供这些工具时，用 `work_read_batch` 读文件并保留 ref 和修订。单处替换可用 `work_edit_ref` 的 ref、old_string、new_string。使用 `work_edit_verified` 时带上 expected_revision 和 run_id。同一次编辑重试复用原参数与编号。写入超时用 `work_edit_status` 查询，running 或 unrecorded 时先读回。用 `work_checkpoint` 记录阶段，空参数取回。
