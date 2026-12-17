// 刻印のフォント: 読み込み・検査・登録・文字列 -> 2D の輪郭 (純 JS。manifold-3d には依存しない)
//
// 旧版の archive/backend/geometry/fontinfo.py (TTF / OTF の検査) と fontreg.py (一覧とユーザーのフォント)、
// legend.py の 2D の部分 (字ごとのフォント切り替え・文字列の輪郭) を移した。
// 3D (押し出し・ブーリアン) は legend.js の担当。ここの出力 { polygons, fillRule, bbox } は
// manifold-3d の new CrossSection(polygons, fillRule) にそのまま渡せる。
//
// 座標: mm、x は右、y は上 (奥)。文字列の原点は、CadQuery の text(halign="center", valign="center") と同じ
//   (x は送り幅の合計の中心、y は行の中心 = (ascender + descender) / 2)。大きさ size は em の高さ (CadQuery の fontsize と同じ)。
import * as opentypeNs from '../../../vendor/opentype.js/opentype.mjs';   // Worker でも読めるように相対パス (vendor/sync.mjs)
import { LegendDepthError } from './errors.js';

// vendor の opentype.mjs は名前付きで export する (default しかない読み方にも対応しておく)
const opentype = opentypeNs.parse ? opentypeNs : opentypeNs.default;

export const MAX_GLYPH_SET = 70000;
export const MAX_CMAP_STEPS = 0x110000;
export const MAX_CODEPOINT = 0x10FFFF;
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_USER_FONTS = 50;
export const USER_ID_RE = /^u_[0-9a-f]{16}$/;
export const FONT_ID_RE = /^[a-z0-9_]{1,40}$/;
/** ベジェ曲線を折れ線にするときの最大の誤差 (mm) */
export const CURVE_TOLERANCE_MM = 0.03;
/** 折れ線の誤差として受け付ける最小 (これより細かいと点が増えすぎる) */
export const MIN_CURVE_TOLERANCE_MM = 0.001;
/** 曲線 1 本を折れ線にするときの分割数の上限 (壊れた・悪意のあるフォントで、極端に長い制御点の曲線に点を使い切らせない) */
export const MAX_CURVE_SEGMENTS = 64;
/** 1 行 (刻印の文字列全体) の輪郭の点の数の上限。日本語 12 字・30mm でも数万点に収まる */
export const MAX_LINE_VERTICES = 100_000;
/** 刻印の文字の大きさの範囲 (mm)。旧版の API のスキーマ legend_size_mm (ge=1.0, le=30.0) と同じ */
export const MIN_LEGEND_SIZE_MM = 1.0;
export const MAX_LEGEND_SIZE_MM = 30.0;
// 字ごとにフォントを替えるときの、続きの字との間 / 空白の幅 (大きさに対する比)
export const RUN_GAP = 0.10;
export const SPACE_ADVANCE = 0.30;
/**
 * auto で、非 ASCII (パレットの記号以外) を含むときに使う日本語フォント。旧版は OS の IPA ゴシック (ブラウザでは使えない)。
 * 代わりに同梱の BIZ UDゴシック (OFL-1.1) を使う: IPA ゴシックと同じ素直なゴシック体で、かなも等幅。同梱なのでオフラインでも刻める
 * (前は google/fonts から実行時に取る丸ゴシックで、オフラインでは日本語が欠け字になった)。
 */
export const AUTO_CJK_FONT = 'biz_udgothic';

export class FontError extends Error {
  constructor(message) { super(message); this.name = 'FontError'; }
}
export class UploadError extends Error {
  constructor(message) { super(message); this.name = 'UploadError'; }
}
/** 選んだフォントで刻印の文字を作れない (壊れたフォントなど) */
export class LegendFontError extends LegendDepthError {
  constructor(message) { super(message); this.name = 'LegendFontError'; }
}

// ---------------------------------------------------------------- TTF / OTF の最小の読み取り (fontinfo.py)

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new FontError('フォントのデータが不正です');
}

