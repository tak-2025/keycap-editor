/** 右の設定パネル。選択・読み込みのイベントを受けて表示を更新し、編集を state に反映する。 */
import { setupLegendPolicy } from './legend-policy.js';
import { state } from '../../core/state.js';
import { on, emit } from '../../core/events.js';
import { DEFAULT_PARAMS } from '../../core/constants.js';
import { selectedLabel } from './elements.js';
import {
  readCurrentParams, loadParamsToUI, updateMmPlaceholders, updateMmPlaceholdersForCurrentSelection,
} from './form.js';
import { updateCornerHeightDisplay } from './corner-heights.js';
import {
  getGlobalPrintSettings, loadGlobalPrintSettings, updateStemDimensions, setupPrintSettingInputs,
} from './print-settings.js';
import { setupParamInputs } from './inputs.js';
import { setupActions } from './actions.js';
import { setupDimDiagram } from './dim-diagram.js';
import { setupAdvancedToggle } from './advanced.js';
import { selectionSummary } from './selection-text.js';

/** キーを選んでいないときは、キーごとの設定 (.needs-sel) を半透明で操作不可にして、案内を出す。 */
function refreshNoSelection() {
  const none = state.selectedIndices.size === 0;
  document.getElementById('no-selection-hint').hidden = !none;
  document.querySelectorAll('.needs-sel').forEach(el => {
    el.classList.toggle('is-disabled', none);
    el.inert = none;
  });
}

function updateSelectionUI() {
  refreshNoSelection();
  const indices = [...state.selectedIndices];
  if (indices.length === 0) {
    selectedLabel.textContent = 'なし';
    loadParamsToUI(DEFAULT_PARAMS);
    updateMmPlaceholders(null);
    return;
  }
  if (indices.length === 1) {
    const k = state.keys[indices[0]];
    selectedLabel.textContent = selectionSummary(state.keys, indices);
    loadParamsToUI(state.keyParams[indices[0]]);
    updateMmPlaceholders(k, state.keyParams[indices[0]]?.bottom_clearance_mm);
  } else {
    selectedLabel.textContent = selectionSummary(state.keys, indices);
    const lastIdx = indices[indices.length - 1];
    loadParamsToUI(state.keyParams[lastIdx]);
    updateMmPlaceholders(state.keys[lastIdx], state.keyParams[lastIdx]?.bottom_clearance_mm);
  }
}

export function initParamsPanel() {
  on('layout:loaded', ({ params, globalSettings }) => {
    selectedLabel.textContent = 'なし';
    refreshNoSelection();
    loadParamsToUI(params ?? DEFAULT_PARAMS);
    if (globalSettings !== undefined) loadGlobalPrintSettings(globalSettings);
  });
  on('params:load', ({ params, globalSettings }) => {
    loadParamsToUI(params);
    loadGlobalPrintSettings(globalSettings);
  });
  on('selection:changed', updateSelectionUI);
  on('redraw', updateCornerHeightDisplay);
  on('pitch:changed', updateMmPlaceholdersForCurrentSelection);
  on('params:read', readCurrentParams);
  on('printSettings:read', getGlobalPrintSettings);

  setupParamInputs();
  setupPrintSettingInputs();
  setupActions();
  setupDimDiagram();
  setupAdvancedToggle();
  setupLegendPolicy();
  updateStemDimensions();
  refreshNoSelection();
}
