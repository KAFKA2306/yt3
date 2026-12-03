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
	const parts = new Intl.DateTimeFormat("en", {
		timeZone: timezone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(now);
	const part = (type: "year" | "month" | "day") =>
		parts.find((item) => item.type === type)?.value;
	const year = part("year");
	const month = part("month");
	const day = part("day");
	if (!year || !month || !day) {
		throw new Error(`Could not resolve calendar date for timezone ${timezone}`);
	}
	return `${year}-${month}-${day}`;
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

function byosanDailyRunNamesForDate(root: string, date: string): string[] {
	const bucketDir = path.join(root, "runs", DOMAIN_ID);
	if (!fs.existsSync(bucketDir)) return [];
	const prefix = `${date}-daily`;
	return fs
		.readdirSync(bucketDir)
		.filter((name) => {
			if (!name.startsWith(prefix)) return false;
			if (name === prefix) return true;
			const suffix = name.slice(prefix.length);
			return suffix.startsWith("-") && /^\d{4}$/.test(suffix.slice(1));
		})
		.sort()
		.reverse();
}

function findVerifiedDailyRunForDate(
	root: string,
	date: string,
): ReturnType<typeof findPublishedByosanRunForDate> {
	for (const runName of byosanDailyRunNamesForDate(root, date)) {
		const evidence = findPublishedByosanRunForDate(root, runName);
		if (evidence?.verified) return evidence;
	}
	return null;
}

function hasVerifiedDailyShortDelivery(
	root: string,
	runId: string,
	videoId: string,
): boolean {
	const runDir = path.join(root, "runs", runId);
	const fullStatePath = path.join(runDir, "publish", "state.json");
	const shortStatePath = path.join(runDir, "shorts", "publish_state.json");
	if (!fs.existsSync(fullStatePath) || !fs.existsSync(shortStatePath)) {
		return false;
	}
	try {
		const fullState = fs.readJsonSync(fullStatePath) as Record<string, unknown>;
		const shortState = fs.readJsonSync(shortStatePath) as Record<
			string,
			unknown
		>;
		return (
			fullState.phase === "VERIFIED" &&
			fullState.video_id === videoId &&
			fullState.observed_visibility === "public" &&
			shortState.phase === "VERIFIED" &&
			shortState.main_video_id === videoId &&
			typeof shortState.short_video_id === "string" &&
			shortState.crosslink_full_episode === true
		);
	} catch {
		return false;
	}
}

function hasUnresolvedPublishIntent(root: string, runId: string): boolean {
	const publishDir = path.join(root, "runs", runId, "publish");
	if (
		fs.existsSync(path.join(publishDir, "upload_intent.json")) ||
		fs.existsSync(path.join(publishDir, "receipt.json"))
	) {
		return true;
	}
	const statePath = path.join(publishDir, "state.json");
	if (!fs.existsSync(statePath)) return false;
	const state = fs.readJsonSync(statePath) as Record<string, unknown>;
	return state.phase !== "NOT_STARTED";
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
	console.log(
		`BYOSAN_PUBLISH_START date=${date} timezone=${deps.timezone} at=${deps.now.toISOString()}`,
	);
	if (date < deps.resumeDate) {
		console.log(
			`BYOSAN_PUBLISH_SKIPPED reason=before_resume_date date=${date} resume_date=${deps.resumeDate}`,
		);
		return;
	}
	const queuedPackage = selectReadyPackage(deps.root, DOMAIN_ID, date);
	const queuedRunId = queuedPackage?.run_id;
	const priorVerifiedRun = queuedRunId
		? findPublishedByosanRunForDate(deps.root, queuedRunId.split("/")[1] ?? "")
		: findVerifiedDailyRunForDate(deps.root, date);
	const runId =
		queuedRunId ??
		priorVerifiedRun?.runId ??
		(() => {
			const latestRunName = byosanDailyRunNamesForDate(deps.root, date)[0];
			return latestRunName
				? `${DOMAIN_ID}/${latestRunName}`
				: `${DOMAIN_ID}/${date}-daily-${tokyoClock(deps.now, deps.timezone)}`;
		})();
	const runName = runId.split("/")[1] ?? "";
	const suffix = runName.slice(`${date}-daily`.length);
	process.env.BYOSAN_SUFFIX = suffix;

	const file = recordFile(deps.root, runId);
	const existingRecord = fs.existsSync(file)
		? ReadyRecordSchema.parse(fs.readJsonSync(file))
		: null;
	const publicationEvidence = findPublishedByosanRunForDate(deps.root, runName);
	const retryingVerifiedFullUpload = Boolean(
		publicationEvidence?.runId === runId && publicationEvidence.verified,
	);
	const retryingBeforeUploadIntent = Boolean(
		existingRecord?.status === "PUBLISH_ATTEMPTED" &&
			!hasUnresolvedPublishIntent(deps.root, runId),
	);
	if (retryingBeforeUploadIntent) {
		console.log(
			`BYOSAN_PUBLISH_RETRYING_NO_UPLOAD_INTENT date=${date} run=${runId}`,
		);
	}
	if (
		retryingVerifiedFullUpload &&
		publicationEvidence?.videoId &&
		hasVerifiedDailyShortDelivery(deps.root, runId, publicationEvidence.videoId)
	) {
		writeRecord(file, {
			run_id: runId,
			status: "PUBLISHED",
			publish_command: `task ${publishArgs(runId).join(" ")}`,
			recorded_at: deps.now.toISOString(),
		});
		if (queuedPackage) consumeReadyPackage(deps.root, runId);
		console.log(
			`BYOSAN_PUBLISH_SKIPPED reason=verified_daily_full_and_short_already_published date=${date} run=${runId} VIDEO_ID=${publicationEvidence.videoId}`,
		);
		return;
	}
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
				: retryingVerifiedFullUpload
					? {
							run_id: runId,
							status: "PUBLISH_ATTEMPTED" as const,
							recorded_at: deps.now.toISOString(),
						}
					: prepareRun(deps, date, runId, file);
	if (queuedPackage && !existingRecord) writeRecord(file, record);
	if (
		record.status !== "READY" &&
		!retryingVerifiedFullUpload &&
		!retryingBeforeUploadIntent
	) {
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
	const evidence = findPublishedByosanRunForDate(deps.root, runName);
	if (!evidence?.verified || evidence.runId !== runId) {
		throw new Error(
			`PUBLISH_EVIDENCE_INCOMPLETE: ${runId} ${evidence?.reason ?? "missing_receipt"}`,
		);
	}
	if (
		!evidence.videoId ||
		!hasVerifiedDailyShortDelivery(deps.root, runId, evidence.videoId)
	) {
		throw new Error(`PUBLISH_SHORT_EVIDENCE_INCOMPLETE: ${runId}`);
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
