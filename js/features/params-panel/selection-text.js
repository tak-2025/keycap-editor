/** 「選択中:」に出す 1 キーの説明。文字のないキーは「(文字なし)」と、何番目のキーかを出す (「?」だと選べていないように見える)。 */
export function selectionText(key, index) {
  const size = `${key.w}U`;
  return key.label ? `${key.label} (${size})` : `(文字なし) キー${index + 1} (${size})`;
}

/** 選んでいるキー全体の説明 (右パネルの「選択中:」と 2D 図の帯で同じ文言を使う)。 */
export function selectionSummary(keys, indices) {
  if (indices.length === 0) return 'なし';
  if (indices.length === 1) return selectionText(keys[indices[0]] ?? { w: 1, label: '' }, indices[0]);
  return `${indices.length} キー選択中`;
}
