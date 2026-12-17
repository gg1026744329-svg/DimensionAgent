"""Run the installed gateway with Work-specific checks before tool dispatch."""
import json
import os
import stat
import runpy
from contextvars import ContextVar
from functools import wraps
from typing import NamedTuple
import re

FAILED = frozenset({
    "error", "error_finish", "failed", "failure", "abort", "aborted", "cancelled",
    "canceled", "insufficient_system_resource", "timeout", "incomplete", "server_error",
})


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate key")
        result[key] = value
    return result


def reject_constant(_):
    raise ValueError("invalid JSON number")


def bridge_problem(args):
    """Preflight Hermes deferred envelopes, including legacy single and string forms."""
    entries = args.get("calls")
    if entries is not None and ("name" in args or "arguments" in args):
        return "tool_call 不能混用 calls 数组和顶层 name、arguments，请只选择一种格式"
    if entries is None:
        entries = [args]
    if isinstance(entries, str):
        try:
            entries = json.loads(entries, object_pairs_hook=unique_object, parse_constant=reject_constant)
        except (ValueError, RecursionError):
            return "tool_call.calls needs complete JSON with unique keys"
    if isinstance(entries, dict):
        entries = [entries]
    if not isinstance(entries, list) or not entries:
        return "tool_call.calls needs a nonempty array of {name, arguments}"
    for index, item in enumerate(entries):
        path = f"tool_call.calls[{index}]"
        if not isinstance(item, dict):
            return path + " needs an object with name and arguments"
        name = item.get("name")
        if not isinstance(name, str) or not name.strip():
            return path + ".name 缺少工具名，使用 tool_search 返回的完整名称。arguments.name 是业务参数，不能替代工具名"
        if name.strip() in {"tool_call", "tool_search", "tool_describe"}:
            return path + ".name 请直接调用检索工具，不要嵌套工具桥"
        params = item.get("arguments")
        if params is None or (isinstance(params, str) and not params.strip()):
            continue  # Hermes accepts empty arguments for parameterless tools.
        if isinstance(params, str):
            try:
                params = json.loads(params, object_pairs_hook=unique_object, parse_constant=reject_constant)
            except (ValueError, RecursionError):
                return path + ".arguments needs complete JSON with unique keys"
        if not isinstance(params, dict):
            return path + ".arguments needs a JSON object"
    if len(entries) > 1 and any(
            re.fullmatch(r"(?:mcp__editor_dimension_[\w-]+__(?:[\w-]+)|Ratkin|work_project_checks)",
                         item["name"].strip()) for item in entries):
        return "tool_call.calls 中本地 Work 工具只能单独调用，不能和其他工具合并在同一数组"
    return None


def bridge_menu(tools):
    """Clarify the two name fields without changing shared schemas or dispatch."""
    if not isinstance(tools, list):
        return tools
    for index, item in enumerate(tools):
        fn = item.get("function") if isinstance(item, dict) else None
        if isinstance(fn, dict) and fn.get("name") == "tool_call":
            note = (" 本地 Work 工具每次 calls 只放一项。多个工具请分开调用，只有连接器支持合批。"
                    "调用 work_project_checks 时不要在同一数组追加鼠族状态查询。"
                    "calls[i].name 必填，复制 tool_search 返回的完整工具名。"
                    '先写外层工具名，再写参数，结构为 {"calls":[{"name":"完整工具名","arguments":{}}]}。'
                    "派工时成员名放在 calls[i].arguments.name，两个 name 都要保留。")
            if note in (fn.get("description") or ""):
                return tools
            description = (fn.get("description") or "").replace(
                "batch independent calls; results come back in order", "batch only independent connector calls")
            updated = dict(item, function=dict(fn, description=description + note))
            return [*tools[:index], updated, *tools[index+1:]]
    return tools


def invalid_batch(calls):
    """Validate the whole provider batch before Hermes starts any tool."""
    seen = set()
    for index, call in enumerate(calls, 1):
        identity = getattr(call, "id", None)
        fn = getattr(call, "function", None)
        name = getattr(fn, "name", None)
        if not isinstance(identity, str) or not identity.strip() or identity in seen:
            return f"Tool call #{index} needs a distinct nonempty call ID"
        seen.add(identity)
        if not isinstance(name, str) or not name.strip():
            return f"Tool call #{index} needs a function name"
        if getattr(fn, "args_repaired", False) is True:
            return f"Tool call #{index} required argument repair"
        args = getattr(fn, "arguments", None)
        if isinstance(args, str):
            try:
                args = json.loads(args, object_pairs_hook=unique_object, parse_constant=reject_constant)
            except (ValueError, RecursionError):
                return f"Tool call #{index} needs complete JSON with unique keys"
        if not isinstance(args, dict):
            return f"Tool call #{index} needs a JSON object"
        if name == "tool_call":
            problem = bridge_problem(args)
            if problem:
                return f"Tool call #{index}: {problem}"
    return None


def install_checkpoint_scope(manager, work_session, session_cwd):
    """Keep automatic file checkpoints inside this Work session's project.

    A project marker or an existing checkpoint ledger in a parent can cause
    the default lookup to snapshot sibling projects. Retain the native choice
    for nested repositories and for other clients or explicit external files.
    """
    cls = getattr(manager, "CheckpointManager", None)
    resolve = getattr(cls, "get_working_dir_for_path", None)
    if not callable(resolve) or getattr(resolve, "_dimension_scope", False):
        return

    @wraps(resolve)
    def bounded(self, file_path):
        selected = resolve(self, file_path)
        if not work_session():
            return selected
        try:
            cwd = session_cwd()
            if not cwd or not os.path.isabs(cwd) or not os.path.isabs(selected) or not os.path.isabs(file_path):
                return selected
            project = os.path.realpath(cwd, strict=True)
            if not os.path.isdir(project):
                return selected
            root = os.path.normcase(project)
            target = os.path.normcase(os.path.realpath(file_path))
            parent = os.path.normcase(os.path.realpath(selected))
            if (parent != root and os.path.commonpath((parent,root)) == parent
                    and os.path.commonpath((root,target)) == root):
                return project
        except (OSError, TypeError, ValueError, RuntimeError):
            pass
        return selected

    bounded._dimension_scope = True
    cls.get_working_dir_for_path = bounded


