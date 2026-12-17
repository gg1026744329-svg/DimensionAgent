"""Attach Work's scoped tools before handing the unmodified query to Hermes CLI."""
import asyncio
import base64
from contextlib import AsyncExitStack, closing
import hashlib
import json
import os
import re
from pathlib import Path
import sqlite3
import subprocess
import sys
import threading
import uuid


def work_client_env(prefill, ratkin=False, cwd="", project_checks=False, probes=False):
    env = {"HERMES_PREFILL_MESSAGES_FILE": prefill} if prefill else {}
    original = os.getenv("HERMES_EPHEMERAL_SYSTEM_PROMPT")
    if not original:
        try:
            from hermes_cli.config import load_config
            from hermes_cli.personality import resolve_ephemeral_system_prompt
        except ImportError:
            return env  # An older gateway must keep its own profile and handoff.
        original = resolve_ephemeral_system_prompt(load_config())
    note = ("DimensionAgent Work 桌面会话。编辑已有源码时，第一批直接用 read_file 读取待改文件，多个已知路径可在同一轮分别调用。"
            "路径未知先列目录或搜索，找到后用 read_file 看正文，避免先用 terminal 的 cat、sed、Get-Content 拼接多个文件。"
            "write_file 会拒绝无完整读取记录的覆盖。终端读取不会登记文件版本。若只改局部，优先 patch 匹配已核对的原文。\n"
            "Hermes read_file 在 content 的每行前加上「行号|」。引用、复制或回报文件正文时，"
            "每行只去掉工具加的第一个行号和竖线，保留其后的原文。"
            "例如回执 1|2|abc 的第一行内容是 2|abc。用户要求带行号时按用户要求展示。\n"
            "要求复制原文或内容完全一致时，read_file 行视图不区分末尾换行。保留原始字节，用二进制比较或 SHA-256 核对源和目标，"
            "字节数不同不能判定相同。\n"
            '结构化文件工具优先用当前工作目录的相对路径，例如 {"path":"资料/修改 说明.md"}。'
            "路径值中的空格原样保留，不要把 shell 引号写进值里。"
            "小文件先只传 path，截断时按回执继续读。若版本变化，重新读取并合并他人的修改。")
    if os.name == "nt" and cwd and Path(cwd).is_absolute():
        note += ('\nWindows 原生程序需要 Windows 路径。在 Git Bash 中，$PWD 是 MSYS 路径（例如 /l/项目）。'
                 '把当前目录作为参数传给 Windows Node、Python 等原生程序时，用 "$(pwd -W)" 保留盘符和空格。'
                 '从项目目录启动的 Node 脚本也可以直接用 process.cwd() 获取工作目录。')
    if ratkin:
        note += ("\n用户在此客户端提到鼠族、鼠群或 Ratkin 时，使用 DimensionAgent 的 Ratkin 工具。"
                 "可通过 tool_search 搜索 Ratkin，action=guide 读取派工 skill，action=add 招募。"
                 "只有该工具会按客户端设置选择成员模型。招募失败时向用户说明工具回执。"
                 "用户指定鼠族独立审查时，第一步直接找 Ratkin 并派工。派工前不要列目录或预读文件。将指定入口和审查边界原样交给成员，等回报后按需复核。"
                 "等交接时 wait 传派工返回的 agent_id 或 names；未指定成员可传 until=handoff。留言可能早于交接，按成员状态和 handoff 核实。"
                 "指定入口的任务只读入口和必要依赖。主控验收时沿用这一范围，优先按成员回执定位文件，不要按目录或后缀把文件全部打开。"
                 "同目录其他文件即使看似相关也不要打开。手写等价代码只算复算，不能声称运行过原实现。")
    if project_checks:
        if probes:
            note += ('\n一次性验证请通过 tool_search 找 work_project_checks，使用 id="probe"、'
                     'probe={"language":"node","source":"..."}（也支持 python）。直接从所选项目目录执行断言，'
                     "Node 优先直接 import 项目模块。顶层 await 或静态 import 不混用裸 require()。"
                     '无需写临时脚本或清理文件，失败时抛错。禁止自行猜测系统临时路径。补充断言不能替代项目测试。'
                     '长断言复测时用 id="probe", probe={"ref":"回执中的probeRef"}，无需重发脚本。'
                     '修正脚本在 probe 内加 oldText 和 newText，或 changes:[{oldText,newText},…] 同时改最多8处。每段原文唯一且互不重叠，返回新编号。修改断言后说明原因，不得放宽用户要求。')
        # Use only a bounded, fixed hint. Never interpolate untrusted project text.
        try:
            node_project = bool(cwd) and Path(cwd).is_absolute() and (Path(cwd) / "package.json").is_file()
        except (OSError, ValueError):
            node_project = False
        if node_project:
            note += ("\nNode 项目验证：先核对需求和边界条件，尽量一次完成相关修改，再跑项目测试和未覆盖行为的补充断言。"
                     "项目测试单独运行，保留退出码，不与 git status、git diff 或其他无关命令串联。"
                     "补充检查尽量合并独立断言。"
                     "涉及状态变化时，从需求推导允许和禁止的转换，构造最短反例并实际断言。"
                     "覆盖同类操作连续发生、不同操作交换顺序，以及两条规则同时生效的情形。预期值独立于被测实现。"
                     "涉及接口契约时，直接调用每个受影响的公开入口验证失败路径，检查错误类型和失败前不应发生的副作用。"
                     "对象入参先区分字段是否提供（Object.hasOwn）和提供的值是否合法。"
                     "批量处理先估算最坏复杂度。能排序扫描、分组或索引时避免逐对遍历；用规模翻倍的混合数据验证结果和耗时。"
                     "遇到互斥、必填或可选字段，从合法样本逐项删除、添加或替换字段，直接调用函数验证。"
                     "特别检查多传的字段值不合法、显式 undefined 与缺省、合法假值；按契约判定，JSON 往返会丢失 undefined。"
                     "约定返回 Promise 并拒绝时，用 await assert.rejects(api(无效参数), 错误类型) 检查原始返回值，"
                     "不要用 async 函数包裹调用，否则同步抛错也会被转成拒绝。约定同步抛错时用 assert.throws。")
            if probes:
                note += ("多行断言优先交给 work_project_checks 的 probe.source，直接相对导入项目模块，"
                         "避免 shell 引号或 heredoc 截断脚本。")
            else:
                note += ("一次性小检查可在项目根目录用 node --input-type=module - 从标准输入运行，"
                         "直接相对导入项目模块。若脚本保存在项目外，从项目根目录运行其绝对路径，"
                         "用 node:url 的 pathToFileURL 和 node:path 的 resolve 从工作目录动态导入，例如 "
                         "await import(pathToFileURL(resolve('src/index.mjs')).href)，相对 import 会指向脚本所在目录。")
            note += ("检查实际通过和跳过数，全部跳过时按项目说明启用后补测。需要长期维护的测试遵循项目约定。"
                     "修改后重跑受影响的检查。收尾或断线恢复时，先看最后一次相关修改之后的测试结果。"
                     "代码、依赖、输入和环境都没变时，复用最近一次成功回执，直接汇报。查看文件或状态本身无需重测。"
                     "按用户要求复测，或在结果不完整、存在并发修改或不稳定迹象时重新验证。"
                     "用 git status 或 git diff 前先确认 git rev-parse --is-inside-work-tree 输出 true。")
            # A missing marker is a hint only. Explicit Git tasks and externally
            # configured worktrees must still be able to use their own discovery.
            root = Path(cwd)
            if not any(os.getenv(k) for k in ("GIT_DIR","GIT_WORK_TREE","GIT_COMMON_DIR")):
                try:
                    for folder in (root, *root.parents):
                        try:
                            (folder / ".git").lstat()
                            break
                        except FileNotFoundError:
                            continue
                    else:
                        note += ("当前目录及上级未发现 .git 标记。普通任务按文件核对改动即可，"
                                 "省去例行 Git 查询。涉及版本控制的任务仍按实际配置核实。")
                except OSError:
                    pass
        note += ("\n核验 Node 或 Python CLI 在关闭标准输入前是否已输出时，通过 tool_search 查找 "
                 'work_project_checks。id=stdio 必须同时提供 stdio 对象，按实际程序替换示例：'
                 '{"id":"stdio","stdio":{"script":"echo.py","steps":[{"input":"x\\n","expectStdout":"x\\n"}]}}。'
                 '检测错误退出时，退出码、标准错误和最终输出都放在 stdio 内，例如 '
                 '{"id":"stdio","stdio":{"script":"cli.mjs","steps":[],"finalInput":"{","finalStdout":"","expectedStderr":"INVALID\\n","expectedExitCode":2}}。'
                 '每步核对新增输出。可用 inputHex 代替 input 切分 UTF-8 字节，换行用 0a。无需另写临时驱动脚本。')
    overlay = {**env, "HERMES_EPHEMERAL_SYSTEM_PROMPT": "\n\n".join(filter(None,(original,note)))}
    # session.create rejects an environment larger than 256 Ki characters.
    return overlay if sum(len(k)+len(v) for k,v in overlay.items()) <= 256*1024 else env


