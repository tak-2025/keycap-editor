/**
 * 天面の傾斜の平面の式 (archive/backend/geometry/tilt.py の tilt_pivot / _top_plane / top_plane_z / top_corner_heights)。
 * 形の生成 (傾斜のカット) は Phase 2 の geometry/tilt.js。式はここと同じものを使うこと (2 か所に書かない)。
 */
import { keyWidthMm, keyDepthMm, topWidthMm, topDepthMm, topCxMm, topCyMm } from '../domain/params.js';

/** 傾斜の回転軸 (辺ピボット) の [pivot_x, pivot_y]。w, d は底面の幅・奥行き */
export function tiltPivot(p, w, d) {
  return [p.tilt_y >= 0 ? -(w / 2) : (w / 2), p.tilt_x >= 0 ? (d / 2) : -(d / 2)];
}

/** 傾斜後の天面の高さ Z(X,Y) を返す関数 */
export function topPlaneZ(p) {
  const bw = keyWidthMm(p), bd = keyDepthMm(p);
  const h = p.cap_height;
  const tx = p.tilt_x * Math.PI / 180, ty = p.tilt_y * Math.PI / 180;
  const [pivotX, pivotY] = tiltPivot(p, bw, bd);
  const k = Math.tan(ty) / Math.cos(tx);
  return (x, y) => h - k * (x - pivotX) + Math.tan(tx) * (y - pivotY);
}

/** 傾斜後の天面 (上面寸法) の四隅の高さ mm */
export function topCornerHeights(p) {
  const tw = topWidthMm(p), td = topDepthMm(p);
  const cx = topCxMm(p), cy = topCyMm(p);
  const z = topPlaneZ(p);
  return {
    frontLeft: z(cx - tw / 2, cy - td / 2), frontRight: z(cx + tw / 2, cy - td / 2),
    backLeft: z(cx - tw / 2, cy + td / 2), backRight: z(cx + tw / 2, cy + td / 2),
  };
}
