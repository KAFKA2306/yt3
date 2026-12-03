# 2026-12-03 Daily Slot Recovery

## Cause and fix

The 07:00 JST Byosan task did run. Its service log shows GPU admission passed with 11,025 MiB free; the task returned 0 in 1.021 seconds. The publish log and run record show it marked `byosan_money/2026-12-02-daily-1412` as `PUBLISHED` at `2026-12-02T22:00:24.689Z` (07:00:24 JST on Dec. 3), then emitted `BYOSAN_PUBLISH_SKIPPED_ALREADY_PUBLISHED` for video `2f_0auRqfIs`. It did not prepare a Dec. 3 episode.

Root cause: `byosanDailyRunNamesForDate` sliced every run name at the target prefix length but never required the name to start with that prefix. Dec. 2 and Dec. 3 date prefixes have equal length, so a verified numeric Dec. 2 slot such as `2026-12-02-daily-1412` matched the Dec. 3 daily scan. The Dec. 2 replacement�fs verified Full/Short receipts therefore made the wrong prior-day run look like today�fs completed delivery. There is no cross-product DB or SQLite daily guard in these publisher paths; Humanity and Yawa use their own domain/date-keyed ready-package queue and date-specific run IDs.

The matcher now requires the exact date prefix before parsing the slot suffix. Tokyo date construction uses numeric `formatToParts`; Byosan logs the requested date, timezone, timestamp, and explicit skip reason. The shared ready-package selector also validates each selected queue date against the date encoded in its run ID and fails closed on mismatches. Regression tests cover the prior-day numeric-slot collision and a mismatched queue date marker.

Dec. 2 Byosan attempts were real failures, not skips: 13:52, 14:02, and 14:07 failed preparation validation/humanization (source-name/meta-speech checks); 14:12 reached render but publication failed Shorts cross-link read-back (exit 201); 14:29 failed source-name public-copy validation. A later retry found the Dec. 2 Full and Short verified and skipped with a reason. Failed run records are retained as `PREPARE_FAILED`/`PUBLISH_ATTEMPTED`; no cleanup hid the failures.

## Verification and delivery

- Targeted checks: 18 tests passed, 0 failed across `byosan_publish_daily.test.ts` and `ready_package_queue.test.ts`.
- Full `task check:merge`: passed; lint/typecheck/publish-routing audit plus 409 tests passed (0 failures). `git diff --check` passed before commit.
- Byosan visual path remains JIZURA 0.13.0; objective QA retains the `<= -1.0 dBTP` true-peak ceiling and safe-zone checks.
- Public Byosan channel feed and playlist `PLPJ1Pep51p0M` showed the Dec. 2 topic episode `lm3WzHTlQmE` as the latest Full; its replacement Short `6_NkhUA0jjU` links to that Full. No Dec. 3 topic episode was present at the time checked. The RSS feed does not establish YouTube processing status, so processed/read-back status for a new Dec. 3 upload remains pending.
- Dec. 3 Humanity slot `2000` and Yawa date `2026-12-03` resolve to separate run IDs. The Dec. 2 replacements (`BVkLFUgTP3Y`, `Vez5H67pfrU`) cannot match those paths. Both services use the GPU-exclusive wrapper and require at least 9,000 MiB free VRAM. Their configured preflights passed with the service PATH/HF_HOME at this check; both Dec. 3 queue lookups returned empty, so the respective daily paths will create/select only the Dec. 3 runs. This verifies present inputs, not a guarantee of future GPU admission.
- At final check, re-query `local-llm.service`, free VRAM, Humanity/Yawa preflight, and working-tree state. Do not start local GPU production after 19:45 JST; stop all GPU work by 19:55 JST.

Commit and Dec. 3 upload verification are recorded below after completion.
## Publication retry details

The first official Dec. 3 publisher attempt (19:28 JST) correctly selected `2026-12-03-daily-1928` but failed story-source validation. The same-slot retry passed story selection and rendered the full episode through JIZURA; upload was then blocked by `objective_qa_gate` because the generated title lacked a contrast/question hook. Its measured true peak was `-2.0 dBTP`; no `upload_intent.json`, `publish/state.json`, or receipt existed, so YouTube had not been contacted for upload. The title was revised to `3Q26��DRAM�s���24.5%���A����ł�Samsung�̃V�F�A�����������̂͂Ȃ��H`, which retains the source-supported figures and passes the hook rule. The publisher retry logic now permits reattempt only for `PUBLISH_ATTEMPTED` runs with no upload intent, receipt, or unresolved publish state; attempts that may have reached YouTube remain blocked.

Local LLM service restarted during production after the wrapper had stopped it, reducing free VRAM temporarily. The wrapper stopped it again on task exit; at 19:42 JST it was inactive with 10,996 MiB free. No further render is planned; final upload/read-back and post-task GPU state are recorded below.
