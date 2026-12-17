/**
 * Vial の定義ファイル (vial.json) と、Vial GUI で保存したキーマップ (.vil) の読み込み。
 *
 * vial.json:
 *   { name, matrix: {rows, cols}, layouts: { keymap: <KLE と同じ形式> , labels: [...] } }
 *   layouts.keymap の各キーの最初の行 (ラベルの 1 行目) が "row,col" (マトリクスの位置)。
 *   - 2 行目以降 (0 始まりで 1 以上) に "N,M" があれば、レイアウトオプション N の選択肢 M。
 *     選択肢 0 (既定) のキーだけ使う。
 *   - "e" がある行は、ロータリーエンコーダー。キーキャップではないので使わない。
 *
 * .vil (Vial GUI の「保存」):
 *   { version, uid, layout: [レイヤー][row][col] = キーコード, encoder_layout, layout_options, macro, ... }
 *   キーコードは "KC_A" "MO(1)" "LT(1, KC_SPC)" のような QMK の名前の文字列 (古いものは数値)。
 *   未使用の位置は "KC_NO"。row,col で vial.json のキーと結びつく。
 */
import { parseKLE } from './kle.js';

const POS = /^\d+,\d+$/;

export function isVialJson(obj) {
  return !!obj && typeof obj === 'object' && !Array.isArray(obj) && Array.isArray(obj.layouts?.keymap);
}

export function isVil(obj) {
  return !!obj && typeof obj === 'object' && !Array.isArray(obj)
    && Array.isArray(obj.layout) && obj.layout.length > 0 && Array.isArray(obj.layout[0]);
}

/**
 * vial.json -> { name, keys }。keys は parseKLE のキーに matrix: [row, col] を足したもの。
 * label は "row,col" のまま (キーマップ .vil を読むと、そのキーコードのラベルに置き換わる)。
 */
export function parseVialJson(obj) {
  if (!isVialJson(obj)) throw new Error('vial.json ではありません (layouts.keymap がありません)');
  const keys = [];
  for (const k of parseKLE(obj.layouts.keymap)) {
    const labels = k.labels ?? [];
    if (!POS.test(labels[0] ?? '')) continue;                        // マトリクスの位置がないものは使わない
    if (labels.slice(1).some(l => l === 'e')) continue;               // エンコーダー
    const opt = labels.slice(1).find(l => POS.test(l ?? ''));
    if (opt && Number(opt.split(',')[1]) !== 0) continue;             // 既定でないレイアウトオプション
    const [row, col] = labels[0].split(',').map(Number);
    keys.push({ ...k, label: labels[0], matrix: [row, col] });
  }
  if (keys.length === 0) throw new Error('vial.json にキーがありません');
  return { name: obj.name ?? 'vial.json', keys };
}

/** .vil -> { kind: 'vil', name, layers: [{ name, matrix: キーコード[row][col] }] } */
export function parseVil(obj) {
  if (!isVil(obj)) throw new Error('Vial のキーマップ (.vil) ではありません (layout がありません)');
  const layers = obj.layout
    .filter(Array.isArray)
    .map((rows, i) => ({ name: `Layer ${i}`, matrix: rows }));
  return { kind: 'vil', name: '.vil', layers };
}