/** 先頭のバイト列から 'ttf' / 'otf' を返す。それ以外は null */
export function sniff(data) {
  const b = toBytes(data);
  if (b.length < 4) return null;
  const h = (b[0] << 24 | b[1] << 16 | b[2] << 8 | b[3]) >>> 0;
  if (h === 0x00010000 || h === 0x74727565) return 'ttf';   // 0x00010000 / 'true'
  if (h === 0x4F54544F) return 'otf';                       // 'OTTO'
  return null;
}

function view(b) { return new DataView(b.buffer, b.byteOffset, b.byteLength); }

export function readTables(data) {
  const b = toBytes(data);
  if (sniff(b) === null) throw new FontError('TTF / OTF ではありません');
  try {
    const v = view(b);
    const n = v.getUint16(4);
    if (n === 0 || n > 200) throw new FontError('表の数が不正です');
    const out = {};
    for (let i = 0; i < n; i++) {
      const o = 12 + 16 * i;
      const tag = String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
      const off = v.getUint32(o + 8);
      const ln = v.getUint32(o + 12);
      if (off + ln > b.length) throw new FontError('表がファイルの外にはみ出しています');
      out[tag] = [off, ln];
    }
    return out;
  } catch (e) {
    if (e instanceof FontError) throw e;
    throw new FontError('表の一覧を読めません');
  }
}

function utf16be(b, start, end) {
  let s = '';
  for (let i = start; i + 1 < end; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]);
  return s;
}

export function readName(data, t) {
  const b = toBytes(data);
  if (!t.name) return null;
  const [off] = t.name;
  try {
    const v = view(b);
    const count = v.getUint16(off + 2);
    const strOff = v.getUint16(off + 4);
    let best = null;
    for (let i = 0; i < count; i++) {
      const r = off + 6 + 12 * i;
      const pid = v.getUint16(r), lid = v.getUint16(r + 4), nid = v.getUint16(r + 6);
      const length = v.getUint16(r + 8), o = v.getUint16(r + 10);
      if (nid !== 1 && nid !== 4 && nid !== 16) continue;
      const a = off + strOff + o;
      let s;
      if (pid === 0 || pid === 3) s = utf16be(b, a, Math.min(a + length, b.length));
      else if (pid === 1) { s = ''; for (let k = a; k < Math.min(a + length, b.length); k++) s += String.fromCharCode(b[k]); }
      else continue;
      s = s.replace(/\u0000/g, '').trim();
      if (!s) continue;
      // 優先: 名前 ID 4 (フルネーム) > 16 > 1。Windows の英語を先に
      const rank = ({ 4: 0, 16: 1, 1: 2 })[nid] * 2 + (pid === 3 && lid === 0x409 ? 0 : 1);
      if (best === null || rank < best[0]) best = [rank, s];
    }
    return best ? best[1] : null;
  } catch {
    return null;
  }
}

/** cmap から、字を持つコードポイントの Set を作る。悪意のあるフォントで長く止まらないように、全サブテーブルを合わせた
 *  繰り返しの回数に上限 (MAX_CMAP_STEPS) を付ける。 */
