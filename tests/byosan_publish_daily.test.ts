import { afterEach, describe, expect, test } from "bun:test";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import {
	type PublishDailyDeps,
	runByosanPublishDaily,
	type TaskResult,
	tokyoDate,
} from "../src/scripts/byosan_publish_daily.js";

const RUN_ID = "byosan_money/2026-10-13-daily-0100";
const CHANNEL_ID = "UCYtjO-PYBfdG3MuPLXfhA-Q";
const NOW_JST_NEXT_DAY = new Date("2026-10-12T16:00:00Z");
const tempRoots: string[] = [];

afterEach(async () => {
	await Promise.all(tempRoots.splice(0).map((root) => fs.remove(root)));
});

async function makeRoot(): Promise<string> {
	const root = await fs.mkdtemp(
		path.join(os.tmpdir(), "byosan-publish-daily-test-"),
	);
	tempRoots.push(root);
	writeByosanConfig(root);
	return root;
}

function writeByosanConfig(root: string): void {
	fs.outputFileSync(
		path.join(root, "config/domains/byosan_money.yaml"),
		"prompts:\n  research: {}\ndiscovery: {}\nexplain: {}\nllm: {}\n",
	);
}

function publishDir(root: string): string {
	return path.join(root, "runs", RUN_ID, "publish");
}

function readyRecord(root: string): { status: string } {
	return fs.readJsonSync(path.join(publishDir(root), "ready.json"));
}

function preparedOutput(): string {
	return [
		`PUBLISH_READY_RUN=${RUN_ID}`,
		`PUBLISH_COMMAND=task publish PROFILE=byosan -- ${RUN_ID}`,
	].join("\n");
}

function writeReceipt(root: string, withAttestations = true): void {
	fs.outputJsonSync(path.join(publishDir(root), "receipt.json"), {
		youtube: {
			status: "uploaded",
			video_id: "vid123",
			channel_id: CHANNEL_ID,
			privacy_status: "public",
		},
	});
	if (!withAttestations) return;
	fs.outputJsonSync(path.join(publishDir(root), "state.json"), {
		phase: "VERIFIED",
		video_id: "vid123",
		observed_visibility: "public",
	});
	fs.outputJsonSync(
		path.join(publishDir(root), "visibility_attestation.json"),
		{
			current_privacy_status: "public",
			channel_id: CHANNEL_ID,
		},
	);
	fs.outputJsonSync(path.join(publishDir(root), "thumbnail_attestation.json"), {
		api_update_status: "succeeded",
	});
	writeShortState(root, true);
}

function writeShortState(root: string, linked: boolean): void {
	fs.outputJsonSync(
		path.join(root, "runs", RUN_ID, "shorts/publish_state.json"),
		{
			phase: "VERIFIED",
			run_id: RUN_ID,
			main_video_id: "vid123",
			short_video_id: "short123",
			crosslink_full_episode: linked,
		},
	);
}

function deps(
	root: string,
	runTask: PublishDailyDeps["runTask"],
	overrides: Partial<PublishDailyDeps> = {},
): PublishDailyDeps {
	return {
		root,
		now: NOW_JST_NEXT_DAY,
		timezone: "Asia/Tokyo",
		resumeDate: "2026-10-13",
		publishApproved: true,
		runTask,
		...overrides,
	};
}

function recordingRunner(
	handle: (args: string[], root: string) => TaskResult,
	root: string,
): { calls: string[][]; runTask: PublishDailyDeps["runTask"] } {
	const calls: string[][] = [];
	return {
		calls,
		runTask: (args) => {
			calls.push(args);
			return handle(args, root);
		},
	};
}

