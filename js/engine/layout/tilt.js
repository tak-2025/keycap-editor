/**
 * キーを 1 個ずつ傾ける処理 (archive/backend/layout/tilt.py の移植)。
 * 自分の外形の中心を通る X 軸まわりに tiltDeg 度回し、最低点を z=0、外形の左下を (0, 0) に寄せる。
 */

export const TILT_EPS = 0.001;   // これ以下の傾斜角は 0 と同じ扱い

/** 傾けたあとの外形 [幅, 奥行き, 高さ] の見積り (外接直方体を回した外接直方体) */
export function tiltExtent(width, depth, height, tiltDeg) {
  const a = tiltDeg * Math.PI / 180;
  const ca = Math.abs(Math.cos(a)), sa = Math.abs(Math.sin(a));
  return [width, depth * ca + height * sa, depth * sa + height * ca];
}

/**
 * 3x4 の行列と傾けたあとの外形 [幅, 奥行き, 高さ] を返す: [m, extent]。
 * bbox = 傾ける前の [[x0,y0,z0],[x1,y1,z1]]、vertices = 実際の頂点 ([x,y,z] の並び)。
 */
export function tiltFloorMatrix(bbox, vertices, tiltDeg) {
  const [[x0, y0, z0], [x1, y1, z1]] = bbox;
  const cy = (y0 + y1) / 2, cz = (z0 + z1) / 2;
  const a = tiltDeg * Math.PI / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  let miny = Infinity, maxy = -Infinity, minz = Infinity, maxz = -Infinity;
  for (const [, y, z] of vertices) {
    const dy = y - cy, dz = z - cz;
    const yy = dy * ca - dz * sa, zz = dy * sa + dz * ca;
    if (yy < miny) miny = yy;
    if (yy > maxy) maxy = yy;
    if (zz < minz) minz = zz;
    if (zz > maxz) maxz = zz;
  }
  const m = [
    [1.0, 0.0, 0.0, -x0],
    [0.0, ca, -sa, -(ca * cy - sa * cz) - miny],
    [0.0, sa, ca, -(sa * cy + ca * cz) - minz],
  ];
  return [m, [x1 - x0, maxy - miny, maxz - minz]];
}

/** 3x4 の行列 a ∘ b (先に b、次に a) */
export function compose(a, b) {
  return [0, 1, 2].map(r => [0, 1, 2, 3].map(c => {
    if (c < 3) return a[r][0] * b[0][c] + a[r][1] * b[1][c] + a[r][2] * b[2][c];
    return a[r][0] * b[0][3] + a[r][1] * b[1][3] + a[r][2] * b[2][3] + a[r][3];
  }));
}

/** 三角形 [n, v1, v2, v3] の並びから頂点の並び */
export function trisVertices(tris) {
  const out = [];
  for (const [, ...vs] of tris) out.push(...vs);
  return out;
}
