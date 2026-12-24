import { createHash } from "node:crypto";
import path from "node:path";
import fs from "fs-extra";
import { google } from "googleapis";
import { assertObjectiveMediaPublication } from "../domain/objective_qa_gate.js";
import { generateVerticalShort, shortCaptionHook } from "../domain/shorts.js";
import {
	assertYouTubeChannelMatchesProfile,
	createYouTubeOAuthClient,
	YOUTUBE_PROFILES,
	type YouTubeProfileName,
} from "../domain/youtube_profiles.js";
import { waitForProcessedPublicVideo } from "../domain/youtube_readiness.js";
import { ROOT } from "../io/core.js";
import { ensureYouTubeVideoVisibility } from "../io/utils/youtube_visibility.js";

type ShortPublishState = {
	schema_version: 1;
	phase:
		| "PRIVATE_UPLOAD_INTENT"
		| "UNCERTAIN_REMOTE_COMMIT"
		| "PRIVATE_UPLOADED"
		| "REPLACEMENT_PRIVATE_UPLOAD_INTENT"
		| "UNCERTAIN_REPLACEMENT_COMMIT"
		| "REPLACEMENT_PRIVATE_UPLOADED"
		| "REPLACEMENT_PUBLIC"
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
	supersedes_short_video_id?: string;
	replacement_short_video_id?: string;
	superseded_short_video_ids?: string[];
};

const LEGACY_SHORT_REPLACEMENTS: Record<string, string> = {
	"byosan_money/2026-12-02-daily-1412": "NzfYqaJDx6Y",
	"humanity_observatory/music-2026-12-02-2000": "sZNbofakJPM",
	"yawa_archive/yawa-2026-12-02": "RWTGXmzzj7s",
};

function assertShortObjectiveQa(
	runId: string,
	generated: Awaited<ReturnType<typeof generateVerticalShort>>,
): void {
	const [domain] = runId.split("/");
	if (
		!(
			["byosan_money", "humanity_observatory", "yawa_archive"] as string[]
		).includes(domain ?? "")
	) {
		throw new Error(
			`Objective Short QA does not recognize publication domain: ${domain ?? "missing"}`,
		);
	}
	const generationFile = path.join(
		path.dirname(generated.videoPath),
		"generation.json",
	);
	if (!fs.existsSync(generationFile))
		throw new Error(
			"Objective Short QA requires generation.json with verified caption bounds.",
		);
	const generation = fs.readJsonSync(generationFile) as {
		caption_layout?: {
			text_bounds?: { x: number; y: number; width: number; height: number };
			additional_bounds?: Array<{
				x: number;
				y: number;
				width: number;
				height: number;
			}>;
			lines?: string[];
		};
		layout_contract?: { text_layout_verified?: boolean };
	};
	assertObjectiveMediaPublication(
		{
			videoPath: generated.videoPath,
			domain: domain as
				| "byosan_money"
				| "humanity_observatory"
				| "yawa_archive",
			metadata: generated.metadata,
			contentText: generation.caption_layout?.lines?.join("\n"),
			short: true,
			captionLayout: {
				...generation.caption_layout,
				layout_contract: generation.layout_contract,
			},
		},
		path.join(path.dirname(generated.videoPath), "objective_qa.json"),
	);
}

function writeState(file: string, value: object): void {
	fs.outputJsonSync(file, value, { spaces: 2 });
}

export function canReuseVerifiedShortState(
	state:
		| (Pick<
				ShortPublishState,
				"phase" | "run_id" | "main_video_id" | "short_video_id"
		  > &
				Partial<Pick<ShortPublishState, "artifact_sha256">>)
		| null,
	runId: string,
	mainVideoId: string,
	artifactSha256?: string,
): state is Pick<
	ShortPublishState,
	"phase" | "run_id" | "main_video_id" | "short_video_id"
> & { phase: "VERIFIED"; short_video_id: string } {
	return Boolean(
		state?.phase === "VERIFIED" &&
			state.run_id === runId &&
			state.main_video_id === mainVideoId &&
			(artifactSha256 === undefined ||
				state.artifact_sha256 === artifactSha256) &&
			state.short_video_id,
	);
}

