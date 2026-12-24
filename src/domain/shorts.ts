import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import fs from "fs-extra";
import { ROOT } from "../io/core.js";
import { assertEditorialValueText } from "./editorial_value.js";
import { loadMusicConfig } from "./humanity_music.js";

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

function measureAudioMastering(file: string): {
	integrated_loudness_lufs: number;
	true_peak_dbtp: number;
} {
	const result = spawnSync(
		"ffmpeg",
		[
			"-hide_banner",
			"-nostats",
			"-i",
			file,
			"-vn",
			"-af",
			"loudnorm=I=-16:TP=-1:LRA=11:print_format=json",
			"-f",
			"null",
			"-",
		],
		{ cwd: ROOT, encoding: "utf8", maxBuffer: 1024 * 1024 * 16 },
	);
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(
			`ffmpeg true-peak analysis failed: ${(result.stderr ?? "").trim().slice(-1000)}`,
		);
	}
	const jsonBlock = (result.stderr ?? "").match(
		/\{\s*"input_i"[\s\S]*?\}/,
	)?.[0];
	const measurement = jsonBlock
		? (JSON.parse(jsonBlock) as { input_i?: string; input_tp?: string })
		: {};
	const integrated = Number(measurement.input_i);
	const truePeak = Number(measurement.input_tp);
	if (!Number.isFinite(integrated) || !Number.isFinite(truePeak)) {
		throw new Error("ffmpeg did not report integrated LUFS and true peak dBTP");
	}
	return { integrated_loudness_lufs: integrated, true_peak_dbtp: truePeak };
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
	const source = [
		text(feature.opening_hook),
		text(firstSegment.headline),
		text(feature.angle),
		text(firstSegment.text),
		text(script.hook),
		text(firstPerformance.text),
		lyrics?.trim() ?? null,
		title,
	].filter((candidate): candidate is string => candidate !== null);
	for (const candidate of source) {
		const compact = candidate.replace(/\s+/g, " ").trim();
		try {
			return completeShortPhrase(compact, 42);
		} catch (error) {
			if (
				error instanceof Error &&
				error.message === "SHORT_CAPTION_NO_COMPLETE_PHRASE_WITHIN_LIMIT"
			) {
				continue;
			}
			throw error;
		}
	}
	throw new Error("SHORT_CAPTION_NO_COMPLETE_PHRASE_WITHIN_LIMIT");
}

function completeShortPhrase(value: string, maxChars: number): string {
	const text = value.trim();
	if (Array.from(text).length <= maxChars) return text;
	const clause = text.match(
		new RegExp(`^.{1,${maxChars}}?[。！？!?]`, "u"),
	)?.[0];
	if (clause) return clause;
	throw new Error("SHORT_CAPTION_NO_COMPLETE_PHRASE_WITHIN_LIMIT");
}

