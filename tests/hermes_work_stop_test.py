"""Exercise the client that stops a single Hermes gateway admission."""
import asyncio
from contextlib import asynccontextmanager, redirect_stdout
import io
import json
import os
import re
import importlib.util
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch


path = Path(__file__).resolve().parents[1] / "runtime" / "hermes-work-session.py"
spec = importlib.util.spec_from_file_location("hermes_work_session", path)
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)

class WorkViewerTests(unittest.IsolatedAsyncioTestCase):
    async def test_only_latest_subscription_leaves_before_socket_close(self):
        calls = []
        async def rpc(method, **params):
            calls.append((method, params))
            return dict(stored_session_id="local", subscription_id=str(len(calls)))
        viewer = adapter.WorkViewer(SimpleNamespace(rpc=rpc))
        async with adapter.AsyncExitStack() as stack:
            stack.callback(calls.append, "closed")
            stack.push_async_callback(viewer.detach)
            await viewer.rpc("session.create")
            await viewer.rpc("session.resume")
            await viewer.rpc("prompt.submit", text="go")
        await viewer.detach()
        self.assertEqual(calls[3:], [("session.detach", dict(session_id="local", subscription_id="2")), "closed"])

    async def test_legacy_snapshot_does_not_send_detach(self):
        client = SimpleNamespace(rpc=AsyncMock(return_value=dict(session_id="local")))
        viewer = adapter.WorkViewer(client)
        await viewer.rpc("session.resume")
        await viewer.detach()
        client.rpc.assert_awaited_once_with("session.resume")

    async def test_failed_cleanup_preserves_original_failure(self):
        viewer = adapter.WorkViewer(SimpleNamespace(rpc=AsyncMock(side_effect=ConnectionError())))
        viewer.subscriptions["local"] = "s"
        with self.assertRaisesRegex(ValueError, "original"):
            async with adapter.AsyncExitStack() as stack:
                stack.push_async_callback(viewer.detach)
                raise ValueError("original")

    async def test_cancel_during_detach_propagates(self):
        viewer = adapter.WorkViewer(SimpleNamespace(rpc=AsyncMock(side_effect=asyncio.CancelledError())))
        viewer.subscriptions["local"] = "s"
        with self.assertRaises(asyncio.CancelledError):
            await viewer.detach()


class WorkDiscoveryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.row = dict(stored_session_id="local", revision=3, execution_generation=7,
                        info=dict(source="acp", enabled_toolsets=["terminal"]))
        self.servers = [{"name": "dimension"}]
        self.client = SimpleNamespace(rpc=AsyncMock(return_value=dict(
            operation="editor_mcp", session_id="local", revision=4, execution_generation=8,
            mcp_servers=["dimension"])))

    async def test_fenced_recovery_updates_next_approval_generation(self):
        await adapter.ensure_work_tools(self.client, self.row, self.servers)
        self.client.rpc.assert_awaited_once()
        call = self.client.rpc.await_args
        self.assertEqual(call.args, ("session.mutate",))
        self.assertEqual(call.kwargs["expected_generation"], 7)
        self.assertEqual(call.kwargs["expected_revision"], 3)
        self.assertEqual(call.kwargs["payload"], {"mcp_servers": self.servers})
        self.assertEqual((self.row["revision"], self.row["execution_generation"]), (4, 8))

    async def test_no_rebind_when_ready_or_inventory_unavailable(self):
        for names in (["mcp-editor_dimension_cafe1234"], None, []):
            self.row["info"]["enabled_toolsets"] = names
            await adapter.ensure_work_tools(self.client, self.row, self.servers)
        self.client.rpc.assert_not_awaited()

    async def test_dont_replace_another_editor_or_interrupt_live_work(self):
        for extra in (dict(running=True), dict(pending=[1]), dict(prompts=[1]),
                      dict(info=dict(source="acp", enabled_toolsets=["mcp-editor_other_01234567"]))):
            with self.assertRaises(RuntimeError):
                await adapter.ensure_work_tools(self.client, {**self.row, **extra}, self.servers)
        self.client.rpc.assert_not_awaited()

    async def test_incomplete_reconnect_stops_before_prompt(self):
        original = self.client.rpc.return_value
        for change in (dict(mcp_servers=[]), dict(session_id="other"), dict(execution_generation=7)):
            self.client.rpc.return_value = {**original, **change}
            with self.assertRaises(RuntimeError):
                await adapter.ensure_work_tools(self.client, self.row, self.servers)
        self.assertEqual(self.client.rpc.await_count, 3)
        self.assertEqual(self.row["revision"], 3)


class WorkTextStreamTests(unittest.IsolatedAsyncioTestCase):
    async def test_immediate_first_fragment_and_timed_flush_preserve_whitespace(self):
        events = []
        flushed = asyncio.Event()
        def record(text):
            events.append(text)
            if len(events) == 2:
                flushed.set()
        stream = adapter.WorkTextStream(SimpleNamespace(on_text_delta=record))
        stream.on_text_delta("中")
        stream.on_text_delta(" ")
        stream.on_text_delta("\n🐭")
        self.assertEqual(events, ["中"])
        await asyncio.wait_for(flushed.wait(), 1)
        self.assertEqual(events, ["中", " \n🐭"])
        self.assertIsNone(stream.timer)

    async def test_truncated_result_keeps_diagnosis_and_verbatim_fragment(self):
        stream = adapter.WorkTextStream(SimpleNamespace(emit_result=lambda result: result))
        reason = "Response remained truncated after 4 continuation attempts"
        raw = "原样保留  \n\n  fragment"
        result = dict(completed=False, partial=True, error=reason, final_response=raw)
        self.assertEqual(stream.emit_result(result)["final_response"], reason + "\n\n" + raw)
        self.assertEqual(result["final_response"], raw)
        for override in [dict(completed=True), dict(partial=False), dict(interrupted=True),
                         dict(error="other"), dict(error=reason+"?"), dict(final_response=reason)]:
            original = {**result, **override}
            self.assertIs(stream.emit_result(original), original)

    async def test_size_bound_tool_order_and_final_flush(self):
        events = []
        stream = adapter.WorkTextStream(SimpleNamespace(
            on_text_delta=lambda s: events.append(("text", s)),
            on_tool_progress=lambda k: events.append(("tool", k)),
            emit_result=lambda r: events.append(("result", r)) or 7,
        ))
        stream.on_text_delta("First")
        stream.on_text_delta("a" * 1024)
        stream.on_text_delta(" still before edit")
        stream.on_tool_progress("tool.started")
        stream.on_tool_progress("tool.completed")
        stream.on_text_delta("\nNext")
        stream.on_text_delta(" tail ")
        self.assertEqual(stream.emit_result("done"), 7)
        stream.flush_text()
        self.assertEqual(events, [
            ("text", "First"), ("text", "a" * 1024), ("text", " still before edit"),
            ("tool", "tool.started"), ("tool", "tool.completed"),
            ("text", "\nNext"), ("text", " tail "), ("result", "done"),
        ])


