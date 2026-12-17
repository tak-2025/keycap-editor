// 刻印に使う SVG (塗りつぶしの形) を読んで、輪郭 (折れ線) にする (旧 archive/backend/geometry/svg.py の移植。純 JS)
//
// SVG は信頼しない入力として扱う:
//   - 大きさ (バイト数)、要素の数、輪郭の数、点の数に上限がある。
//   - <!DOCTYPE> / <!ENTITY> は拒否する (実体の展開による膨張を使わせない。XML は自前の小さなパーサーで読み、実体は標準の 5 つと数字参照だけ)。
//   - <script> / <foreignObject> / <image> / <use> / <style> / on* 属性 / 外部への参照 (href) は拒否する。
//   - 読むのは path / rect / circle / ellipse / polygon だけ。stroke だけの図 (塗りがない) は、分かりやすいエラーにする。
// 塗りの規則は nonzero と evenodd の両方を扱う。曲線 (C/S/Q/T/A と circle/ellipse) は折れ線にする (旧版と同じ分割数)。

export const MAX_SVG_BYTES = 50_000;
export const MAX_ELEMENTS = 200;
export const MAX_CONTOURS = 120;
export const MAX_POINTS = 8000;
export const MAX_DEPTH = 24;
/** 曲線 1 本 (弧・ベジェ・円) を折れ線にするときの分割数の上限 (font.js の MAX_CURVE_SEGMENTS と同じ) */
export const MAX_CURVE_SEGMENTS = 64;

/** 数として読んだ値が有限か (1e999 は Infinity になる)。有限でなければ SvgError */
function finite(x, what) {
  if (!Number.isFinite(x)) throw new SvgError(`SVG の${what}に、有限でない数 (大きすぎる数など) があります`);
  return x;
}

/** SVG を刻印にできない (形式・安全・大きさ)。メッセージに直し方を入れる */
export class SvgError extends Error {
  constructor(message) { super(message); this.name = 'SvgError'; }
}

const BAD_TAGS = new Set(['script', 'foreignobject', 'image', 'use', 'style', 'iframe', 'object', 'embed', 'animate', 'set', 'animatemotion', 'animatetransform']);
const SHAPE_TAGS = new Set(['path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'line']);
const NUM_SRC = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?';
const NUM_G = new RegExp(NUM_SRC, 'g');
const NUM_Y = new RegExp(NUM_SRC, 'y');
const CMD_Y = /[MmLlHhVvCcSsQqTtAaZz]/y;

const localName = (name) => name.slice(name.lastIndexOf(':') + 1).toLowerCase();

class Budget {
  constructor() { this.points = 0; }
  add(n = 1) {
    this.points += n;
    if (this.points > MAX_POINTS) {
      throw new SvgError(`SVG の点が多すぎます (上限 ${MAX_POINTS} 点)。形を単純にするか、Inkscape の「パスを単純化」を使ってください`);
    }
  }
}

// ---------------------------------------------------------------- 小さな XML パーサー

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(s, where) {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);|&/g, (_m, e) => {
    if (e === undefined) throw new SvgError(`SVG を XML として読めません: & の使い方が不正です (${where})`);
    if (e[0] === '#') {
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!(cp > 0 && cp <= 0x10FFFF)) throw new SvgError(`SVG を XML として読めません: 不正な文字参照 (${where})`);
      return String.fromCodePoint(cp);
    }
    if (!(e in ENTITIES)) throw new SvgError(`SVG を XML として読めません: 未定義の実体 &${e}; (${where})`);
    return ENTITIES[e];
  });
}

