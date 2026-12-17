/**
 * 刻印 (legend) の 3D: engrave / inlay / raised のブーリアンと部品の分け方。旧 archive/backend/geometry/legend.py の 3D の部分の移植。
 * 2D の輪郭 (文字・SVG・揃え・自動の大きさ・はみ出し) は legend-layout.js、フォントは font.js。
 *
 * ---- 使い方 (Web Worker などから) ----
 *
 *   import { FontRegistry, urlLoader } from './font.js';
 *   import { makeLegendHook, ensureLegendFonts } from './legend.js';
 *   import { buildKeycapParts } from './build.js';
 *
 *   const reg = new FontRegistry(fontsJson.fonts, { loadBytes: urlLoader(assetsBase), paletteSymbols });
 *   const legend = makeLegendHook(reg);          // 1 回作って使い回してよい (状態は持たない)
 *   await ensureLegendFonts(reg, params);         // 生成の前に、刻印に要るフォントを読み込む (非同期はここだけ)
 *   const { parts, notes } = buildKeycapParts(params, { legend });
 *
 *   - buildKeycapParts は同期。フォントが読み込まれていないと、読み込み済みのフォント (なければ dejavu) で作る。
 *     ensureLegendFonts は、読めなかったフォント を { failed } で返す (投げない)。
 *   - 部品: engrave は本体 1 つ。inlay は本体 + 刻印 (溝を埋める部品)。raised は本体 + 刻印 (天面から盛り上がる部品)。
 *     刻印の部品の role は 'legend' (多色の 3MF では legend_color の色)。1 つの STL にまとめるときは buildKeycapSingleParts (build.js)。
 *   - 知らせ (notes): はみ出し / 長すぎて縮めきれない (旧版と同じ文言)、フォントに未収録の文字 (新規)。
 *   - エラー (どれも LegendDepthError の仲間。文言は旧版と同じ):
 *       LegendDepthError  溝が空洞の天井に届く (天面の厚み不足)
 *       LegendSvgError    SVG を読めない・形にできない
 *       LegendFontError   フォントで字を作れない・大きさが範囲外・点が多すぎる
 *
 * ---- 置き方 ----
 * 天面 (縁の R の前) の重心を原点、法線を n、世界の X を天面に投影した向きを x にした平面 (face.frame。旧 _plane_for と同じ) に
 * 2D の輪郭を置き、法線の向きに押し出す。チルトしても文字は回らず、ずらしても天面に沿って動くだけ。
 * ディッシュは build.js が刻印のあとに彫る。溝はディッシュの深さの分だけ深く彫っておく (legendDepths)。
 */
import { hasLegend as hasLegendParams, isConvex, isStepped, convexExtraMm, outlineSpec, upperSpec, topWidthMm, topDepthMm } from '../domain/params.js';
import { getManifold } from './wasm.js';
import { track, sub, inter, add, unionAll, transform, vmul, dropSlivers, SLIVER_VOLUME } from './solid.js';
import { cavityCeilingZ } from '../layout/cavity.js';
import { effectiveDishDepth, convexHeightAt } from './dish.js';
import { starCoreEllipse, points as shapePoints } from './shapes.js';
import { buildLegendOutline, legendOverflowNote, LegendSvgError, LegendFontError } from './legend-layout.js';
import { LegendDepthError } from './errors.js';
import { f } from './pyfmt.js';

export { LegendDepthError, LegendSvgError, LegendFontError, dropSlivers, SLIVER_VOLUME };

/** 数値誤差対策: 天面より 0.05mm 上から切り込む (旧 _EPS) */
const EPS = 0.05;
const MIN_VOLUME = 1e-6;

// ---------------------------------------------------------------- フォント

/** この刻印に要るフォントの id (主なもの + 字が無いときの代わり)。SVG だけ・刻印なしなら [] */
export function legendFontIds(reg, p) {
  if (!p.legend || (p.legend_svg ?? '').trim()) return [];
  return reg.requiredFontIds(p.legend_font, p.legend);
}

