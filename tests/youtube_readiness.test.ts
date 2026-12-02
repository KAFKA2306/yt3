import { describe, expect, test } from "bun:test";
import { ensureVideoInPlaylist } from "../src/domain/byosan_playlist.js";
import { YOUTUBE_PROFILES } from "../src/domain/youtube_profiles.js";
import { waitForProcessedPublicVideo } from "../src/domain/youtube_readiness.js";

function fakeVideo(
	status: string,
	options: { channelId?: string; privacyStatus?: string } = {},
) {
	return {
		id: "NewFull1234",
		snippet: {
			channelId:
				options.channelId ?? YOUTUBE_PROFILES.humanity.expectedChannelId,
		},
		status: {
			privacyStatus: options.privacyStatus ?? "public",
			uploadStatus: status,
		},
	};
}

describe("waitForProcessedPublicVideo", () => {
	test("waits for a public video to finish processing", async () => {
		let reads = 0;
		const youtube = {
			videos: {
				list: async () => ({
					data: {
						items: [fakeVideo(reads++ === 0 ? "uploaded" : "processed")],
					},
				}),
			},
		} as never;

		const result = await waitForProcessedPublicVideo(
			youtube,
			"NewFull1234",
			YOUTUBE_PROFILES.humanity,
			{ maxAttempts: 2, pollIntervalMs: 0 },
		);

		expect(result.status?.uploadStatus).toBe("processed");
		expect(reads).toBe(2);
	});

	test("fails closed on a channel or visibility mismatch and terminal upload states", async () => {
		for (const video of [
			fakeVideo("processed", { channelId: "UC-wrong" }),
			fakeVideo("processed", { privacyStatus: "private" }),
			fakeVideo("failed"),
		]) {
			const youtube = {
				videos: { list: async () => ({ data: { items: [video] } }) },
			} as never;
			await expect(
				waitForProcessedPublicVideo(
					youtube,
					"NewFull1234",
					YOUTUBE_PROFILES.humanity,
					{ maxAttempts: 1, pollIntervalMs: 0 },
				),
			).rejects.toThrow();
		}
	});

	test("reports a pending state after the bounded processing window", async () => {
		const youtube = {
			videos: {
				list: async () => ({ data: { items: [fakeVideo("uploaded")] } }),
			},
		} as never;
		await expect(
			waitForProcessedPublicVideo(
				youtube,
				"NewFull1234",
				YOUTUBE_PROFILES.humanity,
				{ maxAttempts: 2, pollIntervalMs: 0 },
			),
		).rejects.toThrow("PENDING: YouTube video NewFull1234");
	});
});

describe("ensureVideoInPlaylist", () => {
	test("inserts once then retries eventual playlist read-back", async () => {
		let reads = 0;
		let inserts = 0;
		const youtube = {
			playlistItems: {
				list: async () => ({
					data: {
						items:
							reads++ >= 2
								? [{ contentDetails: { videoId: "NewFull1234" } }]
								: [],
					},
				}),
				insert: async () => {
					inserts += 1;
					return { data: {} };
				},
			},
		} as never;

		await ensureVideoInPlaylist(youtube, "PL1234567890", "NewFull1234", {
			maxReadAttempts: 3,
			pollIntervalMs: 0,
		});

		expect(inserts).toBe(1);
		expect(reads).toBe(3);
	});
});
