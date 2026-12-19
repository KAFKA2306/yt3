import { describe, expect, test } from "bun:test";
import {
	buildCinematicRenderInput,
	parseCinematicPlan,
	planSceneWindows,
	segmentSpans,
} from "../src/visual/documentary/compile.js";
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
});
