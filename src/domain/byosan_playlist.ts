import { google } from "googleapis";
import {
	assertYouTubeChannelMatchesProfile,
	createYouTubeOAuthClient,
	YOUTUBE_PROFILES,
} from "./youtube_profiles.js";
import { waitForProcessedPublicVideo } from "./youtube_readiness.js";

export const BYOSAN_PLAYLIST_TITLE = "秒算マネー | Byosan";
export const BYOSAN_PLAYLIST_DESCRIPTION =
	"秒算マネーの市場構造・データ解説をまとめた再生リストです。";

type YouTube = ReturnType<typeof google.youtube>;

async function findByosanPlaylist(
	youtube: YouTube,
): Promise<string | undefined> {
	const knownTitles = new Set([
		BYOSAN_PLAYLIST_TITLE.toLocaleLowerCase(),
		"秒算マネー",
		"byosan",
	]);
	let pageToken: string | undefined;
	const matches: Array<{ id: string; exact: boolean }> = [];
	do {
		const page = await youtube.playlists.list({
			part: ["snippet", "status"],
			mine: true,
			maxResults: 50,
			pageToken,
		});
		for (const item of page.data.items ?? []) {
			const id = item.id;
			const title = item.snippet?.title?.trim().toLocaleLowerCase();
			if (id && title && knownTitles.has(title))
				matches.push({
					id,
					exact: title === BYOSAN_PLAYLIST_TITLE.toLocaleLowerCase(),
				});
		}
		pageToken = page.data.nextPageToken ?? undefined;
	} while (pageToken);
	matches.sort((left, right) => Number(right.exact) - Number(left.exact));
	return matches[0]?.id;
}

async function playlistContainsVideo(
	youtube: YouTube,
	playlistId: string,
	videoId: string,
): Promise<boolean> {
	const page = await youtube.playlistItems.list({
		part: ["contentDetails"],
		playlistId,
		videoId,
		maxResults: 1,
	});
	return (page.data.items ?? []).some(
		(item) => item.contentDetails?.videoId === videoId,
	);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function ensureVideoInPlaylist(
	youtube: YouTube,
	playlistId: string,
	videoId: string,
	options: { maxReadAttempts?: number; pollIntervalMs?: number } = {},
): Promise<void> {
	const maxReadAttempts = options.maxReadAttempts ?? 15;
	const pollIntervalMs = options.pollIntervalMs ?? 2_000;
	if (!Number.isInteger(maxReadAttempts) || maxReadAttempts < 1)
		throw new Error("Playlist read-back attempts must be a positive integer");
	if (!Number.isFinite(pollIntervalMs) || pollIntervalMs < 0)
		throw new Error("Playlist read-back interval must be non-negative");
	if (await playlistContainsVideo(youtube, playlistId, videoId)) return;
	await youtube.playlistItems.insert({
		part: ["snippet"],
		requestBody: {
			snippet: {
				playlistId,
				position: 0,
				resourceId: { kind: "youtube#video", videoId },
			},
		},
	});
	for (let attempt = 1; attempt <= maxReadAttempts; attempt += 1) {
		if (await playlistContainsVideo(youtube, playlistId, videoId)) return;
		if (attempt < maxReadAttempts) await sleep(pollIntervalMs);
	}
	throw new Error(
		`Byosan playlist read-back does not contain ${videoId} after ${maxReadAttempts} checks`,
	);
}

export async function ensureByosanPlaylistForPublicVideo(
	videoId: string,
): Promise<{
	playlistId: string;
	playlistUrl: string;
}> {
	if (!/^[A-Za-z0-9_-]{11}$/.test(videoId))
		throw new Error(`Invalid YouTube video ID for Byosan playlist: ${videoId}`);
	const profile = YOUTUBE_PROFILES.byosan;
	const { auth } = await createYouTubeOAuthClient(profile.profileName);
	await assertYouTubeChannelMatchesProfile(auth, profile);
	const youtube = google.youtube({ version: "v3", auth });
	await waitForProcessedPublicVideo(youtube, videoId, profile);

	let playlistId = await findByosanPlaylist(youtube);
	if (playlistId) {
		await youtube.playlists.update({
			part: ["snippet", "status"],
			requestBody: {
				id: playlistId,
				snippet: {
					title: BYOSAN_PLAYLIST_TITLE,
					description: BYOSAN_PLAYLIST_DESCRIPTION,
				},
				status: { privacyStatus: "public" },
			},
		});
	} else {
		const created = await youtube.playlists.insert({
			part: ["snippet", "status"],
			requestBody: {
				snippet: {
					title: BYOSAN_PLAYLIST_TITLE,
					description: BYOSAN_PLAYLIST_DESCRIPTION,
				},
				status: { privacyStatus: "public" },
			},
		});
		playlistId = created.data.id ?? undefined;
	}
	if (!playlistId)
		throw new Error("YouTube did not return a Byosan playlist ID");
	await ensureVideoInPlaylist(youtube, playlistId, videoId);
	const confirmed = await youtube.playlists.list({
		part: ["snippet", "status"],
		id: [playlistId],
		maxResults: 1,
	});
	const observed = confirmed.data.items?.[0];
	if (
		observed?.snippet?.title !== BYOSAN_PLAYLIST_TITLE ||
		observed.status?.privacyStatus !== "public"
	)
		throw new Error(`Byosan playlist read-back is incomplete: ${playlistId}`);
	return {
		playlistId,
		playlistUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`,
	};
}
