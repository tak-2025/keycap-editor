/** 出力の「対象 × 形式 × まとめ方」の組み合わせから、呼ぶエンジンの操作・ファイル名・1 行の説明を決める
 *  (純粋関数。DOM に触らない)。 */

import { legendColorUsed } from '../../core/colors.js';
import { MAX_PIECES, MAX_COUNT } from '../../core/key-edit.js';
import { withExt } from './export-options.js';

export const FORMATS = ['stl', '3mf', 'stl-color'];       // STL / 3MF / 色ごとの STL (ZIP)
export const BUNDLES = ['per-key', 'single', 'plates'];   // キーごと / 1 枚にまとめる / プレートごと

/**
 * 目的別のワンクリック選択。既存の選択肢 (対象 × 形式 × まとめ方、レジンは傾斜角) をまとめて決めるだけ。
 * 組み合わせが使えるかは、そのあと planExport が判定する。tilt は度 (省略すると今の設定のまま)。
 */
export const EXPORT_PRESETS = {
  'try-one':     { scope: 'selected', format: 'stl', bundle: 'per-key' },
  'mono-sheet':  { scope: 'all', format: 'stl', bundle: 'single', tilt: 0 },
  'multi-sheet': { scope: 'all', format: '3mf', bundle: 'single', tilt: 0 },
  resin:         { scope: 'all', format: 'stl', bundle: 'plates', tilt: 105 },
};

/** 形式に対して選べるまとめ方 ({ok, reason} の表)。色ごとの STL は、プレートごと (色別のファイル) だけ。 */
export function bundleAvailability(format) {
  const colorOnly = format === 'stl-color';
  const why = '色ごとの STL はプレートごとの出力だけです';
  return {
    'per-key': { ok: !colorOnly, reason: colorOnly ? why : '' },
    single: { ok: !colorOnly, reason: colorOnly ? why : '' },
    plates: { ok: true, reason: '' },
  };
}

/** 形式の選べる条件。色ごとの STL は、色を指定したキーが対象にあるときだけ。 */
export function formatAvailability({ hasColors }) {
  return {
    stl: { ok: true, reason: '' },
    '3mf': { ok: true, reason: '' },
    'stl-color': { ok: !!hasColors, reason: hasColors ? '' : '色を指定したキー (多色の設定) がありません' },
  };
}

/** 選んでいる形式で使えないまとめ方なら、使えるものに直す。 */
export function effectiveBundle(format, bundle) {
  return bundleAvailability(format)[bundle]?.ok ? bundle : 'plates';
}

const safe = (s) => String(s || 'key').replace(/[^a-zA-Z0-9]/g, '_');

/**
 * @param {object} o
 *   scope         'selected' | 'all'
 *   count         対象のキーの数 (種類。キーごとのファイルの数)
 *   pieces        個数を数えた総数 (1 枚にまとめる・プレートごとで並べる数。省略すると count)
 *   keyCount      対象が 1 キーのときのそのキーの実際の個数 (2 以上なら、1 ファイルは 1 枚に並べた配置になる。省略は 1)
 *   maxCount      キーごとの実際の個数の最大 (エンジンの 1 キーの上限 200 を超えたら止める。省略は 1)
 *   fileBase      入力したファイル名 (拡張子なし・整形済み。空なら既定の名前)
 *   selectedCount 選んでいるキーの数 (scope が selected のとき 1 以上が必要)
 *   format        FORMATS のどれか
 *   bundle        BUNDLES のどれか
 *   hasColors     対象に色を指定したキーがあるか
 *   slicer        'bambu' | 'prusa' | 'generic' (3MF のとき)
 *   plateCount    プレートごとのとき、配置の計算で分かった枚数 (なければ null)
 *   keyLabel, keyW  対象が 1 キーのときのファイル名用
 * @returns {{ok, reason, kind, op, query, fileName, usesLayout, usesSlicer, summary}}
 *   kind: 'single-key' | 'batch' | 'print-layout' | 'plates'
 *   op  : 呼ぶエンジンの操作 (engine/service.js)。generate (旧 /api/generate) | batch (旧 /api/batch_generate) |
 *         printLayout (旧 /api/print_layout) | platesExport (旧 /api/plates/export)
 */
