import { afterEach, describe, expect, test } from "bun:test";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import {
	consumeReadyPackage,
	enqueueReadyPackage,
	selectReadyPackage,
} from "../src/domain/ready_package_queue.js";

const roots: string[] = [];

function fixture(): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "yt3-ready-packages-"));
	roots.push(root);
	const runDir = path.join(root, "runs", "yawa_archive", "yawa-2026-12-02");
	fs.ensureDirSync(path.join(runDir, "video"));
	fs.writeJsonSync(path.join(runDir, "state.json"), {
		metadata: { title: "A rainy-night story" },
		video_path: "video/video.mp4",
	});
	fs.writeJsonSync(path.join(runDir, "script.json"), {
		title: "A rainy-night story",
	});
	fs.writeFileSync(
		path.join(runDir, "video/video.mp4"),
		"prepared video bytes",
	);
	return root;
}

afterEach(() => {
	for (const root of roots.splice(0)) fs.removeSync(root);
});

describe("ready package queue", () => {
	test("queues only hash-stable unpublished packages and consumes after verification", () => {
		const root = fixture();
		const runId = "yawa_archive/yawa-2026-12-02";
		enqueueReadyPackage(root, runId, new Date("2026-12-02T00:00:00.000Z"));
		expect(selectReadyPackage(root, "yawa_archive", "2026-12-02")?.run_id).toBe(
			runId,
		);
		fs.writeFileSync(
			path.join(root, "runs", runId, "video/video.mp4"),
			"changed bytes",
		);
		expect(() =>
			selectReadyPackage(root, "yawa_archive", "2026-12-02"),
		).toThrow(/hash changed/);
		fs.writeFileSync(
			path.join(root, "runs", runId, "video/video.mp4"),
			"prepared video bytes",
		);
		const runDir = path.join(root, "runs", runId);
		fs.ensureDirSync(path.join(runDir, "publish"));
		fs.writeJsonSync(path.join(runDir, "publish/state.json"), {
			phase: "VERIFIED",
			video_id: "video-123",
		});
		fs.writeJsonSync(path.join(runDir, "publish/receipt.json"), {
			youtube: { video_id: "video-123", privacy_status: "public" },
		});
		consumeReadyPackage(root, runId);
		expect(selectReadyPackage(root, "yawa_archive", "2026-12-02")).toBeNull();
	});

	test("does not queue a package with an existing publish attempt", () => {
		const root = fixture();
		const runId = "yawa_archive/yawa-2026-12-02";
		const publishDir = path.join(root, "runs", runId, "publish");
		fs.ensureDirSync(publishDir);
		fs.writeJsonSync(path.join(publishDir, "state.json"), {
			phase: "UNCERTAIN_REMOTE_COMMIT",
		});
		expect(() => enqueueReadyPackage(root, runId)).toThrow(
			/publication attempt/,
		);
	});

	test("rejects a queue date marker that does not match the run id date", () => {
		const root = fixture();
		const runId = "yawa_archive/yawa-2026-12-02";
		const queueFile = path.join(root, "data/ready-packages/queue.json");
		fs.outputJsonSync(queueFile, [
			{
				run_id: runId,
				domain: "yawa_archive",
				date: "2026-12-03",
				video_path: "runs/yawa_archive/yawa-2026-12-02/video/video.mp4",
				video_sha256: "unused",
				queued_at: "2026-12-02T00:00:00.000Z",
			},
		]);

		expect(() =>
			selectReadyPackage(root, "yawa_archive", "2026-12-03"),
		).toThrow(/slot does not match its run id/);
	});
});