export function readCmap(data, t) {
  const b = toBytes(data);
  if (!t.cmap) throw new FontError('cmap (字の対応表) がありません');
  const [off, ln] = t.cmap;
  const end = off + ln;
  const chars = new Set();
  let steps = 0;
  const spend = (n) => { steps += n; if (steps > MAX_CMAP_STEPS) throw new FontError('cmap が大きすぎます'); };
  try {
    const v = view(b);
    const n = v.getUint16(off + 2);
    if (4 + 8 * n > ln) throw new FontError('cmap の表がはみ出しています');
    const subs = [];
    for (let i = 0; i < n; i++) {
      const pid = v.getUint16(off + 4 + 8 * i), eid = v.getUint16(off + 6 + 8 * i), so = v.getUint32(off + 8 + 8 * i);
      if ((pid === 3 && (eid === 1 || eid === 10)) || pid === 0) {
        if (so >= ln) throw new FontError('cmap のサブテーブルが表の外を指しています');
        if (!subs.includes(off + so)) subs.push(off + so);   // 同じ場所を指すものは 1 回だけ読む
      }
    }
    for (const p of subs) {
      const fmt = v.getUint16(p);
      if (fmt === 4) {
        const segx2 = v.getUint16(p + 6);
        const seg = segx2 >> 1;
        // 旧版は + segx2 を余分に足していて、glyphIdArray が空の正しいフォント (Zen Maru Gothic) を拒否していた。4 本の配列 + 先頭 16 バイトが収まれば足りる
        if (p + 16 + 4 * segx2 > end) throw new FontError('cmap (format 4) が表の外にはみ出しています');
        spend(seg);
        const roBase = p + 16 + 3 * segx2;
        for (let k = 0; k < seg; k++) {
          const e = v.getUint16(p + 14 + 2 * k);
          const s = v.getUint16(p + 16 + segx2 + 2 * k);
          const d = v.getInt16(p + 16 + 2 * segx2 + 2 * k);
          const r = v.getUint16(roBase + 2 * k);
          if (s > e || s === 0xFFFF) continue;
          spend(e - s + 1);
          for (let c = s; c <= e; c++) {
            let g;
            if (r === 0) g = (c + d) & 0xFFFF;
            else {
              const gp = roBase + 2 * k + r + 2 * (c - s);
              if (gp + 2 > end) continue;
              g = v.getUint16(gp);
              if (g) g = (g + d) & 0xFFFF;
            }
            if (g) {
              chars.add(c);
              if (chars.size > MAX_GLYPH_SET) return chars;
            }
          }
        }
      } else if (fmt === 12) {
        const ngroups = v.getUint32(p + 12);
        if (ngroups > 100000) throw new FontError('cmap が大きすぎます');
        if (p + 16 + 12 * ngroups > end) throw new FontError('cmap (format 12) が表の外にはみ出しています');
        spend(ngroups);
        for (let gi = 0; gi < ngroups; gi++) {
          const q = p + 16 + 12 * gi;
          const s = v.getUint32(q), e = v.getUint32(q + 4), g = v.getUint32(q + 8);
          if (e < s) continue;
          if (e > MAX_CODEPOINT) throw new FontError('cmap の範囲が Unicode の外です');
          spend(e - s + 1);
          for (let c = s; c <= e; c++) {
            if (g + (c - s)) {
              chars.add(c);
              if (chars.size > MAX_GLYPH_SET) return chars;
            }
          }
        }
      }
    }
  } catch (e) {
    if (e instanceof FontError) throw e;
    throw new FontError('cmap を読めません');
  }
  return chars;
}

/** 'kern' 表の format 0 (横書き) の組 -> Map(left * 65536 + right -> 値)。なければ・壊れていれば null */
export function readKernPairs(data, t) {
  const b = toBytes(data);
  if (!t.kern) return null;
  try {
    const v = view(b);
    const [off, ln] = t.kern;
    const end = off + ln;
    if (v.getUint16(off) !== 0) return null;   // version 0 (Microsoft) だけ
    const n = v.getUint16(off + 2);
    const map = new Map();
    let p = off + 4;
    for (let i = 0; i < n && p + 14 <= end; i++) {
      const length = v.getUint16(p + 2);
      const coverage = v.getUint16(p + 4);
      const format = coverage >> 8, horizontal = coverage & 1;
      if (format === 0 && horizontal) {
        const np = v.getUint16(p + 6);
        for (let k = 0; k < np && p + 14 + 6 * k + 6 <= end; k++) {
          const q = p + 14 + 6 * k;
          const key = v.getUint16(q) * 65536 + v.getUint16(q + 2);
          map.set(key, (map.get(key) ?? 0) + v.getInt16(q + 4));
        }
      }
      if (length === 0) break;
      p += length;
    }
    return map;
  } catch {
    return null;
  }
}

