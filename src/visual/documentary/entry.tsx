import { useAudioData, visualizeAudio } from "@remotion/media-utils";
import { evolvePath } from "@remotion/paths";
import {
	linearTiming,
	springTiming,
	TransitionSeries,
} from "@remotion/transitions";
import { fade } from "@remotion/transitions/fade";
import { slide } from "@remotion/transitions/slide";
import { wipe } from "@remotion/transitions/wipe";
import React from "react";
import {
	AbsoluteFill,
	Composition,
	Img,
	interpolate,
	registerRoot,
	spring,
	staticFile,
	useCurrentFrame,
	useVideoConfig,
} from "remotion";
import { recommendMotionForTemplate } from "./patterns.js";
import type {
	CinematicCaption,
	CinematicCaptionStyle,
	CinematicChrome,
	CinematicMotionPreset,
	CinematicRenderInput,
	CinematicRenderScene,
	CinematicStat,
	CinematicTransitionPreset,
} from "./schema.js";
import { computeStatFontSize, splitJapaneseCaptionLines } from "./text.js";
import {
	type CinematicBrandTheme,
	type CinematicFormatSpec,
	resolveBrandTheme,
	resolveFormatSpec,
} from "./themes.js";

const C = {
	ivory: "#F7F5EF",
	paper: "#FFFDF8",
	ink: "#17233F",
	inkSoft: "#3E4A66",
	muted: "#6B7890",
	sky: "#7BA7E1",
	skyDeep: "#2F6DB5",
	skyPale: "#DCE9F8",
	violet: "#B8A7E6",
	violetDeep: "#6E56CF",
	amber: "#E8A23D",
	amberDeep: "#B45309",
	danger: "#C0392B",
	white: "#FFFFFF",
};
const SANS = '"Noto Sans CJK JP", "Noto Sans JP", sans-serif';
const SERIF = '"Noto Serif CJK JP", "Noto Serif JP", serif';

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

// Keys come from each item's own identity. A repeated identity gets an occurrence
// count, so keys stay unique even when the data repeats; the index is returned only
// for timing and is never part of a key.
function keyedByIdentity<T>(
	items: readonly T[],
	identityOf: (item: T) => string,
) {
	const seen = new Map<string, number>();
	return items.map((item, index) => {
		const identity = identityOf(item);
		const occurrence = seen.get(identity) ?? 0;
		seen.set(identity, occurrence + 1);
		return { key: `${identity}#${occurrence}`, item, index };
	});
}

type SceneOf<T extends CinematicRenderScene["template"]> = Extract<
	CinematicRenderScene,
	{ template: T }
>;
const accentOf = (color?: string, dark = false): string => {
	switch (color) {
		case "sky":
			return dark ? "#9CC3F2" : C.skyDeep;
		case "amber":
			return dark ? "#FFD08A" : C.amberDeep;
		case "danger":
			return dark ? "#FF8A80" : C.danger;
		case "violet":
			return dark ? "#CFC1FF" : C.violetDeep;
		case "muted":
			return dark ? "#B7C6DE" : C.muted;
		default:
			return dark ? C.white : C.ink;
	}
};
const bgOf = (
	tone?: string,
): {
	base: string;
	glowA: string;
	glowB: string;
	ink: string;
	soft: string;
} => {
	switch (tone) {
		case "dark":
			return {
				base: "linear-gradient(135deg, #0B1428 0%, #16233F 55%, #1E2E52 100%)",
				glowA: "rgba(123,167,225,.30)",
				glowB: "rgba(184,167,230,.18)",
				ink: "#F7FAFF",
				soft: "#B7C6DE",
			};
		case "violet":
			return {
				base: "linear-gradient(135deg, #F5F0FB 0%, #E9E1F8 55%, #DCE9F8 100%)",
				glowA: "rgba(184,167,230,.55)",
				glowB: "rgba(123,167,225,.35)",
				ink: C.ink,
				soft: C.inkSoft,
			};
		case "warm":
			return {
				base: "linear-gradient(135deg, #FBF1E3 0%, #F7F5EF 55%, #F1E7FA 100%)",
				glowA: "rgba(232,162,61,.28)",
				glowB: "rgba(184,167,230,.30)",
				ink: C.ink,
				soft: C.inkSoft,
			};
		default:
			return {
				base: "linear-gradient(135deg, #F7F5EF 0%, #EEF4FB 55%, #F5F0FB 100%)",
				glowA: "rgba(123,167,225,.35)",
				glowB: "rgba(184,167,230,.30)",
				ink: C.ink,
				soft: C.inkSoft,
			};
	}
};

const fadeEnvelope = (frame: number, duration: number): number => {
	const fadeIn = interpolate(frame, [0, 8], [0, 1], clamp);
	const fadeOut = interpolate(
		frame,
		[Math.max(1, duration - 6), duration],
		[1, 0],
		clamp,
	);
	return Math.min(fadeIn, fadeOut);
};

const Lift: React.FC<{
	delay?: number;
	distance?: number;
	children: React.ReactNode;
	style?: React.CSSProperties;
}> = ({ delay = 0, distance = 36, children, style }) => {
	const frame = useCurrentFrame();
	const { fps } = useVideoConfig();
	const s = spring({
		frame: frame - delay,
		fps,
		config: { damping: 18, mass: 0.7 },
	});
	const y = interpolate(s, [0, 1], [distance, 0]);
	const opacity = interpolate(frame - delay, [0, 10], [0, 1], clamp);
	return (
		<div style={{ ...style, opacity, transform: `translateY(${y}px)` }}>
			{children}
		</div>
	);
};

const Backdrop: React.FC<{
	tone?: string;
	frame: number;
	duration: number;
}> = ({ tone, frame, duration }) => {
	const bg = bgOf(tone);
	const drift = interpolate(frame, [0, Math.max(1, duration)], [0, 1], clamp);
	return (
		<AbsoluteFill style={{ background: bg.base }}>
			<div
				style={{
					position: "absolute",
					right: -220 + drift * 50,
					top: -240 - drift * 30,
					width: 900,
					height: 900,
					borderRadius: 999,
					background: `radial-gradient(circle at 40% 40%, ${bg.glowA} 0%, rgba(255,255,255,0) 70%)`,
				}}
			/>
			<div
				style={{
					position: "absolute",
					left: -260 - drift * 40,
					bottom: -320,
					width: 860,
					height: 860,
					borderRadius: 999,
					background: `radial-gradient(circle at 60% 40%, ${bg.glowB} 0%, rgba(255,255,255,0) 70%)`,
				}}
			/>
			<div
				style={{
					position: "absolute",
					inset: 0,
					backgroundImage:
						"linear-gradient(rgba(23,35,63,.045) 1px, transparent 1px), linear-gradient(90deg, rgba(23,35,63,.045) 1px, transparent 1px)",
					backgroundSize: "96px 96px",
					maskImage:
						"linear-gradient(180deg, rgba(0,0,0,.55), rgba(0,0,0,.12))",
				}}
			/>
		</AbsoluteFill>
	);
};

const Kicker: React.FC<{ text: string; color: string }> = ({ text, color }) => (
	<div
		style={{ display: "flex", alignItems: "center", gap: 18, marginBottom: 26 }}
	>
		<div style={{ width: 54, height: 6, borderRadius: 6, background: color }} />
		<div
			style={{
				fontFamily: SANS,
				fontWeight: 800,
				fontSize: 30,
				letterSpacing: 5,
				color,
			}}
		>
			{text}
		</div>
	</div>
);

