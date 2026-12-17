/**
 * キーを足す・消す・個数 (純粋関数。DOM にも state にも触らない。node のテストから使う)。
 * 個数はキーごとの値 key.count (1〜MAX_COUNT。なければ 1)。形の設定ではないので keyParams には入れない。
 * プロジェクトには keys と一緒に保存される (古いプロジェクトは count がないので 1)。
 */
import { removeKeys } from './groups.js';

export const MAX_COUNT = 200;    // 1 つのキーの個数の上限 (engine/domain/counts.js の MAX_KEY_COUNT と同じ)
export const MAX_PIECES = 500;   // 個数を数えた総数の上限 (engine/domain/counts.js の MAX_PIECES と同じ)
export const ADD_SIZES_U = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.75, 6.25];   // 「キーを足す」で選べる横幅 (U)

/** 個数 (1〜MAX_COUNT の整数)。不正な値は 1 */
export function clampCount(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(MAX_COUNT, n);
}

export const keyCount = (key) => clampCount(key?.count ?? 1);

/** keys[indices] の個数を n にする (keys を書き換える。1 のときは項目ごと消してプロジェクトを小さく保つ) */
export function setCount(keys, indices, n) {
  const c = clampCount(n);
  for (const i of indices) {
    if (!keys[i]) continue;
    if (c === 1) delete keys[i].count;
    else keys[i].count = c;
  }
  return c;
}

/** indices のキーの個数の合計 (出力で並べる総数) */
export const totalPieces = (keys, indices) => indices.reduce((a, i) => a + keyCount(keys[i]), 0);

/** indices を個数ぶん繰り返した配列 (エンジンの expandCounts が個数を展開した並びと同じ。配置の結果の番号 → 元のキー の対応に使う) */
export function expandIndices(keys, indices) {
  return indices.flatMap(i => Array(keyCount(keys[i])).fill(i));
}

/** キーごとのファイル (ZIP) の key_id: 「{番号}_{ラベル}」(64 文字まで)。個数が 2 以上なら末尾に「_x5」 */
export function exportKeyId(i, label, count) {
  const suffix = count > 1 ? `_x${count}` : '';
  return `${i}_${label}`.slice(0, 64 - suffix.length) + suffix;
}

/** 幅 w (U) のキー (刻印文字は空)。x, y は U */
export function newKey(x, w, y = 0) {
  return {
    x, y, w, h: 1, x2: 0, y2: 0, w2: w, h2: 1,
    label: '', labels: [''],
    rotation_angle: 0, rotation_x: 0, rotation_y: 0,
    ghost: false, color: null, textColor: null, align: 4, fontSize: null, fontSize2: null, profile: null,
  };
}

/** 足すキーの位置: いちばん右のキーのすぐ右 (最後のキーと同じ高さ)。キーがなければ原点 */
export function nextKeyPosition(keys) {
  if (!keys.length) return { x: 0, y: 0 };
  return { x: Math.max(...keys.map(k => k.x + k.w)), y: keys[keys.length - 1].y };
}

export const MAX_SINGLE_KEYS = 100;   // 「単キー作成」で一度に作れるキーの数 (プレビューが重くならない範囲。出力の総数の上限 MAX_PIECES より小さい)
export const SINGLE_KEY_COLUMNS = 10; // 「単キー作成」で 1 行に並べる数 (これを超えると次の行に折り返す)

/** 「単キー作成」の個数の入力を調べる。戻り値: { ok: true, n } か { ok: false, error } */
export function parseSingleKeyCount(text) {
  const t = String(text ?? '').trim().replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  if (!/^\d+$/.test(t)) return { ok: false, error: `1〜${MAX_SINGLE_KEYS} の整数で入れてください` };
  const n = Number(t);
  if (n < 1 || n > MAX_SINGLE_KEYS) return { ok: false, error: `1〜${MAX_SINGLE_KEYS} の範囲で入れてください` };
  return { ok: true, n };
}

/** 1U のキー n 個を、左上から右へ並べ、SINGLE_KEY_COLUMNS 個ごとに折り返す。各キーは別々のオブジェクト */
export function singleKeyLayout(n) {
  return Array.from({ length: n }, (_, i) => newKey(i % SINGLE_KEY_COLUMNS, 1, Math.floor(i / SINGLE_KEY_COLUMNS)));
}

/**
 * キー indices を消したあとのグループ。グループから外し、あとのキーの番号を詰める。
 * (keys / keyParams / keyLabels の側は、呼び出し側が同じ indices を外す)
 */
export function groupsAfterRemove(groups, indices) {
  const gone = [...new Set(indices)].sort((a, b) => a - b);
  const shift = (i) => i - gone.filter(g => g < i).length;
  return removeKeys(groups, gone).map(g => ({
    ...g,
    keys: g.keys.map(shift),
    base: shift(g.base),
    flips: Object.fromEntries(Object.entries(g.flips ?? {}).map(([k, v]) => [shift(Number(k)), v])),
  }));
}
