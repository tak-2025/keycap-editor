/**
 * 画像の刻印の、画面側の純粋な計算 (DOM に触らない。node のテストから使う)。
 * 値の形 (legend_image) と検査はエンジン (engine/domain/legend-image.js) が決める。ここは画面に出す形への変換だけ。
 */

/** 元の画像の一辺の上限 (画素)。それより大きい画像は読み込まない (エンジンの MAX_IMPORT_SIDE と同じ) */
import { rgbToLab, nearestIndex, hexToRgb } from '../../engine/geometry/image-quantize.js';   // 純 JS (画面から engine/ を直接 import する例外の一つ。色の距離をエンジンと同じにするため)

export const MAX_SOURCE_SIDE = 4096;
/** 色の数 (本体を含む) の範囲 */
export const MIN_IMAGE_COLORS = 2;
export const MAX_IMAGE_COLORS = 4;
/** 細部を消す最小の大きさの既定 (mm。ノズル径の目安) と、スライダーの範囲 */
export const DEFAULT_MIN_FEATURE_MM = 0.4;
export const MIN_FEATURE_RANGE = { min: 0, max: 2, step: 0.05 };

/** 選んだファイルの種類: 'svg' | 'raster' | null (PNG・JPG・SVG だけ) */
export function classifyImageFile(file) {
  const name = String(file?.name ?? '').toLowerCase();
  const type = String(file?.type ?? '').toLowerCase();
  if (type === 'image/svg+xml' || /\.svg$/.test(name)) return 'svg';
  if (type === 'image/png' || type === 'image/jpeg' || /\.(png|jpe?g)$/.test(name)) return 'raster';
  return null;
}

/** 元の画像の大きさが読めて、上限以内か。よければ null、だめなら理由 */
export function sourceSizeProblem(w, h) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) return '画像の大きさが読めません。壊れていないか確かめてください';
  if (w > MAX_SOURCE_SIDE || h > MAX_SOURCE_SIDE) {
    return `画像が大きすぎます (${w}×${h} 画素。上限 ${MAX_SOURCE_SIDE}×${MAX_SOURCE_SIDE})。小さくしてから読み込んでください`;
  }
  return null;
}

/** 色の数の入力を 2〜4 の整数にそろえる */
export function clampColorCount(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return MAX_IMAGE_COLORS;
  return Math.min(MAX_IMAGE_COLORS, Math.max(MIN_IMAGE_COLORS, n));
}

