import fs from "node:fs";
import path from "node:path";
import type { ByosanFeatureSpec } from "../../domain/byosan/feature_spec.js";
import { buildCinematicRenderInput, parseCinematicPlan } from "./compile.js";
import {
	CINEMATIC_ENTRY_POINT,
	ensureCinematicImages,
	renderCinematicCanvas,
} from "./render.js";
import type { CinematicTimedPart } from "./schema.js";

export type CinematicCliOptions = {
	brand: "byosan" | "yawa" | "humanity";
	format: "landscape" | "shorts";
};

export function parseCinematicCliArgs(
	argv: readonly string[],
): CinematicCliOptions {
	let brand: CinematicCliOptions["brand"] = "byosan";
	let format: CinematicCliOptions["format"] = "landscape";
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		const next = argv[i + 1];
		if (arg === "--brand" && next) {
			if (next === "byosan" || next === "yawa" || next === "humanity") {
				brand = next;
			} else {
				throw new Error(`UNKNOWN_CINEMATIC_BRAND: ${next}`);
			}
			i += 1;
		} else if (arg === "--format" && next) {
			if (next === "landscape" || next === "shorts") {
				format = next;
			} else {
				throw new Error(`UNKNOWN_CINEMATIC_FORMAT: ${next}`);
			}
			i += 1;
		}
	}
	return { brand, format };
}

export async function renderCinematicByosanMaster(input: {
	spec: ByosanFeatureSpec;
	timed: readonly CinematicTimedPart[];
	totalSeconds: number;
	runDir: string;
	visualPath: string;
	planPath?: string;
	log?: (line: string) => void;
}): Promise<{ scenes: number; durationSeconds: number; bytes: number }> {
	const log = input.log ?? ((line: string) => console.log(line));
	const planPath =
		input.planPath ?? path.join(input.runDir, "source", "cinematic_plan.json");
	if (!fs.existsSync(planPath)) {
		throw new Error(`BYOSAN_CINEMATIC_PLAN_MISSING: ${planPath}`);
	}
	const plan = parseCinematicPlan(
		JSON.parse(await fs.promises.readFile(planPath, "utf8")),
	);
	const artDir = path.join(input.runDir, "media", "visual_art");
	const imageConcurrency = Number.parseInt(
		process.env.BYOSAN_CINEMATIC_IMAGE_CONCURRENCY ?? "1",
		10,
	);
	await ensureCinematicImages({
		plan,
		artDir,
		concurrency: Number.isFinite(imageConcurrency) ? imageConcurrency : 1,
		log,
	});
	const publicArtDir = path.join(artDir, "art");
	await fs.promises.mkdir(publicArtDir, { recursive: true });
	for (const image of Object.values(plan.images)) {
		const src = path.join(artDir, image.file);
		const dst = path.join(publicArtDir, image.file);
		if (!fs.existsSync(src)) {
			throw new Error(`BYOSAN_CINEMATIC_IMAGE_MISSING: ${src}`);
		}
		await fs.promises.copyFile(src, dst);
	}
	const renderInput = buildCinematicRenderInput({
		plan,
		timed: input.timed.map((part) => ({
			index: part.index,
			sourceSegmentIndex: part.sourceSegmentIndex,
			partIndex: part.partIndex,
			text: part.text,
			duration: part.duration,
			start: part.start,
		})),
		totalSeconds: input.totalSeconds,
		imageBasePath: "art",
	});
	await fs.promises.writeFile(
		path.join(input.runDir, "media", "video", "cinematic_input.json"),
		JSON.stringify(renderInput),
		"utf8",
	);
	const concurrency = Number.parseInt(
		process.env.BYOSAN_CINEMATIC_CONCURRENCY ?? "4",
		10,
	);
	log(
		`[byosan-stage] stage=cinematic_canvas scenes=${renderInput.scenes.length} captions=${renderInput.captions.length} duration=${input.totalSeconds.toFixed(2)}s`,
	);
	const result = await renderCinematicCanvas({
		renderInput,
		publicDir: artDir,
		outPath: input.visualPath,
		entryPoint: CINEMATIC_ENTRY_POINT,
		concurrency: Number.isFinite(concurrency) ? concurrency : 4,
		log,
	});
	return {
		scenes: renderInput.scenes.length,
		durationSeconds: result.durationSeconds,
		bytes: result.bytes,
	};
}
