"""Mocked tests for scripts/local_llm_request.py. No HTTP, systemd, or GPU calls are made."""

from __future__ import annotations

import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "local_llm_request.py"
_spec = importlib.util.spec_from_file_location("local_llm_request", SCRIPT)
assert _spec is not None and _spec.loader is not None
llr = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(llr)

CHAT_URL = "http://127.0.0.1:8080/v1/chat/completions"
SCHEMA = {"type": "object", "properties": {"title": {"type": "string"}}, "required": ["title"]}


class FakeResponse:
    def __init__(self, body: dict) -> None:
        self._raw = json.dumps(body).encode("utf-8")

    def __enter__(self) -> "FakeResponse":
        return self

    def __exit__(self, *exc: object) -> None:
        return None

    def read(self) -> bytes:
        return self._raw


def chat_body(content: str, finish_reason: str = "stop") -> dict:
    return {"choices": [{"message": {"content": content}, "finish_reason": finish_reason}]}


class LocalLlmRequestTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        patches = [
            mock.patch.object(llr, "LOCK_PATH", Path(self._tmp.name) / "yt3-gpu.lock"),
            mock.patch.object(llr, "systemd_state", return_value="inactive"),
            mock.patch.object(llr, "health_status", return_value=200),
            mock.patch.object(llr, "free_vram_mib", return_value=20000),
            mock.patch.object(llr, "stop_local_llm"),
            mock.patch.object(llr, "wait_healthy"),
            mock.patch.object(llr.subprocess, "run"),
        ]
        self.mocks = {}
        for patch in patches:
            started = patch.start()
            self.addCleanup(patch.stop)
            self.mocks[patch.attribute] = started
        self.sent: list[dict] = []
        self.stderr = io.StringIO()

    def run_main(self, reply_body: dict, env: dict | None = None) -> tuple[int, str]:
        request = {
            "url": CHAT_URL,
            "base_url": "http://127.0.0.1:8080",
            "model": "test-model",
            "api_key": "",
            "prompt": "題名を作ってください",
            "schema": SCHEMA,
            "name": "title/creative",
        }

        def fake_urlopen(api_request, *args, **kwargs):
            self.assertEqual(api_request.full_url, CHAT_URL)
            self.sent.append(json.loads(api_request.data.decode("utf-8")))
            return FakeResponse(reply_body)

        stdout = io.StringIO()
        with (
            mock.patch.object(sys, "stdin", io.StringIO(json.dumps(request))),
            mock.patch.object(sys, "stdout", stdout),
            mock.patch.object(sys, "stderr", self.stderr),
            mock.patch.object(llr.urllib.request, "urlopen", side_effect=fake_urlopen),
            mock.patch.dict("os.environ", env or {}, clear=False),
        ):
            code = llr.main()
        return code, stdout.getvalue()

    def test_thinking_flag_is_in_chat_template_kwargs_and_schema_is_sent(self) -> None:
        code, out = self.run_main(chat_body('{"title":"夜の灯り"}'))
        self.assertEqual(code, 0)
        self.assertEqual(out, '{"title":"夜の灯り"}')
        payload = self.sent[0]
        self.assertEqual(payload["chat_template_kwargs"], {"enable_thinking": False})
        self.assertNotIn("enable_thinking", payload)
        self.assertEqual(
            payload["response_format"],
            {"type": "json_schema", "json_schema": {"name": "title_creative", "schema": SCHEMA}},
        )

    def test_non_json_response_is_logged_with_head_and_finish_reason(self) -> None:
        code, out = self.run_main(chat_body("考えました。\n{\"title\":\"x\"}", finish_reason="length"))
        self.assertEqual(code, 0)
        self.assertEqual(out, "考えました。\n{\"title\":\"x\"}")
        log = self.stderr.getvalue()
        self.assertIn("Local LLM non-JSON response", log)
        self.assertIn("finish_reason='length'", log)
        self.assertIn("考えました", log)

    def test_fenced_json_response_is_not_logged_as_non_json(self) -> None:
        code, _ = self.run_main(chat_body('```json\n{"title":"x"}\n```'))
        self.assertEqual(code, 0)
        self.assertEqual(self.stderr.getvalue(), "")

    def test_does_not_stop_a_service_this_call_did_not_start(self) -> None:
        with mock.patch.object(llr, "systemd_state", return_value="active"):
            code, _ = self.run_main(chat_body('{"title":"x"}'))
        self.assertEqual(code, 0)
        llr.stop_local_llm.assert_not_called()
        start_calls = [c for c in llr.subprocess.run.call_args_list if "start" in c.args[0]]
        self.assertEqual(start_calls, [])

    def test_does_not_stop_an_activating_service_it_did_not_start(self) -> None:
        with (
            mock.patch.object(llr, "systemd_state", return_value="activating"),
            mock.patch.object(llr, "health_status", return_value=503),
        ):
            code, _ = self.run_main(chat_body('{"title":"x"}'))
        self.assertEqual(code, 0)
        llr.wait_healthy.assert_called_once()
        llr.stop_local_llm.assert_not_called()

    def test_stops_only_the_service_it_started(self) -> None:
        with mock.patch.object(llr, "health_status", side_effect=[None, 200]):
            code, _ = self.run_main(chat_body('{"title":"x"}'))
        self.assertEqual(code, 0)
        llr.stop_local_llm.assert_called_once()
        start_calls = [c for c in llr.subprocess.run.call_args_list if "start" in c.args[0]]
        self.assertEqual(len(start_calls), 1)

    def test_response_format_name_is_sanitized_and_bounded(self) -> None:
        long_name = "a b/" * 40
        fmt = llr.response_format_for({"name": long_name, "schema": SCHEMA})
        name = fmt["json_schema"]["name"]
        self.assertLessEqual(len(name), 64)
        self.assertRegex(name, r"^[A-Za-z0-9_-]+$")


if __name__ == "__main__":
    unittest.main()
