import type { google, youtube_v3 } from "googleapis";
import { ensureYouTubeVideoVisibility } from "../io/utils/youtube_visibility.js";
import type { YouTubeProfile } from "./youtube_profiles.js";
import { waitForProcessedPublicVideo } from "./youtube_readiness.js";

type YouTube = ReturnType<typeof google.youtube>;
type SetVisibility = typeof ensureYouTubeVideoVisibility;

type VideoResource = youtube_v3.Schema$Video;

export type VerifiedVideoReplacement = {
	channel_id: string;
	old_video_id: string;
	old_video_url: string;
	old_video_privacy_status: "private";
	replacement_video_id: string;
	replacement_video_url: string;
	replacement_video_privacy_status: "public";
	linked_short_id: string;
	linked_short_url: string;
	linked_short_privacy_status: "public";
	verified_at: string;
};

async function readVideo(
	youtube: YouTube,
	videoId: string,
): Promise<VideoResource> {
	const response = await youtube.videos.list({
		part: ["snippet", "status"],
		id: [videoId],
	});
	const video = response.data.items?.[0];
	if (!video)
		throw new Error(`Replacement verification could not find video ${videoId}`);
	return video;
}

function assertPublicChannelVideo(
	video: VideoResource,
	videoId: string,
	profile: YouTubeProfile,
): void {
	if (
		video.id !== videoId ||
		video.snippet?.channelId !== profile.expectedChannelId ||
		video.status?.privacyStatus !== "public" ||
		video.status.uploadStatus !== "processed"
	) {
		throw new Error(
			`Replacement requires processed public video ${videoId} on ${profile.expectedChannelId}`,
		);
	}
}

function nextDescription(
	current: VideoResource,
	label: "本編はこちら：" | "ショート動画:",
	url: string,
): string {
	const snippet = current.snippet;
	if (!snippet?.title || !snippet.categoryId) {
		throw new Error(
			`Replacement video ${current.id ?? "unknown"} has incomplete metadata`,
		);
	}
	const escapedLabel =
		label === "本編はこちら：" ? "本編はこちら[：:]" : "ショート動画:";
	const pattern = new RegExp(
		`\\n*${escapedLabel} ?https:\\/\\/www\\.youtube\\.com\\/(?:watch\\?v=|shorts\\/)[A-Za-z0-9_-]+`,
		"g",
	);
	const body = (snippet.description ?? "").replace(pattern, "").trim();
	const link = `${label}${url}`;
	const next = `${body}\n\n${link}`.trim();
	if (next.length > 5000) {
		throw new Error(
			`Replacement description for ${current.id ?? "unknown"} exceeds 5000 characters`,
		);
	}
	return next;
}

async function updateDescription(
	youtube: YouTube,
	video: VideoResource,
	description: string,
	label: "本編はこちら：" | "ショート動画:",
	url: string,
): Promise<void> {
	const snippet = video.snippet;
	if (!snippet?.title || !snippet.categoryId) {
		throw new Error(
			`Replacement video ${video.id ?? "unknown"} has incomplete metadata`,
		);
	}
	const line = `${label}${url}`;
	if (
		(snippet.description ?? "")
			.split("\n")
			.filter((value) => value.trim() === line).length === 1
	)
		return;
	await youtube.videos.update({
		part: ["snippet"],
		requestBody: {
			id: video.id ?? undefined,
			snippet: {
				title: snippet.title,
				description,
				categoryId: snippet.categoryId,
				tags: snippet.tags ?? undefined,
				defaultLanguage: snippet.defaultLanguage ?? undefined,
				defaultAudioLanguage: snippet.defaultAudioLanguage ?? undefined,
			},
		},
	});
	const verified = await readVideo(youtube, video.id ?? "");
	if (
		(verified.snippet?.description ?? "")
			.split("\n")
			.filter((value) => value.trim() === line).length !== 1
	) {
		throw new Error(
			`Replacement link read-back failed for ${video.id ?? "unknown"}`,
		);
	}
}

export async function linkExistingShortAndPrivatizeSupersededVideo(input: {
	youtube: YouTube;
	auth: InstanceType<typeof google.auth.OAuth2>;
	profile: YouTubeProfile;
	oldVideoId: string;
	replacementVideoId: string;
	shortVideoId: string;
	setVisibility?: SetVisibility;
}): Promise<VerifiedVideoReplacement> {
	const { youtube, profile } = input;
	for (const [kind, id] of [
		["old video", input.oldVideoId],
		["replacement video", input.replacementVideoId],
		["linked Short", input.shortVideoId],
	] as const) {
		if (!/^[A-Za-z0-9_-]{11}$/.test(id))
			throw new Error(`Invalid YouTube ${kind} ID: ${id}`);
	}
	if (
		input.oldVideoId === input.replacementVideoId ||
		input.oldVideoId === input.shortVideoId
	) {
		throw new Error(
			"Replacement video, old video, and Short IDs must be distinct",
		);
	}

	const replacement = await waitForProcessedPublicVideo(
		youtube,
		input.replacementVideoId,
		profile,
	);
	assertPublicChannelVideo(replacement, input.replacementVideoId, profile);
	const oldVideo = await readVideo(youtube, input.oldVideoId);
	if (
		oldVideo.snippet?.channelId !== profile.expectedChannelId ||
		!(
			oldVideo.status?.privacyStatus === "public" ||
			oldVideo.status?.privacyStatus === "private"
		)
	) {
		throw new Error(
			`Superseded video ${input.oldVideoId} is not verified on the expected channel`,
		);
	}
	const linkedShort = await readVideo(youtube, input.shortVideoId);
	assertPublicChannelVideo(linkedShort, input.shortVideoId, profile);

	const replacementUrl = `https://www.youtube.com/watch?v=${input.replacementVideoId}`;
	const shortUrl = `https://www.youtube.com/shorts/${input.shortVideoId}`;
	await updateDescription(
		youtube,
		linkedShort,
		nextDescription(linkedShort, "本編はこちら：", replacementUrl),
		"本編はこちら：",
		replacementUrl,
	);
	const refreshedReplacement = await readVideo(
		youtube,
		input.replacementVideoId,
	);
	assertPublicChannelVideo(
		refreshedReplacement,
		input.replacementVideoId,
		profile,
	);
	await updateDescription(
		youtube,
		refreshedReplacement,
		nextDescription(refreshedReplacement, "ショート動画:", shortUrl),
		"ショート動画:",
		shortUrl,
	);

	const visibility = await (
		input.setVisibility ?? ensureYouTubeVideoVisibility
	)(input.auth, input.oldVideoId, "private");
	if (
		visibility.channel_id !== profile.expectedChannelId ||
		visibility.current_privacy_status !== "private"
	) {
		throw new Error(
			`Superseded video ${input.oldVideoId} did not verify private on the expected channel`,
		);
	}
	return {
		channel_id: profile.expectedChannelId,
		old_video_id: input.oldVideoId,
		old_video_url: `https://www.youtube.com/watch?v=${input.oldVideoId}`,
		old_video_privacy_status: "private",
		replacement_video_id: input.replacementVideoId,
		replacement_video_url: replacementUrl,
		replacement_video_privacy_status: "public",
		linked_short_id: input.shortVideoId,
		linked_short_url: shortUrl,
		linked_short_privacy_status: "public",
		verified_at: new Date().toISOString(),
	};
}