/** 刻印に要るフォントを読み込む。{ok, failed} を返す (投げない) */
export async function ensureLegendFonts(reg, p) {
  const ids = legendFontIds(reg, p);
  return ids.length ? reg.ensure(ids) : { ok: [], failed: [] };
}

// ---------------------------------------------------------------- 2D の輪郭

/** 天面の形 (legend-layout.js の chordHalf が使う形)。旧 _top_shape_spec / _chord_half と同じ見方 */
export function topShape(p) {
  const spec = isStepped(p) ? upperSpec(p) : outlineSpec(p);
  const wTop = topWidthMm(p), dTop = topDepthMm(p);
  if (spec.kind === 'rect') return { kind: 'rect' };
  if (spec.kind === 'round') return { kind: 'round' };   // 長円も旧版は楕円で見る
  if (spec.kind === 'star') {
    const [ox, oy, a, b] = starCoreEllipse(spec, wTop, dTop);
    return { kind: 'ellipse', ox, oy, a, b };
  }
  return { kind: 'polygon', points: shapePoints(spec, wTop, dTop) };
}

/** パラメータ -> legend-layout.js の LegendSpec */
export function legendSpec(p) {
  return {
    text: p.legend || '',
    svg: p.legend_svg || '',
    font: p.legend_font,
    sizeMm: p.legend_size_mm ?? null,
    align: p.legend_align,
    dx: p.legend_dx_mm ?? 0,
    dy: p.legend_dy_mm ?? 0,
    wTop: topWidthMm(p),
    dTop: topDepthMm(p),
    shape: topShape(p),
  };
}

/** フォントに未収録の文字の知らせ (新規。旧版は黙って欠け字 (四角) にしていた) */
export function missingCharsNote(missing) {
  if (!missing || !missing.length) return null;
  return `刻印に、フォントに未収録の文字 (${missing.join(' ')}) があるので、その字は欠け字 (四角) で作りました。`
    + 'その字があるフォントを選ぶか、文字を変えてください';
}

/**
 * 刻印の 2D の輪郭と知らせ。{outline, notes}。刻印なしなら outline = null。
 * SVG を読めなければ LegendSvgError、フォントで作れなければ LegendFontError。
 */
export function prepareLegend(reg, p) {
  if (!hasLegendParams(p)) return { outline: null, notes: [] };
  const spec = legendSpec(p);
  const outline = buildLegendOutline(spec, reg);
  const notes = [];
  const over = legendOverflowNote(spec, outline);
  if (over) notes.push(over);
  const miss = missingCharsNote(outline?.missing);
  if (miss) notes.push(miss);
  return { outline, notes };
}

// ---------------------------------------------------------------- 押し出し

/** 輪郭の点を天面の平面 (frame) の法線の位置 w に置いた世界の点 */
function outlinePoints(outline, frame, w) {
  const out = [];
  for (const poly of outline.polygons) for (const [u, v] of poly) out.push(frame.toWorld(u, v, w));
  return out;
}

/** 刻印の押し出しの世界の外接の四角 (旧版の legend_text_solid(..., 0.0, 0.1).BoundingBox() に当たる) */
function worldBbox(outline, frame) {
  const pts = [...outlinePoints(outline, frame, 0), ...outlinePoints(outline, frame, -0.1)];
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const q of pts) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], q[i]); hi[i] = Math.max(hi[i], q[i]); }
  return { lo, hi };
}

/**
 * 天面の法線の向きに押し出した刻印 (旧 legend_text_solid)。start: 天面からの出発点 (+ が外側)、length: そこから内側への長さ。
 * 法線の位置 [start - length, start] の柱。SVG は要素ごとに作って足す (要素の中は NonZero で穴まで正しい)。
 * outline.cs (manifold の CrossSection) があれば、それを押し出す (画像の刻印)。
 */
