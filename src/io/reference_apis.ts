import { createHash } from "node:crypto";
import path from "node:path";
import fs from "fs-extra";

export type ReferenceApi =
	| "comfy_registry"
	| "openverse"
	| "iconify"
	| "arxiv"
	| "pubchem"
	| "e_gov"
	| "materials_project"
	| "jikan";

export type OpenverseItem = Record<string, unknown> & {
	license: string;
	creator?: string;
	attribution?: string;
	url?: string;
	foreign_landing_url?: string;
	license_version?: string;
	license_tags: string[];
};

export type ReferenceResult = {
	api: ReferenceApi;
	url?: string;
	status?: number;
	from_cache?: boolean;
	needs_free_key_setup?: "MP_API_KEY";
	data?: unknown;
	items?: OpenverseItem[];
	rejected_items?: number;
};

export type RequestOptions = {
	cacheDir?: string;
	ttlMs?: number;
	timeoutMs?: number;
	maxRetries?: number;
	commercialOnly?: boolean;
	apiKey?: string;
	fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
};

const BASE_URLS: Record<Exclude<ReferenceApi, "jikan">, string> = {
	comfy_registry: "https://api.comfy.org/nodes",
	openverse: "https://api.openverse.org/v1/images/",
	iconify: "https://api.iconify.design/collections",
	arxiv: "https://export.arxiv.org/api/query",
	pubchem: "https://pubchem.ncbi.nlm.nih.gov/rest/pug/",
	e_gov: "https://laws.e-gov.go.jp/",
	materials_project: "https://api.materialsproject.org/materials/summary/",
};

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const TIMEOUT_MS = 8_000;
const MAX_RETRIES = 2;

type CachedResponse = {
	status: number;
	text: string;
	etag?: string;
	storedAt: number;
};

function cachePath(cacheDir: string, url: string): string {
	const digest = createHash("sha256").update(url).digest("hex");
	return path.join(cacheDir, `${digest}.json`);
}

function readCache(file: string): CachedResponse | undefined {
	try {
		const value = fs.readJsonSync(file) as Partial<CachedResponse>;
		if (
			typeof value.status === "number" &&
			typeof value.text === "string" &&
			typeof value.storedAt === "number"
		) {
			return value as CachedResponse;
		}
	} catch {
		// A corrupt or absent cache is a cache miss; the request still has to succeed.
	}
	return undefined;
}

