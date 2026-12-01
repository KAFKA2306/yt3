import fs from "fs-extra";
import { validateAsmrRights } from "../domain/asmr_rights_gate.js";

const inputPath = Bun.argv[2];
if (!inputPath) {
	console.error(
		"Usage: bun src/scripts/asmr_rights_check.ts <sheet-export.json>",
	);
	process.exit(2);
}

try {
	const input = fs.readJsonSync(inputPath) as Parameters<
		typeof validateAsmrRights
	>[0];
	const result = validateAsmrRights(input);
	console.log(JSON.stringify(result, null, 2));
	if (result.status !== "GO") process.exitCode = 1;
} catch (error) {
	console.error(
		JSON.stringify({
			status: "NO-GO",
			issues: [error instanceof Error ? error.message : String(error)],
		}),
	);
	process.exitCode = 1;
}
