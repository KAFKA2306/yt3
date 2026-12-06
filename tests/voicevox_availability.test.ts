import { describe, expect, test } from "bun:test";
import {
	isVoicevoxAvailableOnDemand,
	REQUIRED_SYSTEMD_SERVICES,
} from "../src/domain/agents/audit.js";

describe("on-demand runtime prerequisites", () => {
	test("accepts a stopped container or image without a reachable daemon", () => {
		expect(
			isVoicevoxAvailableOnDemand({
				containerAvailable: true,
				imageAvailable: false,
				endpointReachable: false,
			}),
		).toBe(true);
		expect(
			isVoicevoxAvailableOnDemand({
				containerAvailable: false,
				imageAvailable: true,
				endpointReachable: false,
			}),
		).toBe(true);
	});

	test("keeps the resident timer required without requiring yt3-aim.service", () => {
		expect(REQUIRED_SYSTEMD_SERVICES).toContain("yt3-resident-agent.timer");
		expect(REQUIRED_SYSTEMD_SERVICES).not.toContain("yt3-aim.service");
	});
});
