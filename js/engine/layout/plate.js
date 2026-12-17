/**
 * プレート上へのキーの配置行列 (印刷の向き + 回転 + 平行移動)。archive/backend/layout/plate.py の移植。
 *
 * 行列は 3x4 ([[r00,r01,r02,tx], [r10,...], [r20,...]])。bbox = [[x0,y0,z0],[x1,y1,z1]]。
 * - orientation "top_up":   そのまま
 * - orientation "top_down": X 軸まわりに 180 度回して天面を下にする
 * その後 Z 軸まわりに rotation 度回し、外接直方体の最小の角が (x, y, 0) に来るよう平行移動する。
 */

export const ORIENTATIONS = Object.freeze(['top_up', 'top_down']);

// Python の round(v, 12) (銀行丸めではなく、この用途では十分な小数 12 桁の丸め)
const round12 = (v) => Math.round(v * 1e12) / 1e12;

export function placementMatrix(bbox, orientation, rotation, x, y) {
  if (!ORIENTATIONS.includes(orientation)) {
    throw new Error(`orientation は (${ORIENTATIONS.map(o => `'${o}'`).join(', ')}) のどちらか: ${orientation}`);
  }
  const [fy, fz] = orientation === 'top_up' ? [1.0, 1.0] : [-1.0, -1.0];
  const a = rotation * Math.PI / 180;
  const c = round12(Math.cos(a)), s = round12(Math.sin(a));
  // p -> flip -> rotZ。線形部分 R = Rz * F
  const r = [[c, -s * fy, 0.0], [s, c * fy, 0.0], [0.0, 0.0, fz]];
  const [[x0, y0, z0], [x1, y1, z1]] = bbox;
  const corners = [];
  for (const px of [x0, x1]) for (const py of [y0, y1]) for (const pz of [z0, z1]) {
    const pt = [px, py, pz];
    corners.push([0, 1, 2].map(i => r[i][0] * pt[0] + r[i][1] * pt[1] + r[i][2] * pt[2]));
  }
  const mn = [0, 1, 2].map(i => Math.min(...corners.map(q => q[i])));
  const t = [x, y, 0.0];
  return [0, 1, 2].map(i => [r[i][0], r[i][1], r[i][2], t[i] - mn[i]]);
}

export function heightOf(bbox) { return bbox[1][2] - bbox[0][2]; }
