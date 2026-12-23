import { describe, expect, test } from "bun:test";
import {
	buildByosanThumbnailPrompt,
	buildByosanThumbnailVariantPrompts,
	DEFAULT_BYOSAN_THUMBNAIL_VARIANTS,
	resolveByosanThumbnailVariantPath,
} from "../src/domain/byosan/thumbnail.js";

const BASE_TEMPLATE =
	"Full-bleed editorial scene for {topic}. Strictly no text, letters, numerals, logos.";

describe("byosan thumbnail variants (opt-in Test & Compare)", () => {
	test("keeps legacy buildByosanThumbnailPrompt behavior intact", () => {
		expect(buildByosanThumbnailPrompt(BASE_TEMPLATE, "AI半導体")).toContain(
			"AI半導体",
		);
		expect(() => buildByosanThumbnailPrompt("no placeholder", "AI")).toThrow(
			"BYOSAN_THUMBNAIL_PROMPT_MISSING_TOPIC",
		);
	});

	test("generates 3 default variants with expected flags and brand palette", () => {
		const variants = buildByosanThumbnailVariantPrompts({
			topic: "AI相場の期待と現実",
			baseTemplate: BASE_TEMPLATE,
			numberHook: "利益増なのに67%下落？",
			emotionKeyword: "逆転",
		});

		expect(variants.map((v) => v.variantId)).toEqual([
			...DEFAULT_BYOSAN_THUMBNAIL_VARIANTS,
		]);
		const [a, b, c] = variants;
		expect(a?.hasText).toBe(true);
		expect(a?.prompt).toContain("#F7F5EF");
		expect(a?.prompt).toContain("#7BA7E1");
		expect(a?.prompt).toContain("NO dark navy");
		expect(a?.prompt).toContain("利益増なのに67%下落？");
		expect(a?.testHypothesis.length).toBeGreaterThan(0);

		expect(b?.hasText).toBe(true);
		expect(b?.prompt).toContain("#F7F5EF");
		expect(b?.prompt).toContain("#7BA7E1");
		expect(b?.prompt).toContain("NO dark navy");
		expect(b?.prompt).toContain("逆転");
		expect(b?.testHypothesis.length).toBeGreaterThan(0);

		expect(c?.hasText).toBe(false);
		expect(c?.prompt).toBe(
			buildByosanThumbnailPrompt(BASE_TEMPLATE, "AI相場の期待と現実"),
		);
		expect(c?.prompt).toContain("no text, letters, numerals, logos");
	});

	test("fails fast when baseTemplate omits {topic}", () => {
		expect(() =>
			buildByosanThumbnailVariantPrompts({
				topic: "半導体",
				baseTemplate: "missing topic placeholder",
			}),
		).toThrow("BYOSAN_THUMBNAIL_PROMPT_MISSING_TOPIC");
	});

	test("resolves deterministic variant output paths", () => {
		expect(
			resolveByosanThumbnailVariantPath("/tmp/out", "A_number_contrast"),
		).toBe("/tmp/out/thumbnail_variant_A.png");
		expect(
			resolveByosanThumbnailVariantPath("/tmp/out", "B_emotion_keyword", "jpg"),
		).toBe("/tmp/out/thumbnail_variant_B.jpg");
		expect(
			resolveByosanThumbnailVariantPath("/tmp/out", "C_image_only_control"),
		).toBe("/tmp/out/thumbnail_variant_C.png");
	});
});
