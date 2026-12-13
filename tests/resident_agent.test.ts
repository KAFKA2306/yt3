import { afterAll, describe, expect, it } from "bun:test";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import {
	acquireResidentLock,
	answerHumanQuestion,
	ensureLedgers,
	executeWorkCycle,
	type ResidentStep,
	renderOwnerActionLedgerMarkdown,
	resolveResidentPaths,
	saveQuestionLedger,
} from "../src/domain/resident/ledgers.js";
import {
	buildCompactAdvisoryPrompt,
	decideTokenMinimalActions,
	detectAnomaliesAndBias,
} from "../src/domain/resident/supervisor.js";
import {
	type AdvisoryState,
	describeAutoRecoveryFailure,
	isRunInProgress,
	listRecentRuns,
	parseAgyQuotaError,
	parseResetDurationMs,
	resolveAdvisoryUpdate,
} from "../src/scripts/resident_agent.js";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yt3-resident-test-"));

afterAll(() => {
	fs.removeSync(tmpRoot);
});

function makePaths(name: string) {
	const root = path.join(tmpRoot, name);
	return resolveResidentPaths(root);
}

describe("Kafstyler resident agent ledgers, resumability, and idempotency", () => {
	it("retains the bounded child-task diagnostic when scheduled recovery fails", () => {
		const message = describeAutoRecoveryFailure(
			201,
			"Objective pre-publish QA blocked upload: byosan_hook_numbers",
			"",
		);
		expect(message).toContain("exit 201");
		expect(message).toContain("byosan_hook_numbers");
	});

	it("1. zero-question autonomous case opens both ledgers, registers 0 questions, and reaches verified", () => {
		const paths = makePaths("zero-question");
		const result = executeWorkCycle({
			paths,
			workId: "work:clean",
			target: "yt3:test",
			goal: "complete autonomously with zero human questions",
			schedule: "hourly",
			triggerId: "hourly:2026-11-20T10:00+09:00",
			inputVersion: "abc1234",
			steps: [
				{
					id: "step_a",
					run: () => ({ status: "verified", ref: "artifact://a" }),
				},
				{
					id: "step_b",
					run: () => ({ status: "verified", ref: "artifact://b" }),
				},
			],
		});

		expect(result.skipped_due_to_lock).toBe(false);
		expect(result.work?.status).toBe("verified");
		expect(result.work?.completed_steps).toEqual(["step_a", "step_b"]);
		expect(result.work?.next_step).toBeNull();
		expect(result.open_questions.length).toBe(0);

		const { workLedger, questionLedger } = ensureLedgers(paths);
		expect(workLedger.items.length).toBe(1);
		expect(questionLedger.questions.length).toBe(0);
	});

	it("2. replay after crash right after external write reads back external truth and performs 0 duplicate writes", () => {
		const paths = makePaths("replay-idempotent");
		let externalWrites = 0;
		let externalRef: string | null = null;

		const makeSteps = (crashAfterWrite: boolean): ResidentStep[] => [
			{
				id: "external_publish",
				externalWriteKey: "ext:2026-11-20:item1",
				verifyExternal: () => externalRef,
				run: () => {
					externalWrites += 1;
					externalRef = "remote://receipt/1";
					if (crashAfterWrite) {
						throw new Error("Simulated disconnect right after external write");
					}
					return { status: "verified", ref: externalRef };
				},
			},
		];

		// First attempt: external write lands, then process fails before verifying locally
		const first = executeWorkCycle({
			paths,
			workId: "work:ext",
			target: "yt3:ext",
			goal: "idempotent external write",
			schedule: "hourly",
			triggerId: "event:100",
			inputVersion: "abc1234",
			steps: makeSteps(true),
		});
		expect(first.work?.status).toBe("failed");
		expect(externalWrites).toBe(1);

		// Second attempt (replay same event): verifyExternal reconciles, NO duplicate external write!
		const second = executeWorkCycle({
			paths,
			workId: "work:ext",
			target: "yt3:ext",
			goal: "idempotent external write",
			schedule: "hourly",
			triggerId: "event:100",
			inputVersion: "abc1234",
			steps: makeSteps(false),
		});
		expect(second.work?.status).toBe("verified");
		expect(externalWrites).toBe(1);
		expect(
			second.work?.external_write_keys["ext:2026-11-20:item1"]?.status,
		).toBe("verified");

		// Third attempt (exact same trigger replay after verified): skipped cleanly
		const third = executeWorkCycle({
			paths,
			workId: "work:ext",
			target: "yt3:ext",
			goal: "idempotent external write",
			schedule: "hourly",
			triggerId: "event:100",
			inputVersion: "abc1234",
			steps: makeSteps(false),
		});
		expect(third.replayed_verified).toBe(true);
		expect(externalWrites).toBe(1);
	});

	it("3. concurrent overlapping execution enforces single-writer lock (<= 1 concurrent writer)", () => {
		const paths = makePaths("concurrent-lock");
		const lock = acquireResidentLock(paths.lockPath, "active-writer");
		expect(lock).not.toBeNull();

		try {
			const blocked = executeWorkCycle({
				paths,
				workId: "work:overlap",
				target: "yt3:overlap",
				goal: "must not overlap",
				schedule: "hourly",
				triggerId: "hourly:1",
				inputVersion: "abc1234",
				steps: [
					{
						id: "step_1",
						run: () => ({ status: "verified", ref: "ref://1" }),
					},
				],
			});
			expect(blocked.skipped_due_to_lock).toBe(true);
			expect(blocked.work).toBeNull();
		} finally {
			lock?.release();
		}

		// Once lock is released, next execution runs cleanly
		const afterRelease = executeWorkCycle({
			paths,
			workId: "work:overlap",
			target: "yt3:overlap",
			goal: "must not overlap",
			schedule: "hourly",
			triggerId: "hourly:1",
			inputVersion: "abc1234",
			steps: [
				{
					id: "step_1",
					run: () => ({ status: "verified", ref: "ref://1" }),
				},
			],
		});
		expect(afterRelease.skipped_due_to_lock).toBe(false);
		expect(afterRelease.work?.status).toBe("verified");
	});

	it("4. mid-run interruption resumes in a new session from next_step without re-running completed steps", () => {
		const paths = makePaths("mid-run-resume");
		const executed: string[] = [];
		let failSecond = true;

		const steps: ResidentStep[] = [
			{
				id: "prepare",
				run: () => {
					executed.push("prepare");
					return { status: "verified", ref: "local://prepared" };
				},
			},
			{
				id: "verify_output",
				run: () => {
					executed.push("verify_output");
					if (failSecond) {
						return {
							status: "failed",
							error: "transient verification timeout",
						};
					}
					return { status: "verified", ref: "local://verified" };
				},
			},
		];

		const session1 = executeWorkCycle({
			paths,
			workId: "work:resume",
			target: "yt3:resume",
			goal: "resume across sessions",
			schedule: "hourly",
			triggerId: "hourly:2",
			inputVersion: "v1",
			steps,
		});
		expect(session1.work?.status).toBe("failed");
		expect(session1.work?.completed_steps).toEqual(["prepare"]);
		expect(session1.work?.next_step).toBe("verify_output");

		failSecond = false;
		const session2 = executeWorkCycle({
			paths,
			workId: "work:resume",
			target: "yt3:resume",
			goal: "resume across sessions",
			schedule: "hourly",
			triggerId: "hourly:2",
			inputVersion: "v1",
			steps,
		});
		expect(session2.work?.status).toBe("verified");
		expect(executed).toEqual(["prepare", "verify_output", "verify_output"]);
	});

	it("5. a new scheduled trigger starts a fresh cycle after a failed trigger", () => {
		const paths = makePaths("new-trigger-after-failure");
		let shouldFail = true;
		const steps: ResidentStep[] = [
			{
				id: "refresh_snapshot",
				run: () =>
					shouldFail
						? { status: "failed", error: "snapshot write failed" }
						: { status: "verified", ref: "snapshot://fresh" },
			},
		];

		const failed = executeWorkCycle({
			paths,
			workId: "work:failed-cycle",
			target: "yt3:resident",
			goal: "recover a recurring cycle after a failed trigger",
			schedule: "hourly",
			triggerId: "hourly:1",
			inputVersion: "v1",
			steps,
		});
		expect(failed.work?.status).toBe("failed");
		expect(failed.work?.last_error).toBe(
			"refresh_snapshot: snapshot write failed",
		);

		shouldFail = false;
		const recovered = executeWorkCycle({
			paths,
			workId: "work:failed-cycle",
			target: "yt3:resident",
			goal: "recover a recurring cycle after a failed trigger",
			schedule: "hourly",
			triggerId: "hourly:2",
			inputVersion: "v1",
			steps,
		});
		expect(recovered.work?.status).toBe("verified");
		expect(recovered.work?.trigger_id).toBe("hourly:2");
		expect(recovered.work?.attempts_used).toBe(1);
		expect(recovered.work?.completed_steps).toEqual(["refresh_snapshot"]);
	});

	it("6. a new trigger recovers an aborted cycle without erasing its last failure", () => {
		const paths = makePaths("new-trigger-after-abort");
		let shouldFail = true;
		const steps: ResidentStep[] = [
			{
				id: "refresh_snapshot",
				run: () =>
					shouldFail
						? { status: "failed", error: "snapshot permission denied" }
						: { status: "verified", ref: "snapshot://fresh" },
			},
		];
		const input = {
			paths,
			workId: "work:aborted-cycle",
			target: "yt3:resident",
			goal: "recover a recurring cycle after an abort",
			schedule: "hourly",
			inputVersion: "v1",
			maxAttempts: 1,
			steps,
		};

		const failed = executeWorkCycle({
			...input,
			triggerId: "hourly:1",
		});
		expect(failed.work?.status).toBe("failed");

		const aborted = executeWorkCycle({
			...input,
			triggerId: "hourly:1",
		});
		expect(aborted.work?.status).toBe("aborted");
		expect(aborted.work?.last_error).toBe(
			"refresh_snapshot: snapshot permission denied",
		);
		expect(fs.readFileSync(paths.eventLogPath, "utf8")).toContain(
			"last_error=refresh_snapshot: snapshot permission denied",
		);

		shouldFail = false;
		const recovered = executeWorkCycle({
			...input,
			triggerId: "hourly:2",
		});
		expect(recovered.work?.status).toBe("verified");
		expect(recovered.work?.trigger_id).toBe("hourly:2");
		expect(recovered.work?.attempts_used).toBe(1);
	});

	it("7. human-blocked step deduplicates 1 question across retries, completes independent steps, and resumes after answer", () => {
		const paths = makePaths("human-question");
		let independentRuns = 0;

		const steps: ResidentStep[] = [
			{
				id: "owner_gated_step",
				run: ({ questionLedger }) => {
					const existing = questionLedger.questions.find(
						(q) =>
							q.target === "gcp:659942893881" &&
							q.decision_topic === "enable_api",
					);
					if (existing?.status === "answered") {
						return {
							status: "verified",
							ref: `answered:${existing.answer_ref ?? "ok"}`,
						};
					}
					return {
						status: "needs_human",
						question: {
							target: "gcp:659942893881",
							decision_topic: "enable_api",
							question: "Enable YouTube Analytics API?",
							rationale: "Agent lacks GCP console permission",
							alternatives_checked: ["dbt fixture build verified"],
							blocked_step: "owner_gated_step",
							resume_condition: "API enabled in GCP console",
						},
					};
				},
			},
			{
				id: "independent_step",
				run: () => {
					independentRuns += 1;
					return { status: "verified", ref: "local://independent-ok" };
				},
			},
		];

		// Tick 1: owner-gated step opens 1 question, independent step STILL completes!
		const tick1 = executeWorkCycle({
			paths,
			workId: "work:human",
			target: "yt3:human",
			goal: "test human question ledger",
			schedule: "hourly",
			triggerId: "hourly:3",
			inputVersion: "v1",
			steps,
		});
		expect(tick1.work?.status).toBe("waiting_human");
		expect(tick1.work?.completed_steps).toEqual(["independent_step"]);
		expect(tick1.open_questions.length).toBe(1);
		expect(independentRuns).toBe(1);

		// Tick 2 (before answer): still exactly 1 deduplicated question, independent step not re-run!
		const tick2 = executeWorkCycle({
			paths,
			workId: "work:human",
			target: "yt3:human",
			goal: "test human question ledger",
			schedule: "hourly",
			triggerId: "hourly:3",
			inputVersion: "v1",
			steps,
		});
		expect(tick2.work?.status).toBe("waiting_human");
		expect(tick2.open_questions.length).toBe(1);
		expect(independentRuns).toBe(1);

		// Owner answers the question
		const qId = tick2.open_questions[0]?.question_id ?? "";
		const { questionLedger } = ensureLedgers(paths);
		answerHumanQuestion(
			questionLedger,
			qId,
			"owner-chat:2026-11-20",
			"Enabled API",
		);
		saveQuestionLedger(paths, questionLedger);

		// Tick 3 (after answer): blocked step resumes and reaches verified!
		const tick3 = executeWorkCycle({
			paths,
			workId: "work:human",
			target: "yt3:human",
			goal: "test human question ledger",
			schedule: "hourly",
			triggerId: "hourly:3",
			inputVersion: "v1",
			steps,
		});
		expect(tick3.work?.status).toBe("verified");
		expect(tick3.work?.completed_steps).toEqual([
			"independent_step",
			"owner_gated_step",
		]);
		expect(tick3.open_questions.length).toBe(0);
	});

	it("8. recurring hourly triggers while waiting_human keep refreshing independent steps without hitting max_attempts", () => {
		const paths = makePaths("recurring-waiting-human");
		let independentRuns = 0;
		const steps: ResidentStep[] = [
			{
				id: "refresh_snapshot",
				run: () => {
					independentRuns += 1;
					return { status: "verified", ref: `snap://${independentRuns}` };
				},
			},
			{
				id: "owner_blocker",
				run: () => ({
					status: "needs_human",
					question: {
						target: "gcp:659942893881",
						decision_topic: "enable_api",
						question: "Enable API?",
						rationale: "Owner permission required",
						alternatives_checked: ["checked"],
						blocked_step: "owner_blocker",
						resume_condition: "API enabled",
					},
				}),
			},
		];

		for (let hour = 1; hour <= 6; hour++) {
			const res = executeWorkCycle({
				paths,
				workId: "work:hourly",
				target: "yt3:all",
				goal: "recurring hourly ops",
				schedule: "hourly",
				triggerId: `hourly:2026-11-20T0${hour}:00+09:00`,
				inputVersion: "v1",
				maxAttempts: 3,
				steps,
			});
			expect(res.work?.status).toBe("waiting_human");
			expect(res.open_questions.length).toBe(1);
		}
		expect(independentRuns).toBe(6);

		const { questionLedger } = ensureLedgers(paths);
		const md = renderOwnerActionLedgerMarkdown(questionLedger, {
			generatedAt: "2026-11-20T01:00:00Z",
		});
		expect(md).toContain("open=1, closed=0");
		expect(md).toContain("gcp:659942893881");
		expect(md).toContain("Enable API?");
	});

	it("9. token-minimizing supervisor skips LLM and dbt when state/anomaly fingerprint is unchanged, and builds compact delta only on new anomalies", () => {
		const detected = detectAnomaliesAndBias({
			byosanRuns: [
				{
					product: "byosan",
					run_id: "byosan_money/2026-11-20-daily-1904",
					run_dir: "/tmp/r1",
					status: "FAIL",
					critical_failures: 1,
					warnings: 0,
					checks: [
						{
							id: "pipeline_completed",
							layer: "L1_DETERMINISTIC",
							status: "FAIL",
							severity: "critical",
							message: "delayRender timeout at frame 5254",
						},
					],
					metrics: {},
				},
			],
			yawaRuns: [],
			humanityRuns: [],
			yawaCrossChecks: [
				{
					id: "no_late_night_care_convergence",
					layer: "L1_DETERMINISTIC",
					status: "WARN",
					severity: "warning",
					message: "3 consecutive late-night tropes",
				},
			],
			analyticsRows: 0,
		});

		expect(detected.anomalies.length).toBe(2);

		// First sighting of anomaly: advisory_needed = true
		const first = decideTokenMinimalActions({
			previousStateFingerprint: null,
			previousAnomalyFingerprint: null,
			previousAnalyticsRows: 0,
			currentStateFingerprint: detected.state_fingerprint,
			currentAnomalyFingerprint: detected.anomaly_fingerprint,
			currentAnalyticsRows: 0,
			anomalies: detected.anomalies,
			duckdbExists: true,
		});
		expect(first.dbt_needed).toBe(false);
		expect(first.advisory_needed).toBe(true);

		// Same ongoing anomaly on next hourly tick: advisory_needed = false (0 tokens!)
		const repeat = decideTokenMinimalActions({
			previousStateFingerprint: detected.state_fingerprint,
			previousAnomalyFingerprint: detected.anomaly_fingerprint,
			previousAnalyticsRows: 0,
			currentStateFingerprint: detected.state_fingerprint,
			currentAnomalyFingerprint: detected.anomaly_fingerprint,
			currentAnalyticsRows: 0,
			anomalies: detected.anomalies,
			duckdbExists: true,
		});
		expect(repeat.dbt_needed).toBe(false);
		expect(repeat.advisory_needed).toBe(false);

		const prompt = buildCompactAdvisoryPrompt(detected.anomalies);
		expect(prompt.length).toBeLessThan(800);
		expect(prompt.includes("byosan:pipeline_completed")).toBe(true);
		expect(prompt).toContain("yawa:bias:no_late_night_care_convergence");
	});

	it("10. skips actively building runs to eliminate false-positive LLM advisory spend", () => {
		const lockDir = path.join(tmpRoot, "run-with-lock");
		fs.outputFileSync(path.join(lockDir, ".prepare.lock"), "{}");
		expect(isRunInProgress(lockDir)).toBe(true);

		const freshDir = path.join(tmpRoot, "run-fresh-no-audit");
		fs.ensureDirSync(freshDir);
		expect(isRunInProgress(freshDir, Date.now())).toBe(true);
		// Stale (>45 min) incomplete run IS surfaced as a real failure
		expect(isRunInProgress(freshDir, Date.now() + 60 * 60 * 1000)).toBe(false);

		const completedDir = path.join(tmpRoot, "run-with-audit");
		fs.outputJsonSync(path.join(completedDir, "audit", "result.json"), {});
		expect(isRunInProgress(completedDir)).toBe(false);

		const failedDir = path.join(tmpRoot, "run-with-failure");
		fs.outputJsonSync(path.join(failedDir, "failure.json"), { error: "boom" });
		expect(isRunInProgress(failedDir)).toBe(false);
	});

	it("11. sorts recent runs by (dateKey, mtimeMs, name) descending so semi14 beats semi9 and touched old dates stay behind newer dates", () => {
		const repoRoot = path.join(tmpRoot, "recent-runs-sort");
		const byosanBucket = path.join(repoRoot, "runs", "byosan_money");
		const mkRun = (bucket: string, name: string, mtimeSec: number) => {
			const dir = path.join(bucket, name);
			fs.outputJsonSync(path.join(dir, "audit", "result.json"), {});
			fs.utimesSync(dir, mtimeSec, mtimeSec);
			return dir;
		};

		const baseSec = 1_797_000_000;
		const semi9 = mkRun(
			byosanBucket,
			"2026-12-12-daily-interactive-semi9",
			baseSec + 100,
		);
		const semi14 = mkRun(
			byosanBucket,
			"2026-12-12-daily-interactive-semi14",
			baseSec + 500,
		);
		const dec13 = mkRun(byosanBucket, "2026-12-13-daily-0711", baseSec + 200);
		const tieA = mkRun(
			byosanBucket,
			"2026-12-12-daily-interactive-a",
			baseSec + 300,
		);
		const tieB = mkRun(
			byosanBucket,
			"2026-12-12-daily-interactive-b",
			baseSec + 300,
		);

		const orderedByosan = listRecentRuns("byosan", 5, {
			repoRoot,
			nowMs: (baseSec + 10_000) * 1000,
		});
		expect(orderedByosan).toEqual([dec13, semi14, tieB, tieA, semi9]);

		const yawaBucket = path.join(repoRoot, "runs", "yawa_archive");
		const yawaOldTouchedLater = mkRun(
			yawaBucket,
			"yawa-2026-12-06",
			baseSec + 9_000,
		);
		const yawaNewerDate = mkRun(yawaBucket, "yawa-2026-12-12", baseSec + 100);
		expect(
			listRecentRuns("yawa", 5, {
				repoRoot,
				nowMs: (baseSec + 20_000) * 1000,
			}),
		).toEqual([yawaNewerDate, yawaOldTouchedLater]);
	});

	it("12. parses AGY HTTP 429 RESOURCE_EXHAUSTED reset windows and respects cooldown without crashing deterministic ticks", () => {
		const nowMs = Date.parse("2026-12-13T00:00:00.000Z");
		expect(parseResetDurationMs("Resets in 5h59m4s.")).toBe(
			(5 * 3600 + 59 * 60 + 4) * 1000,
		);

		const agy429Message =
			'AGY resident-supervisor-advisory exited 3: error: Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 5h59m4s.\nAGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 5h59m4s.","status":"RESOURCE_EXHAUSTED","error_code":429,"code_kind":"http","retryable":true,"error_id":"err-123"}';
		const parsed = parseAgyQuotaError(new Error(agy429Message), nowMs);
		expect(parsed).not.toBeNull();
		expect(parsed?.errorCode).toBe(429);
		expect(parsed?.errorId).toBe("err-123");
		expect(parsed?.cooldownUntil).toBe("2026-12-13T05:59:04.000Z");

		expect(
			parseAgyQuotaError(
				new Error("ZodError: invalid structured_output"),
				nowMs,
			),
		).toBeNull();

		const decision = {
			state_fingerprint: "state-1",
			anomaly_fingerprint: "anom-new",
			anomalies: [
				{
					code: "byosan:pipeline_completed",
					product: "byosan" as const,
					severity: "critical" as const,
					latest_run_id: "byosan_money/2026-12-13-daily-0711",
					summary: "example failure",
				},
			],
			dbt_needed: false,
			advisory_needed: true,
		};

		// First tick hits 429 -> records quota_cooldown, does not set fatalError, keeps previous advised fingerprint
		let invocations = 0;
		const rateLimited = resolveAdvisoryUpdate({
			enableAdvisory: true,
			decision,
			triggerId: "hourly:2026-12-13T09:00+09:00",
			prevAdvisedFingerprint: "anom-old",
			prevAdvisoryState: null,
			performanceCues: [],
			nowMs,
			invokeAdvisory: () => {
				invocations += 1;
				throw new Error(agy429Message);
			},
		});
		expect(invocations).toBe(1);
		expect(rateLimited.fatalError).toBeUndefined();
		expect(rateLimited.advisedFingerprint).toBe("anom-old");
		expect(rateLimited.advisoryState.status).toBe("quota_cooldown");
		const cooldownState = rateLimited.advisoryState as Extract<
			AdvisoryState,
			{ status: "quota_cooldown" }
		>;
		expect(cooldownState.cooldown_until).toBe("2026-12-13T05:59:04.000Z");
		expect(cooldownState.skipped_invocation).toBe(false);
		expect(rateLimited.quotaEventDetail).toContain("429");

		// Second tick during cooldown -> skips AGY invocation cleanly
		const skipped = resolveAdvisoryUpdate({
			enableAdvisory: true,
			decision,
			triggerId: "hourly:2026-12-13T10:00+09:00",
			prevAdvisedFingerprint: rateLimited.advisedFingerprint,
			prevAdvisoryState: rateLimited.advisoryState,
			performanceCues: [],
			nowMs: nowMs + 60 * 60 * 1000,
			invokeAdvisory: () => {
				invocations += 1;
				throw new Error("should not be called during cooldown");
			},
		});
		expect(invocations).toBe(1);
		expect(skipped.fatalError).toBeUndefined();
		expect(skipped.advisoryState.status).toBe("quota_cooldown");
		expect(
			(
				skipped.advisoryState as Extract<
					AdvisoryState,
					{ status: "quota_cooldown" }
				>
			).skipped_invocation,
		).toBe(true);

		// Third tick after cooldown expires -> invokes AGY and records generated advisory
		const recovered = resolveAdvisoryUpdate({
			enableAdvisory: true,
			decision,
			triggerId: "hourly:2026-12-13T16:00+09:00",
			prevAdvisedFingerprint: skipped.advisedFingerprint,
			prevAdvisoryState: skipped.advisoryState,
			performanceCues: [],
			nowMs: Date.parse("2026-12-13T06:00:00.000Z"),
			invokeAdvisory: () => {
				invocations += 1;
				return {
					value: {
						root_cause_hypothesis: "Pipeline failed due to missing source data",
						concept_or_policy_refresh:
							"Keep deterministic snapshot independent",
						smallest_next_action: "Inspect failed run audit logs",
						verification_command: "task bench:byosan",
					},
					receipt: {
						model: "gemini-4-hydrogen-medium",
						usage: { total_tokens: 420 },
					},
				};
			},
		});
		expect(invocations).toBe(2);
		expect(recovered.fatalError).toBeUndefined();
		expect(recovered.advisedFingerprint).toBe("anom-new");
		expect(recovered.llmTokensUsed).toBe(420);
		expect(recovered.advisoryState.status).toBe("generated");
		expect(recovered.advisoryRecord?.trigger_id).toBe(
			"hourly:2026-12-13T16:00+09:00",
		);

		// Non-quota error still surfaces fatalError so real bugs are not hidden
		const nonQuota = resolveAdvisoryUpdate({
			enableAdvisory: true,
			decision,
			triggerId: "hourly:2026-12-13T17:00+09:00",
			prevAdvisedFingerprint: "anom-old",
			prevAdvisoryState: null,
			performanceCues: [],
			nowMs,
			invokeAdvisory: () => {
				throw new Error("AGY schema parse failure");
			},
		});
		expect(nonQuota.advisoryState.status).toBe("error");
		expect(nonQuota.fatalError).toBe("AGY schema parse failure");
	});
});