async def apply_edit_mode(client, row, mode):
    wanted = {"full": "session", "auto": "workspace_session", "ask": "ask"}[mode]
    sid = row["stored_session_id"]
    info = row.get("info")
    if not isinstance(info, dict) or "source" not in info or "edit_approval_policy" not in info:
        info = await client.rpc("session.info", session_id=sid)
    if info.get("source") != "acp":
        raise RuntimeError("当前 Hermes 会话不支持编辑审批，未提交任务。")
    current = info.get("edit_approval_policy")
    if current == wanted:
        return
    if current is None:
        # Older ACP gateways have the original per-edit guard only.
        if wanted != "ask":
            print("此版本的 Hermes 仍需逐项确认文件编辑。", file=sys.stderr)
        return
    revision, generation = row["revision"], row["execution_generation"]
    receipt = await client.rpc("session.mutate", session_id=sid, request_id=uuid.uuid4().hex,
                               expected_revision=revision, expected_generation=generation,
                               operation="edit_policy", payload={"policy": wanted})
    # Current Hermes projects the committed policy before returning this receipt.
    # A legacy or incomplete response still needs confirmation from the owner.
    if (isinstance(receipt, dict) and receipt.get("session_id") == sid
            and receipt.get("operation") == "edit_policy" and receipt.get("edit_approval_policy") == wanted
            and type(receipt.get("revision")) is int and receipt["revision"] == revision + 1
            and type(receipt.get("execution_generation")) is int and receipt["execution_generation"] == generation + 1):
        row.update(revision=receipt["revision"], execution_generation=receipt["execution_generation"])
        return
    confirmed = await client.rpc("session.info", session_id=sid)
    if confirmed.get("source", "acp") != "acp" or confirmed.get("edit_approval_policy") != wanted:
        raise RuntimeError("Hermes 未应用当前会话的编辑权限，未提交任务。")
    if isinstance(receipt, dict) and type(receipt.get("execution_generation")) is int:
        row["execution_generation"] = receipt["execution_generation"]


async def ensure_work_tools(client, row, servers):
    # ACP may successfully create an idle session while omitting a timed-out
    # editor server. Retry discovery once, before any user prompt is admitted.
    info = row.get("info") or {}
    enabled = info.get("enabled_toolsets")
    if not servers or info.get("source") != "acp" or not isinstance(enabled, list) or not enabled:
        return
    editors = [name for name in enabled if isinstance(name, str) and name.startswith("mcp-editor_")]
    if any(name.startswith("mcp-editor_dimension_") for name in editors):
        return
    if editors or row.get("running") or row.get("pending") or row.get("prompts"):
        raise WorkToolsUnavailable("Hermes 当前会话的工作工具未就绪，请检查正在运行的任务和编辑器连接。未提交新任务。")
    sid = row["stored_session_id"]
    revision, generation = row["revision"], row["execution_generation"]
    receipt = await client.rpc("session.mutate", session_id=sid, request_id=uuid.uuid4().hex,
                               expected_revision=revision, expected_generation=generation,
                               operation="editor_mcp", payload={"mcp_servers": servers})
    if not (isinstance(receipt, dict) and receipt.get("session_id") == sid
            and receipt.get("operation") == "editor_mcp" and receipt.get("mcp_servers") == ["dimension"]
            and receipt.get("revision") == revision + 1 and receipt.get("execution_generation") == generation + 1):
        raise WorkToolsUnavailable("Hermes 重连后仍未确认工作工具可用，任务尚未提交。请检查本地工具服务后重试。")
    row.update(revision=receipt["revision"], execution_generation=receipt["execution_generation"])


def configure_work_gateway():
    # The installed CLI still selects the interpreter, profile, process flags
    # and ownership. Only adapt a new Windows gateway launched by this client.
    if sys.platform != "win32":
        return
    try:
        from hermes_cli import gateway_windows
        original = gateway_windows.windowless_gateway_restart_spec
    except (ImportError, AttributeError):
        return
    launcher = Path(__file__).with_name("hermes-work-gateway.py")
    if not launcher.is_file() or getattr(original, "dimension_work", False):
        return

    def launch(argv, *args, **kwargs):
        command, cwd, env = original(argv, *args, **kwargs)
        if env and command[1:3] == ["-m", "hermes_cli.main"] and "gateway" in command and "run" in command:
            command = [command[0], "-B", str(launcher), *command[3:]]
        return command, cwd, env
    launch.dimension_work = True
    gateway_windows.windowless_gateway_restart_spec = launch


REVIEW_CAPABILITY = "dimension-work-read-only-review-v1"
REVIEW_UNSUPPORTED = ("当前 Hermes 网关不支持只读复核，本次请求没有发送。"
                      "等旧网关退出后，在 DimensionAgent 中重新发送这份复核指令。")


def review_header(query):
    if isinstance(query,str):
        for line in query.splitlines():
            for tag in ("【只读复核】","[Read-only review]"):
                if line.lstrip().startswith(tag):
                    return tag
    return ""


async def bind(client, context, title, flags, key, mode=None, workspace=None, review=""):
    from hermes_cli.gateway_client import GatewayClientError

    bridge = str(Path(__file__).with_name("hermes-work.mjs"))
    servers = []
    probes = bool(mode == "full" and context and context.get("allowProjectChecks") and not context.get("readOnly"))
    if context:
        scope = {key: value for key, value in context.items() if key != "node"}
        # Hermes counts MCP isError responses against the whole editor server.
        # A completed failing test is a valid result, not a rejected request.
        scope["structuredCheckResults"] = True
        scope.pop("allowInlineProbe", None)
        if probes:
            scope["allowInlineProbe"] = True
        servers.append({"name": "dimension", "command": context["node"], "args": [bridge, json.dumps(scope, separators=(",", ":"))], "env": []})
    editor = {"mcp_servers": servers}
    description = await client.rpc("runtime.describe")
    if review and (not {REVIEW_CAPABILITY,"acp-session-mcp-v1"}.issubset(description.get("capabilities", []))
                   or "client_env" not in description.get("session_create", {}).get("parameters", [])):
        raise WorkRecoveryError(REVIEW_UNSUPPORTED)
    if "acp-session-mcp-v1" not in description.get("capabilities", []):
        if mode in ("auto", "ask"):
            raise RuntimeError("当前 Hermes 不支持会话编辑审批，无法按所选权限开始任务。请更新 Hermes。")
        return None
    credentials = {"api_key": key} if key else {}
    try:
        row = await client.rpc("session.resume", title=title, editor=editor, **credentials)
    except GatewayClientError as exc:
        if str(exc) != "not_found":
            raise
        prefill = os.environ.get("HERMES_PREFILL_MESSAGES_FILE")
        cwd = workspace or context["workspace"]
        supported = description.get("session_create", {}).get("parameters", [])
        if "client_env" in supported:
            env = work_client_env(prefill, bool(context and context.get("ratkin")), cwd,
                                  project_checks=bool(context and context.get("allowProjectChecks")), probes=probes)
            if review and "DimensionAgent Work 桌面会话。" not in env.get("HERMES_EPHEMERAL_SYSTEM_PROMPT",""):
                raise WorkRecoveryError(REVIEW_UNSUPPORTED)
            if env:
                flags = {**flags, "client_env": env}
        row = await client.rpc("session.create", request_id=uuid.uuid5(uuid.NAMESPACE_URL, title).hex,
                               source="acp", title=title, cwd=cwd, cwd_explicit=True,
                               editor=editor, **flags, **credentials)
    await ensure_work_tools(client, row, servers)
    if mode:
        await apply_edit_mode(client, row, mode)
    return row


class WorkViewer:
    """Leave this connection's subscriptions before closing the WebSocket."""

    def __init__(self, client):
        self.client = client
        self.subscriptions = {}

    def __getattr__(self, name):
        return getattr(self.client, name)

    async def rpc(self, method, **params):
        result = await self.client.rpc(method, **params)
        if method in ("session.create", "session.resume") and isinstance(result, dict):
            sid = result.get("session_id") or result.get("stored_session_id")
            token = result.get("subscription_id")
            if isinstance(sid, str) and sid and isinstance(token, str) and token:
                self.subscriptions[sid] = token
        return result

    async def detach(self):
        # Never end the conversation or cancel work. A disconnected or older
        # gateway must not turn an already delivered result into a failed turn.
        try:
            await asyncio.wait_for(self._detach_all(), timeout=5)
        except Exception:
            pass

    async def _detach_all(self):
        while self.subscriptions:
            sid, token = self.subscriptions.popitem()
            await self.client.rpc("session.detach", session_id=sid, subscription_id=token)


class WorkGatewayClient:
    """Stage attachments and journal the gateway submission around the wire call."""

    def __init__(self, client, files, work_turn=None, startup_bridge=''):
        self.startup_bridge = startup_bridge
        self.client = client
        self.files = files
        self.work_turn = work_turn

    def __getattr__(self, name):
        return getattr(self.client, name)

    async def rpc(self, method, **params):
        if method != "prompt.submit":
            return await self.client.rpc(method, **params)
        if self.files:
            params["attachments"] = await self.stage_images(params["session_id"])
        turn = self.work_turn if params.get("finite") is True else None
        if turn:
            if turn.cancelled_before_submit():
                raise asyncio.CancelledError("Work stopped before submission")
            sid = params["session_id"]
            request_id = params.get("submission_id") or params.get("input_id")
            turn.remember(sid, None, request_id)
            turn.submission_started = True
        receipt = await self.client.rpc(method, **params)
        if turn and isinstance(receipt, dict) and receipt.get("admission_id"):
            turn.remember(sid, receipt["admission_id"], request_id)
            if self.startup_bridge:
                emit_work_status(self.startup_bridge, "admitted")
                self.startup_bridge = ""
        return receipt

    async def stage_images(self, session_id):
        from hermes_cli.gateway_client import GatewayClientError

        # These paths are the native host's immutable uploaded previews, never tool arguments.
        limit = 5 * 1024 * 1024
        attachments = []
        for index, file in enumerate(self.files, start=1):
            path = Path(file)
            try:
                with path.open("rb") as stream:
                    data = stream.read(limit + 1)
                if not data or len(data) > limit:
                    raise OSError("invalid preview size")
                staged = await self.client.rpc("image.attach_bytes", session_id=session_id,
                                               content_base64=base64.b64encode(data).decode("ascii"), filename=path.name)
                if not isinstance(staged, dict) or not staged.get("attached") or not staged.get("path") or not staged.get("mime"):
                    raise GatewayClientError("invalid attachment receipt")
                attachments.append({"path": staged["path"], "mime": staged["mime"]})
            except (OSError, GatewayClientError) as exc:
                raise GatewayClientError(f"第 {index} 张图片未能进入 Hermes 网关，当前任务尚未提交。") from exc
        self.files = ()
        return attachments


