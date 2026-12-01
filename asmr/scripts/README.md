# Script Transcript Index

Before any automated TTS or rendering of `bs6aGuhVnXk0`, run the fail-closed
rights check in [../RIGHTS_GATE.md](../RIGHTS_GATE.md). Columns O–T from the
upstream sheet must each have verified rights metadata and HTTPS evidence;
HTTP 401 or any unverified field is `NO-GO`.

`docs/scripts/` には、各作品の全文文字起こしを番号付きで保存しています。

## Index

| No. | Work ID | Files |
| --- | --- | --- |
| 001 | `midnight-call` | `asr_raw.txt`, `asr_raw.jsonl`, `asr_meta.json` |
| 002 | `amaoto-shelter-01` | `asr_raw.txt`, `asr_raw.jsonl`, `asr_meta.json` |
| 003 | `publish_midnight_maid_safe` | `asr_raw.txt`, `asr_raw.jsonl`, `asr_meta.json` |
| 004 | `publish_new_work` | `asr_raw.txt`, `asr_raw.jsonl`, `asr_meta.json` |
| 005 | `publish_safe_trilogy` | `asr_raw.txt`, `asr_raw.jsonl`, `asr_meta.json` |
| 006 | `r18_maid_possession` | `asr_raw.txt`, `asr_raw.jsonl`, `asr_meta.json` |
| 007 | `yoiyami-lounge-01` | `asr_raw.txt`, `asr_raw.jsonl`, `asr_meta.json` |

## Notes

- `asr_raw.txt`: タイムスタンプ付きの全文文字起こし
- `asr_raw.jsonl`: セグメント単位の構造化データ
- `asr_meta.json`: 使用モデルと言語などのメタデータ
- `r18_maid_possession` は `final_mix.wav` が無かったため、`final_video.mp4` から音声を起こしています