def install_checkpoint_paths(manager, work_session):
    """Use Git for Windows long paths only for this gateway's Work snapshots.

    Even short projects can fail before git init creates HEAD when the bundled
    Git template directory crosses MAX_PATH. Keep Hermes' Git selection, config
    isolation, store lock and any explicit per-process Git config intact.
    """
    select = manager.selected_git_env
    if not callable(select) or getattr(select, "_dimension_checkpoint_paths", False):
        return

    @wraps(select)
    def choose(*args, **kwargs):
        env = select(*args, **kwargs)
        if not isinstance(env, dict) or not work_session():
            return env
        # Append to a well-formed set without replacing its policy or making
        # a previously inactive slot take effect. Preserve explicit opt-outs.
        keys = {k.upper(): k for k in env if isinstance(k, str)}
        if len(keys) != len(env) or "GIT_CONFIG_PARAMETERS" in keys:
            return env
        count_key = keys.get("GIT_CONFIG_COUNT", "GIT_CONFIG_COUNT")
        raw = env.get(count_key, "0")
        if not isinstance(raw, str) or not re.fullmatch(r"0|[1-9][0-9]{0,3}", raw):
            return env
        count = int(raw)
        if count >= 4096 or f"GIT_CONFIG_KEY_{count}" in keys or f"GIT_CONFIG_VALUE_{count}" in keys:
            return env
        for i in range(count):
            key, val = keys.get(f"GIT_CONFIG_KEY_{i}"), keys.get(f"GIT_CONFIG_VALUE_{i}")
            if not key or not val or not isinstance(env[key], str) or env[key].lower() == "core.longpaths":
                return env
        return {**env, count_key: str(count + 1), f"GIT_CONFIG_KEY_{count}": "core.longpaths",
                f"GIT_CONFIG_VALUE_{count}": "true"}

    choose._dimension_checkpoint_paths = True
    manager.selected_git_env = choose


def install_patch_guard(file_tools, tracker, work_session):
    """At Hermes' locked patch preflight, check every previously observed file."""
    original = file_tools._known_full_content_sha256

    def checked(resolved_paths, task_id):
        if not work_session():
            return original(resolved_paths, task_id)
        paths = tuple(resolved_paths)
        with tracker._read_tracker_lock:
            data = tracker._read_tracker.get(task_id) or {}
            full = data.get("full_write_baselines", {})
            coverage = data.get("read_coverage", {})
            own = data.get("blind_patches", {})
            observed = {}
            for path in {str(p) for p in paths if p}:
                version = full.get(path) or coverage.get(path, {}).get("version")
                if version or path in own:
                    observed[path] = (version, own.get(path))
        known = original(paths, task_id)
        for path, (version, written) in observed.items():
            if path in known:
                continue
            current = tracker._file_version(path)
            if current and (version == current or written == current[-1].hex()):
                continue
            raise ValueError(f"Patch not applied: {path} changed since the last read or write. "
                             "Use read_file again, preserve other edits and rebuild the patch from the current text.")
        return known

    file_tools._known_full_content_sha256 = checked


def review_object(value):
    if isinstance(value, str) and len(value) <= 65536:
        try:
            value = json.loads(value, object_pairs_hook=unique_object)
        except (ValueError, RecursionError):
            return {}
    return value if isinstance(value, dict) else {}


def js_test_command(command):
    return re.match(r"^\s*(?:node(?:\.exe)?\s+--test|(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:run\s+)?test|(?:npx(?:\.cmd)?\s+)?(?:jest|vitest)(?:\.cmd)?)(?:\s|$)",command,re.I)


def js_test_reports(output):
    for raw in output.splitlines():
        line = raw.strip()
        jest = re.fullmatch(r"(Test Suites|Tests):\s+(?:(.+),\s+)?(\d{1,9}) total",line)
        row = jest or re.fullmatch(r"(Test Files|Tests)\s+(.+)\s+\((\d{1,9})\)",line)
        if not row:
            continue
        counts = {}
        for item in re.split(r",\s*" if jest else r"\s*\|\s*",row[2]) if row[2] else []:
            part = re.fullmatch(r"(\d{1,9}) (passed|failed|skipped|todo)",item)
            if not part or part[2] in counts:
                break
            counts[part[2]] = int(part[1])
        else:
            if sum(counts.values()) == int(row[3]):
                yield row[1], counts.get("passed",0), counts.get("failed",0)


def terminal_test_gap(args, result):
    """Recognize zero-exit test commands that still lack passing evidence."""
    command, output = args.get("command"), result.get("output")
    if (result.get("error") or type(result.get("exit_code")) is not int or result["exit_code"]
            or not isinstance(command, str) or not isinstance(output, str)):
        return None
    output = re.sub(r"\x1b\[[0-9;]*m","",output)
    if js_test_command(command):
        reports = list(js_test_reports(output))
        if any(failed for _,_,failed in reports):
            return "测试报告有失败的用例或套件，请核对失败日志和外层脚本的退出码。"
        if any(kind=="Tests" and not passed for kind,passed,_ in reports):
            return "测试报告没有通过任何用例，请检查筛选和跳过条件。"
        if re.search(r"^(?:#|ℹ)\s+(?:fail|cancelled)\s+[1-9]", output, re.M):
            return "报告有失败或取消的用例，请排查脚本是否掩盖了错误。"
        if re.search(r"^(?:#|ℹ)\s+pass\s+0\s*$", output, re.M):
            return "至少一组测试没有通过任何用例。请检查筛选和跳过条件。"
    elif re.match(r"^\s*(?:python3?(?:\.exe)?\s+-m\s+)?pytest(?:\s|$)", command, re.I):
        if re.search(r"\b[1-9]\d* (?:failed|errors?)\b", output, re.I):
            return "pytest 报告有失败或错误，请检查实际测试结果。"
        if not re.search(r"\b[1-9]\d* passed\b", output) and re.search(
                r"\b(?:[1-9]\d* (?:skipped|deselected)|no tests ran)\b", output):
            return "pytest 没有通过任何用例，请核对筛选、跳过条件和用例路径。"
    elif re.match(r"^\s*python3?(?:\.exe)?\s+-m\s+unittest\b", command, re.I):
        if re.search(r"^FAILED \((?:failures|errors|unexpected successes)=\d+",output,re.M):
            return "unittest 报告失败，请检查失败详情和外层脚本的退出码。"
        for total, skipped in re.findall(
                r"^Ran (\d{1,9}) tests? in [^\n]+\n\s*OK(?: \(skipped=(\d{1,9})\))?\s*$", output, re.M):
            if int(total) <= int(skipped or 0):
                return "unittest 没有运行有效用例，请检查发现路径和跳过条件。"
    return None


def passed_check(name, args, result):
    if result.get("error"):
        return False
    if name.split("__")[-1] == "work_project_checks":
        check = review_object(result.get("result", result))
        return (args.get("id") and args["id"] == check.get("id") and check.get("passed") is True
                and check.get("status") == "passed" and not check.get("emptySuite"))
    if name != "terminal" or type(result.get("exit_code")) is not int or result["exit_code"]:
        return False
    command, output = args.get("command"), result.get("output")
    if not isinstance(command, str) or not isinstance(output, str):
        return False
    output = re.sub(r"\x1b\[[0-9;]*m","",output)
    if js_test_command(command):
        reports = list(js_test_reports(output))
        if reports:
            return not terminal_test_gap(args,result) and any(kind=="Tests" and n for kind,n,_ in reports)
        return bool(re.search(r"^(?:#|ℹ)\s+pass\s+[1-9]\d*\s*$", output, re.M)
                    and not re.search(r"^(?:#|ℹ)\s+(?:fail|cancelled)\s+[1-9]", output, re.M))
    if re.match(r"^\s*(?:python[3]?(?:\.exe)?\s+-m\s+)?pytest(?:\s|$)", command):
        return bool(re.search(r"\b[1-9]\d* passed\b", output))
    return bool(re.match(r"^\s*python3?\s+-m\s+unittest\b", command)
                and re.search(r"^Ran [1-9]\d* tests? .*\s+OK\b", output, re.M))


