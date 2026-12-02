import path from "node:path";
import fs from "fs-extra";
import { google } from "googleapis";
import { TwitterApi } from "twitter-api-v2";
import { type AssetStore, BaseAgent, ROOT, RunStage } from "../../io/core.js";
import {
	assertPublishedUrlSharingConfigured,
	sendAlert,
	sendPublishedUrlNotice,
} from "../../io/utils/discord.js";
import { ensureYouTubeVideoVisibility } from "../../io/utils/youtube_visibility.js";
import {
	asDancerPublicationState,
	buildYouTubeStatus,
	uploadAndVerifyCaption,
	verifyScheduledPublish,
} from "../dancer_publication.js";
import { assertObjectiveMediaPublication } from "../objective_qa_gate.js";
import {
	loadPublicationState,
	sha256File,
	transitionPublication,
	tryReuseCanonicalPublication,
} from "../publication_state.js";
import type { AgentState, AppConfig, PublishResults } from "../types.js";
import { validateCredentials } from "../validation.js";
import {
	assertYouTubeChannelMatchesProfile,
	createYouTubeOAuthClient,
	getYouTubeProfile,
} from "../youtube_profiles.js";

type DiscordNotifications = NonNullable<
	AppConfig["steps"]["youtube"]
>["discord_notifications"];

type PublishNotice = {
	runId: string;
	title: string;
	channelTitle?: string;
	videoId?: string;
};

export async function notifyPublishEvent(
	settings: DiscordNotifications,
	event: "start" | "complete",
	notice: PublishNotice,
	send: typeof sendAlert = sendAlert,
): Promise<string | undefined> {
	if (event === "start") {
		if (!settings.publish_start) return undefined;
		await send("Publish started on YouTube", "publish_start", {
			title: notice.title,
			runId: notice.runId,
			state: "PUBLISH_STARTED",
		});
		return undefined;
	}
	if (!notice.videoId) {
		throw new Error("Published YouTube video is missing its verified video ID");
	}
	return await sendPublishedUrlNotice({
		title: notice.title,
		channelTitle: notice.channelTitle,
		videoId: notice.videoId,
		runId: notice.runId,
	});
}

function availablePublicContentText(
	runDir: string,
	state: AgentState,
): string | undefined {
	const text = [state.script?.lines.map((line) => line.text).join("\n") ?? ""];
	for (const name of [
		"script.json",
		"video.lrc",
		"captions.lrc",
		"lyrics.txt",
	]) {
		const file = path.join(runDir, name);
		if (fs.existsSync(file) && fs.statSync(file).size <= 5 * 1024 * 1024)
			text.push(fs.readFileSync(file, "utf8"));
	}
	const manifestFile = path.join(runDir, "compilation_manifest.json");
	if (fs.existsSync(manifestFile)) {
		const manifest: unknown = fs.readJsonSync(manifestFile);
		const trackRunIds =
			manifest && typeof manifest === "object" && "track_run_ids" in manifest
				? manifest.track_run_ids
				: undefined;
		if (Array.isArray(trackRunIds)) {
			const humanityRunsDir = path.resolve(ROOT, "runs/humanity_observatory");
			for (const runId of trackRunIds) {
				if (
					typeof runId !== "string" ||
					!runId.startsWith("humanity_observatory/")
				)
					continue;
				const sourceDir = path.resolve(ROOT, "runs", runId);
				if (!sourceDir.startsWith(`${humanityRunsDir}${path.sep}`)) continue;
				const lyricsFile = path.join(sourceDir, "lyrics.txt");
				if (
					fs.existsSync(lyricsFile) &&
					fs.statSync(lyricsFile).size <= 5 * 1024 * 1024
				)
					text.push(fs.readFileSync(lyricsFile, "utf8"));
			}
		}
	}
	const combined = text.filter(Boolean).join("\n");
	return combined || undefined;
}

export class PublishAgent extends BaseAgent {
	constructor(store: AssetStore) {
		super(store, RunStage.PUBLISH);
		this.validateInitialization();
	}

