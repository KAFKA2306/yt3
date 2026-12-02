import { google } from "googleapis";
import {
	assertYouTubeChannelMatchesProfile,
	createYouTubeOAuthClient,
	YOUTUBE_PROFILES,
} from "./youtube_profiles.js";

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
	const video = (await youtube.videos.list({ part: ["status"], id: [videoId] }))
		.data.items?.[0];
	if (
		video?.status?.privacyStatus !== "public" ||
		video.status.uploadStatus !== "processed"
	)
		throw new Error(
			`Byosan playlist accepts only a processed public video: ${videoId}`,
		);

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
	if (!(await playlistContainsVideo(youtube, playlistId, videoId)))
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
	if (!(await playlistContainsVideo(youtube, playlistId, videoId)))
		throw new Error(`Byosan playlist read-back does not contain ${videoId}`);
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
