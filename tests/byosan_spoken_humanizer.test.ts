import { describe, expect, test } from "bun:test";
import {
	assertDistinctDatesStayDistinct,
	assertSpeakableLines,
} from "../src/domain/byosan/spoken_humanizer.js";

describe("Byosan humanizer date preservation", () => {
	const claims = [
		{ claim: "発表日は2026年12月1日" },
		{ claim: "説明会は2026年12月5日" },
	];

	test("allows an unambiguous date antecedent when other claims concern another date", () => {
		expect(() =>
			assertDistinctDatesStayDistinct(
				claims,
				"",
				"2026年12月1日の発表。その日、株価は反応した。",
			),
		).not.toThrow();
	});

	test("rejects copy that explicitly collapses distinct dates into the same day", () => {
		expect(() =>
			assertDistinctDatesStayDistinct(
				claims,
				"",
				"2026年12月1日と2026年12月5日は同じ日として扱う。",
			),
		).toThrow("BYOSAN_HUMANIZER_COLLAPSED_DISTINCT_DATES");
	});

	test("retains a required interval when the selected angle names one", () => {
		expect(() =>
			assertDistinctDatesStayDistinct(
				claims,
				"4日後の説明会",
				"日付が二つある。",
			),
		).toThrow("BYOSAN_HUMANIZER_DROPPED_NARRATIVE_INTERVAL");
	});
});

describe("Byosan humanizer factual qualification", () => {
	test("allows a concise, story-relevant statement that a signal does not guarantee a bottom", () => {
		expect(() =>
			assertSpeakableLines([
				{
					index: 3,
					text: "恐怖の急上昇は底値の保証ではなく、売りが極端になった局面を示す逆張りの手掛かりとして回収する。",
				},
			]),
		).not.toThrow();
	});
});
