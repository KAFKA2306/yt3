import { z } from "zod";
import { withKafbrandVoiceCredit } from "../kafbrand_credit.js";
import type { ByosanFeatureSource, ByosanFeatureSpec } from "./feature_spec.js";

const nonEmptyString = z.string().min(1);

export const ByosanChaptersConfigSchema = z.object({
	min_chapter_seconds: z.number().positive(),
	headings: z.object({
		key_points: nonEmptyString,
		chapters: nonEmptyString,
		references: nonEmptyString,
	}),
});

export type ByosanChaptersConfig = z.infer<typeof ByosanChaptersConfigSchema>;

type ChapterSpan = { headline: string; duration: number };

type Chapter = { start: number; title: string };

type ByosanDescriptionFields =
	| "descriptionLead"
	| "descriptionBullets"
	| "sources";

export type ByosanDescriptionInput = Pick<
	ByosanFeatureSpec,
	ByosanDescriptionFields
>;

type ChapterDraft = { start: number; duration: number; title: string };

export function formatChapterTimestamp(seconds: number): string {
	const rounded = Math.max(0, Math.floor(seconds));
	const hours = Math.floor(rounded / 3600);
	const minutes = Math.floor((rounded % 3600) / 60);
	const secs = rounded % 60;
	return hours > 0
		? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
		: `${minutes}:${String(secs).padStart(2, "0")}`;
}

function groupByHeadline(timeline: readonly ChapterSpan[]): ChapterDraft[] {
	const chapters: ChapterDraft[] = [];
	let cursor = 0;
	for (const span of timeline) {
		const last = chapters.at(-1);
		if (last && last.title === span.headline) {
			last.duration += span.duration;
		} else {
			chapters.push({
				start: cursor,
				duration: span.duration,
				title: span.headline,
			});
		}
		cursor += span.duration;
	}
	return chapters;
}

function mergeShortChapters(
	chapters: ChapterDraft[],
	minSeconds: number,
): ChapterDraft[] {
	const merged: ChapterDraft[] = [];
	for (const chapter of chapters) {
		const open = merged.at(-1);
		if (open && open.duration < minSeconds) {
			open.duration += chapter.duration;
		} else {
			merged.push({ ...chapter });
		}
	}
	const last = merged.at(-1);
	const previous = merged.at(-2);
	if (last && previous && last.duration < minSeconds) {
		previous.duration += last.duration;
		merged.pop();
	}
	return merged;
}

export function planByosanChapters(
	timeline: readonly ChapterSpan[],
	config: ByosanChaptersConfig,
): Chapter[] {
	return mergeShortChapters(
		groupByHeadline(timeline),
		config.min_chapter_seconds,
	).map(({ start, title }) => ({ start, title }));
}

export function buildByosanDescription(
	spec: ByosanDescriptionInput,
	timeline: readonly ChapterSpan[],
	config: ByosanChaptersConfig,
): string {
	const chapters = planByosanChapters(timeline, config)
		.map(
			(chapter) => `${formatChapterTimestamp(chapter.start)} ${chapter.title}`,
		)
		.join("\n");
	const sourceBlock = (sources: readonly ByosanFeatureSource[]): string =>
		sources.map((source) => `${source.name}\n${source.url}`).join("\n\n");
	const bullets = spec.descriptionBullets
		.map((bullet) => `・${bullet}`)
		.join("\n");
	// 秒算マネーは kafbrand の声で話すため、表記は説明文の末尾に必ず入る。
	return withKafbrandVoiceCredit(
		[
			spec.descriptionLead,
			`${config.headings.key_points}\n${bullets}`,
			`${config.headings.chapters}\n${chapters}`,
			...(spec.sources.length > 0
				? [`${config.headings.references}\n${sourceBlock(spec.sources)}`]
				: []),
		].join("\n\n"),
	);
}
