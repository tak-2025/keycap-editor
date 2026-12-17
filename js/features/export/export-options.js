/** 出力の個数・セット数・ファイル名 (純粋関数。DOM に触らない)。
 *  実際の個数 = (個数の上書き ?? キーごとの個数) × セット数。 */
import { MAX_COUNT, MAX_PIECES } from '../../core/key-edit.js';

export const MAX_SETS = MAX_PIECES;
export const MAX_NAME_LEN = 100;

/** 入力欄の文字列 -> {value, error}。空は value=null (allowEmpty のとき)、そうでなければ 1。1〜max の整数だけ */
export function parseCountInput(raw, { max, allowEmpty }) {
  const s = String(raw ?? '').trim();
  if (s === '') return allowEmpty ? { value: null, error: '' } : { value: 1, error: '' };
  if (!/^\d+$/.test(s)) return { value: null, error: `1〜${max} の整数で入れてください` };
  const n = parseInt(s, 10);
  if (n < 1 || n > max) return { value: null, error: `1〜${max} の整数で入れてください` };
  return { value: n, error: '' };
}

export const parseQtyInput = (raw) => parseCountInput(raw, { max: MAX_COUNT, allowEmpty: true });
export const parseSetsInput = (raw) => parseCountInput(raw, { max: MAX_SETS, allowEmpty: false });

/** 各キーの実際の個数。base はキーごとの個数の配列、override は null (キーごとの設定) か整数 */
export const effectiveCounts = (base, override, sets) => base.map(c => (override ?? c) * sets);

export const sum = (a) => a.reduce((x, y) => x + y, 0);

/** 「合計 148 個（74 キー × 2 セット）」などの 1 行 */
export function totalLabel({ keys, pieces, override, sets, perKeyVaries }) {
  const parts = [override != null ? `${keys} キー × ${override} 個`
    : perKeyVaries ? `${keys} キー、個数はキーごとの設定` : `${keys} キー`];
  if (sets > 1) parts.push(`${sets} セット`);
  return `合計 ${pieces} 個（${parts.join(' × ')}）`;
}

// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;

/** 使えない文字 (\ / : * ? " < > | と制御文字) を _ に、前後の空白と末尾の . を削り、100 文字までにする。
 *  入力した拡張子 (.stl .3mf .zip) は外す (拡張子は自動で付ける)。空になったら '' */
export function sanitizeFileName(raw) {
  let s = String(raw ?? '').replace(BAD_CHARS, '_').trim();
  s = s.replace(/\.(stl|3mf|zip)$/i, '');
  return s.slice(0, MAX_NAME_LEN).replace(/[\s.]+$/, '');
}

/** ファイル名: 入力があればそれ、なければ既定の名前 (拡張子なし) + 拡張子 */
export const withExt = (base, defaultStem, ext) => `${base || defaultStem}.${ext}`;

/** ZIP の中の key_id (ファイル名は {入力した名前 or keycap}_{key_id}.stl。名前はエンジンが前に付ける)。個数が 2 以上なら末尾に「_x5」 */
export function zipKeyId(i, label, count) {
  const suffix = count > 1 ? `_x${count}` : '';
  return `${i}_${label}`.slice(0, 64 - suffix.length) + suffix;
}

/** counts で並べた元のキーの番号の配列 (配置の結果の番号 → 元のキー の対応用) */
export const expandByCounts = (indices, counts) => indices.flatMap((i, k) => Array(counts[k]).fill(i));