/** @returns {{tag:string, attrs:Record<string,string>, children:object[]}} ルート要素 */
function parseXml(text) {
  const fail = (msg) => { throw new SvgError(`SVG を XML として読めません: ${msg}`); };
  let i = text.charCodeAt(0) === 0xFEFF ? 1 : 0;
  const n = text.length;
  const stack = [];
  let root = null;
  const ws = /\s/;
  const nameRe = /[A-Za-z_:][-A-Za-z0-9_:.]*/y;
  while (i < n) {
    if (text[i] !== '<') {
      const j = text.indexOf('<', i);
      const chunk = text.slice(i, j < 0 ? n : j);
      if (!stack.length) {
        if (chunk.trim()) fail('ルート要素の外に文字があります');
      } else if (chunk.includes('&')) decodeEntities(chunk, '本文');
      i = j < 0 ? n : j;
      continue;
    }
    if (text.startsWith('<!--', i)) {
      const j = text.indexOf('-->', i + 4);
      if (j < 0) fail('コメントが閉じていません');
      i = j + 3; continue;
    }
    if (text.startsWith('<![CDATA[', i)) {
      const j = text.indexOf(']]>', i + 9);
      if (j < 0 || !stack.length) fail('CDATA の位置が不正です');
      i = j + 3; continue;
    }
    if (text.startsWith('<?', i)) {
      const j = text.indexOf('?>', i + 2);
      if (j < 0) fail('処理命令が閉じていません');
      i = j + 2; continue;
    }
    if (text.startsWith('<!', i)) fail('<! の宣言は使えません');
    if (text[i + 1] === '/') {
      nameRe.lastIndex = i + 2;
      const m = nameRe.exec(text);
      if (!m) fail('閉じタグが不正です');
      let j = nameRe.lastIndex;
      while (j < n && ws.test(text[j])) j++;
      if (text[j] !== '>') fail('閉じタグが不正です');
      const top = stack.pop();
      if (!top || top.tag !== m[0]) fail(`閉じタグ </${m[0]}> が対応していません`);
      i = j + 1; continue;
    }
    // 開始タグ
    nameRe.lastIndex = i + 1;
    const m = nameRe.exec(text);
    if (!m) fail('タグの名前が不正です');
    const el = { tag: m[0], attrs: {}, children: [] };
    let j = nameRe.lastIndex;
    let selfClose = false;
    for (;;) {
      while (j < n && ws.test(text[j])) j++;
      if (j >= n) fail('タグが閉じていません');
      if (text[j] === '>') { j++; break; }
      if (text[j] === '/' && text[j + 1] === '>') { selfClose = true; j += 2; break; }
      nameRe.lastIndex = j;
      const a = nameRe.exec(text);
      if (!a) fail('属性の名前が不正です');
      j = nameRe.lastIndex;
      while (j < n && ws.test(text[j])) j++;
      if (text[j] !== '=') fail('属性に = がありません');
      j++;
      while (j < n && ws.test(text[j])) j++;
      const q = text[j];
      if (q !== '"' && q !== "'") fail('属性の値が引用符で囲まれていません');
      const k = text.indexOf(q, j + 1);
      if (k < 0) fail('属性の値が閉じていません');
      const raw = text.slice(j + 1, k);
      if (raw.includes('<')) fail('属性の値に < があります');
      if (a[0] in el.attrs) fail(`属性 ${a[0]} が重複しています`);
      el.attrs[a[0]] = decodeEntities(raw, a[0]);
      j = k + 1;
    }
    if (stack.length) stack[stack.length - 1].children.push(el);
    else if (root) fail('ルート要素が複数あります');
    else root = el;
    if (!selfClose) stack.push(el);
    i = j;
  }
  if (stack.length) fail(`<${stack[stack.length - 1].tag}> が閉じていません`);
  if (!root) fail('要素がありません');
  return root;
}

// ---------------------------------------------------------------- 行列 (a, b, c, d, e, f) : x' = a x + c y + e,  y' = b x + d y + f

const I = [1, 0, 0, 1, 0, 0];

function mul(m, n) {
  const [a1, b1, c1, d1, e1, f1] = m;
  const [a2, b2, c2, d2, e2, f2] = n;
  return [a1 * a2 + c1 * b2, b1 * a2 + d1 * b2, a1 * c2 + c1 * d2, b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1, b1 * e2 + d1 * f2 + f1];
}

const apply = (m, p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];

