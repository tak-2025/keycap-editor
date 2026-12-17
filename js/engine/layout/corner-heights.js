/**
 * 天面四隅の高さ (チルト適用後の目安値)。archive/backend/layout/corner_heights.py の移植。
 * 式は top-plane.js にある。
 */
import { convexExtraMm } from '../domain/params.js';
import { topCornerHeights } from './top-plane.js';
import { effectiveDishDepth, DishDepthError } from './cavity.js';

/**
 * 上面寸法の四隅 (frontLeft / frontRight / backLeft / backRight) の高さ mm。
 *   dishRequested : 設定した深さ (ディッシュなし・凸なら 0)
 *   dishEffective : 実際に使う深さ。計算できないとき (DishDepthError) は null
 *   convexHeight  : 凸の盛り上がり
 * p は normalizeParams の結果。
 */
export function calcCornerHeights(p) {
  const out = { ...topCornerHeights(p) };
  out.dishRequested = (p.dish_type === 'none' || p.dish_shape === 'convex') ? 0.0 : p.dish_depth;
  out.convexHeight = convexExtraMm(p);
  try {
    out.dishEffective = effectiveDishDepth(p);
  } catch (e) {
    if (!(e instanceof DishDepthError)) throw e;
    out.dishEffective = null;
  }
  return out;
}
