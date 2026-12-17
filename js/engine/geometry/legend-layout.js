// 刻印の 2D の置き方: 自動の大きさ・揃え 9 方向・ずれ・はみ出しの知らせ・SVG の輪郭 (旧 archive/backend/geometry/legend.py の 2D の部分)
//
// 3D の押し出し・ブーリアン (engrave / inlay / raised) は legend.js の担当。ここは「天面の中心が原点、x 右、y 上 (奥)」の
// 平面での輪郭 { polygons, fillRule, bbox } までを作る (manifold-3d の CrossSection(polygons, fillRule) に渡せる形)。
import { FontRegistry, LegendFontError, MAX_LEGEND_SIZE_MM, MIN_LEGEND_SIZE_MM, bboxOf, textOutline, translatePolygons } from './font.js';
import { LegendDepthError } from './errors.js';
import { SvgError, parseSvg, svgBbox } from './legend-svg.js';

export { LegendFontError };
/** 刻印の SVG を読めない・立体にできない (旧版と同じく LegendDepthError の仲間) */
export class LegendSvgError extends LegendDepthError {
  constructor(message) { super(message); this.name = 'LegendSvgError'; }
}

/** 刻印の揃えの基準にする、天面の外形からの内側の余白 (mm) */
export const LEGEND_MARGIN_MM = 1.0;
export const LEGEND_ALIGNS = ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'];
/** 自動で縮めるときの下限 (mm)。FDM (ノズル 0.4mm) で彫った文字が読めるおおよその最小の字の高さ。下限でも収まらなければ、下限で作って知らせる */
export const LEGEND_MIN_AUTO_SIZE_MM = 1.6;
const MEASURE_SIZE = 10.0;

/** 刻印の大きさの上限 (legend_size_mm が None のとき、短い文字の大きさ)。1U は 4.0mm */
export function autoLegendSize(wTop, dTop) {
  return Math.max(Math.min(wTop * 0.30, dTop * 0.50, 4.0), 1.0);
}

/**
 * 天面の形。legend の自動の大きさ・はみ出しの検査が使う (形の点列は shapes.js が作る)。
 *   { kind: 'rect' }                               四角
 *   { kind: 'round' }                              丸・楕円 (w_top x d_top に内接)
 *   { kind: 'ellipse', ox, oy, a, b }              星の核の楕円 (旧 star_core_ellipse の (ox, oy, a, b))
 *   { kind: 'polygon', points: [[x, y], ...] }     多角形 (天面の中心が原点の点列)
 */

/** 天面の形の、高さ y (天面の中心から) での、中心から縁までの半幅 (形の外。余白は引かない)。入らなければ 0 */
export function chordHalf(shape, wTop, dTop, y) {
  const kind = shape?.kind ?? 'rect';
  if (kind === 'rect') return Math.abs(y) <= dTop / 2 ? wTop / 2 : 0;
  if (kind === 'round' || kind === 'ellipse') {
    let a, b;
    if (kind === 'ellipse') {
      a = shape.a - Math.abs(shape.ox);
      b = shape.b;
      y -= shape.oy;
    } else { a = wTop / 2; b = dTop / 2; }
    if (Math.abs(y) >= b) return 0;
    return a * Math.sqrt(1 - (y / b) ** 2);
  }
  const pts = shape.points;
  const xs = [];
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
    if ((y0 > y) !== (y1 > y)) xs.push(x0 + (y - y0) * (x1 - x0) / (y1 - y0));
  }
  return xs.length >= 2 ? Math.min(Math.abs(Math.min(...xs)), Math.abs(Math.max(...xs))) : 0;
}

/** 高さ height の横長の刻印が、天面の中心に置かれたときに使える幅 (形に内接し、左右に LEGEND_MARGIN_MM の余白) */
export function usableLegendWidth(shape, wTop, dTop, height) {
  const half = Math.min(chordHalf(shape, wTop, dTop, height / 2), chordHalf(shape, wTop, dTop, -height / 2));
  return Math.max(2 * (half - LEGEND_MARGIN_MM), 0);
}

// 文字列とフォントごとに、大きさ 10mm で組んだときの (幅, 高さ) を覚えておく (幅も高さも大きさに比例)
export const textExtentCache = new Map();

function textExtent(text, primary, fallbacks) {
  const key = `${primary.id}\u0000${text}`;
  let hit = textExtentCache.get(key);
  if (!hit) {
    const [x0, y0, x1, y1] = textOutline(text, primary, fallbacks, MEASURE_SIZE).bbox;
    hit = [x1 - x0, y1 - y0];
    if (textExtentCache.size > 512) textExtentCache.clear();
    textExtentCache.set(key, hit);
  }
  return hit;
}

/**
 * 自動の刻印の大きさ -> { size, fits }。上限 autoLegendSize より大きくせず、天面の使える幅に収まるまで縮める。
 * 下限 LEGEND_MIN_AUTO_SIZE_MM (上限が下限より小さいときは上限) で止め、それでも収まらなければ fits = false。
 */