const ChapterScene: React.FC<{
	scene: SceneOf<"chapter">;
	duration: number;
}> = ({ scene, duration }) => {
	const frame = useCurrentFrame();
	const tone = scene.tone ?? "light";
	const bg = bgOf(tone);
	const titleSize = Array.from(scene.title).length > 16 ? 104 : 128;
	const ring = interpolate(frame, [0, duration], [0, 24], clamp);
	return (
		<AbsoluteFill
			style={{ opacity: fadeEnvelope(frame, duration), fontFamily: SANS }}
		>
			<Backdrop tone={tone} frame={frame} duration={duration} />
			<div
				style={{
					position: "absolute",
					right: 150,
					top: 190,
					width: 520,
					height: 520,
					borderRadius: 999,
					border: `3px solid ${tone === "dark" ? "rgba(255,255,255,.18)" : "rgba(23,35,63,.12)"}`,
					transform: `rotate(${ring}deg)`,
				}}
			>
				<div
					style={{
						position: "absolute",
						inset: 70,
						borderRadius: 999,
						border: `2px dashed ${tone === "dark" ? "rgba(123,167,225,.4)" : "rgba(123,167,225,.55)"}`,
					}}
				/>
			</div>
			<div style={{ position: "absolute", left: 132, top: 250, width: 1380 }}>
				<Lift>
					<Kicker
						text={scene.kicker}
						color={tone === "dark" ? C.sky : C.skyDeep}
					/>
				</Lift>
				<Lift delay={4}>
					<div
						style={{
							fontFamily: SERIF,
							fontWeight: 700,
							fontSize: titleSize,
							lineHeight: 1.22,
							color: bg.ink,
							letterSpacing: 1,
						}}
					>
						{scene.title}
					</div>
				</Lift>
				{scene.subtitle ? (
					<Lift delay={9} style={{ marginTop: 34 }}>
						<div style={{ fontSize: 44, color: bg.soft, fontWeight: 500 }}>
							{scene.subtitle}
						</div>
					</Lift>
				) : null}
			</div>
		</AbsoluteFill>
	);
};

const StatCard: React.FC<{
	stat: CinematicStat;
	frame: number;
	fps: number;
	delay: number;
	large: boolean;
	dark: boolean;
}> = ({ stat, frame, fps, delay, large, dark }) => {
	const local = Math.max(0, frame - delay);
	const s = spring({ frame: local, fps, config: { damping: 18, mass: 0.8 } });
	const opacity = interpolate(local, [0, 10], [0, 1], clamp);
	const accent = accentOf(stat.color, dark);
	const numeric = stat.numeric;
	let valueText = stat.value;
	if (numeric) {
		const t = interpolate(s, [0, 1], [0, 1], clamp);
		const raw = numeric.from + (numeric.to - numeric.from) * t;
		const decimals = numeric.decimals ?? 0;
		const abs = Math.abs(raw).toLocaleString("ja-JP", {
			minimumFractionDigits: decimals,
			maximumFractionDigits: decimals,
		});
		const sign = raw < 0 && Math.abs(raw) > 0.0001 ? "−" : "";
		valueText = `${sign}${numeric.prefix ?? ""}${abs}${numeric.suffix ?? ""}`;
	}
	const color = dark && stat.color === undefined ? C.white : accent;
	const valueFontSize = computeStatFontSize(valueText, large);
	return (
		<div
			style={{
				opacity,
				transform: `translateY(${interpolate(s, [0, 1], [42, 0])}px)`,
				padding: large ? "26px 34px" : "18px 26px",
				borderRadius: 26,
				background: dark ? "rgba(255,255,255,.08)" : "rgba(255,255,255,.72)",
				border: `1px solid ${dark ? "rgba(255,255,255,.16)" : "rgba(23,35,63,.10)"}`,
				boxShadow: dark ? "none" : "0 18px 50px rgba(23,35,63,.08)",
				minWidth: 0,
				maxWidth: "100%",
				boxSizing: "border-box",
				overflow: "hidden",
				flex: 1,
			}}
		>
			<div
				style={{
					fontFamily: SANS,
					fontWeight: 900,
					fontSize: valueFontSize,
					lineHeight: 1.08,
					letterSpacing: -2,
					color,
					whiteSpace: "nowrap",
					maxWidth: "100%",
				}}
			>
				{valueText}
			</div>
			<div
				style={{
					marginTop: large ? 18 : 10,
					height: 5,
					width: interpolate(s, [0, 1], [0, 120]),
					borderRadius: 5,
					background: stat.color === undefined && dark ? C.sky : accent,
				}}
			/>
			<div
				style={{
					marginTop: large ? 20 : 12,
					fontSize: large ? 34 : 25,
					fontWeight: 700,
					color: dark ? "#E8F0FF" : C.ink,
				}}
			>
				{stat.label}
			</div>
			{stat.detail ? (
				<div
					style={{
						marginTop: 8,
						fontSize: large ? 27 : 22,
						color: dark ? "#B7C6DE" : C.muted,
						fontWeight: 500,
					}}
				>
					{stat.detail}
				</div>
			) : null}
		</div>
	);
};

const StatScene: React.FC<{
	scene: SceneOf<"stat">;
	duration: number;
}> = ({ scene, duration }) => {
	const frame = useCurrentFrame();
	const { fps } = useVideoConfig();
	const tone = scene.tone ?? "light";
	const dark = tone === "dark";
	const bg = bgOf(tone);
	const count = scene.stats.length;
	return (
		<AbsoluteFill
			style={{ opacity: fadeEnvelope(frame, duration), fontFamily: SANS }}
		>
			<Backdrop tone={tone} frame={frame} duration={duration} />
			<div style={{ position: "absolute", left: 118, right: 118, top: 150 }}>
				{scene.kicker ? (
					<Lift>
						<Kicker text={scene.kicker} color={dark ? C.sky : C.skyDeep} />
					</Lift>
				) : null}
				{scene.title ? (
					<Lift delay={3}>
						<div
							style={{
								fontFamily: SERIF,
								fontWeight: 700,
								fontSize: 64,
								lineHeight: 1.3,
								color: bg.ink,
							}}
						>
							{scene.title}
						</div>
					</Lift>
				) : null}
				<div
					style={{
						display: "flex",
						gap: 34,
						marginTop: 64,
						alignItems: "stretch",
					}}
				>
					{scene.stats.map((stat, index) => (
						<StatCard
							key={stat.label}
							stat={stat}
							frame={frame}
							fps={fps}
							delay={12 + index * 7}
							large={count <= 2}
							dark={dark}
						/>
					))}
				</div>
			</div>
		</AbsoluteFill>
	);
};