export function legendPrism(outline, frame, start, length) {
  const { CrossSection } = getManifold();
  const solids = [];
  if (outline.cs) {   // 画像の刻印 (image-legend.js): CrossSection をそのまま押し出す (色どうしの境界を写さない)
    if (!outline.cs.isEmpty()) solids.push(track(outline.cs.extrude(length)));
  }
  const groups = outline.cs ? [] : (outline.elements ?? [outline.polygons]);
  for (const pg of groups) {
    if (!pg.length) continue;
    const cs = track(new CrossSection(pg, 'NonZero'));
    if (cs.isEmpty()) continue;
    solids.push(track(cs.extrude(length)));
  }
  const m = unionAll(solids);
  if (!m) return null;
  return transform(track(m.translate([0, 0, start - length])), frame.matrix);
}

const hasVolume = (m) => !!m && m.volume() > MIN_VOLUME;

const translateAlong = (m, n, d) => track(m.translate(vmul(n, d)));

// ---------------------------------------------------------------- 深さと厚みの検査

/** ディッシュの深さ (旧 _dish_clamped) */
function dishClamped(p) {
  return p.dish_type === 'none' ? 0.0 : effectiveDishDepth(p);
}

/**
 * [刻印の深さ, 切り取りの深さ] (旧 legend_depths)。刻印しない (文字なし・浅すぎる) なら null。
 * 切り取りは、あとで被さるディッシュの分を足す (ディッシュの面から legend_depth の溝が見える)。
 */
export function legendDepths(p, face, outline) {
  if (!hasLegendParams(p)) return null;
  if (isInlayFull(p)) return inlayFullDepths(p, face, outline);
  const depth = Math.min(p.legend_depth, p.top_thickness * 0.5);
  if (depth < 0.05) return null;
  const cut = p.dish_type !== 'none' ? depth + dishClamped(p) : depth;
  return [depth, Math.min(cut, p.top_thickness * 0.88)];
}

/** 埋め込み (inlay) を天面の厚みいっぱいまで入れる設定か (legend_inlay_full。inlay 以外では無視) */
export function isInlayFull(p) {
  return p.legend_mode === 'inlay' && p.legend_inlay_full === true;
}

/**
 * 天面の厚みいっぱいの埋め込みの [深さ, 切り取りの深さ]。埋め込み部分が空洞の天井まで届き、本体側に薄皮を残さない。
 * ディッシュは刻印のあとに、本体と埋め込みの両方に同じ形で彫るので、ディッシュの分は足さない。
 * 天面が傾いて天井までの距離が刻印の範囲で変わるときは、いちばん遠い所に合わせる。
 * 切り取りの柱は EPS だけ天井の先 (空洞の中) まで出る。そこは空洞なので、本体の体積は増えも減りもしない。
 * face / outline が無いとき (寸法の見積もりなど) は top_thickness を使う。
 */
function inlayFullDepths(p, face, outline) {
  const dist = face && outline ? ceilingDistances(p, face, outline) : null;
  let depth = p.top_thickness;
  if (dist) depth = Math.max(depth, dist[1] + (isConvex(p) ? convexExtraMm(p) : 0));
  return [depth, depth];
}

/**
 * 刻印の範囲で、天面 (ディッシュ前) から空洞の天井までの法線の向きの距離の [最小, 最大] (旧 _ceiling_distances)。空洞がなければ null。
 * 傾いた天面と水平な天井の差で、文字の端ほど薄くなる。
 */
export function ceilingDistances(p, face, outline) {
  const zc = cavityCeilingZ(p);
  if (zc === null) return null;
  const { lo, hi } = worldBbox(outline, face.frame);
  const c = face.center, n = face.normal;
  const ds = [];
  for (const x of [lo[0], hi[0]]) {
    for (const y of [lo[1], hi[1]]) {
      const ztop = c[2] - (n[0] * (x - c[0]) + n[1] * (y - c[1])) / n[2];   // 天面の平面上の高さ
      ds.push((ztop - zc) * n[2]);                                         // 垂直の差 -> 法線の向きの距離
    }
  }
  return [Math.min(...ds), Math.max(...ds)];
}

