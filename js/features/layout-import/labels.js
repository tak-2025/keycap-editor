/**
 * キーコード名 → 表示ラベルの対応表。
 * 表は data/zmk_key_labels.json (ZMK) と data/qmk_keycode_labels.json (QMK / Vial) だけに置く。
 * 形式は { 正式名: { label, aliases: [別名...] } }。正式名と別名のどちらでも引ける。
 */

const tables = { zmk: new Map(), qmk: new Map() };

/** JSON (data/*.json の中身) から 名前 → ラベル の Map を作る */
export function buildLabelTable(json) {
  const map = new Map();
  for (const [name, ent] of Object.entries(json ?? {})) {
    if (typeof ent?.label !== 'string') continue;
    map.set(name, ent.label);
    for (const a of ent.aliases ?? []) map.set(a, ent.label);
  }
  return map;
}

/** 読み込んだ JSON を登録する ({ zmk, qmk } のどちらか、または両方) */
export function setLabelTables({ zmk, qmk } = {}) {
  if (zmk) tables.zmk = buildLabelTable(zmk);
  if (qmk) tables.qmk = buildLabelTable(qmk);
}

/** 表にあればラベル、なければ undefined */
export const zmkTableLabel = (name) => tables.zmk.get(name);
export const qmkTableLabel = (name) => tables.qmk.get(name);

/**
 * 表を HTTP で取得して登録する。bases を順に試し、最初に読めたものを使う (ファイルごと)。
 * 例: frontend だけを配信している (python -m http.server 3000) と ./data/ は無いので、backend の /data/ が次の候補になる。
 * 失敗しても止めない (キー名がそのまま刻印に出る)。どちらが読めたかを返す。
 */
export async function loadLabelTables(bases = ['data/']) {
  const get = async (file) => {
    const errors = [];
    for (const base of [].concat(bases)) {
      try {
        const res = await fetch(base + file);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch (err) {
        errors.push(`${base}${file}: ${err.message}`);
      }
    }
    console.warn(`${file} を読めませんでした (${errors.join(' / ')})。キー名をそのまま使います`);
    return null;
  };
  const [zmk, qmk] = await Promise.all([get('zmk_key_labels.json'), get('qmk_keycode_labels.json')]);
  setLabelTables({ zmk, qmk });
  return { zmk: !!zmk, qmk: !!qmk };
}

/** ZMK のラベル表が読み込み済みか */
export const zmkTableLoaded = () => tables.zmk.size > 0;

/**
 * 特殊キーの表記: 文字 (Shift) / 記号 (⇧)。キーマップを読み込んだときと、刻印の「自動」ボタンが使う。
 * 記号は、data/legend_symbols.json の記号だけ (DejaVu Sans にない字は、backend が 1 文字ずつ代わりの記号フォントで刻む)。
 * Space は、空欄にせず ␣ にする: 空欄だと「刻印なし」「未割り当て」と見分けがつかず、レイヤーを切り替えたときに読み取れない。
 */
export const SPECIAL_SYMBOLS = {
  Esc: '⎋', Shift: '⇧', Ctrl: '⌃', Alt: '⌥', Win: '⊞',
  Enter: '⏎', BS: '⌫', Del: '⌦', Tab: '⇥', Space: '␣',
  PgUp: '⇞', PgDn: '⇟', Home: '⇱', End: '⇲',
  Caps: '⇪', Eject: '⏏',
};

export const SPECIAL_STYLES = ['text', 'symbol'];
const STYLE_KEY = 'specialKeyStyle';
let specialStyle = 'text';

export const getSpecialStyle = () => specialStyle;
export function setSpecialStyle(style) {
  specialStyle = SPECIAL_STYLES.includes(style) ? style : 'text';
}

/** 保存してある表記を読む (使えない環境では 'text') */
export function savedSpecialStyle() {
  try {
    const v = localStorage.getItem(STYLE_KEY);
    return SPECIAL_STYLES.includes(v) ? v : 'text';
  } catch { return 'text'; }
}
export function saveSpecialStyle(style) {
  try { localStorage.setItem(STYLE_KEY, style); } catch { /* 保存できなくても動く */ }
}

/** ラベルを、今の表記にする。記号の表記のとき、対応のあるラベルだけ記号にする (他はそのまま)。 */
export function styleLabel(label, style = specialStyle) {
  return style === 'symbol' && Object.hasOwn(SPECIAL_SYMBOLS, label) ? SPECIAL_SYMBOLS[label] : label;
}

/**
 * 長いキー名 → 標準的な短い表記 (空白・大小文字は区別しない)。表にない名前は切らずにそのまま使う。
 * 記号表記のときは、短くした表記を SPECIAL_SYMBOLS で記号にする (Backspace → BS → ⌫)。
 */
export const LONG_NAME_ALIASES = {
  backspace: 'BS', capslock: 'Caps', pageup: 'PgUp', pagedown: 'PgDn', delete: 'Del', insert: 'Ins',
  escape: 'Esc', printscreen: 'PrtSc', scrolllock: 'ScrLk', numlock: 'Num', control: 'Ctrl', return: 'Enter',
};
export const shortenLabel = (label) => LONG_NAME_ALIASES[String(label).replace(/\s+/g, '').toLowerCase()] ?? label;

/**
 * 刻印文字の「自動」: キーのラベルから刻印文字を決める (特殊キーの表記を反映)。「自動」と「自動（全キー）」で共通。
 * 8 文字で機械的に切ると "Backspac" のようになるので、切らない。長い名前は表で短くし、表にない名前はそのまま残す。
 * 上限 LEGEND_MAX_CHARS (backend の legend の最大文字数と同じ) を超える分だけは、API が受け付けないので切る。
 * 注意: backend は刻印の大きさを文字数で縮めない (高さ固定)。長い文字は天面からはみ出すことがある。
 */
export const LEGEND_MAX_CHARS = 12;
export function autoLegend(label, style = specialStyle) {
  return styleLabel(shortenLabel(label ?? ''), style).substring(0, LEGEND_MAX_CHARS);
}

/** 古い規則 (8 文字で切るだけ) の結果。古いプロジェクトの刻印が「自動で付けた値」かを調べるためだけに使う */
export const legacyAutoLegend = (label, style = specialStyle) => styleLabel(label ?? '', style).substring(0, 8);