const HeroScene: React.FC<{
	scene: SceneOf<"hero">;
	duration: number;
}> = ({ scene, duration }) => {
	const frame = useCurrentFrame();
	const { fps } = useVideoConfig();
	const progress = interpolate(
		frame,
		[0, Math.max(1, duration)],
		[0, 1],
		clamp,
	);
	const scale = 1.07 + progress * 0.08;
	const shiftX = interpolate(progress, [0, 1], [-1.4, 1.4]);
	const shiftY = interpolate(progress, [0, 1], [-0.6, 0.6]);
	const align = scene.align ?? "left";
	const _dark = true;
	const _hasImage = Boolean(scene.resolvedImage);
	const scrim =
		align === "center"
			? "linear-gradient(180deg, rgba(8,14,30,.72) 0%, rgba(8,14,30,.52) 48%, rgba(8,14,30,.86) 100%)"
			: align === "bottom"
				? "linear-gradient(180deg, rgba(8,14,30,.30) 0%, rgba(8,14,30,.45) 45%, rgba(8,14,30,.92) 100%)"
				: "linear-gradient(100deg, rgba(8,14,30,.94) 0%, rgba(8,14,30,.80) 36%, rgba(8,14,30,.28) 68%, rgba(8,14,30,.06) 100%)";
	return (
		<AbsoluteFill
			style={{
				opacity: fadeEnvelope(frame, duration),
				fontFamily: SANS,
				background: "#0B1428",
			}}
		>
			{scene.resolvedImage ? (
				<AbsoluteFill
					style={{
						transform: `scale(${scale}) translate(${shiftX}%, ${shiftY}%)`,
					}}
				>
					<Img
						src={staticFile(scene.resolvedImage)}
						style={{ width: "100%", height: "100%", objectFit: "cover" }}
					/>
				</AbsoluteFill>
			) : (
				<Backdrop tone="dark" frame={frame} duration={duration} />
			)}
			<AbsoluteFill style={{ background: scrim }} />
			<AbsoluteFill
				style={{
					background:
						"repeating-linear-gradient(0deg, rgba(255,255,255,.025) 0px, rgba(255,255,255,.025) 1px, transparent 1px, transparent 4px)",
					mixBlendMode: "overlay",
				}}
			/>
			<div
				style={{
					position: "absolute",
					left: align === "center" ? 140 : 118,
					right: 118,
					top: align === "bottom" ? undefined : 250,
					bottom: align === "bottom" ? 230 : undefined,
					display: "flex",
					flexDirection: "column",
					alignItems: align === "center" ? "center" : "flex-start",
					textAlign: align === "center" ? "center" : "left",
				}}
			>
				{scene.kicker ? (
					<Lift>
						<div
							style={{
								fontFamily: SANS,
								fontWeight: 800,
								fontSize: 32,
								letterSpacing: 6,
								color: "#9CC3F2",
								marginBottom: 24,
							}}
						>
							{scene.kicker}
						</div>
					</Lift>
				) : null}
				<Lift delay={4}>
					<div
						style={{
							fontFamily: SERIF,
							fontWeight: 700,
							fontSize: Array.from(scene.title).length > 16 ? 88 : 112,
							lineHeight: 1.22,
							color: C.white,
							letterSpacing: 1,
							textShadow: "0 6px 30px rgba(0,0,0,.35)",
							maxWidth: align === "center" ? 1480 : 1280,
						}}
					>
						{scene.title}
					</div>
				</Lift>
				{scene.subtitle ? (
					<Lift delay={10} style={{ marginTop: 28 }}>
						<div
							style={{
								fontSize: Array.from(scene.subtitle).length > 40 ? 34 : 42,
								lineHeight: 1.5,
								color: "rgba(240,246,255,.9)",
								fontWeight: 500,
								maxWidth: 1180,
							}}
						>
							{scene.subtitle}
						</div>
					</Lift>
				) : null}
				{scene.stats && scene.stats.length > 0 ? (
					<div
						style={{
							display: "flex",
							gap: 24,
							marginTop: 46,
							flexWrap: "wrap",
						}}
					>
						{scene.stats.map((stat, index) => (
							<StatCard
								key={stat.label}
								stat={stat}
								frame={frame}
								fps={fps}
								delay={16 + index * 6}
								large={false}
								dark
							/>
						))}
					</div>
				) : null}
			</div>
		</AbsoluteFill>
	);
};

const CompareScene: React.FC<{
	scene: SceneOf<"compare">;
	duration: number;
}> = ({ scene, duration }) => {
	const frame = useCurrentFrame();
	const { fps } = useVideoConfig();
	const tone = scene.tone ?? "light";
	const dark = tone === "dark";
	const bg = bgOf(tone);
	const max = Math.max(...scene.bars.map((bar) => bar.value));
	return (
		<AbsoluteFill
			style={{ opacity: fadeEnvelope(frame, duration), fontFamily: SANS }}
		>
			<Backdrop tone={tone} frame={frame} duration={duration} />
			<div style={{ position: "absolute", left: 132, right: 132, top: 156 }}>
				{scene.kicker ? (
					<Lift>
						<Kicker text={scene.kicker} color={dark ? C.sky : C.skyDeep} />
					</Lift>
				) : null}
				<Lift delay={3}>
					<div
						style={{
							fontFamily: SERIF,
							fontWeight: 700,
							fontSize: 66,
							lineHeight: 1.3,
							color: bg.ink,
							marginBottom: 54,
						}}
					>
						{scene.title}
					</div>
				</Lift>
				<div style={{ display: "flex", flexDirection: "column", gap: 36 }}>
					{scene.bars.map((bar, index) => {
						const s = spring({
							frame: Math.max(0, frame - (12 + index * 8)),
							fps,
							config: { damping: 20, mass: 0.8 },
						});
						const pct = interpolate(s, [0, 1], [0, 100], clamp);
						const accent = accentOf(bar.color);
						return (
							<div key={bar.label}>
								<div
									style={{
										display: "flex",
										justifyContent: "space-between",
										alignItems: "baseline",
										marginBottom: 14,
									}}
								>
									<div
										style={{
											fontSize: 36,
											fontWeight: 700,
											color: dark ? "#EDF4FF" : C.ink,
										}}
									>
										{bar.label}
									</div>
									<div
										style={{
											fontFamily: SANS,
											fontWeight: 900,
											fontSize: 58,
											color: dark && bar.color === undefined ? C.white : accent,
											opacity: interpolate(s, [0, 1], [0, 1], clamp),
										}}
									>
										{bar.display}
									</div>
								</div>
								<div
									style={{
										height: 34,
										borderRadius: 18,
										background: dark
											? "rgba(255,255,255,.12)"
											: "rgba(23,35,63,.08)",
										overflow: "hidden",
									}}
								>
									<div
										style={{
											width: `${(bar.value / max) * pct}%`,
											height: "100%",
											borderRadius: 18,
											background:
												dark && bar.color === undefined
													? "linear-gradient(90deg,#7BA7E1,#B8A7E6)"
													: accent,
										}}
									/>
								</div>
							</div>
						);
					})}
				</div>
				{scene.footnote ? (
					<Lift delay={22} style={{ marginTop: 44 }}>
						<div style={{ fontSize: 32, color: bg.soft, fontWeight: 500 }}>
							{scene.footnote}
						</div>
					</Lift>
				) : null}
			</div>
		</AbsoluteFill>
	);
};

const QuoteScene: React.FC<{
	scene: SceneOf<"quote">;
	duration: number;
}> = ({ scene, duration }) => {
	const frame = useCurrentFrame();
	const tone = scene.tone ?? "warm";
	const dark = tone === "dark";
	const bg = bgOf(tone);
	const size = Array.from(scene.quote).length > 44 ? 58 : 78;
	return (
		<AbsoluteFill
			style={{ opacity: fadeEnvelope(frame, duration), fontFamily: SANS }}
		>
			<Backdrop tone={tone} frame={frame} duration={duration} />
			<div
				style={{
					position: "absolute",
					right: 110,
					top: -90,
					fontFamily: SERIF,
					fontSize: 560,
					lineHeight: 1,
					color: dark ? "rgba(255,255,255,.07)" : "rgba(23,35,63,.07)",
					fontWeight: 700,
				}}
			>
				“
			</div>
			<div
				style={{
					position: "absolute",
					left: 160,
					right: 160,
					top: 250,
				}}
			>
				{scene.kicker ? (
					<Lift>
						<Kicker text={scene.kicker} color={dark ? C.sky : C.skyDeep} />
					</Lift>
				) : null}
				<Lift delay={4}>
					<div
						style={{
							fontFamily: SERIF,
							fontWeight: 700,
							fontSize: size,
							lineHeight: 1.5,
							color: bg.ink,
							letterSpacing: 1,
						}}
					>
						{scene.quote}
					</div>
				</Lift>
				{scene.author ? (
					<Lift delay={14} style={{ marginTop: 44 }}>
						<div style={{ display: "flex", alignItems: "center", gap: 20 }}>
							<div
								style={{
									width: 64,
									height: 4,
									background: dark ? C.sky : C.skyDeep,
								}}
							/>
							<div style={{ fontSize: 36, color: bg.soft, fontWeight: 600 }}>
								{scene.author}
							</div>
						</div>
					</Lift>
				) : null}
			</div>
		</AbsoluteFill>
	);
};

