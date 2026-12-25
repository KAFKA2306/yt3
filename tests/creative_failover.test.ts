import { describe, expect, test } from "bun:test";
import { isFailoverEligibleError, routeChainFor } from "../src/io/creative.js";

describe("creative cross-provider automatic routing", () => {
	test("builds ordered cloud then local failover chains", () => {
		const titleChain = routeChainFor("title");
		expect(titleChain.length).toBe(3);
		expect(titleChain[0]?.provider).toBe("codex");
		expect(titleChain[1]?.provider).toBe("agy");
		expect(titleChain[2]).toEqual({
			provider: "local",
			model: "Neptun3-Two-Pro",
		});

		const draftChain = routeChainFor("draft");
		expect(draftChain.length).toBe(3);
		expect(draftChain[0]?.provider).toBe("codex");
		expect(draftChain[1]?.provider).toBe("agy");
		expect(draftChain[2]).toEqual({
			provider: "local",
			model: "Neptun3-Two-Pro",
		});
	});

	test("detects quota/rate-limit/capacity/outage errors for failover", () => {
		expect(
			isFailoverEligibleError(new Error("HTTP 429 Too Many Requests")),
		).toBe(true);
		expect(
			isFailoverEligibleError(new Error("MODEL_CAPACITY_EXHAUSTED on agy")),
		).toBe(true);
		expect(
			isFailoverEligibleError(new Error("Codex title exited 1: usage limit")),
		).toBe(true);
		expect(
			isFailoverEligibleError(new Error("ZodError: invalid schema field")),
		).toBe(false);
	});
});
