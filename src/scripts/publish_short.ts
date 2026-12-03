import path from "node:path";
import fs from "fs-extra";
import { google } from "googleapis";
import { assertObjectiveMediaPublication } from "../domain/objective_qa_gate.js";
import { generateVerticalShort } from "../domain/shorts.js";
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
	assertObjectiveMediaPublication({
		videoPath: generated.videoPath,
		domain: domain as "byosan_money" | "humanity_observatory" | "yawa_archive",
		metadata: generated.metadata,
		contentText: generation.caption_layout?.lines?.join("\n"),
		short: true,
		captionLayout: {
			...generation.caption_layout,
			layout_contract: generation.layout_contract,
		},
	});
}

function writeState(file: string, value: ShortPublishState): void {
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

if (import.meta.main) {
	const [command, runId, arg3] = process.argv.slice(2);
	if (command === "replace" && runId && arg3) {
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
			"Usage: bun src/scripts/publish_short.ts prepare <bucket>/<run-id> [output-dir] | replace <bucket>/<run-id> <old-short-id>",
		);
	}
}
