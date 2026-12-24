import path from "node:path";
import fs from "fs-extra";
import * as yaml from "js-yaml";
import { z } from "zod";
import type { AuditCheck } from "./types.js";

export const HumanityUseCaseIdSchema = z.enum([
	"q1_action_boost",
	"q2_focus_boost",
	"q3_daily_flow",
	"q4_night_reset",
]);
export type HumanityUseCaseId = z.infer<typeof HumanityUseCaseIdSchema>;

export function parseHumanityUseCases(value: unknown): HumanityUseCaseId[] {
	const parsed = z
		.object({
			use_case: HumanityUseCaseIdSchema,
			secondary_use_cases: z.array(HumanityUseCaseIdSchema).max(1).optional(),
		})
		.safeParse(value);
	if (!parsed.success) return [];
	return [
		...new Set([
			parsed.data.use_case,
			...(parsed.data.secondary_use_cases ?? []),
		]),
	];
}

export const HumanityJizuraPlanSchema = z.object({
	visual_direction: z.string().min(1).optional(),
	theme_id: z.enum(["lyricpv", "kinetic", "wa", "horror", "pop", "ballad"]),
	style_id: z.enum([
		"noir",
		"crimson",
		"caution",
		"magenta",
		"paper",
		"hud",
		"mint",
		"specimen",
		"transit",
		"blueprint",
		"rouge",
		"mono",
	]),
	mood_id: z.enum([
		"glitch",
		"calm",
		"pop",
		"graphic",
		"editorial",
		"emotional",
		"horror",
		"chaos",
	]),
	unify: z.boolean(),
	typeset: z.boolean(),
	palette: z.object({
		accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
		ghost_a: z.string().regex(/^#[0-9a-fA-F]{6}$/),
		ghost_b: z.string().regex(/^#[0-9a-fA-F]{6}$/),
	}),
	visual_arc: z.object({
		opening_hook: z.string().min(1),
		motif: z.string().min(1),
		motif_layout_id: z.enum([
			"xcBrowser",
			"xcPlayer",
			"xcLoading",
			"xcMapPin",
			"xcSignpost",
			"xcVending",
			"xcFolder",
			"xcScoreboard",
			"xcWeather",
			"xcBattery",
			"xcPopups",
			"xcIncoming",
			"xcGauge",
			"xcSheet",
			"xcChipCard",
			"xcPaperCup",
			"xcTshirt",
			"xcHandheld",
			"xcBlackboard",
			"xcTruck",
			"xcPlate",
			"xcDropdown",
			"xcSelect",
			"xcRadio",
			"xcFloppy",
			"xcMegaphone",
			"xcBunting",
			"xcDrawers",
			"xcPoll",
			"xcAwning",
		]),
		clue_lyric: z.string().min(1),
		climax_lyric: z.string().min(1),
		transformation: z.string().min(1),
	}),
	climax_palette: z.object({
		bg: z.string().regex(/^#[0-9a-fA-F]{6}$/),
		accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
	}),
	rationale: z.string().min(1),
});
export type HumanityJizuraPlan = z.infer<typeof HumanityJizuraPlanSchema>;

export function alignJizuraMarkersToLyrics(
	plan: HumanityJizuraPlan,
	lyrics: string,
): {
	plan: HumanityJizuraPlan;
	adjustments: Array<{ field: string; from: string; to: string }>;
} {
	const normalize = (value: string) =>
		value.normalize("NFKC").replace(/[\s\p{P}\p{S}]/gu, "");
	const normalizedLyrics = normalize(lyrics);
	const adjustments: Array<{ field: string; from: string; to: string }> = [];
	const alignQuotedMarker = (
		field: "clue_lyric" | "climax_lyric",
		marker: string,
	): string => {
		const normalizedMarker = normalize(marker);
		if (normalizedMarker && normalizedLyrics.includes(normalizedMarker))
			return marker;
		const quoted = marker.match(/[「『]([^」』]+)[」』]/u)?.[1]?.trim();
		if (quoted && normalizedLyrics.includes(normalize(quoted))) return quoted;
		throw new Error(`JIZURA ${field} marker is absent from lyrics: ${marker}`);
	};
	let openingHook = plan.visual_arc.opening_hook;
	const normalizedOpening = normalize(openingHook);
	if (!normalizedOpening || !normalizedLyrics.includes(normalizedOpening)) {
		const quoted = openingHook.match(/[「『]([^」』]+)[」』]/u)?.[1]?.trim();
		if (quoted && normalizedLyrics.includes(normalize(quoted))) {
			openingHook = quoted;
		} else {
			const firstLyric = lyrics
				.split(/\r?\n/u)
				.map((line) => line.trim())
				.find(Boolean);
			if (!firstLyric)
				throw new Error("JIZURA alignment requires non-empty lyrics");
			openingHook = firstLyric;
		}
	}
	if (openingHook !== plan.visual_arc.opening_hook) {
		adjustments.push({
			field: "opening_hook",
			from: plan.visual_arc.opening_hook,
			to: openingHook,
		});
	}
	const clueLyric = alignQuotedMarker("clue_lyric", plan.visual_arc.clue_lyric);
	if (clueLyric !== plan.visual_arc.clue_lyric) {
		adjustments.push({
			field: "clue_lyric",
			from: plan.visual_arc.clue_lyric,
			to: clueLyric,
		});
	}
	const climaxLyric = alignQuotedMarker(
		"climax_lyric",
		plan.visual_arc.climax_lyric,
	);
	if (climaxLyric !== plan.visual_arc.climax_lyric) {
		adjustments.push({
			field: "climax_lyric",
			from: plan.visual_arc.climax_lyric,
			to: climaxLyric,
		});
	}
	return {
		plan: {
			...plan,
			visual_arc: {
				...plan.visual_arc,
				opening_hook: openingHook,
				clue_lyric: clueLyric,
				climax_lyric: climaxLyric,
			},
		},
		adjustments,
	};
}

export function plantJizuraClueInOpeningLyrics(
	plan: HumanityJizuraPlan,
	lyrics: string,
): { lyrics: string; inserted: boolean; line?: string } {
	const normalize = (value: string) =>
		value.normalize("NFKC").replace(/[\s\p{P}\p{S}]/gu, "");
	const lines = lyrics.split(/\r?\n/u);
	const opening = normalize(plan.visual_arc.opening_hook);
	const clue = normalize(plan.visual_arc.clue_lyric);
	const openingIndex = lines.findIndex(
		(line) => opening && normalize(line).includes(opening),
	);
	const clueIndex = lines.findIndex(
		(line) => clue && normalize(line).includes(clue),
	);
	const sungLineIndexes = lines.flatMap((line, index) =>
		line.trim() ? [index] : [],
	);
	const openingPosition = sungLineIndexes.indexOf(openingIndex);
	const cluePosition = sungLineIndexes.indexOf(clueIndex);
	if (openingPosition !== 0 || cluePosition < 0 || cluePosition <= 1) {
		return { lyrics, inserted: false };
	}
	const clueLine = lines[clueIndex]?.trim();
	if (!clueLine) return { lyrics, inserted: false };
	lines.splice(openingIndex + 1, 0, clueLine);
	return { lyrics: lines.join("\n"), inserted: true, line: clueLine };
}

export const HumanityJizuraPlanRecordSchema = HumanityJizuraPlanSchema.extend({
	version: z.literal(1),
	generation_id: z.string().min(1),
	title: z.string().min(1),
	seed: z.number().int().nonnegative(),
});
export type HumanityJizuraPlanRecord = z.infer<
	typeof HumanityJizuraPlanRecordSchema
>;

export const ConfigSchema = z.object({
	yue: z.object({
		dir: z.string(),
		hf_home: z.string(),
		python: z.string(),
		script: z.string(),
		device: z.enum(["cpu", "cuda"]),
		memory_budget_gib: z.number().positive(),
		license_file: z.string(),
		license_clause: z.string(),
		min_free_vram_mib: z.number(),
		min_free_ram_mib: z.number(),
		snapshot_dir: z.string(),
	}),
	spatial: z.object({
		repository: z.string(),
		repo_commit: z.string(),
		model_id: z.string(),
		model_revision: z.string(),
		checkpoint_dir: z.string(),
		device: z.enum(["cpu", "cuda"]),
		output_sample_rate: z.number().int().positive(),
	}),
	output_dir: z.string(),
	playlist: z.object({
		file: z.string(),
		audio_file: z.string(),
		bitrate: z.string(),
	}),
	rating: z.object({ min: z.number(), max: z.number() }),
	run: z.object({ bucket: z.string(), name_prefix: z.string() }),
	pv: z
		.object({
			chrome: z.string().optional(),
			jizura_html: z.string().optional(),
			jizura_version: z.string().optional(),
			theme_ids: z.array(z.string().min(1)).min(1).optional(),
			style_ids: z.array(z.string().min(1)).min(1).optional(),
			mood_ids: z.array(z.string().min(1)).min(1).optional(),
			motif_layout_ids: z.array(z.string().min(1)).min(1).optional(),
			arc_opening_window_seconds: z.number().positive().optional(),
			whisper_model: z.string().optional(),
			export_timeout_ms: z.number().optional(),
			crf: z.number().optional(),
			audio_bitrate: z.string().optional(),
			file: z.string(),
			record: z.string(),
		})
		.passthrough(),
	thumbnail: z.object({
		file: z.string(),
		width: z.number(),
		height: z.number(),
		quality: z.number(),
		at_seconds: z.number(),
		image_tool: z
			.object({
				command: z.string().min(1),
				size: z.string().min(1),
			})
			.optional(),
	}),
	audit: z.object({
		duration_tolerance_seconds: z.number(),
	}),
	metadata: z.object({
		title_suffix: z.string(),
		tags: z.array(z.string()),
		description: z.string(),
		credit: z.string(),
		ai_disclosure: z.string(),
	}),
	rights_declaration: z.string(),
	generation: z.object({
		tempo_bpm: z.object({ min: z.number(), max: z.number() }),
		groove: z.string().min(1),
	}),
	story_contract: z.object({
		observation_scope: z.array(z.string().min(1)).min(1),
		required_spine: z.array(z.string().min(1)).min(1),
		ending_range: z.array(z.string().min(1)).min(1),
		repetition_to_avoid: z.array(z.string().min(1)).min(1),
	}),
	youtube_playlist: z.object({
		title: z.string(),
		description: z.string(),
		privacy: z.enum(["public", "unlisted", "private"]),
		ready_attempts: z.number(),
		ready_interval_ms: z.number(),
	}),
	use_case_playlists: z.record(
		HumanityUseCaseIdSchema,
		z.object({
			title: z.string(),
			description: z.string(),
			sound_hint: z.string(),
		}),
	),
});
export type MusicConfig = z.infer<typeof ConfigSchema>;

export const LedgerRowSchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("generation"),
		id: z.string(),
		at: z.string(),
		cell: z.record(z.string(), z.string()),
		title: z.string(),
		seed: z.number(),
		audio: z.string(),
		audio_sha256: z.string(),
		seconds: z.number(),
		truncated: z.boolean(),
	}),
	z.object({
		kind: z.literal("rating"),
		id: z.string(),
		at: z.string(),
		score: z.number(),
		note: z.string(),
	}),
	z.object({
		kind: z.literal("playlist"),
		at: z.string(),
		playlist_id: z.string(),
		playlist_url: z.string(),
	}),
	z.object({
		kind: z.literal("publication"),
		id: z.string(),
		at: z.string(),
		video_id: z.string(),
		video_url: z.string(),
		playlist_url: z.string(),
	}),
]);
export type LedgerRow = z.infer<typeof LedgerRowSchema>;
export type GenerationRow = Extract<LedgerRow, { kind: "generation" }>;

