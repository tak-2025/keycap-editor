/** 浅くしたディッシュの注記の文言。浅くしていない (または計算できない) ときは null。 */
export function dishDepthNote(c) {
  if (!c || c.dishEffective == null || !(c.dishRequested > 0)) return null;
  if (c.dishRequested - c.dishEffective < 0.005) return null;
  const eff = c.dishEffective < 0.01 ? '0 (ディッシュなし)' : `${c.dishEffective.toFixed(1)}mm`;
  return `ディッシュの深さ: 設定 ${c.dishRequested.toFixed(1)}mm → 実際 ${eff} (天面の厚みに合わせて浅くしました)`;
}
