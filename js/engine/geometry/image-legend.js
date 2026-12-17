/**
 * 画像の刻印 (params.legend_image。値の形は domain/legend-image.js): 色ごとの 2D の領域と、色ごとの 3D の部品。
 *
 * ---- 2D (prepareImageLegend) ----
 * 1. 色ごとの領域 (元の単位。y は上向き)
 *    ラスター: 各画素をパレットのいちばん近い色 (Lab) に割り当て (image-quantize.js)、色ごとに画素の辺の輪郭にし、
 *              階段を直線にならす (image-trace.js の straightenLoop: 辺の中点を結び、Douglas-Peucker で間引く。本物の角は残す)。
 *              ならすので、隣り合う色の境界は両側でわずかにずれるが、下の分け方で重なりもすき間もなくなる。
 *              body: true の色と透明な画素は本体 (塗らない)。
 *    SVG     : 要素ごとの輪郭 (legend-svg.js) を、塗りの色に近いパレットの色ごとにまとめる。あとの要素が前の要素を隠す
 *              (塗り重ねの順)。
 * 2. mm にする: 画像の高さを legend_size_mm (null = 天面に収まる最大) にそろえ、揃え (legend_align) とずれ (dx / dy) で置く。
 * 3. 細部を消して、なめらかにする (manifold の CrossSection の offset。丸い角):
 *      smooth(X) = X を a だけ縮めて広げ (細い線・小さい点が消える)、a だけ広げて縮める (小さい穴・すき間が埋まる)。
 *      a = max(min_feature_mm / 2, 画素の 0.45 倍 (ならしたあとの残りのこぶを丸める。幅 1 画素の線は残る))。
 *    ラスターは、輪郭にする前に、開閉で消える大きさ (面積 < πa²) の画素のかたまりを、まわりの色にしておく (image-trace.js の despeckle。速くするため)。
 *    - 塗る部分全体 U' = smooth(全部の色の和)。本体との境はこれで決まる。
 *    - 色ごと: smooth(その色) ∩ U' から、先に決めた色を引く (面積の小さい色から決める = 細部が残りやすい)。重なりはこれで無くなる。
 *    - すき間 (U' のうち、どの色にもならなかった所) は、近い色 (2a 以内) に先の順で足す。残りはいちばん広い色に足す。
 *    この結果、色どうしは重ならず、合わせると U' にちょうどなり、隣り合う色は 1 本の境界を共有する
 *    (引き算で作るので、境界の点は両方で同じ)。消えた色は知らせ (notes) に出す。
 *
 * ---- 3D (imageLegendParts) ---- legend.js の inlay / raised / engrave を色ごとに行う。
 *    inlay  : 色ごとの溝の形 T_i (legend.js の grooveCutter)。部品 = 本体 ∩ T_i、本体 = 本体 − ∪T_i。
 *    raised : 塗る部分全体の下の空洞を埋めてから (fillUnderLegend)、色ごとに盛り上げる (makeRaised)。
 *    engrave: 塗る部分全体を 1 つの溝で彫る (色は増えない)。
 *    部品は {name: 'image_1' ..., role: 'image', color: '#RRGGBB', manifold}。天面の傾き・ディッシュ・凸に沿うのは文字の刻印と同じ。
 */
import { getManifold } from './wasm.js';
import { track, sub, inter, unionAll, dropSlivers } from './solid.js';
import { LegendDepthError } from './errors.js';
import {
  legendSpec, legendDepths, checkLegendFloor, grooveCutter, engrave, fillUnderLegend, makeRaised,
} from './legend.js';
import { legendShift, legendOverflowNote, LEGEND_MARGIN_MM } from './legend-layout.js';
import { parseSvgFills, parseSvgColor, svgBbox, SvgError, area as ringArea } from './legend-svg.js';
import { assignLabels, rgbToLab, nearestIndex, hexToRgb } from './image-quantize.js';
import { traceLabel, despeckle, straightenLoop } from './image-trace.js';
import { base64ToBytes } from '../domain/legend-image.js';
import { hasTextLegend } from '../domain/params.js';
import { MIN_LEGEND_SIZE_MM, MAX_LEGEND_SIZE_MM } from './font.js';
import { f } from './pyfmt.js';

