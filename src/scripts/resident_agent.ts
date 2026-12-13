import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import path from "node:path";
import fs from "fs-extra";
import {
	BENCHMARK_VERSION,
	type BenchmarkProduct,
	evaluateByosanRun,
	evaluateHumanityRun,
	evaluateYawaCrossRun,
	evaluateYawaRun,
} from "../domain/benchmark/evaluators.js";
import { performanceFeedbackCue } from "../domain/performance_feedback.js";
import {
	answerHumanQuestion,
	appendResidentEvent,
	ensureLedgers,
	executeWorkCycle,
	type ResidentStep,
	renderOwnerActionLedgerMarkdown,
	resolveHumanQuestionObsolete,
	resolveResidentPaths,
	saveQuestionLedger,
} from "../domain/resident/ledgers.js";
import {
	type AnomalySignal,
	buildCompactAdvisoryPrompt,
	decideTokenMinimalActions,
	detectAnomaliesAndBias,
	type SupervisionEvaluation,
	type SupervisorAdvisory,
	SupervisorAdvisorySchema,
} from "../domain/resident/supervisor.js";
import {
	AGY_DEFAULT_MODEL,
	type AgyReceipt,
	invokeAgyStructured,
} from "../io/agy.js";
import { ROOT } from "../io/core.js";

const BUCKET_BY_PRODUCT: Record<BenchmarkProduct, string> = {
	byosan: "byosan_money",
	yawa: "yawa_archive",
	humanity: "humanity_observatory",
};

const RUN_DIR_FILTER: Record<BenchmarkProduct, RegExp> = {
	byosan: /^(\d{4}-\d{2}-\d{2})-/,
	yawa: /^yawa-(\d{4}-\d{2}-\d{2})/,
	humanity: /^music-(\d{4}-\d{2}-\d{2})/,
};

const DEFAULT_ADVISORY_QUOTA_COOLDOWN_MS = 60 * 60 * 1000;

export type AdvisoryState =
	| { status: "disabled" }
	| { status: "clean" }
	| { status: "skipped_unchanged" }
	| {
			status: "generated";
			at: string;
			model: string;
			total_tokens: number;
			anomaly_fingerprint: string;
	  }
	| {
			status: "quota_cooldown";
			at: string;
			cooldown_until: string;
			anomaly_fingerprint: string;
			reason: string;
			error_code: number | null;
			error_id: string | null;
			skipped_invocation: boolean;
	  }
	| {
			status: "error";
			at: string;
			anomaly_fingerprint: string;
			reason: string;
	  };

export type ParsedAgyQuotaError = {
	errorCode: number | null;
	errorId: string | null;
	reason: string;
	cooldownUntil: string;
	resetDurationMs: number;
};

