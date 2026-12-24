import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import {
	assertObjectiveMediaPublication,
	type ObjectiveQaInput,
} from "../src/domain/objective_qa_gate.js";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yt3-objective-qa-"));
/** Each assertion writes its audit beside the media, as the publish path does. */
function assertObjective(input: ObjectiveQaInput) {
	return assertObjectiveMediaPublication(
		input,
		path.join(tempDir, `${path.basename(input.videoPath)}.objective_qa.json`),
	);
}
const passFile = path.join(tempDir, "pass.mp4");
const silentIntroFile = path.join(tempDir, "silent-intro.mp4");
const yawaOpeningGapFile = path.join(tempDir, "yawa-opening-gap.mp4");
const loudFile = path.join(tempDir, "loud.mp4");
const compilationFile = path.join(tempDir, "multi-segment-compilation.mp4");
const nativeShortFile = path.join(tempDir, "native-short-full-fill.mp4");
const insetShortFile = path.join(tempDir, "native-size-inset-short.mp4");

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

function createMasteredCompilation(output: string): void {
	const result = spawnSync(
		"ffmpeg",
		[
			"-y",
			"-hide_banner",
			"-loglevel",
			"error",
			"-f",
			"lavfi",
			"-i",
			"testsrc2=s=1920x1080:r=2:d=30",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=440:sample_rate=48000:duration=10",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=554:sample_rate=48000:duration=10",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=660:sample_rate=48000:duration=10",
			"-filter_complex",
			"[1:a]volume=6[a0];[2:a]volume=6[a1];[3:a]volume=6[a2];[a0][a1][a2]concat=n=3:v=0:a=1,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,loudnorm=I=-14:TP=-2:LRA=11[master]",
			"-map",
			"0:v:0",
			"-map",
			"[master]",
			"-t",
			"30",
			"-c:v",
			"libx264",
			"-preset",
			"ultrafast",
			"-c:a",
			"aac",
			"-b:a",
			"256k",
			"-shortest",
			output,
		],
		{ encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
	);
	if (result.error) throw result.error;
	if (result.status !== 0)
		throw new Error(
			`Failed to create mastered compilation fixture: ${result.stderr}`,
		);
}

function createShortFixture(output: string, inset: boolean): void {
	const args = ["-y", "-hide_banner", "-loglevel", "error"];
	if (inset) {
		args.push(
			"-f",
			"lavfi",
			"-i",
			"color=c=black:s=1080x1920:r=2:d=30",
			"-f",
			"lavfi",
			"-i",
			"testsrc2=s=760x428:r=2:d=30",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=440:sample_rate=48000:duration=30",
			"-filter_complex",
			"[0:v][1:v]overlay=(W-w)/2:(H-h)/2[v]",
			"-map",
			"[v]",
			"-map",
			"2:a:0",
		);
	} else {
		args.push(
			"-f",
			"lavfi",
			"-i",
			"testsrc2=s=1080x1920:r=2:d=30",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=440:sample_rate=48000:duration=30",
			"-map",
			"0:v:0",
			"-map",
			"1:a:0",
		);
	}
	args.push(
		"-c:v",
		"libx264",
		"-preset",
		"ultrafast",
		"-pix_fmt",
		"yuv420p",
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
		throw new Error(`Failed to create Short fixture: ${result.stderr}`);
}

beforeAll(() => {
	createMedia(passFile);
	createMedia(silentIntroFile, "silent-intro");
	createMedia(yawaOpeningGapFile, "opening-gap");
	createMedia(loudFile, "volume=20");
	createMasteredCompilation(compilationFile);
	createShortFixture(nativeShortFile, false);
	createShortFixture(insetShortFile, true);
}, 15_000);

afterAll(() => fs.rmSync(tempDir, { recursive: true, force: true }));

describe("objective media gate integration", () => {
	const input = {
		domain: "humanity_observatory" as const,
		metadata: { title: "夜の歌", description: "オリジナル曲" },
	};
	test("probes compliant audio and video and allows the upload", () => {
		const { metrics } = assertObjective({
			...input,
			videoPath: passFile,
		});
		expect(metrics.width).toBe(1920);
		expect(metrics.height).toBe(1080);
		expect(metrics.duration).toBeGreaterThanOrEqual(30);
		expect(metrics.lufs).toBeGreaterThan(-40);
	});
	test("records an initial dead-air segment in encoded media without blocking the upload", () => {
		const audit = assertObjective({ ...input, videoPath: silentIntroFile });
		expect(audit.status).toBe("PASS_WITH_FINDINGS");
		expect(audit.issues).toEqual([]);
		expect(audit.quality_findings.map((issue) => issue.code)).toContain(
			"initial_silence",
		);
		const record = fs.readJsonSync(
			path.join(tempDir, "silent-intro.mp4.objective_qa.json"),
		) as { status: string; quality_findings: Array<{ code: string }> };
		expect(record.status).toBe("PASS_WITH_FINDINGS");
		expect(record.quality_findings.map((issue) => issue.code)).toContain(
			"initial_silence",
		);
	});
	test("records a Yawa empty gap in the first ten seconds as a quality finding", () => {
		const audit = assertObjective({
			...input,
			domain: "yawa_archive",
			videoPath: yawaOpeningGapFile,
		});
		expect(audit.quality_findings.map((issue) => issue.code)).toContain(
			"yawa_opening_silence",
		);
	});
	test("records an encoded audio level above the true-peak limit without blocking", () => {
		const audit = assertObjective({ ...input, videoPath: loudFile });
		expect(audit.issues).toEqual([]);
		expect(
			audit.quality_findings.some((issue) =>
				/true_peak|audio_too_loud/.test(issue.code),
			),
		).toBe(true);
	});
	test("keeps a multi-segment compilation below the -1.0 dBTP target after mastering", () => {
		const { metrics } = assertObjective({
			...input,
			videoPath: compilationFile,
		});
		expect(metrics.truePeakDbtp).toBeLessThanOrEqual(-1.0);
	});
	test("measures full-frame 30-second Shorts fill and rejects an inset inside a 1080x1920 canvas", () => {
		const shortInput = {
			domain: "humanity_observatory" as const,
			metadata: { title: "夜の短編", description: "本編の縦型短編" },
			short: true,
			captionLayout: {
				text_bounds: { x: 80, y: 800, width: 812, height: 220 },
				additional_bounds: [{ x: 80, y: 232, width: 812, height: 116 }],
				layout_contract: { text_layout_verified: true },
			},
		};
		const { metrics } = assertObjective({
			...shortInput,
			videoPath: nativeShortFile,
		});
		expect(metrics.canvasUtilizationRatio).toBeGreaterThanOrEqual(0.95);
		expect(() =>
			assertObjective({
				...shortInput,
				videoPath: insetShortFile,
			}),
		).toThrow(/short_letterbox_or_low_fill/);
		const record = fs.readJsonSync(
			path.join(tempDir, "native-size-inset-short.mp4.objective_qa.json"),
		) as { status: string; issues: Array<{ code: string; kind: string }> };
		expect(record.status).toBe("BLOCKED");
		expect(record.issues).toContainEqual(
			expect.objectContaining({
				code: "short_letterbox_or_low_fill",
				kind: "structural",
			}),
		);
	});
});
