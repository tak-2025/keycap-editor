/**
 * 天面の多角形と、天面の縁の R (tilt_smooth)。旧 build.py の「上面エッジのフィレット」の置き換え。
 *
 * 旧版は OpenCascade の fillet で天面の縁を丸めていたが、2 軸の傾斜などで fillet がプロセスごと落ちることがあり、
 * 「最も高い 1 辺だけ」に逃げる安全策 (safe_fillet) が要った。ここでは R の面を直接作る:
 *
 *   1. 天面の多角形 Q (外側の面 lateral の直線と傾いた天面の平面の交点) を、天面のフレーム (u, v) で表す。
 *   2. 天面の縁 (Q の各辺) ごとに、その辺の側面と天面がなす角 φ から、R の円弧の断面を求める
 *      (転がる球の断面。側面に接する所まで)。深さ s (天面の法線の向き) での「辺を内側に寄せる量」u_e(s) は
 *        s ≤ s_T = r (1 − sin φ):  u = r (1 − sin φ) / cos φ − √(r² − (r − s)²)
 *        s > s_T:                   u = −s tan φ  (側面そのもの)
 *   3. 深さを層に分け、層ごとに「各辺を u_e(s) だけ内側に寄せた半平面の共通部分」(凸多角形) を求め、
 *      全部の層の点の凸包 (manifold.hull) を作る。角どうしの R は辺の R の交わり (OpenCascade の fillet と同じ形) になる。
 *   4. 本体と (凸包 ∪ 深さ D より下の全部) の共通部分を取る。空洞・二段の肩はそのまま残る。
 *
 * 星形 (凸でない) は、凹の頂点から中心へ線を引いて凸な扇形に分け、扇形ごとに 3. を行って足し合わせる。
 * 凸包と半平面だけで作るので、角の R (side_smooth) と組み合わせても、半径が角の R より大きくても破綻しない。
 */
import { track, add, inter, hull, box, transform, planeFrame, clipHalfPlane, vsub, vadd, vmul, dot, cross, vnorm, vlen } from './solid.js';
import { cornerInfo, signedArea } from './shapes.js';
import { g, g2 } from './pyfmt.js';

const LAYERS = 12;
const BIG = 500;

function linePlane(a, b, o, n) {
  const d = vsub(b, a);
  const den = dot(n, d);
  if (Math.abs(den) < 1e-12) return null;
  const t = dot(n, vsub(o, a)) / den;
  return vadd(a, vmul(d, t));
}

function centroid2(poly) {
  let A = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length];
    const c = x0 * y1 - x1 * y0;
    A += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
  }
  return [cx / (3 * A), cy / (3 * A)];
}

/**
 * 天面 (縁の R を付ける前) の多角形。plane = {origin, normal}。
 * 戻り値 {frame (原点 = 天面の重心), poly (frame の (u, v)), center, normal}。center は旧 face.Center() (面の重心) と同じ。
 */
export function topFace(lateral, plane) {
  const n = vnorm(plane.normal);
  const f0 = planeFrame(plane.origin, n);
  const pts = lateral.lo.map((a, i) => linePlane(a, lateral.hi[i], plane.origin, n));
  const poly0 = pts.map(q => { const l = f0.toLocal(q); return [l[0], l[1]]; });
  const [cu, cv] = centroid2(poly0);
  const center = f0.toWorld(cu, cv, 0);
  const frame = planeFrame(center, n);
  const poly = pts.map(q => { const l = frame.toLocal(q); return [l[0], l[1]]; });
  return { frame, poly, center, normal: n };
}

/**
 * 天面の縁に R を付ける。戻り値 {solid, flat} (flat = R の内側の平らな天面の多角形の列 (frame の (u, v)))。
 * 付けられない形 (R が二段の肩に届く) は、半分ずつ小さくして付け直し、知らせる。
 * floor = {z, hw, hd} (二段の台座の上面の高さと半分の幅・奥行き。R の範囲が肩に届かないかの検査)。
 */
export function filletTopEdges(body, lateral, face, r0, ctx, floor = null) {
  let r = r0;
  while (r >= 0.05) {
    const res = tryFillet(body, lateral, face, r, floor);
    if (res) {
      if (r < r0 - 1e-9) ctx.note(`上面エッジの R は ${g(r0)}mm では付けられなかったので、${g2(r)}mm にして作りました`);
      return res;
    }
    r /= 2;
  }
  ctx.note('上面エッジの R を付けられなかったので、R なしで作りました（半径を小さくしてください）');
  return null;
}

