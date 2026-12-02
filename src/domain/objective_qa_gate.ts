import { spawnSync } from "node:child_process";
import fs from "fs-extra";

export type ObjectiveQaDomain =
	| "byosan_money"
	| "humanity_observatory"
	| "yawa_archive";

export type ObjectiveQaInput = {
	videoPath: string;
	domain: ObjectiveQaDomain;
	metadata: { title: string; description?: string; tags?: string[] };
	contentText?: string;
	short?: boolean;
	captionLayout?: {
		text_bounds?: { x: number; y: number; width: number; height: number };
		layout_contract?: { text_layout_verified?: boolean };
	};
};

export type ObjectiveQaMetrics = {
	duration: number;
	width: number;
	height: number;
	lufs: number;
	loudnessRangeLra: number;
	truePeakDbtp: number;
	initialSilenceSeconds: number;
	longestSilenceInFirstTenSeconds: number;
	longestMidSilenceSeconds: number;
	longestFreezeSeconds: number;
};

export type ObjectiveQaIssue = { code: string; message: string };
export type ObjectiveQaAudit = {
	status: "PASS" | "BLOCKED";
	metrics: ObjectiveQaMetrics;
	issues: ObjectiveQaIssue[];
	checkedAt: string;
};

const INTERNAL_TOKEN =
	/(?:\bq[1-4]_(?:action_boost|focus_boost|daily_flow|night_reset)\b|\b20\d{2}-\d{2}-\d{2}-slot\b|\[object Object\]|\bTODO\b|\bTBD\b|PLACEHOLDER|INSERT[_ -]HERE|\b(?:src|runs|config|artifacts)\/[\w./-]+\.(?:json|ya?ml|ts|js|mp4)\b|\b[a-z][a-z0-9]*_[a-z0-9]+(?:_[a-z0-9]+)*\b)/i;
const FILLER =
	/(?:as an ai|language model|申し訳ありません|ご視聴ありがとうございました|以上となります|ご参考までに)/i;