function quotaDate(date: Date): string {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: "America/Los_Angeles",
	}).format(date);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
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
			for (const stateFile of [
				"shorts/publish_state.json",
				"shorts/standalone/publish_state.json",
			]) {
				const shorts = readRecord(path.join(runDir, stateFile));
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
	const withoutShortLinks = existing
		.replace(
			/\n*ショート動画: https:\/\/www\.youtube\.com\/shorts\/[A-Za-z0-9_-]+/g,
			"",
		)
		.trim();
	const description = `${withoutShortLinks}\n\n${link}`.trim();
	if (existing === description) return;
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
	for (let attempt = 1; attempt <= 6; attempt += 1) {
		const verified = (
			await youtube.videos.list({ part: ["snippet"], id: [fullVideoId] })
		).data.items?.[0]?.snippet?.description;
		const links =
			(verified ?? "").match(
				/ショート動画: https:\/\/www\.youtube\.com\/shorts\/[A-Za-z0-9_-]+/g,
			) ?? [];
		if (links.length === 1 && links[0] === link) return;
		if (attempt < 6) await sleep(2000 * attempt);
	}
	throw new Error(
		"Full episode Shorts cross-link failed unique read-back verification",
	);
}

async function replaceVerifiedShort(input: {
	profileName: YouTubeProfileName;
	input: { runId: string; runDir: string; mainVideoId: string };
	stateFile: string;
	previous: ShortPublishState;
	generated: Awaited<ReturnType<typeof generateVerticalShort>>;
}): Promise<{ status: "PUBLISHED"; shortVideoId: string }> {
	const { profile, auth } = await createYouTubeOAuthClient(input.profileName);
	await assertYouTubeChannelMatchesProfile(auth, profile);
	const youtube = google.youtube({ version: "v3", auth });
	const mainRemote = (
		await youtube.videos.list({
			part: ["snippet", "status"],
			id: [input.input.mainVideoId],
		})
	).data.items?.[0];
	if (
		!mainRemote ||
		mainRemote.snippet?.channelId !== profile.expectedChannelId ||
		mainRemote.status?.privacyStatus !== "public"
	) {
		throw new Error(
			"Replacement Short requires its matching public full episode",
		);
	}
	const oldShortId =
		input.previous.supersedes_short_video_id ?? input.previous.short_video_id;
	if (!oldShortId)
		throw new Error("Replacement state has no previous Short ID");
	const oldRemote = (
		await youtube.videos.list({ part: ["snippet", "status"], id: [oldShortId] })
	).data.items?.[0];
	if (
		!oldRemote ||
		oldRemote.snippet?.channelId !== profile.expectedChannelId ||
		!(
			oldRemote.status?.privacyStatus === "public" ||
			(input.previous.phase === "REPLACEMENT_PUBLIC" &&
				oldRemote.status?.privacyStatus === "private")
		)
	) {
		throw new Error(
			"Previous Short must be verified public on the expected channel",
		);
	}

	let state = input.previous;
	let newShortId = state.replacement_short_video_id;
	if (
		state.phase !== "VERIFIED" &&
		state.artifact_sha256 !== input.generated.artifactSha256
	) {
		throw new Error(
			"Replacement artifact changed during an unresolved replacement",
		);
	}
	if (state.phase === "VERIFIED") {
		if (state.artifact_sha256 === input.generated.artifactSha256) {
			throw new Error(
				"Replacement requested for the already verified artifact",
			);
		}
		const date = quotaDate(new Date());
		if (countTodayVideoInsertAttempts(date) >= 100) {
			throw new Error(
				`Shorts upload refused: 100 videos.insert attempts recorded for ${date} Pacific time`,
			);
		}
		assertShortObjectiveQa(input.input.runId, input.generated);
		state = {
			...state,
			phase: "REPLACEMENT_PRIVATE_UPLOAD_INTENT",
			updated_at: new Date().toISOString(),
			artifact_sha256: input.generated.artifactSha256,
			supersedes_short_video_id: oldShortId,
			replacement_short_video_id: undefined,
			failure_reason: undefined,
		};
		writeState(input.stateFile, state);
		try {
			const response = await youtube.videos.insert({
				part: ["snippet", "status"],
				requestBody: {
					snippet: {
						title: input.generated.metadata.title,
						description: input.generated.metadata.description,
						tags: input.generated.metadata.tags,
						categoryId: mainRemote.snippet?.categoryId ?? "24",
					},
					status: { privacyStatus: "private" },
				},
				media: { body: fs.createReadStream(input.generated.videoPath) },
			});
			newShortId = response.data.id ?? undefined;
			if (
				!newShortId ||
				response.data.snippet?.channelId !== profile.expectedChannelId ||
				response.data.status?.privacyStatus !== "private"
			) {
				state = {
					...state,
					phase: "UNCERTAIN_REPLACEMENT_COMMIT",
					updated_at: new Date().toISOString(),
					replacement_short_video_id: newShortId,
					failure_reason:
						"Replacement videos.insert did not verify private identity",
				};
				writeState(input.stateFile, state);
				throw new Error(state.failure_reason);
			}
			state = {
				...state,
				phase: "REPLACEMENT_PRIVATE_UPLOADED",
				updated_at: new Date().toISOString(),
				replacement_short_video_id: newShortId,
			};
			writeState(input.stateFile, state);
		} catch (error) {
			if (state.phase === "REPLACEMENT_PRIVATE_UPLOAD_INTENT") {
				state = {
					...state,
					phase: "UNCERTAIN_REPLACEMENT_COMMIT",
					updated_at: new Date().toISOString(),
					failure_reason:
						error instanceof Error ? error.message : String(error),
				};
				writeState(input.stateFile, state);
			}
			throw error;
		}
	}
	if (
		!newShortId ||
		state.phase === "UNCERTAIN_REPLACEMENT_COMMIT" ||
		state.phase === "REPLACEMENT_PRIVATE_UPLOAD_INTENT"
	) {
		throw new Error(
			"Replacement upload has unresolved remote commit; refusing another videos.insert",
		);
	}
	if (state.phase !== "REPLACEMENT_PUBLIC") {
		const newVisibility = await ensureYouTubeVideoVisibility(
			auth,
			newShortId,
			"public",
		);
		if (newVisibility.channel_id !== profile.expectedChannelId) {
			throw new Error(
				"Replacement Short belongs to a different YouTube channel",
			);
		}
		state = {
			...state,
			phase: "REPLACEMENT_PUBLIC",
			updated_at: new Date().toISOString(),
		};
		writeState(input.stateFile, state);
	}
	const processedShort = await waitForProcessedPublicVideo(
		youtube,
		newShortId,
		profile,
	);
	if (
		!processedShort.snippet?.description?.includes(
			`https://www.youtube.com/watch?v=${input.input.mainVideoId}`,
		)
	) {
		throw new Error(
			"Replacement Short Full episode link failed YouTube read-back",
		);
	}
	await updateFullEpisodeDescription(
		youtube,
		input.input.mainVideoId,
		newShortId,
	);
	const oldVisibility = await ensureYouTubeVideoVisibility(
		auth,
		oldShortId,
		"private",
	);
	if (oldVisibility.channel_id !== profile.expectedChannelId) {
		throw new Error("Previous Short belongs to a different YouTube channel");
	}
	state = {
		...state,
		phase: "VERIFIED",
		updated_at: new Date().toISOString(),
		short_video_id: newShortId,
		channel_id: profile.expectedChannelId,
		superseded_short_video_ids: Array.from(
			new Set([...(state.superseded_short_video_ids ?? []), oldShortId]),
		),
		crosslink_full_episode: true,
		failure_reason: undefined,
	};
	delete state.replacement_short_video_id;
	delete state.supersedes_short_video_id;
	writeState(input.stateFile, state);
	return { status: "PUBLISHED", shortVideoId: newShortId };
}

