/**
 * キーボードの図の幾何 (純粋関数。DOM に触らない)。単位は断りがなければ U (キー1個分)。
 */

/** キーの4隅 (U)。回転 (rotation_angle を rotation_x, rotation_y まわりに) を適用したあと。 */
export function keyCorners(key) {
  const pts = [[key.x, key.y], [key.x + key.w, key.y], [key.x + key.w, key.y + key.h], [key.x, key.y + key.h]];
  const ang = key.rotation_angle || 0;
  if (!ang) return pts;
  const a = ang * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  const rx = key.rotation_x || 0, ry = key.rotation_y || 0;
  return pts.map(([px, py]) => {
    const dx = px - rx, dy = py - ry;
    return [rx + dx * cos - dy * sin, ry + dx * sin + dy * cos];
  });
}

/** 回転したキーの4隅を含む外接矩形 (U)。キーが無ければ null。 */
export function layoutBounds(keys) {
  if (!keys.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const k of keys) {
    for (const [x, y] of keyCorners(k)) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

export const MARGIN_PX = 8;       // 図の周りの余白 px
export const UNIT_PX_MIN = 6;
export const UNIT_PX_MAX = 140;   // キーが少ないときに巨大にならない上限

/**
 * 表示の領域 (avail: {w, h} の px) いっぱいに、余白を残して全体が収まる 1U の px。
 * @returns {number|null} 計算できなければ null
 */
export function fitUnitPx(bounds, avail, margin = MARGIN_PX) {
  if (!bounds || !(bounds.w > 0) || !(bounds.h > 0) || !avail.w || !avail.h) return null;
  const u = Math.min((avail.w - margin * 2) / bounds.w, (avail.h - margin * 2) / bounds.h);
  return Math.max(UNIT_PX_MIN, Math.min(UNIT_PX_MAX, u));
}

/** U の座標 → canvas の px にする原点。bounds の左上が (margin, margin) に来る。 */
export function originPx(bounds, unitPx, margin = MARGIN_PX) {
  return { x: margin - bounds.minX * unitPx, y: margin - bounds.minY * unitPx };
}

/** canvas 全体の大きさ (px) */
export function canvasSizePx(bounds, unitPx, margin = MARGIN_PX) {
  return { w: Math.ceil(bounds.w * unitPx + margin * 2), h: Math.ceil(bounds.h * unitPx + margin * 2) };
}

/**
 * チルトの文字をキーの中 (キーの局所座標 w x h の px) に収める配置。
 * 文字は下端に中央寄せ。長ければ文字を小さくし、それでも入らなければ maxWidth で縮める。
 * @param {number} textLen  文字数
 * @returns {{x:number,y:number,fontPx:number,maxWidth:number}|null} 小さすぎて出せなければ null
 */
export function tiltBadge(w, h, textLen) {
  const inset = 3, advance = 0.6; // 1文字の幅 = fontPx * 0.6 (目安)
  const maxWidth = w - inset * 2;
  if (maxWidth <= 0 || h < 14) return null;
  const fontPx = Math.min(9, maxWidth / (Math.max(textLen, 1) * advance), h * 0.3);
  if (fontPx < 5) return null;
  return { x: w / 2, y: h - inset - fontPx / 2, fontPx, maxWidth };
}
