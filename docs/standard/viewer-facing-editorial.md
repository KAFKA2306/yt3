---
type: "policy"
title: "Viewer-facing editorial rules"
description: "Shared production rules that keep internal research notes out of public scripts and reuse evidence and visual references."
tags:
  - yt3/editorial
  - yt3/production
---

# Viewer-facing editorial rules

制作プロンプトでは、選んだチャンネルの `MISSION.md` と合わせて毎回適用する。

## Public script

- 視聴者の問い、発見、比較条件、答えを優先し、対象や指標には正式名称を使う。
- 調査状況、確認メモ、資料間の不一致、不採用候補、制作上の留保、内部判断は制作記録に残す。「未確認」「資料が不一致」などの作業注釈を、視聴者向けの台詞・タイトル・概要・図中テキストへ出さない。
- 提供された根拠が支える主張だけを公開文に使う。資料間で不一致がある、または裏付けがない主張は公開文から外し、不一致と採否判断を内部記録に残す。
- 図中テキストは理解に必要なラベルに絞る。静かな字幕、読みやすい背景、明快な図解、ブランド既存キャラクター、正規の声を優先する。
- 既存の根拠と図素材は安定したIDと出典リンクで再利用する。IDを作り足したり、未確認の参照を確認済みと示したりしない。

## Evidence handoff

制作タスクが外部のテーマ・主張レコードを受け取ったら、所有元の vault または database への参照として扱う。レコードID、主張と確認状態、一次資料URL、取得日、計測条件、図素材ID、ブランド、公開動画ID/URL、次回再利用の入口を制作記録に保持する。欠損値は未確認のまま欠損として保ち、外部レコードをこのrepoへ複製しない。所有者から実在を確認できない外部dbtモデルをあるものとして扱わない。

所有元と更新経路は外部repoの索引に従う。この文書はYT3制作での参照方法だけを定める。