const FlowScene: React.FC<{
	scene: SceneOf<"flow">;
	duration: number;
}> = ({ scene, duration }) => {
	const frame = useCurrentFrame();
	const { fps } = useVideoConfig();
	const tone = scene.tone ?? "light";
	const dark = tone === "dark";
	const bg = bgOf(tone);
	return (
		<AbsoluteFill
			style={{ opacity: fadeEnvelope(frame, duration), fontFamily: SANS }}
		>
			<Backdrop tone={tone} frame={frame} duration={duration} />
			<div style={{ position: "absolute", left: 112, right: 112, top: 160 }}>
				{scene.kicker ? (
					<Lift>
						<Kicker text={scene.kicker} color={dark ? C.sky : C.skyDeep} />
					</Lift>
				) : null}
				<Lift delay={3}>
					<div
						style={{
							fontFamily: SERIF,
							fontWeight: 700,
							fontSize: 64,
							lineHeight: 1.3,
							color: bg.ink,
							marginBottom: 52,
						}}
					>
						{scene.title}
					</div>
				</Lift>
				<div style={{ display: "flex", alignItems: "stretch", gap: 10 }}>
					{scene.steps.map((step, index) => {
						const s = spring({
							frame: Math.max(0, frame - (10 + index * 7)),
							fps,
							config: { damping: 18, mass: 0.8 },
						});
						const opacity = interpolate(s, [0, 1], [0, 1], clamp);
						const y = interpolate(s, [0, 1], [36, 0]);
						return (
							<React.Fragment key={step.label}>
								{index > 0 ? (
									<div
										style={{
											display: "flex",
											alignItems: "center",
											fontSize: 52,
											color: dark ? C.sky : C.skyDeep,
											fontWeight: 800,
											opacity,
										}}
									>
										→
									</div>
								) : null}
								<div
									style={{
										flex: 1,
										opacity,
										transform: `translateY(${y}px)`,
										borderRadius: 24,
										padding: "28px 26px",
										background: step.highlight
											? "linear-gradient(135deg,#17233F,#2F4A7A)"
											: dark
												? "rgba(255,255,255,.08)"
												: "rgba(255,255,255,.78)",
										border: step.highlight
											? "1px solid rgba(255,255,255,.2)"
											: `1px solid ${dark ? "rgba(255,255,255,.15)" : "rgba(23,35,63,.10)"}`,
										boxShadow:
											step.highlight || dark
												? "none"
												: "0 16px 40px rgba(23,35,63,.08)",
									}}
								>
									<div
										style={{
											fontSize: 24,
											fontWeight: 800,
											color: step.highlight ? C.sky : dark ? C.sky : C.skyDeep,
											marginBottom: 12,
											letterSpacing: 2,
										}}
									>
										0{index + 1}
									</div>
									<div
										style={{
											fontSize: 38,
											fontWeight: 800,
											color: step.highlight
												? C.white
												: dark
													? "#EEF4FF"
													: C.ink,
											lineHeight: 1.3,
										}}
									>
										{step.label}
									</div>
									{step.detail ? (
										<div
											style={{
												marginTop: 12,
												fontSize: 24,
												lineHeight: 1.45,
												color: step.highlight
													? "#D6E4F8"
													: dark
														? "#B7C6DE"
														: C.muted,
											}}
										>
											{step.detail}
										</div>
									) : null}
								</div>
							</React.Fragment>
						);
					})}
				</div>
				{scene.footnote ? (
					<Lift delay={26} style={{ marginTop: 42 }}>
						<div style={{ fontSize: 32, color: bg.soft, fontWeight: 600 }}>
							{scene.footnote}
						</div>
					</Lift>
				) : null}
			</div>
		</AbsoluteFill>
	);
};

const ListScene: React.FC<{
	scene: SceneOf<"list">;
	duration: number;
}> = ({ scene, duration }) => {
	const frame = useCurrentFrame();
	const { fps } = useVideoConfig();
	const tone = scene.tone ?? "light";
	const dark = tone === "dark";
	const bg = bgOf(tone);
	const cols = scene.items.length <= 2 ? 2 : scene.items.length === 3 ? 3 : 4;
	return (
		<AbsoluteFill
			style={{ opacity: fadeEnvelope(frame, duration), fontFamily: SANS }}
		>
			<Backdrop tone={tone} frame={frame} duration={duration} />
			<div style={{ position: "absolute", left: 120, right: 120, top: 160 }}>
				{scene.kicker ? (
					<Lift>
						<Kicker text={scene.kicker} color={dark ? C.sky : C.skyDeep} />
					</Lift>
				) : null}
				<Lift delay={3}>
					<div
						style={{
							fontFamily: SERIF,
							fontWeight: 700,
							fontSize: 64,
							lineHeight: 1.3,
							color: bg.ink,
							marginBottom: 48,
						}}
					>
						{scene.title}
					</div>
				</Lift>
				<div
					style={{
						display: "grid",
						gridTemplateColumns: `repeat(${cols}, 1fr)`,
						gap: 26,
					}}
				>
					{scene.items.map((item, index) => {
						const s = spring({
							frame: Math.max(0, frame - (10 + index * 7)),
							fps,
							config: { damping: 18, mass: 0.8 },
						});
						const opacity = interpolate(s, [0, 1], [0, 1], clamp);
						const y = interpolate(s, [0, 1], [30, 0]);
						const strike = item.strike
							? interpolate(
									frame,
									[18 + index * 7, 34 + index * 7],
									[0, 100],
									clamp,
								)
							: 0;
						return (
							<div
								key={item.label}
								style={{
									opacity,
									transform: `translateY(${y}px)`,
									position: "relative",
									borderRadius: 24,
									padding: "30px 28px",
									minHeight: 210,
									background: item.highlight
										? "linear-gradient(135deg,#FFF7E8,#F8E9C8)"
										: dark
											? "rgba(255,255,255,.08)"
											: "rgba(255,255,255,.78)",
									border: item.highlight
										? `2px solid ${C.amber}`
										: `1px solid ${dark ? "rgba(255,255,255,.15)" : "rgba(23,35,63,.10)"}`,
									boxShadow: dark ? "none" : "0 16px 40px rgba(23,35,63,.07)",
								}}
							>
								<div
									style={{
										fontSize: 24,
										fontWeight: 800,
										color: item.highlight
											? C.amberDeep
											: dark
												? C.sky
												: C.skyDeep,
										marginBottom: 14,
										letterSpacing: 2,
									}}
								>
									{item.strike ? "×" : item.highlight ? "◎" : "●"} 0{index + 1}
								</div>
								<div style={{ position: "relative", display: "inline-block" }}>
									<div
										style={{
											fontSize: 40,
											fontWeight: 800,
											color: item.strike
												? dark
													? "#9FB0C8"
													: C.muted
												: dark
													? "#EEF4FF"
													: C.ink,
											lineHeight: 1.3,
										}}
									>
										{item.label}
									</div>
									{item.strike ? (
										<div
											style={{
												position: "absolute",
												left: 0,
												top: "52%",
												height: 4,
												width: `${strike}%`,
												background: C.danger,
												borderRadius: 4,
											}}
										/>
									) : null}
								</div>
								{item.detail ? (
									<div
										style={{
											marginTop: 14,
											fontSize: 25,
											lineHeight: 1.5,
											color: dark ? "#B7C6DE" : C.muted,
										}}
									>
										{item.detail}
									</div>
								) : null}
							</div>
						);
					})}
				</div>
				{scene.footnote ? (
					<Lift delay={26} style={{ marginTop: 42 }}>
						<div style={{ fontSize: 32, color: bg.soft, fontWeight: 600 }}>
							{scene.footnote}
						</div>
					</Lift>
				) : null}
			</div>
		</AbsoluteFill>
	);
};

