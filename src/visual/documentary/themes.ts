import type {
	CinematicCaptionStyle,
	CinematicMotionPreset,
	CinematicProgressStyle,
	CinematicTransitionPreset,
} from "./schema.js";

export type CinematicBrandId = "byosan" | "yawa" | "humanity";

export type CinematicFormatId = "landscape" | "shorts";

export type CinematicFormatSpec = {
	id: CinematicFormatId;
	width: number;
	height: number;
	safeArea: {
		top: number;
		right: number;
		bottom: number;
		left: number;
	};
};

export const CINEMATIC_FORMATS: Record<CinematicFormatId, CinematicFormatSpec> =
	{
		landscape: {
			id: "landscape",
			width: 1920,
			height: 1080,
			safeArea: {
				top: 56,
				right: 76,
				bottom: 34,
				left: 76,
			},
		},
		shorts: {
			id: "shorts",
			width: 1080,
			height: 1920,
			// Avoid YouTube Shorts top bar, right action rail, and bottom title/CTA area.
			safeArea: {
				top: 150,
				right: 136,
				bottom: 320,
				left: 64,
			},
		},
	};

export type CinematicBrandTheme = {
	id: CinematicBrandId;
	displayName: string;
	tagline: string;
	defaultTone: "light" | "warm" | "dark" | "violet";
	palette: {
		canvas: string;
		ink: string;
		soft: string;
		primary: string;
		secondary: string;
		accent: string;
		warning: string;
		progressGradient: string;
		captionBg: string;
		captionText: string;
		captionBorder: string;
		waveform: string;
	};
	defaults: {
		progressBar: CinematicProgressStyle;
		showChapterLabel: boolean;
		captionStyle: CinematicCaptionStyle;
		showWaveform: boolean;
		motion: CinematicMotionPreset;
		transition: CinematicTransitionPreset;
	};
};

/**
 * Brand themes aligned with config/design/foundation.tokens.json (KAFKA SIGNAL)
 * and config/domains/{byosan_money,yawa_archive,humanity_observatory}.yaml.
 * Shared core holds only visual styling and defaults; media, configs, and publish
 * state remain strictly separated per brand.
 */
export const CINEMATIC_BRAND_THEMES: Record<
	CinematicBrandId,
	CinematicBrandTheme
> = {
	byosan: {
		id: "byosan",
		displayName: "秒算マネー",
		tagline: "エディトリアル構造解説",
		defaultTone: "light",
		palette: {
			canvas: "#F7F5EF",
			ink: "#17233F",
			soft: "#3E4A66",
			primary: "#7BA7E1",
			secondary: "#B8A7E6",
			accent: "#F7B7C1",
			warning: "#FFD8A8",
			progressGradient: "linear-gradient(90deg,#7BA7E1,#B8A7E6,#E8A23D)",
			captionBg: "rgba(10,18,36,.80)",
			captionText: "#F8FBFF",
			captionBorder: "none",
			waveform: "#7BA7E1",
		},
		defaults: {
			progressBar: "chapters",
			showChapterLabel: true,
			captionStyle: "classic",
			showWaveform: false,
			motion: "ken_burns",
			transition: "slide",
		},
	},
	yawa: {
		id: "yawa",
		displayName: "夜話アーカイブ",
		tagline: "静かなシチュエーションボイス劇",
		defaultTone: "dark",
		palette: {
			canvas: "#141824",
			ink: "#EDE7DC",
			soft: "#B5B0A6",
			primary: "#8FA8C8",
			secondary: "#A69AB8",
			accent: "#D9B89C",
			warning: "#E6C79C",
			progressGradient: "linear-gradient(90deg,#8FA8C8,#A69AB8,#D9B89C)",
			captionBg: "rgba(14,17,26,.72)",
			captionText: "#F3EEE4",
			captionBorder: "1px solid rgba(217,184,156,.28)",
			waveform: "#D9B89C",
		},
		defaults: {
			progressBar: "bar",
			showChapterLabel: false,
			captionStyle: "classic",
			showWaveform: true,
			motion: "ken_burns",
			transition: "fade",
		},
	},
	humanity: {
		id: "humanity",
		displayName: "雨晴はうの人類観測所",
		tagline: "オリジナル楽曲・詩的観測PV",
		defaultTone: "violet",
		palette: {
			canvas: "#1B162C",
			ink: "#F7F3FF",
			soft: "#C9BCE8",
			primary: "#7BA7E1",
			secondary: "#B8A7E6",
			accent: "#F7B7C1",
			warning: "#FFD8A8",
			progressGradient: "linear-gradient(90deg,#7BA7E1,#B8A7E6,#F7B7C1)",
			captionBg: "rgba(20,14,38,.86)",
			captionText: "#FFF8FC",
			captionBorder: "2px solid rgba(247,183,193,.55)",
			waveform: "#F7B7C1",
		},
		defaults: {
			progressBar: "bar",
			showChapterLabel: false,
			captionStyle: "tiktok",
			showWaveform: true,
			motion: "spotlight",
			transition: "wipe",
		},
	},
};

export function resolveBrandTheme(
	brandId?: CinematicBrandId,
): CinematicBrandTheme {
	return CINEMATIC_BRAND_THEMES[brandId ?? "byosan"];
}

export function resolveFormatSpec(
	format?: CinematicFormatId,
): CinematicFormatSpec {
	return CINEMATIC_FORMATS[format ?? "landscape"];
}
