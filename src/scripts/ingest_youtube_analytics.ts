import { Database } from "bun:sqlite";
import path from "node:path";
import fs from "fs-extra";
import { google } from "googleapis";
import {
	buildCardMetricsQuery,
	type CardMetrics,
	parseCardMetricsRow,
} from "../domain/youtube_analytics_cards.js";
import {
	buildAudienceRetentionQuery,
	deriveAudienceWatchRatioAtThirtySeconds,
	deriveAudienceWatchRatioAtThreeSeconds,
	type First3sAudienceWatchRatio,
	type First30sAudienceWatchRatio,
	parseAudienceRetentionRows,
	parseYouTubeDurationSeconds,
} from "../domain/youtube_analytics_retention.js";
import {
	buildTrafficSourceQuery,
	parseTrafficSourceRows,
	type TrafficSourceMetrics,
} from "../domain/youtube_analytics_traffic_sources.js";
import {
	createYouTubeOAuthClient,
	getAnalyticsProfileForBucket,
} from "../domain/youtube_profiles.js";

const DB_FILE = "db/evolution.db";
const METRICS = [
	"views",
	"engagedViews",
	"estimatedMinutesWatched",
	"averageViewDuration",
	"averageViewPercentage",
	"likes",
	"comments",
	"shares",
	"subscribersGained",
	"subscribersLost",
] as const;

type AnalyticsWindow = "published_day" | "first_7d";

type PublishedVideo = {
	runId: string;
	runDir: string;
	channelId: string;
	videoId: string;
	publishedAt: string;
	bucket: string;
	privacyStatus: string;
};

export interface AnalyticsRecord extends Partial<CardMetrics> {
	/** Run directory containing the receipt; this is YT3's canonical episode identity. */
	episode_id: string;
	video_id: string;
	channel_id: string;
	age_window: AnalyticsWindow;
	views: number;
	engaged_views: number;
	watch_time_minutes: number;
	average_view_duration_seconds: number;
	average_view_percentage: number;
	likes: number;
	comments: number;
	shares: number;
	subscribers_gained: number;
	subscribers_lost: number;
	first_3s_audience_watch_ratio?: number | null;
	first_3s_audience_watch_ratio_evidence?: First3sAudienceWatchRatio | null;
	first_30s_audience_watch_ratio?: number | null;
	first_30s_audience_watch_ratio_evidence?: First30sAudienceWatchRatio | null;
}

export interface TrafficSourceSnapshot {
	episode_id: string;
	video_id: string;
	channel_id: string;
	age_window: AnalyticsWindow;
	rows: TrafficSourceMetrics[];
}

interface AnalyticsFetchResult extends AnalyticsRecord {
	trafficSourceSnapshot: TrafficSourceSnapshot;
}

function isoDate(date: Date): string {
	return date.toISOString().slice(0, 10);
}

function addUtcDays(date: Date, days: number): Date {
	const copy = new Date(date.getTime());
	copy.setUTCDate(copy.getUTCDate() + days);
	return copy;
}

export function eligibleWindows(
	publishedAt: string,
	now = new Date(),
): Array<{ name: AnalyticsWindow; startDate: string; endDate: string }> {
	const published = new Date(publishedAt);
	if (!Number.isFinite(published.getTime())) return [];
	const ageHours = (now.getTime() - published.getTime()) / 3_600_000;
	const startDate = isoDate(published);
	const windows: Array<{
		name: AnalyticsWindow;
		startDate: string;
		endDate: string;
	}> = [];
	if (ageHours >= 48) {
		windows.push({ name: "published_day", startDate, endDate: startDate });
	}
	if (ageHours >= 8 * 24) {
		windows.push({
			name: "first_7d",
			startDate,
			endDate: isoDate(addUtcDays(published, 6)),
		});
	}
	return windows;
}

const NO_DATA_SETTLE_DAYS = 7;

