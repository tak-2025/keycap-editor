/**
 * 2D の図のキー 1 つに「何を描くか」を決める (純粋関数。DOM にも canvas にも触らない)。
 * 長さは mm (キーの中心が原点)。canvas.js が、キーの四角 (px) / キーの大きさ (mm) の倍率をかけて描く。
 */

import { insetsOf, topFromSides } from '../params-panel/top-inset.js';
import { imageAspect } from '../params-panel/image-logic.js';

const LEGEND_MARGIN_MM = 1.0;   // 刻印を揃えるとき、天面の縁から空ける mm
const EPS = 0.05;               // これ未満の差は同じ大きさとみなす mm

/** 刻印の揃え → 横 (-1 左 / 0 / 1 右) と縦 (-1 上 = 奥 / 0 / 1 下 = 手前) */
const ALIGN = {
  'top-left': [-1, -1], top: [0, -1], 'top-right': [1, -1],
  left: [-1, 0], center: [0, 0], right: [1, 0],
  'bottom-left': [-1, 1], bottom: [0, 1], 'bottom-right': [1, 1],
};

/** 上段の形 → keyPath (outline.js) に渡すパラメータ */
export function upperShapeParams(p) {
  return {
    outline_shape: p.upper_shape ?? 'rect',
    outline_sides: p.upper_sides ?? 6,
    outline_star_ratio: p.star_inner_ratio ?? 0.5,
    round_style: 'ellipse',
  };
}

/** キー全体 (二段なら台座) の外形のパラメータ */
export function baseShapeParams(p) {
  return {
    outline_shape: p.outline_shape ?? 'rect',
    outline_sides: p.outline_sides ?? 6,
    outline_star_ratio: p.outline_star_ratio ?? 0.5,
    round_style: p.round_style ?? 'stadium',
  };
}

/**
 * 刻印の置き場所。region = {w, d} (天面の大きさ mm)。
 * @returns {{x:number, y:number, textAlign:string, baseline:string}} x, y は中心からの mm (y は下向き)
 */
export function legendAnchor(region, align, dxMm = 0, dyMm = 0) {
  const ox = region.cx ?? 0, oy = region.cy ?? 0;   // 天面の中心のずれ (辺ごとの指定。+X = 右、+Y = 奥)
  const [ax, ay] = ALIGN[align] ?? ALIGN.center;
  const mx = Math.max(0, region.w / 2 - LEGEND_MARGIN_MM);
  const my = Math.max(0, region.d / 2 - LEGEND_MARGIN_MM);
  return {
    x: ox + ax * mx + dxMm,
    y: -oy + ay * my - dyMm,   // dy は + = 奥 = 画面の上
    textAlign: ax < 0 ? 'left' : ax > 0 ? 'right' : 'center',
    baseline: ay < 0 ? 'top' : ay > 0 ? 'bottom' : 'middle',
  };
}

/**
 * 画像の刻印の置き場所 (中心からの mm。y は下向き)。大きさは legend_image.size_mm (文字がないときは legend_size_mm も見る)、
 * なければ天面の内側 (余白 LEGEND_MARGIN_MM) に収まる最大。
 * aspect = 画像の幅 / 高さ。図の目安なので、四角以外の外形の縮め (1/√2) はしない。
 * @returns {{x0:number, y0:number, w:number, h:number}} 左上の位置と大きさ
 */
export function imageBox(region, p, aspect) {
  const a = aspect > 0 ? aspect : 1;
  const fitW = Math.max(region.w - 2 * LEGEND_MARGIN_MM, 0.5), fitD = Math.max(region.d - 2 * LEGEND_MARGIN_MM, 0.5);
  const img = p.legend_image;
  const hasText = Boolean((p.legend && String(p.legend).trim()) || (p.legend_svg && String(p.legend_svg).trim()));
  const sizeMm = img?.size_mm ?? (!hasText ? p.legend_size_mm : null);
  const h = sizeMm ?? Math.min(fitD, fitW / a);
  const w = h * a;
  const align = hasText ? 'center' : (p.legend_align ?? 'center');
  const dx = img?.dx_mm ?? (hasText ? 0 : (p.legend_dx_mm ?? 0));
  const dy = img?.dy_mm ?? (hasText ? 0 : (p.legend_dy_mm ?? 0));
  const an = legendAnchor(region, align, dx, dy);
  const x0 = an.textAlign === 'left' ? an.x : an.textAlign === 'right' ? an.x - w : an.x - w / 2;
  const y0 = an.baseline === 'top' ? an.y : an.baseline === 'bottom' ? an.y - h : an.y - h / 2;
  return { x0, y0, w, h };
}

