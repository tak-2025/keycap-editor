/**
 * 「保存していない変更」の判定。
 * 保存の中身 (project/index.js が作る JSON) から、保存のたびに変わる値と、選択で変わる値を除いて文字列にし、
 * 最後に保存した (開いた・読み込んだ) ときのものと比べる。選択・プレビュー・テーマなど、保存に入らないものは変更にならない。
 */

/** 比べるときに除く項目: exported_at (保存のたびに変わる)、params (設定パネルの表示。選ぶキーで変わる。キーごとの値は key_params にある) */
const IGNORED = ['exported_at', 'params'];

/** 保存の中身 → 比べるための文字列 */
export function snapshotOf(data) {
  const copy = { ...data };
  for (const k of IGNORED) delete copy[k];
  return JSON.stringify(copy);
}

/**
 * 保存していない変更があるか。キーがない (作業していない) ときは常に false。
 * @param {string|null} baseline  最後に保存・読み込んだときの snapshotOf (まだなければ null)
 * @param {object} data  今の保存の中身
 */
export function hasUnsavedChanges(baseline, data) {
  if (!Array.isArray(data?.keys) || data.keys.length === 0) return false;
  return baseline !== snapshotOf(data);
}

let baseline = null;
export const getBaseline = () => baseline;
export const setBaseline = (snap) => { baseline = snap; };
