import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface TtsVoiceControls {
	speedScale?: number;
	pitchScale?: number;
	intonationScale?: number;
	volumeScale?: number;
	prePhonemeLength?: number;
	postPhonemeLength?: number;
	pauseLengthScale?: number;
	outputSamplingRate?: number;
	outputStereo?: boolean;
}

export interface TtsRequest {
	text: string;
	speakerId: number;
	voice?: TtsVoiceControls;
}

interface TtsAudioQueryResponse {
	[key: string]: unknown;
}

export interface TtsOrchestrationConfig {
	ttsUrl: string;
	speakers: Record<string, number>;
	timeout: {
		query: number;
		synthesis: number;
	};
}

export interface TtsSynthesisResult {
	audio: Buffer;
}

export class TtsOrchestrator {
	private ttsUrl: string;
	private speakers: Record<string, number>;
	private queryTimeout: number;
	private synthesisTimeout: number;
	private engineScopeDepth = 0;

	constructor(config: TtsOrchestrationConfig) {
		this.ttsUrl = config.ttsUrl;
		this.speakers = config.speakers;
		this.queryTimeout = config.timeout.query;
		this.synthesisTimeout = config.timeout.synthesis;
	}

	async synthesize(request: TtsRequest): Promise<TtsSynthesisResult> {
		if (this.engineScopeDepth === 0) {
			return this.withEngine(() => this.synthesize(request));
		}
		this.assertSpeakerId(request.speakerId);
		const queryResponse = await this.getAudioQuery(
			request.text,
			request.speakerId,
		);
		this.applyVoiceControls(queryResponse, request.voice);
		return {
			audio: await this.synthesizeAudio(queryResponse, request.speakerId),
		};
	}

	async withEngine<T>(operation: () => Promise<T>): Promise<T> {
		if (!usesManagedVoicevox(this.ttsUrl)) {
			this.engineScopeDepth++;
			try {
				return await operation();
			} finally {
				this.engineScopeDepth--;
			}
		}
		const releaseLock = await acquireVoicevoxLock();
		let startedByThisRun = false;
		try {
			if (!(await isVoicevoxReady(this.ttsUrl))) {
				const containerState = inspectVoicevoxContainer();
				if (containerState === "missing") {
					execFileSync(
						"docker",
						[
							"run",
							"-d",
							"--name",
							"voicevox-nemo",
							"--restart",
							"no",
							"-p",
							"50121:50021",
							"voicevox/voicevox_engine:cpu-ubuntu20.04-latest",
						],
						{ stdio: "ignore" },
					);
					startedByThisRun = true;
				} else if (containerState === "stopped") {
					execFileSync("docker", ["start", "voicevox-nemo"], {
						stdio: "ignore",
					});
					startedByThisRun = true;
				}
				await waitForVoicevox(this.ttsUrl);
			}
			this.engineScopeDepth++;
			try {
				return await operation();
			} finally {
				this.engineScopeDepth--;
			}
		} finally {
			try {
				if (startedByThisRun)
					execFileSync("docker", ["stop", "voicevox-nemo"], {
						stdio: "ignore",
					});
			} finally {
				await releaseLock();
			}
		}
	}

	private applyVoiceControls(
		query: TtsAudioQueryResponse,
		voice?: TtsVoiceControls,
	): void {
		if (!voice) return;
		for (const [key, value] of Object.entries(voice)) {
			if (value !== undefined) query[key] = value;
		}
	}

	private async getAudioQuery(
		text: string,
		speakerId: number,
	): Promise<TtsAudioQueryResponse> {
		const response = await this.post(
			"/audio_query",
			{ text, speaker: String(speakerId) },
			this.queryTimeout,
		);
		return (await response.json()) as TtsAudioQueryResponse;
	}

