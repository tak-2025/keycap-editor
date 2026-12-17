/** 設定パネルのフォームと選択キーのパラメータの相互変換。 */
import { state } from '../../core/state.js';
import { emit } from '../../core/events.js';
import { syncGroupsFromSelection } from '../../core/group-sync.js';
import { DEFAULT_PARAMS, GLOBAL_SLIDER_KEYS } from '../../core/constants.js';
import { sliders, outputs, legendTextInput } from './elements.js';
import { showLegendSvg } from './legend-svg.js';
import { showLegendImage, readImageParams } from './legend-image.js';
import { showLegendFont, currentFontValue } from './legend-font.js';
import { updateStemDimensions } from './print-settings.js';
import { showMulticolor, currentLegendMode, readColor } from './multicolor.js';
import { inferSizeMode, normalizeSizeParams } from './size-mode.js';
import { formatLink, insetsOf, parseLink, sizeOf, topFromSides } from './top-inset.js';

const byId = (id) => document.getElementById(id);

/** マルカンの数値入力 (入力欄の id と、パラメータの名前) */
export const RING_INPUTS = [['ring-id', 'ring_id'], ['ring-od', 'ring_od'], ['ring-t', 'ring_t'],
  ['ring-interference', 'ring_interference'], ['ring-clearance', 'ring_clearance']];

export function readCurrentParams() {
  const params = { ...DEFAULT_PARAMS };
  for (const [key, slider] of Object.entries(sliders)) {
    if (GLOBAL_SLIDER_KEYS.has(key)) continue;
    params[key] = parseFloat(slider.value);
  }
  Object.assign(params, readDishShape());
  params.outline_shape = document.querySelector('[name="outline-shape"]:checked')?.value ?? 'rect';
  params.round_style  = document.querySelector('[name="round-style"]:checked')?.value ?? 'stadium';
  params.cap_style    = document.querySelector('[name="cap-style"]:checked')?.value ?? 'normal';
  params.upper_shape  = document.querySelector('[name="upper-shape"]:checked')?.value ?? 'rect';
  params.ring_fit     = byId('ring-fit').checked;
  params.ring_groove  = byId('ring-groove').value === 'straight' ? 'straight' : 'arc';
  for (const [id, key] of RING_INPUTS) {
    const v = parseFloat(byId(id).value);
    params[key] = Number.isFinite(v) ? v : DEFAULT_PARAMS[key];
  }
  params.legend       = legendTextInput.value;
  params.legend_font  = currentFontValue();
  params.homing_type  = document.querySelector('[name="homing-type"]:checked')?.value ?? 'none';
  params.legend_mode  = currentLegendMode();
  params.legend_inlay_full = !!byId('legend-inlay-full')?.checked;
  params.legend_align = document.querySelector('[name="legend-align"]:checked')?.value ?? 'center';
  params.legend_size_mm = byId('legend-size-mm').value !== '' ? parseFloat(byId('legend-size-mm').value) : null;
  params.legend_dx_mm = parseFloat(byId('legend-dx-mm').value) || 0;
  params.legend_dy_mm = parseFloat(byId('legend-dy-mm').value) || 0;
  params.legend_svg = byId('legend-svg-data').value;
  params.legend_svg_name = byId('legend-svg-name-data').value;
  Object.assign(params, readImageParams());
  if (params.legend_image && byId('legend-details')?.dataset.kind === 'image') {
    params.legend = '';
    params.legend_svg = '';
  }
  params.body_color   = readColor('body-color');
  params.legend_color = readColor('legend-color');

  // 底面・上面の mm 直接指定 (空欄は null)、クリアランス、上面の U 指定
  const num = (id) => (byId(id).value !== '' ? parseFloat(byId(id).value) : null);
  params.bottom_w_mm = num('bottom-w-mm');
  params.bottom_d_mm = num('bottom-d-mm');
  params.top_w_mm = num('top-w-mm');
  params.top_d_mm = num('top-d-mm');
  params.bottom_clearance_mm = num('bottom-clearance-mm') ?? 1.55;
  params.top_width_u = num('top-width-u');
  params.top_depth_u = num('top-depth-u');

  // 上面の辺ごとの指定 (向き: 左 / 右 / 奥 / 手前。mm)
  params.top_inset_mode = document.querySelector('[name="top-inset-mode"]:checked')?.value ?? 'size';
  for (const s of ['l', 'r', 'b', 'f']) {
    const v = parseFloat(byId(`top-inset-${s}`).value);
    params[`top_inset_${s}`] = Number.isFinite(v) ? Math.max(0, v) : 0;
  }
  params.top_inset_link = formatLink({ all: byId('top-inset-link-all').checked, lr: byId('top-inset-link-lr').checked, bf: byId('top-inset-link-bf').checked });

  // 選んでいない指定方法の値は送らない
  return normalizeSizeParams(params, currentSizeMode());
}

