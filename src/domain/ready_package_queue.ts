import { createHash } from "node:crypto";
import path from "node:path";
import fs from "fs-extra";

export type ReadyPackageDomain =
	| "byosan_money"
	| "yawa_archive"
	| "humanity_observatory";

type QueueItem = {
	run_id: string;
	domain: ReadyPackageDomain;
	date: string;
	video_path: string;
	video_sha256: string;
	queued_at: string;
};

type JsonRecord = Record<string, unknown>;

function record(file: string): JsonRecord {
	if (!fs.existsSync(file)) return {};
	const value: unknown = fs.readJsonSync(file);
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as JsonRecord)
		: {};
}

function dateOf(domain: ReadyPackageDomain, name: string): string | null {
	const prefix =
		domain === "byosan_money"
			? /^([0-9]{4}-[0-9]{2}-[0-9]{2})-daily-[0-9]{4}$/
			: domain === "yawa_archive"
				? /^yawa-([0-9]{4}-[0-9]{2}-[0-9]{2})(?:-[a-z0-9]+)?$/
				: /^music-([0-9]{4}-[0-9]{2}-[0-9]{2})(?:-[a-z0-9]+)?$/;
	return name.match(prefix)?.[1] ?? null;
}

function sha256File(file: string): string {
	return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function packageVideo(root: string, runId: string): string {
	const [domain, name, ...extra] = runId.split("/");
	if (
		extra.length ||
		!name ||
		!(
			domain === "byosan_money" ||
			domain === "yawa_archive" ||
			domain === "humanity_observatory"
		)
	) {
		throw new Error(`Invalid ready package run id: ${runId}`);
	}
	const runDir = path.join(root, "runs", domain, name);
	const state = record(path.join(runDir, "state.json"));
	const metadata = record(path.join(runDir, "state.json")).metadata;
	const title = (metadata as JsonRecord | undefined)?.title;
	if (typeof title !== "string" || !title.trim()) {
		throw new Error(`Ready package has no video title: ${runId}`);
	}
	const packageMarker =
		domain === "byosan_money"
			? path.join(runDir, "source", "feature_spec.json")
			: domain === "yawa_archive"
				? path.join(runDir, "script.json")
				: path.join(runDir, "song.json");
	if (!fs.existsSync(packageMarker)) {
		throw new Error(`Ready package marker is missing: ${packageMarker}`);
	}
	const publication = record(path.join(runDir, "publish", "state.json"));
	if (publication.phase !== undefined && publication.phase !== "NOT_STARTED") {
		throw new Error(
			`Ready package already has a publication attempt: ${runId} phase=${String(publication.phase)}`,
		);
	}
	if (fs.existsSync(path.join(runDir, "publish", "receipt.json"))) {
		throw new Error(
			`Ready package already has a publication receipt: ${runId}`,
		);
	}
	const raw = state.publish_video_path ?? state.video_path ?? "video/video.mp4";
	if (typeof raw !== "string" || !raw.trim()) {
		throw new Error(`Ready package video path is missing: ${runId}`);
	}
	const video = path.isAbsolute(raw) ? raw : path.join(runDir, raw);
	if (!fs.existsSync(video) || !fs.statSync(video).isFile()) {
		throw new Error(`Ready package video does not exist: ${video}`);
	}
	return video;
}

function queueFile(root: string): string {
	return path.join(root, "data", "ready-packages", "queue.json");
}

function readQueue(root: string): QueueItem[] {
	const file = queueFile(root);
	if (!fs.existsSync(file)) return [];
	const value: unknown = fs.readJsonSync(file);
	if (!Array.isArray(value))
		throw new Error(`Invalid ready package queue: ${file}`);
	return value as QueueItem[];
}

function writeQueue(root: string, items: QueueItem[]): void {
	const file = queueFile(root);
	fs.ensureDirSync(path.dirname(file));
	const temporary = `${file}.${process.pid}.tmp`;
	fs.writeJsonSync(temporary, items, { spaces: 2 });
	fs.moveSync(temporary, file, { overwrite: true });
}

export function enqueueReadyPackage(
	root: string,
	runId: string,
	now = new Date(),
): QueueItem {
	const [domain, name, ...extra] = runId.split("/");
	if (
		extra.length ||
		!name ||
		!(
			domain === "byosan_money" ||
			domain === "yawa_archive" ||
			domain === "humanity_observatory"
		)
	) {
		throw new Error(`Invalid ready package run id: ${runId}`);
	}
	const date = dateOf(domain, name);
	if (!date)
		throw new Error(`Run id does not have a canonical daily date: ${runId}`);
	const videoPath = packageVideo(root, runId);
	const item: QueueItem = {
		run_id: runId,
		domain,
		date,
		video_path: path.relative(root, videoPath),
		video_sha256: sha256File(videoPath),
		queued_at: now.toISOString(),
	};
	const items = readQueue(root);
	if (items.some((existing) => existing.run_id === runId)) {
		throw new Error(`Ready package is already queued: ${runId}`);
	}
	writeQueue(root, [...items, item]);
	return item;
}

export function selectReadyPackage(
	root: string,
	domain: ReadyPackageDomain,
	date: string,
): QueueItem | null {
	const item = readQueue(root).find((candidate) => {
		if (candidate.domain !== domain) return false;
		const [runDomain, runName, ...extra] = candidate.run_id.split("/");
		const runDate = runName ? dateOf(domain, runName) : null;
		return (
			candidate.date === date ||
			(runDomain === domain && extra.length === 0 && runDate === date)
		);
	});
	if (!item) return null;
	const [runDomain, runName, ...extra] = item.run_id.split("/");
	const runDate = runName ? dateOf(domain, runName) : null;
	if (
		runDomain !== domain ||
		extra.length > 0 ||
		!runDate ||
		item.date !== runDate ||
		item.date !== date
	) {
		throw new Error(
			`Ready package slot does not match its run id: run=${item.run_id} queued_domain=${item.domain} queued_date=${item.date} requested_domain=${domain} requested_date=${date}`,
		);
	}
	const video = packageVideo(root, item.run_id);
	if (path.relative(root, video) !== item.video_path) {
		throw new Error(`Queued ready package video path changed: ${item.run_id}`);
	}
	if (sha256File(video) !== item.video_sha256) {
		throw new Error(`Queued ready package video hash changed: ${item.run_id}`);
	}
	return item;
}

export function consumeReadyPackage(root: string, runId: string): void {
	const runDir = path.join(root, "runs", runId);
	const publication = record(path.join(runDir, "publish", "state.json"));
	const receipt = record(path.join(runDir, "publish", "receipt.json"));
	const youtube = receipt.youtube as JsonRecord | undefined;
	if (
		publication.phase !== "VERIFIED" ||
		!youtube ||
		youtube.video_id !== publication.video_id
	) {
		throw new Error(
			`Ready package cannot be consumed before verified publication: ${runId}`,
		);
	}
	const items = readQueue(root);
	const next = items.filter((item) => item.run_id !== runId);
	if (next.length === items.length) return;
	writeQueue(root, next);
}