export function parseResetDurationMs(text: string): number | null {
	const match = text.match(
		/resets?\s+in\s+(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/i,
	);
	if (!match) return null;
	const [, d, h, m, s] = match;
	if (!d && !h && !m && !s) return null;
	const totalMs =
		(Number(d ?? 0) * 86_400 +
			Number(h ?? 0) * 3_600 +
			Number(m ?? 0) * 60 +
			Number(s ?? 0)) *
		1000;
	return totalMs > 0 ? totalMs : null;
}

export function parseAgyQuotaError(
	error: unknown,
	nowMs = Date.now(),
): ParsedAgyQuotaError | null {
	const message = error instanceof Error ? error.message : String(error ?? "");
	let structuredStatus: string | null = null;
	let structuredErrorCode: number | null = null;
	let structuredErrorId: string | null = null;
	let structuredShortError: string | null = null;

	const agyJsonMatch = message.match(/AGY_ERROR:\s*(\{[^\n]*\})/);
	if (agyJsonMatch?.[1]) {
		try {
			const parsed = JSON.parse(agyJsonMatch[1]) as {
				status?: unknown;
				error_code?: unknown;
				error_id?: unknown;
				short_error?: unknown;
			};
			if (typeof parsed.status === "string") structuredStatus = parsed.status;
			if (typeof parsed.error_code === "number")
				structuredErrorCode = parsed.error_code;
			if (typeof parsed.error_id === "string")
				structuredErrorId = parsed.error_id;
			if (typeof parsed.short_error === "string")
				structuredShortError = parsed.short_error;
		} catch {
			// Fall back to plain-text detection below.
		}
	}

	const isQuota =
		structuredErrorCode === 429 ||
		structuredStatus === "RESOURCE_EXHAUSTED" ||
		/\b429\b|RESOURCE_EXHAUSTED|quota\s+(?:reached|exceeded)|rate[- ]?limit/i.test(
			message,
		);
	if (!isQuota) return null;

	const reasonSource = structuredShortError ?? message.trim();
	const resetDurationMs =
		parseResetDurationMs(reasonSource) ??
		parseResetDurationMs(message) ??
		DEFAULT_ADVISORY_QUOTA_COOLDOWN_MS;
	const cooldownUntil = new Date(nowMs + resetDurationMs).toISOString();

	return {
		errorCode: structuredErrorCode ?? (/\b429\b/.test(message) ? 429 : null),
		errorId: structuredErrorId,
		reason: reasonSource.slice(0, 400),
		cooldownUntil,
		resetDurationMs,
	};
}

export type AdvisoryResolution = {
	advisedFingerprint: string | null;
	llmTokensUsed: number;
	advisoryState: AdvisoryState;
	advisoryRecord?: {
		at: string;
		trigger_id: string;
		anomaly_fingerprint: string;
		model: string;
		total_tokens: number;
		anomalies: AnomalySignal[];
		advisory: SupervisorAdvisory;
	};
	quotaEventDetail?: string;
	fatalError?: string;
};

export function resolveAdvisoryUpdate(input: {
	enableAdvisory: boolean;
	decision: SupervisionEvaluation;
	triggerId: string;
	prevAdvisedFingerprint: string | null;
	prevAdvisoryState: AdvisoryState | null;
	performanceCues: string[];
	nowMs?: number;
	invokeAdvisory?: (prompt: string) => {
		value: SupervisorAdvisory;
		receipt: Pick<AgyReceipt, "model" | "usage">;
	};
}): AdvisoryResolution {
	const nowMs = input.nowMs ?? Date.now();
	const nowIso = new Date(nowMs).toISOString();

	if (!input.enableAdvisory) {
		return {
			advisedFingerprint: input.prevAdvisedFingerprint,
			llmTokensUsed: 0,
			advisoryState: { status: "disabled" },
		};
	}

	if (!input.decision.advisory_needed) {
		return {
			advisedFingerprint: input.prevAdvisedFingerprint,
			llmTokensUsed: 0,
			advisoryState:
				input.decision.anomalies.length === 0
					? { status: "clean" }
					: { status: "skipped_unchanged" },
		};
	}

	if (input.prevAdvisoryState?.status === "quota_cooldown") {
		const cooldownUntilMs = Date.parse(input.prevAdvisoryState.cooldown_until);
		if (Number.isFinite(cooldownUntilMs) && cooldownUntilMs > nowMs) {
			return {
				advisedFingerprint: input.prevAdvisedFingerprint,
				llmTokensUsed: 0,
				advisoryState: {
					status: "quota_cooldown",
					at: nowIso,
					cooldown_until: input.prevAdvisoryState.cooldown_until,
					anomaly_fingerprint: input.decision.anomaly_fingerprint,
					reason: input.prevAdvisoryState.reason,
					error_code: input.prevAdvisoryState.error_code,
					error_id: input.prevAdvisoryState.error_id,
					skipped_invocation: true,
				},
				quotaEventDetail: `AGY advisory skipped during active quota cooldown until ${input.prevAdvisoryState.cooldown_until}`,
			};
		}
	}

	const invoke =
		input.invokeAdvisory ??
		((prompt: string) =>
			invokeAgyStructured({
				name: "resident-supervisor-advisory",
				prompt,
				schema: SupervisorAdvisorySchema,
				model: AGY_DEFAULT_MODEL,
			}));

	try {
		const { value, receipt } = invoke(
			buildCompactAdvisoryPrompt(
				input.decision.anomalies,
				input.performanceCues,
			),
		);
		const llmTokensUsed = receipt.usage?.total_tokens ?? 0;
		return {
			advisedFingerprint: input.decision.anomaly_fingerprint,
			llmTokensUsed,
			advisoryState: {
				status: "generated",
				at: nowIso,
				model: receipt.model,
				total_tokens: llmTokensUsed,
				anomaly_fingerprint: input.decision.anomaly_fingerprint,
			},
			advisoryRecord: {
				at: nowIso,
				trigger_id: input.triggerId,
				anomaly_fingerprint: input.decision.anomaly_fingerprint,
				model: receipt.model,
				total_tokens: llmTokensUsed,
				anomalies: input.decision.anomalies,
				advisory: value,
			},
		};
	} catch (error) {
		const quota = parseAgyQuotaError(error, nowMs);
		if (quota) {
			return {
				advisedFingerprint: input.prevAdvisedFingerprint,
				llmTokensUsed: 0,
				advisoryState: {
					status: "quota_cooldown",
					at: nowIso,
					cooldown_until: quota.cooldownUntil,
					anomaly_fingerprint: input.decision.anomaly_fingerprint,
					reason: quota.reason,
					error_code: quota.errorCode,
					error_id: quota.errorId,
					skipped_invocation: false,
				},
				quotaEventDetail: `AGY advisory rate-limited (HTTP ${quota.errorCode ?? "quota"}); cooldown until ${quota.cooldownUntil}: ${quota.reason}`,
			};
		}
		const message = error instanceof Error ? error.message : String(error);
		return {
			advisedFingerprint: input.prevAdvisedFingerprint,
			llmTokensUsed: 0,
			advisoryState: {
				status: "error",
				at: nowIso,
				anomaly_fingerprint: input.decision.anomaly_fingerprint,
				reason: message.slice(0, 400),
			},
			fatalError: message,
		};
	}
}

function currentTokyoHourSlot(): string {
	const fmt = new Intl.DateTimeFormat("sv-SE", {
		timeZone: "Asia/Tokyo",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		hour12: false,
	});
	const parts = Object.fromEntries(
		fmt.formatToParts(new Date()).map((p) => [p.type, p.value]),
	);
	return `hourly:${parts.year}-${parts.month}-${parts.day}T${parts.hour}:00+09:00`;
}

function getGitHead(): string {
	const proc = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
		cwd: ROOT,
		encoding: "utf8",
	});
	return proc.status === 0 ? proc.stdout.trim() : "unknown";
}

