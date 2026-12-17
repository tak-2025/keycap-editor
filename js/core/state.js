/** アプリの状態はここだけに置く。 */
import { KEY_UNIT_MM } from './constants.js';

export const state = {
  colors: 1,             // 色の数 (プリント出力の造形エリアで設定。localStorage に保存)
  pitch_mm: KEY_UNIT_MM, // キーのピッチ (正方形, mm)。プロジェクトに保存される
  keys: [],
  selectedIndices: new Set(),
  keyParams: [],         // keys と同インデックスのパラメータ配列
  keyLabels: [],         // 読み込み時のラベル (キーマップを当てる前の key.label)
  groups: [],            // キーのグループ [{id, name, color, keys, flips}] (core/groups.js)。プロジェクトに保存される
  zmkLayouts: null,      // 読み込み済み ZMK レイアウト一覧
  keymap: null,          // 読み込み済みキーマップ {kind: 'zmk'|'qmk'|'vil', name, layers: [{name, bindings | matrix}]}
  keymapLayer: 0,        // 刻印のラベルに使うレイヤー (keymap.layers の添字)
  legendPolicy: 'single', // 刻印の付け方: 'none' 無刻印 (全キー) / 'single' 刻印あり (キーごとの値。プロジェクトに保存する。'all' は読み込み時に 'single' にする)
  copiedSize: null,      // コピー元のキーの大きさ {w,h} (U)
  copiedParams: null,    // コピーしたキーパラメータ
};
