import path from "node:path";
import fs from "fs-extra";
import * as yaml from "js-yaml";
import { z } from "zod";
import type { AuditCheck } from "./types.js";

export const YAWA_BUCKET = "yawa_archive";
export const YAWA_RUN_NAME = /^yawa-\d{4}-\d{2}-\d{2}(-[a-z0-9]+)?$/;

const CreativeSchema = z.record(z.string(), z.unknown());

export const YawaCharacterSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	playlist_title: z.string().min(1),
	playlist_description: z.string().min(1),
	age_note: z.string().min(1),
	role: z.string().min(1),
	personality: z.string().min(1),
	listener_relationship: z.string().min(1),
	voice_caption: z.string().min(1),
	reference_text: z.string().min(1),
	visual_identity: z.string().min(1),
	episode_genres: z.array(z.string().min(1)).min(1),
});
export type YawaCharacter = z.infer<typeof YawaCharacterSchema>;

export const YawaCastSchema = z.object({
	schema_version: z.literal("yawa_cast_v1"),
	series_title: z.string().min(1),
	policy: z.string().min(1),
	characters: z.array(YawaCharacterSchema).min(2),
});
export type YawaCast = z.infer<typeof YawaCastSchema>;

export function loadYawaCast(root: string): YawaCast {
	return YawaCastSchema.parse(
		fs.readJsonSync(path.join(root, "docs/yawa/characters.json")),
	);
}

export function castReferencePath(root: string, characterId: string): string {
	if (!/^[a-z0-9_-]+$/i.test(characterId))
		throw new Error(`invalid yawa character id '${characterId}'`);
	return path.join(root, "data/state/yawa/references", `${characterId}.wav`);
}

export function shouldGenerateYawaImages(
	env: NodeJS.ProcessEnv = process.env,
): boolean {
	const value = env.YAWA_GENERATE_IMAGES?.trim().toLowerCase();
	return value !== "0" && value !== "false" && value !== "off";
}

const RuntimeSchema = z
	.object({
		run: z.object({
			bucket: z.string().min(1),
			name_prefix: z.string().min(1),
		}),
		tts: z.object({
			backend: z.string().min(1),
			device: z.enum(["cpu", "cuda"]),
			hf_home: z.string().min(1),
			backends: z.record(
				z.string(),
				z.object({
					dir: z.string().min(1),
					checkpoint: z.string().min(1),
					codec: z.string().min(1),
					steps: z.number().int().positive(),
				}),
			),
		}),
		image_tools: z.record(
			z.string(),
			z.object({
				command: z.string().min(1),
				size: z.string().min(1),
				sizes: z.array(z.string().min(1)).optional(),
			}),
		),
		video: z.object({
			file: z.string().min(1),
			width: z.number().int().positive(),
			height: z.number().int().positive(),
			fps: z.number().positive(),
			audio_bitrate: z.string().min(1),
		}),
		thumbnail: z.object({
			file: z.string().min(1),
			width: z.number().int().positive(),
			height: z.number().int().positive(),
			quality: z.number().int().min(1).max(31),
		}),
		metadata: z.object({
			ai_disclosure: z.string().min(1),
			rights_declaration: z.string().min(1),
		}),
		audit: z.object({
			duration_tolerance_seconds: z.number().nonnegative(),
			model: z.string().min(1),
		}),
	})
	.passthrough();

const PerformanceSchema = z
	.object({
		voice_id: z.string().min(1),
		kind: z.enum(["dialogue", "narration"]).optional(),
		text: z.string().min(1),
		acting: z.string().optional(),
		duration_scale: z.number().finite().positive().optional(),
		pause_after_seconds: z.number().finite().nonnegative().optional(),
	})
	.passthrough();

const VoiceSchema = z
	.object({
		id: z.string().min(1),
		character_id: z.string().min(1).optional(),
		caption: z.string().min(1),
		reference_text: z.string().min(1).optional(),
	})
	.passthrough();

const ProductionSchema = z
	.object({
		tts_backend: z.string().min(1),
		image_tool: z.string().min(1).optional(),
		mix: z
			.object({
				target_lufs: z.number().finite(),
				true_peak_db: z.number().finite(),
				loudness_range: z.number().finite().positive(),
			})
			.passthrough()
			.optional(),
		video: z
			.object({
				width: z
					.number()
					.int()
					.positive()
					.refine((n) => n % 2 === 0),
				height: z
					.number()
					.int()
					.positive()
					.refine((n) => n % 2 === 0),
			})
			.passthrough()
			.optional(),
		thumbnail_size: z.string().min(1).optional(),
	})
	.passthrough();