export const YOUTUBE_WATCH_URL = "https://www.youtube.com/watch?v=";
export const YOUTUBE_PLAYLIST_URL = "https://www.youtube.com/playlist?list=";

export function loadMusicConfig(root: string): MusicConfig {
	return ConfigSchema.parse(
		yaml.load(
			fs.readFileSync(path.join(root, "config/music/humanity.yaml"), "utf-8"),
		),
	);
}

export function parseLedger(text: string): LedgerRow[] {
	return text
		.split("\n")
		.filter(Boolean)
		.map((line) => LedgerRowSchema.parse(JSON.parse(line)));
}

export function scoresOf(rows: LedgerRow[]): Map<string, number> {
	return new Map(
		rows.flatMap((row) => (row.kind === "rating" ? [[row.id, row.score]] : [])),
	);
}

export function generations(rows: LedgerRow[]): GenerationRow[] {
	return rows.flatMap((row) => (row.kind === "generation" ? [row] : []));
}

export function publishedSeconds(rows: LedgerRow[]): number {
	const published = new Set(
		rows.flatMap((row) => (row.kind === "publication" ? [row.id] : [])),
	);
	return generations(rows)
		.filter((row) => published.has(row.id))
		.reduce((sum, row) => sum + row.seconds, 0);
}

export function rankedSongs(rows: LedgerRow[]): GenerationRow[] {
	const scores = scoresOf(rows);
	return generations(rows).sort(
		(a, b) =>
			(scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0) ||
			b.at.localeCompare(a.at),
	);
}