/** 刻印の範囲 (外接の四角の四隅) での凸の盛り上がりの高さの最小 (旧 _convex_min_height。安全側) */
function convexMinHeight(p, face, outline) {
  const { lo, hi } = worldBbox(outline, face.frame);
  const c = face.center, nz = Math.max(face.normal[2], 0.3);
  let m = Infinity;
  for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) m = Math.min(m, convexHeightAt(p, (x - c[0]) / nz, (y - c[1]) / nz));
  return m;
}

/**
 * 溝の底 (天面から cut の深さ) が空洞の天井に届いて穴が開かないか (旧 check_legend_floor。engrave / inlay 共通)。
 * 刻印の範囲の最も薄い所で、天井までの残りが 0 以下なら LegendDepthError。空洞がなければ何もしない。
 */
export function checkLegendFloor(p, face, outline, cut) {
  if (isInlayFull(p)) return;   // 天井まで届くのが目的。埋め込み部分が穴を埋めるので、穴にはならない
  let dist = ceilingDistances(p, face, outline);
  if (dist === null) return;
  if (isConvex(p)) dist = [dist[0] + convexMinHeight(p, face, outline), dist[1]];
  if (cut < dist[0] - 1e-6) return;
  const need = p.top_thickness + (cut - dist[0]) + 0.1;
  throw new LegendDepthError(
    `刻印の溝が空洞の天井まで届き、穴が開きます (溝の深さ ${f(cut, 2)}mm >= 天面から天井まで ${f(dist[0], 2)}mm)。`
    + `天面の厚みを ${f(Math.ceil(need * 10) / 10, 1)}mm 以上にするか、刻印の深さ・ディッシュの深さ・天面の傾きを小さくしてください`);
}

// ---------------------------------------------------------------- 溝の形

/** 平らな天面の溝の切り取り (天面の EPS 上から cut + EPS の深さまで) */
function flatGroove(outline, face, cut) {
  return legendPrism(outline, face.frame, EPS, cut + EPS);
}

/**
 * 凸の天面 (cap は盛り上がりを足したあと) に沿った溝の形 (旧 convex_groove)。
 * 文字の押し出し ∩ (cap − cap を法線の向きに depth 下げた形) = 面から depth の厚みの層のうち文字の部分。溝の底は面に平行。
 */
function convexGroove(cap, p, face, outline, depth) {
  const h = convexExtraMm(p);
  const t = legendPrism(outline, face.frame, h + EPS, h + EPS + depth + 0.2);
  if (!t) return null;
  const shifted = translateAlong(cap, face.normal, -depth);
  return inter(t, sub(cap, shifted));
}

/** 溝の切り取りの形 (凸は面に沿った層、それ以外は平らな柱)。image-legend.js も色ごとに使う */
export function grooveCutter(cap, p, face, outline, depths) {
  return isConvex(p) ? convexGroove(cap, p, face, outline, depths[0]) : flatGroove(outline, face, depths[1]);
}

// ---------------------------------------------------------------- 3 つの方式

/** engrave: 天面に溝を彫った本体 (旧 add_legend)。ディッシュの前に呼ぶ */
export function engrave(cap, p, face, outline) {
  const depths = legendDepths(p);
  if (!depths || !outline) return cap;
  checkLegendFloor(p, face, outline, depths[1]);
  const t = grooveCutter(cap, p, face, outline, depths);
  return t ? dropSlivers(sub(cap, t)) : cap;
}

/**
 * inlay: 切り取りの形 T (engrave と同じ) で、本体を (本体 − T, 本体 ∩ T) に分ける (旧 split_inlay)。
 * 戻り値 {body, legend (null あり)}。ディッシュの前に呼ぶ (ディッシュは両方に同じ形で彫る)。厚み不足は LegendDepthError。
 */
