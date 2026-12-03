import { afterEach, describe, expect, test } from "bun:test";
import path from "node:path";
import fs from "fs-extra";
import {
	hydrateOAuthCredentials,
	YOUTUBE_PROFILES,
} from "../src/domain/youtube_profiles.js";

const originalCwd = process.cwd();
const originalRefreshToken = process.env.YOUTUBE_REFRESH_TOKEN;
const tempRoots: string[] = [];

afterEach(() => {
	process.chdir(originalCwd);
	if (originalRefreshToken === undefined) {
		delete process.env.YOUTUBE_REFRESH_TOKEN;
	} else {
		process.env.YOUTUBE_REFRESH_TOKEN = originalRefreshToken;
	}
	for (const root of tempRoots.splice(0)) fs.removeSync(root);
});

function createTestProfile() {
	const root = path.join(
		originalCwd,
		"tests",
		`.tmp-youtube-profile-${Date.now()}-${Math.random().toString(16).slice(2)}`,
	);
	tempRoots.push(root);
	fs.ensureDirSync(root);
	process.chdir(root);
	return {
		...YOUTUBE_PROFILES.humanity,
		tokenPath: "config/.cache/youtube/humanity.json",
	};
}

function mockAuth() {
	let credentials: Record<string, unknown> | undefined;
	return {
		auth: {
			setCredentials(value: Record<string, unknown>) {
				credentials = value;
			},
		} as unknown as Parameters<typeof hydrateOAuthCredentials>[0],
		getCredentials: () => credentials,
	};
}

describe("YouTube OAuth credential source", () => {
	test("prefers the profile token file over an environment refresh token", async () => {
		const profile = createTestProfile();
		process.env.YOUTUBE_REFRESH_TOKEN = "environment-token-fixture";
		fs.ensureDirSync(path.dirname(profile.tokenPath));
		fs.writeJsonSync(profile.tokenPath, {
			refresh_token: "profile-token-fixture",
		});
		const { auth, getCredentials } = mockAuth();

		await hydrateOAuthCredentials(auth, profile);

		expect(getCredentials()).toEqual({
			refresh_token: "profile-token-fixture",
		});
	});

	test("uses the environment refresh token when no profile token file exists", async () => {
		const profile = createTestProfile();
		process.env.YOUTUBE_REFRESH_TOKEN = "environment-token-fixture";
		const { auth, getCredentials } = mockAuth();

		await hydrateOAuthCredentials(auth, profile);

		expect(getCredentials()).toEqual({
			refresh_token: "environment-token-fixture",
		});
	});
});