class AutoContinueTests(unittest.IsolatedAsyncioTestCase):
    def test_only_typed_truncation_is_eligible(self):
        row = dict(failed=True, partial=True, completed=False, failure_reason="truncated", failure_retryable=True,
                   error="Response remained truncated after 4 continuation attempts")
        self.assertTrue(adapter.retryable_truncation(row))
        for key in row:
            self.assertFalse(adapter.retryable_truncation({**row, key: None}))
        self.assertFalse(adapter.retryable_truncation({**row, "interrupted": True}))
        self.assertFalse(adapter.retryable_truncation({"error": row["error"]}))

    async def test_fresh_idle_session_required(self):
        receipt = dict(admission_id="a", status="terminal", outcome="failed", execution_generation=5)
        snapshot = dict(stored_session_id="s", execution_generation=5, pending=[], prompts=[])
        async def check(row, snap):
            return await adapter.continuation_snapshot(SimpleNamespace(rpc=AsyncMock(side_effect=[row, snap])), "s", "a")
        self.assertEqual(await check(receipt, snapshot), snapshot)
        for change in [dict(status="unknown"), dict(outcome="interrupted"), dict(admission_id="b"),
                       dict(status="started"), dict(execution_generation=None)]:
            self.assertIsNone(await check({**receipt, **change}, snapshot))
        for change in [dict(stored_session_id="other"), dict(execution_generation=6), dict(pending=[{}]),
                       dict(prompts=[{"kind":"approval"}]), dict(pending=None)]:
            self.assertIsNone(await check(receipt, {**snapshot, **change}))
        self.assertIsNone(await check(receipt, TimeoutError()))

    async def test_usage_counts_both_admissions_once(self):
        stream = adapter.WorkTextStream(SimpleNamespace(emit_result=lambda result: result))
        stream.carry_usage = dict(input_tokens=20, output_tokens=5, cache_read_tokens=10)
        result = dict(input_tokens=30, output_tokens=12, cache_read_tokens=15)
        self.assertEqual(stream.emit_result(result), dict(input_tokens=50, output_tokens=17, cache_read_tokens=25))
        self.assertIs(stream.emit_result(result), result)


class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.profile = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.cache = self.profile / "models_dev_cache.json"
        self.archive = path.with_name("models-dev.json.xz")

    def test_concurrent_startups_publish_one_complete_catalog(self):
        import hashlib
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=3) as pool:
            writes = list(pool.map(lambda _: adapter.seed_catalog(self.profile, {}, self.archive), range(3)))
        self.assertEqual(sum(writes), 1)
        self.assertEqual(hashlib.sha256(self.cache.read_bytes()).hexdigest(), adapter._CATALOG_SHA256)
        self.assertIn("deepseek", json.loads(self.cache.read_bytes()))
        self.assertEqual(list(self.profile.iterdir()), [self.cache])

    def test_mirror_and_existing_files_are_left_alone(self):
        for value in ({"url":"https://mirror.invalid/api.json"}, "unknown", None):
            self.assertFalse(adapter.seed_catalog(self.profile, {"models_dev":value}, self.archive))
        self.assertFalse(self.cache.exists())
        self.cache.with_suffix(".etag").write_text("existing")
        self.assertFalse(adapter.seed_catalog(self.profile, {}, self.archive))
        self.cache.with_suffix(".etag").unlink()
        self.cache.write_bytes(b"existing")
        self.assertFalse(adapter.seed_catalog(self.profile, {}, self.archive))
        self.assertEqual(self.cache.read_bytes(), b"existing")

    def test_wrong_archive_never_published(self):
        import lzma
        archive = self.profile / "fixture.xz"
        archive.write_bytes(lzma.compress(b'{"fixture":{}}'))
        self.assertFalse(adapter.seed_catalog(self.profile, {}, archive))
        self.assertFalse(self.cache.exists())

    def test_remote_gateway_skips_catalog(self):
        with patch.dict(os.environ, {"HERMES_TUI_GATEWAY_URL":"wss://example.invalid"}), patch.object(adapter, "seed_catalog") as seed:
            adapter.prepare_work_catalog()
            seed.assert_not_called()


class ProbeGrantTests(unittest.IsolatedAsyncioTestCase):
    async def test_legacy_gateway_cannot_receive_an_explicit_review(self):
        for capabilities in [["acp-session-mcp-v1"],[],[adapter.REVIEW_CAPABILITY]]:
            mock=SimpleNamespace(rpc=AsyncMock(return_value={"capabilities":capabilities}))
            with patch.dict(sys.modules, {"hermes_cli.gateway_client":SimpleNamespace(GatewayClientError=RuntimeError)}):
                with self.assertRaisesRegex(adapter.WorkRecoveryError,"只读复核"):
                    await adapter.bind(mock,None,"title",{},"","full",review="【只读复核】")
            mock.rpc.assert_awaited_once_with("runtime.describe")

    async def test_read_only_review_survives_automatic_stream_recovery(self):
        for tag in ("【只读复核】","[Read-only review]"):
            prompt="original input\n  "+tag+"check files"
            resumed=adapter.continue_truncated(prompt)
            self.assertEqual(adapter.review_header(resumed),tag)
            self.assertNotIn("original input",resumed)
        self.assertEqual(adapter.continue_truncated("unrelated"),adapter.CONTINUE_TRUNCATED)

    async def test_probe_requires_full_project_checks(self):
        context = dict(node="node", workspace="project", allowInlineProbe=True)
        for mode, checks, readonly, expected in [
            ("full",True,False,True),("auto",True,False,False),("ask",True,False,False),
            ("full",False,False,False),("full",True,True,False),(None,True,False,False)]:
            mock = SimpleNamespace(rpc=AsyncMock())
            with patch.dict(sys.modules, {"hermes_cli.gateway_client":SimpleNamespace(GatewayClientError=RuntimeError)}), \
                 patch.object(adapter,"apply_edit_mode",AsyncMock()), \
                 patch.dict(os.environ,{"HERMES_EPHEMERAL_SYSTEM_PROMPT":"persona"}):
                mock.rpc.side_effect=[{"capabilities":["acp-session-mcp-v1"],
                    "session_create":{"parameters":["client_env"]}},RuntimeError("not_found"),{}]
                await adapter.bind(mock,dict(context,allowProjectChecks=checks,readOnly=readonly),"session",{},"",mode)
            for call in mock.rpc.await_args_list[1:]:
                scope=json.loads(call.kwargs["editor"]["mcp_servers"][0]["args"][1])
                self.assertTrue(scope["structuredCheckResults"])
                self.assertEqual(bool(scope.get("allowInlineProbe")),expected)
            note=mock.rpc.await_args.kwargs["client_env"]["HERMES_EPHEMERAL_SYSTEM_PROMPT"]
            self.assertEqual('id="probe"' in note,expected)


