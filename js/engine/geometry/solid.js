/**
 * manifold-3d の上の小さな道具: WASM のメモリの後始末 (arena)、断面を積んだロフト、座標系 (面のフレーム)、行列。
 *
 * manifold の Manifold / CrossSection は WASM のヒープにあり、delete() しないと解放されない。
 * 形の生成は runInArena(fn) の中で行い、途中で作ったものは track() で記録して、最後に残すもの以外を delete する。
 */
import { getManifold } from './wasm.js';

let arena = null;

/** 途中で作った manifold のオブジェクトを記録する (runInArena の外では何もしない)。引数をそのまま返す */
export function track(obj) {
  if (arena && obj && typeof obj.delete === 'function') arena.push(obj);
  return obj;
}

/**
 * fn() を実行し、その中で track() したものを最後に delete する。keep(result) が返す配列のものだけ残す。
 * 例外のときも後始末する。入れ子にできる (内側の arena は外側とは別)。
 */
export function runInArena(fn, keep = () => []) {
  const saved = arena;
  const mine = [];
  arena = mine;
  let result;
  try {
    result = fn();
  } catch (e) {
    arena = saved;
    for (const o of mine) safeDelete(o);
    throw e;
  }
  arena = saved;
  const kept = new Set(keep(result) || []);
  for (const o of mine) if (!kept.has(o)) safeDelete(o);
  return result;
}

function safeDelete(o) {
  try { o.delete(); } catch { /* 既に解放済み */ }
}

// --- ブーリアン (結果は track する) ---
export const add = (a, b) => track(a.add(b));
export const sub = (a, b) => track(a.subtract(b));
export const inter = (a, b) => track(a.intersect(b));
export function unionAll(list) {
  const { Manifold } = getManifold();
  const xs = list.filter(Boolean);
  if (xs.length === 0) return null;
  if (xs.length === 1) return xs[0];
  return track(Manifold.union(xs));
}

/** 立方体 [x0, x1] x [y0, y1] x [z0, z1] */
export function box(x0, x1, y0, y1, z0, z1) {
  const { Manifold } = getManifold();
  const c = track(Manifold.cube([x1 - x0, y1 - y0, z1 - z0], false));
  return track(c.translate([x0, y0, z0]));
}

/** 中心 (cx, cy)、幅 w、奥行き d、高さ z0..z1 の直方体 */
export function cbox(cx, cy, w, d, z0, z1) {
  return box(cx - w / 2, cx + w / 2, cy - d / 2, cy + d / 2, z0, z1);
}

/** 半径 r の円 (分割数は弦の高さ 0.005mm 以下になる数) */
export function circleSegments(r, tol = 0.005) {
  if (r <= tol) return 16;
  const n = Math.ceil(Math.PI / Math.acos(1 - tol / r));
  return Math.min(256, Math.max(24, Math.ceil(n / 4) * 4));
}

/** 中心 (cx, cy)、半径 r、高さ z0..z1 の円柱 (Z 軸向き) */
export function cylinderZ(cx, cy, r, z0, z1, segs = circleSegments(r)) {
  const { CrossSection } = getManifold();
  const cs = track(CrossSection.circle(r, segs));
  const m = track(cs.extrude(z1 - z0));
  return track(m.translate([cx, cy, z0]));
}

export function hull(points) {
  const { Manifold } = getManifold();
  return track(Manifold.hull(points));
}

/** 3x4 の変換 (列 = x 軸, y 軸, z 軸, 原点) を Mat4 (列優先) にする */
export function frameMatrix(ex, ey, ez, o) {
  return [ex[0], ex[1], ex[2], 0, ey[0], ey[1], ey[2], 0, ez[0], ez[1], ez[2], 0, o[0], o[1], o[2], 1];
}

export function transform(m, mat) {
  return track(m.transform(mat));
}

// --- ベクトル ---
export const vadd = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const vsub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const vmul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const vlen = (a) => Math.hypot(a[0], a[1], a[2]);
export const vnorm = (a) => vmul(a, 1 / vlen(a));

/**
 * 面のフレーム (旧 cq.Plane(origin, xDir, normal) と同じ): xDir は世界の X を面に投影したもの、yDir = normal x xDir。
 * 戻り値 {o, ex, ey, n, toWorld(u, v, w), matrix}
 */
export function planeFrame(origin, normal) {
  const n = vnorm(normal);
  let ex = [1 - n[0] * n[0], -n[1] * n[0], -n[2] * n[0]];
  if (vlen(ex) < 1e-3) ex = [-n[0] * n[1], 1 - n[1] * n[1], -n[2] * n[1]];
  ex = vnorm(ex);
  const ey = cross(n, ex);
  const o = [...origin];
  return {
    o, ex, ey, n,
    toWorld: (u, v, w = 0) => [o[0] + ex[0] * u + ey[0] * v + n[0] * w,
      o[1] + ex[1] * u + ey[1] * v + n[1] * w, o[2] + ex[2] * u + ey[2] * v + n[2] * w],
    toLocal: (p) => { const d = vsub(p, o); return [dot(d, ex), dot(d, ey), dot(d, n)]; },
    matrix: frameMatrix(ex, ey, n, o),
  };
}