function tryFillet(body, lateral, face, r, floor) {
  const { frame, poly } = face;
  const n = face.normal;
  const N = poly.length;
  const edges = [];
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    const [x0, y0] = poly[i], [x1, y1] = poly[j];
    const L = Math.hypot(x1 - x0, y1 - y0);
    if (L < 1e-9) { edges.push(null); continue; }
    const nu = [-(y1 - y0) / L, (x1 - x0) / L];            // 内向きの法線 (反時計回り)
    // 側面の外向きの法線: 縁の向き x (下から上へ)
    const tdir = vsub(vadd(lateral.lo[j], lateral.hi[j]), vadd(lateral.lo[i], lateral.hi[i]));
    const up = vsub(vadd(lateral.hi[i], lateral.hi[j]), vadd(lateral.lo[i], lateral.lo[j]));
    let m = cross(tdir, up);
    if (vlen(m) < 1e-12) { edges.push(null); continue; }
    m = vnorm(m);
    const sinPhi = Math.max(-0.95, Math.min(0.95, dot(n, m)));
    const cosPhi = Math.sqrt(1 - sinPhi * sinPhi);
    const sT = r * (1 - sinPhi);
    const xc = r * (1 - sinPhi) / cosPhi;
    const tanPhi = sinPhi / cosPhi;
    const u = (s) => (s <= sT ? xc - Math.sqrt(Math.max(0, r * r - (r - s) * (r - s))) : -s * tanPhi);
    edges.push({ nu, c: nu[0] * x0 + nu[1] * y0, sT, u });
  }
  const valid = edges.filter(Boolean);
  if (valid.length < 3) return null;
  const sMax = Math.max(...valid.map(e => e.sT));
  const depthD = sMax + 0.05;
  const depths = [];
  for (let j = 0; j <= LAYERS; j++) depths.push(sMax * (1 - Math.cos(Math.PI / 2 * j / LAYERS)));
  depths.push(depthD);

  // 二段: R の範囲 (深さ D まで) が台座の上面 (肩) に届かないこと
  if (floor) {
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const x = sx * floor.hw, y = sy * floor.hd;
      // 天面から深さ D の平面の、(x, y) での高さ
      const o = vsub(frame.o, vmul(n, depthD));
      const zPlane = o[2] - (n[0] * (x - o[0]) + n[1] * (y - o[1])) / n[2];
      if (zPlane < floor.z + 0.05) return null;
    }
  }

  // 凸か。凸でなければ凹の頂点で扇形に分ける
  const info = cornerInfo(poly);
  const reflex = [];
  info.forEach((c, i) => { if (!c.convex && Math.abs(Math.PI - c.angle) > 1e-6) reflex.push(i); });
  // 中心の線 (lateral の底と上の重心を結ぶ)
  const avg = (ring) => vmul(ring.reduce((a, b) => vadd(a, b), [0, 0, 0]), 1 / ring.length);
  const axisLo = avg(lateral.lo), axisHi = avg(lateral.hi);
  const at = (a, b, s) => {
    const o = vsub(frame.o, vmul(n, s));
    const q = linePlane(a, b, o, n) || a;
    const l = frame.toLocal(q);
    return [l[0], l[1]];
  };

  const pieces = [];
  if (reflex.length === 0) {
    pieces.push({ edgeIdx: [...Array(N).keys()], a: null, b: null });
  } else {
    for (let k = 0; k < reflex.length; k++) {
      const a = reflex[k], b = reflex[(k + 1) % reflex.length];
      const idx = [];
      for (let i = a; i !== b; i = (i + 1) % N) idx.push(i);
      pieces.push({ edgeIdx: idx, a, b });
    }
  }

  const hulls = [];
  const flat = [];
  for (const pc of pieces) {
    const pts3 = [];
    for (let li = 0; li < depths.length; li++) {
      const s = depths[li];
      let polyL = [[-BIG, -BIG], [BIG, -BIG], [BIG, BIG], [-BIG, BIG]];
      for (const i of pc.edgeIdx) {
        const e = edges[i];
        if (!e) continue;
        polyL = clipHalfPlane(polyL, e.nu[0], e.nu[1], e.c + e.u(s));
        if (polyL.length < 3) break;
      }
      if (pc.a !== null && polyL.length >= 3) {
        const C = at(axisLo, axisHi, s);
        const Va = at(lateral.lo[pc.a], lateral.hi[pc.a], s), Vb = at(lateral.lo[pc.b], lateral.hi[pc.b], s);
        // 辺 b → C と C → a (反時計回り) の左側が内側
        for (const [P, Q] of [[Vb, C], [C, Va]]) {
          const dx = Q[0] - P[0], dy = Q[1] - P[1];
          const L = Math.hypot(dx, dy);
          if (L < 1e-9) continue;
          const nu = [-dy / L, dx / L];
          // 隣の扇形と 0.01mm 重ねる (面で接するだけだと、足し算で 1 つにつながらない)
          polyL = clipHalfPlane(polyL, nu[0], nu[1], nu[0] * P[0] + nu[1] * P[1] - 0.01);
        }
      }
      if (polyL.length < 3 || Math.abs(signedArea(polyL)) < 1e-9) {
        if (li === 0) return null;   // 天面が R でつぶれる (R が大きすぎる)
        continue;
      }
      if (li === 0) flat.push(polyL);
      for (const [u, v] of polyL) pts3.push(frame.toWorld(u, v, -s));
    }
    hulls.push(hull(pts3));
  }
  let keep = hulls[0];
  for (let i = 1; i < hulls.length; i++) keep = add(keep, hulls[i]);
  // 深さ sMax より少し下 (フレームの w < -(sMax + 0.02)) の全部。凸包 (深さ D = sMax + 0.05 まで) と少し重ねる
  // (面で接するだけだと、足し算で 1 つにつながらず、本体が R の境目で割れる)
  const below = transform(box(-BIG, BIG, -BIG, BIG, -4 * BIG, -(sMax + 0.02)), frame.matrix);
  keep = add(keep, below);
  return { solid: inter(body, keep), flat };
}

export { track };
