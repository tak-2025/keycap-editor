/** 設定パネルの入力欄 (スライダー、ラジオ、mm/U 入力、プリセット) のイベント。 */
import { state } from '../../core/state.js';
import { emit } from '../../core/events.js';
import { syncGroupsFromSelection } from '../../core/group-sync.js';
import { GLOBAL_SLIDER_KEYS } from '../../core/constants.js';
import { sliders, outputs, legendTextInput } from './elements.js';
import { updateStemDimensions } from './print-settings.js';
import {
  applyParamToSelected, updateDishDepthVisibility, readDishShape, updateMmPlaceholdersForCurrentSelection,
  loadParamsToUI, setSizeMode, updateStepVisibility, updateOutlineVisibility, updateInsetVisibility, updateInsetResult, RING_INPUTS,
} from './form.js';
import { setupMulticolor } from './multicolor.js';
import { inferSizeMode, sizeModePatch } from './size-mode.js';
import { applyLink, formatLink, insetModePatch, linkedUpdate, parseLink, toggleLink } from './top-inset.js';
import { setupLegendSvg } from './legend-svg.js';
import { setupLegendImage } from './legend-image.js';
import { setupSymbolPalette } from './symbol-palette.js';
import { setupLegendFont } from './legend-font.js';
import { autoLegend } from '../layout-import/labels.js';

const byId = (id) => document.getElementById(id);
const schedule = () => emit('preview:schedule');

function setupSliders() {
  for (const [key, slider] of Object.entries(sliders)) {
    slider.addEventListener('input', () => {
      const val = parseFloat(slider.value);
      outputs[key].textContent = key === 'dish_radius_pct'
        ? `${val}%`
        : key === 'homing_offset' && !(val > 0)
        ? '自動'
        : key === 'upper_sides' || key === 'outline_sides'
        ? String(Math.round(val))
        : (key === 'star_inner_ratio' || key === 'outline_star_ratio' || key === 'tolerance' || key === 'fdm_stem_trim' || key === 'mx_lead_in' || key === 'homing_height' || key === 'legend_raise_mm')
          ? val.toFixed(2)
          : val.toFixed(1);
      if (GLOBAL_SLIDER_KEYS.has(key)) {
        updateStemDimensions();
      } else {
        applyParamToSelected(key, val);
        if (key === 'cap_height' || key === 'top_thickness') updateStemDimensions();   // 「そろえる」の実際の深さ
      }
      schedule();
    });
  }
}

/** 指定名のラジオボタンの変更を、選択キーのパラメータに反映する。 */
function bindRadioParam(name, paramKey, extra) {
  document.querySelectorAll(`[name="${name}"]`).forEach(radio => {
    radio.addEventListener('change', () => {
      applyParamToSelected(paramKey, radio.value);
      extra?.(radio.value);
      schedule();
    });
  });
}

/** 天面の形 (形 / 断面 / 円柱の向き) の 3 つのラジオを、dish_type / dish_shape / dish_axis にまとめて反映する。 */
function setupDishShape() {
  document.querySelectorAll('[name="dish-form"], [name="dish-section"], [name="dish-axis"]').forEach(radio => {
    radio.addEventListener('change', () => {
      for (const [k, v] of Object.entries(readDishShape())) applyParamToSelected(k, v);
      updateDishDepthVisibility();
      schedule();
    });
  });
}

function setupRingInputs() {
  byId('ring-base-round').addEventListener('change', () => {
    const shape = byId('ring-base-round').checked ? 'round' : 'rect';
    const radio = document.querySelector(`[name="outline-shape"][value="${shape}"]`);
    if (radio) radio.checked = true;
    applyParamToSelected('outline_shape', shape);
    updateOutlineVisibility();
    schedule();
  });
  byId('ring-fit').addEventListener('change', () => {
    applyParamToSelected('ring_fit', byId('ring-fit').checked);
    updateStepVisibility();
    schedule();
  });
  byId('ring-groove').addEventListener('change', () => {
    const v = byId('ring-groove').value === 'straight' ? 'straight' : 'arc';
    applyParamToSelected('ring_groove', v);
    schedule();
  });
  for (const [id, key] of RING_INPUTS) {
    byId(id).addEventListener('input', () => {
      const v = parseFloat(byId(id).value);
      if (!Number.isFinite(v)) return;     // 入力の途中 (空欄) では送らない
      applyParamToSelected(key, v);
      schedule();
    });
  }
}

