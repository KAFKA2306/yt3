import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import fs from "fs-extra";
import { humanityCompilationLabel } from "../domain/humanity_compilation_labels.js";
import {
	loadMusicConfig,
	parseHumanityUseCases,
	YOUTUBE_PLAYLIST_URL,
} from "../domain/humanity_music.js";
import { ROOT } from "../io/core.js";

type JsonRecord = Record<string, unknown>;
type StoryPhase = "opening" | "elevation" | "afterglow";
type Track = {
	runId: string;
	title: string;
	videoId: string;
	videoPath: string;
	publishedAt: string;
	useCases: Array<
		"q1_action_boost" | "q2_focus_boost" | "q3_daily_flow" | "q4_night_reset"
	>;
	mood: string | null;
	duration: number;
	videoSha256: string;
	storyPhase: StoryPhase;
	concept: string;
	message: string | null;
	story: string;
	emotionalMode: string | null;
	endingType: string | null;
	runDir: string;
	thumbnailPath: string;
	audioSha256: string | null;
};

const USE_CASES = new Set([
	"q1_action_boost",
	"q2_focus_boost",
	"q3_daily_flow",
	"q4_night_reset",
]);
type HumanityUseCase = Track["useCases"][number];
const STORY_MIX_TAGS = [
	"作業用BGM",
	"勉強用BGM",
	"集中用BGM",
	"仕事用BGM",
	"読書用BGM",
	"家事用BGM",
	"ドライブBGM",
	"14分BGM",
	"作業用プレイリスト",
	"短時間集中BGM",
	"日本語音楽",
	"オリジナル曲",
	"AI音楽",
	"人類観測所",
	"雨晴はう",
	"物語音楽",
	"ストーリーMIX",
	"作業用音楽",
	"集中音楽",
	"勉強音楽",
	"J-pop",
	"J-rock",
	"Japanese music",
	"Japanese songs",
	"original music",
	"AI music",
	"story mix",
	"playlist mix",
	"study music",
	"focus music",
	"work music",
	"music for work",
	"music for studying",
	"reading music",
	"driving music",
	"relaxing music",
	"focus playlist",
	"lyric video",
	"independent music",
];
const MAX_STORY_MIX_SECONDS = 14 * 60 + 30;
const HUMANITY_CHARACTER_ART = path.join(
	ROOT,
	"assets/reference/amehare_hau_stand.webp",
);

function record(file: string): JsonRecord {
	if (!fs.existsSync(file)) return {};
	const value: unknown = fs.readJsonSync(file);
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as JsonRecord)
		: {};
}

function run(command: string, args: string[]): string {
	const result = spawnSync(command, args, {
		cwd: ROOT,
		encoding: "utf8",
		maxBuffer: 1024 * 1024 * 16,
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(
			`${command} exited ${result.status ?? "without an exit code"}: ${(result.stderr ?? "").trim().slice(-1200)}`,
		);
	}
	return result.stdout.trim();
}

function hashFile(file: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const hash = createHash("sha256");
		const stream = createReadStream(file);
		stream.on("data", (chunk: Buffer) => hash.update(chunk));
		stream.on("error", reject);
		stream.on("end", () => resolve(hash.digest("hex")));
	});
}

function durationSeconds(file: string): number {
	const result = JSON.parse(
		run("ffprobe", [
			"-v",
			"error",
			"-show_entries",
			"format=duration",
			"-of",
			"json",
			file,
		]),
	) as { format?: { duration?: string } };
	const value = Number(result.format?.duration);
	if (!Number.isFinite(value) || value <= 0) {
		throw new Error(
			`Could not measure verified Humanity track duration: ${file}`,
		);
	}
	return value;
}

function measureAudioMastering(file: string): {
	integrated_loudness_lufs: number;
	true_peak_dbtp: number;
} {
	const result = spawnSync(
		"ffmpeg",
		[
			"-hide_banner",
			"-nostats",
			"-i",
			file,
			"-vn",
			"-af",
			"loudnorm=I=-16:TP=-1:LRA=11:print_format=json",
			"-f",
			"null",
			"-",
		],
		{ cwd: ROOT, encoding: "utf8", maxBuffer: 1024 * 1024 * 16 },
	);
	if (result.error) throw result.error;
	if (result.status !== 0)
		throw new Error(
			`ffmpeg true-peak analysis failed: ${(result.stderr ?? "").trim().slice(-1000)}`,
		);
	const jsonBlock = (result.stderr ?? "").match(
		/\{\s*"input_i"[\s\S]*?\}/,
	)?.[0];
	const measurement = jsonBlock
		? (JSON.parse(jsonBlock) as { input_i?: string; input_tp?: string })
		: {};
	const integrated = Number(measurement.input_i);
	const truePeak = Number(measurement.input_tp);
	if (!Number.isFinite(integrated) || !Number.isFinite(truePeak)) {
		throw new Error("ffmpeg did not report integrated LUFS and true peak dBTP");
	}
	return { integrated_loudness_lufs: integrated, true_peak_dbtp: truePeak };
}

