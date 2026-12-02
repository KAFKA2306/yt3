import {
	consumeReadyPackage,
	enqueueReadyPackage,
	type ReadyPackageDomain,
	selectReadyPackage,
} from "../domain/ready_package_queue.js";
import { ROOT } from "../io/core.js";

function options(args: string[]): Record<string, string> {
	const result: Record<string, string> = {};
	for (const value of args) {
		const match = value.match(/^--([a-z-]+)=(.+)$/);
		if (!match || result[match[1] ?? ""])
			throw new Error(`Invalid or duplicate option: ${value}`);
		result[match[1] ?? ""] = match[2] ?? "";
	}
	return result;
}

const [command, ...args] = process.argv.slice(2);
const parsed = options(args);
if (command === "enqueue") {
	if (!parsed.run) throw new Error("enqueue requires --run=<domain>/<run-id>");
	const item = enqueueReadyPackage(ROOT, parsed.run);
	console.log(`[READY_PACKAGE_QUEUED] ${item.run_id} date=${item.date}`);
} else if (command === "select") {
	const domain = parsed.domain as ReadyPackageDomain;
	if (!parsed.date || !domain)
		throw new Error("select requires --domain=<domain> --date=YYYY-MM-DD");
	const item = selectReadyPackage(ROOT, domain, parsed.date);
	if (item) console.log(item.run_id);
} else if (command === "consume") {
	if (!parsed.run) throw new Error("consume requires --run=<domain>/<run-id>");
	consumeReadyPackage(ROOT, parsed.run);
	console.log(`[READY_PACKAGE_CONSUMED] ${parsed.run}`);
} else {
	throw new Error("usage: ready_package_queue.ts enqueue|select|consume --...");
}
