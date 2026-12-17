/**
 * 画像の刻印 (legend_image) の値の形・上限・検査と、色の数え方 (純 JS。何も import しない)。
 *
 * params.legend_image は null (なし) か、次の形 (normalizeLegendImage が正規化する。JSON にそのまま保存できる):
 *
 *   ラスター (PNG / JPG を画面で縮めて画素にしたもの):
 *     { kind: 'raster', width, height, rgba: '<base64>', palette: [...], min_feature_mm }
 *       width / height : 1〜MAX_IMAGE_SIDE (256) 画素の整数
 *       rgba           : RGBA 8bit の画素 (行は上から下、width*height*4 バイト) を base64 にした文字列
 *                        (Uint8Array / Uint8ClampedArray / 数の配列も受け取り、base64 にそろえる)
 *   色付きの SVG:
 *     { kind: 'svg', svg: '<svg ...>', palette: [...], min_feature_mm }
 *       svg            : SVG の文字列 (legend_svg と同じ上限 60000 文字。塗りの色 fill を使う)
 *
 *   crop           : SVG のみ。[x0, y0, x1, y1] (SVG の座標。y は下向き)。あればその四角の中だけを使う (画像の枠もその四角)。
 *   palette        : [{ color: '#RRGGBB', body: false }, ...]  1〜MAX_PALETTE (8) 色。色は大文字にそろえる。
 *                    各画素 (SVG は各要素の塗り) を、Lab の色差でいちばん近い色に割り当てる。body: true の色は
 *                    「本体の色 = 塗らない」(その部分は本体のまま)。透明な画素 (alpha < 128) も本体。
 *   min_feature_mm : 細部を消す最小の大きさ (mm)。0〜2。省略時はノズル径の目安 (fdm 0.4 / sla 0.1)。
 *                    これより細い線・小さい点・小さい穴は消す (0 なら消さない)。
 *
 * 大きさ・位置・方式:
 *   画像の大きさ・位置は legend_image の size_mm / dx_mm / dy_mm に持てる (省略時は、文字がないときだけ
 *   legend_size_mm / legend_align / legend_dx_mm / legend_dy_mm を使う)。
 *   方式は legend_mode (inlay / raised は色ごとの部品。engrave は塗る部分全体を 1 色で彫る。文字＋画像のときは inlay / raised のみ) /
 *   legend_depth / legend_raise_mm。
 * 色の数: 本体 (body_color) + 文字 (legend_color) + 画像の塗る色 (body: true を除く、重複なし) が MAX_KEY_COLORS (4) 以下 (inlay / raised のとき)。
 */

export const MAX_IMAGE_SIDE = 256;
export const MAX_PALETTE = 8;
export const MAX_KEY_COLORS = 4;
export const MAX_IMAGE_SVG_CHARS = 60000;
export const MIN_FEATURE_MAX_MM = 2.0;
export const DEFAULT_MIN_FEATURE_MM = Object.freeze({ fdm: 0.4, sla: 0.1 });
/** 画像を読み込む操作 (imageSuggest) が受け取る元の画像の上限 (これより大きい画像は画面で縮めてから渡す) */
export const MAX_IMPORT_SIDE = 4096;
export const MAX_IMPORT_PIXELS = 4096 * 4096;
export const IMAGE_KINDS = Object.freeze(['raster', 'svg']);

const HEX = /^#[0-9a-fA-F]{6}$/;

// ---------------------------------------------------------------- base64 (atob / Buffer に頼らない。Worker・Node で同じ)

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  return t;
})();

export function bytesToBase64(bytes) {
  let out = '';
  const n = bytes.length;
  const parts = [];
  for (let i = 0; i < n; i += 3) {
    const a = bytes[i], b = i + 1 < n ? bytes[i + 1] : 0, c = i + 2 < n ? bytes[i + 2] : 0;
    out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)]
      + (i + 1 < n ? B64[((b & 15) << 2) | (c >> 6)] : '=') + (i + 2 < n ? B64[c & 63] : '=');
    if (out.length >= 8192) { parts.push(out); out = ''; }
  }
  parts.push(out);
  return parts.join('');
}

/** base64 の長さから、元のバイト数 (形が正しくなければ -1) */
export function base64ByteLength(s) {
  if (typeof s !== 'string' || s.length % 4 !== 0) return -1;
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  return (s.length / 4) * 3 - pad;
}