function setupMmInputs() {
  const mmInputMap = {
    'bottom-w-mm': 'bottom_w_mm',
    'bottom-d-mm': 'bottom_d_mm',
    'top-w-mm':    'top_w_mm',
    'top-d-mm':    'top_d_mm',
  };
  for (const [id, paramKey] of Object.entries(mmInputMap)) {
    const input = byId(id);
    input.addEventListener('input', () => {
      applyParamToSelected(paramKey, input.value !== '' ? parseFloat(input.value) : null);
      schedule();
    });
    byId(`${id}-clear-btn`).addEventListener('click', () => {
      input.value = '';
      applyParamToSelected(paramKey, null);
      schedule();
    });
    // 矢印キーで ±0.1
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const cur = parseFloat(input.value) || 0;
      const next = e.key === 'ArrowUp' ? cur + 0.1 : cur - 0.1;
      input.value = Math.round(next * 10) / 10;
      input.dispatchEvent(new Event('input'));
    });
  }

  // 上面サイズ入力 (U指定)
  ['top-width-u', 'top-depth-u'].forEach(id => {
    const input = byId(id);
    const paramKey = id === 'top-width-u' ? 'top_width_u' : 'top_depth_u';
    input.addEventListener('input', () => {
      applyParamToSelected(paramKey, input.value !== '' ? parseFloat(input.value) : null);
      schedule();
    });
  });
  byId('top-width-clear-btn').addEventListener('click', () => {
    byId('top-width-u').value = '';
    applyParamToSelected('top_width_u', null);
    schedule();
  });
  byId('top-depth-clear-btn').addEventListener('click', () => {
    byId('top-depth-u').value = '';
    applyParamToSelected('top_depth_u', null);
    schedule();
  });
}

/** 大きさの指定方法の切り替え: 選んでいないほうの値を空にし、選択キーに反映する。 */
function setupSizeMode() {
  document.querySelectorAll('[name="size-mode"]').forEach(radio => {
    radio.addEventListener('change', () => {
      const mode = radio.value;
      setSizeMode(mode);
      if (state.selectedIndices.size > 0) {
        for (const i of state.selectedIndices) {
          state.keyParams[i] = {
            ...state.keyParams[i],
            ...sizeModePatch(state.keyParams[i], mode, state.keys[i], state.pitch_mm),
          };
        }
        syncGroupsFromSelection();
        loadParamsToUI(state.keyParams[[...state.selectedIndices][0]]);
        // 入力欄の値が書き換わったので、指定方法は選んだものに戻す
        setSizeMode(mode);
        emit('redraw');
      } else {
        for (const id of ['bottom-w-mm', 'bottom-d-mm', 'top-w-mm', 'top-d-mm', 'top-width-u', 'top-depth-u']) {
          byId(id).value = '';
        }
      }
      schedule();
    });
  });
}

/** 上面の辺ごとの指定: 指定方法の切り替え、4 辺の数値、「そろえる」の連動。 */
function setupTopInset() {
  const SIDES = ['l', 'r', 'b', 'f'];
  const valuesNow = () => Object.fromEntries(SIDES.map((s) => [s, Math.max(0, parseFloat(byId(`top-inset-${s}`).value) || 0)]));
  const writeValues = (vals) => {
    for (const s of SIDES) {
      if (Math.abs((parseFloat(byId(`top-inset-${s}`).value) || 0) - vals[s]) > 1e-9) byId(`top-inset-${s}`).value = vals[s];
      applyParamToSelected(`top_inset_${s}`, vals[s]);
    }
  };
  const linkNow = () => formatLink({ all: byId('top-inset-link-all').checked, lr: byId('top-inset-link-lr').checked, bf: byId('top-inset-link-bf').checked });

  document.querySelectorAll('[name="top-inset-mode"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      const mode = radio.value;
      if (state.selectedIndices.size > 0) {
        for (const i of state.selectedIndices) {
          const cur = state.keyParams[i];
          state.keyParams[i] = { ...cur, ...insetModePatch(cur, mode, state.keys[i], state.pitch_mm, inferSizeMode(cur)) };
        }
        syncGroupsFromSelection();
        loadParamsToUI(state.keyParams[[...state.selectedIndices][0]]);
        emit('redraw');
      } else {
        updateInsetVisibility();
      }
      schedule();
    });
  });

  for (const s of SIDES) {
    byId(`top-inset-${s}`).addEventListener('input', () => {
      const v = parseFloat(byId(`top-inset-${s}`).value);
      if (!Number.isFinite(v)) return;     // 入力の途中 (空欄) では送らない
      writeValues(linkedUpdate(valuesNow(), s, Math.max(0, v), linkNow()));
      updateInsetResult();
      schedule();
    });
  }

  for (const [name, id] of [['lr', 'top-inset-link-lr'], ['bf', 'top-inset-link-bf'], ['all', 'top-inset-link-all']]) {
    byId(id).addEventListener('change', () => {
      const link = toggleLink(linkNow(), name, byId(id).checked);
      const l = parseLink(link);
      byId('top-inset-link-all').checked = l.all;
      byId('top-inset-link-lr').checked = l.lr;
      byId('top-inset-link-bf').checked = l.bf;
      writeValues(applyLink(valuesNow(), link));
      applyParamToSelected('top_inset_link', link);
      updateInsetResult();
      schedule();
    });
  }
}

