import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import { assertObjectiveMediaPublication } from "../src/domain/objective_qa_gate.js";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yt3-objective-qa-"));
const passFile = path.join(tempDir, "pass.mp4");
const silentIntroFile = path.join(tempDir, "silent-intro.mp4");
const yawaOpeningGapFile = path.join(tempDir, "yawa-opening-gap.mp4");
const loudFile = path.join(tempDir, "loud.mp4");

function createMedia(output: string, audioFilter?: string): void {
	const args = [
		"-y",
		"-hide_banner",
		"-loglevel",
		"error",
		"-f",
		"lavfi",
		"-i",
		"color=c=blue:s=1920x1080:r=2:d=30",
	];
	if (audioFilter === "silent-intro" || audioFilter === "opening-gap") {
		if (audioFilter === "opening-gap") {
			args.push(
				"-f",
				"lavfi",
				"-i",
				"sine=frequency=440:sample_rate=48000:duration=4",
				"-f",
				"lavfi",
				"-i",
				"anullsrc=r=48000:cl=stereo:d=3",
				"-f",
				"lavfi",
				"-i",
				"sine=frequency=440:sample_rate=48000:duration=23",
				"-filter_complex",
				"[1:a][2:a][3:a]concat=n=3:v=0:a=1[a]",
				"-map",
				"0:v:0",
				"-map",
				"[a]",
			);
		} else {
			args.push("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=4");
			args.push(
				"-f",
				"lavfi",
				"-i",
				"sine=frequency=440:sample_rate=48000:duration=26",
			);
			args.push(
				"-filter_complex",
				"[1:a][2:a]concat=n=2:v=0:a=1[a]",
				"-map",
				"0:v:0",
				"-map",
				"[a]",
			);
		}
	} else {
		args.push(
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=440:sample_rate=48000:duration=30",
		);
		if (audioFilter) args.push("-af", audioFilter);
	}
	args.push("-vf", "format=yuv420p");
	args.push(
		"-c:v",
		"libx264",
		"-preset",
		"ultrafast",
		"-c:a",
		"aac",
		"-shortest",
		output,
	);
	const result = spawnSync("ffmpeg", args, {
		encoding: "utf8",
		maxBuffer: 4 * 1024 * 1024,
	});
	if (result.error) throw result.error;
	if (result.status !== 0)
		throw new Error(`Failed to create fixture media: ${result.stderr}`);
}

beforeAll(() => {
	createMedia(passFile);
	createMedia(silentIntroFile, "silent-intro");
	createMedia(yawaOpeningGapFile, "opening-gap");
	createMedia(loudFile, "volume=20");
});

afterAll(() => fs.rmSync(tempDir, { recursive: true, force: true }));

describe("objective media gate integration", () => {
	const input = {
		domain: "humanity_observatory" as const,
		metadata: { title: "夜の歌", description: "オリジナル曲" },
	};
	test("probes compliant audio and video and allows the upload", () => {
		const metrics = assertObjectiveMediaPublication({
			...input,
			videoPath: passFile,
		});
		expect(metrics.width).toBe(1920);
		expect(metrics.height).toBe(1080);
		expect(metrics.duration).toBeGreaterThanOrEqual(30);
		expect(metrics.lufs).toBeGreaterThan(-40);
	});
	test("detects and blocks an initial dead-air segment in encoded media", () => {
		expect(() =>
			assertObjectiveMediaPublication({ ...input, videoPath: silentIntroFile }),
		).toThrow("initial_silence");
	});
	test("detects and blocks a Yawa empty gap in the first ten seconds", () => {
		expect(() =>
			assertObjectiveMediaPublication({
				...input,
				domain: "yawa_archive",
				videoPath: yawaOpeningGapFile,
			}),
		).toThrow("yawa_opening_silence");
	});
	test("detects and blocks an encoded audio level above the true-peak limit", () => {
		expect(() =>
			assertObjectiveMediaPublication({ ...input, videoPath: loudFile }),
		).toThrow(/true_peak|audio_too_loud/);
	});
});
