---
name: work-file-verification
description: 在 DimensionAgent Work 中批读文本，按已观察到的修订精确编辑，核验并在长任务中保存进度。
---

先用 `work_read_batch` 读取相关文件。保留每个路径返回的短编号 `ref` 和修订。单文件精确替换可向 `work_edit_ref` 传 `ref`、`old_string`、`new_string`。
需要修改时，给 `work_edit_verified` 传入路径、旧文本、新文本、刚才的 `expected_revision` 和本次编辑的 `run_id`。遇到版本冲突先重读。重试同一次编辑时沿用原参数和编号。
用 Work 内置的 `verify_file` 验收最终文件，按任务要求运行检查。将验收产生的调用 ID 交给 `task_finish`。
跨阶段工作时用 `work_save_progress` 保存已完成事项、下一步和成功调用的 ID。重启或压缩后用 `work_read_progress` 取回它们。

每个阶段保存已完成事项、验收命令、收据编号及下一步。CLI 可用 work_checkpoint 保存阶段，用空参数取回。压缩或中断后先核对收据和当前版本，再继续待办。修改超时用 work_edit_status 检查 run_id，running 或 unrecorded 时先读回文件。长构建日志用 work_log_lookup 按作业编号、关键词、起始行分页回查。
