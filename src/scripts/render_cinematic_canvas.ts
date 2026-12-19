import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseAndAuditByosanFeatureSpec } from "../domain/byosan/feature_spec.js";
import { planSpeechParts } from "../domain/byosan/production_audit.js";
import { getByosanSpeechPlan } from "../domain/byosan/production_config.js";
import {
	buildCinematicRenderInput,
	parseCinematicPlan,
} from "../visual/documentary/compile.js";
import {
	ensureCinematicImages,
	renderCinematicCanvas,
} from "../visual/documentary/render.js";
import type { CinematicTimedPart } from "../visual/documentary/schema.js";

function argValue(args: string[], flag: string): string | undefined {
	const index = args.indexOf(flag);
	if (index < 0) return undefined;
	return args[index + 1];
}

function ffprobeDuration(file: string): number {
	const out = execFileSync(
		"ffprobe",
		["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file],
		{ encoding: "utf8" },
	);
	return Number.parseFloat(out.trim());
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const runDir = argValue(args, "--run");
	if (!runDir) {
		throw new Error(
			"usage: bun run src/scripts/render_cinematic_canvas.ts --run <runDir> [--plan <cinematic_plan.json>] [--art-dir <dir>] [--out <file.mp4>] [--no-images] [--concurrency N]",
		);
	}
	const root = path.resolve(runDir);
	const planPath = path.resolve(
		argValue(args, "--plan") ??
			path.join(root, "source", "cinematic_plan.json"),
	);
	const artDir = path.resolve(
		argValue(args, "--art-dir") ?? path.join(root, "media", "visual_art"),
	);
	const outPath = path.resolve(
		argValue(args, "--out") ??
			path.join(root, "media", "video", "visual_master_cinematic.mp4"),
	);
	const generateImages = !args.includes("--no-images");
	const concurrencyArg = argValue(args, "--concurrency");
	const concurrency = concurrencyArg
		? Number.parseInt(concurrencyArg, 10)
		: undefined;
	const log = (line: string) => console.log(line);
	const spec = parseAndAuditByosanFeatureSpec(
		JSON.parse(
			await fs.promises.readFile(
				path.join(root, "source", "feature_spec.json"),
				"utf8",
			),
		),
	);
	const plan = parseCinematicPlan(
		JSON.parse(await fs.promises.readFile(planPath, "utf8")),
	);
	const manifest = JSON.parse(
		await fs.promises.readFile(
			path.join(root, "media", "audio", "manifest.json"),
			"utf8",
		),
	) as { chunks: Array<{ output_path: string }> };
	const parts = planSpeechParts(spec.segments, getByosanSpeechPlan());
	if (parts.length !== manifest.chunks.length) {
		throw new Error(
			`CINEMATIC_MANIFEST_PARTS_MISMATCH: parts=${parts.length} chunks=${manifest.chunks.length}`,
		);
	}
	let cursor = 0;
	const timed: CinematicTimedPart[] = parts.map((part, index) => {
		const chunk = manifest.chunks[index];
		if (!chunk) {
			throw new Error(`CINEMATIC_MANIFEST_CHUNK_MISSING: index=${index}`);
		}
		const duration = ffprobeDuration(chunk.output_path);
		const item: CinematicTimedPart = {
			index,
			sourceSegmentIndex: part.segmentIndex,
			partIndex: part.partIndex,
			text: part.segment.text,
			duration,
			start: cursor,
		};
		cursor += duration;
		return item;
	});
	if (generateImages && Object.keys(plan.images).length > 0) {
		const result = await ensureCinematicImages({
			plan,
			artDir,
			concurrency: concurrency ?? 2,
			log,
		});
		log(
			`[cinematic-art] generated=${result.generated.length} reused=${result.reused.length}`,
		);
	}
	const secondsArg = argValue(args, "--seconds");
	const secondsOverride = secondsArg
		? Number.parseFloat(secondsArg)
		: undefined;
	const durationSeconds =
		secondsOverride !== undefined && Number.isFinite(secondsOverride)
			? Math.min(cursor, secondsOverride)
			: cursor;
	const filteredTimed = timed
		.filter((part) => part.start < durationSeconds)
		.map((part) => ({
			...part,
			duration: Math.min(part.duration, durationSeconds - part.start),
		}));
	const renderInput = buildCinematicRenderInput({
		plan,
		timed: filteredTimed,
		totalSeconds: durationSeconds,
		imageBasePath: "art",
	});
	await fs.promises.mkdir(artDir, { recursive: true });
	for (const [key, specImage] of Object.entries(plan.images)) {
		const src = path.join(artDir, specImage.file);
		const dst = path.join(artDir, "art", specImage.file);
		await fs.promises.mkdir(path.dirname(dst), { recursive: true });
		if (fs.existsSync(src)) {
			await fs.promises.copyFile(src, dst);
		} else if (!fs.existsSync(dst)) {
			throw new Error(`cinematic image missing for ${key}: ${src}`);
		}
	}
	log(
		`[cinematic] scenes=${renderInput.scenes.length} captions=${renderInput.captions.length} duration=${durationSeconds.toFixed(2)}s`,
	);
	const result = await renderCinematicCanvas({
		renderInput,
		publicDir: artDir,
		outPath,
		entryPoint: path.resolve(process.cwd(), "src/visual/documentary/entry.tsx"),
		concurrency,
		log,
	});
	log(JSON.stringify(result));
}

main().catch((error) => {
	console.error(
		error instanceof Error ? (error.stack ?? error.message) : error,
	);
	process.exit(1);
});