_STARTUP_WARMUP = "HERMES_STARTUP_WARMUP_TIMEOUT"


# Official models.dev catalog, supplied under runtime/LICENSE.models-dev.
_CATALOG_SHA256 = "b35451cfc87d442c6abd1fd5cc42ba5395a1b6e0ac3d5f88e670dbf989cb9022"


def seed_catalog(profile, config, archive):
    """Publish a complete, deliberately stale cache only if the profile has none."""
    import lzma
    import tempfile

    registry = config.get("models_dev", {})
    if not isinstance(registry, dict) or registry.get("url", "") not in ("", "https://models.dev/api.json"):
        return False
    target = profile / "models_dev_cache.json"
    if os.path.lexists(target) or os.path.lexists(target.with_suffix(".etag")):
        return False
    with lzma.open(archive, "rb") as source:
        raw = source.read(8 * 1024 * 1024)
    if hashlib.sha256(raw).hexdigest() != _CATALOG_SHA256:
        return False
    with tempfile.NamedTemporaryFile(dir=profile, prefix=".catalog-", delete=False) as stream:
        staged = Path(stream.name)
        try:
            stream.write(raw)
            stream.close()
            # Hermes serves old snapshots immediately and refreshes them in a worker.
            os.utime(staged, (946684800, 946684800))
            try:
                os.link(staged, target)
            except FileExistsError:
                return False
        finally:
            staged.unlink(missing_ok=True)
    return True


def prepare_work_catalog():
    if os.environ.get("HERMES_TUI_GATEWAY_URL", "").strip():
        return
    try:
        from importlib.util import find_spec
        from hermes_cli.config_effective import load_user_config_effective
        from hermes_cli.gateway_runtime import gateway_profile_home
        from hermes_constants import get_hermes_home

        profile = gateway_profile_home(get_hermes_home())
        if os.path.lexists(profile / "models_dev_cache.json"):
            return
        module = find_spec("agent.models_dev")
        if not module or not module.origin:
            return
        source = Path(module.origin).read_bytes()
        if not all(tag in source for tag in (b'models_dev_cache.json', b'def _serve_stale(', b'https://models.dev/api.json')):
            return
        config = load_user_config_effective(profile / "config.yaml", fail_closed=True)
        seed_catalog(profile, config, Path(__file__).with_name("models-dev.json.xz"))
    except Exception:
        # A read-only profile, unknown CLI version or missing resource must still work.
        return


def defer_profile_warmup(flags):
    if (not flags.get("model") or not flags.get("base_url") or _STARTUP_WARMUP in os.environ or
            os.environ.get("HERMES_TUI_GATEWAY_URL", "").strip()):
        return False
    try:
        from importlib.util import find_spec
        from hermes_cli.config_effective import load_user_config_effective
        from hermes_cli.gateway_runtime import gateway_profile_home
        from hermes_constants import get_hermes_home

        tools = find_spec("model_tools")
        if not tools or not tools.origin or b"\ndef tool_search_agent_route(" not in Path(tools.origin).read_bytes():
            return False
        profile = gateway_profile_home(get_hermes_home())
        config = load_user_config_effective(profile / "config.yaml", fail_closed=True)
    except Exception:
        return False  # A profile we cannot read keeps the owner's default startup behavior.
    agent = config.get("agent")
    if isinstance(agent, dict) and "gateway_startup_warmup_timeout" in agent:
        return False
    model = config.get("model")
    if not isinstance(model, dict):
        return model != flags["model"]
    return (flags["model"] != (model.get("default") or model.get("model")) or
            (isinstance(model.get("base_url"), str) and
             flags["base_url"].rstrip("/") != model["base_url"].rstrip("/")))


def emit_work_status(bridge, status, **data):
    if bridge:
        print(json.dumps({"type": "dimension.hermes_status", "bridge": bridge,
                          "status": status, **data}), flush=True)


def watch_work_input(approval_bridge, work_turn):
    """Use one pipe reader for the entire turn, including gateway startup."""
    loop = asyncio.get_running_loop()
    responses = asyncio.Queue()
    stopped = loop.create_future()

    def watch_input():
        # Older/non-journalled clients use EOF for Stop. For a recoverable
        # turn an unannounced EOF means stop viewing, leave the admission alone.
        explicit = not (work_turn and approval_bridge)
        try:
            if approval_bridge:
                with os.fdopen(os.dup(0), "rb") as channel:
                    while line := channel.readline(1024):
                        if line.endswith(b"\n"):
                            try:
                                packet = json.loads(line)
                            except (ValueError, UnicodeError):
                                continue
                            if work_turn and packet == {"control":"stop","bridge":approval_bridge}:
                                explicit = True
                                break
                            loop.call_soon_threadsafe(responses.put_nowait, line)
            else:
                os.read(0, 1)
        except (OSError, RuntimeError):
            pass
        if not loop.is_closed():
            try:
                loop.call_soon_threadsafe(lambda: None if stopped.done() else stopped.set_result(explicit))
            except RuntimeError:
                pass

    threading.Thread(target=watch_input, daemon=True).start()
    return responses, stopped


async def enter_work_gateway(stack, turn):
    """Wait out a disappearing local owner before Hermes commits to waiting for it.

    Between closing its control pipe and releasing its lock an idle gateway
    looks like a starting one. If ensure first sees that state it may wait for
    the vanished owner for its entire deadline. Keep ownership, updates and
    spawning in the installed CLI. Never retry a bind, admission or model call.
    """
    from hermes_cli.gateway_client import connect_gateway, GatewayClientError

    def stopped():
        return turn is not None and turn.cancelled_before_submit()

    if os.environ.get("HERMES_TUI_GATEWAY_URL", "").strip():
        return await stack.enter_async_context(connect_gateway())
    try:
        from hermes_cli.gateway_runtime import discover_gateway_endpoint, gateway_profile_home
        from hermes_cli.gateway_client import GatewayUnavailableError
        from hermes_constants import get_hermes_home
    except ImportError:
        return await stack.enter_async_context(connect_gateway())

    home = gateway_profile_home(get_hermes_home())

    async def settled_state():
        deadline = asyncio.get_running_loop().time() + 3
        while not stopped():
            owner = await asyncio.to_thread(discover_gateway_endpoint, home, timeout=0.5)
            if owner.state != "starting" and not (owner.state == "draining" and owner.reason_code == "idle_exit"):
                return owner.state
            if asyncio.get_running_loop().time() >= deadline:
                return owner.state
            await asyncio.sleep(0.075)
        return None

    await settled_state()
    for attempt in range(2):
        if stopped():
            return None
        try:
            return await stack.enter_async_context(connect_gateway())
        except GatewayUnavailableError as exc:
            if exc.state != "starting" or str(exc) != "Gateway starting: deadline":
                raise
            # Closing can also start between our observation and the native
            # probe. A verified absence is the only reason for a second dial.
            if not attempt and await settled_state() == "absent":
                continue
            if stopped():
                return None
            if turn is not None and not turn.first and not turn.submission_started:
                raise GatewayClientError("本地 Hermes 网关启动超时，本次任务尚未提交。请稍后重试。") from exc
            raise


async def bound_chat(context, title, flags, key, mode, workspace, query, images=(), work_turn=None, bridge=""):
    from hermes_cli.gateway_chat import _register_terminal_process
    from hermes_cli.gateway_client import GatewayClientError
    from hermes_cli.gateway_chat_view import GatewayChatView
    from hermes_cli.stream_json import StreamJsonEmitter
    from websockets.exceptions import WebSocketException

    # Managed turns use the same finite-turn renderer as the CLI, already
    # attached to the session that supplied the tool and edit policy.
    emitter = WorkTextStream(StreamJsonEmitter(model=""))
    if query is not None:
        _register_terminal_process()
    journalled = work_turn is not None and query is not None
    if journalled:
        emit_work_status(bridge, "journal_active")
        if bridge:
            work_turn.control = watch_work_input(bridge, work_turn)
    try:
        async with AsyncExitStack() as gateway:
            if query is not None and flags.get("base_url") and flags.get("model"):
                prepare_work_catalog()
            defer_warmup = query is not None and defer_profile_warmup(flags)
            if defer_warmup:
                # Only a newly spawned owner sees this default. It will initialize the selected
                # route when the user turn starts, without probing a different profile route first.
                os.environ[_STARTUP_WARMUP] = "0"
            try:
                startup_bridge = bridge if journalled and not work_turn.first else ""
                emit_work_status(startup_bridge, "connecting")
                connection = await enter_work_gateway(gateway, work_turn if journalled else None)
                if connection is None:
                    emit_work_status(bridge, "terminal")
                    return 130, None
                client = WorkViewer(connection)
                gateway.push_async_callback(client.detach)
            finally:
                if defer_warmup:
                    os.environ.pop(_STARTUP_WARMUP, None)
            if journalled and work_turn.cancelled_before_submit():
                emit_work_status(bridge, "terminal")
                return 130, None
            try:
                emit_work_status(startup_bridge, "binding")
                review = review_header(query)
                snapshot = await bind(client, context, title, flags, key, mode, workspace, review)
            except WorkToolsUnavailable:
                if journalled and not work_turn.first and not work_turn.submission_started:
                    emit_work_status(bridge, "work_tools_unavailable")
                raise
            if journalled and work_turn.cancelled_before_submit():
                emit_work_status(bridge, "terminal")
                return 130, None
            if snapshot is None or query is None:
                if journalled:
                    emit_work_status(bridge, "journal_inactive")
                if images:
                    raise GatewayClientError("当前 Hermes 无法接收原生图片附件，任务尚未提交。")
                return None, snapshot and snapshot["stored_session_id"]
            session = snapshot["stored_session_id"]
            print("Session: " + session, file=sys.stderr, flush=True)
            emitter.bind_session(session)
            work_client = WorkGatewayClient(client, images, work_turn, startup_bridge) if images or work_turn else client
            view = GatewayChatView(work_client, snapshot, quiet=True, emitter=emitter)
            view.launch_api_key = key or None
            code = await view.run(query, oneshot=True)
            if not emitter.held:
                return code, session
            # One fresh admission in the same session, never a replay of the original input.
            partial, args, kwargs = emitter.held
            emitter.held = None
            stopped = work_turn.control[1]
            print(json.dumps({"type": "dimension.provider_wait", "bridge": bridge, "mode": "recovery",
                              "seconds": 2, "attempt": 1, "total": 1}), flush=True)
            await asyncio.wait([stopped], timeout=2)
            if not stopped.done():
                snapshot = await continuation_snapshot(client, session, view.finite_admission)
            if stopped.done() or not snapshot:
                emit_work_status(bridge, "terminal")
                if stopped.done():
                    return 130, session
                return emitter.emit_result(partial, *args, **kwargs), session
            work_turn.continued = True
            work_turn.submission_started = False
            emitter.carry_usage = partial
            emitter.first = True
            next_view = GatewayChatView(WorkGatewayClient(client, (), work_turn), snapshot, quiet=True, emitter=emitter)
            next_view.launch_api_key = key or None
            return await next_view.run(continue_truncated(query), oneshot=True), session
    except (GatewayClientError, WorkRecoveryError, OSError, TimeoutError, WebSocketException) as exc:
        message = str(exc) if isinstance(exc, (GatewayClientError, WorkRecoveryError)) else "Gateway connection/read failed; no local fallback"
        print("Error: " + message, file=sys.stderr)
        return emitter.emit_result({"failed": True, "error": message}, exit_code=1), None
    except KeyboardInterrupt:
        print("Detached; accepted work continues at the gateway.", file=sys.stderr)
        return emitter.emit_result({"interrupted": True}, exit_code=130), None
    finally:
        emitter.flush_text()