const DraftShape = z
	.object({
		title: z.string().min(1),
		description: z.string().optional(),
		tags: z.array(z.string().min(1)).optional(),
		voices: z.array(VoiceSchema).min(1),
		performances: z.array(PerformanceSchema).min(1).optional(),
		chapters: z
			.array(
				z
					.object({
						name: z.string().min(1).optional(),
						performances: z.array(PerformanceSchema).min(1),
					})
					.passthrough(),
			)
			.min(1)
			.optional(),
		thumbnail_prompt: z.string().min(1).optional(),
		production: ProductionSchema,
	})
	.passthrough();

export const ScriptDraftSchema = DraftShape.superRefine((draft, context) => {
	const voices = new Set(draft.voices.map((voice) => voice.id));
	if (voices.size !== draft.voices.length) {
		context.addIssue({
			code: z.ZodIssueCode.custom,
			message: "voice ids must be unique",
		});
	}
	const performances = [
		...(draft.performances ?? []),
		...(draft.chapters?.flatMap((chapter) => chapter.performances) ?? []),
	];
	for (const performance of performances) {
		if (!voices.has(performance.voice_id)) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: `unknown voice '${performance.voice_id}'`,
			});
		}
	}
});

export type YawaCreative = z.infer<typeof CreativeSchema>;
export type YawaRuntime = z.infer<typeof RuntimeSchema>;
export type YawaConfig = YawaRuntime & { creative: YawaCreative };
export type Performance = z.infer<typeof PerformanceSchema>;
export type VoiceDesign = z.infer<typeof VoiceSchema>;
export type ScriptDraft = z.infer<typeof ScriptDraftSchema>;
export type ScriptMeta = {
	title: string;
	description?: string;
	tags?: string[];
	[key: string]: unknown;
};

export const ScriptMetaSchema = z
	.object({
		title: z.string().min(1),
		description: z.string().optional(),
		tags: z.array(z.string()).optional(),
	})
	.passthrough();

export function loadYawaConfig(root: string): YawaConfig {
	const read = (file: string) =>
		yaml.load(fs.readFileSync(path.join(root, file), "utf8"));
	return {
		...RuntimeSchema.parse(read("config/yawa/runtime.yaml")),
		creative: CreativeSchema.parse(read("config/yawa/daily.yaml")),
	};
}

export function parseYawaJson(text: string): unknown {
	return JSON.parse(
		text
			.trim()
			.replace(/^```(?:json)?\s*/i, "")
			.replace(/```\s*$/, ""),
	);
}

export function capabilities(config: YawaConfig): {
	tts: string[];
	images: string[];
} {
	return {
		tts: Object.keys(config.tts.backends),
		images: Object.keys(config.image_tools),
	};
}

export function flattenPerformances(draft: ScriptDraft): Performance[] {
	return [
		...(draft.performances ?? []),
		...(draft.chapters?.flatMap((chapter) => chapter.performances) ?? []),
	];
}

export function replaceYawaOpeningPerformances(
	draft: ScriptDraft,
	updates: Array<{ text: string; acting?: string }>,
): ScriptDraft {
	if (updates.length !== 2)
		throw new Error("opening repair must contain exactly two performances");
	let index = 0;
	const replace = (performances: Performance[]) =>
		performances.map((performance) => {
			if (index >= updates.length) return performance;
			const update = updates[index++];
			return {
				...performance,
				text: update?.text ?? performance.text,
				...(update?.acting === undefined ? {} : { acting: update.acting }),
			};
		});
	const repaired: ScriptDraft = {
		...draft,
		...(draft.performances
			? { performances: replace(draft.performances) }
			: {}),
		...(draft.chapters
			? {
					chapters: draft.chapters.map((chapter) => ({
						...chapter,
						performances: replace(chapter.performances),
					})),
				}
			: {}),
	};
	if (index === 1) {
		const first = flattenPerformances(repaired)[0];
		const update = updates[1];
		if (!first || !update)
			throw new Error("opening repair needs at least one existing performance");
		const second: Performance = {
			...first,
			text: update.text,
			...(update.acting === undefined ? {} : { acting: update.acting }),
		};
		if (repaired.performances) {
			repaired.performances = [...repaired.performances, second];
		} else if (repaired.chapters?.length) {
			const [firstChapter, ...chapters] = repaired.chapters;
			if (!firstChapter)
				throw new Error("opening repair needs an existing chapter");
			repaired.chapters = [
				{
					...firstChapter,
					performances: [...firstChapter.performances, second],
				},
				...chapters,
			];
		} else {
			throw new Error("opening repair needs at least one existing performance");
		}
		index += 1;
	}
	if (index !== updates.length)
		throw new Error("opening repair needs at least two performances");
	return repaired;
}

