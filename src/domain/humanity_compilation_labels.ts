export const HUMANITY_COMPILATION_LABELS: Record<string, string> = {
	q1_action_boost: "朝を弾ませる",
	q2_focus_boost: "集中を整える",
	q3_daily_flow: "一日の流れに寄り添う",
	q4_night_reset: "夜を静かに整える",
};

export function humanityCompilationLabel(useCase: string): string {
	const label = HUMANITY_COMPILATION_LABELS[useCase];
	if (!label)
		throw new Error(`Unknown Humanity compilation use case: ${useCase}`);
	return label;
}
