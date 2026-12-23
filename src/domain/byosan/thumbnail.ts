import { spawnSync } from "node:child_process";
import path from "node:path";
import fs from "fs-extra";
import sharp from "sharp";

export type ThumbnailConfig = {
	imagegen: { size: string; prompt: string };
	jpeg_quality: number;
	jpeg_chroma_subsampling: "4:2:0" | "4:4:4";
};

export type ByosanThumbnailVariantId =
	| "A_number_contrast"
	| "B_emotion_keyword"
	| "C_image_only_control";

export type ByosanThumbnailVariantPrompt = {
	variantId: ByosanThumbnailVariantId;
	label: string;
	hasText: boolean;
	prompt: string;
	testHypothesis: string;
};

export const DEFAULT_BYOSAN_THUMBNAIL_VARIANTS: readonly ByosanThumbnailVariantId[] =
	["A_number_contrast", "B_emotion_keyword", "C_image_only_control"];

const VARIANT_FILE_STEM: Record<ByosanThumbnailVariantId, string> = {
	A_number_contrast: "thumbnail_variant_A",
	B_emotion_keyword: "thumbnail_variant_B",
	C_image_only_control: "thumbnail_variant_C",
};

export function resolveByosanThumbnailVariantPath(
	dir: string,
	variantId: ByosanThumbnailVariantId,
	ext: "png" | "jpg" = "png",
): string {
	return path.join(dir, `${VARIANT_FILE_STEM[variantId]}.${ext}`);
}

export function buildByosanThumbnailVariantPrompts(input: {
	topic: string;
	baseTemplate: string;
	variants?: readonly ByosanThumbnailVariantId[];
	numberHook?: string;
	emotionKeyword?: string;
}): ByosanThumbnailVariantPrompt[] {
	const basePrompt = buildByosanThumbnailPrompt(
		input.baseTemplate,
		input.topic,
	);
	const selected = input.variants ?? DEFAULT_BYOSAN_THUMBNAIL_VARIANTS;
	const numberHook =
		input.numberHook?.trim() || `「${input.topic}」の決定的な数値対比`;
	const emotionKeyword = input.emotionKeyword?.trim() || "なぜ？";

	return selected.map((variantId): ByosanThumbnailVariantPrompt => {
		switch (variantId) {
			case "A_number_contrast":
				return {
					variantId,
					label: "A: 数値対比＋短語疑問",
					hasText: true,
					testHypothesis:
						"数値のコントラストと短い疑問語を重ねることで、モバイル一覧での即時理解とCTRが対照群（文字なし）を上回る。",
					prompt: [
						`YouTube thumbnail comparison variant A (with Japanese text overlay) for topic: ${input.topic}.`,
						"Color palette: warm ivory #F7F5EF background, sky blue #7BA7E1 highlights, deep ink #17233F typography, optional soft violet #B8A7E6 / muted amber #E8A23D accent. NO dark navy background.",
						`Text instruction: include bold, ultra-legible high-contrast Japanese text featuring numeric contrast and a short question hook (${numberHook}). Keep text concise (1-2 short lines), large enough to read instantly on a phone screen.`,
						"Visual composition: one concrete, forceful story-specific scene showing economic tension, clean uncluttered margin for the headline, zero watermarks or logos.",
					].join(" "),
				};
			case "B_emotion_keyword":
				return {
					variantId,
					label: "B: 対比＋1語キーワード",
					hasText: true,
					testHypothesis:
						"強い1語キーワードと対比構図を組み合わせることで、タイトルとの重複を避けつつ好奇心を喚起する。",
					prompt: [
						`YouTube thumbnail comparison variant B (with single focal keyword) for topic: ${input.topic}.`,
						"Color palette: warm ivory #F7F5EF background, sky blue #7BA7E1 accents, deep ink #17233F foreground. NO dark navy background.",
						`Text instruction: include exactly one large, bold high-contrast Japanese focal keyword (${emotionKeyword}) positioned cleanly beside a strong visual before/after or scale contrast. No sentences, no chart clutter, no logos.`,
						"Visual composition: editorial illustration style with clear focal hierarchy readable in one second on mobile.",
					].join(" "),
				};
			case "C_image_only_control":
				return {
					variantId,
					label: "C: 文字なし対照（現行）",
					hasText: false,
					testHypothesis:
						"現行の文字なし全面1枚絵（対照群）。動画タイトルで事実を伝え、絵の緊張感のみでクリックを誘う。",
					prompt: basePrompt,
				};
			default:
				throw new Error(
					`unknown byosan thumbnail variant: ${String(variantId)}`,
				);
		}
	});
}

export function buildByosanThumbnailPrompt(
	template: string,
	topic: string,
): string {
	if (!template.includes("{topic}")) {
		throw new Error("BYOSAN_THUMBNAIL_PROMPT_MISSING_TOPIC");
	}
	return template.replaceAll("{topic}", topic);
}

export function generateThumbnailArt(
	config: ThumbnailConfig,
	topic: string,
	refs: string[],
	outPath: string,
): void {
	const result = spawnSync(
		"codex-imagegen",
		[
			buildByosanThumbnailPrompt(config.imagegen.prompt, topic),
			outPath,
			"--size",
			config.imagegen.size,
			...refs.flatMap((ref) => ["--ref", ref]),
		],
		{ stdio: ["ignore", "inherit", "inherit"] },
	);
	if (result.status !== 0) {
		throw new Error(
			`BYOSAN_THUMBNAIL_IMAGEGEN_FAILED: status=${result.status}`,
		);
	}
}

async function writeThumbnailRenditions(input: {
	full: Buffer;
	fullPath: string;
	pngPath: string;
	jpgPath: string;
	thumbnailWidth: number;
	thumbnailHeight: number;
	pngCompression: number;
	config: ThumbnailConfig;
}): Promise<void> {
	await fs.writeFile(input.fullPath, input.full);
	const resized = sharp(input.full).resize(
		input.thumbnailWidth,
		input.thumbnailHeight,
	);
	await resized
		.clone()
		.png({ compressionLevel: input.pngCompression })
		.toFile(input.pngPath);
	await resized
		.clone()
		.jpeg({
			quality: input.config.jpeg_quality,
			chromaSubsampling: input.config.jpeg_chroma_subsampling,
		})
		.toFile(input.jpgPath);
}

export async function buildByosanThumbnailFiles(input: {
	topic: string;
	artPath: string;
	refs: string[];
	fullPath: string;
	pngPath: string;
	jpgPath: string;
	width: number;
	height: number;
	thumbnailWidth: number;
	thumbnailHeight: number;
	pngCompression: number;
	config: ThumbnailConfig;
}): Promise<void> {
	if (!(await fs.pathExists(input.artPath))) {
		await fs.ensureDir(path.dirname(input.artPath));
		generateThumbnailArt(input.config, input.topic, input.refs, input.artPath);
	}
	const full = await sharp(await fs.readFile(input.artPath))
		.resize(input.width, input.height, { fit: "cover", position: "centre" })
		.png()
		.toBuffer();
	await writeThumbnailRenditions({ ...input, full });
}
