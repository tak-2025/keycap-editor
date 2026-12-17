/** 一括 ZIP の X-Batch-Errors ヘッダーの読み取り (純粋関数。DOM に触らない)。 */

/**
 * ヘッダーは JSON ([{key_id, error}]) だが、長いと途中で切れる。切れていても読めた分は返す。
 * @returns {Array<{key_id: string, error: string}>}
 */
export function parseBatchErrors(header) {
  if (!header) return [];
  try {
    const v = JSON.parse(header);
    if (Array.isArray(v)) return v.map(e => ({ key_id: String(e?.key_id ?? '?'), error: String(e?.error ?? '') }));
  } catch { /* 切れている: 読めた分だけ拾う */ }
  const out = [];
  const re = /\{\s*"key_id"\s*:\s*"((?:[^"\x5c]|\x5c.)*)"\s*,\s*"error"\s*:\s*"((?:[^"\x5c]|\x5c.)*)"\s*\}/g;
  for (const m of header.matchAll(re)) {
    try { out.push({ key_id: JSON.parse(`"${m[1]}"`), error: JSON.parse(`"${m[2]}"`) }); } catch { /* 読めない分は捨てる */ }
  }
  return out;
}

/**
 * 一括出力の結果 ({errors, errors_header}) から、作れなかったキーの一覧。エンジンの errors (理由の全文) があればそれを使い、
 * なければ X-Batch-Errors 相当のヘッダー (理由は 60 文字まで) を読む。理由の全文には「どの項目をどう変えれば作れるか」が入る
 * (空洞を作れないときの CavityError など) ので、途中で切らない。
 * @returns {Array<{key_id: string, error: string}>}
 */
export function batchErrorsOf(r) {
  if (Array.isArray(r?.errors)) return r.errors.map(e => ({ key_id: String(e?.key_id ?? '?'), error: String(e?.error ?? '') }));
  return parseBatchErrors(r?.errors_header);
}

/** 「N キーは作れませんでした: キー名（理由）」 (key_id は "番号_ラベル" なので、番号を外してキー名にする) */
export function batchErrorMessage(errors) {
  if (!errors.length) return '';
  const items = errors.map(e => `${e.key_id.replace(/^\d+_/, '') || e.key_id}（${e.error}）`);
  return `${errors.length} キーは作れませんでした: ${items.join('、')}`;
}
