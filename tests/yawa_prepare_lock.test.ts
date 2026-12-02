import { afterEach, describe, expect, test } from "bun:test";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import { installPrepareLockSignalCleanup } from "../src/domain/yawa_prepare_lock.js";

const directories: string[] = [];

afterEach(() => {
	for (const directory of directories.splice(0)) fs.removeSync(directory);
});

describe("Yawa prepare lock signal cleanup", () => {
	test("releases the lock before exiting on SIGTERM", () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "yt3-yawa-lock-"));
		directories.push(directory);
		const lock = path.join(directory, ".prepare.lock");
		fs.writeJsonSync(lock, { pid: process.pid, host: os.hostname() });
		const unregister = installPrepareLockSignalCleanup(lock, (code) => {
			throw new Error(`exit:${code}`);
		});
		try {
			const handler = process.listeners("SIGTERM").at(-1);
			expect(handler).toBeFunction();
			expect(() => (handler as () => void)()).toThrow("exit:143");
			expect(fs.existsSync(lock)).toBe(false);
		} finally {
			unregister();
		}
	});

	test("releases the lock before exiting on SIGINT", () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "yt3-yawa-lock-"));
		directories.push(directory);
		const lock = path.join(directory, ".prepare.lock");
		fs.writeJsonSync(lock, { pid: process.pid, host: os.hostname() });
		const unregister = installPrepareLockSignalCleanup(lock, (code) => {
			throw new Error(`exit:${code}`);
		});
		try {
			const handler = process.listeners("SIGINT").at(-1);
			expect(handler).toBeFunction();
			expect(() => (handler as () => void)()).toThrow("exit:130");
			expect(fs.existsSync(lock)).toBe(false);
		} finally {
			unregister();
		}
	});
});
