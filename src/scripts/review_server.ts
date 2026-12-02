import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "fs-extra";
import { ROOT } from "../io/core.js";

type Domain = "byosan_money" | "humanity_observatory" | "yawa_archive";
type ReviewDecision = "approve" | "return" | "hold";
type Card = {
	target_id: string;
	run_id: string;
	video_id: string | null;
	domain: Domain;
	kind: "full" | "short" | "compilation";
	title: string;
	description: string;
	preview_url?: string;
	thumbnail_url?: string;
	poster_url?: string;
	status: string;
	metrics_snapshot: Record<string, unknown>;
	benchmarks: string[];
};

const PORT = Number(process.env.YT3_REVIEW_PORT ?? 8787);
const HOST = process.env.YT3_REVIEW_HOST ?? "127.0.0.1";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);
const ACCESS_TOKEN = process.env.YT3_REVIEW_TOKEN;
if (ACCESS_TOKEN && ACCESS_TOKEN.length < 32)
	throw new Error("YT3_REVIEW_TOKEN must contain at least 32 characters.");
if (!LOOPBACK_HOSTS.has(HOST) && !ACCESS_TOKEN)
	throw new Error(
		"Binding the review UI outside loopback requires YT3_REVIEW_TOKEN (at least 32 characters).",
	);
const AUTH_REQUIRED = !LOOPBACK_HOSTS.has(HOST) || Boolean(ACCESS_TOKEN);
const DB_FILE =
	process.env.YT3_REVIEW_DB_PATH ?? path.join(ROOT, "db/evolution.db");
const FEEDBACK_FILE =
	process.env.YT3_REVIEW_FEEDBACK_PATH ??
	path.join(ROOT, "logs/review_feedback.json");
const RUNS_DIR = path.resolve(ROOT, "runs");
const REAL_RUNS_DIR = fs.realpathSync(RUNS_DIR);
const MAX_REVIEW_BODY_BYTES = 64 * 1024;
const failedSessionAttempts = new Map<
	string,
	{ count: number; resetAt: number }
>();
const allowedTags = new Set([
	"文字見切れ",
	"UI重なり",
	"冒頭が弱い",
	"タイトルに内部名/不自然",
	"無音/音質NG",
	"テンポ遅い",
	"サムネが弱い",
	"根拠・比較不足",
	"このままOK",
]);
const database = new Database(DB_FILE);
if (DB_FILE !== ":memory:") fs.chmodSync(DB_FILE, 0o600);
const hasMediaAudits = Boolean(
	database
		.query(
			"SELECT 1 FROM sqlite_master WHERE type='table' AND name='media_audits'",
		)
		.get(),
);
database.exec(`CREATE TABLE IF NOT EXISTS human_reviews (
	 id INTEGER PRIMARY KEY AUTOINCREMENT,
	 target_id TEXT NOT NULL,
	 run_id TEXT NOT NULL,
	 video_id TEXT,
	 domain TEXT NOT NULL,
	 decision TEXT NOT NULL CHECK(decision IN ('approve','return','hold')),
	 tags_json TEXT NOT NULL,
	 note TEXT NOT NULL,
	 reviewed_at TEXT NOT NULL,
	 metrics_snapshot_json TEXT NOT NULL
); CREATE INDEX IF NOT EXISTS idx_human_reviews_target ON human_reviews(target_id, reviewed_at);`);

