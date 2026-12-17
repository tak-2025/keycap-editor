/**
 * ZMK Studio で取ったデータ → このアプリの形 (純粋関数。DOM にも通信にも触らない)。
 *   物理レイアウト → キーの位置・大きさ・回転 (zmk_layout.js の parseZmkLayouts と同じ形)
 *   キーマップ     → { kind: 'zmk', layers: [{ name, bindings: ['&kp A', ...] }] }
 *                    (ZMK の *.keymap を読んだときと同じ形。ラベルへの変換は layout-import/keymap.js がそのまま使える)
 *
 * behavior の名前: Studio は devicetree のノード名 (&kp など) ではなく display-name ("Key Press") を返す。
 * 公式の display-name → ノード名の対応は DISPLAY_NAME_TO_NODE (zmk の app/dts/behaviors/*.dtsi が出典)。
 * 表にない behavior (自作の hold-tap など) は、display-name を英数字と _ にして &名前 にする。
 */
import { zmkTableLabel } from '../layout-import/labels.js';

// ---- 物理レイアウト ----

/** Studio の KeyPhysicalAttrs (幅・高さ・位置は 1/100 キー単位、角度は 1/100 度) → このアプリのキー */
export function physicalKey(k) {
  return {
    x: (k.x ?? 0) / 100,
    y: (k.y ?? 0) / 100,
    w: (k.width ?? 100) / 100,
    h: (k.height ?? 100) / 100,
    rotation_angle: (k.r ?? 0) / 100,
    rotation_x: (k.rx ?? 0) / 100,
    rotation_y: (k.ry ?? 0) / 100,
  };
}

/**
 * @param {{ activeLayoutIndex: number, layouts: { name: string, keys: object[] }[] }} physicalLayouts
 * @returns {{ activeIndex: number, layouts: { name: string, label: string, keys: object[] }[] }}
 *   name は選択欄の値 (重複しないよう studio-N)。label は画面に出す名前。
 */
export function convertLayouts(physicalLayouts) {
  const layouts = (physicalLayouts?.layouts ?? []).map((l, i) => ({
    name: `studio-${i}`,
    label: `${l.name || `Layout ${i}`} — ${l.keys.length}キー`,
    keys: l.keys.map(physicalKey),
  }));
  const idx = physicalLayouts?.activeLayoutIndex ?? 0;
  return { activeIndex: idx >= 0 && idx < layouts.length ? idx : 0, layouts };
}

// ---- HID usage → ZMK のキー名 ----

let hidTable = new Map();   // 'HHHHHHHH' (usage の 16 進 8 桁、大文字) -> [名前...]

/** data/zmk_hid_usages.json の中身を登録する */
export function setHidUsageTable(json) {
  hidTable = new Map();
  for (const [key, names] of Object.entries(json?.usages ?? {})) {
    if (Array.isArray(names) && names.length) hidTable.set(key.replace(/^0x/i, '').toUpperCase(), names);
  }
}

/**
 * 表を HTTP で取得して登録する。bases を順に試し、最初に読めたものを使う。
 * どれも読めなければ例外 (キーが HID の番号のまま黙って続くのを防ぐ)。
 * 例: frontend だけを配信している (python -m http.server 3000) と ./data/ は無いので、backend の /data/ が次の候補になる。
 * @param {string[]|string} bases
 * @param {Function} fetchFn
 */