/**
 * @param key      {w, h, label}
 * @param p        キーのパラメータ (刻印の付け方を反映済みのもの)
 * @param pitchMm  1U の mm
 * @returns {{
 *   keyW:number, keyD:number,
 *   base:object,
 *   top:null|{w:number,d:number},
 *   upper:null|{w:number,d:number,shape:object},
 *   ring:null|{od:number,id:number},
 *   region:{w:number,d:number},
 *   legend:null|{text:string,sizeMm:(number|null),anchor:object},
 *   image:null|{x0,y0,w,h} (画像の刻印の置き場所 mm),
 *   homing:null|{type:string,x:number,y:number,len:number,wid:number},
 *   bodyColor:(string|null), legendColor:(string|null),
 * }}
 */
export function keyPlan(key, p, pitchMm) {
  const clr = p.bottom_clearance_mm ?? 1.55;
  const keyW = p.bottom_w_mm ?? ((key.w ?? 1) * pitchMm - clr);
  const keyD = p.bottom_d_mm ?? ((key.h ?? 1) * pitchMm - clr);
  const stepped = p.cap_style === 'stepped';
  const ringOn = p.ring_fit === true && stepped && p.upper_shape === 'round';
  const inset = p.step_inset ?? 1.0;

  // 天面の大きさ (二段なら上段の付け根の大きさまでに収める)
  const rawW = p.top_w_mm ?? (p.top_width_u != null ? p.top_width_u * pitchMm - clr : keyW);
  const rawD = p.top_d_mm ?? (p.top_depth_u != null ? p.top_depth_u * pitchMm - clr : keyD);
  // 辺ごとの指定 (二段は使えないので、幅・奥行きの指定のまま)
  const sides = p.top_inset_mode === 'sides' && !stepped;
  const t = sides ? topFromSides(keyW, keyD, insetsOf(p)) : null;
  const cx = sides ? t.cx : 0, cy = sides ? t.cy : 0;
  let upper = null, ring = null, topW = sides ? t.w : rawW, topD = sides ? t.d : rawD;
  if (stepped) {
    // 円弧の溝は上段の円筒の径 (内径 + きつさ) から面取りの 0.5mm x 2 を引いた天面。首と返しは首の径
    const neck = p.ring_groove === 'straight' ? (p.ring_id ?? 10) - (p.ring_clearance ?? 0.15)
      : (p.ring_id ?? 10) + (p.ring_interference ?? 0.3);
    const topLimit = p.ring_groove === 'straight' ? neck : neck - 1.0;
    const baseW = ringOn ? neck : keyW - 2 * inset;
    const baseD = ringOn ? neck : keyD - 2 * inset;
    topW = Math.min(rawW, baseW);
    topD = Math.min(rawD, baseD);
    if (ringOn) { topW = topD = Math.min(topW, topD, topLimit); }
    if (topW > 0 && topD > 0) upper = { w: topW, d: topD, shape: upperShapeParams(p) };
    if (ringOn) ring = { od: p.ring_od ?? 14, id: p.ring_id ?? 10 };
  }
  const top = !stepped && (Math.abs(topW - keyW) > EPS || Math.abs(topD - keyD) > EPS || Math.abs(cx) > EPS || Math.abs(cy) > EPS)
    ? { w: topW, d: topD, cx, cy } : null;
  const region = { w: Math.max(topW, 0), d: Math.max(topD, 0), cx, cy };

  const ownText = (p.legend && String(p.legend).trim()) ? String(p.legend) : '';
  const text = ownText || (p.legend_image ? '' : (key.label || ''));
  // 画像の刻印のキーは縮小した画像を出す (文字＋画像のときは、画像の上に文字を重ねる)
  const image = p.legend_image ? imageBox(region, p, imageAspect(p.legend_image)) : null;
  const legend = text
    ? { text, sizeMm: p.legend_size_mm ?? null, anchor: legendAnchor(region, p.legend_align ?? 'center', p.legend_dx_mm ?? 0, p.legend_dy_mm ?? 0) }
    : null;

  const ht = p.homing_type ?? 'none';
  const homing = ht === 'bar' || ht === 'bump'
    ? { type: ht, x: cx, y: -cy + Math.max(0, region.d / 2 - 1.2), len: ht === 'bar' ? (p.homing_length ?? 3) : 0, wid: p.homing_width ?? 0.8 }
    : null;

  return {
    keyW, keyD, base: baseShapeParams(p), top, upper, ring, region, legend, image, homing,
    bodyColor: p.body_color ?? null, legendColor: p.legend_color ?? null,
  };
}