function readRecord(file: string): Record<string, unknown> {
	if (!fs.existsSync(file)) return {};
	const value: unknown = fs.readJsonSync(file);
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function string(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function mediaRelative(file: string | undefined): string | undefined {
	if (!file) return undefined;
	let absolute: string;
	try {
		absolute = fs.realpathSync(path.resolve(file));
	} catch {
		return undefined;
	}
	if (!absolute.startsWith(`${REAL_RUNS_DIR}${path.sep}`)) return undefined;
	return path.relative(ROOT, absolute).split(path.sep).join("/");
}

function safeRunFile(relative: string | null): string | undefined {
	if (!relative) return undefined;
	try {
		const absolute = fs.realpathSync(path.resolve(ROOT, relative));
		return absolute.startsWith(`${REAL_RUNS_DIR}${path.sep}`)
			? absolute
			: undefined;
	} catch {
		return undefined;
	}
}

function runMedia(
	runDir: string,
	state: Record<string, unknown>,
): string | undefined {
	const candidate =
		string(state.publish_video_path) ?? string(state.video_path);
	const fromState = candidate
		? mediaRelative(
				path.isAbsolute(candidate) ? candidate : path.resolve(ROOT, candidate),
			)
		: undefined;
	if (fromState) return fromState;
	for (const name of [
		"video.mp4",
		"compilation.mp4",
		"media/video/publish_video.mp4",
	]) {
		const relative = path.relative(ROOT, path.join(runDir, name));
		if (fs.existsSync(path.join(ROOT, relative)))
			return relative.split(path.sep).join("/");
	}
	return undefined;
}

function thumbnail(runDir: string): string | undefined {
	for (const name of [
		"thumbnail_youtube.jpg",
		"thumbnail.jpg",
		"thumbnail.png",
		"thumbnail_source.png",
		"thumbnail.png",
	]) {
		const file = path.join(runDir, name);
		if (fs.existsSync(file))
			return path.relative(ROOT, file).split(path.sep).join("/");
	}
	return undefined;
}

function allCards(): Card[] {
	const cards: Card[] = [];
	const domains: Domain[] = [
		"byosan_money",
		"humanity_observatory",
		"yawa_archive",
	];
	for (const domain of domains) {
		const root = path.join(RUNS_DIR, domain);
		if (!fs.existsSync(root)) continue;
		for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const runDir = path.join(root, entry.name);
			const runId = `${domain}/${entry.name}`;
			const state = readRecord(path.join(runDir, "state.json"));
			const publication = readRecord(path.join(runDir, "publish/state.json"));
			const receipt = readRecord(path.join(runDir, "publish/receipt.json"));
			const youtube = (
				receipt.youtube && typeof receipt.youtube === "object"
					? receipt.youtube
					: {}
			) as Record<string, unknown>;
			const metadata = (
				state.metadata && typeof state.metadata === "object"
					? state.metadata
					: {}
			) as Record<string, unknown>;
			const metadataUpdatesFile = path.join(
				runDir,
				"publish/metadata_updates.jsonl",
			);
			const metadataUpdates = fs.existsSync(metadataUpdatesFile)
				? fs
						.readFileSync(metadataUpdatesFile, "utf8")
						.split(/\r?\n/)
						.filter(Boolean)
						.map((line) => JSON.parse(line) as Record<string, unknown>)
				: [];
			const latestMetadataUpdate = metadataUpdates.at(-1);
			const title =
				string(latestMetadataUpdate?.new_title) ??
				string(metadata.title) ??
				entry.name;
			const videoPath = runMedia(runDir, state);
			const videoId = string(publication.video_id) ?? string(youtube.video_id);
			const kind = entry.name.includes("compilation") ? "compilation" : "full";
			const targetId = `${runId}:${kind}`;
			const mediaAudit = hasMediaAudits
				? (database
						.query(
							"SELECT lufs,true_peak,freeze_count,evidence_json FROM media_audits WHERE run_id=? AND media_type='video' ORDER BY rowid DESC LIMIT 1",
						)
						.get(runId) as Record<string, unknown> | null)
				: null;
			const qaFile = path.join(runDir, "audit", `objective_qa_${kind}.json`);
			const objectiveQa = fs.existsSync(qaFile)
				? readRecord(qaFile)
				: undefined;
			const metrics = {
				phase: publication.phase ?? "UNVERIFIED",
				status: youtube.privacy_status ?? state.status ?? "UNKNOWN",
				objective_qa: objectiveQa
					? {
							status: objectiveQa.status,
							metrics: objectiveQa.metrics,
							issues: objectiveQa.issues,
							checked_at: objectiveQa.checkedAt,
						}
					: (mediaAudit ?? "Not measured"),
				media_audit: mediaAudit ?? "Not measured",
			};
			cards.push({
				target_id: targetId,
				run_id: runId,
				video_id: videoId ?? null,
				domain,
				kind,
				title,
				description:
					string(latestMetadataUpdate?.new_description) ??
					string(metadata.description) ??
					"",
				preview_url: videoPath
					? `/media?path=${encodeURIComponent(videoPath)}`
					: undefined,
				thumbnail_url: thumbnail(runDir)
					? `/media?path=${encodeURIComponent(thumbnail(runDir) as string)}`
					: undefined,
				status: String(metrics.status),
				metrics_snapshot: metrics,
				benchmarks:
					domain === "byosan_money"
						? [
								"Yutakabu: opening thesis + positioning factor",
								"FactSet/Yardeni: high-legibility cycle context + data labels",
								"Tazaki: early takeaway + logical structure",
								"mobile thumbnail contrast + specific title",
								"playlist / series continuity",
							]
						: domain === "yawa_archive"
							? [
									"Japanese ASMR/situation voice: zero presenter greeting",
									"ambient bed + intimate hook in first 10s",
									"mobile gaze/situation clarity + 20–30m duration target",
									"gentle ambient fade-out + playlist continuity",
								]
							: [
									"Japanese BGM: seamless first 30–60s",
									"continuous visual change + mobile poster clarity",
									"track chapters + clean public title",
									"40% retention target compared with 7d data",
								],
			});
			const shortState = readRecord(
				path.join(runDir, "shorts/publish_state.json"),
			);
			const shortGeneration = readRecord(
				path.join(runDir, "shorts/generation.json"),
			);
			const shortId =
				string(shortState.short_video_id) ??
				string(shortState.replacement_short_video_id);
			const shortPath = mediaRelative(path.join(runDir, "shorts/short.mp4"));
			if (shortPath || shortId) {
				const shortQaFile = path.join(runDir, "audit/objective_qa_short.json");
				const shortQa = fs.existsSync(shortQaFile)
					? readRecord(shortQaFile)
					: undefined;
				const shortMeta = (
					shortGeneration.metadata &&
					typeof shortGeneration.metadata === "object"
						? shortGeneration.metadata
						: {}
				) as Record<string, unknown>;
				const layout = (shortGeneration.caption_layout ?? {}) as {
					text_bounds?: { x: number; y: number; width: number; height: number };
				};
				const bounds = layout.text_bounds;
				cards.push({
					target_id: `${runId}:short`,
					run_id: runId,
					video_id: shortId ?? null,
					domain,
					kind: "short",
					title: string(shortMeta.title) ?? `${title} #Shorts`,
					description: string(shortMeta.description) ?? "",
					preview_url: shortPath
						? `/media?path=${encodeURIComponent(shortPath)}`
						: undefined,
					poster_url: shortPath
						? `/poster?path=${encodeURIComponent(shortPath)}`
						: undefined,
					thumbnail_url: thumbnail(runDir)
						? `/media?path=${encodeURIComponent(thumbnail(runDir) as string)}`
						: undefined,
					status: string(shortState.phase) ?? "UNVERIFIED",
					metrics_snapshot: {
						phase: shortState.phase ?? "UNVERIFIED",
						objective_qa: shortQa
							? {
									status: shortQa.status,
									metrics: shortQa.metrics,
									issues: shortQa.issues,
									checked_at: shortQa.checkedAt,
								}
							: "Not yet measured",
						caption_bounds: bounds
							? `x ${bounds.x}–${bounds.x + bounds.width}, y ${bounds.y}–${bounds.y + bounds.height}`
							: "UNVERIFIED",
						caption_layout_verified:
							(
								shortGeneration.layout_contract as
									| { text_layout_verified?: boolean }
									| undefined
							)?.text_layout_verified === true,
					},
					benchmarks: [
						"1080×1920",
						"safe zone x:64–910 y:220–1480",
						"mobile caption readable",
						"hook in first 3 seconds",
					],
				});
			}
		}
	}
	const extraPath = process.env.YT3_REVIEW_EXTRA_CARDS;
	if (extraPath && fs.existsSync(extraPath)) {
		const extra: unknown = fs.readJsonSync(extraPath);
		if (Array.isArray(extra)) cards.push(...(extra as Card[]));
	}
	return cards
		.sort((a, b) => {
			const runName = (card: Card) =>
				card.run_id.split("/").at(-1) ?? card.run_id;
			const dateKey = (card: Card) =>
				runName(card).match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? "0000-00-00";
			return (
				dateKey(b).localeCompare(dateKey(a)) ||
				runName(b).localeCompare(runName(a)) ||
				a.domain.localeCompare(b.domain) ||
				a.kind.localeCompare(b.kind)
			);
		})
		.slice(0, 160);
}

function json(
	body: unknown,
	status = 200,
	extraHeaders: Record<string, string> = {},
): Response {
	return Response.json(body, {
		status,
		headers: { "cache-control": "no-store", ...extraHeaders },
	});
}

function sessionCookieMatches(request: Request): boolean {
	if (!AUTH_REQUIRED) return true;
	const cookie = request.headers
		.get("cookie")
		?.split(";")
		.map((entry) => entry.trim())
		.find((entry) => entry.startsWith("yt3_review_session="))
		?.slice("yt3_review_session=".length);
	if (!cookie || !ACCESS_TOKEN) return false;
	let value: string;
	try {
		value = decodeURIComponent(cookie);
	} catch {
		return false;
	}
	const actual = Buffer.from(value);
	const expected = Buffer.from(ACCESS_TOKEN);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function handleSession(
	request: Request,
	remoteAddress: string,
): Promise<Response> {
	if (!AUTH_REQUIRED) return json({ authorized: true });
	const current = failedSessionAttempts.get(remoteAddress);
	const now = Date.now();
	if (current && current.resetAt > now && current.count >= 5)
		return json(
			{ error: "too many access attempts; retry in five minutes" },
			429,
		);
	const origin = request.headers.get("origin");
	if (origin && origin !== new URL(request.url).origin)
		return json({ error: "cross-origin session requests are refused" }, 403);
	if (!request.headers.get("content-type")?.includes("application/json"))
		return json({ error: "application/json is required" }, 415);
	const contentLength = Number(request.headers.get("content-length") ?? 0);
	if (contentLength > MAX_REVIEW_BODY_BYTES)
		return json({ error: "request body exceeds 64 KiB" }, 413);
	const reader = request.body?.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	if (reader) {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			totalBytes += value.byteLength;
			if (totalBytes > MAX_REVIEW_BODY_BYTES) {
				await reader.cancel();
				return json({ error: "request body exceeds 64 KiB" }, 413);
			}
			chunks.push(value);
		}
	}
	const body = new TextDecoder().decode(
		Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))),
	);
	let input: unknown;
	try {
		input = JSON.parse(body);
	} catch {
		return json({ error: "request body must be valid JSON" }, 400);
	}
	const token =
		input && typeof input === "object" && !Array.isArray(input)
			? (input as Record<string, unknown>).token
			: undefined;
	if (typeof token !== "string" || !ACCESS_TOKEN) {
		return json({ error: "access token is invalid" }, 401);
	}
	const actual = Buffer.from(token);
	const expected = Buffer.from(ACCESS_TOKEN);
	if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
		const attempts =
			current && current.resetAt > now
				? { count: current.count + 1, resetAt: current.resetAt }
				: { count: 1, resetAt: now + 5 * 60 * 1000 };
		failedSessionAttempts.set(remoteAddress, attempts);
		return json({ error: "access token is invalid" }, 401);
	}
	failedSessionAttempts.delete(remoteAddress);
	const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
	return json({ authorized: true }, 200, {
		"set-cookie": `yt3_review_session=${encodeURIComponent(ACCESS_TOKEN)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600${secure}`,
	});
}

