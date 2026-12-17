/**
 * 上から見た形 (rect / polygon / round / star) の 2D 輪郭 (archive/backend/geometry/shapes.py の移植)。
 * CAD に依存しない純粋な関数だけ。Shape は {kind, sides, ratio, style} (params.js の outlineSpec / upperSpec)。
 *   rect    : 四角
 *   polygon : 正 n 角形 (辺が手前 (-Y) に平らに来る向き)。w x d に引き伸ばす
 *   star    : n 個の頂点の星 (頂点の 1 つが奥 (+Y) を向く)。内側の頂点の半径 = 外側 x ratio
 *   round   : style="ellipse" は楕円。style="stadium" は両端が半円の長円 (幅 = 奥行きなら円)
 *
 * 点の列はどれも反時計回り (上から見て)。points / insetPoints は旧版と同じ点 (検査用)。
 * 立体を作るための断面 (sectionRing) は、曲線を細かく分けた点の列 (楕円は 128 点、長円の半円は 64 分割。弦の高さ 0.003mm 以下で、
 * 旧版の STL の許容差 0.01mm より細かい)。
 */

export const ELLIPSE_PTS = 64;
const ARC_PTS = 16;             // 長円の半円ぶんの点の数 (輪郭の点列 points() 用。旧版と同じ)
const ARC_PTS_FINE = 64;        // 立体の断面の長円の半円ぶんの点の数 (半径 8.75mm で弦の高さ 0.003mm)
export const ELLIPSE_MESH_PTS = 128;   // 立体の断面の楕円の点の数 (検査用の points は旧版と同じ 64)
const MIN_STRAIGHT = 0.02;      // 長円の直線部分の最小

export function shape(kind = 'rect', sides = 6, ratio = 0.5, style = 'ellipse') {
  return { kind, sides, ratio, style };
}

/** 辺が手前 (-Y) に平らに来る正 n 角形の頂点 (外接円の半径 1)。反時計回り */
export function unitPolygon(n) {
  const a0 = -Math.PI / 2 + Math.PI / n;
  const out = [];
  for (let k = 0; k < n; k++) out.push([Math.cos(a0 + 2 * Math.PI * k / n), Math.sin(a0 + 2 * Math.PI * k / n)]);
  return out;
}

/** 頂点の 1 つが +Y を向く星形 (外側の半径 1、内側の半径 ratio)。反時計回り */
export function unitStar(n, ratio) {
  const pts = [];
  for (let k = 0; k < n; k++) {
    const a = Math.PI / 2 + 2 * Math.PI * k / n;
    pts.push([Math.cos(a), Math.sin(a)]);
    const b = a + Math.PI / n;
    pts.push([ratio * Math.cos(b), ratio * Math.sin(b)]);
  }
  return pts;
}

/** 単位の形 u を w x d の外接の四角にちょうど収める。戻り値は [点, [ox, oy] (元の原点の移り先), sx, sy] */
export function fit(u, w, d) {
  const xs = u.map(p => p[0]), ys = u.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const sx = w / (x1 - x0), sy = d / (y1 - y0);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return [u.map(([x, y]) => [(x - cx) * sx, (y - cy) * sy]), [-cx * sx, -cy * sy], sx, sy];
}

/** 凸多角形 (反時計回り) を、各辺を dist だけ内側にずらした多角形にする (角は尖ったまま = miter) */
export function offsetPolygon(pts, dist) {
  const n = pts.length;
  const lines = [];
  for (let i = 0; i < n; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % n];
    const ex = x1 - x0, ey = y1 - y0;
    const ln = Math.hypot(ex, ey);
    const nx = -ey / ln, ny = ex / ln;      // 反時計回りの内向きの法線
    lines.push([[x0 + nx * dist, y0 + ny * dist], [ex, ey]]);
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    const [[px, py], [ax, ay]] = lines[(i - 1 + n) % n];
    const [[qx, qy], [bx, by]] = lines[i];
    const den = ax * by - ay * bx;
    const t = ((qx - px) * by - (qy - py) * bx) / den;
    out.push([px + ax * t, py + ay * t]);
  }
  return out;
}

