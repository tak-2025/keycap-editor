/** プロジェクトのファイル名の決め方 (純粋関数)。 */
export const DEFAULT_PROJECT_NAME = 'keycap-generator-project.json';

/**
 * 古いプロジェクト (ring_groove なし) は、形が変わらないよう「首と返し (straight)」で読む (純粋関数)。
 * 新しい既定 (arc) は、ring_groove がある設定にだけ効く。キーごとの設定 (key_params の要素。{params} 入れ子も) にも同じ。
 */
export function withLegacyRingGroove(p) {
  if (!p || typeof p !== 'object') return p;
  if (p.params && typeof p.params === 'object') return { ...p, params: withLegacyRingGroove(p.params) };
  return p.ring_groove == null ? { ...p, ring_groove: 'straight' } : p;
}

/** 入力された名前を保存名にする。空なら null。拡張子 .json がなければ付ける。使えない文字は _ にする */
export function ensureJsonName(input) {
  const base = String(input ?? '').trim().replace(/[\\/:*?"<>|]/g, '_').replace(/[\u0000-\u001f]/g, '_');
  if (base === '' || base === '.json') return null;
  return /\.json$/i.test(base) ? base : `${base}.json`;
}

/** 保存の初期の名前: 開いた (保存した) ファイルの名前、なければ既定 */
export function suggestedName(current) {
  return ensureJsonName(current) ?? DEFAULT_PROJECT_NAME;
}
