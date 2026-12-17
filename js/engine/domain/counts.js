/** 個数 (count) の展開と上限 (archive/backend/api/schemas.py の MAX_KEY_COUNT / MAX_PIECES / expand_counts) */

export const MAX_KEY_COUNT = 200;   // 1 つのキーの個数の上限
export const MAX_PIECES = 500;      // 個数を数えた、並べる総数の上限

/**
 * [[keyId, params, count], ...] を、個数ぶん並べた [[keyId, params], ...] にする。
 * 同じ params のオブジェクトを共有する。総数が MAX_PIECES を超えたら Error。
 */
export function expandCounts(keys) {
  const total = keys.reduce((s, [, , c]) => s + c, 0);
  if (total > MAX_PIECES) {
    throw new Error(`個数を数えた総数は ${MAX_PIECES} 個までです (今は ${total} 個)`);
  }
  const out = [];
  for (const [id, p, c] of keys) for (let i = 0; i < c; i++) out.push([id, p]);
  return out;
}
