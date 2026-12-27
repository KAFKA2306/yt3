import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

describe("Yawa audio syndication boundary", () => {
	test("Yawa preparation does not syndicate audio before YouTube", () => {
		const source = read("src/scripts/yawa_daily.ts");
		expect(source).not.toMatch(/audio_syndication/);
		expect(source).not.toMatch(/syncRunIsolated|syncRun\b/);
	});

	test("the publish path syndicates audio after the YouTube run", () => {
		const source = read("src/scripts/publish_youtube.ts");
		const publishIndex = source.indexOf("new PublishAgent(store).run(state)");
		const syncIndex = source.indexOf("await syncRunIsolated(product");
		expect(publishIndex).toBeGreaterThan(-1);
		expect(syncIndex).toBeGreaterThan(publishIndex);
	});
});