/** 画像の刻印を作れない (値・画像・SVG の問題。422) */
export class LegendImageError extends LegendDepthError {
  constructor(message) { super(message); this.name = 'LegendImageError'; }
}

/**
 * 輪郭の点の数の上限 (細かすぎる画像で、形の生成が長く止まらないように)。
 *   MAX_TRACE_POINTS : 細部を消す前 (小さなかたまりを消したあと) の、画素の輪郭の点の合計
 *   MAX_REGION_POINTS: 細部を消したあとの、色ごとの輪郭の点の合計 (3D の押し出しとブーリアンの重さ)
 * 目安: ノイズのような画像でも 1 個の生成が数秒で終わるか、エラーになる。ロゴのような画像は 256 画素四方でも数千点。
 */
export const MAX_TRACE_POINTS = 80000;
export const MAX_REGION_POINTS = 40000;
/** 丸い角の分割 (360 度あたり)。弦の高さが 0.005mm 以下になる数 (8〜32。小さな半径ほど少なくて済む) */
const roundSegments = (r) => {
  const t = Math.min(0.005 / Math.abs(r), 1);
  return Math.max(8, Math.min(32, Math.ceil(Math.PI / Math.acos(1 - t) / 4) * 4));
};
/** 画素の階段をならす開閉の半径 (画素の大きさの倍率)。0.5 未満なので、幅 1 画素の線は残る */
const PIXEL_SMOOTH = 0.45;
/** 閉じる半径を減らす量 (ラスターの画素の何倍か)。partitionRegions の closeSlack を見る */
const CLOSE_SLACK_PX = 0.5;
/** 面積がこれ未満の色は「消えた」とみなす (mm^2) */
const MIN_AREA_MM2 = 1e-4;

const cs = () => getManifold().CrossSection;
const csUnion = (list) => {
  const xs = list.filter((x) => x && !x.isEmpty());
  if (!xs.length) return null;
  if (xs.length === 1) return xs[0];
  return track(cs().union(xs));
};
const off = (x, d) => track(x.offset(d, 'Round', 2, roundSegments(d)));

const tooDetailed = (n, max) => new LegendImageError(
  `画像が細かすぎて、輪郭の点が多すぎます (${n} 点。上限 ${max} 点)。`
  + '細部を消す最小の大きさを大きくするか、色を減らすか、細かい模様の少ない画像にしてください');

/**
 * ラスター: {regions: [{index, color, cs, count}], frame: [x0, y0, x1, y1], unit: 画素の大きさ (元の単位), labels}
 * minPixels: これより小さい画素のかたまりは、輪郭にする前に消す (despeckle)
 */
function rasterRegions(img, minPixels = 0) {
  const { width: w, height: h, palette } = img;
  const rgba = base64ToBytes(img.rgba);
  if (!rgba || rgba.length !== w * h * 4) throw new LegendImageError('画像の画素のデータが壊れています。画像を読み込み直してください');
  const labels = assignLabels(rgba, w, h, palette);
  const counts = new Array(palette.length).fill(0);
  const had = new Set();   // 小さなかたまりを消す前にあった色 (消えたら知らせる)
  for (let i = 0; i < labels.length; i++) {
    const k = labels[i];
    if (k >= 0 && palette[k].body) labels[i] = -1;
    else if (k >= 0) had.add(k);
  }
  despeckle(labels, w, h, minPixels);
  for (const k of labels) if (k >= 0) counts[k]++;
  const regions = [];
  let points = 0;
  palette.forEach((e, k) => {
    if (e.body || !counts[k]) return;
    const loops = traceLabel(labels, w, h, k);
    for (const l of loops) points += l.length;
    if (points > MAX_TRACE_POINTS) throw tooDetailed(points, MAX_TRACE_POINTS);
    // 階段を直線にならす (点の数の上限は、ならす前の数で判定する)
    const smoothLoops = loops.map((l) => straightenLoop(l)).filter(Boolean);
    if (!smoothLoops.length) return;
    regions.push({ index: k, color: e.color, cs: track(new (cs())(smoothLoops, 'Positive')), count: counts[k] });
  });
  const despeckled = [...had].filter((k) => !counts[k]).sort((a, b) => a - b).map((k) => palette[k].color);
  return { regions, frame: [0, 0, w, h], unit: 1, labels, despeckled };
}

