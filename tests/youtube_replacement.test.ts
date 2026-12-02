import { describe, expect, test } from "bun:test";
import type { google } from "googleapis";
import { YOUTUBE_PROFILES } from "../src/domain/youtube_profiles.js";
import {
	linkExistingShortAndPrivatizeSupersededVideo,
	type VerifiedVideoReplacement,
} from "../src/domain/youtube_replacement.js";

type FakeVideo = {
	id: string;
	snippet: {
		channelId: string;
		title: string;
		categoryId: string;
		description: string;
		tags: string[];
	};
	status: { privacyStatus: string; uploadStatus: string };
};

function fixture(input: { wrongOldChannel?: boolean } = {}) {
	const profile = YOUTUBE_PROFILES.humanity;
	const records = new Map<string, FakeVideo>([
		[
			"NewFull1234",
			{
				id: "NewFull1234",
				snippet: {
					channelId: profile.expectedChannelId,
					title: "新しい本編",
					categoryId: "10",
					description: "新しい本編です",
					tags: ["music"],
				},
				status: { privacyStatus: "public", uploadStatus: "processed" },
			},
		],
		[
			"OldFull1234",
			{
				id: "OldFull1234",
				snippet: {
					channelId: input.wrongOldChannel
						? "UC-other-channel"
						: profile.expectedChannelId,
					title: "古い本編",
					categoryId: "10",
					description: "古い本編です",
					tags: [],
				},
				status: { privacyStatus: "public", uploadStatus: "processed" },
			},
		],
		[
			"LinkedShrt1",
			{
				id: "LinkedShrt1",
				snippet: {
					channelId: profile.expectedChannelId,
					title: "Short",
					categoryId: "10",
					description:
						"説明\n\n本編はこちら：https://www.youtube.com/watch?v=OldFull1234",
					tags: ["Shorts"],
				},
				status: { privacyStatus: "public", uploadStatus: "processed" },
			},
		],
	]);
	const updates: Array<{ id: string; part: string[] }> = [];
	const youtube = {
		videos: {
			list: async ({ id }: { id?: string[] }) => ({
				data: {
					items: (id ?? [])
						.map((videoId) => records.get(videoId))
						.filter(Boolean),
				},
			}),
			update: async ({
				part,
				requestBody,
			}: {
				part: string[];
				requestBody: {
					id?: string;
					snippet?: Partial<FakeVideo["snippet"]>;
					status?: Partial<FakeVideo["status"]>;
				};
			}) => {
				const video = requestBody.id ? records.get(requestBody.id) : undefined;
				if (!video) throw new Error("missing fixture video");
				if (requestBody.snippet)
					Object.assign(video.snippet, requestBody.snippet);
				if (requestBody.status) Object.assign(video.status, requestBody.status);
				updates.push({ id: video.id, part });
				return { data: { items: [video] } };
			},
		},
	};
	const setVisibility = async (
		_auth: InstanceType<typeof google.auth.OAuth2>,
		videoId: string,
		target: string,
	) => {
		const video = records.get(videoId);
		if (!video) throw new Error("missing fixture video");
		video.status.privacyStatus = target;
		return {
			video_id: videoId,
			channel_id: video.snippet.channelId,
			current_privacy_status: target,
			target_privacy_status: target,
			updated: true,
			verified_at: new Date().toISOString(),
		};
	};
	return { profile, records, updates, youtube, setVisibility };
}

const ids = {
	oldVideoId: "OldFull1234",
	replacementVideoId: "NewFull1234",
	shortVideoId: "LinkedShrt1",
};

describe("linkExistingShortAndPrivatizeSupersededVideo", () => {
	test("relinks the public Short and verifies the old full private after replacement checks", async () => {
		const f = fixture();
		const receipt: VerifiedVideoReplacement =
			await linkExistingShortAndPrivatizeSupersededVideo({
				youtube: f.youtube as never,
				auth: {} as InstanceType<typeof google.auth.OAuth2>,
				profile: f.profile,
				...ids,
				setVisibility: f.setVisibility,
			});

		expect(receipt.old_video_privacy_status).toBe("private");
		expect(receipt.replacement_video_privacy_status).toBe("public");
		expect(f.records.get(ids.oldVideoId)?.status.privacyStatus).toBe("private");
		expect(f.records.get(ids.shortVideoId)?.snippet.description).toContain(
			`https://www.youtube.com/watch?v=${ids.replacementVideoId}`,
		);
		expect(
			f.records.get(ids.replacementVideoId)?.snippet.description,
		).toContain(`https://www.youtube.com/shorts/${ids.shortVideoId}`);
		expect(f.updates).toHaveLength(2);
	});

	test("rejects a superseded video from another channel before writes", async () => {
		const f = fixture({ wrongOldChannel: true });
		await expect(
			linkExistingShortAndPrivatizeSupersededVideo({
				youtube: f.youtube as never,
				auth: {} as InstanceType<typeof google.auth.OAuth2>,
				profile: f.profile,
				...ids,
				setVisibility: f.setVisibility,
			}),
		).rejects.toThrow("not verified on the expected channel");
		expect(f.updates).toHaveLength(0);
		expect(f.records.get(ids.oldVideoId)?.status.privacyStatus).toBe("public");
	});
});
