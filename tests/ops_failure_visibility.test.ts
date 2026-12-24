import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (relativePath: string) =>
	fs.readFileSync(path.join(root, relativePath), "utf8");

describe("YouTube publication and operational failure visibility", () => {
	test("PublishAgent retains objective QA, verified state, and receipt output without notification code", () => {
		const publish = read("src/domain/agents/publish.ts");
		expect(publish).not.toMatch(/discord|webhook/i);
		expect(publish).toContain("assertObjectiveMediaPublication(");
		expect(publish).toContain('"objective_qa.json"');
		expect(publish).toContain('phase: "VERIFIED"');
		expect(publish).toContain('"receipt.json"');
		expect(publish).toContain("fs.writeJsonSync(");
		expect(publish).toContain(
			"Published YouTube video is missing its verified video ID",
		);
	});

	test("pipeline failures and missing verified proof set a nonzero exit status", () => {
		const index = read("src/index.ts");
		expect(index).not.toMatch(/discord|webhook|RATE_LIMIT/i);
		expect(index).toContain("[PIPELINE:FAILED]");
		expect(index.match(/process\.exitCode = 1/g)).toHaveLength(3);
	});

	test("scheduled publishers propagate task failures while writing local logs", () => {
		for (const unit of [
			"systemd/yt3-byosan-daily.service",
			"systemd/yt3-humanity-music.service",
			"systemd/yt3-yawa-daily.service",
			"systemd/yt3-yawa-validate.service",
		]) {
			const source = read(unit);
			expect(source).not.toMatch(/discord|webhook|send_discord_alert/i);
			expect(source).toContain("exec >> logs/");
		}
		const cron = read("src/io/utils/infra/run_workflow_cron.sh");
		expect(cron).not.toMatch(/discord|webhook|send_discord_alert|RATE_LIMIT/i);
		expect(cron).toMatch(/exit\s+"\$\{run_exit\}"/);
	});
});
