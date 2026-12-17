/**
 * サンプル形状 (presets/shapes/) の一覧 (index.json) とファイルの検査 (純粋関数。DOM にも通信にも触らない)。
 * 一覧: {"version":1,"shapes":[{"id","name","description","file"}]}
 * 各ファイルは、アプリの「名前を付けて保存」で保存した 1 キーのプロジェクト (今の形式) をそのまま置く。
 * 読むときは、その 1 キー目の形の設定とピッチだけを使う (形の項目は wizard-logic.js の SHAPE_PARAM_KEYS)。
 * 同じ検査を tools/check_data.py (Python) も行う。変えるときは両方そろえる。
 * presets/manage.html (更新用のページ) も、このファイルを import して使う。
 */
import { DEFAULT_PARAMS } from '../../core/constants.js';

export const INDEX_VERSION = 1;
export const ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
export const PITCH_MIN = 15;
export const PITCH_MAX = 20;
export const OUTLINE_NAMES = { rect: '四角', round: '丸', polygon: '多角形', star: '星' };
export const STYLE_NAMES = { normal: 'ふつう', stepped: '二段' };

/** ファイル名として安全か (フォルダの区切りや .. を含まない、.json で終わる) */
export function isSafeFileName(name) {
  return typeof name === 'string' && /^[^/\:*?"<>|]+\.json$/i.test(name) && !name.includes('..') && !name.startsWith('.');
}

/**
 * index.json の中身の検査。戻り値: { ok, errors: [文], shapes: [{id, name, description, file}] }
 * shapes は検査を通った行だけ (壊れた行は errors に理由を出す)。version が違えば、行は読まない。
 */
export function validateIndex(obj) {
  const errors = [];
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, errors: ['index.json がオブジェクトではありません'], shapes: [] };
  if (obj.version !== INDEX_VERSION) return { ok: false, errors: [`version が ${INDEX_VERSION} ではありません (${JSON.stringify(obj.version)})`], shapes: [] };
  if (!Array.isArray(obj.shapes)) return { ok: false, errors: ['shapes が配列ではありません'], shapes: [] };
  const seen = new Set();
  const shapes = [];
  obj.shapes.forEach((s, i) => {
    const where = `shapes[${i}]`;
    if (!s || typeof s !== 'object' || Array.isArray(s)) { errors.push(`${where}: オブジェクトではありません`); return; }
    const row = [];
    if (typeof s.id !== 'string' || !ID_PATTERN.test(s.id)) row.push(`${where}.id: 英小文字・数字・- _ だけの名前が必要です (${JSON.stringify(s.id)})`);
    else if (seen.has(s.id)) row.push(`${where}.id: ${s.id} が重複しています`);
    if (typeof s.name !== 'string' || !s.name.trim()) row.push(`${where}.name: 空でない文字列が必要です`);
    if (typeof s.description !== 'string') row.push(`${where}.description: 文字列が必要です (空でもよい)`);
    if (!isSafeFileName(s.file)) row.push(`${where}.file: フォルダを含まない .json のファイル名が必要です (${JSON.stringify(s.file)})`);
    if (typeof s.id === 'string') seen.add(s.id);
    if (row.length) errors.push(...row);
    else shapes.push({ id: s.id, name: s.name, description: s.description, file: s.file });
  });
  return { ok: errors.length === 0, errors, shapes };
}

/**
 * サンプルのファイル (1 キーのプロジェクト) を読む。
 * 戻り値: { ok: true, shape: { params, size: {w, h}, pitch_mm } } か { ok: false, error: 理由 }
 * params は DEFAULT_PARAMS に重ねた「1 キー目の設定」(形以外の項目も入っているが、使うときに形の項目だけ取り出す)。
 */