function parseTransform(text) {
  let m = I;
  for (const mt of (text || '').matchAll(/([a-zA-Z]+)\s*\(([^)]*)\)/g)) {
    const name = mt[1].toLowerCase();
    const args = mt[2];
    const v = (args.match(NUM_G) || []).map((x) => finite(Number(x), ' transform '));
    let t;
    if (name === 'matrix' && v.length === 6) t = v;
    else if (name === 'translate' && v.length) t = [1, 0, 0, 1, v[0], v.length > 1 ? v[1] : 0];
    else if (name === 'scale' && v.length) t = [v[0], 0, 0, v.length > 1 ? v[1] : v[0], 0, 0];
    else if (name === 'rotate' && v.length) {
      const r = v[0] * Math.PI / 180;
      const c = Math.cos(r), s = Math.sin(r);
      t = [c, s, -s, c, 0, 0];
      if (v.length >= 3) t = mul(mul([1, 0, 0, 1, v[1], v[2]], t), [1, 0, 0, 1, -v[1], -v[2]]);
    } else if (name === 'skewx' && v.length) t = [1, 0, Math.tan(v[0] * Math.PI / 180), 1, 0, 0];
    else if (name === 'skewy' && v.length) t = [1, Math.tan(v[0] * Math.PI / 180), 0, 1, 0, 0];
    else throw new SvgError(`SVG の transform を読めません: ${name}(${args.trim()})`);
    m = mul(m, t);
  }
  return m;
}

// ---------------------------------------------------------------- path

/** SVG の楕円弧 (終点の指定) を折れ線にする (p0 は含めず、p1 を含める) */
function arcPoints(p0, rx, ry, phiDeg, large, sweep, p1) {
  const [x1, y1] = p0, [x2, y2] = p1;
  if (x1 === x2 && y1 === y2) return [];
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (rx === 0 || ry === 0) return [p1];
  const phi = phiDeg * Math.PI / 180;
  const cp = Math.cos(phi), sp = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = cp * dx + sp * dy;
  const y1p = -sp * dx + cp * dy;
  const lam = x1p ** 2 / rx ** 2 + y1p ** 2 / ry ** 2;
  if (lam > 1) { const s = Math.sqrt(lam); rx *= s; ry *= s; }
  const num = rx ** 2 * ry ** 2 - rx ** 2 * y1p ** 2 - ry ** 2 * x1p ** 2;
  const den = rx ** 2 * y1p ** 2 + ry ** 2 * x1p ** 2;
  let k = den ? Math.sqrt(Math.max(0, num / den)) : 0;
  if (Boolean(large) === Boolean(sweep)) k = -k;
  const cxp = k * rx * y1p / ry;
  const cyp = -k * ry * x1p / rx;
  const cx = cp * cxp - sp * cyp + (x1 + x2) / 2;
  const cy = sp * cxp + cp * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const th1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dth = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dth > 0) dth -= 2 * Math.PI;
  else if (sweep && dth < 0) dth += 2 * Math.PI;
  const n = Math.min(MAX_CURVE_SEGMENTS, Math.max(2, Math.trunc(Math.abs(dth) / (10 * Math.PI / 180)) + 1));
  const pts = [];
  for (let i = 1; i <= n; i++) {
    const t = th1 + dth * i / n;
    const x = rx * Math.cos(t), y = ry * Math.sin(t);
    pts.push([cp * x - sp * y + cx, sp * x + cp * y + cy]);
  }
  pts[pts.length - 1] = p1;
  return pts;
}

function bezier(pts, n = 12) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    let q = pts;
    while (q.length > 1) q = q.slice(1).map((b, k) => [(1 - t) * q[k][0] + t * b[0], (1 - t) * q[k][1] + t * b[1]]);
    out.push(q[0]);
  }
  return out;
}

