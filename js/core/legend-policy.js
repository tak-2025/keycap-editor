/**
 * 刻印の付け方 (全体の設定。キーごとの値は書き換えない) と、「実際に使う刻印文字」の決め方。
 *   none   無刻印 (全キー): 刻印なしで作る
 *   single 刻印あり: キーごとの刻印文字 (手で入れた値、「自動」や「全キーにキーマップの文字を登録」で入れた値)
 * 値の名前 'single' は、保存したプロジェクトの互換のために残す (表示は「刻印あり」)。古いプロジェクトの 'all' は 'single' として読む。
 * 生成・プレビュー・全体 3D・一括 ZIP・プレート出力・色の集計・図の表示は、すべてここを通す。
 */
import { state } from './state.js';
import { autoLegend, legacyAutoLegend, getSpecialStyle } from '../features/layout-import/labels.js';

export const LEGEND_POLICIES = ['none', 'single'];
export const normalizePolicy = (v) => (v === 'none' ? 'none' : 'single');   // 'all' (前の「刻印 (全キー)」) も含め、none 以外は刻印あり

/** 実際に使う刻印文字。label はキーのラベル、own はキーごとの刻印文字 */
export function effectiveLegend(policy, own) {
  return policy === 'none' ? '' : (own ?? '');
}

/** 実際に使うパラメータ。刻印ありならそのまま。無刻印では刻印文字も SVG の刻印も外す。 */
export function effectiveParams(key, p, policy = state.legendPolicy) {
  if (policy !== 'none') return p;
  const { legend_image: _img, ...rest } = p;
  return { ...rest, legend: '', legend_svg: '' };
}

/** 刻印文字が空のキー (SVG の刻印もないキー) にだけ、ラベルから決めた値を入れる。{ keyParams: 新しい配列, filled: 入れたキーの数 } */
export function fillEmptyLegends(keys, keyParams, style = getSpecialStyle()) {
  let filled = 0;
  const next = keys.map((k, i) => {
    const p = keyParams[i] ?? {};
    if (p.legend || p.legend_svg || p.legend_image) return keyParams[i];
    const legend = autoLegend(k.label, style);
    if (!legend) return keyParams[i];
    filled++;
    return { ...p, legend };
  });
  return { keyParams: next, filled };
}

/**
 * 読み込み (レイアウト・キーマップ・レイヤー切り替え) でラベルが変わったとき、刻印文字をラベルに合わせ直す。
 * 書き換えるのは「空」か「前のラベルから自動で決めた値のまま」のキーだけ。手で入れた値と SVG のキーは変えない。
 * 前のラベルとの比較は、記号表記 / 文字表記のどちらでも見る (表記を切り替えたあとでも追いかけられるように)。
 * { keyParams: 新しい配列, filled: 書き換えたキー数 }
 */
export function syncAutoLegends(oldKeys, newKeys, keyParams, style = getSpecialStyle()) {
  let filled = 0;
  const next = newKeys.map((k, i) => {
    const p = keyParams[i] ?? {};
    if (p.legend_svg || (p.legend_image && !p.legend)) return keyParams[i];
    const was = oldKeys[i]?.label;
    const own = p.legend ?? '';
    const untouched = own === '' || (was !== undefined && (own === autoLegend(was, 'text') || own === autoLegend(was, 'symbol')));
    if (!untouched) return keyParams[i];
    const legend = autoLegend(k.label, style);
    if (legend === own) return keyParams[i];
    filled++;
    return { ...p, legend };
  });
  return { keyParams: next, filled };
}

/**
 * 古いプロジェクト (刻印を 8 文字で機械的に切っていた時代。"Backspace" → "Backspac") を読んだとき、
 * 「その古い規則で自動に決めた値のまま」の刻印を、今の規則で付け直す。手で入れた値と SVG のキーは変えない。
 * 古い規則で切られたもの (ラベルが 8 文字を超える) だけが対象。{ keyParams: 新しい配列, filled: 書き換えたキー数 }
 */
export function upgradeLegacyLegends(keys, keyParams, style = getSpecialStyle()) {
  let filled = 0;
  const next = keyParams.map((p, i) => {
    const label = keys[i]?.label;
    if (!p || p.legend_svg || p.legend_image || !p.legend || !label || label.length <= 8) return p;
    if (p.legend !== legacyAutoLegend(label, 'text') && p.legend !== legacyAutoLegend(label, 'symbol')) return p;
    const legend = autoLegend(label, style);
    if (legend === p.legend) return p;
    filled++;
    return { ...p, legend };
  });
  return { keyParams: next, filled };
}

/**
 * 全キーの刻印文字を、そのキーのラベルから「自動」と同じ規則で決めて書き込む (手で入れた値も上書きする)。
 * 画像のみの刻印のキーは書き換えない (文字＋画像のキーは文字を更新する)。SVG は書き換えない (SVG のあるキーも、刻印文字だけ書き換える。SVG があるときは SVG が刻まれる)。
 * ラベルのないキーは刻印文字を空にする。{ keyParams: 新しい配列, filled: 文字を入れたキー数, empty: ラベルがなく空にしたキー数 }
 */
export function registerAllLegends(keys, keyParams, style = getSpecialStyle()) {
  let filled = 0, empty = 0;
  const next = keys.map((k, i) => {
    if (keyParams[i]?.legend_image && !keyParams[i]?.legend) return keyParams[i];   // 画像のみのキーは文字を入れない (文字＋画像のキーは文字を更新する)
    const legend = autoLegend(k.label, style);
    if (legend) filled++; else empty++;
    return { ...(keyParams[i] ?? {}), legend };
  });
  return { keyParams: next, filled, empty };
}
