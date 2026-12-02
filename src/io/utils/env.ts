import * as dotenv from "dotenv";
import fs from "fs-extra";

export function readEnvFile(filePath: string): Record<string, string> {
	if (!fs.existsSync(filePath)) return {};
	return dotenv.parse(fs.readFileSync(filePath));
}

export function loadEnvFile(filePath: string): void {
	for (const [key, value] of Object.entries(readEnvFile(filePath))) {
		if (value !== "") process.env[key] = value;
	}
}