export function currentSizeMode() {
  return document.querySelector('[name="size-mode"]:checked')?.value ?? 'clearance';
}

/** 指定方法のラジオと、それぞれの入力欄の表示を合わせる。 */
export function setSizeMode(mode) {
  const radio = document.querySelector(`[name="size-mode"][value="${mode}"]`);
  if (radio) radio.checked = true;
  byId('size-clearance-group').hidden = mode !== 'clearance';
  byId('size-mm-group').hidden = mode !== 'mm';
}


/** 天面の形の 3 つの欄 (形 / 断面 / 向き) を、パラメータ (dish_type / dish_shape / dish_axis) に直す。 */
export function readDishShape() {
  const form = document.querySelector('[name="dish-form"]:checked')?.value ?? 'flat';
  const section = document.querySelector('[name="dish-section"]:checked')?.value ?? 'spherical';
  return {
    dish_type: form === 'flat' ? 'none' : section,
    dish_shape: form === 'convex' ? 'convex' : 'concave',
    dish_axis: document.querySelector('[name="dish-axis"]:checked')?.value ?? 'y',
  };
}

/** 形・断面に合わせて、欄の表示を切り替える (円柱の向きは円柱のときだけ、深さは凹・高さは凸)。 */
export function updateDishDepthVisibility() {
  const { dish_type: type, dish_shape: shape } = readDishShape();
  const show = (id, on, display) => { const el = byId(id); if (el) el.style.display = on ? display : 'none'; };
  show('dish-section-group', type !== 'none', 'block');
  show('dish-axis-group', type === 'cylindrical', 'block');
  show('dish-depth-label', type !== 'none' && shape === 'concave', 'flex');
  show('convex-height-label', type !== 'none' && shape === 'convex', 'flex');
  show('dish-radius-label', type !== 'none', 'flex');
  const axis = byId('dish-axis-group');
  if (axis) axis.hidden = type !== 'cylindrical';
}

/** 二段のときだけ、台座の高さ・肩の幅・上段の形を出す。辺の数は多角形と星、星のくぼみは星のときだけ。 */
export function updateStepVisibility() {
  const stepped = (document.querySelector('[name="cap-style"]:checked')?.value ?? 'normal') === 'stepped';
  const shape = document.querySelector('[name="upper-shape"]:checked')?.value ?? 'rect';
  const set = (id, on) => { const el = byId(id); if (el) el.hidden = !on; };
  set('step-stepped-group', stepped);
  set('upper-sides-label', stepped && (shape === 'polygon' || shape === 'star'));
  set('star-inner-ratio-label', stepped && shape === 'star');
  set('ring-group', stepped && shape === 'round');     // マルカンは上段が丸のときだけ
  set('ring-fields', stepped && shape === 'round' && !!byId('ring-fit')?.checked);
  updateInsetVisibility();
}

/** 上面の指定 (幅・奥行き / 辺ごと) に合わせて、入力欄の表示を切り替える。二段では辺ごとは使えない。 */
export function updateInsetVisibility() {
  const stepped = (document.querySelector('[name="cap-style"]:checked')?.value ?? 'normal') === 'stepped';
  const sides = (document.querySelector('[name="top-inset-mode"]:checked')?.value ?? 'size') === 'sides';
  const active = sides && !stepped;
  byId('top-inset-group').hidden = !active;
  byId('top-inset-stepped-note').hidden = !(sides && stepped);
  // 辺ごとのときは、幅・奥行きの欄 (U / mm) は使わないので隠す
  document.querySelectorAll('#size-details [data-dim="top-w"], #size-details [data-dim="top-d"]').forEach((el) => { el.hidden = active; });
  updateInsetResult();
}