/** @returns {{upm:number, ascender:number, descender:number, numHMetrics:number}} */
export function readMetrics(data, t) {
  const b = toBytes(data);
  for (const need of ['head', 'hhea', 'hmtx', 'maxp']) {
    if (!t[need]) throw new FontError(`${need} 表がありません`);
  }
  let upm, asc, desc, nh;
  try {
    const v = view(b);
    upm = v.getUint16(t.head[0] + 18);
    asc = v.getInt16(t.hhea[0] + 4);
    desc = v.getInt16(t.hhea[0] + 6);
    nh = v.getUint16(t.hhea[0] + 34);
  } catch {
    throw new FontError('head / hhea を読めません');
  }
  if (upm < 16 || upm > 16384 || nh === 0) throw new FontError('head / hhea の値が不正です');
  return { upm, ascender: asc, descender: desc, numHMetrics: nh };
}

/** アップロードの検査。読めて、字が 1 つ以上あり、輪郭 (glyf か CFF) があれば { name, kind, chars } */
export function inspectFont(data) {
  const b = toBytes(data);
  const kind = sniff(b);
  const t = readTables(b);
  if (!t.glyf && !t['CFF '] && !t.CFF2) throw new FontError('輪郭の表 (glyf / CFF) がありません');
  readMetrics(b, t);
  const chars = readCmap(b, t);
  if (chars.size === 0) throw new FontError('字が 1 つもありません');
  return { name: readName(b, t), kind, chars: chars.size };
}

// ---------------------------------------------------------------- 1 つのフォント

/** 読み込んだフォント。字を持つか / 行の高さ / 文字列の輪郭を返す */
export class FontFace {
  /** @param {ArrayBuffer|Uint8Array} data  @param {string} [id] */
  constructor(data, id = '') {
    const b = toBytes(data);
    this.id = id;
    this.kind = sniff(b);
    const t = readTables(b);
    const m = readMetrics(b, t);
    this.upm = m.upm;
    this.ascender = m.ascender;
    this.descender = m.descender;
    this.chars = readCmap(b, t);
    this.name = readName(b, t);
    this._bytes = b;
    this._tables = t;
    this._font = null;
    this._kern = undefined;
  }

  /** 旧 'kern' 表 (format 0, 横書き) の字の組ごとの間隔 (フォントの単位)。CadQuery (OpenCascade / FreeType) は GPOS の kern を使わず、この表だけを使う */
  kernValue(leftIndex, rightIndex) {
    if (this._kern === undefined) this._kern = readKernPairs(this._bytes, this._tables);
    return this._kern ? (this._kern.get(leftIndex * 65536 + rightIndex) ?? 0) : 0;
  }

  get font() {
    if (!this._font) {
      try {
        const copy = this._bytes.buffer.slice(this._bytes.byteOffset, this._bytes.byteOffset + this._bytes.byteLength);
        this._font = opentype.parse(copy);
      } catch (e) {
        throw new FontError(`フォントを読めません (${e.message})`);
      }
    }
    return this._font;
  }

  has(ch) {
    return this.chars.has(typeof ch === 'string' ? ch.codePointAt(0) : ch);
  }

  /** 行の中心の高さ (em を 1 とした比)。valign="center" の基準 */
  get lineCenter() { return (this.ascender + this.descender) / 2 / this.upm; }

  /** 1 つの字の { path: 折れ線の輪郭 (フォントの単位, y 上向き), advance (フォントの単位) } を返す。結果は覚えておく */
  glyph(ch) {
    this._glyphCache ??= new Map();
    let hit = this._glyphCache.get(ch);
    if (!hit) {
      const g = this.font.charToGlyph(ch);
      const p = g.getPath(0, 0, this.upm);   // 倍率 1 (フォントの単位)、y 下向き
      hit = { commands: p.commands, advance: g.advanceWidth ?? 0, index: g.index };
      if (this._glyphCache.size > 4096) this._glyphCache.clear();
      this._glyphCache.set(ch, hit);
    }
    return hit;
  }
}

// ---------------------------------------------------------------- ベジェ曲線 -> 折れ線

/** 点の数の上限を数える (1 行ぶん)。超えたら LegendFontError */
class VertexBudget {
  constructor(limit = MAX_LINE_VERTICES) { this.n = 0; this.limit = limit; }
  add(k) {
    this.n += k;
    if (this.n > this.limit) {
      throw new LegendFontError(`刻印の文字の輪郭の点が多すぎます (上限 ${this.limit} 点)。文字を短くするか、別のフォントを選んでください`);
    }
  }
}

