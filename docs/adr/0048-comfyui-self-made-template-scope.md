# 0048: ComfyUI 自前テンプレートの範囲と担当

## Status

- 状態: Accepted（範囲と担当の決定）。最初の一歩（Live2D 風テンプレート）の実装は kafbrand 側の別 worker に渡す。
- 未確認（UNVERIFIED）: VRAM の実測、各モデルのライセンス原典（model card / LICENSE）の確認。本 ADR の数値は検索結果の要約と計算による見積もりであり、実機では測っていない。
- 対象 Issue: #404 の完了条件（yt3 と kafbrand それぞれの ComfyUI ワークフローの範囲と担当を決める）。

## Context

- オーナーの好み（e4825 の記録）: 色はラムネ水色、白ベースの明るいパステル。本丸は「自分の手で選んで、次の変化が楽しみになる体験」。キャラは超明るく強く、中心にいる感じで大きい口。同じ自分のまま衣装を変える。意外さとして銀髪と、真顔で突拍子もないことが起きるギャップ。衣装は「正面はすっきり、振り向くとラムネ色の裏地が見える」仕掛け。素体登録後は、アバターと服を2クリックで切り替え、成功時だけ着せ替えアニメを入れる。音楽は 120〜160 BPM の四つ打ち・ユーロビート／レイヴ（ナレーターの声質とは別）。説明は具体的な場面から入り、「何と何を比べているか」が一目で分かる図にする。演出テンプレの羅列は不可。
- 色の正本: kafbrand `docs/color-system.md`（オーナー公式、2026-12-19 明言）は主役色をラムネ水色 `#A8DDF4` とし、白×主役色を基本とする。yt3 の映像標準 `docs/standard/kafka-visual-design-system-v1.md`（2026-11-08 の KAFKA SIGNAL）は主役色 `#7BA7E1`。両者は別の正本であり、yt3 側で採用する色は未決（後述の「オーナー判断事項」）。
- キャラクター・声・Live2D の正本は kafbrand（`README.md`: 声・キャラクター・ブランド・3Dモデル・Live2D の共通正本）。yt3 は公開と映像制作の正本。AGENTS.md により、ある product の作業が別 product の設定や資産を変えてはならない。kafbrand の正本を yt3 で複製しない（single source of truth）。
- 既存の候補（Soros / sui の回答、#404 に記録）: 画像 Z-Image-Turbo、動画 Wan 2.2 TI2V-5B、口パク Wan2.2-S2V または InfiniteTalk、音楽 ACE-Step 1.5、音声 Qwen3-TTS 0.6B または ComfyUI-VoxCPM。
- 実行環境: RTX 3060 12GB（WSL の ComfyUI、`~/ComfyUI`）。2026-12-25 01:41 時点で VRAM 8039MiB 使用、GPU 使用率 100%（別プロセス）。今は試作に使える空きが約 4GB しかない。

## Decision: 範囲と担当

| 形 | yt3 | kafbrand | 理由（好みとの対応） |
| --- | --- | --- | --- |
| Live2D 風 | 自前テンプレートは作らない。kafbrand の素体・服・口形を adapter 経由で使う | **自前テンプレートを作る（第一歩）**。担当: kafbrand の新 worker | 本丸（2クリックの着せ替え）、銀髪・大きい口・裏地の仕掛け、ラムネ色はいずれも kafbrand の正本（キャラ・色）に属する。kafbrand は Live2D を範囲に含む |
| ショート（縦型） | **作る（第二段）**。担当: yt3 の新 worker（後述）。既存の Shorts 経路（1080×1920）へ背景・動きの素材を供給 | 作らない。キャラの口形・表情は kafbrand から受ける | 縦型ショートは yt3 の公開経路に既にある（`docs/standard/kafka-visual-design-system-v1.md` の Shorts 領域）。Soros/sui の第一候補。ただし映像の色は yt3 側の色の判断待ち |
| 説明 | **自前テンプレートは作らない**。図は既存の決定的レンダラーで数値を描き、ComfyUI は場面の挿絵だけに使う | 作らない | 「何と何を比べているか一目で分かる図」は数値の正確さが要る。生成モデルは数値を保証できない。AGENTS.md は数値と出典の検証を求める |
| 面白系 | 作らない（今は）。kafbrand の用途が固まった後、Shorts 経路で受ける | **第三段で作る**。キャラの真顔のギャップ（表情・動きの正本）を kafbrand の用途プロファイルとして定義。担当: kafbrand の後続 worker | 「真顔で突拍子もないことが起きる」は、キャラの表情と動きの定義であり、正本は kafbrand。Live2D の素体が要る |

