/** 出力: 画面下の「STL / 3MF を出力…」(モーダルを開く) と、選んだキーを STL ですぐ保存する短い道。 */
import { state } from '../../core/state.js';
import { on } from '../../core/events.js';
import { initExportDialog, quickStl } from './export-dialog.js';

const QUICK_TITLE = '選んでいるキー 1 つを、いまの設定 (積層ピッチなど) の STL ですぐ保存';

export function initExport() {
  const quick = document.getElementById('export-quick-btn');
  quick.addEventListener('click', () => quickStl(quick));
  // 押せない理由は title に出す
  const refreshQuick = () => {
    const none = state.selectedIndices.size === 0;
    quick.disabled = none;
    quick.title = none ? 'キーを選択してください' : QUICK_TITLE;
  };
  on('selection:changed', refreshQuick);
  on('redraw', refreshQuick);
  refreshQuick();
  initExportDialog();
}
