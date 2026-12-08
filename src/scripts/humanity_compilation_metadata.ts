import path from "node:path";
import fs from "fs-extra";
import { google } from "googleapis";
import { humanityCompilationLabel } from "../domain/humanity_compilation_labels.js";
import {
	assertYouTubeChannelMatchesProfile,
	createYouTubeOAuthClient,
	loadYouTubeProfileEnv,
} from "../domain/youtube_profiles.js";
import { ROOT } from "../io/core.js";

const videoIdArg = process.argv[2];
const runIdArg = process.argv[3];
if (!videoIdArg || !runIdArg?.startsWith("humanity_observatory/")) {
	console.error(
		"Usage: bun src/scripts/humanity_compilation_metadata.ts <video-id> <humanity_observatory/run-id>",
	);
	throw new Error(
		"Required video ID and Humanity compilation run ID are missing.",
	);
}

async function main(videoId: string, runId: string): Promise<void> {
	const runDir = path.resolve(ROOT, "runs", runId);
	const manifestFile = path.join(runDir, "compilation_manifest.json");
	if (!fs.existsSync(manifestFile))
		throw new Error(`Compilation manifest is missing for ${runId}`);
	const manifest = fs.readJsonSync(manifestFile) as {
		use_case?: string;
		story_mix?: boolean;
		title?: string;
		description?: string;
		tags?: string[];
	};
	if (!manifest.use_case)
		throw new Error("Compilation manifest has no use_case.");
	const label = humanityCompilationLabel(manifest.use_case);
	const title =
		manifest.story_mix && manifest.title
			? manifest.title
			: `作業用BGM｜${label}オリジナル曲集【人類観測所】`;
	const profileName = "humanity" as const;
	loadYouTubeProfileEnv(profileName);
	const { profile, auth } = await createYouTubeOAuthClient(profileName);
	await assertYouTubeChannelMatchesProfile(auth, profile);
	const youtube = google.youtube({ version: "v3", auth });
	const current = (
		await youtube.videos.list({ part: ["snippet", "status"], id: [videoId] })
	).data.items?.[0];
	if (
		!current?.snippet ||
		current.snippet.channelId !== profile.expectedChannelId ||
		current.status?.privacyStatus !== "public"
	)
		throw new Error(
			"Target compilation is not public on the expected Humanity channel.",
		);
	const oldTitle = current.snippet.title ?? "";
	const description =
		manifest.story_mix && manifest.description
			? manifest.description
			: (current.snippet.description ?? "").replace(
					/\bq[1-4]_(?:action_boost|focus_boost|daily_flow|night_reset)\b/g,
					label,
				);
	const tags =
		manifest.story_mix && manifest.tags?.length
			? manifest.tags
			: [
					...new Set(
						(current.snippet.tags ?? []).map((tag) =>
							tag.replace(
								/\bq[1-4]_(?:action_boost|focus_boost|daily_flow|night_reset)\b/g,
								label,
							),
						),
					),
				];
	await youtube.videos.update({
		part: ["snippet"],
		requestBody: {
			id: videoId,
			snippet: {
				title,
				description,
				tags,
				categoryId: current.snippet.categoryId ?? "10",
				defaultLanguage: current.snippet.defaultLanguage ?? undefined,
				defaultAudioLanguage: current.snippet.defaultAudioLanguage ?? undefined,
			},
		},
	});
	let verified = undefined as
		| (typeof current & { snippet: NonNullable<typeof current.snippet> })
		| undefined;
	let diagnostics = {
		title_matches: false,
		description_matches: false,
		tags_match: false,
		remains_public: false,
		internal_token_present: true,
	};
	for (let attempt = 0; attempt < 6; attempt++) {
		verified = (
			await youtube.videos.list({ part: ["snippet", "status"], id: [videoId] })
		).data.items?.[0] as typeof verified;
		const returnedText = `${verified?.snippet?.description ?? ""}\n${(verified?.snippet?.tags ?? []).join(" ")}`;
		diagnostics = {
			title_matches: verified?.snippet?.title === title,
			description_matches:
				!manifest.story_mix || verified?.snippet?.description === description,
			tags_match:
				!manifest.story_mix ||
				(manifest.tags ?? []).every((tag) =>
					(verified?.snippet?.tags ?? []).includes(tag),
				),
			remains_public: verified?.status?.privacyStatus === "public",
			internal_token_present:
				/q[1-4]_(?:action_boost|focus_boost|daily_flow|night_reset)/i.test(
					returnedText,
				),
		};
		if (
			diagnostics.title_matches &&
			diagnostics.description_matches &&
			diagnostics.tags_match &&
			diagnostics.remains_public &&
			!diagnostics.internal_token_present
		)
			break;
		if (attempt < 5) await new Promise((resolve) => setTimeout(resolve, 2000));
	}
	if (
		!diagnostics.title_matches ||
		!diagnostics.description_matches ||
		!diagnostics.tags_match ||
		!diagnostics.remains_public ||
		diagnostics.internal_token_present
	)
		throw new Error(
			`Compilation metadata update did not pass public read-back verification: ${JSON.stringify(diagnostics)}`,
		);
	const updatesFile = path.join(runDir, "publish/metadata_updates.jsonl");
	fs.appendFileSync(
		updatesFile,
		`${JSON.stringify({ schema_version: 1, video_id: videoId, updated_at: new Date().toISOString(), old_title: oldTitle, new_title: title, new_description: description, new_tags: tags, verification: "PUBLIC_READ_BACK_OK", replaced_internal_use_case_label: label })}\n`,
	);
	console.log(
		JSON.stringify({
			video_id: videoId,
			title,
			privacy_status: verified?.status?.privacyStatus,
			metadata_readback: "PASS",
		}),
	);
}

main(videoIdArg, runIdArg).catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
});
