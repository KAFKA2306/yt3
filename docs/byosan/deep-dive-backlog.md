# Byosan deep-dive backlog

## Reusable structure

### Item #64 source boundary

The supplied X source is [xai-org/x-algorithm at `f8902ae4`](https://github.com/xai-org/x-algorithm/blob/f8902ae4/home-mixer/params/param.rs). Its comments say action weights multiply predicted probabilities or continuous values, not raw engagement counts. The listed negative-feedback and sharing weights, plus `CompletionMinVideoDurationMs = 30_000`, are implementation parameters, not a promise of reach or a general creator checklist. The same snapshot sets `VMRankerNegativityDemotionEnabled` to `false`; do not describe that feature as enabled. This repo uses the source only as a cue to deliver useful, complete work and avoid audience rejection, not as an engagement-maximization recipe. The user-supplied `readable_by_viewer` and 72-hour carousel labels were not independently confirmed in this source check and are not used as rules here.

Use this shape when the selected story supports a real comparison. Keep the conclusion and its scope boundary together; do not delay the answer for retention.

**深追いした結論** — State the current conclusion in one sentence, then name what the evidence does not yet establish: `〜の段階で、〜とはまだ見ない`.

**1｜[comparison question]** — Bold takeaway first. Compare the same metric, period, unit, and population using a primary source. State any accounting or sampling distortion that changes the reading, one concise validity caveat, and the source link.

**2｜[comparison question]** — Use the same shape.

**3｜[comparison question]** — Use the same shape.

**4｜[comparison question]** — Use the same shape.

**結論を変える条件** — Name an observable, an exact threshold or event, and the next check date in JST. Separate an issuer's forecast from an actual result. Keep only caveats that change how the finding should be read.

This is a topic-specific editorial structure, not a required chapter count for routine daily features. Render charts or diagrams only from the same sourced comparisons in the script; labels must carry metric, units, periods, and basis so the visual stands on its own.

## Candidate: AI token economics, funding and compute delivery

**Status: RESEARCH CANDIDATE — not a confirmed fact sheet and not ready to produce.** Convert it into an explicitly supplied `FACT_SHEET` only after every public claim has a linked primary source and a consistent period, unit, basis, and accounting definition.

**Subject marker for a future explicit fact sheet:** `[深追い型] AI token economics, funding and compute delivery`.

**Editorial question:** When observed business token volume rises while measured token spend falls, what does that comparison show about price, usage, revenue, and the financing of compute commitments? It does not by itself establish company revenue, profitability, customer retention, or the success of a specific infrastructure plan.

**Verified starting points (as checked 2026-12-05 JST):**

- Ramp's official AI Index reports aggregate token volume up 8.1% and total token spending down 10.6% for the latest complete week ending 2026-11-27 versus the week ending 2026-10-30. The same page describes its source as Ramp AI Token Spend Management; keep the sample and the unlike time windows visible. [Ramp AI Index](https://ramp.com/data/ai-index?detail=maker&metric=token-volume&mode=volume)
- Oracle's 2026-11-20 statement says handover of NVIDIA Vera Rubin racks at its data halls was on track for the coming weeks. This is a company statement about a forward schedule, not proof of completed delivery. [Oracle statement, 2026-11-20](https://www.oracle.com/news/announcement/oracle-statement-2026-11-20/)
- Micron announced its FY2027 Q1 earnings call for 2026-12-17 at 2:30 p.m. Mountain Time, which is 2026-12-18 06:30 JST. Use the call and linked results to check HBM shipment and outlook claims; do not presuppose the result. [Micron IR schedule](https://investors.micron.com/news/press-release/2026/Micron-Technology-to-Report-Fiscal-First-Quarter-Results-on-December-17-2026/default.aspx)
- Anthropic's official Q3'26 prospectus presents $17.0B revenue, a (3)% operating margin, and a $23.3B net loss including a $21.9B non-cash valuation-related charge. Do not substitute these unlike accounting lines for a bare operating-loss figure. [Anthropic prospectus](https://ipo.anthropic.com/documents/us/prospectus.pdf)

**Primary-source work still required before publishing:**

- **UNVERIFIED owner-supplied leads; not publishable claims:** Ramp provider-level comparisons of OpenAI token volume/spend (+11% / −22%) and Anthropic (+8% / −2%); OpenAI Q3 revenue/operating loss ($10B / $13.5B) versus Anthropic ($17B / $567M); 2030 compute commitments ($451.6B); an OpenAI $11B/$20B financing round and SoftBank $40B bridge payoff; and a claim that Oracle's November 20 Rubin rack schedule contrasts with customer shifts to AWS Trainium and Google TPU. Check the original series, filings, issuer releases, and matching accounting/measurement definitions before using any number. Anthropic's official prospectus reports $17.0B revenue, an operating margin of (3)%, and $23.3B net loss including $21.9B of non-cash valuation-related charges; the rounded margin does not independently verify the supplied $567M operating-loss figure.
- Verify Ramp's provider-level volume and spend comparisons, including the proposed OpenAI and Anthropic percentage changes, from the dated source series; do not infer them from aggregate movement or provider shares.
- Obtain comparable, period-aligned official OpenAI and Anthropic statements for actual revenue, operating income/loss, funding, commitments through 2030, and accounting definitions. Treat unsourced press figures as research leads only.
- Verify OpenAI's proposed financing-round amounts and SoftBank bridge payoff from filings or official statements; distinguish commitments, signed facilities, cash received, and repayments.
- Verify Oracle's rack handover schedule against the next official update; compare AWS Trainium and Google TPU only where official announcements provide matching shipment, capacity, or deployment measures.
- Verify the requested Oracle follow-up against its investor-relations calendar before treating **2026-12-15 morning JST** as an earnings checkpoint. Keep that date a requested review reminder until confirmed.
- At **2026-12-18 06:30 JST**, inspect Micron's scheduled results and call for HBM shipment, yield, customer qualification, and guidance evidence. Record actuals separately from forecasts.

**Falsification and decision frame:** Keep any “core-hold” language as a scenario or watch posture, never a buy/sell instruction. Revisit it only when specified official evidence changes (a period-matched token price/spend series, recognized revenue and operating results, financing cash actually received or repaid, or delivered compute/HBM shipments). The Ramp sample alone is not a proxy for total industry demand or issuer revenue.

**Deep-dive production input:** Once the source set is complete, prepare a separate `byosan_fact_sheet_v1` and pass it through the existing explicit `FACT_SHEET` route with a unique suffix. The candidate must never enter scheduled daily discovery implicitly.
