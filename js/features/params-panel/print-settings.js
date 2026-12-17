/** 全体共通の印刷設定 (ステム種別・プリンタ・公差など。キー単位ではない)。 */
import { emit } from '../../core/events.js';
import { sliders, outputs, stemDimsEl, stemAlignEl, stemAlignInfoEl } from './elements.js';
import { alignedStemDepth, readStemAlign } from '../../core/stem-depth.js';

// ステム種別ごとの基本寸法 (mm)
const STEM_BASE_DIMS = {
  mx:      { label: 'MX十字穴', cross: 4.0, arm_lr: 1.17, arm_fb: 1.17 },
  choc_v2: { label: 'Choc v2 十字穴', cross: 4.0, arm_lr: 1.27, arm_fb: 1.27 },
  choc_v1: { label: 'Choc v1 ピン穴', pin_r: 0.70, pin_spacing: 5.70 },
  alps:    { label: 'Alps スロット', notch_w: 4.45, notch_d: 2.25 },
  none:    null,
};

export function updateStemDimensions() {
  const stemType = document.querySelector('[name="stem-type"]:checked')?.value ?? 'mx';
  const tol = parseFloat(sliders.tolerance.value);
  const depth = parseFloat(sliders.stem_depth.value);
  const info = STEM_BASE_DIMS[stemType];
  updateStemAlignInfo(stemType !== 'none', depth);
  if (!info) { stemDimsEl.textContent = ''; return; }

  const depthStr = `深さ ${depth.toFixed(1)}mm`;
  if (stemType === 'mx' || stemType === 'choc_v2') {
    const lr = (info.arm_lr + tol).toFixed(2);
    const fb = (info.arm_fb + tol).toFixed(2);
    const cross = (info.cross + tol).toFixed(2);
    stemDimsEl.textContent =
      `${info.label}: 十字外形 ${cross}mm / LR ${lr}mm / FB ${fb}mm / ${depthStr}`;
  } else if (stemType === 'choc_v1') {
    const r = (info.pin_r + tol).toFixed(2);
    stemDimsEl.textContent =
      `${info.label}: 穴径 ${(r * 2).toFixed(2)}mm / 間隔 ${info.pin_spacing}mm / ${depthStr}`;
  } else if (stemType === 'alps') {
    const w = (info.notch_w + tol).toFixed(2);
    const d = (info.notch_d + tol).toFixed(2);
    stemDimsEl.textContent =
      `${info.label}: ${w}mm x ${d}mm / ${depthStr}`;
  }
}

/** 「そろえる」がオンのとき、選んでいるキーでの実際の深さを出す (キャップの高さ・天面の厚みは今の設定欄の値)。 */
function updateStemAlignInfo(hasStem, depth) {
  if (!stemAlignInfoEl) return;
  if (!hasStem || !stemAlignEl?.checked) { stemAlignInfoEl.textContent = ''; return; }
  const capH = parseFloat(sliders.cap_height.value);
  const tt = parseFloat(sliders.top_thickness.value);
  const real = alignedStemDepth(depth, capH, tt, true);
  stemAlignInfoEl.textContent = real < depth - 1e-9
    ? `実際の深さ: 選んだキーで ${real.toFixed(1)}mm (${depth.toFixed(1)}mm から縮めて外壁にそろえる)`
    : `実際の深さ: 選んだキーで ${real.toFixed(1)}mm (そのまま。外壁にそろっている)`;
}

export function getGlobalPrintSettings() {
  return {
    stem_type:      document.querySelector('[name="stem-type"]:checked')?.value ?? 'mx',
    printer_type:   document.querySelector('[name="printer-type"]:checked')?.value ?? 'fdm',
    tolerance:      parseFloat(sliders.tolerance.value),
    stem_depth:     parseFloat(sliders.stem_depth.value),
    stem_align_wall: !!stemAlignEl?.checked,
    fdm_stem_trim:  parseFloat(sliders.fdm_stem_trim.value),
    mx_lead_in:     parseFloat(sliders.mx_lead_in.value),
    mx_housing_d:   parseFloat(sliders.mx_housing_d.value),
    vent_direction: document.querySelector('[name="vent-direction"]:checked')?.value ?? '+y',
  };
}

export function loadGlobalPrintSettings(g) {
  if (!g) return;
  const stemRadio = document.querySelector(`[name="stem-type"][value="${g.stem_type}"]`);
  if (stemRadio) stemRadio.checked = true;
  const printerRadio = document.querySelector(`[name="printer-type"][value="${g.printer_type}"]`);
  if (printerRadio) printerRadio.checked = true;
  if (g.tolerance != null && sliders.tolerance) {
    sliders.tolerance.value = g.tolerance;
    outputs.tolerance.textContent = parseFloat(g.tolerance).toFixed(2);
  }
  if (g.stem_depth != null && sliders.stem_depth) {
    sliders.stem_depth.value = g.stem_depth;
    outputs.stem_depth.textContent = parseFloat(g.stem_depth).toFixed(1);
  }
  if (stemAlignEl) stemAlignEl.checked = readStemAlign(g);
  if (g.fdm_stem_trim != null && sliders.fdm_stem_trim) {
    sliders.fdm_stem_trim.value = g.fdm_stem_trim;
    outputs.fdm_stem_trim.textContent = parseFloat(g.fdm_stem_trim).toFixed(2);
  }
  if (g.mx_lead_in != null && sliders.mx_lead_in) {
    sliders.mx_lead_in.value = g.mx_lead_in;
    outputs.mx_lead_in.textContent = parseFloat(g.mx_lead_in).toFixed(2);
  }
  if (g.mx_housing_d != null && sliders.mx_housing_d) {
    sliders.mx_housing_d.value = g.mx_housing_d;
    outputs.mx_housing_d.textContent = parseFloat(g.mx_housing_d).toFixed(1);
  }
  if (g.vent_direction) {
    const v = document.querySelector(`[name="vent-direction"][value="${g.vent_direction}"]`);
    if (v) v.checked = true;
  }
  updateStemDimensions();
}

/** ステム種別・プリンタ種別・エア抜き向きのラジオボタン。 */
export function setupPrintSettingInputs() {
  document.querySelectorAll('[name="stem-type"]').forEach(radio => {
    radio.addEventListener('change', () => {
      updateStemDimensions();
      emit('preview:schedule');
    });
  });

  stemAlignEl?.addEventListener('change', () => {
    updateStemDimensions();
    emit('preview:schedule');
  });

  document.querySelectorAll('[name="printer-type"]').forEach(radio => {
    radio.addEventListener('change', () => {
      // printer_type に応じて tolerance / fdm_stem_trim の推奨値を反映
      const isSla = radio.value === 'sla';
      const newTol = isSla ? 0.05 : 0.2;
      sliders.tolerance.value = newTol;
      outputs.tolerance.textContent = newTol.toFixed(2);
      // リードイン: FDM は最初の層がつぶれて十字穴の入口が狭まるので 0.4。SLA は 0
      const newLead = isSla ? 0.0 : 0.4;
      sliders.mx_lead_in.value = newLead;
      outputs.mx_lead_in.textContent = newLead.toFixed(2);
      const newTrim = isSla ? 0.0 : 0.3;
      sliders.fdm_stem_trim.value = newTrim;
      outputs.fdm_stem_trim.textContent = newTrim.toFixed(2);
      updateStemDimensions();
      emit('preview:schedule');
    });
  });

  // エア抜き穴の向き
  document.querySelectorAll('[name="vent-direction"]').forEach(radio => {
    radio.addEventListener('change', () => emit('preview:schedule'));
  });
}
