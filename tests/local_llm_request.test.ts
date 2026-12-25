import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import path from "node:path";

describe("local LLM request script (mocked HTTP and systemd)", () => {
	test("python unit tests pass without touching the live server", () => {
		const dir = path.join(process.cwd(), "tests/local_llm_request");
		const result = spawnSync(
			"/usr/bin/python3",
			["-I", "-m", "unittest", "discover", "-s", dir, "-p", "test_*.py"],
			{ encoding: "utf8" },
		);
		expect(result.stderr).toContain("OK");
		expect(result.status).toBe(0);
	});
});
