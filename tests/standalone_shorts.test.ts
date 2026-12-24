import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import {
	publishStandaloneShort,
	verifiedMainEpisodeVideoId,
} from "../src/scripts/publish_short.js";

const MAIN_RUN = "byosan_money/2026-12-23-daily-interactive-ep1v3long";
const MAIN_VIDEO = "aweaA2ms04M";
const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) fs.removeSync(root);
	delete process.env.YOUTUBE_CHANNEL_PROFILE;
});

function makeRoot(): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "standalone-shorts-"));
	roots.push(root);
	return root;
}

function sha256(value: string | Buffer): string {
	return createHash("sha256").update(value).digest("hex");
}

function writeMainRun(
	root: string,
	options: { phase?: string; receiptId?: string } = {},
) {
	const dir = path.join(
		root,
		"runs",
		MAIN_RUN.split("/")[0] ?? "",
		MAIN_RUN.split("/")[1] ?? "",
	);
	fs.outputJsonSync(path.join(dir, "publish/state.json"), {
		phase: options.phase ?? "VERIFIED",
		observed_visibility: "public",
		video_id: MAIN_VIDEO,
	});
	fs.outputJsonSync(path.join(dir, "publish/receipt.json"), {
		youtube: { video_id: options.receiptId ?? MAIN_VIDEO },
	});
	return dir;
}

function writePrepared(
	root: string,
	runName: string,
	options: { body?: string; sourceSha?: string; editorialSha?: string } = {},
) {
	const runDir = path.join(root, "runs", "byosan_money", runName);
	const outputDir = path.join(runDir, "shorts/standalone");
	const body = options.body ?? `video-${runName}`;
	fs.outputFileSync(path.join(outputDir, "short.mp4"), body);
	const artifact = sha256(body);
	fs.outputJsonSync(path.join(outputDir, "prepared.json"), {
		schema_version: 1,
		run_id: `byosan_money/${runName}`,
		main_run_id: MAIN_RUN,
		main_video_id: MAIN_VIDEO,
		video_path: "shorts/standalone/short.mp4",
		artifact_sha256: artifact,
		source_video: "media/video/publish_video.mp4",
		source_sha256: options.sourceSha ?? sha256(`source-${runName}`),
		editorial_sha256: options.editorialSha ?? sha256(`editorial-${runName}`),
		duration_seconds: 44.8,
		metadata: {
			title: `Short ${runName}`,
			description: "description",
			tags: ["Shorts"],
		},
		prepared_at: new Date().toISOString(),
	});
	return { runDir, outputDir, artifact };
}

describe("standalone Short full-episode gate", () => {
	test("accepts only a VERIFIED public full episode whose receipt has the same video ID", () => {
		const root = makeRoot();
		const mainDir = writeMainRun(root);
		expect(verifiedMainEpisodeVideoId(mainDir)).toBe(MAIN_VIDEO);
	});

	test("refuses a full episode that is not VERIFIED", () => {
		const root = makeRoot();
		const mainDir = writeMainRun(root, { phase: "PRIVATE_UPLOADED" });
		expect(() => verifiedMainEpisodeVideoId(mainDir)).toThrow(
			"requires a VERIFIED public full episode",
		);
	});

	test("refuses a full episode whose receipt disagrees with its publish state", () => {
		const root = makeRoot();
		const mainDir = writeMainRun(root, { receiptId: "otherVideo1" });
		expect(() => verifiedMainEpisodeVideoId(mainDir)).toThrow(
			"video IDs do not match",
		);
	});
});