class FileReadContextTests(unittest.TestCase):
    def test_client_prompt_and_handoff_are_both_preserved(self):
        key = "HERMES_EPHEMERAL_SYSTEM_PROMPT"
        with patch.dict(os.environ,{key:"existing personality"}):
            context = adapter.work_client_env("handoff.json")
            self.assertEqual(context["HERMES_PREFILL_MESSAGES_FILE"],"handoff.json")
            self.assertTrue(context[key].startswith("existing personality\n\n"))
            self.assertIn("2|abc",context[key])
            example = re.search(r'例如 (\{"path":".*?"\})', context[key])
            self.assertEqual(json.loads(example.group(1)), {"path": "资料/修改 说明.md"})
            self.assertIn("终端读取不会登记",context[key])
            self.assertIn("第一批直接用 read_file",context[key])
            self.assertIn("write_file 会拒绝",context[key])
            self.assertIn("重新读取并合并",context[key])
        with patch.object(adapter.os,"getenv",return_value="x"*(256*1024)):
            self.assertEqual(adapter.work_client_env("handoff.json"),{"HERMES_PREFILL_MESSAGES_FILE":"handoff.json"})


    def test_validation_hint_is_scoped_to_available_tools_and_project(self):
        key = "HERMES_EPHEMERAL_SYSTEM_PROMPT"
        with tempfile.TemporaryDirectory() as cwd, patch.dict(os.environ, {key:"persona"}):
            def prompt(enabled=True):
                return adapter.work_client_env(None, cwd=cwd, project_checks=enabled)[key]
            self.assertNotIn("node --input-type", prompt())
            self.assertNotIn("裸 require()", prompt())
            probe = adapter.work_client_env(None, cwd=cwd, project_checks=True, probes=True)[key]
            self.assertIn("裸 require()", probe)
            self.assertIn("import 项目模块", probe)
            (Path(cwd) / "package.json").write_text("NEVER_COPY_PROJECT_TEXT", encoding="utf8")
            self.assertNotIn("node --input-type", prompt(False))
            self.assertNotIn("work_project_checks", prompt(False))
            self.assertIn("node --input-type=module -", prompt())
            self.assertIn("pathToFileURL(resolve(", prompt())
            direct = adapter.work_client_env(None, cwd=cwd, project_checks=True, probes=True)[key]
            self.assertIn("probe.source",direct)
            for principle in ("Object.hasOwn","直接调用函数验证","JSON 往返会丢失 undefined","最坏复杂度"):
                self.assertIn(principle,direct)
                self.assertIn(principle,prompt())
                self.assertNotIn(principle,prompt(False))
            self.assertNotIn("node --input-type",direct)
            self.assertIn("项目测试单独运行",direct)
            self.assertIn("构造最短反例",direct)
            self.assertIn("预期值独立于被测实现",direct)
            self.assertNotIn("构造最短反例",prompt(False))
            self.assertNotIn("构造最短反例",probe)
            self.assertIn("构造最短反例",prompt())
            self.assertNotIn("probe.source",prompt())
            self.assertIn("全部跳过", prompt())
            self.assertIn("复用最近一次成功回执", prompt())
            self.assertIn("按用户要求复测", prompt())
            self.assertIn("存在并发修改", prompt())
            self.assertNotIn("复用最近一次成功回执", prompt(False))
            self.assertIn("id=stdio", prompt())
            example = json.JSONDecoder().raw_decode(prompt()[prompt().index('{"id":"stdio"'):])[0]
            self.assertEqual(example["stdio"]["steps"],[{"input":"x\n","expectStdout":"x\n"}])
            invalid = json.JSONDecoder().raw_decode(prompt()[prompt().rindex('{"id":"stdio"'):])[0]
            self.assertEqual(set(invalid), {"id","stdio"})
            self.assertEqual(invalid["stdio"]["expectedExitCode"],2)
            self.assertEqual(invalid["stdio"]["expectedStderr"],"INVALID\n")
            self.assertEqual(invalid["stdio"]["steps"],[])
            self.assertNotIn("NEVER_COPY_PROJECT_TEXT", prompt())


    def test_git_advice_is_scoped_and_respects_worktrees(self):
        key = "HERMES_EPHEMERAL_SYSTEM_PROMPT"
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {key:"persona"}):
            for variable in ("GIT_DIR","GIT_WORK_TREE","GIT_COMMON_DIR"):
                os.environ.pop(variable,None)
            root = Path(directory)
            package = root / "package"
            package.mkdir()
            (package / "package.json").write_text("{}",encoding="utf8")
            def hint():
                return "未发现 .git" in adapter.work_client_env(None,cwd=str(package),project_checks=True)[key]
            self.assertEqual(hint(),not any((p/".git").exists() for p in root.parents))
            with patch.dict(os.environ,{"GIT_DIR":"external"}):
                self.assertFalse(hint())
            (root/".git").write_text("gitdir: elsewhere",encoding="utf8")
            self.assertFalse(hint())
            (root/".git").unlink()
            (root/".git").mkdir()
            self.assertFalse(hint())


