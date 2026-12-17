/**
 * 3D プレビューの影 (DirectionalLight の shadow) の範囲を、形に合わせて決める (純粋関数。Three.js に依存しない)。
 *
 * 以前は影のカメラが Three.js の既定 (光の向きに垂直な ±5 の正方形、512px) のままで、17.5mm 角のキャップがはみ出していた。
 * 範囲の境目が形の上を斜めに横切り、内側だけが影の縞 (shadow acne) で暗くなるので、境目が形の段や欠けのように見えた
 * (マルカンの溝の右端など)。形全体が入る範囲にして、縞は bias / normalBias で消す。
 */

/** 光の向き (注視点から光へ)。前の固定の位置 (20, -30, 40) と同じ向き */
export const LIGHT_DIR = (() => {
  const v = [20, -30, 40];
  const L = Math.hypot(...v);
  return v.map(x => x / L);
})();

/**
 * box = {min: {x,y,z}, max: {x,y,z}} (形の外接箱 mm)。
 * 戻り値: {position: [x,y,z], target: [x,y,z], half, near, far}
 *   影のカメラ (正射影) の left = bottom = -half、right = top = half。
 *   光は箱の中心から LIGHT_DIR の向きに、外接球の半径の 3 倍の所に置く。near / far は外接球がちょうど入る範囲
 */
export function shadowFrame(box, dir = LIGHT_DIR) {
  const c = ['x', 'y', 'z'].map(k => (box.min[k] + box.max[k]) / 2);
  const r = Math.max(1, Math.hypot(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z) / 2) * 1.1;
  const dist = r * 3;
  return {
    position: c.map((v, i) => v + dir[i] * dist),
    target: c,
    half: r,
    near: Math.max(0.1, dist - r),
    far: dist + r,
  };
}
