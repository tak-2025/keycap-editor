/**
 * QMK のキーコード (KC_A, MO(1), LT(1, KC_SPC) など) の読み込みとラベル変換。
 * QMK の keymap.json (QMK Configurator / `qmk c2json` の出力) と、Vial の .vil の両方で使う。
 * キーコード名 → ラベルの表は data/qmk_keycode_labels.json (labels.js 経由)。
 *
 * ラベルの規則 (表にないものは元の名前のまま):
 *   KC_A, KC_LSFT など (正式名・別名)       → 表のラベル
 *   KC_NO / XXXXXXX / KC_TRNS / _______     → ラベルなし ("")
 *   MO(n) TO(n) TG(n) DF(n) OSL(n) TT(n)    → mo(n) to(n) tg(n) df(n) osl(n) tt(n)
 *   LT(n, KC) / MT(MOD, KC) / LCTL_T(KC)    → KC のラベル
 *   LSFT(KC) / S(KC) / C(KC) など 1 引数     → KC のラベル
 *   OSM(MOD) / TD(n)                        → OSM / TDn
 */
import { qmkTableLabel } from './labels.js';

const NONE = new Set(['KC_NO', 'XXXXXXX', 'KC_TRANSPARENT', 'KC_TRNS', '_______']);
const LAYER_FUNCS = new Set(['MO', 'TO', 'TG', 'DF', 'OSL', 'TT', 'PDF']);

/** "LT(1, KC_SPC)" -> { fn: 'LT', args: ['1', 'KC_SPC'] }。関数の形でなければ null */
function splitCall(text) {
  const m = text.match(/^([A-Za-z0-9_]+)\s*\(([\s\S]*)\)$/);
  if (!m) return null;
  const args = [];
  let depth = 0, cur = '';
  for (const ch of m[2]) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { args.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim() !== '' || args.length) args.push(cur.trim());
  return { fn: m[1], args };
}

/**
 * QMK のキーコードをラベルにする。数値 (古い .vil) は 0 / 1 だけ「ラベルなし」、他は 0x.... で返す。
 * @param {string|number} code
 */
export function qmkKeycodeLabel(code) {
  if (typeof code === 'number') {
    return code === 0 || code === 1 ? '' : `0x${code.toString(16).toUpperCase()}`;
  }
  const text = String(code ?? '').trim();
  if (text === '' || NONE.has(text)) return '';
  const hit = qmkTableLabel(text) ?? qmkTableLabel(`KC_${text}`);
  if (hit !== undefined) return hit;

  const call = splitCall(text);
  if (call) {
    const { fn, args } = call;
    if (LAYER_FUNCS.has(fn) && args.length >= 1) return `${fn.toLowerCase()}(${args[0]})`;
    if (fn === 'OSM') return 'OSM';
    if (fn === 'TD' && args.length >= 1) return `TD${args[0]}`;
    if (args.length >= 1) return qmkKeycodeLabel(args[args.length - 1]);   // LT / MT / *_T / 修飾のかっこ
  }
  return text;
}

/** QMK の keymap.json か */
export function isQmkKeymap(obj) {
  return !!obj && typeof obj === 'object' && !Array.isArray(obj) && Array.isArray(obj.layers);
}

/**
 * keymap.json を { name, layers: [{ name, bindings }] } にそろえる。
 * layers は [[keycode, ...], ...]。位置の情報はないので、キーの順番で当てる。
 */
export function parseQmkKeymap(obj) {
  if (!isQmkKeymap(obj)) throw new Error('QMK の keymap.json ではありません (layers がありません)');
  const layers = obj.layers
    .filter(Array.isArray)
    .map((codes, i) => ({ name: `Layer ${i}`, bindings: codes.map(c => (typeof c === 'number' ? c : String(c))) }));
  if (layers.length === 0) throw new Error('keymap.json にレイヤーがありません');
  return { kind: 'qmk', name: obj.keymap ?? obj.keyboard ?? 'keymap.json', layers };
}
