import { spawnSync } from "node:child_process";
import path from "node:path";
import fs from "fs-extra";
import { z } from "zod";
import {
	consumeReadyPackage,
	selectReadyPackage,
} from "../domain/ready_package_queue.js";
import { loadConfig, ROOT } from "../io/core.js";
import { findPublishedByosanRunForDate } from "./byosan_daily.js";

const DOMAIN_ID = "byosan_money";
const PROFILE = "byosan";
const MAX_TASK_OUTPUT_BYTES = 1024 * 1024 * 512;

export type TaskResult = { status: number; output: string };
export type TaskRunner = (args: string[]) => TaskResult;

export type PreparedRun = {
	runId: string;
	publishCommand: string;
};

const ReadyRecordSchema = z.object({
	run_id: z.string(),
	status: z.enum(["PREPARE_FAILED", "READY", "PUBLISH_ATTEMPTED", "PUBLISHED"]),
	reason: z.string().optional(),
	publish_command: z.string().optional(),
	recorded_at: z.string(),
});
type ReadyRecord = z.infer<typeof ReadyRecordSchema>;

export type PublishDailyDeps = {
	root: string;
	now: Date;
	timezone: string;
	resumeDate: string;
	publishApproved: boolean;
	runTask: TaskRunner;
};

export function tokyoClock(now: Date, timezone: string): string {
	return new Intl.DateTimeFormat("en-GB", {
		timeZone: timezone,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	})
		.format(now)
		.replace(":", "");
}

export function tokyoDate(now: Date, timezone: string): string {
	return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(now);
}

function publishArgs(runId: string): string[] {
	return ["publish", `PROFILE=${PROFILE}`, "--", runId];
}

export function parsePreparedRun(
	output: string,
	runId: string,
): PreparedRun | null {
	const readyRun = output.match(/^PUBLISH_READY_RUN=(\S+)$/m);
	const publishCommand = output.match(/^PUBLISH_COMMAND=(.+)$/m);
	if (!readyRun || !publishCommand) return null;
	const expectedCommand = `task ${publishArgs(runId).join(" ")}`;
	if (readyRun[1] !== runId || publishCommand[1] !== expectedCommand) {
		return null;
	}
	return { runId, publishCommand: expectedCommand };
}

function recordFile(root: string, runId: string): string {
	return path.join(root, "runs", runId, "publish", "ready.json");
}

function writeRecord(file: string, record: ReadyRecord): void {
	fs.outputJsonSync(file, record, { spaces: 2 });
}

function prepareRun(
	deps: PublishDailyDeps,
	date: string,
	runId: string,
	file: string,
): ReadyRecord {
	const prepared = deps.runTask(["byosan:prepare", `DATE=${date}`]);
	const evidence =
		prepared.status === 0 ? parsePreparedRun(prepared.output, runId) : null;
	const recordedAt = deps.now.toISOString();
	if (!evidence) {
		const reason =
			prepared.status === 0
				? "prepare_output_incomplete"
				: `prepare_status=${prepared.status}`;
		writeRecord(file, {
			run_id: runId,
			status: "PREPARE_FAILED",
			reason,
			recorded_at: recordedAt,
		});
		throw new Error(`PREPARE_FAILED: ${runId} ${reason}`);
	}
	const record: ReadyRecord = {
		run_id: runId,
		status: "READY",
		publish_command: evidence.publishCommand,
		recorded_at: recordedAt,
	};
	writeRecord(file, record);
	return record;
}

export function runByosanPublishDaily(deps: PublishDailyDeps): void {
	const date = tokyoDate(deps.now, deps.timezone);
	if (date < deps.resumeDate) {
		console.log(
			`BYOSAN_PUBLISH_SKIPPED_BEFORE_RESUME date=${date} resume_date=${deps.resumeDate}`,
		);
		return;
	}
	const queuedPackage = selectReadyPackage(deps.root, DOMAIN_ID, date);
	const suffix = queuedPackage
		? (queuedPackage.run_id.split("/")[1]?.slice(`${date}-daily`.length) ?? "")
		: `-${tokyoClock(deps.now, deps.timezone)}`;
	const runId = queuedPackage?.run_id ?? `${DOMAIN_ID}/${date}-daily${suffix}`;
	process.env.BYOSAN_SUFFIX = suffix;

	const file = recordFile(deps.root, runId);
	const existingRecord = fs.existsSync(file)
		? ReadyRecordSchema.parse(fs.readJsonSync(file))
		: null;
	const attemptedPublication =
		existingRecord?.status === "PUBLISH_ATTEMPTED"
			? findPublishedByosanRunForDate(deps.root, `${date}-daily${suffix}`)
			: null;
	const retryingVerifiedFullUpload =
		attemptedPublication?.runId === runId && attemptedPublication.verified;
	// PREPARE_FAILED means nothing was published, so a same-date retry re-prepares.
	const record =
		existingRecord && existingRecord.status !== "PREPARE_FAILED"
			? existingRecord
			: queuedPackage
				? {
						run_id: runId,
						status: "READY" as const,
						publish_command: `task ${publishArgs(runId).join(" ")}`,
						recorded_at: deps.now.toISOString(),
					}
				: prepareRun(deps, date, runId, file);
	if (queuedPackage && !existingRecord) writeRecord(file, record);
	if (record.status !== "READY" && !retryingVerifiedFullUpload) {
		throw new Error(
			`SAME_DATE_RETRY_BLOCKED: ${runId} status=${record.status} reason=${record.reason ?? "none"}`,
		);
	}
	if (!deps.publishApproved) {
		console.log(`PUBLISH_HELD run=${runId} publish_approved=false`);
		return;
	}

	writeRecord(file, {
		...record,
		status: "PUBLISH_ATTEMPTED",
		recorded_at: deps.now.toISOString(),
	});
	const published = deps.runTask(publishArgs(runId));
	if (published.status !== 0) {
		throw new Error(
			`PUBLISH_FAILED: ${runId} status=${published.status} record=PUBLISH_ATTEMPTED`,
		);
	}
	const evidence = findPublishedByosanRunForDate(
		deps.root,
		`${date}-daily${suffix}`,
	);
	if (!evidence?.verified || evidence.runId !== runId) {
		throw new Error(
			`PUBLISH_EVIDENCE_INCOMPLETE: ${runId} ${evidence?.reason ?? "missing_receipt"}`,
		);
	}
	writeRecord(file, {
		...record,
		status: "PUBLISHED",
		recorded_at: deps.now.toISOString(),
	});
	if (queuedPackage) consumeReadyPackage(deps.root, runId);
	console.log(
		`BYOSAN_PUBLISH_PASS=${runId} VIDEO_ID=${evidence.videoId ?? "unknown"}`,
	);
}

const runTask: TaskRunner = (args) => {
	const result = spawnSync("task", args, {
		cwd: ROOT,
		env: process.env,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "inherit"],
		maxBuffer: MAX_TASK_OUTPUT_BYTES,
	});
	process.stdout.write(result.stdout);
	return { status: result.status ?? 1, output: result.stdout };
};

if (import.meta.main) {
	const policy = loadConfig(DOMAIN_ID).daily_publish;
	if (!policy) throw new Error(`DAILY_PUBLISH_POLICY_MISSING: ${DOMAIN_ID}`);
	runByosanPublishDaily({
		root: ROOT,
		now: new Date(),
		timezone: policy.timezone,
		resumeDate: policy.resume_date,
		publishApproved: policy.publish_approved,
		runTask,
	});
}
