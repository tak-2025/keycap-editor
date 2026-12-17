/**
 * 空洞の天井の高さ (cavity_ceiling_z) とディッシュの実際の深さ (effective_dish_depth)。
 *
 * 四隅の高さの表示 (corner-heights.js) が使う純粋な計算だけを、旧 backend の次の 3 か所から移した。
 *   geometry/body.py     cavity_ceiling_z
 *   geometry/stepped.py  cavity_ceiling / _upper_inner_ok / _upper_size_at
 *   geometry/shapes.py   inner_ok に必要な輪郭の計算 (star_core_ellipse / inset_points / inset_extent ほか)
 *   geometry/dish.py     effective_dish_depth
 * 形の生成 (geometry/) は Phase 2 の担当。ここは CAD に依存しない部分だけの写しで、
 * 輪郭の計算は geometry/shapes.js にまとめた (以前はここに写しがあった)。
 */
import {
  keyWidthMm, keyDepthMm, topWidthMm, topDepthMm, outlineSpec, upperSpec, isStepped,
  ringArc, ringActive, ringUpperD, ringNeckD, ringBarbTopZ, ringArcTopChamfer,
  upperBaseWMm, upperBaseDMm,
} from '../domain/params.js';
import { topPlaneZ } from './top-plane.js';

import { DishDepthError } from '../geometry/errors.js';
import { points as shapePoints, insetPoints, starCoreEllipse, innerOk } from '../geometry/shapes.js';

// 輪郭の計算は geometry/shapes.js (旧 shapes.py の移植) を使う。エラーの型は geometry/errors.js
export { DishDepthError, shapePoints, insetPoints, starCoreEllipse, innerOk };

// --- geometry/stepped.py の写し ---

/** 高さ z での上段の外形の (幅, 奥行き)。付け根から天面まで直線で変わる */
export function upperSizeAt(p, z) {
  const sh = p.step_height, h = p.cap_height;
  if (ringArc(p)) {
    const zc = h - ringArcTopChamfer(p);
    const n = ringUpperD(p);
    if (z <= zc) return [n, n];
    const t = (z - zc) / (h - zc);
    return [n + (topWidthMm(p) - n) * t, n + (topDepthMm(p) - n) * t];
  }
  if (ringActive(p)) {
    const zt = ringBarbTopZ(p);
    const n = ringNeckD(p);
    if (z <= zt) return [n, n];
    const t = (z - zt) / (h - zt);
    return [n + (topWidthMm(p) - n) * t, n + (topDepthMm(p) - n) * t];
  }
  const t = (z - sh) / (h - sh);
  const bw = upperBaseWMm(p), bd = upperBaseDMm(p);
  const tw = topWidthMm(p), td = topDepthMm(p);
  return [bw + (tw - bw) * t, bd + (td - bd) * t];
}

/**
 * マルカンの空洞 (geometry/body.js の ringCavity) の半径 [底からの柱の半径 r0, 天井での半径]。
 * r0 = 溝の底 (円弧の溝) / 首 (首と返し) の半径 − 壁の厚み。
 */
export function ringCavityRadii(p) {
  const wt = p.wall_thickness;
  const r0 = ringNeckD(p) / 2 - wt;
  const top = upperSizeAt(p, p.cap_height - p.top_thickness)[0] / 2 - wt;
  return [r0, Math.min(r0, top)];
}

/**
 * マルカンの空洞を作れるか。ringCavity は、底面から天井 (キャップの高さ − 天面の厚み) まで、首の内側に立つ 1 本の柱の形で、
 * 台座の肩の下を通らない (台座の中の空洞は、天井の高さ以下に抑える)。そのため二段の上段の検査 (天井が台座より 0.5mm 以上高い)
 * は要らない。物理的に作れない場合だけ止める:
 *   - 高さ: 天井が 0.5mm 以下 (ふつうのキャップと同じ下限)
 *   - 太さ: 円弧の溝は柱の半径が 0.5mm 以上 (body.js が溝の底の壁で判定する値と同じ)。首と返しは天井での直径が 0.5mm より大きい
 * 壁: 柱の半径は「溝の底 / 首の半径 − 壁の厚み」なので、外側までの厚みは壁の厚み以上。天面の厚みは天井から天面まで = 天面の厚み
 * (天面の厚みは 0.8mm 以上なので、天井は円弧の溝の上の面取り (天面から 0.5mm) より下にあり、面取りにも近づかない)。
 */
