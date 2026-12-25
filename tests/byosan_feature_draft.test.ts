import { describe, expect, test } from "bun:test";
import {
	featureDraftIssues,
	type Json,
	normalizeFeatureDraft,
	prepareFeatureDraftInput,
} from "../src/domain/byosan/feature_draft.js";

import { fixtureDraft, fixtureInput } from "./fixtures/byosan_draft.js";

const diagnostics = (draft: Json, input = fixtureInput()): string[] =>
	featureDraftIssues(draft, input).map(
		(issue) => `${issue.code}=${issue.details}`,
	);

const withText = (draft: Json, text: string): Json => {
	const [first, ...rest] = draft.segments as Json[];
	return { ...draft, segments: [{ ...first, text }, ...rest] };
};

describe("normalizeFeatureDraft corrects format-only errors", () => {
	test("does not rewrite an impossible date", () => {
		const draft = fixtureDraft();
		const result = normalizeFeatureDraft({
			...draft,
			packaging: {
				primaryClaimId: "claim_0",
				claimIds: ["claim_0"],
				freshness: { claimId: "claim_0", eventDate: "2026-02-30" },
			},
		});
		expect(
			result.corrections.filter(
				(correction) => correction.rule === "event_date",
			),
		).toEqual([]);
	});

	test("fills a too-short segment source from the first claim source", () => {
		const draft = fixtureDraft();
		const [first, ...rest] = draft.segments as Json[];
		const result = normalizeFeatureDraft({
			...draft,
			segments: [{ ...first, source: "", claimIds: ["claim_0"] }, ...rest],
		});
		expect(result.corrections.map((correction) => correction.rule)).toContain(
			"segment_source",
		);
	});
});

describe("diagnostics against the input articles", () => {
	test("a grounded draft has no findings", () => {
		expect(diagnostics(fixtureDraft())).toEqual([]);
	});

	test("a number absent from the articles is reported", () => {
		const issues = diagnostics(
			withText(
				fixtureDraft(),
				"利益が987654%も増えたのだ、という話を始めます。",
			),
		);
		expect(issues).toContain("unsourced_number=987654");
	});

	test("matches natural Japanese units against the source's numeric format", () => {
		const input = fixtureInput();
		const article = input.today[0];
		if (!article) throw new Error("fixture article is missing");
		article.body += " Payroll increased by 65,000 people.";
		const draft = fixtureDraft();
		expect(
			diagnostics({ ...draft, title: "雇用は6.5万人増" }, input).filter(
				(issue) => issue.startsWith("unsourced_number="),
			),
		).toEqual([]);
	});

	test("matches a quoted Japanese unit to the same source value", () => {
		const input = fixtureInput();
		const article = input.today[0];
		if (!article) throw new Error("fixture article is missing");
		article.body += " Payroll increased by 65,000 people.";
		const draft = fixtureDraft();
		const explanation = draft.explanation as Json & { figures: Json[] };
		const [figure, ...rest] = explanation.figures;
		expect(
			diagnostics(
				{
					...draft,
					explanation: {
						...explanation,
						figures: [
							{
								...figure,
								value: "6.5万人",
								quote: "Payroll increased by 65,000 people.",
							},
							...rest,
						],
					},
				},
				input,
			).filter((issue) => issue.startsWith("figure_not_grounded=")),
		).toEqual([]);
	});

	test("matches full-width typography in quoted numeric evidence", () => {
		const input = fixtureInput();
		const article = input.today[0];
		if (!article) throw new Error("fixture article is missing");
		article.body += " The inflation target is 2%.";
		const draft = fixtureDraft();
		const explanation = draft.explanation as Json & { figures: Json[] };
		const [figure, ...rest] = explanation.figures;
		expect(
			diagnostics(
				{
					...draft,
					explanation: {
						...explanation,
						figures: [
							{
								...figure,
								value: "２％",
								quote: "The inflation target is ２％.",
							},
							...rest,
						],
					},
				},
				input,
			).filter((issue) => issue.startsWith("figure_not_grounded=")),
		).toEqual([]);
	});

	test("a claim number absent from the articles is reported", () => {
		const draft = fixtureDraft();
		const [first, second, ...rest] = draft.claims as Json[];
		const issues = diagnostics({
			...draft,
			claims: [
				first,
				{ ...second, claim: "利益は777777ドルに達したと報告されている" },
				...rest,
			],
		});
		expect(issues).toContain("unsourced_number=777777");
	});

	test("a source URL outside the input is reported", () => {
		const draft = fixtureDraft();
		const [first, ...rest] = draft.sources as Json[];
		expect(
			diagnostics({
				...draft,
				sources: [{ ...first, url: "https://example.com/other" }, ...rest],
			}),
		).toContain("source_not_in_input=https://example.com/other");
	});

	test("a quote absent from the articles is reported", () => {
		const draft = fixtureDraft();
		const explanation = draft.explanation as Json & { figures: Json[] };
		const [figure, ...rest] = explanation.figures;
		expect(
			diagnostics({
				...draft,
				explanation: {
					...explanation,
					figures: [
						{ ...figure, quote: "47.4% in a sentence nobody wrote" },
						...rest,
					],
				},
			}),
		).toContain("figure_not_grounded=47.4%");
	});

	test("a published source is removed from the input and reported", () => {
		const input = fixtureInput();
		const first = input.today[0];
		if (!first) throw new Error("fixture article is missing");
		const published = new Set([first.url.replace(/\/+$/, "")]);
		const prepared = prepareFeatureDraftInput({
			...input,
			publishedUrls: published,
		});
		expect(prepared.today.map((article) => article.url)).not.toContain(
			first.url,
		);
		expect(diagnostics(fixtureDraft(), prepared)).toContain(
			`source_already_published=${first.url}`,
		);
	});
});

describe("prepareFeatureDraftInput without a current article", () => {
	const baselineArticle = () => {
		const [first] = fixtureInput().today;
		if (!first) throw new Error("fixture article is missing");
		return { ...first, url: "https://example.test/baseline-article" };
	};

	test("continues on baseline articles when no article is from today", () => {
		const baseline = baselineArticle();
		const prepared = prepareFeatureDraftInput({
			...fixtureInput(),
			today: [],
			baseline: [baseline],
		});
		expect(prepared.today).toEqual([]);
		expect(prepared.baseline.map((article) => article.url)).toEqual([
			baseline.url,
		]);
	});

	test("still stops when neither today nor baseline articles remain", () => {
		expect(() =>
			prepareFeatureDraftInput({ ...fixtureInput(), today: [], baseline: [] }),
		).toThrow(
			"BYOSAN_ANGLE_STOP: no unpublished articles in registered sources",
		);
	});

	test("drops baseline articles that were already published", () => {
		const baseline = baselineArticle();
		expect(() =>
			prepareFeatureDraftInput({
				...fixtureInput(),
				today: [],
				baseline: [baseline],
				publishedUrls: new Set([baseline.url]),
			}),
		).toThrow("BYOSAN_ANGLE_STOP");
	});
});