/** SVG: 要素を塗りの色でパレットに割り当て、塗り重ねの順で見える部分だけにして、色ごとにまとめる */
function svgRegions(img) {
  let els;
  try { els = parseSvgFills(img.svg); } catch (e) {
    if (e instanceof SvgError) throw new LegendImageError(e.message);
    throw e;
  }
  const pal = img.palette.map((e) => rgbToLab(...hexToRgb(e.color)));
  const items = els.map(({ ops, fill }) => {
    let rgb;
    try { rgb = parseSvgColor(fill); } catch (e) { throw new LegendImageError(e.message); }
    const polys = ops.map(([pts, op]) => {
      let poly = pts.map(([x, y]) => [x, -y]);   // SVG の y は下向き
      if ((op === 'add') !== (ringArea(poly) > 0)) poly = poly.reverse();
      return poly;
    });
    return { label: nearestIndex(rgbToLab(...rgb), pal), cs: track(new (cs())(polys, 'NonZero')) };
  });
  // あとの要素が前を隠す
  const byLabel = new Map();
  let cover = null;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    const vis = cover ? track(it.cs.subtract(cover)) : it.cs;
    cover = cover ? track(cover.add(it.cs)) : it.cs;
    if (vis.isEmpty()) continue;
    if (!byLabel.has(it.label)) byLabel.set(it.label, []);
    byLabel.get(it.label).push(vis);
  }
  let [x0, y0, x1, y1] = svgBbox(els.map((x) => x.ops));
  if (!(x1 > x0) || !(y1 > y0)) throw new LegendImageError('SVG の形の大きさが 0 です');
  // トリミング: 四角の中だけを使う。画像の枠もその四角
  let box = null;
  if (img.crop) {
    [x0, y0, x1, y1] = img.crop;
    box = track(new (cs())([[[x0, -y1], [x1, -y1], [x1, -y0], [x0, -y0]]], 'Positive'));
  }
  const regions = [];
  img.palette.forEach((e, k) => {
    if (e.body || !byLabel.has(k)) return;
    let u = csUnion(byLabel.get(k));
    if (u && box) u = track(u.intersect(box));
    if (u && !u.isEmpty()) regions.push({ index: k, color: e.color, cs: u, count: u.area() });
  });
  return { regions, frame: [x0, -y1, x1, -y0], unit: 0 };
}

// ---------------------------------------------------------------- 2. mm にして置く

/** 画像の高さ (mm)。指定がなければ、天面の内側 (余白 LEGEND_MARGIN_MM) に収まる最大 (四角以外は 1/√2) */
export function imageSizeMm(p, frameW, frameH) {
  const explicit = p.legend_image?.size_mm ?? (!hasTextLegend(p) ? p.legend_size_mm : null);
  if (explicit) return explicit;
  const spec = legendSpec(p);
  const k = spec.shape?.kind === 'rect' ? 1 : Math.SQRT1_2;
  const w = Math.max(spec.wTop - 2 * LEGEND_MARGIN_MM, 0.5) * k, d = Math.max(spec.dTop - 2 * LEGEND_MARGIN_MM, 0.5) * k;
  const h = Math.min(d, w * frameH / frameW);
  return Math.max(Math.min(h, MAX_LEGEND_SIZE_MM), MIN_LEGEND_SIZE_MM);
}

// ---------------------------------------------------------------- 3. 細部を消して分ける

/** 縮めて広げ (細い所が消える)、広げて縮める (小さい穴が埋まる) */
function smooth(x, a, ac = a) {
  if (!(a > 1e-6) || x.isEmpty()) return x;
  const opened = off(off(x, -a), a);
  if (!(ac > 1e-6)) return track(opened.simplify(Math.min(0.002, a / 20)));
  const closed = off(off(opened, ac), -ac);
  return track(closed.simplify(Math.min(0.002, a / 20)));
}