describe("standalone Short publish guards (no network)", () => {
	test("refuses a Short that was never prepared", async () => {
		const root = makeRoot();
		writeMainRun(root);
		fs.ensureDirSync(path.join(root, "runs/byosan_money/short-unprepared"));
		await expect(
			publishStandaloneShort({
				runId: "byosan_money/short-unprepared",
				mainRunId: MAIN_RUN,
				root,
			}),
		).rejects.toThrow("is not prepared");
	});

	test("refuses a Short cut from its own full episode run", async () => {
		const root = makeRoot();
		writeMainRun(root);
		await expect(
			publishStandaloneShort({ runId: MAIN_RUN, mainRunId: MAIN_RUN, root }),
		).rejects.toThrow("must come from a run other than its full episode");
	});

	test("refuses a Short from another bucket than its full episode", async () => {
		const root = makeRoot();
		writeMainRun(root);
		await expect(
			publishStandaloneShort({
				runId: "yawa_archive/yawa-2026-12-23",
				mainRunId: MAIN_RUN,
				root,
			}),
		).rejects.toThrow("must share a bucket");
	});

	test("refuses when the full episode is not VERIFIED at publish time", async () => {
		const root = makeRoot();
		writeMainRun(root);
		writePrepared(root, "short-a");
		writeMainRun(root, { phase: "UNCERTAIN_REMOTE_COMMIT" });
		await expect(
			publishStandaloneShort({
				runId: "byosan_money/short-a",
				mainRunId: MAIN_RUN,
				root,
			}),
		).rejects.toThrow("requires a VERIFIED public full episode");
	});

	test("reports ALREADY_PUBLISHED for a VERIFIED Short with the same artifact, without touching YouTube", async () => {
		const root = makeRoot();
		writeMainRun(root);
		const { outputDir, artifact } = writePrepared(root, "short-b");
		fs.outputJsonSync(path.join(outputDir, "publish_state.json"), {
			schema_version: 1,
			phase: "VERIFIED",
			updated_at: new Date().toISOString(),
			quota_date: "2026-12-23",
			run_id: "byosan_money/short-b",
			main_run_id: MAIN_RUN,
			main_video_id: MAIN_VIDEO,
			artifact_sha256: artifact,
			short_video_id: "shortVid001",
		});
		const result = await publishStandaloneShort({
			runId: "byosan_money/short-b",
			mainRunId: MAIN_RUN,
			root,
		});
		expect(result).toEqual({
			status: "ALREADY_PUBLISHED",
			shortVideoId: "shortVid001",
		});
	});

	test("refuses a second run whose artifact is identical to a verified Short", async () => {
		const root = makeRoot();
		writeMainRun(root);
		const first = writePrepared(root, "short-c", { body: "same-bytes" });
		fs.outputJsonSync(path.join(first.outputDir, "publish_state.json"), {
			schema_version: 1,
			phase: "VERIFIED",
			updated_at: new Date().toISOString(),
			quota_date: "2026-12-23",
			run_id: "byosan_money/short-c",
			main_run_id: MAIN_RUN,
			main_video_id: MAIN_VIDEO,
			artifact_sha256: first.artifact,
			source_sha256: sha256("source-short-c"),
			editorial_sha256: sha256("editorial-short-c"),
			short_video_id: "shortVid002",
		});
		writePrepared(root, "short-d", { body: "same-bytes" });
		await expect(
			publishStandaloneShort({
				runId: "byosan_money/short-d",
				mainRunId: MAIN_RUN,
				root,
			}),
		).rejects.toThrow(
			"Identical Short already exists for byosan_money/short-c",
		);
	});

	test("refuses a second run with the same source and editorial content for the same full episode", async () => {
		const root = makeRoot();
		writeMainRun(root);
		const sourceSha = sha256("shared-source");
		const editorialSha = sha256("shared-editorial");
		const first = writePrepared(root, "short-e", {
			body: "bytes-e",
			sourceSha,
			editorialSha,
		});
		fs.outputJsonSync(path.join(first.outputDir, "publish_state.json"), {
			schema_version: 1,
			phase: "PRIVATE_UPLOADED",
			updated_at: new Date().toISOString(),
			quota_date: "2026-12-23",
			run_id: "byosan_money/short-e",
			main_run_id: MAIN_RUN,
			main_video_id: MAIN_VIDEO,
			artifact_sha256: first.artifact,
			source_sha256: sourceSha,
			editorial_sha256: editorialSha,
		});
		writePrepared(root, "short-f", {
			body: "bytes-f",
			sourceSha,
			editorialSha,
		});
		await expect(
			publishStandaloneShort({
				runId: "byosan_money/short-f",
				mainRunId: MAIN_RUN,
				root,
			}),
		).rejects.toThrow(
			"Identical Short already exists for byosan_money/short-e",
		);
	});

	test("refuses a changed artifact before any upload", async () => {
		const root = makeRoot();
		writeMainRun(root);
		const { runDir } = writePrepared(root, "short-g", { body: "original" });
		fs.outputFileSync(
			path.join(runDir, "shorts/standalone/short.mp4"),
			"tampered",
		);
		await expect(
			publishStandaloneShort({
				runId: "byosan_money/short-g",
				mainRunId: MAIN_RUN,
				root,
			}),
		).rejects.toThrow("missing or changed after preparation");
	});

	test("dry run performs every local check and writes no publish state", async () => {
		const root = makeRoot();
		writeMainRun(root);
		const { outputDir } = writePrepared(root, "short-h", { body: "dry-bytes" });
		const result = await publishStandaloneShort({
			runId: "byosan_money/short-h",
			mainRunId: MAIN_RUN,
			dryRun: true,
			root,
		});
		expect(result).toEqual({ status: "DRY_RUN" });
		expect(fs.existsSync(path.join(outputDir, "publish_state.json"))).toBe(
			false,
		);
	});

	test("refuses a profile override that does not match the Short bucket", async () => {
		process.env.YOUTUBE_CHANNEL_PROFILE = "yawa";
		const root = makeRoot();
		writeMainRun(root);
		writePrepared(root, "short-i", { body: "profile-bytes" });
		await expect(
			publishStandaloneShort({
				runId: "byosan_money/short-i",
				mainRunId: MAIN_RUN,
				dryRun: true,
				root,
			}),
		).rejects.toThrow("does not match the byosan_money bucket");
	});
});