function parseText(text: string, contentType: string | null): unknown {
	if (contentType?.includes("json") || /^\s*(?:\{|\[)/.test(text)) {
		try {
			return JSON.parse(text) as unknown;
		} catch {
			return text;
		}
	}
	return text;
}

function isCommerciallyUsableLicense(license: string): boolean {
	const normalized = license.toLowerCase().replaceAll("_", "-");
	if (
		/\b(nc|nd)\b/.test(normalized) ||
		normalized.includes("-nc") ||
		normalized.includes("-nd")
	) {
		return false;
	}
	return /^(cc-)?(by(-sa)?|zero|0|pdm|public-domain|cc0)$/.test(normalized);
}

function licenseTags(item: Record<string, unknown>): string[] {
	const license = String(item.license ?? "")
		.toLowerCase()
		.replaceAll("_", "-");
	const tags =
		license === "pdm" || license === "public-domain"
			? ["PUBLIC_DOMAIN"]
			: ["CC"];
	if (license.includes("by-sa")) tags.push("CC-BY-SA");
	if (license.includes("by")) tags.push("ATTRIBUTION_REQUIRED");
	if (item.attribution || item.creator) tags.push("ATTRIBUTION_INCLUDED");
	return tags;
}

export function filterOpenverseItems(
	data: unknown,
	commercialOnly = false,
): { items: OpenverseItem[]; rejectedItems: number } {
	const rawItems =
		data !== null && typeof data === "object" && "results" in data
			? (data as { results?: unknown }).results
			: data;
	if (!Array.isArray(rawItems)) {
		throw new Error("REFERENCE_API_INVALID_OPENVERSE_RESPONSE");
	}
	const accepted: OpenverseItem[] = [];
	let rejectedItems = 0;
	for (const value of rawItems) {
		if (value === null || typeof value !== "object") {
			rejectedItems++;
			continue;
		}
		const item = value as Record<string, unknown>;
		const license = typeof item.license === "string" ? item.license : "";
		const attributionText = [item.creator, item.attribution].some(
			(value) => typeof value === "string" && value.trim().length > 0,
		);
		const sourceUrl = [item.url, item.foreign_landing_url].some(
			(value) => typeof value === "string" && /^https:\/\//i.test(value),
		);
		if (!license || !attributionText || !sourceUrl) {
			rejectedItems++;
			continue;
		}
		if (commercialOnly && !isCommerciallyUsableLicense(license)) {
			rejectedItems++;
			continue;
		}
		accepted.push({ ...item, license, license_tags: licenseTags(item) });
	}
	return { items: accepted, rejectedItems };
}

function buildUrl(
	api: Exclude<ReferenceApi, "jikan">,
	params: Record<string, string>,
): string {
	const url = new URL(BASE_URLS[api]);
	const suffix = params.path;
	if (suffix) {
		if (!suffix.startsWith("/") || suffix.startsWith("//")) {
			throw new Error("REFERENCE_API_INVALID_PATH");
		}
		url.pathname = `${url.pathname.replace(/\/$/, "")}${suffix}`;
	}
	for (const [key, value] of Object.entries(params)) {
		if (key !== "path") url.searchParams.set(key, value);
	}
	return url.toString();
}

async function fetchCached(
	url: string,
	api: ReferenceApi,
	options: RequestOptions,
): Promise<{
	status: number;
	text: string;
	contentType: string | null;
	fromCache: boolean;
}> {
	const cacheDir =
		options.cacheDir ??
		path.join(process.cwd(), "data", "cache", "reference-apis");
	const file = cachePath(cacheDir, url);
	const cached = readCache(file);
	const now = options.now ?? Date.now;
	const ttl = options.ttlMs ?? CACHE_TTL_MS;
	if (cached && now() - cached.storedAt < ttl) {
		return { ...cached, contentType: null, fromCache: true };
	}
	const fetchImpl = options.fetchImpl ?? fetch;
	const maxRetries = Math.max(
		0,
		Math.min(options.maxRetries ?? MAX_RETRIES, 3),
	);
	for (let attempt = 0; attempt <= maxRetries; attempt++) {
		const controller = new AbortController();
		const timer = setTimeout(
			() => controller.abort(),
			options.timeoutMs ?? TIMEOUT_MS,
		);
		try {
			const response = await fetchImpl(url, {
				redirect: "error",
				headers: {
					accept:
						"application/json, application/atom+xml, application/xml, text/xml, text/plain",
					...(cached?.etag ? { "if-none-match": cached.etag } : {}),
					...(api === "materials_project" && options.apiKey
						? { "x-api-key": options.apiKey }
						: {}),
				},
				signal: controller.signal,
			});
			if (response.status === 304 && cached) {
				const updated = { ...cached, storedAt: now() };
				fs.ensureDirSync(path.dirname(file));
				fs.writeJsonSync(file, updated);
				return {
					status: updated.status,
					text: updated.text,
					contentType: null,
					fromCache: true,
				};
			}
			if (
				(response.status === 429 || response.status >= 500) &&
				attempt < maxRetries
			) {
				await (
					options.sleep ??
					((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
				)(100 * 2 ** attempt);
				continue;
			}
			if (!response.ok) {
				throw new Error(`REFERENCE_API_HTTP_${response.status}: ${api}`);
			}
			const text = await response.text();
			const entry: CachedResponse = {
				status: response.status,
				text,
				etag: response.headers.get("etag") ?? undefined,
				storedAt: now(),
			};
			fs.ensureDirSync(path.dirname(file));
			fs.writeJsonSync(file, entry);
			return {
				status: response.status,
				text,
				contentType: response.headers.get("content-type"),
				fromCache: false,
			};
		} catch (error) {
			if (error instanceof Error) {
				const status = /^REFERENCE_API_HTTP_(\d{3})/.exec(error.message)?.[1];
				if (status && status !== "429" && Number(status) < 500) throw error;
			}
			if (attempt >= maxRetries) throw error;
			await (
				options.sleep ??
				((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
			)(100 * 2 ** attempt);
		} finally {
			clearTimeout(timer);
		}
	}
	throw new Error(`REFERENCE_API_RETRIES_EXHAUSTED: ${api}`);
}

/** Zero-token, allowlisted read-only API adapter. Jikan is deliberately unavailable to production calls. */
export async function requestReferenceApi(
	api: ReferenceApi,
	params: Record<string, string> = {},
	options: RequestOptions = {},
): Promise<ReferenceResult> {
	if (api === "jikan") {
		throw new Error(
			"REFERENCE_API_BLOCKED: jikan is not approved for commercial production",
		);
	}
	if (
		api === "materials_project" &&
		!(options.apiKey ?? process.env.MP_API_KEY)?.trim()
	) {
		return { api, needs_free_key_setup: "MP_API_KEY" };
	}
	const urlParams = { ...params };
	delete urlParams.exclude_google_gnome;
	const url = buildUrl(api, urlParams);
	const response = await fetchCached(url, api, options);
	const data = parseText(response.text, response.contentType);
	if (api === "openverse") {
		const filtered = filterOpenverseItems(
			data,
			options.commercialOnly ?? false,
		);
		return {
			api,
			url,
			status: response.status,
			from_cache: response.fromCache,
			items: filtered.items,
			rejected_items: filtered.rejectedItems,
		};
	}
	if (api === "materials_project" && params.exclude_google_gnome === "true") {
		const body = data as { data?: unknown };
		if (body && Array.isArray(body.data)) {
			return {
				api,
				url,
				status: response.status,
				from_cache: response.fromCache,
				data: {
					...body,
					data: body.data.filter((item) => {
						const json = JSON.stringify(item).toLowerCase();
						return !json.includes("gnome") && !json.includes("google");
					}),
				},
			};
		}
	}
	return {
		api,
		url,
		status: response.status,
		from_cache: response.fromCache,
		data,
	};
}
