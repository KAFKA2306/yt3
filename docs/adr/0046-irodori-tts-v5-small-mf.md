# ADR-0046: Yawa の Irodori-TTS v5 Small-MF と INT8声質探索

## Status

Irodori-TTS v5 Small-MF をYawaの既定TTSとして維持する。INT8はVoice Captionによる声質探索用の候補として登録し、通常制作には昇格しない。量子化音声の品質比較と12候補の聴感評価が未完了のため、品質上の優位性は主張しない。

## Decision

- 通常制作は `Aratako/Irodori-TTS-v5-Small-MF` revision `add78d8687cf8b99808ca79adf2212e1c3ee2aa6`、4-step MeanFlowを使う。
- 声質探索は `Aratako/Irodori-TTS-v5-Small-Quantized/int8-weight-only` revision `7d55569c9b1c54fc2713a4cf93e8d7d21187b3f1`、BF16演算・40 RF stepsを使う。Voice Caption候補とStyle Caption候補を分離して試聴する。
- 両方で同じDACVAE codec revision `47376ee24834d7a05a48ebabfe3cde29b3c5e214` を使う。モデルは一括生成時だけロードし、常駐TTSサービスは作らない。
- Yawa本番はキャスト専用参照音声とStyle Captionを使い、固定キャストの声の同一性を保つ。Voice Captionは参照音声と同時指定できないため、探索時だけ使う。
- 探索軸は `docs/yawa/voice-preferences.md` に置く。ownerが聴いて選ぶまで、候補を固定キャストへ反映しない。
- 既存のGPU排他ゲートを維持する。空きVRAM 9,000 MiBは admission guard であり、必要最小VRAMの実測値ではない。

## Evidence and limits

- v5 Small-MF公式評価（FP32、5 seed）では、40-step RFに対して、漢字読み正解率94.72%対95.09%、JVS約30秒参照でのCAM++話者一致率98.64%対99.60%。4-stepで近い数値を保ち、40-stepより推論評価回数が少ない。公式カードはMeanFlowの音声品質が40-step RFに及ばない場合もあると記載する。
- INT8量子化カードは重み容量1,356 MiBを示し、一般用途向けvariantとして推奨する。CUDA推論で音声生成を確認している一方、量子化出力の品質ベンチマークは実施していない。
- RTX 3060上でINT8により12種類の短い声質候補を生成した。各WAVは48 kHz mono、4.96〜5.60秒。初回の取得・ロードは219.01秒、12件の生成は29.6秒。1秒間隔のGPU監視でピーク4,732 MiB、終了後1,310 MiBに戻り、`local-llm.service` はinactiveのままだった。
- この試行は声質候補の生成確認であり、12音声の人間による評価、MFとの同文比較、長尺Yawaバッチの時間・ピークVRAM・品質評価は含まない。
- WSLではPyTorch 2.10.0+cu128、torchao 0.16.0、CUDA compute capability 8.6、BF16演算を確認した。

## Sources

- [v5 Small-MF model card](https://huggingface.co/Aratako/Irodori-TTS-v5-Small-MF)
- [v5 Small quantization model card](https://huggingface.co/Aratako/Irodori-TTS-v5-Small-Quantized)
- [Official inference and control guide](https://github.com/Aratako/Irodori-TTS/blob/main/README.md)
