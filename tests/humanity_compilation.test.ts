import { describe, expect, test } from "bun:test";
import { buildCompilationChapters } from "../src/scripts/humanity_compilation.js";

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
