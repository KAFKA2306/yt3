import path from "node:path";
import fs from "fs-extra";
import { google } from "googleapis";
import { generateVerticalShort } from "../domain/shorts.js";
import {
	assertYouTubeChannelMatchesProfile,
	createYouTubeOAuthClient,
	YOUTUBE_PROFILES,
	type YouTubeProfileName,
} from "../domain/youtube_profiles.js";
import { ROOT } from "../io/core.js";
import { ensureYouTubeVideoVisibility } from "../io/utils/youtube_visibility.js";

type ShortPublishState = {
	schema_version: 1;
	phase:
		| "PRIVATE_UPLOAD_INTENT"
		| "UNCERTAIN_REMOTE_COMMIT"
		| "PRIVATE_UPLOADED"
		| "VERIFIED";
	updated_at: string;
	quota_date: string;
	run_id: string;
	main_video_id: string;
	artifact_sha256: string;
	short_video_id?: string;
	channel_id?: string;
	failure_reason?: string;
	crosslink_full_episode?: boolean;
};

function writeState(file: string, value: ShortPublishState): void {
	fs.outputJsonSync(file, value, { spaces: 2 });
}

export function canReuseVerifiedShortState(
	state: Pick<
		ShortPublishState,
		"phase" | "run_id" | "main_video_id" | "short_video_id"
	> | null,
	runId: string,
	mainVideoId: string,
): state is Pick<
	ShortPublishState,
	"phase" | "run_id" | "main_video_id" | "short_video_id"
> & { phase: "VERIFIED"; short_video_id: string } {
	return Boolean(
		state?.phase === "VERIFIED" &&
			state.run_id === runId &&
			state.main_video_id === mainVideoId &&
			state.short_video_id,
	);
}

function quotaDate(date: Date): string {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: "America/Los_Angeles",
	}).format(date);
}