export async function publishShortForRun(input: {
	profileName: YouTubeProfileName;
	runId: string;
	runDir: string;
	mainVideoId: string;
	supersedesShortVideoId?: string;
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
	let existing = fs.existsSync(stateFile)
		? (fs.readJsonSync(stateFile) as ShortPublishState)
		: null;
	const supersedesAlreadyRecorded = Boolean(
		input.supersedesShortVideoId &&
			existing?.superseded_short_video_ids?.includes(
				input.supersedesShortVideoId,
			),
	);
	if (input.supersedesShortVideoId && !supersedesAlreadyRecorded) {
		if (!/^[A-Za-z0-9_-]{11}$/.test(input.supersedesShortVideoId))
			throw new Error("Replacement Short ID is invalid");
		if (existing) {
			if (
				existing.phase !== "VERIFIED" ||
				existing.short_video_id !== input.supersedesShortVideoId
			) {
				throw new Error(
					"Replacement Short state already exists for another video or unresolved upload",
				);
			}
		} else {
			existing = {
				schema_version: 1,
				phase: "VERIFIED",
				updated_at: new Date().toISOString(),
				quota_date: quotaDate(new Date()),
				run_id: input.runId,
				main_video_id: input.mainVideoId,
				artifact_sha256: "existing-public-short-awaiting-replacement",
				short_video_id: input.supersedesShortVideoId,
				supersedes_short_video_id: input.supersedesShortVideoId,
			};
		}
	}
	const legacyShortId = LEGACY_SHORT_REPLACEMENTS[input.runId];
	if (!existing && legacyShortId) {
		existing = {
			schema_version: 1,
			phase: "VERIFIED",
			updated_at: new Date().toISOString(),
			quota_date: quotaDate(new Date()),
			run_id: input.runId,
			main_video_id: input.mainVideoId,
			artifact_sha256: "legacy-short-awaiting-replacement",
			short_video_id: legacyShortId,
		};
	}
	if (
		existing &&
		(existing.main_video_id !== input.mainVideoId ||
			existing.run_id !== input.runId)
	) {
		throw new Error(
			"Existing Shorts state references a different run or full episode; refusing another insert",
		);
	}
	const generated = await generateVerticalShort({
		runId: input.runId,
		runDir: input.runDir,
		mainVideoId: input.mainVideoId,
	});
	if (
		existing?.phase === "VERIFIED" &&
		existing.artifact_sha256 !== generated.artifactSha256
	) {
		return replaceVerifiedShort({
			profileName: input.profileName,
			input,
			stateFile,
			previous: existing,
			generated,
		});
	}
	if (
		existing &&
		[
			"REPLACEMENT_PRIVATE_UPLOAD_INTENT",
			"UNCERTAIN_REPLACEMENT_COMMIT",
			"REPLACEMENT_PRIVATE_UPLOADED",
			"REPLACEMENT_PUBLIC",
		].includes(existing.phase)
	) {
		return replaceVerifiedShort({
			profileName: input.profileName,
			input,
			stateFile,
			previous: existing,
			generated,
		});
	}
	if (
		canReuseVerifiedShortState(
			existing,
			input.runId,
			input.mainVideoId,
			generated.artifactSha256,
		)
	) {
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
		assertShortObjectiveQa(input.runId, generated);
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

async function replaceExistingShort(
	runId: string,
	oldShortId: string,
): Promise<void> {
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
	const profile = Object.values(YOUTUBE_PROFILES).find(
		(candidate) => candidate.bucket === bucket,
	);
	if (!profile) throw new Error(`No YouTube profile matches bucket ${bucket}`);
	const runDir = path.join(ROOT, "runs", bucket, runName);
	const receipt = readRecord(path.join(runDir, "publish/receipt.json"));
	const videoId = (receipt.youtube as Record<string, unknown> | undefined)
		?.video_id;
	if (typeof videoId !== "string" || !videoId)
		throw new Error("Verified full episode receipt is missing video_id");
	const result = await publishShortForRun({
		profileName: profile.profileName,
		runId,
		runDir,
		mainVideoId: videoId,
		supersedesShortVideoId: oldShortId,
	});
	if (!result.shortVideoId || result.status === "SKIPPED")
		throw new Error("Short replacement did not produce a verified video ID");
	console.log(
		`[SHORTS_REPLACED] run=${runId} video_id=${result.shortVideoId} superseded=${oldShortId} full_episode=${videoId}`,
	);
}

/* Standalone Shorts: vertical 1080x1920 Shorts cut from their own run's media
 * and published as separate videos. Each one requires a VERIFIED public full
 * episode of the same bucket, and the full episode itself is never modified. */

const STANDALONE_DIR = "shorts/standalone";
const STANDALONE_BUCKETS: readonly string[] = [
	"byosan_money",
	"yawa_archive",
	"humanity_observatory",
];
const DEFAULT_STANDALONE_SOURCE = "media/video/publish_video.mp4";

type ShortMetadata = Awaited<
	ReturnType<typeof generateVerticalShort>
>["metadata"];

type StandalonePrepared = {
	schema_version: 1;
	run_id: string;
	main_run_id: string;
	main_video_id: string;
	video_path: string;
	artifact_sha256: string;
	source_video: string;
	source_sha256: string;
	editorial_sha256: string;
	duration_seconds: number;
	metadata: ShortMetadata;
	prepared_at: string;
};

type StandaloneState = {
	schema_version: 1;
	phase:
		| "PRIVATE_UPLOAD_INTENT"
		| "UNCERTAIN_REMOTE_COMMIT"
		| "PRIVATE_UPLOADED"
		| "VERIFIED";
	updated_at: string;
	quota_date: string;
	run_id: string;
	main_run_id: string;
	main_video_id: string;
	artifact_sha256: string;
	source_sha256: string;
	editorial_sha256: string;
	short_video_id?: string;
	channel_id?: string;
	failure_reason?: string;
};

type StandaloneEditorial = { title: string; hook: string; sourceVideo: string };

function standaloneRef(runId: string, root: string) {
	const [bucket, runName, ...rest] = runId.split("/");
	if (
		!bucket ||
		!runName ||
		rest.length ||
		!STANDALONE_BUCKETS.includes(bucket)
	)
		throw new Error(
			"RUN must be <byosan_money|yawa_archive|humanity_observatory>/<run-id>",
		);
	const profile = Object.values(YOUTUBE_PROFILES).find(
		(candidate) => candidate.bucket === bucket,
	);
	if (!profile) throw new Error(`No YouTube profile matches bucket ${bucket}`);
	return { bucket, runDir: path.join(root, "runs", bucket, runName), profile };
}

function standaloneRefs(runId: string, mainRunId: string, root: string) {
	const run = standaloneRef(runId, root);
	const main = standaloneRef(mainRunId, root);
	if (run.bucket !== main.bucket)
		throw new Error(
			"Standalone Short and its full episode must share a bucket",
		);
	if (runId === mainRunId)
		throw new Error(
			"A standalone Short must come from a run other than its full episode",
		);
	return { run, main };
}

/** Returns the full episode's video ID only when its publish state and receipt
 * both say VERIFIED and public. */
export function verifiedMainEpisodeVideoId(mainRunDir: string): string {
	const state = readRecord(path.join(mainRunDir, "publish/state.json"));
	const receipt = readRecord(path.join(mainRunDir, "publish/receipt.json"));
	const youtube =
		(receipt.youtube as Record<string, unknown> | undefined) ?? {};
	if (state.phase !== "VERIFIED" || state.observed_visibility !== "public")
		throw new Error("Standalone Short requires a VERIFIED public full episode");
	if (
		typeof state.video_id !== "string" ||
		!state.video_id ||
		youtube.video_id !== state.video_id
	)
		throw new Error(
			"Standalone Short full episode state and receipt video IDs do not match",
		);
	return state.video_id;
}

function sha256File(file: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const hash = createHash("sha256");
		const stream = fs.createReadStream(file);
		stream.on("data", (chunk) => hash.update(chunk));
		stream.on("error", reject);
		stream.on("end", () => resolve(hash.digest("hex")));
	});
}

function sha256Text(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

/** The spec is optional. Without it the Short uses the run's own episode title
 * and the caption hook derived from its script. */
function readStandaloneEditorial(
	runDir: string,
	specFile?: string,
): StandaloneEditorial {
	if (!specFile) {
		const runState = readRecord(path.join(runDir, "state.json"));
		const metadata =
			(runState.metadata as Record<string, unknown> | undefined) ?? {};
		const title =
			typeof metadata.title === "string" ? metadata.title.trim() : "";
		if (!title)
			throw new Error(
				"Standalone Short needs a title: the run has no metadata.title and no SPEC was given",
			);
		return {
			title,
			hook: shortCaptionHook(runDir, title),
			sourceVideo: DEFAULT_STANDALONE_SOURCE,
		};
	}
	const value = fs.readJsonSync(specFile) as unknown;
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("Standalone Short spec must be a JSON object");
	const spec = value as Record<string, unknown>;
	if (typeof spec.title !== "string" || !spec.title.trim())
		throw new Error("Standalone Short spec needs a non-empty title");
	if (
		spec.hook !== undefined &&
		(typeof spec.hook !== "string" || !spec.hook.trim())
	)
		throw new Error("Standalone Short spec hook must be a non-empty string");
	if (
		spec.sourceVideo !== undefined &&
		(typeof spec.sourceVideo !== "string" || !spec.sourceVideo.trim())
	)
		throw new Error("Standalone Short spec sourceVideo must be a path string");
	const title = spec.title.trim();
	return {
		title,
		hook:
			typeof spec.hook === "string"
				? spec.hook.trim()
				: shortCaptionHook(runDir, title),
		sourceVideo:
			typeof spec.sourceVideo === "string"
				? spec.sourceVideo.trim()
				: DEFAULT_STANDALONE_SOURCE,
	};
}

/** Fails closed across every run: an identical artifact, or the same source
 * and editorial content for the same full episode, blocks a second upload. */
function standaloneDuplicateElsewhere(
	root: string,
	runId: string,
	prepared: Pick<
		StandalonePrepared,
		"artifact_sha256" | "main_video_id" | "source_sha256" | "editorial_sha256"
	>,
): string | null {
	const runsDir = path.join(root, "runs");
	if (!fs.existsSync(runsDir)) return null;
	for (const bucket of fs.readdirSync(runsDir, { withFileTypes: true })) {
		if (!bucket.isDirectory()) continue;
		const bucketDir = path.join(runsDir, bucket.name);
		for (const run of fs.readdirSync(bucketDir, { withFileTypes: true })) {
			if (!run.isDirectory()) continue;
			const state = readRecord(
				path.join(bucketDir, run.name, STANDALONE_DIR, "publish_state.json"),
			);
			if (typeof state.run_id !== "string" || state.run_id === runId) continue;
			const sameArtifact = state.artifact_sha256 === prepared.artifact_sha256;
			const sameContent =
				state.main_video_id === prepared.main_video_id &&
				state.source_sha256 === prepared.source_sha256 &&
				state.editorial_sha256 === prepared.editorial_sha256;
			if (sameArtifact || sameContent) return state.run_id;
		}
	}
	return null;
}

/** Fails closed: returns the matching video ID, null when the uploads list was
 * fully scanned without a match, and throws when the scan is incomplete. */
async function findUploadedVideoByTitle(
	youtube: ReturnType<typeof google.youtube>,
	title: string,
): Promise<string | null> {
	const channels = await youtube.channels.list({
		mine: true,
		part: ["contentDetails"],
		maxResults: 1,
	});
	const uploads =
		channels.data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
	if (!uploads)
		throw new Error("Uploads playlist is unavailable for the duplicate check");
	let pageToken: string | undefined;
	let scanned = 0;
	do {
		if (scanned >= 1000)
			throw new Error(
				"Duplicate title check is incomplete (over 1000 uploads); refusing to insert",
			);
		const page = await youtube.playlistItems.list({
			part: ["snippet"],
			playlistId: uploads,
			maxResults: 50,
			pageToken,
		});
		for (const item of page.data.items ?? []) {
			scanned += 1;
			if (item.snippet?.title === title)
				return item.snippet?.resourceId?.videoId ?? "unknown";
		}
		pageToken = page.data.nextPageToken ?? undefined;
	} while (pageToken);
	return null;
}

/** Reuses a prepared Short only when the run, full episode, source media,
 * editorial input and rendered file all still match. */
async function reusablePrepared(input: {
	runId: string;
	mainRunId: string;
	mainVideoId: string;
	runDir: string;
	outputDir: string;
	sourceSha256: string;
	editorialSha256: string;
}): Promise<StandalonePrepared | null> {
	const priorFile = path.join(input.outputDir, "prepared.json");
	if (!fs.existsSync(priorFile)) return null;
	const prior = fs.readJsonSync(priorFile) as StandalonePrepared;
	const videoPath = path.join(input.runDir, prior.video_path);
	if (
		prior.run_id !== input.runId ||
		prior.main_run_id !== input.mainRunId ||
		prior.main_video_id !== input.mainVideoId ||
		prior.source_sha256 !== input.sourceSha256 ||
		prior.editorial_sha256 !== input.editorialSha256 ||
		!fs.existsSync(videoPath) ||
		(await sha256File(videoPath)) !== prior.artifact_sha256
	)
		return null;
	return prior;
}

export async function prepareStandaloneShort(input: {
	runId: string;
	mainRunId: string;
	specFile?: string;
	root?: string;
}): Promise<StandalonePrepared> {
	const root = input.root ?? ROOT;
	const { run, main } = standaloneRefs(input.runId, input.mainRunId, root);
	const mainVideoId = verifiedMainEpisodeVideoId(main.runDir);
	const editorial = readStandaloneEditorial(run.runDir, input.specFile);
	const sourceVideo = path.resolve(run.runDir, editorial.sourceVideo);
	if (!fs.existsSync(sourceVideo))
		throw new Error(
			`Standalone Short source video does not exist: ${sourceVideo}`,
		);
	const outputDir = path.join(run.runDir, STANDALONE_DIR);
	const sourceSha256 = await sha256File(sourceVideo);
	const editorialSha256 = sha256Text(
		JSON.stringify({
			title: editorial.title,
			hook: editorial.hook,
			sourceVideo: editorial.sourceVideo,
		}),
	);
	const reused = await reusablePrepared({
		runId: input.runId,
		mainRunId: input.mainRunId,
		mainVideoId,
		runDir: run.runDir,
		outputDir,
		sourceSha256,
		editorialSha256,
	});
	if (reused) {
		assertShortObjectiveQa(input.runId, {
			videoPath: path.join(run.runDir, reused.video_path),
			metadata: reused.metadata,
			artifactSha256: reused.artifact_sha256,
			durationSeconds: reused.duration_seconds,
		});
		console.log(
			`[STANDALONE_SHORT_REUSED] run=${input.runId} artifact_sha256=${reused.artifact_sha256}`,
		);
		return reused;
	}
	fs.ensureDirSync(outputDir);
	if (input.specFile)
		fs.copySync(input.specFile, path.join(outputDir, "spec.json"));
	const generated = await generateVerticalShort({
		runId: input.runId,
		runDir: run.runDir,
		mainVideoId,
		outputDir,
		standalone: {
			sourceVideo,
			title: editorial.title,
			hook: editorial.hook,
		},
	});
	assertShortObjectiveQa(input.runId, generated);
	const prepared: StandalonePrepared = {
		schema_version: 1,
		run_id: input.runId,
		main_run_id: input.mainRunId,
		main_video_id: mainVideoId,
		video_path: path.relative(run.runDir, generated.videoPath),
		artifact_sha256: generated.artifactSha256,
		source_video: path.relative(run.runDir, sourceVideo),
		source_sha256: sourceSha256,
		editorial_sha256: editorialSha256,
		duration_seconds: generated.durationSeconds,
		metadata: generated.metadata,
		prepared_at: new Date().toISOString(),
	};
	fs.outputJsonSync(path.join(outputDir, "prepared.json"), prepared, {
		spaces: 2,
	});
	console.log(
		`[STANDALONE_SHORT_PREPARED] run=${input.runId} full_episode=${mainVideoId} ${generated.videoPath} ${generated.artifactSha256} ${generated.durationSeconds.toFixed(2)}s`,
	);
	return prepared;
}

export async function publishStandaloneShort(input: {
	runId: string;
	mainRunId: string;
	dryRun?: boolean;
	root?: string;
}): Promise<{
	status: "PUBLISHED" | "ALREADY_PUBLISHED" | "DRY_RUN";
	shortVideoId?: string;
}> {
	const root = input.root ?? ROOT;
	const { run, main } = standaloneRefs(input.runId, input.mainRunId, root);
	const requestedProfile = process.env.YOUTUBE_CHANNEL_PROFILE?.trim();
	if (requestedProfile && requestedProfile !== run.profile.profileName)
		throw new Error(
			`YOUTUBE_CHANNEL_PROFILE=${requestedProfile} does not match the ${run.bucket} bucket`,
		);
	const outputDir = path.join(run.runDir, STANDALONE_DIR);
	const preparedFile = path.join(outputDir, "prepared.json");
	if (!fs.existsSync(preparedFile))
		throw new Error(
			"Standalone Short is not prepared; run shorts:standalone:prepare first",
		);
	const prepared = fs.readJsonSync(preparedFile) as StandalonePrepared;
	if (
		prepared.run_id !== input.runId ||
		prepared.main_run_id !== input.mainRunId
	)
		throw new Error("Prepared Short does not match the requested runs");
	const mainVideoId = verifiedMainEpisodeVideoId(main.runDir);
	if (mainVideoId !== prepared.main_video_id)
		throw new Error("Full episode changed after the Short was prepared");
	const videoPath = path.join(run.runDir, prepared.video_path);
	if (
		!fs.existsSync(videoPath) ||
		(await sha256File(videoPath)) !== prepared.artifact_sha256
	)
		throw new Error(
			"Prepared Short artifact is missing or changed after preparation",
		);

	const stateFile = path.join(outputDir, "publish_state.json");
	const existing = fs.existsSync(stateFile)
		? (fs.readJsonSync(stateFile) as StandaloneState)
		: null;
	if (existing) {
		if (
			existing.phase === "VERIFIED" &&
			existing.artifact_sha256 === prepared.artifact_sha256 &&
			existing.short_video_id
		) {
			console.log(
				`[STANDALONE_SHORT_ALREADY_PUBLISHED] run=${input.runId} video_id=${existing.short_video_id}`,
			);
			return {
				status: "ALREADY_PUBLISHED",
				shortVideoId: existing.short_video_id,
			};
		}
		throw new Error(
			existing.phase === "VERIFIED"
				? "Standalone Short state is VERIFIED for a different artifact; refusing another insert"
				: `Standalone Short upload is ${existing.phase}; resolve it before retrying`,
		);
	}
	const duplicateRun = standaloneDuplicateElsewhere(
		root,
		input.runId,
		prepared,
	);
	if (duplicateRun)
		throw new Error(
			`Identical Short already exists for ${duplicateRun}; refusing another insert`,
		);
	if (input.dryRun) {
		console.log(
			`[STANDALONE_SHORT_DRY_RUN] run=${input.runId} full_episode=${mainVideoId} artifact_sha256=${prepared.artifact_sha256} title=${prepared.metadata.title}; no upload performed`,
		);
		return { status: "DRY_RUN" };
	}

	const { profile: channelProfile, auth } = await createYouTubeOAuthClient(
		run.profile.profileName,
	);
	await assertYouTubeChannelMatchesProfile(auth, channelProfile);
	const youtube = google.youtube({ version: "v3", auth });
	const mainRemote = (
		await youtube.videos.list({
			part: ["snippet", "status"],
			id: [mainVideoId],
		})
	).data.items?.[0];
	if (
		!mainRemote ||
		mainRemote.snippet?.channelId !== channelProfile.expectedChannelId ||
		mainRemote.status?.privacyStatus !== "public"
	)
		throw new Error(
			"Full episode is not currently public on the expected channel",
		);
	const duplicateOnChannel = await findUploadedVideoByTitle(
		youtube,
		prepared.metadata.title,
	);
	if (duplicateOnChannel)
		throw new Error(
			`A video with this Short title already exists on the channel: ${duplicateOnChannel}`,
		);
	const now = new Date();
	const date = quotaDate(now);
	const attemptsToday = countTodayVideoInsertAttempts(date);
	if (attemptsToday >= 100)
		throw new Error(
			`Shorts upload refused: ${attemptsToday} videos.insert attempts already recorded for ${date} Pacific time`,
		);
	assertShortObjectiveQa(input.runId, {
		videoPath,
		metadata: prepared.metadata,
		artifactSha256: prepared.artifact_sha256,
		durationSeconds: prepared.duration_seconds,
	});

	let state: StandaloneState = {
		schema_version: 1,
		phase: "PRIVATE_UPLOAD_INTENT",
		updated_at: now.toISOString(),
		quota_date: date,
		run_id: input.runId,
		main_run_id: input.mainRunId,
		main_video_id: mainVideoId,
		artifact_sha256: prepared.artifact_sha256,
		source_sha256: prepared.source_sha256,
		editorial_sha256: prepared.editorial_sha256,
	};
	writeState(stateFile, state);
	try {
		const response = await youtube.videos.insert({
			part: ["snippet", "status"],
			requestBody: {
				snippet: {
					title: prepared.metadata.title,
					description: prepared.metadata.description,
					tags: prepared.metadata.tags,
					categoryId: mainRemote.snippet?.categoryId ?? "24",
				},
				status: { privacyStatus: "private" },
			},
			media: { body: fs.createReadStream(videoPath) },
		});
		const videoId = response.data.id;
		const channelId = response.data.snippet?.channelId;
		if (
			!videoId ||
			channelId !== channelProfile.expectedChannelId ||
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
				failure_reason: error instanceof Error ? error.message : String(error),
			};
			writeState(stateFile, state);
		}
		throw error;
	}
	const shortVideoId = state.short_video_id;
	if (!shortVideoId) throw new Error("Standalone Short has no remote video ID");
	const visibility = await ensureYouTubeVideoVisibility(
		auth,
		shortVideoId,
		"public",
	);
	if (visibility.channel_id !== channelProfile.expectedChannelId)
		throw new Error("Standalone Short belongs to a different YouTube channel");
	state = { ...state, phase: "VERIFIED", updated_at: new Date().toISOString() };
	writeState(stateFile, state);
	console.log(
		`[STANDALONE_SHORT_VERIFIED] run=${input.runId} video_id=${shortVideoId} full_episode=${mainVideoId}`,
	);
	return { status: "PUBLISHED", shortVideoId };
}

if (import.meta.main) {
	const [command, runId, arg3, arg4] = process.argv.slice(2);
	const fail = (error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	};
	if (command === "standalone-prepare" && runId && arg3) {
		prepareStandaloneShort({
			runId,
			mainRunId: arg3,
			specFile: arg4 ? path.resolve(arg4) : undefined,
		}).catch(fail);
	} else if (command === "standalone-publish" && runId && arg3) {
		publishStandaloneShort({
			runId,
			mainRunId: arg3,
			dryRun: process.argv.includes("--dry-run"),
		}).catch(fail);
	} else if (command === "replace" && runId && arg3) {
		replaceExistingShort(runId, arg3).catch((error) => {
			console.error(error instanceof Error ? error.message : String(error));
			process.exit(1);
		});
	} else if (command === "prepare" && runId) {
		prepareOnly(runId, arg3 ? path.resolve(arg3) : undefined).catch((error) => {
			console.error(error instanceof Error ? error.message : String(error));
			process.exit(1);
		});
	} else {
		throw new Error(
			"Usage: bun src/scripts/publish_short.ts prepare <bucket>/<run-id> [output-dir] | replace <bucket>/<run-id> <old-short-id> | standalone-prepare <bucket>/<short-run> <bucket>/<full-run> [spec.json] | standalone-publish <bucket>/<short-run> <bucket>/<full-run> [--dry-run]",
		);
	}
}