CONTINUE_TRUNCATED = (
    "上次回复被截断。请继续完成刚才的任务。先核对已经执行的操作、工具回执和当前文件，"
    "不要重复已完成的写入或外部操作。只做未完成的部分并验证结果，无法确认时说明情况。"
)


def continue_truncated(query):
    tag = review_header(query)
    return tag+CONTINUE_TRUNCATED if tag else CONTINUE_TRUNCATED


def retryable_truncation(result):
    return (isinstance(result, dict) and result.get("completed") is False
            and result.get("partial") is True and not result.get("interrupted")
            and result.get("failed") is True and result.get("failure_reason") == "truncated"
            and result.get("failure_retryable") is True
            and result.get("error") == "Response remained truncated after 4 continuation attempts")


async def continuation_snapshot(client, session, admission):
    # Recheck ownership after the stop window. A newer turn, pending control or
    # an ambiguous receipt leaves the existing manual recovery path intact.
    try:
        async with asyncio.timeout(5):
            row = await client.rpc("prompt.receipt", session_id=session, admission_id=admission)
            if (row.get("admission_id") != admission or row.get("status") != "terminal"
                    or row.get("outcome") != "failed" or type(row.get("execution_generation")) is not int):
                return None
            snapshot = await client.rpc("session.resume", session_id=session)
            if (snapshot.get("stored_session_id") == session and snapshot.get("pending") == []
                    and not snapshot.get("prompts")
                    and snapshot.get("execution_generation") == row["execution_generation"]):
                return snapshot
    except Exception:
        return None


class WorkTextStream:
    """Group adjacent Hermes deltas before sending them to Work's durable journal."""

    def __init__(self, emitter):
        self.emitter = emitter
        self.defer_partial = False
        self.held = None
        self.carry_usage = None
        self.loop = asyncio.get_running_loop()
        self.parts = []
        self.pending_chars = 0
        self.timer = None
        self.first = True

    def bind_session(self, session):
        return self.emitter.bind_session(session)

    def on_text_delta(self, text):
        if not text:
            return
        if self.first:
            self.first = False
            self.emitter.on_text_delta(text)
            return
        self.parts.append(text)
        self.pending_chars += len(text)
        if self.pending_chars >= 1024:
            self.flush_text()
        elif self.timer is None:
            self.timer = self.loop.call_later(0.040, self.flush_text)

    def flush_text(self):
        if self.timer is not None:
            self.timer.cancel()
            self.timer = None
        if self.parts:
            text = "".join(self.parts)
            self.parts.clear()
            self.pending_chars = 0
            self.emitter.on_text_delta(text)

    def on_tool_progress(self, *args, **kwargs):
        self.flush_text()
        self.first = True
        return self.emitter.on_tool_progress(*args, **kwargs)

    def emit_result(self, result, *args, **kwargs):
        self.flush_text()
        if self.defer_partial and retryable_truncation(result):
            self.defer_partial = False
            self.held = result, args, kwargs
            return kwargs.get("exit_code", 1)
        if self.carry_usage and isinstance(result, dict):
            result = dict(result)
            for name in ("input_tokens", "output_tokens", "total_tokens", "cache_read_tokens", "cache_write_tokens"):
                old, new = self.carry_usage.get(name), result.get(name)
                if type(old) is int and type(new) is int:
                    result[name] = old + new
            self.carry_usage = None
        # The native error card uses text before error. Keep the gateway diagnosis
        # alongside the partial reply without changing the stored session or deltas.
        if (isinstance(result, dict) and result.get("completed") is False
                and result.get("partial") is True and not result.get("interrupted")):
            error = result.get("error")
            text = result.get("final_response")
            if (isinstance(error, str) and re.fullmatch(
                    r"Response remained truncated after [1-9][0-9]{0,2} continuation attempts", error)
                    and isinstance(text, str) and text and text != error):
                result = dict(result, final_response=error + "\n\n" + text)
        return self.emitter.emit_result(result, *args, **kwargs)


async def stop_admission(view, turn):
    from hermes_cli.gateway_client import GatewayClientError

    # A stop can race the reply to prompt.submit. Only address the receipt accepted for this client.
    while not view.finite_admission and not turn.done():
        await asyncio.sleep(0.02)
    if not view.finite_admission:
        return False
    target = {"session_id": view.session_id, "admission_id": view.finite_admission}
    while True:
        receipt = await view.client.rpc("prompt.receipt", **target)
        if receipt["status"] == "terminal":
            return True
        try:
            if receipt["status"] == "queued":
                cancelled = await view.client.rpc("prompt.cancel", **target)
                if cancelled.get("status") == "terminal":
                    return True
            elif receipt["status"] == "started":
                await view.client.rpc("session.interrupt", session_id=view.session_id,
                                      execution_generation=receipt["execution_generation"])
                break
            else:
                return False
        except GatewayClientError as exc:
            if str(exc) != "stale_generation":
                raise
    while True:
        receipt = await view.client.rpc("prompt.receipt", **target)
        if receipt["status"] != "started":
            return receipt["status"] == "terminal"
        await asyncio.sleep(0.05)


def pending_control_message(view, message):
    """Expose the resume target without leaking another admission's control payload."""
    if not message or not message.startswith("Input required; detached without cancelling"):
        return message
    kinds = {prompt.get("kind") for prompt in view.prompts.values()}
    reason = "操作审批" if kinds == {"approval"} else "问题答复" if kinds == {"clarify"} else "用户输入"
    hint = f"Hermes 正在等待{reason}。客户端已断开此次输出，网关仍保留原任务。"
    if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,199}", view.session_id or ""):
        hint += f" 请在同一 Hermes 配置下打开终端，运行 hermes chat --resume {view.session_id} 查看当前状态并继续。"
    return hint


def lock_receipt(file):
    """Lock the leading byte until the file closes, including on process death."""
    file.seek(0)
    if os.name == "nt":
        import msvcrt
        msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl
        fcntl.flock(file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)


class PendingWriteReceipts:
    def __init__(self, directory, scope):
        self.directory = directory
        self.prefix = "pending-edit-" + hashlib.sha256(scope.encode()).hexdigest() + "-"
        self.file = None

    def remember(self, session, admission, prompt, generation):
        path = self.directory / (self.prefix + uuid.uuid4().hex + ".json")
        try:
            self.file = path.open("x+b")
            lock_receipt(self.file)
            self.file.write(b" " + json.dumps([session, admission, prompt, generation]).encode())
            self.file.flush()
        except OSError:
            self.forget()
            print("无法保存本轮审批的崩溃恢复记录。", file=sys.stderr)

    def forget(self):
        if self.file:
            path = Path(self.file.name)
            self.file.close()
            self.file = None
            self.remove(path)

    @staticmethod
    def remove(path):
        try:
            path.unlink(missing_ok=True)
        except PermissionError:
            pass  # Another recovery reader can briefly have the file open on Windows.

    async def recover(self, view, keep=None):
        from hermes_cli.gateway_client import GatewayClientError

        for path in self.directory.glob(self.prefix + "*.json"):
            try:
                file = path.open("r+b")
            except FileNotFoundError:
                continue
            with file:
                try:
                    lock_receipt(file)
                except OSError:
                    continue  # A live client still owns this approval.
                try:
                    session, admission, prompt_id, generation = json.loads(file.read())
                except (ValueError, UnicodeError):
                    continue
                if session != view.session_id:
                    continue
                if keep is not None:
                    if admission == keep:
                        # The exact button-requested admission will present its control again.
                        file.close()
                        self.remove(path)
                    # A reconnect may never stop a different admission.
                    continue
                prompt = view.prompts.get(prompt_id, {})
                if prompt.get("kind") == "approval" and prompt.get("execution_generation") == generation:
                    target = dict(session_id=session, admission_id=admission)
                    receipt = await view.client.rpc("prompt.receipt", **target)
                    if receipt.get("status") == "started" and receipt.get("execution_generation") == generation:
                        try:
                            await view.client.rpc("session.interrupt", session_id=session, execution_generation=generation)
                        except GatewayClientError as exc:
                            if str(exc) != "stale_generation":
                                raise
                        for _ in range(100):
                            receipt = await view.client.rpc("prompt.receipt", **target)
                            if receipt.get("status") != "started" or receipt.get("execution_generation") != generation:
                                break
                            await asyncio.sleep(0.1)
                        else:
                            raise RuntimeError("旧任务仍在停止中，请稍后继续。")
                    await view._reattach()
                    if view.failure:
                        raise view.failure
            self.remove(path)