const EndScene: React.FC<{
	scene: SceneOf<"end">;
	duration: number;
}> = ({ scene, duration }) => {
	const frame = useCurrentFrame();
	const bg = bgOf(scene.tone ?? "warm");
	return (
		<AbsoluteFill
			style={{ opacity: fadeEnvelope(frame, duration), fontFamily: SANS }}
		>
			<Backdrop tone={scene.tone ?? "warm"} frame={frame} duration={duration} />
			<div
				style={{
					position: "absolute",
					left: 150,
					right: 150,
					top: 260,
					display: "flex",
					flexDirection: "column",
					alignItems: "center",
					textAlign: "center",
				}}
			>
				{scene.kicker ? (
					<Lift>
						<Kicker text={scene.kicker} color={C.skyDeep} />
					</Lift>
				) : null}
				<Lift delay={4}>
					<div
						style={{
							fontFamily: SERIF,
							fontWeight: 700,
							fontSize: 88,
							lineHeight: 1.4,
							color: bg.ink,
						}}
					>
						{scene.title}
					</div>
				</Lift>
				{scene.subtitle ? (
					<Lift delay={12} style={{ marginTop: 34 }}>
						<div style={{ fontSize: 38, color: bg.soft, fontWeight: 500 }}>
							{scene.subtitle}
						</div>
					</Lift>
				) : null}
			</div>
		</AbsoluteFill>
	);
};

const motionStyle = (
	preset: CinematicMotionPreset,
	progress: number,
): React.CSSProperties => {
	switch (preset) {
		case "ken_burns": {
			const scale = 1.0 + progress * 0.045;
			const tx = interpolate(progress, [0, 1], [-0.8, 0.8]);
			const ty = interpolate(progress, [0, 1], [-0.4, 0.4]);
			return {
				transform: `scale(${scale.toFixed(4)}) translate(${tx.toFixed(2)}%, ${ty.toFixed(2)}%)`,
				transformOrigin: "center center",
			};
		}
		case "slow_pan": {
			const tx = interpolate(progress, [0, 1], [-1.0, 1.0]);
			return {
				transform: `scale(1.02) translateX(${tx.toFixed(2)}%)`,
				transformOrigin: "center center",
			};
		}
		case "spotlight": {
			const scale = 1.0 + progress * 0.025;
			return {
				transform: `scale(${scale.toFixed(4)})`,
				transformOrigin: "center center",
			};
		}
		default:
			return {};
	}
};

const MotionFrame: React.FC<{
	scene: CinematicRenderScene;
	duration: number;
	children: React.ReactNode;
}> = ({ scene, duration, children }) => {
	const frame = useCurrentFrame();
	const progress = interpolate(
		frame,
		[0, Math.max(1, duration)],
		[0, 1],
		clamp,
	);
	const preset = scene.motion ?? recommendMotionForTemplate(scene.template);
	const highlight = scene.highlight ?? "none";
	const sweepX = interpolate(frame, [0, 22], [-30, 130], clamp);
	const pulseOpacity =
		highlight === "pulse"
			? interpolate(frame, [0, 10, 26], [0, 0.22, 0], clamp)
			: 0;
	const sweepOpacity =
		highlight === "sweep"
			? interpolate(frame, [0, 8, 22], [0, 0.35, 0], clamp)
			: 0;
	return (
		<AbsoluteFill style={{ overflow: "hidden" }}>
			<AbsoluteFill
				style={scene.template === "hero" ? {} : motionStyle(preset, progress)}
			>
				{children}
			</AbsoluteFill>
			{preset === "spotlight" ? (
				<AbsoluteFill
					style={{
						pointerEvents: "none",
						background:
							"radial-gradient(ellipse at center, rgba(0,0,0,0) 56%, rgba(10,18,36,0.28) 100%)",
					}}
				/>
			) : null}
			{pulseOpacity > 0 ? (
				<AbsoluteFill
					style={{
						pointerEvents: "none",
						background: `rgba(247,183,193,${pulseOpacity.toFixed(3)})`,
					}}
				/>
			) : null}
			{sweepOpacity > 0 ? (
				<AbsoluteFill
					style={{
						pointerEvents: "none",
						opacity: sweepOpacity,
						background: `linear-gradient(105deg, transparent ${sweepX - 18}%, rgba(255,255,255,0.65) ${sweepX}%, transparent ${sweepX + 18}%)`,
					}}
				/>
			) : null}
		</AbsoluteFill>
	);
};

