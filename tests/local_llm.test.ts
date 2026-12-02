import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { extractLocalJson } from "../src/io/local_llm.js";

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