/** path の d を、部分パスのリスト [{points, closed}] にする (曲線は折れ線) */
function pathSubpaths(d, budget) {
  const tokens = [];
  let pos = 0;
  d = d || '';
  while (pos < d.length) {
    CMD_Y.lastIndex = pos;
    let m = CMD_Y.exec(d);
    if (m) { tokens.push(m[0]); pos = CMD_Y.lastIndex; continue; }
    NUM_Y.lastIndex = pos;
    m = NUM_Y.exec(d);
    if (m) { tokens.push(finite(Number(m[0]), ' path の d ')); pos = NUM_Y.lastIndex; continue; }
    if (' \t\r\n,'.includes(d[pos])) { pos++; continue; }
    throw new SvgError(`path の d に読めない文字があります: '${d[pos]}'`);
  }
  const subs = [];
  let cur = [];
  let start = [0, 0];
  let p = [0, 0];
  let lastC = null;   // 直前の曲線の制御点 (S/T 用)
  let lastCmd = '';
  let i = 0;
  let cmd = '';

  const need = (n) => {
    if (i + n > tokens.length || tokens.slice(i, i + n).some((t) => typeof t === 'string')) {
      throw new SvgError('path の d の引数が足りません');
    }
    const v = tokens.slice(i, i + n);
    i += n;
    return v;
  };
  const flush = (closed) => {
    if (cur.length >= 2) subs.push({ points: cur, closed });
    cur = [];
  };

  while (i < tokens.length) {
    if (typeof tokens[i] === 'string') {
      cmd = tokens[i];
      i += 1;
      if (cmd === 'Z' || cmd === 'z') {
        if (cur.length) flush(true);
        p = start;
        lastC = null;
        lastCmd = 'z';
        continue;
      }
    } else if (!cmd) {
      throw new SvgError('path の d が移動 (M) で始まっていません');
    } else if (cmd === 'Z' || cmd === 'z') {
      throw new SvgError('path の d の Z のあとに余分な数があります');   // 旧版はここで止まらなくなっていた
    }
    const rel = cmd === cmd.toLowerCase();
    const c = cmd.toUpperCase();
    const [ox, oy] = rel ? p : [0, 0];
    if (c === 'M') {
      const [x, y] = need(2);
      p = [ox + x, oy + y];
      if (cur.length) flush(false);
      start = p;
      cur = [p];
      cmd = rel ? 'l' : 'L';   // 続きの座標は直線
      budget.add();
      lastC = null;
    } else if (c === 'L' || c === 'H' || c === 'V') {
      let q;
      if (c === 'L') { const [x, y] = need(2); q = [ox + x, oy + y]; }
      else if (c === 'H') { const [x] = need(1); q = [ox + x, p[1]]; }
      else { const [y] = need(1); q = [p[0], oy + y]; }
      if (!cur.length) cur = [p];
      cur.push(q);
      p = q;
      budget.add();
      lastC = null;
    } else if (c === 'C') {
      const [x1, y1, x2, y2, x, y] = need(6);
      const c1 = [ox + x1, oy + y1], c2 = [ox + x2, oy + y2], q = [ox + x, oy + y];
      if (!cur.length) cur = [p];
      const seg = bezier([p, c1, c2, q]);
      budget.add(seg.length);
      cur.push(...seg);
      p = q; lastC = c2;
    } else if (c === 'S') {
      const [x2, y2, x, y] = need(4);
      const c1 = lastC && 'cs'.includes(lastCmd) ? [2 * p[0] - lastC[0], 2 * p[1] - lastC[1]] : p;
      const c2 = [ox + x2, oy + y2], q = [ox + x, oy + y];
      if (!cur.length) cur = [p];
      const seg = bezier([p, c1, c2, q]);
      budget.add(seg.length);
      cur.push(...seg);
      p = q; lastC = c2;
    } else if (c === 'Q') {
      const [x1, y1, x, y] = need(4);
      const c1 = [ox + x1, oy + y1], q = [ox + x, oy + y];
      if (!cur.length) cur = [p];
      const seg = bezier([p, c1, q]);
      budget.add(seg.length);
      cur.push(...seg);
      p = q; lastC = c1;
    } else if (c === 'T') {
      const [x, y] = need(2);
      const c1 = lastC && 'qt'.includes(lastCmd) ? [2 * p[0] - lastC[0], 2 * p[1] - lastC[1]] : p;
      const q = [ox + x, oy + y];
      if (!cur.length) cur = [p];
      const seg = bezier([p, c1, q]);
      budget.add(seg.length);
      cur.push(...seg);
      p = q; lastC = c1;
    } else if (c === 'A') {
      const [rx, ry, rot, large, sweep, x, y] = need(7);
      const q = [ox + x, oy + y];
      if (!cur.length) cur = [p];
      const seg = arcPoints(p, rx, ry, rot, large, sweep, q);
      budget.add(seg.length);
      cur.push(...seg);
      p = q; lastC = null;
    }
    lastCmd = c.toLowerCase();
  }
  if (cur.length) flush(false);
  return subs;
}