const LineChartScene: React.FC<{
	scene: Extract<CinematicRenderScene, { template: "line_chart" }>;
	duration: number;
}> = ({ scene, duration }) => {
	const frame = useCurrentFrame();
	const { fps } = useVideoConfig();
	const tone = scene.tone ?? "light";
	const dark = tone === "dark";
	const bg = bgOf(tone);
	const accent = accentOf(scene.color ?? (dark ? "amber" : "sky"));
	const points = scene.points;
	const values = points.map((p) => p.value);
	const minVal = Math.min(...values);
	const maxVal = Math.max(...values);
	const span = Math.max(1e-6, maxVal - minVal);
	const pad = span * 0.14;
	const yMin = minVal - pad;
	const yMax = maxVal + pad;
	const chartW = 1480;
	const chartH = 440;
	const xStep = points.length > 1 ? chartW / (points.length - 1) : 0;
	const coords = points.map((p, i) => ({
		...p,
		x: i * xStep,
		y: chartH - ((p.value - yMin) / Math.max(1e-6, yMax - yMin)) * chartH,
	}));
	const pathD = coords
		.map((c, i) => `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
		.join(" ");
	const areaD =
		coords.length >= 2
			? `${pathD} L ${coords[coords.length - 1]!.x.toFixed(1)} ${chartH} L ${coords[0]!.x.toFixed(1)} ${chartH} Z`
			: "";
	const reveal = interpolate(
		frame,
		[6, Math.max(24, Math.min(54, duration * 0.5))],
		[0, 1],
		clamp,
	);
	const evolved = evolvePath(reveal, pathD);
	const unit = scene.unit ?? "";
	const areaGradId = `area-${scene.id}`;
	return (
		<AbsoluteFill
			style={{ fontFamily: SANS, opacity: fadeEnvelope(frame, duration) }}
		>
			<Backdrop tone={tone} frame={frame} duration={duration} />
			<div
				style={{
					position: "absolute",
					left: 140,
					right: 140,
					top: 120,
					zIndex: 10,
				}}
			>
				{scene.kicker ? <Kicker text={scene.kicker} color={bg.soft} /> : null}
				<Lift delay={0}>
					<div
						style={{
							fontSize: 64,
							fontWeight: 800,
							color: bg.ink,
							letterSpacing: -1,
							marginTop: 10,
						}}
					>
						{scene.title}
					</div>
				</Lift>
				<div
					style={{
						marginTop: 48,
						position: "relative",
						width: chartW,
						height: chartH + 100,
					}}
				>
					<svg
						aria-hidden="true"
						width={chartW}
						height={chartH + 40}
						viewBox={`0 -20 ${chartW} ${chartH + 40}`}
						style={{ overflow: "visible" }}
					>
						<defs>
							<linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
								<stop
									offset="0%"
									stopColor={accent}
									stopOpacity={dark ? 0.3 : 0.22}
								/>
								<stop offset="100%" stopColor={accent} stopOpacity={0.02} />
							</linearGradient>
						</defs>
						{[0, 0.25, 0.5, 0.75, 1].map((t) => {
							const y = chartH * t;
							return (
								<line
									key={t}
									x1={0}
									y1={y}
									x2={chartW}
									y2={y}
									stroke={
										dark ? "rgba(234,242,255,0.14)" : "rgba(23,35,63,0.10)"
									}
									strokeWidth={2}
									strokeDasharray={t === 1 ? undefined : "6 8"}
								/>
							);
						})}
						{areaD ? (
							<path d={areaD} fill={`url(#${areaGradId})`} opacity={reveal} />
						) : null}
						<path
							d={pathD}
							fill="none"
							stroke={accent}
							strokeWidth={7}
							strokeLinecap="round"
							strokeLinejoin="round"
							strokeDasharray={evolved.strokeDasharray}
							strokeDashoffset={evolved.strokeDashoffset}
						/>
						{keyedByIdentity(coords, (c) => `${c.label}@${c.x.toFixed(1)}`).map(
							({ key, item: c, index: i }) => {
								const appear = spring({
									frame: Math.max(0, frame - (10 + i * 4)),
									fps,
									config: { damping: 16, mass: 0.7 },
								});
								const isHL = Boolean(c.highlight);
								return (
									<g
										key={key}
										opacity={interpolate(appear, [0, 1], [0, 1], clamp)}
									>
										{isHL ? (
											<circle
												cx={c.x}
												cy={c.y}
												r={22}
												fill={accent}
												opacity={0.22}
											/>
										) : null}
										<circle
											cx={c.x}
											cy={c.y}
											r={isHL ? 11 : 7}
											fill={isHL ? accent : dark ? C.white : C.paper}
											stroke={accent}
											strokeWidth={4}
										/>
										<text
											x={c.x}
											y={c.y - 24}
											textAnchor="middle"
											fill={isHL ? accent : bg.ink}
											fontSize={isHL ? 30 : 24}
											fontWeight={800}
										>
											{`${c.value.toLocaleString("ja-JP")}${unit}`}
										</text>
										<text
											x={c.x}
											y={chartH + 46}
											textAnchor="middle"
											fill={bg.soft}
											fontSize={24}
											fontWeight={600}
										>
											{c.label}
										</text>
									</g>
								);
							},
						)}
					</svg>
				</div>
				{scene.footnote ? (
					<div
						style={{
							marginTop: 18,
							fontSize: 24,
							color: bg.soft,
							fontWeight: 500,
						}}
					>
						{scene.footnote}
					</div>
				) : null}
			</div>
		</AbsoluteFill>
	);
};

const TimelineScene: React.FC<{
	scene: Extract<CinematicRenderScene, { template: "timeline" }>;
	duration: number;
}> = ({ scene, duration }) => {
	const frame = useCurrentFrame();
	const { fps } = useVideoConfig();
	const tone = scene.tone ?? "warm";
	const dark = tone === "dark";
	const bg = bgOf(tone);
	const events = scene.events;
	const lineProgress = interpolate(frame, [4, 28], [0, 1], clamp);
	return (
		<AbsoluteFill
			style={{ fontFamily: SANS, opacity: fadeEnvelope(frame, duration) }}
		>
			<Backdrop tone={tone} frame={frame} duration={duration} />
			<div
				style={{
					position: "absolute",
					left: 120,
					right: 120,
					top: 120,
					zIndex: 10,
				}}
			>
				{scene.kicker ? <Kicker text={scene.kicker} color={bg.soft} /> : null}
				<Lift delay={0}>
					<div
						style={{
							fontSize: 64,
							fontWeight: 800,
							color: bg.ink,
							letterSpacing: -1,
							marginTop: 10,
						}}
					>
						{scene.title}
					</div>
				</Lift>
				<div style={{ position: "relative", marginTop: 110, height: 420 }}>
					<div
						style={{
							position: "absolute",
							left: 0,
							top: 90,
							height: 6,
							borderRadius: 4,
							width: `${lineProgress * 100}%`,
							background: dark
								? "linear-gradient(90deg,#7BA7E1,#B8A7E6,#F7B7C1)"
								: "linear-gradient(90deg,#17233F,#7BA7E1,#E8A23D)",
						}}
					/>
					<div
						style={{
							display: "flex",
							justifyContent: "space-between",
							gap: 28,
						}}
					>
						{keyedByIdentity(events, (ev) => ev.date).map(
							({ key, item: ev, index: i }) => {
								const s = spring({
									frame: Math.max(0, frame - (8 + i * 7)),
									fps,
									config: { damping: 16, mass: 0.8 },
								});
								const opacity = interpolate(s, [0, 1], [0, 1], clamp);
								const y = interpolate(s, [0, 1], [28, 0]);
								const isHL = Boolean(ev.highlight);
								return (
									<div
										key={key}
										style={{
											flex: 1,
											opacity,
											transform: `translateY(${y}px)`,
											display: "flex",
											flexDirection: "column",
											alignItems: "flex-start",
										}}
									>
										<div
											style={{
												fontSize: 28,
												fontWeight: 800,
												color: isHL ? accentOf("danger") : bg.soft,
												marginBottom: 42,
												height: 36,
											}}
										>
											{ev.date}
										</div>
										<div
											style={{
												width: isHL ? 28 : 20,
												height: isHL ? 28 : 20,
												borderRadius: 999,
												background: isHL
													? accentOf("danger")
													: dark
														? C.white
														: C.ink,
												boxShadow: isHL
													? "0 0 0 10px rgba(247,183,193,0.35)"
													: "none",
												marginTop: isHL ? -4 : 0,
												marginBottom: 28,
											}}
										/>
										<div
											style={{
												padding: "20px 22px",
												borderRadius: 18,
												width: "100%",
												background: isHL
													? dark
														? "rgba(247,183,193,0.16)"
														: "rgba(247,183,193,0.22)"
													: dark
														? "rgba(255,255,255,0.08)"
														: "rgba(255,255,255,0.78)",
												border: `2px solid ${isHL ? accentOf("danger") : dark ? "rgba(255,255,255,0.14)" : "rgba(23,35,63,0.08)"}`,
											}}
										>
											<div
												style={{
													fontSize: 30,
													fontWeight: 800,
													color: bg.ink,
													lineHeight: 1.3,
												}}
											>
												{ev.label}
											</div>
											{ev.detail ? (
												<div
													style={{
														fontSize: 22,
														color: bg.soft,
														marginTop: 10,
														lineHeight: 1.45,
													}}
												>
													{ev.detail}
												</div>
											) : null}
										</div>
									</div>
								);
							},
						)}
					</div>
				</div>
				{scene.footnote ? (
					<div
						style={{
							marginTop: 16,
							fontSize: 24,
							color: bg.soft,
							fontWeight: 500,
						}}
					>
						{scene.footnote}
					</div>
				) : null}
			</div>
		</AbsoluteFill>
	);
};

