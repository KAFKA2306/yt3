import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import fs from "fs-extra";
import { ROOT } from "../io/core.js";

type JsonRecord = Record<string, unknown>;

function record(file: string): JsonRecord {
	if (!fs.existsSync(file)) return {};
	const value: unknown = fs.readJsonSync(file);
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as JsonRecord)
		: {};
}

function text(value: unknown): string | null {
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

function run(command: string, args: string[]): string {
	const result = spawnSync(command, args, {
		cwd: ROOT,
		encoding: "utf8",
		maxBuffer: 1024 * 1024 * 16,
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(
			`${command} exited ${result.status ?? "without an exit code"}: ${(result.stderr ?? "").trim().slice(-1000)}`,
		);
	}
	return result.stdout.trim();
}

function firstRecord(dir: string, candidates: string[]): JsonRecord {
	for (const candidate of candidates) {
		const file = path.join(dir, candidate);
		if (fs.existsSync(file)) return record(file);
	}
	return {};
}

export function shortCaptionHook(runDir: string, title: string): string {
	const feature = firstRecord(runDir, ["source/feature_spec.json"]);
	const script = firstRecord(runDir, ["script.json"]);
	const segments = Array.isArray(feature.segments) ? feature.segments : [];
	const firstSegment = (segments[0] as JsonRecord | undefined) ?? {};
	const chapters = Array.isArray(script.chapters) ? script.chapters : [];
	const firstChapter = (chapters[0] as JsonRecord | undefined) ?? {};
	const performances = Array.isArray(firstChapter.performances)
		? firstChapter.performances
		: Array.isArray(script.performances)
			? script.performances
			: [];
	const firstPerformance = (performances[0] as JsonRecord | undefined) ?? {};
	const lyrics = fs.existsSync(path.join(runDir, "lyrics.txt"))
		? fs
				.readFileSync(path.join(runDir, "lyrics.txt"), "utf8")
				.split(/\r?\n/)
				.find((line) => line.trim())
		: undefined;
	const source =
		text(feature.opening_hook) ??
		text(feature.angle) ??
		text(firstSegment.text) ??
		text(firstSegment.headline) ??
		text(script.hook) ??
		text(firstPerformance.text) ??
		lyrics?.trim() ??
		title;
	const compact = source.replace(/\s+/g, " ").trim();
	const chars = Array.from(compact);
	return chars.length > 32 ? `${chars.slice(0, 31).join("")}…` : compact;
}

export function buildShortMetadata(input: {
	title: string;
	hook: string;
	fullVideoId: string;
	tags?: string[];
}) {
	const fullUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(input.fullVideoId)}`;
	const suffix = " #Shorts";
	const title = `${input.title.slice(0, Math.max(0, 100 - suffix.length))}${suffix}`;
	return {
		title,
		description: `${input.hook}\n\n本編はこちら：${fullUrl}`,
		tags: [...new Set([...(input.tags ?? []), "Shorts"])].slice(0, 500),
		fullVideoUrl: fullUrl,
	};
}

const SHORT_WIDTH = 1080;
const SHORT_HEIGHT = 1920;
const HOOK_FONT_SIZE = 44;
const HOOK_MAX_CHARS_PER_LINE = 18;
const HOOK_MAX_LINES = 2;
const HOOK_TOP = 1300;
const HOOK_LINE_HEIGHT = 54;
const HOOK_BOX_PADDING = 24;
const SHORT_SAFE_ZONE = {
	left: 70,
	right: 940,
	top: 150,
	bottom: 1500,
} as const;
const SHORT_SOURCE_VIEWPORT = {
	x: (SHORT_WIDTH - 760) / 2,
	y: (SHORT_HEIGHT - 428) / 2,
	width: 760,
	height: 428,
} as const;

export type ShortHookLayout = {
	lines: string[];
	font_size: number;
	line_height: number;
	safe_zone: typeof SHORT_SAFE_ZONE;
	source_viewport: typeof SHORT_SOURCE_VIEWPORT;
	box: { x: number; y: number; width: number; height: number };
	text_bounds: { x: number; y: number; width: number; height: number };
};

/** Wrap hook text and fail closed unless its measured conservative bounds fit
 * the Shorts mobile-safe region (left/right edges, top chrome, and bottom UI).
 */
export function layoutShortHook(value: string): ShortHookLayout {
	if (
		Array.from(value.normalize("NFC")).some((character) => {
			const codePoint = character.codePointAt(0) ?? 0;
			return codePoint < 32 || codePoint === 127;
		})
	) {
		throw new Error("SHORT_HOOK_LAYOUT_CONTROL_CHARACTER");
	}
	const characters = Array.from(
		value.normalize("NFC").replace(/\s+/g, " ").trim(),
	);
	if (!characters.length) throw new Error("SHORT_HOOK_LAYOUT_EMPTY");
	const lines: string[] = [];
	for (
		let index = 0;
		index < characters.length;
		index += HOOK_MAX_CHARS_PER_LINE
	) {
		lines.push(
			characters.slice(index, index + HOOK_MAX_CHARS_PER_LINE).join(""),
		);
	}
	if (lines.length > HOOK_MAX_LINES) {
		throw new Error(
			`SHORT_HOOK_LAYOUT_TOO_MANY_LINES: ${lines.length} exceeds ${HOOK_MAX_LINES}`,
		);
	}
	const textWidth =
		Math.max(...lines.map((line) => Array.from(line).length)) * HOOK_FONT_SIZE;
	const textHeight = lines.length * HOOK_LINE_HEIGHT;
	const textX = Math.round((SHORT_WIDTH - textWidth) / 2 - 40);
	const box = {
		x: textX - HOOK_BOX_PADDING,
		y: HOOK_TOP - HOOK_BOX_PADDING,
		width: textWidth + HOOK_BOX_PADDING * 2,
		height: textHeight + HOOK_BOX_PADDING * 2,
	};
	const text_bounds = {
		x: textX,
		y: HOOK_TOP,
		width: textWidth,
		height: textHeight,
	};
	if (
		SHORT_SOURCE_VIEWPORT.x < SHORT_SAFE_ZONE.left ||
		SHORT_SOURCE_VIEWPORT.x + SHORT_SOURCE_VIEWPORT.width >
			SHORT_SAFE_ZONE.right ||
		SHORT_SOURCE_VIEWPORT.y < SHORT_SAFE_ZONE.top ||
		SHORT_SOURCE_VIEWPORT.y + SHORT_SOURCE_VIEWPORT.height >
			SHORT_SAFE_ZONE.bottom ||
		box.x < SHORT_SAFE_ZONE.left ||
		box.x + box.width > SHORT_SAFE_ZONE.right ||
		box.y < SHORT_SAFE_ZONE.top ||
		box.y + box.height > SHORT_SAFE_ZONE.bottom
	) {
		throw new Error(
			`SHORT_HOOK_LAYOUT_OUT_OF_SAFE_ZONE: ${JSON.stringify(box)}`,
		);
	}
	return {
		lines,
		font_size: HOOK_FONT_SIZE,
		line_height: HOOK_LINE_HEIGHT,
		safe_zone: SHORT_SAFE_ZONE,
		source_viewport: SHORT_SOURCE_VIEWPORT,
		box,
		text_bounds,
	};
}

function sha256(file: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const hash = createHash("sha256");
		const stream = createReadStream(file);
		stream.on("data", (chunk: Buffer) => hash.update(chunk));
		stream.on("error", reject);
		stream.on("end", () => resolve(hash.digest("hex")));
	});
}

export async function generateVerticalShort(input: {
	runId: string;
	runDir: string;
	mainVideoId: string;
	outputDir?: string;
}): Promise<{
	videoPath: string;
	metadata: ReturnType<typeof buildShortMetadata>;
	artifactSha256: string;
	durationSeconds: number;
}> {
	const runState = record(path.join(input.runDir, "state.json"));
	const publishState = record(path.join(input.runDir, "publish/state.json"));
	const receipt = record(path.join(input.runDir, "publish/receipt.json"));
	const youtube = (receipt.youtube as JsonRecord | undefined) ?? {};
	if (
		publishState.phase !== "VERIFIED" ||
		publishState.observed_visibility !== "public"
	) {
		throw new Error(
			"Short generation requires a canonically verified public full episode",
		);
	}
	if (text(youtube.video_id) !== input.mainVideoId) {
		throw new Error(
			"Short generation full episode ID does not match its verified receipt",
		);
	}
	const candidate =
		text(runState.publish_video_path) ??
		text(runState.video_path) ??
		"video/video.mp4";
	if (!candidate)
		throw new Error(`Full episode video path is missing for ${input.runId}`);
	const sourceVideo = path.isAbsolute(candidate)
		? candidate
		: path.join(input.runDir, candidate);
	if (!fs.existsSync(sourceVideo))
		throw new Error(`Full episode video does not exist: ${sourceVideo}`);
	const metadata = (runState.metadata as JsonRecord | undefined) ?? {};
	const title = text(metadata.title);
	if (!title)
		throw new Error(`Full episode title is missing for ${input.runId}`);
	const hook = shortCaptionHook(input.runDir, title);
	const hookLayout = layoutShortHook(hook);
	const shortMetadata = buildShortMetadata({
		title,
		hook,
		fullVideoId: input.mainVideoId,
		tags: Array.isArray(metadata.tags)
			? metadata.tags.filter((tag): tag is string => typeof tag === "string")
			: [],
	});
	const outputDir = input.outputDir ?? path.join(input.runDir, "shorts");
	fs.ensureDirSync(outputDir);
	const captionPath = path.join(outputDir, "caption.txt");
	fs.writeFileSync(captionPath, hookLayout.lines.join("\n"));
	const output = path.join(outputDir, "short.mp4");
	const partial = path.join(outputDir, "short.partial.mp4");
	const font = path.join(ROOT, "assets/fonts/IBMPlexSansJP-Regular.otf");
	if (!fs.existsSync(font))
		throw new Error(`Short caption font is missing: ${font}`);
	const probe = JSON.parse(
		run("ffprobe", [
			"-v",
			"error",
			"-show_entries",
			"format=duration",
			"-of",
			"json",
			sourceVideo,
		]),
	) as { format?: { duration?: string } };
	const sourceDuration = Number(probe.format?.duration);
	if (!Number.isFinite(sourceDuration) || sourceDuration < 1) {
		throw new Error(
			"Full episode duration is unavailable or too short for a Short",
		);
	}
	const durationSeconds = Math.min(60, sourceDuration);
	const filter = [
		`color=c=0x181922:s=${SHORT_WIDTH}x${SHORT_HEIGHT}:r=30:d=${durationSeconds}[background]`,
		`[0:v]fps=30,scale=${SHORT_SOURCE_VIEWPORT.width}:${SHORT_SOURCE_VIEWPORT.height}:force_original_aspect_ratio=decrease[foreground]`,
		`[background][foreground]overlay=(W-w)/2:(H-h)/2,drawtext=fontfile=${font}:textfile=${captionPath}:expansion=none:fontcolor=white:borderw=3:bordercolor=black:fontsize=${HOOK_FONT_SIZE}:line_spacing=${hookLayout.line_height - HOOK_FONT_SIZE}:x=(w-text_w)/2-40:y=${HOOK_TOP}:box=1:boxcolor=black@0.62:boxborderw=${HOOK_BOX_PADDING}[outv]`,
	].join(";");
	try {
		run("ffmpeg", [
			"-y",
			"-loglevel",
			"error",
			"-ss",
			"0",
			"-i",
			sourceVideo,
			"-t",
			String(durationSeconds),
			"-filter_complex",
			filter,
			"-map",
			"[outv]",
			"-map",
			"0:a?",
			"-c:v",
			"libx264",
			"-preset",
			"veryfast",
			"-crf",
			"23",
			"-pix_fmt",
			"yuv420p",
			"-c:a",
			"aac",
			"-b:a",
			"192k",
			"-movflags",
			"+faststart",
			partial,
		]);
		const outputProbe = JSON.parse(
			run("ffprobe", [
				"-v",
				"error",
				"-select_streams",
				"v:0",
				"-show_entries",
				"stream=width,height",
				"-show_entries",
				"format=duration",
				"-of",
				"json",
				partial,
			]),
		) as {
			streams?: Array<{ width?: number; height?: number }>;
			format?: { duration?: string };
		};
		if (
			outputProbe.streams?.[0]?.width !== 1080 ||
			outputProbe.streams?.[0]?.height !== 1920 ||
			!Number.isFinite(Number(outputProbe.format?.duration))
		) {
			throw new Error(
				"FFmpeg short output failed the 1080x1920 media contract",
			);
		}
		fs.moveSync(partial, output, { overwrite: true });
	} catch (error) {
		fs.removeSync(partial);
		throw error;
	}
	const artifactSha256 = await sha256(output);
	fs.writeJsonSync(
		path.join(outputDir, "generation.json"),
		{
			schema_version: 1,
			status: "READY",
			run_id: input.runId,
			main_video_id: input.mainVideoId,
			source_video: path.relative(ROOT, sourceVideo),
			short_video: path.relative(ROOT, output),
			artifact_sha256: artifactSha256,
			duration_seconds: durationSeconds,
			width: 1080,
			height: 1920,
			caption_hook: hook,
			caption_layout: hookLayout,
			layout_contract: {
				source_frame: "fully-contained-in-760x428",
				source_viewport: SHORT_SOURCE_VIEWPORT,
				safe_zone: SHORT_SAFE_ZONE,
				text_layout_verified: true,
			},
			metadata: shortMetadata,
			generated_at: new Date().toISOString(),
		},
		{ spaces: 2 },
	);
	return {
		videoPath: output,
		metadata: shortMetadata,
		artifactSha256,
		durationSeconds,
	};
}
