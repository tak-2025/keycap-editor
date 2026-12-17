/**
 * キーのグループ (純粋関数。DOM にも state にも触らない。node のテストから使う)。
 * グループ: { id, name, color, keys: [キーの添字], base: 基準のキーの添字 (keys に入っている), flips: { [添字]: { lr?: true, tb?: true } } }
 *   color は CSS の変数名 ('--group-1' など。テーマで変わる) か '#RRGGBB' (利用者が選んだ色)。
 *   flips は「基準のキーに対して」反転のあるキーだけ入れる。基準のキー自身は反転なし (flips に入れない)。
 *   lr = 左右反転 (左右チルト tilt_y の符号を逆にして配る)、tb = 上下反転 (前後チルト tilt_x)。
 * 1 つのキーは 1 つのグループにだけ入る。groups は書き換えず、新しい配列を返す。
 */
import { keyCorners } from '../features/key-select/geometry.js';

export const GROUP_PALETTE = ['--group-1', '--group-2', '--group-3', '--group-4', '--group-5', '--group-6'];

const copy = (g) => ({
  ...g,
  keys: [...g.keys],
  flips: Object.fromEntries(Object.entries(g.flips ?? {}).map(([k, v]) => [k, { ...v }])),
});

/** キー idx の入っているグループの添字 (なければ -1) */
export function groupIndexOf(groups, idx) {
  return groups.findIndex(g => g.keys.includes(idx));
}

/** キー idx の反転 { lr, tb } (グループ外・反転なしは両方 false) */
export function flipOf(groups, idx) {
  const g = groups[groupIndexOf(groups, idx)];
  const f = g?.flips?.[idx];
  return { lr: !!f?.lr, tb: !!f?.tb };
}

/** indices のキーをすべてのグループから外す (空になったグループは消える。基準のキーが抜けたら先頭のキーが基準) */
export function removeKeys(groups, indices) {
  const set = new Set(indices);
  return groups.map(copy).map(g => {
    g.keys = g.keys.filter(k => !set.has(k));
    for (const k of set) delete g.flips[k];
    if (g.keys.length && !g.keys.includes(g.base)) return rebase(g, g.keys[0]);
    return g;
  }).filter(g => g.keys.length > 0);
}

/** 基準を newBase に付け替えた新しいグループ。各キーのフラグを新しい基準からの相対にする (キーの形は変えない) */
function rebase(g, newBase) {
  const c = copy(g);
  const nb = c.flips[newBase] ?? {};
  const out = {};
  for (const k of c.keys) {
    if (k === newBase) continue;
    const f = c.flips[k] ?? {};
    const lr = !!f.lr !== !!nb.lr, tb = !!f.tb !== !!nb.tb;
    if (lr || tb) out[k] = { ...(lr ? { lr: true } : {}), ...(tb ? { tb: true } : {}) };
  }
  c.base = newBase;
  c.flips = out;
  return c;
}

/** グループ id の基準のキーを idx に変える。各キーのフラグは新しい基準からの相対に直る (チルトの値は変えない) */
export function setBase(groups, id, idx) {
  return groups.map(g => (g.id === id && g.keys.includes(idx) && g.base !== idx ? rebase(g, idx) : g));
}

const nextId = (groups) => groups.reduce((m, g) => Math.max(m, g.id), 0) + 1;
const sortedUnique = (indices) => [...new Set(indices)].sort((a, b) => a - b);

/**
 * 新しいグループを作る。入れるキーは元のグループから外れる。flips は { [添字]: {lr,tb} } (基準に対して)。
 * 基準のキー = base の指定、なければ indices の最初のキー (最初に選んだキー)。
 */
export function createGroup(groups, indices, { name, color, flips = {}, base } = {}) {
  const keys = sortedUnique(indices);
  if (!keys.length) return groups;
  const id = nextId(groups);
  const rest = removeKeys(groups, keys);
  const b = base != null && keys.includes(base) ? base : indices[0];
  const fl = {};
  for (const k of keys) {
    if (k !== b && (flips[k]?.lr || flips[k]?.tb)) fl[k] = { ...(flips[k].lr ? { lr: true } : {}), ...(flips[k].tb ? { tb: true } : {}) };
  }
  return [...rest, {
    id, name: name || `グループ ${id}`, color: color || GROUP_PALETTE[(id - 1) % GROUP_PALETTE.length], keys, base: b, flips: fl,
  }];
}

/** 既存のグループ (id) にキーを足す。元のグループからは外れる */
export function addKeys(groups, id, indices) {
  const target = groups.find(g => g.id === id);
  if (!target) return groups;
  const incoming = indices.filter(i => !target.keys.includes(i));
  const rest = removeKeys(groups, incoming);   // 入るキーだけを、ほかのグループから外す (target の反転は残す)
  return rest.map(g => (g.id === id ? { ...copy(g), keys: sortedUnique([...g.keys, ...incoming]) } : g));
}

/** 値 (name / color) を変える */
export function updateGroup(groups, id, patch) {
  return groups.map(g => (g.id === id ? { ...copy(g), ...patch } : g));
}

export function deleteGroup(groups, id) {
  return groups.filter(g => g.id !== id);
}

/** キー idx の反転フラグを変える (which: 'lr' | 'tb')。グループ外・基準のキーなら何もしない */
export function setFlip(groups, idx, which, value) {
  const gi = groupIndexOf(groups, idx);
  if (gi < 0 || groups[gi].base === idx) return groups;
  return groups.map((g, i) => {
    if (i !== gi) return g;
    const c = copy(g);
    const f = { ...(c.flips[idx] ?? {}), [which]: !!value };
    if (!f.lr) delete f.lr;
    if (!f.tb) delete f.tb;
    if (f.lr || f.tb) c.flips[idx] = f; else delete c.flips[idx];
    return c;
  });
}

