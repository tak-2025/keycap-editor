/** 形を作るときの注意 (backend の add_note) の読み取りと表示用の文字列。DOM に触らない。 */

/** X-Keycap-Warnings ヘッダー (JSON の文字列の配列。長いと途中で切れる) の読み取り。切れていても読めた分は返す。 */
export function parseKeycapWarnings(header) {
  if (!header) return [];
  try {
    const v = JSON.parse(header);
    if (Array.isArray(v)) return v.map(String).filter(Boolean);
    return [];
  } catch { /* 切れている: 読めた文字列だけ拾う */ }
  const out = [];
  for (const m of header.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
    try { out.push(JSON.parse(`"${m[1]}"`)); } catch { /* 読めない分は捨てる */ }
  }
  return out.filter(Boolean);
}

/** 表示する行: 空と重複を除き、前後の空白を取る。 */
export function warningLines(list) {
  const seen = new Set();
  const out = [];
  for (const w of Array.isArray(list) ? list : []) {
    const t = String(w ?? '').trim();
    if (t && !seen.has(t)) { seen.add(t); out.push(t); }
  }
  return out;
}

/** 出力が終わったときの知らせに足す文: 「注意 2 件: …」。なければ空文字。 */
export function warningsNote(list) {
  const lines = warningLines(list);
  return lines.length ? `注意 ${lines.length} 件: ${lines.join(' / ')}` : '';
}
