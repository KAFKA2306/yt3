# ADR-0046: Yawa の Irodori-TTS v5 Small-MF

## Status

Yawa の既定 TTS として採用。2026-12-11 に固定キャストの参照音声で v5-MF の推論と 48 kHz mono WAV 出力を確認した。声質・演技の聴感評価と日次制作全体は未確認なので、音質の優位性は主張しない。

## Decision

- `Aratako/Irodori-TTS-v5-Small-MF` を revision `add78d8687cf8b99808ca79adf2212e1c3ee2aa6` に固定し、4-step MeanFlow で動かす。
- 付属のDACVAEコーデックもrevision `47376ee24834d7a05a48ebabfe3cde29b3c5e214` に固定し、タグ付きスナップショットの重みファイルを直接ロードする。
- Yawa の固定キャスト参照音声を必須入力とする。v5-MF は Voice Caption に対応しないため、キャストの声は参照音声で決める。
- `performances[].acting` は日本語の Style Caption として発話全体の調子へ渡す。`performances[].text` は公式タグ形式を保ち、短い英語 delivery tag と `<soft>` / `<slow>` / `<emphasis>` などの範囲タグで局所的な演技を制御する。
- 各台詞は通常、先頭に2〜3語の delivery tag を1つ置く。演技変化時だけ句読点の直後にタグを追加する。Yawa の既存方針に従い、吸気・吐息・喘ぎの音声タグは使わない。
- 台本のタグを入力整形と token 上限検査で保持する。固定キャスト参照音声が欠けている場合は、無参照生成やその場での参照音声合成へフォールバックせず停止する。
- 既存の GPU 排他ゲートと一括一回ロードを維持する。GPUではモデルとcodecを bf16、対応しない実行先では fp32 を使う。

## Verification and limits

- モデル revision と v5 API を使った1発話の実生成で、固定参照音声・Style Caption・タグを受け取り、48 kHz mono PCM WAV が出力された。
- 実際の視聴による音質判定、複数キャスト・長尺台本、日次の動画生成・公開はこの確認に含まれない。生成音声を聴いた上で演技タグと Style Caption を調整する。
- upstream Irodori checkout は既存の uv 環境を共有するため `sandbox/Irodori-TTS-v4.1` の場所を維持している。現在のcheckout HEADは v5 対応版 `671c62b`。重み自体は上記HF revisionで固定する。

## Sources

- [v5 Small-MF model card](https://huggingface.co/Aratako/Irodori-TTS-v5-Small-MF)
- [Official inference guide](https://github.com/Aratako/Irodori-TTS/blob/main/docs/inference.md)
- [Official v5 tag examples](https://github.com/Aratako/Irodori-TTS/blob/main/docs/tag_examples.md)
