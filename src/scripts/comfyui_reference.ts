// Checks and (explicitly) fast-forwards a local ComfyUI checkout against upstream,
// and verifies the pinned Anima workflow blueprints in config/comfyui/reference.json.
// Read-only except for `git fetch` (remote-tracking refs) and, with --apply, `git merge --ff-only`.
//
// Usage:
//   bun src/scripts/comfyui_reference.ts check  --checkout=<dir> [--ledger=<file>]
//   bun src/scripts/comfyui_reference.ts update --checkout=<dir> [--ledger=<file>] [--apply]
// Exit codes: 0 current, 3 behind upstream (or update needed), 1 blocked.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type Workflow = { id: string; path: string; sha256: string };

export type Ledger = {
	schema: "comfyui_reference_v1";
	upstream: { repo: string; branch: string; verified_commit: string };
	policy: Record<string, string>;
	anima: {
		docs_url: string;
		model_url: string;
		license: string;
		workflows: Workflow[];
	};
};

export type Git = (args: string[], cwd: string) => Buffer;

export type WorkflowStatus = {
	id: string;
	path: string;
	ledger_sha256: string;
	local_sha256: string | null;
	upstream_sha256: string | null;
	status:
		| "match"
		| "local_drift"
		| "missing_local"
		| "upstream_changed"
		| "missing_upstream";
};

export type Report = {
	checkout: string;
	branch: string;
	local_head: string;
	upstream_head: string;
	ahead: number;
	behind: number;
	dirty: boolean;
	workflows: WorkflowStatus[];
	problems: string[];
	status: "current" | "behind" | "blocked";
};

export const defaultGit: Git = (args, cwd) =>
	execFileSync("git", ["-C", cwd, ...args], {
		stdio: ["ignore", "pipe", "pipe"],
	});

const text = (buf: Buffer): string => buf.toString("utf8").trim();

const sha256 = (buf: Buffer): string =>
	createHash("sha256").update(buf).digest("hex");

function localSha(checkout: string, rel: string): string | null {
	const file = path.join(checkout, rel);
	return fs.existsSync(file) ? sha256(fs.readFileSync(file)) : null;
}

export function checkReference(
	ledger: Ledger,
	checkout: string,
	git: Git = defaultGit,
): Report {
	const branch = ledger.upstream.branch;
	const upstreamRef = `origin/${branch}`;
	const problems: string[] = [];

	git(["fetch", "--quiet", "origin", branch], checkout);
	const localHead = text(git(["rev-parse", "HEAD"], checkout));
	const upstreamHead = text(git(["rev-parse", upstreamRef], checkout));
	const ahead = Number(
		text(git(["rev-list", "--count", `${upstreamRef}..HEAD`], checkout)),
	);
	const behind = Number(
		text(git(["rev-list", "--count", `HEAD..${upstreamRef}`], checkout)),
	);
	const dirty = text(git(["status", "--porcelain"], checkout)).length > 0;

	if (ahead > 0) {
		problems.push(
			`${ahead} local commit(s) not in ${upstreamRef}; ComfyUI must not carry its own commits`,
		);
	}
	if (dirty) {
		problems.push("working tree is dirty");
	}

	const workflows: WorkflowStatus[] = ledger.anima.workflows.map((wf) => {
		const local = localSha(checkout, wf.path);
		let upstream: string | null = null;
		try {
			upstream = sha256(git(["show", `${upstreamRef}:${wf.path}`], checkout));
		} catch {
			upstream = null;
		}
		let status: WorkflowStatus["status"] = "match";
		if (local === null) {
			status = "missing_local";
		} else if (local !== wf.sha256) {
			status = "local_drift";
		} else if (upstream === null) {
			status = "missing_upstream";
		} else if (upstream !== wf.sha256) {
			status = "upstream_changed";
		}
		if (status === "missing_local" || status === "local_drift") {
			problems.push(`${wf.id}: local file ${status} against ledger`);
		}
		if (status === "missing_upstream") {
			problems.push(`${wf.id}: not found at ${upstreamRef}`);
		}
		return {
			id: wf.id,
			path: wf.path,
			ledger_sha256: wf.sha256,
			local_sha256: local,
			upstream_sha256: upstream,
			status,
		};
	});

	const changed = workflows.some((w) => w.status === "upstream_changed");
	const status: Report["status"] =
		problems.length > 0
			? "blocked"
			: behind > 0 || changed
				? "behind"
				: "current";

	return {
		checkout,
		branch,
		local_head: localHead,
		upstream_head: upstreamHead,
		ahead,
		behind,
		dirty,
		workflows,
		problems,
		status,
	};
}