def sparse_array_review(content):
    """Target the current user's JS array contract, never tool output or older turns."""
    if isinstance(content,list):
        content = "\n".join(x["text"] for x in content if isinstance(x,dict) and isinstance(x.get("text"),str))
    return isinstance(content,str) and re.search(r"稀疏数组|数组空位|\bsparse arrays?\b|\barray holes?\b",content,re.I) is not None


def review_after_write(messages):
    # Only annotate the provider's send copy, keeping the actual receipt intact.
    if not isinstance(messages, list):
        return
    calls, passed = {}, False
    first = next((i for i in range(len(messages)-1, -1, -1)
                  if isinstance(messages[i], dict) and messages[i].get("role") == "user"), -1)
    sparse = first >= 0 and sparse_array_review(messages[first].get("content"))
    for i in range(first+1, len(messages)):
        msg = messages[i]
        if not isinstance(msg, dict):
            continue
        if msg.get("role") == "assistant":
            batch = msg.get("tool_calls")
            calls = {c["id"]: review_object(c.get("function")) for c in batch
                     if isinstance(c, dict) and isinstance(c.get("id"), str)} if isinstance(batch, list) else {}
        elif msg.get("role") == "tool" and isinstance(msg.get("tool_call_id"), str):
            fn = calls.pop(msg["tool_call_id"], {})
            name = fn.get("name")
            if not isinstance(name, str) or not isinstance(msg.get("content"), str):
                continue
            result = review_object(msg["content"])
            args = review_object(fn.get("arguments"))
            gap = terminal_test_gap(args, result) if name == "terminal" else None
            if gap:
                hint = "退出码为 0 仍不足以证明测试通过。" + gap + "请补验后再交付，不要修改测试来绕过检查。"
                messages[i] = dict(msg, content=json.dumps(dict(result, dimension_review=hint), ensure_ascii=False))
                passed = False
            elif passed_check(name, args, result):
                passed = True
            elif ((passed or sparse) and name in ("write_file", "patch", "edit_file") and not result.get("error")
                  and not result.get("exit_code") and result.get("verified") is not False
                  and result.get("success") is not False
                  and (result.get("verified") is True or result.get("success") is True)):
                hint = "检查后又有文件写入。请在交付前复测受影响的项目，不能用改动前的结果证明当前版本通过。" if passed else ""
                if sparse and re.search(r"\.[cm]?[jt]sx?$",str(args.get("path") or args.get("file_path") or ""),re.I):
                    sparse = False
                    hint += ("按稀疏数组要求直接验证每层数组，包括嵌套元组。用合法样本的副本 a，把一个合法元素移到局部原型："
                             "const v=a[i]; delete a[i]; Object.setPrototypeOf(a,Object.assign(Object.create(Array.prototype),{[i]:v})); "
                             "不要改全局原型。此时 i in a 为真、a[i] 类型也正确，但仍是空位。"
                             "若要求拒绝空位，每层都需逐索引用 Object.hasOwn 检查。JSON 往返会破坏此反例。")
                if not hint:
                    continue
                messages[i] = dict(msg, content=json.dumps(dict(result, dimension_review=hint), ensure_ascii=False))
                passed = False


REVIEW_TAGS = ("【只读复核】", "[Read-only review]")
REVIEW_ERROR = "本轮只读复核。只能用项目内相对路径 read_file、search_files 和 Ratkin 的 action=history。查找候选路径时用 search_files，target=files，path=.，pattern=*.扩展名。禁止运行脚本、项目检查、写入或派工"


class WorkBoundary(NamedTuple):
    agent_id: int
    allowed: frozenset
    task_id: object
    create_only: bool
    targets: set
    read_only: bool = False
    menu_names: frozenset = frozenset()
    history_name: str = ""


REVIEW_NOTE = ("DimensionAgent Work 桌面会话。本轮仅做只读复核。按本次工具菜单查交接和现状，不派工、不执行脚本。"
               "recorded_bytes 是交接时大小，current_bytes 才是这次核对的大小。历史读取只说明当时状态。"
               "查到 file_state=changed 的项目文件后，先用 read_file 重新读取。compare_path 只比对内容，不能代替本轮重读。"
               "原路径找不到就用 search_files 在项目内搜索。"
               "用 Ratkin 的 history 和 handoff_seq 核对交接，候选文件用 compare_path 比对。"
               "相同仅说明内容一致，不证明改名。不能查证的部分如实说明。")


def review_request(kwargs, ephemeral):
    """Replace only our own generic Work guidance on the outgoing copy for this turn."""
    marker = "DimensionAgent Work 桌面会话。编辑已有源码时，"
    _, found, suffix = (ephemeral or "").rpartition(marker)
    old = found + suffix if found else ""
    def content(value):
        if isinstance(value, str):
            return value.replace(old, REVIEW_NOTE, 1) if old and old in value else value
        if isinstance(value, list):
            return [dict(block, text=content(block["text"])) if isinstance(block,dict)
                    and isinstance(block.get("text"),str) else block for block in value]
        return value
    if "system_message" in kwargs:
        kwargs["system_message"] = content(kwargs["system_message"])
    messages = kwargs.get("api_messages")
    if not isinstance(messages,list):
        return
    copied = [dict(msg,content=content(msg["content"])) if isinstance(msg,dict)
              and msg.get("role")=="system" and "content" in msg else msg for msg in messages]
    # Keep tool-call pairs in order but never present old file bodies as this
    # turn's reads. Only mask historical file lookups on the outbound copy.
    last_user = next((i for i in range(len(copied)-1,-1,-1) if isinstance(copied[i],dict) and
                      copied[i].get("role")=="user" and read_only_review(copied[i].get("content"))), -1)
    lookups = set()
    for i in range(last_user):
        msg=copied[i]
        if not isinstance(msg,dict):
            continue
        if msg.get("role")=="assistant":
            batch=msg.get("tool_calls")
            lookups={call["id"] for call in batch if isinstance(call,dict) and isinstance(call.get("id"),str)
                     and review_object(call.get("function")).get("name") in ("read_file","search_files")
                     } if isinstance(batch,list) else set()
        elif msg.get("role")=="tool" and isinstance(msg.get("tool_call_id"),str) and msg["tool_call_id"] in lookups:
            copied[i]=dict(msg,content='{"historical":true,"note":"这是上次查询。复核现状请在本轮重新读取。"}')
    # Older stored sessions may have a different note. Do not remove any of
    # their prompt text unless it matches the client overlay exactly.
    for msg in copied:
        if isinstance(msg,dict) and msg.get("role")=="system" and isinstance(msg.get("content"),str):
            if REVIEW_NOTE not in msg["content"]:
                msg["content"] += "\n"+REVIEW_NOTE
            break
    kwargs["api_messages"] = copied


def read_only_review(message):
    """Honor an explicit review line in this user turn, including inserted drafts."""
    if isinstance(message, list):
        return any(read_only_review(m.get("text")) for m in message if isinstance(m, dict))
    return isinstance(message, str) and any(line.lstrip().startswith(REVIEW_TAGS) for line in message.splitlines())