export function hasFinalizedNoDataEvidence(
	runDir: string,
	window: { name: AnalyticsWindow; endDate: string },
	settleDays = NO_DATA_SETTLE_DAYS,
): boolean {
	const rawPath = path.join(runDir, "analytics", `${window.name}.json`);
	if (!fs.existsSync(rawPath)) return false;
	try {
		const raw = fs.readJsonSync(rawPath) as {
			retrieved_at?: unknown;
			query?: { endDate?: unknown };
			response?: { rows?: unknown };
		};
		if (raw.query?.endDate !== window.endDate) return false;
		if (!Array.isArray(raw.response?.rows) || raw.response.rows.length > 0)
			return false;
		if (typeof raw.retrieved_at !== "string") return false;
		const retrievedMs = Date.parse(raw.retrieved_at);
		const windowEndMs = Date.parse(`${window.endDate}T23:59:59.999Z`);
		if (!Number.isFinite(retrievedMs) || !Number.isFinite(windowEndMs))
			return false;
		return retrievedMs - windowEndMs >= settleDays * 86_400_000;
	} catch {
		return false;
	}
}

export function discoverVideos(baseDir = process.cwd()): PublishedVideo[] {
	const videos: PublishedVideo[] = [];
	const runsDir = path.join(baseDir, "runs");
	if (!fs.existsSync(runsDir)) return videos;
	for (const bucket of fs.readdirSync(runsDir)) {
		const bucketDir = path.join(runsDir, bucket);
		if (!fs.statSync(bucketDir).isDirectory()) continue;
		for (const runName of fs.readdirSync(bucketDir)) {
			const runDir = path.join(bucketDir, runName);
			if (!fs.statSync(runDir).isDirectory()) continue;
			const receiptPath = path.join(runDir, "publish", "receipt.json");
			if (!fs.existsSync(receiptPath)) continue;
			try {
				const receipt = fs.readJsonSync(receiptPath) as {
					youtube?: {
						video_id?: string;
						channel_id?: string;
						published_at?: string;
						privacy_status?: string;
					};
				};
				const youtube = receipt.youtube;
				if (!youtube?.video_id || !youtube.channel_id || !youtube.published_at)
					continue;
				const schedulePath = path.join(
					runDir,
					"publish",
					"schedule_attestation.json",
				);
				const schedule = fs.existsSync(schedulePath)
					? (fs.readJsonSync(schedulePath) as { publish_at?: string })
					: {};
				videos.push({
					runId: `${bucket}/${runName}`,
					runDir,
					channelId: youtube.channel_id,
					videoId: youtube.video_id,
					publishedAt: schedule.publish_at || youtube.published_at,
					bucket,
					privacyStatus: youtube.privacy_status || "unknown",
				});
			} catch (error) {
				console.warn(
					`Skipping unreadable receipt ${receiptPath}: ${(error as Error).message}`,
				);
			}
		}
	}
	return videos;
}

export function chunkArray<T>(items: T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let i = 0; i < items.length; i += size) {
		chunks.push(items.slice(i, i + size));
	}
	return chunks;
}

export function isYouTubeQuotaExceededError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error ?? "");
	return /quotaExceeded|exceeded your .*quota|dailyLimitExceeded/i.test(
		message,
	);
}

async function verifyChannelOnce(
	auth: InstanceType<typeof google.auth.OAuth2>,
	expectedChannelId: string,
): Promise<void> {
	const youtube = google.youtube({ version: "v3", auth });
	const channels = await youtube.channels.list({
		mine: true,
		part: ["id"],
		maxResults: 1,
	});
	const actualChannelId = channels.data.items?.[0]?.id;
	if (actualChannelId !== expectedChannelId) {
		throw new Error(
			`Analytics authorization channel mismatch: expected ${expectedChannelId}, got ${actualChannelId || "missing"}`,
		);
	}
}