class WorkRecoveryError(RuntimeError):
    pass


class WorkToolsUnavailable(WorkRecoveryError):
    pass


class WorkTurn:
    """One small receipt per native Work run. No prompt, response, or credential is copied."""
    def __init__(self, spec, workspace, title):
        self.path = Path(spec["file"])
        if not self.path.is_absolute() or self.path.name != "hermes-turn.json":
            raise ValueError("Invalid Work receipt path")
        self.attempt, self.input, self.first = (int(spec[k]) for k in ("attempt", "input", "recoverFirst"))
        if self.attempt < 1 or self.input < 1 or not 0 <= self.first < self.input:
            raise ValueError("Invalid Work turn revision")
        self.inspect_previous = spec.get("inspectPrevious") is True
        self.verify_patch = spec.get("verifyPatch") is True
        self.resolve_proof = spec.get("resolveUnknown") or ""
        self.submission_started = False
        self.continued = False
        self.control = None
        self.root = Path(workspace).resolve()
        self.scope = hashlib.sha256(json.dumps([os.path.normcase(os.path.realpath(workspace)), title]).encode()).hexdigest()

    def cancelled_before_submit(self):
        # A recoverable admission may already have executed. Never skip its reconciliation.
        if self.first or self.submission_started or not self.control:
            return False
        stopped = self.control[1]
        return stopped.done() and not stopped.cancelled() and stopped.result() is True

    async def previous(self, view, *, evidence=False, blocked=False):
        sid = view.session_id
        first = 1 if blocked else (self.input - 1 if evidence and self.inspect_previous else self.first)
        if not first:
            return None
        try:
            with self.path.open("rb") as f:
                record = json.loads(f.read(4097))
        except FileNotFoundError:
            return None  # Older clients and runs that stopped before reaching Hermes have no receipt.
        except (ValueError, UnicodeError) as exc:
            raise WorkRecoveryError("原任务回执无法读取，未重复提交。请核对任务记录。") from exc
        if (not isinstance(record, dict) or not isinstance(record.get("session"), str) or
                not isinstance(record.get("scope"), str) or type(record.get("attempt")) is not int or
                type(record.get("input")) is not int or record["attempt"] < 1 or record["input"] < 1 or
                (record.get("admission") is not None and not isinstance(record["admission"], str))):
            raise WorkRecoveryError("原任务回执无效，未重复提交。请核对任务记录。")
        if record["session"] != sid or record["scope"] != self.scope:
            return None
        if not (first <= record["input"] < self.input and
                self.attempt - record["attempt"] == self.input - record["input"]):
            return None
        if admission := record.get("admission"):
            return admission
        request_id = record.get("requestId")
        if isinstance(request_id, str) and re.fullmatch(r"[a-f0-9]{32}", request_id):
            pending = [row.get("admission_id") for row in view.pending if row.get("input_id") == request_id]
            if len(pending) == 1 and pending[0]:
                return pending[0]
            if not pending and not os.environ.get("HERMES_TUI_GATEWAY_URL", "").strip():
                try:
                    admission = await asyncio.to_thread(self.local_admission, sid, request_id)
                except (ImportError, OSError, ValueError, sqlite3.Error) as exc:
                    raise WorkRecoveryError("暂时无法查找 Hermes 的原任务回执，请稍后重试。") from exc
                if admission:
                    return admission
        raise WorkRecoveryError("原任务已开始提交，但未收到 Hermes 回执。请核对执行结果后再发送新要求。")

    @staticmethod
    def local_admission(sid, request_id):
        from hermes_cli.gateway_runtime import gateway_profile_home
        from hermes_constants import get_hermes_home

        # The gateway exposes request IDs for pending turns. For completed local turns,
        # use its ledger only to locate the ID, then verify the actual receipt over RPC.
        db = gateway_profile_home(get_hermes_home()) / "state.db"
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=1.0)) as conn:
            rows = conn.execute("SELECT admission_id FROM session_admissions "
                                "WHERE target_session_id=? AND request_id=? LIMIT 2", (sid, request_id)).fetchall()
        return rows[0][0] if len(rows) == 1 else None

    def remember(self, sid, admission, request_id=None):
        dest = self.path.with_name(".hermes-turn-" + uuid.uuid4().hex + ".tmp")
        record = dict(session=sid, scope=self.scope, attempt=self.attempt, input=self.input, admission=admission)
        if request_id is not None:
            record["requestId"] = request_id
        try:
            with dest.open("xb") as f:
                f.write(json.dumps(record).encode())
                f.flush()
                os.fsync(f.fileno())
            os.replace(dest, self.path)
        finally:
            dest.unlink(missing_ok=True)

    def patch_write_rows(self, reply):
        if not isinstance(reply, dict):
            return
        writes = reply.get("file_write_receipts")
        if reply.get("error") or reply.get("no_change") or reply.get("success") is not True or not isinstance(writes, list):
            return
        for write in writes[:256]:
            if not isinstance(write, list) or len(write) != 3 or not all(isinstance(item, str) for item in write):
                continue
            name, before, after = write
            if not all(re.fullmatch(r"[0-9a-f]{64}", value) for value in (before, after)) or before == after:
                continue
            try:
                rel = Path(name).resolve(strict=True).relative_to(self.root).as_posix()
            except (ValueError, OSError):
                continue
            if len(rel) <= 1024:
                yield name, rel, before, after

    def report_patch_writes(self, reply, bridge):
        if not self.verify_patch or not bridge:
            return
        for _, rel, before, after in self.patch_write_rows(reply):
            print(json.dumps({"type": "dimension.patch_write", "bridge": bridge,
                              "path": rel, "before": before, "after": after}, ensure_ascii=False), flush=True)

    def report_patch_scope(self, result, bridge):
        # An unrelated disk change can be omitted only when the completed admission
        # accounts for every tool call. With ordinary mixed commands, retain
        # native receipts and list unproven changes separately in the overview.
        if (not bridge or not isinstance(result, dict) or
                result.get("_messages_are_turn_suffix") is not True or result.get("_compressed") or
                result.get("failed") or result.get("interrupted") or result.get("partial") or
                result.get("error") or result.get("completed") is False):
            return
        messages = result.get("messages")
        if not isinstance(messages, list):
            return
        pending, seen, files = {}, set(), {}
        bases, refused, commands = {}, False, False
        for msg in messages:
            if not isinstance(msg, dict):
                return
            if msg.get("role") == "assistant":
                calls = msg.get("tool_calls") or []
                if not isinstance(calls, list):
                    return
                for call in calls:
                    if not isinstance(call, dict) or not isinstance(call.get("function"), dict):
                        return
                    identity, name = call.get("id"), call["function"].get("name")
                    if not isinstance(identity, str) or not identity or identity in seen or name not in (
                            "read_file", "search_files", "tool_search", "patch", "write_file",
                            "terminal", "work_project_checks"):
                        return
                    if name in ("terminal", "work_project_checks"):
                        commands = True
                    if self.verify_patch and (commands or name == "write_file"):
                        return
                    seen.add(identity)
                    pending[identity] = call["function"]
            elif msg.get("role") == "tool":
                identity = msg.get("tool_call_id")
                if not isinstance(identity, str) or identity not in pending:
                    return
                fn = pending.pop(identity)
                if fn["name"] not in ("patch", "write_file"):
                    continue
                try:
                    reply = json.loads(msg["content"])
                    # Only explicit pre-write refusals establish zero changes.
                    # Other failures may have left partial effects.
                    error = reply.get("error") if isinstance(reply, dict) else None
                    if not self.verify_patch and isinstance(error, str) and not reply.get("files_modified") and (
                            (fn["name"] == "write_file" and error.startswith("Refusing to overwrite ") and
                             "The file was NOT modified." in error) or
                            (fn["name"] == "patch" and error.startswith("Patch not applied: ") and
                             "changed since the last read or write" in error)):
                        refused = True
                        continue
                    if fn["name"] == "write_file":
                        args = json.loads(fn["arguments"])
                        if not isinstance(args, dict) or not isinstance(args.get("content"), str):
                            return
                        data = args["content"].encode("utf-8")
                        if (not isinstance(reply, dict) or reply.get("error") or reply.get("verified") is not True or
                                reply.get("bytes_written") != len(data) or not isinstance(reply.get("resolved_path"), str) or
                                reply.get("files_modified") != [reply["resolved_path"]]):
                            return
                        name = Path(reply["resolved_path"])
                        if not name.is_absolute():
                            return
                        rel = name.resolve().relative_to(self.root).as_posix()
                        if len(rel) > 1024:
                            return
                        if refused:
                            bases[rel] = ""
                        files[rel] = hashlib.sha256(data).hexdigest()
                        continue
                    rows = list(self.patch_write_rows(reply))
                    modified = reply.get("files_modified") if isinstance(reply, dict) else None
                    if (not isinstance(modified, list) or not rows or reply.get("files_created") or reply.get("files_deleted") or
                            sorted(modified) != sorted(row[0] for row in rows)):
                        return
                except (KeyError, TypeError, ValueError, OSError, RuntimeError):
                    return
                for _, rel, before, after in rows:
                    if rel not in files:
                        bases[rel] = before
                    elif files[rel] != before:
                        bases[rel] = ""
                    files[rel] = after
        if pending or not seen or len(files) > 128:
            return
        if self.verify_patch:
            if files:
                print(json.dumps({"type": "dimension.patch_scope", "bridge": bridge, "paths": sorted(files)},
                                 ensure_ascii=False), flush=True)
        elif not self.continued and not self.inspect_previous and not self.resolve_proof:
            if commands and not (files or refused):
                return  # Terminal-only work has no native mutation receipts.
            packet = {"type": "dimension.file_scope", "bridge": bridge, "files": files, "bases": bases}
            if commands:
                packet["mixedCommands"] = True
            print(json.dumps(packet, ensure_ascii=False), flush=True)

    def report_files(self, result, bridge, *, include_patch_receipts=True):
        # Use only this admission's structured tool responses, never assistant prose,
        # earlier history, or a path inferred from a directory-wide change.
        if not bridge or not isinstance(result, dict) or result.get("_messages_are_turn_suffix") is not True or result.get("_compressed"):
            return
        calls, files = {}, {}
        for msg in result.get("messages") or []:
            if not isinstance(msg, dict):
                continue
            if msg.get("role") == "assistant":
                for call in msg.get("tool_calls") or []:
                    if isinstance(call, dict) and isinstance(call.get("function"), dict) and isinstance(call.get("id"), str):
                        calls[call["id"]] = call["function"]
                continue
            fn = calls.pop(msg.get("tool_call_id"), {}) if msg.get("role") == "tool" else {}
            if fn.get("name") not in ("write_file", "patch"):
                continue
            try:
                reply = json.loads(msg["content"])
                if fn["name"] == "patch" and include_patch_receipts:
                    self.report_patch_writes(reply, bridge)
                if not isinstance(reply, dict) or reply.get("error") or not isinstance(reply.get("files_modified"), list):
                    continue
                write = fn["name"] == "write_file"
                if reply.get("verified" if write else "success") is not True:
                    continue
                args = json.loads(fn["arguments"]) if write else {}
                digest = ""
                if write and isinstance(args.get("content"), str):
                    expected = args["content"].encode("utf-8")
                    if len(expected) == reply.get("bytes_written"):
                        digest = hashlib.sha256(expected).hexdigest()
                for name in reply["files_modified"]:
                    path = Path(name)
                    if not path.is_absolute() or not path.is_relative_to(self.root):
                        continue
                    rel = path.relative_to(self.root)
                    if ".." in rel.parts or len(str(rel)) > 1024:
                        continue
                    if write and (len(reply["files_modified"]) != 1 or reply.get("resolved_path") != name):
                        continue
                    if rel in files or len(files) < 128:
                        files[rel] = digest
            except (KeyError, TypeError, ValueError, UnicodeError):
                continue
        for rel, digest in files.items():
            print(json.dumps({"type":"dimension.recovered_file","bridge":bridge,"path":rel.as_posix(),"sha256":digest}), flush=True)

    async def reconcile_unknown(self, view, bridge):
        """Only acknowledge the one lost execution that this Work run owns."""
        conflict = "hermes_unknown_execution_queued_conflict: 无法唯一确认原执行记录，请先在 Hermes 核对会话。"
        sid = view.session_id
        snapshot = await view.client.rpc("session.resume", session_id=sid)
        pending = snapshot.get("pending", [])
        if (snapshot.get("stored_session_id") != sid or len(pending) != 1 or
                pending[0].get("status") != "unknown"):
            raise WorkRecoveryError(conflict)
        row = pending[0]
        admission = row.get("admission_id")
        generation = row.get("execution_generation")
        if (type(generation) is not int or not admission or
                admission not in view.unknown_admissions() or
                await self.previous(view, blocked=True) != admission):
            raise WorkRecoveryError(conflict)
        proof = hashlib.sha256(json.dumps([self.scope, sid, admission, generation]).encode()).hexdigest()
        if not self.resolve_proof or self.resolve_proof != proof:
            emit_work_status(bridge, "unknown_turn", proof=proof)
            raise WorkRecoveryError("上次执行结果不明，请核对已完成的操作后再继续。")
        if self.cancelled_before_submit():
            raise WorkRecoveryError("已取消续接，原执行记录未更改。")
        await view.client.rpc("prompt.resolve_unknown", session_id=sid,
                              admission_id=admission, execution_generation=generation)
        after = await view.client.rpc("session.resume", session_id=sid)
        if after.get("stored_session_id") != sid or after.get("pending", None) != []:
            raise WorkRecoveryError(conflict)
        await view.adopt(after)
        view.recovery_target = None
        self.notice("unknown_resolved")

    async def recover(self, view, admission):
        try:
            receipt = await view.client.rpc("prompt.receipt", session_id=view.session_id,
                                            admission_id=admission, include_result=True)
        except Exception as exc:
            raise WorkRecoveryError("暂时无法向 Hermes 确认原任务状态，未重复提交。") from exc
        if receipt.get("admission_id") != admission:
            raise WorkRecoveryError("Hermes 回执与原任务不匹配，未重复提交。")
        status = receipt.get("status")
        view.recovered_admission = admission
        if status == "terminal":
            result = receipt.get("result")
            self.report_files(result, getattr(view, "artifact_bridge", ""))
            if receipt.get("outcome") in ("interrupted", "cancelled", "failed") or (
                isinstance(result, dict) and (result.get("failed") or result.get("interrupted") or result.get("completed") is False)
            ):
                self.notice("resume")
                return None
            text = result.get("final_response") if isinstance(result, dict) else None
            if receipt.get("outcome") != "completed" or not isinstance(text, str) or not text.strip():
                raise WorkRecoveryError("Hermes 尚未提供可核对的最终答复，未重复提交。")
            self.notice("completed")
            view._complete(admission, dict(outcome="completed", text=text, _receipt=receipt))
        elif status in ("queued", "started"):
            view.mine[admission] = None  # The native renderer owns replay and reconnect for this admission.
            generation = receipt.get("execution_generation")
            if status == "started" and isinstance(generation, int) and view.generation == generation and len(view.prompts) == 1:
                pid, prompt = next(iter(view.prompts.items()))
                if prompt.get("kind") == "approval" and prompt.get("execution_generation") == generation:
                    view.approval_owner = (admission, pid)
            self.notice("attached")
        else:
            raise WorkRecoveryError("Hermes 无法确定原任务是否执行完毕，未重复提交。请核对工作目录。")
        self.remember(view.session_id, admission)
        return receipt

    @staticmethod
    def notice(state):
        print(json.dumps({"type": "dimension.recovery", "state": state}), flush=True)


