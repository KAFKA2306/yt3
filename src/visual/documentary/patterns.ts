import type {
	CinematicMotionPreset,
	CinematicScene,
	CinematicTransitionPreset,
} from "./schema.js";

export type CinematicTransitionPresetSpec = {
	id: CinematicTransitionPreset;
	label: string;
	description: string;
};

export const CINEMATIC_TRANSITION_PRESETS: Record<
	CinematicTransitionPreset,
	CinematicTransitionPresetSpec
> = {
	none: {
		id: "none",
		label: "カット",
		description: "切り替え効果なし。テンポ重視の連続シーン向け。",
	},
	fade: {
		id: "fade",
		label: "フェード",
		description: "滑らかなクロスフェード。章や雰囲気の転換向け。",
	},
	slide: {
		id: "slide",
		label: "スライド",
		description: "springTiming の横スライド。論点・図表の展開向け。",
	},
	wipe: {
		id: "wipe",
		label: "ワイプ",
		description: "方向性のあるワイプ。場面の一新や強調カット向け。",
	},
};

export type CinematicTemplateName = CinematicScene["template"];

export type CinematicMotionPresetSpec = {
	id: CinematicMotionPreset;
	label: string;
	description: string;
};

export const CINEMATIC_MOTION_PRESETS: Record<
	CinematicMotionPreset,
	CinematicMotionPresetSpec
> = {
	none: {
		id: "none",
		label: "固定",
		description: "カメラ移動なし。細かい表や数値の読み上げ向け。",
	},
	ken_burns: {
		id: "ken_burns",
		label: "Ken Burns",
		description: "緩やかなズームイン＋微細なパン。導入やイラスト場面の定番。",
	},
	slow_pan: {
		id: "slow_pan",
		label: "スローパン",
		description: "横方向にゆっくり移動。年表や横長グラフに相性が良い。",
	},
	spotlight: {
		id: "spotlight",
		label: "スポットライト",
		description: "わずかな寄り＋周辺減光ビネット。山場・結論の強調向け。",
	},
};

export type CinematicTemplatePattern = {
	template: CinematicTemplateName;
	label: string;
	bestFor: string;
	defaultMotion: CinematicMotionPreset;
	defaultTone: "light" | "warm" | "dark" | "violet";
};

export const CINEMATIC_TEMPLATE_CATALOG: readonly CinematicTemplatePattern[] = [
	{
		template: "chapter",
		label: "章扉",
		bestFor: "構成の切り替え・話題の転換点（上部進捗バーの区切りにも使われる）",
		defaultMotion: "none",
		defaultTone: "light",
	},
	{
		template: "hero",
		label: "全画面イラスト",
		bestFor: "冒頭フック・物語の象徴シーン・視覚的な山場",
		defaultMotion: "ken_burns",
		defaultTone: "dark",
	},
	{
		template: "stat",
		label: "巨大数字",
		bestFor: "衝撃的な割合・金額・倍数のカウントアップ強調",
		defaultMotion: "spotlight",
		defaultTone: "dark",
	},
	{
		template: "compare",
		label: "横棒比較",
		bestFor: "2〜4項目の規模差・シェア比較",
		defaultMotion: "none",
		defaultTone: "light",
	},
	{
		template: "line_chart",
		label: "折れ線グラフ",
		bestFor: "時系列の推移・急騰／急落・予測カーブの可視化",
		defaultMotion: "slow_pan",
		defaultTone: "light",
	},
	{
		template: "timeline",
		label: "年表",
		bestFor: "出来事の順序・予言と現実の照合・フェーズ進行",
		defaultMotion: "slow_pan",
		defaultTone: "warm",
	},
	{
		template: "audiogram",
		label: "オーディオグラム",
		bestFor: "音声連動の波形ビジュアル（template-audiogram 準拠）",
		defaultMotion: "none",
		defaultTone: "dark",
	},
	{
		template: "quote",
		label: "引用・問い",
		bestFor: "原典の印象的な一節・視聴者への問いかけ",
		defaultMotion: "spotlight",
		defaultTone: "warm",
	},
	{
		template: "flow",
		label: "因果フロー",
		bestFor: "メカニズム・連鎖構造・2〜5ステップの手順",
		defaultMotion: "none",
		defaultTone: "light",
	},
	{
		template: "list",
		label: "箇条書き／封じ込め",
		bestFor: "論点の整理・反論の取り消し線アニメ",
		defaultMotion: "none",
		defaultTone: "light",
	},
	{
		template: "end",
		label: "締め",
		bestFor: "最後の問い・余韻のクロージング",
		defaultMotion: "spotlight",
		defaultTone: "dark",
	},
];

export function recommendMotionForTemplate(
	template: CinematicTemplateName,
): CinematicMotionPreset {
	return (
		CINEMATIC_TEMPLATE_CATALOG.find((item) => item.template === template)
			?.defaultMotion ?? "none"
	);
}