export function playlistText(
	songs: GenerationRow[],
	outputDir: string,
	audioFile: string,
): string {
	const lines = songs.flatMap((song) => [
		`#EXTINF:${Math.round(song.seconds)},${song.title}`,
		path.relative(outputDir, path.join(path.dirname(song.audio), audioFile)),
	]);
	return `#EXTM3U\n${lines.join("\n")}\n`;
}

export function fillTemplate(
	template: string,
	values: Record<string, string>,
): string {
	return template.replaceAll(
		/\{(\w+)\}/g,
		(_, key: string) => values[key] ?? "",
	);
}

export type MusicAuditInput = {
	result: {
		status?: string;
		identity?: unknown;
		weights?: unknown;
		truncated?: Record<string, boolean>;
	};
	requestSeed: number | undefined;
	song: GenerationRow;
	actualAudioSha256: string;
	videoAudio: { sample_rate: number; channels: number };
	videoSeconds: number;
	licenseText: string;
	pv: { tool?: string; jizura_version?: string; sha256?: string } | undefined;
	videoSha256: string;
	lyricsGenerated: boolean;
};

function check(
	name: string,
	description: string,
	failures: string[],
): AuditCheck {
	return {
		name,
		description,
		status: failures.length === 0 ? "PASS" : "QUALITY_FAIL",
		details: failures.length === 0 ? "ok" : failures.join("; "),
		critical: true,
		type: "DETERMINISTIC",
	};
}