/** 辺ごとの指定で、天面の大きさと中心のずれを文字で出す (3mm 未満なら警告)。 */
export function updateInsetResult() {
  const el = byId('top-inset-result');
  if (!el || byId('top-inset-group').hidden) return;
  const idx = [...state.selectedIndices][0];
  const key = idx != null ? state.keys[idx] : { w: 1, h: 1 };
  const own = idx != null ? { ...DEFAULT_PARAMS, ...state.keyParams[idx] } : { ...DEFAULT_PARAMS };
  const { bw, bd } = sizeOf(own, key, state.pitch_mm);
  const ins = {};
  for (const s of ['l', 'r', 'b', 'f']) ins[s] = Math.max(0, parseFloat(byId(`top-inset-${s}`).value) || 0);
  const t = topFromSides(bw, bd, insetsOf({ top_inset_l: ins.l, top_inset_r: ins.r, top_inset_b: ins.b, top_inset_f: ins.f }));
  const sg = (v) => (v >= 0 ? '+' : '') + (Math.round(v * 100) / 100);
  el.textContent = `底面 ${bw.toFixed(2)} × ${bd.toFixed(2)} mm → 上面 ${t.w.toFixed(2)} × ${t.d.toFixed(2)} mm、中心のずれ 右 ${sg(t.cx)} / 奥 ${sg(t.cy)} mm`
    + (t.ok ? '' : ' (上面は幅・奥行きとも 3mm 以上になる量にしてください。このままでは作れません)');
  el.classList.toggle('warn', !t.ok);
}

/** 外形に合わせて、丸の形 (丸のとき) / 辺の数 (多角形・星) / 星のくぼみ (星) を出す。 */
export function updateOutlineVisibility() {
  const shape = document.querySelector('[name="outline-shape"]:checked')?.value ?? 'rect';
  const set = (id, on) => { const el = byId(id); if (el) el.hidden = !on; };
  set('round-style-group', shape === 'round');
  set('outline-sides-label', shape === 'polygon' || shape === 'star');
  set('outline-star-ratio-label', shape === 'star');
  set('outline-note', shape !== 'rect');
  const br = byId('ring-base-round');
  if (br) br.checked = shape === 'round';     // マルカンの「台座も丸く」は外形の「丸」と同じ値
}

