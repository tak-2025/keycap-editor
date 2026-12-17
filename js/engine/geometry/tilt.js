/**
 * 天面の傾斜 (archive/backend/geometry/tilt.py の移植)。
 * 平面の式 (tiltPivot / topPlaneZ / topCornerHeights) は layout/top-plane.js の 1 か所だけにあり、ここはそれを使う。
 *
 * 旧版は「大きな箱を辺ピボットで回して引く」で傾斜を付けていた。その箱の下の面は topPlaneZ の平面と同じなので、
 * ここでは manifold の trimByPlane (平面で切って下を残す) で切る (同じ形で、箱の回転より誤差がない)。
 */
import { keyWidthMm, keyDepthMm, topCxMm, topCyMm, isConvex } from '../domain/params.js';
import { tiltPivot, topPlaneZ, topCornerHeights } from '../layout/top-plane.js';
import { cavityCeilingZ } from '../layout/cavity.js';
import { TiltThicknessError } from './errors.js';
import { f, sf, str } from './pyfmt.js';
import { track } from './solid.js';

export { tiltPivot, topPlaneZ, topCornerHeights };

export const TILT_MIN_TOP_THICKNESS = 0.4;
export const TILT_TARGET_THICKNESS = TILT_MIN_TOP_THICKNESS;

const rad = (deg) => deg * Math.PI / 180;

export function hasTilt(p) {
  return Math.abs(p.tilt_x) >= 0.001 || Math.abs(p.tilt_y) >= 0.001;
}

/** 傾斜後の天面の平面: {origin, normal} (normal は上向きの単位ベクトル。origin は辺ピボットの点) */
export function topPlane(p) {
  const [px, py] = tiltPivot(p, keyWidthMm(p), keyDepthMm(p));
  const tx = rad(p.tilt_x), ty = rad(p.tilt_y);
  const k = Math.tan(ty) / Math.cos(tx);
  const n = [k, -Math.tan(tx), 1];
  const L = Math.hypot(...n);
  return { origin: [px, py, p.cap_height], normal: n.map(v => v / L) };
}

/**
 * 旧版の傾斜の回転 (Y 軸まわりに tilt_y、次に X 軸まわりに tilt_x。どちらも辺ピボットの線のまわり) を点に掛ける関数。
 * 円柱のディッシュの切り取りを天面に合わせて傾けるのに使う。isVector なら平行移動なし。
 */
export function tiltRotation(p) {
  const w = keyWidthMm(p), d = keyDepthMm(p), h = p.cap_height;
  const tx = p.tilt_x, ty = p.tilt_y;
  const pivotX = ty >= 0 ? -(w / 2) : (w / 2);
  const pivotY = tx >= 0 ? (d / 2) : -(d / 2);
  const useY = Math.abs(ty) > 0.001 && w > 0, useX = Math.abs(tx) > 0.001 && d > 0;
  const cy = Math.cos(rad(ty)), sy = Math.sin(rad(ty)), cx = Math.cos(rad(tx)), sx = Math.sin(rad(tx));
  return (v, isVector = false) => {
    let [x, y, z] = v;
    if (useY) {
      if (!isVector) { x -= pivotX; z -= h; }
      [x, z] = [cy * x + sy * z, -sy * x + cy * z];
      if (!isVector) { x += pivotX; z += h; }
    }
    if (useX) {
      if (!isVector) { y -= pivotY; z -= h; }
      [y, z] = [cx * y - sx * z, sx * y + cx * z];
      if (!isVector) { y += pivotY; z += h; }
    }
    return [x, y, z];
  };
}

/** 本体を傾斜の平面で切る (傾斜がなければそのまま) */
export function applyTilt(cap, p) {
  if (!hasTilt(p)) return cap;
  const { origin, normal } = topPlane(p);
  const nd = normal.map(v => -v);
  const off = nd[0] * origin[0] + nd[1] * origin[1] + nd[2] * origin[2];
  return track(cap.trimByPlane(nd, off));
}

/** チルト後の天面の平面と空洞の天井の高さの差 (mm) の最小値 (天井の範囲の輪郭の点で比べる)。空洞がなければ null */
export function minTopThickness(p, scale = 1.0, deps) {
  const ceiling = cavityCeilingZ(p);
  if (ceiling === null) return null;
  const q = scale !== 1.0 ? { ...p, tilt_x: p.tilt_x * scale, tilt_y: p.tilt_y * scale } : p;
  const z = topPlaneZ(q);
  const corners = deps.cavityCeilingPoints(p);
  const dome = isConvex(p) ? (u, v) => deps.convexHeightAt(p, u - topCxMm(p), v - topCyMm(p)) : () => 0.0;
  let m = Infinity;
  for (const [x, y] of corners) m = Math.min(m, z(x, y) + dome(x, y));
  return m - ceiling;
}

function floor1(v) {
  return f(Math.floor(v * 10 + 1e-9) / 10, 1);
}

/**
 * チルトで天面が空洞の天井に近づきすぎるとき TiltThicknessError (生成の前に呼ぶ)。
 * deps = {cavityCeilingPoints, convexHeightAt} (body.js / dish.js の関数。循環 import を避けるため引数で渡す)
 */
export function checkTiltThickness(p, deps) {
  if (Math.abs(p.tilt_x) < 0.001 && Math.abs(p.tilt_y) < 0.001) return;
  const t = minTopThickness(p, 1.0, deps);
  if (t === null || t >= TILT_MIN_TOP_THICKNESS - 1e-6) return;
  const drop = p.top_thickness - t;
  const needTt = Math.ceil((drop + TILT_TARGET_THICKNESS) * 10) / 10;
  const needH = Math.ceil((needTt + 0.6) * 10) / 10;
  let lo = 0.0, hi = 1.0;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (minTopThickness(p, mid, deps) >= TILT_TARGET_THICKNESS - 1e-6) lo = mid;
    else hi = mid;
  }
  let msg = `チルトで天面が空洞の天井に近づきすぎます (天面の最も低い所は、空洞の天井より ${sf(t, 2)}mm の高さ。${str(TILT_MIN_TOP_THICKNESS).replace(/\.0$/, '')}mm 未満だと天面に窓が開くか、薄すぎて割れます)。`
    + `天面の厚みを ${f(needTt, 1)}mm 以上にする (キーの高さも ${f(needH, 1)}mm 以上)`;
  if (lo > 0.0) {
    msg += `か、チルトを (向きはそのまま) X ${floor1(Math.abs(p.tilt_x) * lo)}° / Y ${floor1(Math.abs(p.tilt_y) * lo)}° 以下にしてください`;
  } else {
    msg += 'か、チルトを小さくしてください';
  }
  throw new TiltThicknessError(msg);
}