	private validateInitialization() {
		const enabledProviders = {
			youtube: !!this.config.steps.youtube?.enabled,
			twitter: !!this.config.steps.twitter?.enabled,
		};
		if (enabledProviders.youtube || enabledProviders.twitter) {
			validateCredentials(enabledProviders);
		}
		if (enabledProviders.youtube) {
			assertPublishedUrlSharingConfigured();
			const profileName = process.env.YOUTUBE_CHANNEL_PROFILE?.trim();
			if (!profileName) {
				throw new Error(
					"YouTube publish requires an explicit channel profile (byosan, yawa, or humanity)",
				);
			}
			getYouTubeProfile(profileName);
		}
	}

	async run(state: AgentState): Promise<PublishResults> {
		const publishVideoPath = this.resolvePublishVideoPath(state);
		if (publishVideoPath) {
			this.store.updateState({ publish_video_path: publishVideoPath });
		}
		this.assertNoFallbackPublish(state);
		this.logInput({
			video_path: state.video_path,
			publish_video_path: publishVideoPath,
			metadata: state.metadata,
		});
		const results: PublishResults = {};
		const ytStep = this.config.steps.youtube;
		if (ytStep?.enabled) {
			const notice = {
				runId: state.run_id,
				title: state.metadata?.title || "N/A",
			};
			await notifyPublishEvent(ytStep.discord_notifications, "start", notice);
			results.youtube = await this.uploadToYouTube(state, this.config, {
				publishVideoPath,
			});
			if (results.youtube?.status === "uploaded") {
				const videoId = results.youtube.video_id;
				if (!videoId) {
					throw new Error(
						"Published YouTube video is missing its verified video ID",
					);
				}
				const receiptPath = path.join(
					this.store.runDir,
					"publish",
					"receipt.json",
				);
				const previousReceipt = fs.existsSync(receiptPath)
					? (fs.readJsonSync(receiptPath) as {
							youtube?: {
								video_id?: string;
								discord_url_message_id?: string;
							};
						})
					: undefined;
				const previousYoutubeReceipt = previousReceipt?.youtube;
				const previousMessageId =
					previousYoutubeReceipt?.video_id === videoId
						? previousYoutubeReceipt?.discord_url_message_id
						: undefined;
				results.youtube.discord_url_message_id =
					previousMessageId ||
					(await notifyPublishEvent(ytStep.discord_notifications, "complete", {
						...notice,
						channelTitle: results.youtube.channel_title,
						videoId,
					}));
			}
		}
		const twStep = this.config.steps.twitter;
		if (twStep?.enabled) {
			results.twitter = await this.postToTwitter(state, this.config);
			if (results.twitter?.status === "posted") {
				await sendAlert(
					"🐦 **Successfully Posted** to Twitter (X)!",
					"publish",
					{
						tweetId: results.twitter.tweet_id || "N/A",
						title: state.metadata?.title || "N/A",
						runId: state.run_id,
					},
				);
			}
		}
		this.logOutput(results);
		if (Object.keys(results).length > 0) {
			const receiptPath = path.join(
				this.store.runDir,
				"publish",
				"receipt.json",
			);
			fs.ensureDirSync(path.dirname(receiptPath));
			const dancer = asDancerPublicationState(state);
			fs.writeJsonSync(
				receiptPath,
				{
					...results,
					...(dancer.source_artifact_sha256
						? { source_artifact_sha256: dancer.source_artifact_sha256 }
						: {}),
				},
				{ spaces: 2 },
			);
		}
		return results;
	}

	private assertNoFallbackPublish(state: AgentState): void {
		const metadata = state.metadata;
		const metadataText = [
			metadata?.title,
			metadata?.description,
			metadata?.thumbnail_title,
			...(metadata?.tags || []),
		]
			.filter(Boolean)
			.join("\n")
			.toLowerCase();
		if (
			/\bfallback\b/.test(metadataText) ||
			metadataText.includes("reused because") ||
			metadataText.includes("cached fallback")
		) {
			throw new Error(
				"YouTube publish blocked: fallback metadata is prohibited and must be deleted, not published.",
			);
		}
	}