# Only these fixed Hermes diagnostics describe an actual provider retry. Ordinary
# thinking / agent text, URLs, exception bodies and other admissions stay private.
_RETRY_WAIT = re.compile(
    r"⏳ (?:waiting on provider —|the free model is busy —) retrying in (\d{1,4})s \(attempt (\d{1,3})/(\d{1,3})\)")
_CORRECTION_WAIT = re.compile(
    r"⏳ Work tool batch rejected — retrying in (\d{1,4})s \(attempt (\d{1,3})/(\d{1,3})\)")
_RECOVERY_WAIT = re.compile(
    r"⏳ Provider temporarily unavailable — retrying automatically in (\d{1,4})s \(cycle (\d{1,3})/(\d{1,3})\)"
    r"(?:; (?:send /stop to cancel|press Esc to stop|cancel the request to stop))?")


def provider_wait(text):
    if not isinstance(text, str) or len(text) > 180:
        return None
    for mode, pattern in (("retry", _RETRY_WAIT), ("recovery", _RECOVERY_WAIT), ("correction", _CORRECTION_WAIT)):
        match = pattern.fullmatch(text)
        if match:
            seconds, attempt, total = map(int, match.groups())
            if 0 < attempt <= total and seconds <= 3600:
                return mode, seconds, attempt, total
    return None


def verified_work_usage(result):
    """Require agreement with the CLI's accepted prompts before adding anything."""
    facts = result.get("dimension_work_usage")
    if not isinstance(facts, dict):
        return None
    keys = {"requests", "rejected", "missingInput", "missingCache",
            "acceptedInput", "acceptedCache", "rejectedInput", "rejectedCache",
            "rejectedOutput", "missingRejectedOutput"}
    if (facts.keys() != keys or
            any(type(n) is not int or not 0 <= n <= 2_000_000_000 for n in facts.values())):
        return None
    count, bad = facts["requests"], facts["rejected"]
    inp, hit = facts["acceptedInput"], facts["acceptedCache"]
    extra, cached = facts["rejectedInput"], facts["rejectedCache"]
    if (not 0 < count <= 1_000_000 or bad > count or
            not facts["missingInput"] <= facts["missingCache"] <= count or
            facts["missingRejectedOutput"] > bad or (not bad and (extra or facts["rejectedOutput"])) or
            (bad and not extra and not facts["missingInput"]) or
            hit > inp or cached > extra or inp + extra > 2_000_000_000 or
            type(result.get("input_tokens")) is not int or result["input_tokens"] != inp or
            (not facts["missingCache"] and (type(result.get("cache_read_tokens")) is not int
                                           or result["cache_read_tokens"] != hit))):
        return None
    return facts