/**
 * 色ごとの領域 (mm) を、細部を消してなめらかにし、重ならずすき間もない分け方にする。
 * @param {{index, color, cs, count}[]} regions
 * @param {number} a 開閉の半径 (mm)
 * @param {number} closeSlack 閉じる (すき間を埋める) ほうだけ、半径を a からこれだけ減らす (mm)。
 *   ラスターのすき間の幅は画素の粒度でしか分からない。階段をならした輪郭は、階段の先端 (出っ張り) を開く操作で丸めて
 *   すき間が広がる効果を失い、実際の幅 (輪郭の直線どうしの距離) のままになる。すき間が 2a ぎりぎりのとき、画素の半分の誤差で
 *   埋まってしまう (EY のロゴの E と Y がくっついた) ので、画素の 0.5 倍まで見逃す。
 * @returns {{colors: {index, color, cs, area}[], vanished: string[], union}}
 */
export function partitionRegions(regions, a, closeSlack = 0) {
  const ac = Math.max(a - closeSlack, 0);
  const all = csUnion(regions.map((r) => r.cs));
  if (!all) return { colors: [], vanished: regions.map((r) => r.color), union: null };
  const U = smooth(all, a, ac);
  const order = regions.map((r, i) => i).sort((i, j) => regions[i].count - regions[j].count || regions[i].index - regions[j].index);
  const fin = new Array(regions.length).fill(null);
  let taken = null;
  for (const i of order) {
    let c = track(smooth(regions[i].cs, a, ac).intersect(U));
    if (taken) c = track(c.subtract(taken));
    fin[i] = c;
    taken = taken ? track(taken.add(c)) : c;
  }
  if (a > 1e-6 && taken) {
    let gap = track(U.subtract(taken));
    if (gap.area() > MIN_AREA_MM2 * 0.01) {
      for (const i of order) {
        if (fin[i].isEmpty()) continue;
        const grow = track(off(fin[i], 2 * a).intersect(gap));
        if (grow.isEmpty()) continue;
        fin[i] = track(fin[i].add(grow));
        gap = track(gap.subtract(grow));
      }
      if (!gap.isEmpty()) {
        let big = -1;
        for (const i of order) if (big < 0 || fin[i].area() > fin[big].area()) big = i;
        if (big >= 0 && fin[big].area() > MIN_AREA_MM2) fin[big] = track(fin[big].add(gap));
      }
    }
  }
  const colors = [], vanished = [];
  regions.forEach((r, i) => {
    const ar = fin[i].area();
    if (ar < MIN_AREA_MM2) vanished.push(r.color);
    else colors.push({ index: r.index, color: r.color, cs: fin[i], area: ar });
  });
  return { colors, vanished, union: U };
}

/** CrossSection -> 刻印の輪郭 (legend.js が使う {cs, polygons, bbox}) */
function toOutline(c) {
  const polygons = c.toPolygons().map((pg) => pg.map((v) => [v[0], v[1]]));
  const b = c.bounds();
  return { cs: c, polygons, fillRule: 'Positive', bbox: [b.min[0], b.min[1], b.max[0], b.max[1]], fits: true, source: 'image', missing: [] };
}

/** 文字・SVG の刻印の輪郭 (buildLegendOutline の戻り値) を CrossSection にする */
function outlineToCs(outline) {
  if (!outline) return null;
  if (outline.cs) return outline.cs.isEmpty() ? null : outline.cs;
  const CrossSection = cs();
  const groups = outline.elements ?? [outline.polygons];
  const parts = [];
  for (const pg of groups) {
    if (!pg?.length) continue;
    const c = track(new CrossSection(pg, 'NonZero'));
    if (!c.isEmpty()) parts.push(c);
  }
  return csUnion(parts);
}

/**
 * 画像の刻印の 2D。build.js の刻印の差し込み口 (prepare) から、形の生成の arena の中で呼ぶ (CrossSection は track する)。
 * textOutline を渡すと、文字・SVG の輪郭を前面 (legend)、画像を背面 (各色から文字を引いた領域) にする。
 * @returns {{image: null | {colors: [{index, color, outline, area}], text?: outline | null, union: outline, sizeMm, frame, minFeature}, notes: string[],
 *   vanished: string[], labels: Int16Array | null, sizeMm}}  labels はラスターの画素ごとのパレットの番号 (-1 = 本体)
 */
