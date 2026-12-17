/**
 * 画像の刻印の、画面から呼ぶ操作 (service.js の imageSuggest / imageRegions)。形の生成は image-legend.js。
 *
 *   imageSuggest(body)  画像を読み、縮めて、パレットを提案する。legend_image の下書きを返す (そのまま params に入れられる)
 *     本文 (ラスター): { width, height, rgba, max_side?, max_colors? }
 *        rgba      : RGBA 8bit の画素 (行は上から下)。Uint8Array / Uint8ClampedArray (canvas の getImageData().data) / base64
 *        max_side  : 縮めたあとの長い辺の画素数 (既定 128、16〜256)
 *        max_colors: 本体を含めた色の数の上限 (既定 4、2〜4)
 *        元の画像は MAX_IMPORT_SIDE (4096) 画素四方・MAX_IMPORT_PIXELS 画素まで (それより大きい画像は画面で縮めてから渡す)
 *     本文 (SVG): { svg, max_colors? }
 *     返事: { legend_image, counts, transparent, scaled, source: {width, height} | null, fills?, bounds? }
 *        bounds       = SVG のみ。形全体の外接の四角 [x0, y0, x1, y1] (トリミングの座標)
 *        legend_image = {kind, width, height, rgba (base64), palette, min_feature_mm: null} または {kind: 'svg', svg, palette, ...}
 *        counts       = パレットの色ごとの画素の数 (SVG は面積の目安)。transparent = 透明な画素の数
 *        fills        = SVG のみ。[{fill, color}] 元の塗りの値と、割り当てたパレットの色
 *
 *   imageRegions(p)     normalizeParams 済みの params (legend_image あり) -> 画面の 2D の確認用
 *     { size_mm, auto_size_mm (倍率 100% の高さ), frame, top: {width, depth}, colors: [{color, area_mm2, polygons}], vanished, notes, labels }
 *        polygons = 細部を消したあとの、色ごとの輪郭 (mm。天面の中心が原点、x 右、y 奥。外周は反時計回り、穴は時計回り)
 *        frame    = 画像の枠 [x0, y0, x1, y1] (mm、同じ座標)
 *        labels   = ラスターのみ。{width, height, data: base64} 画素ごとのパレットの番号 (255 = 本体・透明)。細部を消す前
 */
import {
  MAX_IMPORT_SIDE, MAX_IMPORT_PIXELS, MAX_IMAGE_SIDE, MAX_KEY_COLORS, bytesToBase64, base64ToBytes,
} from './domain/legend-image.js';
import { topWidthMm, topDepthMm, hasTextLegend } from './domain/params.js';
import { suggestPalette, downscaleRgba, reduceColors, rgbToLab, nearestIndex, hexToRgb, rgbToHex } from './geometry/image-quantize.js';
import { prepareImageLegend, imageSizeMm, LegendImageError } from './geometry/image-legend.js';
import { prepareLegend } from './geometry/legend.js';
import { parseSvgFills, parseSvgColor, svgBbox, area as ringArea, SvgError } from './geometry/legend-svg.js';
import { runInArena } from './geometry/solid.js';

const intIn = (v, lo, hi, def, name) => {
  if (v === undefined || v === null) return def;
  if (!Number.isInteger(v) || v < lo || v > hi) throw new LegendImageError(`${name} は ${lo}〜${hi} の整数にしてください (${String(v)})`);
  return v;
};

function toBytes(rgba) {
  if (rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) return rgba;
  if (typeof rgba === 'string') return base64ToBytes(rgba);
  if (rgba instanceof ArrayBuffer) return new Uint8Array(rgba);
  return null;
}

function suggestRaster(body, maxColors) {
  const { width: w, height: h } = body;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) {
    throw new LegendImageError(`画像の幅と高さが読めません (${String(w)}×${String(h)})。画像が壊れていないか確かめてください`);
  }
  if (w > MAX_IMPORT_SIDE || h > MAX_IMPORT_SIDE || w * h > MAX_IMPORT_PIXELS) {
    throw new LegendImageError(`画像が大きすぎます (${w}×${h} 画素。上限 ${MAX_IMPORT_SIDE}×${MAX_IMPORT_SIDE})。小さくしてから読み込んでください`);
  }
  const bytes = toBytes(body.rgba);
  if (!bytes || bytes.length !== w * h * 4) {
    throw new LegendImageError(`画像の画素のデータが壊れています (RGBA で ${w * h * 4} バイト要るところ、${bytes ? `${bytes.length} バイト` : '読めません'})`);
  }
  const maxSide = intIn(body.max_side, 16, MAX_IMAGE_SIDE, 128, 'max_side');
  const small = downscaleRgba(bytes, w, h, maxSide);
  const sg = suggestPalette(small.rgba, small.width, small.height, { maxColors });
  if (!sg.palette.length) throw new LegendImageError('画像が全部透明です。塗る部分のある画像を選んでください');
  return {
    legend_image: {
      kind: 'raster', width: small.width, height: small.height, rgba: bytesToBase64(small.rgba),
      palette: sg.palette, min_feature_mm: null,
    },
    counts: sg.counts, transparent: sg.transparent, scaled: small.width !== w || small.height !== h,
    source: { width: w, height: h },
  };
}

