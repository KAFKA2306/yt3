export function byosanDeepDiveStructurePrompt(
	subject: string | undefined,
): string {
	if (!subject?.includes("[深追い型]")) return "";
	return [
		"指定題材は深追い型です。最初に『深追いした結論』として結論と範囲境界（例:『〜の段階で、〜とはまだ見ない』）を述べます。",
		"続けて『1｜』『2｜』『3｜』『4｜』の比較ブロックを各一つ作ります。各ブロックは短い要点、定義・期間・単位をそろえた一次資料ベースの比較、会計上の歪み、成立しない推論や不明点の短い caveat、出典URLを含めます。",
		"最後に結論を覆す観測条件とJSTの日付を置きます。入力根拠にない数字・日程・比較は足さず、確認できない項目は本文の主張にせず research gap として扱います。",
	].join("\n");
}
