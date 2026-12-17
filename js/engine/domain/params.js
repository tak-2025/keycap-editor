/**
 * KeycapParams (archive/backend/domain/params.py) と、API の制約 (archive/backend/api/schemas.py) の移植。
 *
 * 純粋な ES モジュール (DOM にも Node 固有の API にも依存しない)。
 *
 * フィールド名は Python の KeycapParams と同じ snake_case のまま。
 *   DEFAULTS                  : 既定値 (KeycapParams() と同じ)
 *   normalizeParams(raw)      : 既定値の補完 + 検証 (KeycapRequest の検証と同じ文言)。エラーは ParamsError
 *   FIELD_CONSTRAINTS         : フィールドごとの制約 (schemas.py の _CONSTRAINTS)
 *
 * Python のメソッド -> JS の関数 (すべて第 1 引数に params オブジェクト p を取る)
 *   full_height_mm()          -> fullHeightMm(p)
 *   stem_max_depth()          -> stemMaxDepth(p)
 *   effective_stem_depth()    -> effectiveStemDepth(p)
 *   has_legend()              -> hasLegend(p)       (画像の刻印 legend_image も「刻印あり」。新規)
 *   is_convex()               -> isConvex(p)
 *   convex_extra_mm()         -> convexExtraMm(p)
 *   key_width_mm()            -> keyWidthMm(p)      (別名 bottomWidth)
 *   key_depth_mm()            -> keyDepthMm(p)      (別名 bottomDepth)
 *   outline_spec()            -> outlineSpec(p)     ({kind, sides, ratio, style}。geometry.shapes.Shape と同じ形のプレーンな object)
 *   upper_spec()              -> upperSpec(p)
 *   is_stepped()              -> isStepped(p)
 *   ring_active()             -> ringActive(p)
 *   ring_arc()                -> ringArc(p)
 *   ring_neck_d()             -> ringNeckD(p)
 *   ring_upper_d()            -> ringUpperD(p)
 *   ring_groove_r()           -> ringGrooveR(p)
 *   ring_groove_zc()          -> ringGrooveZc(p)
 *   ring_groove_cx()          -> ringGrooveCx(p)
 *   ring_groove_dz()          -> ringGrooveDz(p)
 *   ring_arc_top_chamfer()    -> ringArcTopChamfer(p)
 *   ring_rim_z()              -> ringRimZ(p)
 *   ring_barb_d()             -> ringBarbD(p)
 *   ring_barb_prot()          -> ringBarbProt(p)
 *   ring_neck_z()             -> ringNeckZ(p)
 *   ring_barb_land()          -> ringBarbLand(p)
 *   ring_barb_top_z()         -> ringBarbTopZ(p)
 *   upper_base_w_mm()         -> upperBaseWMm(p)
 *   upper_base_d_mm()         -> upperBaseDMm(p)
 *   sides_active()            -> sidesActive(p)
 *   top_cx_mm()               -> topCxMm(p)
 *   top_cy_mm()               -> topCyMm(p)
 *   top_width_mm()            -> topWidthMm(p)      (別名 topWidth)
 *   top_depth_mm()            -> topDepthMm(p)      (別名 topDepth)
 *   _raw_top_depth()          -> rawTopDepth(p)
 *   KeycapParams.fdm_preset() -> fdmPreset(overrides)
 *   KeycapParams.sla_preset() -> slaPreset(overrides)
 * 定数: KEY_UNIT, LEGEND_INLAY_MIN_DEPTH, LEGEND_MARGIN_MM, LEGEND_ALIGNS (Python と同名)
 * 補足: おすすめ傾斜角 (recommend_tilt) は layout/tilt-area.js の recommendTilt、
 *       四隅の高さ (calc_corner_heights) は layout/corner-heights.js の calcCornerHeights。
 */

import { normalizeLegendImage, keyImageColorError, hasLegendImage } from './legend-image.js';