export function loadParamsToUI(params) {
  // グローバル設定 (tolerance, stem_depth など) はキー単位では変更しない
  for (const [key, slider] of Object.entries(sliders)) {
    if (GLOBAL_SLIDER_KEYS.has(key)) continue;
    const val = params[key] ?? DEFAULT_PARAMS[key];
    slider.value = val;
    outputs[key].textContent = key === 'dish_radius_pct'
      ? `${parseFloat(val)}%`
      : key === 'homing_offset' && !(parseFloat(val) > 0)
      ? '自動'
      : key === 'homing_height' || key === 'legend_raise_mm' || key === 'star_inner_ratio' || key === 'outline_star_ratio'
        ? parseFloat(val).toFixed(2)
        : key === 'upper_sides' || key === 'outline_sides'
        ? String(Math.round(parseFloat(val)))
        : parseFloat(val).toFixed(1);
  }
  for (const [name, key, def] of [['cap-style', 'cap_style', 'normal'], ['upper-shape', 'upper_shape', 'rect'], ['outline-shape', 'outline_shape', 'rect'], ['round-style', 'round_style', 'stadium']]) {
    const r = document.querySelector(`[name="${name}"][value="${params[key] ?? def}"]`) ?? document.querySelector(`[name="${name}"][value="${def}"]`);
    if (r) r.checked = true;
  }
  byId('ring-fit').checked = params.ring_fit === true;
  byId('ring-groove').value = params.ring_groove === 'straight' ? 'straight' : 'arc';
  for (const [id, key] of RING_INPUTS) byId(id).value = params[key] ?? DEFAULT_PARAMS[key];
  updateStepVisibility();
  updateOutlineVisibility();
  const dishType = params.dish_type ?? 'none';
  const formValue = dishType === 'none' ? 'flat' : (params.dish_shape === 'convex' ? 'convex' : 'concave');
  document.querySelector(`[name="dish-form"][value="${formValue}"]`).checked = true;
  if (dishType !== 'none') document.querySelector(`[name="dish-section"][value="${dishType}"]`).checked = true;
  const axisRadio = document.querySelector(`[name="dish-axis"][value="${params.dish_axis ?? 'y'}"]`);
  if (axisRadio) axisRadio.checked = true;
  updateDishDepthVisibility();

  legendTextInput.value = params.legend ?? '';

  showLegendFont(params);

  const alignRadio = document.querySelector(`[name="legend-align"][value="${params.legend_align ?? 'center'}"]`);
  if (alignRadio) alignRadio.checked = true;
  byId('legend-size-mm').value = params.legend_size_mm ?? '';
  byId('legend-dx-mm').value = params.legend_dx_mm ?? 0;
  byId('legend-dy-mm').value = params.legend_dy_mm ?? 0;
  showLegendSvg(params);
  showLegendImage(params);

  showMulticolor(params);

  const homingType = params.homing_type ?? 'none';
  const homingRadio = document.querySelector(`[name="homing-type"][value="${homingType}"]`);
  if (homingRadio) homingRadio.checked = true;

  // 底面・上面サイズ mm 直接指定
  byId('bottom-w-mm').value = params.bottom_w_mm ?? '';
  byId('bottom-d-mm').value = params.bottom_d_mm ?? '';
  byId('top-w-mm').value    = params.top_w_mm    ?? '';
  byId('top-d-mm').value    = params.top_d_mm    ?? '';

  byId('bottom-clearance-mm').value =
    params.bottom_clearance_mm ?? DEFAULT_PARAMS.bottom_clearance_mm;

  byId('top-width-u').value = params.top_width_u ?? '';
  byId('top-depth-u').value = params.top_depth_u ?? '';

  setSizeMode(inferSizeMode(params));

  const insetRadio = document.querySelector(`[name="top-inset-mode"][value="${params.top_inset_mode ?? 'size'}"]`);
  if (insetRadio) insetRadio.checked = true;
  for (const s of ['l', 'r', 'b', 'f']) byId(`top-inset-${s}`).value = params[`top_inset_${s}`] ?? 0;
  const link = parseLink(params.top_inset_link);
  byId('top-inset-link-all').checked = link.all;
  byId('top-inset-link-lr').checked = link.lr;
  byId('top-inset-link-bf').checked = link.bf;
  updateInsetVisibility();

  updateStemDimensions();
}

/** 選択中の全キーのパラメータを 1 項目更新し、再描画を通知する。 */
export function applyParamToSelected(paramKey, value) {
  if (state.selectedIndices.size === 0) return;
  for (const i of state.selectedIndices) {
    state.keyParams[i] = { ...state.keyParams[i], [paramKey]: value };
  }
  syncGroupsFromSelection();   // グループのキーなら、同じグループのキーにも反映する
  emit('redraw');
}

// キーの U 値から計算される mm 値を placeholder に表示
export function updateMmPlaceholders(key, clearance) {
  const inputClr = parseFloat(byId('bottom-clearance-mm').value);
  const clr = clearance ?? (Number.isFinite(inputClr) ? inputClr : 1.55);
  if (key) {
    const bw = (key.w * state.pitch_mm - clr).toFixed(2);
    const bd = (key.h * state.pitch_mm - clr).toFixed(2);
    byId('bottom-w-mm').placeholder = bw;
    byId('bottom-d-mm').placeholder = bd;
    byId('top-w-mm').placeholder    = bw;
    byId('top-d-mm').placeholder    = bd;
  } else {
    ['bottom-w-mm', 'bottom-d-mm', 'top-w-mm', 'top-d-mm'].forEach(id => {
      byId(id).placeholder = '自動';
    });
  }
}

export function updateMmPlaceholdersForCurrentSelection() {
  if (state.selectedIndices.size === 0) { updateMmPlaceholders(null); return; }
  const idx = [...state.selectedIndices][0];
  updateMmPlaceholders(state.keys[idx], state.keyParams[idx]?.bottom_clearance_mm);
}
