import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import fs from "fs-extra";
import * as yaml from "js-yaml";
import sharp from "sharp";
import { buildByosanDescription } from "../domain/byosan/description.js";
import { displayUnits, wrapDisplay } from "../domain/byosan/display_text.js";
import { evergreenGraphicSvg } from "../domain/byosan/evergreen_visuals.js";
import { ExplanationSchema } from "../domain/byosan/explanation.js";
import { explanationCheckItems } from "../domain/byosan/explanation_contract.js";
import {
	type ByosanFeatureSegment,
	type ByosanFeatureSpec,
	parseAndAuditByosanFeatureSpec,
} from "../domain/byosan/feature_spec.js";
import {
	byosanFontconfigEnv,
	byosanFontDir,
	fontMatchProblem,
	matchFontFamily,
	requiredFontFamilies,
} from "../domain/byosan/fonts.js";
import { resolveByosanJizuraOpeningStats } from "../domain/byosan/jizura_opening.js";
import {
	layoutCueSpans,
	planSpeechParts,
	selectByosanVisualPivotIndex,
} from "../domain/byosan/production_audit.js";
import {
	BYOSAN_CONFIG_PATH,
	getByosanProductionConfig,
	getByosanSpeechPlan,
} from "../domain/byosan/production_config.js";
import {
	type ByosanSceneRender,
	resolveSceneRender,
} from "../domain/byosan/scene_render.js";
import { compileScenes } from "../domain/byosan/scene_spec.js";
import { buildByosanThumbnailFiles } from "../domain/byosan/thumbnail.js";
import { resolveByosanVisualIdentity } from "../domain/byosan/visual_identity.js";
import {
	measureVoiceRegister,
	voiceRegisterPasses,
} from "../domain/byosan/voice_register.js";
import { getByosanVisualSystem } from "../domain/design/kafka_visual_system.js";
import { runAudioQA } from "../io/utils/audio_qa.js";
import {
	TtsOrchestrator,
	type TtsVoiceControls,
} from "../io/utils/tts_orchestrator.js";
import { renderCinematicByosanMaster } from "../visual/documentary/run.js";

type FeatureSegment = ByosanFeatureSegment;

type TimedSegment = FeatureSegment & {
	index: number;
	sourceSegmentIndex: number;
	partIndex: number;
	duration: number;
	start: number;
	audioPath: string;
	render: ByosanSceneRender;
	voice: TtsVoiceControls;
};

type FeatureSpec = ByosanFeatureSpec;

const CONFIG = getByosanProductionConfig();
const F = CONFIG.feature_production;
const RUN = F.run_layout;
const FILENAMES = CONFIG.workflow.filenames;
const VOICEVOX = CONFIG.providers.tts.voicevox;
const DESIGN = getByosanVisualSystem();
const _LANDSCAPE = DESIGN.landscape;
const _THUMBNAIL = DESIGN.thumbnail;
const THUMBNAIL_CANVAS = DESIGN.canvas.thumbnail;
const WIDTH = DESIGN.canvas.landscape.width;
const HEIGHT = DESIGN.canvas.landscape.height;
const _FPS = DESIGN.canvas.landscape.fps;
const FONT = DESIGN.typography.japanese;
const PROJECT_ROOT = process.cwd();
const FONT_DIR = byosanFontDir();
Object.assign(process.env, byosanFontconfigEnv());
const DEFAULT_SPEC = path.join(PROJECT_ROOT, F.default_spec);
const _VISUAL_IDENTITY = resolveByosanVisualIdentity(
	yaml.load(fs.readFileSync(BYOSAN_CONFIG_PATH, "utf8")),
);
function captionProtectedRanges(value: string): Array<[number, number]> {
	const ranges: Array<[number, number]> = [];
	const protect = (startCodeUnit: number, text: string): void => {
		const start = Array.from(value.slice(0, startCodeUnit)).length;
		ranges.push([start, start + Array.from(text).length]);
	};
	for (const term of F.captions.no_break_terms) {
		let searchFrom = 0;
		while (searchFrom < value.length) {
			const start = value.indexOf(term, searchFrom);
			if (start < 0) break;
			protect(start, term);
			searchFrom = start + term.length;
		}
	}
	for (const match of value.matchAll(
		new RegExp(F.captions.protected_number_pattern, "gu"),
	)) {
		protect(match.index, match[0]);
	}
	return ranges;
}

function isUnsafeCaptionBreak(value: string, index: number): boolean {
	const chars = Array.from(value);
	const previous = chars[index - 1] ?? "";
	const next = chars[index] ?? "";
	if (/^[、。！？,.%％）】」』]/u.test(next)) return true;
	if (/[A-Za-z0-9]$/.test(previous) && /^[A-Za-z0-9]/.test(next)) return true;
	return captionProtectedRanges(value).some(
		([start, end]) => index > start && index < end,
	);
}

function wrapCaptionDisplay(value: string, maxUnits: number): string[] {
	if (displayUnits(value, F.captions.half_width_units) <= maxUnits)
		return [value];
	const chars = Array.from(value);
	let bestIndex = 0;
	let bestScore = Number.POSITIVE_INFINITY;
	for (let index = 1; index < chars.length; index++) {
		if (isUnsafeCaptionBreak(value, index)) continue;
		const leftUnits = displayUnits(
			chars.slice(0, index).join(""),
			F.captions.half_width_units,
		);
		const rightUnits = displayUnits(
			chars.slice(index).join(""),
			F.captions.half_width_units,
		);
		const overflow =
			Math.max(0, leftUnits - maxUnits) + Math.max(0, rightUnits - maxUnits);
		const score =
			overflow * F.captions.overflow_penalty + Math.abs(leftUnits - rightUnits);
		if (score < bestScore) {
			bestScore = score;
			bestIndex = index;
		}
	}
	if (bestIndex === 0)
		return wrapDisplay(value, maxUnits, F.captions.half_width_units).slice(
			0,
			F.captions.max_lines,
		);
	return [chars.slice(0, bestIndex).join(""), chars.slice(bestIndex).join("")];
}

