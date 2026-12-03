"""Attach Work's scoped tools before handing the unmodified query to Hermes CLI."""
import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import uuid


async def bind(context, title, flags, key):
    from hermes_cli.gateway_client import connect_gateway, GatewayClientError

    bridge = str(Path(__file__).with_name("hermes-work.mjs"))
    node = context.pop("node")
    server = {"name": "dimension", "command": node, "args": [bridge, json.dumps(context, separators=(",", ":"))], "env": []}
    editor = {"mcp_servers": [server]}
    async with connect_gateway() as client:
        description = await client.rpc("runtime.describe")
        if "acp-session-mcp-v1" not in description.get("capabilities", []):
            return None
        credentials = {"api_key": key} if key else {}
        try:
            row = await client.rpc("session.resume", title=title, editor=editor, **credentials)
        except GatewayClientError as exc:
            if str(exc) != "not_found":
                raise
            row = await client.rpc("session.create", request_id=uuid.uuid5(uuid.NAMESPACE_URL, title).hex,
                                   source="acp", title=title, cwd=context["workspace"], cwd_explicit=True,
                                   editor=editor, **flags, **credentials)
        return row["stored_session_id"]


async def stop_admission(view, turn):
    from hermes_cli.gateway_client import GatewayClientError

    # A stop can race the reply to prompt.submit. Only address the receipt accepted for this client.
    while not view.finite_admission and not turn.done():
        await asyncio.sleep(0.02)
    if turn.done():
        return
    target = {"session_id": view.session_id, "admission_id": view.finite_admission}
    while True:
        receipt = await view.client.rpc("prompt.receipt", **target)
        try:
            if receipt["status"] == "queued":
                await view.client.rpc("prompt.cancel", **target)
            elif receipt["status"] == "started":
                await view.client.rpc("session.interrupt", session_id=view.session_id,
                                      execution_generation=receipt["execution_generation"])
            return
        except GatewayClientError as exc:
            if str(exc) != "stale_generation":
                raise


def connect_work_stop():
    from hermes_cli import gateway_chat_view

    # Install the viewer only in this short-lived CLI child. The original viewer still submits
    # the query, resumes sessions, renders events and decides the normal exit code.
    class WorkView(gateway_chat_view.GatewayChatView):
        async def run(self, query=None, *, oneshot=False):
            if not oneshot or not hasattr(self, "finite_admission"):
                return await super().run(query, oneshot=oneshot)
            loop = asyncio.get_running_loop()
            stopped = loop.create_future()

            def watch_input():
                try:
                    os.read(0, 1)
                except OSError:
                    pass
                if not loop.is_closed():
                    try:
                        loop.call_soon_threadsafe(lambda: None if stopped.done() else stopped.set_result(None))
                    except RuntimeError:
                        pass

            threading.Thread(target=watch_input, daemon=True).start()
            turn = asyncio.create_task(super().run(query, oneshot=True))
            try:
                done, _ = await asyncio.wait((turn, stopped), return_when=asyncio.FIRST_COMPLETED)
                if turn in done:
                    return await turn
                await stop_admission(self, turn)
                return 130
            finally:
                stopped.cancel()
                turn.cancel()
                await asyncio.gather(turn, return_exceptions=True)

    gateway_chat_view.GatewayChatView = WorkView


def main():
    binary, *args = sys.argv[1:]
    context = json.loads(os.environ.pop("DIMENSION_WORK_PLUGIN_CONTEXT", "null"))
    control = os.environ.pop("DIMENSION_HERMES_CONTROL_STDIN", "") == "1"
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
    try:
        from hermes_cli._parser import build_top_level_parser
        from hermes_cli.gateway_chat_startup import launch_gateway_chat
        if control:
            connect_work_stop()
        session = asyncio.run(bind(context, option("-c"), flags, key)) if context else None
        gateway = True
    except ImportError:
        gateway, session = False, None
    if gateway and (session or not context):
        # Use the installed CLI's chat entry point and stream emitter in the same
        # interpreter. Relaunching hermes.exe can bootstrap a second installation
        # when HERMES_HOME points at a different profile.
        parser, _, _ = build_top_level_parser()
        launch = ["chat", "--resume", session, "--format", "stream-json",
                  "--query-file", option("--query-file")] if session else args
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
