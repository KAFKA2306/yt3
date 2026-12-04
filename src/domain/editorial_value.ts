const WITHHELD_VALUE_PATTERNS: ReadonlyArray<RegExp> = [
	/続きは(?:リプ欄|固定リプ|コメント欄|返信欄)/u,
	/(?:詳細|答え|真相|結論)は(?:固定リプ|リプ欄|コメント欄|最後|後半|本編で)/u,
	/(?:固定リプ|リプ欄|コメント欄)を(?:見て|確認して)/u,
	/(?:コメント|リプ|返信)して(?:ください|ね|くれたら)/u,
	/(?:最後まで|続きも)見ないと(?:分から|わから|理解でき)/u,
	/(?:you won't believe|wait until the end|full story in the replies|link in bio)/iu,
];

export type EditorialValueIssue = {
	code: "withheld_value_or_engagement_bait";
	match: string;
};

/** Detect explicit payoff withholding and engagement bait in public-facing copy. */
export function auditEditorialValueText(text: string): EditorialValueIssue[] {
	return WITHHELD_VALUE_PATTERNS.flatMap((pattern) => {
		const match = text.match(pattern)?.[0];
		return match
			? [{ code: "withheld_value_or_engagement_bait" as const, match }]
			: [];
	});
}

export function assertEditorialValueText(text: string, field: string): void {
	const issues = auditEditorialValueText(text);
	if (issues.length) {
		throw new Error(
			`EDITORIAL_VALUE_WITHHELD: ${field}: ${issues.map(({ match }) => match).join(", ")}`,
		);
	}
}