	private async uploadToYouTube(
		state: AgentState,
		cfg: AppConfig,
		options: { publishVideoPath?: string } = {},
	): Promise<PublishResults["youtube"]> {
		const ytCfg = cfg.steps.youtube;
		if (!ytCfg) throw new Error("YouTube config missing");
		if (!ytCfg.default_visibility) {
			throw new Error(
				`YouTube publish failed: steps.youtube.default_visibility is missing for domain '${this.store.domainId}'`,
			);
		}

		const profile = getYouTubeProfile(
			process.env.YOUTUBE_CHANNEL_PROFILE?.trim(),
		);
		if (state.bucket !== profile.bucket) {
			throw new Error(
				`YouTube publish blocked: run bucket '${state.bucket}' does not match profile bucket '${profile.bucket}' for '${profile.profileName}'`,
			);
		}

		console.log(
			`[PUBLISH:CONFIG] domain=${this.store.domainId} upload_visibility=private requested_visibility=${ytCfg.default_visibility}`,
		);
		console.log(
			`[PUBLISH:DESTINATION] bucket=${state.bucket} expected_bucket=${profile.bucket} profile=${profile.profileName}`,
		);

		const dancer = asDancerPublicationState(state);
		const { thumbnail_path: thumbnailPath } = state;
		const videoPath =
			options.publishVideoPath || this.resolvePublishVideoPath(state);
		if (!videoPath) throw new Error("Video path missing");
		if (!fs.existsSync(videoPath)) {
			throw new Error(`Video path does not exist: ${videoPath}`);
		}
		const artifactSha256 =
			dancer.source_artifact_sha256 || sha256File(videoPath);
		const requestedVisibility = dancer.publish_at
			? "scheduled"
			: ytCfg.default_visibility;
		console.log(`[PUBLISH:VIDEO] source=${videoPath} sha256=${artifactSha256}`);

		const { auth } = await createYouTubeOAuthClient(profile.profileName);
		const youtube = google.youtube({ version: "v3", auth });
		await assertYouTubeChannelMatchesProfile(auth, profile);

		const reusable = await tryReuseCanonicalPublication(
			youtube,
			this.store.runDir,
			artifactSha256,
			profile,
		);
		if (reusable?.state.phase === "VERIFIED") {
			console.log(
				`[PUBLISH:IDEMPOTENT_REUSE] video_id=${reusable.result.video_id}`,
			);
			return reusable.result;
		}
		const stored = loadPublicationState(this.store.runDir);
		if (
			stored &&
			!stored.video_id &&
			(stored.phase === "PRIVATE_UPLOAD_INTENT" ||
				stored.phase === "UNCERTAIN_REMOTE_COMMIT")
		) {
			throw new Error(
				`Canonical publish state is ${stored.phase} without a verified video id; refusing videos.insert until the remote commit is resolved`,
			);
		}

		let videoId: string;
		let channelId: string;
		let channelTitle: string;
		let publishedAt: string;
		let observedPrivacy = reusable?.result.privacy_status ?? "unknown";

		if (reusable) {
			videoId = reusable.result.video_id || "";
			channelId = reusable.result.channel_id || "";
			channelTitle =
				reusable.result.channel_title || profile.expectedChannelTitle;
			publishedAt = reusable.result.published_at || "";
			if (!videoId || !channelId) {
				throw new Error(
					"Canonical reusable publication is missing remote identity",
				);
			}
			if (
				observedPrivacy !== "private" &&
				ytCfg.default_visibility !== "private" &&
				!dancer.publish_at &&
				observedPrivacy === ytCfg.default_visibility
			) {
				transitionPublication(this.store.runDir, {
					run_id: state.run_id,
					artifact_sha256: artifactSha256,
					requested_visibility: requestedVisibility,
					phase: "VERIFIED",
					video_id: videoId,
					channel_id: channelId,
					channel_title: channelTitle,
					observed_visibility: observedPrivacy,
				});
				return reusable.result;
			}
			if (observedPrivacy !== "private") {
				throw new Error(
					`Resumable publication expected private staging, got ${observedPrivacy}`,
				);
			}
		} else {
			if (!state.metadata)
				throw new Error(
					"Objective pre-publish QA requires complete public metadata.",
				);
			if (
				!(
					["byosan_money", "humanity_observatory", "yawa_archive"] as string[]
				).includes(state.bucket)
			)
				throw new Error(
					`Objective pre-publish QA does not recognize publication domain: ${state.bucket}`,
				);
			assertObjectiveMediaPublication({
				videoPath,
				domain: state.bucket as
					| "byosan_money"
					| "humanity_observatory"
					| "yawa_archive",
				metadata: state.metadata,
				contentText: availablePublicContentText(this.store.runDir, state),
			});
			transitionPublication(this.store.runDir, {
				run_id: state.run_id,
				artifact_sha256: artifactSha256,
				requested_visibility: requestedVisibility,
				phase: "PRIVATE_UPLOAD_INTENT",
			});
			const response = await (async () => {
				try {
					return await youtube.videos.insert({
						part: ["snippet", "status"],
						requestBody: this.createYouTubeSnippet(state, ytCfg),
						media: { body: fs.createReadStream(videoPath) },
					});
				} catch (error) {
					transitionPublication(this.store.runDir, {
						run_id: state.run_id,
						artifact_sha256: artifactSha256,
						requested_visibility: requestedVisibility,
						phase: "UNCERTAIN_REMOTE_COMMIT",
						failure_reason:
							error instanceof Error ? error.message : String(error),
					});
					throw error;
				}
			})();
			const snippet = response.data.snippet;
			const status = response.data.status;
			videoId = response.data.id || "";
			channelId = snippet?.channelId || "";
			channelTitle = snippet?.channelTitle || "";
			publishedAt = snippet?.publishedAt ?? "";
			if (!videoId || !channelId || !channelTitle || !status?.privacyStatus) {
				transitionPublication(this.store.runDir, {
					run_id: state.run_id,
					artifact_sha256: artifactSha256,
					requested_visibility: requestedVisibility,
					phase: "UNCERTAIN_REMOTE_COMMIT",
					video_id: videoId || undefined,
					channel_id: channelId || undefined,
					channel_title: channelTitle || undefined,
					failure_reason:
						"YouTube upload response is missing remote identity/status",
				});
				throw new Error(
					"YouTube upload response is missing remote identity/status",
				);
			}
			if (status.privacyStatus !== "private") {
				transitionPublication(this.store.runDir, {
					run_id: state.run_id,
					artifact_sha256: artifactSha256,
					requested_visibility: requestedVisibility,
					phase: "UNCERTAIN_REMOTE_COMMIT",
					video_id: videoId,
					channel_id: channelId,
					channel_title: channelTitle,
					observed_visibility: status.privacyStatus,
					failure_reason: `insert returned ${status.privacyStatus} instead of private`,
				});
				throw new Error(
					`YouTube upload must stage private; insert returned privacyStatus=${status.privacyStatus}`,
				);
			}
			observedPrivacy = status.privacyStatus;
			transitionPublication(this.store.runDir, {
				run_id: state.run_id,
				artifact_sha256: artifactSha256,
				requested_visibility: requestedVisibility,
				phase: "PRIVATE_UPLOADED",
				video_id: videoId,
				channel_id: channelId,
				channel_title: channelTitle,
				observed_visibility: observedPrivacy,
			});
		}

		let privateAttestation: Awaited<
			ReturnType<typeof ensureYouTubeVideoVisibility>
		>;
		try {
			privateAttestation = await ensureYouTubeVideoVisibility(
				auth,
				videoId,
				"private",
			);
		} catch (error) {
			transitionPublication(this.store.runDir, {
				run_id: state.run_id,
				artifact_sha256: artifactSha256,
				requested_visibility: requestedVisibility,
				phase: "UNCERTAIN_REMOTE_COMMIT",
				video_id: videoId,
				channel_id: channelId,
				channel_title: channelTitle,
				failure_reason: error instanceof Error ? error.message : String(error),
			});
			throw error;
		}
		console.log(`[PUBLISH:PRIVATE_VERIFIED] video_id=${videoId}`);
		transitionPublication(this.store.runDir, {
			run_id: state.run_id,
			artifact_sha256: artifactSha256,
			requested_visibility: requestedVisibility,
			phase: "REMOTE_VERIFIED",
			video_id: videoId,
			channel_id: channelId,
			channel_title: channelTitle,
			observed_visibility: privateAttestation.current_privacy_status,
		});

		if (thumbnailPath) {
			try {
				await this.setYouTubeThumbnail(youtube, videoId, thumbnailPath);
			} catch (error) {
				if (dancer.source_manifest_path) throw error;
				console.warn(
					`YouTube thumbnail upload skipped for ${videoId}: ${(error as Error).message}`,
				);
			}
		}
		if (dancer.caption_path) {
			await uploadAndVerifyCaption(
				youtube,
				videoId,
				dancer.caption_path,
				this.store.runDir,
			);
		}

		let visibilityAttestation = privateAttestation;
		if (dancer.publish_at) {
			await verifyScheduledPublish(
				youtube,
				videoId,
				dancer.publish_at,
				this.store.runDir,
			);
		} else if (ytCfg.default_visibility !== "private") {
			visibilityAttestation = await ensureYouTubeVideoVisibility(
				auth,
				videoId,
				ytCfg.default_visibility,
			);
		}
		transitionPublication(this.store.runDir, {
			run_id: state.run_id,
			artifact_sha256: artifactSha256,
			requested_visibility: requestedVisibility,
			phase: "VISIBILITY_APPLIED",
			video_id: videoId,
			channel_id: channelId,
			channel_title: channelTitle,
			observed_visibility: visibilityAttestation.current_privacy_status,
		});
		fs.writeJsonSync(
			path.join(this.store.runDir, "publish", "visibility_attestation.json"),
			{
				...visibilityAttestation,
				staged_private: true,
				private_verified_at: privateAttestation.verified_at,
				...(dancer.publish_at ? { scheduled_for: dancer.publish_at } : {}),
			},
			{ spaces: 2 },
		);
		transitionPublication(this.store.runDir, {
			run_id: state.run_id,
			artifact_sha256: artifactSha256,
			requested_visibility: requestedVisibility,
			phase: "VERIFIED",
			video_id: videoId,
			channel_id: channelId,
			channel_title: channelTitle,
			observed_visibility: visibilityAttestation.current_privacy_status,
		});
		return {
			status: "uploaded",
			video_id: videoId,
			channel_id: channelId,
			channel_title: channelTitle,
			privacy_status: visibilityAttestation.current_privacy_status,
			published_at: publishedAt,
		};
	}