export function validateYawaOpeningHook(draft: ScriptDraft): string[] {
	const performances = flattenPerformances(draft);
	const first = performances[0]?.text.trim() ?? "";
	const opening = performances
		.slice(0, 2)
		.map((performance) => performance.text.trim())
		.join(" ");
	const failures: string[] = [];
	if (!first) return ["opening hook has no first spoken performance"];
	if (
		/^(こんにちは|こんばんは|おはようございます|ようこそ|いらっしゃいませ|お疲れさまです|お疲れ様です)/u.test(
			first,
		)
	) {
		failures.push(
			"opening hook starts with a greeting instead of the situation",
		);
	}
	const directSituationCue =
		/(なんで|なぜ|どうして|何が|何で|誰|どこ|いつ|あれ|これ|違う|変だ|まさか|待って|見て|聞いて|消えた|開かない|落ちた|動いた|鳴った|足音|手紙|鍵|今|ここ)/u.test(
			opening,
		);
	const concreteObjectCue =
		/(本|ページ|しおり|扉|ドア|窓|鍵|手紙|時計|音|声|足音|影|灯り|光|カップ|湯気|椅子|席|棚|箱|写真|文字|机|封筒|廊下|入口|看板)/u.test(
			opening,
		);
	const concreteMismatchCue =
		/(?:なのに|のに|はずなのに|いつの間に|見当たらない|戻ってきた|増えてる|動いた|鳴った|消えた|開いている)/u.test(
			opening,
		) && concreteObjectCue;
	if (!directSituationCue && !concreteMismatchCue) {
		failures.push(
			"opening hook lacks an immediate situation or mystery in its first two performances",
		);
	}
	return failures;
}

export function validateDraft(
	draft: ScriptDraft,
	config: YawaConfig,
	available: { tts: string[]; images: string[] },
): string[] {
	const failures: string[] = [];
	failures.push(...validateYawaOpeningHook(draft));
	if ([...draft.title].length > 100)
		failures.push("title exceeds YouTube's 100-character limit");
	if (/[<>]/u.test(draft.title))
		failures.push("title contains a disallowed angle bracket");
	const description = buildDescription(draft, config);
	if (Buffer.byteLength(description, "utf8") > 5000)
		failures.push("description exceeds YouTube's 5000-byte limit");
	if (/[<>]/u.test(description))
		failures.push("description contains a disallowed angle bracket");
	const tags = draft.tags ?? [];
	const tagLength = tags.reduce(
		(sum, tag) => sum + [...tag].length + (/\s/u.test(tag) ? 2 : 0),
		Math.max(0, tags.length - 1),
	);
	if (tagLength > 500)
		failures.push("tags exceed YouTube's 500-character limit");
	if (!available.tts.includes(draft.production.tts_backend))
		failures.push(`TTS tool unavailable: ${draft.production.tts_backend}`);
	return failures;
}

export function assertUnprivileged(
	uid: number | undefined,
	writableDirs: string[],
): void {
	if (uid === 0)
		throw new Error("yawa daily must not run as root; use the kafka user");
	for (const dir of writableDirs) {
		fs.ensureDirSync(dir);
		fs.accessSync(dir, fs.constants.W_OK);
		const owner = fs.statSync(dir).uid;
		if (uid !== undefined && owner !== uid)
			throw new Error(`${dir} is owned by uid ${owner}, expected ${uid}`);
	}
}

export type IrodoriCall = {
	cwd: string;
	command: string[];
	env: Record<string, string>;
};

