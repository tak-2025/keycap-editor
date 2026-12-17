/** 3MF のスライサー選択 (純粋関数。DOM に触らない)。 */

/** エンジンの slicer の値 (engine/export/threemf.js の SLICERS)。選択肢の名前は index.html の pl-slicer に並べてある。 */
export const SLICERS = ['bambu', 'prusa', 'generic'];
export const DEFAULT_SLICER = 'bambu';

/** 保存されていた値が正しくなければ既定にする。 */
export function normalizeSlicer(v) {
  return SLICERS.includes(v) ? v : DEFAULT_SLICER;
}

/** プレートの出力の要求に slicer を付ける。3MF のときだけ (STL では意味がない)。 */
export function withSlicer(body, format, slicer) {
  return format === '3mf' ? { ...body, slicer: normalizeSlicer(slicer) } : body;
}