	private createYouTubeSnippet(
		state: AgentState,
		ytCfg: NonNullable<AppConfig["steps"]["youtube"]>,
	) {
		const metadata = state.metadata;
		return {
			snippet: {
				title: (metadata?.title || "").substring(0, ytCfg.max_title_length),
				description: (metadata?.description || "").substring(
					0,
					ytCfg.max_description_length,
				),
				tags: [...(ytCfg.default_tags || []), ...(metadata?.tags || [])],
				categoryId: (ytCfg.category_id || 24).toString(),
			},
			status: buildYouTubeStatus(state),
		};
	}

	private async setYouTubeThumbnail(
		youtube: ReturnType<typeof google.youtube>,
		videoId: string,
		thumbnailPath: string,
	) {
		const sizeBytes = fs.statSync(thumbnailPath).size;
		if (sizeBytes > 2 * 1024 * 1024) {
			throw new Error(`YouTube thumbnail exceeds 2 MB: ${sizeBytes} bytes`);
		}
		await youtube.thumbnails.set({
			videoId,
			media: {
				mimeType:
					path.extname(thumbnailPath).toLowerCase() === ".jpg" ||
					path.extname(thumbnailPath).toLowerCase() === ".jpeg"
						? "image/jpeg"
						: "image/png",
				body: fs.createReadStream(thumbnailPath),
			},
		});
		let thumbnailVariants: string[] = [];
		for (let attempt = 0; attempt < 6; attempt++) {
			const response = await youtube.videos.list({
				part: ["snippet"],
				id: [videoId],
			});
			thumbnailVariants = Object.keys(
				response.data.items?.[0]?.snippet?.thumbnails ?? {},
			);
			if (
				["default", "medium", "high"].every((key) =>
					thumbnailVariants.includes(key),
				)
			)
				break;
			await new Promise((resolve) => setTimeout(resolve, 3000));
		}
		if (
			!["default", "medium", "high"].every((key) =>
				thumbnailVariants.includes(key),
			)
		) {
			throw new Error(
				`Thumbnail update could not be verified for ${videoId}; variants=${thumbnailVariants.join(",")}`,
			);
		}
		fs.writeJsonSync(
			path.join(this.store.runDir, "publish", "thumbnail_attestation.json"),
			{
				video_id: videoId,
				source_path: thumbnailPath,
				mime_type:
					path.extname(thumbnailPath).toLowerCase() === ".jpg" ||
					path.extname(thumbnailPath).toLowerCase() === ".jpeg"
						? "image/jpeg"
						: "image/png",
				size_bytes: sizeBytes,
				api_update_status: "succeeded",
				thumbnail_variants: thumbnailVariants,
				verified_at: new Date().toISOString(),
			},
			{ spaces: 2 },
		);
	}