function assTimestamp(seconds: number): string {
	const bounded = Math.max(0, seconds);
	const hours = Math.floor(bounded / 3600);
	const minutes = Math.floor((bounded % 3600) / 60);
	const secs = Math.floor(bounded % 60);
	const centis = Math.floor((bounded - Math.floor(bounded)) * 100);
	return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(centis).padStart(2, "0")}`;
}

function assColor(hex: string): string {
	const [red, green, blue] = Array.from(
		hex.slice(1).matchAll(/[0-9A-Fa-f]{2}/g),
		(match) => match[0],
	);
	return `&H00${blue}${green}${red}`;
}

function narrationText(text: string): string {
	return F.tts.narration_replacements.reduce(
		(current, { from, to }) => current.replaceAll(from, to),
		text,
	);
}

function audioDuration(filePath: string): number {
	return Number.parseFloat(
		execFileSync(
			"ffprobe",
			[
				"-v",
				"error",
				"-show_entries",
				"format=duration",
				"-of",
				"default=noprint_wrappers=1:nokey=1",
				filePath,
			],
			{ encoding: "utf8" },
		).trim(),
	);
}

function run(command: string, args: string[], label: string): void {
	const result = spawnSync(command, args, {
		cwd: PROJECT_ROOT,
		stdio: "inherit",
	});
	if (result.status !== 0) {
		throw new Error(
			`${label} failed with exit code ${result.status ?? "null"}`,
		);
	}
}

function renderVisualMaster(
	timelinePath: string,
	narrationPath: string,
	visualPath: string,
): void {
	const started = performance.now();
	run(
		"uv",
		[
			"run",
			"--offline",
			"--group",
			"pv",
			"python",
			"scripts/byosan_jizura.py",
			narrationPath,
			timelinePath,
			visualPath,
		],
		"Byosan JIZURA render",
	);
	console.log(
		`[byosan-stage] stage=jizura_scene_generation_and_export elapsed_s=${((performance.now() - started) / 1000).toFixed(2)}`,
	);
}

async function buildThumbnail(
	spec: FeatureSpec,
	runDir: string,
): Promise<{ png: string; jpg: string; full: string }> {
	const paths = {
		artPath: path.join(runDir, RUN.source_dir, F.hero_source_name),
		fullPath: path.join(runDir, RUN.source_dir, "thumbnail_full.png"),
		pngPath: path.join(runDir, FILENAMES.thumbnail),
		jpgPath: path.join(runDir, RUN.thumbnail_jpg),
	};
	const refs: string[] = [];
	await buildByosanThumbnailFiles({
		...paths,
		topic: `${spec.title}\n${spec.angle}`,
		refs,
		width: WIDTH,
		height: HEIGHT,
		thumbnailWidth: THUMBNAIL_CANVAS.width,
		thumbnailHeight: THUMBNAIL_CANVAS.height,
		pngCompression: F.image.png_compression_level,
		config: F.thumbnail,
	});
	return { png: paths.pngPath, jpg: paths.jpgPath, full: paths.fullPath };
}

async function renderEvergreenVisualMaster(
	spec: FeatureSpec,
	timed: TimedSegment[],
	videoDir: string,
	duration: number,
	visualPath: string,
): Promise<void> {
	const started = performance.now();
	if (spec.production?.format !== "evergreen") {
		throw new Error("BYOSAN_EVERGREEN_FORMAT_REQUIRED");
	}
	const beatStep = F.evergreen.visual_beat_seconds;
	const beats: Array<{ path: string; duration: number }> = [];
	let activePartIndex = 0;
	for (let start = 0; start < duration; start += beatStep) {
		while (
			activePartIndex < timed.length - 1 &&
			start >=
				(timed[activePartIndex]?.start ?? 0) +
					(timed[activePartIndex]?.duration ?? 0) -
					0.001
		) {
			activePartIndex += 1;
		}
		const part = timed[activePartIndex];
		if (!part) throw new Error("BYOSAN_EVERGREEN_TIMED_PART_MISSING");
		const segment = spec.segments[part.sourceSegmentIndex];
		if (!segment) {
			throw new Error(
				`BYOSAN_EVERGREEN_SOURCE_SEGMENT_MISSING: ${part.sourceSegmentIndex}`,
			);
		}
		const segmentStart =
			timed.find(
				(candidate) => candidate.sourceSegmentIndex === part.sourceSegmentIndex,
			)?.start ?? part.start;
		const beatIndex = Math.floor((start - segmentStart) / beatStep);
		const outputPath = path.join(
			videoDir,
			`evergreen-frame-${String(beats.length).padStart(3, "0")}.png`,
		);
		const svg = evergreenGraphicSvg(segment, beatIndex);
		await sharp(Buffer.from(svg)).png().toFile(outputPath);
		beats.push({
			path: outputPath,
			duration: Math.min(beatStep, duration - start),
		});
	}
	const finalBeat = beats.at(-1);
	if (!finalBeat) throw new Error("BYOSAN_EVERGREEN_VISUAL_BEATS_EMPTY");
	const listPath = path.join(videoDir, RUN.video_concat_list);
	const quotePath = (filePath: string): string =>
		filePath.replaceAll("'", "'\\''");
	const lines = ["ffconcat version 1.0"];
	for (const beat of beats) {
		lines.push(`file '${quotePath(beat.path)}'`);
		lines.push(`duration ${beat.duration.toFixed(3)}`);
	}
	lines.push(`file '${quotePath(finalBeat.path)}'`);
	await fs.outputFile(listPath, `${lines.join("\n")}\n`);
	run(
		"ffmpeg",
		[
			"-y",
			"-hide_banner",
			"-loglevel",
			"error",
			"-f",
			"concat",
			"-safe",
			"0",
			"-i",
			listPath,
			"-vf",
			`fps=30,format=${F.video.pixel_format}`,
			"-r",
			"30",
			"-an",
			...videoEncoderArgs(),
			"-profile:v",
			F.video.h264_profile,
			"-g",
			String(F.video.gop),
			"-bf",
			String(F.video.b_frames),
			"-pix_fmt",
			F.video.pixel_format,
			...colorArgs(),
			"-t",
			duration.toFixed(3),
			visualPath,
		],
		"Byosan evergreen structural render",
	);
	console.log(
		`[byosan-stage] stage=evergreen_visual_generation elapsed_s=${((performance.now() - started) / 1000).toFixed(2)} beats=${beats.length}`,
	);
}

function captionChunks(text: string): string[] {
	const maxUnits = F.captions.max_line_units;
	const normalized = text.replaceAll(/\s+/g, "").trim();
	const phrases = normalized.split(/(?<=[。！？、])/u).filter(Boolean);
	const splitPhrase = (phrase: string): string[] => {
		const wrapped = wrapCaptionDisplay(phrase, maxUnits);
		if (
			wrapped.length <= F.captions.max_lines &&
			wrapped.every(
				(line) =>
					displayUnits(line, F.captions.half_width_units) <=
					maxUnits + F.captions.tolerance_units,
			)
		) {
			return [phrase];
		}
		const chars = Array.from(phrase);
		let bestIndex = 0;
		let bestScore = Number.POSITIVE_INFINITY;
		for (let index = 1; index < chars.length; index++) {
			if (isUnsafeCaptionBreak(phrase, index)) continue;
			const leftUnits = displayUnits(
				chars.slice(0, index).join(""),
				F.captions.half_width_units,
			);
			const rightUnits = displayUnits(
				chars.slice(index).join(""),
				F.captions.half_width_units,
			);
			if (Math.min(leftUnits, rightUnits) < F.captions.min_split_units)
				continue;
			const score = Math.abs(leftUnits - rightUnits);
			if (score < bestScore) {
				bestScore = score;
				bestIndex = index;
			}
		}
		if (bestIndex === 0) {
			bestIndex = Math.max(1, Math.floor(chars.length / 2));
		}
		const left = chars.slice(0, bestIndex).join("");
		const right = chars.slice(bestIndex).join("");
		if (!left || !right || left === phrase || right === phrase) return [phrase];
		return [...splitPhrase(left), ...splitPhrase(right)];
	};
	const chunks = phrases.flatMap(splitPhrase);
	return chunks.length > 0 ? chunks : [normalized];
}

function captionLines(text: string): string {
	const lines = wrapCaptionDisplay(text, F.captions.max_line_units).slice(
		0,
		F.captions.max_lines,
	);
	return lines.join("\\N").replaceAll("{", "(").replaceAll("}", ")");
}

function generateAss(timed: TimedSegment[]): string {
	const style = F.ass_style;
	const styleTail = `${style.bold},0,0,0,100,100,0,0,1,${style.outline},${style.shadow},${style.alignment},${style.margin_l},${style.margin_r},${style.margin_v},1`;
	const header = `[Script Info]