async function handleReview(request: Request): Promise<Response> {
	const contentLength = Number(request.headers.get("content-length") ?? 0);
	if (contentLength > MAX_REVIEW_BODY_BYTES)
		return json({ error: "review body exceeds 64 KiB" }, 413);
	if (!request.headers.get("content-type")?.includes("application/json"))
		return json({ error: "application/json is required" }, 415);
	const origin = request.headers.get("origin");
	if (origin && origin !== new URL(request.url).origin)
		return json({ error: "cross-origin review requests are refused" }, 403);
	const reader = request.body?.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	if (reader) {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			totalBytes += value.byteLength;
			if (totalBytes > MAX_REVIEW_BODY_BYTES) {
				await reader.cancel();
				return json({ error: "review body exceeds 64 KiB" }, 413);
			}
			chunks.push(value);
		}
	}
	const body = new TextDecoder().decode(
		Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))),
	);
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return json({ error: "request body must be valid JSON" }, 400);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
		return json({ error: "request body must be a JSON object" }, 400);
	const input = parsed as Record<string, unknown>;
	const targetId = string(input.target_id);
	const decision = string(input.decision) as ReviewDecision | undefined;
	if (
		!targetId ||
		!decision ||
		!["approve", "return", "hold"].includes(decision)
	)
		return json(
			{ error: "target_id and decision (approve|return|hold) are required" },
			400,
		);
	const card = allCards().find((item) => item.target_id === targetId);
	if (!card) return json({ error: "unknown review target_id" }, 404);
	if (
		input.tags !== undefined &&
		(!Array.isArray(input.tags) ||
			input.tags.some(
				(tag) => typeof tag !== "string" || !allowedTags.has(tag),
			))
	)
		return json({ error: "tags contain an unsupported value" }, 400);
	const tags = [...new Set((input.tags as string[] | undefined) ?? [])];
	if (input.note !== undefined && typeof input.note !== "string")
		return json({ error: "note must be a string" }, 400);
	const note = (input.note as string | undefined) ?? "";
	if (note.length > 2000)
		return json({ error: "note exceeds 2000 characters" }, 400);
	const reviewedAt = new Date().toISOString();
	const snapshot = card.metrics_snapshot;
	fs.ensureDirSync(path.dirname(FEEDBACK_FILE));
	const previous: unknown = fs.existsSync(FEEDBACK_FILE)
		? fs.readJsonSync(FEEDBACK_FILE)
		: [];
	if (!Array.isArray(previous))
		throw new Error(
			"review_feedback.json is not a JSON array; refusing to overwrite it.",
		);
	const feedback = {
		target_id: targetId,
		run_id: card.run_id,
		video_id: card.video_id,
		domain: card.domain,
		decision,
		tags,
		note,
		reviewed_at: reviewedAt,
		metrics_snapshot: snapshot,
	};
	previous.push(feedback);
	const inserted = database
		.query(
			"INSERT INTO human_reviews (target_id,run_id,video_id,domain,decision,tags_json,note,reviewed_at,metrics_snapshot_json) VALUES (?,?,?,?,?,?,?,?,?)",
		)
		.run(
			targetId,
			card.run_id,
			card.video_id,
			card.domain,
			decision,
			JSON.stringify(tags),
			note,
			reviewedAt,
			JSON.stringify(snapshot),
		);
	const temporaryFeedbackFile = `${FEEDBACK_FILE}.${process.pid}.tmp`;
	try {
		fs.writeFileSync(temporaryFeedbackFile, JSON.stringify(previous, null, 2), {
			mode: 0o600,
		});
		fs.chmodSync(temporaryFeedbackFile, 0o600);
		fs.renameSync(temporaryFeedbackFile, FEEDBACK_FILE);
	} catch (error) {
		database
			.query("DELETE FROM human_reviews WHERE id=?")
			.run(inserted.lastInsertRowid);
		if (fs.existsSync(temporaryFeedbackFile))
			fs.removeSync(temporaryFeedbackFile);
		throw error;
	}
	return json({
		status: "saved",
		target_id: targetId,
		reviewed_at: reviewedAt,
	});
}

