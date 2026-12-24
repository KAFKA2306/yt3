import { describe, expect, test } from "bun:test";
import {
	blockingAuditCheckIds,
	isQualityAuditCheck,
} from "../src/domain/agents/audit.js";
import type { AuditCheck } from "../src/domain/types.js";

function check(
	name: string,
	status: AuditCheck["status"],
	critical = true,
): AuditCheck {
	return {
		name,
		description: "",
		status,
		details: "",
		critical,
		type: "DETERMINISTIC",
	} as AuditCheck;
}

describe("audit quality findings do not stop publication", () => {
	test("classifies copy, repetition, humanity, and signal checks as quality", () => {
		for (const name of [
			"ASVS: Slop & Repetition Detection",
			"Signal: Voice & Loudness Quality QA",
			"Humanity: Tone Audit",
			"Creative Freshness Gate",
			"Policy: Clickbait Rejection",
			"Claim Provenance: Epistemic Precision Audit",
		]) {
			expect(isQualityAuditCheck(name)).toBe(true);
		}
	});

	test("keeps structural, rights, registry, and verifier checks critical", () => {
		for (const name of [
			"Artifact: Video Track Decodability",
			"Operation: Publish Receipt Integrity",
			"Voice Role: Integrity Check",
			"Voice Role: Canonical Registry Alignment",
			"Humanity: Audit Verifier Health",
			"Claim Provenance: Audit Verifier Health",
			"User Policy: API Token Budget Limit",
		]) {
			expect(isQualityAuditCheck(name)).toBe(false);
		}
	});

	test("a failing quality check alone does not block; a failing structural check does", () => {
		// Before this change every critical failure blocked the upload, including the
		// LLM-judged humanity tone check. After it, only structural ones do.
		expect(
			blockingAuditCheckIds({
				tone: check("Humanity: Tone Audit", "FAIL"),
				slop: check("ASVS: Slop & Repetition Detection", "QUALITY_FAIL"),
			}),
		).toEqual([]);
		expect(
			blockingAuditCheckIds({
				tone: check("Humanity: Tone Audit", "FAIL"),
				decode: check("Artifact: Video Track Decodability", "FAIL"),
			}),
		).toEqual(["decode"]);
	});

	test("an unverified structural check still blocks, and a non-critical check never does", () => {
		expect(
			blockingAuditCheckIds({
				receipt: check("Operation: Publish Receipt Integrity", "UNVERIFIED"),
				advisory: check("Artifact: Video Track Decodability", "FAIL", false),
			}),
		).toEqual(["receipt"]);
	});
});