function setupLegendInputs() {
  legendTextInput.addEventListener('input', () => {
    applyParamToSelected('legend', legendTextInput.value);
    schedule();
  });

  // "auto" ボタン: 選択キーのキーマップラベルを刻印文字に設定
  byId('legend-from-keymap-btn').addEventListener('click', () => {
    if (state.selectedIndices.size === 0) return;
    const idx = [...state.selectedIndices][0];
    legendTextInput.value = autoLegend(state.keys[idx]?.label);
    applyParamToSelected('legend', legendTextInput.value);
    schedule();
  });
}

function setupLegendLayout() {
  const numOrNull = (id) => (byId(id).value !== '' ? parseFloat(byId(id).value) : null);
  byId('legend-size-mm').addEventListener('input', () => {
    applyParamToSelected('legend_size_mm', numOrNull('legend-size-mm'));
    schedule();
  });
  for (const [id, key] of [['legend-dx-mm', 'legend_dx_mm'], ['legend-dy-mm', 'legend_dy_mm']]) {
    byId(id).addEventListener('input', () => {
      applyParamToSelected(key, numOrNull(id) ?? 0);
      schedule();
    });
  }
  bindRadioParam('legend-align', 'legend_align');
  setupLegendSvg(applyParamToSelected, schedule);
  setupLegendImage(applyParamToSelected, schedule);
  setupLegendFont((id) => { applyParamToSelected('legend_font', id); schedule(); });
  setupSymbolPalette(legendTextInput);
}

function setupPresets() {
  // キャップ高さプリセット (Low/Mid/High)
  document.querySelectorAll('.cap-height-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const v = parseFloat(btn.dataset.h);
      if (!isFinite(v)) return;
      sliders.cap_height.value = v;
      outputs.cap_height.textContent = v.toFixed(1);
      applyParamToSelected('cap_height', v);
      schedule();
    });
  });

  // 底面クリアランス入力 + プリセットボタン
  const clearanceInput = byId('bottom-clearance-mm');
  clearanceInput.addEventListener('input', () => {
    const val = clearanceInput.value !== '' ? parseFloat(clearanceInput.value) : 1.55;
    applyParamToSelected('bottom_clearance_mm', val);
    updateMmPlaceholdersForCurrentSelection();
    schedule();
  });
  document.querySelectorAll('.clearance-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      clearanceInput.value = parseFloat(btn.dataset.clearance);
      clearanceInput.dispatchEvent(new Event('input'));
    });
  });
}

export function setupParamInputs() {
  setupSliders();
  setupDishShape();
  bindRadioParam('homing-type', 'homing_type');
  bindRadioParam('round-style', 'round_style');
  bindRadioParam('outline-shape', 'outline_shape', (shape) => {
    // 星は 5 つが標準。多角形の初期値 (6) のまま星にしたときは 5 に直す
    if (shape === 'star' && parseFloat(sliders.outline_sides.value) === 6) {
      sliders.outline_sides.value = 5;
      outputs.outline_sides.textContent = '5';
      applyParamToSelected('outline_sides', 5);
    }
    updateOutlineVisibility();
  });
  bindRadioParam('cap-style', 'cap_style', updateStepVisibility);
  bindRadioParam('upper-shape', 'upper_shape', (shape) => {
    // 星は 5 つが標準。多角形の初期値 (6) のまま星にしたときは 5 に直す
    if (shape === 'star' && parseFloat(sliders.upper_sides.value) === 6) {
      sliders.upper_sides.value = 5;
      outputs.upper_sides.textContent = '5';
      applyParamToSelected('upper_sides', 5);
    }
    updateStepVisibility();
  });
  setupRingInputs();
  setupMmInputs();
  setupSizeMode();
  setupTopInset();
  setupLegendInputs();
  setupLegendLayout();
  setupMulticolor();
  setupPresets();
}
