# ADR-0046: Yawa Irodori-TTS v5 INT8 default

## Status

Yawa's default is the already measured Irodori-TTS v5 Small INT8 weight-only checkpoint. This changes the configured backend only; the fixed Haruka reference, Style Caption, prompt/style text, output format, one-shot GPU-exclusive runtime, and surrounding publishing path remain unchanged. It does not establish a quality advantage over MF.

## Decision

- Default production uses `Aratako/Irodori-TTS-v5-Small-Quantized/int8-weight-only`, revision `7d55569c9b1c54fc2713a4cf93e8d7d21187b3f1`, BF16 inference on supported CUDA devices, and 40 RF steps.
- The former MF configuration remains registered as an available backend: `Aratako/Irodori-TTS-v5-Small-MF`, revision `add78d8687cf8b99808ca79adf2212e1c3ee2aa6`, 4 steps.
- 両方で同じDACVAE codec revision `47376ee24834d7a05a48ebabfe3cde29b3c5e214` を使う。モデルは一括生成時だけロードし、常駐TTSサービスは作らない。
- Yawa本番はキャスト専用参照音声とStyle Captionを使い、固定キャストの声の同一性を保つ。Voice Captionは参照音声と同時指定できないため、探索時だけ使う。
- 探索軸は `docs/yawa/voice-preferences.md` に置く。ownerが聴いて選ぶまで、候補を固定キャストへ反映しない。
- 既存のGPU排他ゲートを維持する。空きVRAM 9,000 MiBは admission guard であり、必要最小VRAMの実測値ではない。

## Evidence and limits

- v5 Small-MF公式評価（FP32、5 seed）では、40-step RFに対して、漢字読み正解率94.72%対95.09%、JVS約30秒参照でのCAM++話者一致率98.64%対99.60%。4-stepで近い数値を保ち、40-stepより推論評価回数が少ない。公式カードはMeanFlowの音声品質が40-step RFに及ばない場合もあると記載する。
- INT8 quantization card reports 1,356 MiB weights and recommends the variant for general use. CUDA audio generation was confirmed; no controlled output-quality benchmark against MF was performed.
- RTX 3060 INT8 audition run generated 12 short voice candidates (48 kHz mono, 4.96–5.60 seconds each). Initial download/load took 219.01 seconds; 12 generations took 29.6 seconds. Peak observed GPU memory was 4,732 MiB; it returned to 1,310 MiB afterward, and `local-llm.service` remained inactive.
- This evidence establishes short-candidate generation and resource behavior only. Human listening evaluation, same-text MF comparison, and long-form Yawa batch timing, peak VRAM, and quality remain unevaluated. Model and codec licenses/usage terms must be reviewed for the intended production use; no licensing conclusion is made here.
- WSLではPyTorch 2.10.0+cu128、torchao 0.16.0、CUDA compute capability 8.6、BF16演算を確認した。

## Sources

- [v5 Small-MF model card](https://huggingface.co/Aratako/Irodori-TTS-v5-Small-MF)
- [v5 Small quantization model card](https://huggingface.co/Aratako/Irodori-TTS-v5-Small-Quantized)
- [Official inference and control guide](https://github.com/Aratako/Irodori-TTS/blob/main/README.md)
