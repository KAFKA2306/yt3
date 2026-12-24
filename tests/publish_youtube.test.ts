import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import { recordVerifiedShortRun } from "../src/domain/evolution_tracking.js";
import { canReuseVerifiedShortState } from "../src/scripts/publish_short.js";
import {
	publishRequiredPublicShort,
	recordTrackingWithoutGatingPublish,
} from "../src/scripts/publish_youtube.js";

const trackingRoots: string[] = [];

afterEach(() => {
	for (const root of trackingRoots.splice(0)) fs.removeSync(root);
});

function verifiedShortRun(root: string, runId: string, shortVideoId: string) {
	const runDir = path.join(root, "runs", "byosan_money", path.basename(runId));
	fs.outputJsonSync(path.join(runDir, "shorts", "publish_state.json"), {
		phase: "VERIFIED",
		short_video_id: shortVideoId,
		crosslink_full_episode: true,
	});
	return runDir;
}

const base = {
	profileName: "byosan" as const,
	runId: "byosan_money/2026-12-02-daily-1300",
	runDir: "/tmp/byosan-run",
	mainPublication: { video_id: "full123", privacy_status: "public" },
};

describe("canonical full episode and Short delivery", () => {
	test("reuses an already verified remote Short only when the artifact hash matches", () => {
		expect(
			canReuseVerifiedShortState(
				{
					phase: "VERIFIED",
					run_id: "byosan_money/2026-12-02-daily-1412",
					main_video_id: "full123",
					short_video_id: "short123",
					artifact_sha256: "same",
				},
				"byosan_money/2026-12-02-daily-1412",
				"full123",
				"same",
			),
		).toBe(true);
		expect(
			canReuseVerifiedShortState(
				{
					phase: "VERIFIED",
					run_id: "byosan_money/2026-12-02-daily-1412",
					main_video_id: "full123",
					short_video_id: "short123",
					artifact_sha256: "old",
				},
				"byosan_money/2026-12-02-daily-1412",
				"full123",
				"new",
			),
		).toBe(false);
	});

	test("does not reuse a Short for a different run or full episode", () => {
		const state = {
			phase: "VERIFIED" as const,
			run_id: "byosan_money/2026-12-02-daily-1412",
			main_video_id: "full123",
			short_video_id: "short123",
		};
		expect(
			canReuseVerifiedShortState(
				state,
				"byosan_money/2026-12-02-daily-1412",
				"other-full",
			),
		).toBe(false);
		expect(canReuseVerifiedShortState(state, "other-run", "full123")).toBe(
			false,
		);
	});

	test("accepts only a published Short with its YouTube ID", async () => {
		const result = await publishRequiredPublicShort({
			...base,
			publishShort: async () => ({
				status: "PUBLISHED",
				shortVideoId: "short123",
			}),
		});
		expect(result).toBe("short123");
	});

	test("fails when the canonical Short path reports a skipped upload", async () => {
		await expect(
			publishRequiredPublicShort({
				...base,
				publishShort: async () => ({ status: "SKIPPED" }),
			}),
		).rejects.toThrow("Short publication did not produce a video ID");
	});

	test("propagates a Short or backlink failure to the canonical publisher", async () => {
		await expect(
			publishRequiredPublicShort({
				...base,
				publishShort: async () => {
					throw new Error("cross-link read-back failed");
				},
			}),
		).rejects.toThrow("cross-link read-back failed");
	});

	test("requires the full episode itself to be public before Short delivery", async () => {
		await expect(
			publishRequiredPublicShort({
				...base,
				mainPublication: { video_id: "full123", privacy_status: "private" },
				publishShort: async () => ({
					status: "PUBLISHED",
					shortVideoId: "short123",
				}),
			}),
		).rejects.toThrow("Full episode is not verified public");
	});
});

describe("analytics tracking never gates the verified publication", () => {
	test("a workspace evolution DB without the runs table warns and lets the publish continue to audio sync", async () => {
		const root = fs.mkdtempSync(
			path.join(os.tmpdir(), "yt3-publish-tracking-"),
		);
		trackingRoots.push(root);
		const runId = "byosan_money/2026-12-02-daily-0700";
		const runDir = verifiedShortRun(root, runId, "short123");
		const dbFile = path.join(root, "evolution.db");
		new Database(dbFile).close();
		const warn = spyOn(console, "warn").mockImplementation(() => {});
		const steps: string[] = [];
		try {
			await recordTrackingWithoutGatingPublish("short", runId, () => {
				recordVerifiedShortRun({
					runId,
					runDir,
					shortVideoId: "short123",
					dbFile,
				});
			});
			steps.push("audio_sync");
			expect(warn).toHaveBeenCalledTimes(1);
			expect(String(warn.mock.calls[0]?.[0])).toContain(
				"[EVOLUTION_TRACKING_UNAVAILABLE] short run=",
			);
		} finally {
			warn.mockRestore();
		}
		expect(steps).toEqual(["audio_sync"]);
	});

	test("records the Short against a successful run row without any warning", async () => {
		const root = fs.mkdtempSync(
			path.join(os.tmpdir(), "yt3-publish-tracking-"),
		);
		trackingRoots.push(root);
		const runId = "byosan_money/2026-12-02-daily-0700";
		const runDir = verifiedShortRun(root, runId, "short123");
		const dbFile = path.join(root, "evolution.db");
		const db = new Database(dbFile);
		db.exec(
			"CREATE TABLE runs (run_id TEXT PRIMARY KEY, status TEXT NOT NULL)",
		);
		db.prepare("INSERT INTO runs (run_id, status) VALUES (?, 'SUCCESS')").run(
			runId,
		);
		db.close();
		const warn = spyOn(console, "warn").mockImplementation(() => {});
		try {
			await recordTrackingWithoutGatingPublish("short", runId, () => {
				recordVerifiedShortRun({
					runId,
					runDir,
					shortVideoId: "short123",
					dbFile,
				});
			});
			expect(warn).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
		const check = new Database(dbFile);
		const row = check
			.query("SELECT published_short_video_id AS id FROM runs WHERE run_id = ?")
			.get(runId) as { id: string } | null;
		check.close();
		expect(row?.id).toBe("short123");
	});
});