/** 星の中に収まる楕円 [ox, oy, a, b] (星の内側の頂点を結ぶ凸多角形の中に収まる最大の相似の楕円) */
export function starCoreEllipse(spec, w, d) {
  const n = spec.sides;
  const [pts, [ox, oy]] = fit(unitStar(n, spec.ratio), w, d);
  const inner = [];
  for (let k = 0; k < n; k++) inner.push(pts[2 * k + 1]);
  const ax = w / 2, ay = d / 2;
  let s = Infinity;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = inner[i], [x1, y1] = inner[(i + 1) % n];
    const ex = x1 - x0, ey = y1 - y0;
    const ln = Math.hypot(ex, ey);
    const nx = -ey / ln, ny = ex / ln;
    const c = (ox - x0) * nx + (oy - y0) * ny;
    s = Math.min(s, c / Math.hypot(ax * nx, ay * ny));
  }
  return [ox, oy, ax * s, ay * s];
}

export function ellipsePts(a, b, cx = 0.0, cy = 0.0, n = ELLIPSE_PTS) {
  const out = [];
  for (let k = 0; k < n; k++) out.push([cx + a * Math.cos(2 * Math.PI * k / n), cy + b * Math.sin(2 * Math.PI * k / n)]);
  return out;
}

/** 長円の [半径 r, 直線部分の半分 L, 長い向きが X か] */
export function stadiumDims(w, d, inset = 0.0) {
  w -= 2 * inset; d -= 2 * inset;
  const wide = w >= d;
  const r = Math.min(w, d) / 2;
  return [r, Math.max((Math.max(w, d) - 2 * r) / 2, MIN_STRAIGHT), wide];
}

export function stadiumPts(w, d, inset = 0.0, arcPts = ARC_PTS) {
  const [r, L, wide] = stadiumDims(w, d, inset);
  const pts = [];
  for (let k = 0; k <= arcPts; k++) {      // 右の半円 (下から上)
    const t = -Math.PI / 2 + Math.PI * k / arcPts;
    pts.push([L + r * Math.cos(t), r * Math.sin(t)]);
  }
  for (let k = 0; k <= arcPts; k++) {      // 左の半円 (上から下)
    const t = Math.PI / 2 + Math.PI * k / arcPts;
    pts.push([-L + r * Math.cos(t), r * Math.sin(t)]);
  }
  return wide ? pts : pts.map(([x, y]) => [-y, x]);
}

const RECT = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

/** 形の輪郭の点 (w x d の外接の四角に、中心を合わせて収める) */
export function points(spec, w, d) {
  const kind = spec.kind;
  if (kind === 'star') return fit(unitStar(spec.sides, spec.ratio), w, d)[0];
  if (kind === 'polygon') return fit(unitPolygon(spec.sides), w, d)[0];
  if (kind === 'round') return spec.style === 'stadium' ? stadiumPts(w, d) : ellipsePts(w / 2, d / 2);
  return RECT.map(([sx, sy]) => [sx * w / 2, sy * d / 2]);
}

/** 形を inset だけ内側にした輪郭の点 (空洞の輪郭)。星は、星の中に収まる楕円 */
export function insetPoints(spec, w, d, inset) {
  const kind = spec.kind;
  if (kind === 'star') {
    const [ox, oy, a, b] = starCoreEllipse(spec, w, d);
    return ellipsePts(a - inset, b - inset, ox, oy);
  }
  if (kind === 'polygon') return offsetPolygon(points(spec, w, d), inset);
  if (kind === 'round') return spec.style === 'stadium' ? stadiumPts(w, d, inset) : ellipsePts(w / 2 - inset, d / 2 - inset);
  return RECT.map(([sx, sy]) => [sx * (w / 2 - inset), sy * (d / 2 - inset)]);
}

export function signedArea(pts) {
  const n = pts.length;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % n];
    s += x0 * y1 - x1 * y0;
  }
  return s / 2;
}

/** inset だけ内側にした形の外接の四角の [幅, 奥行き]。形がつぶれる (反転する) なら [0, 0] */
export function insetExtent(spec, w, d, inset) {
  if (Math.min(w, d) - 2 * inset <= 0) return [0.0, 0.0];
  const pts = insetPoints(spec, w, d, inset);
  if (signedArea(pts) <= 0) return [0.0, 0.0];
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
}