- 音楽（120〜160 BPM、四つ打ち・ユーロビート／レイヴ）は今回の4形の外。ACE-Step 1.5 の候補は、キャラ用の BGM として kafbrand の権利台帳に登録してから扱う。担当は未割当。
- 担当の分け方: 同じ workspace を二つの worker が触らない。yt3 側は本 ADR の PR を担当し、Shorts 実装は yt3 の新 worker を後から割り当てる（現在の yt3 の open PR #570 `feat/kafbrand-voice` は音声エンジンを変える作業で、Shorts の作業とは分ける）。kafbrand 側は、ローカルに checkout が無いため、新しい clone を作る worker が担当する。

## Live2D 風テンプレート: 最初の一歩（骨組み）

このテンプレートは kafbrand リポジトリに置く（本 PR では骨組みだけを書く。実装は kafbrand 側の worker）。

### 設計の要点

- 生成は2段に分ける。
  - **オフライン段（一度だけ）**: 素体（登録済み）から、衣装の候補（正面・振り向き時の裏地）を ComfyUI で作る。人が選び、レイヤーとして登録する。
  - **実行時（毎回）**: 生成は使わない。レイヤーの差し替えと着せ替えアニメだけを行う。2クリックの操作と、決定的な結果を両立させるため。
- 口パクは生成動画（S2V など）に頼らない。口形は、kafbrand `templates/canon/expression-viseme-map.template.yaml` に沿った口形差分（通常口・発見口。kafbrand `docs/canon-draft/identity-persona-draft.md` §6.1）を使う。S2V-14B は公式で 80GB VRAM とされ、この機材では動かない。

### 入力

| 名前 | 内容 | 管理 |
| --- | --- | --- |
| 素体 | 登録済みの立ち絵（正面）、権利台帳の asset ID を持つ | kafbrand `rights/`、`manifest` |
| 服の指示 | 正面はすっきり、振り向き時のみラムネ色 `#A8DDF4` の裏地が見える。マスクで領域を指定 | テンプレートの入力パラメータ |
| 口形の元 | 通常口と発見口の差分（口以外は動かさない） | kafbrand `canon/` の口形表 |
| seed・版 | 生成ごとに記録 | 来歴（`generated-audio-provenance` 相当の画像版） |

### 出力

- 正面レイヤー、振り向きレイヤー（裏地付き）、口形の差分。各々にマニフェストの行と権利台帳の行を付ける（kafbrand の AGENTS.md）。
- 来歴: モデル・版、seed、プロンプト、ワークフロー版、人手の修正、利用可否。

### ノードの役割（ComfyUI）

1. 読み込み: 素体の画像と服のマスク（`LoadImage` / `LoadImageMask`）。
2. モデル読み込み: 拡散モデル（Z-Image-Turbo）、テキストエンコーダ（Qwen 3 4B）、VAE（`ae.safetensors`）。
3. 生成: `CLIPTextEncode` → 素体を条件にした `KSampler`（Turbo 系の少ないステップ数）→ `VAEDecode`。
4. 合成: `ImageCompositeMasked` で、マスクの外側を素体のまま残す（顔・口・体は変えない）。
5. 保存: 画像と来歴（seed、版、ワークフロー版）を出力。

### VRAM の見積もり（UNVERIFIED、実測なし）

