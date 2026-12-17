/**
 * 画素の領域 (ラベルの格子) の輪郭を、画素の辺に沿った閉じた折れ線にする (純 JS)。
 *
 *   traceLabel(labels, w, h, k)  ラベル k の画素の輪郭 [[x, y], ...] の配列 (画素の角の座標。x 右、y 上、原点は左下)
 *
 * 向き: 領域の内側がいつも進む向きの左 (外周は反時計回り、穴は時計回り)。manifold の CrossSection にそのまま渡せる。
 * 斜めにだけ接する 2 つの画素 (市松の角) は、別々の輪郭として 1 点で接する (左に曲がる側を選ぶ)。
 * 同じ向きに続く辺の途中の点は除く (角の点だけ)。
 * 隣り合う 2 色の境界は、両方の輪郭で同じ点の列になる (向きは逆)。
 *
 *   straightenLoop(loop, tol)  traceLabel の輪郭の階段を直線にならす (輪郭の点の列 -> 点の列。向きは保つ。退化したら null)
 *     各辺の中点を結ぶ折れ線に置き換え (階段 -> 斜めの線)、Douglas-Peucker (閉じた輪郭用) で間引く。
 *     両隣の辺がどちらも 2 画素以上の角 (本物の直角) と、幅 1 画素の線・突起の先端の角は、角の点を残す。
 *     なるべくこのあとの CrossSection の開閉 (smooth) の前に呼ぶ。隣り合う色の境界は両側でほんの少しずれる
 *     (partitionRegions が重なり・すき間を作らない分け方をするので問題ない)。
 */

/**
 * @param {ArrayLike<number>} labels 長さ w*h (行は上から下)
 * @returns {number[][][]} 輪郭の配列
 */
export function traceLabel(labels, w, h, k) {
  const inside = (x, j) => x >= 0 && x < w && j >= 0 && j < h && labels[j * w + x] === k;
  // 有向の辺: 始点の格子点 -> [終点, ...]。格子点の番号 = Y * (w + 1) + X (Y は上向き: 行 j の下の辺は Y = h - j - 1)
  const W1 = w + 1;
  const out = new Map();   // 始点 -> [辺の番号]
  const ex0 = [], ey0 = [], ex1 = [], ey1 = [];
  const addEdge = (x0, y0, x1, y1) => {
    const id = ex0.length;
    ex0.push(x0); ey0.push(y0); ex1.push(x1); ey1.push(y1);
    const s = y0 * W1 + x0;
    const l = out.get(s);
    if (l) l.push(id); else out.set(s, [id]);
  };
  for (let j = 0; j < h; j++) {
    const yb = h - j - 1, yt = h - j;
    for (let x = 0; x < w; x++) {
      if (labels[j * w + x] !== k) continue;
      if (!inside(x, j + 1)) addEdge(x, yb, x + 1, yb);          // 下の辺 (左 -> 右)
      if (!inside(x + 1, j)) addEdge(x + 1, yb, x + 1, yt);      // 右の辺 (下 -> 上)
      if (!inside(x, j - 1)) addEdge(x + 1, yt, x, yt);          // 上の辺 (右 -> 左)
      if (!inside(x - 1, j)) addEdge(x, yt, x, yb);              // 左の辺 (上 -> 下)
    }
  }
  const used = new Uint8Array(ex0.length);
  const loops = [];
  for (let start = 0; start < ex0.length; start++) {
    if (used[start]) continue;
    const pts = [];
    let e = start;
    while (!used[e]) {
      used[e] = 1;
      pts.push([ex0[e], ey0[e]]);
      const cand = (out.get(ey1[e] * W1 + ex1[e]) ?? []).filter((c) => !used[c]);
      if (!cand.length) break;
      if (cand.length === 1) { e = cand[0]; continue; }
      // 分かれ道 (市松の角): 左に曲がる辺 (内側に沿う) を選ぶ
      const dx = ex1[e] - ex0[e], dy = ey1[e] - ey0[e];
      let pick = cand[0];
      for (const c of cand) {
        const cx = ex1[c] - ex0[c], cy = ey1[c] - ey0[c];
        if (dx * cy - dy * cx > 0) { pick = c; break; }
      }
      e = pick;
    }
    const loop = dropCollinear(pts);
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

/** 同じ向きに続く辺の途中の点を除く */
function dropCollinear(pts) {
  const n = pts.length;
  if (n < 3) return pts;
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (cross !== 0) out.push(b);
  }
  return out;
}

/** 輪郭の符号つき面積 (反時計回りが +) */
export function loopArea(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
}

/**
 * 小さなかたまりを消す (画素の段階で。輪郭にする前に、点の数を減らす)。
 * 4 近傍でつながった同じラベルの画素のかたまりのうち、画素の数が minPixels 未満のものを、まわりにいちばん多いラベルにする
 * (同じ数なら小さいラベル。-1 = 本体も 1 つのラベル)。開閉処理 (半径 a) で消えるかたまり (面積 < πa²) だけを消すので、
 * あとの CrossSection の開閉の結果はほとんど変わらず、速くなる。走査の順に処理するので、同じ入力から同じ結果。labels を書き換える。
 * @returns {number} 書き換えた画素の数
 */
export function despeckle(labels, w, h, minPixels) {
  if (!(minPixels > 1)) return 0;
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const comp = [];
  let changed = 0;
  for (let s = 0; s < w * h; s++) {
    if (seen[s]) continue;
    const k = labels[s];
    let top = 0;
    stack[top++] = s;
    seen[s] = 1;
    comp.length = 0;
    let big = false;
    while (top > 0) {
      const i = stack[--top];
      if (!big) comp.push(i);
      if (comp.length >= minPixels) big = true;
      const x = i % w, y = (i - x) / w;
      if (x > 0 && !seen[i - 1] && labels[i - 1] === k) { seen[i - 1] = 1; stack[top++] = i - 1; }
      if (x < w - 1 && !seen[i + 1] && labels[i + 1] === k) { seen[i + 1] = 1; stack[top++] = i + 1; }
      if (y > 0 && !seen[i - w] && labels[i - w] === k) { seen[i - w] = 1; stack[top++] = i - w; }
      if (y < h - 1 && !seen[i + w] && labels[i + w] === k) { seen[i + w] = 1; stack[top++] = i + w; }
    }
    if (big) continue;
    const votes = new Map();
    for (const i of comp) {
      const x = i % w, y = (i - x) / w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j >= 0 && labels[j] !== k) votes.set(labels[j], (votes.get(labels[j]) ?? 0) + 1);
      }
    }
    if (!votes.size) continue;   // 画像全体が 1 つのかたまり
    let best = null, bc = -1;
    for (const [l, c] of votes) if (c > bc || (c === bc && l < best)) { bc = c; best = l; }
    for (const i of comp) labels[i] = best;
    changed += comp.length;
  }
  return changed;
}