function ringInnerOk(p) {
  const innerH = p.cap_height - p.top_thickness;
  if (innerH <= 0.5) return false;
  const [r0, rTop] = ringCavityRadii(p);
  return ringArc(p) ? r0 >= 0.5 : rTop * 2 > 0.5;
}

function upperInnerOk(p) {
  const wt = p.wall_thickness, sh = p.step_height;
  const innerH = p.cap_height - p.top_thickness;
  if (ringActive(p)) return ringInnerOk(p);
  if (innerH - sh <= 0.5) return false;
  const [wc, dc] = upperSizeAt(p, innerH);
  if (p.upper_shape === 'star') {
    const spec = upperSpec(p);
    return [sh, innerH].every(z => Math.min(...starCoreEllipse(spec, ...upperSizeAt(p, z)).slice(2)) * 2 - wt * 2 > 0.5);
  }
  return wc - wt * 2 > 0.5 && dc - wt * 2 > 0.5;
}

/** 内部の空洞の天井の高さ (Z)。空洞がない (小さすぎて作らない) なら null (geometry/body.py cavity_ceiling_z) */
export function cavityCeilingZ(p) {
  if (isStepped(p)) {
    const innerH = p.cap_height - p.top_thickness;
    return upperInnerOk(p) ? innerH : null;
  }
  const wt = p.wall_thickness;
  const innerH = p.cap_height - p.top_thickness;
  const w = keyWidthMm(p), d = keyDepthMm(p);
  const wTop = topWidthMm(p), dTop = topDepthMm(p);
  let ok = (w - wt * 2 > 0.5 && d - wt * 2 > 0.5 && innerH > 0.5);
  const tapered = Math.abs(wTop - w) > 0.01 || Math.abs(dTop - d) > 0.01;
  if (tapered) ok = ok && wTop - wt * 2 > 0.5 && dTop - wt * 2 > 0.5;
  if (p.outline_shape !== 'rect') {
    const spec = outlineSpec(p);
    ok = (innerH > 0.5 && innerOk(spec, w, d, wt) && (!tapered || innerOk(spec, wTop, dTop, wt)));
  }
  return ok ? innerH : null;
}

/**
 * ディッシュの実際の深さ (法線方向)。0 ならディッシュなし (小さすぎる)。
 * 中心での垂直の厚み t0 に合わせて浅くする。0.1mm も取れないほど薄いときは DishDepthError (geometry/dish.py)。
 */
export function effectiveDishDepth(p) {
  if (p.dish_type === 'none' || p.dish_shape === 'convex') return 0.0;
  let depth = Math.min(p.dish_depth, p.top_thickness * 0.8);
  const ceiling = cavityCeilingZ(p);
  if (ceiling !== null && (Math.abs(p.tilt_x) > 0.001 || Math.abs(p.tilt_y) > 0.001)) {
    const tx = p.tilt_x * Math.PI / 180, ty = p.tilt_y * Math.PI / 180;
    const k = Math.tan(ty) / Math.cos(tx);
    const nz = 1.0 / Math.sqrt(1.0 + k * k + Math.tan(tx) ** 2);
    const t0 = topPlaneZ(p)(0.0, 0.0) - ceiling;
    const limit = Math.max(t0, 0.0) * 0.8 * nz;
    if (limit < depth) {
      if (limit < 0.1 && 0.1 <= depth) {
        const need = p.top_thickness + (0.1 / (0.8 * nz) - Math.max(t0, 0.0));
        throw new DishDepthError(
          `ディッシュを入れる天面の厚みが足りません (傾きで中心の天面が空洞の天井から `
          + `${Math.max(t0, 0).toFixed(2)}mm しかありません)。天面の厚みを ${(Math.ceil(need * 10) / 10).toFixed(1)}mm 以上にするか、`
          + `ディッシュの深さ・天面の傾きを小さくするか、ディッシュなしにしてください`);
      }
      depth = limit;
    }
  }
  return depth >= 0.01 ? depth : 0.0;
}