export function irodoriCall(
	config: YawaConfig,
	input: {
		backendId: string;
		text: string;
		caption: string;
		referenceWav?: string;
		durationScale?: number;
		outputWav: string;
		device?: "cpu" | "cuda";
	},
): IrodoriCall {
	const backend = config.tts.backends[input.backendId];
	if (!backend) throw new Error(`unknown TTS backend '${input.backendId}'`);
	return {
		cwd: backend.dir,
		command: [
			"uv",
			"run",
			"--frozen",
			"python",
			"infer.py",
			"--hf-checkpoint",
			backend.checkpoint,
			"--codec-repo",
			backend.codec,
			"--text",
			input.text,
			"--caption",
			input.caption,
			...(input.referenceWav
				? ["--ref-wavs", input.referenceWav]
				: ["--no-ref"]),
			"--num-steps",
			String(backend.steps),
			...(input.durationScale === undefined
				? []
				: ["--duration-scale", String(input.durationScale)]),
			"--output-wav",
			input.outputWav,
			...(input.device
				? ["--model-device", input.device, "--codec-device", input.device]
				: []),
		],
		env: { HF_HOME: config.tts.hf_home },
	};
}

export type PreparationAction = "prepare" | "skip_verified";
export function preparationAction(input: {
	publishVerified: boolean;
}): PreparationAction {
	return input.publishVerified ? "skip_verified" : "prepare";
}

function check(name: string, description: string, passed: boolean): AuditCheck {
	return {
		name,
		description,
		status: passed ? "PASS" : "QUALITY_FAIL",
		details: passed ? "ok" : "technical output check failed",
		critical: true,
		type: "DETERMINISTIC",
	};
}

export function yawaAudit(
	input: {
		audioSeconds: number;
		videoSeconds: number;
		metadataValid: boolean;
	},
	config: YawaConfig,
): Record<string, AuditCheck> {
	const durationMatches =
		Number.isFinite(input.audioSeconds) &&
		input.audioSeconds > 0 &&
		Number.isFinite(input.videoSeconds) &&
		Math.abs(input.videoSeconds - input.audioSeconds) <=
			config.audit.duration_tolerance_seconds;
	return {
		audio_playable: check(
			"audio_playable",
			"Audio output can be probed and has positive duration",
			Number.isFinite(input.audioSeconds) && input.audioSeconds > 0,
		),
		video_playable: check(
			"video_playable",
			"Video output can be probed and has positive duration",
			Number.isFinite(input.videoSeconds) && input.videoSeconds > 0,
		),
		media_duration: check(
			"media_duration",
			"Audio and video durations agree",
			durationMatches,
		),
		metadata_valid: check(
			"metadata_valid",
			"Metadata fits the YouTube API contract",
			input.metadataValid,
		),
	};
}

export function sanitizeSpokenText(text: string): string {
	return text
		.replace(/【[^】]{1,24}】/g, " ")
		.replace(/\[[^\]]{1,24}\]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

export function buildTitle(draft: Pick<ScriptMeta, "title">): string {
	return draft.title;
}

const META_TITLE_PATTERN =
	/\b(title\s+review|review\s+completed|draft\s+title|untitled|placeholder)\b/i;

export function validateYawaTitleIntegrity(
	title: string,
	activeCastIds: string[],
	cast: YawaCast,
): string[] {
	const trimmed = title.trim();
	const errors: string[] = [];
	if (!trimmed) {
		return ["title is empty"];
	}
	if (META_TITLE_PATTERN.test(trimmed)) {
		errors.push(`title looks like model meta-commentary: "${trimmed}"`);
	}
	if (!/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(trimmed)) {
		errors.push(`title must contain Japanese characters: "${trimmed}"`);
	}
	const activeSet = new Set(activeCastIds);
	for (const char of cast.characters) {
		if (activeSet.has(char.id)) continue;
		const tokens = char.name
			.split(/\s+/)
			.map((t) => t.trim())
			.filter((t) => t.length >= 2);
		const fullNoSpace = char.name.replace(/\s+/g, "");
		const mentioned = [fullNoSpace, ...tokens].find((tok) =>
			trimmed.includes(tok),
		);
		if (mentioned) {
			errors.push(
				`title mentions cast "${char.name}" (${mentioned}) who is not in active voices [${[...activeSet].join(", ")}]`,
			);
		}
	}
	return errors;
}

export function buildDescription(
	draft: Pick<ScriptMeta, "description">,
	config: YawaConfig,
): string {
	return [
		draft.description,
		config.metadata.ai_disclosure,
		config.metadata.rights_declaration,
	]
		.filter((line): line is string => Boolean(line?.trim()))
		.join("\n\n");
}

export function buildTags(draft: Pick<ScriptMeta, "tags">): string[] {
	return draft.tags ?? [];
}
