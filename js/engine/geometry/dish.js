/**
 * ディッシュ (天面のくぼみ / 盛り上がり)。archive/backend/geometry/dish.py の移植。
 *
 *   凹 (concave) の球面   : 天面の重心から法線の向きに (R − 深さ) の点を中心とする球で削る
 *   凹 (concave) の円柱   : 天面の中心の真上 (h + R − 深さ) を通る円柱を、傾斜と同じ回転で傾けて削る (旧版と同じ置き方)
 *   凸 (convex)           : 天面の上に球冠 / 楕円体 / 両端をなだらかに下げた円柱を盛り、R の内側の平らな天面の外へは出さない
 *
 * 削る形は、球・円柱の全体ではなく、天面に届く下側の部分だけを細かく分けて作る (弦の高さ 0.002mm 以下)。
 * 球・円柱の上側は天面より上にあり、本体と交わらないので形は同じ。
 */
import { topWidthMm, topDepthMm, topCxMm, topCyMm, isConvex, convexExtraMm } from '../domain/params.js';
import { effectiveDishDepth } from '../layout/cavity.js';
import { getManifold } from './wasm.js';
import { track, sub, add, inter, loft, revolveProfile, transform, planeFrame, frameMatrix } from './solid.js';
import { tiltRotation } from './tilt.js';

export { effectiveDishDepth };

const SAG_TOL = 0.002;          // 曲面を折れ線にするときの弦の高さの上限 mm (旧版の STL の許容差 0.01mm より細かい)

/** 半径 r の円弧を、弦の高さ SAG_TOL 以下で分ける弦の長さ (0.1〜1.0mm) */
function segLen(r) {
  return Math.max(0.1, Math.min(1.0, Math.sqrt(8 * r * SAG_TOL)));
}

// 凸の盛り上がりの底を、天面より少し下に伸ばす量
const CONVEX_SINK = 0.15;
// 円柱の凸の軸方向の端で、高さを 0 まで下げ始める範囲 (軸方向の全長に対する割合、片端ぶん)
const CONVEX_TAPER = 0.2;
// 軸方向の端の下げ範囲を断面何枚で作るか (片端)。旧版は 12
const TAPER_SECTIONS = 16;
// 端の断面の上面を、天面より少しだけ下に置く量
const TAPER_DIP = 0.02;

/** 円柱の軸方向の位置 a (中心から) での、断面の高さにかける係数 (0..1)。中央は 1、端で 0 */
function taper(a, axisHalf) {
  if (axisHalf === Infinity) return 1.0;
  const t = CONVEX_TAPER * axisHalf * 2;
  const d = axisHalf - Math.abs(a);
  if (d <= 0) return 0.0;
  if (d >= t) return 1.0;
  return 0.5 * (1.0 - Math.cos(Math.PI * d / t));
}

/** 凸の盛り上がりの {kind, chord, h, R, axisHalf}。凸でなければ null */
export function domeProfile(p, wTop, dTop) {
  if (!isConvex(p)) return null;
  const h = convexExtraMm(p);
  if (h < 0.01) return null;
  const pct = Math.max(10.0, Math.min(p.dish_radius_pct, 100.0)) / 100.0;
  const inset = Math.max(0.0, p.tilt_smooth) * 2;
  wTop = Math.max(1.0, wTop - inset);
  dTop = Math.max(1.0, dTop - inset);
  const chord = p.dish_type === 'spherical' ? Math.min(wTop, dTop) * pct : (p.dish_axis === 'x' ? dTop : wTop) * pct;
  const R = chord ** 2 / (8 * h) + h / 2;
  let axisHalf = Infinity;
  if (p.dish_type !== 'spherical') axisHalf = (p.dish_axis === 'x' ? wTop : dTop) / 2 - 0.01;
  return { kind: p.dish_type, chord, h, R, axisHalf };
}

/** 球面の凸の、底の楕円を球冠の底の円に戻す倍率 [sx, sy] */
function ellipseScale(p, wTop, dTop) {
  const inset = Math.max(0.0, p.tilt_smooth) * 2;
  const w = Math.max(1.0, wTop - inset);
  const d = Math.max(1.0, dTop - inset);
  const pct = Math.max(10.0, Math.min(p.dish_radius_pct, 100.0)) / 100.0;
  const half = Math.min(w, d) * pct / 2;
  return [(w * pct / 2) / half, (d * pct / 2) / half];
}