SCOPE_TAG = "【补做可写文件】"
SCOPE_ERROR = "超出补做范围。只可用 write_file 写清单中的文件，核对用 read_file 或单独的 sha256sum，不能清理其他文件"
LEAF = re.compile(r"[^\W.][\w.-]{0,110}\.[a-zA-Z0-9]{1,12}")


def repair_scope(message):
    """Read a user-visible boundary from the current Work request only."""
    if isinstance(message, list):
        message = "\n".join(item.get("text") for item in message
                            if isinstance(item,dict) and isinstance(item.get("text"),str))
    if not isinstance(message, str) or SCOPE_TAG not in message:
        return None
    declarations = [line[len(SCOPE_TAG):] for line in message.splitlines() if line.startswith(SCOPE_TAG)]
    if not declarations:
        return None
    if len(declarations) != 1:
        return frozenset()
    try:
        names = json.loads(declarations[0])
    except (ValueError, RecursionError):
        return frozenset()
    if not isinstance(names, list) or len(names)>16 or any(
            not isinstance(name, str) or not LEAF.fullmatch(name) or
            re.match(r"(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])\.", name) for name in names):
        return frozenset()
    return frozenset(names)


CREATE_TAG = "【仅新建】"
EXISTS_ERROR = "补做目标已存在或无法确认缺失。请用 read_file 核对当前内容，保留原件，只创建其余缺失文件"


def create_only(message):
    if isinstance(message, list):
        return any(create_only(m.get("text")) for m in message if isinstance(m, dict))
    return isinstance(message, str) and any(line.startswith(CREATE_TAG) for line in message.splitlines())


def publish_new(path, content):
    """Publish complete bytes without replacing a competing directory entry."""
    import tempfile
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=os.path.dirname(path), delete=False) as out:
            temp = out.name
            out.write(content.encode("utf-8", "surrogateescape"))
        if os.name == "nt":
            os.rename(temp, path)  # Windows refuses an existing destination.
            temp = None
        else:
            os.link(temp, path)
    finally:
        if temp:
            os.unlink(temp)


def install_create_guard(operations, local_type, boundary):
    # Keep Hermes' preflight, syntax, hash, lint and telemetry. Only change
    # the final publish step for explicitly create-only Work repairs.
    atomic = operations._atomic_write

    @wraps(atomic)
    def guarded(self, path, content):
        active = boundary.get()
        if not active or not active.create_only:
            return atomic(self, path, content)
        from types import SimpleNamespace
        if not isinstance(self.env, local_type) or not os.path.isabs(path) or path not in active.targets:
            return SimpleNamespace(exit_code=1, stdout=SCOPE_ERROR)
        try:
            publish_new(path, content)
        except FileExistsError:
            return SimpleNamespace(exit_code=1, stdout=EXISTS_ERROR)
        except OSError as exc:
            return SimpleNamespace(exit_code=1, stdout=str(exc))
        return SimpleNamespace(exit_code=0, stdout="")
    operations._atomic_write = guarded


