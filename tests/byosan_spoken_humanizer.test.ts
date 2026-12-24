import { describe, expect, test } from "bun:test";
import {
	detectSourceNameFindings,
	detectSpeakableFindings,
	forecastStatementSupported,
	publicCopyCodes,
	repairNarration,
	speakableCodes,
} from "../src/domain/byosan/spoken_humanizer.js";

const verifiedForecast = [
	{
		status: "verified",
		claim: "AI向けMLCCの供給不足は2027年上期まで続く見込み",
	},
];

describe("Byosan humanizer detects quality rules without stopping", () => {
	test("flags speaker labels, headline fragments and source-document voice", () => {
		expect(speakableCodes("青山龍星：決めた日に買う。")).toContain(
			"speaker_label_in_spoken_text",
		);
		expect(speakableCodes("売上高、前年同期比で倍になった。")).toContain(
			"headline_fragment_in_narration",
		);
		expect(speakableCodes("資料によると、売上高は増えた。")).toContain(
			"source_name_in_narration",
		);
	});

	test("does not flag a concise statement that a signal does not guarantee a bottom", () => {
		expect(
			speakableCodes(
				"恐怖の急上昇は底値の保証ではなく、売りが極端になった局面を示す逆張りの手掛かりとして回収する。",
			),
		).toEqual([]);
	});

	test("reports every finding with its code and field, and never throws", () => {
		const findings = detectSpeakableFindings("headline", [
			{ index: 3, text: "記事のtodayまでに株価が7.1％上昇しました。" },
			{ index: 4, text: "景気後退ではなく、株価評価の変化です。" },
		]);
		expect(findings).toEqual([
			expect.objectContaining({
				field: "headline",
				index: 3,
				code: "source_name_in_narration",
				action: "recorded_only",
				after: null,
			}),
		]);
	});

	test("records a publisher name that appears in public copy", () => {
		const findings = detectSourceNameFindings(
			"description",
			[{ index: 0, text: "Yardeniは利益予想が強いと分析しています。" }],
			["Yardeni QuickTakes"],
		);
		expect(findings).toEqual([
			expect.objectContaining({
				code: "source_name_in_public_copy",
				detail: "Yardeni",
			}),
		]);
		expect(
			detectSourceNameFindings(
				"description",
				[{ index: 0, text: "EPS予想は上向いています。" }],
				["FactSet EPS"],
			),
		).toEqual([]);
	});
});

describe("Byosan humanizer repairs flagged narration", () => {
	test("rephrases a document attribution into the fact it introduces", () => {
		const repair = repairNarration(
			"資料によると、売上高は前年同期比で103%増だった。",
			[],
		);
		expect(repair).toEqual({
			codes: expect.arrayContaining(["source_name_in_narration"]),
			action: "rephrased",
			text: "売上高は前年同期比で103%増だった。",
		});
	});

	test("removes an unsupported forecast sentence and keeps the fact beside it", () => {
		const repair = repairNarration(
			"来期は増収が見込まれています。背景は在庫の減少です。",
			[],
		);
		expect(repair.codes).toEqual(["unsupported_forecast"]);
		expect(repair.action).toBe("removed_sentence");
		expect(repair.text).toBe("背景は在庫の減少です。");
	});

	test("keeps a forecast that a verified claim states with its time horizon", () => {
		const text =
			"AI向けMLCCの不足は広がり、2027年上期まで続くと見込まれています。";
		expect(repairNarration(text, verifiedForecast)).toEqual({
			codes: [],
			action: null,
			text,
		});
	});

	test("removes a hedge sentence and keeps the following fact", () => {
		const repair = repairNarration(
			"この比率が1.00を下回ることがあります。輸出額は前年を上回りました。",
			[],
		);
		expect(repair.action).toBe("removed_sentence");
		expect(repair.text).toBe("輸出額は前年を上回りました。");
	});

	test("reports no clean wording when the only sentence is a defensive excuse", () => {
		expect(repairNarration("ここから先は断定できません。", [])).toEqual({
			codes: ["footnote_or_excuse"],
			action: null,
			text: null,
		});
	});

	test("rejects a forecast phrase when only an unrelated claim shares its year", () => {
		expect(
			forecastStatementSupported(
				[
					{
						status: "verified",
						claim: "DRAM価格は2027年上期に下落へ転じる見込み",
					},
				],
				"AI向けMLCCの不足は広がり、2027年上期まで続くと見込まれています",
			),
		).toBe(false);
	});
});

describe("Byosan humanizer whole-copy checks", () => {
	const claims = [
		{ status: "verified", claim: "発表日は2026年12月1日" },
		{ status: "verified", claim: "説明会は2026年12月5日" },
	];

	test("records collapsed distinct dates", () => {
		expect(
			publicCopyCodes(
				claims,
				"",
				"2026年12月1日と2026年12月5日は同じ日として扱う。",
			),
		).toEqual(["collapsed_distinct_dates"]);
	});

	test("allows an unambiguous date antecedent", () => {
		expect(
			publicCopyCodes(
				claims,
				"",
				"2026年12月1日の発表。その日、株価は反応した。",
			),
		).toEqual([]);
	});

	test("records a dropped narrative interval named by the angle", () => {
		expect(
			publicCopyCodes(claims, "4日後の説明会", "日付が二つある。"),
		).toEqual(["dropped_narrative_interval"]);
	});
});