const IN_PROGRESS_GRACE_MS = 45 * 60 * 1000;

export function describeAutoRecoveryFailure(
	status: number | null,
	stdout = "",
	stderr = "",
): string {
	const detail = `${stdout}\n${stderr}`
		.replace(/\bBearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [redacted]")
		.replace(
			/\b(access_token|refresh_token|client_secret|api[_-]?key|token)(\s*[=:]\s*)[^\s,;"']+/gi,
			"$1$2[redacted]",
		)
		.trim()
		.slice(-800);
	return `Auto-recovery byosan:publish-daily failed (exit ${status ?? "unknown"})${detail ? `: ${detail}` : ""}`;
}

export function isRunInProgress(runDir: string, nowMs = Date.now()): boolean {
	if (fs.existsSync(path.join(runDir, ".prepare.lock"))) return true;
	const hasAudit = fs.existsSync(path.join(runDir, "audit", "result.json"));
	const hasFailure = fs.existsSync(path.join(runDir, "failure.json"));
	if (hasAudit || hasFailure) return false;
	try {
		const stat = fs.statSync(runDir);
		return nowMs - stat.mtimeMs < IN_PROGRESS_GRACE_MS;
	} catch {
		return false;
	}
}

export function extractRunDateKey(
	product: BenchmarkProduct,
	name: string,
): string | null {
	const match = RUN_DIR_FILTER[product].exec(name);
	return match?.[1] ?? null;
}

export function listRecentRuns(
	product: BenchmarkProduct,
	limit: number,
	options?: { repoRoot?: string; nowMs?: number },
): string[] {
	const dir = path.join(
		options?.repoRoot ?? ROOT,
		"runs",
		BUCKET_BY_PRODUCT[product],
	);
	if (!fs.existsSync(dir)) return [];
	return fs
		.readdirSync(dir, { withFileTypes: true })
		.flatMap((entry) => {
			if (!entry.isDirectory()) return [];
			const dateKey = extractRunDateKey(product, entry.name);
			if (!dateKey) return [];
			const runDir = path.join(dir, entry.name);
			let mtimeMs = 0;
			try {
				mtimeMs = fs.statSync(runDir).mtimeMs;
			} catch {
				mtimeMs = 0;
			}
			return [{ name: entry.name, dateKey, mtimeMs, runDir }];
		})
		.sort((a, b) => {
			if (a.dateKey !== b.dateKey) {
				return a.dateKey < b.dateKey ? 1 : -1;
			}
			if (a.mtimeMs !== b.mtimeMs) {
				return b.mtimeMs - a.mtimeMs;
			}
			if (a.name !== b.name) {
				return a.name < b.name ? 1 : -1;
			}
			return 0;
		})
		.map((entry) => entry.runDir)
		.filter((runDir) => !isRunInProgress(runDir, options?.nowMs))
		.slice(0, limit);
}

function queryEvolutionAnalyticsRowCount(): number {
	const dbPath = path.join(ROOT, "db", "evolution.db");
	if (!fs.existsSync(dbPath)) return 0;
	let db: Database | null = null;
	try {
		db = new Database(dbPath, { readonly: true });
		const row = db
			.query("SELECT count(*) AS cnt FROM youtube_analytics")
			.get() as { cnt?: number } | null;
		return Number(row?.cnt ?? 0);
	} catch {
		return 0;
	} finally {
		db?.close();
	}
}

function currentTokyoDate(): string {
	const fmt = new Intl.DateTimeFormat("sv-SE", {
		timeZone: "Asia/Tokyo",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	});
	return fmt.format(new Date());
}

function hasVerifiedRunToday(
	product: BenchmarkProduct,
	today: string,
): boolean {
	const bucketDir = path.join(ROOT, "runs", BUCKET_BY_PRODUCT[product]);
	if (!fs.existsSync(bucketDir)) return false;
	const prefix =
		product === "byosan"
			? `${today}-`
			: product === "yawa"
				? `yawa-${today}`
				: `music-${today}`;
	for (const entry of fs.readdirSync(bucketDir, { withFileTypes: true })) {
		if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
		const pubStatePath = path.join(
			bucketDir,
			entry.name,
			"publish",
			"state.json",
		);
		if (!fs.existsSync(pubStatePath)) continue;
		try {
			const state = fs.readJsonSync(pubStatePath) as { phase?: string };
			if (state.phase === "VERIFIED") return true;
		} catch {
			// ignore unreadable state
		}
	}
	return false;
}

function runTick(options?: {
	triggerOverride?: string;
	enableAdvisory?: boolean;
}) {
	const paths = resolveResidentPaths(ROOT);
	const triggerId = options?.triggerOverride ?? currentTokyoHourSlot();
	const enableAdvisory =
		options?.enableAdvisory ?? process.env.RESIDENT_ENABLE_ADVISORY === "1";
	const gitHead = getGitHead();
	const snapshotPath = path.join(paths.stateDir, "latest_health_snapshot.json");
	const advisoriesPath = path.join(paths.stateDir, "advisories.jsonl");
	const duckdbPath = path.join(
		ROOT,
		"data",
		"analytics",
		"yt3_analytics.duckdb",
	);

	const prevSnapshot = fs.existsSync(snapshotPath)
		? (fs.readJsonSync(snapshotPath) as {
				state_fingerprint?: string;
				anomaly_fingerprint?: string;
				advised_anomaly_fingerprint?: string;
				advisory_state?: AdvisoryState;
				analytics_rows?: number;
			})
		: null;

	const byosanRuns = listRecentRuns("byosan", 5).map(evaluateByosanRun);
	const yawaRuns = listRecentRuns("yawa", 5).map((d) =>
		evaluateYawaRun(d, { repoRoot: ROOT }),
	);
	const humanityRuns = listRecentRuns("humanity", 5).map((d) =>
		evaluateHumanityRun(d, { repoRoot: ROOT }),
	);
	const yawaCross = evaluateYawaCrossRun(yawaRuns);
	const analyticsRows = queryEvolutionAnalyticsRowCount();

	const detected = detectAnomaliesAndBias({
		byosanRuns,
		yawaRuns,
		humanityRuns,
		yawaCrossChecks: yawaCross,
		analyticsRows,
	});
	const decision = decideTokenMinimalActions({
		previousStateFingerprint: prevSnapshot?.state_fingerprint ?? null,
		previousAnomalyFingerprint:
			prevSnapshot?.advised_anomaly_fingerprint ?? null,
		previousAnalyticsRows: prevSnapshot?.analytics_rows ?? null,
		currentStateFingerprint: detected.state_fingerprint,
		currentAnomalyFingerprint: detected.anomaly_fingerprint,
		currentAnalyticsRows: analyticsRows,
		anomalies: detected.anomalies,
		duckdbExists: fs.existsSync(duckdbPath),
	});

	const steps: ResidentStep[] = [
		{
			id: "run_channel_l1_benchmarks",
			run: ({ work }) => {
				const resolution = resolveAdvisoryUpdate({
					enableAdvisory,
					decision,
					triggerId,
					prevAdvisedFingerprint:
						prevSnapshot?.advised_anomaly_fingerprint ?? null,
					prevAdvisoryState: prevSnapshot?.advisory_state ?? null,
					performanceCues: (
						["byosan_money", "yawa_archive", "humanity_observatory"] as const
					)
						.map(performanceFeedbackCue)
						.filter(Boolean),
				});

				if (resolution.advisoryRecord) {
					fs.ensureDirSync(path.dirname(advisoriesPath));
					fs.appendFileSync(
						advisoriesPath,
						`${JSON.stringify(resolution.advisoryRecord)}\n`,
						"utf8",
					);
				}

				if (resolution.quotaEventDetail) {
					appendResidentEvent(paths, {
						event: "advisory_quota_cooldown",
						work_id: work.work_id,
						trigger_id: triggerId,
						attempt_id: work.attempt_id,
						status: "degraded",
						detail: resolution.quotaEventDetail,
					});
				}

				const snapshot = {
					captured_at: new Date().toISOString(),
					trigger_id: triggerId,
					git_head: gitHead,
					benchmark_version: BENCHMARK_VERSION,
					state_fingerprint: decision.state_fingerprint,
					anomaly_fingerprint: decision.anomaly_fingerprint,
					advised_anomaly_fingerprint: resolution.advisedFingerprint,
					advisory_state: resolution.advisoryState,
					analytics_rows: analyticsRows,
					llm_tokens_used: resolution.llmTokensUsed,
					anomalies_detected: decision.anomalies.length,
					anomalies: decision.anomalies,
					channels: {
						byosan: {
							evaluated: byosanRuns.length,
							pass: byosanRuns.filter((r) => r.status === "PASS").length,
							fail: byosanRuns.filter((r) => r.status === "FAIL").length,
							latest_run: byosanRuns[0]?.run_id ?? null,
							latest_status: byosanRuns[0]?.status ?? null,
						},
						yawa: {
							evaluated: yawaRuns.length,
							pass: yawaRuns.filter((r) => r.status === "PASS").length,
							fail: yawaRuns.filter((r) => r.status === "FAIL").length,
							latest_run: yawaRuns[0]?.run_id ?? null,
							latest_status: yawaRuns[0]?.status ?? null,
							cross_run_warnings: yawaCross.filter((c) => c.status === "WARN")
								.length,
						},
						humanity: {
							evaluated: humanityRuns.length,
							pass: humanityRuns.filter((r) => r.status === "PASS").length,
							fail: humanityRuns.filter((r) => r.status === "FAIL").length,
							latest_run: humanityRuns[0]?.run_id ?? null,
							latest_status: humanityRuns[0]?.status ?? null,
						},
					},
				};
				fs.ensureDirSync(path.dirname(snapshotPath));
				fs.writeJsonSync(snapshotPath, snapshot, { spaces: 2 });
				// Read back snapshot to verify persistence
				const readBack = fs.readJsonSync(snapshotPath) as {
					trigger_id?: string;
				};
				if (readBack.trigger_id !== triggerId) {
					return {
						status: "failed",
						error: "Health snapshot read-back mismatch",
					};
				}
				if (resolution.fatalError) {
					return {
						status: "failed",
						error: resolution.fatalError,
					};
				}
				if (resolution.advisoryState.status === "quota_cooldown") {
					return {
						status: "verified",
						ref: `${snapshotPath}#advisory_quota_cooldown(until=${resolution.advisoryState.cooldown_until})`,
						...(resolution.quotaEventDetail
							? { detail: resolution.quotaEventDetail }
							: {}),
					};
				}
				return { status: "verified", ref: snapshotPath };
			},
		},
		{
			id: "sync_dbt_analytics_marts",
			run: () => {
				if (!decision.dbt_needed) {
					return {
						status: "verified",
						ref: `${duckdbPath}#unchanged(rows=${analyticsRows})`,
					};
				}
				const proc = spawnSync("task", ["analytics:build"], {
					cwd: ROOT,
					encoding: "utf8",
					timeout: 120_000,
				});
				if (proc.status !== 0) {
					return {
						status: "failed",
						error: `task analytics:build exited ${proc.status}: ${(proc.stderr || proc.stdout).trim().slice(-400)}`,
					};
				}
				if (!fs.existsSync(duckdbPath)) {
					return {
						status: "failed",
						error: `dbt output DuckDB missing after build: ${duckdbPath}`,
					};
				}
				return { status: "verified", ref: duckdbPath };
			},
		},
		{
			id: "verify_youtube_analytics_api_live_data",
			run: ({ questionLedger }) => {
				const rows = analyticsRows;
				if (rows > 0) {
					resolveHumanQuestionObsolete(
						questionLedger,
						"gcp:659942893881",
						"enable_youtube_analytics_api",
						`youtube_analytics now has ${rows} measured row(s)`,
					);
					return {
						status: "verified",
						ref: `sqlite:db/evolution.db#youtube_analytics(rows=${rows})`,
					};
				}
				return {
					status: "needs_human",
					question: {
						target: "gcp:659942893881",
						decision_topic: "enable_youtube_analytics_api",
						question:
							"GCP プロジェクト 659942893881 で YouTube Analytics API を有効化していただけますか？",
						respondent: "owner",
						rationale:
							"task analytics:refresh が API 未有効化（youtubeanalytics.googleapis.com disabled）で失敗しており、dbt Layer 3 実績マートの実数値が 0 件のまま UNVERIFIED になっているため。",
						alternatives_checked: [
							"db/evolution.db のスキーマ差分補完と dbt ビルド（完了済み・54/54 PASS）",
							"フィクスチャ SQLite DB による突合検証（完了済み）",
							"OAuth トークン確認（エージェントには GCP API 有効化権限なし）",
						],
						blocked_step: "verify_youtube_analytics_api_live_data",
						resume_condition:
							"GCP コンソールで youtubeanalytics.googleapis.com を有効化後、task analytics:refresh が youtube_analytics に 1 件以上書き込むこと",
					},
				};
			},
		},
		{
			id: "verify_daily_publication_and_recovery",
			run: () => {
				const today = currentTokyoDate();
				const byosanVerified = hasVerifiedRunToday("byosan", today);
				const recoveryStatePath = path.join(
					paths.stateDir,
					"recovery_state.json",
				);
				const recoveryState = fs.existsSync(recoveryStatePath)
					? (fs.readJsonSync(recoveryStatePath) as Record<string, number>)
					: {};
				const byosanKey = `byosan:${today}`;
				const byosanAttempts = recoveryState[byosanKey] ?? 0;

				// Bounded auto-recovery: only on scheduled Byosan days (Mon/Wed/Fri) past 08:00 JST if 0 VERIFIED runs today
				const tokyoWeekday = new Intl.DateTimeFormat("en-US", {
					timeZone: "Asia/Tokyo",
					weekday: "short",
				}).format(new Date());
				const isByosanScheduledDay = ["Mon", "Wed", "Fri"].includes(
					tokyoWeekday,
				);
				const tokyoHour = Number(
					new Intl.DateTimeFormat("en-GB", {
						timeZone: "Asia/Tokyo",
						hour: "2-digit",
						hour12: false,
					}).format(new Date()),
				);
				if (
					isByosanScheduledDay &&
					!byosanVerified &&
					tokyoHour >= 8 &&
					byosanAttempts < 1
				) {
					recoveryState[byosanKey] = byosanAttempts + 1;
					fs.writeJsonSync(recoveryStatePath, recoveryState, { spaces: 2 });
					const proc = spawnSync("task", ["byosan:publish-daily"], {
						cwd: ROOT,
						encoding: "utf8",
						timeout: 45 * 60 * 1000,
					});
					if (proc.status !== 0) {
						return {
							status: "failed",
							error: describeAutoRecoveryFailure(
								proc.status,
								proc.stdout,
								proc.stderr,
							),
						};
					}
					return {
						status: "verified",
						ref: `recovered:byosan:${today}`,
					};
				}
				return {
					status: "verified",
					ref: `byosan_verified_today=${byosanVerified}`,
				};
			},
		},
	];

	const result = executeWorkCycle({
		paths,
		workId: "ops:yt3-resident-hourly",
		target: "yt3:all-channels",
		goal: "3チャンネルのL1ベンチマーク・dbt分析マート同期・稼働監視を自律継続し、オーナー権限が必要なブロッカーだけを質問台帳へ集約する",
		schedule: "hourly (:05 Asia/Tokyo)",
		timezone: "Asia/Tokyo",
		triggerId,
		inputVersion: gitHead,
		maxAttempts: 5,
		steps,
	});

	console.log(JSON.stringify(result, null, 2));
	if (result.work?.status === "failed" || result.work?.status === "aborted") {
		process.exitCode = 1;
	}
}

function showStatus() {
	const paths = resolveResidentPaths(ROOT);
	const { workLedger, questionLedger } = ensureLedgers(paths);
	const snapshotPath = path.join(paths.stateDir, "latest_health_snapshot.json");
	const snapshot = fs.existsSync(snapshotPath)
		? fs.readJsonSync(snapshotPath)
		: null;
	console.log(
		JSON.stringify(
			{
				work_ledger_path: paths.workLedgerPath,
				question_ledger_path: paths.questionLedgerPath,
				event_log_path: paths.eventLogPath,
				work_items: workLedger.items,
				open_questions: questionLedger.questions.filter(
					(q) => q.status === "open",
				),
				answered_questions: questionLedger.questions.filter(
					(q) => q.status === "answered",
				),
				latest_snapshot: snapshot,
			},
			null,
			2,
		),
	);
}

function showQuestions() {
	const paths = resolveResidentPaths(ROOT);
	const { questionLedger } = ensureLedgers(paths);
	if (questionLedger.questions.length === 0) {
		console.log("No questions recorded in question ledger.");
		return;
	}
	for (const q of questionLedger.questions) {
		console.log(
			`- [${q.status}] ${q.question_id} (${q.target} / ${q.decision_topic})\n  Q: ${q.question}\n  Blocked step: ${q.blocked_step}\n  Resume when: ${q.resume_condition}`,
		);
	}
}

function recordAnswer(
	questionId: string,
	answerRef: string,
	answerSummary: string,
) {
	const paths = resolveResidentPaths(ROOT);
	const { questionLedger } = ensureLedgers(paths);
	const updated = answerHumanQuestion(
		questionLedger,
		questionId,
		answerRef,
		answerSummary,
	);
	saveQuestionLedger(paths, questionLedger);
	console.log(JSON.stringify(updated, null, 2));
}

function main() {
	const [cmd, ...rest] = process.argv.slice(2);
	if (cmd === "tick") {
		const triggerArg = rest
			.find((a) => a.startsWith("--trigger="))
			?.slice("--trigger=".length);
		const enableAdvisory = rest.includes("--advisory")
			? true
			: rest.includes("--no-advisory")
				? false
				: undefined;
		runTick({ triggerOverride: triggerArg, enableAdvisory });
		return;
	}
	if (cmd === "advisories") {
		const paths = resolveResidentPaths(ROOT);
		const advisoriesPath = path.join(paths.stateDir, "advisories.jsonl");
		if (!fs.existsSync(advisoriesPath)) {
			console.log("No supervisor advisories recorded yet.");
			return;
		}
		const lines = fs
			.readFileSync(advisoriesPath, "utf8")
			.trim()
			.split(/\r?\n/)
			.filter(Boolean)
			.slice(-5);
		for (const line of lines) console.log(line);
		return;
	}
	if (cmd === "status") {
		showStatus();
		return;
	}
	if (cmd === "questions") {
		showQuestions();
		return;
	}
	if (cmd === "ledger") {
		const paths = resolveResidentPaths(ROOT);
		const { questionLedger } = ensureLedgers(paths);
		console.log(renderOwnerActionLedgerMarkdown(questionLedger));
		console.log(
			"\nCanonical Vault Ledger: docs/standard/owner-action-ledger.md",
		);
		return;
	}
	if (cmd === "answer") {
		const [questionId, answerRef, ...summaryParts] = rest;
		if (!questionId || !answerRef || summaryParts.length === 0) {
			console.error(
				"usage: resident_agent.ts answer <question_id> <answer_ref> <answer_summary>",
			);
			process.exit(2);
		}
		recordAnswer(questionId, answerRef, summaryParts.join(" "));
		return;
	}
	console.error(
		"usage: resident_agent.ts <tick [--trigger=...] | status | questions | ledger | answer <id> <ref> <summary>>",
	);
	process.exit(2);
}

if (import.meta.main) {
	main();
}