function ellipsePts(cx, cy, rx, ry, budget, n = 48) {
  budget.add(n);
  return Array.from({ length: n }, (_v, k) => [cx + rx * Math.cos(2 * Math.PI * k / n), cy + ry * Math.sin(2 * Math.PI * k / n)]);
}

function numAttr(el, name, dflt = 0) {
  const v = el.attrs[name];
  if (v === undefined || v.trim() === '') return dflt;
  NUM_Y.lastIndex = 0;
  const m = NUM_Y.exec(v.trim());
  if (!m) throw new SvgError(`${name}="${v}" を数値として読めません`);
  return finite(Number(m[0]), ` ${name} `);
}

function styleOf(el) {
  const out = { ...el.attrs };
  for (const part of (el.attrs.style || '').split(';')) {
    const k = part.indexOf(':');
    if (k >= 0) out[part.slice(0, k).trim().toLowerCase()] = part.slice(k + 1).trim();
  }
  return out;
}

// ---------------------------------------------------------------- 輪郭を塗りの規則で「足す / 穴」に分ける

export function area(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
}

/** 点 pt を polygon pts が何回まわるか (符号つき) */
function winding(pts, pt) {
  const [x, y] = pt;
  let w = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
    if (y1 <= y) {
      if (y2 > y && (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1) > 0) w += 1;
    } else if (y2 <= y && (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1) < 0) w -= 1;
  }
  return w;
}

function clean(pts) {
  const out = [];
  for (const p of pts) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) throw new SvgError('SVG の座標が有限の数になりません (transform の倍率が大きすぎるなど)');
    if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > 1e-9) out.push(p);
  }
  if (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 1e-9) out.pop();
  return out;
}

/** 閉じた輪郭 (点のリスト) の集まりを、塗りの規則で [[points, 'add' | 'hole']] にする。面積の大きい順 (外側から) */
export function resolveFill(contours, rule) {
  const polys = contours.map(clean).filter((c) => c.length >= 3 && Math.abs(area(c)) > 1e-9);
  if (polys.length > MAX_CONTOURS) throw new SvgError(`SVG の輪郭が多すぎます (上限 ${MAX_CONTOURS} 個)`);
  const out = [];
  polys.forEach((c, i) => {
    const s = area(c) > 0 ? 1 : -1;
    let wo = 0, n = 0;
    polys.forEach((o, j) => {
      if (j === i) return;
      const w = winding(o, c[0]);
      wo += w;
      if (w !== 0) n++;
    });
    let inF, outF;
    if (rule === 'evenodd') { inF = (n + 1) % 2 === 1; outF = n % 2 === 1; }
    else { inF = (wo + s) !== 0; outF = wo !== 0; }
    if (inF && !outF) out.push([c, 'add']);
    else if (outF && !inF) out.push([c, 'hole']);
  });
  out.sort((a, b) => Math.abs(area(b[0])) - Math.abs(area(a[0])));
  return out;
}

function shapeContours(el, tag, budget) {
  if (tag === 'path') return pathSubpaths(el.attrs.d, budget).map((s) => s.points);   // 塗りでは開いた部分パスも閉じて扱う
  if (tag === 'rect') {
    const x = numAttr(el, 'x'), y = numAttr(el, 'y'), w = numAttr(el, 'width'), h = numAttr(el, 'height');
    if (w <= 0 || h <= 0) return [];
    budget.add(4);
    return [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]];
  }
  if (tag === 'circle') {
    const r = numAttr(el, 'r');
    return r > 0 ? [ellipsePts(numAttr(el, 'cx'), numAttr(el, 'cy'), r, r, budget)] : [];
  }
  if (tag === 'ellipse') {
    const rx = numAttr(el, 'rx'), ry = numAttr(el, 'ry');
    return rx > 0 && ry > 0 ? [ellipsePts(numAttr(el, 'cx'), numAttr(el, 'cy'), rx, ry, budget)] : [];
  }
  if (tag === 'polygon') {
    const v = (el.attrs.points || '').match(NUM_G)?.map(Number) ?? [];
    const pts = [];
    for (let k = 0; k + 1 < v.length; k += 2) pts.push([v[k], v[k + 1]]);
    budget.add(pts.length);
    return [pts];
  }
  return [];
}

