/**
 * Keycap Generator - 起動と部品の組み立てだけ。
 * 状態は core/state.js、部品間の通知は core/events.js を通す。
 */
import { initTheme } from './ui/theme.js';
import { warmUpEngine } from './core/api.js';
import { initKeySelect } from './features/key-select/index.js';
import { initLayoutImport } from './features/layout-import/index.js';
import { initParamsPanel } from './features/params-panel/index.js';
import { initPreview3d } from './features/preview3d/index.js';
import { initKeyboard3d } from './features/keyboard3d/index.js';
import { initExport } from './features/export/index.js';
import { initPitch } from './features/pitch/index.js';
import { initProject } from './features/project/index.js';
import { initGroups } from './features/groups/index.js';
import { initKeyEdit } from './features/key-edit/index.js';
import { initSteps } from './features/steps/index.js';
import { initWizard } from './features/wizard/index.js';

function init() {
  initTheme();
  warmUpEngine();   // 形を作る Worker を先に起こしておく (WASM とフォントの一覧の読み込み。待たない)
  initKeySelect();
  initKeyEdit();
  initLayoutImport();
  initPitch();
  initParamsPanel();
  initGroups();
  initPreview3d();
  initKeyboard3d();
  initExport();
  initProject();
  initSteps();
  initWizard();   // 他の部品 (読み込み・保存・フォントの選択欄) を使うので、最後
}

init();
