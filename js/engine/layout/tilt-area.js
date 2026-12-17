/**
 * おすすめ傾斜角: 傾けたときにベッドに接する面積が大きい角度を求める (面積だけ。サポートなどは見ない)。
 * archive/backend/layout/tilt_area.py の移植 (numpy なし)。
 *
 * X 軸まわりに a 度回した形の最下面から CONTACT_TOL_MM 以内に、3 頂点とも入る三角形の面積の合計 = 接地面積。
 */

export const CONTACT_TOL_MM = 0.2;
export const COARSE_STEP = 5.0;     // 粗い探索の刻み (度)
export const FINE_STEP = 0.1;       // 細かい探索の刻み (度)
export const TOP_N = 5;
export const MIN_SEPARATION = 2.0;  // 上位に並べる角度どうしの最小の間隔 (度)
export const SIDE_NX_TOL = 0.02;    // 側面とみなす面の法線の X 成分の上限 (X 軸まわりの傾きでは、法線が YZ 平面にある面だけが真下を向ける)
export const SIDE_NZ_MAX = 0.5;     // 側面とみなす面の法線の |Z| の上限 (これより上向き・下向きの面は天面・底面)
export const SIDE_MIN_AREA_RATIO = 0.25;   // 側面の候補は、最大の側面の接地面積のこの割合以上だけ並べる
export const SIDE_TOP_N = 2;

// Python の round(x, n) (ちょうど真ん中の値は偶数側へ)
function pyRound(x, n) {
  const f = 10 ** n;
  const y = x * f;
  const fl = Math.floor(y);
  const r = (y - fl === 0.5) ? (fl % 2 === 0 ? fl : fl + 1) : Math.round(y);
  return r / f;
}

// np.arange(start, stop, step)
function arange(start, stop, step) {
  const n = Math.max(0, Math.ceil((stop - start) / step));
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = start + i * step;
  return out;
}

/** verts: 頂点の平坦な配列 [x,y,z, x,y,z, x,y,z, ...] (3 頂点で 1 三角形) と、三角形の面積 */
function triAreas(verts) {
  const n = Math.floor(verts.length / 9);
  const areas = new Float64Array(n);
  for (let t = 0; t < n; t++) {
    const o = t * 9;
    const ax = verts[o + 3] - verts[o], ay = verts[o + 4] - verts[o + 1], az = verts[o + 5] - verts[o + 2];
    const bx = verts[o + 6] - verts[o], by = verts[o + 7] - verts[o + 1], bz = verts[o + 8] - verts[o + 2];
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    areas[t] = 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
  }
  return areas;
}

function contactAreas(verts, areas, angles) {
  const n = areas.length;
  const out = new Array(angles.length);
  const zr = new Float64Array(n * 3);
  for (let i = 0; i < angles.length; i++) {
    const a = angles[i] * Math.PI / 180;
    const sa = Math.sin(a), ca = Math.cos(a);
    let low = Infinity;
    for (let v = 0; v < n * 3; v++) {
      const z = verts[v * 3 + 1] * sa + verts[v * 3 + 2] * ca;
      zr[v] = z;
      if (z < low) low = z;
    }
    let sum = 0;
    for (let t = 0; t < n; t++) {
      const m = Math.max(zr[t * 3], zr[t * 3 + 1], zr[t * 3 + 2]);
      if (m <= low + CONTACT_TOL_MM) sum += areas[t];
    }
    out[i] = sum;
  }
  return out;
}

/**
 * 側面を下にする角度 (X 軸まわりに 0〜180 度で回せる範囲)。テーパー (底面と天面の大きさが違う斜めの壁) の壁を
 * ベッドにぴったり付ける角度を、壁の法線から厳密に求める (粗い探索の刻みでは 96.3° のような値を取りこぼす)。
 * 回したあとの z = y*sin(a) + z*cos(a) なので、外向きの法線 (nx, ny, nz) が真下 (z = -1) を向く角度は
 * a = atan2(-ny, -nz)。0〜180 度に入るのは ny < 0 の面 (前側の壁) だけで、後ろ側の壁は 180 度を超えるので出せない。
 * 返り値: [{angle, area_mm2, side: 'front'}] (接地面積の大きい順)
 */
