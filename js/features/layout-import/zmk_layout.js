/**
 * ZMK Physical Layout Parser
 *
 * ZMK の *_layouts.dtsi を解析してキー配列を返す。
 *
 * 対応フォーマット:
 *   <label>: <node_name> {
 *       keys
 *           = <&key_physical_attrs w h x y rot rx ry>
 *           , <&key_physical_attrs w h x y rot rx ry>
 *           ;
 *   };
 *
 *   node_name に "physical_layout" を含むノードを対象とする。
 *   例:
 *     physical_layout_s: physical_layout_0 { ... };  (ZMK 公式テンプレート)
 *     roba_physical_layout: roba_physical_layout { ... };  (roBa など)
 *
 * 単位:
 *   w, h, x, y : センチユニット (100 = 1u = 19.05mm)
 *   rot        : センチ度数 (1000 = 10°) ※負値は括弧付き (-2000)
 *   rx, ry     : 回転中心 センチユニット
 *
 * 返却するキーオブジェクト (KLE互換):
 *   { x, y, w, h, rotation_angle, rotation_x, rotation_y }
 *   x, y, w, h : ユニット単位 (小数)
 *   rotation_angle : 度数 (小数)
 *   rotation_x, rotation_y : ユニット単位
 */

/**
 * dtsi テキストを解析して複数のレイアウトを返す。
 * @param {string} text - dtsi ファイル内容
 * @returns {{ name: string, label: string, keys: object[] }[]}
 */
export function parseZmkLayouts(text) {
  const layouts = [];

  // <label>: <node_name> { ... }; ブロックを抽出。
  // node_name に "physical_layout" を含むものだけを対象。
  // (physical_layout_0 / roba_physical_layout など命名揺れを吸収)
  const blockRe = /(\w+)\s*:\s*\w*physical_layout\w*\s*\{([\s\S]*?)\};/g;
  let match;

  while ((match = blockRe.exec(text)) !== null) {
    const name = match[1];           // e.g. "physical_layout_s"
    const body = match[2];
    const keys = _parseKeysBlock(body);
    if (keys.length > 0) {
      // ラベル: s/m/l サフィックスを人間が読みやすい名前に変換
      const label = _layoutLabel(name, keys.length);
      layouts.push({ name, label, keys });
    }
  }

  return layouts;
}

/**
 * keys = <...> ブロックを解析してキー配列を返す。
 */
function _parseKeysBlock(body) {
  // コメント除去 (// ... 行コメント)
  const cleaned = body.replace(/\/\/.*/g, '');
  // keys = <...> の中身を取得 (複数行対応)
  const keysMatch = cleaned.match(/keys\s*=\s*<([\s\S]*?)>\s*;/);
  if (!keysMatch) return [];

  const keysContent = keysMatch[1];
  const keys = [];

  // &key_physical_attrs w h x y rot rx ry を全件マッチ
  // rot は負値のとき括弧付き: (-2000)
  const attrRe = /&key_physical_attrs\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+\(?(-?\d+)\)?\s+(-?\d+)\s+(-?\d+)/g;
  let m;
  while ((m = attrRe.exec(keysContent)) !== null) {
    const [, w, h, x, y, rot, rx, ry] = m.map(Number);
    keys.push({
      x:              x   / 100,
      y:              y   / 100,
      w:              w   / 100,
      h:              h   / 100,
      rotation_angle: rot / 100,
      rotation_x:     rx  / 100,
      rotation_y:     ry  / 100,
    });
  }

  return keys;
}

/**
 * レイアウト名をUI表示用ラベルに変換する。
 */
function _layoutLabel(name, keyCount) {
  const suffix = name.split('_').pop();  // "s", "m", "l" など
  const map = { s: 'S (Small)', m: 'M (Medium)', l: 'L (Large)' };
  // s/m/l サフィックスでなければ、_physical_layout などの定型部分を削って表示
  const cleaned = name.replace(/_physical_layout$/, '').replace(/^physical_layout_/, '');
  const base = map[suffix] ?? (cleaned || name);
  return `${base} — ${keyCount}キー`;
}

/**
 * File オブジェクトから dtsi を読み込んで解析する。
 * @param {File} file
 * @returns {Promise<{ name: string, label: string, keys: object[] }[]>}
 */
export async function loadZmkLayoutFile(file) {
  const text = await file.text();
  const layouts = parseZmkLayouts(text);
  if (layouts.length === 0) {
    throw new Error('物理レイアウト定義が見つかりません (key_physical_attrs が未検出)');
  }
  return layouts;
}
