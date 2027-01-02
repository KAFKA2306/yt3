import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmod,
	mkdir,
	mkdtemp,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempDirs: string[] = [];
const script = join(import.meta.dir, "../scripts/preflight_export.sh");
afterEach(async () => {
	await Promise.all(
		tempDirs
			.splice(0)
			.map((path) => rm(path, { recursive: true, force: true })),
	);
});

test("passes when declared prerequisites exist and both ports listen", async () => {
	const root = await mkdtemp(join(tmpdir(), "yt3-export-preflight-"));
	tempDirs.push(root);
	const repo = join(root, "repo");
	const external = join(root, "external");
	await mkdir(join(repo, "scripts"), { recursive: true });
	await mkdir(join(repo, ".venv", "bin"), { recursive: true });
	await mkdir(join(external, "chibi"), { recursive: true });
	await writeFile(join(external, "env"), "SECRET=not-read\n");
	for (const name of ["run_with_gpu_exclusive.sh", "gpu_job_queue.sh"]) {
		const path = join(repo, "scripts", name);
		await writeFile(path, "#!/bin/sh\nexit 0\n");
		await chmod(path, 0o755);
	}
	const python = join(external, "python");
	await writeFile(python, "#!/bin/sh\nexit 0\n");
	await chmod(python, 0o755);
	await symlink(python, join(repo, ".venv", "bin", "python"));
	const ports = [await listen(), await listen()];
	try {
		const config = join(root, "config.json");
		await writeFile(
			config,
			JSON.stringify({
				gpu_scripts: [
					"scripts/run_with_gpu_exclusive.sh",
					"scripts/gpu_job_queue.sh",
				],
				chibi_voice_root: join(external, "chibi"),
				venv_python: ".venv/bin/python",
				byosan_env_file: join(external, "env"),
				local_llm_ports: ports.map((server) => server.port),
			}),
		);
		const result = spawnSync("bash", [script, config], {
			cwd: repo,
			encoding: "utf8",
			env: { ...process.env, YT3_EXPORT_REPO_ROOT: repo },
		});
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("all prerequisites passed");
	} finally {
		for (const server of ports) server.close();
	}
});

function listen(): Promise<{ port: number; close: () => void }> {
	return new Promise((resolve, reject) => {
		const server = Bun.serve({ port: 0, fetch: () => new Response("ok") });
		if (!server.port) reject(new Error("failed to open ephemeral port"));
		else resolve({ port: server.port, close: () => server.stop(true) });
	});
}