/** ならしたあとに残す、元の輪郭からの最大のずれ (画素)。階段の段差の半分 (0.5 画素) なので、段ごとのこぶは消え、斜めの縁は 1 本にまとまる */
export const STRAIGHTEN_TOL = 0.5;
/** 角の点を残す、両隣の辺の長さの下限 (画素)。これ以上の辺どうしの角は文字・図形の本物の角として丸めない */
const CORNER_MIN_EDGE = 2;

function distToSeg(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** pts[i..j] (i < j、両端は残す) の間を Douglas-Peucker で間引き、残す点の印を keep に付ける */
function dpRange(pts, i, j, tol, keep) {
  const stack = [[i, j]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let worst = -1, wd = tol;
    for (let k = a + 1; k < b; k++) {
      const d = distToSeg(pts[k], pts[a], pts[b]);
      if (d > wd) { wd = d; worst = k; }
    }
    if (worst >= 0) { keep[worst] = 1; stack.push([a, worst], [worst, b]); }
  }
}

/**
 * 輪郭の階段を直線にならす。
 * @param {number[][]} loop traceLabel の輪郭 (角の点だけ)
 * @param {number} tol 許容誤差 (画素)
 * @returns {number[][] | null} 向きは元と同じ。点が 3 未満・面積がほぼ 0・向きが変わったら null
 */
export function straightenLoop(loop, tol = STRAIGHTEN_TOL) {
  const n = loop.length;
  if (n < 3) return null;
  const len = (i) => Math.abs(loop[(i + 1) % n][0] - loop[i][0]) + Math.abs(loop[(i + 1) % n][1] - loop[i][1]);
  const turn = (i) => {
    const a = loop[(i + n - 1) % n], b = loop[i], c = loop[(i + 1) % n];
    return Math.sign((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]));
  };
  // 角として残す頂点: (1) 両隣の辺が長い、(2) 長い辺と短い辺 (1 画素) の角で、短い辺の反対側の角も同じ向きに曲がる
  // (= 幅 1 画素の線の先端・突起。階段の段は凸と凹が交互なので当てはまらない。幅 1 画素の線が痩せて消えるのを防ぐ)
  const isCorner = (i) => {
    const prev = (i + n - 1) % n;
    const lp = len(prev), li = len(i);
    if (lp >= CORNER_MIN_EDGE && li >= CORNER_MIN_EDGE) return true;
    if (lp < CORNER_MIN_EDGE && li >= CORNER_MIN_EDGE) return turn(prev) === turn(i);
    if (li < CORNER_MIN_EDGE && lp >= CORNER_MIN_EDGE) return turn((i + 1) % n) === turn(i);
    return false;
  };
  // 辺 i (loop[i] -> loop[i+1]) の中点を順に並べる。頂点 i (辺 i-1 と辺 i の間) が本物の角なら、その点を間に入れる
  const pts = [];
  for (let i = 0; i < n; i++) {
    const prev = (i + n - 1) % n;
    if (isCorner(i)) pts.push(loop[i]);
    const a = loop[i], b = loop[(i + 1) % n];
    pts.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  }
  const m = pts.length;
  if (m < 3) return null;
  // 閉じた輪郭の Douglas-Peucker: 点 0 と、そこからいちばん遠い点を固定して、2 本の弧をそれぞれ間引く
  let far = 0, fd = -1;
  for (let i = 1; i < m; i++) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > fd) { fd = d; far = i; }
  }
  const keep = new Uint8Array(m);
  keep[0] = 1; keep[far] = 1;
  dpRange(pts, 0, far, tol, keep);
  const second = pts.slice(far).concat([pts[0]]);
  const keep2 = new Uint8Array(second.length);
  keep2[0] = 1; keep2[second.length - 1] = 1;
  dpRange(second, 0, second.length - 1, tol, keep2);
  const out = [];
  for (let i = 0; i < far; i++) if (keep[i]) out.push(pts[i]);
  for (let i = 0; i < second.length - 1; i++) if (keep2[i]) out.push(second[i]);
  if (out.length < 3) return null;
  const a0 = loopArea(loop), a1 = loopArea(out);
  if (Math.abs(a1) < 1e-3 || Math.sign(a1) !== Math.sign(a0)) return null;
  return out;
}
