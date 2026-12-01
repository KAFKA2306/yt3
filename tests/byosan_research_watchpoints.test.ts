import { describe, expect, test } from "bun:test";
import { BYOSAN_RESEARCH_WATCHPOINT_POLICY } from "../src/domain/byosan/research_watchpoints.js";

describe("Byosan research watchpoint prompt policy", () => {
	test("keeps unverified scorecard and market values from being presented as facts", () => {
		expect(BYOSAN_RESEARCH_WATCHPOINT_POLICY).toContain("4.35% -> 11.99%");
		expect(BYOSAN_RESEARCH_WATCHPOINT_POLICY).toContain("net alpha -6.82%");
		expect(BYOSAN_RESEARCH_WATCHPOINT_POLICY).toContain(
			"0/3 field tests verified count is UNVERIFIED",
		);
		expect(BYOSAN_RESEARCH_WATCHPOINT_POLICY).toContain("TLT 81.27");
		expect(BYOSAN_RESEARCH_WATCHPOINT_POLICY).toContain(
			"2027-02-03 Q4 milestone",
		);
		expect(BYOSAN_RESEARCH_WATCHPOINT_POLICY).toContain(
			"passive index-core framing",
		);
		expect(BYOSAN_RESEARCH_WATCHPOINT_POLICY).toContain(
			"no live financial prediction validity may be claimed",
		);
	});
});
