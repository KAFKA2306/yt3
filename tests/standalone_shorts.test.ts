import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { verifiedMainEpisodeVideoId } from "../src/scripts/publish_short.js";

const tempDirs: string[] = [];

function mainRunFixture(
	state: Record<string, unknown> | null,
	receipt: Record<string, unknown> | null,
): string {
	const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "standalone-main-"));
	tempDirs.push(runDir);
	fs.mkdirSync(path.join(runDir, "publish"), { recursive: true });
	if (state)
		fs.writeFileSync(
			path.join(runDir, "publish/state.json"),
			JSON.stringify(state),
		);
	if (receipt)
		fs.writeFileSync(
			path.join(runDir, "publish/receipt.json"),
			JSON.stringify(receipt),
		);
	return runDir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0))
		fs.rmSync(dir, { recursive: true, force: true });
});

describe("verifiedMainEpisodeVideoId", () => {
	const videoId = "aweaA2ms04M";

	test("accepts a VERIFIED public full episode whose receipt matches", () => {
		const runDir = mainRunFixture(
			{ phase: "VERIFIED", observed_visibility: "public", video_id: videoId },
			{ youtube: { video_id: videoId } },
		);
		expect(verifiedMainEpisodeVideoId(runDir)).toBe(videoId);
	});

	test("refuses a full episode that is not VERIFIED", () => {
		const runDir = mainRunFixture(
			{
				phase: "PRIVATE_VERIFIED",
				observed_visibility: "public",
				video_id: videoId,
			},
			{ youtube: { video_id: videoId } },
		);
		expect(() => verifiedMainEpisodeVideoId(runDir)).toThrow(
			"VERIFIED public full episode",
		);
	});

	test("refuses a full episode that is not public", () => {
		const runDir = mainRunFixture(
			{ phase: "VERIFIED", observed_visibility: "unlisted", video_id: videoId },
			{ youtube: { video_id: videoId } },
		);
		expect(() => verifiedMainEpisodeVideoId(runDir)).toThrow(
			"VERIFIED public full episode",
		);
	});

	test("refuses when the state and receipt video IDs disagree", () => {
		const runDir = mainRunFixture(
			{ phase: "VERIFIED", observed_visibility: "public", video_id: videoId },
			{ youtube: { video_id: "wTaZMxdPppE" } },
		);
		expect(() => verifiedMainEpisodeVideoId(runDir)).toThrow(
			"video IDs do not match",
		);
	});

	test("refuses when there is no publish state at all", () => {
		const runDir = mainRunFixture(null, null);
		expect(() => verifiedMainEpisodeVideoId(runDir)).toThrow(
			"VERIFIED public full episode",
		);
	});
});
