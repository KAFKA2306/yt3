# Analytics OAuth reauthorization diagnosis — 2026-12-03

## Findings

The 06:01:40 JST `yt3-analytics-refresh.service` failure has two independent recorded causes. The `logs/analytics_refresh.log` last-modified time is 06:01:40 JST and its final run entries report that the YouTube Analytics API is disabled in Cloud project `659942893881`, followed by `Request had insufficient authentication scopes` for Reporting reach ingestion on Byosan, Humanity, and Yawa. Analytics and Reporting failures should therefore be treated separately: enabling the API does not grant OAuth scopes, and refreshing OAuth does not enable the API.

The installed user unit at `/home/kafka/.config/systemd/user/yt3-analytics-refresh.service` matches `systemd/yt3-analytics-refresh.service`, has no drop-ins, and contains no `Nice=` directive (`Nice=0` is the systemd-reported effective value). The main process timestamps span 06:00:10–06:01:40 JST with 2.559 seconds CPU time; the run log was updated at the exit time with the analytics and reach errors. Thus the log shows analytics work was recorded during that activation; there is no repository unit `Nice=` defect to remove. The numeric `201/NICE` label alone does not identify why exit status 201 was returned, so its exact origin remains unverified.

`src/scripts/youtube_oauth.ts` already requests the current channel-integration scope set, including `https://www.googleapis.com/auth/yt-analytics.readonly`; it supports per-channel authorization through `task auth PROFILE=byosan|humanity|yawa`. The project-hosted token JSON for Humanity contained only `youtube` and `youtube.upload` in its nonsecret scope list. The Byosan and Yawa token JSON files were absent, so their scope lists were not available; no environment files or token secrets were inspected. The analytics client uses nonmonetary metrics and Reporting report type `channel_reach_basic_a1`, so `yt-analytics.readonly` is the relevant Analytics/Reporting scope; the monetary scope is not used here. Google's Reporting API authorization guide documents this scope for listing and managing nonmonetary jobs and reports. [Google YouTube Analytics and Reporting authorization](https://developers.google.com/youtube/reporting/guides/authorization)

Credential hydration previously preferred `YOUTUBE_REFRESH_TOKEN` from the profile environment over the profile token JSON. That could shadow the new token written by interactive reauthorization. It now prefers the profile-specific JSON and uses the environment variable only when that JSON is absent; tests cover both paths. Per-channel token paths are `config/.cache/youtube/byosan.json`, `config/.cache/youtube/humanity.json`, and `config/.cache/youtube/yawa.json`.

At final verification, `local-llm.service` was inactive and the GPU had 11,002 MiB free VRAM (12,288 MiB total). Both `yt3-resident-agent.timer` and `yt3-analytics-refresh.timer` were active and left unchanged.

## Owner actions

First, in Google Cloud project `659942893881`, enable the YouTube Analytics API (`youtubeanalytics.googleapis.com`). Confirm the YouTube Reporting API (`youtubereporting.googleapis.com`) is enabled as well. In the OAuth consent configuration for the client used by each channel, allow the already-requested `https://www.googleapis.com/auth/yt-analytics.readonly` scope; it is sufficient for these nonmonetary reports. No monetary scope is needed. The command below requests the existing channel integration bundle: `youtube`, `youtube.upload`, `youtube.force-ssl`, `youtube.readonly`, and `yt-analytics.readonly`. Google documents the scope distinction in the [Reporting API authorization guide](https://developers.google.com/youtube/reporting/guides/authorization).

In a WSL terminal, run one command at a time from the repository root. For each command, open the printed Google authorization URL, select the account/channel named by that profile, grant the requested scopes, and let the browser redirect back to the local callback before starting the next command:

```sh
cd /home/kafka/2511youtuber/v3/yt3
task auth PROFILE=byosan
task auth PROFILE=humanity
task auth PROFILE=yawa
```

The OAuth helper checks the authorized channel against the selected profile. If the displayed channel is not the expected one, stop and do not continue with that profile. After all three token files are refreshed and the APIs are enabled, run the refresh and build verification:

```sh
task analytics:refresh
task analytics:build
```

The equivalent scheduled-service retry is `systemctl --user start yt3-analytics-refresh.service`; then inspect `systemctl --user status yt3-analytics-refresh.service --no-pager` and the sanitized end of `logs/analytics_refresh.log`. Do not count the service as recovered until it exits successfully and the refresh log shows no disabled-API or insufficient-scope errors.

## Change and verification

Credential selection now gives the profile token JSON precedence over `YOUTUBE_REFRESH_TOKEN`. `bun test tests/youtube_profiles.test.ts`, `task check:merge`, and `git diff --check` passed.
