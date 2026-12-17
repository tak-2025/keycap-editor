// メッシュの幾何変換 (平行移動・回転・スケール・アフィン・ベッドへの接地)。旧 archive/backend/layout/transform.py。
// メッシュは manifold-3d の Mesh と同じ形 { vertProperties: Float32Array, numProp, triVerts: Uint32Array }。
// 変換は新しいメッシュを返す (入力は変えない)。計算は倍精度、結果は Float32Array に丸める (旧版は STL の float32 に丸めていた)。
// 座標以外の属性 (numProp > 3 のぶん) はそのままコピーする。

function mapVerts(mesh, fn) {
  const { vertProperties: vp, numProp: np, triVerts } = mesh;
  const out = new Float32Array(vp.length);
  out.set(vp);
  const n = Math.floor(vp.length / np);
  const p = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const o = i * np;
    fn(vp[o], vp[o + 1], vp[o + 2], p);
    out[o] = p[0]; out[o + 1] = p[1]; out[o + 2] = p[2];
  }
  return { vertProperties: out, numProp: np, triVerts: triVerts.slice() };
}

export function translateMesh(mesh, tx, ty, tz) {
  return mapVerts(mesh, (x, y, z, p) => { p[0] = x + tx; p[1] = y + ty; p[2] = z + tz; });
}

/** X 軸まわりに deg 度回す (rotate_x_tris) */
export function rotateXMesh(mesh, deg) {
  const a = deg * Math.PI / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  return mapVerts(mesh, (x, y, z, p) => { p[0] = x; p[1] = y * ca - z * sa; p[2] = y * sa + z * ca; });
}

export function scaleZMesh(mesh, s) {
  return mapVerts(mesh, (x, y, z, p) => { p[0] = x; p[1] = y; p[2] = z * s; });
}

/** [[minx, miny, minz], [maxx, maxy, maxz]]。三角形が無ければ Error (bbox_tris)。 */
export function bboxMesh(mesh) {
  const { vertProperties: vp, numProp: np, triVerts } = mesh;
  if (triVerts.length === 0) throw new Error('三角形がありません');
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  const used = new Uint8Array(Math.floor(vp.length / np));
  for (let i = 0; i < triVerts.length; i++) used[triVerts[i]] = 1;   // 三角形に使われる頂点だけ (bbox_tris と同じ)
  for (let i = 0; i < used.length; i++) {
    if (!used[i]) continue;
    for (let k = 0; k < 3; k++) {
      const v = vp[i * np + k];
      if (v < lo[k]) lo[k] = v;
      if (v > hi[k]) hi[k] = v;
    }
  }
  return [lo, hi];
}

/**
 * 3x4 行列 m = [[r00,r01,r02,tx],[r10,..,ty],[r20,..,tz]] (列ベクトル規約) を頂点に適用する (affine_tris)。
 * 行列式が負 (反転を含む) ときは、法線が外向きのままになるよう三角形の巻き順を入れ替える。
 */
export function affineMesh(mesh, m) {
  const out = mapVerts(mesh, (x, y, z, p) => {
    for (let r = 0; r < 3; r++) p[r] = m[r][0] * x + m[r][1] * y + m[r][2] * z + m[r][3];
  });
  const det =
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  if (det < 0) {
    const tv = out.triVerts;
    for (let i = 0; i + 2 < tv.length; i += 3) { const t = tv[i + 1]; tv[i + 1] = tv[i + 2]; tv[i + 2] = t; }
  }
  return out;
}

/** 最低点が z=0 (ベッド) になるよう Z 方向に平行移動する。戻り値 { mesh, dz } (dz = 足した量)。 */
export function groundToBed(mesh) {
  const zmin = bboxMesh(mesh)[0][2];
  return { mesh: translateMesh(mesh, 0, 0, -zmin), dz: -zmin };
}

// ---- 三角形リスト形式 (旧 transform.py と同じ形。tilt.js / plate.js などから使う) ----

export function translateTris(tris, tx, ty, tz) {
  const mv = (v) => [v[0] + tx, v[1] + ty, v[2] + tz];
  return tris.map(([n, v1, v2, v3]) => [n, mv(v1), mv(v2), mv(v3)]);
}

export function rotateXTris(tris, deg) {
  const a = deg * Math.PI / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  const rx = (v) => [v[0], v[1] * ca - v[2] * sa, v[1] * sa + v[2] * ca];
  return tris.map(([n, v1, v2, v3]) => [rx(n), rx(v1), rx(v2), rx(v3)]);
}

export function scaleZTris(tris, s) {
  const sz = (v) => [v[0], v[1], v[2] * s];
  return tris.map(([n, v1, v2, v3]) => [sz(n), sz(v1), sz(v2), sz(v3)]);
}

/** [[minx,miny,minz],[maxx,maxy,maxz]]。三角形が無ければ Error */
export function bboxTris(tris) {
  if (!tris.length) throw new Error('三角形がありません');
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const [, ...vs] of tris) {
    for (const v of vs) {
      for (let k = 0; k < 3; k++) {
        if (v[k] < lo[k]) lo[k] = v[k];
        if (v[k] > hi[k]) hi[k] = v[k];
      }
    }
  }
  return [lo, hi];
}

/** 3x4 の行列 m を頂点に適用する。法線は回転部分だけ適用する (回転・反転のみの変換を想定) */
export function affineTris(tris, m) {
  const pt = (v) => [0, 1, 2].map(r => m[r][0] * v[0] + m[r][1] * v[1] + m[r][2] * v[2] + m[r][3]);
  const nv = (v) => [0, 1, 2].map(r => m[r][0] * v[0] + m[r][1] * v[1] + m[r][2] * v[2]);
  return tris.map(([n, a, b, c]) => [nv(n), pt(a), pt(b), pt(c)]);
}
