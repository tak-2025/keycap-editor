/** ステムの深さを外壁の下端にそろえる設定 (stem_align_wall) の純粋な計算。 */

/** 実際の深さ。align のとき、穴の最大の深さ (キャップの高さ - 天面の厚み) を超えない。 */
export function alignedStemDepth(depth, capHeight, topThickness, align) {
  if (!align) return depth;
  return Math.min(depth, Math.max(0.1, capHeight - topThickness));
}

/** 保存データ (全体共通の設定) から、そろえる設定を読む。古いデータや不正な値は false。 */
export function readStemAlign(g) {
  return g?.stem_align_wall === true;
}
