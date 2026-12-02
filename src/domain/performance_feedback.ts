import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import path from "node:path";
import fs from "fs-extra";
import { ROOT } from "../io/core.js";
import { loadMusicConfig } from "./humanity_music.js";

export type PerformanceDomain =
	| "byosan_money"
	| "yawa_archive"
	| "humanity_observatory";

type PerformanceObservation = {
	run_id: string;
	video_id: string;
	title: string;
	strategy_key: string;
	angle: string;
	views: number;
	average_view_percentage: number | null;
	thumbnail_ctr: number | null;
	score: number;
};

type PerformanceSummary = {
	schemaVersion: "zero_token_performance_v1";
	domain: PerformanceDomain;
	status: "READY" | "INSUFFICIENT_DATA";
	sampleCount: number;
	scoreMethod: string;
	observations: PerformanceObservation[];
	topExemplars: PerformanceObservation[];
	bottomExemplars: PerformanceObservation[];
	generatedAt: string;
};

function fileIfExists(dir: string, candidates: string[]): string | undefined {
	return candidates
		.map((name) => path.join(dir, name))
		.find((file) => fs.existsSync(file));
}

function jsonRecord(file: string | undefined): Record<string, unknown> {
	if (!file) return {};
	try {
		const value: unknown = fs.readJsonSync(file);
		return value && typeof value === "object" && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

function scalar(value: unknown): string | null {
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

function descriptor(domain: PerformanceDomain, runDir: string) {
	const humanityGenerationDir = (() => {
		if (domain !== "humanity_observatory") return null;
		const song = jsonRecord(fileIfExists(runDir, ["song.json"]));
		const songId = scalar(song.id);
		return songId
			? path.resolve(ROOT, loadMusicConfig(ROOT).output_dir, songId)
			: null;
	})();
	const source =
		domain === "byosan_money"
			? jsonRecord(fileIfExists(runDir, ["source/feature_spec.json"]))
			: domain === "yawa_archive"
				? jsonRecord(fileIfExists(runDir, ["script.json"]))
				: jsonRecord(
						humanityGenerationDir
							? path.join(humanityGenerationDir, "creative_authoring.json")
							: fileIfExists(runDir, ["request.json", "song/request.json"]),
					);
	const title =
		scalar(source.title) ?? scalar(source.name) ?? path.basename(runDir);
	const productKey =
		domain === "byosan_money"
			? (scalar(
					(source.production as Record<string, unknown> | undefined)?.format,
				) ?? "format:unknown")
			: domain === "yawa_archive"
				? (() => {
						const voices = Array.isArray(source.voices) ? source.voices : [];
						const cast = voices
							.map((voice) => {
								if (!voice || typeof voice !== "object") return null;
								const row = voice as Record<string, unknown>;
								return scalar(row.character_id) ?? scalar(row.id);
							})
							.filter((value): value is string => Boolean(value))
							.sort();
						return `cast:${cast.join("+") || "unknown"}`;
					})()
				: `use_case:${scalar(source.use_case) ?? scalar(source.genre) ?? "unknown"}`;
	const angle =
		scalar(source.angle) ??
		scalar(source.concept) ??
		scalar(source.story) ??
		title;
	return { title, strategy_key: productKey, angle };
}

function normalizedCtr(value: number | null): number | null {
	if (value === null) return null;
	return value > 1 ? value / 100 : value;
}

function score(retention: number | null, ctr: number | null): number {
	const values = [
		retention === null ? null : Math.max(0, Math.min(1, retention / 100)),
		normalizedCtr(ctr),
	].filter(
		(value): value is number => value !== null && Number.isFinite(value),
	);
	return values.length === 0
		? 0
		: Number(
				(values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(
					6,
				),
			);
}

function buildSummary(
	db: Database,
	domain: PerformanceDomain,
	now: Date,
): PerformanceSummary {
	const bucket = domain;
	const rows = db
		.query(
			`SELECT a.episode_id, a.video_id, a.views, a.average_view_percentage
			 FROM youtube_analytics a
			 WHERE a.age_window = 'first_7d' AND a.episode_id LIKE ?
			 ORDER BY a.recorded_at DESC`,
		)
		.all(`${bucket}/%`) as Array<{
		episode_id: string;
		video_id: string;
		views: number;
		average_view_percentage: number | null;
	}>;
	const observations = rows.flatMap((row) => {
		const parts = row.episode_id.split("/");
		const runDir = path.join(ROOT, "runs", ...parts);
		const receipt = jsonRecord(fileIfExists(runDir, ["publish/receipt.json"]));
		const youtube =
			(receipt.youtube as Record<string, unknown> | undefined) ?? {};
		if (scalar(youtube.video_id) !== row.video_id) return [];
		const publishedAt = scalar(youtube.published_at);
		const reach = publishedAt
			? (db
					.query(
						`SELECT SUM(thumbnail_impressions * thumbnail_impressions_ctr) /
							NULLIF(SUM(thumbnail_impressions), 0) AS ctr
						 FROM youtube_analytics_reach_daily
						 WHERE video_id = ? AND report_date >= date(?)
						   AND report_date < date(?, '+7 days')`,
					)
					.get(row.video_id, publishedAt, publishedAt) as
					| { ctr: number | null }
					| undefined)
			: undefined;
		const thumbnailCtr = reach?.ctr ?? null;
		const details = descriptor(domain, runDir);
		return [
			{
				run_id: row.episode_id,
				video_id: row.video_id,
				...details,
				views: row.views,
				average_view_percentage: row.average_view_percentage,
				thumbnail_ctr: thumbnailCtr,
				score: score(row.average_view_percentage, thumbnailCtr),
			},
		];
	});
	const ranked = observations.sort(
		(a, b) => b.score - a.score || a.title.localeCompare(b.title),
	);
	return {
		schemaVersion: "zero_token_performance_v1",
		domain,
		status: ranked.length > 0 ? "READY" : "INSUFFICIENT_DATA",
		sampleCount: ranked.length,
		scoreMethod:
			"arithmetic mean of observed first-7d average view percentage/100 and thumbnail CTR ratio; missing dimensions omitted; no imputation",
		observations: ranked,
		topExemplars: ranked.slice(0, 3),
		bottomExemplars: ranked.slice(-3).reverse(),
		generatedAt: now.toISOString(),
	};
}

export function writePerformanceFeedbackSummaries(
	dbFile = path.join(ROOT, "db", "evolution.db"),
	now = new Date(),
): Partial<Record<PerformanceDomain, PerformanceSummary>> {
	const db = new Database(dbFile, { readonly: true });
	try {
		const summaries = Object.fromEntries(
			(["yawa_archive", "humanity_observatory"] as const).map((domain) => {
				const summary = buildSummary(db, domain, now);
				fs.outputJsonSync(
					path.join(ROOT, "data", "memory", domain, "performance_summary.json"),
					summary,
					{ spaces: 2 },
				);
				return [domain, summary];
			}),
		) as Partial<Record<PerformanceDomain, PerformanceSummary>>;
		return summaries;
	} finally {
		db.close();
	}
}

export function performanceFeedbackCue(domain: PerformanceDomain): string {
	const file = path.join(
		ROOT,
		"data",
		"memory",
		domain,
		"performance_summary.json",
	);
	const summary = jsonRecord(fs.existsSync(file) ? file : undefined);
	const render = (value: unknown): string => {
		if (!value || typeof value !== "object") return "";
		const item = value as Record<string, unknown>;
		const title = scalar(item.title);
		const key = scalar(item.strategy_key);
		const angle = scalar(item.angle);
		const scoreValue =
			typeof item.score === "number" ? item.score.toFixed(3) : "";
		return [title, key, angle, `score=${scoreValue}`]
			.filter(Boolean)
			.join(" | ")
			.slice(0, 180);
	};
	if (
		domain === "byosan_money" &&
		summary.schemaVersion === "byosan_performance_v1" &&
		Array.isArray(summary.groups)
	) {
		const groups = summary.groups as Array<Record<string, unknown>>;
		const line = (group: Record<string, unknown>) =>
			[
				`format=${String(group.format ?? "unknown")}`,
				`package=${String(group.packagingPattern ?? "unknown")}`,
				`retention=${String(group.averageViewPercentage ?? "unavailable")}`,
				`ctr=${String(group.thumbnailImpressionsCtr ?? "unavailable")}`,
				`samples=${String(group.sampleCount ?? 0)}`,
			].join(" | ");
		return [
			"[ZERO_TOKEN_PERFORMANCE_FEEDBACK] Byosan format groups use observed first-7d retention and observed thumbnail CTR; descriptive, not causal. Keep the image-only textless thumbnail contract.",
			`sample_count=${String(summary.sampleCount ?? 0)}`,
			`top_examples:\n${
				groups
					.slice(0, 3)
					.map((group) => `- ${line(group)}`)
					.join("\n") || "- none"
			}`,
			`bottom_examples:\n${
				groups
					.slice(-3)
					.reverse()
					.map((group) => `- ${line(group)}`)
					.join("\n") || "- none"
			}`,
		].join("\n");
	}
	if (
		summary.schemaVersion !== "zero_token_performance_v1" ||
		!Array.isArray(summary.topExemplars)
	)
		return "";
	const top = (summary.topExemplars as unknown[])
		.map(render)
		.filter(Boolean)
		.slice(0, 3);
	const bottom = Array.isArray(summary.bottomExemplars)
		? (summary.bottomExemplars as unknown[])
				.map(render)
				.filter(Boolean)
				.slice(0, 3)
		: [];
	if (top.length === 0 && bottom.length === 0) return "";
	const checksum = createHash("sha256")
		.update(JSON.stringify([top, bottom]))
		.digest("hex")
		.slice(0, 12);
	return [
		"[ZERO_TOKEN_PERFORMANCE_FEEDBACK] Deterministic examples only; sample size and observed scores are descriptive, not causal. Do not copy titles, subjects, claims, characters, or plots.",
		`sample_count=${String(summary.sampleCount ?? 0)} score_method=${String(summary.scoreMethod ?? "unknown")} checksum=${checksum}`,
		top.length
			? `top_examples:\n${top.map((item) => `- ${item}`).join("\n")}`
			: "top_examples: none",
		bottom.length
			? `bottom_examples:\n${bottom.map((item) => `- ${item}`).join("\n")}`
			: "bottom_examples: none",
	].join("\n");
}

export function feedbackDomainForCreativeName(
	name: string,
): PerformanceDomain | null {
	if (name.startsWith("byosan_")) return "byosan_money";
	if (name.startsWith("yawa_")) return "yawa_archive";
	if (name.startsWith("humanity_")) return "humanity_observatory";
	return null;
}