/**
 * 断面の点の列 (リング) を下から順に積んだ立体。rings[k] は [x, y, z] の列 (どれも同じ点の数、上から見て反時計回り)。
 * 一番下と一番上は平らな蓋 (上から見て三角形に分ける)。
 */
export function loft(rings) {
  const { Manifold, Mesh, triangulate } = getManifold();
  const n = rings[0].length;
  const K = rings.length;
  for (const r of rings) if (r.length !== n) throw new Error(`loft: 断面の点の数がそろっていません (${r.length} != ${n})`);
  const verts = new Float32Array(n * K * 3);
  let q = 0;
  for (const r of rings) for (const p of r) { verts[q++] = p[0]; verts[q++] = p[1]; verts[q++] = p[2]; }
  const tris = [];
  for (let k = 0; k + 1 < K; k++) {
    const a = k * n, b = (k + 1) * n;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      tris.push(a + i, a + j, b + j, a + i, b + j, b + i);
    }
  }
  const capTris = (ring) => triangulate([ring.map(p => [p[0], p[1]])], 1e-9);
  for (const [i0, i1, i2] of capTris(rings[0])) tris.push(i0, i2, i1);                 // 下の蓋は下向き
  const top = (K - 1) * n;
  for (const [i0, i1, i2] of capTris(rings[K - 1])) tris.push(top + i0, top + i1, top + i2);
  const mesh = new Mesh({ numProp: 3, vertProperties: verts, triVerts: new Uint32Array(tris) });
  mesh.merge();
  const m = track(new Manifold(mesh));
  if (m.status() !== 'NoError') throw new Error(`loft: 立体にできません (${m.status()})`);
  return m;
}

/** 2D の点の列 (反時計回り) を高さ z にした 3D のリング */
export const ringAt = (pts, z, dx = 0, dy = 0) => pts.map(([x, y]) => [x + dx, y + dy, z]);

/**
 * (半径, 高さ) の点の列を Z 軸の周りに回した立体。profile は下から上へ並べ、半径 0 の点は蓋の中心とみなして除く。
 * segs 個の点の円 (角度 2πk/segs。shapes.ellipsePts と同じ並び) のリングを積む。
 */
export function revolveProfile(profile, segs = 64) {
  const pts = profile.filter(([r]) => r > 1e-9);
  const rings = pts.map(([r, z]) => {
    const ring = [];
    for (let k = 0; k < segs; k++) {
      const a = 2 * Math.PI * k / segs;
      ring.push([r * Math.cos(a), r * Math.sin(a), z]);
    }
    return ring;
  });
  return loft(rings);
}

/** 凸多角形 (反時計回り) を半平面 nx*x + ny*y >= c で切る (Sutherland-Hodgman) */
export function clipHalfPlane(poly, nx, ny, c) {
  const out = [];
  const m = poly.length;
  for (let i = 0; i < m; i++) {
    const p = poly[i], q = poly[(i + 1) % m];
    const fp = nx * p[0] + ny * p[1] - c, fq = nx * q[0] + ny * q[1] - c;
    if (fp >= 0) out.push(p);
    if ((fp >= 0) !== (fq >= 0)) {
      const t = fp / (fp - fq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

/** 本体の連結した塊の数 */
export function countSolids(m) {
  const parts = m.decompose();
  const n = parts.length;
  for (const p of parts) p.delete();
  return n;
}

/** これより小さい塊は、ブーリアンの面が重なった所に残る厚み 0 のかけら (0.02mm 角の立方体で 8e-6 mm3。字の点 (i の点) はずっと大きい) */
export const SLIVER_VOLUME = 1e-5;

/**
 * 体積がほぼ 0 の塊 (かけら) を取り除く。同じ面で押し出した柱どうしを引くと、manifold は厚み 0 の四面体などを残すことがある
 * (旧版の OpenCascade は残さない)。残すと外接の箱がずれ、本体なら「割れた」と判定される。かけらがなければ m をそのまま返す。
 */
export function dropSlivers(m) {
  if (!m) return m;
  const pieces = m.decompose();
  try {
    if (pieces.length <= 1 || pieces.every((q) => q.volume() > SLIVER_VOLUME)) return m;
    const keep = pieces.filter((q) => q.volume() > SLIVER_VOLUME);
    const { Manifold } = getManifold();
    return keep.length ? track(Manifold.compose(keep)) : null;
  } finally {
    for (const q of pieces) q.delete();
  }
}