/** SVG の形全体の外接の四角 [x0, y0, x1, y1] (SVG の座標。y は下向き)。トリミングの範囲 (legend_image.crop) の座標 */
function svgBounds(els) {
  const [x0, y0, x1, y1] = svgBbox(els.map((x) => x.ops));
  return [x0, y0, x1, y1];
}

function suggestSvg(body, maxColors) {
  let els;
  try { els = parseSvgFills(body.svg); } catch (e) {
    if (e instanceof SvgError) throw new LegendImageError(e.message);
    throw e;
  }
  // 塗りの色ごとの面積 (重なりは考えない目安)
  const byKey = new Map();
  const fills = [];
  for (const { ops, fill } of els) {
    let rgb;
    try { rgb = parseSvgColor(fill); } catch (e) { throw new LegendImageError(e.message); }
    const key = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
    const a = ops.reduce((s, [pts, op]) => s + (op === 'add' ? 1 : -1) * Math.abs(ringArea(pts)), 0);
    const e = byKey.get(key) ?? { key, rgb, count: 0 };
    e.count += Math.max(a, 1e-9);
    byKey.set(key, e);
    fills.push({ fill, key });
  }
  const colors = [...byKey.values()].sort((x, y) => x.key - y.key);
  // SVG には透明の背景しかないので、塗る色は (上限 - 本体の 1 色) まで
  const hexes = reduceColors(colors, Math.max(1, maxColors - 1));
  const pal = hexes.map((h) => rgbToLab(...hexToRgb(h)));
  const counts = new Array(hexes.length).fill(0);
  for (const c of colors) counts[nearestIndex(c.lab ?? rgbToLab(...c.rgb), pal)] += c.count;
  const order = hexes.map((hex, i) => ({ hex, count: counts[i] })).filter((x) => x.count > 0)
    .sort((a, b) => b.count - a.count || (a.hex < b.hex ? -1 : a.hex > b.hex ? 1 : 0));
  const final = order.map((x) => rgbToLab(...hexToRgb(x.hex)));
  return {
    legend_image: { kind: 'svg', svg: body.svg, palette: order.map((x) => ({ color: x.hex, body: false })), min_feature_mm: null },
    counts: order.map((x) => x.count), transparent: 0, scaled: false, source: null,
    bounds: svgBounds(els),
    fills: fills.map(({ fill, key }) => {
      const c = byKey.get(key);
      return { fill, color: order[nearestIndex(c.lab ?? rgbToLab(...c.rgb), final)].hex, source: rgbToHex(...c.rgb) };
    }),
  };
}

/** 画像を読み、縮めて、パレットを提案する (説明は先頭) */
export function imageSuggest(body) {
  if (!body || typeof body !== 'object') throw new LegendImageError('画像がありません');
  const maxColors = intIn(body.max_colors, 2, MAX_KEY_COLORS, MAX_KEY_COLORS, 'max_colors');
  if (typeof body.svg === 'string') return suggestSvg(body, maxColors);
  return suggestRaster(body, maxColors);
}

/** 倍率 100% の画像の高さ (mm。size_mm / legend_size_mm を指定しなかったときの大きさ)。画像が全部消えたときは null */
function autoSizeMm(p, r) {
  const f = r.image?.frame;
  if (!f) return null;
  const nextImg = p.legend_image ? { ...p.legend_image, size_mm: undefined } : p.legend_image;
  return imageSizeMm({ ...p, legend_size_mm: null, legend_image: nextImg }, f[2] - f[0], f[3] - f[1]);
}

/** 色の割り当てと、細部を消したあとの色ごとの輪郭 (説明は先頭)。p は normalizeParams 済み */
export function imageRegions(p, reg = null) {
  if (!p.legend_image) throw new LegendImageError('画像の刻印 (legend_image) がありません');
  return runInArena(() => {
    const lg = reg && hasTextLegend(p) ? prepareLegend(reg, p) : null;
    const r = prepareImageLegend(p, lg?.outline ?? null);
    const img = p.legend_image;
    let labels = null;
    if (r.labels) {
      const data = new Uint8Array(r.labels.length);
      for (let i = 0; i < data.length; i++) data[i] = r.labels[i] < 0 ? 255 : r.labels[i];
      labels = { width: img.width, height: img.height, data: bytesToBase64(data) };
    }
    const notes = [...(lg?.notes ?? []), ...(r.notes ?? [])];
    const out = {
      size_mm: r.sizeMm,
      auto_size_mm: autoSizeMm(p, r),
      frame: r.image?.frame ?? null,
      top: { width: topWidthMm(p), depth: topDepthMm(p) },
      colors: (r.image?.colors ?? []).map((c) => ({ color: c.color, area_mm2: c.area, polygons: c.outline.polygons })),
      vanished: r.vanished,
      notes,
      labels,
    };
    if (r.image?.text) {
      out.legend = { polygons: r.image.text.polygons, color: p.legend_color ?? null };
    }
    return out;
  });
}