/** 壁の厚み wt を引いた空洞の断面が、0.5mm 以上の大きさで作れるか */
export function innerOk(spec, w, d, wt) {
  if (spec.kind === 'star') return Math.min(...starCoreEllipse(spec, w, d).slice(2)) * 2 - wt * 2 > 0.5;
  const [iw, idp] = insetExtent(spec, w, d, wt);
  return iw > 0.5 && idp > 0.5;
}

/** 点 (x, y) が形の中にあるか (輪郭の点列の内側) */
export function contains(spec, w, d, x, y) {
  return pointInPolygon(points(spec, w, d), x, y);
}

export function pointInPolygon(pts, x, y) {
  let inside = false;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
    if ((y0 > y) !== (y1 > y) && x < (x1 - x0) * (y - y0) / (y1 - y0) + x0) inside = !inside;
  }
  return inside;
}

/**
 * 立体の断面 (旧 shapes.section が描く線) の点の列。w x d の外接の形を inset だけ内側にしたもの。
 *   round   : 楕円 (半軸 - inset) / 長円 (細かい点)
 *   star    : inset > 0 なら星の中の楕円 (空洞)、0 なら星そのもの
 *   polygon : inset > 0 なら各辺を内側に寄せた多角形
 *   rect    : (w - 2 inset) x (d - 2 inset)
 * 同じ spec と inset の有無なら、大きさが違っても点の数は同じ (ロフトで上下の点を対応させる)。
 */
export function sectionRing(spec, w, d, inset = 0.0) {
  const kind = spec.kind;
  if (kind === 'round') {
    if (spec.style === 'stadium') {
      // 縦長の長円は点の並びが 90 度回っている。底面と天面で縦横が違う (辺ごとの寄せ方など) と、ロフトの上下の点が
      // ずれてねじれるので、どちらも真下 (-90 度) の近くから始める (横長は右の半円の下端、縦長は下の半円の真ん中)
      const pts = stadiumPts(w, d, inset, ARC_PTS_FINE);
      if (stadiumDims(w, d, inset)[2]) return pts;
      const k = ARC_PTS_FINE + 1 + ARC_PTS_FINE / 2;
      return [...pts.slice(k), ...pts.slice(0, k)];
    }
    return ellipsePts(w / 2 - inset, d / 2 - inset, 0, 0, ELLIPSE_MESH_PTS);
  }
  if (kind === 'star') {
    if (inset) {
      const [ox, oy, a, b] = starCoreEllipse(spec, w, d);
      return ellipsePts(a - inset, b - inset, ox, oy, ELLIPSE_MESH_PTS);
    }
    return points(spec, w, d);
  }
  if (kind === 'polygon') return inset ? insetPoints(spec, w, d, inset) : points(spec, w, d);
  return RECT.map(([sx, sy]) => [sx * (w / 2 - inset), sy * (d / 2 - inset)]);
}

/** 断面が角のある多角形か (角に R を付けられる形)。楕円・長円・星の空洞は滑らかな曲線 */
export function sectionHasCorners(spec, inset = 0.0) {
  if (spec.kind === 'round') return false;
  if (spec.kind === 'star' && inset) return false;
  return true;
}

export function translatePts(pts, dx, dy) {
  return pts.map(([x, y]) => [x + dx, y + dy]);
}

// ---------------------------------------------------------------------------
// 角の R (縦の辺のフィレット) と、角を保ったままのオフセット
// ---------------------------------------------------------------------------

/**
 * 多角形 (反時計回り) の各頂点の角の向き。戻り値は頂点ごとの {convex, angle} (angle = 内角)。
 */
export function cornerInfo(pts) {
  const n = pts.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    const [ax, ay] = pts[(i - 1 + n) % n], [bx, by] = pts[i], [cx, cy] = pts[(i + 1) % n];
    const ux = bx - ax, uy = by - ay, vx = cx - bx, vy = cy - by;
    const cross = ux * vy - uy * vx;
    const turn = Math.atan2(cross, ux * vx + uy * vy);   // 左に曲がると正
    out.push({ convex: cross > 1e-12, angle: Math.PI - turn });
  }
  return out;
}

