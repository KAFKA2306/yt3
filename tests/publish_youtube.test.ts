import { describe, expect, test } from "bun:test";
import { canReuseVerifiedShortState } from "../src/scripts/publish_short.js";
import { publishRequiredPublicShort } from "../src/scripts/publish_youtube.js";

const base = {
	profileName: "byosan" as const,
	runId: "byosan_money/2026-12-02-daily-1300",
	runDir: "/tmp/byosan-run",
	mainPublication: { video_id: "full123", privacy_status: "public" },
};

describe("canonical full episode and Short delivery", () => {
	test("reuses an already verified remote Short only when the artifact hash matches", () => {
		expect(
			canReuseVerifiedShortState(
				{
					phase: "VERIFIED",
					run_id: "byosan_money/2026-12-02-daily-1412",
					main_video_id: "full123",
					short_video_id: "short123",
					artifact_sha256: "same",
				},
				"byosan_money/2026-12-02-daily-1412",
				"full123",
				"same",
			),
		).toBe(true);
		expect(
			canReuseVerifiedShortState(
				{
					phase: "VERIFIED",
					run_id: "byosan_money/2026-12-02-daily-1412",
					main_video_id: "full123",
					short_video_id: "short123",
					artifact_sha256: "old",
				},
				"byosan_money/2026-12-02-daily-1412",
				"full123",
				"new",
			),
		).toBe(false);
	});

	test("does not reuse a Short for a different run or full episode", () => {
		const state = {
			phase: "VERIFIED" as const,
			run_id: "byosan_money/2026-12-02-daily-1412",
			main_video_id: "full123",
			short_video_id: "short123",
		};
		expect(
			canReuseVerifiedShortState(
				state,
				"byosan_money/2026-12-02-daily-1412",
				"other-full",
			),
		).toBe(false);
		expect(canReuseVerifiedShortState(state, "other-run", "full123")).toBe(
			false,
		);
	});

	test("accepts only a published Short with its YouTube ID", async () => {
		const result = await publishRequiredPublicShort({
			...base,
			publishShort: async () => ({
				status: "PUBLISHED",
				shortVideoId: "short123",
			}),
		});
		expect(result).toBe("short123");
	});

	test("fails when the canonical Short path reports a skipped upload", async () => {
		await expect(
			publishRequiredPublicShort({
				...base,
				publishShort: async () => ({ status: "SKIPPED" }),
			}),
		).rejects.toThrow("Short publication did not produce a video ID");
	});

	test("propagates a Short or backlink failure to the canonical publisher", async () => {
		await expect(
			publishRequiredPublicShort({
				...base,
				publishShort: async () => {
					throw new Error("cross-link read-back failed");
				},
			}),
		).rejects.toThrow("cross-link read-back failed");
	});

	test("requires the full episode itself to be public before Short delivery", async () => {
		await expect(
			publishRequiredPublicShort({
				...base,
				mainPublication: { video_id: "full123", privacy_status: "private" },
				publishShort: async () => ({
					status: "PUBLISHED",
					shortVideoId: "short123",
				}),
			}),
		).rejects.toThrow("Full episode is not verified public");
	});
});
