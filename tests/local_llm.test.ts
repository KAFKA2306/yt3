import { describe, expect, test } from "bun:test";
import * as dotenv from "dotenv";
import { z } from "zod";
import { extractLocalJson, resolveLocalConfig } from "../src/io/local_llm.js";

describe("local LLM output handling", () => {
	test("extracts a complete JSON value from a fenced response", () => {
		expect(extractLocalJson('```json\n{"title":"夜の灯り"}\n```')).toEqual({
			title: "夜の灯り",
		});
	});

	test("extracts a JSON object after model prose and validates its schema", () => {
		const value = extractLocalJson('考えました。\n{"items":[1,2]}');
		expect(z.object({ items: z.array(z.number()) }).parse(value)).toEqual({
			items: [1, 2],
		});
	});

	test("rejects empty, incomplete, and non-JSON responses", () => {
		for (const raw of ["", "no json here", '{"title":']) {
			expect(() => extractLocalJson(raw)).toThrow();
		}
	});
});

describe("local LLM configuration", () => {
	test("uses the canonical active.env key and trims quoted values", () => {
		const activeEnv = dotenv.parse(
			'LOCAL_LLM_API_KEY = "  canonical-test-key  "\nLOCAL_LLM_URL = "http://127.0.0.1:8080"\n',
		);
		const config = resolveLocalConfig(activeEnv, {
			LOCAL_LLM_API_KEY: "stale-test-key",
			LOCAL_LLM_URL: "http://127.0.0.1:8081",
		});

		expect(config.apiKey).toBe("canonical-test-key");
		expect(config.baseUrl).toBe("http://127.0.0.1:8080");
	});

	test("an explicitly empty active.env key blocks an inherited stale key", () => {
		const activeEnv = dotenv.parse("LOCAL_LLM_API_KEY=\n");
		const config = resolveLocalConfig(activeEnv, {
			LOCAL_LLM_API_KEY: "stale-test-key",
		});

		expect(config.apiKey).toBe("");
	});
});
