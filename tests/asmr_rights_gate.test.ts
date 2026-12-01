import { describe, expect, test } from "bun:test";
import { validateAsmrRights } from "../src/domain/asmr_rights_gate.js";

const verifiedColumns = () =>
	Object.fromEntries(
		["O", "P", "Q", "R", "S", "T"].map((column) => [
			column,
			{
				value: `rights metadata ${column}`,
				verified: true,
				evidence_url: "https://example.test/rights-evidence",
			},
		]),
	);

describe("ASMR rights gate", () => {
	test("allows TTS/render only with HTTP 200 and verified O–T evidence", () => {
		expect(
			validateAsmrRights({
				workId: "bs6aGuhVnXk0",
				sheetHttpStatus: 200,
				columns: verifiedColumns(),
			}),
		).toEqual({
			status: "GO",
			checked_columns: ["O", "P", "Q", "R", "S", "T"],
			issues: [],
		});
	});

	test("HTTP 401 is fail-closed even if a stale export contains rights values", () => {
		const result = validateAsmrRights({
			workId: "bs6aGuhVnXk0",
			sheetHttpStatus: 401,
			columns: verifiedColumns(),
		});
		expect(result.status).toBe("NO-GO");
		expect(result.issues).toContain("sheet_http_401_unverified");
	});

	test("fails closed for missing or unverified O–T metadata", () => {
		const columns = verifiedColumns();
		delete columns.P;
		const rightsR = columns.R;
		if (!rightsR) throw new Error("expected column R fixture");
		rightsR.verified = false;
		const result = validateAsmrRights({
			workId: "bs6aGuhVnXk0",
			sheetHttpStatus: 200,
			columns,
		});
		expect(result.status).toBe("NO-GO");
		expect(result.issues).toContain("P_missing_rights_metadata");
		expect(result.issues).toContain("R_not_explicitly_verified");
	});

	test("requires HTTPS evidence for every checked column", () => {
		const columns = verifiedColumns();
		const rightsT = columns.T;
		if (!rightsT) throw new Error("expected column T fixture");
		rightsT.evidence_url = "http://example.test/rights-evidence";
		const result = validateAsmrRights({
			workId: "bs6aGuhVnXk0",
			sheetHttpStatus: 200,
			columns,
		});
		expect(result.status).toBe("NO-GO");
		expect(result.issues).toContain("T_evidence_must_use_https");
	});
});
