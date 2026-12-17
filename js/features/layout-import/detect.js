/**
 * 読み込んだファイルの種類を判別する (純粋関数)。ボタンは「ファイルを読み込む」1 つで、種類はここで振り分ける。
 *   type: 'project' | 'kle' | 'vial' | 'zmk-layout' | 'zmk-keymap' | 'qmk-keymap' | 'vil'
 */
import { isVialJson, isVil } from './vial.js';
import { isQmkKeymap } from './qmk_keymap.js';

/** レイアウトを決めるもの (先に読む) と、キーマップ (後に読む) */
export const LAYOUT_TYPES = ['project', 'kle', 'vial', 'zmk-layout'];

/** プロジェクト JSON (KCG 形式) かどうか */
export function isProjectJson(obj) {
  return Boolean(obj && typeof obj === 'object' && !Array.isArray(obj) && Number.isFinite(Number(obj.version)) && obj.params && typeof obj.params === 'object');
}

/**
 * @param {string} fileName
 * @param {string} text
 * @returns {{ type: string, data: any }}  data は JSON から作った値 (ZMK はテキストのまま)
 */
export function classifyImport(fileName, text) {
  const ext = (fileName.match(/\.([^.]+)$/)?.[1] ?? '').toLowerCase();
  if (ext === 'dtsi' || ext === 'dts') return { type: 'zmk-layout', data: text };
  if (ext === 'keymap' || ext === 'overlay') return { type: 'zmk-keymap', data: text };

  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    throw new Error('対応していないファイルです。KLE の JSON、プロジェクト JSON、vial.json、QMK の keymap.json、Vial の .vil、ZMK の .keymap / .dtsi を選んでください');
  }
  if (Array.isArray(obj)) return { type: 'kle', data: obj };
  if (isProjectJson(obj)) return { type: 'project', data: obj };
  if (isVialJson(obj)) return { type: 'vial', data: obj };
  if (isQmkKeymap(obj)) return { type: 'qmk-keymap', data: obj };
  if (isVil(obj)) return { type: 'vil', data: obj };
  throw new Error('中身の形式が分かりません。KLE の JSON、プロジェクト JSON、vial.json、QMK の keymap.json、Vial の .vil、ZMK の .keymap / .dtsi のどれかを選んでください');
}
