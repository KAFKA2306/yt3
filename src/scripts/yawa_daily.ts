import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import { z } from "zod";
import { syncRunIsolated } from "../domain/audio_syndication.js";
import {
	TitleFitSchema,
	TitleProposalSchema,
	type TitleReview,
	TitleReviewSchema,
	titleFitPrompt,
	titleOnlyPrompt,
	titleProposalPrompt,
} from "../domain/creative_authoring.js";
import {
	assertUnprivileged,
	buildDescription,
	buildTags,
	buildTitle,
	capabilities,
	castReferencePath,
	flattenPerformances,
	type IrodoriCall,
	irodoriCall,
	loadYawaCast,
	loadYawaConfig,
	preparationAction,
	replaceYawaOpeningPerformances,
	type ScriptDraft,
	ScriptDraftSchema,
	sanitizeSpokenText,
	shouldGenerateYawaImages,
	type VoiceDesign,
	validateDraft,
	validateYawaOpeningHook,
	validateYawaTitleIntegrity,
	type YawaCast,
	type YawaCharacter,
	yawaAudit,
} from "../domain/yawa_daily.js";
import {
	buildYawaLoopMixFilter,
	parseYawaLoopMixMinutes,
} from "../domain/yawa_mix_duration.js";
import { installPrepareLockSignalCleanup } from "../domain/yawa_prepare_lock.js";
import { ROOT } from "../io/core.js";
import {
	type CreativeReceipt,
	invokeCreativeStructured,
} from "../io/creative.js";

const config = loadYawaConfig(ROOT);
const cast: YawaCast = loadYawaCast(ROOT);
const castById = new Map<string, YawaCharacter>(
	cast.characters.map((character) => [character.id, character]),
);
const bucket = path.join(ROOT, "runs", config.run.bucket);
type Device = "cpu" | "cuda";

type RecentYawaEpisode = {
	run: string;
	title: string;
	voices: string[];
};

function recentYawaEpisodes(currentDir: string): RecentYawaEpisode[] {
	if (!fs.existsSync(bucket)) return [];
	const currentName = path.basename(currentDir);
	return fs
		.readdirSync(bucket, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && entry.name !== currentName)
		.map((entry) => ({
			run: entry.name,
			file: path.join(bucket, entry.name, "script.json"),
		}))
		.filter(({ file }) => fs.existsSync(file))
		.sort((a, b) => b.run.localeCompare(a.run))
		.slice(0, 6)
		.flatMap(({ run, file }) => {
			try {
				const raw = fs.readJsonSync(file) as {
					title?: string;
					voices?: Array<{ id?: string; character_id?: string }>;
				};
				if (!raw.title) return [];
				return [
					{
						run,
						title: raw.title,
						voices: (raw.voices ?? [])
							.map((v) => v.character_id || v.id || "")
							.filter(Boolean),
					},
				];
			} catch {
				return [];
			}
		});
}

function resolveCastCharacter(voice: VoiceDesign): YawaCharacter | undefined {
	return (
		(voice.character_id ? castById.get(voice.character_id) : undefined) ??
		castById.get(voice.id)
	);
}

class StepFailure extends Error {
	constructor(
		readonly stage: string,
		message: string,
	) {
		super(`${stage}: ${message}`);
		this.name = "StepFailure";
	}
}

function run(
	stage: string,
	command: string[],
	options: { cwd?: string; env?: Record<string, string> } = {},
): string {
	const result = Bun.spawnSync(command, {
		cwd: options.cwd,
		env: { ...process.env, ...options.env },
		stdout: "pipe",
		stderr: "pipe",
	});
	const stdout = result.stdout.toString();
	const stderr = result.stderr.toString();
	if (result.exitCode !== 0)
		throw new StepFailure(
			stage,
			`${command[0]} exited ${result.exitCode}: ${stderr.slice(-1200)}`,
		);
	return `${stdout}${stderr}`;
}

function writeJsonAtomic(file: string, value: unknown): void {
	fs.ensureDirSync(path.dirname(file));
	const temp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
	fs.renameSync(temp, file);
}

function writeTextAtomic(file: string, value: string): void {
	const temp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(temp, value);
	fs.renameSync(temp, file);
}

