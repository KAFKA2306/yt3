# 2026-12-03 Daily Slot Recovery

## Cause and fix

The 07:00 JST Byosan task ran, passed GPU admission with 11,025 MiB free, and returned 0 in 1.021 seconds. Its log and run record show it marked `byosan_money/2026-12-02-daily-1412` as `PUBLISHED` at `2026-12-02T22:00:24.689Z` (Dec. 3, 07:00:24 JST), then emitted `BYOSAN_PUBLISH_SKIPPED_ALREADY_PUBLISHED` for video `2f_0auRqfIs`. It did not prepare a Dec. 3 episode.

Root cause: `byosanDailyRunNamesForDate` sliced each run name at the target prefix length without first requiring the name to start with that prefix. Dec. 2 and Dec. 3 prefixes have equal length, so a numeric Dec. 2 slot such as `2026-12-02-daily-1412` was treated as a Dec. 3 daily run. The Dec. 2 replacement's verified Full/Short receipts therefore caused a false successful skip. There is no shared cross-product SQLite or database daily guard in these publisher paths; Humanity and Yawa use their own domain/date-keyed queue and date-specific run IDs. The Dec. 2 replacements `lm3WzHTlQmE`, `BVkLFUgTP3Y`, and `Vez5H67pfrU` do not match tonight's Humanity or Yawa run IDs.

The matcher now requires the exact date prefix before parsing a slot. Tokyo date construction uses numeric `formatToParts`; Byosan logs the requested date, timezone, timestamp, and explicit skip reason. The shared ready-package selector verifies each selected queue date against the date encoded in its run ID and fails closed on mismatches. Regression coverage includes the prior-day numeric-slot collision and a mismatched queue date marker. Retry logic permits retrying `PUBLISH_ATTEMPTED` only when upload intent, receipt, and unresolved publish state are all absent; ambiguous remote commits remain blocked.

Dec. 2 Byosan attempts were real failures, not skips: 13:52, 14:02, and 14:07 failed preparation validation/humanization; 14:12 reached render but failed Short cross-link read-back (exit 201); 14:29 failed source-name public-copy validation. Failed run records remain visible as `PREPARE_FAILED` or `PUBLISH_ATTEMPTED`; cleanup did not hide them.

## Verification and delivery

- `task check:merge` passed on commit `9122c198eb36e1cd66a480c6b7457d35a21618e4`: lint, typecheck, publish-routing audit, and 410 tests across 82 files passed (0 failures; 1,116 expect calls). `git diff --check` passed.
- The visual path retains JIZURA 0.13.0 and `objective_qa_gate`, including the `<= -1.0 dBTP` true-peak limit and safe-zone checks. The rendered Full measured `-2.0 dBTP`.
- The Dec. 3 official `task byosan:publish-daily` path produced Full `V9qXgJaJON4`. YouTube read-back recorded it `VERIFIED` and public under the Dec. 3 DRAM topic; Byosan playlist `PLPJ1Pep51p0M` membership is verified. The upload receipt has no processing-status value, so YouTube processing status is UNVERIFIED.
- The same run did not deliver a Short. The Short stage failed with `SHORT_CAPTION_NO_COMPLETE_PHRASE_WITHIN_LIMIT`; no Short receipt or cross-link was created. Because the 19:48 JST cutoff had passed, no further upload attempt was made. Dec. 3 Full + Short delivery is therefore incomplete.
- Dec. 3 Humanity slot `2000` and Yawa date `2026-12-03` resolve to separate run IDs. Their Dec. 3 preflights passed with service PATH/HF_HOME and both daily queue lookups were empty; the Dec. 2 replacement markers cannot satisfy those paths. Both scheduled services use the GPU-exclusive wrapper, which checks its free-VRAM requirement at admission. This confirms current inputs and date isolation, not future GPU availability.
- At 19:51 JST, `local-llm.service` was inactive and NVIDIA reported 12,288 MiB total, 1,120 MiB used, and 10,996 MiB free. The service restarted during earlier production but the wrapper stopped it on exit; no further GPU work was started. The code revision `9122c198eb36e1cd66a480c6b7457d35a21618e4` had been pushed to `origin/main`; report commits followed. Protected `ADD`, `MERGE`, and `REPLACE` remain untracked and untouched.

## Commits

- `d89887b47c5f66c2b4ac4053dd12b6086d7d491b` — isolate daily slots by exact run date.
- `9122c198eb36e1cd66a480c6b7457d35a21618e4` — retry unpublished Byosan attempts safely.
- `e96ed6dac8a446d8709ff049ce56907b72312983` — record final Full/Short outcome and resource check.
- This follow-up report commit corrects the code and report revision relationship.