describe("byosan daily publish", () => {
	test("uses the Asia/Tokyo calendar date for the explicit DATE", () => {
		expect(tokyoDate(NOW_JST_NEXT_DAY, "Asia/Tokyo")).toBe("2026-10-13");
	});

	test("publishes only after preparation emits both lines for the same run", () => {
		const root = fs.mkdtempSync(
			path.join(os.tmpdir(), "byosan-publish-daily-test-"),
		);
		tempRoots.push(root);
		writeByosanConfig(root);
		const runner = recordingRunner((args, dir) => {
			if (args[0] === "byosan:prepare")
				return { status: 0, output: preparedOutput() };
			writeReceipt(dir);
			return { status: 0, output: "" };
		}, root);

		runByosanPublishDaily(deps(root, runner.runTask));

		expect(runner.calls).toEqual([
			["byosan:prepare", "DATE=2026-10-13"],
			["publish", "PROFILE=byosan", "--", RUN_ID],
		]);
		expect(readyRecord(root).status).toBe("PUBLISHED");
	});

	test("skips a later same-date run when a daily full episode and linked Short are already verified", () => {
		const root = fs.mkdtempSync(
			path.join(os.tmpdir(), "byosan-publish-daily-test-"),
		);
		tempRoots.push(root);
		writeByosanConfig(root);
		writeReceipt(root);
		fs.outputJsonSync(path.join(publishDir(root), "ready.json"), {
			run_id: RUN_ID,
			status: "PUBLISH_ATTEMPTED",
			recorded_at: NOW_JST_NEXT_DAY.toISOString(),
		});
		const runner = recordingRunner(() => ({ status: 0, output: "" }), root);

		runByosanPublishDaily(
			deps(root, runner.runTask, {
				now: new Date("2026-10-12T17:00:00Z"),
			}),
		);

		expect(runner.calls).toEqual([]);
		expect(readyRecord(root).status).toBe("PUBLISHED");
	});

	test("reuses the verified daily run when a later failed slot exists", () => {
		const root = fs.mkdtempSync(
			path.join(os.tmpdir(), "byosan-publish-daily-test-"),
		);
		tempRoots.push(root);
		writeByosanConfig(root);
		writeReceipt(root);
		fs.outputJsonSync(path.join(publishDir(root), "ready.json"), {
			run_id: RUN_ID,
			status: "PUBLISHED",
			recorded_at: NOW_JST_NEXT_DAY.toISOString(),
		});
		fs.outputJsonSync(
			path.join(
				root,
				"runs/byosan_money/2026-10-13-daily-0200/publish/ready.json",
			),
			{
				run_id: "byosan_money/2026-10-13-daily-0200",
				status: "PREPARE_FAILED",
				reason: "prepare_status=201",
				recorded_at: NOW_JST_NEXT_DAY.toISOString(),
			},
		);
		const runner = recordingRunner(() => ({ status: 0, output: "" }), root);

		runByosanPublishDaily(deps(root, runner.runTask));

		expect(runner.calls).toEqual([]);
		expect(readyRecord(root).status).toBe("PUBLISHED");
	});

	test("does not let a prior-day verified daily run suppress today's slot", () => {
		const root = fs.mkdtempSync(
			path.join(os.tmpdir(), "byosan-publish-daily-test-"),
		);
		tempRoots.push(root);
		writeByosanConfig(root);
		const priorRun = "byosan_money/2026-10-12-daily-2300";
		const priorDir = path.join(root, "runs", priorRun);
		fs.outputJsonSync(path.join(priorDir, "publish/receipt.json"), {
			youtube: {
				status: "uploaded",
				video_id: "prior-video",
				channel_id: CHANNEL_ID,
				privacy_status: "public",
			},
		});
		fs.outputJsonSync(path.join(priorDir, "publish/state.json"), {
			phase: "VERIFIED",
			video_id: "prior-video",
			observed_visibility: "public",
		});
		fs.outputJsonSync(
			path.join(priorDir, "publish/visibility_attestation.json"),
			{
				current_privacy_status: "public",
				channel_id: CHANNEL_ID,
			},
		);
		fs.outputJsonSync(
			path.join(priorDir, "publish/thumbnail_attestation.json"),
			{
				api_update_status: "succeeded",
			},
		);
		fs.outputJsonSync(path.join(priorDir, "shorts/publish_state.json"), {
			phase: "VERIFIED",
			main_video_id: "prior-video",
			short_video_id: "prior-short",
			crosslink_full_episode: true,
		});
		const runner = recordingRunner((args, dir) => {
			if (args[0] === "byosan:prepare")
				return { status: 0, output: preparedOutput() };
			writeReceipt(dir);
			return { status: 0, output: "" };
		}, root);

		runByosanPublishDaily(deps(root, runner.runTask));

		expect(runner.calls).toEqual([
			["byosan:prepare", "DATE=2026-10-13"],
			["publish", "PROFILE=byosan", "--", RUN_ID],
		]);
		expect(readyRecord(root).status).toBe("PUBLISHED");
	});

	test("does not publish when a required preparation line is missing", async () => {
		const root = await makeRoot();
		const runner = recordingRunner(
			() => ({
				status: 0,
				output: preparedOutput().replace(/^PUBLISH_COMMAND=.*$/m, ""),
			}),
			root,
		);

		expect(() => runByosanPublishDaily(deps(root, runner.runTask))).toThrow(
			"PREPARE_FAILED",
		);
		expect(runner.calls).toEqual([["byosan:prepare", "DATE=2026-10-13"]]);
		expect(readyRecord(root).status).toBe("PREPARE_FAILED");
	});

	test("does not publish when preparation fails", async () => {
		const root = await makeRoot();
		const runner = recordingRunner(() => ({ status: 1, output: "" }), root);

		expect(() => runByosanPublishDaily(deps(root, runner.runTask))).toThrow(
			"PREPARE_FAILED",
		);
		expect(runner.calls).toEqual([["byosan:prepare", "DATE=2026-10-13"]]);
	});

	test("re-prepares a same-date run after a recorded prepare failure", async () => {
		const root = await makeRoot();
		fs.outputJsonSync(path.join(publishDir(root), "ready.json"), {
			run_id: RUN_ID,
			status: "PREPARE_FAILED",
			reason: "prepare_status=201",
			recorded_at: NOW_JST_NEXT_DAY.toISOString(),
		});
		const runner = recordingRunner((args, dir) => {
			if (args[0] === "byosan:prepare")
				return { status: 0, output: preparedOutput() };
			writeReceipt(dir);
			return { status: 0, output: "" };
		}, root);

		runByosanPublishDaily(deps(root, runner.runTask));

		expect(runner.calls).toEqual([
			["byosan:prepare", "DATE=2026-10-13"],
			["publish", "PROFILE=byosan", "--", RUN_ID],
		]);
		expect(readyRecord(root).status).toBe("PUBLISHED");
	});

	test("records the prepare failure again when the same-date re-prepare fails", async () => {
		const root = await makeRoot();
		fs.outputJsonSync(path.join(publishDir(root), "ready.json"), {
			run_id: RUN_ID,
			status: "PREPARE_FAILED",
			reason: "prepare_status=201",
			recorded_at: NOW_JST_NEXT_DAY.toISOString(),
		});
		const runner = recordingRunner(() => ({ status: 1, output: "" }), root);

		expect(() => runByosanPublishDaily(deps(root, runner.runTask))).toThrow(
			"PREPARE_FAILED",
		);
		expect(runner.calls).toEqual([["byosan:prepare", "DATE=2026-10-13"]]);
		expect(readyRecord(root).status).toBe("PREPARE_FAILED");
	});

	test("blocks a same-date retry when an attempt has no verified public upload", async () => {
		{
			const root = await makeRoot();
			fs.outputJsonSync(path.join(publishDir(root), "ready.json"), {
				run_id: RUN_ID,
				status: "PUBLISH_ATTEMPTED",
				recorded_at: NOW_JST_NEXT_DAY.toISOString(),
			});
			fs.outputJsonSync(path.join(publishDir(root), "upload_intent.json"), {
				status: "insert_started",
			});
			const runner = recordingRunner(
				() => ({ status: 0, output: preparedOutput() }),
				root,
			);

			expect(() => runByosanPublishDaily(deps(root, runner.runTask))).toThrow(
				"SAME_DATE_RETRY_BLOCKED",
			);
			expect(runner.calls).toEqual([]);
		}
	});

	test("retries an attempted run when the prior publish failed before upload intent", async () => {
		const root = await makeRoot();
		fs.outputJsonSync(path.join(publishDir(root), "ready.json"), {
			run_id: RUN_ID,
			status: "PUBLISH_ATTEMPTED",
			recorded_at: NOW_JST_NEXT_DAY.toISOString(),
		});
		const runner = recordingRunner((args, dir) => {
			writeReceipt(dir);
			return { status: 0, output: "" };
		}, root);

		runByosanPublishDaily(deps(root, runner.runTask));

		expect(runner.calls).toEqual([["publish", "PROFILE=byosan", "--", RUN_ID]]);
		expect(readyRecord(root).status).toBe("PUBLISHED");
	});

	test("resumes an attempted run after full upload verification to retry its companion Short", async () => {
		const root = await makeRoot();
		fs.outputJsonSync(path.join(publishDir(root), "ready.json"), {
			run_id: RUN_ID,
			status: "PUBLISH_ATTEMPTED",
			recorded_at: NOW_JST_NEXT_DAY.toISOString(),
		});
		writeReceipt(root);
		writeShortState(root, false);
		const runner = recordingRunner(() => ({ status: 0, output: "" }), root);

		runner.runTask = (args) => {
			runner.calls.push(args);
			writeShortState(root, true);
			return { status: 0, output: "" };
		};
		runByosanPublishDaily(deps(root, runner.runTask));

		expect(runner.calls).toEqual([["publish", "PROFILE=byosan", "--", RUN_ID]]);
		expect(readyRecord(root).status).toBe("PUBLISHED");
	});

	test("blocks a same-date retry after completion was recorded as published", async () => {
		const root = await makeRoot();
		fs.outputJsonSync(path.join(publishDir(root), "ready.json"), {
			run_id: RUN_ID,
			status: "PUBLISHED",
			recorded_at: NOW_JST_NEXT_DAY.toISOString(),
		});
		const runner = recordingRunner(
			() => ({ status: 0, output: preparedOutput() }),
			root,
		);

		expect(() => runByosanPublishDaily(deps(root, runner.runTask))).toThrow(
			"SAME_DATE_RETRY_BLOCKED",
		);
		expect(runner.calls).toEqual([]);
	});

	test("holds publication without calling publish when publish_approved is false", async () => {
		const root = await makeRoot();
		const runner = recordingRunner(
			() => ({ status: 0, output: preparedOutput() }),
			root,
		);

		runByosanPublishDaily(
			deps(root, runner.runTask, { publishApproved: false }),
		);

		expect(runner.calls).toEqual([["byosan:prepare", "DATE=2026-10-13"]]);
		expect(readyRecord(root).status).toBe("READY");
	});

	test("does not report success when the publish command leaves no verified receipt", async () => {
		const root = await makeRoot();
		const runner = recordingRunner(
			(args) =>
				args[0] === "byosan:prepare"
					? { status: 0, output: preparedOutput() }
					: { status: 0, output: "" },
			root,
		);

		expect(() => runByosanPublishDaily(deps(root, runner.runTask))).toThrow(
			"PUBLISH_EVIDENCE_INCOMPLETE",
		);
		expect(readyRecord(root).status).toBe("PUBLISH_ATTEMPTED");
	});

	test("does not prepare or publish dates before the resume date", async () => {
		const root = await makeRoot();
		const runner = recordingRunner(
			() => ({ status: 0, output: preparedOutput() }),
			root,
		);

		runByosanPublishDaily(
			deps(root, runner.runTask, {
				now: new Date("2026-10-12T02:00:00Z"),
			}),
		);

		expect(runner.calls).toEqual([]);
	});
});
