import { describe, expect, test } from "bun:test";
import {
	buildHumanityCinematicPlan,
	buildShortsCinematicPlan,
	buildYawaCinematicPlan,
} from "../src/visual/documentary/adapters.js";
import { parseCinematicCliArgs } from "../src/visual/documentary/run.js";
import {
	buildCinematicRenderInput,
	parseCinematicPlan,
	planSceneWindows,
	segmentSpans,
} from "../src/visual/documentary/compile.js";
import {
	CINEMATIC_BRAND_THEMES,
	CINEMATIC_FORMATS,
} from "../src/visual/documentary/themes.js";
import {
	CINEMATIC_TEMPLATE_CATALOG,
	CINEMATIC_TRANSITION_PRESETS,
	recommendMotionForTemplate,
} from "../src/visual/documentary/patterns.js";
import {
	computeStatFontSize,
	splitJapaneseCaptionLines,
} from "../src/visual/documentary/text.js";
import type { CinematicTimedPart } from "../src/visual/documentary/schema.js";

const timed: CinematicTimedPart[] = [
	{
		index: 0,
		sourceSegmentIndex: 0,
		partIndex: 0,
		text: "一つ目の文です。",
		duration: 4,
		start: 0,
	},
	{
		index: 1,
		sourceSegmentIndex: 0,
		partIndex: 1,
		text: "続きの文です。",
		duration: 6,
		start: 4,
	},
	{
		index: 2,
		sourceSegmentIndex: 1,
		partIndex: 0,
		text: "二つ目のブロックです。",
		duration: 10,
		start: 10,
	},
];

