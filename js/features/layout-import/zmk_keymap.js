/**
 * ZMK Keymap Parser
 *
 * ZMK の *.keymap (Device Tree Overlay) を解析して各レイヤーのバインディング配列を返し、
 * バインディングを表示ラベルに変換する。キー名 → ラベルの表は data/zmk_key_labels.json (labels.js 経由)。
 *
 * ラベルの規則 (表にないキー名は元の名前のまま):
 *   &kp KEY / &lt L KEY / &mt MOD KEY / &sk KEY / &kt KEY   → KEY のラベル
 *   &mo N / &to N / &tog N / &sl N                          → mo(N) / to(N) / tog(N) / sl(N)
 *   &trans / &none                                          → ラベルなし ("")
 *   &bt BT_SEL N / &bt BT_CLR ...                           → BTN / BTclr / BT
 *   &mkp MB1 など                                           → MB1 など
 *   &bootloader / &reset / &sys_reset / &caps_word ...      → Boot / RST / RST / CapsW ...
 *   その他 (&hm LGUI A のような自作の hold-tap)               → 最後の引数が表にあればそのラベル、なければ &名前
 *
 * 返却:
 *   { name: string, bindings: string[] }[]
 */
import { zmkTableLabel } from './labels.js';

const WRAPPER = /^(?:LS|LC|LA|LG|RS|RC|RA|RG)\((\S+)\)$/;

/** ZMK のキー名 (kp の引数) をラベルにする。LS(A) のような修飾の入れ子は中のキーを使う。 */
function keyLabel(key) {
  const hit = zmkTableLabel(key);
  if (hit !== undefined) return hit;
  const wrap = key.match(WRAPPER);
  if (wrap) return keyLabel(wrap[1]);
  return key;
}

const FIXED = {
  '&trans': '', '&none': '',
  '&bootloader': 'Boot', '&reset': 'RST', '&sys_reset': 'RST',
  '&caps_word': 'CapsW', '&key_repeat': 'Repeat', '&gresc': 'Esc',
  '&studio_unlock': 'Studio', '&soft_off': 'Off',
};
const LAYER_FUNCS = ['mo', 'to', 'tog', 'sl'];
const KEY_FUNCS = ['kp', 'sk', 'kt'];            // 引数 1 つ: キー
const TAP_FUNCS = ['lt', 'mt'];                   // 引数 2 つ: 最後がキー

/**
 * バインディング文字列をラベルに変換する。
 * @param {string} binding - 例: "&kp LEFT_SHIFT", "&lt 2 SPACE", "&trans"
 * @returns {string}
 */
export function bindingToLabel(binding) {
  const tokens = binding.trim().split(/\s+/);
  const head = tokens[0];
  const params = tokens.slice(1);
  const name = head.replace(/^&/, '');

  if (head in FIXED) return FIXED[head];
  if (LAYER_FUNCS.includes(name) && params.length >= 1) return `${name}(${params[0]})`;
  if (KEY_FUNCS.includes(name) && params.length >= 1) return keyLabel(params[0]);
  if (TAP_FUNCS.includes(name) && params.length >= 2) return keyLabel(params[1]);

  if (name === 'mkp' && params.length >= 1) {
    return params[0].replace('LCLK', 'MB1').replace('RCLK', 'MB2').replace('MCLK', 'MB3');
  }
  if (name === 'bt') {
    if (params[0] === 'BT_SEL' && params[1] !== undefined) return `BT${params[1]}`;
    if (params[0] === 'BT_CLR' || params[0] === 'BT_CLR_ALL') return 'BTclr';
    return 'BT';
  }
  if (name === 'rgb_ug') return 'RGB';
  if (name === 'ext_power') return 'PWR';
  if (name === 'out') return 'Out';

  // 自作の hold-tap (&hm LGUI A など): 最後の引数が表にあるキーならそのラベル
  if (params.length >= 1) {
    const last = params[params.length - 1];
    const hit = zmkTableLabel(last);
    if (hit !== undefined) return hit;
  }
  return head;
}

/**
 * keymap テキストを解析してレイヤー配列を返す。
 * @param {string} text - .keymap ファイル内容
 * @returns {{ name: string, bindings: string[] }[]}
 */
export function parseZmkKeymap(text) {
  const layers = [];

  // keymap { } ブロックをブレースカウントで抽出
  const keymapIdx = text.search(/\bkeymap\s*\{/);
  const searchBase = keymapIdx >= 0 ? text : '';
  const braceStart = searchBase ? searchBase.indexOf('{', keymapIdx) : -1;
  const keymapBody = braceStart >= 0 ? _extractBlock(text, braceStart) : text;

  // layer ブロックをブレースカウントで抽出し、その中から bindings を取得
  const blockRe = /\b(\w+)\s*\{/g;
  let m;
  while ((m = blockRe.exec(keymapBody)) !== null) {
    const blockName = m[1];
    if (blockName === 'compatible') continue;

    const blockOpen = m.index + m[0].length - 1;
    const blockBody = _extractBlock(keymapBody, blockOpen);

    const bindMatch = blockBody.match(/bindings\s*=\s*<([\s\S]*?)>\s*;/);
    if (!bindMatch) continue;

    const bindings = _parseBindings(bindMatch[1]);
    if (bindings.length > 0) {
      const dn = blockBody.match(/display-name\s*=\s*"([^"]*)"/);
      layers.push({ name: dn ? dn[1] : blockName, bindings });
    }
  }

  return layers;
}

/**
 * openBracePos の `{` から対応する `}` までの内容を返す (ブレースカウント)。
 */
function _extractBlock(text, openBracePos) {
  let depth = 0;
  for (let i = openBracePos; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return text.slice(openBracePos + 1, i);
    }
  }
  return text.slice(openBracePos + 1);
}

/**
 * bindings テキストからバインディング文字列の配列を返す。
 */
function _parseBindings(text) {
  // コメントを除去
  const cleaned = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, '');

  const bindings = [];
  // & で始まるトークン列を抽出 (&xxx が次の & まで、または末尾まで)
  const bindRe = /(&\w[\w()]*(?:\s+[^&\s>][^\s>]*)*)/g;
  let bm;
  while ((bm = bindRe.exec(cleaned)) !== null) {
    bindings.push(bm[1].trim());
  }
  return bindings;
}

/**
 * File オブジェクトから keymap を読み込んで解析する。
 * @param {File} file
 * @returns {Promise<{ name: string, bindings: string[] }[]>}
 */
export async function loadZmkKeymapFile(file) {
  const text = await file.text();
  const layers = parseZmkKeymap(text);
  if (layers.length === 0) {
    throw new Error('キーマップレイヤーが見つかりません');
  }
  return layers;
}

/**
 * レイヤーのバインディングをラベル配列に変換する。
 * @param {{ name: string, bindings: string[] }} layer
 * @returns {string[]}
 */
export function layerToLabels(layer) {
  return layer.bindings.map(bindingToLabel);
}