async function fetchVideoMetadataBatch(
	auth: InstanceType<typeof google.auth.OAuth2>,
	videoIds: string[],
): Promise<Map<string, { exists: boolean; durationSeconds: number | null }>> {
	const youtube = google.youtube({ version: "v3", auth });
	const out = new Map<
		string,
		{ exists: boolean; durationSeconds: number | null }
	>();
	for (const id of videoIds) {
		out.set(id, { exists: false, durationSeconds: null });
	}
	for (const batch of chunkArray(videoIds, 50)) {
		const res = await youtube.videos.list({
			part: ["id", "status", "contentDetails"],
			id: batch,
		});
		for (const item of res.data.items ?? []) {
			if (!item.id) continue;
			out.set(item.id, {
				exists: true,
				durationSeconds: parseYouTubeDurationSeconds(
					item.contentDetails?.duration,
				),
			});
		}
	}
	return out;
}

async function fetchAnalytics(
	auth: InstanceType<typeof google.auth.OAuth2>,
	channelId: string,
	videoId: string,
	runId: string,
	window: { name: AnalyticsWindow; startDate: string; endDate: string },
	runDir: string,
	durationSeconds: number | null,
): Promise<AnalyticsFetchResult | null> {
	const youtubeAnalytics = google.youtubeAnalytics({ version: "v2", auth });
	const query = {
		ids: `channel==${channelId}`,
		startDate: window.startDate,
		endDate: window.endDate,
		metrics: METRICS.join(","),
		dimensions: "video",
		filters: `video==${videoId}`,
	};
	const response = await youtubeAnalytics.reports.query(query);
	const row = response.data.rows?.[0];
	if (!row) {
		// The API omits rows when a query has no data. Preserve the raw primary
		// response without firing 3 extra secondary queries or inventing zeroes.
		const analyticsDir = path.join(runDir, "analytics");
		fs.ensureDirSync(analyticsDir);
		fs.writeJsonSync(
			path.join(analyticsDir, `${window.name}.json`),
			{
				source: "YouTube Analytics API reports.query",
				retrieved_at: new Date().toISOString(),
				episode_id: runId,
				query,
				response: response.data,
			},
			{ spaces: 2 },
		);
		return null;
	}
	const cardMetricsQuery = buildCardMetricsQuery({
		channelId,
		videoId,
		startDate: window.startDate,
		endDate: window.endDate,
	});
	const cardMetricsResponse =
		await youtubeAnalytics.reports.query(cardMetricsQuery);
	const cardMetrics = parseCardMetricsRow(
		cardMetricsResponse.data.columnHeaders,
		cardMetricsResponse.data.rows,
	);
	const retentionQuery = buildAudienceRetentionQuery({
		channelId,
		videoId,
		startDate: window.startDate,
		endDate: window.endDate,
	});
	const retentionResponse =
		await youtubeAnalytics.reports.query(retentionQuery);
	const retentionSamples = parseAudienceRetentionRows(
		retentionResponse.data.columnHeaders ?? [],
		retentionResponse.data.rows ?? [],
	);
	const first3sAudienceWatchRatio = deriveAudienceWatchRatioAtThreeSeconds(
		durationSeconds,
		retentionSamples,
	);
	const first30sAudienceWatchRatio = deriveAudienceWatchRatioAtThirtySeconds(
		durationSeconds,
		retentionSamples,
	);
	const trafficSourceQuery = buildTrafficSourceQuery({
		channelId,
		videoId,
		startDate: window.startDate,
		endDate: window.endDate,
	});
	const trafficSourceResponse =
		await youtubeAnalytics.reports.query(trafficSourceQuery);
	const trafficSourceRows = parseTrafficSourceRows(
		trafficSourceResponse.data.columnHeaders,
		trafficSourceResponse.data.rows,
	);
	const trafficSourceSnapshot: TrafficSourceSnapshot = {
		episode_id: runId,
		video_id: videoId,
		channel_id: channelId,
		age_window: window.name,
		rows: trafficSourceRows,
	};
	const raw = {
		source: "YouTube Analytics API reports.query",
		retrieved_at: new Date().toISOString(),
		episode_id: runId,
		query,
		response: response.data,
		card_metrics: {
			source: "YouTube Analytics API reports.query",
			query: cardMetricsQuery,
			response: cardMetricsResponse.data,
		},
		retention_curve: {
			source: "YouTube Analytics API reports.query",
			query: retentionQuery,
			response: retentionResponse.data,
			video_duration_source:
				"YouTube Data API videos.list contentDetails.duration",
			derived_first_3s_audience_watch_ratio: first3sAudienceWatchRatio,
			derived_first_30s_audience_watch_ratio: first30sAudienceWatchRatio,
		},
		traffic_sources: {
			source: "YouTube Analytics API reports.query",
			query: trafficSourceQuery,
			response: trafficSourceResponse.data,
		},
	};
	const analyticsDir = path.join(runDir, "analytics");
	fs.ensureDirSync(analyticsDir);
	fs.writeJsonSync(path.join(analyticsDir, `${window.name}.json`), raw, {
		spaces: 2,
	});

	return {
		episode_id: runId,
		video_id: videoId,
		channel_id: channelId,
		age_window: window.name,
		views: Number(row[1] || 0),
		engaged_views: Number(row[2] || 0),
		watch_time_minutes: Number(row[3] || 0),
		average_view_duration_seconds: Number(row[4] || 0),
		average_view_percentage: Number(row[5] || 0),
		likes: Number(row[6] || 0),
		comments: Number(row[7] || 0),
		shares: Number(row[8] || 0),
		subscribers_gained: Number(row[9] || 0),
		subscribers_lost: Number(row[10] || 0),
		...cardMetrics,
		first_3s_audience_watch_ratio:
			first3sAudienceWatchRatio.status === "DERIVED"
				? first3sAudienceWatchRatio.value
				: null,
		first_3s_audience_watch_ratio_evidence: first3sAudienceWatchRatio,
		first_30s_audience_watch_ratio:
			first30sAudienceWatchRatio.status === "DERIVED"
				? first30sAudienceWatchRatio.value
				: null,
		first_30s_audience_watch_ratio_evidence: first30sAudienceWatchRatio,
		trafficSourceSnapshot,
	};
}