function runThumbnail(
	source: string,
	output: string,
	minutesLabel: number,
): void {
	const font = "/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc";
	if (!fs.existsSync(font))
		throw new Error(`Story MIX thumbnail font is missing: ${font}`);
	const filter = [
		"scale=1280:720:force_original_aspect_ratio=increase",
		"crop=1280:720",
		"hue=s=0",
		"colorbalance=rs=0.16:gs=0.05:bs=-0.12",
		"eq=contrast=1.08:brightness=-0.02",
		"drawbox=x=0:y=0:w=1280:h=720:color=#211b1a@0.45:t=fill",
		`drawtext=fontfile=${font}:text='${minutesLabel}分':fontcolor=#fff8ec:fontsize=136:borderw=6:bordercolor=#221b1aff:x=70:y=105`,
		`drawtext=fontfile=${font}:text='STORY MIX':fontcolor=#ffd166:fontsize=74:borderw=5:bordercolor=#221b1aff:x=74:y=306`,
		`drawtext=fontfile=${font}:text='物語がほどけて、余韻まで':fontcolor=#fff8ec:fontsize=42:borderw=4:bordercolor=#221b1aff:x=78:y=520`,
	].join(",");
	run("ffmpeg", [
		"-y",
		"-loglevel",
		"error",
		"-i",
		source,
		"-frames:v",
		"1",
		"-vf",
		filter,
		"-q:v",
		"3",
		output,
	]);
	if (!fs.existsSync(output) || fs.statSync(output).size > 2 * 1024 * 1024) {
		throw new Error(
			"Story MIX thumbnail did not produce a JPEG within YouTube's 2 MB limit",
		);
	}
}

