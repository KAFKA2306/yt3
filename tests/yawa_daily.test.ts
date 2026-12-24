import { describe, expect, test } from "bun:test";
import {
	assertUnprivileged,
	buildDescription,
	capabilities,
	castReferencePath,
	flattenPerformances,
	loadYawaCast,
	loadYawaConfig,
	preparationAction,
	replaceYawaOpeningPerformances,
	ScriptDraftSchema,
	sanitizeSpokenText,
	shouldGenerateYawaImages,
	validateDraft,
	validateYawaTitleIntegrity,
	yawaAudit,
	yawaOpeningHookFindings,
} from "../src/domain/yawa_daily.js";

const config = loadYawaConfig(process.cwd());
const tools = capabilities(config);

function draft(overrides: Record<string, unknown> = {}) {
	return ScriptDraftSchema.parse({
		title: "雨音の修理工房",
		description: "閉店後の工房で、二人が小さな音の正体を探す。",
		tags: ["ASMR", "音声ドラマ"],
		voices: [{ id: "worker", character_id: "haruka" }],
		performances: [
			{
				voice_id: "worker",
				text: "この音、さっきと少し違うね。",
				acting: "気づきに弾みをつける",
			},
		],
		cover_prompt: "雨の工房で小さな時計を調べる成人二人。",
		thumbnail_prompt: "時計の内部を覗き込む二人の手元。",
		production: {
			tts_backend: config.tts.backend,
			image_tool: "codex-imagegen",
			order: ["image", "audio"],
			motion: {
				zoom_start: 1,
				zoom_end: 1.12,
				x_start: 0.4,
				x_end: 0.6,
				y_start: 0.5,
				y_end: 0.5,
			},
		},
		...overrides,
	});
}

describe("Yawa creative handoff", () => {
	test("loads open-ended creative guidance separately from runtime settings", () => {
		expect(Object.keys(config.creative).length).toBeGreaterThan(0);
		expect(["cpu", "cuda"]).toContain(config.tts.device);
	});

	test("accepts flat performances and an independently chosen chapter structure", () => {
		expect(draft().performances).toHaveLength(1);
		const chapterDraft = draft({
			performances: undefined,
			chapters: [
				{
					name: "時計の裏側",
					performances: [
						{ voice_id: "worker", text: "歯車がひとつ、逆向きに回っている。" },
					],
				},
			],
		});
		expect(chapterDraft.chapters?.[0]?.name).toBe("時計の裏側");
		const mixedDraft = draft({
			chapters: [
				{ performances: [{ voice_id: "worker", text: "章の中の台詞。" }] },
			],
		});
		expect(flattenPerformances(mixedDraft)).toHaveLength(2);
	});

	test("does not impose story patterns or segment character limits", () => {
		const longPerformance = { voice_id: "worker", text: "あ".repeat(300) };
		const value = draft({
			title: "深海の図書館",
			performances: [
				{
					voice_id: "worker",
					text: "この本、なぜ最後の一頁だけ濡れているの？",
				},
				longPerformance,
			],
		});
		expect(validateDraft(value, config, tools)).toEqual([]);
	});

	test("requires TTS but allows image generation to be omitted", () => {
		expect(
			validateDraft(draft({ title: "x".repeat(101) }), config, tools),
		).toContain("title exceeds YouTube's 100-character limit");
		const noImages = draft({
			cover_prompt: undefined,
			thumbnail_prompt: undefined,
			production: { tts_backend: config.tts.backend },
		});
		expect(
			validateDraft(noImages, config, { tts: tools.tts, images: [] }),
		).toEqual([]);
	});
});

describe("Yawa TTS handoff", () => {
	test("pins the default to v5 INT8 and uses the fixed cast reference", () => {
		expect(config.tts.backend).toBe("irodori-v5-small-int8");
		const backend = config.tts.backends[config.tts.backend];
		if (!backend) throw new Error("default Yawa TTS backend is missing");
		expect(backend.checkpoint).toBe(
			"Aratako/Irodori-TTS-v5-Small-Quantized/int8-weight-only",
		);
		expect(backend.revision).toBe("7d55569c9b1c54fc2713a4cf93e8d7d21187b3f1");
		expect(backend.codec_revision).toBe(
			"47376ee24834d7a05a48ebabfe3cde29b3c5e214",
		);
		expect(backend.steps).toBe(40);
		expect(castReferencePath(process.cwd(), "haruka")).toEndWith(
			"data/state/yawa/references/haruka.wav",
		);
		expect(() =>
			ScriptDraftSchema.parse({
				...draft(),
				voices: [{ id: "worker", caption: "明るい声" }],
			}),
		).toThrow();
	});
});

