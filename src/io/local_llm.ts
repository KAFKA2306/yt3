import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { readEnvFile } from "./utils/env.js";

const LOCAL_LLM_REQUEST = path.join(
	process.cwd(),
	"scripts/local_llm_request.py",
);

export type LocalLlmInput<T> = {
	name: string;
	prompt: string;
	schema: z.ZodType<T>;
	jsonSchema?: z.ZodType;
};

function command(
	commandName: string,
	args: string[],
	input?: string,
	onStderr?: (stderr: string) => void,
): string {
	const result = spawnSync(commandName, args, {
		encoding: "utf8",
		input,
		maxBuffer: 64 * 1024 * 1024,
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(
			`${commandName} ${args.join(" ")} exited ${result.status ?? "without an exit code"}: ${(result.stderr ?? "").trim().slice(-500)}`,
		);
	}
	const stderr = (result.stderr ?? "").trim();
	if (stderr) onStderr?.(stderr);
	return result.stdout.trim();
}

function invokeLocalProcess(
	settings: { apiKey: string; baseUrl: string; model: string },
	input: {
		name: string;
		prompt: string;
		jsonSchema: string;
	},
): string {
	return command(
		"uv",
		[
			"run",
			"--offline",
			"--no-project",
			"--no-python-downloads",
			"--python",
			"/usr/bin/python3",
			LOCAL_LLM_REQUEST,
		],
		JSON.stringify({
			url: `${settings.baseUrl}/v1/chat/completions`,
			base_url: settings.baseUrl,
			model: settings.model,
			api_key: settings.apiKey,
			prompt: input.prompt,
			schema: JSON.parse(input.jsonSchema),
			name: input.name,
		}),
		(stderr) => console.warn(`[LOCAL_LLM:${input.name}] ${stderr}`),
	);
}

export function extractLocalJson(raw: string): unknown {
	const trimmed = raw.trim();
	if (!trimmed) throw new Error("Local LLM returned an empty response");
	const unfenced = trimmed
		.replace(/^```(?:json)?\s*/i, "")
		.replace(/\s*```$/, "")
		.trim();
	try {
		return JSON.parse(unfenced);
	} catch {
		// Accept one complete JSON value embedded in model prose; schema validation
		// below still decides whether that value is safe to use.
	}
	const start = unfenced.search(/[[{]/);
	if (start < 0) throw new Error("Local LLM response contains no JSON value");
	const opening = unfenced[start];
	const closing = opening === "{" ? "}" : "]";
	let depth = 0;
	let quoted = false;
	let escaped = false;
	for (let index = start; index < unfenced.length; index += 1) {
		const char = unfenced[index];
		if (quoted) {
			if (escaped) escaped = false;
			else if (char === "\\") escaped = true;
			else if (char === '"') quoted = false;
			continue;
		}
		if (char === '"') quoted = true;
		else if (char === opening) depth += 1;
		else if (char === closing) {
			depth -= 1;
			if (depth === 0) return JSON.parse(unfenced.slice(start, index + 1));
		}
	}
	throw new Error("Local LLM returned incomplete JSON");
}

export function resolveLocalConfig(
	activeEnv: Record<string, string>,
	inheritedEnv: NodeJS.ProcessEnv = process.env,
) {
	const envValue = (key: string): string => {
		const value = Object.hasOwn(activeEnv, key)
			? activeEnv[key]
			: inheritedEnv[key];
		return value?.trim() ?? "";
	};
	const rawUrl = envValue("LOCAL_LLM_URL") || "http://127.0.0.1:8080";
	const parsed = new URL(rawUrl);
	const configuredPort = parsed.port || envValue("LOCAL_LLM_PORT") || "8080";
	if (
		parsed.protocol !== "http:" ||
		parsed.hostname !== "127.0.0.1" ||
		configuredPort !== "8080" ||
		!["", "/", "/v1"].includes(parsed.pathname) ||
		parsed.search !== "" ||
		parsed.hash !== "" ||
		parsed.username !== "" ||
		parsed.password !== ""
	) {
		throw new Error("LOCAL_LLM_URL must target http://127.0.0.1:8080");
	}
	parsed.port = configuredPort;
	return {
		apiKey: envValue("LOCAL_LLM_API_KEY"),
		baseUrl: parsed.toString().replace(/\/$/, "").replace(/\/v1$/, ""),
		model: envValue("LOCAL_LLM_ALIAS") || "Neptun3-Two-Pro",
	};
}

function loadLocalConfig() {
	const activeEnv = readEnvFile(
		path.join(os.homedir(), ".config/local-llm/active.env"),
	);
	return resolveLocalConfig(activeEnv);
}

function invokeLocalJsonTextWithSettings(
	settings: ReturnType<typeof loadLocalConfig>,
	input: { name: string; prompt: string; jsonSchema: string },
): string {
	const raw = invokeLocalProcess(settings, input);
	return JSON.stringify(extractLocalJson(raw));
}

export function invokeLocalJsonText(input: {
	name: string;
	prompt: string;
	jsonSchema: string;
}): string {
	const settings = loadLocalConfig();
	return invokeLocalJsonTextWithSettings(settings, input);
}

export function invokeLocalStructured<T>(input: LocalLlmInput<T>): {
	value: T;
	receipt: { provider: "local"; model: string };
} {
	const schema = z.toJSONSchema(input.jsonSchema ?? input.schema);
	delete schema.$schema;
	const settings = loadLocalConfig();
	const value = input.schema.parse(
		extractLocalJson(
			invokeLocalJsonTextWithSettings(settings, {
				name: input.name,
				prompt: input.prompt,
				jsonSchema: JSON.stringify(schema),
			}),
		),
	);
	return { value, receipt: { provider: "local", model: settings.model } };
}
