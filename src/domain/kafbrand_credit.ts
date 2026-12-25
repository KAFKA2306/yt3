// kafbrand の声（chibi-tts-torano）で音声を生成した動画の説明文に付ける、Apache-2.0 のクレジット表記。
// 権利台帳（kafbrand）の求めに従い、文言は改変せず末尾に 1 行だけ置く。
export const KAFBRAND_VOICE_CREDIT =
	"Generated with chibi-tts-torano (Apache-2.0)";

// 既に表記がある説明文へ二重に付けないため、冪等に末尾へ追加する。
export function withKafbrandVoiceCredit(description: string): string {
	const body = description.trimEnd();
	return body.endsWith(KAFBRAND_VOICE_CREDIT)
		? body
		: `${body}\n\n${KAFBRAND_VOICE_CREDIT}`;
}