describe("Yawa technical completion", () => {
	test("never regenerates a verified publication", () => {
		expect(preparationAction({ publishVerified: true })).toBe("skip_verified");
		expect(preparationAction({ publishVerified: false })).toBe("prepare");
	});

	test("keeps the independent audit limited to playable deliverables", () => {
		const audit = yawaAudit(
			{
				audioSeconds: 240,
				videoSeconds: 240.5,
				metadataValid: true,
			},
			config,
		);
		expect(Object.values(audit).every((item) => item.status === "PASS")).toBe(
			true,
		);
		expect(Object.keys(audit)).not.toContain("creative_similarity");
	});

	test("refuses root execution", () => {
		expect(() => assertUnprivileged(0, [])).toThrow("must not run as root");
	});
});

test("metadata retains factual disclosures without fixed creative title or lead", () => {
	const text = buildDescription(draft(), config);
	expect(text).toContain(config.metadata.ai_disclosure);
	expect(text).toContain(config.metadata.rights_declaration);
	expect(text).not.toContain("再生時間:");
});

describe("Yawa fixed cast and thumbnail defaults", () => {
	test("loads the canonical 3-character cast roster with visual and voice identities", () => {
		const cast = loadYawaCast(process.cwd());
		expect(cast.characters.map((c) => c.id)).toEqual([
			"haruka",
			"shizuku",
			"nao",
		]);
		for (const c of cast.characters) {
			expect(c.visual_identity.length).toBeGreaterThan(20);
			expect(c.voice_caption.length).toBeGreaterThan(10);
			expect(c.episode_genres.length).toBeGreaterThanOrEqual(2);
		}
	});

	test("resolves safe persistent per-character reference paths", () => {
		expect(castReferencePath("/repo", "haruka")).toBe(
			"/repo/data/state/yawa/references/haruka.wav",
		);
		expect(() => castReferencePath("/repo", "../escape")).toThrow(
			"invalid yawa character id",
		);
	});

	test("enables character thumbnail generation by default unless explicitly disabled", () => {
		expect(shouldGenerateYawaImages({})).toBe(true);
		expect(shouldGenerateYawaImages({ YAWA_GENERATE_IMAGES: "1" })).toBe(true);
		expect(shouldGenerateYawaImages({ YAWA_GENERATE_IMAGES: "0" })).toBe(false);
		expect(shouldGenerateYawaImages({ YAWA_GENERATE_IMAGES: "false" })).toBe(
			false,
		);
	});

	test("rejects meta-commentary titles and wrong-cast titles (adjudicate counterexamples)", () => {
		const cast = loadYawaCast(process.cwd());
		expect(
			validateYawaTitleIntegrity("Title Review Completed", ["nao"], cast)
				.length,
		).toBeGreaterThan(0);
		expect(
			validateYawaTitleIntegrity(
				"月島なおと味わう珈琲と、三枚目のしおりに宿る記憶",
				["shizuku"],
				cast,
			).length,
		).toBeGreaterThan(0);
		expect(
			validateYawaTitleIntegrity(
				"白瀬しずく先輩と迎える、古本喫茶『夜話』の夜明け",
				["nao"],
				cast,
			).length,
		).toBeGreaterThan(0);
		expect(
			validateYawaTitleIntegrity(
				"夜話の欠けたしおり 第一話：雨の夜の珈琲と、宛名のない押し花",
				["nao"],
				cast,
			),
		).toEqual([]);
		expect(
			validateYawaTitleIntegrity(
				"日向はるかと白瀬しずく、街灯の下の待ち合わせ",
				["haruka", "shizuku"],
				cast,
			),
		).toEqual([]);
	});

	test("strips stage/narration tags like 【語り】 before TTS synthesis and accepts structured narration kind", () => {
		expect(
			sanitizeSpokenText("【語り】街が眠りから覚めるには、まだ少し早い時刻。"),
		).toBe("街が眠りから覚めるには、まだ少し早い時刻。");
		expect(
			sanitizeSpokenText("[SE:雨音] 「またあとで読もう」って思ったんだね。"),
		).toBe("「またあとで読もう」って思ったんだね。");
		expect(
			sanitizeSpokenText("[warm, conversational] 返事はあとで大丈夫。"),
		).toBe("[warm, conversational] 返事はあとで大丈夫。");
		const narDraft = draft({
			performances: [
				{
					voice_id: "worker",
					kind: "narration",
					text: "街が眠りから覚めるには、まだ少し早い時刻。",
				},
			],
		});
		expect(narDraft.performances?.[0]?.kind).toBe("narration");
	});

	test("requires an immediate situation or mystery instead of a greeting", () => {
		expect(yawaOpeningHookFindings(draft())).toEqual([]);
		const concreteMystery = draft({
			performances: [
				{
					voice_id: "worker",
					text: "閉店したのに、奥の本棚からページをめくる音がする。",
				},
				{ voice_id: "worker", text: "さっき鍵をかけたはずなのに。" },
			],
		});
		expect(yawaOpeningHookFindings(concreteMystery)).toEqual([]);
		const greeting = draft({
			performances: [
				{ voice_id: "worker", text: "こんばんは、お疲れさま。" },
				{ voice_id: "worker", text: "テーブルに湯気が立っているよ。" },
			],
		});
		expect(yawaOpeningHookFindings(greeting)).toEqual([
			"opening hook starts with a greeting instead of the situation",
			"opening hook lacks an immediate situation or mystery in its first two performances",
		]);
	});

	test("records a weak opening as a quality finding without rejecting the draft", () => {
		const greeting = draft({
			performances: [
				{ voice_id: "worker", text: "こんばんは、お疲れさま。" },
				{ voice_id: "worker", text: "テーブルに湯気が立っているよ。" },
			],
		});
		expect(validateDraft(greeting, config, tools)).toEqual([]);
		expect(yawaOpeningHookFindings(greeting)).toHaveLength(2);
	});

	test("still rejects a draft with no first spoken performance as structural", () => {
		const empty = draft({
			performances: [{ voice_id: "worker", text: "   " }],
		});
		expect(validateDraft(empty, config, tools)).toEqual([
			"draft has no first spoken performance",
		]);
		expect(yawaOpeningHookFindings(empty)).toEqual([]);
	});

	test("repairs only the first two performance texts and acting", () => {
		const original = draft({
			performances: [
				{ voice_id: "worker", text: "こんばんは。", acting: "soft" },
				{ voice_id: "worker", text: "雨が降ってるね。" },
				{ voice_id: "worker", text: "この時計、止まったままだ。" },
			],
		});
		const repaired = replaceYawaOpeningPerformances(original, [
			{
				text: "この鍵、閉めたはずなのにまた開いてる。",
				acting: "quiet surprise",
			},
			{ text: "奥の本棚から、ページをめくる音もする。" },
		]);
		expect(
			repaired.performances?.map((performance) => performance.text),
		).toEqual([
			"この鍵、閉めたはずなのにまた開いてる。",
			"奥の本棚から、ページをめくる音もする。",
			"この時計、止まったままだ。",
		]);
		expect(repaired.performances?.[0]).toMatchObject({
			voice_id: "worker",
			acting: "quiet surprise",
		});
		expect(yawaOpeningHookFindings(repaired)).toEqual([]);
		expect(() => replaceYawaOpeningPerformances(original, [])).toThrow(
			"exactly two",
		);
		const shortOpening = draft({
			performances: [{ voice_id: "worker", text: "こんばんは。" }],
		});
		const expanded = replaceYawaOpeningPerformances(shortOpening, [
			{ text: "この鍵、閉めたはずなのにまた開いてる。" },
			{ text: "奥の本棚からページをめくる音がする。" },
		]);
		expect(
			flattenPerformances(expanded).map((performance) => performance.text),
		).toEqual([
			"この鍵、閉めたはずなのにまた開いてる。",
			"奥の本棚からページをめくる音がする。",
		]);
	});
});
