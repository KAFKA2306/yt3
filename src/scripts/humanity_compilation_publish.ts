import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import fs from "fs-extra";
import { google } from "googleapis";
import { PublishAgent } from "../domain/agents/publish.js";
import { humanityCompilationLabel } from "../domain/humanity_compilation_labels.js";
import {
	loadMusicConfig,
	YOUTUBE_PLAYLIST_URL,
} from "../domain/humanity_music.js";
import {
	assertYouTubeChannelMatchesProfile,
	createYouTubeOAuthClient,
	loadYouTubeProfileEnv,
} from "../domain/youtube_profiles.js";
import { type AgentState, AssetStore, ROOT } from "../io/core.js";
import {
	resolveDailyLogPath,
	writeRunEvidence,
} from "../io/utils/stability.js";
import { ensureYouTubeVideoVisibility } from "../io/utils/youtube_visibility.js";

type RecordValue = Record<string, unknown>;
type Args = Record<string, string>;

function parseArgs(values: string[]): Args {
	const args: Args = {};
	for (const value of values) {
		if (!value.startsWith("--"))
			throw new Error(`Unexpected argument: ${value}`);
		const separator = value.indexOf("=");
		if (separator < 3) throw new Error(`Expected --name=value, got ${value}`);
		const key = value.slice(2, separator);
		const content = value.slice(separator + 1);
		if (!content || args[key])
			throw new Error(`Invalid or duplicate option: ${value}`);
		args[key] = content;
	}
	for (const key of Object.keys(args)) {
		if (
			![
				"use-case",
				"date",
				"count",
				"mood",
				"revision",
				"supersedes",
				"story-mix",
				"target-minutes",
			].includes(key)
		) {
			throw new Error(`Unsupported publication option: --${key}`);
		}
	}
	if (!args.date || !/^\d{4}-\d{2}-\d{2}$/.test(args.date)) {
		throw new Error("--date=YYYY-MM-DD is required");
	}
	if (!args["use-case"]) throw new Error("--use-case is required");
	return args;
}

function run(command: string, values: string[]): string {
	const result = spawnSync(command, values, {
		cwd: ROOT,
		encoding: "utf8",
		maxBuffer: 1024 * 1024 * 8,
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(
			`${command} exited ${result.status ?? "without an exit code"}: ${(result.stderr ?? "").trim().slice(-1600)}`,
		);
	}
	return result.stdout.trim();
}

function readRecord(file: string): RecordValue {
	if (!fs.existsSync(file)) return {};
	const value: unknown = fs.readJsonSync(file);
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as RecordValue)
		: {};
}

function playlistId(): string {
	const music = loadMusicConfig(ROOT);
	const ledger = path.resolve(ROOT, music.output_dir, "ledger.jsonl");
	if (!fs.existsSync(ledger))
		throw new Error("Humanity music ledger is missing");
	const row = fs
		.readFileSync(ledger, "utf8")
		.split(/\r?\n/)
		.filter(Boolean)
		.map((line) => JSON.parse(line) as RecordValue)
		.find(
			(entry) =>
				entry.kind === "playlist" && typeof entry.playlist_id === "string",
		);
	if (!row || typeof row.playlist_id !== "string") {
		throw new Error("Humanity playlist ID is missing from the local ledger");
	}
	return row.playlist_id;
}

async function playlistContains(
	youtube: ReturnType<typeof google.youtube>,
	playlist: string,
	videoId: string,
): Promise<boolean> {
	let pageToken: string | undefined;
	do {
		const page = await youtube.playlistItems.list({
			part: ["snippet"],
			playlistId: playlist,
			maxResults: 50,
			pageToken,
		});
		if (
			page.data.items?.some(
				(item) => item.snippet?.resourceId?.videoId === videoId,
			)
		)
			return true;
		pageToken = page.data.nextPageToken ?? undefined;
	} while (pageToken);
	return false;
}