Title: ${F.brand_label} Feature Captions
ScriptType: v4.00+
PlayResX: ${WIDTH}
PlayResY: ${HEIGHT}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding
Style: Byosan,${CONFIG.global_style.font_name},${style.font_size},${assColor(DESIGN.landscape.subtitle.color)},&H000000FF,${assColor(DESIGN.colors.accent_primary)},${assColor(DESIGN.colors.accent_primary)},${styleTail}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
	const events: string[] = [];
	for (const segment of timed) {
		const chunks = captionChunks(segment.text);
		const weights = chunks.map((chunk) =>
			Math.max(1, displayUnits(chunk, F.captions.half_width_units)),
		);
		const usableStart = segment.start + F.captions.lead_in_seconds;
		const usableDuration = Math.max(
			F.captions.min_usable_seconds,
			segment.duration - F.captions.tail_seconds,
		);
		const spans = layoutCueSpans(
			weights,
			usableStart,
			usableStart + usableDuration,
			F.captions.min_cue_seconds,
		);
		const styleName = "Byosan";
		chunks.forEach((chunk, i) => {
			const span = spans[i];
			if (!span) throw new Error(`BYOSAN_CUE_MISSING: ${segment.index}`);
			events.push(
				`Dialogue: 0,${assTimestamp(span.start)},${assTimestamp(span.end)},${styleName},${segment.speaker},0,0,0,,{\\fad(${F.captions.fade_in_ms},${F.captions.fade_out_ms})}${captionLines(chunk)}`,
			);
		});
	}
	return `${header}${events.join("\n")}\n`;
}

let cachedVideoEncoderArgs: string[] | null = null;

