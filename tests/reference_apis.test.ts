import { afterEach, describe, expect, test } from "bun:test";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import {
	filterOpenverseItems,
	requestReferenceApi,
} from "../src/io/reference_apis.js";

const tempRoots: string[] = [];
afterEach(async () => {
	await Promise.all(tempRoots.splice(0).map((root) => fs.remove(root)));
});

async function makeCacheDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "reference-api-test-"));
	tempRoots.push(dir);
	return dir;
}

describe("reference API licensing rules", () => {
	test("rejects NC and ND Openverse licenses in commercial-only mode", () => {
		const items = ["by", "by-sa", "by-nc", "by-nd"].map((license) => ({
			license,
			creator: "Creator",
			attribution: "Creator / Openverse",
			url: "https://example.test/image",
			foreign_landing_url: "https://example.test/source",
		}));
		const result = filterOpenverseItems({ results: items }, true);
		expect(result.items.map((item) => item.license)).toEqual(["by", "by-sa"]);
		expect(result.rejectedItems).toBe(2);
	});

	test("preserves attribution and adds required license tags", () => {
		const result = filterOpenverseItems(
			{
				results: [
					{
						license: "by-sa",
						license_version: "4.0",
						creator: "A. Artist",
						attribution: "A. Artist, CC BY-SA 4.0",
						url: "https://example.test/image",
						foreign_landing_url: "https://example.test/page",
					},
				],
			},
			true,
		);
		expect(result.items[0]).toMatchObject({
			creator: "A. Artist",
			attribution: "A. Artist, CC BY-SA 4.0",
			license_tags: [
				"CC",
				"CC-BY-SA",
				"ATTRIBUTION_REQUIRED",
				"ATTRIBUTION_INCLUDED",
			],
		});
	});

	test("does not mislabel public-domain metadata as CC", () => {
		const result = filterOpenverseItems(
			{
				results: [
					{
						license: "pdm",
						creator: "A. Artist",
						attribution: "A. Artist / Public Domain Mark",
						url: "https://example.test/image",
					},
				],
			},
			true,
		);
		expect(result.items[0]?.license_tags).toEqual([
			"PUBLIC_DOMAIN",
			"ATTRIBUTION_INCLUDED",
		]);
	});

	test("rejects missing license, attribution, or source URL", () => {
		const result = filterOpenverseItems(
			{ results: [{ license: "by", url: "http://insecure.test/" }] },
			false,
		);
		expect(result.items).toHaveLength(0);
		expect(result.rejectedItems).toBe(1);
	});

	test("blocks Jikan from commercial production", async () => {
		await expect(requestReferenceApi("jikan")).rejects.toThrow(
			/REFERENCE_API_BLOCKED/,
		);
	});

	test("returns a structured free-key setup result for Materials Project", async () => {
		const result = await requestReferenceApi(
			"materials_project",
			{},
			{
				apiKey: "",
				fetchImpl: async () => {
					throw new Error("should not fetch");
				},
			},
		);
		expect(result).toEqual({
			api: "materials_project",
			needs_free_key_setup: "MP_API_KEY",
		});
	});
});

describe("reference API ETag and TTL cache", () => {
	test("uses fresh TTL cache and revalidates expired cache with ETag", async () => {
		const cacheDir = await makeCacheDir();
		let now = 10_000;
		let calls = 0;
		const observed = { etag: "" };
		const fetchImpl = async (
			_input: string,
			init?: RequestInit,
		): Promise<Response> => {
			calls++;
			observed.etag = new Headers(init?.headers).get("if-none-match") ?? "";
			if (calls === 1) {
				return new Response('{"nodes":[]}', {
					status: 200,
					headers: { etag: '"v1"', "content-type": "application/json" },
				});
			}
			return new Response(null, { status: 304 });
		};
		const options = { cacheDir, ttlMs: 500, now: () => now, fetchImpl };
		const first = await requestReferenceApi("comfy_registry", {}, options);
		expect(first.from_cache).toBe(false);
		const fresh = await requestReferenceApi("comfy_registry", {}, options);
		expect(fresh.from_cache).toBe(true);
		expect(calls).toBe(1);
		now += 501;
		const revalidated = await requestReferenceApi(
			"comfy_registry",
			{},
			options,
		);
		expect(revalidated).toMatchObject({ from_cache: true, status: 200 });
		expect(observed.etag).toBe('"v1"');
		expect(calls).toBe(2);
	});

	test("sends Materials Project key only as a request header", async () => {
		const cacheDir = await makeCacheDir();
		const observed = { key: "" };
		const fetchImpl = async (
			_input: string,
			init?: RequestInit,
		): Promise<Response> => {
			observed.key = new Headers(init?.headers).get("x-api-key") ?? "";
			return Response.json({ data: [] });
		};
		const result = await requestReferenceApi(
			"materials_project",
			{},
			{ cacheDir, apiKey: "unit-test-key", fetchImpl },
		);
		expect(result.status).toBe(200);
		expect(observed.key).toBe("unit-test-key");
		expect(result.url).not.toContain("unit-test-key");
	});

	test("filters GNoME records when the caller requests exclusion", async () => {
		const cacheDir = await makeCacheDir();
		const fetchImpl = async (): Promise<Response> =>
			Response.json({
				data: [
					{
						material_id: "mp-1",
						formula_pretty: "SiO2",
						builder: "Materials Project",
					},
					{
						material_id: "mp-2",
						formula_pretty: "GaN",
						dataset: "Google GNoME",
					},
				],
			});
		const result = await requestReferenceApi(
			"materials_project",
			{ exclude_google_gnome: "true" },
			{ cacheDir, apiKey: "test", fetchImpl },
		);
		expect(result.url).not.toContain("exclude_google_gnome");
		expect(result.data).toEqual({
			data: [
				{
					material_id: "mp-1",
					formula_pretty: "SiO2",
					builder: "Materials Project",
				},
			],
		});
	});

	test("stops after the configured bounded retry count", async () => {
		const cacheDir = await makeCacheDir();
		let calls = 0;
		const result = requestReferenceApi(
			"comfy_registry",
			{},
			{
				cacheDir,
				maxRetries: 2,
				sleep: async () => {},
				fetchImpl: async (): Promise<Response> => {
					calls++;
					return new Response("busy", { status: 503 });
				},
			},
		);
		await expect(result).rejects.toThrow("REFERENCE_API_HTTP_503");
		expect(calls).toBe(3);
	});
});
