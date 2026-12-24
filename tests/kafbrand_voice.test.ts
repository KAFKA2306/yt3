import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	KafbrandVoice,
	type KafbrandVoiceConfig,
	kafbrandVoiceMissingFiles,
} from "../src/io/utils/kafbrand_voice.js";

// chibi-tts の代わりに引数を記録し、--output へ固定バイト列を書く偽コマンド。
const workDir = mkdtempSync(path.join(os.tmpdir(), "kafbrand-voice-test-"));
const fakeCommand = path.join(workDir, "fake-chibi-tts");
const argsLog = path.join(workDir, "args.log");
const modelRoot = path.join(workDir, "chibi-voice");

const config: KafbrandVoiceConfig = {
	voice: "torano",
	model: "models/tts/chibi-tts-torano",
	yomi: "models/chibi-yomi",
	yomi_words: "models/chibi-yomi/words.tsv",
	seed: 42,
	timeout_ms: 10_000,
};

const savedEnv = {
	CHIBI_VOICE_ROOT: process.env.CHIBI_VOICE_ROOT,
	CHIBI_TTS_COMMAND: process.env.CHIBI_TTS_COMMAND,
	FAKE_CHIBI_FAIL: process.env.FAKE_CHIBI_FAIL,
	FAKE_CHIBI_LOG: process.env.FAKE_CHIBI_LOG,
};

beforeAll(() => {
	writeFileSync(
		fakeCommand,
		[
			"#!/bin/sh",
			'printf \'%s\\n\' "$@" > "$FAKE_CHIBI_LOG"',
			'if [ -n "$FAKE_CHIBI_FAIL" ]; then echo boom >&2; exit 3; fi',
			'out=""; while [ $# -gt 0 ]; do if [ "$1" = "--output" ]; then out="$2"; fi; shift; done',
			'printf "RIFF" > "$out"',
			"",
		].join("\n"),
	);
	chmodSync(fakeCommand, 0o755);
	process.env.CHIBI_TTS_COMMAND = fakeCommand;
	process.env.CHIBI_VOICE_ROOT = modelRoot;
	process.env.FAKE_CHIBI_LOG = argsLog;
	delete process.env.FAKE_CHIBI_FAIL;
});

afterAll(() => {
	for (const [key, value] of Object.entries(savedEnv)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(workDir, { recursive: true, force: true });
});

describe("KafbrandVoice", () => {
	test("runs chibi-tts speak with the torano voice, model paths, and seed", async () => {
		const audio = await new KafbrandVoice(config).synthesize({
			text: "テストです。",
		});

		expect(audio.toString("utf8")).toBe("RIFF");
		const args = readFileSync(argsLog, "utf8").split("\n");
		expect(args[0]).toBe("speak");
		expect(args[args.indexOf("--model") + 1]).toBe(
			path.join(modelRoot, "models/tts/chibi-tts-torano"),
		);
		expect(args[args.indexOf("--yomi-words") + 1]).toBe(
			path.join(modelRoot, "models/chibi-yomi/words.tsv"),
		);
		expect(args[args.indexOf("--voice") + 1]).toBe("torano");
		expect(args[args.indexOf("--seed") + 1]).toBe("42");
	});

	test("a per-call seed overrides the configured seed", async () => {
		await new KafbrandVoice(config).synthesize({ text: "テスト", seed: 45 });
		const args = readFileSync(argsLog, "utf8").split("\n");
		expect(args[args.indexOf("--seed") + 1]).toBe("45");
	});

	test("rejects when chibi-tts exits with an error (no fallback voice)", async () => {
		process.env.FAKE_CHIBI_FAIL = "1";
		try {
			await expect(
				new KafbrandVoice(config).synthesize({ text: "失敗" }),
			).rejects.toThrow();
		} finally {
			delete process.env.FAKE_CHIBI_FAIL;
		}
	});

	test("rejects when CHIBI_VOICE_ROOT is not set", async () => {
		const saved = process.env.CHIBI_VOICE_ROOT;
		delete process.env.CHIBI_VOICE_ROOT;
		try {
			await expect(
				new KafbrandVoice(config).synthesize({ text: "未設定" }),
			).rejects.toThrow("CHIBI_VOICE_ROOT is not set");
		} finally {
			if (saved === undefined) delete process.env.CHIBI_VOICE_ROOT;
			else process.env.CHIBI_VOICE_ROOT = saved;
		}
	});

	test("reports missing model files and passes when they exist", () => {
		expect(kafbrandVoiceMissingFiles(config)).toHaveLength(4);

		const files = [
			"models/tts/chibi-tts-torano/model.safetensors",
			"models/tts/chibi-tts-torano/config.json",
			"models/chibi-yomi/model.safetensors",
			"models/chibi-yomi/words.tsv",
		];
		for (const file of files) {
			const target = path.join(modelRoot, file);
			mkdirSync(path.dirname(target), { recursive: true });
			writeFileSync(target, "x");
		}
		expect(kafbrandVoiceMissingFiles(config)).toEqual([]);
	});
});
