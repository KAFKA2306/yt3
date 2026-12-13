import { Database } from "bun:sqlite";
import path from "node:path";
import fs from "fs-extra";
import { writeByosanPerformanceSummary } from "../domain/byosan/performance.js";
import { writePerformanceFeedbackSummaries } from "../domain/performance_feedback.js";
import {
	analyticsAuthorizationCutoff,
	MAX_AUTHORIZATION_AGE_DAYS,
} from "../domain/youtube_analytics_policy.js";
import {
	discoverVideos,
	ensureTrafficSourceAnalyticsTable,
	purgeChannelYppSnapshots,
	purgeTrafficSourceAnalytics,
} from "./ingest_youtube_analytics.js";
import {
	ingestReachReports,
	purgeReachAnalyticsPastAuthorizationDeadline,
} from "./ingest_youtube_reporting_reach.js";

const DEFAULT_DB_FILE = "db/evolution.db";
const REACH_REQUIRED_SCOPE =
	"https://www.googleapis.com/auth/yt-analytics.readonly";

export type ReachSkipReason = "insufficient_scope" | "job_not_configured";

export function classifyReachSkipReason(
	error: unknown,
): ReachSkipReason | null {
	const detail = error instanceof Error ? error.message : String(error ?? "");
	if (
		/insufficient authentication scopes|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficientPermissions/i.test(
			detail,
		)
	) {
		return "insufficient_scope";
	}
	if (/No active channel_reach_basic_a1 job for /i.test(detail)) {
		return "job_not_configured";
	}
	return null;
}

export function purgeAnalyticsPastAuthorizationDeadline(
	db: Database,
	baseDir = process.cwd(),
	now = new Date(),
	maxAgeDays = MAX_AUTHORIZATION_AGE_DAYS,
): number {
	ensureTrafficSourceAnalyticsTable(db);
	const reachPurged = purgeReachAnalyticsPastAuthorizationDeadline(
		db,
		now,
		maxAgeDays,
	);
	const yppPurged = purgeChannelYppSnapshots(db, now, maxAgeDays);
	const cutoff = analyticsAuthorizationCutoff(now, maxAgeDays)
		.toISOString()
		.replace("T", " ")
		.replace("Z", "");
	const stale = db
		.query(
			"SELECT video_id, age_window FROM youtube_analytics WHERE recorded_at < ?",
		)
		.all(cutoff) as Array<{ video_id: string; age_window: string }>;
	if (stale.length === 0) return reachPurged + yppPurged;

	const runByVideoId = new Map(
		discoverVideos(baseDir).map((video) => [video.videoId, video.runDir]),
	);
	const remove = db.prepare(
		"DELETE FROM youtube_analytics WHERE video_id = ? AND age_window = ?",
	);
	for (const row of stale) {
		remove.run(row.video_id, row.age_window);
		purgeTrafficSourceAnalytics(db, row.video_id, row.age_window);
		const runDir = runByVideoId.get(row.video_id);
		if (runDir) {
			fs.removeSync(path.join(runDir, "analytics", `${row.age_window}.json`));
		}
	}
	return stale.length + reachPurged + yppPurged;
}

async function main() {
	const db = new Database(DEFAULT_DB_FILE);
	try {
		const purged = purgeAnalyticsPastAuthorizationDeadline(db);
		if (purged > 0) {
			console.log(
				`Purged ${purged} analytics record(s) older than ${MAX_AUTHORIZATION_AGE_DAYS} days before authorization refresh.`,
			);
		}
	} finally {
		db.close();
	}

	const child = Bun.spawn(["bun", "src/scripts/ingest_youtube_analytics.ts"], {
		cwd: process.cwd(),
		stdout: "inherit",
		stderr: "inherit",
	});
	const exitCode = await child.exited;
	if (exitCode !== 0) {
		throw new Error(
			`YouTube Analytics refresh failed with exit code ${exitCode}`,
		);
	}
	const reachOk: string[] = [];
	const reachSkipped: Array<{ profile: string; reason: ReachSkipReason }> = [];
	const reachFailures: string[] = [];
	for (const profile of ["byosan", "yawa", "humanity"] as const) {
		try {
			await ingestReachReports(profile);
			reachOk.push(profile);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			const skipReason = classifyReachSkipReason(error);
			if (skipReason === "insufficient_scope") {
				reachSkipped.push({ profile, reason: skipReason });
				console.warn(
					`[REACH_SKIPPED_INSUFFICIENT_SCOPE] profile=${profile} required_scope=${REACH_REQUIRED_SCOPE} action="task auth PROFILE=${profile} && task analytics:reach:setup PROFILE=${profile}" detail=${detail}`,
				);
			} else if (skipReason === "job_not_configured") {
				reachSkipped.push({ profile, reason: skipReason });
				console.warn(
					`[REACH_SKIPPED_JOB_NOT_CONFIGURED] profile=${profile} action="task analytics:reach:setup PROFILE=${profile}" detail=${detail}`,
				);
			} else {
				reachFailures.push(`${profile}: ${detail}`);
				console.error(
					`[REACH_API_UNAVAILABLE] profile=${profile} error=${detail}`,
				);
			}
		}
	}
	console.log(
		`YouTube Reporting reach summary: ok=${reachOk.length} skipped=${reachSkipped.length} failed=${reachFailures.length}${
			reachSkipped.length > 0
				? ` skipped_profiles=${reachSkipped.map((entry) => `${entry.profile}:${entry.reason}`).join(",")}`
				: ""
		}`,
	);
	const summary = writeByosanPerformanceSummary();
	const feedbackSummaries = writePerformanceFeedbackSummaries();
	console.log(
		`Byosan performance summary: status=${summary.status} samples=${summary.sampleCount} preferred_format=${summary.preferredFormat ?? "none"}`,
	);
	for (const [domain, feedback] of Object.entries(feedbackSummaries)) {
		console.log(
			`Zero-token performance summary: domain=${domain} status=${feedback?.status ?? "UNVERIFIED"} samples=${feedback?.sampleCount ?? 0}`,
		);
	}
	if (reachFailures.length > 0) {
		throw new Error(
			`YouTube Reporting reach ingestion failed for ${reachFailures.length} profile(s): ${reachFailures.join(" | ")}`,
		);
	}
}

if (import.meta.main) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	});
}