/** 大きさ (mm) と誤差が有限で範囲内か。NaN / Infinity / 範囲外は LegendFontError */
function checkSize(size, tol) {
  if (!Number.isFinite(size) || size < MIN_LEGEND_SIZE_MM || size > MAX_LEGEND_SIZE_MM) {
    throw new LegendFontError(`刻印の大きさは ${MIN_LEGEND_SIZE_MM}〜${MAX_LEGEND_SIZE_MM}mm にしてください (${size})`);
  }
  if (!Number.isFinite(tol) || tol < MIN_CURVE_TOLERANCE_MM) {
    throw new LegendFontError(`曲線の誤差は ${MIN_CURVE_TOLERANCE_MM}mm 以上の有限の数にしてください (${tol})`);
  }
}

/** 曲線の分割数: 有限で 1〜MAX_CURVE_SEGMENTS (制御点が NaN でも 1) */
function segments(x) {
  return Number.isFinite(x) ? Math.min(MAX_CURVE_SEGMENTS, Math.max(1, Math.ceil(x))) : 1;
}

function flatten(commands, scale, ox, oy, tol, out, budget = new VertexBudget()) {
  let cur = null;
  let px = 0, py = 0;
  const X = (x) => x * scale + ox;
  const Y = (y) => -y * scale + oy;
  const push = (x, y) => {
    if (cur.length > budget.limit) budget.add(cur.length);   // 閉じない輪郭でも上限で止める
    const last = cur[cur.length - 1];
    if (!last || Math.abs(last[0] - x) > 1e-9 || Math.abs(last[1] - y) > 1e-9) cur.push([x, y]);
  };
  const close = () => {
    if (cur && cur.length > 1) {
      const a = cur[0], z = cur[cur.length - 1];
      if (Math.abs(a[0] - z[0]) < 1e-9 && Math.abs(a[1] - z[1]) < 1e-9) cur.pop();
    }
    if (cur && cur.length >= 3) { budget.add(cur.length); out.push(cur); }
    cur = null;
  };
  for (const c of commands) {
    if (c.type === 'M') {
      close();
      cur = [];
      px = c.x; py = c.y;
      push(X(px), Y(py));
    } else if (c.type === 'L') {
      cur ??= [];
      px = c.x; py = c.y;
      push(X(px), Y(py));
    } else if (c.type === 'Q') {
      cur ??= [[X(px), Y(py)]];
      const ddx = px - 2 * c.x1 + c.x, ddy = py - 2 * c.y1 + c.y;
      // 一様な分割 n 個での最大の誤差 <= |P0 - 2 P1 + P2| / (4 n^2)
      const n = segments(Math.sqrt(Math.hypot(ddx, ddy) * scale / (4 * tol)));
      for (let i = 1; i <= n; i++) {
        const t = i / n, u = 1 - t;
        push(X(u * u * px + 2 * u * t * c.x1 + t * t * c.x), Y(u * u * py + 2 * u * t * c.y1 + t * t * c.y));
      }
      px = c.x; py = c.y;
    } else if (c.type === 'C') {
      cur ??= [[X(px), Y(py)]];
      const m1 = Math.hypot(px - 2 * c.x1 + c.x2, py - 2 * c.y1 + c.y2);
      const m2 = Math.hypot(c.x1 - 2 * c.x2 + c.x, c.y1 - 2 * c.y2 + c.y);
      // 3 次ベジェ: 誤差 <= 3 max(|P0-2P1+P2|, |P1-2P2+P3|) / (4 n^2)
      const n = segments(Math.sqrt(3 * Math.max(m1, m2) * scale / (4 * tol)));
      for (let i = 1; i <= n; i++) {
        const t = i / n, u = 1 - t;
        const a = u * u * u, b = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t;
        push(X(a * px + b * c.x1 + d * c.x2 + e * c.x), Y(a * py + b * c.y1 + d * c.y2 + e * c.y));
      }
      px = c.x; py = c.y;
    } else if (c.type === 'Z') {
      close();
    }
  }
  close();
}

