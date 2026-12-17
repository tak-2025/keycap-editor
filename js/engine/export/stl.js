// メッシュ -> Binary STL / Three.js 用の配列。旧 archive/backend/export/stl_mesh.py (write_stl) と同じ出力。
//
// メッシュは manifold-3d の Mesh と同じ形:
//   { vertProperties: Float32Array, numProp: number, triVerts: Uint32Array }
//   頂点 i の座標は vertProperties[i*numProp .. +2]。numProp が 3 より大きいぶんは座標以外の属性なので無視する。
//
// 旧版との対応:
//   ヘッダー 80 バイトは 0 埋め (write_stl と同じ)、三角形数は u32 LE、1 三角形 50 バイト
//   (法線 12 + 頂点 36 + 属性 2 (0))。単位は旧版と同じくモデルの座標のまま (mm)。
//   法線は旧版では OCC が出した面の法線をそのまま書いていた。ここでは三角形の巻き順
//   ((v2-v1) x (v3-v1)) から求めて正規化する (面積 0 の三角形は 0,0,0)。

export const STL_HEADER_BYTES = 80;
export const STL_TRIANGLE_BYTES = 50;

export function triangleCount(mesh) {
  return Math.floor(mesh.triVerts.length / 3);
}

// 三角形 t の 3 頂点の座標を out (長さ 9) に入れる
function readTri(mesh, t, out) {
  const { vertProperties: vp, numProp: np, triVerts: tv } = mesh;
  for (let k = 0; k < 3; k++) {
    const o = tv[t * 3 + k] * np;
    out[k * 3] = vp[o];
    out[k * 3 + 1] = vp[o + 1];
    out[k * 3 + 2] = vp[o + 2];
  }
  return out;
}

// 単位法線を out[0..2] に書く。計算は倍精度、面積 0 は 0。
function faceNormal(p, out) {
  const ux = p[3] - p[0], uy = p[4] - p[1], uz = p[5] - p[2];
  const vx = p[6] - p[0], vy = p[7] - p[1], vz = p[8] - p[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (len > 0) {
    out[0] = nx / len; out[1] = ny / len; out[2] = nz / len;
  } else {
    out[0] = 0; out[1] = 0; out[2] = 0;
  }
}

/** メッシュ -> Binary STL (Uint8Array) */
export function meshToBinaryStl(mesh) {
  const n = triangleCount(mesh);
  const buf = new ArrayBuffer(STL_HEADER_BYTES + 4 + n * STL_TRIANGLE_BYTES);
  const dv = new DataView(buf);
  dv.setUint32(STL_HEADER_BYTES, n, true);
  const p = new Float64Array(9);
  const nm = new Float64Array(3);
  let off = STL_HEADER_BYTES + 4;
  for (let t = 0; t < n; t++) {
    readTri(mesh, t, p);
    faceNormal(p, nm);
    for (let i = 0; i < 3; i++) { dv.setFloat32(off, nm[i], true); off += 4; }
    for (let i = 0; i < 9; i++) { dv.setFloat32(off, p[i], true); off += 4; }
    off += 2; // 属性 (0)
  }
  return new Uint8Array(buf);
}

/**
 * Three.js の BufferGeometry 用 (Three.js には依存しない)。頂点を共有しない (三角形ごとに 3 頂点)、面の法線。
 * geometry.setAttribute('position', new BufferAttribute(positions, 3)) のように使う。
 */
export function meshToThreeArrays(mesh) {
  const n = triangleCount(mesh);
  const positions = new Float32Array(n * 9);
  const normals = new Float32Array(n * 9);
  const p = new Float64Array(9);
  const nm = new Float64Array(3);
  for (let t = 0; t < n; t++) {
    readTri(mesh, t, p);
    faceNormal(p, nm);
    for (let i = 0; i < 9; i++) positions[t * 9 + i] = p[i];
    for (let k = 0; k < 3; k++) {
      normals[t * 9 + k * 3] = nm[0];
      normals[t * 9 + k * 3 + 1] = nm[1];
      normals[t * 9 + k * 3 + 2] = nm[2];
    }
  }
  return { positions, normals };
}

/** Binary STL -> メッシュ (頂点は共有しない。三角形ごとに 3 頂点)。旧 parse_stl / stl_vertices 相当。 */
export function parseBinaryStl(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = dv.getUint32(STL_HEADER_BYTES, true);
  if (bytes.byteLength < STL_HEADER_BYTES + 4 + n * STL_TRIANGLE_BYTES) {
    throw new Error('STL のサイズが三角形数と合いません');
  }
  const vertProperties = new Float32Array(n * 9);
  const triVerts = new Uint32Array(n * 3);
  for (let t = 0; t < n; t++) {
    const base = STL_HEADER_BYTES + 4 + t * STL_TRIANGLE_BYTES + 12;
    for (let i = 0; i < 9; i++) vertProperties[t * 9 + i] = dv.getFloat32(base + i * 4, true);
    for (let k = 0; k < 3; k++) triVerts[t * 3 + k] = t * 3 + k;
  }
  return { vertProperties, numProp: 3, triVerts };
}

/** 複数のメッシュを 1 つにまとめる (旧 merge_parts_stl。部品 1 つならそのまま返す)。座標の 3 成分だけを持つ。 */
export function mergeMeshes(meshes) {
  if (meshes.length === 1) return meshes[0];
  let nv = 0, nt = 0;
  for (const m of meshes) { nv += m.vertProperties.length / m.numProp; nt += m.triVerts.length; }
  const vertProperties = new Float32Array(nv * 3);
  const triVerts = new Uint32Array(nt);
  let vo = 0, to = 0;
  for (const m of meshes) {
    const cnt = m.vertProperties.length / m.numProp;
    for (let i = 0; i < cnt; i++) {
      vertProperties[(vo + i) * 3] = m.vertProperties[i * m.numProp];
      vertProperties[(vo + i) * 3 + 1] = m.vertProperties[i * m.numProp + 1];
      vertProperties[(vo + i) * 3 + 2] = m.vertProperties[i * m.numProp + 2];
    }
    for (let i = 0; i < m.triVerts.length; i++) triVerts[to + i] = m.triVerts[i] + vo;
    vo += cnt; to += m.triVerts.length;
  }
  return { vertProperties, numProp: 3, triVerts };
}
