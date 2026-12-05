import { describe, expect, test } from "bun:test";
import { resolveByosanJizuraOpeningStats } from "../src/domain/byosan/jizura_opening.js";

const dec5Stat = {
	label: "予想PER",
	value: "30倍超 → 約10倍",
	detail: "昨年末から現在まで",
	color: "amber" as const,
};

describe("Byosan JIZURA opening stats", () => {
	test("splits the Dec 5 source-backed compound PER stat into its two values", () => {
		expect(resolveByosanJizuraOpeningStats([dec5Stat])).toEqual([
			{ ...dec5Stat, value: "30倍超" },
			{ ...dec5Stat, value: "約10倍" },
		]);
	});

	test("preserves an already paired opening without rewriting either stat", () => {
		const pair = [
			{ ...dec5Stat, value: "30倍超" },
			{ ...dec5Stat, value: "約10倍" },
		];
		expect(resolveByosanJizuraOpeningStats(pair)).toBe(pair);
	});

	test("fails closed when a single stat does not contain a grounded pair", () => {
		expect(() =>
			resolveByosanJizuraOpeningStats([{ ...dec5Stat, value: "約10倍" }]),
		).toThrow("BYOSAN_JIZURA_OPENING_STATS_MISSING");
	});
});
