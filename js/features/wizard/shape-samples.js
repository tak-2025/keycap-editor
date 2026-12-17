/**
 * サンプル形状 (presets/shapes/) の読み込み。一覧 (index.json) を読み、各ファイルを読んで検査する。
 * 形式と検査は shape-file.js。壊れている・見つからないファイルの行は、status: 'error' にして残す (一覧では「読み込めません」と出して選べなくする)。
 */
import { validateIndex, parseShapeProject } from './shape-file.js';

export const SHAPES_DIR = 'presets/shapes/';

async function getJson(url, fetchFn) {
  const res = await fetchFn(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * 戻り値: { ok: false, error } (一覧そのものを読めない) か
 *   { ok: true, notes: [一覧の中の壊れた行の説明], rows: [{id, name, description, file, status: 'ok', shape} | {…, status: 'error', error}] }
 */
export async function loadShapeSamples({ fetchFn = fetch, dir = SHAPES_DIR } = {}) {
  let index;
  try {
    index = await getJson(`${dir}index.json`, fetchFn);
  } catch (e) {
    return { ok: false, error: `サンプルの一覧 (index.json) を読めません: ${e.message}` };
  }
  const v = validateIndex(index);
  if (v.shapes.length === 0 && !v.ok) return { ok: false, error: `サンプルの一覧が正しくありません: ${v.errors[0]}` };
  const rows = await Promise.all(v.shapes.map(async (s) => {
    try {
      const parsed = parseShapeProject(await getJson(`${dir}${s.file}`, fetchFn));
      if (!parsed.ok) return { ...s, status: 'error', error: parsed.error };
      return { ...s, status: 'ok', shape: parsed.shape };
    } catch (e) {
      return { ...s, status: 'error', error: e instanceof SyntaxError ? 'JSON として読めません' : `ファイルを読めません (${e.message})` };
    }
  }));
  return { ok: true, notes: v.errors, rows };
}
