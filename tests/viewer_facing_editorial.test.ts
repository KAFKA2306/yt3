import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { viewerFacingEditorialPrompt } from "../src/domain/viewer_facing_editorial.js";

describe("viewer facing editorial prompt", () => {
	test("loads shared rules and the selected brand mission offline", () => {
		const byosan = viewerFacingEditorialPrompt("byosan");
		const yawa = viewerFacingEditorialPrompt("yawa");

		expect(byosan).toContain("資料間の不一致");
		expect(byosan).toContain("秒算マネー");
		expect(byosan).toContain("青山龍星");
		expect(yawa).toContain("資料間の不一致");
		expect(yawa).toContain("夜話アーカイブ");
		expect(yawa).toContain("固定キャスト");
	});

	test("keeps Item 493 values explicitly unverified in a reference-only sample", () => {
		const sample = JSON.parse(
			readFileSync("outputs/item-497/reference-handoff-sample.json", "utf8"),
		) as {
			sample_only: boolean;
			claims: Array<{
				status: string;
				primary_source_url: string | null;
				retrieved_at: string | null;
				measurement_conditions: string | null;
			}>;
			usage_rule: string;
		};

		expect(sample.sample_only).toBe(true);
		expect(sample.claims).toHaveLength(2);
		for (const claim of sample.claims) {
			expect(claim.status).toBe("UNVERIFIED");
			expect(claim.primary_source_url).toBeNull();
			expect(claim.retrieved_at).toBeNull();
			expect(claim.measurement_conditions).toBeNull();
		}
		expect(sample.usage_rule).toContain("Do not use these claims");
	});
});
