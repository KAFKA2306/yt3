import { z } from "zod";
import {
	type CinematicBrandId,
	type CinematicFormatId,
	resolveBrandTheme,
	resolveFormatSpec,
} from "./themes.js";
import {
	type CinematicCaption,
	type CinematicPlan,
	CinematicPlanSchema,
	type CinematicRenderInput,
	type CinematicRenderScene,
	type CinematicScene,
	type CinematicTimedPart,
} from "./schema.js";

export const CINEMATIC_FPS = 30;
export const CINEMATIC_WIDTH = 1920;
export const CINEMATIC_HEIGHT = 1080;

export type SegmentSpan = {
	segmentIndex: number;
	start: number;
	end: number;
};

export function parseCinematicPlan(raw: unknown): CinematicPlan {
	return CinematicPlanSchema.parse(raw);
}

export function segmentSpans(
	parts: readonly CinematicTimedPart[],
): SegmentSpan[] {
	const spans = new Map<number, SegmentSpan>();
	for (const part of parts) {
		const current = spans.get(part.sourceSegmentIndex);
		if (current) {
			current.start = Math.min(current.start, part.start);
			current.end = Math.max(current.end, part.start + part.duration);
		} else {
			spans.set(part.sourceSegmentIndex, {
				segmentIndex: part.sourceSegmentIndex,
				start: part.start,
				end: part.start + part.duration,
			});
		}
	}
	return [...spans.values()].sort((a, b) => a.segmentIndex - b.segmentIndex);
}

type SceneWindow = {
	scene: CinematicScene;
	start: number;
	end: number;
};

export function planSceneWindows(
	plan: CinematicPlan,
	totalSeconds: number,
	spans: readonly SegmentSpan[],
): SceneWindow[] {
	const spanBySegment = new Map(
		spans.map((span) => [span.segmentIndex, span] as const),
	);
	const bySegment = new Map<number, CinematicScene[]>();
	for (const scene of plan.scenes) {
		const list = bySegment.get(scene.segment) ?? [];
		list.push(scene);
		bySegment.set(scene.segment, list);
	}
	const windows: SceneWindow[] = [];
	for (const [segment, scenes] of bySegment) {
		const span = spanBySegment.get(segment);
		if (!span) {
			throw new Error(`CINEMATIC_PLAN_UNKNOWN_SEGMENT: ${segment}`);
		}
		const duration = span.end - span.start;
		// Relative timing: explicit `at` (0..1) or cumulative weight.
		const hasAt = scenes.every((scene) => scene.at !== undefined);
		const offsets: number[] = [];
		if (hasAt) {
			for (const scene of scenes) offsets.push(scene.at ?? 0);
		} else {
			const weights = scenes.map((scene) => scene.weight ?? 1);
			const total = weights.reduce((sum, weight) => sum + weight, 0);
			let cursor = 0;
			for (const weight of weights) {
				offsets.push(cursor / total);
				cursor += weight;
			}
		}
		const sorted = scenes
			.map((scene, index) => ({ scene, at: offsets[index] ?? 0 }))
			.sort((a, b) => a.at - b.at);
		for (let index = 0; index < sorted.length; index += 1) {
			const entry = sorted[index];
			if (!entry) continue;
			const start = span.start + duration * entry.at;
			const nextAt = sorted[index + 1]?.at;
			const end =
				nextAt === undefined ? span.end : span.start + duration * nextAt;
			if (end - start >= 0.8) {
				windows.push({
					scene: entry.scene,
					start,
					end,
				});
			}
		}
	}
	windows.sort((a, b) => a.start - b.start);
	if (windows.length === 0) {
		throw new Error("CINEMATIC_PLAN_EMPTY_TIMELINE");
	}
	const first = windows[0];
	if (first && first.start > 0.05) first.start = 0;
	const last = windows.at(-1);
	if (last && last.end < totalSeconds - 0.05) last.end = totalSeconds;
	for (let index = 0; index < windows.length; index += 1) {
		const current = windows[index];
		if (!current) continue;
		const next = windows[index + 1];
		if (next) {
			if (current.end < next.start - 0.001) {
				// Extend scene across small gaps (e.g., narration tail).
				current.end = next.start;
			}
			if (current.end > next.start) current.end = next.start;
		}
	}
	return windows.filter((window) => window.end - window.start >= 0.8);
}

export function buildCinematicRenderInput(input: {
	plan: CinematicPlan;
	timed: readonly CinematicTimedPart[];
	totalSeconds: number;
	fps?: number;
	imageBasePath?: string;
	audioSrc?: string;
	themeId?: CinematicBrandId;
	format?: CinematicFormatId;
}): CinematicRenderInput {
	const fps = input.fps ?? CINEMATIC_FPS;
	const themeId = input.themeId ?? input.plan.themeId ?? "byosan";
	const theme = resolveBrandTheme(themeId);
	const formatId = input.format ?? input.plan.format ?? "landscape";
	const formatSpec = resolveFormatSpec(formatId);
	const spans = segmentSpans(input.timed);
	const windows = planSceneWindows(input.plan, input.totalSeconds, spans);
	const scenes: CinematicRenderScene[] = [];
	for (const window of windows) {
		const fromFrame = Math.max(0, Math.round(window.start * fps));
		const toFrame = Math.max(fromFrame + 1, Math.round(window.end * fps));
		const imageSpec = window.scene.image
			? input.plan.images[window.scene.image]
			: undefined;
		const resolvedImage = imageSpec
			? `${input.imageBasePath ?? "art"}/${imageSpec.file}`
			: undefined;
		scenes.push({ ...window.scene, fromFrame, toFrame, resolvedImage });
	}
	const durationInFrames = Math.max(1, Math.round(input.totalSeconds * fps));
	const captions: CinematicCaption[] = input.timed.map((part) => ({
		fromFrame: Math.max(0, Math.round(part.start * fps)),
		toFrame: Math.min(
			durationInFrames,
			Math.max(1, Math.round((part.start + part.duration) * fps)),
		),
		text: part.text.replace(/\s+/g, " ").trim(),
	}));
	return {
		fps,
		width: formatSpec.width,
		height: formatSpec.height,
		durationInFrames,
		brand: input.plan.brand || theme.displayName,
		themeId,
		format: formatId,
		audioSrc: input.audioSrc,
		chrome: input.plan.chrome ?? {
			progressBar: theme.defaults.progressBar,
			showChapterLabel: theme.defaults.showChapterLabel,
			captionStyle:
				formatId === "shorts" ? "tiktok" : theme.defaults.captionStyle,
			showWaveform:
				formatId === "shorts" ? true : theme.defaults.showWaveform,
		},
		scenes,
		captions,
	};
}

export const CinematicRenderInputSchema = z.object({
	fps: z.number().int().positive(),
	width: z.number().int().positive(),
	height: z.number().int().positive(),
	durationInFrames: z.number().int().positive(),
	brand: z.string().min(1),
	themeId: z.enum(["byosan", "yawa", "humanity"]).optional(),
	format: z.enum(["landscape", "shorts"]).optional(),
	audioSrc: z.string().optional(),
	chrome: z
		.object({
			progressBar: z.enum(["bar", "chapters", "none"]),
			showChapterLabel: z.boolean(),
			captionStyle: z.enum(["classic", "tiktok"]),
			showWaveform: z.boolean(),
		})
		.optional(),
	scenes: z.array(z.object({}).passthrough()).min(1),
	captions: z.array(z.object({}).passthrough()),
});