// ---------------------------------------------------------------- 読み込み

/**
 * SVG の文字列 -> 塗りの要素の一覧。各要素は [[points, 'add'|'hole'], ...] (SVG の座標。y は下向きのまま)。
 * 塗りの形がなければ SvgError。
 */
export function parseSvg(text) {
  return parseSvgFills(text).map((x) => x.ops);
}

/**
 * 色付きの SVG 用: parseSvg と同じ読み方で、要素ごとの塗りの色も返す。[{ops, fill}] (文書の順 = 塗り重ねる順)。
 * fill は SVG に書かれた塗りの値のまま (継承を反映。指定なしは 'black')。色にするのは parseSvgColor。
 */
export function parseSvgFills(text) {
  if (typeof text !== 'string' || !text.trim()) throw new SvgError('SVG が空です');
  const nbytes = new TextEncoder().encode(text).length;
  if (nbytes > MAX_SVG_BYTES) {
    throw new SvgError(`SVG が大きすぎます (${nbytes} バイト。上限 ${MAX_SVG_BYTES} バイト)。単純な形にして、余計なデータを消してください`);
  }
  const low = text.toLowerCase();
  if (low.includes('<!doctype') || low.includes('<!entity')) {
    throw new SvgError('SVG に DOCTYPE / ENTITY (外部実体) があります。安全のため読み込めません。それらを消して保存し直してください');
  }
  const root = parseXml(text);
  if (localName(root.tag) !== 'svg') throw new SvgError('SVG ではありません (ルートが <svg> ではありません)');

  const budget = new Budget();
  const elements = [];
  let strokeOnly = 0;
  let count = 0;

  const walk = (el, matrix, inherited, depth) => {
    if (depth > MAX_DEPTH) throw new SvgError('SVG の入れ子が深すぎます');
    const tag = localName(el.tag);
    if (BAD_TAGS.has(tag)) {
      throw new SvgError(`SVG に <${tag}> があります。スクリプト・外部の参照・スタイルシートは使えません。図形 (path など) だけにして保存し直してください`);
    }
    for (const [k, v] of Object.entries(el.attrs)) {
      const kl = localName(k);
      if (kl.startsWith('on')) throw new SvgError('SVG にイベント属性 (on...) があります。安全のため読み込めません');
      if (kl === 'href' && !v.trim().startsWith('#')) throw new SvgError('SVG に外部への参照 (href) があります。安全のため読み込めません');
      if (v.toLowerCase().includes('javascript:') || v.toLowerCase().replace(/ /g, '').includes('url(http')) {
        throw new SvgError('SVG に外部への参照があります。安全のため読み込めません');
      }
    }
    count += 1;
    if (count > MAX_ELEMENTS) throw new SvgError(`SVG の要素が多すぎます (上限 ${MAX_ELEMENTS} 個)`);
    const st = styleOf(el);
    const inh = { ...inherited };
    for (const key of ['fill', 'fill-rule', 'stroke', 'display']) if (key in st) inh[key] = st[key].trim();
    if (inh.display === 'none') return;
    const m = el.attrs.transform ? mul(matrix, parseTransform(el.attrs.transform)) : matrix;
    if (SHAPE_TAGS.has(tag)) {
      const fill = inh.fill ?? 'black';
      const stroke = inh.stroke ?? 'none';
      if (tag === 'line' || tag === 'polyline' || fill === 'none' || fill === 'transparent' || fill.startsWith('url(')) {
        if ((stroke !== 'none' && stroke !== '') || tag === 'line' || tag === 'polyline') strokeOnly += 1;
        return;
      }
      const contours = shapeContours(el, tag, budget);
      const tc = contours.map((c) => c.map((p) => apply(m, p)));
      const ops = resolveFill(tc, (inh['fill-rule'] ?? 'nonzero') === 'evenodd' ? 'evenodd' : 'nonzero');
      if (ops.length) elements.push({ ops, fill });
    }
    for (const child of el.children) walk(child, m, inh, depth + 1);
  };

  walk(root, I, {}, 0);
  if (!elements.length) {
    if (strokeOnly) {
      throw new SvgError('この SVG は線 (stroke) だけで、塗りつぶしの形がありません。線を「パスに変換」(Inkscape: パス > ストロークをパスへ) して、塗りつぶしにしてから読み込んでください');
    }
    throw new SvgError('SVG に塗りつぶしの形 (path / rect / circle / ellipse / polygon) がありません');
  }
  return elements;
}

