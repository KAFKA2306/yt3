---
type: "reference"
title: "夜話アーカイブ 声の嗜好と演技基準"
description: "固定キャスト運用における聴き心地・演技の基準と息音演出の制約。"
tags:
  - yt3/yawa
  - yt3/voice
aliases:
  - "yawa-voice-preferences"
generated:
  by: "antigravity/gemini-4-neon-high"
  at: "2026-11-20T00:25:00Z"
---

# Yawa voice preference

2026-11-17 公開作（[https://youtu.be/0xLQdAiJYnQ](https://youtu.be/0xLQdAiJYnQ)）でオーナーが選出した 4 箇所の台詞は、夜話アーカイブ全体が目指す「聴き心地の基準」を示す。

## 演技と聴き心地の基準

- 会話として自然な近さ、柔らかな明瞭さ、親しい相手に向ける軽やかさ、語尾まで届く感情の動きを重視する。
- 愛情や親密さがある場面では、声色そのものの温かさと柔らかさ、声の距離・間・反応で表現する。
- 長く伸びる吸気や吐息、擦れた息音を句末の癖として加えない。息を吹きかける・吸い込む・吐き出す演出は台本にも `acting` にも書かない。

## 固定キャスト運用との統合

- キャストは [characters.json](characters.json) の 3 名（`haruka` / `shizuku` / `nao`）を正本とし、キャラクターごとに専用参照音声（`data/state/yawa/references/<character_id>.wav`）を永続利用して、エピソードをまたぐ声の一貫性を保つ。方針全体は [夜話アーカイブ Mission](MISSION.md) を参照。
- 一方で、同じキャスト内でもエピソードや場面ごとに `acting` で自然な感情の変化（軽快さ、照れ、落ち着き、安堵など）を作る。
- F0・共鳴・話速などの音響数値で合否を決めず、実際の聴取と YouTube 視聴者データで改善する。

## 声質探索プロファイル

Irodori-TTS v5 Small の Voice Caption / Style Caption で次の12項目を独立した探索軸として使う。Voice Caption は話者の声そのもの、Style Caption は発話の演技を指定する。本番は既存キャストの固定参照音声で声の同一性を保つため、Voice Caption はローカル試聴で新しい声を探索するときだけ使う。Voice Caption と参照音声は同時指定できない。

- **声の音色（Voice Caption）**: `nasal_clear`（明瞭な鼻声）、`nasal_sharp`（鋭く甘い鼻声）、`nasal_soft`（柔らかく甘い鼻声）、`clear_high`（高音・透明感）、`bright_anime`（明るいアニメ声）、`sweet_round`（丸く甘い声）、`intellectual`（知的で静かな声）、`synthetic_cute`（人工的でかわいい声）。
- **話し方（Style Caption）**: `melodic_ending`（旋律的な語尾）、`expressive_dynamic`（豊かな感情表現）、`playful_crooked`（個性的な抑揚）、`airy_whisper`（息混じりの囁き）。`airy_whisper` は声量と息の質感だけを控えめに変え、長い吸気・吐息・擦れ音を追加しない。

探索時は同じ短い台詞・同じ再生音量で比較する。Voice Caption軸は新しい話者の候補、Style Caption軸は話し方の候補として評価する。選択済みキャストの参照音声は維持し、ownerの聴取なしに新しい話者を固定キャストへ昇格させない。
