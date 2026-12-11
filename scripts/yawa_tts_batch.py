#!/usr/bin/env python3
"""Oneshot single-load batch TTS runner for Yawa Archive (Irodori-TTS v5).

Loads the checkpoint & DACVAE codec ONCE, synthesizes all pending lines in the
episode (using Ampere bf16 on CUDA + context KV cache), writes 48kHz mono PCM
WAVs + pause WAVs directly, and exits immediately to release 100% GPU VRAM.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import wave
from pathlib import Path

sys.path.insert(0, os.getcwd())

import torch
import torchaudio
from huggingface_hub import snapshot_download
from irodori_tts.inference_runtime import (
    InferenceRuntime,
    RuntimeKey,
    SamplingRequest,
    save_wav,
)


def write_silence_48k_mono(target: Path, seconds: float) -> None:
    if target.exists() and target.stat().st_size > 44:
        return
    num_frames = max(1, int(round(seconds * 48000)))
    tmp = target.with_suffix(f".{os.getpid()}.tmp.wav")
    try:
        with wave.open(str(tmp), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(48000)
            wf.writeframes(b"\x00\x00" * num_frames)
        os.replace(tmp, target)
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)


def write_48k_mono_pcm(audio: torch.Tensor, sample_rate: int, target: Path) -> None:
    tmp_raw = target.with_suffix(f".{os.getpid()}.raw.wav")
    tmp_norm = target.with_suffix(f".{os.getpid()}.norm.wav")
    try:
        if audio.ndim == 1:
            wav = audio.unsqueeze(0)
        elif audio.ndim == 2:
            wav = audio.mean(dim=0, keepdim=True) if audio.shape[0] > 1 else audio
        else:
            wav = audio.reshape(1, -1)
        wav = wav.detach().to(device="cpu", dtype=torch.float32)
        if sample_rate != 48000:
            wav = torchaudio.functional.resample(wav, sample_rate, 48000)
        pcm = (wav.clamp(-1.0, 1.0) * 32767.0).to(torch.int16).squeeze(0).numpy().tobytes()
        with wave.open(str(tmp_norm), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(48000)
            wf.writeframes(pcm)
        os.replace(tmp_norm, target)
    except Exception:
        # Fallback through save_wav + ffmpeg if tensor shape differs
        save_wav(str(tmp_raw), audio, sample_rate)
        subprocess.check_call(
            [
                "ffmpeg",
                "-y",
                "-loglevel",
                "error",
                "-i",
                str(tmp_raw),
                "-ar",
                "48000",
                "-ac",
                "1",
                "-c:a",
                "pcm_s16le",
                str(tmp_norm),
            ]
        )
        os.replace(tmp_norm, target)
    finally:
        if tmp_raw.exists():
            tmp_raw.unlink(missing_ok=True)
        if tmp_norm.exists():
            tmp_norm.unlink(missing_ok=True)


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("Usage: yawa_tts_batch.py <manifest.json>")
    manifest_path = Path(sys.argv[1])
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    # First write any needed pause silences directly (0.1ms each, 0 ffmpeg spawns)
    for pause_item in manifest.get("pauses", []):
        write_silence_48k_mono(Path(pause_item["output_wav"]), float(pause_item["seconds"]))

    items = manifest.get("items", [])
    pending = [
        it for it in items if not (Path(it["output_wav"]).exists() and Path(it["output_wav"]).stat().st_size > 44)
    ]
    if not pending:
        print("[yawa-tts-batch] all lines already cached; skipping model load", flush=True)
        return

    device = str(manifest["device"])
    use_bf16 = device == "cuda" and torch.cuda.is_available() and torch.cuda.is_bf16_supported()
    precision = "bf16" if use_bf16 else "fp32"

    t_load = time.time()
    checkpoint_source = str(manifest["hf_checkpoint"]).strip().strip("/")
    checkpoint_parts = checkpoint_source.split("/")
    if len(checkpoint_parts) == 2:
        checkpoint_relative = Path("model.safetensors")
        allow_patterns = ["model.safetensors", "tokenizer/*"]
    elif len(checkpoint_parts) == 3:
        checkpoint_relative = Path(checkpoint_parts[2]) / "model.safetensors"
        allow_patterns = [
            checkpoint_relative.as_posix(),
            f"{checkpoint_parts[2]}/tokenizer/*",
            "tokenizer/*",
        ]
    else:
        raise ValueError("hf_checkpoint must be owner/repo or owner/repo/subfolder")
    checkpoint_dir = Path(
        snapshot_download(
            repo_id="/".join(checkpoint_parts[:2]),
            revision=str(manifest["hf_revision"]),
            allow_patterns=allow_patterns,
        )
    )
    checkpoint_path = checkpoint_dir / checkpoint_relative
    if not checkpoint_path.is_file():
        raise FileNotFoundError(f"Pinned checkpoint is missing: {checkpoint_path}")
    codec_dir = Path(
        snapshot_download(
            repo_id=str(manifest["codec_repo"]),
            revision=str(manifest["codec_revision"]),
            allow_patterns=["weights.pth"],
        )
    )
    codec_path = codec_dir / "weights.pth"
    if not codec_path.is_file():
        raise FileNotFoundError(f"Pinned DACVAE codec is missing: {codec_path}")
    runtime = InferenceRuntime.from_key(
        RuntimeKey(
            checkpoint=str(checkpoint_path),
            model_device=device,
            codec_repo=str(codec_path),
            model_precision=precision,
            codec_device=device,
            codec_precision=precision,
            codec_deterministic_encode=True,
            codec_deterministic_decode=True,
        )
    )
    print(
        f"[yawa-tts-batch] loaded model once ({device}/{precision}) in {time.time() - t_load:.2f}s for {len(pending)}/{len(items)} line(s)",
        flush=True,
    )

    num_steps = int(manifest["num_steps"])
    t_gen = time.time()
    for idx, item in enumerate(pending, start=1):
        out_path = Path(item["output_wav"])
        out_path.parent.mkdir(parents=True, exist_ok=True)
        ref_value = item.get("reference_wav")
        voice_value = item.get("voice_caption")
        ref_wav = Path(str(ref_value)) if ref_value is not None else None
        voice_caption = str(voice_value).strip() if voice_value is not None else ""
        if bool(ref_wav) == bool(voice_caption):
            raise ValueError("Each item must provide exactly one of reference_wav or voice_caption")
        if ref_wav is not None and not ref_wav.is_file():
            raise FileNotFoundError(f"Fixed-cast reference audio is missing: {ref_wav}")
        style = item.get("style_caption")
        req = SamplingRequest(
            text=str(item["text"]),
            voice_caption=voice_caption or None,
            style_caption=str(style) if style is not None and str(style).strip() else None,
            ref_wav=str(ref_wav) if ref_wav is not None else None,
            decode_mode="sequential",
            duration_scale=float(item.get("duration_scale", 1.0)),
            num_steps=num_steps,
        )
        result = runtime.synthesize(req, log_fn=None)
        write_48k_mono_pcm(result.audio, result.sample_rate, out_path)
        if idx % 10 == 0 or idx == len(pending):
            print(
                f"[yawa-tts-batch] progress {idx}/{len(pending)} ({time.time() - t_gen:.1f}s)",
                flush=True,
            )


if __name__ == "__main__":
    main()
