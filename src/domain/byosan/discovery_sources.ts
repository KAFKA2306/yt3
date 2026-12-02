import path from "node:path";
import fs from "fs-extra";
import * as yaml from "js-yaml";
import { fromJSONSchema } from "zod";
import type { SourceFetch } from "./feed_discovery.js";

type ReusePolicy = "recreate_only" | "quote_with_attribution" | "official_open";

export type DiscoverySourceRow = {
	id: string;
	status: "採用" | "検証用";
	priority: string;
	issuer: string;
	domain: string;
	url: string;
	category: string;
	cadence: string;
	material_class: string;
	collect: string;
	caution: string;
	verification: string;
	reuse_policy: ReusePolicy;
	reuse_terms_url?: string;
	fetch?: SourceFetch;
};

export type DiscoverySourcesDocument = {
	schema_version: "byosan_discovery_sources_v1";
	source_failure_policy: "warn_and_continue_require_one_healthy_source";
	sources: DiscoverySourceRow[];
};

const ROOT = process.cwd();
const SCHEMA_PATH = path.join(
	ROOT,
	"config",
	"schemas",
	"byosan_discovery_sources_v1.json",
);
const DOMAIN_CONFIG_PATH = path.join(
	ROOT,
	"config",
	"domains",
	"byosan_money.yaml",
);

export const DiscoverySourcesSchema = fromJSONSchema(
	fs.readJsonSync(SCHEMA_PATH),
);

export function registryPath(): string {
	const config = yaml.load(fs.readFileSync(DOMAIN_CONFIG_PATH, "utf8")) as {
		discovery: { registry: string };
	};
	return path.join(ROOT, config.discovery.registry);
}

export function loadDiscoverySources(
	filePath: string = registryPath(),
): DiscoverySourcesDocument {
	const document = DiscoverySourcesSchema.parse(
		fs.readJsonSync(filePath),
	) as DiscoverySourcesDocument;
	const ids = new Set<string>();
	for (const source of document.sources) {
		if (ids.has(source.id)) {
			throw new Error(`BYOSAN_DISCOVERY_DUPLICATE_SOURCE_ID: ${source.id}`);
		}
		ids.add(source.id);
	}
	return document;
}
