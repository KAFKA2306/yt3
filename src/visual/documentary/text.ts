const CLOSING_PUNCT = /^[、。，．！？!?」』）\])】》〉：；…ー・%]/;
const OPENING_PUNCT = /[「『（\[【《〈(]$/;
const HIRAGANA_ONLY = /^[\u3040-\u309F]+$/;
const ASCII_NUMBER_OR_SYMBOL = /^[0-9.,:%+\-−/$¥€£ ]$/;

/**
 * Estimate visual width in `em` units for mixed Japanese / ASCII strings.
 */
export function estimateVisualWidth(text: string): number {
	let width = 0;
	for (const ch of text) {
		if (ch === " ") {
			width += 0.35;
		} else if (ASCII_NUMBER_OR_SYMBOL.test(ch)) {
			width += 0.58;
		} else if (ch.charCodeAt(0) < 0x80) {
			width += 0.65;
		} else {
			width += 1.0;
		}
	}
	return width;
}

/**
 * Compute a safe font size for StatCard numeric/value labels so longer values
 * like `165ページ` or `167ページ` never overflow the card border.
 */
export function computeStatFontSize(valueText: string, large: boolean): number {
	const base = large ? 148 : 82;
	const min = large ? 56 : 38;
	const threshold = large ? 3.5 : 3.3;
	const width = estimateVisualWidth(valueText);
	if (width <= threshold) {
		return base;
	}
	return Math.max(min, Math.round(base * (threshold / width)));
}

/**
 * Split Japanese text into bunsetsu-like non-breaking chunks using
 * `Intl.Segmenter("ja", { granularity: "word" })` plus punctuation and
 * hiragana particle/conjugation attachment rules.
 */
export function segmentJapaneseBunsetsu(text: string): string[] {
	const trimmed = text.trim();
	if (!trimmed) return [];

	const raw: string[] = [];
	if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
		const segmenter = new Intl.Segmenter("ja", { granularity: "word" });
		for (const part of segmenter.segment(trimmed)) {
			if (part.segment.length > 0) {
				raw.push(part.segment);
			}
		}
	} else {
		raw.push(...trimmed.split(/([、。！？]+)/).filter(Boolean));
	}

	const chunks: string[] = [];
	for (const token of raw) {
		if (chunks.length === 0) {
			chunks.push(token);
			continue;
		}
		const prev = chunks[chunks.length - 1] ?? "";
		const isWhitespace = /^\s+$/.test(token);
		const prevEndsWithOpen = OPENING_PUNCT.test(prev);
		const prevEndsWithSentenceOrComma = /[、。！？!?]$/.test(prev);
		const startsWithClose = CLOSING_PUNCT.test(token);
		const isShortHiraganaSuffix =
			!prevEndsWithSentenceOrComma &&
			!prevEndsWithOpen &&
			HIRAGANA_ONLY.test(token) &&
			Array.from(token).length <= 2;

		if (
			prevEndsWithOpen ||
			startsWithClose ||
			(isShortHiraganaSuffix && !/^\s+$/.test(prev))
		) {
			chunks[chunks.length - 1] = prev + token;
		} else if (isWhitespace && !/\s$/.test(prev)) {
			chunks[chunks.length - 1] = prev + token;
		} else {
			chunks.push(token);
		}
	}

	return chunks;
}

/**
 * Break a Japanese caption into balanced natural lines without splitting words
 * or verb conjugations (e.g. `警戒し`, `しました`).
 */
export function splitJapaneseCaptionLines(
	text: string,
	maxVisualWidth = 30,
): string[] {
	const trimmed = text.trim();
	if (!trimmed) return [];

	const totalWidth = estimateVisualWidth(trimmed);
	if (totalWidth <= maxVisualWidth) {
		return [trimmed];
	}

	const chunks = segmentJapaneseBunsetsu(trimmed);
	if (chunks.length <= 1) {
		return [trimmed];
	}

	const lineCount = Math.max(2, Math.ceil(totalWidth / maxVisualWidth));
	const targetWidth = totalWidth / lineCount;

	// Fast balanced 2-line split: prefer sentence end, then comma, then bunsetsu boundary.
	if (lineCount === 2) {
		let bestIdx = 1;
		let bestScore = Number.POSITIVE_INFINITY;
		let accWidth = 0;

		for (let i = 0; i < chunks.length - 1; i++) {
			const chunk = chunks[i] ?? "";
			accWidth += estimateVisualWidth(chunk);
			const distance = Math.abs(accWidth - targetWidth);

			let bonus = 0;
			if (/[。！？!?]\s*$/.test(chunk)) {
				bonus = -10;
			} else if (/[、，]\s*$/.test(chunk)) {
				bonus = -5;
			}

			// Avoid very lopsided lines (e.g. 1 short word alone).
			const rightWidth = totalWidth - accWidth;
			const lopsidedPenalty =
				accWidth < 6 || rightWidth < 6 ? 12 : 0;

			const score = distance + bonus + lopsidedPenalty;
			if (score < bestScore) {
				bestScore = score;
				bestIdx = i + 1;
			}
		}

		const first = chunks.slice(0, bestIdx).join("").trim();
		const second = chunks.slice(bestIdx).join("").trim();
		return [first, second].filter(Boolean);
	}

	// Greedy wrap for 3+ lines along bunsetsu boundaries.
	const lines: string[] = [];
	let current = "";
	let currentWidth = 0;
	for (const chunk of chunks) {
		const chunkWidth = estimateVisualWidth(chunk);
		if (current && currentWidth + chunkWidth > maxVisualWidth) {
			lines.push(current.trim());
			current = chunk;
			currentWidth = chunkWidth;
		} else {
			current += chunk;
			currentWidth += chunkWidth;
		}
	}
	if (current.trim()) {
		lines.push(current.trim());
	}
	return lines;
}
