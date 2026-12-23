import { type CinematicPlan, CinematicPlanSchema } from "./schema.js";
import {
	CINEMATIC_BRAND_THEMES,
	type CinematicBrandId,
	type CinematicFormatId,
} from "./themes.js";

export type YawaAdapterInput = {
	title: string;
	subtitle?: string;
	episodeLabel?: string;
	quote?: string;
	speaker?: string;
	backgroundImageFile?: string;
	format?: CinematicFormatId;
};

/**
 * Converts a Yawa Archive episode metadata object (used by scripts/yawa_jizura.py)
 * into a Zod-validated CinematicPlan JSON. Leaves existing Python pipeline intact.
 */
export function buildYawaCinematicPlan(input: YawaAdapterInput): CinematicPlan {
	const theme = CINEMATIC_BRAND_THEMES.yawa;
	const images: CinematicPlan["images"] = {};
	let imageKey: string | undefined;
	if (input.backgroundImageFile) {
		imageKey = "yawa_bg";
		images[imageKey] = {
			file: input.backgroundImageFile,
			size: "1536x864",
			prompt: `Quiet nocturnal archive scene for ${input.title}, no text`,
		};
	}
	const scenes: CinematicPlan["scenes"] = [
		{
			id: "yawa_open",
			segment: 0,
			at: 0,
			template: "hero",
			tone: "dark",
			motion: "ken_burns",
			transition: "fade",
			image: imageKey,
			kicker: input.episodeLabel,
			title: input.title,
			subtitle: input.subtitle,
		},
	];
	if (input.quote) {
		scenes.push({
			id: "yawa_quote",
			segment: 0,
			at: 0.55,
			template: "quote",
			tone: "dark",
			motion: "ken_burns",
			transition: "fade",
			kicker: input.speaker,
			quote: input.quote,
			author: input.speaker,
		});
	}
	return CinematicPlanSchema.parse({
		schemaVersion: "byosan_cinematic_v1",
		brand: theme.displayName,
		themeId: "yawa",
		format: input.format ?? "landscape",
		chrome: {
			progressBar: theme.defaults.progressBar,
			showChapterLabel: theme.defaults.showChapterLabel,
			captionStyle:
				input.format === "shorts" ? "tiktok" : theme.defaults.captionStyle,
			showWaveform: theme.defaults.showWaveform,
		},
		images,
		scenes,
	});
}

export type HumanityAdapterInput = {
	title: string;
	subtitle?: string;
	kicker?: string;
	climaxLine?: string;
	backgroundImageFile?: string;
	bars?: number;
	format?: CinematicFormatId;
};

/**
 * Converts a Humanity Observatory music PV input (used by scripts/humanity_pv.py)
 * into a Zod-validated CinematicPlan JSON with audiogram + dynamic lyric captions.
 */
export function buildHumanityCinematicPlan(
	input: HumanityAdapterInput,
): CinematicPlan {
	const theme = CINEMATIC_BRAND_THEMES.humanity;
	const images: CinematicPlan["images"] = {};
	let imageKey: string | undefined;
	if (input.backgroundImageFile) {
		imageKey = "humanity_motif";
		images[imageKey] = {
			file: input.backgroundImageFile,
			size: "1536x864",
			prompt: `Poetic atmospheric visual motif for ${input.title}, no text`,
		};
	}
	const scenes: CinematicPlan["scenes"] = [
		{
			id: "hm_audiogram",
			segment: 0,
			at: 0,
			template: "audiogram",
			tone: "violet",
			motion: "spotlight",
			transition: "wipe",
			kicker: input.kicker ?? "ORIGINAL SONG",
			title: input.title,
			subtitle: input.subtitle,
			bars: input.bars ?? 36,
		},
	];
	if (input.climaxLine) {
		scenes.push({
			id: "hm_climax",
			segment: 0,
			at: 0.6,
			template: "quote",
			tone: "violet",
			motion: "ken_burns",
			transition: "fade",
			image: imageKey,
			kicker: "OBSERVATION",
			quote: input.climaxLine,
		});
	}
	return CinematicPlanSchema.parse({
		schemaVersion: "byosan_cinematic_v1",
		brand: theme.displayName,
		themeId: "humanity",
		format: input.format ?? "landscape",
		chrome: {
			progressBar: theme.defaults.progressBar,
			showChapterLabel: theme.defaults.showChapterLabel,
			captionStyle: "tiktok",
			showWaveform: true,
		},
		images,
		scenes,
	});
}

export type ShortsAdapterInput = {
	brandId: CinematicBrandId;
	title: string;
	subtitle?: string;
	kicker?: string;
	bars?: number;
};

/**
 * Converts a generic Shorts input (migration target from scripts/shorts_jizura.py)
 * into a 9:16 (1080x1920) CinematicPlan JSON with safe-zone-aware TikTok captions
 * and audiogram waveform overlay.
 */
export function buildShortsCinematicPlan(
	input: ShortsAdapterInput,
): CinematicPlan {
	const theme = CINEMATIC_BRAND_THEMES[input.brandId];
	return CinematicPlanSchema.parse({
		schemaVersion: "byosan_cinematic_v1",
		brand: theme.displayName,
		themeId: input.brandId,
		format: "shorts",
		chrome: {
			progressBar: "bar",
			showChapterLabel: false,
			captionStyle: "tiktok",
			showWaveform: true,
		},
		images: {},
		scenes: [
			{
				id: "shorts_main",
				segment: 0,
				at: 0,
				template: "audiogram",
				tone: theme.defaultTone,
				motion: theme.defaults.motion,
				transition: "fade",
				kicker: input.kicker,
				title: input.title,
				subtitle: input.subtitle,
				bars: input.bars ?? 24,
			},
		],
	});
}