/** base64 -> Uint8Array。壊れていれば null */
export function base64ToBytes(s) {
  const len = base64ByteLength(s);
  if (len < 0) return null;
  const out = new Uint8Array(len);
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const c0 = s.charCodeAt(i), c1 = s.charCodeAt(i + 1), c2 = s.charCodeAt(i + 2), c3 = s.charCodeAt(i + 3);
    const a = c0 < 128 ? B64_INDEX[c0] : -1, b = c1 < 128 ? B64_INDEX[c1] : -1;
    const last = i + 4 === s.length;
    const c = c2 === 61 && last ? 0 : (c2 < 128 ? B64_INDEX[c2] : -1);
    const d = c3 === 61 && last ? 0 : (c3 < 128 ? B64_INDEX[c3] : -1);
    if (a < 0 || b < 0 || c < 0 || d < 0) return null;
    if (c2 === 61 && c3 !== 61) return null;
    const v = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < len) out[o++] = (v >> 16) & 255;
    if (o < len) out[o++] = (v >> 8) & 255;
    if (o < len) out[o++] = v & 255;
  }
  return out;
}

// ---------------------------------------------------------------- 検査と正規化

const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
const isBytes = (v) => v instanceof Uint8Array || v instanceof Uint8ClampedArray
  || (Array.isArray(v) && v.length <= MAX_IMAGE_SIDE * MAX_IMAGE_SIDE * 4);

function rgbaToBase64(v) {
  if (typeof v === 'string') return v;
  if (v instanceof Uint8Array || v instanceof Uint8ClampedArray) return bytesToBase64(v);
  if (Array.isArray(v)) {
    const b = new Uint8Array(v.length);
    for (let i = 0; i < v.length; i++) {
      const x = v[i];
      if (!isInt(x) || x < 0 || x > 255) return null;
      b[i] = x;
    }
    return bytesToBase64(b);
  }
  return null;
}

/** パレットの検査。{value} か {msg} */
export function normalizePalette(pal) {
  if (!Array.isArray(pal) || pal.length < 1) return { msg: 'パレット (palette) に色を 1 色以上入れてください' };
  if (pal.length > MAX_PALETTE) return { msg: `パレットの色は ${MAX_PALETTE} 色までです (${pal.length} 色あります)` };
  const out = [];
  for (const e of pal) {
    const c = typeof e === 'string' ? e : e?.color;
    if (typeof c !== 'string' || !HEX.test(c)) {
      return { msg: `パレットの色 ${JSON.stringify(c ?? null)} は #RRGGBB の形にしてください` };
    }
    const color = c.toUpperCase();
    if (out.some((x) => x.color === color)) return { msg: `パレットに同じ色 ${color} が 2 回あります` };
    const body = typeof e === 'object' && e !== null ? e.body ?? false : false;
    if (typeof body !== 'boolean') return { msg: `パレットの色 ${color} の body は true か false にしてください` };
    out.push({ color, body });
  }
  return { value: out };
}

function addLayoutFields(v, out) {
  if (v.size_mm !== undefined && v.size_mm !== null) {
    if (typeof v.size_mm !== 'number' || !Number.isFinite(v.size_mm) || v.size_mm < 1 || v.size_mm > 30) {
      return '画像の大きさ (size_mm) は 1〜30mm にしてください';
    }
    out.size_mm = v.size_mm;
  }
  for (const [k, label] of [['dx_mm', '横'], ['dy_mm', '縦']]) {
    if (v[k] !== undefined && v[k] !== null) {
      if (typeof v[k] !== 'number' || !Number.isFinite(v[k]) || v[k] < -15 || v[k] > 15) {
        return `画像の${label}のずれ (${k}) は -15〜15mm にしてください`;
      }
      if (v[k] !== 0) out[k] = v[k];
    }
  }
  return null;
}

/**
 * legend_image の値を検査して正規化する。{value} か {msg} (日本語の文。ParamsError の legend_image の項目になる)。
 * printerType は min_feature_mm の既定値に使う。
 */