export function bboxOf(polygons) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const poly of polygons) {
    for (const [x, y] of poly) {
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  return x0 === Infinity ? [0, 0, 0, 0] : [x0, y0, x1, y1];
}

export function translatePolygons(polygons, dx, dy) {
  return polygons.map((p) => p.map(([x, y]) => [x + dx, y + dy]));
}

/** 多角形の符号つき面積 (反時計回りが正) */
export function signedArea(poly) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
}

// ---------------------------------------------------------------- 1 つのフォントでの文字列 -> 輪郭

/**
 * 1 つのフォントで文字列を 1 行に並べる。基準線が y = 0、最初の字の原点が x = 0。
 * @returns {{polygons:number[][][], advance:number}} advance = 送り幅の合計 (mm)
 */
export function layoutLine(face, text, size, tol = CURVE_TOLERANCE_MM, budget = new VertexBudget()) {
  checkSize(size, tol);
  const scale = size / face.upm;
  const polygons = [];
  let cursor = 0;
  try {
    let prev = null;
    for (const ch of text) {
      const g = face.glyph(ch);
      if (prev) cursor += face.kernValue(prev.index, g.index) * scale;
      flatten(g.commands, scale, cursor, 0, tol, polygons, budget);
      cursor += g.advance * scale;
      prev = g;
    }
  } catch (e) {
    if (e instanceof FontError || e instanceof LegendFontError) throw e;
    throw new LegendFontError(`フォントで刻印の文字を作れませんでした (${e.name})。別のフォントを選んでください`);
  }
  return { polygons, advance: cursor };
}

/**
 * 字ごとにフォントを替える区切りに分ける -> [[文字列, FontFace]]。
 * primary に字がある文字は primary。無い文字は、fallbacks のうち字を持つ最初のもの。どこにも無い文字は primary のまま (欠け字になる)。
 * 空白は直前の区切りに入れる。全部 primary なら 1 つだけ返す。
 */
export function splitFontRuns(text, primary, fallbacks = []) {
  if (!primary || !text) return [[text, primary]];
  const fbs = fallbacks.filter((f) => f !== primary);
  const runs = [];
  for (const ch of text) {
    let font;
    if (/\s/u.test(ch) || primary.has(ch)) font = (/\s/u.test(ch) && runs.length) ? runs[runs.length - 1][1] : primary;
    else font = fbs.find((f) => f.has(ch)) ?? primary;
    if (runs.length && runs[runs.length - 1][1] === font) runs[runs.length - 1][0] += ch;
    else runs.push([ch, font]);
  }
  return runs;
}

/** どのフォントにも字が無い文字 (欠け字になる) の一覧 */
export function missingChars(text, primary, fallbacks = []) {
  const out = [];
  for (const ch of text) {
    if (/\s/u.test(ch)) continue;
    if (primary?.has(ch) || fallbacks.some((f) => f.has(ch))) continue;
    if (!out.includes(ch)) out.push(ch);
  }
  return out;
}

/**
 * 文字列の輪郭 (天面の中心が原点、y 上向き、mm)。CadQuery の text(halign="center", valign="center") と同じ置き方。
 * 字がフォントに無いときは fallbacks のうち字を持つ最初のフォントで 1 字ずつ (区切りごとに) 刻む。
 * @returns {{polygons:number[][][], fillRule:'NonZero', bbox:number[], missing:string[]}}
 */
export function textOutline(text, primary, fallbacks, size, tol = CURVE_TOLERANCE_MM) {
  checkSize(size, tol);
  const runs = splitFontRuns(text, primary, fallbacks);
  const budget = new VertexBudget();   // 字ごとにフォントを替えても、1 行の合計で数える
  let polygons;
  if (runs.every(([, f]) => f === primary)) {
    const { polygons: pg, advance } = layoutLine(primary, text, size, tol, budget);
    polygons = translatePolygons(pg, -advance / 2, -primary.lineCenter * size);
  } else {
    polygons = mixedText(runs, primary, size, tol, budget);
  }
  return { polygons, fillRule: 'NonZero', bbox: bboxOf(polygons), missing: missingChars(text, primary, fallbacks) };
}

