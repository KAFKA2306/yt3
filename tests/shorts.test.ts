import { describe, expect, test } from "bun:test";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import {
	buildShortCaptionTimeline,
	buildShortMetadata,
	captionsFromTimedText,
	layoutShortHook,
	restoreTruncatedCaption,
	shortBannerTopic,
	shortCaptionHook,
	shortCaptionOffset,
	splitJapaneseCaption,
} from "../src/domain/shorts.js";

describe("daily Shorts metadata and hook", () => {
	test("keeps the title bounded and links the full episode in the Short description", () => {
		const metadata = buildShortMetadata({
			title: "本編のタイトル".repeat(12),
			hook: "最初の一言です。",
			fullVideoId: "episode-id",
			tags: ["economy", "humanity_observatory", "Shorts"],
		});
		expect(metadata.title.length).toBeLessThanOrEqual(100);
		expect(metadata.title.endsWith("#Shorts")).toBe(true);
		expect(metadata.description).toContain(
			"https://www.youtube.com/watch?v=episode-id",
		);
		expect(metadata.tags.filter((tag) => tag === "Shorts")).toHaveLength(1);
		expect(metadata.tags).not.toContain("humanity_observatory");
	});

	test("rejects teaser titles and hooks before Short metadata is created", () => {
		expect(() =>
			buildShortMetadata({
				title: "詳細は固定リプ",
				hook: "答えは最後まで見てね",
				fullVideoId: "episode-id",
			}),
		).toThrow("EDITORIAL_VALUE_WITHHELD");
		expect(() => layoutShortHook("続きはリプ欄で")).toThrow(
			"EDITORIAL_VALUE_WITHHELD",
		);
	});

	test("uses a complete feature opening phrase without an ellipsis cut", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt3-short-hook-"));
		try {
			fs.ensureDirSync(path.join(dir, "source"));
			fs.writeJsonSync(path.join(dir, "source/feature_spec.json"), {
				opening_hook: "輸出が止まると、値上げより先に工場の稼働が揺らぎます。",
			});
			const hook = shortCaptionHook(dir, "title fallback");
			expect(hook).toStartWith("輸出が止まると");
			expect(Array.from(hook).length).toBeLessThanOrEqual(42);
			expect(hook).not.toMatch(/(?:\.\.\.|…|⋯)$/u);
		} finally {
			fs.removeSync(dir);
		}
	});

	test("uses a self-contained headline when the feature angle exceeds the hook limit", () => {
		const dir = fs.mkdtempSync(
			path.join(os.tmpdir(), "yt3-short-headline-hook-"),
		);
		try {
			fs.ensureDirSync(path.join(dir, "source"));
			fs.writeJsonSync(path.join(dir, "source/feature_spec.json"), {
				angle:
					"市場全体が急成長するなか、AI向け需要を売上に変える速さの差で、DRAM首位のSamsungはシェアを落としました。",
				segments: [
					{
						headline: "売上増でも、首位の取り分は縮む",
						text: "DRAM市場は24.5%増。NANDも25.2%増。両方の首位、SamsungはそれでもDRAMのシェアを落としました。",
					},
				],
			});
			const hook = shortCaptionHook(dir, "title fallback");
			expect(hook).toBe("売上増でも、首位の取り分は縮む");
			expect(Array.from(hook).length).toBeLessThanOrEqual(42);
			expect(hook).not.toMatch(/(?:\.\.\.|…|⋯)$/u);
		} finally {
			fs.removeSync(dir);
		}
	});

	test("keeps whole caption phrases intact through the Shorts timeline", () => {
		const source = "S&P500 は 11.6% の調整が続き、VIX が 35 を超えた。";
		const phrases = splitJapaneseCaption(source);
		expect(phrases.join("")).toBe(source);
		expect(phrases.every((phrase) => Array.from(phrase).length <= 42)).toBe(
			true,
		);
		const timeline = buildShortCaptionTimeline(
			phrases.map((text, index) => ({
				start: index * 2,
				end: index * 2 + 2,
				text,
			})),
			60,
		);
		expect(
			timeline
				.split("\n")
				.map((line) => line.slice(line.indexOf("]") + 1))
				.join(""),
		).toBe(source);
		expect(timeline).not.toContain("[間奏");
	});

	test("fits a complete 30-character sentence across three frame-safe lines", () => {
		const source = "2000年から2026年に組成された米国ファンド609本。";
		const phrases = splitJapaneseCaption(source);
		expect(phrases).toEqual([source]);
		expect(Array.from(phrases[0] ?? "").length).toBeLessThanOrEqual(42);
		expect(
			buildShortCaptionTimeline([{ start: 0, end: 2.8, text: source }], 60),
		).toBe(`[00:00.00]${source}`);
	});

	test("rejects complete caption sentences that exceed the three-line limit", () => {
		expect(() => splitJapaneseCaption(`${"あ".repeat(43)}。`)).toThrow(
			"SHORT_CAPTION_PHRASE_EXCEEDS_42_CHARACTERS",
		);
	});

	test("rejects cursor or ellipsis-truncated caption cues", () => {
		for (const text of [
			"VIX が 35 を超■",
			"S&P500 は 11.6% の調█",
			"初め■",
			"窓の明かり…",
		]) {
			expect(() =>
				buildShortCaptionTimeline([{ start: 0, end: 1, text }], 60),
			).toThrow("SHORT_CAPTION_INCOMPLETE_OR_CURSOR_CUE");
		}
	});

	test("restores a mid-word LRC truncation from its full performance source", () => {
		expect(
			restoreTruncatedCaption("S&P500 は 11.6% の調…", [
				"S&P500 は 11.6% の調整が続き、VIX が 35 を超えた。",
			]),
		).toBe("S&P500 は 11.6% の調整が続き、VIX が 35 を超えた。");
	});

	test("drops Humanity's timestamped interlude marker from lyric captions", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt3-humanity-lrc-"));
		const lrc = path.join(dir, "song.lrc");
		try {
			fs.writeFileSync(
				lrc,
				"[00:00.00][間奏 8.98秒]\n[00:08.98]改札の音が背中で遠い\n[00:13.48]ほどけた靴ひもを結びなおして\n",
			);
			expect(captionsFromTimedText(lrc)).toEqual([
				{ start: 8.98, end: 13.48, text: "改札の音が背中で遠い" },
				{ start: 13.48, end: 15.88, text: "ほどけた靴ひもを結びなおして" },
			]);
		} finally {
			fs.removeSync(dir);
		}
	});

	test("keeps Humanity lyric cues on their source timestamps", () => {
		expect(shortCaptionOffset("humanity_observatory", false, 1.3)).toBe(0);
		expect(shortCaptionOffset("yawa_archive", false, 1.3)).toBe(1.3);
		expect(shortCaptionOffset("byosan_money", true, 1.3)).toBe(3.1);
	});

	test("wraps the full Yawa topic cleanly inside its two-line banner", () => {
		const title = "日向はるかと焼きたてクッキーを作る休日";
		const lines = shortBannerTopic(title, "fallback").split("\n");
		expect(lines).toHaveLength(2);
		expect(lines.join("")).toBe(title);
		expect(lines.every((line) => Array.from(line).length <= 18)).toBe(true);
		expect(lines.join("")).not.toMatch(/(?:\.\.\.|…|⋯)$/u);
	});

	test("uses the verified complete hook as the banner fallback for a long title", () => {
		const hook = "勝者は調整後に減る";
		const banner = shortBannerTopic(
			"借入をそろえると勝者は何割減る？2008〜2012年組は68.0%から39.8%へ",
			hook,
		);
		expect(banner).toBe(hook);
	});

	test("wraps edge-length hook text into 14-character lines inside the safe zone", () => {
		const layout = layoutShortHook("あ".repeat(32));
		expect(layout.lines.map((line) => Array.from(line).length)).toEqual([
			14, 14, 4,
		]);
		expect(layout.text_bounds.x).toBeGreaterThanOrEqual(64);
		expect(layout.text_bounds.x + layout.text_bounds.width).toBeLessThanOrEqual(
			910,
		);
	});

	test("keeps the hook below the top chrome and above bottom UI overlap", () => {
		const layout = layoutShortHook("改札の音が 背中で遠い");
		expect(layout.text_bounds.y).toBeGreaterThanOrEqual(220);
		expect(
			layout.text_bounds.y + layout.text_bounds.height,
		).toBeLessThanOrEqual(1480);
		expect(layout.safe_zone.left).toBe(64);
		expect(layout.safe_zone.right).toBe(910);
		expect(
			layout.additional_bounds.every(
				(rect) =>
					rect.x >= 64 &&
					rect.y >= 220 &&
					rect.x + rect.width <= 910 &&
					rect.y + rect.height <= 1480,
			),
		).toBe(true);
	});

	test("fails closed for hook text that would need more than two wrapped lines", () => {
		expect(() => layoutShortHook("あ".repeat(43))).toThrow(
			"SHORT_HOOK_LAYOUT_TOO_MANY_LINES",
		);
	});

	test("rejects empty and control-character hook text before rendering", () => {
		expect(() => layoutShortHook("  ")).toThrow("SHORT_HOOK_LAYOUT_EMPTY");
		expect(() => layoutShortHook("first\u0000second")).toThrow(
			"SHORT_HOOK_LAYOUT_CONTROL_CHARACTER",
		);
	});
});
