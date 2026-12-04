import { describe, expect, test } from "bun:test";
import {
	alignJizuraMarkersToLyrics,
	ConfigSchema,
	type GenerationRow,
	HumanityJizuraPlanSchema,
	loadMusicConfig,
	type MusicAuditInput,
	musicAudit,
	plantJizuraClueInOpeningLyrics,
	publishedSeconds,
} from "../src/domain/humanity_music.js";

const config = loadMusicConfig(process.cwd());

const song = (id: string, at: string, seconds = 180): GenerationRow => ({
	kind: "generation",
	id,
	at,
	cell: { direction: "A song-specific sound selected for its own idea" },
	title: id,
	seed: 7,
	audio: `/x/${id}/song/audio.flac`,
	audio_sha256: "aa",
	seconds,
	truncated: false,
});

const passing = (): MusicAuditInput => ({
	result: { status: "complete", identity: {}, weights: {}, truncated: {} },
	requestSeed: 7,
	song: song("a", "2026-10-20T00:00:00Z"),
	actualAudioSha256: "aa",
	videoAudio: { sample_rate: 48000, channels: 2 },
	videoSeconds: 180,
	licenseText: `x ${config.yue.license_clause} y`,
	pv: { tool: "remotion", sha256: "cc" },
	videoSha256: "cc",
	lyricsGenerated: true,
});

describe("humanity music ledger", () => {
	test("counts only the seconds of published songs", () => {
		const rows = [
			song("a", "2026-10-20T00:00:00Z", 100),
			song("b", "2026-10-21T00:00:00Z", 200),
			{
				kind: "publication" as const,
				id: "a",
				at: "2026-10-20T01:00:00Z",
				video_id: "v",
				video_url: "u",
				playlist_url: "p",
			},
		];
		expect(publishedSeconds(rows)).toBe(100);
	});
});

describe("humanity music audit", () => {
	test("passes a complete run with every critical check", () => {
		const audit = musicAudit(passing(), config);
		expect(Object.values(audit).every((c) => c.status === "PASS")).toBe(true);
		expect(Object.values(audit).every((c) => c.critical)).toBe(true);
	});

	test("fails integrity when the audio hash changed", () => {
		const input = { ...passing(), actualAudioSha256: "bb" };
		expect(musicAudit(input, config).music_integrity?.status).not.toBe("PASS");
	});

	test("fails integrity when generation was truncated", () => {
		const input = passing();
		input.result.truncated = { semantic: true };
		expect(musicAudit(input, config).music_integrity?.status).not.toBe("PASS");
	});

	test("fails provenance when the individual creator clause is missing", () => {
		const input = { ...passing(), licenseText: "CC BY-NC only" };
		expect(musicAudit(input, config).music_provenance?.status).not.toBe("PASS");
	});

	test("fails visual provenance when the video hash differs", () => {
		const input = { ...passing(), videoSha256: "dd" };
		expect(musicAudit(input, config).visual_provenance?.status).not.toBe(
			"PASS",
		);
	});

	test("accepts renderer-neutral provenance without a JIZURA version", () => {
		const input = passing();
		expect(musicAudit(input, config).visual_provenance?.status).toBe("PASS");
	});
});

describe("humanity narrative label config", () => {
	test("accepts a renderer config without JIZURA-only settings", () => {
		const rendererNeutral = ConfigSchema.parse({
			...config,
			pv: {
				file: config.pv.file,
				record: config.pv.record,
				renderer: "remotion",
			},
		});
		expect(rendererNeutral.pv).toMatchObject({ renderer: "remotion" });
	});

	test("configures jacket thumbnail generation and story description fields", () => {
		expect(config.thumbnail.image_tool?.command).toBe("codex-imagegen");
		expect(config.metadata.title_suffix).toContain("雨晴はうの人類観測所");
		expect(config.metadata.description).toContain("{concept}");
		expect(config.metadata.description).toContain("{story}");
		expect(config.metadata.description).toContain("{characters}");
		expect(Object.keys(config.use_case_playlists).sort()).toEqual([
			"q1_action_boost",
			"q2_focus_boost",
			"q3_daily_flow",
			"q4_night_reset",
		]);
	});
});

