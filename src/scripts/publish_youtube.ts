import path from "node:path";
import fs from "fs-extra";
import { google } from "googleapis";
import { PublishAgent } from "../domain/agents/publish.js";
import { syncRunIsolated } from "../domain/audio_syndication.js";
import { ensureByosanPlaylistForPublicVideo } from "../domain/byosan_playlist.js";
import {
	recordVerifiedEvolutionRun,
	recordVerifiedShortRun,
} from "../domain/evolution_tracking.js";
import { type AgentState, AgentStateSchema } from "../domain/types.js";
import {
	createYouTubeOAuthClient,
	loadYouTubeProfileEnv,
} from "../domain/youtube_profiles.js";
import { linkExistingShortAndPrivatizeSupersededVideo } from "../domain/youtube_replacement.js";
import { AssetStore } from "../io/core.js";
import {
	classifyFailureMessage,
	resolveDailyLogPath,
	writeRunEvidence,
} from "../io/utils/stability.js";
import { publishShortForRun } from "./publish_short.js";

export async function publishRequiredPublicShort(input: {
	profileName: "byosan" | "yawa" | "humanity";
	runId: string;
	runDir: string;
	mainPublication: { video_id?: string; privacy_status?: string };
	publishShort?: typeof publishShortForRun;
}): Promise<string> {
	const mainVideoId = input.mainPublication.video_id?.trim();
	if (!mainVideoId || input.mainPublication.privacy_status !== "public") {
		throw new Error("Full episode is not verified public");
	}
	const result = await (input.publishShort ?? publishShortForRun)({
		profileName: input.profileName,
		runId: input.runId,
		runDir: input.runDir,
		mainVideoId,
	});
	if (result.status === "SKIPPED" || !result.shortVideoId) {
		throw new Error("Short publication did not produce a video ID");
	}
	return result.shortVideoId;
}

/**
 * Analytics tracking records what was already verified on YouTube; it never
 * decides whether the publication succeeded. A workspace whose evolution DB
 * lacks the tables must still finish publishing and run the audio sync.
 */
export async function recordTrackingWithoutGatingPublish(
	label: "full" | "short",
	runId: string,
	record: () => unknown,
): Promise<void> {
	try {
		await record();
	} catch (trackingError) {
		console.warn(
			`[EVOLUTION_TRACKING_UNAVAILABLE] ${label} run=${runId} error=${trackingError instanceof Error ? trackingError.message : String(trackingError)}`,
		);
	}
}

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
	const supersededVideoId = process.env.YT3_SUPERSEDE_VIDEO_ID?.trim();
	const linkedShortId = process.env.YT3_RELINK_EXISTING_SHORT_ID?.trim();
	if (Boolean(supersededVideoId) !== Boolean(linkedShortId)) {
		throw new Error(
			"Full replacement requires both YT3_SUPERSEDE_VIDEO_ID and YT3_RELINK_EXISTING_SHORT_ID",
		);
	}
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
		if (product) {
			if (!results.youtube?.video_id) {
				throw new Error("Full YouTube publication returned no video ID");
			}
			const fullVideoId = results.youtube.video_id;
			await recordTrackingWithoutGatingPublish("full", runId, async () => {
				await recordVerifiedEvolutionRun({
					bucket: profile.bucket,
					runId,
					runDir: store.runDir,
					videoId: fullVideoId,
				});
				console.log(`[EVOLUTION_TRACKING] recorded run=${runId}`);
			});
			if (profile.profileName === "byosan") {
				const playlist = await ensureByosanPlaylistForPublicVideo(
					results.youtube.video_id,
				);
				fs.outputJsonSync(
					path.join(store.runDir, "publish", "byosan-playlist.json"),
					{
						video_id: results.youtube.video_id,
						...playlist,
						verified: true,
						verified_at: new Date().toISOString(),
					},
					{ spaces: 2 },
				);
				console.log(
					`[BYOSAN_PLAYLIST] video_id=${results.youtube.video_id} playlist_id=${playlist.playlistId} playlist_url=${playlist.playlistUrl}`,
				);
			}
			if (supersededVideoId && linkedShortId) {
				const { profile: replacementProfile, auth } =
					await createYouTubeOAuthClient(product);
				const replacement = await linkExistingShortAndPrivatizeSupersededVideo({
					youtube: google.youtube({ version: "v3", auth }),
					auth,
					profile: replacementProfile,
					oldVideoId: supersededVideoId,
					replacementVideoId: results.youtube.video_id,
					shortVideoId: linkedShortId,
				});
				fs.outputJsonSync(
					path.join(store.runDir, "publish", "supersession.json"),
					{
						...replacement,
						audio_syndication: "unchanged_audio_not_resyndicated",
					},
					{ spaces: 2 },
				);
				console.log(
					`[YOUTUBE_REPLACEMENT_VERIFIED] old=${replacement.old_video_id}:${replacement.old_video_privacy_status} new=${replacement.replacement_video_id}:${replacement.replacement_video_privacy_status} short=${replacement.linked_short_id}:${replacement.linked_short_privacy_status}`,
				);
			} else {
				const shortVideoId = await publishRequiredPublicShort({
					profileName: product,
					runId,
					runDir: store.runDir,
					mainPublication: results.youtube,
				});
				await recordTrackingWithoutGatingPublish("short", runId, () => {
					recordVerifiedShortRun({
						runId,
						runDir: store.runDir,
						shortVideoId,
					});
					console.log(`[EVOLUTION_TRACKING] recorded short run=${runId}`);
				});
			}
		}
		if (product && !(supersededVideoId && linkedShortId)) {
			await syncRunIsolated(product, runId.split("/")[1] ?? runId);
		}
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

if (import.meta.main) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	});
}
