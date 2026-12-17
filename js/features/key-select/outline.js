/**
 * キーの外形 (outline_shape) の輪郭。2D の図のキーを、丸・多角形・星の形に描くために使う。
 * 形の作り方は backend/geometry/shapes.py と同じ (正多角形は辺が手前 = 画面の下に来る、星は頂点の 1 つが奥 = 画面の上を向く。外接の四角 w x h にちょうど収める)。
 * DOM に触らない (node のテストから使う)。
 */

/** 多角形 / 星の頂点を、中心が (0, 0)、外接の四角が w x h の画面座標 (y は下向き) で返す。それ以外の形は null。 */
export function outlinePoints(shape, sides, ratio, w, h) {
  let u;
  if (shape === 'polygon') {
    const n = sides;
    const a0 = -Math.PI / 2 + Math.PI / n;
    u = Array.from({ length: n }, (_, k) => [Math.cos(a0 + 2 * Math.PI * k / n), Math.sin(a0 + 2 * Math.PI * k / n)]);
  } else if (shape === 'star') {
    const n = sides;
    u = [];
    for (let k = 0; k < n; k++) {
      const a = Math.PI / 2 + 2 * Math.PI * k / n;
      u.push([Math.cos(a), Math.sin(a)]);
      u.push([ratio * Math.cos(a + Math.PI / n), ratio * Math.sin(a + Math.PI / n)]);
    }
  } else {
    return null;
  }
  const xs = u.map(p => p[0]), ys = u.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const sx = w / (x1 - x0), sy = h / (y1 - y0), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return u.map(([x, y]) => [(x - cx) * sx, -(y - cy) * sy]);
}

/** 丸の描き方: 'ellipse' (楕円。幅 = 奥行きなら円) か 'stadium' (両端が半円の長円)。幅 = 奥行きなら円にするので、どちらでも同じ。 */
export function roundKind(style, w, h) {
  return style === 'ellipse' || Math.abs(w - h) < 0.5 ? 'ellipse' : 'stadium';
}

/** ctx に、キーの外形の経路を作る (x, y, w, h は外接の四角。rectR は四角の角丸の半径、roundRect は四角の経路を作る関数)。 */
export function keyPath(ctx, x, y, w, h, params, rectR, roundRect) {
  const shape = params?.outline_shape ?? 'rect';
  if (shape === 'round') {
    ctx.beginPath();
    if (roundKind(params.round_style ?? 'stadium', w, h) === 'ellipse') {
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    } else {
      const r = Math.min(w, h) / 2;
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + r, r);
      ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
      ctx.arcTo(x, y + h, x, y + h - r, r);
      ctx.arcTo(x, y, x + r, y, r);
    }
    ctx.closePath();
    return;
  }
  const pts = outlinePoints(shape, Math.round(params?.outline_sides ?? 6), params?.outline_star_ratio ?? 0.5, w, h);
  if (!pts) { roundRect(ctx, x, y, w, h, rectR); return; }
  ctx.beginPath();
  pts.forEach(([px, py], i) => (i ? ctx.lineTo(x + w / 2 + px, y + h / 2 + py) : ctx.moveTo(x + w / 2 + px, y + h / 2 + py)));
  ctx.closePath();
}
