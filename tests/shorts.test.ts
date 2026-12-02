import { describe, expect, test } from "bun:test";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import {
	buildShortMetadata,
	layoutShortHook,
	shortCaptionHook,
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

	test("uses the feature opening hook and limits captions to 32 Japanese characters", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt3-short-hook-"));
		try {
			fs.ensureDirSync(path.join(dir, "source"));
			fs.writeJsonSync(path.join(dir, "source/feature_spec.json"), {
				opening_hook: "輸出が止まると、値上げより先に工場の稼働が揺らぎます。",
			});
			const hook = shortCaptionHook(dir, "title fallback");
			expect(hook).toStartWith("輸出が止まると");
			expect(Array.from(hook).length).toBeLessThanOrEqual(32);
		} finally {
			fs.removeSync(dir);
		}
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