export function fitLegendSize(text, primary, fallbacks, wTop, dTop, shape = { kind: 'rect' }) {
  const cap = autoLegendSize(wTop, dTop);
  const [w10, h10] = textExtent(text, primary, fallbacks);
  if (w10 <= 0) return { size: cap, fits: true };
  const floor = Math.min(cap, LEGEND_MIN_AUTO_SIZE_MM);
  let size = cap;
  for (let k = 0; k < 4; k++) {   // 形によって使える幅が文字の高さで変わるので、数回で収束させる
    const usable = usableLegendWidth(shape, wTop, dTop, h10 * size / MEASURE_SIZE);
    const need = usable / w10 * MEASURE_SIZE;
    const nw = Math.max(Math.min(cap, need), floor);
    if (Math.abs(nw - size) < 1e-3) { size = nw; break; }
    size = nw;
  }
  const usable = usableLegendWidth(shape, wTop, dTop, h10 * size / MEASURE_SIZE);
  return { size, fits: w10 * size / MEASURE_SIZE <= usable + 1e-6 };
}

/**
 * 揃えとずれ -> 平面での移動量 [dx, dy]。揃えの基準は、天面の外形 (wTop x dTop) から LEGEND_MARGIN_MM だけ内側の範囲。
 * center は刻印の中心を天面の中心に置く (輪郭は textOutline / svgOutline が原点中心に作っている)。
 * @param {number[]} bbox 揃える前の輪郭の [x0, y0, x1, y1]
 */
export function legendShift(align, bbox, wTop, dTop, dx = 0, dy = 0) {
  if (align === 'center' || !LEGEND_ALIGNS.includes(align)) return [dx, dy];
  const [x0, y0, x1, y1] = bbox;
  const hw = wTop / 2 - LEGEND_MARGIN_MM;
  const hd = dTop / 2 - LEGEND_MARGIN_MM;
  let sx, sy;
  if (align.includes('left')) sx = -hw - x0;
  else if (align.includes('right')) sx = hw - x1;
  else sx = -(x0 + x1) / 2;
  if (align.includes('top')) sy = hd - y1;
  else if (align.includes('bottom')) sy = -hd - y0;
  else sy = -(y0 + y1) / 2;
  return [sx + dx, sy + dy];
}

// ---------------------------------------------------------------- SVG -> 輪郭

/**
 * SVG の塗りの形を、平面上の輪郭にする (bbox の中心が原点、y は上向き)。絵の高さを sizeMm (なければ自動) にそろえる。
 * 自動のときは天面の幅の 60% も超えないようにする。
 * @returns {{polygons:number[][][], elements:number[][][][], fillRule:'NonZero', bbox:number[]}}
 *   polygons = 全部の輪郭 (足す = 反時計回り、穴 = 時計回りにそろえてある)。elements = SVG の要素ごとの輪郭
 *   (要素どうしが重なるなら、要素ごとに CrossSection を作って足し合わせる。1 つの要素の中は NonZero で正しい)
 */
export function svgOutline(svgText, { sizeMm = null, wTop, dTop }) {
  if (!sizeOk(sizeMm)) throw new LegendSvgError(`刻印の大きさは ${MIN_LEGEND_SIZE_MM}〜${MAX_LEGEND_SIZE_MM}mm にしてください (${sizeMm})`);
  let els;
  try { els = parseSvg(svgText); } catch (e) {
    if (e instanceof SvgError) throw new LegendSvgError(e.message);
    throw e;
  }
  const [x0, y0, x1, y1] = svgBbox(els);
  const w = x1 - x0, h = y1 - y0;
  if (w <= 0 || h <= 0) throw new LegendSvgError('SVG の形の大きさが 0 です');
  const scale = sizeMm ? sizeMm / h : Math.min(autoLegendSize(wTop, dTop) / h, wTop * 0.6 / w);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const elements = els.map((ops) => ops.map(([pts, op]) => {
    let poly = pts.map(([x, y]) => [(x - cx) * scale, -(y - cy) * scale]);   // SVG の y は下向き
    let a = 0;
    for (let i = 0; i < poly.length; i++) { const [p, q] = [poly[i], poly[(i + 1) % poly.length]]; a += p[0] * q[1] - q[0] * p[1]; }
    if ((op === 'add') !== (a > 0)) poly = poly.reverse();
    return poly;
  }));
  const polygons = elements.flat();
  return { polygons, elements, fillRule: 'NonZero', bbox: bboxOf(polygons) };
}

// ---------------------------------------------------------------- 刻印の輪郭 (文字 / SVG) + 揃え