def connect_work_stop(approval_bridge=False, receipts=None, work_turn=None):
    from hermes_cli import gateway_chat_view

    def report_status(status, **data):
        if work_turn:
            emit_work_status(approval_bridge, status, **data)

    def report_context(result):
        if not approval_bridge or not work_turn or not isinstance(result, dict):
            return
        used, window = result.get("last_prompt_tokens"), result.get("context_length")
        if type(used) is int and 0 < used <= 2_000_000_000:
            packet = {"type": "dimension.prompt_usage", "bridge": approval_bridge,
                      "used": used, "window": window if type(window) is int and 0 < window <= 2_000_000_000 else 0}
            if facts := verified_work_usage(result):
                packet["workUsage"] = facts
            print(json.dumps(packet), flush=True)
        if type(result.get("completed")) is bool:
            report_status("terminal")
            reason = result.get("turn_exit_reason")
            if result["completed"] is False and isinstance(reason, str):
                limit = re.fullmatch(r"max_iterations_reached\(([0-9]{1,9})/([0-9]{1,9})\)", reason)
                if limit:
                    report_status("iteration_limit", limit=int(limit.group(2)))

    class WorkView(gateway_chat_view.GatewayChatView):
        recovered_admission = None
        recovery_target = None
        artifact_bridge = approval_bridge
        active_approval = None
        approval_owner = None

        def flush_work_text(self):
            emitter = getattr(self, "emitter", None)
            if isinstance(emitter, WorkTextStream):
                emitter.flush_text()

        async def submit(self, text):
            if not work_turn or not self.finite:
                return await super().submit(text)
            original = self.recovery_target if receipts else await work_turn.previous(self)
            if original:
                existing = await work_turn.recover(self, original)
                if existing is not None:
                    return existing
            elif work_turn.inspect_previous:
                # A new message always goes to the model. Only recover evidence of prior
                # writes that the host missed during the crash.
                try:
                    prior = await work_turn.previous(self, evidence=True)
                    if prior:
                        receipt = await self.client.rpc("prompt.receipt", session_id=self.session_id, admission_id=prior, include_result=True)
                        if receipt.get("admission_id") == prior and receipt.get("status") == "terminal":
                            work_turn.report_files(receipt.get("result"), approval_bridge, include_patch_receipts=False)
                except (RuntimeError, OSError, TimeoutError):
                    pass
            return await super().submit(text)

        def _dispatch_event(self, kind, admission, payload):
            if (approval_bridge and work_turn and self.finite and admission and
                    admission == self.finite_admission and kind == "thinking.delta" and isinstance(payload, dict)):
                if wait := provider_wait(payload.get("text")):
                    mode, seconds, attempt, total = wait
                    self.flush_work_text()
                    print(json.dumps({"type": "dimension.provider_wait", "bridge": approval_bridge, "mode": mode,
                                      "seconds": seconds, "attempt": attempt, "total": total}), flush=True)
            return super()._dispatch_event(kind, admission, payload)

        def _complete(self, admission, payload):
            self.flush_work_text()
            if isinstance(payload.get("_receipt"), dict) and payload["_receipt"].get("admission_id") == admission:
                report_context(payload["_receipt"].get("result"))
            if (work_turn and admission and isinstance(payload.get("_receipt"), dict) and
                    payload["_receipt"].get("admission_id") == admission):
                result = payload["_receipt"].get("result")
                if self.recovered_admission == admission or work_turn.verify_patch:
                    work_turn.report_files(result, approval_bridge)
                if work_turn.verify_patch or (admission == self.finite_admission and not self.recovered_admission):
                    work_turn.report_patch_scope(result, approval_bridge)
            return super()._complete(admission, payload)

        def _tool_complete(self, admission, payload):
            if (work_turn and work_turn.verify_patch and admission and admission == self.finite_admission and
                    payload.get("tool_name") == "patch" and not payload.get("is_error")):
                try:
                    reply = json.loads(payload.get("result", ""))
                except (TypeError, ValueError):
                    pass
                else:
                    work_turn.report_patch_writes(reply, approval_bridge)
            return super()._tool_complete(admission, payload)

        async def _settled_result(self, admission):
            result = await super()._settled_result(admission)
            self.flush_work_text()
            if (work_turn and approval_bridge and work_turn.control and not work_turn.continued
                    and not work_turn.first and not work_turn.resolve_proof and not work_turn.inspect_previous
                    and admission and admission == self.finite_admission and not self.recovered_admission
                    and not self.prompts and not self.active_approval and isinstance(self.emitter, WorkTextStream)
                    and retryable_truncation(result)):
                self.emitter.defer_partial = True
            else:
                report_context(result)
            if work_turn and (self.recovered_admission == admission or work_turn.verify_patch):
                work_turn.report_files(result, approval_bridge)
            if work_turn and (work_turn.verify_patch or
                              (admission and admission == self.finite_admission and not self.recovered_admission)):
                work_turn.report_patch_scope(result, approval_bridge)
            return result

        def _request(self, admission, payload):
            super()._request(admission, payload)
            if approval_bridge and payload.get("kind") == "approval":
                self.approval_owner = (admission, payload["prompt_id"])

        def _finite_block(self, admission):
            # Reattach replaces prompts from a snapshot and can skip the settled event.
            if self.active_approval:
                _, _, old_id, generation = self.active_approval
                if self.prompts.get(old_id, {}).get("execution_generation") != generation:
                    self.close_work_approval()
            message = super()._finite_block(admission)
            if not message or not message.startswith("Input required; detached without cancelling"):
                return message
            if not approval_bridge or len(self.prompts) != 1:
                return pending_control_message(self, message)
            prompt_id, prompt = next(iter(self.prompts.items()))
            if (self.approval_owner != (admission, prompt_id) or prompt["kind"] != "approval" or
                    not {"once", "deny"}.issubset(prompt.get("choices", [])) or
                    not isinstance(prompt.get("execution_generation"), int)):
                return pending_control_message(self, message)
            if self.active_approval is None:
                # The gateway redacts these fields. File contents and control payloads
                # from other admissions never enter the client event stream.
                token = uuid.uuid4().hex
                if receipts:
                    receipts.remember(self.session_id, admission, prompt_id, prompt["execution_generation"])
                self.active_approval = (token, admission, prompt_id, prompt["execution_generation"])
                self.flush_work_text()
                print(json.dumps({"type": "dimension.approval", "bridge": approval_bridge, "token": token,
                                  "command": str(prompt.get("command") or "")[:600],
                                  "description": str(prompt.get("description") or "")[:400]}), flush=True)
            return None

        def close_work_approval(self):
            if receipts:
                receipts.forget()
            self.flush_work_text()
            print(json.dumps({"type": "dimension.approval.closed", "bridge": approval_bridge,
                              "token": self.active_approval[0]}), flush=True)
            self.active_approval = None

        def _settled(self, admission, payload):
            super()._settled(admission, payload)
            if self.active_approval and self.active_approval[2] == payload.get("prompt_id"):
                self.close_work_approval()

        async def answer_approval(self, line):
            try:
                packet = json.loads(line)
            except (ValueError, UnicodeError):
                return
            current = self.active_approval
            if not current or not isinstance(packet, dict) or packet.get("token") != current[0]:
                return
            _, admission, prompt_id, generation = current
            prompt = self.prompts.get(prompt_id, {})
            choice = packet.get("choice")
            if (choice not in ("once", "deny") or admission != self.finite_admission or
                    self.approval_owner != (admission, prompt_id) or
                    prompt.get("execution_generation") != generation or choice not in prompt.get("choices", [])):
                return
            if self.responded_token == current[0]:
                return
            self.responded_token = current[0]
            try:
                await self.client.rpc("approval.respond", session_id=self.session_id,
                                      execution_generation=generation, prompt_id=prompt_id, choice=choice)
            except Exception as exc:
                # A settled control can race an external viewer or timeout.
                if self.active_approval == current:
                    self._fail(exc)

        async def run(self, query=None, *, oneshot=False):
            if not oneshot or not hasattr(self, "finite_admission"):
                return await super().run(query, oneshot=oneshot)
            if work_turn and (work_turn.resolve_proof or self.unknown_admissions()):
                self.finite = True
                await work_turn.reconcile_unknown(self, approval_bridge)
            if receipts:
                if work_turn and work_turn.first:
                    self.recovery_target = await work_turn.previous(self)
                await receipts.recover(self, self.recovery_target)
            loop = asyncio.get_running_loop()
            control = work_turn.control if work_turn else None
            responses, stopped = control or watch_work_input(approval_bridge, work_turn)
            self.responded_token = None

            async def dispatch_responses():
                while True:
                    await self.answer_approval(await responses.get())

            if work_turn and work_turn.cancelled_before_submit():
                report_status("terminal")
                return 130
            responder = asyncio.create_task(dispatch_responses())
            turn = asyncio.create_task(super().run(query, oneshot=True))
            try:
                done, _ = await asyncio.wait((turn, stopped), return_when=asyncio.FIRST_COMPLETED)
                if stopped in done and stopped.result():
                    if (work_turn and not self.recovery_target and not self.finite_admission and
                            not work_turn.submission_started):
                        # Both operations run on this loop. Cancel before prompt.submit can cross the wire.
                        turn.cancel()
                        await asyncio.gather(turn, return_exceptions=True)
                        report_status("terminal")
                        return 130
                    try:
                        async with asyncio.timeout(4.5):
                            if await stop_admission(self, turn):
                                report_status("terminal")
                    except TimeoutError:
                        pass
                    return 130
                if turn in done:
                    return await turn
                return 130
            finally:
                if not getattr(getattr(self, "emitter", None), "held", None):
                    stopped.cancel()
                turn.cancel()
                responder.cancel()
                await asyncio.gather(turn, responder, return_exceptions=True)

    gateway_chat_view.GatewayChatView = WorkView


def use_checkout_locales(binary):
    """A managed Hermes Python workspace can omit the checkout's bundled catalogs."""
    if os.environ.get("HERMES_BUNDLED_LOCALES") or not Path(binary).is_absolute():
        return
    from importlib.util import find_spec
    spec = find_spec("hermes_cli")
    if not spec or not spec.origin:
        return
    bundled = Path(spec.origin).parent.parent / "locales" / "en.yaml"
    checkout = Path(binary).parent.parent / "hermes-agent" / "locales"
    if not bundled.is_file() and (checkout / "en.yaml").is_file():
        os.environ["HERMES_BUNDLED_LOCALES"] = str(checkout)


