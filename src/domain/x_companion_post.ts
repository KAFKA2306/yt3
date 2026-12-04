import { assertEditorialValueText } from "./editorial_value.js";

export function buildXCompanionPost(input: {
	title: string;
	description: string;
	videoUrl?: string;
	maxLength?: number;
}): string {
	const title = input.title.trim();
	const paragraphs = input.description
		.split(/\n\s*\n/u)
		.map((part) => part.trim())
		.filter(Boolean);
	const lead = paragraphs.find((part) => !/^https?:\/\//iu.test(part));
	const sourceUrl =
		input.description.match(/https?:\/\/[^\s<>]+/iu)?.[0] ?? input.videoUrl;
	if (!title || !lead || !sourceUrl)
		throw new Error("X_COMPANION_REQUIRES_TITLE_INLINE_VALUE_AND_SOURCE_LINK");
	assertEditorialValueText(`${title}\n${lead}`, "X companion post");
	const post = `${title}\n\n${lead}\n\n${sourceUrl}`;
	const maxLength = input.maxLength ?? 280;
	if (Array.from(post).length > maxLength)
		throw new Error(
			`X_COMPANION_EXCEEDS_LIMIT: ${Array.from(post).length}/${maxLength}`,
		);
	return post;
}