export function parseShapeProject(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, error: 'プロジェクトのファイルではありません' };
  if (!Number.isInteger(data.version) || data.version < 2) return { ok: false, error: 'version がありません (アプリで保存したプロジェクトのファイルではありません)' };
  const pitch = Number(data.pitch_mm);
  if (!Number.isFinite(pitch) || pitch < PITCH_MIN || pitch > PITCH_MAX) return { ok: false, error: `pitch_mm が ${PITCH_MIN}〜${PITCH_MAX} の数ではありません` };
  if (!Array.isArray(data.keys) || data.keys.length === 0) return { ok: false, error: 'keys が空です' };
  const k = data.keys[0];
  const w = Number(k?.w ?? 1), h = Number(k?.h ?? 1);
  if (!(w > 0) || !(h > 0)) return { ok: false, error: '1 キー目の大きさ (w, h) が正しくありません' };
  const raw = Array.isArray(data.key_params) ? (data.key_params[0]?.params ?? data.key_params[0]) : undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'key_params の 1 つ目がありません' };
  const params = { ...DEFAULT_PARAMS, ...raw };
  for (const key of ['cap_height', 'top_thickness', 'wall_thickness']) {
    if (!(Number(params[key]) > 0)) return { ok: false, error: `${key} が正の数ではありません` };
  }
  if (!(params.outline_shape in OUTLINE_NAMES)) return { ok: false, error: `outline_shape が正しくありません (${JSON.stringify(params.outline_shape)})` };
  return { ok: true, shape: { params, size: { w, h }, pitch_mm: pitch } };
}

/** 中身の要約 [[項目, 値], ...] (manage.html の追加の確認と、対話モードの一覧の説明に使う) */
export function shapeSummary(shape) {
  const p = shape.params;
  const tilt = (p.tilt_x || p.tilt_y) ? `前後 ${p.tilt_x}° / 左右 ${p.tilt_y}°` : 'なし';
  return [
    ['大きさ', `${shape.size.w}U × ${shape.size.h}U`],
    ['ピッチ', `${shape.pitch_mm} mm`],
    ['外形', OUTLINE_NAMES[p.outline_shape] ?? p.outline_shape],
    ['作り方', STYLE_NAMES[p.cap_style] ?? p.cap_style],
    ['高さ', `${p.cap_height} mm`],
    ['天面の厚み', `${p.top_thickness} mm`],
    ['壁の厚み', `${p.wall_thickness} mm`],
    ['傾き', tilt],
    ['天面', p.dish_type === 'none' ? 'フラット' : (p.dish_shape === 'convex' ? 'コンベックス' : 'ディッシュ')],
  ];
}

/** 一覧の行を足す・並べ替える・消す (manage.html 用。新しい配列を返す) */
export function moveRow(rows, from, to) {
  if (from < 0 || from >= rows.length || to < 0 || to >= rows.length || from === to) return rows.slice();
  const next = rows.slice();
  const [r] = next.splice(from, 1);
  next.splice(to, 0, r);
  return next;
}

/** ファイル名 (拡張子なしでもよい) から、使われていない id と file の名前を作る */
export function uniqueIdFor(fileName, rows) {
  const base = String(fileName).replace(/\.json$/i, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z0-9]+/, '').replace(/-+$/, '') || 'shape';
  const ids = new Set(rows.map(r => r.id));
  let id = base, n = 2;
  while (ids.has(id)) id = `${base}-${n++}`;
  return id;
}

/** 同じファイル名が一覧にあれば、-2, -3 … を付けた名前にする */
export function uniqueFileName(fileName, rows) {
  const files = new Set(rows.map(r => r.file));
  if (!files.has(fileName)) return fileName;
  const stem = fileName.replace(/\.json$/i, '');
  let n = 2;
  while (files.has(`${stem}-${n}.json`)) n++;
  return `${stem}-${n}.json`;
}

/** index.json に書く文字列 */
export function serializeIndex(rows) {
  return JSON.stringify({ version: INDEX_VERSION, shapes: rows.map(({ id, name, description, file }) => ({ id, name, description, file })) }, null, 2) + '\n';
}