export function planExport(o) {
  const fail = (reason) => ({ ok: false, reason, kind: null, op: null, query: {}, fileName: null,
    usesLayout: false, usesSlicer: false, summary: '' });
  if (!FORMATS.includes(o.format)) return fail('形式を選んでください');
  if (!BUNDLES.includes(o.bundle)) return fail('まとめ方を選んでください');
  if (o.scope === 'selected' && !(o.selectedCount > 0)) return fail('キーを選択してください');
  if (!(o.count > 0)) return fail('出力するキーがありません');
  if (o.format === 'stl-color' && !o.hasColors) return fail('色を指定したキー (多色の設定) がありません');
  const bundle = effectiveBundle(o.format, o.bundle);
  const is3mf = o.format === '3mf';
  const ext = is3mf ? '3mf' : 'stl';
  const n = o.count;
  const pieces = o.pieces ?? n;
  const kc = o.keyCount ?? 1;
  if (pieces > MAX_PIECES) {
    return fail(`合計は ${MAX_PIECES} 個までです（今は ${pieces} 個）。個数かセット数を減らしてください`);
  }
  if (!(n > 1 && bundle === 'per-key') && (o.maxCount ?? 1) > MAX_COUNT) {
    return fail(`1 つのキーは ${MAX_COUNT} 個までです（今は ${o.maxCount} 個）。個数かセット数を減らしてください`);
  }
  const fb = o.fileBase || '';
  // 1 キーで個数が 2 以上のときの「1 ファイル」は、1 枚に並べた配置にする
  const repeated = bundle === 'per-key' && n === 1 && kc > 1;
  const base = { ok: true, reason: '', usesLayout: bundle !== 'per-key' || repeated, usesSlicer: is3mf };
  const slicerQuery = is3mf ? { format: '3mf', slicer: o.slicer || 'bambu' } : {};
  let r;
  const keyStem = `keycap_${safe(o.keyLabel)}_${o.keyW ?? 1}u`;
  if (repeated) {
    r = { kind: 'print-layout', op: 'printLayout', query: {}, fileName: withExt(fb, `${keyStem}_x${kc}`, ext), files: `1 枚、${pieces} キー` };
  } else if (bundle === 'per-key' && n === 1) {
    const fileName = withExt(fb, keyStem, ext);
    r = { kind: 'single-key', op: 'generate', query: slicerQuery, fileName, files: '1 ファイル' };
  } else if (bundle === 'per-key') {
    const fileName = withExt(fb, is3mf ? 'keycaps_3mf' : 'keycaps', 'zip');
    r = { kind: 'batch', op: 'batch', query: {}, fileName, files: `${n} ファイル` };
  } else if (bundle === 'single') {
    r = { kind: 'print-layout', op: 'printLayout', query: {}, fileName: withExt(fb, 'print_layout', ext), files: `1 枚、${pieces} キー` };
  } else {
    const fileName = withExt(fb, o.format === 'stl-color' ? 'keycaps_by_color_stl' : `plates_${ext}`, 'zip');
    const plates = o.plateCount > 0 ? `プレート ${o.plateCount} 枚、` : 'プレートごと、';
    r = { kind: 'plates', op: 'platesExport', query: {}, fileName, files: `${plates}${pieces} キー` };
  }
  const { files, ...rest } = r;
  return { ...base, ...rest, summary: `${r.fileName}（${files}）` };
}

/** 積層ピッチを エンジンに渡すか: 3MF で、設定ファイルを書くスライサー (bambu / prusa) のとき。 */
export function sendsLayerHeight(format, slicer) {
  return format === '3mf' && slicer !== 'generic';
}

/** 刻印の色が別の部品として効くか (inlay / raised で刻印があり、刻印の色が #RRGGBB で指定されている)。本体の色だけなら偽 */
const hasLegendColor = (p) => legendColorUsed(p) && /^#[0-9a-fA-F]{6}$/.test(p.legend_color ?? '');

/**
 * 「選んだキーを STL」で止めるか。STL は刻印の色を別の部品として表せないので、
 * 刻印の色が効くキー (colors.js の legendColorUsed + 色の指定) があれば案内の文を返す。
 * 本体の色だけのキーは、同じ形をその色のフィラメントで刷ればよいので止めない。
 * @param {Array<{label: string, params: object}>} items 出力するキーと、有効な刻印を反映したパラメータ
 * @returns {string|null} 止めるときの文。止めないなら null
 */
export function quickStlBlockMessage(items) {
  const colored = items.filter(it => hasLegendColor(it.params ?? {}));
  if (!colored.length) return null;
  const names = colored.slice(0, 3).map(it => `「${it.label || '(無印)'}」`).join('');
  const who = colored.length === 1 ? `キー${names}` : `${colored.length} キー (${names}${colored.length > 3 ? ' ほか' : ''})`;
  return `${who}は刻印の色を指定しているので、STL では色を表せません。「STL / 3MF を出力…」から 3MF で出力してください`;
}