export function ensureTrafficSourceAnalyticsTable(db: Database) {
	db.exec(`
		CREATE TABLE IF NOT EXISTS youtube_analytics_traffic_sources (
			episode_id TEXT NOT NULL,
			video_id TEXT NOT NULL,
			channel_id TEXT NOT NULL,
			age_window TEXT NOT NULL,
			traffic_source_type TEXT NOT NULL,
			views INTEGER,
			engaged_views INTEGER,
			watch_time_minutes REAL,
			recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
			PRIMARY KEY (video_id, age_window, traffic_source_type)
		)
	`);
}

export function saveTrafficSourceSnapshot(
	db: Database,
	snapshot: TrafficSourceSnapshot,
) {
	ensureTrafficSourceAnalyticsTable(db);
	const save = db.transaction(() => {
		db.prepare(
			"DELETE FROM youtube_analytics_traffic_sources WHERE video_id = ? AND age_window = ?",
		).run(snapshot.video_id, snapshot.age_window);
		const insert = db.prepare(`
			INSERT INTO youtube_analytics_traffic_sources (
				episode_id, video_id, channel_id, age_window, traffic_source_type,
				views, engaged_views, watch_time_minutes
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		`);
		for (const row of snapshot.rows) {
			insert.run(
				snapshot.episode_id,
				snapshot.video_id,
				snapshot.channel_id,
				snapshot.age_window,
				row.traffic_source_type,
				row.views,
				row.engaged_views,
				row.watch_time_minutes,
			);
		}
	});
	save();
}

export function purgeTrafficSourceAnalytics(
	db: Database,
	videoId: string,
	ageWindow: string,
) {
	ensureTrafficSourceAnalyticsTable(db);
	db.prepare(
		"DELETE FROM youtube_analytics_traffic_sources WHERE video_id = ? AND age_window = ?",
	).run(videoId, ageWindow);
}

