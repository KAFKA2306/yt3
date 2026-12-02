import { describe, expect, test } from "bun:test";
import {
	buildCompilationChapters,
	parseArgs,
} from "../src/scripts/humanity_compilation.js";

describe("Humanity compilation chapter cues", () => {
	test("uses deterministic accumulated track durations", () => {
		expect(
			buildCompilationChapters([
				{ title: "夜の灯り", duration: 65.9 },
				{ title: "朝の窓", duration: 3600 },
				{ title: "水の音", duration: 12 },
			]),
		).toEqual(["00:00 夜の灯り", "01:05 朝の窓", "01:01:05 水の音"]);
	});
});

describe("Humanity compilation preparation mode", () => {
	test("requires an explicit prepare-only mode", () => {
		expect(() =>
			parseArgs(["--use-case=q3_daily_flow", "--date=2026-12-02"]),
		).toThrow("--prepare-only is required");
	});

	test("accepts the explicit prepare-only mode for the canonical publish wrapper", () => {
		expect(
			parseArgs([
				"--prepare-only",
				"--use-case=q3_daily_flow",
				"--date=2026-12-02",
			]),
		).toEqual({
			"prepare-only": "true",
			"use-case": "q3_daily_flow",
			date: "2026-12-02",
		});
	});

	test("uses an explicit revision suffix for replacement compilations", () => {
		expect(
			parseArgs([
				"--prepare-only",
				"--use-case=q3_daily_flow",
				"--date=2026-12-02",
				"--revision=p1-overhaul",
			]),
		).toEqual({
			"prepare-only": "true",
			"use-case": "q3_daily_flow",
			date: "2026-12-02",
			revision: "p1-overhaul",
		});
	});
});
