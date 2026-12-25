import { describe, expect, test } from "bun:test";
import {
	KAFBRAND_VOICE_CREDIT,
	withKafbrandVoiceCredit,
} from "../src/domain/kafbrand_credit.js";

describe("withKafbrandVoiceCredit", () => {
	test("appends the credit line after one blank line, leaving the body unchanged", () => {
		expect(
			withKafbrandVoiceCredit("本文です。\n\n参照\nhttps://example.com"),
		).toBe(
			"本文です。\n\n参照\nhttps://example.com\n\nGenerated with chibi-tts-torano (Apache-2.0)",
		);
	});

	test("uses the exact credit wording", () => {
		expect(KAFBRAND_VOICE_CREDIT).toBe(
			"Generated with chibi-tts-torano (Apache-2.0)",
		);
	});

	test("does not add the credit twice", () => {
		const once = withKafbrandVoiceCredit("本文です。");
		expect(withKafbrandVoiceCredit(once)).toBe(once);
	});

	test("drops trailing whitespace before appending so the spacing is exact", () => {
		expect(withKafbrandVoiceCredit("本文です。\n")).toBe(
			"本文です。\n\nGenerated with chibi-tts-torano (Apache-2.0)",
		);
	});
});
