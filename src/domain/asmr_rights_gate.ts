const RIGHTS_COLUMNS = ["O", "P", "Q", "R", "S", "T"] as const;

export type RightsCell = {
	value: string;
	verified: boolean;
	evidence_url: string;
};

export type AsmrRightsGateInput = {
	workId: string;
	sheetHttpStatus: number;
	columns: Partial<Record<(typeof RIGHTS_COLUMNS)[number], RightsCell | null>>;
};

export type AsmrRightsGateResult = {
	status: "GO" | "NO-GO";
	checked_columns: string[];
	issues: string[];
};

/** Validates O–T upstream rights evidence before ASMR TTS or rendering may begin. */
export function validateAsmrRights(
	input: AsmrRightsGateInput,
): AsmrRightsGateResult {
	const issues: string[] = [];
	if (input.workId !== "bs6aGuhVnXk0") issues.push("unsupported_work_id");
	if (input.sheetHttpStatus !== 200) {
		issues.push(
			input.sheetHttpStatus === 401
				? "sheet_http_401_unverified"
				: `sheet_http_${input.sheetHttpStatus}_not_verified`,
		);
	}
	for (const column of RIGHTS_COLUMNS) {
		const cell = input.columns[column];
		if (!cell || typeof cell.value !== "string" || !cell.value.trim()) {
			issues.push(`${column}_missing_rights_metadata`);
			continue;
		}
		if (cell.verified !== true)
			issues.push(`${column}_not_explicitly_verified`);
		try {
			const evidenceUrl = new URL(cell.evidence_url);
			if (evidenceUrl.protocol !== "https:") {
				issues.push(`${column}_evidence_must_use_https`);
			}
		} catch {
			issues.push(`${column}_evidence_url_missing_or_invalid`);
		}
	}
	return {
		status: issues.length === 0 ? "GO" : "NO-GO",
		checked_columns: [...RIGHTS_COLUMNS],
		issues,
	};
}