/** 字ごとにフォントを替えた文字。基準線を合わせ、左から並べて、全体を中心にそろえる。縦の位置は primary の行の中心に合わせる */
function mixedText(runs, primary, size, tol, budget) {
  const pieces = [];   // { polygons (基準線 y=0, 最初の字の原点 x=0), x0, x1 }
  let cursor = null;
  for (const [text, face] of runs) {
    if (!text.trim()) {
      if (cursor !== null) cursor += size * SPACE_ADVANCE;
      continue;
    }
    const { polygons } = layoutLine(face, text, size, tol, budget);
    const [x0, , x1] = bboxOf(polygons);
    if (cursor === null) cursor = x0;
    const dx = cursor - x0;
    pieces.push({ polygons, dx });
    cursor = x1 + dx + size * RUN_GAP;
  }
  if (!pieces.length) {
    const { polygons, advance } = layoutLine(primary, runs.map((r) => r[0]).join(''), size, tol, budget);
    return translatePolygons(polygons, -advance / 2, -primary.lineCenter * size);
  }
  const firstX0 = bboxOf(pieces[0].polygons)[0] + pieces[0].dx;
  const lastX1 = cursor - size * RUN_GAP;
  const cx = (firstX0 + lastX1) / 2;
  const dy = -primary.lineCenter * size;
  return pieces.flatMap((p) => translatePolygons(p.polygons, p.dx - cx, dy));
}

// ---------------------------------------------------------------- フォントの一覧と登録 (fontreg.py)