export function evaluateObjectiveQaMetrics(
	input: Pick<
		ObjectiveQaInput,
		"domain" | "metadata" | "contentText" | "short" | "captionLayout"
	>,
	metrics: ObjectiveQaMetrics,
): ObjectiveQaIssue[] {
	const issues: ObjectiveQaIssue[] = [];
	const publicText = [
		input.metadata.title,
		input.metadata.description ?? "",
		...(input.metadata.tags ?? []),
	].join("\n");
	if (INTERNAL_TOKEN.test(publicText))
		issues.push({
			code: "metadata_internal_token",
			message:
				"Public metadata contains an internal identifier, pipeline token, filename, or placeholder.",
		});
	if (FILLER.test(publicText))
		issues.push({
			code: "metadata_filler",
			message:
				"Public metadata contains a generic apology, AI disclaimer, or filler phrase.",
		});
	if (input.contentText && FILLER.test(input.contentText))
		issues.push({
			code: "content_filler",
			message:
				"Available script or caption text contains a generic apology, AI disclaimer, or filler phrase.",
		});
	if (!Number.isFinite(metrics.duration) || metrics.duration <= 0)
		issues.push({
			code: "duration_invalid",
			message: "Media duration is missing or invalid.",
		});
	if (input.short && metrics.duration > 180)
		issues.push({
			code: "short_duration",
			message: "Short media exceeds the 180-second YouTube Shorts maximum.",
		});
	if (!input.short && metrics.duration < 30)
		issues.push({
			code: "full_duration",
			message: "Full episode media is shorter than 30 seconds.",
		});
	const expected = input.short ? [1080, 1920] : [1920, 1080];
	if (metrics.width !== expected[0] || metrics.height !== expected[1])
		issues.push({
			code: "aspect_ratio",
			message: `Expected ${expected[0]}x${expected[1]} media; received ${metrics.width}x${metrics.height}.`,
		});
	if (metrics.lufs < -40)
		issues.push({
			code: "audio_too_quiet",
			message: `Integrated loudness ${metrics.lufs.toFixed(1)} LUFS is below -40 LUFS.`,
		});
	if (metrics.lufs > -6)
		issues.push({
			code: "audio_too_loud",
			message: `Integrated loudness ${metrics.lufs.toFixed(1)} LUFS exceeds -6 LUFS.`,
		});
	if (metrics.truePeakDbtp > -0.5)
		issues.push({
			code: "true_peak",
			message: `True peak ${metrics.truePeakDbtp.toFixed(2)} dBTP exceeds -0.5 dBTP.`,
		});
	if (metrics.initialSilenceSeconds >= 2.5)
		issues.push({
			code: "initial_silence",
			message: `Initial silence lasts ${metrics.initialSilenceSeconds.toFixed(1)} seconds.`,
		});
	if (
		input.domain === "yawa_archive" &&
		metrics.longestSilenceInFirstTenSeconds >= 2.5
	)
		issues.push({
			code: "yawa_opening_silence",
			message: `Yawa has an empty opening gap of ${metrics.longestSilenceInFirstTenSeconds.toFixed(1)} seconds inside its first ten seconds.`,
		});
	if (metrics.longestMidSilenceSeconds >= 5)
		issues.push({
			code: "mid_silence",
			message: `A mid-video silence lasts ${metrics.longestMidSilenceSeconds.toFixed(1)} seconds.`,
		});
	if (metrics.longestFreezeSeconds >= 20)
		issues.push({
			code: "frozen_video",
			message: `A sampled frozen visual segment lasts ${metrics.longestFreezeSeconds.toFixed(1)} seconds (20-second limit).`,
		});
	if (
		input.domain === "byosan_money" &&
		(!/\d/.test(input.metadata.title) ||
			!/(?:なぜ|なのに|一方|反発|逆張り|でも|それでも)/.test(
				input.metadata.title,
			))
	)
		issues.push({
			code: "byosan_hook_numbers",
			message:
				"Byosan title must combine a concrete number with a clear question, contrast, reversal, or counter-signal.",
		});
	if (input.short) {
		const bounds = input.captionLayout?.text_bounds;
		if (
			!bounds ||
			input.captionLayout?.layout_contract?.text_layout_verified !== true
		) {
			issues.push({
				code: "short_safe_zone_unverified",
				message: "Short caption bounds lack a verified layout contract.",
			});
		} else if (
			bounds.x < 64 ||
			bounds.y < 220 ||
			bounds.x + bounds.width > 910 ||
			bounds.y + bounds.height > 1480
		) {
			issues.push({
				code: "short_safe_zone",
				message: "Short captions overlap the Shorts UI safe-zone mask.",
			});
		}
	}
	return issues;
}

function run(command: string, args: string[]): string {
	const result = spawnSync(command, args, {
		encoding: "utf8",
		maxBuffer: 32 * 1024 * 1024,
	});
	if (result.error) throw result.error;
	if (result.status !== 0)
		throw new Error(`${command} failed: ${(result.stderr ?? "").slice(-1600)}`);
	return result.stderr ?? result.stdout ?? "";
}