/**
 * @typedef {object} LegendSpec
 * @property {string} [text]        刻印の文字 (空 = なし)
 * @property {string} [svg]         刻印の SVG (あれば文字より優先)
 * @property {string} [font]        'auto' / fonts.json の id / u_...
 * @property {number|null} [sizeMm] 文字の高さ (null = 自動)
 * @property {string} [align]       揃え 9 方向
 * @property {number} [dx] @property {number} [dy]  揃えた位置からのずれ (+ = 右 / 奥)
 * @property {number} wTop @property {number} dTop  天面の幅・奥行き (mm)
 * @property {object} [shape]       天面の形 (chordHalf の説明を参照)
 */

/** 大きさの指定が、なし (null / undefined = 自動) か、有限で範囲内か。NaN / Infinity / 0 / 負は不可 */
function sizeOk(v) {
  return v === null || v === undefined || (Number.isFinite(v) && v >= MIN_LEGEND_SIZE_MM && v <= MAX_LEGEND_SIZE_MM);
}

export function hasLegend(spec) {
  return !!(spec.text || (spec.svg && spec.svg.trim()));
}

/**
 * 刻印の輪郭を作る。字が必要なフォントは、先に await registry.ensure(registry.requiredFontIds(spec.font, spec.text)) で読み込んでおく。
 * @param {LegendSpec} spec
 * @param {FontRegistry} registry
 * @returns {null | {polygons, fillRule:'NonZero', bbox:number[], size:number, fits:boolean, source:'text'|'svg', elements?:number[][][][], missing:string[], shift:number[]}}
 *   polygons / bbox は揃えとずれを反映した位置 (天面の中心が原点)。刻印なしなら null
 */
export function buildLegendOutline(spec, registry) {
  if (!hasLegend(spec)) return null;
  if (!sizeOk(spec.sizeMm)) {
    const msg = `刻印の大きさは ${MIN_LEGEND_SIZE_MM}〜${MAX_LEGEND_SIZE_MM}mm にしてください (${spec.sizeMm})`;
    throw (spec.svg && spec.svg.trim()) ? new LegendSvgError(msg) : new LegendFontError(msg);
  }
  const { wTop, dTop } = spec;
  const shape = spec.shape ?? { kind: 'rect' };
  let raw, size, fits = true, source, missing = [];
  if (spec.svg && spec.svg.trim()) {
    source = 'svg';
    raw = svgOutline(spec.svg, { sizeMm: spec.sizeMm, wTop, dTop });
    size = spec.sizeMm || 0;
  } else {
    source = 'text';
    const { primary, fallbacks } = registry.resolve(spec.font, spec.text);
    if (spec.sizeMm) size = spec.sizeMm;
    else ({ size, fits } = fitLegendSize(spec.text, primary, fallbacks, wTop, dTop, shape));
    raw = textOutline(spec.text, primary, fallbacks, size);
    missing = raw.missing;
  }
  const [dx, dy] = legendShift(spec.align ?? 'center', raw.bbox, wTop, dTop, spec.dx ?? 0, spec.dy ?? 0);
  const move = (pg) => (dx || dy ? translatePolygons(pg, dx, dy) : pg);
  const polygons = move(raw.polygons);
  const out = { polygons, fillRule: raw.fillRule, bbox: bboxOf(polygons), size, fits, source, missing, shift: [dx, dy] };
  if (raw.elements) out.elements = raw.elements.map(move);
  return out;
}

/**
 * 刻印が天面の外形からはみ出すときの知らせ (はみ出さなければ null)。
 * @param {LegendSpec} spec  @param {ReturnType<typeof buildLegendOutline>} outline buildLegendOutline の結果 (同じ spec)
 */
export function legendOverflowNote(spec, outline) {
  if (!outline) return null;
  const { wTop, dTop } = spec;
  const shape = spec.shape ?? { kind: 'rect' };
  const [x0, y0, x1, y1] = outline.bbox;
  const hw = wTop / 2, hd = dTop / 2;
  const over = [];
  const tol = 0.01;
  if (x0 < -hw - tol) over.push(`左に ${(-hw - x0).toFixed(1)}mm`);
  if (x1 > hw + tol) over.push(`右に ${(x1 - hw).toFixed(1)}mm`);
  if (y1 > hd + tol) over.push(`奥に ${(y1 - hd).toFixed(1)}mm`);
  if (y0 < -hd - tol) over.push(`手前に ${(-hd - y0).toFixed(1)}mm`);
  if (!over.length && shape.kind !== 'rect' &&
      [x0, x1].some((x) => [y0, y1].some((y) => Math.abs(x) > chordHalf(shape, wTop, dTop, y) + tol))) {
    over.push('形の外側に');
  }
  const isSvg = !!(spec.svg && spec.svg.trim());
  if (!isSvg && !spec.sizeMm && !outline.fits) {
    return `刻印が長いので、最小の大きさ (${LEGEND_MIN_AUTO_SIZE_MM}mm 前後) でも天面の幅に収まりきりません。文字を短くするか、天面を広げてください`;
  }
  if (over.length) return `刻印が天面からはみ出しています (${over.join('、')})。大きさか位置を小さくしてください`;
  return null;
}