	private async synthesizeAudio(
		queryData: TtsAudioQueryResponse,
		speakerId: number,
	): Promise<Buffer> {
		const response = await this.post(
			"/synthesis",
			{ speaker: String(speakerId) },
			this.synthesisTimeout,
			queryData,
		);
		return Buffer.from(await response.arrayBuffer());
	}

	private async post(
		endpoint: string,
		params: Record<string, string>,
		timeout: number,
		body?: TtsAudioQueryResponse,
	): Promise<Response> {
		const response = await fetch(
			`${this.ttsUrl}${endpoint}?${new URLSearchParams(params)}`,
			{
				method: "POST",
				headers: {
					Connection: "close",
					...(body && { "Content-Type": "application/json" }),
				},
				body: body && JSON.stringify(body),
				signal: AbortSignal.timeout(timeout),
			},
		);
		if (!response.ok) {
			throw new Error(
				`VOICEVOX ${endpoint} failed with HTTP ${response.status}`,
			);
		}
		return response;
	}

	private assertSpeakerId(speakerId: number): void {
		const validSpeakerIds = new Set(Object.values(this.speakers));
		if (!validSpeakerIds.has(speakerId)) {
			throw new Error(
				`CRITICAL: Unknown voice ID '${speakerId}' supplied to TTS synthesis.`,
			);
		}
	}

	isSpeakerValid(speakerName: string): boolean {
		return speakerName in this.speakers;
	}
}
function usesManagedVoicevox(ttsUrl: string): boolean {
	try {
		const url = new URL(ttsUrl);
		return (
			["localhost", "127.0.0.1", "::1"].includes(url.hostname) &&
			url.port === "50121"
		);
	} catch {
		return false;
	}
}

async function isVoicevoxReady(ttsUrl: string): Promise<boolean> {
	try {
		const response = await fetch(`${ttsUrl}/version`, {
			signal: AbortSignal.timeout(1500),
		});
		await response.body?.cancel();
		return response.ok;
	} catch {
		return false;
	}
}

function inspectVoicevoxContainer(): "running" | "stopped" | "missing" {
	try {
		const running = execFileSync(
			"docker",
			["inspect", "--format", "{{.State.Running}}", "voicevox-nemo"],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
		).trim();
		return running === "true" ? "running" : "stopped";
	} catch {
		return "missing";
	}
}

async function waitForVoicevox(ttsUrl: string): Promise<void> {
	const deadline = Date.now() + 60_000;
	while (Date.now() < deadline) {
		if (await isVoicevoxReady(ttsUrl)) return;
		await new Promise((resolve) => setTimeout(resolve, 2_000));
	}
	throw new Error(
		"VOICEVOX failed to become ready at /version within 60 seconds",
	);
}

async function acquireVoicevoxLock(): Promise<() => Promise<void>> {
	if (process.platform !== "linux") return async () => {};
	const lockPath = path.join(
		os.homedir(),
		".cache",
		"yt3",
		"voicevox.lifecycle.lock",
	);
	mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
	let child: ChildProcess;
	try {
		child = spawn(
			"flock",
			[
				"--no-fork",
				"--exclusive",
				lockPath,
				"sh",
				"-c",
				"printf 'LOCKED\\n'; exec sleep infinity",
			],
			{ stdio: ["ignore", "pipe", "inherit"] },
		);
	} catch (error) {
		throw new Error(`Could not lock VoiceVox lifecycle: ${String(error)}`);
	}
	await new Promise<void>((resolve, reject) => {
		let output = "";
		child.stdout?.on("data", (data: Buffer) => {
			output += data.toString();
			if (output.includes("LOCKED\n")) resolve();
		});
		child.once("error", reject);
		child.once("exit", (code) => {
			if (!output.includes("LOCKED\n"))
				reject(new Error(`VoiceVox lifecycle lock exited with code ${code}`));
		});
	});
	return async () => {
		if (child.exitCode !== null || child.killed) return;
		child.kill("SIGTERM");
		await new Promise<void>((resolve) => child.once("exit", () => resolve()));
	};
}