export function applyReference(
	ledger: Ledger,
	checkout: string,
	git: Git = defaultGit,
): { report: Report; ledger: Ledger; changed: boolean } {
	const before = checkReference(ledger, checkout, git);
	if (before.status === "blocked") {
		throw new Error(`refusing to update: ${before.problems.join("; ")}`);
	}
	if (before.behind === 0) {
		return { report: before, ledger, changed: false };
	}
	git(["merge", "--ff-only", `origin/${ledger.upstream.branch}`], checkout);

	const next: Ledger = {
		...ledger,
		upstream: {
			...ledger.upstream,
			verified_commit: text(git(["rev-parse", "HEAD"], checkout)),
		},
		anima: {
			...ledger.anima,
			workflows: ledger.anima.workflows.map((wf) => {
				const local = localSha(checkout, wf.path);
				if (local === null) {
					throw new Error(`workflow missing after update: ${wf.path}`);
				}
				return { ...wf, sha256: local };
			}),
		},
	};
	return {
		report: checkReference(next, checkout, git),
		ledger: next,
		changed: true,
	};
}

function parseArgs(argv: string[]) {
	const [command, ...rest] = argv;
	const flags = new Map<string, string>();
	for (const arg of rest) {
		const m = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
		if (m) flags.set(m[1] ?? "", m[2] ?? "true");
	}
	return { command, flags };
}

async function main(): Promise<number> {
	const { command, flags } = parseArgs(process.argv.slice(2));
	if (command !== "check" && command !== "update") {
		console.error(
			"usage: comfyui_reference.ts check|update --checkout=<dir> [--ledger=<file>] [--apply]",
		);
		return 1;
	}
	const checkout = flags.get("checkout") ?? process.env.YT3_COMFYUI_CHECKOUT;
	if (!checkout) {
		console.error(
			"missing --checkout=<dir> (or YT3_COMFYUI_CHECKOUT); no checkout is assumed",
		);
		return 1;
	}
	const ledgerPath = path.resolve(
		flags.get("ledger") ?? "config/comfyui/reference.json",
	);
	const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as Ledger;

	if (command === "check") {
		const report = checkReference(ledger, checkout);
		console.log(JSON.stringify(report, null, 2));
		return report.status === "current" ? 0 : report.status === "behind" ? 3 : 1;
	}

	const apply = flags.get("apply") === "true";
	if (!apply) {
		const report = checkReference(ledger, checkout);
		console.log(JSON.stringify({ dry_run: true, ...report }, null, 2));
		return report.status === "blocked" ? 1 : report.status === "behind" ? 3 : 0;
	}
	const result = applyReference(ledger, checkout);
	if (result.changed) {
		fs.writeFileSync(
			ledgerPath,
			`${JSON.stringify(result.ledger, null, "\t")}\n`,
		);
	}
	console.log(
		JSON.stringify({ applied: result.changed, ...result.report }, null, 2),
	);
	return result.report.status === "current" ? 0 : 1;
}

if (import.meta.main) {
	main().then(
		(code) => process.exit(code),
		(error: unknown) => {
			console.error(error instanceof Error ? error.message : String(error));
			process.exit(1);
		},
	);
}