function publishedTracks(storyMix = false): Promise<Track[]> {
	const musicConfig = loadMusicConfig(ROOT);
	const generationRoot = path.resolve(ROOT, musicConfig.output_dir);
	const bucketDir = path.join(ROOT, "runs", "humanity_observatory");
	const generationLedger = path.join(generationRoot, "ledger.jsonl");
	const audioHashes = new Map<string, string>();
	if (fs.existsSync(generationLedger)) {
		for (const line of fs
			.readFileSync(generationLedger, "utf8")
			.split(/\r?\n/u)) {
			if (!line.trim()) continue;
			const row = JSON.parse(line) as JsonRecord;
			if (
				row.kind === "generation" &&
				typeof row.id === "string" &&
				typeof row.audio_sha256 === "string"
			) {
				audioHashes.set(row.id, row.audio_sha256);
			}
		}
	}
	return Promise.all(
		fs
			.readdirSync(bucketDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && entry.name.startsWith("music-"))
			.map(async (entry) => {
				const runId = `humanity_observatory/${entry.name}`;
				const runDir = path.join(bucketDir, entry.name);
				const publication = record(path.join(runDir, "publish/state.json"));
				const receipt = record(path.join(runDir, "publish/receipt.json"));
				const youtube = (receipt.youtube as JsonRecord | undefined) ?? {};
				if (
					publication.phase !== "VERIFIED" ||
					publication.observed_visibility !== "public" ||
					typeof publication.video_id !== "string" ||
					youtube.video_id !== publication.video_id ||
					youtube.privacy_status !== "public"
				)
					return null;
				const state = record(path.join(runDir, "state.json"));
				const title = (state.metadata as JsonRecord | undefined)?.title;
				if (typeof title !== "string" || !title.trim()) return null;
				const videoCandidate =
					typeof state.publish_video_path === "string"
						? state.publish_video_path
						: typeof state.video_path === "string"
							? state.video_path
							: musicConfig.pv.file;
				const videoPath = path.isAbsolute(videoCandidate)
					? videoCandidate
					: path.join(runDir, videoCandidate);
				if (!fs.existsSync(videoPath)) return null;
				const song = record(path.join(runDir, "song.json"));
				if (typeof song.id !== "string" || !song.id) return null;
				const generationDir = path.join(generationRoot, song.id);
				const authoring = record(
					path.join(generationDir, "creative_authoring.json"),
				);
				const useCases = parseHumanityUseCases(authoring);
				if (!storyMix && useCases.length === 0) return null;
				const jizura = record(path.join(generationDir, "jizura.json"));
				const mood = typeof jizura.mood_id === "string" ? jizura.mood_id : null;
				const endingType =
					typeof authoring.ending_type === "string"
						? authoring.ending_type
						: null;
				const endingText =
					`${endingType ?? ""} ${typeof authoring.story === "string" ? authoring.story : ""}`.toLowerCase();
				const storyPhase: StoryPhase = useCases.includes("q3_daily_flow")
					? "opening"
					: useCases.includes("q4_night_reset") ||
							/bittersweet|unresolved|afterglow|未解決|ほろ苦|余韻|別れ/u.test(
								endingText,
							)
						? "afterglow"
						: "elevation";
				const publishedAt =
					typeof youtube.published_at === "string"
						? youtube.published_at
						: typeof publication.updated_at === "string"
							? publication.updated_at
							: "";
				return {
					runId,
					title: title.trim(),
					videoId: publication.video_id,
					videoPath,
					runDir,
					thumbnailPath: path.join(runDir, musicConfig.thumbnail.file),
					publishedAt,
					useCases,
					mood,
					storyPhase,
					concept:
						typeof authoring.concept === "string" ? authoring.concept : "",
					message:
						typeof authoring.message === "string" ? authoring.message : null,
					story: typeof authoring.story === "string" ? authoring.story : "",
					emotionalMode:
						typeof authoring.emotional_mode === "string"
							? authoring.emotional_mode
							: null,
					endingType,
					audioSha256: audioHashes.get(song.id) ?? null,
					duration: durationSeconds(videoPath),
					videoSha256: await hashFile(videoPath),
				} satisfies Track;
			}),
	).then((tracks) => {
		const eligible = tracks
			.filter((track): track is Track => track !== null)
			.sort(
				(a, b) =>
					a.publishedAt.localeCompare(b.publishedAt) ||
					a.runId.localeCompare(b.runId),
			);
		if (!storyMix) return eligible;
		const distinct = new Map<string, Track>();
		for (const track of eligible) {
			const key = track.audioSha256 ?? track.videoId;
			if (!distinct.has(key)) distinct.set(key, track);
		}
		return [...distinct.values()];
	});
}

function selectUniqueTracksNearDuration(
	tracks: readonly Track[],
	targetSeconds: number,
): Track[] {
	const maxSeconds = Math.min(
		MAX_STORY_MIX_SECONDS - 10,
		Math.ceil(targetSeconds + 20),
	);
	const totals = new Map<number, Track[]>([[0, []]]);
	for (const track of tracks) {
		const duration = Math.max(1, Math.round(track.duration));
		if (duration > maxSeconds) continue;
		for (const [total, selection] of [...totals.entries()]) {
			const next = total + duration;
			if (next <= maxSeconds && !totals.has(next))
				totals.set(next, [...selection, track]);
		}
	}
	const target = Math.min(Math.round(targetSeconds), maxSeconds);
	const best =
		[...totals.entries()]
			.filter(([total, selection]) => total > 0 && selection.length >= 3)
			.sort(
				(a, b) =>
					Math.abs(a[0] - target) - Math.abs(b[0] - target) ||
					b[1].length - a[1].length,
			)[0] ??
		[...totals.entries()]
			.filter(([total, selection]) => total > 0 && selection.length > 1)
			.sort(
				(a, b) =>
					Math.abs(a[0] - target) - Math.abs(b[0] - target) ||
					b[1].length - a[1].length,
			)[0];
	if (!best)
		throw new Error(
			`Verified public Humanity catalog cannot reach a multi-track ${targetSeconds}-second mix`,
		);
	const selected = [...best[1]];
	const chronological = [...selected].sort(
		(a, b) =>
			a.publishedAt.localeCompare(b.publishedAt) ||
			a.runId.localeCompare(b.runId),
	);
	const fallbackSize = Math.max(1, Math.floor(chronological.length * 0.18));
	if (!selected.some((track) => track.storyPhase === "opening")) {
		for (const track of chronological.slice(0, fallbackSize))
			track.storyPhase = "opening";
	}
	if (!selected.some((track) => track.storyPhase === "afterglow")) {
		for (const track of chronological.slice(-fallbackSize))
			track.storyPhase = "afterglow";
	}
	return selected.sort((a, b) => {
		const order: Record<StoryPhase, number> = {
			opening: 0,
			elevation: 1,
			afterglow: 2,
		};
		return (
			order[a.storyPhase] - order[b.storyPhase] ||
			a.publishedAt.localeCompare(b.publishedAt) ||
			a.runId.localeCompare(b.runId)
		);
	});
}