export const KEY_UNIT = 19.05;
export const LEGEND_INLAY_MIN_DEPTH = 0.6;
export const LEGEND_MARGIN_MM = 1.0;
export const LEGEND_ALIGNS = Object.freeze(
  ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right']);

/** 検証エラー。message は「フィールド名: メッセージ」を ; でつないだもの。errors に個別の内訳 ({field, type, msg}) */
export class ParamsError extends Error {
  constructor(errors) {
    super(errors.map(e => `${e.field}: ${e.msg}`).join('; '));
    this.name = 'ParamsError';
    this.errors = errors;
  }
}

// 既定値 (KeycapParams のフィールドの順番どおり。検証エラーもこの順に並ぶ)
export const DEFAULTS = Object.freeze({
  pitch_mm: KEY_UNIT,
  width_u: 1.0,
  height_u: 1.0,
  cap_height: 5.0,
  top_thickness: 1.5,
  wall_thickness: 1.2,
  corner_radius: 0.5,            // API には出さない
  bottom_w_mm: null,
  bottom_d_mm: null,
  bottom_clearance_mm: 1.55,
  top_width_u: null,
  top_depth_u: null,
  top_w_mm: null,
  top_d_mm: null,
  top_inset_mode: 'size',
  top_inset_l: 0.0,
  top_inset_r: 0.0,
  top_inset_b: 0.0,
  top_inset_f: 0.0,
  outline_shape: 'rect',
  round_style: 'stadium',
  outline_sides: 6,
  outline_star_ratio: 0.5,
  cap_style: 'normal',
  step_height: 1.5,
  step_inset: 1.0,
  upper_shape: 'rect',
  upper_sides: 6,
  base_corner_r: 0.0,
  base_edge_r: 0.0,
  star_inner_ratio: 0.5,
  ring_fit: false,
  ring_id: 10.0,
  ring_od: 14.0,
  ring_t: 2.0,
  ring_interference: 0.3,
  ring_clearance: 0.15,
  ring_groove: 'arc',
  tilt_x: 0.0,
  tilt_y: 0.0,
  tilt_smooth: 0.0,
  side_smooth: 0.0,
  dish_type: 'none',
  dish_depth: 0.5,
  dish_radius_pct: 90.0,
  dish_shape: 'concave',
  dish_axis: 'y',
  convex_height: 0.5,
  legend: '',
  legend_depth: 0.3,
  legend_font: 'auto',
  legend_size_mm: null,
  legend_align: 'center',
  legend_dx_mm: 0.0,
  legend_dy_mm: 0.0,
  legend_svg: '',
  legend_mode: 'engrave',
  legend_raise_mm: 0.4,
  body_color: null,
  legend_color: null,
  homing_type: 'none',
  homing_height: 0.4,
  homing_length: 3.0,
  homing_width: 0.8,
  stem_type: 'mx',
  printer_type: 'fdm',
  tolerance: 0.2,
  stem_depth: 2.8,
  stem_align_wall: false,
  fdm_stem_trim: 0.0,
  mx_lead_in: 0.4,
  mx_housing_d: 5.5,
  vent_direction: '+y',
  safe_fillet: false,           // 内部用 (API には出さない)
});

const num = (ge, le, optional = false) => ({ t: 'float', ge, le, optional });
const int = (ge, le) => ({ t: 'int', ge, le });
const lit = (...v) => ({ t: 'lit', values: v });
const str = (extra = {}) => ({ t: 'str', ...extra });
const bool = () => ({ t: 'bool' });

const HEX_COLOR = '^#[0-9a-fA-F]{6}$';

/** フィールドごとの制約 (schemas.py の _CONSTRAINTS と同じ範囲。corner_radius / safe_fillet は API に出さないので無い) */
export const FIELD_CONSTRAINTS = Object.freeze({
  pitch_mm: num(15.0, 20.0),
  width_u: num(0.5, 8.0),
  height_u: num(0.5, 8.0),
  cap_height: num(2.0, 15.0),
  top_thickness: num(0.8, 15.0),
  wall_thickness: num(0.8, 3.0),
  bottom_w_mm: num(3.0, 300.0, true),
  bottom_d_mm: num(3.0, 300.0, true),
  bottom_clearance_mm: num(0.0, 5.0),
  top_width_u: num(0.5, 8.0, true),
  top_depth_u: num(0.5, 8.0, true),
  top_w_mm: num(3.0, 300.0, true),
  top_d_mm: num(3.0, 300.0, true),
  top_inset_mode: lit('size', 'sides'),
  top_inset_l: num(0.0, 100.0),
  top_inset_r: num(0.0, 100.0),
  top_inset_b: num(0.0, 100.0),
  top_inset_f: num(0.0, 100.0),
  outline_shape: lit('rect', 'round', 'polygon', 'star'),
  round_style: lit('stadium', 'ellipse'),
  outline_sides: int(3, 12),
  outline_star_ratio: num(0.3, 0.8),
  cap_style: lit('normal', 'stepped'),
  step_height: num(0.6, 14.4),
  step_inset: num(0.3, 3.0),
  upper_shape: lit('rect', 'polygon', 'round', 'star'),
  upper_sides: int(3, 12),
  base_corner_r: num(0.0, 3.0),
  base_edge_r: num(0.0, 3.0),
  star_inner_ratio: num(0.3, 0.8),
  ring_fit: bool(),
  ring_id: num(4.5, 40.0),
  ring_od: num(5.0, 50.0),
  ring_t: num(0.5, 6.0),
  ring_interference: num(0.0, 0.8),
  ring_clearance: num(0.0, 0.5),
  ring_groove: lit('arc', 'straight'),
  tilt_x: num(-20.0, 20.0),
  tilt_y: num(-20.0, 20.0),
  tilt_smooth: num(0.0, 3.0),
  side_smooth: num(0.0, 3.0),
  dish_type: lit('none', 'spherical', 'cylindrical'),
  dish_depth: num(0.1, 3.0),
  dish_radius_pct: num(20.0, 120.0),
  dish_shape: lit('concave', 'convex'),
  dish_axis: lit('x', 'y'),
  convex_height: num(0.2, 1.0),
  legend: str({ maxLength: 12 }),
  legend_depth: num(0.1, 1.0),
  legend_font: str({ pattern: '^[a-z0-9_]{1,40}$' }),
  legend_size_mm: num(1.0, 30.0, true),
  legend_align: lit(...LEGEND_ALIGNS),
  legend_dx_mm: num(-15.0, 15.0),
  legend_dy_mm: num(-15.0, 15.0),
  legend_svg: str({ maxLength: 60000 }),
  legend_mode: lit('engrave', 'inlay', 'raised'),
  legend_raise_mm: num(0.2, 1.0),
  legend_inlay_full: { ...bool(), optional: true },   // 埋め込みを天面の厚みいっぱいまで (未指定 = false。DEFAULTS には入れない)
  body_color: { ...str({ pattern: HEX_COLOR }), optional: true },
  legend_color: { ...str({ pattern: HEX_COLOR }), optional: true },
  // 画像の刻印 (domain/legend-image.js)。新規。DEFAULTS には無い (旧版と同じ形のため。指定がなければ項目なし)。
  // 中身の検査は normalizeParams の最後 (printer_type などを使うため)
  legend_image: { t: 'image', optional: true },
  homing_type: lit('none', 'bar', 'bump'),
  homing_height: num(-1.5, 1.5),
  homing_length: num(0.5, 10.0),
  homing_width: num(0.3, 5.0),
  // 新規。DEFAULTS には無い (旧版と同じ形のため。指定がなければ項目なし = 0 = 自動)。中心から手前への距離 mm。0 = 自動 (旧版の位置 + 1.5mm)
  homing_offset: { ...num(0.0, 10.0), optional: true },
  stem_type: lit('mx', 'choc_v2', 'choc_v1', 'alps', 'none'),
  printer_type: lit('fdm', 'sla'),
  tolerance: num(0.0, 0.5),
  stem_depth: num(1.0, 5.0),
  stem_align_wall: bool(),
  fdm_stem_trim: num(0.0, 0.7),
  mx_lead_in: num(0.0, 0.5),
  mx_housing_d: num(5.2, 6.4),
  vent_direction: lit('+y', '-y', '+x', '-x', 'none'),
});

// pydantic の文言に合わせた「A, B or C」
function orJoin(vals) {
  const q = vals.map(v => `'${v}'`);
  return q.length === 1 ? q[0] : `${q.slice(0, -1).join(', ')} or ${q[q.length - 1]}`;
}

const BOOL_TRUE = new Set(['1', 'on', 't', 'true', 'y', 'yes']);
const BOOL_FALSE = new Set(['0', 'off', 'f', 'false', 'n', 'no']);

/** 1 つの値を検証して正規化する。失敗したら {type, msg} を返す (成功は {value}) */
function checkField(spec, v) {
  switch (spec.t) {
    case 'float':
    case 'int': {
      const isInt = spec.t === 'int';
      let n;
      if (typeof v === 'number') n = v;
      else if (typeof v === 'boolean') n = v ? 1 : 0;
      else if (typeof v === 'string') {
        const s = v.trim();
        n = s === '' ? NaN : Number(s);
        if (Number.isNaN(n)) {
          return { type: isInt ? 'int_parsing' : 'float_parsing',
                   msg: isInt ? 'Input should be a valid integer, unable to parse string as an integer'
                              : 'Input should be a valid number, unable to parse string as a number' };
        }
      } else {
        return { type: isInt ? 'int_type' : 'float_type',
                 msg: isInt ? 'Input should be a valid integer' : 'Input should be a valid number' };
      }
      if (isInt && Number.isFinite(n) && !Number.isInteger(n)) {
        return { type: 'int_from_float', msg: 'Input should be a valid integer, got a number with a fractional part' };
      }
      if (Number.isNaN(n)) {   // pydantic は nan が上限の側で落ちる
        return { type: 'less_than_equal', msg: `Input should be less than or equal to ${spec.le}` };
      }
      if (n < spec.ge) return { type: 'greater_than_equal', msg: `Input should be greater than or equal to ${spec.ge}` };
      if (n > spec.le) return { type: 'less_than_equal', msg: `Input should be less than or equal to ${spec.le}` };
      return { value: n };
    }
    case 'lit':
      return spec.values.includes(v) ? { value: v }
        : { type: 'literal_error', msg: `Input should be ${orJoin(spec.values)}` };
    case 'bool':
      if (typeof v === 'boolean') return { value: v };
      if (v === 0 || v === 1) return { value: v === 1 };
      if (typeof v === 'string') {
        const s = v.trim().toLowerCase();
        if (BOOL_TRUE.has(s)) return { value: true };
        if (BOOL_FALSE.has(s)) return { value: false };
      }
      return { type: 'bool_parsing', msg: 'Input should be a valid boolean, unable to interpret input' };
    case 'str':
      if (typeof v !== 'string') return { type: 'string_type', msg: 'Input should be a valid string' };
      if (spec.maxLength !== undefined && [...v].length > spec.maxLength) {
        return { type: 'string_too_long', msg: `String should have at most ${spec.maxLength} characters` };
      }
      if (spec.pattern !== undefined && !new RegExp(spec.pattern).test(v)) {
        return { type: 'string_pattern_mismatch', msg: `String should match pattern '${spec.pattern}'` };
      }
      return { value: v };
    default:
      return { value: v };
  }
}

/**
 * 既定値を補って検証する。KeycapRequest(**raw) + to_params() と同じ。
 * undefined のフィールドは「指定なし」(既定値)、null は None (Optional のフィールドだけ可)。
 * 知らないフィールドと、API に出さないフィールド (corner_radius / safe_fillet) は捨てる。
 * 検証エラーは全部まとめて ParamsError に入れて throw する。
 */
export function normalizeParams(raw = {}) {
  const out = { ...DEFAULTS };
  const errors = [];
  const src = raw ?? {};
  for (const [name, spec] of Object.entries(FIELD_CONSTRAINTS)) {
    const v = src[name];
    if (v === undefined) continue;
    if (v === null && spec.optional) { out[name] = null; continue; }
    const r = checkField(spec, v);
    if ('value' in r) out[name] = r.value;
    else errors.push({ field: name, type: r.type, msg: r.msg });
  }
  // 画像の刻印 (新規。旧版にはないので DEFAULTS に入れない): 指定がないか null なら、項目ごと持たない
  if (out.legend_image == null) delete out.legend_image;
  else if (!errors.length) {
    const r = normalizeLegendImage(out.legend_image, out.printer_type);
    if (r.msg) errors.push({ field: 'legend_image', type: 'value_error', msg: r.msg });
    else {
      out.legend_image = r.value;
      if (hasTextLegend(out) && out.legend_mode === 'engrave') {
        errors.push({ field: 'legend_image', type: 'value_error',
          msg: "画像の刻印と、文字・SVG の刻印を一緒に使うときは、刻印の方式 (legend_mode) を 'inlay' (埋め込み) か 'raised' (浮き出し) にしてください（彫り込みでは重なった文字と画像を見分けられません）" });
      } else {
        const c = keyImageColorError(out);
        if (c) errors.push({ field: 'legend_image', type: 'value_error', msg: c });
      }
    }
  }
  if (errors.length) throw new ParamsError(errors);
  return out;
}

// ---------------------------------------------------------------------------
// 計算で出す値 (KeycapParams のメソッド)
// ---------------------------------------------------------------------------

export function keyWidthMm(p) {
  if (p.bottom_w_mm != null) return p.bottom_w_mm;
  return p.width_u * p.pitch_mm - p.bottom_clearance_mm;
}

export function keyDepthMm(p) {
  if (p.bottom_d_mm != null) return p.bottom_d_mm;
  return p.height_u * p.pitch_mm - p.bottom_clearance_mm;
}

export function isStepped(p) { return p.cap_style === 'stepped'; }

export function stemMaxDepth(p) { return Math.max(0.1, p.cap_height - p.top_thickness); }

export function effectiveStemDepth(p) {
  return p.stem_align_wall ? Math.min(p.stem_depth, stemMaxDepth(p)) : p.stem_depth;
}

/** 文字・SVG の刻印があるか */
export function hasTextLegend(p) {
  return Boolean(p?.legend) || Boolean((p?.legend_svg ?? '').trim());
}

/** 刻印があるか (文字・SVG・画像) */
export function hasLegend(p) {
  return hasTextLegend(p) || hasLegendImage(p);
}

export { hasLegendImage };

export function isConvex(p) { return p.dish_type !== 'none' && p.dish_shape === 'convex'; }

export function convexExtraMm(p) { return isConvex(p) ? Math.max(0.0, p.convex_height) : 0.0; }

export function fullHeightMm(p) {
  let h = p.cap_height;
  if (p.stem_type !== 'none') h += Math.max(0.0, effectiveStemDepth(p) - (p.cap_height - p.top_thickness));
  if (hasLegend(p) && p.legend_mode === 'raised') h += Math.max(0.0, p.legend_raise_mm);
  if (p.homing_type !== 'none') h += Math.max(0.0, p.homing_height);
  h += convexExtraMm(p);
  return h;
}

export function ringActive(p) { return p.ring_fit && isStepped(p) && p.upper_shape === 'round'; }
export function ringArc(p) { return ringActive(p) && p.ring_groove === 'arc'; }
export function ringNeckD(p) { return p.ring_id - p.ring_clearance; }
export function ringUpperD(p) { return p.ring_id + p.ring_interference; }
export function ringGrooveR(p) { return p.ring_t / 2 + p.ring_clearance / 2; }
export function ringGrooveZc(p) { return p.step_height + p.ring_t / 2 + p.ring_clearance; }
export function ringGrooveCx(p) { return p.ring_id / 2 + p.ring_t / 2; }
export function ringGrooveDz(p) {
  const dx = ringUpperD(p) / 2 - ringGrooveCx(p);
  return Math.sqrt(Math.max(0.0, ringGrooveR(p) ** 2 - dx * dx));
}
export function ringArcTopChamfer(_p) { return 0.5; }
export function ringRimZ(p) { return ringGrooveZc(p) + ringGrooveDz(p); }
export function ringBarbD(p) { return p.ring_id + p.ring_interference; }
export function ringBarbProt(p) { return Math.max(0.0, (ringBarbD(p) - ringNeckD(p)) / 2); }
export function ringNeckZ(p) { return p.step_height + p.ring_t + p.ring_clearance; }
export function ringBarbLand(p) { return ringBarbProt(p) > 0.02 ? 0.2 : 0.0; }
export function ringBarbTopZ(p) {
  if (ringBarbProt(p) <= 0.02) return ringNeckZ(p);
  return ringNeckZ(p) + ringBarbLand(p) + ringBarbProt(p);   // 斜面は 45 度
}

export function upperBaseWMm(p) {
  if (ringActive(p)) return p.ring_groove === 'arc' ? ringUpperD(p) : ringNeckD(p);
  return keyWidthMm(p) - 2 * p.step_inset;
}

export function upperBaseDMm(p) {
  if (ringActive(p)) return upperBaseWMm(p);
  return keyDepthMm(p) - 2 * p.step_inset;
}

export function sidesActive(p) { return p.top_inset_mode === 'sides' && !isStepped(p); }
export function topCxMm(p) { return sidesActive(p) ? (p.top_inset_l - p.top_inset_r) / 2 : 0.0; }
export function topCyMm(p) { return sidesActive(p) ? (p.top_inset_f - p.top_inset_b) / 2 : 0.0; }

export function rawTopDepth(p) {
  if (p.top_d_mm != null) return p.top_d_mm;
  if (p.top_depth_u != null) return p.top_depth_u * p.pitch_mm - p.bottom_clearance_mm;
  return keyDepthMm(p);
}

export function topWidthMm(p) {
  if (sidesActive(p)) return keyWidthMm(p) - p.top_inset_l - p.top_inset_r;
  let w;
  if (p.top_w_mm != null) w = p.top_w_mm;
  else if (p.top_width_u != null) w = p.top_width_u * p.pitch_mm - p.bottom_clearance_mm;
  else w = keyWidthMm(p);
  // 二段は、上段が付け根より広がらないよう、天面を付け根の大きさまでにする
  // (マルカンは円なので、幅と奥行きの小さい方にそろえる)
  if (ringActive(p)) {
    if (p.ring_groove === 'arc') {   // 上の縁の面取り (45 度) の上端が、輪の内径より小さくなるように
      return Math.min(w, rawTopDepth(p), ringUpperD(p) - 2 * ringArcTopChamfer(p));
    }
    return Math.min(w, rawTopDepth(p), ringNeckD(p));
  }
  return isStepped(p) ? Math.min(w, upperBaseWMm(p)) : w;
}

export function topDepthMm(p) {
  if (sidesActive(p)) return keyDepthMm(p) - p.top_inset_b - p.top_inset_f;
  if (ringActive(p)) return topWidthMm(p);
  const d = rawTopDepth(p);
  return isStepped(p) ? Math.min(d, upperBaseDMm(p)) : d;
}

// 別名 (計画書・Phase 2 向けの読みやすい名前)
export const bottomWidth = keyWidthMm;
export const bottomDepth = keyDepthMm;
export const topWidth = topWidthMm;
export const topDepth = topDepthMm;

/** キャップ全体 (二段なら台座) の外形。幅 = 奥行きの stadium は円なので ellipse にする */
export function outlineSpec(p) {
  let style = p.round_style;
  if (style === 'stadium' && Math.abs(keyWidthMm(p) - keyDepthMm(p)) < 0.01 && (
      isStepped(p) || Math.abs(topWidthMm(p) - topDepthMm(p)) < 0.01)) {
    style = 'ellipse';
  }
  return { kind: p.outline_shape, sides: p.outline_sides, ratio: p.outline_star_ratio, style };
}

/** 二段の上段の形 */
export function upperSpec(p) {
  return { kind: p.upper_shape, sides: p.upper_sides, ratio: p.star_inner_ratio, style: 'ellipse' };
}

/** printer_type=fdm, tolerance=0.2 の組み合わせ (overrides で上書き。検証つき) */
export function fdmPreset(overrides = {}) {
  return normalizeParams({ printer_type: 'fdm', tolerance: 0.2, ...overrides });
}

export function slaPreset(overrides = {}) {
  return normalizeParams({ printer_type: 'sla', tolerance: 0.05, ...overrides });
}
