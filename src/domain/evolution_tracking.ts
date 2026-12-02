import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import fs from "fs-extra";
import { ROOT } from "../io/core.js";
import { loadMusicConfig } from "./humanity_music.js";

type JsonRecord = Record<string, unknown>;

function ensureShortVideoIdColumn(db: Database): void {
	const columns = db.query("PRAGMA table_info(runs)").all() as Array<{
		name?: unknown;
	}>;
	if (!columns.some((column) => column.name === "published_short_video_id")) {
		db.exec("ALTER TABLE runs ADD COLUMN published_short_video_id TEXT");
	}
}

function readRecord(file: string): JsonRecord {
	if (!fs.existsSync(file)) return {};
	const value: unknown = fs.readJsonSync(file);
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as JsonRecord)
		: {};
}

function readFirstRecord(dir: string, candidates: string[]): JsonRecord {
	for (const candidate of candidates) {
		const file = path.join(dir, candidate);
		if (fs.existsSync(file)) return readRecord(file);
	}
	return {};
}

function text(value: unknown): string | null {
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

function hashText(value: string): string {
	return createHash("sha256").update(value).digest("hex");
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

function locateVideo(runDir: string, state: JsonRecord): string | null {
	const candidates = [
		text(state.publish_video_path),
		text(state.video_path),
		"video/video.mp4",
		"video.mp4",
		"media/video/publish_video.mp4",
		"media/video/video.mp4",
	];
	for (const candidate of candidates) {
		if (!candidate) continue;
		const file = path.isAbsolute(candidate)
			? candidate
			: path.join(runDir, candidate);
		if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
	}
	return null;
}

function primaryStrategy(
	bucket: string,
	runDir: string,
): {
	inputFile: string;
	configFile: string;
	strategy: Record<string, unknown>;
} | null {
	if (bucket === "byosan_money") {
		const inputFile = path.join(runDir, "source", "feature_spec.json");
		if (!fs.existsSync(inputFile)) return null;
		const source = readRecord(inputFile);
		const segments = Array.isArray(source.segments) ? source.segments : [];
		const first = (segments[0] as JsonRecord | undefined) ?? {};
		const hook = text(first.text) ?? text(first.headline) ?? text(source.angle);
		const angle = text(source.angle);
		if (!hook || !angle) return null;
		return {
			inputFile,
			configFile: path.join(ROOT, "config/domains/byosan_money.yaml"),
			strategy: {
				intro_type: /[?？]/.test(hook) ? "question_hook" : "mechanism_first",
				hook_pattern: hook,
				narrative_weapon: angle,
				emotion_curve: segments.map((segment) => {
					const row = segment as JsonRecord;
					return {
						cue: text(row.headline) ?? text(row.text) ?? "",
						shift: text(row.subheadline),
					};
				}),
				cadence_profile: `segments:${segments.length}`,
				memory_anchor: text(source.title) ?? angle,
				memory_anchor_type: "published_title",
			},
		};
	}
	if (bucket === "yawa_archive") {
		const inputFile = path.join(runDir, "script.json");
		if (!fs.existsSync(inputFile)) return null;
		const source = readRecord(inputFile);
		const chapters = Array.isArray(source.chapters) ? source.chapters : [];
		const firstChapter = (chapters[0] as JsonRecord | undefined) ?? {};
		const performances = Array.isArray(firstChapter.performances)
			? firstChapter.performances
			: Array.isArray(source.performances)
				? source.performances
				: [];
		const first = (performances[0] as JsonRecord | undefined) ?? {};
		const hook = text(source.hook) ?? text(first.text);
		if (!hook) return null;
		return {
			inputFile,
			configFile: path.join(ROOT, "config/yawa/daily.yaml"),
			strategy: {
				intro_type: "situation_mystery_hook",
				hook_pattern: hook,
				narrative_weapon: text(first.acting) ?? text(first.text) ?? hook,
				emotion_curve: chapters.map((chapter) => {
					const row = chapter as JsonRecord;
					return {
						title: text(row.title),
						performances: Array.isArray(row.performances)
							? row.performances.length
							: 0,
					};
				}),
				cadence_profile: `chapters:${chapters.length};opening_performances:${performances.length}`,
				memory_anchor: text(source.title) ?? hook,
				memory_anchor_type: "published_title",
			},
		};
	}
	if (bucket === "humanity_observatory") {
		const song = readRecord(path.join(runDir, "song.json"));
		const songId = text(song.id);
		const generationDir = songId
			? path.resolve(ROOT, loadMusicConfig(ROOT).output_dir, songId)
			: runDir;
		const candidates = [
			path.join(generationDir, "creative_authoring.json"),
			path.join(runDir, "creative_authoring.json"),
			path.join(runDir, "request.json"),
		];
		const found = candidates.find(fs.existsSync);
		if (!found) return null;
		const source = readRecord(found);
		const lyricSource = readFirstRecord(generationDir, [
			"request.json",
			"song/request.json",
		]);
		const lyrics = text(source.lyrics) ?? text(lyricSource.lyrics);
		const hook =
			text(source.opening_hook) ??
			lyrics?.split(/\r?\n/).find((line) => line.trim());
		const concept =
			text(source.concept) ?? text(source.story) ?? text(source.style);
		if (!hook || !concept) return null;
		const lyricLines =
			lyrics
				?.split(/\r?\n/)
				.map((line) => line.trim())
				.filter(Boolean) ?? [];
		return {
			inputFile: found,
			configFile: path.join(ROOT, "config/music/humanity.yaml"),
			strategy: {
				intro_type: "lyric_hook",
				hook_pattern: hook,
				narrative_weapon: concept,
				emotion_curve: lyricLines
					.slice(0, 8)
					.map((line, index) => ({ position: index, lyric: line })),
				cadence_profile: `opening_lyric_lines:${Math.min(8, lyricLines.length)}`,
				memory_anchor: concept,
				memory_anchor_type: "song_concept",
			},
		};
	}
	return null;
}

export async function recordVerifiedEvolutionRun(input: {
	bucket: string;
	runId: string;
	runDir: string;
	videoId: string;
	dbFile?: string;
}): Promise<void> {
	if (
		!["byosan_money", "yawa_archive", "humanity_observatory"].includes(
			input.bucket,
		)
	) {
		throw new Error(`Unsupported evolution tracking bucket: ${input.bucket}`);
	}
	const state = readRecord(path.join(input.runDir, "publish", "state.json"));
	const verifiedReceipt = readRecord(
		path.join(input.runDir, "publish", "receipt.json"),
	);
	const verifiedYoutube = verifiedReceipt.youtube as JsonRecord | undefined;
	if (
		state.phase !== "VERIFIED" ||
		state.video_id !== input.videoId ||
		verifiedYoutube?.video_id !== input.videoId
	)
		throw new Error(
			"Evolution tracking requires matching canonical VERIFIED publish state and receipt",
		);
	const strategy = primaryStrategy(input.bucket, input.runDir);
	if (!strategy)
		throw new Error(`Evolution strategy metadata missing for ${input.runId}`);
	const videoFile = locateVideo(
		input.runDir,
		readRecord(path.join(input.runDir, "state.json")),
	);
	if (!videoFile)
		throw new Error(`Published video artifact missing for ${input.runId}`);
	const inputHash = await hashFile(strategy.inputFile);
	const configHash = await hashFile(strategy.configFile);
	const outputHash = await hashFile(videoFile);
	const git = spawnSync("git", ["rev-parse", "HEAD"], {
		cwd: ROOT,
		encoding: "utf8",
	});
	if (git.status !== 0)
		throw new Error("Could not read Git commit for evolution tracking");
	const packageJson = readRecord(path.join(ROOT, "package.json"));
	const workflowVersion = `yt3-${text(packageJson.version) ?? "unknown"}`;
	const runState = readRecord(path.join(input.runDir, "state.json"));
	const publishedAt =
		text(verifiedYoutube?.published_at) ?? new Date().toISOString();
	const genome = strategy.strategy;
	const genomeHash = hashText(JSON.stringify(genome));
	const db = new Database(input.dbFile ?? path.join(ROOT, "db/evolution.db"));
	try {
		ensureShortVideoIdColumn(db);
		db.transaction(() => {
			db.prepare(`
				INSERT INTO runs (
					run_id, started_at, ended_at, status, workflow_version, commit_hash,
					config_hash, input_hash, output_hash, published_video_id
				) VALUES (?, ?, ?, 'SUCCESS', ?, ?, ?, ?, ?, ?)
				ON CONFLICT(run_id) DO UPDATE SET
					ended_at = excluded.ended_at,
					status = 'SUCCESS',
					workflow_version = excluded.workflow_version,
					commit_hash = excluded.commit_hash,
					config_hash = excluded.config_hash,
					input_hash = excluded.input_hash,
					output_hash = excluded.output_hash,
					published_video_id = excluded.published_video_id
			`).run(
				input.runId,
				text(runState.started_at) ?? publishedAt,
				text(runState.ended_at) ?? publishedAt,
				workflowVersion,
				git.stdout.trim(),
				configHash,
				inputHash,
				outputHash,
				input.videoId,
			);
			db.prepare(`
				INSERT INTO strategy_genomes (
					run_id, audience_state, target_state, intro_type, hook_pattern,
					narrative_weapon, emotion_curve_json, cadence_profile, memory_anchor,
					memory_anchor_type, retention_hypothesis, genome_hash
				) VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
				ON CONFLICT(run_id) DO UPDATE SET
					intro_type = excluded.intro_type,
					hook_pattern = excluded.hook_pattern,
					narrative_weapon = excluded.narrative_weapon,
					emotion_curve_json = excluded.emotion_curve_json,
					cadence_profile = excluded.cadence_profile,
					memory_anchor = excluded.memory_anchor,
					memory_anchor_type = excluded.memory_anchor_type,
					genome_hash = excluded.genome_hash
			`).run(
				input.runId,
				String(genome.intro_type),
				String(genome.hook_pattern),
				String(genome.narrative_weapon),
				JSON.stringify(genome.emotion_curve),
				String(genome.cadence_profile),
				String(genome.memory_anchor),
				String(genome.memory_anchor_type),
				genomeHash,
			);
		})();
	} finally {
		db.close();
	}
}

export function recordVerifiedShortRun(input: {
	runId: string;
	runDir: string;
	shortVideoId: string;
	dbFile?: string;
}): void {
	const state = readRecord(
		path.join(input.runDir, "shorts", "publish_state.json"),
	);
	if (
		state.phase !== "VERIFIED" ||
		state.short_video_id !== input.shortVideoId ||
		state.crosslink_full_episode !== true
	) {
		throw new Error(
			"Evolution tracking requires a verified current Short and full-episode cross-link",
		);
	}
	const db = new Database(input.dbFile ?? path.join(ROOT, "db/evolution.db"));
	try {
		ensureShortVideoIdColumn(db);
		const updated = db
			.prepare(
				"UPDATE runs SET published_short_video_id = ? WHERE run_id = ? AND status = 'SUCCESS'",
			)
			.run(input.shortVideoId, input.runId);
		if (updated.changes !== 1) {
			throw new Error(
				`Evolution run ${input.runId} is missing or not successful for Short tracking`,
			);
		}
	} finally {
		db.close();
	}
}
