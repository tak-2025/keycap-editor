/**
 * 読み込んだキーマップ { kind: 'zmk'|'qmk'|'vil', layers } を、レイアウトのキーのラベルにする (純粋関数。DOM に触らない)。
 *   zmk / qmk: bindings をキーの並び順で当てる。個数が違えば警告 (足りないキーは元のラベルのまま)。
 *   vil:       キーの matrix [row, col] で、レイヤーのキーコードを引く。matrix のないキーは元のラベルのまま。
 */
import { bindingToLabel } from './zmk_keymap.js';
import { qmkKeycodeLabel } from './qmk_keymap.js';
import { styleLabel } from './labels.js';

export function layerTitle(layer, i) {
  return `${i}: ${layer.name ?? `Layer ${i}`}`;
}

/**
 * @param style 'text' | 'symbol' (特殊キーの表記。省略なら今の設定 labels.js の getSpecialStyle)
 * @returns {{ labels: (string|undefined)[], warning: string|null }}
 *   labels[i] が undefined のキーは、ラベルを変えない。
 */
export function labelsForLayer(keymap, layerIndex, keys, style) {
  const layer = keymap?.layers?.[layerIndex];
  if (!layer) return { labels: keys.map(() => undefined), warning: null };
  const { labels, warning } = rawLabels(keymap, layer, keys);
  return { labels: labels.map(l => (l === undefined ? l : styleLabel(l, style))), warning };   // 特殊キーの表記 (文字 / 記号)
}

function rawLabels(keymap, layer, keys) {
  if (keymap.kind === 'vil') {
    const withPos = keys.filter(k => k.matrix).length;
    if (withPos === 0) {
      return { labels: keys.map(() => undefined), warning: 'Vial のキーマップ (.vil) は、vial.json のレイアウトに当てます。vial.json を読み込んでください' };
    }
    const labels = keys.map(k => {
      if (!k.matrix) return undefined;
      const code = layer.matrix?.[k.matrix[0]]?.[k.matrix[1]];
      return code === undefined ? undefined : qmkKeycodeLabel(code);
    });
    const missing = keys.filter((k, i) => k.matrix && labels[i] === undefined).length;
    return { labels, warning: missing ? `.vil に無い位置のキーが ${missing} 個あります (ラベルはそのまま)` : null };
  }

  const toLabel = keymap.kind === 'qmk' ? qmkKeycodeLabel : bindingToLabel;
  const labels = keys.map((_, i) => (i < layer.bindings.length ? toLabel(layer.bindings[i]) : undefined));
  const warning = layer.bindings.length === keys.length
    ? null
    : `キーの数が合いません: レイアウト ${keys.length} 個、キーマップ ${layer.bindings.length} 個 (先頭から順に当てました)`;
  return { labels, warning };
}

/** labels で key.label を置き換えた新しい keys。labels[i] が undefined のキーは元のまま。 */
export function relabel(keys, labels) {
  return keys.map((k, i) => (labels[i] === undefined ? k : { ...k, label: labels[i] }));
}
