/**
 * 大きさの指定方法 (クリアランス / mm 直接指定) の判定と、送るパラメータの整理。
 * DOM に触らない (node のテストから使う)。API のパラメータの意味は変えない。
 */
import { DEFAULT_PARAMS } from '../../core/constants.js';

export const MM_SIZE_KEYS = ['bottom_w_mm', 'bottom_d_mm', 'top_w_mm', 'top_d_mm'];
export const U_SIZE_KEYS = ['top_width_u', 'top_depth_u'];

/** 保存済みの値から指定方法を推定する。mm の寸法が 1 つでも入っていれば 'mm'、なければ 'clearance'。 */
export function inferSizeMode(params) {
  return MM_SIZE_KEYS.some((k) => params?.[k] != null) ? 'mm' : 'clearance';
}

/**
 * 指定方法に合わせて、使わないほうの値を空にしたパラメータを返す (元の params は変えない)。
 *  - clearance: mm の 4 項目を null にする
 *  - mm: クリアランスは既定値、上面の U 指定は null にする
 */
export function normalizeSizeParams(params, mode) {
  const out = { ...params };
  if (mode === 'mm') {
    out.bottom_clearance_mm = DEFAULT_PARAMS.bottom_clearance_mm;
    for (const k of U_SIZE_KEYS) out[k] = null;
  } else {
    for (const k of MM_SIZE_KEYS) out[k] = null;
  }
  return out;
}

/**
 * 指定方法を切り替えたときの、そのキーへの変更分。
 * clearance -> mm では、今の形が変わらないよう、底面の mm を今の値 (ピッチ × U − クリアランス) で埋める。
 */
export function sizeModePatch(params, mode, key, pitch) {
  const next = normalizeSizeParams(params, mode);
  if (mode !== 'mm' || !key) return next;
  const clr = params.bottom_clearance_mm ?? DEFAULT_PARAMS.bottom_clearance_mm;
  const round2 = (v) => Math.round(v * 100) / 100;
  if (next.bottom_w_mm == null) next.bottom_w_mm = round2(key.w * pitch - clr);
  if (next.bottom_d_mm == null) next.bottom_d_mm = round2(key.h * pitch - clr);
  // 上面を U で指定していた場合も、同じ寸法の mm に換算する
  if (next.top_w_mm == null && params.top_width_u != null) next.top_w_mm = round2(params.top_width_u * pitch - clr);
  if (next.top_d_mm == null && params.top_depth_u != null) next.top_d_mm = round2(params.top_depth_u * pitch - clr);
  return next;
}