export function normalizeLegendImage(v, printerType = 'fdm') {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    return { msg: '画像の刻印は {kind, ...} の形のオブジェクトで指定してください' };
  }
  if (!IMAGE_KINDS.includes(v.kind)) return { msg: `画像の種類 (kind) は 'raster' か 'svg' にしてください (${JSON.stringify(v.kind ?? null)})` };
  const pal = normalizePalette(v.palette);
  if (pal.msg) return pal;
  let mf = v.min_feature_mm;
  if (mf === undefined || mf === null) mf = DEFAULT_MIN_FEATURE_MM[printerType] ?? DEFAULT_MIN_FEATURE_MM.fdm;
  if (typeof mf !== 'number' || !Number.isFinite(mf) || mf < 0 || mf > MIN_FEATURE_MAX_MM) {
    return { msg: `細部を消す最小の大きさ (min_feature_mm) は 0〜${MIN_FEATURE_MAX_MM}mm にしてください (${String(v.min_feature_mm)})` };
  }
  if (v.kind === 'svg') {
    if (typeof v.svg !== 'string' || !v.svg.trim()) return { msg: '画像の SVG (svg) が空です' };
    if ([...v.svg].length > MAX_IMAGE_SVG_CHARS) {
      return { msg: `画像の SVG が長すぎます (上限 ${MAX_IMAGE_SVG_CHARS} 文字)。単純な形にして、余計なデータを消してください` };
    }
    const out = { kind: 'svg', svg: v.svg, palette: pal.value, min_feature_mm: mf };
    if (v.crop !== undefined && v.crop !== null) {
      const c = v.crop;
      const ok = Array.isArray(c) && c.length === 4 && c.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e7);
      if (!ok || !(c[2] > c[0]) || !(c[3] > c[1])) {
        return { msg: '画像のトリミング (crop) は [x0, y0, x1, y1] (SVG の座標。x1 > x0、y1 > y0) にしてください' };
      }
      out.crop = [c[0], c[1], c[2], c[3]];
    }
    const lm = addLayoutFields(v, out);
    if (lm) return { msg: lm };
    return { value: out };
  }
  if (v.crop !== undefined && v.crop !== null) return { msg: '画像のトリミング (crop) は SVG の画像だけで使えます。ラスターは、画面で切り出してから渡してください' };
  const { width: w, height: h } = v;
  if (!isInt(w) || !isInt(h) || w < 1 || h < 1 || w > MAX_IMAGE_SIDE || h > MAX_IMAGE_SIDE) {
    return { msg: `画像の幅と高さは 1〜${MAX_IMAGE_SIDE} 画素の整数にしてください (${String(w)}×${String(h)})。大きい画像は、読み込むときに縮めてください` };
  }
  if (typeof v.rgba !== 'string' && !isBytes(v.rgba)) return { msg: '画像の画素 (rgba) がありません。RGBA のバイト列を base64 にした文字列で指定してください' };
  const rgba = rgbaToBase64(v.rgba);
  const n = rgba === null ? -1 : base64ByteLength(rgba);
  if (n !== w * h * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(rgba)) {
    return { msg: `画像の画素のデータが壊れています (RGBA で ${w}×${h}×4 = ${w * h * 4} バイト要るところ、${n < 0 ? '読めません' : `${n} バイトです`})` };
  }
  const out = { kind: 'raster', width: w, height: h, rgba, palette: pal.value, min_feature_mm: mf };
  const lm = addLayoutFields(v, out);
  if (lm) return { msg: lm };
  return { value: out };
}

// ---------------------------------------------------------------- 色の数え方

export function hasLegendImage(p) {
  return !!p?.legend_image;
}

/** 画像の塗る色 (body: true を除く。大文字の #RRGGBB、重複なし、パレットの順) */
export function legendImageColors(img) {
  const out = [];
  for (const e of img?.palette ?? []) {
    if (e.body) continue;
    const c = String(e.color).toUpperCase();
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

/** 画像の色が別の部品になるか (inlay / raised)。engrave は本体 1 つ (色は増えない) */
export function imageColorsUsed(p) {
  return hasLegendImage(p) && (p.legend_mode === 'inlay' || p.legend_mode === 'raised');
}

/**
 * 1 つのキーの色の数の検査 (本体 + 文字 + 画像の塗る色 <= MAX_KEY_COLORS)。超えていれば日本語の文、よければ null。
 * 本体は色の指定がなくても 1 色と数える。文字がある場合も、文字の色が本体や画像の色と同じでなければ 1 色と数える。
 */
export function keyImageColorError(p) {
  if (!imageColorsUsed(p)) return null;
  const body = typeof p.body_color === 'string' && HEX.test(p.body_color) ? p.body_color.toUpperCase() : null;
  const extra = legendImageColors(p.legend_image).filter((c) => c !== body);
  const hasText = Boolean(p.legend || (p.legend_svg ?? '').trim());
  const leg = hasText && typeof p.legend_color === 'string' && HEX.test(p.legend_color) ? p.legend_color.toUpperCase() : null;
  const textExtra = leg && leg !== body && !extra.includes(leg) ? 1 : 0;
  const total = 1 + extra.length + textExtra;
  if (total <= MAX_KEY_COLORS) return null;
  if (!textExtra) {
    return `画像の刻印の色が、本体と合わせて ${total} 色あります。1 つのキーに使える色は ${MAX_KEY_COLORS} 色までです`
      + `（本体 ${body ?? '(色の指定なし)'}、画像 ${extra.join('、')}）。`
      + 'パレットの色を減らすか、本体の色にする色 (body) を選んでください';
  }
  return `画像の刻印の色が、本体・文字と合わせて ${total} 色あります。1 つのキーに使える色は ${MAX_KEY_COLORS} 色までです`
    + `（本体 ${body ?? '(色の指定なし)'}、文字 ${leg}、画像 ${extra.join('、')}）。`
    + 'パレットの色を減らすか、本体の色にする色 (body) を選ぶか、文字の色を画像や本体と同じ色にしてください';
}