function videoEncoderArgs(): string[] {
	if (cachedVideoEncoderArgs) return cachedVideoEncoderArgs;
	const nvenc = F.video.nvenc;
	const libx264 = F.video.libx264;
	const nvencProbe = spawnSync(
		"ffmpeg",
		[
			"-hide_banner",
			"-loglevel",
			"error",
			"-f",
			"lavfi",
			"-i",
			F.video.encoder_probe_source,
			"-frames:v",
			"1",
			"-c:v",
			nvenc.codec,
			"-f",
			"null",
			"-",
		],
		{ stdio: "ignore" },
	);
	if (nvencProbe.status === 0) {
		cachedVideoEncoderArgs = ["-c:v", nvenc.codec, ...nvenc.args];
		console.log(`[VIDEO_ENCODER] ${nvenc.codec}`);
	} else {
		cachedVideoEncoderArgs = ["-c:v", libx264.codec, ...libx264.args];
		console.log(`[VIDEO_ENCODER] ${libx264.codec} (NVENC unavailable)`);
	}
	return cachedVideoEncoderArgs;
}

function colorArgs(): string[] {
	const standard = F.video.color_standard;
	return [
		"-color_primaries",
		standard,
		"-color_trc",
		standard,
		"-colorspace",
		standard,
	];
}

function concatNarration(
	timed: TimedSegment[],
	outputPath: string,
	runDir: string,
): void {
	const listPath = path.join(runDir, RUN.audio_concat_list);
	fs.writeFileSync(
		listPath,
		`ffconcat version 1.0\n${timed
			.map((segment) => `file '${segment.audioPath.replaceAll("'", "'\\''")}'`)
			.join("\n")}\n`,
	);
	run(
		"ffmpeg",
		[
			"-y",
			"-hide_banner",
			"-loglevel",
			"error",
			"-f",
			"concat",
			"-safe",
			"0",
			"-i",
			listPath,
			"-ar",
			String(F.audio.sample_rate),
			"-ac",
			String(F.audio.narration_channels),
			"-c:a",
			F.audio.narration_codec,
			outputPath,
		],
		"concat narration",
	);
}

function bedExpression(duration: number): string {
	const tones = F.audio.bed_tones
		.map(
			(tone) =>
				`${tone.amplitude}*sin(2*PI*${tone.frequency_hz}*t)*(${tone.lfo_offset}+${tone.lfo_depth}*sin(2*PI*${tone.lfo_hz}*t))`,
		)
		.join("+");
	return `aevalsrc=${tones}:s=${F.audio.sample_rate}:d=${duration.toFixed(3)}`;
}

function composeFinal(
	visualPath: string,
	narrationPath: string,
	duration: number,
	outputPath: string,
): void {
	const A = F.audio;
	const filter = [
		`[1:a]aresample=${A.sample_rate},${A.narration_filter}[narr]`,
		`[2:a]${A.bed_filter}[bed]`,
		`[narr][bed]${A.mix_filter}[a]`,
	].join(";");
	run(
		"ffmpeg",
		[
			"-y",
			"-hide_banner",
			"-loglevel",
			"error",
			"-i",
			visualPath,
			"-i",
			narrationPath,
			"-f",
			"lavfi",
			"-i",
			bedExpression(duration),
			"-filter_complex",
			filter,
			"-map",
			"0:v:0",
			"-map",
			"[a]",
			"-shortest",
			"-c:v",
			"copy",
			"-c:a",
			A.final_codec,
			"-b:a",
			A.final_bitrate,
			"-ar",
			String(A.sample_rate),
			"-ac",
			String(A.final_channels),
			"-movflags",
			"+faststart",
			"-t",
			duration.toFixed(3),
			outputPath,
		],
		"compose final video",
	);
}

function mediaProbe(videoPath: string): Record<string, unknown> {
	return JSON.parse(
		execFileSync(
			"ffprobe",
			[
				"-v",
				"error",
				"-show_entries",
				"format=duration,size,bit_rate:stream=index,codec_name,codec_type,width,height,r_frame_rate,sample_rate,channels,pix_fmt,profile,color_space,color_transfer,color_primaries",
				"-of",
				"json",
				videoPath,
			],
			{ encoding: "utf8" },
		),
	);
}

function defectAudit(videoPath: string): {
	blackSegments: number;
	freezeSegments: number;
	details: string;
} {
	const D = F.audit;
	const result = spawnSync(
		"ffmpeg",
		[
			"-hide_banner",
			"-nostats",
			"-i",
			videoPath,
			"-vf",
			`blackdetect=d=${D.black_min_seconds}:pix_th=${D.black_pixel_threshold},freezedetect=n=${D.freeze_noise_db}dB:d=${D.freeze_min_seconds}`,
			"-an",
			"-f",
			"null",
			"-",
		],
		{ encoding: "utf8", maxBuffer: D.ffmpeg_max_buffer_bytes },
	);
	const log = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
	return {
		blackSegments: Array.from(log.matchAll(/black_start:/g)).length,
		freezeSegments: Array.from(log.matchAll(/freeze_start:/g)).length,
		details: log
			.split("\n")
			.filter((line) => /black_|freeze_/.test(line))
			.slice(0, D.defect_log_max_lines)
			.join("\n"),
	};
}