function fileHash(file: string): string {
	return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function probeSeconds(file: string): number {
	const output = run("media-probe", [
		"ffprobe",
		"-v",
		"error",
		"-show_entries",
		"format=duration",
		"-of",
		"default=noprint_wrappers=1:nokey=1",
		file,
	]).trim();
	const seconds = Number(output);
	if (!Number.isFinite(seconds) || seconds <= 0)
		throw new StepFailure("media-probe", `${file} has no positive duration`);
	return seconds;
}

function probeImage(file: string): { width: number; height: number } {
	const output = run("image-probe", [
		"ffprobe",
		"-v",
		"error",
		"-select_streams",
		"v:0",
		"-show_entries",
		"stream=width,height",
		"-of",
		"json",
		file,
	]);
	const stream = (
		JSON.parse(output) as {
			streams?: Array<{ width?: number; height?: number }>;
		}
	).streams?.[0];
	if (!stream?.width || !stream.height)
		throw new StepFailure("image-probe", `${file} is not a readable image`);
	return { width: stream.width, height: stream.height };
}

function probeVideo(file: string): {
	seconds: number;
	width: number;
	height: number;
} {
	const output = run("video-probe", [
		"ffprobe",
		"-v",
		"error",
		"-show_entries",
		"format=duration:stream=codec_type,width,height",
		"-of",
		"json",
		file,
	]);
	const probe = JSON.parse(output) as {
		format?: { duration?: string };
		streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
	};
	const seconds = Number(probe.format?.duration);
	const video = probe.streams?.find((stream) => stream.codec_type === "video");
	const audio = probe.streams?.find((stream) => stream.codec_type === "audio");
	if (
		!Number.isFinite(seconds) ||
		seconds <= 0 ||
		!video?.width ||
		!video.height ||
		!audio
	)
		throw new StepFailure(
			"video-probe",
			`${file} needs readable audio and video streams`,
		);
	return { seconds, width: video.width, height: video.height };
}

function assertPlayable(file: string): number {
	if (!fs.existsSync(file) || fs.statSync(file).size === 0)
		throw new StepFailure("artifact-check", `${file} is missing or empty`);
	return probeSeconds(file);
}

function availableTools(): { tts: string[]; images: string[] } {
	const configured = capabilities(config);
	return {
		tts: configured.tts.filter((id) => {
			const backend = config.tts.backends[id];
			return Boolean(
				backend &&
					Bun.which("uv") &&
					fs.existsSync(path.join(backend.dir, ".venv")),
			);
		}),
		images: configured.images.filter((id) => {
			const tool = config.image_tools[id];
			return Boolean(tool && Bun.which(tool.command));
		}),
	};
}

function preflight(
	tools: { tts: string[]; images: string[] },
	device: Device,
): void {
	assertUnprivileged(process.getuid?.(), [config.tts.hf_home, bucket]);
	const failures = [
		Bun.which("agy") ? "" : "agy CLI is not on PATH",
		Bun.which("ffmpeg") ? "" : "ffmpeg is not on PATH",
		Bun.which("ffprobe") ? "" : "ffprobe is not on PATH",
		Bun.which("python3") ? "" : "python3 is not on PATH",
		Bun.which("uv") ? "" : "uv is not on PATH",
		tools.tts.length > 0
			? ""
			: "no configured Irodori environment is available",
		device === config.tts.device
			? ""
			: `requested TTS device '${device}' differs from runtime device '${config.tts.device}'`,
	].filter(Boolean);
	if (failures.length) throw new StepFailure("preflight", failures.join("; "));
}

function requestedDevice(): Device {
	const value = process.env.YAWA_TTS_DEVICE?.trim() || config.tts.device;
	if (value !== "cpu" && value !== "cuda")
		throw new Error("YAWA_TTS_DEVICE must be cpu or cuda");
	return value;
}

type SeriesEpisodeSpec = {
	seriesTitle: string;
	premise: string;
	totalEpisodes: number;
	episode: number;
	title: string;
	cast: string[];
	setting: string;
	summary: string;
	continuityHook: string;
};

function loadActiveSeriesEpisode(): SeriesEpisodeSpec | null {
	const seriesId = process.env.YAWA_SERIES?.trim() || "";
	if (!seriesId) return null;
	const seriesPath = path.join(
		ROOT,
		"docs",
		"yawa",
		"series",
		`${seriesId}.json`,
	);
	if (!fs.existsSync(seriesPath)) {
		throw new StepFailure("script", `Unknown YAWA_SERIES: ${seriesId}`);
	}
	const seriesDoc = fs.readJsonSync(seriesPath) as {
		title: string;
		premise: string;
		total_episodes: number;
		episodes: Array<{
			episode: number;
			title: string;
			cast: string[];
			setting: string;
			summary: string;
			continuity_hook: string;
		}>;
	};
	const epNum = Number(process.env.YAWA_EPISODE || "1");
	const ep = seriesDoc.episodes.find((e) => e.episode === epNum);
	if (!ep) {
		throw new StepFailure(
			"script",
			`Episode ${epNum} not found in series ${seriesId}`,
		);
	}
	return {
		seriesTitle: seriesDoc.title,
		premise: seriesDoc.premise,
		totalEpisodes: seriesDoc.total_episodes,
		episode: ep.episode,
		title: ep.title,
		cast: ep.cast,
		setting: ep.setting,
		summary: ep.summary,
		continuityHook: ep.continuity_hook,
	};
}

function scriptPrompt(
	tools: { tts: string[]; images: string[] },
	selectedTitle: string,
	titleReview: TitleReview | null,
	recent: RecentYawaEpisode[],
	seriesEp: SeriesEpisodeSpec | null,
): string {
	const imageTools = shouldGenerateYawaImages() ? tools.images : [];
	const seriesPromptBlock = seriesEp
		? [
				`【長編連作シリーズ指定（最優先・厳守）】シリーズ名: ${seriesEp.seriesTitle}（全${seriesEp.totalEpisodes}話中 第${seriesEp.episode}話）`,
				`シリーズ全体前提: ${seriesEp.premise}`,
				`今回の確定タイトル（一字一句このまま使うこと）: ${seriesEp.title}`,
				`今回の担当キャストid（必ずこのキャストだけで構成すること）: ${seriesEp.cast.join(", ")}`,
				`舞台: ${seriesEp.setting}`,
				`今回のあらすじ: ${seriesEp.summary}`,
				`次回への引き・繋がり: ${seriesEp.continuityHook}`,
			].join("\n")
		: "";
	return [
		"あなたは夜話アーカイブの制作AIです。次のYAMLは目的・広告適合・固定キャスト方針です。",
		JSON.stringify(config.creative),
		"固定キャスト正本（docs/yawa/characters.json）:",
		JSON.stringify(cast),
		"直近の公開・制作履歴（同じキャストや「終電後・深夜に弱音をこぼす」展開の連続を避けること）:",
		JSON.stringify(recent),
		"固定キャスト（haruka / shizuku / nao）から主役を1名選び（必要なら2名掛け合いも可）、全年齢・YouTube広告適合（緑アイコン）で何度も聴きたくなる日本語シチュエーションボイスを創作してください。舞台は「夜だけ開く少し不思議な古本喫茶『夜話』がある同じ街」。3人は同じ街で暮らしており、日常の延長に少しだけ幻想的な要素（不思議な古本・街の小さな噂・時を忘れる夜の空気）が混じる、温かく落ち着いた物語にします。登場人物は成人。目標尺は8〜15分程度を目安に、情景・掛け合い・心の動きをしっかり描きます。",
		"冒頭は t=0 に直接台詞で始め、最初の一文でその場の具体的な出来事や小さな謎を見せます。最初の二つのperformance以内に、何が起きているか分かる物・場所・音と、疑問や予想外の変化を一緒に置きます（例:「閉店したのに、奥の本棚からページをめくる音がする」「この鍵、閉めたはずなのにまた開いてる」）。挨拶・自己紹介・天気や気分だけの導入は入れず、出来事にすぐ反応する短い台詞を続けます。最初の30秒に少なくとも3つの短い視覚cueが置ける台詞密度にします。謎は台詞と状況で具体化し、誇張した引きにしません。",
		"最初の30秒で、聞き手がこの場所と声のそばに留まりたくなる感覚的な手掛かりを一つ置きます。湯気、紙の音、窓の明かりなど今回固有のものを静かに見せ、物語の終わりまでにその手掛かりが関係や気持ちの変化につながるようにします。説明のための台詞、前置き、足場のない謎、無理な引きや定型の癒やし言葉は足しません。会話の自然さ、声色、間を優先し、映像は静けさから転換時に少し温まり、その後は穏やかに留まります。",
		seriesPromptBlock,
		"選んだキャストのidをvoices[].idおよびvoices[].character_idに指定し、voices[].captionにはキャスト正本のvoice_captionを土台にしつつ今回の雰囲気に整えてください。reference_textはキャスト正本のreference_textをそのまま使います。場面ごとの感情の変化はperformances[].actingで自然に付けます。",
		"句末に長く伸びる吸気・吐息や擦れた息音を加えません。親密さは声色の温度や柔らかさ、声の距離・間・反応で表し、reference_textも息音を誇張しません。息を吹きかける・吸い込む・吐き出す演出、性的興奮を目的とする描写・喘ぎ・過度な密着ロールプレイ、18+系スラングや誤認ワード（添い寝・耳舐め等）は台本・タイトル・説明文・タグに一切書きません。",
		"使えるツール: " +
			JSON.stringify({
				tts: tools.tts,
				images: imageTools,
			}),
		"動画では固定キャストの声と台詞を主役にします。冒頭30秒で場所と小さな感覚的な手掛かりを置き、会話の転換を画面にも反映し、その後は余韻を保ちます。字幕を詰め込まず、音声・間・演技は変更しません。映像の形式やレンダラーは作品に合うものを選んでください。",
		imageTools.length > 0
			? `背景兼サムネイル画像はクリック率と没入感を高める重要要素です。production.image_toolに "${imageTools[0]}" を指定し、選んだキャストのvisual_identityと今回の場面・照明を描く英語のthumbnail_prompt（文字・ロゴなし）を必ず作成してください。対応サイズ: ` +
				JSON.stringify(
					Object.fromEntries(
						imageTools.map((id) => [
							id,
							{
								default: config.image_tools[id]?.size,
								choices: config.image_tools[id]?.sizes,
							},
						]),
					),
				)
			: "画像生成は今回無効です。thumbnail_promptは省略します。",
		`採用タイトル: ${selectedTitle}`,
		...(titleReview
			? [`本文前のタイトル批評: ${JSON.stringify(titleReview)}`]
			: []),
		"titleには採用タイトルをそのまま使い、そのタイトルが予告する場面と人物の魅力を台本で実現してください。",
		"YouTube技術上限: title 100文字、description 5000 UTF-8 bytes、tags合計500文字。title/descriptionに < > は使えません。",
		'JSONのみ。title、voices[{id,character_id?,caption,reference_text?}]、production{tts_backend,image_tool?,video?,thumbnail_size?,mix?}を含めます。thumbnail_promptは画像ツール利用時に必須です。performances/chaptersは任意で単独・併用可。各performanceにはtextとvoice_idが必須です。voice_idは必ずvoices内のidをそのまま指定します。kind("dialogue"|"narration")/acting/pause_after_seconds/duration_scaleとdescription/tagsは任意です。',
	].join("\n");
}

const OpeningRepairSchema = z.object({
	performances: z
		.array(
			z.object({
				text: z.string().min(1),
				acting: z.string().optional(),
			}),
		)
		.length(2),
});

function repairOpeningIfNeeded(draft: ScriptDraft): {
	draft: ScriptDraft;
	receipt?: CreativeReceipt;
} {
	const failures = validateYawaOpeningHook(draft);
	if (!failures.length) return { draft };
	const current = flattenPerformances(draft).slice(0, 2);
	const repaired = invokeCreativeStructured({
		name: "yawa_opening_repair",
		kind: "draft",
		schema: OpeningRepairSchema,
		prompt: [
			"夜話アーカイブの台本冒頭だけを直します。次の二つのperformanceのtextとactingだけを返してください。",
			"最初の台詞から具体的な物・場所・音と出来事または小さな謎が分かる形にします。二つ目の台詞までに疑問か予想外の変化を明瞭にし、挨拶・自己紹介・雰囲気の説明から始めません。短く自然に話し、誇張した引きやクリックベイトにしません。",
			"既存の物語・キャスト・全年齢方針に沿い、後続の台詞が自然につながる入口にします。既存の二つの台詞がQAで指摘された理由を踏まえて書き直します。",
			`タイトル: ${draft.title}`,
			`出演voice_id: ${current.map((performance) => performance.voice_id).join(", ")}`,
			`現在のQA指摘: ${failures.join("; ")}`,
			`現在の冒頭:\n${current.map((performance, index) => `${index + 1}. ${performance.text}`).join("\n")}`,
		].join("\n\n"),
	});
	const updated = replaceYawaOpeningPerformances(
		draft,
		repaired.value.performances,
	);
	const remaining = validateYawaOpeningHook(updated);
	if (remaining.length)
		throw new StepFailure("script-validation", remaining.join("; "));
	return { draft: updated, receipt: repaired.receipt };
}

const tokenGuard = `
import json, sys
from pathlib import Path
from huggingface_hub import hf_hub_download
from safetensors import safe_open
from transformers import AutoTokenizer

checkpoint_repo, input_file = sys.argv[1:]
checkpoint = Path(hf_hub_download(checkpoint_repo, filename="model.safetensors"))
with safe_open(str(checkpoint), framework="pt", device="cpu") as handle:
    metadata = handle.metadata() or {}
config = json.loads(metadata["config_json"])
text_limit = config.get("max_text_len")
text_limit = text_limit if type(text_limit) is int and text_limit > 0 else 256
caption_limit = config.get("max_caption_len")
caption_limit = caption_limit if type(caption_limit) is int and caption_limit > 0 else text_limit
text_repo = config.get("text_tokenizer_repo") or "sbintuitions/sarashina2.2-0.5b"
caption_repo = config.get("caption_tokenizer_repo") or text_repo
text_bos = bool(config.get("text_add_bos", True))
caption_bos = config.get("caption_add_bos")
caption_bos = text_bos if caption_bos is None else bool(caption_bos)
caption_enabled = bool(config.get("use_caption_condition", False))

def load_tokenizer(repo):
    for candidate in (checkpoint.parent / "tokenizer", checkpoint.parent.parent / "tokenizer"):
        if (candidate / "tokenizer_config.json").is_file():
            return AutoTokenizer.from_pretrained(candidate, use_fast=True, trust_remote_code=False)
    return AutoTokenizer.from_pretrained(repo, use_fast=True, trust_remote_code=False)

text_tokenizer = load_tokenizer(text_repo)
caption_tokenizer = load_tokenizer(caption_repo) if caption_enabled else None
data = json.loads(Path(input_file).read_text(encoding="utf-8"))
failures = []

def inspect(kind, label, text, tokenizer, add_bos, limit):
    count = len(tokenizer.encode(text, add_special_tokens=False)) + int(add_bos)
    if count > limit:
        failures.append({"kind": kind, "label": label, "tokens": count, "limit": limit})

for item in data["texts"]:
    inspect("text", item["label"], item["text"], text_tokenizer, text_bos, text_limit)
if caption_tokenizer:
    for item in data["captions"]:
        inspect("caption", item["label"], item["text"], caption_tokenizer, caption_bos, caption_limit)
print(json.dumps({"failures": failures}, ensure_ascii=False))
`;

function validateTtsInputs(draft: ScriptDraft): void {
	const backend = config.tts.backends[draft.production.tts_backend];
	if (!backend) throw new StepFailure("tts-input-check", "unknown TTS backend");
	const voices = new Map(draft.voices.map((voice) => [voice.id, voice]));
	const performances = flattenPerformances(draft);
	const temp = fs.mkdtempSync(path.join(os.tmpdir(), "yawa-token-check-"));
	const input = path.join(temp, "input.json");
	fs.writeJsonSync(input, {
		texts: [
			...draft.voices.flatMap((voice) =>
				voice.reference_text
					? [{ label: `reference ${voice.id}`, text: voice.reference_text }]
					: [],
			),
			...performances.map((item, index) => ({
				label: `performance ${index + 1}`,
				text: item.text,
			})),
		],
		captions: [
			...draft.voices.flatMap((voice) =>
				voice.reference_text
					? [{ label: `reference ${voice.id}`, text: voice.caption }]
					: [],
			),
			...performances.map((item, index) => {
				const voice = voices.get(item.voice_id);
				return {
					label: `performance ${index + 1}`,
					text: [voice?.caption, item.acting].filter(Boolean).join("\n"),
				};
			}),
		],
	});
	try {
		const result = Bun.spawnSync(
			[
				"uv",
				"run",
				"--frozen",
				"python",
				"-c",
				tokenGuard,
				backend.checkpoint,
				input,
			],
			{
				cwd: backend.dir,
				env: { ...process.env, HF_HOME: config.tts.hf_home },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		if (result.exitCode !== 0)
			throw new StepFailure(
				"tts-input-check",
				`tokenizer exited ${result.exitCode}: ${result.stderr.toString().slice(-1000)}`,
			);
		const checked = JSON.parse(result.stdout.toString()) as {
			failures: Array<{
				kind: string;
				label: string;
				tokens: number;
				limit: number;
			}>;
		};
		if (checked.failures.length)
			throw new StepFailure(
				"tts-input-check",
				`Irodori would truncate inputs: ${checked.failures.map((item) => `${item.kind} ${item.label} (${item.tokens}/${item.limit} tokens)`).join(", ")}`,
			);
	} catch (error) {
		if (error instanceof StepFailure) throw error;
		throw new StepFailure(
			"tts-input-check",
			error instanceof Error ? error.message : String(error),
		);
	} finally {
		fs.removeSync(temp);
	}
}

function generateScript(
	dir: string,
	tools: { tts: string[]; images: string[] },
): ScriptDraft {
	const file = path.join(dir, "script.json");
	const existed = fs.existsSync(file);
	let draft: ScriptDraft;
	let openingRepairReceipt: CreativeReceipt | undefined;
	if (existed) {
		draft = ScriptDraftSchema.parse(fs.readJsonSync(file));
	} else {
		const recent = recentYawaEpisodes(dir);
		const seriesEp = loadActiveSeriesEpisode();
		const titleRules =
			"固定キャスト（日向はるか / 白瀬しずく / 月島なお）の誰との・どんな心地よい／楽しい時間かが一目で伝わる自然な日本語タイトル（45文字以内目安）にする。直近作品と同じキャスト・同じ『終電・深夜の寝かしつけ』表現の反復を避け、全年齢・広告適合（緑アイコン）に反する性的連想ワード（添い寝・耳舐め・18+系等）を入れない。";
		if (seriesEp) {
			const authored = invokeCreativeStructured({
				name: "yawa_script",
				kind: "draft",
				schema: ScriptDraftSchema,
				prompt: scriptPrompt(tools, seriesEp.title, null, recent, seriesEp),
			});
			draft = authored.value;
			draft.title = seriesEp.title;
			const openingRepair = repairOpeningIfNeeded(draft);
			draft = openingRepair.draft;
			openingRepairReceipt = openingRepair.receipt;
			writeJsonAtomic(path.join(dir, "creative_authoring.json"), {
				model_routes: {
					draft: authored.receipt,
					...(openingRepairReceipt
						? { opening_repair: openingRepairReceipt }
						: {}),
				},
				series_locked_title: seriesEp.title,
				series_locked_cast: seriesEp.cast,
				authoring_usage: authored.receipt.usage,
				authoring_conversation: authored.receipt.conversation_id,
			});
		} else {
			const titleProposal = invokeCreativeStructured({
				name: "yawa_title_proposal",
				kind: "title",
				schema: TitleProposalSchema,
				prompt: titleProposalPrompt({
					brand: "夜話アーカイブ ASMR",
					rules: titleRules,
					context: {
						creative: config.creative,
						cast: cast.characters.map(({ id, name, role, episode_genres }) => ({
							id,
							name,
							role,
							episode_genres,
						})),
						recent_episodes: recent,
					},
				}),
			});
			const titleReview = invokeCreativeStructured({
				name: "yawa_title_review",
				kind: "title",
				schema: TitleReviewSchema,
				prompt: titleOnlyPrompt({
					brand: "夜話アーカイブ ASMR",
					title: titleProposal.value.title,
					rules: titleRules,
				}),
			});
			const authored = invokeCreativeStructured({
				name: "yawa_script",
				kind: "draft",
				schema: ScriptDraftSchema,
				prompt: scriptPrompt(
					tools,
					titleProposal.value.title,
					titleReview.value,
					recent,
					null,
				),
			});
			draft = authored.value;
			const openingRepair = repairOpeningIfNeeded(draft);
			draft = openingRepair.draft;
			openingRepairReceipt = openingRepair.receipt;
			const activeVoiceCastIds = draft.voices.map(
				(v) => v.character_id || v.id,
			);
			const body = flattenPerformances(draft)
				.map((item, index) => `${index + 1}. ${item.text}`)
				.join("\n");
			const titleFit = invokeCreativeStructured({
				name: "yawa_title_body_review",
				kind: "title",
				schema: TitleFitSchema,
				prompt: titleFitPrompt({
					brand: "夜話アーカイブ ASMR",
					rules: titleRules,
					initialTitle: titleProposal.value.title,
					titleReview: titleReview.value,
					body: `台本中のタイトル: ${draft.title}\n出演キャスト: ${activeVoiceCastIds.join(", ")}\n\n${body}`,
				}),
			});
			const candidateTitle = titleFit.value.title;
			const candidateErrors = validateYawaTitleIntegrity(
				candidateTitle,
				activeVoiceCastIds,
				cast,
			);
			if (candidateErrors.length === 0) {
				draft.title = candidateTitle;
			} else {
				const fallbackErrors = validateYawaTitleIntegrity(
					draft.title,
					activeVoiceCastIds,
					cast,
				);
				if (fallbackErrors.length > 0) {
					throw new StepFailure(
						"title-validation",
						`Invalid title after review (${candidateErrors.join("; ")}); draft title also invalid (${fallbackErrors.join("; ")})`,
					);
				}
				console.warn(
					`[yawa] rejected title_fit "${candidateTitle}" (${candidateErrors.join("; ")}); kept valid draft title "${draft.title}"`,
				);
			}
			writeJsonAtomic(path.join(dir, "creative_authoring.json"), {
				model_routes: {
					title_proposal: titleProposal.receipt,
					title_review: titleReview.receipt,
					draft: authored.receipt,
					title_fit: titleFit.receipt,
					...(openingRepairReceipt
						? { opening_repair: openingRepairReceipt }
						: {}),
				},
				title_proposal: titleProposal.value,
				title_proposal_usage: titleProposal.receipt.usage,
				title_proposal_conversation: titleProposal.receipt.conversation_id,
				title_review: titleReview.value,
				title_review_usage: titleReview.receipt.usage,
				title_review_conversation: titleReview.receipt.conversation_id,
				authoring_usage: authored.receipt.usage,
				authoring_conversation: authored.receipt.conversation_id,
				title_fit: titleFit.value,
				title_fit_usage: titleFit.receipt.usage,
				title_fit_conversation: titleFit.receipt.conversation_id,
			});
		}
	}
	const titleErrors = validateYawaTitleIntegrity(
		draft.title,
		draft.voices.map((v) => v.character_id || v.id),
		cast,
	);
	if (titleErrors.length)
		throw new StepFailure("title-validation", titleErrors.join("; "));
	const failures = validateDraft(draft, config, tools);
	if (failures.length)
		throw new StepFailure("script-validation", failures.join("; "));
	validateTtsInputs(draft);
	if (!existed) writeJsonAtomic(file, draft);
	return draft;
}

function writeAudioCall(
	stage: string,
	call: IrodoriCall,
	target: string,
): void {
	if (fs.existsSync(target)) {
		assertPlayable(target);
		return;
	}
	const raw = path.join(
		path.dirname(target),
		`.${path.basename(target, ".wav")}.${process.pid}.tts.wav`,
	);
	const normalized = path.join(
		path.dirname(target),
		`.${path.basename(target, ".wav")}.${process.pid}.normalized.wav`,
	);
	try {
		const command = [...call.command];
		const outputIndex = command.indexOf("--output-wav");
		if (outputIndex < 0 || !command[outputIndex + 1])
			throw new StepFailure(stage, "Irodori call has no output path");
		command[outputIndex + 1] = raw;
		run(stage, command, { cwd: call.cwd, env: call.env });
		if (!fs.existsSync(raw))
			throw new StepFailure(stage, "TTS returned without an output file");
		assertPlayable(raw);
		run(`${stage}:format`, [
			"ffmpeg",
			"-y",
			"-loglevel",
			"error",
			"-i",
			raw,
			"-ar",
			"48000",
			"-ac",
			"1",
			"-c:a",
			"pcm_s16le",
			normalized,
		]);
		assertPlayable(normalized);
		fs.renameSync(normalized, target);
	} finally {
		if (fs.existsSync(raw)) fs.removeSync(raw);
		if (fs.existsSync(normalized)) fs.removeSync(normalized);
	}
}

function voiceMap(draft: ScriptDraft): Map<string, VoiceDesign> {
	return new Map(draft.voices.map((voice) => [voice.id, voice]));
}

function generateReference(
	draft: ScriptDraft,
	voice: VoiceDesign,
	index: number,
	device: Device,
	dir: string,
): string | undefined {
	const character = resolveCastCharacter(voice);
	if (character) {
		const persistentRef = castReferencePath(ROOT, character.id);
		fs.ensureDirSync(path.dirname(persistentRef));
		if (!fs.existsSync(persistentRef)) {
			const refCall = irodoriCall(config, {
				backendId: draft.production.tts_backend,
				text: character.reference_text,
				caption: character.voice_caption,
				outputWav: persistentRef,
				device,
			});
			writeAudioCall(`cast-reference:${character.id}`, refCall, persistentRef);
		} else {
			assertPlayable(persistentRef);
		}
		return persistentRef;
	}
	if (!voice.reference_text) return undefined;
	const refsDir = path.join(dir, "tts", "references");
	fs.ensureDirSync(refsDir);
	const output = path.join(
		refsDir,
		`voice_${String(index + 1).padStart(3, "0")}.wav`,
	);
	const refCall = irodoriCall(config, {
		backendId: draft.production.tts_backend,
		text: voice.reference_text,
		caption: voice.caption,
		outputWav: output,
		device,
	});
	writeAudioCall(`reference:${voice.id}`, refCall, output);
	return output;
}

function concatEntry(file: string): string {
	return `file '${file.replace(/'/g, "'\\''")}'`;
}

function trimOpeningSilence(audioPath: string): boolean {
	const temporary = path.join(
		path.dirname(audioPath),
		`.${path.basename(audioPath, ".wav")}.${process.pid}.trim.wav`,
	);
	const originalSeconds = probeSeconds(audioPath);
	try {
		run("opening-audio-trim", [
			"ffmpeg",
			"-y",
			"-loglevel",
			"error",
			"-i",
			audioPath,
			"-af",
			"silenceremove=start_periods=1:start_duration=0.30:start_threshold=-48dB:start_silence=0.2",
			"-ar",
			"48000",
			"-ac",
			"1",
			temporary,
		]);
		assertPlayable(temporary);
		const trimmedSeconds = probeSeconds(temporary);
		if (originalSeconds - trimmedSeconds <= 0.05) return false;
		fs.renameSync(temporary, audioPath);
		console.log(
			"[yawa] trimmed " +
				(originalSeconds - trimmedSeconds).toFixed(3) +
				"s of opening silence",
		);
		return true;
	} finally {
		if (fs.existsSync(temporary)) fs.removeSync(temporary);
	}
}

function trimPerformanceBoundarySilence(audioPath: string): boolean {
	const originalSeconds = probeSeconds(audioPath);
	const scan = run("performance-silence-scan", [
		"ffmpeg",
		"-hide_banner",
		"-nostats",
		"-i",
		audioPath,
		"-af",
		"silencedetect=noise=-48dB:d=0.1",
		"-f",
		"null",
		"-",
	]);
	const silencePairs = [
		...scan.matchAll(
			/silence_start:\s*([0-9.]+).*?silence_end:\s*([0-9.]+).*?silence_duration:\s*([0-9.]+)/gs,
		),
	].map((match) => ({
		start: Number(match[1]),
		end: Number(match[2]),
		duration: Number(match[3]),
	}));
	const leading = silencePairs.find(
		(pair) => pair.start <= 0.05 && pair.duration > 0.35,
	);
	const lastPair = silencePairs[silencePairs.length - 1];
	const trailing =
		lastPair &&
		originalSeconds - lastPair.end <= 0.05 &&
		lastPair.duration > 0.35
			? lastPair
			: undefined;
	const trimStart = leading ? Math.max(0, leading.duration - 0.2) : 0;
	const trimEnd = trailing ? Math.max(0, trailing.duration - 0.2) : 0;
	if (trimStart + trimEnd <= 0.05) return false;
	const end = originalSeconds - trimEnd;
	if (end - trimStart < 0.5) {
		throw new StepFailure(
			"tts-audio-boundary-check",
			"performance is mostly silent",
		);
	}
	const temporary = path.join(
		path.dirname(audioPath),
		"." +
			path.basename(audioPath, ".wav") +
			"." +
			process.pid +
			".boundary.wav",
	);
	try {
		run("performance-boundary-trim", [
			"ffmpeg",
			"-y",
			"-loglevel",
			"error",
			"-i",
			audioPath,
			"-af",
			"atrim=start=" +
				trimStart.toFixed(6) +
				":end=" +
				end.toFixed(6) +
				",asetpts=PTS-STARTPTS",
			"-ar",
			"48000",
			"-ac",
			"1",
			temporary,
		]);
		assertPlayable(temporary);
		const trimmedSeconds = probeSeconds(temporary);
		if (
			Math.abs(originalSeconds - trimmedSeconds - (trimStart + trimEnd)) > 0.05
		) {
			throw new StepFailure(
				"tts-audio-boundary-check",
				"audio trim did not match detected silence",
			);
		}
		fs.renameSync(temporary, audioPath);
		console.log(
			"[yawa] trimmed " +
				trimStart.toFixed(3) +
				"s leading and " +
				trimEnd.toFixed(3) +
				"s trailing TTS silence from " +
				path.basename(audioPath),
		);
		return true;
	} finally {
		if (fs.existsSync(temporary)) fs.removeSync(temporary);
	}
}

function renderAudio(draft: ScriptDraft, dir: string, device: Device): string {
	const ttsDir = path.join(dir, "tts");
	fs.ensureDirSync(ttsDir);
	const references = new Map<string, string | undefined>();
	draft.voices.forEach((voice, index) => {
		references.set(
			voice.id,
			generateReference(draft, voice, index, device, dir),
		);
	});
	const performances = flattenPerformances(draft);
	const backend = config.tts.backends[draft.production.tts_backend];
	if (!backend) {
		throw new StepFailure(
			"tts-batch",
			`unknown TTS backend '${draft.production.tts_backend}'`,
		);
	}
	const batchItems: Array<{
		text: string;
		caption: string;
		reference_wav?: string;
		duration_scale?: number;
		output_wav: string;
	}> = [];
	const batchPauses: Array<{ output_wav: string; seconds: number }> = [];
	const files: string[] = [];

	performances.forEach((performance, index) => {
		const basename = `performance_${String(index + 1).padStart(5, "0")}.wav`;
		const output = path.join(ttsDir, basename);
		const voice = voiceMap(draft).get(performance.voice_id);
		if (!voice)
			throw new StepFailure(
				"voice-resolution",
				`unknown voice '${performance.voice_id}'`,
			);
		const spokenText = sanitizeSpokenText(performance.text);
		if (!spokenText) {
			throw new StepFailure(
				"tts-input-check",
				`performance ${index + 1} has no spoken text after removing stage tags`,
			);
		}
		const caption = [voice.caption, performance.acting]
			.filter(Boolean)
			.join("\n");
		batchItems.push({
			text: spokenText,
			caption,
			reference_wav: references.get(performance.voice_id),
			duration_scale: performance.duration_scale,
			output_wav: output,
		});
		files.push(concatEntry(output));
		if ((performance.pause_after_seconds ?? 0) > 0) {
			const pause = path.join(
				ttsDir,
				`pause_${String(index + 1).padStart(5, "0")}.wav`,
			);
			batchPauses.push({
				output_wav: pause,
				seconds: performance.pause_after_seconds ?? 0,
			});
			files.push(concatEntry(pause));
		}
	});

	const manifestPath = path.join(ttsDir, "batch_manifest.json");
	writeJsonAtomic(manifestPath, {
		hf_checkpoint: backend.checkpoint,
		codec_repo: backend.codec,
		num_steps: backend.steps,
		device,
		items: batchItems,
		pauses: batchPauses,
	});
	run(
		"tts-batch",
		[
			"uv",
			"run",
			"--frozen",
			"python",
			path.join(ROOT, "scripts", "yawa_tts_batch.py"),
			manifestPath,
		],
		{ cwd: backend.dir, env: { HF_HOME: config.tts.hf_home } },
	);
	for (const item of batchItems) assertPlayable(item.output_wav);
	const openingPerformance = batchItems[0]?.output_wav;
	if (!openingPerformance || probeSeconds(openingPerformance) > 15) {
		throw new StepFailure(
			"opening-hook-check",
			"first spoken performance must begin at t=0 and finish within 15 seconds",
		);
	}
	const openingSilenceTrimmed = trimOpeningSilence(openingPerformance);
	let performanceSilenceTrimmed = openingSilenceTrimmed;
	for (const item of batchItems) {
		performanceSilenceTrimmed =
			trimPerformanceBoundarySilence(item.output_wav) ||
			performanceSilenceTrimmed;
	}
	for (const pause of batchPauses) assertPlayable(pause.output_wav);
	const list = path.join(ttsDir, "concat.txt");
	writeTextAtomic(list, `${files.join("\n")}\n`);
	const raw = path.join(ttsDir, "joined.wav");
	if (performanceSilenceTrimmed || !fs.existsSync(raw)) {
		const temp = path.join(ttsDir, `.joined.${process.pid}.tmp.wav`);
		try {
			run("audio-concat", [
				"ffmpeg",
				"-y",
				"-loglevel",
				"error",
				"-f",
				"concat",
				"-safe",
				"0",
				"-i",
				list,
				"-ar",
				"48000",
				"-ac",
				"1",
				temp,
			]);
			assertPlayable(temp);
			fs.renameSync(temp, raw);
		} finally {
			if (fs.existsSync(temp)) fs.removeSync(temp);
		}
	} else assertPlayable(raw);
	const output = path.join(dir, "final_mix.wav");
	if (!performanceSilenceTrimmed && fs.existsSync(output)) {
		assertPlayable(output);
		return output;
	}
	const mix = draft.production.mix;
	if (!mix) {
		fs.copyFileSync(raw, output);
		assertPlayable(output);
		return output;
	}
	const temp = path.join(dir, `.final_mix.${process.pid}.tmp.wav`);
	try {
		run("audio-mix", [
			"ffmpeg",
			"-y",
			"-loglevel",
			"error",
			"-i",
			raw,
			"-af",
			`loudnorm=I=${mix.target_lufs}:TP=${mix.true_peak_db}:LRA=${mix.loudness_range}`,
			"-ar",
			"48000",
			"-ac",
			"1",
			temp,
		]);
		assertPlayable(temp);
		fs.renameSync(temp, output);
	} finally {
		if (fs.existsSync(temp)) fs.removeSync(temp);
	}
	return output;
}

function generateImage(
	toolId: string,
	prompt: string,
	size: string,
	target: string,
	stage: string,
): void {
	if (fs.existsSync(target)) {
		probeImage(target);
		return;
	}
	const tool = config.image_tools[toolId];
	if (!tool) throw new StepFailure(stage, `unknown image tool '${toolId}'`);
	const temp = path.join(
		path.dirname(target),
		`.${path.basename(target, ".png")}.${process.pid}.tmp.png`,
	);
	try {
		run(stage, [tool.command, prompt, temp, "--size", size]);
		probeImage(temp);
		fs.renameSync(temp, target);
	} finally {
		if (fs.existsSync(temp)) fs.removeSync(temp);
	}
}

function renderImages(
	draft: ScriptDraft,
	dir: string,
): {
	thumbnail?: string;
} {
	const thumbnailSource = path.join(dir, "thumbnail_source.png");
	const thumbnail = path.join(dir, config.thumbnail.file);
	const toolId =
		draft.production.image_tool ??
		(draft.thumbnail_prompt ? Object.keys(config.image_tools)[0] : undefined);
	const imageSettings = toolId ? config.image_tools[toolId] : undefined;
	const enabled = shouldGenerateYawaImages();
	const requested = Boolean(enabled && toolId && draft.thumbnail_prompt);
	const errors: string[] = [];
	const readable = (file: string) => {
		try {
			return fs.existsSync(file) && Boolean(probeImage(file));
		} catch {
			return false;
		}
	};
	const existing = readable(thumbnail) ? { thumbnail } : {};
	if (!enabled)
		return record(existing, "YAWA_GENERATE_IMAGES disabled by environment");
	if (!requested)
		return record(existing, "no image tool or image prompt selected");
	if (requested && (!imageSettings || !Bun.which(imageSettings.command))) {
		errors.push(`image tool unavailable: ${toolId}`);
	} else if (requested && imageSettings && toolId && draft.thumbnail_prompt) {
		try {
			generateImage(
				toolId,
				draft.thumbnail_prompt,
				draft.production.thumbnail_size ?? imageSettings.size,
				thumbnailSource,
				"thumbnail-generation",
			);
		} catch (error) {
			errors.push(error instanceof Error ? error.message : String(error));
		}
		if (readable(thumbnailSource)) {
			if (!readable(thumbnail)) {
				const temp = path.join(dir, `.thumbnail.${process.pid}.tmp.jpg`);
				try {
					run("thumbnail-render", [
						"ffmpeg",
						"-y",
						"-loglevel",
						"error",
						"-i",
						thumbnailSource,
						"-vf",
						`scale=${config.thumbnail.width}:${config.thumbnail.height}:force_original_aspect_ratio=increase,crop=${config.thumbnail.width}:${config.thumbnail.height}`,
						"-q:v",
						String(config.thumbnail.quality),
						temp,
					]);
					fs.renameSync(temp, thumbnail);
				} catch (error) {
					errors.push(error instanceof Error ? error.message : String(error));
				} finally {
					if (fs.existsSync(temp)) fs.removeSync(temp);
				}
			}
			if (readable(thumbnail)) {
				const dimensions = probeImage(thumbnail);
				if (
					dimensions.width !== config.thumbnail.width ||
					dimensions.height !== config.thumbnail.height
				) {
					errors.push(
						"generated thumbnail dimensions differ from runtime settings",
					);
				} else {
					return record({ thumbnail });
				}
			}
		}
	}
	return record({
		...(readable(thumbnail) ? { thumbnail } : {}),
	});

	function record(outputs: { thumbnail?: string }, reason?: string) {
		const status = !requested
			? "omitted"
			: errors.length
				? outputs.thumbnail
					? "partial"
					: "failed"
				: "complete";
		const report = {
			status,
			...(reason ? { reason } : {}),
			...(errors.length ? { errors } : {}),
			at: new Date().toISOString(),
		};
		try {
			writeJsonAtomic(path.join(dir, "image_generation.json"), report);
		} catch (error) {
			console.warn(
				`[yawa] image status could not be recorded: ${String(error)}`,
			);
		}
		if (errors.length)
			console.warn(
				`[yawa] optional image generation ${status}; continuing to video and publication: ${errors.join("; ")}`,
			);
		return outputs;
	}
}

function renderLoopMix(audio: string, dir: string, minutes: number): string {
	const targetSeconds = minutes * 60;
	const sourceSeconds = probeSeconds(audio);
	const sourceHash = fileHash(audio);
	const output = path.join(dir, `final_mix.loop-${minutes}m.wav`);
	const receiptPath = `${output}.json`;
	if (fs.existsSync(output)) {
		if (!fs.existsSync(receiptPath))
			throw new StepFailure(
				"video-audio",
				`existing loop mix has no receipt: ${path.basename(output)}`,
			);
		const receipt = fs.readJsonSync(receiptPath) as {
			source_sha256?: string;
			output_sha256?: string;
			target_minutes?: number;
		};
		if (
			receipt.source_sha256 !== sourceHash ||
			receipt.output_sha256 !== fileHash(output) ||
			receipt.target_minutes !== minutes ||
			Math.abs(probeSeconds(output) - targetSeconds) >
				Math.max(config.audit.duration_tolerance_seconds, 0.25)
		)
			throw new StepFailure(
				"video-audio",
				`existing loop mix receipt does not match its source: ${path.basename(output)}`,
			);
		return output;
	}
	const loopCount = Math.max(
		1,
		Math.ceil((targetSeconds + 1) / Math.max(1, sourceSeconds - 1)),
	);
	const filter = buildYawaLoopMixFilter(loopCount, targetSeconds);
	const temp = path.join(
		dir,
		`.final_mix.loop-${minutes}m.${process.pid}.tmp.wav`,
	);
	try {
		const inputArgs = Array.from({ length: loopCount }, () => [
			"-i",
			audio,
		]).flat();
		run("video-audio", [
			"ffmpeg",
			"-y",
			"-loglevel",
			"error",
			...inputArgs,
			"-filter_complex",
			filter,
			"-map",
			"[outa]",
			"-ar",
			"48000",
			"-ac",
			"1",
			"-c:a",
			"pcm_s24le",
			temp,
		]);
		const outputSeconds = assertPlayable(temp);
		if (
			Math.abs(outputSeconds - targetSeconds) >
			Math.max(config.audit.duration_tolerance_seconds, 0.25)
		)
			throw new StepFailure(
				"video-audio",
				`loop mix duration does not equal ${minutes} minutes`,
			);
		fs.renameSync(temp, output);
		writeJsonAtomic(receiptPath, {
			source_sha256: sourceHash,
			output_sha256: fileHash(output),
			target_minutes: minutes,
			loop_count: loopCount,
			crossfade_seconds: 1,
			created_at: new Date().toISOString(),
		});
		console.log(
			`[yawa] loop mix duration=${minutes}m loops=${loopCount} crossfade=1s`,
		);
		return output;
	} finally {
		if (fs.existsSync(temp)) fs.removeSync(temp);
	}
}

function renderVideo(
	_draft: ScriptDraft,
	sourceAudio: string,
	dir: string,
): string {
	const loopMinutes = parseYawaLoopMixMinutes(
		process.env.YT3_YAWA_LOOP_MIX_MINUTES,
	);
	const audio = loopMinutes
		? renderLoopMix(sourceAudio, dir, loopMinutes)
		: sourceAudio;
	const output = path.join(dir, config.video.file);
	const audioSeconds = probeSeconds(audio);
	const record = path.join(dir, `${path.parse(output).name}.jizura.json`);
	const audioHash = fileHash(audio);
	if (fs.existsSync(output)) {
		const existing = probeVideo(output);
		const videoTol = Number.isFinite(config.audit.duration_tolerance_seconds)
			? Math.max(config.audit.duration_tolerance_seconds, 0.25)
			: 0.25;
		if (Math.abs(existing.seconds - audioSeconds) > videoTol)
			throw new StepFailure(
				"video-check",
				"existing video duration differs from the audio",
			);
		if (fs.existsSync(record)) {
			const provenance = fs.readJsonSync(record) as {
				tool?: string;
				editor_version?: number;
				jizura_version?: string;
				jizura_sha256?: string;
				source_audio_sha256?: string;
				video_sha256?: string;
				width?: number;
				height?: number;
				fps?: number;
			};
			if (
				provenance.tool !== "jizura" ||
				provenance.editor_version !== 3 ||
				provenance.jizura_version !==
					fs
						.readFileSync(
							path.join(ROOT, "vendor", "jizura", "VERSION"),
							"utf-8",
						)
						.trim() ||
				!provenance.jizura_sha256 ||
				provenance.source_audio_sha256 !== audioHash ||
				provenance.video_sha256 !== fileHash(output) ||
				provenance.width !== 1920 ||
				provenance.height !== 1080 ||
				provenance.fps !== 24
			)
				throw new StepFailure(
					"video-render",
					"existing JIZURA provenance does not match its audio or file",
				);
		}
		return output;
	}
	run("video-render", [
		"uv",
		"run",
		"--frozen",
		"--group",
		"pv",
		"python",
		"scripts/yawa_jizura.py",
		audio,
		path.join(dir, "script.json"),
		path.join(dir, "tts"),
		output,
	]);
	if (!fs.existsSync(record))
		throw new StepFailure("video-render", "JIZURA provenance was not recorded");
	const provenance = fs.readJsonSync(record) as {
		tool?: string;
		editor_version?: number;
		jizura_version?: string;
		jizura_sha256?: string;
		source_audio_sha256?: string;
		video_sha256?: string;
		width?: number;
		height?: number;
		fps?: number;
	};
	if (
		provenance.tool !== "jizura" ||
		provenance.editor_version !== 3 ||
		provenance.jizura_version !==
			fs
				.readFileSync(path.join(ROOT, "vendor", "jizura", "VERSION"), "utf-8")
				.trim() ||
		!provenance.jizura_sha256 ||
		provenance.source_audio_sha256 !== audioHash ||
		provenance.video_sha256 !== fileHash(output) ||
		provenance.width !== 1920 ||
		provenance.height !== 1080 ||
		provenance.fps !== 24
	)
		throw new StepFailure(
			"video-render",
			"JIZURA provenance does not match its audio or file",
		);
	const rendered = probeVideo(output);
	const videoTol = Number.isFinite(config.audit.duration_tolerance_seconds)
		? Math.max(config.audit.duration_tolerance_seconds, 0.25)
		: 0.25;
	if (Math.abs(rendered.seconds - audioSeconds) > videoTol)
		throw new StepFailure(
			"video-check",
			`video ${rendered.width}x${rendered.height} ${rendered.seconds.toFixed(2)}s differs from expected output`,
		);
	return output;
}

function acquireLock(dir: string): string {
	const lock = path.join(dir, ".prepare.lock");
	let fd: number;
	try {
		fd = fs.openSync(lock, "wx");
	} catch {
		throw new StepFailure("run-lock", `another prepare may be active: ${lock}`);
	}
	fs.writeFileSync(
		fd,
		JSON.stringify({
			pid: process.pid,
			host: os.hostname(),
			started_at: new Date().toISOString(),
		}),
	);
	fs.closeSync(fd);
	return lock;
}

function assertDate(date: string): void {
	const parsed = new Date(`${date}T00:00:00.000Z`);
	if (
		!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
		!Number.isFinite(parsed.valueOf()) ||
		parsed.toISOString().slice(0, 10) !== date
	)
		throw new Error("DATE must be a real YYYY-MM-DD date");
}

async function prepare(date: string, slot?: string): Promise<void> {
	assertDate(date);
	if (slot && !/^[a-z0-9]+$/.test(slot))
		throw new Error("SLOT must be lowercase letters or digits");
	if (process.getuid?.() === 0)
		throw new Error("yawa daily must not run as root; use the kafka user");
	const name = `${config.run.name_prefix}${date}${slot ? `-${slot}` : ""}`;
	const dir = path.join(bucket, name);
	fs.ensureDirSync(dir);
	const lock = acquireLock(dir);
	const removeLockHandlers = installPrepareLockSignalCleanup(lock);
	let stage = "preflight";
	try {
		const existingState = path.join(dir, "publish", "state.json");
		const action = preparationAction({
			publishVerified:
				fs.existsSync(existingState) &&
				fs.readJsonSync(existingState).phase === "VERIFIED",
		});
		if (action === "skip_verified") {
			console.log(
				`[yawa] ${name} is VERIFIED; existing artifacts are left untouched`,
			);
			await syncRunIsolated("yawa", name);
			return;
		}
		const device = requestedDevice();
		const tools = availableTools();
		preflight(tools, device);
		stage = "script-generation";
		const draft = generateScript(dir, tools);
		stage = "audio-production";
		const audio = renderAudio(draft, dir, device);
		stage = "image-production";
		const images = renderImages(draft, dir);
		stage = "video-render";
		const video = renderVideo(draft, audio, dir);
		const audioSeconds = probeSeconds(audio);
		const videoSeconds = probeVideo(video).seconds;
		const title = buildTitle(draft);
		const description = buildDescription(draft, config);
		const tags = buildTags(draft);
		stage = "technical-audit";
		const report = yawaAudit(
			{
				audioSeconds,
				videoSeconds,
				metadataValid: true,
			},
			config,
		);
		writeJsonAtomic(path.join(dir, "audit", "result.json"), report);
		const failures = Object.entries(report).filter(
			([, item]) => item.status !== "PASS",
		);
		if (failures.length)
			throw new StepFailure(
				"technical-audit",
				failures.map(([key]) => key).join(", "),
			);
		writeJsonAtomic(path.join(dir, "state.json"), {
			run_id: `${config.run.bucket}/${name}`,
			bucket: config.run.bucket,
			status: "READY",
			...(process.env.YAWA_SERIES?.trim()
				? {
						series_id: process.env.YAWA_SERIES.trim(),
						series_episode: Number(process.env.YAWA_EPISODE || "1"),
					}
				: {}),
			video_path: video,
			...(images.thumbnail ? { thumbnail_path: images.thumbnail } : {}),
			contains_synthetic_media: true,
			metadata: { title, thumbnail_title: title, description, tags },
		});
		console.log(
			JSON.stringify({
				run_id: `${config.run.bucket}/${name}`,
				title,
				audio_seconds: audioSeconds,
				video_path: video,
				...(images.thumbnail ? { thumbnail_path: images.thumbnail } : {}),
			}),
		);
		await syncRunIsolated("yawa", name);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		try {
			writeJsonAtomic(path.join(dir, "failure.json"), {
				run_id: `${config.run.bucket}/${name}`,
				stage: error instanceof StepFailure ? error.stage : stage,
				message,
				at: new Date().toISOString(),
			});
		} catch (recordError) {
			console.error(
				`[yawa] could not write failure record: ${String(recordError)}`,
			);
		}
		throw error;
	} finally {
		removeLockHandlers();
	}
}

const [command, date, slot] = process.argv.slice(2);
if (command === "preflight") {
	const tools = availableTools();
	preflight(tools, requestedDevice());
	console.log(JSON.stringify({ status: "READY", tools }));
} else if (command === "prepare" && date) {
	await prepare(date, slot);
} else {
	throw new Error("usage: yawa_daily.ts preflight | prepare YYYY-MM-DD [slot]");
}