describe("song-specific JIZURA arc", () => {
	test("plants a late lyric-anchored clue immediately after the opening hook", () => {
		const plan = HumanityJizuraPlanSchema.parse({
			theme_id: "ballad",
			style_id: "paper",
			mood_id: "emotional",
			unify: true,
			typeset: false,
			palette: { accent: "#D9A878", ghost_a: "#66758B", ghost_b: "#8E9A9C" },
			visual_arc: {
				opening_hook: "返しそびれた言葉が",
				motif: "水面に映る灯りと白紙",
				motif_layout_id: "xcPaperCup",
				clue_lyric: "コップの水に映る灯り",
				climax_lyric: "今度は抱いて眠ろう",
				transformation: "水面の輪が広がり、白紙に光が届く。",
			},
			climax_palette: { bg: "#202B3A", accent: "#F0C99C" },
			rationale: "水面の光が休息へ変わる。",
		});
		const lyrics = [
			"返しそびれた言葉が",
			"喉の奥でほどけない",
			"窓の外はもう静かで",
			"時計だけが息をする",
			"",
			"コップの水に映る灯り",
			"揺れても消えはしない",
		].join("\n");
		const result = plantJizuraClueInOpeningLyrics(plan, lyrics);
		expect(result.inserted).toBe(true);
		expect(result.lyrics.split(/\r?\n/u).filter(Boolean).slice(0, 2)).toEqual([
			"返しそびれた言葉が",
			"コップの水に映る灯り",
		]);
		expect(result.lyrics.match(/コップの水に映る灯り/gu)).toHaveLength(2);
	});

	test("keeps an already planted clue unchanged", () => {
		const plan = HumanityJizuraPlanSchema.parse({
			theme_id: "ballad",
			style_id: "paper",
			mood_id: "emotional",
			unify: true,
			typeset: false,
			palette: { accent: "#D9A878", ghost_a: "#66758B", ghost_b: "#8E9A9C" },
			visual_arc: {
				opening_hook: "返しそびれた言葉が",
				motif: "水面に映る灯りと白紙",
				motif_layout_id: "xcPaperCup",
				clue_lyric: "コップの水に映る灯り",
				climax_lyric: "今度は抱いて眠ろう",
				transformation: "水面の輪が広がり、白紙に光が届く。",
			},
			climax_palette: { bg: "#202B3A", accent: "#F0C99C" },
			rationale: "水面の光が休息へ変わる。",
		});
		const lyrics = "返しそびれた言葉が\nコップの水に映る灯り\n続きの歌詞";
		expect(plantJizuraClueInOpeningLyrics(plan, lyrics)).toEqual({
			lyrics,
			inserted: false,
		});
	});

	test("requires lyric-anchored clue and climax plus a transformation palette", () => {
		const plan = {
			theme_id: "pop",
			style_id: "specimen",
			mood_id: "calm",
			unify: true,
			typeset: true,
			palette: { accent: "#F2A65A", ghost_a: "#8CC9D8", ghost_b: "#E3A0A9" },
			visual_arc: {
				opening_hook: "カーテンの端が",
				motif: "朝の湯気とカップ",
				motif_layout_id: "xcPaperCup",
				clue_lyric: "湯を沸かす音",
				climax_lyric: "今日のわたしが",
				transformation: "湯気の向こうから朝の光が差す",
			},
			climax_palette: { bg: "#48343C", accent: "#F2B36D" },
			rationale: "曲固有の湯気の手掛かりを最後のサビで光へ変える。",
		};
		expect(HumanityJizuraPlanSchema.parse(plan).visual_arc.climax_lyric).toBe(
			"今日のわたしが",
		);
		const parsedPlan = HumanityJizuraPlanSchema.parse(plan);
		const mismatchedPlan = {
			...parsedPlan,
			visual_arc: {
				...parsedPlan.visual_arc,
				opening_hook: "カーテンの先に朝が来る",
			},
		};
		const aligned = alignJizuraMarkersToLyrics(
			mismatchedPlan,
			"カーテンの端が　朝に揺れる\n湯を沸かす音\n今日のわたしが笑う",
		);
		expect(aligned.plan.visual_arc.opening_hook).toBe(
			"カーテンの端が　朝に揺れる",
		);
		expect(aligned.adjustments).toEqual([
			{
				field: "opening_hook",
				from: "カーテンの先に朝が来る",
				to: "カーテンの端が　朝に揺れる",
			},
		]);
		const clueWithSceneDirection = HumanityJizuraPlanSchema.parse({
			...plan,
			visual_arc: {
				...plan.visual_arc,
				clue_lyric: "「湯を沸かす音」で湯気が立つ",
			},
		});
		const alignedClue = alignJizuraMarkersToLyrics(
			clueWithSceneDirection,
			"カーテンの端が　朝に揺れる\n湯を沸かす音\n今日のわたしが笑う",
		);
		expect(alignedClue.plan.visual_arc.clue_lyric).toBe("湯を沸かす音");
		expect(alignedClue.adjustments).toEqual([
			{
				field: "clue_lyric",
				from: "「湯を沸かす音」で湯気が立つ",
				to: "湯を沸かす音",
			},
		]);
		const matched = alignJizuraMarkersToLyrics(
			parsedPlan,
			"カーテンの端が　朝に揺れる\n湯を沸かす音\n今日のわたしが笑う",
		);
		expect(matched.adjustments).toEqual([]);
		expect(() => alignJizuraMarkersToLyrics(parsedPlan, "別の歌詞")).toThrow(
			"JIZURA clue_lyric marker is absent from lyrics",
		);
		expect(() =>
			HumanityJizuraPlanSchema.parse({
				...plan,
				visual_arc: { ...plan.visual_arc, clue_lyric: "missing" },
				climax_palette: { ...plan.climax_palette, bg: "not-a-color" },
			}),
		).toThrow();
	});
});