async function main(): Promise<void> {
	const args = parseArgs(process.argv.slice(2));
	const date = args.date as string;
	const useCase = args["use-case"] as string;
	const mood = args.mood?.trim();
	const revision = args.revision?.trim();
	const storyMix = args["story-mix"] === "true";
	const supersededVideoId = args.supersedes?.trim();
	if (revision && !/^[a-z0-9][a-z0-9-]{0,31}$/.test(revision))
		throw new Error("--revision must be a lowercase alphanumeric slug");
	if (supersededVideoId && !/^[A-Za-z0-9_-]{11}$/.test(supersededVideoId))
		throw new Error("--supersedes must be an 11-character YouTube video ID");
	const compileArgs = Object.entries(args)
		.filter(([key]) => key !== "supersedes")
		.map(([key, value]) => `--${key}=${value}`);
	run("bun", [
		"src/scripts/humanity_compilation.ts",
		"--prepare-only",
		...compileArgs,
	]);

	const outputName = `${date}-${storyMix ? "story-mix" : useCase}${mood ? `-${mood}` : ""}${revision ? `-${revision}` : ""}`;
	const outputDir = path.join(
		ROOT,
		"artifacts/humanity_compilations",
		outputName,
	);
	const manifestPath = path.join(outputDir, "manifest.json");
	const videoPath = path.join(outputDir, "compilation.mp4");
	if (!fs.existsSync(manifestPath) || !fs.existsSync(videoPath)) {
		throw new Error("Prepared compilation manifest or media file is missing");
	}
	const manifest = readRecord(manifestPath);
	if (
		manifest.use_case !== useCase ||
		Boolean(manifest.story_mix) !== storyMix ||
		!Array.isArray(manifest.tracks) ||
		manifest.tracks.length < 2 ||
		typeof manifest.video_sha256 !== "string"
	) {
		throw new Error("Compilation manifest is incomplete or mismatched");
	}

	const runSuffix = mood
		? `-${createHash("sha256").update(mood).digest("hex").slice(0, 8)}`
		: "";
	const revisionSuffix = revision ? `-${revision}` : "";
	const runName = `${date}-compilation-${storyMix ? "story-mix" : useCase}${runSuffix}${revisionSuffix}`;
	const runId = `humanity_observatory/${runName}`;
	const runDir = path.join(ROOT, "runs/humanity_observatory", runName);
	fs.ensureDirSync(runDir);
	const canonicalVideoPath = path.join(runDir, "compilation.mp4");
	if (fs.existsSync(canonicalVideoPath)) {
		const actualHash = createHash("sha256")
			.update(fs.readFileSync(canonicalVideoPath))
			.digest("hex");
		if (actualHash !== manifest.video_sha256) {
			throw new Error(`Refusing to replace compilation media in ${runDir}`);
		}
	} else {
		fs.copyFileSync(videoPath, canonicalVideoPath);
	}
	const title =
		storyMix && typeof manifest.title === "string"
			? manifest.title
			: `作業用BGM｜${humanityCompilationLabel(useCase)}オリジナル曲集【人類観測所】`;
	const description = fs.readFileSync(
		path.join(outputDir, "description.txt"),
		"utf8",
	);
	const statePath = path.join(runDir, "state.json");
	const previousState = readRecord(statePath);
	if (
		previousState.run_id &&
		(previousState.run_id !== runId ||
			previousState.publication_asset_type !== "compilation")
	) {
		throw new Error(`Existing compilation run state conflicts with ${runId}`);
	}
	loadYouTubeProfileEnv("humanity");
	const { profile, auth } = await createYouTubeOAuthClient("humanity");
	await assertYouTubeChannelMatchesProfile(auth, profile);
	const youtube = google.youtube({ version: "v3", auth });
	const channelStatusRes = await youtube.channels.list({
		mine: true,
		part: ["status"],
		maxResults: 1,
	});
	const longUploadsStatus =
		channelStatusRes.data.items?.[0]?.status?.longUploadsStatus ?? "unknown";
	const customThumbnailAllowed = longUploadsStatus.toLowerCase() === "allowed";

	fs.writeJsonSync(
		statePath,
		{
			...previousState,
			run_id: runId,
			bucket: "humanity_observatory",
			started_at: previousState.started_at ?? new Date().toISOString(),
			ended_at: new Date().toISOString(),
			video_path: canonicalVideoPath,
			publish_video_path: canonicalVideoPath,
			publication_asset_type: "compilation",
			...(storyMix && customThumbnailAllowed
				? { thumbnail_path: path.join(outputDir, "thumbnail.jpg") }
				: {}),
			metadata: {
				title,
				description,
				tags:
					storyMix && Array.isArray(manifest.tags)
						? manifest.tags.filter(
								(tag): tag is string => typeof tag === "string",
							)
						: ["作業用BGM", "オリジナル曲", "人類観測所"],
			},
		},
		{ spaces: 2 },
	);
	fs.copyFileSync(manifestPath, path.join(runDir, "compilation_manifest.json"));
	if (storyMix)
		fs.copyFileSync(
			path.join(outputDir, "release_metadata.json"),
			path.join(runDir, "release_metadata.json"),
		);

	const store = new AssetStore(runId);
	const state = store.loadState() as AgentState;
	const result = await new PublishAgent(store).run(state);
	if (!result.youtube?.video_id)
		throw new Error("Canonical publisher returned no YouTube video ID");
	const publication = readRecord(path.join(runDir, "publish/state.json"));
	const receipt = readRecord(path.join(runDir, "publish/receipt.json"));
	const receiptYoutube = (receipt.youtube as RecordValue | undefined) ?? {};
	if (
		publication.phase !== "VERIFIED" ||
		publication.video_id !== result.youtube.video_id ||
		publication.observed_visibility !== "public" ||
		receiptYoutube.video_id !== result.youtube.video_id ||
		receiptYoutube.privacy_status !== "public"
	) {
		throw new Error(
			"Compilation publication lacks matching canonical public verification state",
		);
	}

	const remote = (
		await youtube.videos.list({
			part: ["snippet", "status"],
			id: [result.youtube.video_id],
		})
	).data.items?.[0];
	const remoteTags = new Set(remote?.snippet?.tags ?? []);
	const expectedTags =
		storyMix && Array.isArray(manifest.tags)
			? manifest.tags.filter((tag): tag is string => typeof tag === "string")
			: [];
	if (
		!remote ||
		remote.snippet?.channelId !== profile.expectedChannelId ||
		remote.snippet?.title !== title ||
		(storyMix && remote.snippet?.description !== description) ||
		(storyMix && expectedTags.some((tag) => !remoteTags.has(tag))) ||
		remote.status?.privacyStatus !== "public"
	) {
		throw new Error(
			"YouTube Data API read-back did not verify the public compilation",
		);
	}
	if (storyMix) {
		const thumbAttPath = path.join(
			runDir,
			"publish/thumbnail_attestation.json",
		);
		if (customThumbnailAllowed) {
			const thumbnailAttestation = readRecord(thumbAttPath);
			if (
				thumbnailAttestation.video_id !== result.youtube.video_id ||
				thumbnailAttestation.api_update_status !== "succeeded"
			) {
				throw new Error(
					"Story MIX thumbnail upload has no matching YouTube read-back attestation",
				);
			}
		} else {
			fs.writeJsonSync(
				thumbAttPath,
				{
					video_id: result.youtube.video_id,
					api_update_status: "skipped_account_limit",
					mode: "auto_frame_title_baked",
					long_uploads_status: longUploadsStatus,
					baked_opening_title_card: true,
					verified_at: new Date().toISOString(),
				},
				{ spaces: 2 },
			);
		}
	}

	const publicPlaylistId = playlistId();
	if (
		!(await playlistContains(
			youtube,
			publicPlaylistId,
			result.youtube.video_id,
		))
	) {
		await youtube.playlistItems.insert({
			part: ["snippet"],
			requestBody: {
				snippet: {
					playlistId: publicPlaylistId,
					resourceId: {
						kind: "youtube#video",
						videoId: result.youtube.video_id,
					},
				},
			},
		});
	}
	if (
		!(await playlistContains(
			youtube,
			publicPlaylistId,
			result.youtube.video_id,
		))
	) {
		throw new Error(
			"Compilation playlist insertion failed read-back verification",
		);
	}

	let supersededVisibility: string | undefined;
	if (supersededVideoId && supersededVideoId !== result.youtube.video_id) {
		const oldVideo = (
			await youtube.videos.list({
				part: ["snippet", "status"],
				id: [supersededVideoId],
			})
		).data.items?.[0];
		if (
			!oldVideo ||
			oldVideo.snippet?.channelId !== profile.expectedChannelId ||
			!(
				oldVideo.status?.privacyStatus === "public" ||
				oldVideo.status?.privacyStatus === "private"
			)
		) {
			throw new Error(
				"Superseded compilation is missing or belongs to another channel",
			);
		}
		const oldState = await ensureYouTubeVideoVisibility(
			auth,
			supersededVideoId,
			"private",
		);
		if (
			oldState.channel_id !== profile.expectedChannelId ||
			oldState.current_privacy_status !== "private"
		) {
			throw new Error(
				"Superseded compilation did not verify private after replacement publication",
			);
		}
		supersededVisibility = oldState.current_privacy_status;
	}

	const verifiedAt = new Date().toISOString();
	const verifiedManifest = {
		...manifest,
		status: "VERIFIED",
		title,
		video_id: result.youtube.video_id,
		public_url: `https://www.youtube.com/watch?v=${result.youtube.video_id}`,
		privacy_status: "public",
		verified_at: verifiedAt,
		playlist_url: `${YOUTUBE_PLAYLIST_URL}${encodeURIComponent(publicPlaylistId)}`,
		playlist_status: "VERIFIED",
		...(supersededVideoId
			? {
					supersedes_video_id: supersededVideoId,
					supersedes_video_url: `https://www.youtube.com/watch?v=${supersededVideoId}`,
					supersedes_privacy_status: supersededVisibility ?? "unverified",
				}
			: {}),
	};
	fs.writeJsonSync(manifestPath, verifiedManifest, { spaces: 2 });
	fs.writeJsonSync(
		path.join(runDir, "compilation_manifest.json"),
		verifiedManifest,
		{ spaces: 2 },
	);

	const db = new Database(path.join(ROOT, "db/evolution.db"));
	try {
		db.exec(`
			CREATE TABLE IF NOT EXISTS humanity_compilation_publications (
				run_id TEXT PRIMARY KEY,
				video_id TEXT NOT NULL UNIQUE,
				title TEXT NOT NULL,
				privacy_status TEXT NOT NULL CHECK (privacy_status = 'public'),
				playlist_id TEXT NOT NULL,
				manifest_sha256 TEXT NOT NULL,
				verified_at TEXT NOT NULL
			)`);
		db.prepare(`
			INSERT INTO humanity_compilation_publications
				(run_id, video_id, title, privacy_status, playlist_id, manifest_sha256, verified_at)
			VALUES (?, ?, ?, 'public', ?, ?, ?)
			ON CONFLICT(run_id) DO UPDATE SET
				video_id = excluded.video_id,
				title = excluded.title,
				privacy_status = excluded.privacy_status,
				playlist_id = excluded.playlist_id,
				manifest_sha256 = excluded.manifest_sha256,
				verified_at = excluded.verified_at
		`).run(
			runId,
			result.youtube.video_id,
			title,
			publicPlaylistId,
			createHash("sha256")
				.update(JSON.stringify(verifiedManifest))
				.digest("hex"),
			verifiedAt,
		);
	} finally {
		db.close();
	}
	writeRunEvidence(store.runDir, {
		run_id: runId,
		bucket: "humanity_observatory",
		status: "SUCCESS",
		disposition: "success",
		log_path: resolveDailyLogPath(runId),
		evidence_paths: [
			statePath,
			path.join(runDir, "publish/state.json"),
			path.join(runDir, "publish/receipt.json"),
			path.join(runDir, "compilation_manifest.json"),
		],
		artifact_paths: [canonicalVideoPath],
		note: `Humanity compilation verified public on YouTube; video_id=${result.youtube.video_id}; playlist_id=${publicPlaylistId}.`,
	});
	console.log(
		`[HUMANITY_COMPILATION_VERIFIED] run=${runId} video_id=${result.youtube.video_id} playlist=${publicPlaylistId}`,
	);
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});
