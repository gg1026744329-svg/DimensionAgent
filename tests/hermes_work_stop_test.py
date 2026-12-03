"""Exercise the client that stops a single Hermes gateway admission."""
import asyncio
import importlib.util
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch


path = Path(__file__).resolve().parents[1] / "runtime" / "hermes-work-session.py"
spec = importlib.util.spec_from_file_location("hermes_work_session", path)
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)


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
                                {"status": "started", "execution_generation": 7}, {}]
        await adapter.stop_admission(self.view, asyncio.get_running_loop().create_future())
        self.assertEqual(self.rpc.await_args_list, [
            (("prompt.receipt",), self.target), (("prompt.cancel",), self.target),
            (("prompt.receipt",), self.target),
            (("session.interrupt",), {"session_id": "my-session", "execution_generation": 7}),
        ])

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


if __name__ == "__main__":
    unittest.main()
