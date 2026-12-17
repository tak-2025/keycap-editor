/** 天面 四隅の高さ (チルト適用後の目安値) の表示。計算はブラウザ内 (engine/layout/corner-heights.js)。 */
import { state } from '../../core/state.js';
import { buildKeycapRequest } from '../../core/requests.js';
import { dishDepthNote } from './dish-note.js';
import { normalizeParams } from '../../engine/domain/params.js';
import { calcCornerHeights } from '../../engine/layout/corner-heights.js';

function _elements() {
  return {
    frontLeft:  document.getElementById('corner-height-fl'),
    frontRight: document.getElementById('corner-height-fr'),
    backLeft:   document.getElementById('corner-height-bl'),
    backRight:  document.getElementById('corner-height-br'),
  };
}

function _show(els, c) {
  const note = document.getElementById('dish-depth-note');
  if (note) {
    const text = dishDepthNote(c);
    note.textContent = text || '';
    note.hidden = !text;
  }
  for (const [name, el] of Object.entries(els)) {
    el.textContent = c ? c[name].toFixed(2) : '—';
  }
}

export function updateCornerHeightDisplay() {
  const els = _elements();
  if (!els.frontLeft) return;

  if (state.selectedIndices.size === 0 || state.keys.length === 0) {
    _show(els, null);
    return;
  }
  const idx = [...state.selectedIndices][0];
  let c = null;
  try {
    const body = buildKeycapRequest(state.keys[idx], state.keyParams[idx], {});
    c = calcCornerHeights(normalizeParams(body));   // 範囲外の値は ParamsError -> 「—」 (旧 backend の 422 と同じ扱い)
  } catch (_) { /* 計算できないときは「—」 */ }
  _show(els, c);
}