const htmlPath = fileURLToPath(
	new URL("../review-ui/index.html", import.meta.url),
);
const server = Bun.serve({
	hostname: HOST,
	port: PORT,
	async fetch(request) {
		const url = new URL(request.url);
		if (url.pathname === "/" && request.method === "GET")
			return new Response(fs.readFileSync(htmlPath), {
				headers: { "content-type": "text/html; charset=utf-8" },
			});
		if (url.pathname === "/api/session" && request.method === "POST") {
			try {
				return await handleSession(request, "shared-review-session");
			} catch {
				return json({ error: "session could not be created" }, 400);
			}
		}
		if (
			AUTH_REQUIRED &&
			(url.pathname.startsWith("/api/") ||
				url.pathname === "/media" ||
				url.pathname === "/poster") &&
			!sessionCookieMatches(request)
		)
			return json({ error: "review access is required" }, 401);
		if (url.pathname === "/api/cards" && request.method === "GET")
			return json({ cards: allCards() });
		if (url.pathname === "/api/review" && request.method === "POST") {
			try {
				return await handleReview(request);
			} catch (error) {
				console.error(
					"Review submission failed:",
					error instanceof Error ? error.message : "unknown error",
				);
				return json(
					{ error: "review could not be saved; check the local server log" },
					500,
				);
			}
		}
		if (url.pathname === "/media" && request.method === "GET") {
			const relative = url.searchParams.get("path");
			if (!relative) return new Response("path required", { status: 400 });
			const file = safeRunFile(relative);
			if (!file) return new Response("not found", { status: 404 });
			const ext = path.extname(file).toLowerCase();
			const type =
				ext === ".mp4"
					? "video/mp4"
					: ext === ".png"
						? "image/png"
						: "image/jpeg";
			const data = Bun.file(file);
			const range = request.headers.get("range");
			if (range && ext === ".mp4") {
				const match = /^bytes=(\d+)-(\d*)$/.exec(range);
				if (match) {
					const start = Number(match[1]);
					const end = Math.min(
						match[2] ? Number(match[2]) : data.size - 1,
						data.size - 1,
					);
					return new Response(data.slice(start, end + 1), {
						status: 206,
						headers: {
							"content-type": type,
							"accept-ranges": "bytes",
							"content-range": `bytes ${start}-${end}/${data.size}`,
							"content-length": String(end - start + 1),
						},
					});
				}
			}
			return new Response(data, {
				headers: {
					"content-type": type,
					"accept-ranges": "bytes",
					"content-length": String(data.size),
				},
			});
		}
		if (url.pathname === "/poster" && request.method === "GET") {
			const relative = url.searchParams.get("path");
			if (!relative) return new Response("path required", { status: 400 });
			const file = safeRunFile(relative);
			if (!file?.endsWith(".mp4"))
				return new Response("not found", { status: 404 });
			const frame = spawnSync(
				"ffmpeg",
				[
					"-hide_banner",
					"-loglevel",
					"error",
					"-ss",
					"3",
					"-i",
					file,
					"-frames:v",
					"1",
					"-f",
					"image2pipe",
					"-vcodec",
					"mjpeg",
					"-",
				],
				{ maxBuffer: 8 * 1024 * 1024 },
			);
			if (frame.error || frame.status !== 0 || !frame.stdout?.length)
				return new Response("could not extract preview frame", { status: 500 });
			return new Response(frame.stdout, {
				headers: {
					"content-type": "image/jpeg",
					"cache-control": "public, max-age=300",
				},
			});
		}
		return new Response("not found", { status: 404 });
	},
});
console.log(`YT3 review UI listening on http://${HOST}:${server.port}`);
