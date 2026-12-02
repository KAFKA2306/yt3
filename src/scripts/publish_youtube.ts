import path from "node:path";
import { PublishAgent } from "../domain/agents/publish.js";
import { syncRunIsolated } from "../domain/audio_syndication.js";
import { recordVerifiedEvolutionRun } from "../domain/evolution_tracking.js";
import { type AgentState, AgentStateSchema } from "../domain/types.js";
import { loadYouTubeProfileEnv } from "../domain/youtube_profiles.js";
import { AssetStore } from "../io/core.js";
import {
	classifyFailureMessage,
	resolveDailyLogPath,
	writeRunEvidence,
} from "../io/utils/stability.js";
import { publishShortForRun } from "./publish_short.js";

function canonicalRunId(rawRunId: string, bucket: string): string {
	const runId = rawRunId.includes("/") ? rawRunId : `${bucket}/${rawRunId}`;
	const [domain, name, ...rest] = runId.split("/");
	if (domain !== bucket || !name || rest.length > 0) {
		throw new Error(
			`YouTube publish requires RUN_ID in '${bucket}/<run>' form; got '${rawRunId}'`,
		);
	}
	return runId;
}

async function main() {
	const profile = loadYouTubeProfileEnv();
	const rawRunId = process.env.RUN_ID || process.argv[2];
	if (!rawRunId) {
		throw new Error(
			`RUN_ID is required for publish profile '${profile.profileName}'`,
		);
	}
	const runId = canonicalRunId(rawRunId, profile.bucket);
	const publishVideoPath = process.argv[3]?.trim() || undefined;
	const store = new AssetStore(runId);
	const state = AgentStateSchema.passthrough().parse(
		store.loadState(),
	) as AgentState;
	if (publishVideoPath) state.publish_video_path = publishVideoPath;

	try {
		const results = await new PublishAgent(store).run(state);
		writeRunEvidence(store.runDir, {
			run_id: runId,
			bucket: profile.bucket,
			status: "SUCCESS",
			disposition: "success",
			log_path: resolveDailyLogPath(runId),
			evidence_paths: [
				path.join(store.runDir, "state.json"),
				path.join(store.runDir, "publish", "state.json"),
				path.join(store.runDir, "publish", "receipt.json"),
			],
			artifact_paths: [
				publishVideoPath || state.publish_video_path || state.video_path || "",
			].filter(Boolean),
			note: `YouTube publication verified for profile ${profile.profileName}; video_id=${results.youtube?.video_id ?? "none"}.`,
		});
		const product =
			profile.profileName === "byosan" ||
			profile.profileName === "yawa" ||
			profile.profileName === "humanity"
				? profile.profileName
				: undefined;
		if (product && results.youtube?.video_id) {
			try {
				await recordVerifiedEvolutionRun({
					bucket: profile.bucket,
					runId,
					runDir: store.runDir,
					videoId: results.youtube.video_id,
				});
				console.log(`[EVOLUTION_TRACKING] recorded run=${runId}`);
			} catch (trackingError) {
				console.warn(
					`[EVOLUTION_TRACKING_UNAVAILABLE] run=${runId} error=${trackingError instanceof Error ? trackingError.message : String(trackingError)}`,
				);
			}
			if (results.youtube.privacy_status === "public") {
				try {
					await publishShortForRun({
						profileName: product,
						runId,
						runDir: store.runDir,
						mainVideoId: results.youtube.video_id,
					});
				} catch (shortError) {
					console.warn(
						`[SHORTS_UNAVAILABLE] full episode remains VERIFIED; run=${runId} error=${shortError instanceof Error ? shortError.message : String(shortError)}`,
					);
				}
			} else {
				console.info(
					`[SHORTS_SKIPPED] full episode is not public; run=${runId} visibility=${results.youtube.privacy_status}`,
				);
			}
		}
		if (product) await syncRunIsolated(product, runId.split("/")[1] ?? runId);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const failure = classifyFailureMessage(message);
		writeRunEvidence(store.runDir, {
			run_id: runId,
			bucket: profile.bucket,
			status:
				failure.disposition === "blocked"
					? "PUBLISH_BLOCKED"
					: failure.disposition === "retryable"
						? "RETRYABLE"
						: failure.disposition === "pending"
							? "PENDING"
							: "FAILED",
			disposition: failure.disposition,
			log_path: resolveDailyLogPath(runId),
			evidence_paths: [
				path.join(store.runDir, "state.json"),
				path.join(store.runDir, "publish", "state.json"),
			].filter((candidate) => candidate.length > 0),
			artifact_paths: [
				publishVideoPath || state.publish_video_path || state.video_path || "",
			].filter(Boolean),
			failure,
			note: "YouTube publication failed.",
		});
		throw error;
	}
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
});