const AudioWaveformBarsLive: React.FC<{
	audioSrc: string;
	barCount: number;
	color: string;
	height: number;
}> = ({ audioSrc, barCount, color, height }) => {
	const frame = useCurrentFrame();
	const { fps } = useVideoConfig();
	const resolved = audioSrc.startsWith("http")
		? audioSrc
		: staticFile(audioSrc);
	const audioData = useAudioData(resolved);
	const values = audioData
		? visualizeAudio({
				fps,
				frame,
				audioData,
				numberOfSamples: Math.max(16, 2 ** Math.ceil(Math.log2(barCount))),
			}).slice(0, barCount)
		: Array.from(
				{ length: barCount },
				(_, i) => 0.16 + 0.28 * Math.abs(Math.sin(frame * 0.14 + i * 0.45)),
			);
	return (
		<div
			style={{
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				gap: 8,
				height,
			}}
		>
			{keyedByIdentity(values, (v) => String(v)).map(({ key, item: v }) => {
				const h = Math.max(8, Math.min(height, v * height * 2.2));
				return (
					<div
						key={key}
						style={{
							width: 10,
							height: h,
							borderRadius: 999,
							background: color,
							opacity: 0.35 + Math.min(0.65, v * 1.8),
						}}
					/>
				);
			})}
		</div>
	);
};

const AudioWaveformBars: React.FC<{
	audioSrc?: string;
	barCount: number;
	color: string;
	height: number;
}> = ({ audioSrc, barCount, color, height }) => {
	const frame = useCurrentFrame();
	if (audioSrc) {
		return (
			<AudioWaveformBarsLive
				audioSrc={audioSrc}
				barCount={barCount}
				color={color}
				height={height}
			/>
		);
	}
	return (
		<div
			style={{
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				gap: 8,
				height,
			}}
		>
			{keyedByIdentity(
				Array.from(
					{ length: barCount },
					(_, i) => 0.18 + 0.32 * Math.abs(Math.sin(frame * 0.14 + i * 0.42)),
				),
				(v) => String(v),
			).map(({ key, item: v }) => {
				return (
					<div
						key={key}
						style={{
							width: 10,
							height: Math.max(8, v * height),
							borderRadius: 999,
							background: color,
							opacity: 0.35 + v * 0.9,
						}}
					/>
				);
			})}
		</div>
	);
};

const AudiogramScene: React.FC<{
	scene: Extract<CinematicRenderScene, { template: "audiogram" }>;
	duration: number;
	audioSrc?: string;
}> = ({ scene, duration, audioSrc }) => {
	const frame = useCurrentFrame();
	const tone = scene.tone ?? "dark";
	const bg = bgOf(tone);
	return (
		<AbsoluteFill
			style={{ fontFamily: SANS, opacity: fadeEnvelope(frame, duration) }}
		>
			<Backdrop tone={tone} frame={frame} duration={duration} />
			<div
				style={{
					position: "absolute",
					left: 140,
					right: 140,
					top: 0,
					bottom: 110,
					display: "flex",
					flexDirection: "column",
					justifyContent: "center",
					alignItems: "center",
					textAlign: "center",
					zIndex: 10,
				}}
			>
				{scene.kicker ? <Kicker text={scene.kicker} color={bg.soft} /> : null}
				<Lift delay={0}>
					<div
						style={{
							fontSize: 72,
							fontWeight: 800,
							color: bg.ink,
							letterSpacing: -1,
							marginTop: 14,
						}}
					>
						{scene.title}
					</div>
				</Lift>
				{scene.subtitle ? (
					<Lift delay={10}>
						<div style={{ fontSize: 32, color: bg.soft, marginTop: 18 }}>
							{scene.subtitle}
						</div>
					</Lift>
				) : null}
				<div style={{ marginTop: 56 }}>
					<AudioWaveformBars
						audioSrc={audioSrc}
						barCount={scene.bars ?? 32}
						color={tone === "dark" ? "#7BA7E1" : C.ink}
						height={180}
					/>
				</div>
			</div>
		</AbsoluteFill>
	);
};

const SceneRenderer: React.FC<{
	scene: CinematicRenderScene;
	audioSrc?: string;
}> = ({ scene, audioSrc }) => {
	const duration = scene.toFrame - scene.fromFrame;
	let body: React.ReactNode = null;
	switch (scene.template) {
		case "chapter":
			body = <ChapterScene scene={scene} duration={duration} />;
			break;
		case "hero":
			body = <HeroScene scene={scene} duration={duration} />;
			break;
		case "stat":
			body = <StatScene scene={scene} duration={duration} />;
			break;
		case "compare":
			body = <CompareScene scene={scene} duration={duration} />;
			break;
		case "line_chart":
			body = <LineChartScene scene={scene} duration={duration} />;
			break;
		case "timeline":
			body = <TimelineScene scene={scene} duration={duration} />;
			break;
		case "audiogram":
			body = (
				<AudiogramScene scene={scene} duration={duration} audioSrc={audioSrc} />
			);
			break;
		case "quote":
			body = <QuoteScene scene={scene} duration={duration} />;
			break;
		case "flow":
			body = <FlowScene scene={scene} duration={duration} />;
			break;
		case "list":
			body = <ListScene scene={scene} duration={duration} />;
			break;
		case "end":
			body = <EndScene scene={scene} duration={duration} />;
			break;
		default:
			return null;
	}
	return (
		<MotionFrame scene={scene} duration={duration}>
			{body}
		</MotionFrame>
	);
};

const Captions: React.FC<{
	captions: CinematicCaption[];
	style?: CinematicCaptionStyle;
	theme: CinematicBrandTheme;
	formatSpec: CinematicFormatSpec;
}> = ({ captions, style = "classic", theme, formatSpec }) => {
	const frame = useCurrentFrame();
	const { fps } = useVideoConfig();
	const active = captions.find(
		(caption) => frame >= caption.fromFrame && frame < caption.toFrame,
	);
	if (!active) return null;
	const isShorts = formatSpec.id === "shorts";
	const length = Array.from(active.text).length;
	const fontSize =
		style === "tiktok"
			? isShorts
				? length <= 18
					? 56
					: length <= 32
						? 46
						: 38
				: length <= 24
					? 52
					: length <= 40
						? 44
						: 36
			: isShorts
				? 42
				: length <= 36
					? 42
					: length <= 52
						? 38
						: 33;
	const local = Math.max(0, frame - active.fromFrame);
	const pop =
		style === "tiktok"
			? spring({ frame: local, fps, config: { damping: 14, mass: 0.55 } })
			: 1;
	return (
		<div
			style={{
				position: "absolute",
				left: isShorts ? formatSpec.safeArea.left : 0,
				right: isShorts ? formatSpec.safeArea.right : 0,
				bottom: formatSpec.safeArea.bottom,
				display: "flex",
				justifyContent: "center",
				zIndex: 30,
				pointerEvents: "none",
			}}
		>
			<div
				style={{
					maxWidth: isShorts
						? formatSpec.width -
							formatSpec.safeArea.left -
							formatSpec.safeArea.right
						: 1600,
					padding: style === "tiktok" ? "14px 34px 16px" : "13px 34px 15px",
					borderRadius: 20,
					background: theme.palette.captionBg,
					border: theme.palette.captionBorder,
					color: theme.palette.captionText,
					fontFamily: SANS,
					fontWeight: style === "tiktok" ? 800 : 600,
					fontSize,
					lineHeight: 1.36,
					letterSpacing: 0.4,
					textAlign: "center",
					textShadow: "0 2px 6px rgba(0,0,0,.45)",
					boxShadow: "0 10px 28px rgba(0,0,0,.22)",
					transform:
						style === "tiktok"
							? `scale(${(0.92 + pop * 0.08).toFixed(4)})`
							: undefined,
				}}
			>
				{keyedByIdentity(
					splitJapaneseCaptionLines(active.text, isShorts ? 18 : 30),
					(line) => line,
				).map(({ key, item: line }) => (
					<div key={key} style={{ whiteSpace: "nowrap" }}>
						{line}
					</div>
				))}
			</div>
		</div>
	);
};