export async function loadHidUsageTable(bases = ['data/'], fetchFn = (...a) => fetch(...a)) {
  const errors = [];
  for (const base of [].concat(bases)) {
    const url = `${base}zmk_hid_usages.json`;
    try {
      const res = await fetchFn(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setHidUsageTable(json);
      if (hidTable.size === 0) throw new Error('中身が空です');
      return true;
    } catch (err) {
      errors.push(`${url}: ${err.message}`);
    }
  }
  throw new Error(`キー名の表 (zmk_hid_usages.json) を読めませんでした。data/ のある場所 (ver2/ を静的に配信したページ) から開いてください (${errors.join(' / ')})`);
}

const hex8 = (n) => (n >>> 0).toString(16).toUpperCase().padStart(8, '0');

/** 名前が複数あるときは、ラベル表 (zmk_key_labels.json) にあるものを優先する */
function pickName(names) {
  return names.find((n) => zmkTableLabel(n) !== undefined) ?? names[0];
}

const MOD_WRAPPERS = [[0x01, 'LC'], [0x02, 'LS'], [0x04, 'LA'], [0x08, 'LG'], [0x10, 'RC'], [0x20, 'RS'], [0x40, 'RA'], [0x80, 'RG']];

/**
 * HID usage の数値 (修飾キー<<24 | ページ<<16 | ID) → ZMK のキー名。
 * 表にそのままあればその名前。なければ、修飾キーを外した名前を LS(…) のように包む。それもなければ HID<ページ>-<ID>。
 */
export function hidUsageName(usage) {
  const u = usage >>> 0;
  const whole = hidTable.get(hex8(u));
  if (whole) return pickName(whole);
  const mods = u >>> 24;
  const base = u & 0x00ffffff;
  const baseNames = hidTable.get(hex8(base));
  if (!baseNames) return `HID${(base >>> 16) & 0xff}-${base & 0xffff}`;
  let name = pickName(baseNames);
  for (const [bit, fn] of MOD_WRAPPERS) if (mods & bit) name = `${fn}(${name})`;
  return name;
}

// ---- behavior ----

/** 公式の display-name → devicetree のノード名 (zmk の app/dts/behaviors/*.dtsi の display-name と、ノードのラベル) */
export const DISPLAY_NAME_TO_NODE = {
  'Key Press': 'kp',
  'Key Toggle': 'kt',
  'Key Repeat': 'key_repeat',
  'Layer-Tap': 'lt',
  'Mod-Tap': 'mt',
  'Momentary Layer': 'mo',
  'To Layer': 'to',
  'Toggle Layer': 'tog',
  'Sticky Key': 'sk',
  'Sticky Layer': 'sl',
  'Transparent': 'trans',
  'None': 'none',
  'Caps Word': 'caps_word',
  'Grave/Escape': 'gresc',
  'Bluetooth': 'bt',
  'Output Selection': 'out',
  'Reset': 'sys_reset',
  'Bootloader': 'bootloader',
  'Studio Unlock': 'studio_unlock',
  'External Power': 'ext_power',
  'Underglow': 'rgb_ug',
  'Backlight': 'bl',
  'Mouse Key Press': 'mkp',
};

// dt-bindings/zmk/bt.h の BT_*_CMD、mouse.h のボタン (BIT(n))
const BT_COMMANDS = ['BT_CLR', 'BT_NXT', 'BT_PRV', 'BT_SEL', 'BT_CLR_ALL', 'BT_DISC'];
const MOUSE_BUTTONS = { 1: 'MB1', 2: 'MB2', 4: 'MB3', 8: 'MB4', 16: 'MB5' };

/** behavior のノード名 (& なし) */
export function behaviorNode(details, behaviorId) {
  if (behaviorId < 0) return 'none';   // 割り当てなし (behavior_id が負)
  const name = details?.displayName;
  if (!name) return `behavior_${behaviorId}`;
  if (DISPLAY_NAME_TO_NODE[name]) return DISPLAY_NAME_TO_NODE[name];
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return slug || `behavior_${behaviorId}`;
}

/** metadata の param1 / param2 の候補から、その引数の種類を決める: 'key' | 'layer' | 'num' | 'none' */
function paramKind(metadata, which) {
  const all = (metadata ?? []).flatMap((set) => set[which] ?? []);
  if (all.some((d) => d.hidUsage)) return 'key';
  if (all.some((d) => d.layerId)) return 'layer';
  if (all.some((d) => d.constant !== undefined || d.range)) return 'num';
  return 'none';
}

/**
 * 1 つのバインディングを ZMK のバインディング文字列にする。例: '&kp LEFT_SHIFT', '&lt 2 SPACE', '&mo 1'
 * @param {{ behaviorId: number, param1: number, param2: number }} binding
 * @param {Map<number, object>} behaviors - behaviorId -> getBehaviorDetails の応答
 * @param {Map<number, number>} layerIndexById - レイヤーの id -> 並び順の番号
 */
export function bindingToZmk(binding, behaviors, layerIndexById) {
  // proto3 は 0 を省くので、無ければ 0 (decodeMessage でも補うが、手で作った値でも崩れないように)
  binding = { behaviorId: binding.behaviorId ?? 0, param1: binding.param1 ?? 0, param2: binding.param2 ?? 0 };
  const details = behaviors.get(binding.behaviorId);
  const node = behaviorNode(details, binding.behaviorId);
  const parts = [`&${node}`];
  const meta = details?.metadata;
  const params = [[binding.param1, paramKind(meta, 'param1')], [binding.param2, paramKind(meta, 'param2')]];
  params.forEach(([value, kind], i) => {
    if (kind === 'none') return;
    if (kind === 'key') parts.push(hidUsageName(value));
    else if (kind === 'layer') parts.push(String(layerIndexById.get(value) ?? value));
    else if (node === 'bt' && i === 0) parts.push(BT_COMMANDS[value] ?? String(value));
    else if (node === 'mkp' && i === 0) parts.push(MOUSE_BUTTONS[value] ?? String(value));
    else parts.push(String(value));
  });
  // &bt BT_SEL / BT_DISC の 2 番目はプロファイル番号。BT_CLR などは引数が 1 つだけ
  if (node === 'bt' && parts.length >= 2 && parts[1] !== 'BT_SEL' && parts[1] !== 'BT_DISC') parts.length = 2;
  return parts.join(' ');
}

/**
 * Studio のキーマップ → { kind: 'zmk', name, layers }
 * @param {{ layers: { id: number, name: string, bindings: object[] }[] }} keymap
 * @param {Map<number, object>|Record<number, object>} behaviors
 */
export function convertKeymap(keymap, behaviors) {
  const map = behaviors instanceof Map ? behaviors : new Map(Object.entries(behaviors ?? {}).map(([k, v]) => [Number(k), v]));
  const layerIndexById = new Map((keymap?.layers ?? []).map((l, i) => [l.id ?? 0, i]));
  const layers = (keymap?.layers ?? []).map((l, i) => ({
    name: l.name || `Layer ${i}`,
    bindings: l.bindings.map((b) => bindingToZmk(b, map, layerIndexById)),
  }));
  return { kind: 'zmk', name: 'ZMK', layers };
}

/** キーマップの中で使われている behavior の id (重複なし、小さい順) */
export function usedBehaviorIds(keymap) {
  const ids = new Set();
  for (const l of keymap?.layers ?? []) for (const b of l.bindings) ids.add(b.behaviorId ?? 0);
  return [...ids].sort((a, b) => a - b);
}
