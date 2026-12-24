import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

// kafbrand の声（chibi-tts-torano、話者 torano）。モデルの重みはこのリポジトリに含めない。
// 実行ホストの CHIBI_VOICE_ROOT（ToraSpeech の checkout）の下から読む。
// CHIBI_TTS_COMMAND は chibi-tts の実行ファイル（既定: PATH 上の chibi-tts）。
export const KafbrandVoiceConfigSchema = z.object({
	voice: z.string().min(1),
	model: z.string().min(1),
	yomi: z.string().min(1),
	yomi_words: z.string().min(1),
	seed: z.number().int().nonnegative(),
	timeout_ms: z.number().int().positive(),
});

export type KafbrandVoiceConfig = z.infer<typeof KafbrandVoiceConfigSchema>;

const execFileAsync = promisify(execFile);

function chibiVoiceRoot(): string {
	const root = process.env.CHIBI_VOICE_ROOT?.trim();
	if (!root)
		throw new Error(
			"CHIBI_VOICE_ROOT is not set: the kafbrand voice (chibi-tts-torano) has no fallback",
		);
	return root;
}

function chibiTtsCommand(): string {
	return process.env.CHIBI_TTS_COMMAND?.trim() || "chibi-tts";
}

export function kafbrandVoiceMissingFiles(
	config: KafbrandVoiceConfig,
): string[] {
	const root = process.env.CHIBI_VOICE_ROOT?.trim();
	if (!root) return ["CHIBI_VOICE_ROOT"];
	return [
		path.join(config.model, "model.safetensors"),
		path.join(config.model, "config.json"),
		path.join(config.yomi, "model.safetensors"),
		config.yomi_words,
	]
		.map((relative) => path.join(root, relative))
		.filter((file) => !existsSync(file));
}

export class KafbrandVoice {
	constructor(private readonly config: KafbrandVoiceConfig) {}

	get voice(): string {
		return this.config.voice;
	}

	async synthesize(request: { text: string; seed?: number }): Promise<Buffer> {
		const root = chibiVoiceRoot();
		const workDir = await mkdtemp(path.join(os.tmpdir(), "kafbrand-voice-"));
		try {
			const textFile = path.join(workDir, "input.txt");
			const output = path.join(workDir, "output.wav");
			await writeFile(textFile, request.text, "utf8");
			await execFileAsync(
				chibiTtsCommand(),
				[
					"speak",
					"--model",
					path.join(root, this.config.model),
					"--yomi",
					path.join(root, this.config.yomi),
					"--yomi-words",
					path.join(root, this.config.yomi_words),
					"--voice",
					this.config.voice,
					"--text-file",
					textFile,
					"--output",
					output,
					"--seed",
					String(request.seed ?? this.config.seed),
				],
				{ timeout: this.config.timeout_ms, maxBuffer: 16 * 1024 * 1024 },
			);
			return await readFile(output);
		} finally {
			await rm(workDir, { recursive: true, force: true });
		}
	}
}