function ensureAnalyticsColumns(db: Database) {
	const columns = new Set(
		(
			db.query("PRAGMA table_info(youtube_analytics)").all() as Array<{
				name: string;
			}>
		).map((row) => row.name),
	);
	for (const [name, type] of [
		["episode_id", "TEXT"],
		["engaged_views", "INTEGER"],
		["subscribers_gained", "INTEGER"],
		["subscribers_lost", "INTEGER"],
		["first_3s_audience_watch_ratio", "REAL"],
		["first_3s_audience_watch_ratio_evidence_json", "TEXT"],
		["first_30s_audience_watch_ratio", "REAL"],
		["first_30s_audience_watch_ratio_evidence_json", "TEXT"],
		["card_impressions", "INTEGER"],
		["card_clicks", "INTEGER"],
		["card_click_rate", "REAL"],
		["card_teaser_impressions", "INTEGER"],
		["card_teaser_clicks", "INTEGER"],
		["card_teaser_click_rate", "REAL"],
	] as const) {
		if (!columns.has(name))
			db.exec(`ALTER TABLE youtube_analytics ADD COLUMN ${name} ${type}`);
	}
}

export function saveAnalyticsRecord(db: Database, record: AnalyticsRecord) {
	db.transaction(() => writeAnalyticsRecord(db, record))();
}

function writeAnalyticsRecord(db: Database, record: AnalyticsRecord) {
	ensureAnalyticsColumns(db);
	const insert = db.prepare(`
		INSERT INTO youtube_analytics (
			episode_id, video_id, channel_id, age_window, views, engaged_views,
			watch_time_minutes, average_view_duration_seconds, average_view_percentage,
			likes, comments, shares, subscribers_gained, subscribers_lost,
			first_3s_audience_watch_ratio, first_3s_audience_watch_ratio_evidence_json,
			first_30s_audience_watch_ratio, first_30s_audience_watch_ratio_evidence_json,
			card_impressions, card_clicks, card_click_rate,
			card_teaser_impressions, card_teaser_clicks, card_teaser_click_rate,
			recorded_at
		) VALUES (
			$episode_id, $video_id, $channel_id, $age_window, $views, $engaged_views,
			$watch_time_minutes, $average_view_duration_seconds, $average_view_percentage,
			$likes, $comments, $shares, $subscribers_gained, $subscribers_lost,
			$first_3s_audience_watch_ratio, $first_3s_audience_watch_ratio_evidence_json,
			$first_30s_audience_watch_ratio, $first_30s_audience_watch_ratio_evidence_json,
			$card_impressions, $card_clicks, $card_click_rate,
			$card_teaser_impressions, $card_teaser_clicks, $card_teaser_click_rate,
			datetime('now')
		) ON CONFLICT(video_id, age_window) DO UPDATE SET
			episode_id = excluded.episode_id,
			views = excluded.views,
			engaged_views = excluded.engaged_views,
			watch_time_minutes = excluded.watch_time_minutes,
			average_view_duration_seconds = excluded.average_view_duration_seconds,
			average_view_percentage = excluded.average_view_percentage,
			likes = excluded.likes,
			comments = excluded.comments,
			shares = excluded.shares,
			subscribers_gained = excluded.subscribers_gained,
			subscribers_lost = excluded.subscribers_lost,
			first_3s_audience_watch_ratio = excluded.first_3s_audience_watch_ratio,
			first_3s_audience_watch_ratio_evidence_json = excluded.first_3s_audience_watch_ratio_evidence_json,
			first_30s_audience_watch_ratio = excluded.first_30s_audience_watch_ratio,
			first_30s_audience_watch_ratio_evidence_json = excluded.first_30s_audience_watch_ratio_evidence_json,
			card_impressions = excluded.card_impressions,
			card_clicks = excluded.card_clicks,
			card_click_rate = excluded.card_click_rate,
			card_teaser_impressions = excluded.card_teaser_impressions,
			card_teaser_clicks = excluded.card_teaser_clicks,
			card_teaser_click_rate = excluded.card_teaser_click_rate,
			recorded_at = datetime('now')
	`);
	insert.run({
		$episode_id: record.episode_id,
		$video_id: record.video_id,
		$channel_id: record.channel_id,
		$age_window: record.age_window,
		$views: record.views,
		$engaged_views: record.engaged_views,
		$watch_time_minutes: record.watch_time_minutes,
		$average_view_duration_seconds: record.average_view_duration_seconds,
		$average_view_percentage: record.average_view_percentage,
		$likes: record.likes,
		$comments: record.comments,
		$shares: record.shares,
		$subscribers_gained: record.subscribers_gained,
		$subscribers_lost: record.subscribers_lost,
		$first_3s_audience_watch_ratio:
			record.first_3s_audience_watch_ratio ?? null,
		$first_3s_audience_watch_ratio_evidence_json:
			record.first_3s_audience_watch_ratio_evidence
				? JSON.stringify(record.first_3s_audience_watch_ratio_evidence)
				: null,
		$first_30s_audience_watch_ratio:
			record.first_30s_audience_watch_ratio ?? null,
		$first_30s_audience_watch_ratio_evidence_json:
			record.first_30s_audience_watch_ratio_evidence
				? JSON.stringify(record.first_30s_audience_watch_ratio_evidence)
				: null,
		$card_impressions: record.card_impressions ?? null,
		$card_clicks: record.card_clicks ?? null,
		$card_click_rate: record.card_click_rate ?? null,
		$card_teaser_impressions: record.card_teaser_impressions ?? null,
		$card_teaser_clicks: record.card_teaser_clicks ?? null,
		$card_teaser_click_rate: record.card_teaser_click_rate ?? null,
	});
}

