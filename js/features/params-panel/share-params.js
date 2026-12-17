/**
 * キーごとに違う項目 (全キーへの配布・ペーストで上書きしない項目) の定義。
 * 刻印の文字 (legend)、ホーミング (homing_*)、mm で直接指定した寸法はキーごとに違うので、
 * 形の共通項目だけを配る。刻印の深さ・書体・大きさ・揃え・ずれは全キーに配る (SVG は文字と同じくキーごと)。多色の項目 (刻印の方式 legend_mode と色 body_color / legend_color) は
 * まとめて変えたいので、ここには入れず、全キーに配る。DOM に触らない (node のテストから使う)。
 */
import { DEFAULT_PARAMS } from '../../core/constants.js';
import { MM_SIZE_KEYS as MM_KEYS, inferSizeMode } from './size-mode.js';
import { flipInsets } from './top-inset.js';

export const KEY_SPECIFIC_PARAM_KEYS = [
  'legend', 'legend_svg', 'legend_svg_name',
  'homing_type', 'homing_height', 'homing_length', 'homing_width', 'homing_offset',
  'bottom_w_mm', 'bottom_d_mm', 'top_w_mm', 'top_d_mm',
];

/**
 * キーごとの項目のうち、DEFAULT_PARAMS にない (指定がなければ項目ごと持たない) もの。画像の刻印 (legend_image) と、画面だけの付随情報。
 * 文字の刻印と同じく、キーごとに違うので配らず、各キーのまま残す (落とさない)。
 */
export const OPTIONAL_KEY_SPECIFIC_PARAM_KEYS = ['legend_image', 'legend_image_info'];

/** 全キーに配る項目 (DEFAULT_PARAMS のうち、キーごとの項目を除いた残り。新しい項目は自動でここに入る) */
export const SHARED_PARAM_KEYS = Object.keys(DEFAULT_PARAMS).filter(k => !KEY_SPECIFIC_PARAM_KEYS.includes(k));

/**
 * 上面の U 指定 (top_width_u / top_depth_u) は、底面に対する割合ではなく「ピッチ × U − クリアランス」の絶対寸法。
 * そのまま配ると 2U のキーの上面が 0.75U 相当の細さになるので、元のキーとの差 (すぼまる量) をそろえて、キーごとの値に換算して配る。
 * 値 = 各キーの大きさ (U) − (元のキーの大きさ (U) − 元の値)。クリアランスは打ち消し合う。
 */
export const TOP_U_PARAM_KEYS = [['top_width_u', 'w'], ['top_depth_u', 'h']];
export const TOP_U_MIN = 0.5; // backend のスキーマの下限

/** 上面の U 値 v を、大きさ from (U) のキーから大きさ to (U) のキーへ、すぼまる量をそろえて換算する。null (=底面と同じ) はそのまま */
export function convertTopU(v, from, to) {
  if (v == null) return v;
  const out = to - (from - v);
  return Math.round(Math.max(TOP_U_MIN, out) * 1000) / 1000;
}

/** 注意書き用: 配らない項目の説明 */
export const NOT_SHARED_NOTE = '刻印の文字、ホーミング、mm 指定の寸法は配りません。上面の U 指定は、キーの大きさに合わせて、すぼまる量をそろえて配ります';

/**
 * 現在の設定 shared を、各キーの設定 existing に配る。キーごとの項目は existing のまま残す。
 * opts: { from: {w,h} 元のキーの大きさ (U), to: {w,h} このキーの大きさ (U), skipTopU: true なら上面の U 指定は触らない (mm 指定のとき), shareImage: true なら背景画像も配る }
 */
export function applySharedParams(existing, shared, opts = {}) {
  const base = { ...DEFAULT_PARAMS, ...existing };
  const merged = { ...base, ...shared };
  const shareImg = opts.shareImage ?? Boolean(shared.legend_image && (shared.legend || (shared.legend_svg ?? '').trim()));
  const keySpecificKeys = shareImg ? KEY_SPECIFIC_PARAM_KEYS : [...KEY_SPECIFIC_PARAM_KEYS, ...OPTIONAL_KEY_SPECIFIC_PARAM_KEYS];
  for (const k of keySpecificKeys) { if (base[k] === undefined) delete merged[k]; else merged[k] = base[k]; }
  if (shareImg) {
    for (const k of OPTIONAL_KEY_SPECIFIC_PARAM_KEYS) {
      if (shared[k] === undefined) delete merged[k]; else merged[k] = shared[k];
    }
  }
  const { from = { w: 1, h: 1 }, to = { w: 1, h: 1 }, skipTopU = false } = opts;
  for (const [k, dim] of TOP_U_PARAM_KEYS) {
    // このキーが mm 指定 (mm の寸法が入っている) なら、上面の U は使われないので触らない
    if (skipTopU || MM_KEYS.some(m => base[m] != null)) merged[k] = base[k];
    else merged[k] = convertTopU(shared[k], from[dim] ?? 1, to[dim] ?? 1);
  }
  return merged;
}

/** 符号を反転する (0 は -0 にしない) */
const neg = (v) => (v ? -v : 0);

/**
 * 共通の配り方 (全キーに適用・グループの連動が使う)。shared (元のキーの設定) を targets に配り、新しい設定の配列を返す。
 * targets: [{ existing: そのキーの今の設定, size: {w,h} そのキーの大きさ (U), flip?: {lr, tb}, skip?: true なら既存のままで変更しない }]
 *   flip.lr が true なら左右チルト (tilt_y) の符号を反転して、flip.tb が true なら前後チルト (tilt_x) の符号を反転して入れる。
 *   (刻印の位置 legend_dx/dy・揃えは反転しない)
 * from: 元のキーの大きさ (U)。mm: 元のキーが mm 指定なら true (省略時は shared から判定)。
 * shareImage: true なら背景画像 (legend_image / legend_image_info) も全対象キーに配る (省略時は文字＋画像のとき自動で true)。
 */
export function distributeParams(shared, from, targets, { mm, shareImage } = {}) {
  const isMm = mm ?? (inferSizeMode(shared) === 'mm');
  const src = { ...shared };
  // mm 指定のキーのクリアランスは既定値に置き換わっているだけなので、ほかのキーのクリアランスを上書きしない
  if (isMm) delete src.bottom_clearance_mm;
  return targets.map(({ existing, size, flip, skip }) => {
    if (skip) return { ...DEFAULT_PARAMS, ...(existing ?? {}) };
    // 辺ごとのすぼめる量は mm の形の設定。反転するキーでは左右 (l と r)・上下 (b と f) を入れ替えて配る
    const s = flipInsets(src, flip ?? {});
    if (flip?.lr && s.tilt_y != null) s.tilt_y = neg(s.tilt_y);
    if (flip?.tb && s.tilt_x != null) s.tilt_x = neg(s.tilt_x);
    return applySharedParams(existing ?? {}, s, { from, to: size, skipTopU: isMm, shareImage });
  });
}
