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
};

const USE_CASES = new Set([
	"q1_action_boost",
	"q2_focus_boost",
	"q3_daily_flow",
	"q4_night_reset",
]);
type HumanityUseCase = Track["useCases"][number];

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

function publishedTracks(): Promise<Track[]> {
	const musicConfig = loadMusicConfig(ROOT);
	const generationRoot = path.resolve(ROOT, musicConfig.output_dir);
	const bucketDir = path.join(ROOT, "runs", "humanity_observatory");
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
				if (useCases.length === 0) return null;
				const jizura = record(path.join(generationDir, "jizura.json"));
				const mood = typeof jizura.mood_id === "string" ? jizura.mood_id : null;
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
					publishedAt,
					useCases,
					mood,
					duration: durationSeconds(videoPath),
					videoSha256: await hashFile(videoPath),
				} satisfies Track;
			}),
	).then((tracks) => tracks.filter((track): track is Track => track !== null));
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
	tracks: readonly Pick<Track, "title" | "duration">[],
): string[] {
	let cursor = 0;
	return tracks.map((track) => {
		const chapter = `${chapterTime(cursor)} ${track.title.replace(/[\r\n]/g, " ").trim()}`;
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
	if (revision && !/^[a-z0-9][a-z0-9-]{0,31}$/.test(revision)) {
		throw new Error("--revision must be a lowercase alphanumeric slug");
	}
	if (!USE_CASES.has(rawUseCase)) {
		throw new Error(`--use-case must be one of ${[...USE_CASES].join(", ")}`);
	}
	const useCase = rawUseCase as HumanityUseCase;
	if (
		!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
		new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) !== date
	) {
		throw new Error("--date must be a real YYYY-MM-DD calendar date");
	}
	if (!Number.isInteger(count) || count < 2 || count > 12) {
		throw new Error("--count must be an integer from 2 to 12");
	}
	const candidates = (await publishedTracks())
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
				`${date}-${useCase}${mood ? `-${mood}` : ""}${revision ? `-${revision}` : ""}`,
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
	const description = [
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
	const inputs: string[] = [];
	const filters: string[] = [];
	for (let index = 0; index < candidates.length; index += 1) {
		const track = candidates[index];
		if (!track) continue;
		inputs.push("-i", track.videoPath);
		filters.push(
			`[${index}:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v${index}]`,
			`[${index}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${index}]`,
		);
	}
	const concatInputs = candidates
		.map((_, index) => `[v${index}][a${index}]`)
		.join("");
	filters.push(`${concatInputs}concat=n=${candidates.length}:v=1:a=1[v][a]`);
	filters.push("[a]loudnorm=I=-14:TP=-2:LRA=11[master]");
	const partial = path.join(stageDir, "compilation.partial.mp4");
	const output = path.join(stageDir, "compilation.mp4");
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
		})),
		video_path: path.relative(ROOT, path.join(outputDir, "compilation.mp4")),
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