export function sideTilts(verts, topN = SIDE_TOP_N) {
  const areas = triAreas(verts);
  const angles = [];
  for (let t = 0; t < areas.length; t++) {
    const o = t * 9;
    const ax = verts[o + 3] - verts[o], ay = verts[o + 4] - verts[o + 1], az = verts[o + 5] - verts[o + 2];
    const bx = verts[o + 6] - verts[o], by = verts[o + 7] - verts[o + 1], bz = verts[o + 8] - verts[o + 2];
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    const len = Math.hypot(cx, cy, cz);
    if (len < 1e-12) continue;
    const nx = cx / len, ny = cy / len, nz = cz / len;
    if (Math.abs(nx) > SIDE_NX_TOL || Math.abs(nz) > SIDE_NZ_MAX || ny >= 0) continue;
    const a = pyRound(Math.atan2(-ny, -nz) * 180 / Math.PI, 1);
    if (a > 0 && a <= 180 && !angles.includes(a)) angles.push(a);
  }
  if (!angles.length) return [];
  const vals = contactAreas(verts, areas, angles);
  const found = angles.map((angle, i) => ({ angle, area_mm2: pyRound(vals[i], 2), side: 'front' }))
    .filter(c => c.area_mm2 > 0).sort((a, b) => (b.area_mm2 - a.area_mm2) || (a.angle - b.angle));
  if (!found.length) return [];
  const out = [];
  for (const c of found) {
    if (c.area_mm2 < found[0].area_mm2 * SIDE_MIN_AREA_RATIO) break;
    if (out.every(o => Math.abs(o.angle - c.angle) >= 0.5)) out.push(c);
    if (out.length >= topN) break;
  }
  return out;
}

/**
 * verts = 頂点の平坦な配列 (Float32Array / 配列。3 頂点 x 3 成分で 1 三角形)。
 * {best: {angle, area_mm2}, candidates: [{angle, area_mm2}, ...] (面積の大きい順), tolerance_mm}
 */
export function recommendTilt(verts, minDeg = 0.0, maxDeg = 90.0, topN = TOP_N) {
  const areas = triAreas(verts);
  const coarse = arange(minDeg, maxDeg + 1e-9, COARSE_STEP);
  const cvals = contactAreas(verts, areas, coarse);
  // 面積の大きい順 (同じなら小さい角度が先。np.argsort(kind='stable') と同じ)
  const order = cvals.map((v, i) => i).sort((a, b) => (cvals[b] - cvals[a]) || (a - b));
  const peaks = order.slice(0, Math.max(topN, 3) * 2).map(i => coarse[i]);
  const found = new Map();
  for (const c of peaks) {
    const lo = Math.max(minDeg, c - COARSE_STEP), hi = Math.min(maxDeg, c + COARSE_STEP);
    const fine = arange(lo, hi + 1e-9, FINE_STEP).map(v => pyRound(v, 3));
    const fvals = contactAreas(verts, areas, fine);
    const fmax = Math.max(...fvals);
    const top = [];
    fvals.forEach((v, i) => { if (v >= fmax - 1e-6) top.push(i); });   // 最大の面積が続く範囲 (台地) の真ん中を取る
    const first = fine[top[0]], last = fine[top[top.length - 1]];
    let ang = (first + last) / 2;
    if (first <= minDeg) ang = minDeg;   // 範囲の端まで台地が続くなら、端そのもの
    else if (last >= maxDeg) ang = maxDeg;
    found.set(pyRound(ang, 1), fmax);
  }
  const ranked = [...found.entries()].sort((a, b) => (b[1] - a[1]) || (a[0] - b[0]));
  const chosen = [];
  for (const [ang, ar] of ranked) {
    if (ar <= 0 && chosen.length) break;   // 接地しない角度は並べない (最大が 0 のときだけ 1 件返す)
    if (chosen.every(([a]) => Math.abs(ang - a) >= MIN_SEPARATION)) chosen.push([ang, ar]);
    if (chosen.length >= topN) break;
  }
  const cands = chosen.map(([angle, ar]) => ({ angle, area_mm2: pyRound(ar, 2) }));
  // side_candidates: 側面を下にする角度 (candidates の探索範囲 0〜90 度とは別枠。旧版との照合は candidates だけ)
  return { best: cands[0], candidates: cands, side_candidates: sideTilts(verts), tolerance_mm: CONTACT_TOL_MM };
}