/** 要素の一覧の外接の四角 [x0, y0, x1, y1] */
export function svgBbox(elements) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const el of elements) for (const [pts] of el) for (const [x, y] of pts) {
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

// ---------------------------------------------------------------- 塗りの色 (色付きの SVG の刻印用)

const NAMED_COLORS = {
  black: '000000', white: 'ffffff', red: 'ff0000', lime: '00ff00', green: '008000', blue: '0000ff', yellow: 'ffff00',
  cyan: '00ffff', aqua: '00ffff', magenta: 'ff00ff', fuchsia: 'ff00ff', gray: '808080', grey: '808080', silver: 'c0c0c0',
  maroon: '800000', olive: '808000', navy: '000080', purple: '800080', teal: '008080', orange: 'ffa500',
  pink: 'ffc0cb', brown: 'a52a2a', gold: 'ffd700', darkgray: 'a9a9a9', darkgrey: 'a9a9a9', lightgray: 'd3d3d3',
  lightgrey: 'd3d3d3', darkred: '8b0000', darkgreen: '006400', darkblue: '00008b', skyblue: '87ceeb',
  lightblue: 'add8e6', violet: 'ee82ee', indigo: '4b0082', crimson: 'dc143c', coral: 'ff7f50', tomato: 'ff6347',
  salmon: 'fa8072', khaki: 'f0e68c', beige: 'f5f5dc', ivory: 'fffff0', tan: 'd2b48c', chocolate: 'd2691e',
  turquoise: '40e0d0', orchid: 'da70d6', plum: 'dda0dd', lavender: 'e6e6fa', whitesmoke: 'f5f5f5', snow: 'fffafa',
  dimgray: '696969', dimgrey: '696969', slategray: '708090', slategrey: '708090', steelblue: '4682b4',
  royalblue: '4169e1', dodgerblue: '1e90ff', deepskyblue: '00bfff', forestgreen: '228b22', seagreen: '2e8b57',
  limegreen: '32cd32', yellowgreen: '9acd32', olivedrab: '6b8e23', darkorange: 'ff8c00', orangered: 'ff4500',
  firebrick: 'b22222', hotpink: 'ff69b4', deeppink: 'ff1493', midnightblue: '191970', darkviolet: '9400d3',
};

/**
 * SVG の塗りの値 -> [r, g, b] (0-255)。#rgb / #rrggbb / rgb(r, g, b) (% も可) / よく使う色の名前 / currentColor (黒)。
 * 読めなければ SvgError (どの値かを文言に入れる)。
 */
export function parseSvgColor(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === 'currentcolor') return [0, 0, 0];
  let hex = NAMED_COLORS[v] ?? null;
  if (!hex && /^#[0-9a-f]{6}$/.test(v)) hex = v.slice(1);
  if (!hex && /^#[0-9a-f]{3}$/.test(v)) hex = [...v.slice(1)].map((c) => c + c).join('');
  if (hex) return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
  const m = v.match(/^rgba?\(\s*([^,\s]+)\s*,?\s*([^,\s]+)\s*,?\s*([^,\s)]+)\s*(?:[,/]\s*[^)]*)?\)$/);
  if (m) {
    const ch = (s) => {
      const pct = s.endsWith('%');
      const n = Number(pct ? s.slice(0, -1) : s);
      if (!Number.isFinite(n)) return NaN;
      return Math.max(0, Math.min(255, Math.round(pct ? n * 255 / 100 : n)));
    };
    const rgb = [ch(m[1]), ch(m[2]), ch(m[3])];
    if (rgb.every(Number.isFinite)) return rgb;
  }
  throw new SvgError(`SVG の塗りの色 ${JSON.stringify(String(value))} を読めません。#RRGGBB の形の色にして保存し直してください`);
}