function probe(path: string): {
	duration: number;
	width: number;
	height: number;
	hasAudio: boolean;
} {
	const result = spawnSync(
		"ffprobe",
		[
			"-v",
			"error",
			"-show_entries",
			"format=duration:stream=codec_type,width,height",
			"-of",
			"json",
			path,
		],
		{ encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
	);
	if (result.error) throw result.error;
	if (result.status !== 0)
		throw new Error(`ffprobe failed: ${(result.stderr ?? "").slice(-1200)}`);
	const data = JSON.parse(result.stdout) as {
		format?: { duration?: string };
		streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
	};
	const video = data.streams?.find((stream) => stream.codec_type === "video");
	const duration = Number(data.format?.duration);
	if (!video?.width || !video.height || !Number.isFinite(duration))
		throw new Error("Media probe returned no valid video stream or duration.");
	return {
		duration,
		width: video.width,
		height: video.height,
		hasAudio: Boolean(
			data.streams?.some((stream) => stream.codec_type === "audio"),
		),
	};
}

function readMediaMetrics(path: string) {
	const media = probe(path);
	if (!media.hasAudio) throw new Error("Media has no audio stream.");
	const audioLog = run("ffmpeg", [
		"-hide_banner",
		"-nostats",
		"-i",
		path,
		"-vn",
		"-af",
		"loudnorm=I=-16:TP=-1:LRA=11:print_format=json",
		"-f",
		"null",
		"-",
	]);
	const loudnessBlock = audioLog.match(/\{\s*"input_i"[\s\S]*?\}/)?.[0];
	if (!loudnessBlock)
		throw new Error(
			"FFmpeg did not return integrated loudness and true-peak measurements.",
		);
	const loudness = JSON.parse(loudnessBlock) as {
		input_i?: string;
		input_lra?: string;
		input_tp?: string;
	};
	const lufs = Number(loudness.input_i);
	const loudnessRangeLra = Number(loudness.input_lra);
	const truePeakDbtp = Number(loudness.input_tp);
	if (
		!Number.isFinite(lufs) ||
		!Number.isFinite(loudnessRangeLra) ||
		!Number.isFinite(truePeakDbtp)
	)
		throw new Error("Audio loudness analysis returned non-finite values.");
	const silenceLog = run("ffmpeg", [
		"-hide_banner",
		"-nostats",
		"-i",
		path,
		"-vn",
		"-af",
		"silencedetect=n=-50dB:d=2.5",
		"-f",
		"null",
		"-",
	]);
	const events = [
		...silenceLog.matchAll(
			/silence_start: ([\d.]+)|silence_end: ([\d.]+) \| silence_duration: ([\d.]+)/g,
		),
	];
	let pendingStart: number | undefined;
	let initialSilenceSeconds = 0;
	let longestSilenceInFirstTenSeconds = 0;
	let longestMidSilenceSeconds = 0;
	for (const event of events) {
		if (event[1] !== undefined) pendingStart = Number(event[1]);
		else if (pendingStart !== undefined) {
			const duration = Number(event[3]);
			if (pendingStart < 0.25) initialSilenceSeconds = duration;
			else
				longestMidSilenceSeconds = Math.max(longestMidSilenceSeconds, duration);
			if (pendingStart < 10)
				longestSilenceInFirstTenSeconds = Math.max(
					longestSilenceInFirstTenSeconds,
					Math.max(0, Math.min(10, pendingStart + duration) - pendingStart),
				);
			pendingStart = undefined;
		}
	}
	if (pendingStart !== undefined) {
		const duration = Math.max(0, media.duration - pendingStart);
		if (pendingStart < 0.25) initialSilenceSeconds = duration;
		else
			longestMidSilenceSeconds = Math.max(longestMidSilenceSeconds, duration);
		if (pendingStart < 10)
			longestSilenceInFirstTenSeconds = Math.max(
				longestSilenceInFirstTenSeconds,
				Math.max(0, Math.min(10, pendingStart + duration) - pendingStart),
			);
	}
	const videoLog = run("ffmpeg", [
		"-hide_banner",
		"-nostats",
		"-i",
		path,
		"-vf",
		"fps=1,freezedetect=n=-50dB:d=8",
		"-an",
		"-f",
		"null",
		"-",
	]);
	const freezes = [...videoLog.matchAll(/freeze_duration: ([\d.]+)/g)].map(
		(match) => Number(match[1]),
	);
	return {
		duration: media.duration,
		width: media.width,
		height: media.height,
		lufs,
		loudnessRangeLra,
		truePeakDbtp,
		initialSilenceSeconds,
		longestSilenceInFirstTenSeconds,
		longestMidSilenceSeconds,
		longestFreezeSeconds: Math.max(0, ...freezes),
	} satisfies ObjectiveQaMetrics;
}

export function auditObjectiveMediaPublication(
	input: ObjectiveQaInput,
): ObjectiveQaAudit {
	if (!fs.existsSync(input.videoPath))
		throw new Error(`Objective QA media is missing: ${input.videoPath}`);
	const metrics = readMediaMetrics(input.videoPath);
	const issues = evaluateObjectiveQaMetrics(input, metrics);
	return {
		status: issues.length ? "BLOCKED" : "PASS",
		metrics,
		issues,
		checkedAt: new Date().toISOString(),
	};
}

export function assertObjectiveMediaPublication(
	input: ObjectiveQaInput,
): ObjectiveQaMetrics {
	const audit = auditObjectiveMediaPublication(input);
	const { metrics, issues } = audit;
	if (issues.length)
		throw new Error(
			`Objective pre-publish QA blocked upload: ${issues.map((issue) => `${issue.code}: ${issue.message}`).join("; ")} Metrics=${JSON.stringify(metrics)}`,
		);
	return metrics;
}
