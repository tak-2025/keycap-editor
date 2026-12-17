/**
 * 刻印 (legend) を形の生成につなぐ場所 (ここ 1 か所だけ)。3D は geometry/legend.js (makeLegendHook / ensureLegendFonts)、
 * 画像の刻印 (legend_image) は geometry/image-legend.js (withImageLegend で文字の差し込み口に足す)。
 *
 *   const { options, notes, fontFailed } = await legendOptions(reg, p);
 *   generateKeycap(p, options);
 *
 * フォントが読めなかったとき (フォントのファイルを読めない、など) は、黙って代わりのフォントにせず、
 * notes に知らせを入れる (プレビューの注意の帯と、出力のステータスに出る)。fontFailed のときは、形をキャッシュしない
 * (次に読めたら、正しいフォントで作り直す)。
 */
import { hasLegend, hasTextLegend } from './domain/params.js';
import { makeLegendHook, ensureLegendFonts } from './geometry/legend.js';
import { withImageLegend } from './geometry/image-legend.js';

const hooks = new WeakMap();   // FontRegistry -> options.legend の関数 (使い回してよい)
let imageOnlyHook = null;      // フォントの一覧がないとき (画像の刻印はフォントを使わない)

/** ブラウザ版で使えなくなったフォントの id -> 代わりの id */
export const RETIRED_FONTS = Object.freeze({ ipa_gothic: 'biz_udgothic' });

/**
 * 前のプロジェクトに残っている、ブラウザ版では使えないフォント (IPA ゴシック) を、代わりのフォントに置き換える。
 * 刻印が文字のときだけ。{ p, notes }。置き換えないときは p をそのまま返す。
 */
export function replaceRetiredFont(p) {
  const to = RETIRED_FONTS[p?.legend_font];
  if (!to || !hasTextLegend(p)) return { p, notes: [] };
  return {
    p: { ...p, legend_font: to },
    notes: ['IPA ゴシックはブラウザ版では使えないため、BIZ UDゴシックで作りました'],
  };
}

/** 読めなかったフォントの知らせ */
export function fontFailedNote(reg, failed) {
  const names = failed.map((x) => reg?.entry?.(x.id)?.name ?? x.id);
  const why = failed.map((x) => x.error).filter(Boolean)[0];
  return `フォント ${names.join('、')} を読み込めなかったため、代わりのフォント (DejaVu Sans など) で刻印を作りました`
    + `${why ? ` (${why})` : ''}。ページを開き直してから、もう一度プレビューしてください`;
}

/**
 * 1 個のキーを作るときの options (buildKeycapParts / generateKeycap に渡す) と、刻印のフォントの知らせ。
 * @param {import('./geometry/font.js').FontRegistry} reg
 * @param {object} p  normalizeParams 済みのパラメータ
 */
export async function legendOptions(reg, p) {
  if (hasLegend(p) && p.legend_image && !hasTextLegend(p)) {   // 画像だけの刻印 (geometry/image-legend.js)。フォントは要らない
    if (reg) {
      if (!hooks.has(reg)) hooks.set(reg, withImageLegend(makeLegendHook(reg)));
      return { options: { legend: hooks.get(reg) }, notes: [], fontFailed: false };
    }
    imageOnlyHook ??= withImageLegend(null);
    return { options: { legend: imageOnlyHook }, notes: [], fontFailed: false };
  }
  if (!hasLegend(p) || !reg) return { options: {}, notes: [], fontFailed: false };
  const { failed } = await ensureLegendFonts(reg, p);
  // 読めなかったときの代わり (FontRegistry.resolve は dejavu に切り替える) も読み込んでおく
  if (failed?.length) await reg.ensure(['dejavu']);
  if (!hooks.has(reg)) hooks.set(reg, withImageLegend(makeLegendHook(reg)));
  const notes = failed?.length ? [fontFailedNote(reg, failed)] : [];
  return { options: { legend: hooks.get(reg) }, notes, fontFailed: notes.length > 0 };
}
