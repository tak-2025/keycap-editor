/**
 * ホーミングマーカー (F/J キー用の触覚目印)。archive/backend/geometry/homing.py の移植。
 *   bar  : 横棒 (homing_length x homing_width、面の左右の向き)。天面から homing_height だけ出る
 *   bump : 半球 (半径 = homing_length / 2) + 天面に届く円柱の脚
 * 天面の手前寄りに、傾いた天面の法線に沿って置く。ディッシュ・凸の高さぶん脚を伸ばして本体とつなぐ。
 */
import { keyDepthMm, topDepthMm, isStepped } from '../domain/params.js';
import { getManifold } from './wasm.js';
import { track, cbox, cylinderZ, inter, add, transform, box, circleSegments } from './solid.js';
import { convexHeightAt } from './dish.js';

/**
 * ホーミングの立体 (本体にまだ足していない)。なしなら null。face = 縁の R の前の天面 ({frame})。
 */
export const HOMING_AUTO_SHIFT = 1.5;   // 自動 (homing_offset = 0) のとき、旧版の位置 (手前の端から 3.5mm) より中心から離す量 mm
export const HOMING_EDGE_MARGIN = 0.3;  // マーカーの端と天面の手前の縁との最小の間 mm

/** 多角形 (u, v) の、u = u0 での v の最小 (横切らなければ null) */
function minVAtU(poly, u0) {
  let best = null;
  for (let i = 0; i < poly.length; i++) {
    const [u1, v1] = poly[i], [u2, v2] = poly[(i + 1) % poly.length];
    if ((u1 - u0) * (u2 - u0) > 0) continue;
    if (Math.abs(u2 - u1) < 1e-12) { const v = Math.min(v1, v2); if (best === null || v < best) best = v; continue; }
    const v = v1 + (v2 - v1) * (u0 - u1) / (u2 - u1);
    if (best === null || v < best) best = v;
  }
  return best;
}

/**
 * ホーミングの中心から手前への距離 (mm)。p.homing_offset > 0 ならその値、0 (自動) なら旧版の位置 + 1.5mm。
 * 天面 (縁の R の内側 flat) の手前の縁から HOMING_EDGE_MARGIN 以上内側に収まるよう制限する。ext = マーカーの手前方向の半分の大きさ、
 * hu = 左右の半分の大きさ。制限したら ctx.note で知らせる。
 */
export function homingFront(p, flat, ext, hu, ctx) {
  let d = keyDepthMm(p);
  if (isStepped(p)) d = p.upper_shape === 'star' ? 7.0 : topDepthMm(p);
  else if (p.outline_shape === 'star') d = 7.0;
  const want = p.homing_offset > 0 ? p.homing_offset : Math.max(0.0, d / 2.0 - 3.5 + HOMING_AUTO_SHIFT);
  if (!flat || !flat.length) return want;
  // 左右の端と中央のうち、手前の縁が一番内側にある所に合わせる
  let edge = null;
  for (const poly of flat) {
    for (const u of [0, -hu, hu]) {
      const v = minVAtU(poly, u);
      if (v !== null && (edge === null || v > edge)) edge = v;
    }
  }
  if (edge === null) return want;
  const lim = Math.max(0.0, -edge - HOMING_EDGE_MARGIN - ext);
  if (want <= lim + 1e-9) return want;
  ctx?.note(`ホーミングを天面に収まるよう ${lim.toFixed(1)}mm に寄せました`);
  return lim;
}

export function homingSolid(p, face, flat = null, ctx = null) {
  const htype = (p.homing_type || 'none').toLowerCase();
  if (htype === 'none') return null;
  const frame = face.frame;
  let dishDepth = 0.0;
  if (p.dish_type !== 'none' && p.dish_shape !== 'convex') {
    dishDepth = Math.min(p.dish_depth, p.top_thickness * 0.8);
    if (dishDepth < 0.01) dishDepth = 0.0;
  }
  const barL = Math.max(0.5, p.homing_length);
  const barW = Math.max(0.3, p.homing_width);
  const rr = Math.max(0.15, barL / 2.0);
  const front = htype === 'bar' ? homingFront(p, flat, barW / 2, barL / 2, ctx) : homingFront(p, flat, rr, rr, ctx);
  const domeH = convexHeightAt(p, 0.0, -front);
  const hm = p.homing_height;
  if (Math.abs(hm) < 0.05) return null;
  const peg = Math.max(0.4, dishDepth + domeH + 0.8 + Math.max(0.0, hm));
  // 局所 (u, v, w) = 面のフレーム。天面 (盛り上がりの面) の高さ w = domeH、手前 v = -front
  let local;
  if (htype === 'bar') {
    const w0 = domeH + hm - peg;
    local = cbox(0, -front, barL, barW, w0, w0 + peg);
  } else if (htype === 'bump') {
    const r = Math.max(0.15, barL / 2.0);
    const wc = domeH + hm - r;
    const { Manifold } = getManifold();
    const segs = circleSegments(r);
    const sphere = track(track(Manifold.sphere(r, segs)).translate([0, -front, wc]));
    // 球の下半分を 0.01mm だけ残して脚と重ねる (面で接するだけだと 1 つにつながらない)
    const dome = inter(sphere, box(-20, 20, -20 - front, 20 - front, wc - 0.01, wc + 20));
    const leg = cylinderZ(0, -front, r, wc - peg, wc, segs);
    local = add(leg, dome);
  } else {
    return null;
  }
  return transform(local, frame.matrix);
}
