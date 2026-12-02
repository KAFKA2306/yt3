import { describe, expect, test } from "bun:test";
import {
	buildYawaLoopMixFilter,
	parseYawaLoopMixMinutes,
} from "../src/domain/yawa_mix_duration.js";

describe("Yawa loop mix duration configuration", () => {
	test("keeps the natural source length unless a production target is set", () => {
		expect(parseYawaLoopMixMinutes(undefined)).toBeNull();
		expect(parseYawaLoopMixMinutes(" ")).toBeNull();
		expect(parseYawaLoopMixMinutes("20")).toBe(20);
		expect(parseYawaLoopMixMinutes("30")).toBe(30);
	});

	test("rejects targets outside the supported 20–30 minute range", () => {
		for (const value of ["19", "31", "25.5", "soon"]) {
			expect(() => parseYawaLoopMixMinutes(value)).toThrow(
				"YT3_YAWA_LOOP_MIX_MINUTES must be an integer from 20 to 30",
			);
		}
	});

	test("builds a crossfaded audio chain with a precise target duration", () => {
		expect(buildYawaLoopMixFilter(1, 1200)).toBe(
			"[0:a]atrim=duration=1200,asetpts=PTS-STARTPTS[outa]",
		);
		expect(buildYawaLoopMixFilter(3, 1500)).toBe(
			"[0:a][1:a]acrossfade=d=1:c1=tri:c2=tri[loop1];[loop1][2:a]acrossfade=d=1:c1=tri:c2=tri[loop2];[loop2]atrim=duration=1500,asetpts=PTS-STARTPTS[outa]",
		);
	});
});
