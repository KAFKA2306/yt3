import { describe, expect, test } from "bun:test";
import {
	evaluateObjectiveQaMetrics,
	type ObjectiveQaInput,
	type ObjectiveQaMetrics,
} from "../src/domain/objective_qa_gate.js";

const baseInput: ObjectiveQaInput = {
	videoPath: "unused.mp4",
	domain: "humanity_observatory",
	metadata: { title: "夜の作業に寄り添う歌", description: "オリジナル曲集" },
};
const baseMetrics: ObjectiveQaMetrics = {
	duration: 180,
	width: 1920,
	height: 1080,
	lufs: -14,
	loudnessRangeLra: 5,
	truePeakDbtp: -1,
	initialSilenceSeconds: 0,
	longestSilenceInFirstTenSeconds: 0,
	longestMidSilenceSeconds: 0,
	longestFreezeSeconds: 8,
	canvasUtilizationRatio: 0.99,
};

describe("objective pre-publish QA gate", () => {
	test("accepts a measured compliant full video", () => {
		expect(evaluateObjectiveQaMetrics(baseInput, baseMetrics)).toEqual([]);
	});

	test("blocks leaked pipeline identifiers, file paths, and template placeholders", () => {
		for (const title of [
			"作業用 q3_daily_flow",
			"runs/clip/output.mp4",
			"TITLE_PLACEHOLDER",
		]) {
			const issues = evaluateObjectiveQaMetrics(
				{ ...baseInput, metadata: { title } },
				baseMetrics,
			);
			expect(
				issues.some((issue) => issue.code === "metadata_internal_token"),
			).toBe(true);
		}
	});

	test("allows a linked YouTube episode ID that contains an underscore", () => {
		const issues = evaluateObjectiveQaMetrics(
			{
				...baseInput,
				short: true,
				metadata: {
					title: "月影スキップ #Shorts",
					description:
						"本編はこちら：https://www.youtube.com/watch?v=k_x5yZAHP3k",
				},
				captionLayout: {
					text_bounds: { x: 80, y: 800, width: 812, height: 220 },
					additional_bounds: [{ x: 80, y: 232, width: 812, height: 116 }],
					layout_contract: { text_layout_verified: true },
				},
			},
			{
				...baseMetrics,
				width: 1080,
				height: 1920,
				duration: 60,
				canvasUtilizationRatio: 0.99,
			},
		);
		expect(issues).toEqual([]);
	});

	test("blocks robotic filler in metadata or available narration text", () => {
		for (const input of [
			{
				...baseInput,
				metadata: { title: "申し訳ありませんが、本日の内容を紹介します" },
			},
			{
				...baseInput,
				contentText: "As an AI language model, I cannot advise.",
			},
		]) {
			expect(
				evaluateObjectiveQaMetrics(input, baseMetrics).some((issue) =>
					["metadata_filler", "content_filler"].includes(issue.code),
				),
			).toBe(true);
		}
	});

	test("blocks explicit withheld-payoff and engagement-bait copy for each domain", () => {
		for (const domain of [
			"byosan_money",
			"yawa_archive",
			"humanity_observatory",
		] as const) {
			const metadataIssues = evaluateObjectiveQaMetrics(
				{
					...baseInput,
					domain,
					metadata: { title: "続きはリプ欄", description: "答えは本編で。" },
				},
				baseMetrics,
			);
			expect(metadataIssues.map((issue) => issue.code)).toContain(
				"metadata_withheld_value",
			);
			const scriptIssues = evaluateObjectiveQaMetrics(
				{ ...baseInput, domain, contentText: "詳細は固定リプに掲載。" },
				baseMetrics,
			);
			expect(scriptIssues.map((issue) => issue.code)).toContain(
				"content_withheld_value",
			);
		}
	});

	test("blocks silent intros, long dead gaps, inaudible loudness, and near-clipping peaks", () => {
		const issues = evaluateObjectiveQaMetrics(baseInput, {
			...baseMetrics,
			initialSilenceSeconds: 3,
			longestMidSilenceSeconds: 5.5,
			lufs: -42,
			truePeakDbtp: -0.2,
		});
		expect(issues.map((issue) => issue.code)).toEqual(
			expect.arrayContaining([
				"initial_silence",
				"mid_silence",
				"audio_too_quiet",
				"true_peak",
			]),
		);
	});

	test("enforces the -1.0 dBTP delivery target with measured margin", () => {
		const issues = evaluateObjectiveQaMetrics(baseInput, {
			...baseMetrics,
			truePeakDbtp: -0.8,
		});
		expect(issues.some((issue) => issue.code === "true_peak")).toBe(true);
	});

	test("blocks a Short whose caption bounds overlap YouTube UI controls", () => {
		const issues = evaluateObjectiveQaMetrics(
			{
				...baseInput,
				short: true,
				captionLayout: {
					text_bounds: { x: 900, y: 1400, width: 20, height: 60 },
					layout_contract: { text_layout_verified: true },
				},
			},
			{ ...baseMetrics, width: 1080, height: 1920, duration: 60 },
		);
		expect(issues.some((issue) => issue.code === "short_safe_zone")).toBe(true);
	});

	test("requires at least 30 seconds for a complete standalone Short", () => {
		const issues = evaluateObjectiveQaMetrics(
			{ ...baseInput, short: true },
			{ ...baseMetrics, width: 1080, height: 1920, duration: 29.9 },
		);
		expect(issues.map((issue) => issue.code)).toContain(
			"short_duration_below_completion_threshold",
		);
	});

	test("blocks an inset letterbox even if its dimensions are 1080x1920", () => {
		const issues = evaluateObjectiveQaMetrics(
			{ ...baseInput, short: true },
			{
				...baseMetrics,
				width: 1080,
				height: 1920,
				canvasUtilizationRatio: 0.157,
			},
		);
		expect(
			issues.some((issue) => issue.code === "short_letterbox_or_low_fill"),
		).toBe(true);
	});

	test("accepts a full-fill native Short with measured topic and caption safe zones", () => {
		const issues = evaluateObjectiveQaMetrics(
			{
				...baseInput,
				short: true,
				captionLayout: {
					text_bounds: { x: 80, y: 800, width: 812, height: 220 },
					additional_bounds: [{ x: 80, y: 232, width: 812, height: 116 }],
					layout_contract: { text_layout_verified: true },
				},
			},
			{
				...baseMetrics,
				width: 1080,
				height: 1920,
				duration: 60,
				canvasUtilizationRatio: 0.99,
			},
		);
		expect(issues).toEqual([]);
	});

	test("rejects native Short art that does not use at least 95% of the frame", () => {
		const issues = evaluateObjectiveQaMetrics(
			{
				...baseInput,
				short: true,
				captionLayout: {
					text_bounds: { x: 80, y: 800, width: 812, height: 220 },
					additional_bounds: [{ x: 80, y: 232, width: 812, height: 116 }],
					layout_contract: { text_layout_verified: true },
				},
			},
			{
				...baseMetrics,
				width: 1080,
				height: 1920,
				duration: 60,
				canvasUtilizationRatio: 0.94,
			},
		);
		expect(
			issues.some((issue) => issue.code === "short_letterbox_or_low_fill"),
		).toBe(true);
	});

	test("fails closed if Short caption bounds are absent or unverified", () => {
		const issues = evaluateObjectiveQaMetrics(
			{ ...baseInput, short: true },
			{ ...baseMetrics, width: 1080, height: 1920, duration: 60 },
		);
		expect(
			issues.some((issue) => issue.code === "short_safe_zone_unverified"),
		).toBe(true);
	});

	test("blocks a long frozen visual segment", () => {
		const issues = evaluateObjectiveQaMetrics(baseInput, {
			...baseMetrics,
			longestFreezeSeconds: 20,
		});
		expect(issues.some((issue) => issue.code === "frozen_video")).toBe(true);
	});

	test("blocks an empty Yawa opening even when the full episode is loud enough", () => {
		const issues = evaluateObjectiveQaMetrics(
			{ ...baseInput, domain: "yawa_archive" },
			{ ...baseMetrics, longestSilenceInFirstTenSeconds: 3 },
		);
		expect(issues.some((issue) => issue.code === "yawa_opening_silence")).toBe(
			true,
		);
	});

	test("requires Byosan hooks to carry numeric specifics", () => {
		const issues = evaluateObjectiveQaMetrics(
			{ ...baseInput, domain: "byosan_money" },
			baseMetrics,
		);
		expect(issues.some((issue) => issue.code === "byosan_hook_numbers")).toBe(
			true,
		);
	});

	test("accepts a concrete numeric hook phrased as a Japanese question", () => {
		const issues = evaluateObjectiveQaMetrics(
			{
				...baseInput,
				domain: "byosan_money",
				metadata: {
					title:
						"借入をそろえると勝者は何割減る？2008〜2012年組は68.0%から39.8%へ",
				},
			},
			baseMetrics,
		);
		expect(issues.some((issue) => issue.code === "byosan_hook_numbers")).toBe(
			false,
		);
	});

	test("keeps format and integrity failures structural and records copy or pacing as quality", () => {
		const kindOf = (
			input: Pick<
				ObjectiveQaInput,
				"domain" | "metadata" | "contentText" | "short" | "captionLayout"
			>,
			metrics: ObjectiveQaMetrics,
		) =>
			Object.fromEntries(
				evaluateObjectiveQaMetrics(input, metrics).map((issue) => [
					issue.code,
					issue.kind,
				]),
			);
		// Before: each of these stopped the upload. After: only the format ones do.
		expect(
			kindOf(
				{ ...baseInput, short: true },
				{ ...baseMetrics, width: 1920, height: 1080, duration: 60 },
			),
		).toMatchObject({ aspect_ratio: "structural" });
		expect(
			kindOf(
				{ ...baseInput, short: true, metadata: { title: "申し訳ありません" } },
				{ ...baseMetrics, width: 1080, height: 1920, duration: 20 },
			),
		).toMatchObject({
			metadata_filler: "quality",
			short_duration_below_completion_threshold: "quality",
		});
		expect(
			kindOf(
				{ ...baseInput, short: true, metadata: { title: "q3_daily_flow" } },
				{
					...baseMetrics,
					width: 1080,
					height: 1920,
					duration: 200,
					canvasUtilizationRatio: 0.5,
				},
			),
		).toMatchObject({
			metadata_internal_token: "quality",
			short_duration: "structural",
			short_letterbox_or_low_fill: "structural",
		});
	});

	test("reports only the structural aspect-ratio failure for a wrong frame size", () => {
		const structuralOnly = evaluateObjectiveQaMetrics(baseInput, {
			...baseMetrics,
			width: 1280,
			height: 720,
		}).filter((issue) => issue.kind === "structural");
		expect(structuralOnly.map((issue) => issue.code)).toEqual(["aspect_ratio"]);
	});

	test("still requires a question or counter-signal alongside concrete numbers", () => {
		const issues = evaluateObjectiveQaMetrics(
			{
				...baseInput,
				domain: "byosan_money",
				metadata: { title: "2008〜2012年組は68.0%から39.8%へ" },
			},
			baseMetrics,
		);
		expect(issues.some((issue) => issue.code === "byosan_hook_numbers")).toBe(
			true,
		);
	});
});