function chapterTime(totalSeconds: number): string {
	const seconds = Math.floor(totalSeconds);
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	const remainder = seconds % 60;
	return hours > 0
		? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
		: `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

export function buildCompilationChapters(
	tracks: readonly (Pick<Track, "title" | "duration"> &
		Partial<Pick<Track, "storyPhase">>)[],
): string[] {
	let cursor = 0;
	return tracks.map((track) => {
		const phases: Record<StoryPhase, string> = {
			opening: "はじまり / Opening",
			elevation: "変化 / Shift",
			afterglow: "余韻 / Afterglow",
		};
		const phase = track.storyPhase ? `[${phases[track.storyPhase]}] ` : "";
		const chapter = `${chapterTime(cursor)} ${phase}${track.title.replace(/[\r\n]/g, " ").trim()}`;
		cursor += track.duration;
		return chapter;
	});
}

export function parseArgs(args: string[]): Record<string, string> {
	const parsed: Record<string, string> = {};
	let prepareOnly = false;
	for (const arg of args) {
		if (arg === "--prepare-only") {
			if (prepareOnly) throw new Error("Duplicate option: --prepare-only");
			prepareOnly = true;
			continue;
		}
		if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`);
		const split = arg.slice(2).split("=");
		const key = split.shift();
		const value = split.join("=");
		if (!key || !value) throw new Error(`Expected --name=value, got ${arg}`);
		if (
			![
				"use-case",
				"date",
				"count",
				"mood",
				"revision",
				"story-mix",
				"target-minutes",
				"out",
			].includes(key)
		) {
			throw new Error(`Unsupported preparation option: --${key}`);
		}
		if (parsed[key]) throw new Error(`Duplicate option: --${key}`);
		parsed[key] = value;
	}
	if (!prepareOnly) throw new Error("--prepare-only is required");
	parsed["prepare-only"] = "true";
	return parsed;
}

