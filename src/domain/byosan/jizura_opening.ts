import type { ByosanFeatureSegment } from "./feature_spec.js";

/**
 * JIZURA's opening shows two metric cues. A single stat can already contain
 * both grounded sides of a comparison; split that source-provided value only
 * when it has one explicit arrow and keep all other stat fields unchanged.
 */
export function resolveByosanJizuraOpeningStats(
	stats: ByosanFeatureSegment["stats"],
): ByosanFeatureSegment["stats"] {
	if (stats.length >= 2) return stats;
	const stat = stats[0];
	const pair = stat?.value.split(/\s*(?:→|⇒|->)\s*/u);
	if (!stat || !pair || pair.length !== 2 || !pair[0] || !pair[1]) {
		throw new Error("BYOSAN_JIZURA_OPENING_STATS_MISSING");
	}
	return pair.map((value) => ({ ...stat, value }));
}