export function prepareImageLegend(p, textOutline = null) {
  const img = p.legend_image;
  if (!img) return { image: null, notes: [] };
  let src, sizeMm, s;
  if (img.kind === 'svg') {
    src = svgRegions(img);
    sizeMm = imageSizeMm(p, src.frame[2] - src.frame[0], src.frame[3] - src.frame[1]);
    s = sizeMm / (src.frame[3] - src.frame[1]);
  } else {
    // 画素の大きさ (mm) は、画像の高さから先に決まる。開閉の半径 a より小さいかたまり (面積 < πa²) は画素の段階で消す
    sizeMm = imageSizeMm(p, img.width, img.height);
    s = sizeMm / img.height;
    const a0 = Math.max(img.min_feature_mm / 2, PIXEL_SMOOTH * s);
    src = rasterRegions(img, Math.PI * (a0 / s) ** 2);
  }
  const [fx0, fy0, fx1, fy1] = src.frame;
  const fw = fx1 - fx0, fh = fy1 - fy0;
  const spec = legendSpec(p);
  const half = [fw * s / 2, fh * s / 2];
  const hasText = hasTextLegend(p);
  const align = hasText ? 'center' : (spec.align ?? 'center');
  const rawDx = img.dx_mm ?? (hasText ? 0 : spec.dx);
  const rawDy = img.dy_mm ?? (hasText ? 0 : spec.dy);
  const [dx, dy] = legendShift(align, [-half[0], -half[1], half[0], half[1]], spec.wTop, spec.dTop, rawDx, rawDy);
  const cx = (fx0 + fx1) / 2, cy = (fy0 + fy1) / 2;
  const place = (c) => track(track(track(c.translate([-cx, -cy])).scale([s, s])).translate([dx, dy]));
  const regions = src.regions.map((r) => ({ ...r, cs: place(r.cs) }));
  const pixelMm = src.unit * s;
  const a = Math.max(img.min_feature_mm / 2, PIXEL_SMOOTH * pixelMm);
  const part = partitionRegions(regions, a, CLOSE_SLACK_PX * pixelMm);
  if (src.despeckled?.length) {   // 画素の段階で消えた色も、パレットの順で知らせる
    const order = img.palette.map((e) => e.color);
    part.vanished = [...part.vanished, ...src.despeckled].sort((x, y) => order.indexOf(x) - order.indexOf(y));
  }
  const nv = part.colors.reduce((t, c) => t + c.cs.numVert(), 0);
  if (nv > MAX_REGION_POINTS) throw tooDetailed(nv, MAX_REGION_POINTS);
  const notes = [];
  for (const c of part.vanished) {
    notes.push(`画像の色 ${c} は、細部を消す最小の大きさ (${f(img.min_feature_mm, 2)}mm) より細かい部分しかないため、消えました。`
      + '画像を大きくするか、最小の大きさを小さくしてください');
  }
  const labels = src.labels ?? null;
  const textCs = outlineToCs(textOutline);
  if (!part.colors.length) {
    notes.push('画像に塗る部分が残らなかったため、画像の刻印は作りませんでした (パレットの色が全部「本体の色」か、細かすぎます)');
    if (!textCs) return { image: null, notes, vanished: part.vanished, labels, sizeMm };
    const text = toOutline(textCs);
    return {
      image: { colors: [], text, union: text, sizeMm, frame: [dx - half[0], dy - half[1], dx + half[0], dy + half[1]], minFeature: img.min_feature_mm },
      notes, vanished: part.vanished, labels, sizeMm,
    };
  }
  const imgUnion = toOutline(csUnion(part.colors.map((c) => c.cs)));
  const over = legendOverflowNote(spec, imgUnion);
  if (over) notes.unshift(over);
  let kept = part.colors;
  if (textCs) {
    kept = [];
    for (const c of part.colors) {
      const rem = track(c.cs.subtract(textCs));
      const ar = rem.area();
      if (ar >= MIN_AREA_MM2) kept.push({ index: c.index, color: c.color, cs: rem, area: ar });
    }
  }
  const colors = kept.map((c) => ({ index: c.index, color: c.color, area: c.area, outline: toOutline(c.cs) }));
  const text = textCs ? toOutline(textCs) : null;
  const unionCs = csUnion([...kept.map((c) => c.cs), ...(textCs ? [textCs] : [])]);
  const union = unionCs ? toOutline(unionCs) : imgUnion;
  return {
    image: { colors, ...(text ? { text } : {}), union, sizeMm, frame: [dx - half[0], dy - half[1], dx + half[0], dy + half[1]], minFeature: img.min_feature_mm },
    notes, vanished: part.vanished, labels, sizeMm,
  };
}