/** 天面の中心から面内で (u: 左右, v: 前後) mm 離れた点での、凸の盛り上がりの高さ。凸でなければ 0 */
export function convexHeightAt(p, u, v) {
  const prof = domeProfile(p, topWidthMm(p), topDepthMm(p));
  if (!prof) return 0.0;
  const { kind, chord, h, R, axisHalf } = prof;
  let k = 1.0;
  if (kind !== 'spherical') {
    const a = p.dish_axis === 'x' ? u : v;
    if (Math.abs(a) >= axisHalf) return 0.0;
    k = taper(a, axisHalf);
  }
  let r2;
  if (kind === 'spherical') {
    const [sx, sy] = ellipseScale(p, topWidthMm(p), topDepthMm(p));
    r2 = (u / sx) ** 2 + (v / sy) ** 2;
  } else {
    r2 = p.dish_axis === 'x' ? v * v : u * u;
  }
  if (r2 >= (chord / 2) ** 2) return 0.0;
  return Math.max(0.0, (Math.sqrt(R * R - r2) - (R - h)) * k);
}

/**
 * 角度 dth ごとの折れ線で円弧を近似するとき、頂点を置く半径の倍率。円に内接する折れ線は円より内側に入って、
 * 削る量 (体積) が少し減るので、扇形の面積が円と同じになる半径に置く (体積の誤差が dth の 4 乗に小さくなる)。
 */
function areaScale(dth) {
  return dth > 1e-9 ? Math.sqrt(dth / Math.sin(dth)) : 1;
}

/** 球の下側 (中心から真下の極から角度 thetaM まで) + その上の筒。中心が原点、軸が +Z の立体 */
function sphereCutter(R, thetaM) {
  const dth = Math.min(segLen(R) / R, Math.PI / 90);
  const steps = Math.max(8, Math.ceil(thetaM / dth));
  const rim = R * Math.sin(thetaM);
  const segs = Math.min(256, Math.max(64, Math.ceil(2 * Math.PI * rim / segLen(rim) / 4) * 4));
  const kp = areaScale(thetaM / steps), ka = areaScale(2 * Math.PI / segs);
  const prof = [];
  for (let i = 0; i <= steps; i++) {
    const th = thetaM * Math.max(i, 0.5) / steps;
    prof.push([R * kp * ka * Math.sin(th), -R * kp * Math.cos(th)]);
  }
  prof.push([R * kp * ka * Math.sin(thetaM), R + 2]);
  return revolveProfile(prof, segs);
}

/** 天面にディッシュ (凹) を彫る。face = 縁の R の前の天面 ({center, normal}) */
export function addDish(cap, p, face, wTop, dTop) {
  if (p.dish_type === 'none' || p.dish_shape === 'convex') return cap;
  const depth = effectiveDishDepth(p);
  if (depth < 0.01) return cap;
  const pct = Math.max(10.0, Math.min(p.dish_radius_pct, 120.0)) / 100.0;
  const h = p.cap_height;
  try {
    if (p.dish_type === 'spherical') {
      const chord = Math.min(wTop, dTop) * pct;
      const R = chord ** 2 / (8 * depth) + depth / 2;
      const rimAngle = Math.acos(Math.max(-1, Math.min(1, (R - depth) / R)));
      const thetaM = Math.min(Math.PI / 2, rimAngle * 1.15 + 0.02);
      const c = face.center, n = face.normal;
      const center = [c[0] + n[0] * (R - depth), c[1] + n[1] * (R - depth), c[2] + n[2] * (R - depth)];
      const cutter = transform(sphereCutter(R, thetaM), planeFrame(center, n).matrix);
      return sub(cap, cutter);
    }
    if (p.dish_type === 'cylindrical') {
      const alongX = p.dish_axis === 'x';
      const chord = (alongX ? dTop : wTop) * pct;
      const R = chord ** 2 / (8 * depth) + depth / 2;
      const L = (alongX ? wTop : dTop) * 3;
      const rimAngle = Math.acos(Math.max(-1, Math.min(1, (R - depth) / R)));
      const thetaM = Math.min(Math.PI / 2, rimAngle * 1.15 + 0.02);
      const dth = Math.min(segLen(R) / R, Math.PI / 90);
      const steps = Math.max(8, Math.ceil(2 * thetaM / dth));
      const Rk = R * areaScale(2 * thetaM / steps);
      const poly = [];
      for (let i = 0; i <= steps; i++) {
        const th = -thetaM + 2 * thetaM * i / steps;
        poly.push([Rk * Math.sin(th), -Rk * Math.cos(th)]);
      }
      poly.push([Rk * Math.sin(thetaM), R + 2], [-Rk * Math.sin(thetaM), R + 2]);
      const { CrossSection } = getManifold();
      const cs = track(new CrossSection([poly]));
      const prism = track(track(cs.extrude(2 * L)).translate([0, 0, -L]));
      // 局所: x = 断面の横、y = 上、z = 円柱の軸。右手系になる向きに置く
      let ax, ay, az;
      if (alongX) { ax = [0, 1, 0]; ay = [0, 0, 1]; az = [1, 0, 0]; } else { ax = [1, 0, 0]; ay = [0, 0, 1]; az = [0, -1, 0]; }
      const rot = tiltRotation(p);
      const o = rot([topCxMm(p), topCyMm(p), h + R - depth]);
      const cutter = transform(prism, frameMatrix(rot(ax, true), rot(ay, true), rot(az, true), o));
      return sub(cap, cutter);
    }
  } catch (e) {
    return cap;
  }
  return cap;
}

