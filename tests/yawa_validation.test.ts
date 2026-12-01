import { describe, expect, test } from "bun:test";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import { sha256File } from "../src/domain/publication_state.js";
import { validateYawaRun } from "../src/domain/yawa_validation.js";

const TITLE = "夜話アーカイブ ASMR";

function fixture(
	overrides: { privacy?: string; phase?: string; audit?: string } = {},
) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yawa-val-"));
	fs.writeFileSync(path.join(dir, "video.mp4"), "video-bytes");
	const sha = sha256File(path.join(dir, "video.mp4"));
	fs.ensureDirSync(path.join(dir, "audit"));
	fs.ensureDirSync(path.join(dir, "publish"));
	fs.writeJsonSync(path.join(dir, "audit", "result.json"), {
		tts_provenance: { status: overrides.audit ?? "PASS" },
	});
	fs.writeJsonSync(path.join(dir, "publish", "state.json"), {
		phase: overrides.phase ?? "VERIFIED",
		artifact_sha256: sha,
		video_id: "vid1",
	});
	fs.writeJsonSync(path.join(dir, "publish", "receipt.json"), {
		youtube: {
			video_id: "vid1",
			channel_title: TITLE,
			privacy_status: overrides.privacy ?? "public",
		},
	});
	return dir;
}

function failedFixture(runId = "yawa_archive/yawa-2026-11-30") {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "yawa-val-failed-"));
	const dir = path.join(root, "yawa-2026-11-30");
	fs.ensureDirSync(dir);
	fs.writeJsonSync(path.join(dir, "failure.json"), {
		run_id: runId,
		stage: "story_selection",
		message: "provider failure detail is not a validation result",
		at: "2026-11-30T11:30:00.000Z",
	});
	return dir;
}

describe("yawa run validation", () => {
	test("passes a fully published run", () => {
		const result = validateYawaRun(fixture(), TITLE);
		expect(result.status).toBe("PASS");
		expect(result.run_id).toMatch(/^yawa_archive\//);
	});
	test("blocks read-back validation when a recorded generation failure leaves no validation artifacts", () => {
		const result = validateYawaRun(failedFixture(), TITLE);
		expect(result.status).toBe("BLOCKED");
		expect(result.failures).toEqual([]);
		expect(result.blocked_reason).toContain("generation failure record");
		expect(result.blocked_reason).not.toContain("provider failure detail");
	});
	test("treats a malformed failure marker as missing required artifacts", () => {
		const dir = failedFixture();
		fs.writeFileSync(path.join(dir, "failure.json"), "{");
		const result = validateYawaRun(dir, TITLE);
		expect(result.status).toBe("FAIL");
		expect(result.failures.join(" ")).toContain("video.mp4 is missing");
	});
	test("fails a partial run even when it has a generation failure marker", () => {
		const dir = failedFixture();
		fs.writeFileSync(path.join(dir, "video.mp4"), "partial-video");
		const result = validateYawaRun(dir, TITLE);
		expect(result.status).toBe("FAIL");
		expect(result.failures.join(" ")).toContain("audit/result.json is missing");
	});
	test("does not trust a failure marker for a different run", () => {
		const result = validateYawaRun(
			failedFixture("yawa_archive/yawa-2026-11-29"),
			TITLE,
		);
		expect(result.status).toBe("FAIL");
		expect(result.failures.join(" ")).toContain("video.mp4 is missing");
	});
	test("fails when privacy is not public", () => {
		const result = validateYawaRun(fixture({ privacy: "private" }), TITLE);
		expect(result.status).toBe("FAIL");
		expect(result.failures.join(" ")).toContain("privacy");
	});
	test("fails when publish phase is not VERIFIED", () => {
		const result = validateYawaRun(
			fixture({ phase: "PRIVATE_UPLOADED" }),
			TITLE,
		);
		expect(result.failures.join(" ")).toContain("expected VERIFIED");
	});
	test("fails when an audit check is not PASS", () => {
		const result = validateYawaRun(fixture({ audit: "QUALITY_FAIL" }), TITLE);
		expect(result.failures.join(" ")).toContain("audit not PASS");
	});
	test("fails when the channel differs", () => {
		const result = validateYawaRun(fixture(), "別のチャンネル");
		expect(result.failures.join(" ")).toContain("channel is");
	});
});
