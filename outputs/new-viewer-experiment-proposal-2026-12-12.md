# New viewer experiment proposal — 2026-12-12

## Decision

**Channel:** Byosan (秒算マネー), one upcoming routine daily structural documentary.

**Variable:** the opening hook's first spoken sentence. Compare the current explanatory opening with one concrete, counter-intuitive consequence stated first; keep topic, title, thumbnail treatment, runtime target, narration voice, upload timing, and the rest of the episode as similar as practical. Do not change the title or thumbnail, so only one variable changes.

**Why this is the best-supported first test:** the channel mission prioritizes audience growth, and the existing analytics pipeline contains first-3-second audience watch ratio, first-7-day retention, and thumbnail impressions/CTR measures. Those are useful engagement diagnostics, but the inspected local schema has no `new_viewers` outcome. This opening change has a plausible path to stronger early attention; it does not establish that viewers are new. The latest local dbt artifacts are dated 2026-12-07, so a new-viewer baseline is unavailable here.

## Measurement plan

Before running the experiment, confirm through an authorized YouTube Analytics query or report that new viewers can be retrieved per selected video for a fixed first-7-day window. The repository?s current analytics ingestion and marts do not expose that measure, and a routine refresh cannot supply it through the existing schema. The primary outcome therefore remains **unavailable pending a verified data path**; never infer it from views, subscribers, or reach. If direct new-viewer data become available, report them as the primary outcome. Secondary diagnostics available in the local pipeline are first-3-second audience watch ratio, average view percentage, and thumbnail impressions/CTR. Compare against a predeclared set of recent Byosan videos matched by format and topic as a descriptive check; one video per variant cannot establish causality. If new-viewer data remain unavailable or suppressed, mark the test **not measurable**.

## Operational limits

Proposal only: no title, thumbnail, script, configuration, or publication change is made here. Use the already-authorized Byosan daily Taskfile path if an owner later elects to run the experiment. Preserve the image-only thumbnail contract and all publication/read-back rules.
