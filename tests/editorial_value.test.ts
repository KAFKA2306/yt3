import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import { byosanDeepDiveStructurePrompt } from "../src/domain/byosan/deep_dive_prompt.js";
import { auditEditorialValueText } from "../src/domain/editorial_value.js";
import { buildXCompanionPost } from "../src/domain/x_companion_post.js";

describe("self-contained editorial value", () => {
	test("detects payoff withholding and engagement bait", () => {
		for (const text of [
			"続きはリプ欄で",
			"詳細は固定リプを見て",
			"答えは最後まで見ないと分からない",
			"Full story in the replies",
		]) {
			expect(auditEditorialValueText(text)).not.toHaveLength(0);
		}
		expect(auditEditorialValueText("今夜、窓辺に小さな手紙が届いた。")).toEqual(
			[],
		);
	});

	test("keeps channel hooks compatible with Humanity and Yawa openings", () => {
		const humanity = fs.readFileSync(
			"config/domains/humanity_observatory.yaml",
			"utf8",
		);
		const yawa = fs.readFileSync("config/yawa/daily.yaml", "utf8");
		expect(humanity).toContain("冒頭30秒");
		expect(humanity).toContain("歌詞の手掛かり");
		expect(yawa).toContain("最初の2回の演技");
		expect(yawa).toContain("小さな謎");
		expect(yawa).toContain("聞きどころを後まで隠さない");
	});

	test("applies inline value requirements to all three metadata prompts", () => {
		const byosan = fs.readFileSync("config/domains/byosan_money.yaml", "utf8");
		const humanity = fs.readFileSync(
			"config/domains/humanity_observatory.yaml",
			"utf8",
		);
		const yawa = fs.readFileSync("config/yawa/daily.yaml", "utf8");
		for (const prompt of [byosan, humanity, yawa]) {
			expect(prompt).toContain("固定リプ");
			expect(prompt).toContain("答え");
		}
	});

	test("uses the four-block Byosan structure only for marked deep dives", () => {
		expect(byosanDeepDiveStructurePrompt("通常の日次テーマ")).toBe("");
		const prompt = byosanDeepDiveStructurePrompt("[深追い型] AI compute");
		for (const fragment of [
			"深追いした結論",
			"範囲境界",
			"1｜",
			"4｜",
			"会計上の歪み",
			"出典URL",
			"結論を覆す観測条件",
			"JST",
			"research gap",
		]) {
			expect(prompt).toContain(fragment);
		}
	});

	test("keeps the OpenAI/Anthropic/Oracle/Micron lead in a source-gated backlog", () => {
		const backlog = fs.readFileSync("docs/byosan/deep-dive-backlog.md", "utf8");
		for (const fragment of [
			"RESEARCH CANDIDATE",
			"UNVERIFIED owner-supplied leads",
			"2026-12-15 morning JST",
			"2026-12-18 06:30 JST",
			"FACT_SHEET",
			"1｜",
			"4｜",
		]) {
			expect(backlog).toContain(fragment);
		}
	});

	test("formats a complete X post with thesis, inline value and source URL", () => {
		const post = buildXCompanionPost({
			title: "AI利用量が増えても、支出は減る",
			description:
				"Rampの対象顧客では、11月27日までの週にトークン量が8.1%増え、支出は10.6%減った。これは価格低下を含む同社サンプルの変化で、各社売上の変化ではない。\n\n出典: https://ramp.com/data/ai-index",
		});
		expect(post).toContain("8.1%増え、支出は10.6%減った");
		expect(post).toContain("https://ramp.com/data/ai-index");
		expect(Array.from(post).length).toBeLessThanOrEqual(280);
	});

	test("refuses X posts without a source link or with withheld value", () => {
		expect(() =>
			buildXCompanionPost({ title: "結論", description: "要点だけ。" }),
		).toThrow("X_COMPANION_REQUIRES_TITLE_INLINE_VALUE_AND_SOURCE_LINK");
		expect(() =>
			buildXCompanionPost({
				title: "続きはリプ欄",
				description: "要点。\n\nhttps://example.com/source",
			}),
		).toThrow("EDITORIAL_VALUE_WITHHELD");
	});
});