/** 色の見本の入力 ('#abc' や 'ABCDEF' も可) を '#RRGGBB' (大文字) にする。読めなければ null */
export function normalizeHex(v) {
  let s = String(v ?? '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(s)) s = s.split('').map((c) => c + c).join('');
  return /^[0-9a-fA-F]{6}$/.test(s) ? `#${s.toUpperCase()}` : null;
}

/** パレットの 1 色を変えた legend_image (元は変えない)。patch は {color?, body?} */
export function withPaletteEntry(img, i, patch) {
  const palette = img.palette.map((e, k) => (k === i ? { ...e, ...patch } : { ...e }));
  return { ...img, palette };
}

/**
 * パレットの i 番目の色を newHex に変えるとき、全部の画素を「今のパレットでいちばん近い色」の (新しい) 色そのものにそろえる (i に割り当てられていた画素は newHex になる)。
 * エンジンは画素を「パレットのうちいちばん近い色」に割り当てるので、パレットの色だけ変えると、赤を紺に変えたとき赤い画素が別の色に割り当て直される。
 * 画素の色も変えておけば、色を入れ替えたとおりに塗られる。alpha < 128 の画素 (本体) は変えない。bytes は変えず、新しい配列を返す。
 */
export function recolorRaster(bytes, palette, i, newHex) {
  const pal = palette.map((e) => rgbToLab(...hexToRgb(e.color)));
  const exact = palette.map((e, k) => hexToRgb(k === i ? newHex : e.color));
  const out = new Uint8ClampedArray(bytes);
  for (let p = 0; p < out.length; p += 4) {
    if (out[p + 3] < 128) continue;
    const to = exact[nearestIndex(rgbToLab(out[p], out[p + 1], out[p + 2]), pal)];
    out[p] = to[0]; out[p + 1] = to[1]; out[p + 2] = to[2];
  }
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * SVG の、パレットの色 oldColor に割り当てられた塗り (fills = imageSuggest の fills: [{fill, color}]) を newHex の文字に書き換える。
 * fill="..." / fill:... の値を置き換える。fills がなければ svg はそのまま (エンジンが近い色に割り当て直す)。
 * @returns {{svg: string, fills: Array|null}}
 */
export function recolorSvg(svg, fills, oldColor, newHex) {
  if (!Array.isArray(fills)) return { svg, fills: null };
  let out = svg;
  const next = fills.map((f) => {
    if (f.color !== oldColor) return f;
    const re = new RegExp(`(fill\\s*[=:]\\s*["']?)${escapeRe(f.fill)}(?=["';\\s>/)]|$)`, 'gi');
    out = out.replace(re, `$1${newHex}`);
    return { ...f, fill: newHex, color: newHex };
  });
  return { svg: out, fills: next };
}

/** 細部を消す最小の大きさを変えた legend_image (元は変えない) */
export function withMinFeature(img, mm) {
  return { ...img, min_feature_mm: mm };
}

/** 画面に出す細部を消す最小の大きさ (null = 既定) */
export const minFeatureOf = (img) => (typeof img?.min_feature_mm === 'number' ? img.min_feature_mm : DEFAULT_MIN_FEATURE_MM);

/** 色ごとの面積の割合 (%、整数)。counts がなければ null の配列。合計が 0 のときも null */
export function sharesOf(counts, n) {
  const out = new Array(n).fill(null);
  if (!Array.isArray(counts)) return out;
  const total = counts.reduce((s, v) => s + (Number.isFinite(v) ? v : 0), 0);
  if (!(total > 0)) return out;
  for (let i = 0; i < n; i++) out[i] = Math.round((100 * (counts[i] ?? 0)) / total);
  return out;
}

/** 輪郭 (mm の点の列の配列) -> SVG の path の d。穴は反対回りなので evenodd / nonzero どちらでも抜ける */
export function polygonsToPath(polygons) {
  const f = (v) => String(Math.round(v * 1000) / 1000);
  return (polygons ?? []).filter((r) => r.length >= 3)
    .map((r) => `M${r.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}Z`).join('');
}

/**
 * 2D の確認の図の viewBox (mm。天面の中心が原点。y は奥が上なので、描くときは scale(1, -1) で上下を返す)。
 * 天面の枠 (top.width × top.depth) と画像の枠 (frame) の両方が入るようにして、余白を足す。
 * @returns {{x:number, y:number, w:number, h:number}} (y は返したあとの座標。上下対称にそろえる)
 */
export function viewBoxOf(top, frame, margin = 1) {
  let hw = (top?.width ?? 0) / 2, hh = (top?.depth ?? 0) / 2;
  if (frame) {
    hw = Math.max(hw, Math.abs(frame[0]), Math.abs(frame[2]));
    hh = Math.max(hh, Math.abs(frame[1]), Math.abs(frame[3]));
  }
  hw = Math.max(hw, 1) + margin; hh = Math.max(hh, 1) + margin;
  return { x: -hw, y: -hh, w: 2 * hw, h: 2 * hh };
}

/** SVG の文字列から縦横比 (幅 / 高さ) を読む。viewBox、なければ width / height。読めなければ 1 */
export function svgAspect(svg) {
  const s = String(svg ?? '');
  const tag = /<svg\b[^>]*>/i.exec(s)?.[0] ?? '';
  const vb = /viewBox\s*=\s*["']\s*([-\d.eE+]+)[\s,]+([-\d.eE+]+)[\s,]+([-\d.eE+]+)[\s,]+([-\d.eE+]+)/i.exec(tag);
  if (vb && +vb[3] > 0 && +vb[4] > 0) return +vb[3] / +vb[4];
  const w = /\bwidth\s*=\s*["']\s*([\d.]+)/i.exec(tag), h = /\bheight\s*=\s*["']\s*([\d.]+)/i.exec(tag);
  if (w && h && +w[1] > 0 && +h[1] > 0) return +w[1] / +h[1];
  return 1;
}

/** legend_image の縦横比 (幅 / 高さ) */
export function imageAspect(img) {
  if (!img) return 1;
  if (img.kind === 'svg') return svgAspect(img.svg);
  return img.width > 0 && img.height > 0 ? img.width / img.height : 1;
}

/** 塗る色 (body: true でない色) の数 */
export const paintedCount = (img) => (img?.palette ?? []).filter((e) => !e?.body).length;

/**
 * 印刷に使う色の数の目安 (本体の色の指定 + 文字の色 + 塗る色。重複なし)。色の数の入力を、これ未満にしないために使う。
 */
export function colorsNeeded(img, bodyColor, legendColor = null, hasText = false) {
  const set = new Set();
  const b = normalizeHex(bodyColor);
  if (b) set.add(b);
  for (const e of img?.palette ?? []) { if (!e?.body) { const c = normalizeHex(e.color); if (c) set.add(c); } }
  if (hasText) {
    const l = normalizeHex(legendColor);
    if (l) set.add(l);
    else return Math.max(set.size, paintedCount(img) + 2);
  }
  return set.size;
}

/** 画像の高さ size_mm (mm) を変えた legend_image (null / undefined なら項目を消す) */
export function withImageSize(img, sizeMm) {
  if (!img) return img;
  const next = { ...img };
  if (sizeMm != null && sizeMm > 0) next.size_mm = sizeMm;
  else delete next.size_mm;
  return next;
}

/** 画像の位置のずれ dx_mm / dy_mm (mm) を変えた legend_image (0 なら項目を消す) */
export function withImageOffset(img, dxMm, dyMm) {
  if (!img) return img;
  const next = { ...img };
  const dx = clampOffset(dxMm), dy = clampOffset(dyMm);
  if (dx) next.dx_mm = dx; else delete next.dx_mm;
  if (dy) next.dy_mm = dy; else delete next.dy_mm;
  return next;
}

// ---------------------------------------------------------------- トリミング (範囲は 0〜1 の割合 [u0, v0, u1, v1]。左上が原点)

export const FULL_RECT = Object.freeze([0, 0, 1, 1]);
/** 範囲の一辺の最小 (割合) */
export const MIN_CROP = 0.02;

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** 範囲を 0〜1 に収め、一辺が MIN_CROP 未満にならないようにする */
export function normalizeRect(r) {
  let [u0, v0, u1, v1] = r.map(Number);
  if (u0 > u1) [u0, u1] = [u1, u0];
  if (v0 > v1) [v0, v1] = [v1, v0];
  u0 = clamp01(u0); u1 = clamp01(u1); v0 = clamp01(v0); v1 = clamp01(v1);
  if (u1 - u0 < MIN_CROP) { if (u0 + MIN_CROP <= 1) u1 = u0 + MIN_CROP; else u0 = u1 - MIN_CROP; }
  if (v1 - v0 < MIN_CROP) { if (v0 + MIN_CROP <= 1) v1 = v0 + MIN_CROP; else v0 = v1 - MIN_CROP; }
  return [u0, v0, u1, v1];
}

/** 全体 (ほぼ全体) か */
export const isFullRect = (r) => !r || (r[0] <= 1e-6 && r[1] <= 1e-6 && r[2] >= 1 - 1e-6 && r[3] >= 1 - 1e-6);

/**
 * 正方形に固定する (画像の画素で正方形。aspect = 画像の幅 / 高さ)。anchor の角 (0..3: 左上・右上・右下・左下の「動かさない側」ではなく、
 * 固定する点 [u, v]) を動かさず、大きさの小さい方に合わせる。
 */
export function squareRect(r, aspect, fixed) {
  let [u0, v0, u1, v1] = r;
  const wPx = (u1 - u0) * aspect, hPx = (v1 - v0);   // 高さを 1 とした単位
  const side = Math.min(wPx, hPx);
  const w = side / aspect, h = side;
  // 固定する点が左 / 右、上 / 下のどちら側か
  const left = Math.abs(fixed[0] - u0) <= Math.abs(fixed[0] - u1);
  const top = Math.abs(fixed[1] - v0) <= Math.abs(fixed[1] - v1);
  if (left) u1 = u0 + w; else u0 = u1 - w;
  if (top) v1 = v0 + h; else v0 = v1 - h;
  return [u0, v0, u1, v1];
}

/** 範囲を (du, dv) だけ動かす (大きさは変えず、はみ出さない) */
export function moveRect(r, du, dv) {
  const w = r[2] - r[0], h = r[3] - r[1];
  const u0 = Math.min(1 - w, Math.max(0, r[0] + du)), v0 = Math.min(1 - h, Math.max(0, r[1] + dv));
  return [u0, v0, u0 + w, v0 + h];
}

/** 割合の範囲 -> 画素の整数の範囲 {x, y, w, h} (幅・高さは 1 以上) */
export function rectToPixels(r, W, H) {
  const x = Math.min(W - 1, Math.max(0, Math.round(r[0] * W)));
  const y = Math.min(H - 1, Math.max(0, Math.round(r[1] * H)));
  const w = Math.max(1, Math.min(W - x, Math.round(r[2] * W) - x));
  const h = Math.max(1, Math.min(H - y, Math.round(r[3] * H) - y));
  return { x, y, w, h };
}

/** RGBA (幅 W) から {x, y, w, h} を切り出す */
export function cropRgba(bytes, W, H, box) {
  const out = new Uint8ClampedArray(box.w * box.h * 4);
  for (let row = 0; row < box.h; row++) {
    const from = ((box.y + row) * W + box.x) * 4;
    out.set(bytes.subarray(from, from + box.w * 4), row * box.w * 4);
  }
  return out;
}

/** 前の範囲 prev (元の画像に対する割合) の中で、新しい範囲 r (prev の中の割合) を選んだとき、元の画像に対する範囲 */
export function composeRect(prev, r) {
  const p = prev ?? FULL_RECT;
  const w = p[2] - p[0], h = p[3] - p[1];
  return [p[0] + r[0] * w, p[1] + r[1] * h, p[0] + r[2] * w, p[1] + r[3] * h];
}

/** SVG の外接の四角 bounds ([x0, y0, x1, y1]) の中の割合の範囲 -> SVG の座標の crop。全体なら null */
export function rectToSvgCrop(r, bounds) {
  if (isFullRect(r) || !bounds) return null;
  const w = bounds[2] - bounds[0], h = bounds[3] - bounds[1];
  const f = (v) => Math.round(v * 1000) / 1000;
  return [f(bounds[0] + r[0] * w), f(bounds[1] + r[1] * h), f(bounds[0] + r[2] * w), f(bounds[1] + r[3] * h)];
}

/** SVG の crop -> bounds の中の割合 (なければ全体) */
export function svgCropToRect(crop, bounds) {
  if (!crop || !bounds) return [...FULL_RECT];
  const w = bounds[2] - bounds[0], h = bounds[3] - bounds[1];
  return normalizeRect([(crop[0] - bounds[0]) / w, (crop[1] - bounds[1]) / h, (crop[2] - bounds[0]) / w, (crop[3] - bounds[1]) / h]);
}

/** 倍率 (%) -> legend_size_mm (100% は null = 自動)。auto は倍率 100% の高さ (mm) */
export function scaleToSizeMm(pct, auto) {
  const p = Math.min(150, Math.max(10, Math.round(Number(pct)) || 100));
  if (p === 100 || !(auto > 0)) return null;
  return Math.round(auto * p) / 100;
}

/** 高さ sizeMm (mm) の倍率 (%)。auto が分からなければ 100 */
export function sizeToScale(sizeMm, auto) {
  if (!(sizeMm > 0) || !(auto > 0)) return 100;
  return Math.round((100 * sizeMm) / auto);
}

/** 位置のずれ (mm) を ±15 に収め、小数 2 桁にする */
export const clampOffset = (v) => Math.round(Math.min(15, Math.max(-15, Number(v) || 0)) * 100) / 100;

/** キーボード全体の色の知らせ。usage = colorUsage の結果 [{color, count}]、others = 選択中のキーを除いた usage、mine = このキーの画像の塗る色 */
export function keyboardColorNotice(usage, others, mine, limit) {
  const used = new Set(others.map((u) => u.color));
  const added = mine.filter((c) => !used.has(c));
  const over = usage.length > limit;
  const text = over
    ? `キーボード全体で使う色が ${usage.length} 色になり、上限の ${limit} 色を超えます。このキーの画像で増える色: ${added.length ? added.join('、') : '(なし)'}。`
      + 'すでに使っている色にそろえてください (このままでは出力がエラーになります)。'
    : `キーボード全体で使う色: ${usage.length} / ${limit} 色`;
  return { over, added, text };
}