def plain_target(path):
    # Check the entry itself, not only the resolved target. Hard links can
    # refer to an unrelated output even though the spelling is permitted.
    if not path or not os.path.isabs(path):
        return False
    try:
        info = os.lstat(path)
    except FileNotFoundError:
        return True
    except (OSError,ValueError):
        return False
    return (stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and
            not getattr(info,"st_file_attributes",0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


CHECKS_NAME = re.compile(r"(?:mcp__editor_dimension_[a-zA-Z0-9_-]+__)?work_project_checks")
RATKIN_NAME = re.compile(r"(?:mcp__editor_dimension_[a-zA-Z0-9_-]+__)?Ratkin")
REPAIR_READ = frozenset(("read_file", "search_files", "tool_search", "tool_describe"))


def scoped_work_name(agent, pattern):
    """Use the same scoped, cached names Hermes checks before dispatching deferred calls."""
    try:
        from agent.tool_executor import _tool_search_scoped_names
        names=[n for n in _tool_search_scoped_names(agent) if isinstance(n,str) and pattern.fullmatch(n)]
        return names[0] if len(names)==1 else ""
    except (ImportError,AttributeError,ValueError,TypeError):
        return ""


def history_menu(item, name, bridge_name):
    # Replace the general bridge definition for this request only. In particular
    # never advertise project probes or recruitment to a read-only reviewer.
    description=("只查鼠族交接。按交接编号用 action=history 和 handoff_seq，不传成员名。"
                 "原路径无法核对时，先用 search_files 在项目内按文件名或扩展名搜索。"
                 "找到候选文件后，再传它的项目相对路径 compare_path，核对对应回执 compared_content。"
                 "内容相同不证明改名或验收。")
    def obj(fields, required):
        return {"type":"object","properties":fields,"required":required,"additionalProperties":False}
    params=obj({"action":{"type":"string","enum":["history"]},
                "handoff_seq":{"type":"integer","minimum":1},
                "compare_path":{"type":"string","minLength":1,"maxLength":1024}},["action","handoff_seq"])
    if name=="tool_call":
        inner=obj({"name":{"type":"string","enum":[bridge_name]},"arguments":params},["name","arguments"])
        params=obj({"calls":{"type":"array","items":inner,"minItems":1}},["calls"])
        description += " 每项的 name 必须用 "+bridge_name+"，查询参数放在 arguments 对象中。"
    return dict(item,function=dict(item["function"],description=description,parameters=params))


def repair_tools(tools, allowed, *, read_only=False, history_name=""):
    """Match the model's menu to the dispatch checks without mutating shared tools."""
    if not isinstance(tools, list):
        return tools
    menu = []
    direct_history = read_only and any(
        isinstance(item,dict) and RATKIN_NAME.fullmatch(str(review_object(item.get("function")).get("name","")))
        for item in tools)
    for item in tools:
        fn = item.get("function") if isinstance(item, dict) else None
        name = fn.get("name") if isinstance(fn, dict) else None
        if not isinstance(name, str):
            continue
        if read_only and (direct_history or history_name):
            if name in ("tool_search","tool_describe") or (direct_history and name=="tool_call"):
                continue
            if name=="tool_call" or RATKIN_NAME.fullmatch(name):
                menu.append(history_menu(item,name,history_name))
                continue
        if name in REPAIR_READ:
            if read_only and name in ("read_file","search_files"):
                note = "只用当前项目内的相对路径，不能查上级目录或其他位置。"
                item = dict(item,function=dict(fn,description=note+str(fn.get("description") or "")))
            menu.append(item)
            continue
        if name == "write_file" and allowed and not read_only:
            description = "仅保存本轮补做文件，path 必须用清单内的文件名。仅传 path、content。"
            props = {"path":{"type":"string","enum":sorted(allowed)}, "content":{"type":"string"}}
        elif name == "terminal" and not read_only:
            description = "仅可核对文件哈希，例如 sha256sum input.txt output.txt。只传 command，不可串联命令。"
            props = {"command":{"type":"string"}}
        elif name == "tool_call" or RATKIN_NAME.fullmatch(name):
            menu.append(dict(item,function=dict(fn,description="本轮只允许查 Ratkin 交接历史，传 action=history, handoff_seq=交接编号。发现候选文件时再传 compare_path=项目相对路径，核对 compared_content。"+str(fn.get("description") or ""))))
            continue
        else:
            continue
        schema = {"type":"object","properties":props,"required":list(props),"additionalProperties":False}
        menu.append(dict(item,function=dict(fn,description=description,parameters=schema)))
    return menu if read_only else (menu or tools)


def review_project_path(path, task_id):
    """Resolve with Hermes' own cwd, and keep review lookups inside the bound project."""
    if (not isinstance(path,str) or not path.strip() or path[0] in "/\\~" or ":" in path or "\x00" in path
            or ".." in path.replace("\\","/").split("/")):
        return False
    try:
        from tools.file_tools import _resolve_or_none
        from agent.runtime_cwd import scoped_session_cwd
        from tools.file_tools_paths import _registered_task_cwd_override
        task = task_id or "default"
        project = scoped_session_cwd() or _registered_task_cwd_override(task)
        target = _resolve_or_none(path,task)
        if not project or not target or not os.path.isabs(project) or not os.path.isabs(target):
            return False
        root = os.path.normcase(os.path.realpath(project,strict=True))
        actual = os.path.normcase(os.path.realpath(target))
        return os.path.commonpath((root,actual)) == root
    except (OSError,ImportError,TypeError,ValueError,RuntimeError):
        return False


def history_query(name, args):
    if not isinstance(name,str) or not RATKIN_NAME.fullmatch(name) or args.get("action")!="history":
        return False
    if "compare_path" in args:
        # The native history handler validates the actual project-relative path and reads
        # one bounded candidate file. It returns only the comparison, never file contents.
        return (set(args)=={"action","handoff_seq","compare_path"} and type(args["handoff_seq"]) is int
                and args["handoff_seq"]>0 and isinstance(args["compare_path"],str) and bool(args["compare_path"]))
    return set(args)<={"action","agent_id","turn","after_seq","through_seq","handoff_seq"}


def repair_allows(name, args, allowed, task_id=None, *, read_only=False):
    if read_only and name in ("read_file","search_files"):
        return review_project_path(args.get("path","." if name=="search_files" else None), task_id)
    if read_only and name in ("tool_search","tool_describe"):
        # Legacy sessions without a resolved bridge may need Ratkin discovery.
        if name=="tool_search":
            return args=={"queries":["Ratkin"]}
        names = args.get("names")
        return (set(args)=={"names"} and isinstance(names,list) and len(names)==1 and
                isinstance(names[0],str) and bool(RATKIN_NAME.fullmatch(names[0])))
    if name in REPAIR_READ:
        return True
    if read_only and name != "tool_call":
        return history_query(name, args)
    if name == "write_file":
        if not (set(args)=={"path","content"} and isinstance(args["content"],str)
                and isinstance(args["path"],str) and args["path"] in allowed):
            return False
        try:
            from tools.file_tools import _resolve_or_none
            return plain_target(_resolve_or_none(args["path"], task_id or "default", entry=True))
        except (ImportError, TypeError, OSError, ValueError):
            return False
    if name == "terminal":
        # No shell composition, options, redirection or path substitution.
        return (set(args)=={"command"} and isinstance(args["command"],str) and
                bool(re.fullmatch(r"sha256sum(?: [a-zA-Z0-9_][a-zA-Z0-9_.-]{0,126}){1,8}",args["command"])))
    if name == "tool_call":
        batch = args.get("calls")
        if set(args)!={"calls"} or not isinstance(batch,list) or not batch or (len(batch)!=1 and not read_only):
            return False
        return all(isinstance(call,dict) and set(call)=={"name","arguments"} and
                   history_query(call["name"],review_object(call["arguments"])) for call in batch)
    return history_query(name, args)


def bridge_intent(calls):
    """Classify an invalid batch without keeping or executing the provider's arguments."""
    intent = None
    for call in calls:
        fn = getattr(call, "function", None)
        if getattr(fn, "name", None) != "tool_call":
            continue
        obj = review_object(getattr(fn, "arguments", None))
        entries = obj.get("calls", obj)
        for entry in entries if isinstance(entries, list) else [entries]:
            params = review_object(review_object(entry).get("arguments"))
            if params.get("id") == "probe" and isinstance(params.get("probe"), dict):
                return "probe"
            if params.get("action") == "add":
                intent = "recruit"
    return intent


def single_work_bridge(tools, name):
    """Use Hermes' native one-tool form only when supported by its dispatcher.

    Keep the actual tool_call dispatcher and its session, policy and schema
    checks. Never translate the response or supply a missing name for a model.
    """
    if not isinstance(tools, list) or not (RATKIN_NAME.fullmatch(name) or CHECKS_NAME.fullmatch(name)):
        return tools
    try:
        from tools.tool_search_validation import normalize_tool_call_entries
        example = {"name":name, "arguments":{}}
        entries, error = normalize_tool_call_entries(example)
        if error or entries != [example]:
            return tools
    except (ImportError, TypeError, ValueError, AttributeError):
        return tools
    for i,item in enumerate(tools):
        fn = item.get("function") if isinstance(item,dict) else None
        if not isinstance(fn,dict) or fn.get("name") != "tool_call":
            continue
        params = {"type":"object", "properties":{
            "name":{"type":"string", "description":"完整工具名，如 " + name},
            "arguments":{"type":"object", "description":"按该工具定义填写参数。成员名放在此对象内部。"}},
            "required":["name","arguments"], "additionalProperties":False}
        update = dict(fn, parameters=params,
                      description="只调用一个已发现的工具。顶层填写 name 和 arguments，不使用 calls 数组。")
        return [*tools[:i], dict(item, function=update), *tools[i+1:]]
    return tools


def project_bridge(agent, tools, prompt):
    """Advertise Hermes' shallower call form to Flash for local project tools.

    Tool name, arguments and permissions are still validated by Hermes. Keep
    connector batching and a stable schema across turns. Never insert scoped
    MCP names into the common tool prefix.
    """
    if (getattr(agent, "model", None) != "deepseek-flash" or
            getattr(agent, "api_mode", None) != "chat_completions" or
            not isinstance(prompt, str) or 'id="probe"' not in prompt or
            not isinstance(tools, list)):
        return bridge_menu(tools)
    checks = scoped_work_name(agent, CHECKS_NAME)
    narrowed = single_work_bridge(tools, checks)
    if narrowed is tools:
        return bridge_menu(tools)
    for old, item in zip(tools, narrowed):
        if item is old:
            continue
        fn = old["function"]
        params = fn.get("parameters")
        props = params.get("properties") if isinstance(params, dict) else None
        batch = props.get("calls") if isinstance(props, dict) else None
        if (fn.get("strict") or not isinstance(batch, dict) or batch.get("type") != "array"
                or set(props) != {"calls"} or params.get("required") != ["calls"]):
            return bridge_menu(tools)
        # Only mutate the new definitions allocated by single_work_bridge.
        schema = item["function"]["parameters"]
        schema["properties"]["name"]["description"] = "tool_search 返回的完整工具名。"
        schema["properties"]["calls"] = dict(batch, description="只用于合并独立的连接器请求。")
        schema["oneOf"] = [{"required": schema.pop("required"), "maxProperties": 2},
                           {"required": ["calls"], "maxProperties": 1}]
        item["function"]["description"] = (
            "单独调用本地工具时，只填顶层 name 和 arguments，不套 calls 数组。"
            "先写完整工具名，再写参数。鼠族成员名放在 arguments.name。"
            "仅批量调用连接器时使用 calls，不能与顶层 name 或 arguments 混用。")
        return narrowed
    return bridge_menu(tools)


def retry_copy(messages, problem, *, ratkin_name="", checks_name="", single=False, recruit=True):
    """A fixed diagnostic on the send copy only. Never echo provider arguments."""
    if not isinstance(messages, list):
        return messages
    hint = ("工具批次未执行：" + problem + "。不要原样重发。下一步只发一个短调用，"
            "使用唯一 ID，参数为完整 JSON 对象。把长脚本拆成独立短检查，正确转义换行和引号。"
            "保留尚未完成的工作，勿重复此前已成功的操作。")
    def sample(name, args):
        item = {"name":name, "arguments":args}
        return json.dumps(item if single else {"calls":[item]}, ensure_ascii=False, separators=(",",":"))

    explanation = problem
    if single:
        explanation = (problem.split("。tool_call 请", 1)[0] +
                       "。改用 Hermes 单工具格式，顶层只有 name 和 arguments，不要 calls 数组")
    if checks_name and CHECKS_NAME.fullmatch(checks_name) and "tool_call" in problem:
        example = sample(checks_name, {"id":"probe","probe":{"language":"node","source":"<按任务编写实际断言>"}})
        hint = ("工具批次未执行：" + explanation + "。若要运行项目验证，下一步只提交一次 tool_call。"
                "照此结构先填完整 name，最后填写简短的 probe.source：" + example +
                "。示例仅说明结构，按需选择 node 或 python。用循环覆盖多组输入，单独验证一组相关断言。"
                "不要放入状态查询，也不要重复派工或重做已经成功的写入。")
    elif "缺少工具名" in problem and ratkin_name and RATKIN_NAME.fullmatch(ratkin_name):
        # Demonstrate nesting with a trusted session tool identifier only. Never
        # infer an invocation, fill in model arguments or replay a rejected batch.
        args = {"action":"add","name":"成员名","role":"worker","brief":"成员任务"} if recruit else {"action":"<所需操作>"}
        hint = ("工具批次未执行：" + explanation + "。若本次意图是使用鼠族，调用 tool_call，"
                "先写 name 再写 arguments。仅示意层级，按用户要求填写实际参数：" + sample(ratkin_name, args) +
                "。若要用其他工具请改用对应的完整工具名和参数。不要重复成功的操作。")
    if problem == REVIEW_ERROR:
        hint = ("工具批次未执行：" + problem + "。不要反复请求不可用的工具。"
                "用 read_file 直接重读变化的文件，其余按交接比对结果说明；证据不足时直接指出缺口。")
    for i in range(len(messages)-1, -1, -1):
        msg = messages[i]
        if not isinstance(msg, dict) or not isinstance(msg.get("content"), str):
            continue
        if msg.get("role") == "system":
            return [*messages[:i], dict(msg, content=msg["content"]+"\n"+hint), *messages[i+1:]]
    return messages


def explain_rejection(verdict, problem):
    # Replace only the generic gateway diagnosis, never model prose or tool output.
    result = getattr(verdict, "result", None)
    if (getattr(verdict, "action", None) != "return" or not isinstance(result, dict)
            or result.get("completed") is not False or result.get("failed") is not True
            or not str(result.get("error", "")).startswith("Invalid API response after ")):
        return
    reason = "工具参数格式有误"
    if problem == REVIEW_ERROR:
        reason = "已拦截只读复核范围外的工具调用"
    elif problem == SCOPE_ERROR:
        reason = "模型尝试了补做清单之外的操作，已拦截"
    elif problem == EXISTS_ERROR:
        reason = EXISTS_ERROR
    elif "distinct nonempty call ID" in problem:
        reason = "工具调用编号为空或重复"
    elif "缺少工具名" in problem:
        reason = "子调用缺少工具名称，成员名不能替代工具名称"
    elif "function name" in problem:
        reason = "缺少工具名称"
    elif "unique keys" in problem:
        reason = "工具参数不是完整的 JSON，或包含重复字段"
    elif "argument repair" in problem:
        reason = "工具参数需要修补，无法确认原意"
    elif "JSON object" in problem:
        reason = "工具参数必须是 JSON 对象"
    detail = "hermes_invalid_batch: " + reason + "。最后一批调用未执行，之前的操作可能已生效。"
    result.update(final_response=detail, error=detail)


def fast_correction(response):
    """Only a complete tool reply with a local validation error can be corrected early."""
    if not response or any(getattr(response, field, None) for field in
                           ("error", "retry_after", "incomplete_details")):
        return False
    if getattr(response, "status", None) not in (None, "completed", "success"):
        return False
    if getattr(response, "status_code", None) not in (None, 200):
        return False
    for source in (response, getattr(response, "_response", None)):
        headers = getattr(source, "headers", None)
        if headers and any(str(k).lower() in ("retry-after", "retry-after-ms") for k in headers):
            return False
    choices = getattr(response, "choices", None)
    return bool(choices and len(choices) == 1 and getattr(choices[0], "finish_reason", None) == "tool_calls")


def install_stream_budget(helpers, work_session):
    """Use the visible API retry loop instead of nested reconnects in Work."""
    read_int = getattr(helpers, "env_int", None)
    if not callable(read_int):
        return

    @wraps(read_int)
    def scoped_int(key, default=0):
        # Keep explicit settings and other callers on the same gateway intact.
        if key == "HERMES_STREAM_RETRIES" and work_session():
            default = 0
        return read_int(key, default)

    helpers.env_int = scoped_int


REVIEW_CAPABILITY = "dimension-work-read-only-review-v1"


# The installed CLI can discard an invalid tool batch before recording its
# usage. Keep a display-only ledger next to the receipt. Never feed it to
# compression, pricing, tool dispatch or the model itself.
_WORK_USAGE_KEY = "dimension_work_usage"


def _chat_usage(usage):
    def get(row, name):
        return row.get(name) if isinstance(row, dict) else getattr(row, name, None)

    def count(value):
        return value if type(value) is int and 0 <= value <= 2_000_000_000 else None

    prompt = count(get(usage, "prompt_tokens"))
    if not prompt:
        return None, None, None
    output = count(get(usage, "completion_tokens"))
    fields = [get(get(usage, "prompt_tokens_details"), "cached_tokens"),
              get(usage, "prompt_cache_hit_tokens"), get(usage, "cached_tokens"),
              get(usage, "cache_read_input_tokens")]
    hits = [count(n) for n in fields if n is not None]
    cache = hits[0] if hits and all(n == hits[0] for n in hits) else None
    return prompt, output, cache if cache is not None and cache <= prompt else None


class WorkUsage:
    """Fixed-size, per-turn facts. One response may include several tool calls."""
    def __init__(self, owner):
        self.owner = owner
        self.counts = dict(requests=0, rejected=0, missingInput=0, missingCache=0,
                           acceptedInput=0, acceptedCache=0, rejectedInput=0,
                           rejectedOutput=0, rejectedCache=0, missingRejectedOutput=0)

    def observe(self, response, rejected):
        prompt, output, cached = _chat_usage(getattr(response, "usage", None))
        s = self.counts
        s["requests"] += 1
        s["missingInput"] += prompt is None
        s["missingCache"] += cached is None
        if rejected:
            s["rejected"] += 1
            s["rejectedInput"] += prompt or 0
            s["rejectedCache"] += cached or 0
            s["rejectedOutput"] += output or 0
            s["missingRejectedOutput"] += output is None
        else:
            s["acceptedInput"] += prompt or 0
            s["acceptedCache"] += cached or 0


def install_work_usage(loop, runner, work_session, rejected_response):
    # A new local gateway runs this in its own process. Leave unfamiliar
    # Hermes projections and other clients' result dictionaries untouched.
    check, finish = loop.check_api_response, loop.finalize_turn
    keys = runner._LEDGER_PASSTHROUGH_KEYS
    if not isinstance(keys, tuple) or _WORK_USAGE_KEY in keys or "cache_read_tokens" not in keys:
        return
    ledger = ContextVar("work_turn_usage", default=None)

    @wraps(check)
    def observe(agent, **kwargs):
        token = rejected_response.set(None)
        try:
            result = check(agent, **kwargs)
            try:
                turn = kwargs.get("turn_id")
                response = kwargs.get("response")
                if (isinstance(turn, str) and turn and response is not None and work_session()
                        and getattr(agent, "api_mode", None) not in ("anthropic_messages", "codex_responses")):
                    owner = (id(agent), turn)
                    current = ledger.get()
                    if current is None or current.owner != owner:
                        current = WorkUsage(owner)
                        ledger.set(current)
                    current.observe(response, rejected_response.get() == (id(agent), id(response)))
            except Exception:
                ledger.set(None)  # Telemetry must never change a provider outcome.
            return result
        finally:
            rejected_response.reset(token)

    @wraps(finish)
    def attach(agent, **kwargs):
        result = finish(agent, **kwargs)
        current = ledger.get()
        if current is not None and current.owner == (id(agent), kwargs.get("turn_id")):
            ledger.set(None)
            if isinstance(result, dict):
                counts = current.counts
                if counts["rejected"] or counts["missingCache"]:
                    return {**result, _WORK_USAGE_KEY: counts.copy()}
        return result

    runner._LEDGER_PASSTHROUGH_KEYS = (*keys, _WORK_USAGE_KEY)
    loop.check_api_response = observe
    loop.finalize_turn = attach


def announce_review_guard(connection):
    original = connection.describe

    @wraps(original)
    async def describe(self, ref, params):
        result = await original(self, ref, params)
        if not isinstance(result,dict) or not isinstance(result.get("capabilities"),list):
            return result
        return dict(result,capabilities=[*result["capabilities"],REVIEW_CAPABILITY])

    connection.describe = describe


def install():
    try:
        from agent import turn_recovery
        from agent.session_client_env import session_env
        original = turn_recovery.validate_response_shape
    except (ImportError, AttributeError):
        return

    def work_session():
        prompt = session_env("HERMES_EPHEMERAL_SYSTEM_PROMPT") or ""
        return "DimensionAgent Work 桌面会话。" in prompt or "第一批直接用 read_file 读取待改文件" in prompt

    if os.name == "nt":
        try:
            from tools import checkpoint_manager
            install_checkpoint_paths(checkpoint_manager, work_session)
            from agent.runtime_cwd import scoped_session_cwd
            install_checkpoint_scope(checkpoint_manager, work_session, scoped_session_cwd)
        except (ImportError, AttributeError):
            pass

    try:
        from tools import file_tools, file_tools_read_tracking
        install_patch_guard(file_tools, file_tools_read_tracking, work_session)
    except (ImportError, AttributeError):
        # Legacy Hermes without version tracking keeps its native edit checks.
        pass

    try:
        from agent import conversation_loop
        canonicalize = conversation_loop._canonicalize_api_tool_calls
    except (ImportError, AttributeError):
        pass
    else:
        def prepare(api_messages):
            result = canonicalize(api_messages)
            if work_session():
                review_after_write(api_messages)
            return result
        conversation_loop._canonicalize_api_tool_calls = prepare

    # The stock retry loop otherwise resends the same prompt after rejecting
    # malformed arguments. Keep its attempt budget, fallback and cancellation.
    pending = ContextVar("work_invalid_batch", default=None)
    boundary = ContextVar("work_repair_scope", default=None)
    guarded_create = False
    guarded_request = False
    try:
        from tools.file_operations import ShellFileOperations
        from tools.environments.local import LocalEnvironment
        install_create_guard(ShellFileOperations, LocalEnvironment, boundary)
        guarded_create = True
    except (ImportError, AttributeError):
        pass
    try:
        from agent import conversation_loop
        build = conversation_loop.build_api_request
    except (ImportError, AttributeError):
        pass
    else:
        @wraps(build)
        def build_retry(agent, **kwargs):
            current = kwargs.get("original_user_message") if work_session() else None
            read_only = read_only_review(current)
            scope = frozenset() if read_only else repair_scope(current)
            new_only = not read_only and scope is not None and create_only(current)
            history_name = scoped_work_name(agent, RATKIN_NAME) if read_only else ""
            menu_names = frozenset()
            if scope is not None and "tools_for_api" in kwargs:
                kwargs["tools_for_api"] = repair_tools(kwargs["tools_for_api"],scope,read_only=read_only,
                                                        history_name=history_name)
            if read_only:
                review_request(kwargs, session_env("HERMES_EPHEMERAL_SYSTEM_PROMPT"))
                menu_names = frozenset(item["function"]["name"] for item in (kwargs.get("tools_for_api") or ()))
            boundary.set(WorkBoundary(id(agent),scope,kwargs.get("effective_task_id"),new_only,set(),read_only,
                                      menu_names,history_name) if scope is not None else None)
            if scope is None and work_session() and "tools_for_api" in kwargs:
                kwargs["tools_for_api"] = project_bridge(agent, kwargs["tools_for_api"],
                                                         session_env("HERMES_EPHEMERAL_SYSTEM_PROMPT"))
            rejected = pending.get()
            pending.set(None)
            if (rejected and rejected[0] == id(agent) and kwargs.get("retry_count")
                    and work_session() and "api_messages" in kwargs):
                example = checks = ""
                # A rejected project verification must not prompt a second recruitment.
                wants_probe = (rejected[3] == "probe" or
                               (not rejected[3] and "argument repair" in rejected[1] and isinstance(current, str)
                                and "work_project_checks" in current and "probe" in current))
                if (scope is None and wants_probe and "tool_call" in rejected[1] and
                        'id="probe"' in (session_env("HERMES_EPHEMERAL_SYSTEM_PROMPT") or "")):
                    checks = scoped_work_name(agent, CHECKS_NAME)
                elif (scope is None and not wants_probe and "缺少工具名" in rejected[1] and isinstance(current,str)
                      and re.search(r"鼠族|鼠群|\bRatkin\b",current,re.I)):
                    example = scoped_work_name(agent, RATKIN_NAME)
                tools = kwargs.get("tools_for_api")
                corrected = single_work_bridge(tools, checks or example)
                if corrected is not tools:
                    kwargs["tools_for_api"] = corrected
                kwargs["api_messages"] = retry_copy(kwargs["api_messages"], rejected[1],
                                                    ratkin_name=example, checks_name=checks,
                                                    single=corrected is not tools, recruit=rejected[3] == "recruit")
            return build(agent, **kwargs)
        conversation_loop.build_api_request = build_retry
        guarded_request = True

    try:
        from agent import turn_response_check
        retry_invalid = turn_response_check.retry_invalid_response
    except (ImportError, AttributeError):
        pass
    else:
        rejected_response = ContextVar("work_skipped_provider_response", default=None)
        try:
            from gateway import run_turn_runner
            from agent import conversation_loop
            install_work_usage(conversation_loop, run_turn_runner, work_session, rejected_response)
        except (ImportError, AttributeError):
            pass
        correcting = ContextVar("work_correction", default=None)
        try:
            import sys
            from agent import retry_utils
            backoff = retry_utils.jittered_backoff
            caller = retry_invalid.__code__
        except (ImportError, AttributeError):
            pass
        else:
            # The installed loop imports this helper inside retry_invalid_response.
            # Other retries (including nested hooks) retain their exact native delay.
            @wraps(backoff)
            def correction_delay(*args, **kwargs):
                context = correcting.get()
                if not (context and len(args) == 1 and type(args[0]) is int and
                        kwargs == {"base_delay": 5.0, "max_delay": 120.0} and
                        sys._getframe(1).f_code is caller):
                    return backoff(*args, **kwargs)
                agent, total, fast = context
                attempt = args[0]
                if fast and attempt == 1:
                    kwargs["base_delay"] = 0.25
                seconds = backoff(*args, **kwargs)
                if type(total) is int and 1 <= attempt <= total <= 999:
                    try:
                        agent._emit_diagnostic_wait(
                            f"⏳ Work tool batch rejected — retrying in {seconds:.0f}s (attempt {attempt}/{total})")
                    except Exception:
                        pass  # A missing diagnostic channel must not affect retries.
                return seconds
            retry_utils.jittered_backoff = correction_delay

        @wraps(retry_invalid)
        def checked_retry(agent, **kwargs):
            rejected = pending.get()
            response = kwargs.get("response")
            local = (rejected and rejected[0] == id(agent) and rejected[2] == id(response)
                     and work_session() and kwargs.get("error_details") ==
                     [rejected[1] + ". No calls executed; resend the complete batch."])
            fast = (local and kwargs.get("retry_count") == 0
                    and not getattr(kwargs.get("_retry"), "has_retried_429", False)
                    and fast_correction(response))
            token = correcting.set((agent, kwargs.get("max_retries"), fast) if local else None)
            try:
                verdict = retry_invalid(agent, **kwargs)
            finally:
                correcting.reset(token)
            if local:
                if getattr(verdict, "action", None) in {"continue", "break", "return"}:
                    rejected_response.set((id(agent), id(response)))
                explain_rejection(verdict, rejected[1])
            return verdict
        turn_response_check.retry_invalid_response = checked_retry

    def validate(agent, response):
        choices = getattr(response, "choices", None)
        if choices:
            first = choices[0]
            reason = str(getattr(first, "finish_reason", "") or "").strip().lower()
            if reason in FAILED or getattr(first, "error", None):
                if work_session():
                    return True, ["Provider failed to complete the response. Discard all tool calls and retry."]
            calls = getattr(getattr(first, "message", None), "tool_calls", None)
            active = boundary.get()
            scoped = active and active.agent_id == id(agent)
            if calls and work_session() and (scoped or reason not in {"content_filter", "length", "max_tokens", "max_output_tokens"}):
                problem = invalid_batch(calls)
                if not problem and scoped:
                    for call in calls:
                        fn = call.function
                        args = review_object(fn.arguments)
                        if (active.read_only and fn.name not in active.menu_names) or not repair_allows(
                                fn.name,args,active.allowed,active.task_id,read_only=active.read_only):
                            problem = REVIEW_ERROR if active.read_only else SCOPE_ERROR
                            break
                        if (active.read_only and fn.name=="tool_call" and active.history_name and
                                any(inner["name"]!=active.history_name for inner in args["calls"])):
                            problem = REVIEW_ERROR
                            break
                        if active.create_only and fn.name == "write_file":
                            from tools.file_tools import _resolve_or_none
                            path = _resolve_or_none(review_object(fn.arguments)["path"], active.task_id or "default", entry=True)
                            if not guarded_create or not path or not os.path.isabs(path):
                                problem = SCOPE_ERROR
                                break
                            if os.path.lexists(path) or path in active.targets:
                                problem = EXISTS_ERROR
                                break
                            active.targets.add(path)
                if problem:
                    if (problem not in (SCOPE_ERROR, EXISTS_ERROR, REVIEW_ERROR) and
                            any(getattr(getattr(c, "function", None), "name", None) == "tool_call" for c in calls)):
                        problem += ("。tool_call 请单独提交一个子调用，calls 数组只放一项，arguments 用对象。"
                                    "脚本中的换行和引号按 JSON 转义，独立检查分开发送")
                    pending.set((id(agent), problem, id(response), bridge_intent(calls)))
                    return True, [problem + ". No calls executed; resend the complete batch."]
        return original(agent, response)

    turn_recovery.validate_response_shape = validate
    if guarded_request:
        try:
            from gateway.session_controls import AuthorityConnection
            announce_review_guard(AuthorityConnection)
        except (ImportError, AttributeError):
            pass  # Older gateways cannot advertise the review capability.
    # The SDK can promote a clean EOF after parseable arguments to "stop".
    # Preserve the gateway's own dropped-stream recovery path in that case.
    try:
        from agent import chat_completion_helpers
        install_stream_budget(chat_completion_helpers, work_session)
        from agent.chat_completion_helpers import _StreamingCall
        assemble = _StreamingCall._assemble_tool_calls
    except (ImportError, AttributeError):
        return

    def checked_calls(tool_calls_acc, finish_reason):
        if tool_calls_acc and finish_reason is None and work_session():
            return None, True
        calls, partial = assemble(tool_calls_acc, finish_reason)
        # Some Hermes versions translate any unparseable streamed arguments
        # to "length". Only a provider-confirmed end of a tool batch may go
        # through our whole-batch rejection path instead of length recovery.
        if (partial and finish_reason == "tool_calls" and calls and work_session()
                and turn_recovery.validate_response_shape is validate
                and invalid_batch(calls)):
            return calls, False
        return calls, partial

    _StreamingCall._assemble_tool_calls = staticmethod(checked_calls)


if __name__ == "__main__":
    install()
    runpy.run_module("hermes_cli.main", run_name="__main__", alter_sys=True)
