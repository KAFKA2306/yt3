/** Optional production-only loop mix duration. Unset keeps the source episode length. */
export function parseYawaLoopMixMinutes(
	value: string | undefined,
): number | null {
	if (value === undefined || value.trim() === "") return null;
	const trimmed = value.trim();
	if (!/^\d+$/.test(trimmed))
		throw new Error(
			"YT3_YAWA_LOOP_MIX_MINUTES must be an integer from 20 to 30",
		);
	const minutes = Number(trimmed);
	if (minutes < 20 || minutes > 30)
		throw new Error(
			"YT3_YAWA_LOOP_MIX_MINUTES must be an integer from 20 to 30",
		);
	return minutes;
}

export function buildYawaLoopMixFilter(
	loopCount: number,
	targetSeconds: number,
): string {
	if (!Number.isInteger(loopCount) || loopCount < 1)
		throw new Error("Yawa loop count must be a positive integer");
	if (!Number.isFinite(targetSeconds) || targetSeconds <= 0)
		throw new Error("Yawa loop target duration must be positive");
	const filters: string[] = [];
	let previous = "0:a";
	for (let index = 1; index < loopCount; index += 1) {
		const next = `loop${index}`;
		filters.push(
			`[${previous}][${index}:a]acrossfade=d=1:c1=tri:c2=tri[${next}]`,
		);
		previous = next;
	}
	filters.push(
		`[${previous}]atrim=duration=${targetSeconds},asetpts=PTS-STARTPTS[outa]`,
	);
	return filters.join(";");
}