/**
 * 凸の盛り上がり (面のフレームの局所座標: u, v が面内、w が法線)。底は w = -CONVEX_SINK。
 */
function domeSolid(p, prof, wTop, dTop) {
  const { kind, chord, h, R, axisHalf } = prof;
  const zmin = -CONVEX_SINK;
  if (kind === 'spherical') {
    const [sx, sy] = ellipseScale(p, wTop, dTop);
    const half = chord / 2;
    const aRim = Math.asin(Math.min(1, half / R));
    const nAz = Math.min(256, Math.max(96, Math.ceil(2 * Math.PI * half * Math.max(sx, sy) / segLen(half * Math.min(sx, sy)) / 4) * 4));
    const ringFor = (rho, z) => {
      const ring = [];
      for (let k = 0; k < nAz; k++) {
        const a = 2 * Math.PI * k / nAz;
        ring.push([sx * rho * Math.cos(a), sy * rho * Math.sin(a), z]);
      }
      return ring;
    };
    const rings = [ringFor(half, zmin), ringFor(half, 0)];
    const nR = 24;
    for (let i = 1; i <= nR; i++) {
      const a = aRim * (1 - i / (nR + 0.5));        // 縁から頂点へ (頂点に小さな平らな蓋)
      rings.push(ringFor(R * Math.sin(a), R * Math.cos(a) - (R - h)));
    }
    return loft(rings);
  }
  // 円柱: 断面 (横 x, 高さ) を軸の向きに並べてロフト
  const half = chord / 2;
  const NX = 80;
  const xs = [], prof0 = [];
  for (let i = 0; i <= NX; i++) {
    const x = half * (2 * i / NX - 1);
    xs.push(x);
    prof0.push(Math.max(0.0, Math.sqrt(Math.max(0, R * R - x * x)) - (R - h)));
  }
  const t = CONVEX_TAPER * axisHalf * 2;
  const aVals = [];
  for (let i = 0; i <= TAPER_SECTIONS; i++) aVals.push(-axisHalf + t * i / TAPER_SECTIONS);
  for (let i = TAPER_SECTIONS; i >= 0; i--) aVals.push(axisHalf - t * i / TAPER_SECTIONS);
  const rings = aVals.map((a) => {
    const k = taper(a, axisHalf);
    const ring = [[-half, zmin, a], [half, zmin, a]];
    for (let i = NX; i >= 0; i--) ring.push([xs[i], prof0[i] * k - TAPER_DIP * (1 - k), a]);
    return ring;
  });
  return loft(rings);   // 局所 (x = 横, y = 高さ, z = 軸)
}

/**
 * 天面の上に盛り上がりを足す。face = 縁の R の前の天面、flat = R の内側の平らな天面の多角形の列 (face.frame の (u, v))。
 */
export function addConvex(cap, p, face, flat, wTop, dTop) {
  const prof = domeProfile(p, wTop, dTop);
  if (!prof) return cap;
  const frame = face.frame;
  try {
    let dome = domeSolid(p, prof, wTop, dTop);
    if (prof.kind === 'spherical') {
      dome = transform(dome, frame.matrix);
    } else if (p.dish_axis === 'x') {
      // 軸 = 面の左右 (u)、横 = 面の前後 (v)
      dome = transform(dome, frameMatrix(frame.ey, frame.n, frame.ex, frame.o));
    } else {
      // 軸 = 面の前後 (v)、横 = 面の左右 (u)。右手系にするため軸を -v に向ける (形は前後対称)
      dome = transform(dome, frameMatrix(frame.ex, frame.n, frame.ey.map(v => -v), frame.o));
    }
    // R の内側の平らな天面の外へは出さない (面の法線の向きに押し出した形と交わり)
    const { CrossSection } = getManifold();
    const cs = track(new CrossSection(flat, 'NonZero'));
    const prism = transform(track(track(cs.extrude(1.0 + prof.h + 0.5)).translate([0, 0, -1.0])), frame.matrix);
    return add(cap, inter(dome, prism));
  } catch (e) {
    return cap;
  }
}

export { CONVEX_SINK };