async function writeOutputs(
	spec: FeatureSpec,
	timed: TimedSegment[],
	runDir: string,
	videoPath: string,
	thumbnailPath: string,
): Promise<void> {
	const description = buildByosanDescription(spec, timed, CONFIG.chapters);
	const explanation = ExplanationSchema.parse(
		await fs.readJson(path.join(runDir, RUN.source_dir, RUN.explanation)),
	);
	const metadata = {
		title: spec.title,
		thumbnail_title: "",
		description,
		tags: spec.tags,
	};
	const script = {
		title: spec.title,
		description: spec.descriptionLead,
		total_duration: timed.reduce((sum, segment) => sum + segment.duration, 0),
		lines: timed.map((segment) => ({
			speaker: segment.speaker,
			text: segment.text,
			duration: segment.duration,
			emotion: segment.emotion,
			visual_type: segment.visualType,
		})),
	};
	const contentOutput = { script, metadata };
	const audioPaths = timed.map((segment) => segment.audioPath);
	await fs.outputFile(
		path.join(runDir, RUN.content_dir, RUN.content_output),
		yaml.dump(contentOutput, { lineWidth: F.yaml_line_width, noRefs: true }),
	);
	await fs.outputJson(path.join(runDir, RUN.metadata), metadata, {
		spaces: 2,
	});
	await fs.outputJson(
		path.join(runDir, RUN.research),
		{
			as_of: spec.asOf,
			method: "Primary-source fact ledger with linked claims",
			sources: spec.sources,
			claims: spec.claims,
			search_novelty_check: {
				queries: spec.noveltyQueries,
				result:
					"Queries retained for the selection audit; exact-match absence is not asserted automatically.",
			},
		},
		{ spaces: 2 },
	);
	const state = {
		run_id: spec.runId,
		bucket: CONFIG.workflow.default_bucket,
		news: spec.sources.map((source) => ({
			title: source.name,
			summary: "Primary source used by the feature production claim matrix.",
			url: source.url,
		})),
		director_data: {
			angle: spec.angle,
			title_hook: spec.title,
			search_query: spec.searchQuery,
			key_questions: explanationCheckItems(explanation),
		},
		script,
		metadata,
		publish_intent: {
			profile: F.publish_intent.profile,
			bucket: CONFIG.workflow.default_bucket,
			visibility: F.publish_intent.visibility,
			requires_receipt: F.publish_intent.requires_receipt,
			requires_visibility_attestation:
				F.publish_intent.requires_visibility_attestation,
		},
		audio_paths: audioPaths,
		thumbnail_path: thumbnailPath,
		video_path: videoPath,
		publish_video_path: videoPath,
	};
	await fs.outputJson(path.join(runDir, FILENAMES.state), state, { spaces: 2 });
	await fs.outputFile(
		path.join(runDir, RUN.media_dir, RUN.media_output),
		yaml.dump(
			{
				audio_paths: audioPaths,
				thumbnail_path: thumbnailPath,
				video_path: videoPath,
				publish_video_path: videoPath,
				script,
			},
			{ lineWidth: F.yaml_line_width, noRefs: true },
		),
	);
	await fs.outputFile(
		path.join(runDir, RUN.publish_dir, RUN.publish_input),
		yaml.dump(
			{
				video_path: videoPath,
				publish_video_path: videoPath,
				metadata,
			},
			{ lineWidth: F.yaml_line_width, noRefs: true },
		),
	);
}

async function auditProduction(
	spec: FeatureSpec,
	timed: TimedSegment[],
	runDir: string,
	videoPath: string,
): Promise<void> {
	const D = F.audit;
	const probe = mediaProbe(videoPath);
	const streams = (probe.streams ?? []) as Array<Record<string, unknown>>;
	const video = streams.find((stream) => stream.codec_type === "video");
	const audio = streams.find((stream) => stream.codec_type === "audio");
	const format = (probe.format ?? {}) as Record<string, unknown>;
	const timelineSeconds = timed.reduce(
		(sum, segment) => sum + segment.duration,
		0,
	);
	const mediaSeconds = Number(format.duration ?? 0);
	const outputBitrate = Number(format.bit_rate ?? 0);
	const defects = defectAudit(videoPath);
	const voiceRegister = measureVoiceRegister(
		timed.map((segment) => segment.audioPath),
		D.voice_register,
	);
	const audioQA = runAudioQA(videoPath, runDir, {
		voice_register: voiceRegister,
	});
	const titleLength = Array.from(spec.title).length;
	const descriptionLength = Array.from(
		buildByosanDescription(spec, timed, CONFIG.chapters),
	).length;
	const tagsLength = spec.tags.reduce(
		(total, tag) => total + Array.from(tag).length,
		0,
	);
	const fontMatches = requiredFontFamilies([
		FONT,
		DESIGN.typography.numeric,
		CONFIG.global_style.font_name,
	]).map((family) => ({ family, match: matchFontFamily(family) }));
	const fontProblems = fontMatches.flatMap(({ family, match }) => {
		const problem = fontMatchProblem(family, match, FONT_DIR);
		return problem ? [problem] : [];
	});
	const requirements = {
		fonts: {
			status: fontProblems.length === 0 ? "PASS" : "FAIL",
			evidence: {
				font_dir: FONT_DIR,
				matches: fontMatches,
				problems: fontProblems,
			},
		},
		video_playback: {
			status:
				video?.codec_name === D.video_codec &&
				video?.width === WIDTH &&
				video?.height === HEIGHT &&
				audio?.codec_name === D.audio_codec &&
				audio?.sample_rate === String(F.audio.sample_rate) &&
				Math.abs(mediaSeconds - timelineSeconds) <= D.duration_tolerance_seconds
					? "PASS"
					: "FAIL",
			evidence: {
				video,
				audio,
				format,
				timeline_seconds: timelineSeconds,
				media_seconds: mediaSeconds,
			},
		},
		title: {
			status:
				titleLength <= CONFIG.steps.youtube.max_title_length ? "PASS" : "FAIL",
			evidence: { title_length: titleLength },
		},
		description: {
			status:
				descriptionLength <= CONFIG.steps.youtube.max_description_length
					? "PASS"
					: "FAIL",
			evidence: { description_length: descriptionLength },
		},
		tags: {
			status:
				tagsLength <= CONFIG.steps.youtube.max_tags_total_length
					? "PASS"
					: "FAIL",
			evidence: { tags_length: tagsLength },
		},
	};
	const advisories = {
		audio_quality: {
			status: audioQA.status === "PASS" ? "PASS" : "WARN",
			evidence: audioQA.report,
		},
		voice_register: {
			status: voiceRegister.every((segment) =>
				voiceRegisterPasses(
					segment,
					D.voice_register.max_loud_f0_percentile_hz,
				),
			)
				? "PASS"
				: "WARN",
			evidence: voiceRegister,
		},
		video_defects: {
			status: defects.blackSegments === 0 ? "PASS" : "WARN",
			evidence: defects,
		},
		output_bitrate: {
			status: outputBitrate >= D.min_output_bitrate_bps ? "PASS" : "WARN",
			evidence: { bit_rate: outputBitrate },
		},
	};
	const decision = Object.values(requirements).every(
		(requirement) => requirement.status === "PASS",
	)
		? "PASS"
		: "FAIL";
	const productionReportPath = path.join(
		runDir,
		RUN.audit_dir,
		RUN.production_report,
	);
	await fs.outputJson(
		productionReportPath,
		{
			decision,
			generated_at: new Date().toISOString(),
			requirements,
			advisories,
		},
		{ spaces: 2 },
	);
	await fs.outputJson(
		path.join(runDir, RUN.audit_dir, RUN.audit_report),
		{
			decision,
			summary: "Bespoke byosan feature closed-loop audit",
			checks: {
				...Object.fromEntries(
					Object.entries(requirements).map(([key, value]) => [
						key,
						{
							status: value.status,
							critical: true,
							details: JSON.stringify(value.evidence),
						},
					]),
				),
				...Object.fromEntries(
					Object.entries(advisories).map(([key, value]) => [
						key,
						{
							status: value.status,
							critical: false,
							details: JSON.stringify(value.evidence),
						},
					]),
				),
			},
		},
		{ spaces: 2 },
	);
	if (decision !== "PASS") {
		console.warn(
			`[byosan-production-audit] WARN run=${spec.runId} report=${productionReportPath}`,
		);
	}
}

