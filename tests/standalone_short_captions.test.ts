import { describe, expect, test } from "bun:test";
import {
	breakScore,
	standaloneBannerTopic,
	standalonePhrases,
} from "../src/domain/shorts.js";

const SENTENCES = [
	"2027年と2028年の生産能力のうち、50％を超える量が、長期契約で確保されている。",
	"歴史的にNANDはDRAMより約40倍安かった。生産ビット数は約25倍あった。",
	"顧客と合意した価格の範囲の中で、市況を反映する仕組みを導入した。",
	"SKhynixの第3四半期の資料にある一文です。",
];

/** Positions where a phrase boundary falls inside a token. */
function boundaryInsideToken(phrases: string[]): string[] {
	const problems: string[] = [];
	for (let i = 0; i + 1 < phrases.length; i++) {
		const before = Array.from(phrases[i] ?? "");
		const after = Array.from(phrases[i + 1] ?? "");
		const prev = before.at(-1) ?? "";
		const next = after[0] ?? "";
		if (/[0-9A-Za-z％%]/u.test(prev) && /[0-9A-Za-z年％%]/u.test(next))
			problems.push(`${prev}|${next}`);
	}
	return problems;
}

describe("standalone Short phrases", () => {
	test("keeps every phrase within one caption line and loses no characters", () => {
		for (const sentence of SENTENCES) {
			const phrases = standalonePhrases(sentence);
			for (const phrase of phrases)
				expect(Array.from(phrase).length).toBeLessThanOrEqual(14);
			expect(phrases.join("")).toBe(sentence);
		}
	});

	test("never splits a number from its unit or a Latin token", () => {
		for (const sentence of SENTENCES) {
			expect(boundaryInsideToken(standalonePhrases(sentence))).toEqual([]);
		}
	});

	test("breaks after punctuation when punctuation is available", () => {
		const phrases = standalonePhrases(
			"価格の範囲の中で、市況を反映する仕組みを導入した。",
		);
		expect(phrases[0]?.endsWith("、")).toBe(true);
	});

	test("does not split a verb stem from its okurigana when a particle break is available", () => {
		const phrases = standalonePhrases("銘柄の売買を勧めるものではありません。");
		expect(phrases[0]).toBe("銘柄の売買を");
		expect(phrases.join("")).toBe("銘柄の売買を勧めるものではありません。");
	});

	test("merges a tiny tail into the previous phrase when it fits", () => {
		const phrases = standalonePhrases("長期契約で確保されている。");
		expect(phrases.join("")).toBe("長期契約で確保されている。");
		expect(phrases.every((phrase) => Array.from(phrase).length >= 4)).toBe(
			true,
		);
	});
});

describe("breakScore", () => {
	test("scores boundaries inside numbers and Latin runs as unsafe", () => {
		const chars = Array.from("2028年");
		expect(breakScore(chars, 4)).toBe(0);
		const latin = Array.from("DRAMより");
		expect(breakScore(latin, 2)).toBe(0);
	});

	test("scores punctuation and kana-to-kanji boundaries as safe", () => {
		expect(breakScore(Array.from("価格、市況"), 3)).toBe(3);
		expect(breakScore(Array.from("範囲の幅"), 3)).toBe(2);
	});
});

describe("standalone banner topic", () => {
	test("breaks the S1 title after its comma, not inside the number", () => {
		expect(
			standaloneBannerTopic("営業利益83兆ウォンでも、価格は合意範囲内"),
		).toBe("営業利益83兆ウォンでも、\n価格は合意範囲内");
	});

	test("breaks the S2 title after its full stop, keeping 50％超 whole", () => {
		expect(
			standaloneBannerTopic("生産能力の50％超は契約済み。取り分は誰に？"),
		).toBe("生産能力の50％超は契約済み。\n取り分は誰に？");
	});

	test("keeps a short title on one line", () => {
		expect(standaloneBannerTopic("NAND 40倍")).toBe("NAND 40倍");
	});
});
