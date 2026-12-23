import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import type { CinematicPlan, CinematicRenderInput } from "./schema.js";

const CHROME_EXECUTABLE =
	process.env.REMOTION_CHROME_EXECUTABLE ?? "/usr/bin/google-chrome";

function runImagegen(
	prompt: string,
	output: string,
	size: string,
	timeoutSeconds: number,
): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(
			"codex-imagegen",
			[prompt, output, "--size", size, "--timeout", String(timeoutSeconds)],
			{
				env: {
					...process.env,
					PATH: `/home/kafka/.local/bin:/mnt/c/Users/100ca/.local/bin:${process.env.PATH ?? ""}`,
				},
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		let stderr = "";
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
		});
		child.on("error", reject);
		child.on("close", (code) => {
			if (code === 0 && fs.existsSync(output) && fs.statSync(output).size > 0) {
				resolve();
			} else {
				reject(
					new Error(
						`cinematic imagegen failed (code=${code}) for ${output}: ${stderr.slice(-600)}`,
					),
				);
			}
		});
	});
}

export async function ensureCinematicImages(input: {
	plan: CinematicPlan;
	artDir: string;
	concurrency?: number;
	log?: (line: string) => void;
}): Promise<{ generated: string[]; reused: string[] }> {
	await fs.promises.mkdir(input.artDir, { recursive: true });
	const existing: string[] = [];
	const queue: Array<[string, CinematicPlan["images"][string]]> = [];
	for (const [key, spec] of Object.entries(input.plan.images)) {
		const file = path.join(input.artDir, spec.file);
		if (fs.existsSync(file) && fs.statSync(file).size > 0) existing.push(key);
		else queue.push([key, spec]);
	}
	const reused = existing;
	// codex-imagegen is not concurrency-safe (concurrent runs overwrite each other's output).
	// Keep sequential by default; concurrency>1 is only for a concurrency-safe image backend.
	const concurrency = Math.max(1, input.concurrency ?? 1);
	const generated: string[] = [];
	let cursor = 0;
	const workers = Array.from(
		{ length: Math.min(concurrency, queue.length) },
		async () => {
			while (cursor < queue.length) {
				const entry = queue[cursor];
				cursor += 1;
				if (!entry) break;
				const [key, spec] = entry;
				const output = path.join(input.artDir, spec.file);
				const started = Date.now();
				input.log?.(`[cinematic-art] generating ${key} -> ${spec.file}`);
				await runImagegen(spec.prompt, output, spec.size, 480);
				generated.push(key);
				input.log?.(
					`[cinematic-art] done ${key} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
				);
			}
		},
	);
	await Promise.all(workers);
	return { generated, reused };
}

export async function renderCinematicCanvas(input: {
	renderInput: CinematicRenderInput;
	publicDir: string;
	outPath: string;
	entryPoint: string;
	concurrency?: number;
	log?: (line: string) => void;
}): Promise<{ output: string; bytes: number; durationSeconds: number }> {
	const started = Date.now();
	await fs.promises.mkdir(path.dirname(input.outPath), { recursive: true });
	await fs.promises.mkdir(input.publicDir, { recursive: true });
	input.log?.("[cinematic] bundling Remotion entry");
	const serveUrl = await bundle({
		entryPoint: input.entryPoint,
		publicDir: input.publicDir,
		webpackOverride: (config) => ({
			...config,
			resolve: {
				...config.resolve,
				extensionAlias: {
					...config.resolve?.extensionAlias,
					".js": [".ts", ".tsx", ".js"],
				},
			},
		}),
	});
	input.log?.(
		`[cinematic] bundle ready ${((Date.now() - started) / 1000).toFixed(1)}s`,
	);
	const composition = await selectComposition({
		serveUrl,
		id: "DocumentaryCanvas",
		inputProps: input.renderInput as unknown as Record<string, unknown>,
		browserExecutable: CHROME_EXECUTABLE,
	});
	let lastLogged = -1;
	await renderMedia({
		composition,
		serveUrl,
		codec: "h264",
		outputLocation: input.outPath,
		inputProps: input.renderInput as unknown as Record<string, unknown>,
		browserExecutable: CHROME_EXECUTABLE,
		concurrency: input.concurrency,
		onProgress: ({ progress }) => {
			const pct = Math.floor(progress * 100);
			if (pct >= lastLogged + 10) {
				lastLogged = pct;
				input.log?.(
					`[cinematic] render ${pct}% elapsed=${((Date.now() - started) / 1000).toFixed(0)}s`,
				);
			}
		},
	});
	const stat = await fs.promises.stat(input.outPath);
	input.log?.(
		`[cinematic] rendered ${input.outPath} bytes=${stat.size} elapsed=${((Date.now() - started) / 1000).toFixed(1)}s`,
	);
	return {
		output: input.outPath,
		bytes: stat.size,
		durationSeconds: input.renderInput.durationInFrames / input.renderInput.fps,
	};
}

export const CINEMATIC_ENTRY_POINT = path.resolve(
	process.cwd(),
	"src/visual/documentary/entry.tsx",
);