export function musicAudit(
	input: MusicAuditInput,
	config: MusicConfig,
): Record<string, AuditCheck> {
	const { result, song, pv } = input;
	const provenance = [
		result.status === "complete" ? "" : "result.status is not complete",
		result.identity ? "" : "model identity missing",
		result.weights ? "" : "weights record missing",
		input.requestSeed === song.seed ? "" : "request seed differs from ledger",
		input.licenseText.includes(config.yue.license_clause)
			? ""
			: "individual creator clause missing from MODEL_LICENSE",
	];
	const integrity = [
		input.actualAudioSha256 === song.audio_sha256
			? ""
			: "audio sha256 differs from ledger",
		input.videoAudio.sample_rate === 48000
			? ""
			: "video audio sample rate is not 48 kHz",
		input.videoAudio.channels === 2 ? "" : "video audio is not stereo",
		result.truncated && Object.values(result.truncated).some(Boolean)
			? "generation truncated"
			: "",
		Math.abs(input.videoSeconds - song.seconds) <=
		config.audit.duration_tolerance_seconds
			? ""
			: "video and audio durations differ",
	];
	const visual = [
		pv?.tool ? "" : "video tool missing",
		pv?.tool !== "jizura" || pv.jizura_version ? "" : "JIZURA version missing",
		pv?.sha256 && pv.sha256 === input.videoSha256
			? ""
			: "video sha256 mismatch",
	];
	const rights = [
		input.lyricsGenerated ? "" : "lyrics were not generated in this run",
		config.rights_declaration ? "" : "rights declaration missing",
	];
	return {
		music_provenance: check(
			"music_provenance",
			"Model, weights, seed and license basis are recorded",
			provenance.filter(Boolean),
		),
		music_integrity: check(
			"music_integrity",
			"Audio hash, stereo audio stream, completeness and video duration",
			integrity.filter(Boolean),
		),
		visual_provenance: check(
			"visual_provenance",
			"Video tool and hash are recorded; renderer-specific version is checked when applicable",
			visual.filter(Boolean),
		),
		music_rights: check(
			"music_rights",
			"Lyrics are newly generated and the individual-creator declaration exists",
			rights.filter(Boolean),
		),
	};
}
