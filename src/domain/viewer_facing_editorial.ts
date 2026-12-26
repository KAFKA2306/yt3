import { readFileSync } from "node:fs";

export type EditorialProfile = "byosan" | "yawa";

const commonPolicyUrl = new URL(
	"../../docs/standard/viewer-facing-editorial.md",
	import.meta.url,
);

const missionUrls: Record<EditorialProfile, URL> = {
	byosan: new URL("../../docs/byosan/MISSION.md", import.meta.url),
	yawa: new URL("../../docs/yawa/MISSION.md", import.meta.url),
};

export function sharedViewerFacingEditorialPrompt(): string {
	return [
		"以下の共通編集ルールを今回の公開文・映像設計に適用してください。",
		readFileSync(commonPolicyUrl, "utf8"),
	].join("\n\n");
}

export function viewerFacingEditorialPrompt(profile: EditorialProfile): string {
	return [
		sharedViewerFacingEditorialPrompt(),
		`【${profile} MISSION】\n${readFileSync(missionUrls[profile], "utf8")}`,
	].join("\n\n");
}