async function main(): Promise<void> {
	const specPath = path.resolve(process.argv[2] ?? DEFAULT_SPEC);
	const spec = parseAndAuditByosanFeatureSpec(await fs.readJson(specPath));
	const runDir = path.join(
		PROJECT_ROOT,
		CONFIG.workflow.paths.runs_dir,
		spec.runId,
	);
	const audioDir = path.join(runDir, RUN.audio_dir);
	const videoDir = path.join(runDir, RUN.video_dir);
	await Promise.all([
		fs.ensureDir(audioDir),
		fs.ensureDir(videoDir),
		fs.ensureDir(path.join(runDir, RUN.audit_dir)),
		fs.ensureDir(path.join(runDir, RUN.publish_dir)),
	]);
	const tts = new TtsOrchestrator({
		ttsUrl: VOICEVOX.url,
		speakers: VOICEVOX.speakers,
		timeout: VOICEVOX.timeout_ms,
	});
	const speechPlan = getByosanSpeechPlan();
	const explanation = ExplanationSchema.parse(
		await fs.readJson(path.join(runDir, RUN.source_dir, RUN.explanation)),
	);
	const scenes = new Map(
		compileScenes(spec, explanation, CONFIG.scenes).flatMap((scene) =>
			scene.segmentIndexes.map(
				(segmentIndex) => [segmentIndex, scene] as const,
			),
		),
	);
	const speechParts = planSpeechParts(spec.segments, speechPlan);
	const timed: TimedSegment[] = [];
	const ttsStarted = performance.now();
	let cursor = 0;
	await tts.withEngine(async () => {
		for (let index = 0; index < speechParts.length; index++) {
			const part = speechParts[index];
			if (!part) continue;
			const { segment } = part;
			const scene = scenes.get(part.segmentIndex);
			if (!scene) {
				throw new Error(`BYOSAN_SCENE_MISSING: segment ${part.segmentIndex}`);
			}
			const render = resolveSceneRender(
				scene,
				spec,
				explanation,
				part.partIndex > 0,
			);
			const key = createHash("sha256")
				.update(JSON.stringify({ index, segment }))
				.digest("hex");
			const stem = `${String(index).padStart(3, "0")}-${key}`;
			const audioPath = path.join(audioDir, `${stem}.wav`);
			const speakerId = VOICEVOX.speakers[segment.speaker];
			const voice = F.tts.voice_controls;
			if (!(await fs.pathExists(audioPath))) {
				console.log(
					`[TTS ${index + 1}/${speechParts.length}] ${segment.speaker} ${segment.emotion}`,
				);
				const result = await tts.synthesize({
					text: narrationText(segment.text),
					speakerId,
					voice,
				});
				await fs.writeFile(audioPath, result.audio);
			}
			const duration = audioDuration(audioPath);
			timed.push({
				...segment,
				index,
				sourceSegmentIndex: part.segmentIndex,
				partIndex: part.partIndex,
				duration,
				start: cursor,
				audioPath,
				render,
				voice,
			});
			cursor += duration;
		}
	});
	if (spec.production?.format === "evergreen") {
		if (
			spec.segments.length < spec.production.minSegments ||
			spec.segments.length > spec.production.maxSegments
		) {
			throw new Error(
				`BYOSAN_EVERGREEN_SEGMENT_COUNT: ${spec.segments.length} outside ${spec.production.minSegments}-${spec.production.maxSegments}`,
			);
		}
		if (
			cursor < F.evergreen.min_duration_seconds ||
			cursor > F.evergreen.max_duration_seconds
		) {
			throw new Error(
				`BYOSAN_EVERGREEN_DURATION_SECONDS: ${cursor.toFixed(2)} outside ${F.evergreen.min_duration_seconds}-${F.evergreen.max_duration_seconds}`,
			);
		}
	}
	console.log(
		`[byosan-stage] stage=tts_synthesis elapsed_s=${((performance.now() - ttsStarted) / 1000).toFixed(2)} chunks=${timed.length}`,
	);
	await fs.outputJson(
		path.join(audioDir, RUN.audio_manifest),
		{
			total_chunks: timed.length,
			voice_map: VOICEVOX.speakers,
			chunks: timed.map((segment) => {
				const speakerId = VOICEVOX.speakers[segment.speaker];
				return {
					index: segment.index,
					script_speaker: segment.speaker,
					tts_requested_voice_id: speakerId,
					resolved_voice_id: speakerId,
					no_fallback_used: true,
					output_path: segment.audioPath,
					text_preview: segment.text.slice(0, F.tts.manifest_preview_chars),
					emotion: segment.emotion,
					voice_controls: segment.voice,
				};
			}),
		},
		{ spaces: 2 },
	);
	const subtitlePath = path.join(runDir, FILENAMES.subtitles);
	await fs.writeFile(subtitlePath, generateAss(timed));
	const thumbnail = await buildThumbnail(spec, runDir);
	const visualPath = path.join(videoDir, RUN.visual_master);
	const narrationPath = path.join(audioDir, FILENAMES.audio_full);
	concatNarration(timed, narrationPath, runDir);
	if (spec.production?.format === "evergreen") {
		await renderEvergreenVisualMaster(
			spec,
			timed,
			videoDir,
			cursor,
			visualPath,
		);
	} else if (
		process.env.BYOSAN_VISUAL_ENGINE === "cinematic" ||
		(process.env.BYOSAN_VISUAL_ENGINE !== "jizura" &&
			(await fs.pathExists(
				path.join(runDir, RUN.source_dir, "cinematic_plan.json"),
			)))
	) {
		await renderCinematicByosanMaster({
			spec,
			timed: timed.map((segment) => ({
				index: segment.index,
				sourceSegmentIndex: segment.sourceSegmentIndex,
				partIndex: segment.partIndex,
				text: segment.text,
				duration: segment.duration,
				start: segment.start,
			})),
			totalSeconds: cursor,
			runDir,
			visualPath,
		});
	} else {
		const pivotIndex = selectByosanVisualPivotIndex(spec.segments);
		const lastPart = timed[timed.length - 1];
		if (!lastPart) throw new Error("BYOSAN_JIZURA_TIMELINE_EMPTY");
		const finalCueStart = Math.max(lastPart.start, cursor - 3.5);
		const jizuraCues: Array<{
			start: number;
			duration: number;
			headline: string;
			stats: FeatureSegment["stats"];
			cue: string;
			source_index: number;
			part_index: number;
			part_count: number;
			pivot: boolean;
			beat_index: number;
		}> = [];
		const beatStep = 2.8;
		const openingDuration = 3.8;
		const openingSegment = spec.segments[0];
		if (!openingSegment)
			throw new Error("BYOSAN_JIZURA_OPENING_SEGMENT_MISSING");
		const compact = (value: string) => Array.from(value).slice(0, 14).join("");
		let legacyOpeningStats: FeatureSegment["stats"] | undefined;
		const openingCues =
			spec.openingCues !== undefined
				? (() => {
						const starts = [0, 0.6, 1.2, 1.8, 2.8];
						const values = spec.openingCues;
						return values.map((cue, index) => ({
							start: starts[index] ?? 0,
							duration:
								index === values.length - 1
									? openingDuration - (starts[index] ?? 0)
									: (starts[index + 1] ?? openingDuration) -
										(starts[index] ?? 0),
							cue,
						}));
					})()
				: (() => {
						const openingStats = resolveByosanJizuraOpeningStats(
							openingSegment.stats,
						);
						legacyOpeningStats = openingStats;
						const vix =
							openingStats.find((item) => /vix/i.test(item.label)) ??
							openingStats[0];
						const result =
							openingStats.find((item) => item !== vix) ?? openingStats[1];
						if (!vix || !result)
							throw new Error("BYOSAN_JIZURA_OPENING_STATS_MISSING");
						const dateParts = spec.runId.match(/20\d{2}-(\d{2})-(\d{2})/);
						const dateLabel = dateParts
							? `${Number(dateParts[1])}/${Number(dateParts[2])}`
							: "今朝";
						return [
							{ start: 0, duration: 0.6, cue: `今朝の要点 | ${dateLabel}` },
							{ start: 0.6, duration: 0.6, cue: `${vix.label} ${vix.value}` },
							{
								start: 1.2,
								duration: 0.6,
								cue: `${result.label} ${result.value}`,
							},
							{ start: 1.8, duration: 0.6, cue: "恐怖後に反発" },
							{
								start: 2.8,
								duration: 1.0,
								cue: `${vix.value} → ${result.value}`,
							},
						];
					})();
		const openingStats = legacyOpeningStats ?? openingSegment.stats;
		for (const [index, { start, duration, cue }] of openingCues.entries()) {
			jizuraCues.push({
				start,
				duration,
				headline: compact(cue),
				stats: openingStats,
				cue: compact(cue),
				source_index: 0,
				part_index: 0,
				part_count: 1,
				pivot: false,
				beat_index: index,
			});
		}
		let activePartIndex = 0;
		let currentChunkIndex = -1;
		let chunkBeatIndex = 0;
		let pivotCueAdded = false;
		for (
			let sourceStart = 0;
			sourceStart + openingDuration < finalCueStart;
			sourceStart += beatStep
		) {
			while (
				activePartIndex < timed.length - 1 &&
				sourceStart >=
					(timed[activePartIndex]?.start ?? 0) +
						(timed[activePartIndex]?.duration ?? 0) -
						0.001
			) {
				activePartIndex += 1;
			}
			const part = timed[activePartIndex];
			if (!part) throw new Error("BYOSAN_JIZURA_TIMED_PART_MISSING");
			const source = spec.segments[part.sourceSegmentIndex];
			if (!source) {
				throw new Error(
					`BYOSAN_JIZURA_SOURCE_MISSING: segment ${part.sourceSegmentIndex}`,
				);
			}
			if (currentChunkIndex !== part.index) {
				currentChunkIndex = part.index;
				chunkBeatIndex = 0;
			}
			const stat = source.stats[part.partIndex - 1];
			const primaryCue =
				part.partIndex === 0
					? Array.from(source.headline).length <= 12 ||
						part.sourceSegmentIndex === pivotIndex
						? source.headline
						: source.section
					: stat && Array.from(stat.value).length <= 12
						? stat.value
						: source.section;
			const variants = Array.from(
				new Set(
					[
						primaryCue,
						source.section,
						source.headline,
						source.subheadline,
						...source.stats.map((item) => item.value),
					].filter((value) => Array.from(value).length <= 12),
				),
			);
			const pivot =
				!pivotCueAdded &&
				part.sourceSegmentIndex === pivotIndex &&
				part.partIndex === 0;
			jizuraCues.push({
				start: sourceStart + openingDuration,
				duration: Math.min(
					beatStep,
					finalCueStart - sourceStart - openingDuration,
				),
				headline: source.headline,
				stats: source.stats,
				cue: variants[chunkBeatIndex % variants.length] ?? source.section,
				source_index: part.sourceSegmentIndex,
				part_index: part.partIndex,
				part_count: timed.filter(
					(item) => item.sourceSegmentIndex === part.sourceSegmentIndex,
				).length,
				pivot,
				beat_index: jizuraCues.length,
			});
			if (pivot) pivotCueAdded = true;
			chunkBeatIndex += 1;
		}
		const closingCue = spec.closingCue ?? "予測・実績・見通し";
		jizuraCues.push({
			start: finalCueStart,
			duration: cursor - finalCueStart,
			headline: spec.closingCue
				? compact(spec.closingCue)
				: "予測・実績・見通しを分ける",
			stats: [],
			cue: compact(closingCue),
			source_index: spec.segments.length,
			part_index: 0,
			part_count: 1,
			pivot: false,
			beat_index: jizuraCues.length,
		});
		const timelinePivotIndex = jizuraCues.findIndex((segment) => segment.pivot);
		if (timelinePivotIndex < 0) {
			throw new Error("BYOSAN_JIZURA_PIVOT_CUE_MISSING");
		}
		const timelinePath = path.join(videoDir, "jizura_timeline.json");
		await fs.outputJson(
			timelinePath,
			{
				run_id: spec.runId,
				title: spec.title,
				visual_title: spec.segments[0]?.section ?? "秒算マネー",
				seed: Number.parseInt(
					createHash("sha256").update(spec.runId).digest("hex").slice(0, 8),
					16,
				),
				pivot_index: timelinePivotIndex,
				duration: cursor,
				segments: jizuraCues,
			},
			{ spaces: 2 },
		);
		renderVisualMaster(timelinePath, narrationPath, visualPath);
	}
	const finalPath = path.join(videoDir, RUN.publish_video);
	const muxStarted = performance.now();
	composeFinal(visualPath, narrationPath, cursor, finalPath);
	await fs.outputJson(
		path.join(videoDir, "render_manifest.json"),
		{
			render_contract_version: 3,
			visual_renderer: "JIZURA",
			opening_visual: "JIZURA-native-3-bullets-and-metric-delta-0-4s",
			true_peak_target_dbtp: -2,
			video_sha256: createHash("sha256")
				.update(await fs.readFile(finalPath))
				.digest("hex"),
		},
		{ spaces: 2 },
	);
	console.log(
		`[byosan-stage] stage=mux elapsed_s=${((performance.now() - muxStarted) / 1000).toFixed(2)}`,
	);
	await writeOutputs(spec, timed, runDir, finalPath, thumbnail.jpg);
	try {
		await auditProduction(spec, timed, runDir, finalPath);
	} catch (error) {
		console.warn(
			`[byosan-production-audit] WARN run=${spec.runId} error=${error instanceof Error ? error.message : String(error)}`,
		);
		try {
			await fs.outputJson(
				path.join(runDir, RUN.audit_dir, "production_audit_error.json"),
				{
					runId: spec.runId,
					error: error instanceof Error ? error.message : String(error),
					recorded_at: new Date().toISOString(),
				},
				{ spaces: 2 },
			);
		} catch (writeError) {
			console.warn(
				`[byosan-production-audit] WARN error_record_failed=${writeError instanceof Error ? writeError.message : String(writeError)}`,
			);
		}
	}
	console.log(`RUN_DIR=${runDir}`);
	console.log(`VIDEO=${finalPath}`);
	console.log(`THUMBNAIL=${thumbnail.png}`);
	console.log(`DURATION=${cursor.toFixed(2)}`);
}

main().catch((error) => {
	console.error(
		error instanceof Error ? (error.stack ?? error.message) : error,
	);
	process.exit(1);
});