export function splitInlay(cap, p, face, outline) {
  const depths = legendDepths(p, face, outline);
  if (!depths || !outline) return { body: cap, legend: null };
  checkLegendFloor(p, face, outline, depths[1]);
  const t = grooveCutter(cap, p, face, outline, depths);
  if (!t) return { body: cap, legend: null };
  const legend = dropSlivers(inter(cap, t));
  if (!hasVolume(legend)) return { body: cap, legend: null };
  return { body: dropSlivers(sub(cap, t)), legend };
}

/**
 * raised 用: ディッシュの前の本体に、文字の真下の空洞を埋める柱を足した外形 (旧 fill_under_legend)。
 * このあとディッシュを彫れば、文字の下が詰まった外形になる (刻印を空洞に邪魔されずに法線の向きに盛るため)。
 */
export function fillUnderLegend(cap, p, face, outline) {
  if (!outline) return cap;
  const dist = ceilingDistances(p, face, outline);
  if (dist === null) return cap;
  const plug = legendPrism(outline, face.frame, 0.0, Math.max(dist[1] + 0.5, 1.0));
  return plug ? dropSlivers(add(cap, plug)) : cap;
}

/**
 * raised: ディッシュ後の天面の上に、法線の向きに legend_raise_mm だけ盛り上がる刻印の部品 (旧 make_raised)。
 * filled = fillUnderLegend してからディッシュを彫った外形。(filled を法線の向きに raise ずらした形 ∩ 文字の押し出し) − filled。
 */
export function makeRaised(filled, p, face, outline) {
  if (!outline) return null;
  const r = p.legend_raise_mm;
  const dish = dishClamped(p);
  const dome = convexExtraMm(p);
  // 文字の押し出し: 天面の raise + 0.5 上から、ディッシュで下がった面より十分下まで (shifted − filled は面の上の掃引だけなので、深めでも余計な体積は出ない)
  const t = legendPrism(outline, face.frame, r + 0.5 + dome, r + 0.5 + dome * 2 + dish + 2.0);
  if (!t) return null;
  const shifted = translateAlong(filled, face.normal, r);
  const part = dropSlivers(sub(inter(shifted, t), filled));
  return hasVolume(part) ? part : null;
}

// ---------------------------------------------------------------- build.js の差し込み口

/**
 * buildKeycapParts(params, { legend: makeLegendHook(reg) }) に渡す関数を作る。
 *   hook({p, body, face, flat, ctx}) -> {body, legend, afterDish}
 *     engrave: 溝を彫った body。inlay: 溝を彫った body と、溝を埋める legend。
 *     raised : body はそのまま。afterDish(dish) が、ディッシュを彫ったあとに盛り上がる部品を返す (dish は凹のディッシュを彫る関数)。
 *   hook.prepare({p, ctx}) -> {outline}
 *     本体を作った直後 (縁の R の前) に build.js が呼ぶ。2D の輪郭を作り、知らせ (はみ出しなど) を旧版と同じ順の位置に入れる。
 *     SVG を読めなければ、ここで LegendSvgError (旧版と同じ時点)。
 */
export function makeLegendHook(reg) {
  const hook = ({ p, body, face, prepared }) => {
    const outline = prepared ? prepared.outline : prepareLegend(reg, p).outline;
    if (!outline || !outline.polygons.length) return { body, legend: null };
    if (p.legend_mode === 'inlay') return splitInlay(body, p, face, outline);
    if (p.legend_mode === 'raised') {
      const filled0 = fillUnderLegend(body, p, face, outline);
      return {
        body,
        legend: null,
        afterDish: (dish) => makeRaised(dish(filled0), p, face, outline),
      };
    }
    return { body: engrave(body, p, face, outline), legend: null };
  };
  hook.prepare = ({ p, ctx }) => {
    const { outline, notes } = prepareLegend(reg, p);
    for (const n of notes) (ctx.noteLegend ?? ctx.note).call(ctx, n);
    return { outline };
  };
  return hook;
}
