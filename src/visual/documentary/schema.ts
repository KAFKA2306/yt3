import { z } from "zod";

export const CinematicStatSchema = z.object({
	value: z.string().min(1),
	label: z.string().min(1),
	detail: z.string().optional(),
	color: z
		.enum(["ink", "sky", "amber", "danger", "violet", "muted"])
		.optional(),
	numeric: z
		.object({
			from: z.number().finite(),
			to: z.number().finite(),
			prefix: z.string().optional(),
			suffix: z.string().optional(),
			decimals: z.number().int().min(0).max(3).optional(),
		})
		.optional(),
});

export const CinematicStepSchema = z.object({
	label: z.string().min(1),
	detail: z.string().optional(),
	highlight: z.boolean().optional(),
});

export const CinematicBarSchema = z.object({
	label: z.string().min(1),
	display: z.string().min(1),
	value: z.number().positive(),
	color: z
		.enum(["ink", "sky", "amber", "danger", "violet", "muted"])
		.optional(),
});

const SceneBase = z.object({
	id: z.string().regex(/^[a-z0-9_]+$/),
	segment: z.number().int().nonnegative(),
	at: z.number().min(0).max(1).optional(),
	weight: z.number().positive().optional(),
	tone: z.enum(["light", "warm", "dark", "violet"]).optional(),
	image: z.string().optional(),
	align: z.enum(["left", "center", "bottom"]).optional(),
});

export const CinematicSceneSchema = z.discriminatedUnion("template", [
	SceneBase.extend({
		template: z.literal("chapter"),
		kicker: z.string().min(1),
		title: z.string().min(1),
		subtitle: z.string().optional(),
	}),
	SceneBase.extend({
		template: z.literal("hero"),
		kicker: z.string().optional(),
		title: z.string().min(1),
		subtitle: z.string().optional(),
		stats: z.array(CinematicStatSchema).max(3).optional(),
	}),
	SceneBase.extend({
		template: z.literal("stat"),
		kicker: z.string().optional(),
		title: z.string().optional(),
		stats: z.array(CinematicStatSchema).min(1).max(3),
	}),
	SceneBase.extend({
		template: z.literal("compare"),
		kicker: z.string().optional(),
		title: z.string().min(1),
		bars: z.array(CinematicBarSchema).min(2).max(4),
		footnote: z.string().optional(),
	}),
	SceneBase.extend({
		template: z.literal("quote"),
		kicker: z.string().optional(),
		quote: z.string().min(1),
		author: z.string().optional(),
	}),
	SceneBase.extend({
		template: z.literal("flow"),
		kicker: z.string().optional(),
		title: z.string().min(1),
		steps: z.array(CinematicStepSchema).min(2).max(5),
		footnote: z.string().optional(),
	}),
	SceneBase.extend({
		template: z.literal("list"),
		kicker: z.string().optional(),
		title: z.string().min(1),
		items: z
			.array(
				z.object({
					label: z.string().min(1),
					detail: z.string().optional(),
					strike: z.boolean().optional(),
					highlight: z.boolean().optional(),
				}),
			)
			.min(2)
			.max(5),
		footnote: z.string().optional(),
	}),
	SceneBase.extend({
		template: z.literal("end"),
		kicker: z.string().optional(),
		title: z.string().min(1),
		subtitle: z.string().optional(),
	}),
]);

const ImageSpecSchema = z.object({
	prompt: z.string().min(1),
	file: z.string().regex(/^[a-z0-9_]+\.png$/),
	size: z.string().default("1536x864"),
});

export const CinematicPlanSchema = z.object({
	schemaVersion: z.literal("byosan_cinematic_v1"),
	brand: z.string().default("秒算マネー"),
	images: z.record(z.string(), ImageSpecSchema).default({}),
	scenes: z.array(CinematicSceneSchema).min(1),
});

export type CinematicStat = z.infer<typeof CinematicStatSchema>;
export type CinematicScene = z.infer<typeof CinematicSceneSchema>;
export type CinematicPlan = z.infer<typeof CinematicPlanSchema>;
export type CinematicImageSpec = z.infer<typeof ImageSpecSchema>;

// Render input passed to the Remotion composition (frame-based).
export type CinematicRenderScene = CinematicScene & {
	fromFrame: number;
	toFrame: number;
	resolvedImage?: string;
};

export type CinematicCaption = {
	fromFrame: number;
	toFrame: number;
	text: string;
};

export type CinematicRenderInput = {
	fps: number;
	width: number;
	height: number;
	durationInFrames: number;
	brand: string;
	scenes: CinematicRenderScene[];
	captions: CinematicCaption[];
};

export type CinematicTimedPart = {
	index: number;
	sourceSegmentIndex: number;
	partIndex: number;
	text: string;
	duration: number;
	start: number;
};