async function main() {
	const force = process.argv.includes("--force");
	console.log(
		`=== YouTube Analytics ingestion (raw API metrics only, force=${force}) ===`,
	);
	const videos = discoverVideos();
	if (videos.length === 0) {
		console.log("No published videos found in runs directory.");
		return;
	}
	const db = new Database(DB_FILE);
	ensureAnalyticsColumns(db);
	const hasCachedWindow = db.prepare(
		"SELECT 1 FROM youtube_analytics WHERE video_id = ? AND age_window = ? LIMIT 1",
	);
	const authCache = new Map<
		string,
		Awaited<ReturnType<typeof createYouTubeOAuthClient>>
	>();
	let failures = 0;
	let quotaDeferred = 0;
	let fetchedWindows = 0;
	let noDataWindows = 0;
	let cachedWindowsSkipped = 0;
	try {
		type PendingItem = {
			video: PublishedVideo;
			pendingWindows: ReturnType<typeof eligibleWindows>;
			profile: NonNullable<ReturnType<typeof getAnalyticsProfileForBucket>>;
		};
		const byProfile = new Map<string, PendingItem[]>();

		for (const video of videos) {
			const windows = eligibleWindows(video.publishedAt);
			if (windows.length === 0) continue;
			if (video.bucket === "daily_pulse") continue;
			const pendingWindows = force
				? windows
				: windows.filter(
						(w) =>
							!hasCachedWindow.get(video.videoId, w.name) &&
							!hasFinalizedNoDataEvidence(video.runDir, w),
					);
			cachedWindowsSkipped += windows.length - pendingWindows.length;
			if (pendingWindows.length === 0) continue;
			const profile = getAnalyticsProfileForBucket(video.bucket);
			if (profile === null) {
				console.info(
					`[SKIP_UNCONFIGURED] ${video.runId}: ${video.bucket} has no authorized YouTube Analytics profile`,
				);
				continue;
			}
			const list = byProfile.get(profile.profileName) ?? [];
			list.push({ video, pendingWindows, profile });
			byProfile.set(profile.profileName, list);
		}

		for (const [profileName, items] of byProfile.entries()) {
			const firstProfile = items[0]?.profile;
			if (!firstProfile) continue;
			let authEntry = authCache.get(profileName);
			if (!authEntry) {
				authEntry = await createYouTubeOAuthClient(profileName);
				authCache.set(profileName, authEntry);
			}
			const { auth } = authEntry;

			let metadataById: Map<
				string,
				{ exists: boolean; durationSeconds: number | null }
			>;
			try {
				await verifyChannelOnce(auth, firstProfile.expectedChannelId);
				const uniqueIds = [...new Set(items.map((i) => i.video.videoId))];
				metadataById = await fetchVideoMetadataBatch(auth, uniqueIds);
			} catch (error) {
				if (isYouTubeQuotaExceededError(error)) {
					quotaDeferred += items.length;
					console.warn(
						`[QUOTA_DEFERRED] profile=${profileName} deferred_videos=${items.length} reason=${(error as Error).message}`,
					);
					continue;
				}
				failures += items.length;
				console.error(
					`[FAIL_CLOSED] profile=${profileName}: ${(error as Error).message}`,
				);
				continue;
			}

			for (let idx = 0; idx < items.length; idx++) {
				const item = items[idx];
				if (!item) continue;
				const { video, pendingWindows, profile } = item;
				try {
					if (video.channelId !== profile.expectedChannelId) {
						throw new Error(
							`Receipt channel mismatch for ${video.videoId}: expected ${profile.expectedChannelId}, got ${video.channelId}`,
						);
					}
					const videoMetadata = metadataById.get(video.videoId) ?? {
						exists: false,
						durationSeconds: null,
					};
					if (!videoMetadata.exists) {
						db.prepare("DELETE FROM youtube_analytics WHERE video_id = ?").run(
							video.videoId,
						);
						fs.removeSync(path.join(video.runDir, "analytics"));
						console.warn(
							`Deleted stale analytics because video no longer exists: ${video.videoId}`,
						);
						continue;
					}
					for (const window of pendingWindows) {
						const result = await fetchAnalytics(
							auth,
							profile.expectedChannelId,
							video.videoId,
							video.runId,
							window,
							video.runDir,
							videoMetadata.durationSeconds,
						);
						if (result === null) {
							noDataWindows += 1;
							console.info(
								`[NO_DATA] ${video.videoId} ${window.name}: YouTube Analytics returned no rows; raw response preserved for a later refresh`,
							);
							continue;
						}
						saveAnalyticsRecord(db, result);
						saveTrafficSourceSnapshot(db, result.trafficSourceSnapshot);
						fetchedWindows += 1;
						console.log(
							`[SUCCESS] ${video.videoId} ${window.name}: ${result.views} views, ${result.engaged_views} engaged views, ${result.trafficSourceSnapshot.rows.length} traffic sources`,
						);
					}
				} catch (error) {
					if (isYouTubeQuotaExceededError(error)) {
						const remaining = items.length - idx;
						quotaDeferred += remaining;
						console.warn(
							`[QUOTA_DEFERRED] profile=${profileName} stopped early with ${remaining} video(s) remaining`,
						);
						break;
					}
					failures += 1;
					console.error(
						`[FAIL_CLOSED] ${video.videoId} (bucket=${video.bucket}): ${(error as Error).message}`,
					);
				}
			}
		}
	} finally {
		db.close();
	}
	console.log(
		`=== YouTube Analytics summary: fetched=${fetchedWindows} no_data=${noDataWindows} cached_skipped=${cachedWindowsSkipped} quota_deferred=${quotaDeferred} failures=${failures} ===`,
	);
	if (failures > 0) {
		throw new Error(
			`YouTube Analytics ingestion failed for ${failures} video(s); successful videos were processed independently`,
		);
	}
}

if (import.meta.main) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	});
}
