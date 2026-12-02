import type { google, youtube_v3 } from "googleapis";
import type { YouTubeProfile } from "./youtube_profiles.js";

type YouTube = ReturnType<typeof google.youtube>;
type VideoResource = youtube_v3.Schema$Video;

export type YouTubeReadinessOptions = {
	maxAttempts?: number;
	pollIntervalMs?: number;
};

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Wait for YouTube to finish processing a video already confirmed public. */
export async function waitForProcessedPublicVideo(
	youtube: YouTube,
	videoId: string,
	profile: YouTubeProfile,
	options: YouTubeReadinessOptions = {},
): Promise<VideoResource> {
	const maxAttempts = options.maxAttempts ?? 40;
	const pollIntervalMs = options.pollIntervalMs ?? 15_000;
	if (!Number.isInteger(maxAttempts) || maxAttempts < 1)
		throw new Error("YouTube readiness maxAttempts must be a positive integer");
	if (!Number.isFinite(pollIntervalMs) || pollIntervalMs < 0)
		throw new Error("YouTube readiness pollIntervalMs must be non-negative");

	for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
		const response = await youtube.videos.list({
			part: ["snippet", "status"],
			id: [videoId],
		});
		const video = response.data.items?.[0];
		if (!video)
			throw new Error(
				`YouTube video ${videoId} was not found while awaiting processing`,
			);
		if (
			video.id !== videoId ||
			video.snippet?.channelId !== profile.expectedChannelId
		)
			throw new Error(
				`YouTube video ${videoId} is not on ${profile.expectedChannelId}`,
			);
		if (video.status?.privacyStatus !== "public")
			throw new Error(
				`YouTube video ${videoId} must remain public while awaiting processing; observed ${video.status?.privacyStatus ?? "unknown"}`,
			);
		if (video.status.uploadStatus === "processed") return video;
		if (video.status.uploadStatus !== "uploaded")
			throw new Error(
				`YouTube video ${videoId} cannot be used: upload status is ${video.status.uploadStatus ?? "unknown"}`,
			);
		if (attempt < maxAttempts) await sleep(pollIntervalMs);
	}
	throw new Error(
		`PENDING: YouTube video ${videoId} did not finish processing after ${maxAttempts} checks`,
	);
}