	private async postToTwitter(
		state: AgentState,
		cfg: AppConfig,
	): Promise<PublishResults["twitter"]> {
		const twCfg = cfg.steps.twitter;
		if (!twCfg) throw new Error("Twitter config missing");
		const client = this.createTwitterClient();
		const { metadata } = state;
		const videoPath = this.resolvePublishVideoPath(state);
		let mediaId: string | undefined;
		if (videoPath && fs.existsSync(videoPath)) {
			mediaId = await client.v1.uploadMedia(videoPath);
		}
		const tweetText = this.createTweetText(metadata);
		const tweetPayload = { text: tweetText } as {
			text: string;
			media?: { media_ids: string[] };
		};
		if (mediaId) tweetPayload.media = { media_ids: [mediaId] };
		const response = await client.v2.tweet(tweetPayload as { text: string });
		return { status: "posted", tweet_id: response.data.id || "" };
	}

	private createTwitterClient() {
		const appKey = process.env.X_API_KEY;
		const appSecret = process.env.X_API_SECRET;
		const accessToken = process.env.X_ACCESS_TOKEN;
		const accessSecret = process.env.X_ACCESS_SECRET;
		if (!appKey || !appSecret || !accessToken || !accessSecret) {
			throw new Error(
				"X authentication failed: X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, and X_ACCESS_SECRET are required",
			);
		}
		return new TwitterApi({ appKey, appSecret, accessToken, accessSecret });
	}

	private createTweetText(metadata?: AgentState["metadata"]) {
		const tags = (metadata?.tags || []).map((tag) => `#${tag}`).join(" ");
		return `${metadata?.title || ""}\n\n${tags}`.substring(0, 280);
	}

	public previewPublishVideoPath(state: AgentState): string {
		return this.resolvePublishVideoPath(state);
	}

	private resolvePublishVideoPath(state: AgentState): string {
		const candidate =
			process.env.PUBLISH_VIDEO_PATH?.trim() ||
			state.publish_video_path?.trim() ||
			state.video_path?.trim();
		if (!candidate) return "";
		const resolved = path.isAbsolute(candidate)
			? candidate
			: path.join(this.store.runDir, candidate);
		state.publish_video_path = resolved;
		return resolved;
	}
}