function readRecord(file: string): Record<string, unknown> {
	if (!fs.existsSync(file)) return {};
	const value: unknown = fs.readJsonSync(file);
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function countTodayVideoInsertAttempts(today: string): number {
	let count = 0;
	const runsDir = path.join(ROOT, "runs");
	for (const bucket of fs.readdirSync(runsDir, { withFileTypes: true })) {
		if (!bucket.isDirectory()) continue;
		const bucketDir = path.join(runsDir, bucket.name);
		for (const run of fs.readdirSync(bucketDir, { withFileTypes: true })) {
			if (!run.isDirectory()) continue;
			const runDir = path.join(bucketDir, run.name);
			const main = readRecord(path.join(runDir, "publish/state.json"));
			const mainUpdated =
				typeof main.updated_at === "string" ? new Date(main.updated_at) : null;
			if (
				main.phase &&
				main.phase !== "NOT_STARTED" &&
				mainUpdated &&
				Number.isFinite(mainUpdated.getTime()) &&
				quotaDate(mainUpdated) === today
			)
				count += 1;
			const shorts = readRecord(path.join(runDir, "shorts/publish_state.json"));
			const shortUpdated =
				typeof shorts.updated_at === "string"
					? new Date(shorts.updated_at)
					: null;
			if (
				shorts.phase &&
				shortUpdated &&
				Number.isFinite(shortUpdated.getTime()) &&
				quotaDate(shortUpdated) === today
			)
				count += 1;
		}
	}
	return count;
}

async function updateFullEpisodeDescription(
	youtube: ReturnType<typeof google.youtube>,
	fullVideoId: string,
	shortVideoId: string,
): Promise<void> {
	const current = (
		await youtube.videos.list({ part: ["snippet"], id: [fullVideoId] })
	).data.items?.[0]?.snippet;
	if (!current?.title || !current.categoryId) {
		throw new Error(
			"Full episode snippet is unavailable for Shorts cross-linking",
		);
	}
	const link = `ショート動画: https://www.youtube.com/shorts/${shortVideoId}`;
	const existing = current.description ?? "";
	if (existing.includes(link)) return;
	const description = `${existing.trim()}\n\n${link}`.trim();
	if (description.length > 5000) {
		throw new Error(
			"Full episode description has no room for the Shorts cross-link",
		);
	}
	await youtube.videos.update({
		part: ["snippet"],
		requestBody: {
			id: fullVideoId,
			snippet: {
				title: current.title,
				description,
				categoryId: current.categoryId,
				tags: current.tags ?? undefined,
				defaultLanguage: current.defaultLanguage ?? undefined,
				defaultAudioLanguage: current.defaultAudioLanguage ?? undefined,
			},
		},
	});
	const verified = (
		await youtube.videos.list({ part: ["snippet"], id: [fullVideoId] })
	).data.items?.[0]?.snippet?.description;
	if (!verified?.includes(link)) {
		throw new Error(
			"Full episode Shorts cross-link failed read-back verification",
		);
	}
}

export async function publishShortForRun(input: {
	profileName: YouTubeProfileName;
	runId: string;
	runDir: string;
	mainVideoId: string;
}): Promise<{
	status: "PUBLISHED" | "ALREADY_PUBLISHED" | "SKIPPED";
	shortVideoId?: string;
}> {
	if (!Object.hasOwn(YOUTUBE_PROFILES, input.profileName)) {
		throw new Error(`Unsupported Shorts profile: ${input.profileName}`);
	}
	const fullPublish = readRecord(path.join(input.runDir, "publish/state.json"));
	if (
		fullPublish.phase !== "VERIFIED" ||
		fullPublish.video_id !== input.mainVideoId
	) {
		throw new Error(
			"Short publication requires the matching VERIFIED full episode",
		);
	}
	const publishDir = path.join(input.runDir, "shorts");
	const stateFile = path.join(publishDir, "publish_state.json");
	const existing = fs.existsSync(stateFile)
		? (fs.readJsonSync(stateFile) as ShortPublishState)
		: null;
	if (
		existing &&
		(existing.main_video_id !== input.mainVideoId ||
			existing.run_id !== input.runId)
	) {
		throw new Error(
			"Existing Shorts state references a different run or full episode; refusing another insert",
		);
	}
	if (canReuseVerifiedShortState(existing, input.runId, input.mainVideoId)) {
		const shortVideoId = existing.short_video_id;
		if (!shortVideoId) {
			throw new Error("Verified Shorts state is missing its video ID");
		}
		const { profile, auth } = await createYouTubeOAuthClient(input.profileName);
		await assertYouTubeChannelMatchesProfile(auth, profile);
		const youtube = google.youtube({ version: "v3", auth });
		const mainRemote = (
			await youtube.videos.list({
				part: ["snippet", "status"],
				id: [input.mainVideoId],
			})
		).data.items?.[0];
		if (
			!mainRemote ||
			mainRemote.snippet?.channelId !== profile.expectedChannelId ||
			mainRemote.status?.privacyStatus !== "public"
		) {
			console.warn(
				`[SHORTS_SKIPPED] full episode is not currently public: ${input.runId}`,
			);
			return { status: "SKIPPED" };
		}
		const shortVisibility = await ensureYouTubeVideoVisibility(
			auth,
			shortVideoId,
			"public",
		);
		if (shortVisibility.channel_id !== profile.expectedChannelId) {
			throw new Error("Verified Short belongs to a different YouTube channel");
		}
		await updateFullEpisodeDescription(
			youtube,
			input.mainVideoId,
			shortVideoId,
		);
		writeState(stateFile, {
			...existing,
			updated_at: new Date().toISOString(),
			crosslink_full_episode: true,
		});
		console.log(
			`[SHORTS_VERIFIED] run=${input.runId} video_id=${shortVideoId} full_episode=${input.mainVideoId}`,
		);
		return { status: "ALREADY_PUBLISHED", shortVideoId };
	}
	const generated = await generateVerticalShort({
		runId: input.runId,
		runDir: input.runDir,
		mainVideoId: input.mainVideoId,
	});
	if (
		existing &&
		(existing.artifact_sha256 !== generated.artifactSha256 ||
			existing.main_video_id !== input.mainVideoId ||
			existing.run_id !== input.runId)
	) {
		throw new Error(
			"Existing Shorts state references a different artifact; refusing another insert",
		);
	}
	const { profile, auth } = await createYouTubeOAuthClient(input.profileName);
	await assertYouTubeChannelMatchesProfile(auth, profile);
	const youtube = google.youtube({ version: "v3", auth });
	const mainRemote = (
		await youtube.videos.list({
			part: ["snippet", "status"],
			id: [input.mainVideoId],
		})
	).data.items?.[0];
	if (
		!mainRemote ||
		mainRemote.snippet?.channelId !== profile.expectedChannelId ||
		mainRemote.status?.privacyStatus !== "public"
	) {
		console.warn(
			`[SHORTS_SKIPPED] full episode is not currently public: ${input.runId}`,
		);
		return { status: "SKIPPED" };
	}
	const now = new Date();
	const date = quotaDate(now);
	let state = existing;
	if (!state) {
		const attemptsToday = countTodayVideoInsertAttempts(date);
		if (attemptsToday >= 100) {
			throw new Error(
				`Shorts upload refused: ${attemptsToday} videos.insert attempts already recorded for ${date} Pacific time`,
			);
		}
		state = {
			schema_version: 1,
			phase: "PRIVATE_UPLOAD_INTENT",
			updated_at: now.toISOString(),
			quota_date: date,
			run_id: input.runId,
			main_video_id: input.mainVideoId,
			artifact_sha256: generated.artifactSha256,
		};
		writeState(stateFile, state);
		try {
			const response = await youtube.videos.insert({
				part: ["snippet", "status"],
				requestBody: {
					snippet: {
						title: generated.metadata.title,
						description: generated.metadata.description,
						tags: generated.metadata.tags,
						categoryId: mainRemote.snippet?.categoryId ?? "24",
					},
					status: { privacyStatus: "private" },
				},
				media: { body: fs.createReadStream(generated.videoPath) },
			});
			const videoId = response.data.id;
			const channelId = response.data.snippet?.channelId;
			if (
				!videoId ||
				channelId !== profile.expectedChannelId ||
				response.data.status?.privacyStatus !== "private"
			) {
				state = {
					...state,
					phase: "UNCERTAIN_REMOTE_COMMIT",
					updated_at: new Date().toISOString(),
					short_video_id: videoId ?? undefined,
					channel_id: channelId ?? undefined,
					failure_reason:
						"videos.insert returned incomplete identity or non-private visibility",
				};
				writeState(stateFile, state);
				throw new Error(state.failure_reason);
			}
			state = {
				...state,
				phase: "PRIVATE_UPLOADED",
				updated_at: new Date().toISOString(),
				short_video_id: videoId,
				channel_id: channelId,
			};
			writeState(stateFile, state);
		} catch (error) {
			if (state.phase === "PRIVATE_UPLOAD_INTENT") {
				state = {
					...state,
					phase: "UNCERTAIN_REMOTE_COMMIT",
					updated_at: new Date().toISOString(),
					failure_reason:
						error instanceof Error ? error.message : String(error),
				};
				writeState(stateFile, state);
			}
			throw error;
		}
	}
	if (state.phase === "UNCERTAIN_REMOTE_COMMIT" && !state.short_video_id) {
		throw new Error(
			"Shorts upload has unresolved remote commit without a video ID; refusing another videos.insert",
		);
	}
	if (!state.short_video_id) {
		throw new Error(`Shorts state is ${state.phase} without a remote video ID`);
	}
	const shortVideoId = state.short_video_id;
	if (state.phase !== "VERIFIED") {
		await ensureYouTubeVideoVisibility(auth, shortVideoId, "private");
	}
	await ensureYouTubeVideoVisibility(auth, shortVideoId, "public");
	state = {
		...state,
		phase: "VERIFIED",
		updated_at: new Date().toISOString(),
	};
	writeState(stateFile, state);
	await updateFullEpisodeDescription(youtube, input.mainVideoId, shortVideoId);
	state = {
		...state,
		updated_at: new Date().toISOString(),
		crosslink_full_episode: true,
	};
	writeState(stateFile, state);
	console.log(
		`[SHORTS_VERIFIED] run=${input.runId} video_id=${shortVideoId} full_episode=${input.mainVideoId}`,
	);
	return {
		status: existing ? "ALREADY_PUBLISHED" : "PUBLISHED",
		shortVideoId,
	};
}

async function prepareOnly(runId: string, outputDir?: string): Promise<void> {
	const [bucket, runName, ...rest] = runId.split("/");
	if (
		!bucket ||
		!runName ||
		rest.length ||
		!["byosan_money", "yawa_archive", "humanity_observatory"].includes(bucket)
	) {
		throw new Error(
			"RUN must be <byosan_money|yawa_archive|humanity_observatory>/<run-id>",
		);
	}
	const runDir = path.join(ROOT, "runs", bucket, runName);
	const receipt = readRecord(path.join(runDir, "publish/receipt.json"));
	const videoId = (receipt.youtube as Record<string, unknown> | undefined)
		?.video_id;
	if (typeof videoId !== "string" || !videoId)
		throw new Error("Verified full episode receipt is missing video_id");
	const generated = await generateVerticalShort({
		runId,
		runDir,
		mainVideoId: videoId,
		outputDir,
	});
	console.log(
		`[SHORTS_PREPARED] ${generated.videoPath} ${generated.artifactSha256} ${generated.durationSeconds.toFixed(2)}s`,
	);
}

if (import.meta.main) {
	const [command, runId, outputDir] = process.argv.slice(2);
	if (command !== "prepare" || !runId) {
		throw new Error(
			"Usage: bun src/scripts/publish_short.ts prepare <bucket>/<run-id> [output-dir]",
		);
	}
	prepareOnly(runId, outputDir ? path.resolve(outputDir) : undefined).catch(
		(error) => {
			console.error(error instanceof Error ? error.message : String(error));
			process.exit(1);
		},
	);
}
