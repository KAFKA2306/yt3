# ComfyUI と Anima の最新参照

正本: `config/comfyui/reference.json`（台帳）。チェック・更新: `src/scripts/comfyui_reference.ts`。

## 方針

- ComfyUI の checkout に独自 commit を置かない。`origin/master` を `git merge --ff-only` でのみ追従する。
- 独自 commit、未コミットの変更がある checkout は `blocked` とし、更新しない。
- Anima の workflow は、台帳に記録した sha256 と checkout・upstream のファイルを照合する。推測で版を書かない。

## 使い方

```sh
task comfyui:check -- --checkout=<ComfyUI の checkout>   # 読み取りのみ（remote-tracking の fetch のみ）
task comfyui:update -- --checkout=<dir>                  # 既定は dry run
task comfyui:update -- --checkout=<dir> --apply          # ff-only で更新し、台帳を書き換える
```

`YT3_COMFYUI_CHECKOUT` を設定すれば `--checkout` は省略できる。未指定なら止まる（既定の場所は仮定しない）。

終了コード: `0` current、`3` behind（upstream が進んでいるか、Anima の workflow が upstream で変わっている）、`1` blocked（独自 commit、dirty、台帳と不一致、欠落）。

`--apply` は GPU を使わず、ComfyUI のプロセスも止めない。ただし checkout のファイルを書き換えるため、実行中の ComfyUI を再起動するまでは旧版のまま動く。GPU 排他の実行中には行わない。

## 台帳の中身と出典（確認日 2026-12-28）

| 項目 | 値 | 出典 |
| --- | --- | --- |
| ComfyUI upstream | `https://github.com/comfyanonymous/ComfyUI.git` `master` | `git ls-remote` で head `f0c5e28f8d8e083bff003c144175964b94e40eaf` を確認 |
| ローカル checkout | `/home/kafka/ComfyUI`（WSL）、head `f9d2c10`、独自 commit 0、clean、upstream より 7 commit 遅れ | `task comfyui:check` の実行結果 |
| Anima 公式ドキュメント | https://docs.comfy.org/tutorials/image/anima/anima | Comfy 公式チュートリアル |
| Anima モデル元 | https://huggingface.co/circlestone-labs/Anima | Hugging Face（CircleStone Labs） |
| Anima workflow（台帳の 3 本） | `blueprints/Text to Image (Anima Base 1.0).json`、`Text to Image (Anima).json`、`Control to Image (Anima LLLite).json` | 上記 upstream の `blueprints/`。sha256 は台帳に記録済み |

## ローカルで見つかった実体（2026-12-28 の探索）

- WSL `/home/kafka` と `/mnt/m/win11projects`、`/mnt/m/ComfyUI` を `*anima*` と `*.safetensors` で検索。Anima の重み（`anima-preview3-base.safetensors` 等）、Anima の VAE・テキストエンコーダは **見つからなかった**。モデル本体は未取得であり、取得は GPU 排他の範囲外で、オーナーの指示を待つ。
- Anima の workflow JSON は、ComfyUI 本体 `blueprints/` の 3 本のほかに、pip 版テンプレート `comfyui_workflow_templates_json-0.1.132`（`/home/kafka/.cache/image2outfit-comfyui-pilot/venv/lib/python3.12/site-packages/comfyui_workflow_templates_json/templates/`）に `image_anima_base_v1.json`、`image_anima_preview.json`、`image_anima_lllite_{any_control_to_image,depth_control_to_image,image_inpainting}.json` がある。これは台帳の対象外（追従の正本は ComfyUI upstream の `blueprints/`）。
- `/mnt/m/win11projects` 配下に ComfyUI の独自 checkout や Anima 関連の資産は見つからなかった。`/mnt/m/win11projects/3d-github-watch/comfyui/` の 5 つの custom node（`ComfyUI-GGUF` ほか）は、いずれも `main` で独自 commit 0、clean。

## ライセンス（要確認）

Hugging Face の model card は `circlestone-labs-non-commercial-license` と記載している。収益化する yt3 での利用は **UNVERIFIED** であり、採用しない。商用利用の可否は、一次の license 原文で確認するまで判断しない。

## 未確認事項

- 上流の 7 commit のうち、Anima workflow 以外の変更内容は未確認。
- 台帳の sha256 は、ローカルの checkout から計算した値である。ローカルで実行した ComfyUI の動作は確認していない。