- 重み（計算）: 6B パラメータは bf16 で約 12GB、fp8 で約 6GB。テキストエンコーダ 4B は bf16 で約 8GB、fp8 で約 4GB。両方を同時に載せると、fp8 でも約 10GB＋VAE＋作業領域で、12GB には余裕が少ない。ComfyUI のオフロードで順に載せる前提が要る。
- 検索結果の VRAM 数字は食い違う（8GB（fp8）から 16GB 推奨まで）。公式 model card で確認する。
- 現在の機材は 8GB を別プロセスが使用中。試作は GPU の空き時間に限る。

### ライセンス確認項目（UNVERIFIED）

- Z-Image-Turbo: 検索結果は Apache 2.0 とするが、公式 model card（Tongyi-MAI/Z-Image-Turbo）と Comfy-Org の配布ページで確認する。
- テキストエンコーダ（Qwen 3 4B）と `ae.safetensors`: ライセンスは未確認。
- ComfyUI 本体の版と、使う custom node のライセンス: 未確認。custom node は使う前に一覧化する。
- 素体と服の素材: kafbrand `rights/` に登録が必要。登録が無い素材は使わない（kafbrand の Core rules 2）。

### 完了条件（kafbrand 側の worker 向け）

- 入力の素体1体で、正面・振り向き・口形の3種が出る。口以外は変わらない（マスクの外側が画素一致）。
- 各出力に来歴とライセンス行があり、`python scripts/validate_repo.py` が通る（kafbrand の CI）。
- GPU の空きがある時に1回、実機で動かし、VRAM のピークを記録する。

## Preference mapping

| 好みの項目 | 本 ADR での扱い |
| --- | --- |
| ラムネ水色、白ベースの明るいパステル | kafbrand の色の正本 `#A8DDF4` を使う（kafbrand 側）。yt3 側は未決（判断事項1） |
| 本丸: 自分で選んで次の変化が楽しみ | Live2D 風の2クリック着せ替えを第一歩にする |
| 超明るく強く、大きい口 | kafbrand の口形差分（発見口）で表す |
| 銀髪、真顔のギャップ | 面白系を第三段で作る。キャラの表情正本は kafbrand |
| 衣装の裏地の仕掛け | 振り向きレイヤーとして出力する |
| 2クリック操作、成功時だけアニメ | 実行時は生成を使わず、成功後のみ着せ替えアニメを流す |
| 音楽 120〜160 BPM | 今回の4形の外。BGM は権利確認後に別途 |
| 説明は具体場面から入り、比較が一目で分かる図 | 図は決定的レンダラーで作る。ComfyUI は挿絵のみ |
| 演出テンプレの羅列はNG | 形ごとに担当と入力・出力を決め、テンプレを増やさない |

## Not verified（確かめていないこと）

- VRAM の実測（全候補）。
- ライセンスの原典確認（全候補）。検索結果の要約のみ。
- Wan2.2 TI2V-5B の 8GB 動作（ComfyUI 公式ドキュメントの記述のみ。実測なし）。
- ACE-Step 1.5 の VRAM（README の記述のみ）。
- 音声候補（Qwen3-TTS 0.6B）のライセンス。kafbrand の音声は現在 `chibi-tts-torano`（仮）で、音声エンジンの置き換えは PR #570 で進行中。Qwen3-TTS は、その結論が出るまで採用しない。

## オーナー判断事項

1. yt3 側の映像の主役色: KAFKA SIGNAL（`#7BA7E1`、AGENTS.md の映像標準）を維持するか、ラムネ水色（`#A8DDF4`、kafbrand の色の正本）へ寄せるか。
2. 音声エンジン: kafbrand の仮の声（chibi-tts-torano）を維持するか、Qwen3-TTS を候補にするか（PR #570 の結論を待つ）。
3. 面白系の順番: 第三段のままでよいか。

## Consequences

- yt3 側の作業は、Shorts の素材供給だけに限る。Live2D 風の正本は kafbrand に一つだけ持つ。
- kafbrand 側の新しい worker は、kafbrand の clone を新しく作る。yt3 の workspace には触れない。
- 数値を含む図は、生成モデルに作らせない。
