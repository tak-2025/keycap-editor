/**
 * 画像の色を減らす (純 JS。DOM にも manifold にも依存しない。乱数を使わないので、同じ入力から必ず同じ結果)。
 *
 *   suggestPalette(rgba, w, h, { maxColors })  画素からパレットを提案する (Lab の k-means。初期値は多い色から色差で選ぶ)
 *   assignLabels(rgba, w, h, palette)          各画素を、Lab の色差でいちばん近いパレットの色の番号にする (透明は -1)
 *   downscaleRgba(rgba, w, h, maxSide)         面積平均で縮める (透明の画素の色は混ぜない)
 *
 * 透明な画素 (alpha < ALPHA_CUTOFF) は「本体の色」として扱う (番号 -1)。
 */

export const ALPHA_CUTOFF = 128;

// ---------------------------------------------------------------- 色空間

const SRGB_LIN = (() => {
  const t = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    t[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }
  return t;
})();

const labF = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);

/** sRGB (0-255) -> CIE Lab (D65) */
export function rgbToLab(r, g, b) {
  const R = SRGB_LIN[r], G = SRGB_LIN[g], B = SRGB_LIN[b];
  const x = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047;
  const y = 0.2126729 * R + 0.7151522 * G + 0.0721750 * B;
  const z = (0.0193339 * R + 0.1191920 * G + 0.9503041 * B) / 1.08883;
  const fx = labF(x), fy = labF(y), fz = labF(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** Lab の色差 (CIE76) の 2 乗 */
export function labDist2(a, b) {
  const d0 = a[0] - b[0], d1 = a[1] - b[1], d2 = a[2] - b[2];
  return d0 * d0 + d1 * d1 + d2 * d2;
}

export function hexToRgb(hex) {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function rgbToHex(r, g, b) {
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1).toUpperCase()}`;
}

/** パレット ({color} か '#RRGGBB' の配列) の Lab */
function paletteLab(palette) {
  return palette.map((e) => { const [r, g, b] = hexToRgb(typeof e === 'string' ? e : e.color); return rgbToLab(r, g, b); });
}

/** Lab がいちばん近いパレットの番号 (同じ距離なら番号の小さい方) */
export function nearestIndex(lab, pal) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < pal.length; i++) {
    const d = labDist2(lab, pal[i]);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

// ---------------------------------------------------------------- 割り当て

/**
 * 各画素を、いちばん近いパレットの色の番号にする。透明 (alpha < ALPHA_CUTOFF) は -1。
 * @returns {Int16Array} 長さ w*h (行は上から下)
 */
export function assignLabels(rgba, w, h, palette) {
  const pal = paletteLab(palette);
  const out = new Int16Array(w * h);
  const memo = new Map();   // 同じ色は 1 回だけ計算する
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (rgba[o + 3] < ALPHA_CUTOFF) { out[i] = -1; continue; }
    const key = (rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2];
    let k = memo.get(key);
    if (k === undefined) {
      k = nearestIndex(rgbToLab(rgba[o], rgba[o + 1], rgba[o + 2]), pal);
      memo.set(key, k);
    }
    out[i] = k;
  }
  return out;
}

// ---------------------------------------------------------------- 提案 (k-means)

/** 不透明な画素の色の表 [{rgb: [r,g,b], key, count}] (色の値の順) と、透明な画素の数 */
export function colorHistogram(rgba, w, h) {
  const map = new Map();
  let transparent = 0;
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (rgba[o + 3] < ALPHA_CUTOFF) { transparent++; continue; }
    const key = (rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2];
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  const colors = [...map].sort((a, b) => a[0] - b[0])
    .map(([key, count]) => ({ key, count, rgb: [(key >> 16) & 255, (key >> 8) & 255, key & 255] }));
  return { colors, transparent };
}

/** 色の (画素の数で重みをつけた) 平均 (Lab) */
function meanLab(items) {
  const s = [0, 0, 0];
  let n = 0;
  for (const c of items) { for (let a = 0; a < 3; a++) s[a] += c.lab[a] * c.count; n += c.count; }
  return n ? s.map((v) => v / n) : null;
}

/** Lab -> いちばん近い、実際に使われている色 (仕上げた中心を、画像にある色に寄せる: 出てくる色が実在の色になる) */
function closestActual(lab, items) {
  let best = items[0], bd = Infinity;
  for (const c of items) {
    const d = labDist2(lab, c.lab);
    if (d < bd || (d === bd && c.key < best.key)) { bd = d; best = c; }
  }
  return best;
}

/**
 * パレットを提案する。
 *   maxColors: 本体を含めた色の数の上限 (既定 4)。
 *   透明な画素があれば、透明 = 本体なので、塗る色は maxColors - 1 色まで (全部 body: false)。
 *   透明な画素がなければ、maxColors 色まで減らし、画像の縁にいちばん多い色を「本体の色」(body: true) にする。
 * @returns {{palette: {color, body}[], counts: number[], transparent: number}}
 *   counts はパレットの色ごとの画素の数 (パレットの順)。パレットは画素の多い順 (同じなら色の値の順)。
 */
export function suggestPalette(rgba, w, h, { maxColors = 4 } = {}) {
  const { colors, transparent } = colorHistogram(rgba, w, h);
  if (!colors.length) return { palette: [], counts: [], transparent };
  const n = Math.max(1, transparent > 0 ? maxColors - 1 : maxColors);
  const hexes = reduceColors(colors, n);

  // 画素の数を数えて、多い順に並べる
  const labels = assignLabels(rgba, w, h, hexes);
  const counts = new Array(hexes.length).fill(0);
  for (const l of labels) if (l >= 0) counts[l]++;
  const order = hexes.map((hex, i) => ({ hex, count: counts[i] })).filter((x) => x.count > 0);
  order.sort((a, b) => b.count - a.count || (a.hex < b.hex ? -1 : a.hex > b.hex ? 1 : 0));

  // 本体の色: 透明がなければ、縁の画素にいちばん多い色
  let bodyHex = null;
  if (transparent === 0 && order.length > 1) {
    const edge = new Map();
    const final = order.map((x) => x.hex);
    const lab2 = assignLabels(rgba, w, h, final);
    const at = (x, y) => lab2[y * w + x];
    for (let x = 0; x < w; x++) { for (const y of [0, h - 1]) edge.set(at(x, y), (edge.get(at(x, y)) ?? 0) + 1); }
    for (let y = 1; y < h - 1; y++) { for (const x of [0, w - 1]) edge.set(at(x, y), (edge.get(at(x, y)) ?? 0) + 1); }
    let best = -1, bc = -1;
    for (const [k, c] of [...edge].sort((a, b) => a[0] - b[0])) if (k >= 0 && c > bc) { bc = c; best = k; }
    if (best >= 0) bodyHex = final[best];
  }
  return {
    palette: order.map((x) => ({ color: x.hex, body: x.hex === bodyHex })),
    counts: order.map((x) => x.count),
    transparent,
  };
}

/** 初期値に選ぶ色どうしの色差 (ΔE) の下限 */
const PICK_DE = 20;
/**
 * 選んだ 2 色を (sRGB で) 結ぶ線分にこれより近い色 (0-255 の距離) は、2 色の境目のぼかし (混ざった色) とみなして選ばない。
 * 縮小やアンチエイリアスの混ざった色は、sRGB の値の内分になるため。
 */
const BLEND_RGB = 12;

/** 色 x ({rgb}) が、選んだ色のどれか 2 つを sRGB で結ぶ線分の近くにあるか */
function isBlend(x, picks) {
  const p = x.rgb;
  for (let i = 0; i < picks.length; i++) {
    for (let j = i + 1; j < picks.length; j++) {
      const a = picks[i].rgb, b = picks[j].rgb;
      const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const len2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
      if (len2 === 0) continue;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / len2));
      const d2 = (p[0] - a[0] - t * ab[0]) ** 2 + (p[1] - a[1] - t * ab[1]) ** 2 + (p[2] - a[2] - t * ab[2]) ** 2;
      if (d2 < BLEND_RGB * BLEND_RGB) return true;
    }
  }
  return false;
}

/**
 * 色の表 [{key, rgb, count}] (count は重み。画素の数や面積) を n 色以下に減らす。'#RRGGBB' の配列 (実在の色)。
 * n 色以下ならそのまま。多ければ k-means (Lab) で減らす。初期値は「多い色から順に、選んだ色と色差 (ΔE) が
 * PICK_DE より離れていて、選んだ 2 色の間の色 (境目のぼかし) でもない色を選ぶ」(ロゴのような、はっきりした色に
 * 縁のぼかしの色が混ざる画像で、ぼかしの色を選ばない)。そうした色が n 色に満たなければ、n 色より少なくなる。
 * 乱数は使わない (同じ入力から必ず同じ結果)。
 */
export function reduceColors(colors, n) {
  for (const c of colors) c.lab ??= rgbToLab(...c.rgb);
  let centers;
  if (colors.length <= n) centers = colors.map((c) => c.lab);
  else {
    const byCount = [...colors].sort((a, b) => b.count - a.count || a.key - b.key);
    const picks = [];
    for (const c of byCount) {
      if (picks.every((q) => labDist2(q.lab, c.lab) > PICK_DE * PICK_DE) && !isBlend(c, picks)) picks.push(c);
      if (picks.length === n) break;
    }
    centers = picks.map((c) => c.lab);
    for (let it = 0; it < 12; it++) {
      const groups = centers.map(() => []);
      for (const c of colors) groups[nearestIndex(c.lab, centers)].push(c);
      const next = groups.map((g, i) => meanLab(g) ?? centers[i]);
      const moved = next.some((c, i) => labDist2(c, centers[i]) > 1e-6);
      centers = next;
      if (!moved) break;
    }
    // 中心を、そのまとまりの中でいちばん多い実在の色にする (縁のぼかしの色ではなく、元の色が出る)
    const groups = centers.map(() => []);
    for (const c of colors) groups[nearestIndex(c.lab, centers)].push(c);
    centers = groups.filter((g) => g.length)
      .map((g) => g.reduce((a, b) => (b.count > a.count || (b.count === a.count && b.key < a.key) ? b : a)).lab);
  }
  // 中心 -> 実在の色 (16 進)
  const hexes = [];
  for (const lab of centers) {
    const c = closestActual(lab, colors);
    const hex = rgbToHex(...c.rgb);
    if (!hexes.includes(hex)) hexes.push(hex);
  }
  return hexes;
}

// ---------------------------------------------------------------- 縮小

/**
 * 面積平均で縮める (長い辺を maxSide 画素以下に)。色は不透明度で重みをつけて混ぜる (透明な画素の色が縁に滲まない)。
 * 縮めなくてよければ、そのまま返す。@returns {{rgba: Uint8Array, width, height}}
 */
export function downscaleRgba(rgba, w, h, maxSide) {
  if (w <= maxSide && h <= maxSide) return { rgba: Uint8Array.from(rgba), width: w, height: h };
  const s = maxSide / Math.max(w, h);
  const nw = Math.max(1, Math.round(w * s)), nh = Math.max(1, Math.round(h * s));
  const out = new Uint8Array(nw * nh * 4);
  const fx = w / nw, fy = h / nh;
  for (let ty = 0; ty < nh; ty++) {
    const y0 = ty * fy, y1 = y0 + fy;
    for (let tx = 0; tx < nw; tx++) {
      const x0 = tx * fx, x1 = x0 + fx;
      let r = 0, g = 0, b = 0, a = 0, area = 0;
      for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
        const wy = Math.min(y + 1, y1) - Math.max(y, y0);
        if (wy <= 0) continue;
        for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
          const wx = Math.min(x + 1, x1) - Math.max(x, x0);
          if (wx <= 0) continue;
          const wgt = wx * wy, o = (y * w + x) * 4, al = rgba[o + 3] * wgt;
          r += rgba[o] * al; g += rgba[o + 1] * al; b += rgba[o + 2] * al; a += al; area += wgt;
        }
      }
      const o = (ty * nw + tx) * 4;
      if (a > 0) { out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a); }
      out[o + 3] = Math.round(a / area);
    }
  }
  return { rgba: out, width: nw, height: nh };
}
