import path from "node:path";
import fs from "fs-extra";
import {
	auditObjectiveMediaPublication,
	type ObjectiveQaDomain,
	type ObjectiveQaInput,
} from "../domain/objective_qa_gate.js";

function value(flag: string): string | undefined {
	const prefix = `--${flag}=`;
	return process.argv
		.slice(2)
		.find((arg) => arg.startsWith(prefix))
		?.slice(prefix.length);
}

const videoPath = process.argv[2];
const domain = value("domain") as ObjectiveQaDomain | undefined;
const metadataFile = value("metadata");
const contentFile = value("content");
const generationFile = value("generation");
const outputFile = value("output");
const short = process.argv.includes("--short");
if (!videoPath || !domain || !metadataFile) {
	console.error(
		"Usage: bun src/scripts/audit_media_gate.ts <video> --domain=byosan_money|humanity_observatory|yawa_archive --metadata=<json> [--content=<text-file>] [--short --generation=<json>] [--output=<json>]",
	);
	process.exit(2);
}
try {
	const metadata = fs.readJsonSync(path.resolve(metadataFile)) as {
		title?: string;
		description?: string;
		tags?: string[];
	};
	if (!metadata.title) throw new Error("Metadata JSON must contain title.");
	const generation = generationFile
		? (fs.readJsonSync(path.resolve(generationFile)) as {
				caption_layout?: NonNullable<ObjectiveQaInput["captionLayout"]> & {
					lines?: string[];
				};
				layout_contract?: { text_layout_verified?: boolean };
			})
		: undefined;
	const result = auditObjectiveMediaPublication({
		videoPath: path.resolve(videoPath),
		domain,
		metadata: {
			title: metadata.title,
			description: metadata.description,
			tags: metadata.tags,
		},
		contentText: contentFile
			? fs.readFileSync(path.resolve(contentFile), "utf8")
			: generation?.caption_layout?.lines?.join("\n"),
		short,
		captionLayout: generation
			? {
					...generation.caption_layout,
					layout_contract: generation.layout_contract,
				}
			: undefined,
	});
	const report = { ...result, videoPath: path.resolve(videoPath), domain };
	if (outputFile)
		fs.outputJsonSync(path.resolve(outputFile), report, { spaces: 2 });
	console.log(JSON.stringify(report, null, 2));
	// Quality findings are reported in the output and never fail the command;
	// only structural failures (BLOCKED) set a nonzero exit status.
	if (result.status === "BLOCKED") process.exitCode = 1;
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}