describe("cinematic canvas compiler", () => {
	test("parses a cinematic plan and resolves scene windows by segment relative time", () => {
		const plan = parseCinematicPlan({
			schemaVersion: "byosan_cinematic_v1",
			images: {
				op: { file: "op_hero.png", prompt: "editorial illustration" },
			},
			scenes: [
				{
					id: "a",
					segment: 0,
					at: 0,
					template: "hero",
					image: "op",
					title: "予言",
				},
				{
					id: "b",
					segment: 0,
					at: 0.5,
					template: "stat",
					stats: [{ value: "67%", label: "下落" }],
				},
				{ id: "c", segment: 1, template: "quote", quote: "本物か、まぐれか。" },
			],
		});
		const spans = segmentSpans(timed);
		expect(spans).toEqual([
			{ segmentIndex: 0, start: 0, end: 10 },
			{ segmentIndex: 1, start: 10, end: 20 },
		]);
		const windows = planSceneWindows(plan, 20, spans);
		expect(windows.map((w) => [w.scene.id, w.start, w.end])).toEqual(
			[
				["a", 0, 5],
				["c", 10, 20],
				["b", 5, 10],
			].sort((l, r) => (l[1] as number) - (r[1] as number)),
		);
		const input = buildCinematicRenderInput({ plan, timed, totalSeconds: 20 });
		expect(input.durationInFrames).toBe(600);
		expect(input.scenes.map((scene) => scene.id)).toEqual(["a", "b", "c"]);
		expect(input.scenes[0]?.resolvedImage).toBe("art/op_hero.png");
		expect(input.captions).toHaveLength(3);
		expect(input.captions[2]).toMatchObject({ fromFrame: 300, toFrame: 600 });
	});

	test("uses cumulative weights when at is omitted and clamps tail coverage", () => {
		const plan = parseCinematicPlan({
			schemaVersion: "byosan_cinematic_v1",
			scenes: [
				{
					id: "one",
					segment: 0,
					weight: 1,
					template: "chapter",
					kicker: "序",
					title: "一章",
				},
				{ id: "two", segment: 0, weight: 3, template: "end", title: "終わり" },
			],
		});
		const spans = segmentSpans(timed);
		const windows = planSceneWindows(plan, 20, spans);
		expect(windows[0]).toMatchObject({ start: 0, end: 2.5 });
		expect(windows[1]).toMatchObject({ start: 2.5, end: 20 });
	});

	test("parses line_chart, timeline, motion presets, and chrome config", () => {
		const plan = parseCinematicPlan({
			schemaVersion: "byosan_cinematic_v1",
			chrome: { progressBar: "chapters", showChapterLabel: true },
			scenes: [
				{
					id: "ch1",
					segment: 0,
					at: 0,
					template: "chapter",
					kicker: "第1章",
					title: "予言と現実",
				},
				{
					id: "lc1",
					segment: 0,
					at: 0.4,
					template: "line_chart",
					motion: "slow_pan",
					highlight: "sweep",
					title: "計算量の推移",
					unit: "倍",
					points: [
						{ label: "2024", value: 1 },
						{ label: "2025", value: 4 },
						{ label: "2026", value: 16, highlight: true },
					],
				},
				{
					id: "tl1",
					segment: 1,
					at: 0,
					template: "timeline",
					motion: "ken_burns",
					highlight: "pulse",
					title: "主な出来事",
					events: [
						{ date: "2024/06", label: "論考公開", detail: "165ページ" },
						{ date: "2026/07", label: "急落", detail: "-67%", highlight: true },
					],
				},
			],
		});
		const input = buildCinematicRenderInput({ plan, timed, totalSeconds: 20 });
		expect(input.chrome).toEqual({
			progressBar: "chapters",
			showChapterLabel: true,
			captionStyle: "classic",
			showWaveform: false,
		});
		expect(input.scenes.map((s) => s.template)).toEqual([
			"chapter",
			"line_chart",
			"timeline",
		]);
		expect(
			CINEMATIC_TEMPLATE_CATALOG.some((p) => p.template === "line_chart"),
		).toBe(true);
		expect(
			CINEMATIC_TEMPLATE_CATALOG.some((p) => p.template === "timeline"),
		).toBe(true);
		expect(recommendMotionForTemplate("line_chart")).toBe("slow_pan");
		expect(recommendMotionForTemplate("timeline")).toBe("slow_pan");
		expect(recommendMotionForTemplate("hero")).toBe("ken_burns");
	});

	test("parses official Remotion transition, audiogram, and tiktok caption presets", () => {
		const plan = parseCinematicPlan({
			schemaVersion: "byosan_cinematic_v1",
			chrome: {
				progressBar: "chapters",
				showChapterLabel: true,
				captionStyle: "tiktok",
				showWaveform: true,
			},
			scenes: [
				{
					id: "ag1",
					segment: 0,
					at: 0,
					template: "audiogram",
					transition: "fade",
					title: "音声で読む予言",
					subtitle: "2024年6月",
					bars: 32,
				},
				{
					id: "lc2",
					segment: 1,
					at: 0,
					template: "line_chart",
					transition: "slide",
					title: "指数推移",
					points: [
						{ label: "A", value: 1 },
						{ label: "B", value: 5, highlight: true },
					],
				},
			],
		});
		const input = buildCinematicRenderInput({ plan, timed, totalSeconds: 20 });
		expect(input.chrome).toEqual({
			progressBar: "chapters",
			showChapterLabel: true,
			captionStyle: "tiktok",
			showWaveform: true,
		});
		expect(input.scenes.map((s) => s.transition)).toEqual(["fade", "slide"]);
		expect(input.scenes[0]?.template).toBe("audiogram");
		expect(Object.keys(CINEMATIC_TRANSITION_PRESETS)).toEqual([
			"none",
			"fade",
			"slide",
			"wipe",
		]);
		expect(
			CINEMATIC_TEMPLATE_CATALOG.some((p) => p.template === "audiogram"),
		).toBe(true);
	});

	test("resolves all 3 brand themes, adapters, and 16:9 / 9:16 shorts formats", () => {
		expect(Object.keys(CINEMATIC_BRAND_THEMES)).toEqual([
			"byosan",
			"yawa",
			"humanity",
		]);
		expect(CINEMATIC_FORMATS.landscape).toMatchObject({
			width: 1920,
			height: 1080,
		});
		expect(CINEMATIC_FORMATS.shorts).toMatchObject({
			width: 1080,
			height: 1920,
		});

		const yawaPlan = buildYawaCinematicPlan({
			title: "雨の夜の図書館",
			subtitle: "第12夜",
			quote: "ページをめくる音だけが響く。",
			speaker: "案内人",
		});
		const yawaInput = buildCinematicRenderInput({
			plan: yawaPlan,
			timed,
			totalSeconds: 20,
		});
		expect(yawaInput.themeId).toBe("yawa");
		expect(yawaInput.width).toBe(1920);
		expect(yawaInput.height).toBe(1080);
		expect(yawaInput.chrome?.showWaveform).toBe(true);

		const humanityPlan = buildHumanityCinematicPlan({
			title: "夜の観測記録",
			subtitle: "雨晴はう",
			climaxLine: "星が落ちる前に名前を呼んだ",
		});
		const humanityInput = buildCinematicRenderInput({
			plan: humanityPlan,
			timed,
			totalSeconds: 20,
		});
		expect(humanityInput.themeId).toBe("humanity");
		expect(humanityInput.chrome?.captionStyle).toBe("tiktok");
		expect(humanityInput.scenes[0]?.template).toBe("audiogram");

		const shortsPlan = buildShortsCinematicPlan({
			brandId: "byosan",
			title: "67%が消えた理由",
			subtitle: "30秒でわかるAI相場",
		});
		const shortsInput = buildCinematicRenderInput({
			plan: shortsPlan,
			timed,
			totalSeconds: 20,
		});
		expect(shortsInput.format).toBe("shorts");
		expect(shortsInput.width).toBe(1080);
		expect(shortsInput.height).toBe(1920);
		expect(shortsInput.chrome?.captionStyle).toBe("tiktok");
		expect(shortsInput.chrome?.showWaveform).toBe(true);

		// Avoid repeating the top-right brand name inside the scene kicker.
		expect(
			yawaPlan.scenes[0]?.template === "hero"
				? yawaPlan.scenes[0].kicker
				: undefined,
		).not.toBe("夜話アーカイブ");
		expect(
			humanityPlan.scenes[0]?.template === "audiogram"
				? humanityPlan.scenes[0].kicker
				: undefined,
		).not.toBe("雨晴はうの人類観測所");
		expect(
			shortsPlan.scenes[0]?.template === "audiogram"
				? shortsPlan.scenes[0].kicker
				: undefined,
		).not.toBe("秒算マネー");

		expect(parseCinematicCliArgs([])).toEqual({
			brand: "byosan",
			format: "landscape",
		});
		expect(
			parseCinematicCliArgs(["--brand", "humanity", "--format", "shorts"]),
		).toEqual({ brand: "humanity", format: "shorts" });
	});

	test("scales down long StatCard values like 165ページ and 167ページ", () => {
		expect(computeStatFontSize("67%", true)).toBe(148);
		expect(computeStatFontSize("67%", false)).toBe(82);

		const large165 = computeStatFontSize("165ページ", true);
		const large167 = computeStatFontSize("167ページ", true);
		expect(large165).toBeLessThan(148);
		expect(large165).toBeGreaterThanOrEqual(56);
		expect(large167).toBe(large165);

		const compact165 = computeStatFontSize("165ページ", false);
		expect(compact165).toBeLessThan(82);
		expect(compact165).toBeGreaterThanOrEqual(38);
	});

	test("splits Japanese captions on natural clause and bunsetsu boundaries", () => {
		const ex1 =
			"利益が伸びる一方で、投資家はAIの先行きに警戒し、将来の利益につける値段を下げています。";
		const lines1 = splitJapaneseCaptionLines(ex1, 30);
		expect(lines1.length).toBeGreaterThanOrEqual(2);
		expect(lines1.join("")).toBe(ex1);
		expect(lines1.some((l) => l.endsWith("警"))).toBe(false);
		expect(lines1.some((l) => l.startsWith("戒"))).toBe(false);

		const ex2 =
			"前週、S&P 500の情報技術セクターは6.8%上昇し、反発を主導しました。目先の株価が戻っても、先の利益への評価は別に動きます。";
		const lines2 = splitJapaneseCaptionLines(ex2, 30);
		expect(lines2.length).toBeGreaterThanOrEqual(2);
		expect(lines2.join("")).toBe(ex2);
		expect(lines2.some((l) => l.endsWith("しま"))).toBe(false);
		expect(lines2.some((l) => l.startsWith("した"))).toBe(false);
	});
});