/** キーの中心 X (U)。回転したキーは、回転後の 4 隅の平均 */
export function keyCenterX(key) {
  const pts = keyCorners(key);
  return pts.reduce((s, p) => s + p[0], 0) / pts.length;
}

/**
 * 左右の半分で分ける。中央 = 全キーの中心 X の最小と最大の中間。
 * 中心が中央より右 (厳密に大きい) のキーが右、それ以外 (中央ちょうどを含む) が左。左右どちらかが空なら null。
 */
export function splitHalves(keys) {
  if (keys.length < 2) return null;
  const cx = keys.map(keyCenterX);
  const mid = (Math.min(...cx) + Math.max(...cx)) / 2;
  const left = [], right = [];
  cx.forEach((x, i) => (x > mid + 1e-9 ? right : left).push(i));
  if (!left.length || !right.length) return null;
  return { mid, left, right };
}

/**
 * 左右の半分で分けて、1 つのグループ「左右」にする (今のグループは置き換える)。
 * 基準 = 左手のキーのうち、キーの順 (添字) で最初のキー。右手のキーには左右反転を付ける。
 */
export function groupsFromSplit(keys) {
  const sp = splitHalves(keys);
  if (!sp) return null;
  const flips = Object.fromEntries(sp.right.map(i => [i, { lr: true }]));
  const groups = createGroup([], [...sp.left, ...sp.right], { name: '左右', flips, base: Math.min(...sp.left) });
  return { groups, mid: sp.mid };
}

/**
 * 選択から、連動の相手を決める。selected は選択の順に並んだ添字の配列。
 *  - グループのキーを選んでいない: { kind: 'none' }
 *  - 選んだキーが入っているグループが 1 つ (グループ外のキーが混ざっていてもよい): { kind: 'single', group, src }
 *      src = 選んだグループのキーのうち最後のもの (パネルに出ているのはこのキーの値)
 *  - 2 つ以上のグループにまたがる: { kind: 'multi' } (選んだキーにだけ反映し、グループには連動させない)
 */
export function linkFor(groups, selected) {
  const touched = new Map();
  for (const i of selected) {
    const gi = groupIndexOf(groups, i);
    if (gi >= 0) touched.set(groups[gi].id, i);
  }
  if (touched.size === 0) return { kind: 'none' };
  if (touched.size > 1) return { kind: 'multi' };
  const [[id, src]] = [...touched];
  return { kind: 'single', group: groups.find(g => g.id === id), src };
}

/** 保存用 (プロジェクトの JSON) */
export function serializeGroups(groups) {
  return groups.map(g => ({ id: g.id, name: g.name, color: g.color, keys: [...g.keys], base: g.base, flips: copy(g).flips }));
}

/**
 * 古い形式 (version 4 以前) の pair: 同じ pair のグループを 1 つにまとめる (名前は「A / B」、キーと反転は合わせる)。
 * まとめたグループには base がないので、normalizeGroups が先頭のキーを基準にして反転を付け直す。
 */
function mergePairs(raw) {
  const out = [];
  const byPair = new Map();
  for (const g of raw) {
    if (!g || !Array.isArray(g.keys)) continue;
    if (typeof g.pair !== 'string' || !g.pair) { out.push(g); continue; }
    const m = byPair.get(g.pair);
    if (!m) {
      const first = { id: g.id, name: g.name, color: g.color, keys: [...g.keys], flips: { ...(g.flips ?? {}) } };
      byPair.set(g.pair, first);
      out.push(first);
    } else {
      m.keys.push(...g.keys);
      Object.assign(m.flips, g.flips ?? {});
      if (typeof m.name === 'string' && typeof g.name === 'string') m.name = `${m.name} / ${g.name}`;
    }
  }
  return out;
}

/**
 * 読み込み用。古いプロジェクト (groups なし) や壊れた値は「グループなし」。キー数の範囲外・重複するキーは捨てる。
 * base がない (version 4 以前) ときは、先頭のキーを基準にして、反転のフラグを基準からの相対に直す
 * (旧: 「フラグが違うときだけ逆」なので、基準をどれにしても連動の結果は同じ)。pair は 1 つのグループに統合する。
 */
export function normalizeGroups(raw, keyCount) {
  if (!Array.isArray(raw)) return [];
  const used = new Set();
  const out = [];
  let lastId = 0;
  for (const g of mergePairs(raw)) {
    const keys = sortedUnique(g.keys.filter(k => Number.isInteger(k) && k >= 0 && k < keyCount && !used.has(k)));
    if (!keys.length) continue;
    keys.forEach(k => used.add(k));
    const flips = {};
    for (const k of keys) {
      const f = g.flips?.[k];
      if (f?.lr || f?.tb) flips[k] = { ...(f.lr ? { lr: true } : {}), ...(f.tb ? { tb: true } : {}) };
    }
    const id = Number.isInteger(g.id) && g.id > lastId ? g.id : lastId + 1;
    lastId = id;
    const okColor = typeof g.color === 'string' && (/^#[0-9a-fA-F]{6}$/.test(g.color) || GROUP_PALETTE.includes(g.color));
    const base = Number.isInteger(g.base) && keys.includes(g.base) ? g.base : keys[0];
    out.push(rebase({
      id,
      name: typeof g.name === 'string' && g.name ? g.name.slice(0, 40) : `グループ ${id}`,
      color: okColor ? g.color : GROUP_PALETTE[(id - 1) % GROUP_PALETTE.length],
      keys, base, flips,
    }, base));
  }
  return out;
}