async function main(): Promise<void> {
	const args = parseArgs(process.argv.slice(2));
	const rawUseCase = args["use-case"] ?? "";
	const date = args.date ?? "";
	const count = Number(args.count ?? "3");
	const mood = args.mood?.trim() || null;
	const revision = args.revision?.trim() || null;
	const storyMix = args["story-mix"] === "true";
	const targetMinutes = Number(args["target-minutes"] ?? "14");
	if (revision && !/^[a-z0-9][a-z0-9-]{0,31}$/.test(revision)) {
		throw new Error("--revision must be a lowercase alphanumeric slug");
	}
	if (!storyMix && !USE_CASES.has(rawUseCase)) {
		throw new Error(`--use-case must be one of ${[...USE_CASES].join(", ")}`);
	}
	const useCase = (rawUseCase || "q3_daily_flow") as HumanityUseCase;
	if (
		storyMix &&
		(!Number.isFinite(targetMinutes) || targetMinutes < 8 || targetMinutes > 14)
	) {
		throw new Error(
			"--target-minutes must be between 8 and 14 for a Story MIX (YouTube 15-minute account cap)",
		);
	}
	if (
		!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
		new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) !== date
	) {
		throw new Error("--date must be a real YYYY-MM-DD calendar date");
	}
	if (!Number.isInteger(count) || count < 2 || count > 12) {
		throw new Error("--count must be an integer from 2 to 12");
	}
	const catalog = await publishedTracks(storyMix);
	const catalogSeconds = catalog.reduce(
		(sum, track) => sum + track.duration,
		0,
	);
	if (storyMix && catalogSeconds < targetMinutes * 60) {
		throw new Error(
			`Story MIX needs ${targetMinutes} minutes of distinct verified public tracks; catalog has ${catalog.length} audio-distinct tracks totaling ${Math.floor(catalogSeconds / 60)} minutes. Repeats are not used.`,
		);
	}
	const candidates = storyMix
		? selectUniqueTracksNearDuration(catalog, targetMinutes * 60)
		: catalog
				.filter(
					(track) =>
						track.useCases.includes(useCase) && (!mood || track.mood === mood),
				)
				.sort(
					(a, b) =>
						b.publishedAt.localeCompare(a.publishedAt) ||
						a.runId.localeCompare(b.runId),
				)
				.slice(0, count)
				.sort(
					(a, b) =>
						a.publishedAt.localeCompare(b.publishedAt) ||
						a.runId.localeCompare(b.runId),
				);
	if (candidates.length < 2) {
		throw new Error(
			`Compilation needs at least 2 verified public tracks; matched ${candidates.length}`,
		);
	}
	const musicConfig = loadMusicConfig(ROOT);
	const ledgerFile = path.resolve(ROOT, musicConfig.output_dir, "ledger.jsonl");
	const playlistEntry = fs
		.readFileSync(ledgerFile, "utf8")
		.split(/\r?\n/)
		.filter(Boolean)
		.map((line) => JSON.parse(line) as JsonRecord)
		.find(
			(row) => row.kind === "playlist" && typeof row.playlist_id === "string",
		);
	if (!playlistEntry || typeof playlistEntry.playlist_id !== "string") {
		throw new Error(
			"Humanity public playlist ID is missing from the verified local ledger",
		);
	}
	const playlistUrl = `${YOUTUBE_PLAYLIST_URL}${encodeURIComponent(playlistEntry.playlist_id)}`;
	const outputDir = path.resolve(
		args.out ??
			path.join(
				ROOT,
				"artifacts/humanity_compilations",
				`${date}-${storyMix ? "story-mix" : useCase}${mood ? `-${mood}` : ""}${revision ? `-${revision}` : ""}`,
			),
	);
	const manifestFile = path.join(outputDir, "manifest.json");
	if (fs.existsSync(outputDir)) {
		if (!fs.existsSync(manifestFile))
			throw new Error(
				`Compilation output already exists without a manifest: ${outputDir}`,
			);
		const previous = record(manifestFile);
		const previousIds = Array.isArray(previous.track_run_ids)
			? previous.track_run_ids
			: [];
		const currentIds = candidates.map((track) => track.runId);
		if (JSON.stringify(previousIds) === JSON.stringify(currentIds)) {
			console.log(
				`[HUMANITY_COMPILATION_EXISTS] ${path.join(outputDir, "compilation.mp4")}`,
			);
			return;
		}
		throw new Error(
			`Refusing to overwrite a different compilation: ${outputDir}`,
		);
	}
	const stageDir = `${outputDir}.staging-${process.pid}`;
	if (fs.existsSync(stageDir))
		throw new Error(`Compilation staging path already exists: ${stageDir}`);
	fs.ensureDirSync(stageDir);
	const chapters = buildCompilationChapters(candidates);
	const chapterFile = path.join(stageDir, "chapters.txt");
	fs.writeFileSync(chapterFile, chapters.join("\n"));
	const phaseNames: Record<StoryPhase, string> = {
		opening: "はじまり / Opening",
		elevation: "変化と高まり / Shift and lift",
		afterglow: "余韻 / Lingering afterglow",
	};
	const storyArcNotes = (["opening", "elevation", "afterglow"] as const).map(
		(phase) =>
			`${phaseNames[phase]}: ${
				candidates
					.filter((track) => track.storyPhase === phase)
					.map((track) => track.title)
					.join("、") || "—"
			}`,
	);
	const trackLinks = candidates.map(
		(track, index) =>
			`${String(index + 1).padStart(2, "0")}. ${track.title} — https://www.youtube.com/watch?v=${track.videoId}`,
	);
	const selectedSeconds = candidates.reduce(
		(sum, track) => sum + track.duration,
		0,
	);
	const roundedMinutes = Math.max(1, Math.round(selectedSeconds / 60));
	const description = storyMix
		? [
				`人類観測所のオリジナル曲を、観察から変化、そして余韻へ。作業・勉強・読書にそのまま流せる厳選 ${candidates.length} 曲・${roundedMinutes} 分のストーリーMIXです。`,
				`公開確認済みの重複なし楽曲 ${catalog.length} 曲（合計 ${Math.floor(catalogSeconds / 60)} 分）から ${candidates.length} 曲を選びました。収録実尺は ${Math.floor(selectedSeconds / 60)} 分 ${Math.floor(selectedSeconds % 60)} 秒。曲の繰り返し・2周目はありません。`,
				"",
				`全曲プレイリスト（連続再生）: ${playlistUrl}`,
				"",
				"流れ: はじまり → 変化と高まり → 余韻",
				...storyArcNotes,
				"",
				"Track list",
				...chapters,
				"",
				...trackLinks,
				"",
				"次に聴きたい曲やテーマがあれば、コメントで教えてください。",
				"",
				`A curated ${roundedMinutes}-minute story-led mix (${candidates.length} original tracks) from Humanity Observatory: small observations open into change, then linger in the afterglow. Ideal for work, study, reading, or a short reset.`,
				`Catalog math: ${catalog.length} distinct verified public songs (${(catalogSeconds / 60).toFixed(1)} minutes total); ${candidates.length} tracks selected for ${(selectedSeconds / 60).toFixed(1)} minutes. No repeated track and no second loop.`,
				"",
				"Flow: Opening → Shift and lift → Lingering afterglow",
				...storyArcNotes,
				"",
				"Tell us in the comments which song or theme you would like to hear next.",
			].join("\n")
		: [
				`人類観測所オリジナル曲｜${humanityCompilationLabel(useCase)}${mood ? `・${mood}` : ""}`,
				"",
				`プレイリスト: ${playlistUrl}`,
				"",
				...chapters,
				"",
				...candidates.map(
					(track) =>
						`${track.title}: https://www.youtube.com/watch?v=${track.videoId}`,
				),
			].join("\n");
	fs.writeFileSync(path.join(stageDir, "description.txt"), description);
	const title = storyMix
		? `【Playlist】${roundedMinutes}分 J-pop × Story Songs｜物語がほどけて、余韻まで【作業・勉強・集中用BGM】`
		: `作業用BGM｜${humanityCompilationLabel(useCase)}オリジナル曲集【人類観測所】`;
	if (storyMix) {
		let thumbnailSource = candidates[0]?.thumbnailPath;
		if (!thumbnailSource || !fs.existsSync(thumbnailSource)) {
			thumbnailSource = path.join(stageDir, "thumbnail-source.jpg");
			const firstTrack = candidates[0];
			if (!firstTrack)
				throw new Error("Story MIX has no first track for thumbnail art");
			run("ffmpeg", [
				"-y",
				"-loglevel",
				"error",
				"-ss",
				"17",
				"-i",
				firstTrack.videoPath,
				"-frames:v",
				"1",
				thumbnailSource,
			]);
		}
		runThumbnail(
			thumbnailSource,
			path.join(stageDir, "thumbnail.jpg"),
			roundedMinutes,
		);
	}
	const releaseMetadata = {
		metadata_status: "PREPARED_FOR_DISTRIBUTION",
		title,
		artist: "雨晴はうの人類観測所",
		release_type: storyMix
			? `${roundedMinutes}-minute story mix`
			: "playlist compilation",
		languages: storyMix ? ["ja", "en"] : ["ja"],
		distribution_metadata: storyMix
			? {
					release_title: title,
					primary_artist: "雨晴はうの人類観測所",
					release_date: date,
					primary_language: "Japanese",
					additional_languages: ["English"],
					genres: ["J-pop", "Story Songs"],
					explicit_content: false,
					track_count: candidates.length,
					identifiers: { upc: null, isrcs: [] },
				}
			: null,
		catalog: {
			verified_public_distinct_tracks: catalog.length,
			source_duration_seconds: catalogSeconds,
		},
		mix: {
			target_seconds: storyMix ? targetMinutes * 60 : null,
			selected_source_duration_seconds: selectedSeconds,
			repeated_tracks: false,
			second_loop: false,
		},
		tracks: candidates.map((track, index) => ({
			number: index + 1,
			title: track.title,
			video_id: track.videoId,
			source_run_id: track.runId,
			duration_seconds: track.duration,
			story_phase: track.storyPhase,
			concept: track.concept,
			message: track.message,
			story: track.story,
			emotional_mode: track.emotionalMode,
			ending_type: track.endingType,
		})),
		tags: storyMix ? STORY_MIX_TAGS : [],
	};
	if (storyMix)
		fs.writeJsonSync(
			path.join(stageDir, "release_metadata.json"),
			releaseMetadata,
			{ spaces: 2 },
		);
	const inputs: string[] = [];
	const filters: string[] = [];
	for (let index = 0; index < candidates.length; index += 1) {
		const track = candidates[index];
		if (!track) continue;
		inputs.push("-i", track.videoPath);
		filters.push(
			storyMix
				? `[${index}:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,hue=s=0,colorbalance=rs=0.16:gs=0.05:bs=-0.12,eq=contrast=1.06:brightness=-0.01,setsar=1,fps=30,format=yuv420p[base${index}]`
				: `[${index}:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setsar=1,fps=30,format=yuv420p[base${index}]`,
			storyMix
				? `[${index}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,asplit=2[a${index}][s${index}]`
				: `[${index}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${index}]`,
		);
		if (storyMix) {
			filters.push(
				`[s${index}]showspectrum=s=1920x220:mode=combined:color=fire:scale=log:fscale=log:slide=scroll:fps=30:legend=0:gain=3:opacity=1[spec${index}]`,
				`[base${index}][spec${index}]overlay=0:860:shortest=1,format=yuv420p[v${index}]`,
			);
		} else {
			filters.push(`[base${index}]null[v${index}]`);
		}
	}
	const concatInputs = candidates
		.map((_, index) => `[v${index}][a${index}]`)
		.join("");
	const hasCharacterArt = storyMix && fs.existsSync(HUMANITY_CHARACTER_ART);
	const titleFont = "/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc";
	const hasTitleFont = storyMix && fs.existsSync(titleFont);
	if (hasCharacterArt) {
		inputs.push("-loop", "1", "-i", HUMANITY_CHARACTER_ART);
	}
	const charInputIdx = candidates.length;
	filters.push(`${concatInputs}concat=n=${candidates.length}:v=1:a=1[vraw][a]`);
	if (storyMix && hasTitleFont) {
		const cardFilters = [
			`drawbox=x=0:y=0:w=1920:h=1080:color=#261E1B@0.58:t=fill:enable='between(t,0,4.5)'`,
			`drawbox=x=86:y=118:w=1080:h=560:color=#F7F5EF@0.92:t=fill:enable='between(t,0,4.5)'`,
			`drawbox=x=86:y=118:w=18:h=560:color=#D98A4E@1.0:t=fill:enable='between(t,0,4.5)'`,
			`drawtext=fontfile=${titleFont}:text='${roundedMinutes}分 STORY MIX':fontcolor=#261E1B:fontsize=118:x=136:y=168:enable='between(t,0,4.5)'`,
			`drawtext=fontfile=${titleFont}:text='物語がほどけて、余韻まで':fontcolor=#8C4A27:fontsize=56:x=140:y=342:enable='between(t,0,4.5)'`,
			`drawtext=fontfile=${titleFont}:text='J-pop x Story Songs | 作業・勉強・集中用BGM':fontcolor=#4B3D37:fontsize=38:x=140:y=448:enable='between(t,0,4.5)'`,
			`drawtext=fontfile=${titleFont}:text='雨晴はうの人類観測所 | ${candidates.length} Original Tracks':fontcolor=#6E5B52:fontsize=32:x=140:y=536:enable='between(t,0,4.5)'`,
			`drawbox=x=44:y=36:w=560:h=58:color=#261E1B@0.62:t=fill:enable='gt(t,4.5)'`,
			`drawtext=fontfile=${titleFont}:text='${roundedMinutes}m STORY MIX | 雨晴はうの人類観測所':fontcolor=#FFF8EC:fontsize=28:x=64:y=50:enable='gt(t,4.5)'`,
		].join(",");
		if (hasCharacterArt) {
			filters.push(
				`[vraw]${cardFilters}[vcard]`,
				`[${charInputIdx}:v]scale=-1:940,format=rgba[char]`,
				`[vcard][char]overlay=x=1920-w-70:y=1080-h:shortest=1:enable='between(t,0,4.5)',format=yuv420p[v]`,
			);
		} else {
			filters.push(`[vraw]${cardFilters},format=yuv420p[v]`);
		}
	} else {
		filters.push("[vraw]format=yuv420p[v]");
	}
	filters.push("[a]loudnorm=I=-14:TP=-2:LRA=11[master]");
	const partial = path.join(stageDir, "compilation.partial.mp4");
	const output = path.join(stageDir, "compilation.mp4");
	let outputDurationSeconds = 0;
	let audioTruePeakDbtp = Number.NaN;
	let audioIntegratedLufs = Number.NaN;
	try {
		run("ffmpeg", [
			"-y",
			"-loglevel",
			"error",
			...inputs,
			"-filter_complex",
			filters.join(";"),
			"-map",
			"[v]",
			"-map",
			"[master]",
			"-ar",
			"48000",
			"-ac",
			"2",
			"-c:v",
			"libx264",
			"-preset",
			"medium",
			"-crf",
			"22",
			"-c:a",
			"aac",
			"-b:a",
			"256k",
			"-threads",
			"2",
			"-movflags",
			"+faststart",
			partial,
		]);
		const media = JSON.parse(
			run("ffprobe", [
				"-v",
				"error",
				"-select_streams",
				"v:0",
				"-show_entries",
				"stream=width,height",
				"-show_entries",
				"format=duration",
				"-of",
				"json",
				partial,
			]),
		) as {
			streams?: Array<{ width?: number; height?: number }>;
			format?: { duration?: string };
		};
		if (
			media.streams?.[0]?.width !== 1920 ||
			media.streams?.[0]?.height !== 1080 ||
			!Number.isFinite(Number(media.format?.duration))
		) {
			throw new Error(
				"Compilation FFmpeg output failed 1920x1080 media verification",
			);
		}
		outputDurationSeconds = Number(media.format?.duration);
		if (
			storyMix &&
			(outputDurationSeconds < 8 * 60 ||
				outputDurationSeconds > MAX_STORY_MIX_SECONDS)
		) {
			throw new Error(
				`Rendered Story MIX duration is outside the 8–14.5 minute delivery range: ${outputDurationSeconds} seconds`,
			);
		}
		const audioMastering = measureAudioMastering(partial);
		audioTruePeakDbtp = audioMastering.true_peak_dbtp;
		audioIntegratedLufs = audioMastering.integrated_loudness_lufs;
		if (audioTruePeakDbtp > -1.0) {
			throw new Error(
				`Compilation audio true peak exceeds -1.0 dBTP ceiling: ${audioTruePeakDbtp} dBTP`,
			);
		}
		fs.moveSync(partial, output);
	} catch (error) {
		fs.removeSync(stageDir);
		throw error;
	}
	const manifest = {
		schema_version: 1,
		status: "PREPARED_NOT_PUBLISHED",
		created_at: new Date().toISOString(),
		use_case: useCase,
		story_mix: storyMix,
		title,
		description,
		tags: storyMix ? STORY_MIX_TAGS : [],
		target_minutes: storyMix ? targetMinutes : null,
		catalog_math: storyMix
			? {
					verified_public_audio_distinct_tracks: catalog.length,
					source_duration_seconds: catalogSeconds,
					source_duration_minutes: catalogSeconds / 60,
					selected_track_count: candidates.length,
					selected_source_duration_seconds: selectedSeconds,
					selected_source_duration_minutes: selectedSeconds / 60,
					repeated_tracks: false,
					second_playlist_loop: false,
				}
			: null,
		rendered_duration_seconds: outputDurationSeconds,
		audio_true_peak_dbtp: audioTruePeakDbtp,
		audio_integrated_loudness_lufs: audioIntegratedLufs,
		mood,
		revision,
		playlist_url: playlistUrl,
		track_run_ids: candidates.map((track) => track.runId),
		tracks: candidates.map((track, index) => ({
			run_id: track.runId,
			title: track.title,
			video_id: track.videoId,
			source_sha256: track.videoSha256,
			duration_seconds: track.duration,
			chapter: chapters[index],
			use_cases: track.useCases,
			mood: track.mood,
			story_phase: track.storyPhase,
			concept: track.concept,
			message: track.message,
			emotional_mode: track.emotionalMode,
			ending_type: track.endingType,
			audio_sha256: track.audioSha256,
		})),
		video_path: path.relative(ROOT, path.join(outputDir, "compilation.mp4")),
		...(storyMix
			? {
					thumbnail_path: path.relative(
						ROOT,
						path.join(outputDir, "thumbnail.jpg"),
					),
					release_metadata_path: path.relative(
						ROOT,
						path.join(outputDir, "release_metadata.json"),
					),
				}
			: {}),
		video_sha256: await hashFile(output),
	};
	fs.writeJsonSync(path.join(stageDir, "manifest.json"), manifest, {
		spaces: 2,
	});
	fs.moveSync(stageDir, outputDir);
	console.log(
		`[HUMANITY_COMPILATION_READY] ${path.join(outputDir, "compilation.mp4")} tracks=${candidates.length} status=PREPARED_NOT_PUBLISHED`,
	);
}

if (import.meta.main) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	});
}