/** 角の円弧の点の数 (曲がる角度に比例。90 度で 8 分割)。上下の断面で同じ数にするため、基準の多角形で 1 度だけ決める */
export function cornerSegments(pts) {
  return cornerInfo(pts).map(({ angle }) => Math.max(2, Math.ceil(Math.abs(Math.PI - angle) / (Math.PI / 2) * 8)));
}

/**
 * 多角形 (反時計回り) の角を半径 r の円弧にする。凸の角は内側に削り、凹の角 (星の内側の頂点) は外側に盛る
 * (OpenCascade の縦の辺の fillet と同じ)。segs は頂点ごとの円弧の分割数 (cornerSegments)。r は数か、頂点ごとの配列。
 * 円弧どうしが辺の上で重なる (r が大きすぎる) なら null。
 */
export function roundCorners(pts, r, segs) {
  const n = pts.length;
  const info = cornerInfo(pts);
  const rs = Array.isArray(r) ? r : pts.map(() => r);
  const tan = [];
  for (let i = 0; i < n; i++) {
    const r = rs[i];
    const a = info[i].angle;
    const half = info[i].convex ? a / 2 : (2 * Math.PI - a) / 2;   // 円弧が入る側の角の半分
    tan.push(r / Math.tan(half));
  }
  for (let i = 0; i < n; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % n];
    if (tan[i] + tan[(i + 1) % n] > Math.hypot(x1 - x0, y1 - y0) + 1e-9) return null;
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    const [ax, ay] = pts[(i - 1 + n) % n], [bx, by] = pts[i], [cx, cy] = pts[(i + 1) % n];
    const l1 = Math.hypot(bx - ax, by - ay), l2 = Math.hypot(cx - bx, cy - by);
    const u1 = [(bx - ax) / l1, (by - ay) / l1], u2 = [(cx - bx) / l2, (cy - by) / l2];
    const t = tan[i];
    const r = rs[i];
    const p1 = [bx - u1[0] * t, by - u1[1] * t];      // 入ってくる辺の上の接点
    const p2 = [bx + u2[0] * t, by + u2[1] * t];      // 出ていく辺の上の接点
    // 円の中心: 接点から辺の法線の向きに r (凸は内側 = 左、凹は外側 = 右)
    const sgn = info[i].convex ? 1 : -1;
    const c = [p1[0] - u1[1] * r * sgn, p1[1] + u1[0] * r * sgn];
    const a1 = Math.atan2(p1[1] - c[1], p1[0] - c[0]);
    let a2 = Math.atan2(p2[1] - c[1], p2[0] - c[0]);
    // 凸は反時計回り (角度が増える)、凹は時計回り
    if (sgn > 0) { while (a2 < a1) a2 += 2 * Math.PI; } else { while (a2 > a1) a2 -= 2 * Math.PI; }
    const m = segs[i];
    for (let k = 0; k <= m; k++) {
      const a = a1 + (a2 - a1) * k / m;
      out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
    }
  }
  return out;
}

/**
 * 角に R (半径 rc) を付けた多角形を、さらに dist だけ内側に寄せた輪郭 (点の数は変わらない)。
 * 凸の角の円弧は半径 rc - dist (0 に近づいたら 0.001)、凹の角は rc + dist の同心の円弧になる (= 本当のオフセット)。
 * rc = 0 なら角は尖ったまま。segs は cornerSegments(base)。作れないなら null。
 */
export function offsetRounded(base, dist, rc, segs) {
  const moved = dist ? offsetPolygon(base, dist) : base;
  if (!(rc > 0)) return moved;
  const info = cornerInfo(base);
  return roundCorners(moved, info.map(c => (c.convex ? Math.max(rc - dist, 1e-3) : rc + dist)), segs);
}

/** 滑らかな閉曲線 (楕円など。反時計回り) の点を、各点の法線の向きに dist だけ内側へ動かす (本当のオフセット曲線) */
export function offsetSmooth(pts, dist) {
  const n = pts.length;
  return pts.map(([x, y], i) => {
    const [ax, ay] = pts[(i - 1 + n) % n], [bx, by] = pts[(i + 1) % n];
    const tx = bx - ax, ty = by - ay;
    const l = Math.hypot(tx, ty);
    return [x - ty / l * dist, y + tx / l * dist];
  });
}
