# ADR-0048: kafbrand 声（chibi-tts-torano）が VOICEVOX を置き換える

## Status

Accepted. Replaces the VOICEVOX Nemo engine for every product's spoken narration (`byosan`, `humanity`). VOICEVOX code, configuration, and the `voicevox-nemo` container lifecycle were deleted in the same change. Yawa is unchanged: it uses Irodori-TTS ([ADR-0046](0046-irodori-tts-v5-small-mf.md)).

## Decision

- Narration is synthesized by `chibi-tts speak` with the `torano` voice of `chibi-tts-torano` (model version 0.1.0, Apache-2.0), with the chibi-yomi reader, and seed `42` by default. The provisional voice is defined in kafbrand `canon/voice.yaml`.
- The TypeScript side is `src/io/utils/kafbrand_voice.ts`. It runs one CLI call per synthesis into a temporary directory and returns the WAV bytes. It has no fallback engine: a missing environment variable or a failed command is an error.
- Retries in the episode path vary the seed (`seed + attempt`) instead of voice-control parameters, because the model has no speed or pitch controls.
- Model weights are not stored in this repository. The host supplies them through environment variables:
  - `CHIBI_VOICE_ROOT`: the ToraSpeech checkout that contains `models/tts/chibi-tts-torano/` and `models/chibi-yomi/`.
  - `CHIBI_TTS_COMMAND` (optional, default `chibi-tts`): the `chibi-tts` executable from an environment that has `chibi-tts` installed.
- Paths under `CHIBI_VOICE_ROOT` are in `config/domains/*.yaml` under `providers.tts.kafbrand_voice`.
- The VOICEVOX speaker-ID registry (`src/domain/voice_registry.ts`) and the audits that compared speaker IDs with the manifest and config were deleted. One voice name replaces the per-character ID map, so the ID-collision audit no longer has anything to check. The audit now checks that the model files exist (`runtime_kafbrand_voice`).

## Consequences

- `humanity` used two VOICEVOX speakers (雨晴はう, もち子さん). Both now resolve to the single `torano` voice. The speaker labels remain in the script data but no longer change the sound.
- Each synthesis loads the model and the yomi dictionary again. The probe on the Windows host measured about 6.7 seconds per short sentence, most of it loading. A long-running worker would remove that cost, but it is not part of this change.
- The kafbrand rights ledger lists the model as Apache-2.0 with credit required. The disclosure and credit text (`Generated with chibi-tts-torano (Apache-2.0)`) is not yet added to published descriptions.
- Byosan audio reaches the public podcast feed only on the YouTube publish path (`publish_youtube.ts` → `audio_syndication`). Issue #559 (prepare-path syndication) was fixed by PR #560 before this change.

## Evidence and limits

- Lint, typecheck, `audit_publish_routing`, and the full `bun test` suite pass in WSL.
- A short test sentence was synthesized on the Windows host with the venv's `chibi-tts speak` into a temporary file (outside the repository). Output: 1.06 seconds of audio, exit 0. This was not run on the WSL production host, which has no chibi-tts installation.
- Not verified here: end-to-end byosan or humanity runs, audio quality, and the watermark status (see kafbrand `watermark-check-v0.md`, still unverified).
