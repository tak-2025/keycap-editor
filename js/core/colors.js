/**
 * 多色の判定 (純粋関数。DOM に触らない)。
 * 色の数え方はエンジン (engine/export/plates.js の colorsUsed。旧 archive/backend の export/plates.py の colors_used と同じ) と同じ:
 * 色を指定した部品だけを数え、刻印が別の部品になるのは inlay / raised で文字があるときだけ。
 * 画像の刻印 (legend_image) の塗る色 (パレットの body: true 以外) も、inlay / raised のときは数える
 * (エンジンの domain/legend-image.js の legendImageColors / imageColorsUsed と同じ)。
 */

export const LEGEND_MODES = ['engrave', 'inlay', 'raised'];

/** 色の数 colors のとき、刻印の方式 mode を選べるか (engrave はいつでも可。inlay / raised は 2 色以上) */
export function legendModeAllowed(mode, colors) {
  return mode === 'engrave' || colors >= 2;
}

/** 1 つのキーに使える色の数の上限 (本体 + 画像の刻印の色。ツールチェンジャーが 4 色のため。エンジンの MAX_KEY_COLORS) */
export const MAX_KEY_COLORS = 4;

/** キーボード全体で使える色の種類の上限 (本体の色・刻印の色・画像の塗る色の合計。出力の「色の数」の最大。ツールチェンジャーが 4 色のため) */
export const KEYBOARD_COLOR_LIMIT = 4;

/** 多色の設定があるか (刻印が別の部品になる方式か、色を指定している)。1 つのキーを 3MF で保存できるかの判定に使う */
export function isMulticolorKey(params) {
  const p = params ?? {};
  return (p.legend_mode ?? 'engrave') !== 'engrave' || !!norm(p.body_color) || !!norm(p.legend_color)
    || imageColorsUsed(p);
}

/** 刻印の色 (legend_color) が効くか (engrave では刻印は別の部品にならない。文字・SVG があるときだけ) */
export function legendColorUsed(params) {
  return (params.legend_mode ?? 'engrave') !== 'engrave'
    && (!!params.legend || !!(params.legend_svg && String(params.legend_svg).trim()));
}

/** 画像の刻印の色が別の部品になるか (inlay / raised) */
export function imageColorsUsed(params) {
  const m = params?.legend_mode ?? 'engrave';
  return !!params?.legend_image && (m === 'inlay' || m === 'raised');
}

/** 画像の刻印の塗る色 (パレットの body: true を除く。大文字、重複なし) */
export function imageColors(params) {
  const out = [];
  for (const e of params?.legend_image?.palette ?? []) {
    const c = e?.body ? null : norm(e?.color);
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

const norm = (c) => (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c.toUpperCase() : null);

/** 1 キーが使う色 (大文字の #RRGGBB、重複なし) */
export function keyColors(params) {
  const out = [];
  const body = norm(params.body_color);
  if (body) out.push(body);
  const legend = legendColorUsed(params) ? norm(params.legend_color) : null;
  if (legend && !out.includes(legend)) out.push(legend);
  if (imageColorsUsed(params)) for (const c of imageColors(params)) if (!out.includes(c)) out.push(c);
  return out;
}

/**
 * 使っている色と、その色を使うキーの数。出てきた順。
 * @returns {Array<{color: string, count: number}>}
 */
export function colorUsage(paramsList) {
  const map = new Map();
  for (const p of paramsList) {
    for (const c of keyColors(p ?? {})) map.set(c, (map.get(c) ?? 0) + 1);
  }
  return [...map].map(([color, count]) => ({ color, count }));
}

/** 色の数の上限を超えているときの警告の文。超えていなければ null。 */
export function colorLimitMessage(usage, limit) {
  if (usage.length <= limit) return null;
  const list = usage.map(u => `${u.color} が ${u.count} キー`).join('、');
  return `使っている色が ${usage.length} 色あり、色の数 ${limit} を超えています（${list}）。`
    + '色の数を増やすか、色をそろえてください。';
}

/** #RRGGBB -> {r, g, b} (不正なら null) */
export function parseHex(hex) {
  const c = norm(hex);
  if (!c) return null;
  return { r: parseInt(c.slice(1, 3), 16), g: parseInt(c.slice(3, 5), 16), b: parseInt(c.slice(5, 7), 16) };
}

/** 相対輝度 (WCAG)。{r, g, b} は 0-255 */
function luminance({ r, g, b }) {
  const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** 2 色のコントラスト比 (1〜21)。文字が背景から読めるかの判定に使う */
export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
