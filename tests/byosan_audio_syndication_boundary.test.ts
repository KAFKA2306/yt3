import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

// Issue #559: byosan production (prepare / interactive) must not push audio to the
// public podcast feed or GitHub release assets. Syndication belongs only to the
// publish path, after YouTube publication has been verified.
const root = path.resolve(import.meta.dir, "..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

describe("byosan audio syndication boundary", () => {
	test("byosan production never syndicates audio", () => {
		const source = read("src/scripts/byosan_daily.ts");
		expect(source).not.toMatch(/audio_syndication/);
		expect(source).not.toMatch(/syncRunIsolated|syncRun\b/);
	});

	test("publish path still syndicates byosan audio after YouTube publication", () => {
		const source = read("src/scripts/publish_youtube.ts");
		const publishIndex = source.indexOf("publishRequiredPublicShort(");
		const syncIndex = source.indexOf("await syncRunIsolated(product");
		expect(publishIndex).toBeGreaterThan(-1);
		expect(syncIndex).toBeGreaterThan(publishIndex);
	});
});