def packaged_checkpoint_store():
    # Only trust the installed client layout. A project checkout or the current
    # working directory must never be searched for executable dependencies.
    runtime = Path(__file__).resolve().parent
    if runtime.name != "runtime" or runtime.parent.parent.name != "native-release":
        return None
    app = runtime.parent.parent.parent
    cache = app / "native-runtime" / "checkpoint-git"
    if app.name != "app" or not cache.is_dir():
        return None
    from pm.paths import lockfile_path
    from pm.store import current_target
    try:
        pin = json.loads(lockfile_path().read_bytes())["packages"]["git"]["artifacts"][current_target()]["sha256"]
    except (KeyError, TypeError):
        return None
    if not isinstance(pin, str) or not re.fullmatch(r"[0-9a-f]{64}", pin):
        return None
    store = cache / pin / "tools"
    if (not store.resolve().is_relative_to(app) or not (store / "facts.json").is_file()
            or not (store.parent / "manifest.json").is_file()):
        return None
    expected = {"format":"dimension-hermes-checkpoints-v1", "artifact":pin, "store":"tools"}
    return store if json.loads((store.parent / "manifest.json").read_bytes()) == expected else None


def borrow_checkpoint_tools(binary, args):
    """Prefer a working local Git, then the exact client-bundled pin.

    Preserve explicit runtime selection, remote gateways, and the profile's
    writable packages when the bundled fallback is needed. A running gateway
    is never reconfigured. No dependency acquisition runs in this probe.
    """
    home = os.environ.get("HERMES_HOME")
    if (sys.platform != "win32" or "--checkpoints" not in args or
            "HERMES_RUNTIME_DIR" in os.environ or os.environ.get("HERMES_TUI_GATEWAY_URL") or
            (home and not Path(home).is_absolute()) or not Path(binary).is_absolute()):
        return
    try:
        owner = Path(binary).resolve().parent.parent
        profile = Path(home).resolve() if home else owner
        tools = owner / "tools"
        if not Path(sys.executable).resolve().is_relative_to(owner / "installs"):
            return
        from pm.paths import store_root
        private = profile / "tools"
        original = store_root().resolve()
        if original not in (private, tools):
            return
        empty_private = (original == private and not profile.is_relative_to(owner)
                         and (not private.exists() or not any(private.iterdir())))
        env = {k:v for k,v in os.environ.items() if k.upper() in {
            "SYSTEMROOT","SYSTEMDRIVE","WINDIR","COMSPEC","PATH","PATHEXT","TEMP","TMP",
            "USERPROFILE","LOCALAPPDATA","APPDATA","PROGRAMFILES","PROGRAMW6432","PROGRAMFILES(X86)",
            "PROGRAMDATA","PROCESSOR_ARCHITECTURE","HOMEDRIVE","HOMEPATH","HERMES_HOME"}}
        def usable(candidate, writable=None):
            if not candidate or not (candidate / "facts.json").is_file():
                return False
            try:
                # Resolve the locked package before starting any client threads. PM uses the
                # process override for reads, so restore it even if the chosen store is broken.
                os.environ["HERMES_RUNTIME_DIR"] = str(candidate)
                try:
                    from pm.install import env_for, installed_package
                    from pm.paths import writable_store_root

                    if writable and writable_store_root().resolve() != writable:
                        return False
                    package = installed_package("git")
                    if not package or not package.binary or not package.binary.resolve().is_relative_to(candidate.resolve()):
                        return False
                    git_env = env_for("git", base_env={**env, "HERMES_RUNTIME_DIR": str(candidate)})
                finally:
                    os.environ.pop("HERMES_RUNTIME_DIR", None)

                result = subprocess.run([str(package.binary), "--version"], cwd=owner, env=git_env,
                                        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), timeout=3, check=False)
                return result.returncode == 0 and result.stdout.startswith(b"git version ")
            except (ImportError, OSError, ValueError, RuntimeError, TypeError, subprocess.SubprocessError):
                return False
        if empty_private and usable(tools):
            os.environ["HERMES_RUNTIME_DIR"] = str(tools)
            return
        package = packaged_checkpoint_store()
        if not package or (not empty_private and usable(original)):
            return
        # Only select our bundle if Hermes itself confirms that every other
        # package can still resolve and install through the original writable store.
        if usable(package, original):
            os.environ["HERMES_RUNTIME_DIR"] = str(package)
    except (OSError, ImportError, ValueError, RuntimeError, subprocess.SubprocessError):
        return


def ensure_work_temp(context):
    """Git Bash emits a warning before every command when its Windows temp path
    is missing. That line corrupts Hermes' file-size and SHA-256 probes. Only
    replace broken per-process paths. The user's environment stays unchanged."""
    if os.name != "nt":
        return
    keys = ("TEMP", "TMP", "TMPDIR")
    def usable(value):
        try:
            return bool(value and os.path.isabs(value) and os.path.isdir(value) and os.access(value, os.W_OK))
        except (OSError, ValueError):
            return False
    broken = [k for k in keys if not usable(os.environ.get(k))]
    if not broken:
        return
    replacement = next((os.environ[k] for k in keys if k not in broken), None)
    if not replacement:
        data = (context or {}).get("dataDir")
        if not data or not os.path.isabs(data) or Path(data).name != "plugin-data":
            return
        folder = Path(data).parent / "hermes-temp"
        try:
            folder.mkdir(exist_ok=True)
        except OSError:
            return
        if not usable(str(folder)):
            return
        replacement = str(folder)
    for key in broken:
        os.environ[key] = replacement


def main():
    binary, *args = sys.argv[1:]
    context = json.loads(os.environ.pop("DIMENSION_WORK_PLUGIN_CONTEXT", "null"))
    images = json.loads(os.environ.pop("DIMENSION_HERMES_WORK_IMAGES", "[]"))
    ensure_work_temp(context)
    use_checkout_locales(binary)
    borrow_checkpoint_tools(binary, args)
    control = os.environ.pop("DIMENSION_HERMES_CONTROL_STDIN", "") == "1"
    work_turn = json.loads(os.environ.pop("DIMENSION_HERMES_WORK_TURN", "null"))
    edit_mode = os.environ.pop("DIMENSION_HERMES_EDIT_MODE", "") or None
    key = os.environ.pop("DIMENSION_HERMES_LAUNCH_KEY", "")
    def option(name):
        return args[args.index(name) + 1] if name in args else None
    flags = {field: value for name, field in (("-m", "model"), ("--provider", "provider"),
             ("--base-url", "base_url"), ("--reasoning", "reasoning")) if (value := option(name))}
    for name, field in (("--yolo", "yolo"), ("--checkpoints", "checkpoints"), ("--accept-hooks", "accept_hooks"), ("--ignore-rules", "ignore_rules")):
        if name in args:
            flags[field] = True
    if option("-t"):
        flags["toolsets"] = option("-t").split(",")
    journal = None
    bridge = ""
    try:
        from hermes_cli._parser import build_top_level_parser
        from hermes_cli.gateway_chat_startup import launch_gateway_chat
        if control:
            bridge = os.environ.pop("DIMENSION_HERMES_APPROVAL_BRIDGE", "")
            receipts = None
            if bridge and option("--query-file") and option("-c"):
                scope = json.dumps([option("-c"), (context or {}).get("runId")])
                receipts = PendingWriteReceipts(Path(option("--query-file")).parent, scope)
            journal = WorkTurn(work_turn, option("--in"), option("-c")) if work_turn and edit_mode else None
            connect_work_stop(bridge, receipts, journal)
            configure_work_gateway()
        gateway = True
    except ImportError:
        if images:
            raise RuntimeError("当前 Hermes 缺少图片投递所需的网关，任务尚未提交。")
        if edit_mode in ("auto", "ask"):
            raise RuntimeError("此 Hermes 安装缺少编辑审批接入口，无法按所选权限开始任务。")
        gateway, session = False, None
    if gateway:
        session = None
        if context or edit_mode:
            query_file = option("--query-file")
            query = None
            if query_file and query_file != "-" and not option("--image"):
                try:
                    query = Path(query_file).read_text(encoding="utf-8-sig", errors="replace")
                except OSError as exc:
                    raise RuntimeError(f"无法读取 Hermes 任务输入：{exc}") from exc
                if not query.strip():
                    raise RuntimeError("Hermes 任务输入为空。")
            exit_code, session = asyncio.run(bound_chat(
                context, option("-c"), flags, key, edit_mode, option("--in"), query, images, journal, bridge))
            if exit_code is not None:
                return exit_code
    # Never downgrade an explicit review into an unrestricted legacy CLI turn.
    if option("--query-file") and option("--query-file") != "-":
        fallback_query = Path(option("--query-file")).read_text(encoding="utf-8-sig", errors="replace")
        if review_header(fallback_query):
            print(REVIEW_UNSUPPORTED, file=sys.stderr)
            return 1
    if gateway and (session or not context):
        # Use the installed CLI's chat entry point and stream emitter in the same
        # interpreter. Relaunching hermes.exe can bootstrap a second installation
        # when HERMES_HOME points at a different profile.
        parser, _, _ = build_top_level_parser()
        launch = ["chat", "--resume", session, "--format", "stream-json",
                  "--query-file", option("--query-file")] if session else args
        if session and option("--image"):
            launch += ["--image", option("--image")]
        resumed = parser.parse_args(launch)
        resumed.api_key = key or None
        return launch_gateway_chat(resumed)
    if context:
        print("此版本的 Hermes 未提供会话 MCP，使用当前 CLI 自带工具。", file=sys.stderr)
    if key:
        args += ["--api-key", key]
    return subprocess.call([binary, *args])


if __name__ == "__main__":
    sys.exit(main())
