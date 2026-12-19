# Byosan Cinematic Canvas（新ビジュアルエンジン）

秒算マネーの映像を、JIZURA の文字PVから「絵 ＋ 動き ＋ 数字 ＋ 字幕」のドキュメンタリー映像へ切り替える新しいレンダリング機構。`source/cinematic_plan.json` が存在する run では自動的にこのエンジンが使われ、無い run は従来どおり JIZURA で描画される。

## 仕組み

```
source/feature_spec.json（台本・統計・セクション）
  ＋ media/audio/manifest.json（TTSチャンクと尺）
  ＋ source/cinematic_plan.json（シーン設計・画像プロンプト）
        │
        ▼  compile.ts   セグメント尺→フレーム区間・字幕・staticFile解決
        ▼  render.ts    codex-imagegen で不足画像を並列生成（gpt-image-2）
        ▼  entry.tsx    Remotion（1920×1080 / 30fps / h264）で描画
  media/video/visual_master.mp4 → 既存の composeFinal でナレーションと mux
```

- **絵**: `codex-imagegen`（既存の ChatGPT ログイン、APIキー不要）で 16:9 の編集イラストを生成。プロンプトは plan に明記。画像は `media/visual_art/<file>` にキャッシュされ、再実行時は再利用される。**注意: `codex-imagegen` は並列実行すると出力が混ざるため、既定は直列（`BYOSAN_CINEMATIC_IMAGE_CONCURRENCY=1`）。並列数を上げるのは並列安全な画像バックエンドに差し替えた場合のみ。**
- **動き**: Remotion（既存依存 `remotion` / `@remotion/bundler` / `@remotion/renderer` をそのまま利用）。4K相当のUIではなく 1920×1080 に最適化。
- **字幕**: 既存 TTS のチャンク（`planSpeechParts`）と wav 実尺から自動生成。下部セーフゾーンに最大2行。
- **音声**: 映像には含めず、既存の `composeFinal`（ナレーション＋ベッド音＋loudnorm）をそのまま使う。

## シーンテンプレート

| template | 用途 | 主な props |
| --- | --- | --- |
| `chapter` | 章扉 | kicker, title, subtitle, tone |
| `hero` | 全画面AIイラスト＋見出し＋数字チップ | image, kicker, title, subtitle, stats, align |
| `stat` | 1〜3個の巨大数字（カウントアップ可） | title, stats[{value,label,detail,color,numeric{from,to,prefix,suffix,decimals}}], tone |
| `compare` | 横棒比較 | title, bars[{label,display,value,color}], footnote |
| `quote` | 引用・問い | kicker, quote, author, tone |
| `flow` | 因果・手順のカード連鎖 | title, steps[{label,detail,highlight}], footnote |
| `list` | 4本柱・逃げ道封じ（取り消し線アニメ） | title, items[{label,detail,strike,highlight}], footnote |
| `end` | 締めの問い | kicker, title, subtitle |

- `tone`: `light`（紙面ブルー）/ `warm`（生成り〜アンバー）/ `dark`（深夜のネイビー）/ `violet`（ラベンダー）
- シーンは `segment`（feature_spec の何番目のブロックか）と `at`（そのブロック内 0..1 の開始位置）で配置する。`at` を省略した場合は `weight` 比で自動分割。ブロック末尾まで次のシーンが無い場合は自動で引き伸ばす。
- 画像が無い `hero` は背景グラデーションでフォールバックする。

## plan の例

```json
{
  "schemaVersion": "byosan_cinematic_v1",
  "brand": "秒算マネー",
  "images": {
    "op_hero": {
      "file": "op_hero.png",
      "size": "1536x864",
      "prompt": "Editorial cinematic illustration, 16:9, absolutely no text ..."
    }
  },
  "scenes": [
    {
      "id": "op_hero", "segment": 0, "at": 0, "template": "hero", "image": "op_hero",
      "kicker": "2024年6月", "title": "165ページの予言",
      "subtitle": "22歳の元OpenAI研究者が書いた「Situational Awareness」",
      "stats": [{"value": "165ページ", "label": "2024年の論考"}]
    },
    {
      "id": "op_crash", "segment": 0, "at": 0.6, "template": "stat", "tone": "dark",
      "title": "1か月で、67%が消えた",
      "stats": [{"value": "-67%", "label": "2026年7月の純リターン", "color": "danger",
        "numeric": {"from": 0, "to": -67, "suffix": "%"}}]
    }
  ]
}
```

完全な実例は `sandbox/longform_sa/cinematic_demo_plan.json`（OP 57秒のデモ）。

## 使い方

### run の制作時に使う
`source/cinematic_plan.json` を置いて `task byosan:interactive ...` を通常どおり実行するだけ。
`produce_byosan_feature.ts` が plan の存在を検知して Cinematic Canvas 経路に入る。
明示切替: `BYOSAN_VISUAL_ENGINE=cinematic`（強制）/ `BYOSAN_VISUAL_ENGINE=jizura`（強制JIZURA）。
画像生成の並列数: `BYOSAN_CINEMATIC_IMAGE_CONCURRENCY`（既定1・直列）、描画並列数: `BYOSAN_CINEMATIC_CONCURRENCY`（既定4）。

### 既存 run の音声から映像だけ作り直す
```bash
bun run src/scripts/render_cinematic_canvas.ts \
  --run runs/byosan_money/<run-id> \
  --plan path/to/cinematic_plan.json \
  --art-dir path/to/visual_art \
  --out path/to/visual_master_cinematic.mp4 \
  [--seconds 57.75] [--no-images] [--concurrency 6]
```
`--seconds` は冒頭の指定秒数だけ試し描きするプレビュー用。

## 検証と既知の制約
- 57秒デモ: `sandbox/longform_sa/demo_op.mp4`（163秒で描画、15.6MB）。「見た目」の比較用。
- フル尺は 30fps でおよそ実尺の 2〜3倍の描画時間（12コア/15GBで4並列の実測。並列数を上げると短縮可）。
- Remotion は既存依存で、追加インストールは不要。Chrome は `/usr/bin/google-chrome`。
- 画像生成は1枚あたり約40〜70秒（gpt-image-2・直列）。10枚でおよそ7〜10分。
- 実在人物の肖像に寄せない・文字を入れない、をプロンプト規約とする（`cinematic_demo_plan.json` 参照）。
- デフォルトの日次 run は plan が無ければ従来どおり JIZURA。自動プラン生成はまだ入れていない（plan は都度オーダーメイド）。
