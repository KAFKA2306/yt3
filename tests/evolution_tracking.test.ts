import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import {
	recordVerifiedEvolutionRun,
	recordVerifiedShortRun,
} from "../src/domain/evolution_tracking.js";

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) fs.removeSync(root);
});

describe("verified publish evolution tracking", () => {
	test("stores a real run and its strategy genome from the verified run artifacts", async () => {
		const root = fs.mkdtempSync(
			path.join(os.tmpdir(), "yt3-evolution-tracking-"),
		);
		roots.push(root);
		const runDir = path.join(
			root,
			"runs",
			"byosan_money",
			"2026-12-02-daily-0700",
		);
		fs.ensureDirSync(path.join(runDir, "source"));
		fs.ensureDirSync(path.join(runDir, "video"));
		fs.ensureDirSync(path.join(runDir, "publish"));
		fs.writeJsonSync(path.join(runDir, "source/feature_spec.json"), {
			title: "A grounded title",
			angle: "The mechanism behind the move",
			segments: [{ headline: "The pivot", text: "A first opening question?" }],
		});
		fs.writeJsonSync(path.join(runDir, "state.json"), {
			started_at: "2026-12-02T00:00:00.000Z",
			ended_at: "2026-12-02T00:10:00.000Z",
			metadata: { title: "A grounded title" },
			video_path: "video/video.mp4",
		});
		fs.writeFileSync(
			path.join(runDir, "video/video.mp4"),
			"verified output bytes",
		);
		fs.writeJsonSync(path.join(runDir, "publish/state.json"), {
			phase: "VERIFIED",
			video_id: "video-abc",
		});
		fs.writeJsonSync(path.join(runDir, "publish/receipt.json"), {
			youtube: {
				video_id: "video-abc",
				published_at: "2026-12-02T00:11:00.000Z",
			},
		});

		const dbFile = path.join(root, "evolution.db");
		const db = new Database(dbFile);
		db.exec(`
			CREATE TABLE runs (
				run_id TEXT PRIMARY KEY, started_at TEXT, ended_at TEXT,
				status TEXT NOT NULL, workflow_version TEXT NOT NULL,
				commit_hash TEXT NOT NULL, config_hash TEXT NOT NULL,
				input_hash TEXT NOT NULL, output_hash TEXT NOT NULL,
				published_video_id TEXT
			);
			CREATE TABLE strategy_genomes (
				id INTEGER PRIMARY KEY, run_id TEXT UNIQUE, audience_state TEXT,
				target_state TEXT, intro_type TEXT NOT NULL, hook_pattern TEXT NOT NULL,
				narrative_weapon TEXT NOT NULL, emotion_curve_json TEXT NOT NULL,
				cadence_profile TEXT NOT NULL, memory_anchor TEXT, memory_anchor_type TEXT,
				retention_hypothesis TEXT, genome_hash TEXT NOT NULL
			);
		`);
		db.close();

		const runId = "byosan_money/2026-12-02-daily-0700";
		await recordVerifiedEvolutionRun({
			bucket: "byosan_money",
			runId,
			runDir,
			videoId: "video-abc",
			dbFile,
		});
		fs.ensureDirSync(path.join(runDir, "shorts"));
		fs.writeJsonSync(path.join(runDir, "shorts/publish_state.json"), {
			phase: "VERIFIED",
			short_video_id: "short-old",
			crosslink_full_episode: true,
		});
		recordVerifiedShortRun({
			runId,
			runDir,
			shortVideoId: "short-old",
			dbFile,
		});
		fs.writeJsonSync(path.join(runDir, "shorts/publish_state.json"), {
			phase: "VERIFIED",
			short_video_id: "short-new",
			crosslink_full_episode: true,
			superseded_short_video_ids: ["short-old"],
		});
		recordVerifiedShortRun({
			runId,
			runDir,
			shortVideoId: "short-new",
			dbFile,
		});
		const result = new Database(dbFile, { readonly: true });
		try {
			expect(
				result
					.query(
						"SELECT status, published_video_id, published_short_video_id FROM runs",
					)
					.get(),
			).toEqual({
				status: "SUCCESS",
				published_video_id: "video-abc",
				published_short_video_id: "short-new",
			});
			expect(
				result
					.query(
						"SELECT intro_type, hook_pattern, genome_hash FROM strategy_genomes",
					)
					.get(),
			).toMatchObject({
				intro_type: "question_hook",
				hook_pattern: "A first opening question?",
			});
		} finally {
			result.close();
		}
	});
});
