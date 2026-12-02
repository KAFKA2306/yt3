# 2026-12-02 YT3 objective evaluation

## Scope and method

Audited the seven currently public Dec 2 deliverables: Byosan full `2f_0auRqfIs` and Short `NzfYqaJDx6Y`; Humanity full `k_x5yZAHP3k`, Short `sZNbofakJPM`, and compilation `YbeG85hYA4A`; Yawa full `5Tal54NhBko` and Short `RWTGXmzzj7s`. The superseded Short IDs (`xJMFUW4dLZQ`, `dMyNwdxe03o`, `xdIUtOoUIaM`) are recorded as superseded locally; their private status is owner-provided and was not independently re-read here. The seven current IDs had public visibility and clean title/description/tag readbacks. The compilation metadata update was separately read back as public.

`ffprobe` supplied duration, dimensions, and frame rate. FFmpeg measured integrated loudness, loudness range (LRA), true peak, silence at −50 dB, and freeze events at 1 fps (−50 dB, 8-second detection window); the new gate blocks a sampled freeze at 20 seconds. The visual-motion numbers below use sampled adjacent frames reduced to 32×18 grayscale; they are a coarse motion signal, not a perceptual score. Shorts keyframes were inspected with the owner-provided 1080×1920 overlay mask and safe core (x 64–910, y 220–1480). Thumbnail comparisons were downscaled to 320 px per image. Yawa’s last ten seconds were checked using 1-second RMS windows. The UI screenshot is a 390×844 Chromium viewport, not a live YouTube app capture.

## Media results

| Live item | Duration / format | I / LRA / TP | Initial / longest mid silence | Longest sampled freeze | Gate |
|---|---:|---:|---:|---:|---|
| Byosan full | 103.04 s · 1920×1080 · 24 fps | −14.59 LUFS / 2.2 LU / −0.99 dBTP | 0 / 0 s | 0 s | PASS |
| Byosan Short | 60.00 s · 1080×1920 · 30 fps | −14.69 / 2.2 / −1.00 | 0 / 0 s | 0 s | PASS |
| Humanity full | 183.84 s · 1920×1080 · 24 fps | −13.70 / 3.9 / −1.32 | 0 / 0 s | 0 s | PASS |
| Humanity Short | 60.01 s · 1080×1920 · 30 fps | −14.27 / 9.3 / −1.48 | 0 / 0 s | 13 s | PASS |
| Humanity compilation | 557.11 s · 1920×1080 · 30 fps | −13.73 / 4.6 / **−0.21** | 0 / 0 s | 15 s | **BLOCKED: true peak** |
| Yawa full | 495.00 s · 1920×1080 · 24 fps | −16.03 / 3.0 / −0.92 | 0 / 0 s | 11 s | PASS |
| Yawa Short | 60.00 s · 1080×1920 · 30 fps | −15.98 / 3.4 / −0.99 | 0 / 0 s | 10 s | PASS |

All seven have an audio stream and no measured initial or mid-video silence meeting the gate limits. The compilation’s −0.21 dBTP is above the requested −0.5 dBTP ceiling; this is a threshold failure, not evidence by itself of audible distortion. It is already public, so the metadata correction did not change its audio. The new pre-publish gate blocks an equivalent future upload.

## Ranked findings

### P0 — Humanity compilation exposed a pipeline identifier (fixed in public metadata)

The prior title, description, and tags exposed `q3_daily_flow`. This was an internal-use label, not useful viewer language. The public title is now `作業用BGM｜一日の流れに寄り添うオリジナル曲集【人類観測所】`; the description and tags use the readable theme, and a YouTube readback confirmed the video remains public. The local metadata-update receipt is `runs/humanity_observatory/2026-12-02-compilation-q3_daily_flow/publish/metadata_updates.jsonl` (runtime artifact, ignored by Git).

### P1 — Humanity compilation exceeds the true-peak ceiling

The live compilation measures −0.21 dBTP, 0.29 dB above the gate's −0.5 dBTP ceiling. This is a measurable encoding headroom miss, not proof of audible clipping. Re-encode from the preserved source mix with limiting/true-peak headroom, rerun the media gate, then replace the public compilation only after the new file passes; metadata is already clean.

### P1 — Shorts are technically unclipped but waste most of the phone screen

Each replacement Short uses a 760×428 (16:9) picture inside a 1080×1920 frame: 325,280 of 2,073,600 pixels, or **15.7%** of the frame. At a 320 px-wide phone presentation, that inner picture is about 225 px wide. Fine data labels and lyric text inside it are too small to read without stopping playback. The separate hook caption is inside the tested safe core (the sampled bounds are x 104–896, y 1300–1408), so the replacement fixes edge clipping; the caption then stays static for the full 60 seconds. The safe-zone fix does not solve screen occupancy or the static hook. Use native vertical visual content or enlarge/crop the source scene, and time the hook/captions to the spoken or sung beats.

![Replacement Shorts at 0, 10, 25, 40, and 55 seconds with the supplied Shorts UI mask](assets/2026-12-02-shorts-ui-mask-contact-sheet.jpg)

### P1 — Humanity full opens on a nearly motionless olive frame

The 0-second frame is a flat olive field; sampled 1-second frame deltas for seconds 0–7 average about **0.50 gray levels per pixel** at 32×18. Text enters sparsely around 10 seconds and the lyric visual is still thin at 25 seconds. The full visual later becomes more active (first-30-second mean delta 13.07), but the entry looks frozen to a viewer during the first several seconds of an otherwise short 3:04 song. Start with the lyric/hook or a visible motif in motion, then keep the existing later visual changes.

