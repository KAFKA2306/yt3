#!/usr/bin/env python3
"""Run one schema-checked local LLM request under the shared GPU lock."""

from __future__ import annotations

import fcntl
from contextlib import nullcontext
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

LOCK_PATH = Path.home() / ".cache/yt3-gpu.lock"
NVIDIA_SMI = "/usr/lib/wsl/lib/nvidia-smi"
START_MIN_FREE_VRAM_MIB = 8500


def response_format_for(request: dict) -> dict:
    # The caller's JSON Schema constrains the output (llama-server json_schema grammar).
    name = re.sub(r"[^A-Za-z0-9_-]", "_", str(request.get("name", "")))[:64] or "structured_output"
    return {"type": "json_schema", "json_schema": {"name": name, "schema": request["schema"]}}


def is_json_text(text: str) -> bool:
    unfenced = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip(), flags=re.IGNORECASE)
    try:
        json.loads(unfenced)
    except ValueError:
        return False
    return True


def systemd_state() -> str:
    result = subprocess.run(
        ["systemctl", "--user", "show", "local-llm.service", "-p", "ActiveState", "--value"],
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout.strip()


def free_vram_mib() -> int:
    result = subprocess.run(
        [NVIDIA_SMI, "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
        check=True,
        capture_output=True,
        text=True,
    )
    values = [int(line.strip()) for line in result.stdout.splitlines() if line.strip()]
    if len(values) != 1 or values[0] < 0:
        raise RuntimeError("nvidia-smi did not return one valid GPU free-memory value")
    return values[0]


def health_status(base_url: str) -> int | None:
    try:
        with urllib.request.urlopen(f"{base_url}/health", timeout=2) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code
    except (urllib.error.URLError, TimeoutError):
        return None


def wait_healthy(base_url: str) -> None:
    deadline = time.monotonic() + 95
    last_status = None
    while time.monotonic() < deadline:
        last_status = health_status(base_url)
        if last_status == 200:
            return
        if last_status is not None and last_status != 503:
            raise RuntimeError(f"Local LLM /health returned unexpected HTTP {last_status}")
        time.sleep(1)
    raise RuntimeError(
        f"Local LLM /health did not become ready within 95s (last={last_status or 'unreachable'})"
    )


def stop_local_llm() -> None:
    subprocess.run(["systemctl", "--user", "stop", "local-llm.service"], check=True)
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        state = systemd_state()
        if state == "inactive":
            return
        if state == "failed":
            subprocess.run(
                ["systemctl", "--user", "reset-failed", "local-llm.service"], check=True
            )
            if systemd_state() == "inactive":
                return
        time.sleep(0.5)
    raise RuntimeError("Local LLM service did not stop after authoring")


def main() -> int:
    request = json.load(sys.stdin)
    base_url = request["base_url"].rstrip("/")
    if request["url"] != f"{base_url}/v1/chat/completions":
        raise ValueError("Local LLM request URL is inconsistent")
    parsed_url = urllib.parse.urlsplit(base_url)
    if (
        parsed_url.scheme != "http"
        or parsed_url.hostname != "127.0.0.1"
        or parsed_url.port != 8080
        or parsed_url.path not in {"", "/"}
        or parsed_url.query
        or parsed_url.fragment
        or parsed_url.username
        or parsed_url.password
    ):
        raise ValueError("Local LLM must target http://127.0.0.1:8080")

    LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
    started_by_this_call = False
    inherited_gpu_lock = os.environ.get("YT3_GPU_LOCK_HELD") == "1"
    lock_context = nullcontext() if inherited_gpu_lock else LOCK_PATH.open("a+")
    with lock_context as lock_file:
        if lock_file is not None:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        stop_after_authoring = False
        try:
            initial_state = systemd_state()
            stop_after_authoring = initial_state != "inactive"
            if health_status(base_url) != 200:
                if initial_state in {"inactive", "failed"}:
                    free = free_vram_mib()
                    if free < START_MIN_FREE_VRAM_MIB:
                        used = subprocess.run(
                            [NVIDIA_SMI, "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                            check=True,
                            capture_output=True,
                            text=True,
                        ).stdout.strip()
                        raise RuntimeError(
                            f"Local LLM start refused: used VRAM {used} MiB, free VRAM {free} MiB, "
                            f"required free VRAM {START_MIN_FREE_VRAM_MIB} MiB"
                        )
                    subprocess.run(
                        ["systemctl", "--user", "start", "local-llm.service"], check=True
                    )
                    started_by_this_call = True
                    stop_after_authoring = True
                elif initial_state not in {"active", "activating"}:
                    raise RuntimeError(
                        f"Local LLM service has unsafe state before inference: {initial_state}"
                    )
                wait_healthy(base_url)

            payload = {
                "model": request["model"],
                "temperature": 0,
                "chat_template_kwargs": {"enable_thinking": False},
                "response_format": response_format_for(request),
                "messages": [
                    {
                        "role": "user",
                        "content": (
                            request["prompt"]
                            + "\n\n最終応答はJSON値だけにしてください。説明文とMarkdownは禁止です。"
                            + "\n\n[JSON_SCHEMA]\n"
                            + json.dumps(request["schema"], ensure_ascii=False)
                        ),
                    }
                ],
            }
            headers = {"Content-Type": "application/json"}
            api_key = request.get("api_key", "")
            if not isinstance(api_key, str):
                raise ValueError("Local LLM API key must be a string")
            api_key = api_key.strip()
            if api_key:
                headers["Authorization"] = f"Bearer {api_key}"
            api_request = urllib.request.Request(
                request["url"],
                data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                headers=headers,
                method="POST",
            )
            try:
                with urllib.request.urlopen(api_request, timeout=21 * 60) as response:
                    body = json.load(response)
            except urllib.error.HTTPError as error:
                raise RuntimeError(f"Local LLM HTTP {error.code}") from error
            except (urllib.error.URLError, TimeoutError) as error:
                raise RuntimeError(
                    f"Local LLM request failed: {type(error).__name__}"
                ) from error
            try:
                content = body["choices"][0]["message"]["content"]
            except (KeyError, IndexError, TypeError) as error:
                raise RuntimeError("Local LLM returned no message content") from error
            if not isinstance(content, str) or not content.strip():
                raise RuntimeError("Local LLM returned an empty response")
            if not is_json_text(content):
                finish_reason = body["choices"][0].get("finish_reason")
                print(
                    f"Local LLM non-JSON response: finish_reason={finish_reason!r} "
                    f"head={content[:200]!r}",
                    file=sys.stderr,
                )
            sys.stdout.write(content)
            return 0
        finally:
            if started_by_this_call or stop_after_authoring:
                stop_local_llm()


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(
            f"Local LLM request failed closed: {type(error).__name__}: {error}",
            file=sys.stderr,
        )
        raise SystemExit(1)