// ---------------------------------------------------------------- 3D

const hasVolume = (m) => !!m && m.volume() > 1e-6;

/**
 * 色ごとの部品 (build.js の刻印の差し込み口が返す形)。
 * @returns {{body, legends?: object[], afterDish?: (dish) => object[]}}
 */
export function imageLegendParts(cap, p, face, image) {
  if (!image || (!image.colors.length && !image.text)) return { body: cap };
  const name = (i) => `image_${i + 1}`;
  if (p.legend_mode === 'inlay') {
    const depths = legendDepths(p, face, image.union);
    if (!depths) return { body: cap };
    checkLegendFloor(p, face, image.union, depths[1]);
    const legends = [];
    const allCutters = [];
    if (image.text) {
      const tc = grooveCutter(cap, p, face, image.text, depths);
      if (tc) {
        allCutters.push(tc);
        const m = dropSlivers(inter(cap, tc));
        if (hasVolume(m)) legends.push({ name: 'legend', role: 'legend', manifold: m });
      }
    }
    image.colors.forEach((c, i) => {
      const t = grooveCutter(cap, p, face, c.outline, depths);
      if (!t) return;
      allCutters.push(t);
      const m = dropSlivers(inter(cap, t));
      if (hasVolume(m)) legends.push({ name: name(i), role: 'image', color: c.color, manifold: m });
    });
    const all = unionAll(allCutters);
    return { body: all ? dropSlivers(sub(cap, all)) : cap, legends };
  }
  if (p.legend_mode === 'raised') {
    const filled0 = fillUnderLegend(cap, p, face, image.union);
    return {
      body: cap,
      afterDish: (dish) => {
        const filled = dish(filled0);
        const out = [];
        if (image.text) {
          const tm = makeRaised(filled, p, face, image.text);
          if (tm) out.push({ name: 'legend', role: 'legend', manifold: tm });
        }
        image.colors.forEach((c, i) => {
          const m = makeRaised(filled, p, face, c.outline);
          if (m) out.push({ name: name(i), role: 'image', color: c.color, manifold: m });
        });
        return out;
      },
    };
  }
  return { body: engrave(cap, p, face, image.union) };
}

/** 画像の刻印の差し込み口 (makeLegendHook と同じ形) */
export function makeImageLegendHook(textHook = null) {
  const hook = ({ p, body, face, prepared }) => {
    let image = prepared ? prepared.image : undefined;
    if (image === undefined) {
      const tp = hasTextLegend(p) && textHook?.prepare ? textHook.prepare({ p, ctx: { note() {} } }) : null;
      image = prepareImageLegend(p, tp?.outline ?? null).image;
    }
    return imageLegendParts(body, p, face, image);
  };
  hook.prepare = ({ p, ctx }) => {
    const tp = hasTextLegend(p) && textHook?.prepare ? textHook.prepare({ p, ctx }) : null;
    const { image, notes } = prepareImageLegend(p, tp?.outline ?? null);
    const noteFn = ctx.noteLegend ?? ctx.note;
    for (const n of notes) noteFn.call(ctx, n);
    return { image };
  };
  return hook;
}

/** 文字の刻印の差し込み口 textHook に、画像の刻印を足す (legend_image があれば画像 + 文字、なければ textHook) */
export function withImageLegend(textHook) {
  const ih = makeImageLegendHook(textHook);
  const hook = (args) => {
    if (args.p.legend_image) return ih(args);
    return textHook ? textHook(args) : { body: args.body };
  };
  hook.prepare = (args) => (args.p.legend_image ? ih.prepare(args) : textHook.prepare?.(args));
  return hook;
}
