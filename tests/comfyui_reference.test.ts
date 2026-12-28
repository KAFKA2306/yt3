import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import {
	applyReference,
	checkReference,
	type Ledger,
} from "../src/scripts/comfyui_reference.js";

const roots: string[] = [];
afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => fs.remove(root)));
});

const WF = "blueprints/Text to Image (Anima).json";
const env = {
	...process.env,
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@example.test",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@example.test",
};

function git(args: string[], cwd: string): string {
	return execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
}

function sha(content: string): string {
	return createHash("sha256").update(content).digest("hex");
}

async function fixture() {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "comfy-ref-test-"));
	roots.push(root);
	const remote = path.join(root, "remote.git");
	const seed = path.join(root, "seed");
	const checkout = path.join(root, "checkout");
	git(["init", "--bare", "-b", "master", remote], root);
	await fs.ensureDir(path.join(seed, "blueprints"));
	git(["init", "-b", "master", seed], root);
	await fs.writeFile(path.join(seed, WF), "v1\n");
	git(["add", "."], seed);
	git(["commit", "-m", "v1"], seed);
	git(["remote", "add", "origin", remote], seed);
	git(["push", "-u", "origin", "master"], seed);
	git(["clone", remote, checkout], root);
	const ledger: Ledger = {
		schema: "comfyui_reference_v1",
		upstream: {
			repo: remote,
			branch: "master",
			verified_commit: git(["rev-parse", "HEAD"], checkout),
		},
		policy: {},
		anima: {
			docs_url: "https://example.test/docs",
			model_url: "https://example.test/model",
			license: "test",
			workflows: [{ id: "anima", path: WF, sha256: sha("v1\n") }],
		},
	};
	const publish = async (content: string) => {
		await fs.writeFile(path.join(seed, WF), content);
		git(["commit", "-am", content.trim()], seed);
		git(["push", "origin", "master"], seed);
	};
	return { checkout, ledger, publish };
}

describe("ComfyUI reference check and update", () => {
	test("reports current when checkout matches upstream and ledger", async () => {
		const { checkout, ledger } = await fixture();
		const report = checkReference(ledger, checkout);
		expect(report.status).toBe("current");
		expect(report.behind).toBe(0);
		expect(report.ahead).toBe(0);
		expect(report.workflows[0]?.status).toBe("match");
	});

	test("reports behind when upstream advances and the workflow changed", async () => {
		const { checkout, ledger, publish } = await fixture();
		await publish("v2\n");
		const report = checkReference(ledger, checkout);
		expect(report.status).toBe("behind");
		expect(report.behind).toBe(1);
		expect(report.workflows[0]?.status).toBe("upstream_changed");
	});

	test("blocks when the checkout carries its own commit", async () => {
		const { checkout, ledger } = await fixture();
		await fs.writeFile(path.join(checkout, "local.txt"), "x\n");
		git(["add", "."], checkout);
		git(["commit", "-m", "local"], checkout);
		const report = checkReference(ledger, checkout);
		expect(report.status).toBe("blocked");
		expect(report.ahead).toBe(1);
	});

	test("blocks on a dirty working tree and refuses to update", async () => {
		const { checkout, ledger, publish } = await fixture();
		await publish("v2\n");
		await fs.writeFile(path.join(checkout, WF), "edited\n");
		const report = checkReference(ledger, checkout);
		expect(report.status).toBe("blocked");
		expect(report.dirty).toBe(true);
		expect(() => applyReference(ledger, checkout)).toThrow(/refusing/);
	});

	test("check never moves HEAD; apply fast-forwards and rewrites the ledger hash", async () => {
		const { checkout, ledger, publish } = await fixture();
		await publish("v2\n");
		const before = git(["rev-parse", "HEAD"], checkout);

		const observed = checkReference(ledger, checkout);
		expect(observed.status).toBe("behind");
		expect(git(["rev-parse", "HEAD"], checkout)).toBe(before);

		const result = applyReference(ledger, checkout);
		expect(result.changed).toBe(true);
		expect(git(["rev-parse", "HEAD"], checkout)).toBe(
			git(["rev-parse", "origin/master"], checkout),
		);
		expect(result.ledger.anima.workflows[0]?.sha256).toBe(sha("v2\n"));
		expect(result.ledger.upstream.verified_commit).toBe(
			git(["rev-parse", "HEAD"], checkout),
		);
		expect(result.report.status).toBe("current");
	});
});
