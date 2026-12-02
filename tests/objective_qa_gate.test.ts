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

	test("blocks a Short whose caption bounds overlap YouTube UI controls", () => {
		const issues = evaluateObjectiveQaMetrics(
			{
				...baseInput,
				short: true,
				captionLayout: {
					text_bounds: { x: 820, y: 1400, width: 130, height: 100 },
					layout_contract: { text_layout_verified: true },
				},
			},
			{ ...baseMetrics, width: 1080, height: 1920, duration: 60 },
		);
		expect(issues.some((issue) => issue.code === "short_safe_zone")).toBe(true);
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
});
