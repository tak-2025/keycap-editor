/**
 * キー 1 つ分の エンジンへの要求 (旧 API の KeycapRequest と同じ形) を組み立てる。
 *
 * どの呼び出し元 (単体プレビュー / STL 生成 / 全体 3D / 一括 ZIP / プリント出力) でも
 * 同じ形状パラメータを送る。形が出力先によって変わらないようにするため。
 */
import { state } from './state.js';
import { effectiveParams } from './legend-policy.js';

/**
 * @param key 配置情報 {w, h, ...}
 * @param p   キーのパラメータ
 * @param g   全体共通の印刷設定 (getGlobalPrintSettings の結果)
 */
export function buildKeycapRequest(key, ownParams, g) {
  const p = effectiveParams(key, ownParams);   // 刻印の付け方 (無刻印 / 刻印あり) を反映
  return {
    pitch_mm:        state.pitch_mm,
    width_u:         key.w ?? 1,
    height_u:        key.h ?? 1,
    cap_height:      p.cap_height,
    top_thickness:   p.top_thickness,
    wall_thickness:  p.wall_thickness,
    bottom_w_mm:     p.bottom_w_mm  ?? undefined,
    bottom_d_mm:     p.bottom_d_mm  ?? undefined,
    bottom_clearance_mm: p.bottom_clearance_mm ?? 1.55,
    top_w_mm:        p.top_w_mm     ?? undefined,
    top_d_mm:        p.top_d_mm     ?? undefined,
    top_width_u:     p.top_width_u  ?? undefined,
    top_depth_u:     p.top_depth_u  ?? undefined,
    // 辺ごとの指定は二段では使えない (エンジンが 422 にする) ので、二段は幅・奥行きで送る
    top_inset_mode:  p.cap_style === 'stepped' ? 'size' : (p.top_inset_mode ?? 'size'),
    top_inset_l:     p.top_inset_l  ?? 0,
    top_inset_r:     p.top_inset_r  ?? 0,
    top_inset_b:     p.top_inset_b  ?? 0,
    top_inset_f:     p.top_inset_f  ?? 0,
    tilt_x:          p.tilt_x,
    tilt_y:          p.tilt_y,
    tilt_smooth:     p.tilt_smooth  ?? 0,
    side_smooth:     p.side_smooth  ?? 0,
    outline_shape:   p.outline_shape ?? 'rect',
    round_style:     p.round_style  ?? 'stadium',
    outline_sides:   Math.round(p.outline_sides ?? 6),
    outline_star_ratio: p.outline_star_ratio ?? 0.5,
    cap_style:       p.cap_style    ?? 'normal',
    step_height:     p.step_height  ?? 1.5,
    step_inset:      p.step_inset   ?? 1.0,
    base_corner_r:   p.base_corner_r ?? 0,
    base_edge_r:     p.base_edge_r  ?? 0,
    upper_shape:     p.upper_shape  ?? 'rect',
    upper_sides:     Math.round(p.upper_sides ?? 6),
    ring_fit:        p.ring_fit === true && p.cap_style === 'stepped' && p.upper_shape === 'round',
    ring_id:         p.ring_id      ?? 10,
    ring_od:         p.ring_od      ?? 14,
    ring_t:          p.ring_t       ?? 2,
    ring_interference: p.ring_interference ?? 0.3,
    ring_clearance:  p.ring_clearance ?? 0.15,
    ring_groove:     p.ring_groove === 'straight' ? 'straight' : 'arc',
    star_inner_ratio: p.star_inner_ratio ?? 0.5,
    dish_type:       p.dish_type,
    dish_depth:      p.dish_depth,
    dish_radius_pct: p.dish_radius_pct ?? 90,
    dish_shape:      p.dish_shape ?? 'concave',
    dish_axis:       p.dish_axis ?? 'y',
    convex_height:   p.convex_height ?? 0.5,
    legend:          p.legend ?? '',
    legend_depth:    p.legend_depth ?? 0.3,
    legend_raise_mm: p.legend_raise_mm ?? 0.4,
    legend_inlay_full: p.legend_inlay_full === true,
    legend_font:     p.legend_font  ?? 'auto',
    legend_size_mm:  p.legend_size_mm ?? undefined,
    legend_align:    p.legend_align ?? 'center',
    legend_dx_mm:    p.legend_dx_mm ?? 0,
    legend_dy_mm:    p.legend_dy_mm ?? 0,
    legend_svg:      p.legend_svg ?? '',
    legend_image:    p.legend_image ?? undefined,   // 画像の刻印 (多色)。値の形は engine/domain/legend-image.js
    legend_mode:     (p.legend_image && (p.legend || (p.legend_svg ?? '').trim()) && (p.legend_mode ?? 'engrave') === 'engrave')
                       ? 'inlay' : (p.legend_mode ?? 'engrave'),
    body_color:      p.body_color   ?? undefined,
    legend_color:    p.legend_color ?? undefined,
    homing_type:     p.homing_type   ?? 'none',
    homing_height:   p.homing_height ?? 0.4,
    homing_length:   p.homing_length ?? 3.0,
    homing_width:    p.homing_width  ?? 0.8,
    homing_offset:   p.homing_offset ?? 0,
    ...g,
  };
}

/** 安全なファイル名/ID 用ラベル (英数字以外は _ に) */
export function safeLabel(key, i, maxLen = 20) {
  return (key.label || `key${i}`).replace(/[^a-zA-Z0-9]/g, '_').substring(0, maxLen);
}