const ChapterProgressBar: React.FC<{
	scenes: CinematicRenderScene[];
	frame: number;
	duration: number;
	chrome?: CinematicChrome;
	darkActive: boolean;
	theme: CinematicBrandTheme;
	formatSpec: CinematicFormatSpec;
}> = ({ scenes, frame, duration, chrome, darkActive, theme, formatSpec }) => {
	const style = chrome?.progressBar ?? "chapters";
	if (style === "none") return null;
	const progress = Math.min(1, Math.max(0, frame / Math.max(1, duration)));
	const chapters = scenes.filter((s) => s.template === "chapter");
	const activeChapter = [...chapters]
		.reverse()
		.find((ch) => frame >= ch.fromFrame);
	return (
		<>
			<div
				style={{
					position: "absolute",
					left: 0,
					top: 0,
					right: 0,
					height: formatSpec.id === "shorts" ? 8 : 6,
					background: darkActive
						? "rgba(255,255,255,0.12)"
						: "rgba(23,35,63,0.10)",
					zIndex: 40,
				}}
			>
				<div
					style={{
						height: "100%",
						width: `${progress * 100}%`,
						background: theme.palette.progressGradient,
					}}
				/>
				{style === "chapters"
					? chapters.map((ch) => {
							const left = (ch.fromFrame / Math.max(1, duration)) * 100;
							return (
								<div
									key={ch.id}
									style={{
										position: "absolute",
										left: `${left}%`,
										top: -2,
										width: 3,
										height: 10,
										borderRadius: 2,
										background: darkActive
											? "rgba(255,255,255,0.75)"
											: "rgba(23,35,63,0.45)",
									}}
								/>
							);
						})
					: null}
			</div>
			{chrome?.showChapterLabel !== false && activeChapter ? (
				<div
					style={{
						position: "absolute",
						left: formatSpec.safeArea.left,
						top: formatSpec.id === "shorts" ? formatSpec.safeArea.top - 72 : 46,
						padding: "8px 18px",
						borderRadius: 999,
						fontFamily: SANS,
						fontWeight: 700,
						fontSize: 20,
						letterSpacing: 1,
						color: darkActive ? "rgba(234,242,255,0.92)" : "rgba(23,35,63,0.8)",
						background: darkActive
							? "rgba(10,18,36,0.48)"
							: "rgba(255,253,248,0.78)",
						border: `1px solid ${darkActive ? "rgba(255,255,255,0.18)" : "rgba(23,35,63,0.12)"}`,
						zIndex: 25,
					}}
				>
					{`${activeChapter.kicker}｜${activeChapter.title}`}
				</div>
			) : null}
		</>
	);
};

const TRANSITION_FRAMES = 12;

const renderTransition = (preset: CinematicTransitionPreset) => {
	switch (preset) {
		case "slide":
			return (
				<TransitionSeries.Transition
					presentation={slide({ direction: "from-right" })}
					timing={springTiming({
						config: { damping: 200 },
						durationInFrames: TRANSITION_FRAMES,
					})}
				/>
			);
		case "wipe":
			return (
				<TransitionSeries.Transition
					presentation={wipe({ direction: "from-left" })}
					timing={linearTiming({ durationInFrames: TRANSITION_FRAMES })}
				/>
			);
		case "fade":
			return (
				<TransitionSeries.Transition
					presentation={fade()}
					timing={linearTiming({ durationInFrames: TRANSITION_FRAMES })}
				/>
			);
		default:
			return null;
	}
};

const DocumentaryCanvas: React.FC<CinematicRenderInput> = (input) => {
	const frame = useCurrentFrame();
	const duration = Math.max(1, input.durationInFrames);
	const theme = resolveBrandTheme(input.themeId);
	const formatSpec = resolveFormatSpec(input.format);
	const isShorts = formatSpec.id === "shorts";
	const activeScene =
		input.scenes.find(
			(scene) => frame >= scene.fromFrame && frame < scene.toFrame,
		) ?? input.scenes[input.scenes.length - 1];
	const darkActive =
		activeScene?.template === "hero" || activeScene?.tone === "dark";
	const showOverlayWaveform =
		Boolean(input.chrome?.showWaveform) &&
		activeScene?.template !== "audiogram";
	return (
		<AbsoluteFill
			style={{ background: theme.palette.canvas, overflow: "hidden" }}
		>
			<TransitionSeries>
				{input.scenes.map((scene, index) => {
					const sceneDuration = Math.max(1, scene.toFrame - scene.fromFrame);
					const nextScene = input.scenes[index + 1];
					const transitionPreset = nextScene?.transition ?? "none";
					return (
						<React.Fragment key={scene.id}>
							<TransitionSeries.Sequence durationInFrames={sceneDuration}>
								<SceneRenderer scene={scene} audioSrc={input.audioSrc} />
							</TransitionSeries.Sequence>
							{nextScene && transitionPreset !== "none"
								? renderTransition(transitionPreset)
								: null}
						</React.Fragment>
					);
				})}
			</TransitionSeries>
			<ChapterProgressBar
				scenes={input.scenes}
				frame={frame}
				duration={duration}
				chrome={input.chrome}
				darkActive={darkActive}
				theme={theme}
				formatSpec={formatSpec}
			/>
			{showOverlayWaveform ? (
				<div
					style={{
						position: "absolute",
						left: formatSpec.safeArea.left,
						bottom: isShorts ? formatSpec.safeArea.bottom + 170 : 120,
						zIndex: 25,
						pointerEvents: "none",
						opacity: 0.8,
					}}
				>
					<AudioWaveformBars
						audioSrc={input.audioSrc}
						barCount={isShorts ? 20 : 16}
						color={theme.palette.waveform}
						height={isShorts ? 56 : 44}
					/>
				</div>
			) : null}
			<Captions
				captions={input.captions}
				style={input.chrome?.captionStyle}
				theme={theme}
				formatSpec={formatSpec}
			/>
			<div
				style={{
					position: "absolute",
					right: formatSpec.safeArea.right,
					top: formatSpec.safeArea.top,
					fontFamily: SANS,
					fontWeight: 800,
					fontSize: isShorts ? 22 : 24,
					letterSpacing: 4,
					color: darkActive ? "rgba(234,242,255,.9)" : "rgba(23,35,63,.72)",
					zIndex: 20,
				}}
			>
				{input.brand}
			</div>
		</AbsoluteFill>
	);
};

export const Root: React.FC = () => {
	return (
		<Composition
			id="DocumentaryCanvas"
			component={
				DocumentaryCanvas as unknown as React.FC<Record<string, unknown>>
			}
			durationInFrames={30}
			fps={30}
			width={1920}
			height={1080}
			calculateMetadata={({ props }) => ({
				durationInFrames: props.durationInFrames as number,
				fps: props.fps as number,
				width: props.width as number,
				height: props.height as number,
			})}
			defaultProps={{
				fps: 30,
				width: 1920,
				height: 1080,
				durationInFrames: 30,
				brand: "秒算マネー",
				scenes: [],
				captions: [],
			}}
		/>
	);
};

registerRoot(Root);