async function sha256Hex(bytes) {
  const d = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * ブラウザ用の既定の読み込み。同梱のフォントを assetsBase (fonts.json があるディレクトリの URL) から fetch する。
 */
export function urlLoader(assetsBase, fetchFn = (...a) => globalThis.fetch(...a)) {
  return async (entry) => {
    const r = await fetchFn(new URL(entry.file, assetsBase).href);
    if (!r.ok) throw new FontError(`フォント ${entry.id} を取得できません (HTTP ${r.status})`);
    return new Uint8Array(await r.arrayBuffer());
  };
}

/** fonts.json の一覧と、読み込んだフォント (同梱・ユーザーの追加) を持つ */
export class FontRegistry {
  /**
   * @param {object[]} manifest  fonts.json の fonts 配列
   * @param {{loadBytes:(entry:object)=>Promise<Uint8Array|ArrayBuffer>, paletteSymbols?:Iterable<string>}} opts
   */
  constructor(manifest, { loadBytes, paletteSymbols = [] } = {}) {
    this.manifest = manifest;
    this.loadBytes = loadBytes;
    this.paletteSymbols = new Set(paletteSymbols);
    this.faces = new Map();      // id -> FontFace
    this.userMeta = new Map();   // u_... -> { id, name }
    this._pending = new Map();
  }

  entry(id) { return this.manifest.find((e) => e.id === id) ?? null; }
  get(id) { return this.faces.get(id) ?? null; }
  isLoaded(id) { return this.faces.has(id); }

  /** 字が無いときの代わりのフォント (記号用) の id。順番どおりに探す */
  fallbackIds() { return this.manifest.filter((e) => e.fallback).map((e) => e.id); }
  /** 読み込み済みの代わりのフォント */
  fallbackFaces() { return this.fallbackIds().map((id) => this.get(id)).filter(Boolean); }

  /** ids を読み込む。失敗しても投げず、{ ok, failed } で返す (フォントのファイルを読めないことがある) */
  async ensure(ids) {
    const ok = [], failed = [];
    await Promise.all([...new Set(ids)].map(async (id) => {
      if (this.faces.has(id)) { ok.push(id); return; }
      const e = this.entry(id);
      if (!e || !this.loadBytes) { failed.push({ id, error: '読み込めないフォントです' }); return; }
      if (!this._pending.has(id)) {
        this._pending.set(id, (async () => {
          const bytes = await this.loadBytes(e);
          this.faces.set(id, new FontFace(bytes, id));
        })().finally(() => this._pending.delete(id)));
      }
      try { await this._pending.get(id); ok.push(id); } catch (err) { failed.push({ id, error: err.message }); }
    }));
    return { ok, failed };
  }

  /** 選べるフォント (代わりのフォントは含めない) */
  available() {
    const out = [];
    for (const e of this.manifest) {
      if (e.fallback) continue;
      out.push({ id: e.id, name: e.name, family: e.family, delivery: e.delivery, license: e.license,
        version: e.version, source: e.source, note: e.note, loaded: this.faces.has(e.id) });
    }
    for (const u of this.userMeta.values()) {
      out.push({ id: u.id, name: u.name, family: 'アップロード', delivery: 'user', license: null, version: null,
        source: null, note: 'ライセンスは使う人の責任です', loaded: true });
    }
    return out;
  }

  /** ユーザーが追加するフォント (ブラウザの中だけに置く)。同じ中身は同じ id (u_ + sha256 の先頭 16 桁)。UploadError は画面に出す */
  async addUserFont(data, filename = '') {
    const b = toBytes(data);
    if (b.length > MAX_UPLOAD_BYTES) throw new UploadError(`ファイルが大きすぎます (上限 ${MAX_UPLOAD_BYTES / 1024 / 1024}MB)`);
    if (sniff(b) === null) throw new UploadError('TTF か OTF のフォントを選んでください');
    let info;
    try { info = inspectFont(b); } catch (e) {
      if (e instanceof FontError) throw new UploadError(`フォントを読めません (${e.message})`);
      throw e;
    }
    const id = 'u_' + (await sha256Hex(b)).slice(0, 16);
    const base = String(filename || '').replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '');
    const name = (info.name || base || id).slice(0, 80);
    if (!this.faces.has(id)) {
      if (this.userMeta.size >= MAX_USER_FONTS) throw new UploadError(`アップロードできるフォントは ${MAX_USER_FONTS} 個までです。不要なものを消してください`);
      this.faces.set(id, new FontFace(b, id));
      this.userMeta.set(id, { id, name });
    }
    return { id, name: this.userMeta.get(id).name, family: 'アップロード', delivery: 'user', chars: info.chars };
  }

  /** ユーザーのフォントを消す (同梱のフォントは消せない)。消せたら true */
  deleteUserFont(id) {
    if (!USER_ID_RE.test(id) || !this.userMeta.has(id)) return false;
    this.userMeta.delete(id);
    this.faces.delete(id);
    return true;
  }

  _hasNonPalette(text) {
    return [...text].some((c) => c.codePointAt(0) > 127 && !this.paletteSymbols.has(c));
  }

  /**
   * legend_font (auto / fonts.json の id / u_...) と文字列から、使うフォントの id (主なもの) を決める。
   * auto: 非 ASCII (パレットの記号以外) を含むなら、同梱の日本語 (AUTO_CJK_FONT)、なければ dejavu。
   * 知らない id・消した id・読み込めない id は auto と同じ。
   */
  primaryId(fontId, text, { loadedOnly = false } = {}) {
    const usable = (id) => (loadedOnly ? this.faces.has(id) : (this.faces.has(id) || !!this.entry(id)));
    if (fontId && fontId !== 'auto' && usable(fontId)) return fontId;
    if (fontId === 'dejavu') return 'dejavu';
    if (this._hasNonPalette(text || '')) {
      if (usable(AUTO_CJK_FONT)) return AUTO_CJK_FONT;
    }
    return 'dejavu';
  }

  /** 刻印に必要なフォントの id (主なもの + 代わりのもの)。await registry.ensure(...) に渡してから輪郭を作る */
  requiredFontIds(fontId, text) {
    return [this.primaryId(fontId, text), ...this.fallbackIds()];
  }

  /** 読み込み済みのフォントから、使うフォントを返す { primary, fallbacks }。primary が読み込まれていなければ dejavu */
  resolve(fontId, text) {
    const id = this.primaryId(fontId, text, { loadedOnly: true });
    const primary = this.get(id) ?? this.get('dejavu');
    if (!primary) throw new LegendFontError('フォントを読み込んでいません (dejavu)');
    return { primary, fallbacks: this.fallbackFaces() };
  }
}