class LocaleCatalogTests(unittest.TestCase):
    def test_only_fill_missing_bundled_catalog_from_the_selected_install(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        binary = root / "bin" / "hermes.exe"
        checkout = root / "hermes-agent" / "locales"
        package = root / "workspace" / "hermes_cli" / "__init__.py"
        self.enterContext(patch("importlib.util.find_spec", return_value=SimpleNamespace(origin=str(package))))
        self.enterContext(patch.dict(os.environ))
        key = "HERMES_BUNDLED_LOCALES"
        os.environ.pop(key, None)
        adapter.use_checkout_locales(binary)
        self.assertNotIn(key, os.environ)
        checkout.mkdir(parents=True)
        (checkout / "en.yaml").touch()
        adapter.use_checkout_locales(binary)
        self.assertEqual(os.environ.pop(key), str(checkout))
        bundled = package.parent.parent / "locales"
        bundled.mkdir(parents=True)
        (bundled / "en.yaml").touch()
        adapter.use_checkout_locales(binary)
        self.assertNotIn(key, os.environ)
        (bundled / "en.yaml").unlink()
        os.environ[key] = "configured-by-user"
        adapter.use_checkout_locales(binary)
        self.assertEqual(os.environ[key], "configured-by-user")


class BorrowedCheckpointToolsTests(unittest.TestCase):
    def setUp(self):
        root=Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.owner=root/"owner"
        self.profile=root/"isolated"
        self.binary=self.owner/"bin"/"hermes.exe"
        self.store=self.owner/"tools"
        self.store.mkdir(parents=True)
        (self.store/"facts.json").write_text("{}")
        self.profile.mkdir()
        self.enterContext(patch.dict(os.environ,{"HERMES_HOME":str(self.profile),"OPENAI_API_KEY":"fixture"},clear=True))
        self.enterContext(patch.object(sys,"platform","win32"))
        self.enterContext(patch.object(sys,"executable",str(self.owner/"installs"/"selected"/"python.exe")))
        self.resolve_package = Mock(side_effect=lambda name: SimpleNamespace(
            binary=Path(os.environ["HERMES_RUNTIME_DIR"]) / "git" / "cmd" / "git.exe"))
        self.writable_store = Mock(return_value=self.profile / "tools")
        self.enterContext(patch.dict(sys.modules, {
            "pm.paths": SimpleNamespace(store_root=lambda: self.profile / "tools", writable_store_root=self.writable_store),
            "pm.install": SimpleNamespace(installed_package=self.resolve_package, env_for=lambda name, base_env: base_env),
        }))
        self.probe = self.enterContext(patch.object(adapter.subprocess, "run",
            return_value=SimpleNamespace(returncode=0, stdout=b"git version fixture")))

    def run_adapter(self):
        adapter.borrow_checkpoint_tools(self.binary,["chat","--checkpoints"])

    def test_borrows_only_after_successful_owner_probe(self):
        self.run_adapter()
        self.assertEqual(os.environ["HERMES_RUNTIME_DIR"],str(self.store))
        self.assertNotIn("OPENAI_API_KEY",self.probe.call_args.kwargs["env"])
        self.assertEqual(self.probe.call_args.kwargs["cwd"],self.owner)
        self.assertEqual(self.probe.call_args.args[0], [str(self.store / "git" / "cmd" / "git.exe"), "--version"])
        self.resolve_package.assert_called_once_with("git")

    def test_requires_verified_git_inside_store(self):
        self.resolve_package.side_effect = None
        for package in (None, SimpleNamespace(binary=self.profile / "unrelated.exe")):
            with self.subTest(package=package):
                self.resolve_package.return_value = package
                self.run_adapter()
                self.assertNotIn("HERMES_RUNTIME_DIR", os.environ)
        self.probe.assert_not_called()

    def test_zero_exit_with_wrong_program_output_does_not_select_store(self):
        self.probe.return_value.stdout = b"not the Git version response"
        self.run_adapter()
        self.assertNotIn("HERMES_RUNTIME_DIR", os.environ)

    def test_packaged_git_cannot_change_the_writable_store(self):
        cache = self.profile.parent / "packaged"
        cache.mkdir()
        (cache / "facts.json").touch()
        self.probe.return_value.returncode = 1
        self.writable_store.return_value = self.profile.parent / "unrelated"
        with patch.object(adapter, "packaged_checkpoint_store", return_value=cache):
            self.run_adapter()
        self.probe.assert_called_once()
        self.assertNotIn("HERMES_RUNTIME_DIR", os.environ)

    def test_failed_or_timed_out_probe_leaves_profile_alone(self):
        self.probe.return_value.returncode=1
        self.run_adapter()
        self.probe.side_effect=adapter.subprocess.TimeoutExpired("git",3)
        self.run_adapter()
        self.assertNotIn("HERMES_RUNTIME_DIR",os.environ)

    def test_client_exact_pin_is_used_after_owner_failure_or_timeout(self):
        cache=self.profile.parent/"packaged";cache.mkdir();(cache/"facts.json").touch()
        with patch.object(adapter,"packaged_checkpoint_store",return_value=cache):
            for first in (SimpleNamespace(returncode=1),adapter.subprocess.TimeoutExpired("git",3)):
                with self.subTest(first=first),patch.dict(os.environ,{}):
                    self.probe.side_effect=[first,SimpleNamespace(returncode=0,stdout=b"git version fixture")]
                    self.run_adapter()
                    self.assertEqual(os.environ["HERMES_RUNTIME_DIR"],str(cache))
                    self.assertNotIn("OPENAI_API_KEY",self.probe.call_args.kwargs["env"])

    def test_broken_client_pin_cannot_displace_the_profile(self):
        cache=self.profile.parent/"broken";cache.mkdir();(cache/"facts.json").touch()
        with patch.object(adapter,"packaged_checkpoint_store",return_value=cache):
            self.probe.return_value.returncode=1
            self.run_adapter()
        self.assertNotIn("HERMES_RUNTIME_DIR",os.environ)

    def test_finds_only_current_pin_beside_release(self):
        base=self.profile.parent/"app";file=base/"native-release"/"version"/"runtime"/"hermes-work-session.py"
        pin="a"*64;store=base/"native-runtime"/"checkpoint-git"/pin/"tools"
        store.mkdir(parents=True);(store/"facts.json").touch();lock=self.profile/"lock.json"
        (store.parent/"manifest.json").write_text(json.dumps({"format":"dimension-hermes-checkpoints-v1","artifact":pin,"store":"tools"}))
        def configure(value):
            lock.write_text(json.dumps({"packages":{"git":{"artifacts":{"win32-x64":{"sha256":value}}}}}))
        with patch.object(adapter,"__file__",str(file)),patch.dict(sys.modules,{
                "pm.paths":SimpleNamespace(lockfile_path=lambda:lock),"pm.store":SimpleNamespace(current_target=lambda:"win32-x64")}):
            configure(pin);self.assertEqual(adapter.packaged_checkpoint_store(),store)
            for value in ("b"*64,"../tools",None,{}):
                configure(value);self.assertIsNone(adapter.packaged_checkpoint_store())
            with patch.object(adapter,"__file__",str(self.profile/"hermes-work-session.py")):
                configure(pin);self.assertIsNone(adapter.packaged_checkpoint_store())

    def test_explicit_store_remote_native_and_existing_private_stores_are_preserved(self):
        with patch.dict(os.environ,HERMES_RUNTIME_DIR="chosen"):
            self.run_adapter();self.assertEqual(os.environ["HERMES_RUNTIME_DIR"],"chosen")
        with patch.dict(os.environ,HERMES_TUI_GATEWAY_URL="ws://fixture.invalid"):
            self.run_adapter()
        with patch.dict(os.environ,HERMES_HOME=str(self.owner)):
            self.run_adapter()
        adapter.borrow_checkpoint_tools(self.binary,["chat"])
        with patch.object(sys,"executable",str(self.profile/"python.exe")):
            self.run_adapter()
        (self.profile/"tools").mkdir()
        (self.profile/"tools"/"facts.json").touch()
        self.run_adapter();self.probe.assert_not_called()
        self.assertNotIn("HERMES_RUNTIME_DIR",os.environ)


class StopAdmissionTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        class GatewayError(Exception):
            pass

        self.error = GatewayError
        self.enterContext(patch.dict(sys.modules, {
            "hermes_cli.gateway_client": SimpleNamespace(GatewayClientError=GatewayError),
        }))
        self.rpc = AsyncMock()
        self.view = SimpleNamespace(client=SimpleNamespace(rpc=self.rpc), session_id="my-session",
                                    finite_admission="my-turn")
        self.target = {"session_id": "my-session", "admission_id": "my-turn"}

    async def test_queued(self):
        self.rpc.side_effect = [{"status": "queued"}, {"status": "terminal"}]
        await adapter.stop_admission(self.view, asyncio.get_running_loop().create_future())
        self.assertEqual(self.rpc.await_args_list, [
            (("prompt.receipt",), self.target), (("prompt.cancel",), self.target),
        ])

    async def test_claim_during_cancel_uses_original_receipt(self):
        self.rpc.side_effect = [{"status": "queued"}, self.error("stale_generation"),
                                {"status": "started", "execution_generation": 7}, {},
                                {"status": "started", "execution_generation": 7}, {"status": "terminal"}]
        self.assertTrue(await adapter.stop_admission(self.view, asyncio.get_running_loop().create_future()))
        self.assertEqual(self.rpc.await_args_list, [
            (("prompt.receipt",), self.target), (("prompt.cancel",), self.target),
            (("prompt.receipt",), self.target),
            (("session.interrupt",), {"session_id": "my-session", "execution_generation": 7}),
            (("prompt.receipt",), self.target), (("prompt.receipt",), self.target),
        ])

    async def test_unresolved_receipt_does_not_confirm_stop(self):
        self.rpc.side_effect = [{"status": "started", "execution_generation": 7}, {}, {"status": "unknown"}]
        self.assertFalse(await adapter.stop_admission(self.view, asyncio.get_running_loop().create_future()))

    async def test_next_generation_keeps_running(self):
        self.rpc.side_effect = [{"status": "started", "execution_generation": 7},
                                self.error("stale_generation"), {"status": "terminal"}]
        await adapter.stop_admission(self.view, asyncio.get_running_loop().create_future())
        self.assertEqual(self.rpc.await_count, 3)
        self.rpc.assert_awaited_with("prompt.receipt", **self.target)

    async def test_stop_before_admission(self):
        turn = asyncio.get_running_loop().create_future()
        self.view.finite_admission = None
        asyncio.get_running_loop().call_soon(turn.set_result, 0)
        await adapter.stop_admission(self.view, turn)
        self.rpc.assert_not_awaited()


class PendingControlTests(unittest.TestCase):
    def test_resume_target_and_privacy(self):
        view = SimpleNamespace(prompts={"p": {"kind": "approval", "command": "private payload"}}, session_id="local-123")
        message = adapter.pending_control_message(view, "Input required; detached without cancelling.")
        self.assertIn("操作审批", message)
        self.assertIn("hermes chat --resume local-123", message)
        self.assertNotIn("private payload", message)
        view.session_id = "invalid;command"
        self.assertNotIn("--resume", adapter.pending_control_message(view, "Input required; detached without cancelling."))
        self.assertIsNone(adapter.pending_control_message(view, None))
        self.assertEqual(adapter.pending_control_message(view, "Unknown execution"), "Unknown execution")


class ApprovalBridgeTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        class Viewer:
            def _request(self, admission, payload):
                self.prompts[payload["prompt_id"]] = payload

            def _settled(self, admission, payload):
                self.prompts.pop(payload["prompt_id"], None)

            def _finite_block(self, admission):
                return "Input required; detached without cancelling." if self.prompts else None

        gateway = SimpleNamespace(GatewayChatView=Viewer)
        self.enterContext(patch.dict(sys.modules, {"hermes_cli": SimpleNamespace(gateway_chat_view=gateway)}))
        adapter.connect_work_stop("fixture-bridge")
        self.view = gateway.GatewayChatView()
        self.view.session_id = "session"
        self.view.finite_admission = "mine"
        self.view.client = SimpleNamespace(rpc=AsyncMock())
        self.view.responded_token = None
        self.view.prompts = {}
        self.stream = self.enterContext(redirect_stdout(io.StringIO()))
        self.prompt = dict(prompt_id="p", kind="approval", execution_generation=2,
                           choices=["once", "deny", "always"], command="example", edit={"content":"private"})

    async def test_one_bound_response(self):
        v = self.view
        v._request("mine", self.prompt)
        self.assertIsNone(v._finite_block("mine"))
        self.assertIsNone(v._finite_block("mine"))
        packet = json.loads(self.stream.getvalue())
        self.assertNotIn("private", self.stream.getvalue())
        for token, choice in [("wrong", "once"), (packet["token"], "always"), (packet["token"], "deny"), (packet["token"], "once")]:
            await v.answer_approval(json.dumps(dict(token=token, choice=choice)))
        v.client.rpc.assert_awaited_once_with("approval.respond", session_id="session", execution_generation=2,
                                              prompt_id="p", choice="deny")
        v._settled("mine", self.prompt)
        self.assertIsNone(v.active_approval)

    async def test_foreign_admission_and_stale_generation(self):
        v = self.view
        v._request("neighbor", self.prompt)
        self.assertIn("hermes chat --resume", v._finite_block("mine"))
        self.assertEqual(self.stream.getvalue(), "")
        v._request("mine", self.prompt)
        v._finite_block("mine")
        packet = json.loads(self.stream.getvalue())
        self.prompt["execution_generation"] += 1
        await v.answer_approval(json.dumps(dict(token=packet["token"], choice="once")))
        v.client.rpc.assert_not_awaited()


class RecoveryReceiptTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        class GatewayError(ValueError):
            pass
        self.error = GatewayError
        self.enterContext(patch.dict(sys.modules, {
            "hermes_cli.gateway_client": SimpleNamespace(GatewayClientError=GatewayError),
        }))
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.owner = adapter.PendingWriteReceipts(folder, "task")
        self.reader = adapter.PendingWriteReceipts(folder, "task")
        self.owner.remember("session", "original", "write", 7)
        self.addCleanup(self.owner.forget)
        self.rpc = AsyncMock()
        self.view = SimpleNamespace(session_id="session", prompts={"write": {"kind":"approval", "execution_generation":7}},
                                    client=SimpleNamespace(rpc=self.rpc), _reattach=AsyncMock(), failure=None)

    async def test_live_owner_and_other_session_untouched(self):
        await self.reader.recover(self.view)
        self.owner.file.close()
        self.view.session_id = "other"
        await self.reader.recover(self.view)
        self.rpc.assert_not_awaited()

    async def test_reconnect_does_not_stop_or_consume_another_approval(self):
        self.owner.file.close()
        path=Path(self.owner.file.name)
        await self.reader.recover(self.view, keep="different")
        self.rpc.assert_not_awaited()
        self.assertTrue(path.exists())
        await self.reader.recover(self.view, keep="original")
        self.rpc.assert_not_awaited()
        self.assertFalse(path.exists())

    async def test_old_generation_never_interrupted(self):
        self.owner.file.close()
        self.rpc.return_value = {"status":"started", "execution_generation":8}
        await self.reader.recover(self.view)
        self.rpc.assert_awaited_once_with("prompt.receipt", session_id="session", admission_id="original")

    async def test_only_original_abandoned_write_is_stopped(self):
        self.owner.file.close()
        self.rpc.side_effect = [{"status":"started","execution_generation":7}, {}, {"status":"cancelled"}]
        await self.reader.recover(self.view)
        self.assertEqual([c.args[0] for c in self.rpc.await_args_list], ["prompt.receipt", "session.interrupt", "prompt.receipt"])
        self.assertEqual(self.rpc.await_args_list[1].kwargs, {"session_id":"session","execution_generation":7})
        self.view._reattach.assert_awaited_once()

    async def test_generation_changes_after_receipt_read(self):
        self.owner.file.close()
        self.rpc.side_effect = [{"status":"started","execution_generation":7}, self.error("stale_generation"),
                                {"status":"cancelled"}]
        await self.reader.recover(self.view)
        interrupts = [call for call in self.rpc.await_args_list if call.args == ("session.interrupt",)]
        self.assertEqual([call.kwargs["execution_generation"] for call in interrupts], [7])
        self.view._reattach.assert_awaited_once()
        self.assertFalse(Path(self.owner.file.name).exists())

    async def test_reattach_failure_keeps_recovery_record(self):
        self.owner.file.close()
        self.rpc.return_value = {"status":"cancelled"}
        def failed():
            self.view.failure = self.error("session_replay_gap")
        self.view._reattach.side_effect = failed
        with self.assertRaisesRegex(self.error, "session_replay_gap"):
            await self.reader.recover(self.view)
        self.assertTrue(Path(self.owner.file.name).exists())


class WorkTurnTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.journal = self.root / "hermes-turn.json"
        self.stream = self.enterContext(redirect_stdout(io.StringIO()))
        self.view = SimpleNamespace(client=SimpleNamespace(rpc=AsyncMock()), session_id="s", mine={},
                                    generation=4, prompts={}, pending=[],
                                    _complete=lambda *args: setattr(self,"done",args))

    def turn(self, attempt, number, first=0, root=None, title="route", inspect=False):
        return adapter.WorkTurn(dict(file=str(self.journal),attempt=attempt,input=number,recoverFirst=first,
                                     inspectPrevious=inspect),root or self.root,title)

    async def blocked_turn(self):
        self.turn(1,1).remember("s","mine")
        self.view.unknown_admissions = lambda: ["mine"]
        self.view.adopt = AsyncMock()
        self.snapshot = dict(stored_session_id="s",pending=[
            dict(admission_id="mine",execution_generation=17,status="unknown")])
        self.view.client.rpc.return_value = self.snapshot
        with patch.object(adapter, "emit_work_status") as status:
            with self.assertRaises(adapter.WorkRecoveryError):
                await self.turn(2,2,1).reconcile_unknown(self.view, "bridge")
            status.assert_called_once()
            self.view.client.rpc.assert_awaited_once_with("session.resume",session_id="s")
            self.view.client.rpc.reset_mock()
            confirmed = self.turn(3,3)
            confirmed.resolve_proof = status.call_args.kwargs["proof"]
            return confirmed

    async def test_only_the_reviewed_generation_can_be_acknowledged(self):
        turn = await self.blocked_turn()
        self.view.client.rpc.side_effect = [self.snapshot, {}, dict(stored_session_id="s",pending=[])]
        await turn.reconcile_unknown(self.view, "bridge")
        self.assertEqual([c.args[0] for c in self.view.client.rpc.await_args_list],
                         ["session.resume","prompt.resolve_unknown","session.resume"])
        self.assertEqual(self.view.client.rpc.await_args_list[1].kwargs,
                         dict(session_id="s",admission_id="mine",execution_generation=17))
        self.view.adopt.assert_awaited_once()

    async def test_changed_generation_does_not_consume_old_consent(self):
        turn = await self.blocked_turn()
        self.snapshot["pending"][0]["execution_generation"] += 1
        with self.assertRaises(adapter.WorkRecoveryError):
            await turn.reconcile_unknown(self.view, "bridge")
        self.view.client.rpc.assert_awaited_once_with("session.resume",session_id="s")

    async def test_sibling_or_queued_turn_is_not_discarded(self):
        turn = await self.blocked_turn()
        for extra in ("queued","unknown","started"):
            self.snapshot["pending"] = self.snapshot["pending"][:1] + [dict(status=extra, admission_id="other")]
            with self.assertRaises(adapter.WorkRecoveryError):
                await turn.reconcile_unknown(self.view, "bridge")
            self.view.client.rpc.assert_awaited_once_with("session.resume",session_id="s")
            self.view.client.rpc.reset_mock()

    async def test_changed_journal_blocks_consent(self):
        turn = await self.blocked_turn()
        self.turn(1,1).remember("s","other")
        with self.assertRaises(adapter.WorkRecoveryError):
            await turn.reconcile_unknown(self.view, "bridge")
        self.view.client.rpc.assert_awaited_once_with("session.resume",session_id="s")

    async def test_initial_legacy_and_pending(self):
        self.assertIsNone(await self.turn(1,1).previous(self.view))
        again=self.turn(2,2,1)
        self.assertIsNone(await again.previous(self.view))
        self.turn(1,1).remember("s",None)
        with self.assertRaisesRegex(adapter.WorkRecoveryError,"未收到"):
            await again.previous(self.view)
        for invalid in ("{","[]","{}"):
            self.journal.write_text(invalid)
            with self.assertRaises(adapter.WorkRecoveryError):
                await again.previous(self.view)

    async def test_session_directory_route_input_and_attempt_fences(self):
        self.turn(2,3).remember("s","ad")
        for turn,sid in [(self.turn(3,4,3),"other"),(self.turn(3,4,3,root=self.root/"other"),"s"),
                         (self.turn(3,4,3,title="other"),"s"),(self.turn(3,6,2),"s"),
                         (self.turn(2,3,2),"s"),(self.turn(5,6,4),"s"),(self.turn(3,4),"s")]:
            self.assertIsNone(await turn.previous(SimpleNamespace(session_id=sid)))
        self.assertEqual(await self.turn(3,4,3).previous(self.view),"ad")
        self.assertEqual(await self.turn(4,5,3).previous(self.view),"ad")
        turn=self.turn(3,4,inspect=True)
        self.assertIsNone(await turn.previous(self.view))
        self.assertEqual(await turn.previous(self.view,evidence=True),"ad")

    async def control(self, turn, *packets):
        read_fd, write_fd = os.pipe()
        with os.fdopen(write_fd, "wb") as writer:
            for packet in packets:
                writer.write(json.dumps(packet).encode() + b"\n")
        with patch.object(adapter.os, "dup", return_value=read_fd):
            turn.control = adapter.watch_work_input("client", turn)
            await asyncio.wait_for(turn.control[1], 2)

    async def test_early_stop_keeps_prior_journal_and_does_not_submit(self):
        self.turn(1,1).remember("s", "first")
        original = self.journal.read_bytes()
        turn = self.turn(1,2)
        await self.control(turn, {"control":"stop","bridge":"client"})
        client = adapter.WorkGatewayClient(self.view.client, (), turn)
        with self.assertRaises(asyncio.CancelledError):
            await client.rpc("prompt.submit", session_id="s", input_id="next", finite=True)
        self.view.client.rpc.assert_not_awaited()
        self.assertFalse(turn.submission_started)
        self.assertEqual(self.journal.read_bytes(), original)

    async def test_control_eof_and_other_bridge_do_not_cancel(self):
        turn = self.turn(1,2)
        packet = {"bridge":"client","choice":"allow","prompt":"a"}
        await self.control(turn, packet, {"control":"stop","bridge":"other"})
        self.assertFalse(turn.cancelled_before_submit())
        self.assertEqual(json.loads(turn.control[0].get_nowait()), packet)

    async def test_stop_does_not_skip_recovery_or_submitted_turn(self):
        for turn in (self.turn(2,2,1),self.turn(1,2)):
            turn.submission_started = not turn.first
            await self.control(turn, {"control":"stop","bridge":"client"})
            self.assertFalse(turn.cancelled_before_submit())

    async def test_submission_identity_exists_before_the_rpc_and_survives_a_lost_reply(self):
        request_id = "f" * 32
        async def submit(method, **params):
            self.assertEqual(method, "prompt.submit")
            journal = json.loads(self.journal.read_bytes())
            self.assertEqual(journal["requestId"], params["input_id"])
            self.assertIsNone(journal["admission"])
            self.assertNotIn("fixture secret prompt", json.dumps(journal))
            raise TimeoutError()

        client = adapter.WorkGatewayClient(SimpleNamespace(rpc=submit), (), self.turn(1,1))
        with self.assertRaises(TimeoutError):
            await client.rpc("prompt.submit", session_id="s", input_id=request_id,
                             text="fixture secret prompt", finite=True)
        self.view.pending = [{"input_id":"e" * 32,"admission_id":"foreign"},
                             {"input_id":request_id,"admission_id":"original"}]
        with patch.dict(os.environ,{"HERMES_TUI_GATEWAY_URL":"wss://fixture.invalid"}):
            turn = self.turn(2,2,1)
            self.assertEqual(await turn.previous(self.view), "original")
            self.view.pending.pop()
            with patch.object(turn, "local_admission") as local_admission:
                with self.assertRaises(adapter.WorkRecoveryError):
                    await turn.previous(self.view)
                local_admission.assert_not_called()
        self.view.client.rpc.assert_not_called()

    async def test_foreign_unknown_unreachable_never_resubmit(self):
        turn=self.turn(2,2,1);rpc=self.view.client.rpc
        for reply in [dict(admission_id="other"),dict(admission_id="ad",status="unknown"),
                      dict(admission_id="ad",status="terminal",outcome="completed",result={})]:
            rpc.return_value=reply
            with self.assertRaises(RuntimeError):await turn.recover(self.view,"ad")
        rpc.side_effect=OSError()
        with self.assertRaises(RuntimeError):await turn.recover(self.view,"ad")
        self.assertTrue(all(call.args==("prompt.receipt",) for call in rpc.await_args_list))
        self.assertFalse(self.journal.exists())

    async def test_terminal_and_unfinished(self):
        turn=self.turn(2,2,1)
        for outcome,result in [("failed",{}),("interrupted",{}),("cancelled",{}),("completed",{"completed":False})]:
            self.view.client.rpc.return_value=dict(admission_id="ad",status="terminal",outcome=outcome,result=result)
            self.assertIsNone(await turn.recover(self.view,"ad"))
        self.view.client.rpc.return_value=dict(admission_id="ad",status="terminal",outcome="completed",result={"final_response":"original"})
        await turn.recover(self.view,"ad")
        self.assertEqual(self.done[1]["text"],"original")
        self.assertEqual(await self.turn(3,3,1).previous(self.view),"ad")

    async def test_running_controls_are_generation_scoped(self):
        turn=self.turn(2,2,1)
        for status,generation,owner in [("queued",4,None),("started",3,None),("started",4,("ad","p"))]:
            self.view.client.rpc.return_value=dict(admission_id="ad",status=status,execution_generation=generation)
            self.view.prompts={"p":{"kind":"approval","execution_generation":4}}
            await turn.recover(self.view,"ad")
            self.assertEqual(getattr(self.view,"approval_owner",None),owner)
            self.assertIn("ad",self.view.mine)

    def test_artifact_proof_uses_only_successful_in_scope_native_writes(self):
        turn=self.turn(2,2,1); file=str(self.root/"note.txt")
        call={"role":"assistant","tool_calls":[{"id":"w","function":{"name":"write_file","arguments":json.dumps({"content":"abc"})}}]}
        def reply(name,**extra):
            return {"role":"tool","tool_call_id":"w","content":json.dumps(dict({"bytes_written":3,"verified":True,
                    "resolved_path":name,"files_modified":[name]},**extra))}
        for why,msgs in [("foreign id",[call,dict(reply(file),tool_call_id="other")]),("external",[call,reply(str(self.root.parent/"other.txt"))]),
                         ("error",[call,reply(file,error="denied")]),("prose",[{"role":"assistant","content":file}])]:
            turn.report_files({"messages":msgs,"_messages_are_turn_suffix":True},"token")
        turn.report_files({"messages":[call,reply(file)]},"token")
        turn.report_files({"messages":[call,reply(file)],"_messages_are_turn_suffix":True,"_compressed":True},"token")
        self.assertEqual(self.stream.getvalue(),"")
        turn.report_files({"messages":[call,reply(file)],"_messages_are_turn_suffix":True},"token")
        import hashlib
        self.assertEqual(json.loads(self.stream.getvalue())["sha256"],hashlib.sha256(b"abc").hexdigest())

    def test_ordinary_file_scope_is_limited_to_complete_native_calls(self):
        import hashlib
        turn = self.turn(1, 1)
        name = str(self.root / "report.txt")
        def scope(messages, **flags):
            self.stream.seek(0)
            self.stream.truncate()
            turn.report_patch_scope(dict(messages=messages, _messages_are_turn_suffix=True, **flags), "bridge")
            return json.loads(self.stream.getvalue()) if self.stream.getvalue() else None
        def pair(identity, tool, result, **args):
            fn = dict(name=tool, arguments=json.dumps(args))
            return [dict(role="assistant", tool_calls=[dict(id=identity, function=fn)]),
                    dict(role="tool", tool_call_id=identity, content=json.dumps(result))]
        read = pair("read", "read_file", {})
        write = dict(verified=True, bytes_written=3, resolved_path=name, files_modified=[name])
        calls = read + pair("write", "write_file", write, content="abc")
        self.assertEqual(scope(read), dict(type="dimension.file_scope", bridge="bridge", files={}, bases={}))
        self.assertEqual(scope(calls)["files"], {"report.txt": hashlib.sha256(b"abc").hexdigest()})
        self.assertIsNone(scope(calls, _compressed=True))
        self.assertIsNone(scope(calls, interrupted=True))
        self.assertIsNone(scope(calls[:-1]))
        self.assertIsNone(scope(calls + read))
        for tool in ("terminal", "work_project_checks"):
            cmd = pair("shell", tool, {"exit_code": 0})
            self.assertIsNone(scope(cmd))
            self.assertIsNone(scope(calls + cmd[:-1]))
            scoped = scope(calls + cmd)
            self.assertTrue(scoped["mixedCommands"])
            self.assertEqual(scoped["files"], scope(calls)["files"])
            self.assertEqual(scope(cmd + calls), scoped)
        self.assertIsNone(scope(calls + pair("unknown", "dynamic_tool", {})))
        self.assertIsNone(scope(pair("write", "write_file", write, content="bad-length")))
        self.assertIsNone(scope(pair("write", "write_file", dict(write, verified=False), content="abc")))
        refused = pair("conflict", "write_file", {"error": "Refusing to overwrite report.txt: The file was NOT modified."})
        self.assertEqual(scope(read + refused)["files"], {})
        self.assertEqual(scope(refused + calls)["bases"], {"report.txt": ""})
        self.assertIsNone(scope(pair("err", "write_file", {"error": "incomplete write"})))
        def change(identity, old, new):
            return pair(identity, "patch", {"success": True, "files_modified": [name],
                                           "file_write_receipts": [[name, old * 64, new * 64]]})
        Path(name).write_bytes(b"abc")
        first = change("p1", "a", "b")
        self.assertEqual(scope(first + change("p2", "b", "c"))["bases"], {"report.txt": "a" * 64})
        self.assertEqual(scope(first + change("p2", "d", "c"))["bases"], {"report.txt": ""})
        turn.continued = True
        self.assertIsNone(scope(calls))

    def test_patch_scope_requires_a_complete_record_of_only_audited_tools(self):
        turn = self.turn(1, 1)
        turn.verify_patch = True
        file = self.root / "Makefile"
        file.write_text("changed", encoding="utf-8")
        def call(name, identity):
            return {"role": "assistant", "tool_calls": [{"id": identity, "function": {"name": name}}]}
        def reply(identity, result):
            return {"role": "tool", "tool_call_id": identity, "content": json.dumps(result)}
        patch_result = {"success": True, "files_modified": [str(file)],
                        "file_write_receipts": [[str(file), "a" * 64, "b" * 64]]}
        messages = [call("read_file", "r"), reply("r", {}), call("patch", "p"), reply("p", patch_result)]
        for opts in ({"_compressed": True}, {"partial": True}, {"_messages_are_turn_suffix": False},
                     {"messages": messages[:-1]}, {"messages": messages + [call("terminal", "t"), reply("t", {})]},
                     {"messages": messages[:-1] + [reply("p", {**patch_result, "files_created": ["other"]})]},
                     {"messages": messages[:-1] + [reply("p", {**patch_result, "file_write_receipts": []})]}):
            turn.report_patch_scope({"messages": messages, "_messages_are_turn_suffix": True, **opts}, "bridge")
        self.assertEqual(self.stream.getvalue(), "")
        turn.report_patch_scope({"messages": messages, "_messages_are_turn_suffix": True}, "bridge")
        self.assertEqual(json.loads(self.stream.getvalue()),
                         {"type": "dimension.patch_scope", "bridge": "bridge", "paths": ["Makefile"]})
        self.stream.seek(0)
        self.stream.truncate()
        turn.report_files({"messages": messages, "_messages_are_turn_suffix": True}, "bridge", include_patch_receipts=False)
        self.assertEqual([json.loads(line)["type"] for line in self.stream.getvalue().splitlines()],
                         ["dimension.recovered_file"])


class EditModeTests(unittest.IsolatedAsyncioTestCase):
    async def test_matching_attach_snapshot_needs_no_second_inventory(self):
        client = SimpleNamespace(rpc=AsyncMock())
        await adapter.apply_edit_mode(client, {"stored_session_id": "local", "info":
            {"source": "acp", "edit_approval_policy": "workspace_session"}}, "auto")
        client.rpc.assert_not_called()

    async def test_policy_matches_existing_mode(self):
        client=SimpleNamespace(rpc=AsyncMock(return_value={"source":"acp","edit_approval_policy":"session"}))
        await adapter.apply_edit_mode(client,{"stored_session_id":"local"},"full")
        self.assertEqual(client.rpc.await_count,1)

    async def test_mutations_use_owner_and_generation_and_are_verified(self):
        client=SimpleNamespace(rpc=AsyncMock(side_effect=[{"source":"acp","edit_approval_policy":"session"},{},
                                                          {"source":"acp","edit_approval_policy":"ask"}]))
        await adapter.apply_edit_mode(client,{"stored_session_id":"s","revision":4,"execution_generation":9},"ask")
        mutation=client.rpc.await_args_list[1]
        self.assertEqual(mutation.args,("session.mutate",))
        self.assertEqual((mutation.kwargs["session_id"],mutation.kwargs["expected_revision"],mutation.kwargs["expected_generation"]),
                         ("s",4,9))
        self.assertEqual(mutation.kwargs["payload"],{"policy":"ask"})

    async def test_committed_edit_receipt_confirms_policy_without_inventory(self):
        snapshot = {"stored_session_id": "s", "revision": 4, "execution_generation": 9,
                    "info": {"source": "acp", "edit_approval_policy": "ask"}}
        receipt = {"session_id": "s", "operation": "edit_policy", "edit_approval_policy": "session",
                   "revision": 5, "execution_generation": 10}
        client = SimpleNamespace(rpc=AsyncMock(return_value=receipt))
        await adapter.apply_edit_mode(client, snapshot, "full")
        client.rpc.assert_awaited_once()
        self.assertEqual(client.rpc.await_args.args, ("session.mutate",))
        self.assertEqual((snapshot["revision"], snapshot["execution_generation"]), (5, 10))

    async def test_mismatched_edit_receipt_requires_owner_confirmation(self):
        snapshot = {"stored_session_id": "s", "revision": 4, "execution_generation": 9,
                    "info": {"source": "acp", "edit_approval_policy": "ask"}}
        receipt = {"session_id": "s", "operation": "edit_policy", "edit_approval_policy": "workspace_session",
                   "revision": 5, "execution_generation": 10}
        for mismatch in ({"session_id": "other"}, {"operation": "model"}, {"revision": 4},
                         {"execution_generation": 9}, {"edit_approval_policy": "session"}):
            with self.subTest(mismatch=mismatch):
                client = SimpleNamespace(rpc=AsyncMock(side_effect=[{**receipt, **mismatch},
                    {"source": "acp", "edit_approval_policy": "ask"}]))
                with self.assertRaisesRegex(RuntimeError, "未应用"):
                    await adapter.apply_edit_mode(client, snapshot.copy(), "auto")
                self.assertEqual(client.rpc.await_args.args, ("session.info",))

    async def test_rejects_other_session_and_unconfirmed_policy(self):
        client=SimpleNamespace(rpc=AsyncMock(return_value={"source":"tool","edit_approval_policy":"ask"}))
        with self.assertRaises(RuntimeError): await adapter.apply_edit_mode(client,{"stored_session_id":"other"},"auto")
        client.rpc=AsyncMock(side_effect=[{"source":"acp","edit_approval_policy":"ask"},{},{"edit_approval_policy":"session"}])
        with self.assertRaises(RuntimeError):
            await adapter.apply_edit_mode(client,{"stored_session_id":"s","revision":1,"execution_generation":0},"auto")


class WorkStartupRaceTests(unittest.IsolatedAsyncioTestCase):
    class Unavailable(RuntimeError):
        def __init__(self, state="starting", reason="deadline"):
            self.state = state
            super().__init__(f"Gateway {state}: {reason}")

    def setUp(self):
        self.dials, self.client, self.closes = [], object(), []
        self.turn = SimpleNamespace(first=False, submission_started=False, cancelled_before_submit=Mock(return_value=False))
        self.observe = Mock()
        self.errors = []

        @asynccontextmanager
        async def dial():
            self.dials.append(self.observe.call_count)
            if self.errors:
                raise self.errors.pop(0)
            try:
                yield self.client
            finally:
                self.closes.append(self.client)

        self.enterContext(patch.dict(os.environ, {}, clear=True))
        self.enterContext(patch.dict(sys.modules, {
            "hermes_cli.gateway_client": SimpleNamespace(connect_gateway=dial, GatewayClientError=RuntimeError,
                                                        GatewayUnavailableError=self.Unavailable),
            "hermes_cli.gateway_runtime": SimpleNamespace(discover_gateway_endpoint=self.observe,
                                                        gateway_profile_home=lambda home: home / "profile"),
            "hermes_constants": SimpleNamespace(get_hermes_home=lambda: Path("fixture")),
        }))

    async def connect(self, *states):
        self.observe.side_effect = [SimpleNamespace(state=s, reason_code="idle_exit" if s=="draining" else None)
                                    for s in states]
        async with adapter.AsyncExitStack() as stack:
            return await adapter.enter_work_gateway(stack, self.turn)

    async def test_disappearing_owner_before_dial(self):
        self.assertIs(await self.connect("draining", "starting", "absent"), self.client)
        self.assertEqual(self.dials, [3])
        self.observe.assert_called_with(Path("fixture/profile"), timeout=0.5)
        self.assertEqual(self.closes, [self.client])

    async def test_wait_for_real_prewarm_without_restarting(self):
        self.assertIs(await self.connect("starting", "ready"), self.client)
        self.assertEqual(self.dials, [2])

    async def test_retry_deadline_only_after_verified_absence(self):
        self.errors.append(self.Unavailable())
        self.assertIs(await self.connect("ready", "starting", "absent"), self.client)
        self.assertEqual(self.dials, [1, 3])
        self.assertEqual(self.closes, [self.client])

    async def test_deadline_does_not_loop(self):
        self.errors.extend([self.Unavailable(), self.Unavailable()])
        with self.assertRaisesRegex(RuntimeError, "任务尚未提交"):
            await self.connect("ready", "absent")
        self.assertEqual(self.dials, [1, 2])

    async def test_no_retry_on_busy_drain_or_protocol_or_rpc_errors(self):
        for error in [self.Unavailable("draining","update_paused"), self.Unavailable("incompatible","runtime_protocol"),
                      self.Unavailable("starting","unexpected"), RuntimeError("Gateway starting: deadline")]:
            self.errors = [error]
            with self.assertRaises(RuntimeError) as raised:
                await self.connect("ready")
            self.assertIs(raised.exception, error)
        self.assertEqual(len(self.dials),4)

    async def test_uncertain_discovery_does_not_spawn_or_claim_prior_work_unsubmitted(self):
        self.turn.first = True
        self.errors = [self.Unavailable()]
        with self.assertRaises(self.Unavailable):
            await self.connect("ready", "inaccessible")
        self.assertEqual(self.dials, [1])

    async def test_explicit_remote_never_looks_for_local_owner(self):
        os.environ["HERMES_TUI_GATEWAY_URL"] = "wss://fixture.invalid"
        self.errors.append(self.Unavailable())
        with self.assertRaises(self.Unavailable):
            await self.connect()
        self.assertEqual(self.dials, [0])

    async def test_cancel_while_waiting_or_before_redial(self):
        self.turn.cancelled_before_submit.side_effect = lambda: self.observe.call_count >= 1
        self.assertIsNone(await self.connect("starting"))
        self.assertFalse(self.dials)
        self.turn.cancelled_before_submit.side_effect = lambda: self.observe.call_count >= 3
        self.errors = [self.Unavailable()]
        self.assertIsNone(await self.connect("ready", "absent"))
        self.assertEqual(self.dials, [2])


class WorkStartupTests(unittest.TestCase):
    def test_only_explicitly_routed_local_work_defers_an_unrelated_profile_probe(self):
        profile = Path("fixture-profile")
        settings = {"model": {"default": "native-model", "base_url": "http://localhost:7000/v1"}}
        flags = {"model": "work-model", "base_url": "http://localhost:8000/v1"}
        load = Mock(return_value=settings)
        modules = {
            "hermes_cli.config_effective": SimpleNamespace(load_user_config_effective=load),
            "hermes_cli.gateway_runtime": SimpleNamespace(gateway_profile_home=lambda home: home),
            "hermes_constants": SimpleNamespace(get_hermes_home=lambda: profile),
        }
        with (patch.dict(os.environ, {}, clear=True), patch.dict(sys.modules, modules),
              patch("importlib.util.find_spec", return_value=SimpleNamespace(origin="model_tools.py")),
              patch.object(Path, "read_bytes", return_value=b"\ndef tool_search_agent_route(")):
            self.assertTrue(adapter.defer_profile_warmup(flags))
            load.assert_called_once_with(profile / "config.yaml", fail_closed=True)
            self.assertFalse(adapter.defer_profile_warmup({"model": "work-model"}))
            same_route = {"model": "native-model", "base_url": "http://localhost:7000/v1/"}
            self.assertFalse(adapter.defer_profile_warmup(same_route))
            with patch.dict(os.environ, {"HERMES_TUI_GATEWAY_URL": "wss://fixture.invalid"}):
                self.assertFalse(adapter.defer_profile_warmup(flags))
            with patch.dict(os.environ, {adapter._STARTUP_WARMUP: "18"}):
                self.assertFalse(adapter.defer_profile_warmup(flags))
            settings["agent"] = {"gateway_startup_warmup_timeout": 12}
            self.assertFalse(adapter.defer_profile_warmup(flags))


if __name__ == "__main__":
    unittest.main()