![Full-video keyframes for Byosan, Humanity, and Yawa](assets/2026-12-02-full-keyframes.jpg)

### P1 — Byosan’s narration hooks at second 0; its opening image does not

The title and opening narration give a concrete contrast—VIX above 35 and S&P 500 up 3.9% the following week—so the verbal thesis is specific. The 0-second visual is blank off-white; the first strong `35超` label appears at 10 seconds, and the 25-second frame is mostly blank except for a small blue marker. That misses the reference standard of immediate thesis and directly labeled data even though the full-video motion detector reports no freeze. The 320 px thumbnail has strong contrast and a legible spring/impact metaphor, but the object does not immediately identify VIX or the market mechanism. The channel API returned only `PocketTube - PlayList` and `third season`; no clearly Byosan-branded series playlist was evidenced. Lead the first frame with `35超` plus the 3.9% reversal cue and create a named series playlist.

![The three channel thumbnails downscaled for feed-size review](assets/2026-12-02-thumbnails-feed-320.jpg)

### P1 — Yawa meets the opening-audio test but is short of its duration target

The script and LRC put `あ、待って。` at 0:00 and the next intimate line at 0:01.4; no presenter greeting or measured dead air precedes it. Audio is −16.03 LUFS, with no detected silence in the opening ten seconds. Visually, however, the 0-second frame is a nearly empty dark field and the first sampled scene text appears around 10 seconds. The 8:15 full episode is 11:45–21:45 shorter than the owner’s 20–30 minute immersion target. The target is a product goal, not a YouTube standard; current data does not establish that longer episodes would retain this audience better. Extend only with additional scene progression and ambient texture, not padded dialogue. The last ten 1-second RMS windows fluctuate from −15.16 to −24.59 dBFS and end at −16.78 dBFS; the ending does not show a gradual fade. The final spoken line starts at 08:12.27 and the file ends at 08:15, so retain a short but audible fade in the next version.

### P1 — Dec 2 performance cannot yet be judged from the analytics cohort

`youtube_analytics` contains 245 `first_7d` rows for 245 videos recorded Nov 21–Dec 1, and none of the seven Dec 2 IDs. The channel aggregates are: Humanity 130 rows, 6.7 average views, 126.9 s average view duration, 55.2% average viewed; Byosan 64 rows, 6.7 views, 61.9 s, 38.3%; Yawa 51 rows, 3.8 views, 90.5 s, 19.8%. Combined: 6.1 views and 43.4% average viewed; four rows have zero views. No cohort row has first-30-second retention, and `youtube_analytics_reach_daily` has zero rows. Therefore there is no Dec 2 CTR, retention, or impressions evidence. The 55.2% Humanity figure is a historical channel cohort with very low views per video, not this song’s retention.

The owner’s 4–8% CTR target and 40%+ Humanity session-retention target are useful internal goals, not platform guarantees. YouTube says half of channels/videos can fall between 2–10% CTR and stresses traffic-source and audience context in its [CTR FAQ](https://support.google.com/youtube/answer/7628154?hl=en). No CTR conclusion is supportable without impressions data.

## Benchmark comparison

- **Byosan:** the public title and narration contain the number and reversal; the opening frame and 25-second chart cue are too empty to match the requested inline-data clarity. The feed-size image is dramatic but not directly tied to the VIX thesis. Public playlist continuity is missing. The qualitative references are the chart-led [yutakabu chartbook](https://yutakabu.com/), [FactSet’s video catalog](https://videos.factset.com/), [Yardeni chart and QuickTakes pages](https://www.yardeniquicktakes.com/our-charts/), and Tazaki’s chaptered [investment explainer](https://www.youtube.com/watch?v=bvEMW5RWvnU). This is a format comparison, not a performance sample of competitor analytics.
- **Humanity:** no dead audio at the start, and the compilation has three timestamped tracks at 00:00, 03:30, and 06:13. The first full-video frames are still visually inert, and the 9:17 compilation is short for a long-session work-BGM use case. The cohort’s 55.2% average view percentage is above the owner’s 40% target, but it is not Dec 2 performance and comes from about 6.7 views per video.
- **Yawa:** no greeting, immediate line, and no detected silence in the opening ten seconds meet the requested entry shape. The 8:15 runtime misses the owner’s 20–30 minute target. At 320 px the face, cookies, and library setting remain readable; this is the clearest of the three thumbnails for identifying the situation. No retention evidence exists for this Dec 2 episode.

YouTube’s [Shorts editor guidance](https://support.google.com/youtube/answer/16215842?hl=en) warns that overlay text near the edges can be hidden by viewer controls; the contact sheet applies the owner’s stricter safe-core coordinates. YouTube currently supports Shorts up to three minutes in its [creation guidance](https://support.google.com/youtube/answer/10059070?hl=en), so the 60-second files are within duration. The current resolutions and frame rates are compatible with YouTube’s [upload encoding guidance](https://support.google.com/youtube/answer/1722171?hl=en).

## Reproducible evidence

- The seven per-asset gate outputs are in each run’s `audit/objective_qa_*.json` runtime artifact. The compilation output records `BLOCKED` and `true_peak`; the other six record `PASS`.
- Mobile review UI capture: [2026-12-02-review-mobile.png](assets/2026-12-02-review-mobile.png). It shows the actual Short preview frame, safe-zone mask enabled, live QA badge, and the 390×844 viewport.
- The replacement Shorts contact sheet shows five samples per Short with the supplied UI mask; the full-video sheet shows the inspected intro/midpoint frames; the thumbnail sheet is downscaled to 320 px per channel.
- No Dec 2 retention, CTR, impression, completion, or playlist-follow-through metrics were available in the local analytics store during this audit.