export function buildShortMetadata(input: {
	title: string;
	hook: string;
	fullVideoId: string;
	tags?: string[];
}) {
	assertEditorialValueText(input.title, "Short title");
	assertEditorialValueText(input.hook, "Short opening hook");
	const fullUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(input.fullVideoId)}`;
	const suffix = " #Shorts";
	const title = `${input.title.slice(0, Math.max(0, 100 - suffix.length))}${suffix}`;
	const publicTags = (input.tags ?? []).filter(
		(tag) =>
			!/^[a-z][a-z0-9]+(?:_[a-z0-9]+)+$/i.test(tag) && !/[\r\n]/.test(tag),
	);
	return {
		title,
		description: `${input.hook}\n\n本編はこちら：${fullUrl}`,
		tags: [...new Set([...publicTags, "Shorts"])].slice(0, 500),
		fullVideoUrl: fullUrl,
	};
}

const CAPTION_MAX_CHARS_PER_LINE = 14;
const SHORT_CAPTION_MAX_CHARS = CAPTION_MAX_CHARS_PER_LINE * 3;
const CAPTION_FONT_SIZE = 57;
const SHORT_SAFE_ZONE = {
	left: 64,
	right: 910,
	top: 220,
	bottom: 1480,
} as const;

type TimedCaption = { start: number; end: number; text: string };

export type ShortStoryWindow = {
	startSeconds: number;
	endSeconds: number;
	selection: "story_arc" | "opening_fallback";
};

export function selectShortStoryWindow(input: {
	cues: readonly TimedCaption[];
	durationSeconds: number;
	maxSeconds?: number;
	openingHook?: string | null;
	clueLyric?: string | null;
	climaxLyric?: string | null;
}): ShortStoryWindow {
	const maxSeconds = Math.min(60, input.maxSeconds ?? 60);
	const opening = input.openingHook?.trim();
	const clue = input.clueLyric?.trim();
	const climax = input.climaxLyric?.trim();
	const normalized = (value: string) =>
		value.normalize("NFKC").replace(/[\s\p{P}\p{S}]/gu, "");
	const findCue = (marker: string | undefined, last = false) => {
		if (!marker) return undefined;
		const target = normalized(marker);
		const matches = input.cues.filter((cue) =>
			normalized(cue.text).includes(target),
		);
		return last ? matches.at(-1) : matches[0];
	};
	const openingCue = findCue(opening);
	const clueCue = findCue(clue);
	const climaxCue = findCue(climax, true);
	if (openingCue && clueCue && climaxCue) {
		const startSeconds = Math.max(0, openingCue.start - 1.5);
		const endSeconds = Math.min(
			input.durationSeconds,
			startSeconds + maxSeconds,
			Math.max(clueCue.end, climaxCue.end + 3),
		);
		if (
			startSeconds <= openingCue.start &&
			clueCue.start >= openingCue.start &&
			climaxCue.start > clueCue.start &&
			climaxCue.end <= endSeconds &&
			endSeconds - startSeconds >= 8
		) {
			return { startSeconds, endSeconds, selection: "story_arc" };
		}
	}
	const openingFallbackStart = openingCue
		? Math.max(0, openingCue.start - 1.5)
		: 0;
	return {
		startSeconds: openingFallbackStart,
		endSeconds: Math.min(
			input.durationSeconds,
			openingFallbackStart + maxSeconds,
		),
		selection: "opening_fallback",
	};
}

export type ShortHookLayout = {
	lines: string[];
	font_size: number;
	safe_zone: typeof SHORT_SAFE_ZONE;
	text_bounds: { x: number; y: number; width: number; height: number };
	additional_bounds: Array<{
		x: number;
		y: number;
		width: number;
		height: number;
	}>;
};

/** Wrap hook text and fail closed unless its measured conservative bounds fit
 * the Shorts mobile-safe region (left/right edges, top chrome, and bottom UI).
 */
export function layoutShortHook(value: string): ShortHookLayout {
	assertEditorialValueText(value, "Short opening hook");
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
	if (characters.length > CAPTION_MAX_CHARS_PER_LINE * 3)
		throw new Error("SHORT_HOOK_LAYOUT_TOO_MANY_LINES: maximum 42 characters");
	const lines: string[] = [];
	for (
		let index = 0;
		index < characters.length;
		index += CAPTION_MAX_CHARS_PER_LINE
	) {
		lines.push(
			characters.slice(index, index + CAPTION_MAX_CHARS_PER_LINE).join(""),
		);
	}
	const textWidth = 812;
	const textHeight = Math.max(1, lines.length) * 70;
	const text_bounds = {
		x: 80,
		y: 800,
		width: textWidth,
		height: textHeight,
	};
	if (
		text_bounds.x < SHORT_SAFE_ZONE.left ||
		text_bounds.x + text_bounds.width > SHORT_SAFE_ZONE.right ||
		text_bounds.y < SHORT_SAFE_ZONE.top ||
		text_bounds.y + text_bounds.height > SHORT_SAFE_ZONE.bottom
	) {
		throw new Error(
			`SHORT_HOOK_LAYOUT_OUT_OF_SAFE_ZONE: ${JSON.stringify(text_bounds)}`,
		);
	}
	return {
		lines,
		font_size: CAPTION_FONT_SIZE,
		safe_zone: SHORT_SAFE_ZONE,
		text_bounds,
		additional_bounds: [{ x: 80, y: 232, width: 812, height: 116 }],
	};
}

function parseAssTime(value: string): number {
	const match = value.match(/^(\d+):(\d{2}):(\d{2})\.(\d{2})$/);
	if (!match) return Number.NaN;
	return (
		Number(match[1]) * 3600 +
		Number(match[2]) * 60 +
		Number(match[3]) +
		Number(match[4]) / 100
	);
}

export function captionsFromTimedText(file: string): TimedCaption[] {
	const source = fs.readFileSync(file, "utf8");
	if (/\.ass$/i.test(file)) {
		return source
			.split(/\r?\n/)
			.filter((line) => line.startsWith("Dialogue:"))
			.map((line) => {
				const fields = line.slice("Dialogue:".length).split(",");
				const start = parseAssTime(fields[1] ?? "");
				const end = parseAssTime(fields[2] ?? "");
				const text = fields
					.slice(9)
					.join(",")
					.replace(/\{[^}]*\}/g, "")
					.replace(/\\N/g, " ")
					.replace(/\\n/g, " ")
					.replace(/\s+/g, " ")
					.trim();
				return { start, end, text };
			})
			.filter(
				(cue) => Number.isFinite(cue.start) && cue.end > cue.start && cue.text,
			);
	}
	const rows = source
		.split(/\r?\n/)
		.flatMap((line) => {
			const match = line.match(/^\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\](.*)$/);
			if (!match) return [];
			const fraction = match[3] ?? "0";
			const seconds =
				Number(match[1]) * 60 + Number(match[2]) + Number(`0.${fraction}`);
			const text = (match[4] ?? "")
				.replace(/<[^>]+>/g, "")
				.replace(/\s+/g, " ")
				.trim();
			return text &&
				!/^[.…⋯]+$/u.test(text) &&
				!/^\[間奏\s*[\d.]+秒\]$/u.test(text)
				? [{ start: seconds, end: seconds + 2.4, text }]
				: [];
		})
		.sort((a, b) => a.start - b.start);
	return rows.map((cue, index) => ({
		...cue,
		end: rows[index + 1]?.start ?? cue.end,
	}));
}

export function restoreTruncatedCaption(
	text: string,
	sources: string[],
): string {
	if (!/(?:…|⋯|\.\.\.)$/u.test(text)) return text;
	const prefix = text.replace(/(?:…|⋯|\.\.\.)+$/u, "").trim();
	const source = sources
		.map((candidate) => ({ candidate, index: candidate.indexOf(prefix) }))
		.find((match) => prefix && match.index >= 0);
	if (!source) throw new Error("SHORT_CAPTION_TRUNCATION_SOURCE_NOT_FOUND");
	return source.candidate.slice(source.index).trim();
}

function timedCaptionSourceTexts(runDir: string): string[] {
	const script = record(path.join(runDir, "script.json"));
	const topPerformances = Array.isArray(script.performances)
		? (script.performances as JsonRecord[])
		: [];
	const chapters = Array.isArray(script.chapters) ? script.chapters : [];
	const chapterPerformances = chapters.flatMap((chapter) =>
		Array.isArray((chapter as JsonRecord).performances)
			? ((chapter as JsonRecord).performances as JsonRecord[])
			: [],
	);
	return [...topPerformances, ...chapterPerformances]
		.map((performance) => text(performance.text))
		.filter((value): value is string => Boolean(value));
}

export function splitJapaneseCaption(text: string): string[] {
	const compact = text.replace(/\s+/g, " ").trim();
	if (!compact) return [];
	const chars = Array.from(compact);
	if (chars.length <= SHORT_CAPTION_MAX_CHARS) return [compact];
	const clauses: string[] = [];
	let clause = "";
	for (const character of compact) {
		clause += character;
		if (/[\u3001\u3002\uFF01\uFF1F!?]/u.test(character)) {
			clauses.push(clause);
			clause = "";
		}
	}
	if (clause) clauses.push(clause);
	const groups: string[] = [];
	let current = "";
	for (const clause of clauses) {
		if (Array.from(clause).length > SHORT_CAPTION_MAX_CHARS)
			throw new Error("SHORT_CAPTION_PHRASE_EXCEEDS_42_CHARACTERS");
		if (
			current &&
			Array.from(current + clause).length > SHORT_CAPTION_MAX_CHARS
		) {
			groups.push(current);
			current = "";
		}
		current += clause;
	}
	if (current) groups.push(current);
	if (groups.join("") !== compact)
		throw new Error("SHORT_CAPTION_PHRASE_SPLIT_LOST_SOURCE_TEXT");
	return groups;
}

export function shortCaptionOffset(
	domain: string,
	hasByosanPanel: boolean,
	openingEnd: number,
): number {
	if (hasByosanPanel) return 3.1;
	if (domain === "humanity_observatory") return 0;
	return openingEnd;
}

/* Word-safe break score for placing a line or phrase break before chars[k].
 * 3 after punctuation, 2 at a kana-to-kanji/katakana/digit boundary, 1 at a
 * boundary between word classes, 0 inside a word (kanji pairs, digit runs,
 * digit-to-kanji such as 2028|年, kana pairs). */
export function breakScore(chars: string[], k: number): number {
	const prev = chars[k - 1] ?? "";
	const next = chars[k] ?? "";
	const kind = (value: string): string => {
		if (/[、。！？!?]/u.test(value)) return "P";
		if (/\p{Script=Han}/u.test(value)) return "K";
		if (/\p{Script=Hiragana}/u.test(value)) return "H";
		if (/\p{Script=Katakana}/u.test(value)) return "T";
		return "D";
	};
	const a = kind(prev);
	const b = kind(next);
	if (a === "P") return 3;
	if (a === "H" && b !== "H" && b !== "P") return 2;
	if (a === "K" && b === "H") return 1;
	if (a === "T" && b === "H") return 1;
	if (a === "D" && (b === "H" || b === "T")) return 1;
	if (a === "K" && b === "D") return 1;
	return 0;
}

/* Cuts one clause into phrases of at most 14 characters (one caption line in
 * the JIZURA renderer, which otherwise wraps by count and can split a word),
 * preferring word-safe breaks. */
export function standalonePhrases(text: string, maxChars = 14): string[] {
	const chars = Array.from(text.replace(/\s+/g, "").trim());
	const phrases: string[] = [];
	while (chars.length > maxChars) {
		let cut = -1;
		for (const minimum of [3, 2, 1]) {
			for (let k = maxChars; k >= 4 && cut < 0; k--) {
				if (breakScore(chars, k) >= minimum && (minimum < 2 || k >= 4)) cut = k;
			}
			if (cut >= 0) break;
		}
		if (cut < 0) cut = maxChars;
		phrases.push(chars.slice(0, cut).join(""));
		chars.splice(0, cut);
	}
	if (chars.length) {
		const tail = chars.join("");
		const last = phrases.at(-1);
		if (last && tail.length < 4 && Array.from(last + tail).length <= maxChars)
			phrases[phrases.length - 1] = last + tail;
		else phrases.push(tail);
	}
	return phrases;
}

/* Standalone captions: join the subtitle fragments into clauses first (so a
 * phrase never starts mid-word from a cue boundary), then cut each clause into
 * word-safe phrases and share its time window in proportion to characters. */
function standalonePhraseCaptions(
	units: Array<{ start: number; end: number; text: string }>,
): TimedCaption[] {
	const groups: Array<{ start: number; end: number; text: string }> = [];
	let group: { start: number; end: number; text: string } | null = null;
	for (const unit of units) {
		if (!group) group = { ...unit };
		else {
			group.end = unit.end;
			group.text += unit.text;
		}
		if (/[、。！？!?]$/u.test(unit.text)) {
			groups.push(group);
			group = null;
		}
	}
	if (group) groups.push(group);
	const result: TimedCaption[] = [];
	for (const item of groups) {
		const phrases = standalonePhrases(item.text);
		const total = phrases.reduce(
			(sum, value) => sum + Array.from(value).length,
			0,
		);
		let consumed = 0;
		for (const phrase of phrases) {
			const start = item.start + ((item.end - item.start) * consumed) / total;
			consumed += Array.from(phrase).length;
			const end = item.start + ((item.end - item.start) * consumed) / total;
			result.push({ start, end, text: phrase });
		}
	}
	return result;
}

function timedCaptions(
	runDir: string,
	duration: number,
	standalone = false,
): TimedCaption[] {
	const source = [
		"subtitles.ass",
		"video.lrc",
		"captions.lrc",
		"song.lrc",
		"lyrics.lrc",
	]
		.map((name) => path.join(runDir, name))
		.find((file) => fs.existsSync(file));
	if (!source) throw new Error(`No timed captions are available for ${runDir}`);
	const sourceTexts = timedCaptionSourceTexts(runDir);
	const result: TimedCaption[] = [];
	const units: Array<{ start: number; end: number; text: string }> = [];
	for (const cue of captionsFromTimedText(source)) {
		if (cue.start >= duration) continue;
		const end = Math.min(duration, cue.end);
		if (end <= cue.start) continue;
		const restored = restoreTruncatedCaption(cue.text, sourceTexts)
			.replace(/\[[A-Za-z0-9\s,.'’_-]{1,80}\]\s*/gu, "")
			.replace(/(?:\.\.\.|…|⋯)+$/u, "。")
			.trim();
		if (!restored || restored === "。") continue;
		if (standalone) {
			units.push({ start: cue.start, end, text: restored });
			continue;
		}
		const chunks = splitJapaneseCaption(restored);
		const sourceInterval = (end - cue.start) / chunks.length;
		const interval = sourceInterval;
		chunks.forEach((text, index) => {
			const start = cue.start + sourceInterval * index;
			result.push({
				start,
				end: Math.min(end, start + interval),
				text,
			});
		});
	}
	if (standalone) {
		const phrases = standalonePhraseCaptions(units);
		if (phrases.length < 4)
			throw new Error(
				`Standalone Short needs timed phrase captions; found only ${phrases.length} cues in ${source}`,
			);
		return phrases;
	}
	const visible = result.filter((cue) => cue.end - cue.start >= 0.45);
	if (visible.length < 4)
		throw new Error(
			`Short needs timed phrase captions; found only ${visible.length} cues in ${source}`,
		);
	return visible;
}

function wrapCaption(text: string): string {
	const chars = Array.from(text);
	const lines: string[] = [];
	const lineCount = Math.max(
		1,
		Math.ceil(chars.length / CAPTION_MAX_CHARS_PER_LINE),
	);
	const charsPerLine = Math.ceil(chars.length / lineCount);
	for (let index = 0; index < chars.length; index += charsPerLine)
		lines.push(chars.slice(index, index + charsPerLine).join(""));
	return lines.join("\n");
}

export function shortBannerTopic(title: string, fallback: string): string {
	const titleTopic = title.split(/[|｜]/, 1)[0]?.trim() || fallback;
	const source =
		Array.from(titleTopic).length <= 40 ? titleTopic : fallback.trim();
	const chars = Array.from(source);
	if (chars.length <= 18) return source;
	if (chars.length > 40)
		throw new Error("SHORT_BANNER_TOPIC_EXCEEDS_40_CHARACTERS");
	const middle = Math.ceil(chars.length / 2);
	return `${chars.slice(0, middle).join("")}\n${chars.slice(middle).join("")}`;
}

/* Standalone banner: two lines split at the word-safe break nearest the middle,
 * so the title never breaks inside a number or a word. */
export function standaloneBannerTopic(title: string): string {
	const chars = Array.from(title.split(/[|｜]/, 1)[0]?.trim() ?? "");
	if (!chars.length) throw new Error("SHORT_BANNER_TOPIC_EMPTY");
	if (chars.length <= 18) return chars.join("");
	if (chars.length > 40)
		throw new Error("SHORT_BANNER_TOPIC_EXCEEDS_40_CHARACTERS");
	const middle = chars.length / 2;
	let best = -1;
	for (const minimum of [3, 2]) {
		for (let k = 6; k <= chars.length - 6; k++) {
			if (breakScore(chars, k) < minimum) continue;
			if (best < 0 || Math.abs(k - middle) < Math.abs(best - middle)) best = k;
		}
		if (best >= 0) break;
	}
	if (best < 0) best = Math.ceil(chars.length / 2);
	return `${chars.slice(0, best).join("")}\n${chars.slice(best).join("")}`;
}

function lrcTimestamp(seconds: number): string {
	const centiseconds = Math.round(Math.max(0, seconds) * 100);
	const minutes = Math.floor(centiseconds / 6000);
	const remainder = centiseconds % 6000;
	return `[${String(minutes).padStart(2, "0")}:${String(Math.floor(remainder / 100)).padStart(2, "0")}.${String(remainder % 100).padStart(2, "0")}]`;
}

export function buildShortCaptionTimeline(
	captions: TimedCaption[],
	duration: number,
): string {
	return captions
		.map((cue) => {
			const text = cue.text.trim();
			if (!text || /[■█]$|(?:\.\.\.|…|⋯)$/u.test(text))
				throw new Error("SHORT_CAPTION_INCOMPLETE_OR_CURSOR_CUE");
			if (Array.from(text).length > SHORT_CAPTION_MAX_CHARS)
				throw new Error("SHORT_CAPTION_CUE_EXCEEDS_THREE_LINES");
			if (!Number.isFinite(cue.start) || cue.start < 0 || cue.start >= duration)
				throw new Error("SHORT_CAPTION_TIMELINE_INVALID_START");
			return `${lrcTimestamp(cue.start)}${text}`;
		})
		.join("\n");
}

function byosanOpeningPanel(runDir: string): {
	bullets: string[];
	leftLabel: string;
	leftValue: string;
	rightLabel: string;
	rightValue: string;
} | null {
	const timeline = record(
		path.join(runDir, "media/video/jizura_timeline.json"),
	);
	const segments = Array.isArray(timeline.segments) ? timeline.segments : [];
	const first = (segments[0] as JsonRecord | undefined) ?? {};
	const stats = Array.isArray(first.stats) ? (first.stats as JsonRecord[]) : [];
	const left = stats.find((item) => /vix/i.test(String(item.label ?? "")));
	const right = stats.find((item) => item !== left);
	const leftValue = text(left?.value);
	const rightValue = text(right?.value);
	const leftLabel = text(left?.label);
	const rightLabel = text(right?.label);
	if (!leftValue || !rightValue || !leftLabel || !rightLabel) return null;
	const state = record(path.join(runDir, "state.json"));
	const script = (state.script as JsonRecord | undefined) ?? {};
	const sourceLines = Array.isArray(script.lines)
		? (script.lines as JsonRecord[])
		: [];
	const ratioLine = sourceLines
		.map((line) => text(line.text) ?? "")
		.find(
			(line) =>
				/\d+回/.test(line) && /\d+回/.test(line.slice(line.indexOf("回") + 1)),
		);
	const ratioMatch = ratioLine?.match(/(\d+)回.*?(\d+)回/);
	const thirdBullet = ratioMatch
		? `${ratioMatch[1]}回中${ratioMatch[2]}回上昇`
		: "恐怖の後に反発";
	return {
		bullets: [
			`${leftLabel} ${leftValue}`,
			`${rightLabel} ${rightValue}`,
			thirdBullet,
		],
		leftLabel,
		leftValue,
		rightLabel: rightLabel,
		rightValue,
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

/** Standalone mode: the Short is cut from its own run's media, and the caller
 * has already verified the full episode it links to. */
export type StandaloneShortSource = {
	sourceVideo: string;
	title: string;
	hook: string;
};

export async function generateVerticalShort(input: {
	runId: string;
	runDir: string;
	mainVideoId: string;
	outputDir?: string;
	standalone?: StandaloneShortSource;
}): Promise<{
	videoPath: string;
	metadata: ReturnType<typeof buildShortMetadata>;
	artifactSha256: string;
	durationSeconds: number;
}> {
	const standalone = input.standalone;
	let sourceVideo: string;
	let title: string;
	let hook: string;
	let tags: string[] = [];
	if (standalone) {
		if (!fs.existsSync(standalone.sourceVideo))
			throw new Error(
				`Standalone Short source video does not exist: ${standalone.sourceVideo}`,
			);
		sourceVideo = standalone.sourceVideo;
		title = standalone.title;
		hook = standalone.hook;
	} else {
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
		sourceVideo = path.isAbsolute(candidate)
			? candidate
			: path.join(input.runDir, candidate);
		if (!fs.existsSync(sourceVideo))
			throw new Error(`Full episode video does not exist: ${sourceVideo}`);
		const metadata = (runState.metadata as JsonRecord | undefined) ?? {};
		const episodeTitle = text(metadata.title);
		if (!episodeTitle)
			throw new Error(`Full episode title is missing for ${input.runId}`);
		title = episodeTitle;
		hook = shortCaptionHook(input.runDir, title);
		tags = Array.isArray(metadata.tags)
			? metadata.tags.filter((tag): tag is string => typeof tag === "string")
			: [];
	}
	const hookLayout = layoutShortHook(hook);
	const topic = hook;
	const shortMetadata = buildShortMetadata({
		title,
		hook,
		fullVideoId: input.mainVideoId,
		tags,
	});
	const outputDir = input.outputDir ?? path.join(input.runDir, "shorts/native");
	fs.ensureDirSync(outputDir);
	const output = path.join(outputDir, "short.mp4");
	const partial = path.join(outputDir, "short.partial.mp4");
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
	const domain = input.runId.split("/")[0];
	if (
		!domain ||
		!["byosan_money", "humanity_observatory", "yawa_archive"].includes(domain)
	) {
		throw new Error(`Unsupported Shorts domain: ${input.runId}`);
	}
	const allCues = timedCaptions(
		input.runDir,
		sourceDuration,
		Boolean(standalone),
	);
	const song = record(path.join(input.runDir, "song.json"));
	const generationId = text(song.id);
	const visualPlan = generationId
		? record(
				path.join(
					ROOT,
					loadMusicConfig(ROOT).output_dir,
					generationId,
					"jizura.json",
				),
			)
		: {};
	const visualArc = (visualPlan.visual_arc as JsonRecord | undefined) ?? {};
	const storyWindow =
		domain === "humanity_observatory"
			? selectShortStoryWindow({
					cues: allCues,
					durationSeconds: sourceDuration,
					openingHook: text(visualArc.opening_hook),
					clueLyric: text(visualArc.clue_lyric),
					climaxLyric: text(visualArc.climax_lyric),
				})
			: {
					startSeconds: 0,
					endSeconds: Math.min(60, sourceDuration),
					selection: "opening_fallback" as const,
				};
	const durationSeconds = storyWindow.endSeconds - storyWindow.startSeconds;
	const cues = allCues
		.filter(
			(cue) =>
				cue.start < storyWindow.endSeconds &&
				cue.end > storyWindow.startSeconds,
		)
		.map((cue) => ({
			...cue,
			start: Math.max(0, cue.start - storyWindow.startSeconds),
			end: Math.min(durationSeconds, cue.end - storyWindow.startSeconds),
		}));
	fs.writeJsonSync(path.join(outputDir, "captions.json"), cues, { spaces: 2 });
	const byosanPanel =
		domain === "byosan_money" && !standalone
			? byosanOpeningPanel(input.runDir)
			: null;
	const shortDate =
		input.runId
			.match(/20\d{2}-(\d{2})-(\d{2})/)
			?.slice(1)
			.join("/") ?? "今朝";
	const visualTopic = byosanPanel
		? `今朝の要点 | ${shortDate}`
		: standalone
			? standaloneBannerTopic(title)
			: shortBannerTopic(title, topic);
	const artist = byosanPanel
		? `${byosanPanel.leftValue} → ${byosanPanel.rightValue}`
		: domain === "humanity_observatory"
			? "雨晴はう"
			: domain === "byosan_money"
				? "秒算マネー"
				: "夜話アーカイブ";
	// A standalone Short has no intro cards: its captions follow the audio from
	// 0 s, so the caption timeline must not be shifted.
	const openingCues = standalone ? [] : splitJapaneseCaption(hook);
	const openingEnd = 0.1 + openingCues.length * 1.2;
	const intro: TimedCaption[] =
		domain === "humanity_observatory" || standalone
			? []
			: byosanPanel
				? [
						{
							start: 0.1,
							end: 0.82,
							text: `${byosanPanel.leftLabel} ${byosanPanel.leftValue}`,
						},
						{
							start: 0.82,
							end: 1.48,
							text: `${byosanPanel.rightLabel} ${byosanPanel.rightValue}`,
						},
						{
							start: 1.48,
							end: 2.14,
							text: byosanPanel.bullets[2] ?? "恐怖後の反発",
						},
						{
							start: 2.14,
							end: 3.1,
							text: `${byosanPanel.leftValue} → ${byosanPanel.rightValue}`,
						},
					]
				: openingCues.map((text, index) => ({
						start: 0.1 + index * 1.2,
						end: 0.1 + (index + 1) * 1.2,
						text,
					}));
	const captionOffset = standalone
		? 0
		: shortCaptionOffset(domain, Boolean(byosanPanel), openingEnd);
	const captionRows = [
		...intro,
		...cues.map((cue) => ({
			start: cue.start + captionOffset,
			end: Math.min(durationSeconds, cue.end + captionOffset),
			text: cue.text,
		})),
	].filter((cue) => cue.start < durationSeconds - 0.35);
	const lrcPath = path.join(outputDir, "short.lrc");
	fs.writeFileSync(
		lrcPath,
		`${buildShortCaptionTimeline(captionRows, durationSeconds)}\n`,
	);
	const captionBounds = { x: 80, y: 800, width: 812, height: 220 };
	let templateAudit: JsonRecord = {};
	let truePeakDbtp = Number.NaN;
	let integratedLoudnessLufs = Number.NaN;
	try {
		const jizuraVideo = path.join(outputDir, "short.jizura.mp4");
		const seed = Number.parseInt(
			createHash("sha256").update(input.runId).digest("hex").slice(0, 8),
			16,
		);
		run("uv", [
			"run",
			"--offline",
			"--group",
			"pv",
			"python",
			"scripts/shorts_jizura.py",
			sourceVideo,
			lrcPath,
			jizuraVideo,
			domain,
			visualTopic,
			artist,
			String(seed),
			String(storyWindow.startSeconds),
			String(durationSeconds),
			// Standalone only: keep JIZURA's native scene so the frame keeps moving.
			...(standalone ? ["native"] : []),
		]);
		const jizuraAudit = record(jizuraVideo.replace(/\.mp4$/i, ".jizura.json"));
		templateAudit =
			(jizuraAudit.template_verification as JsonRecord | undefined) ?? {};
		const safeZone = (jizuraAudit.safe_zone as JsonRecord | undefined) ?? {};
		const verifiedBounds = [
			templateAudit.text_bounds,
			templateAudit.banner_bounds,
		].filter((value): value is JsonRecord =>
			Boolean(value && typeof value === "object"),
		);
		const expectedBoundsCount = domain === "humanity_observatory" ? 1 : 2;
		if (
			jizuraAudit.tool !== "jizura" ||
			Number(templateAudit.caption_count) < 1 ||
			safeZone.left !== SHORT_SAFE_ZONE.left ||
			safeZone.right !== SHORT_SAFE_ZONE.right ||
			safeZone.top !== SHORT_SAFE_ZONE.top ||
			safeZone.bottom !== SHORT_SAFE_ZONE.bottom ||
			verifiedBounds.length !== expectedBoundsCount ||
			verifiedBounds.some(
				(rect) =>
					Number(rect.x) < SHORT_SAFE_ZONE.left ||
					Number(rect.y) < SHORT_SAFE_ZONE.top ||
					Number(rect.x) + Number(rect.width) > SHORT_SAFE_ZONE.right ||
					Number(rect.y) + Number(rect.height) > SHORT_SAFE_ZONE.bottom,
			)
		) {
			throw new Error(
				"JIZURA native Short render failed its measured safe-zone/timing contract",
			);
		}
		run("ffmpeg", [
			"-y",
			"-loglevel",
			"error",
			"-i",
			jizuraVideo,
			"-ss",
			String(storyWindow.startSeconds),
			"-i",
			sourceVideo,
			"-t",
			String(durationSeconds),
			"-map",
			"0:v:0",
			"-map",
			"1:a:0",
			"-c:v",
			"copy",
			"-c:a",
			"aac",
			"-b:a",
			"192k",
			"-af",
			"loudnorm=I=-14:TP=-2:LRA=11",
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
		const audioMastering = measureAudioMastering(partial);
		truePeakDbtp = audioMastering.true_peak_dbtp;
		integratedLoudnessLufs = audioMastering.integrated_loudness_lufs;
		if (truePeakDbtp > -1.0) {
			throw new Error(
				`Short audio true peak exceeds -1.0 dBTP ceiling: ${truePeakDbtp} dBTP`,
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
			mode: standalone ? "standalone" : "attached",
			run_id: input.runId,
			main_video_id: input.mainVideoId,
			source_video: path.relative(ROOT, sourceVideo),
			short_video: path.relative(ROOT, output),
			artifact_sha256: artifactSha256,
			duration_seconds: durationSeconds,
			width: 1080,
			height: 1920,
			caption_hook: hook,
			source_window: storyWindow,
			audio_true_peak_dbtp: truePeakDbtp,
			audio_integrated_loudness_lufs: integratedLoudnessLufs,
			caption_layout: {
				...hookLayout,
				lines: captionRows.flatMap((cue) => wrapCaption(cue.text).split("\n")),
				text_bounds: captionBounds,
				additional_bounds:
					domain === "humanity_observatory"
						? []
						: [{ x: 80, y: 232, width: 812, height: 116 }],
			},
			layout_contract: {
				visual_mode: "jizura_native_1080x1920_full_canvas",
				active_background: "jizura_animated_scene",
				visual_renderer: "JIZURA",
				timed_caption_source: path.basename(
					[
						"subtitles.ass",
						"video.lrc",
						"captions.lrc",
						"song.lrc",
						"lyrics.lrc",
					]
						.map((name) => path.join(input.runDir, name))
						.find((file) => fs.existsSync(file)) ?? "",
				),
				safe_zone: SHORT_SAFE_ZONE,
				text_layout_verified: true,
				caption_count: Number(templateAudit.caption_count),
				max_phrase_seconds: Number(templateAudit.max_phrase_seconds),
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
