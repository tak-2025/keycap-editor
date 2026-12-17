/** 単体の 3D プレビュー。選択キーのパラメータが変わると、間引いてエンジン (Worker) で形を作る。 */
import { state } from '../../core/state.js';
import { on, request } from '../../core/events.js';
import { PREVIEW_DEBOUNCE_MS } from '../../core/constants.js';
import { buildKeycapRequest } from '../../core/requests.js';
import { KeycapPreview } from './keycap-preview.js';

export function initPreview3d() {
  const preview = new KeycapPreview(document.getElementById('preview-container'));
  let timer = null;

  function schedule() {
    if (state.selectedIndices.size === 0) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const idx = [...state.selectedIndices][0];
      if (!state.keys[idx]) return;   // 予約のあとにレイアウトが変わった (選択が消えた)
      // 色は形に関係しないので、プレビューの要求には入れない (エンジンのキャッシュを効かせる)。
      // 色は表示するときに材質へ付ける。色だけが変わったときは、KeycapPreview は形を作り直さず材質の色だけ変える。
      const { body_color, legend_color, ...req } =
        buildKeycapRequest(state.keys[idx], state.keyParams[idx], request('printSettings:read'));
      preview.load(req, { body: body_color, legend: legend_color });
    }, PREVIEW_DEBOUNCE_MS);
  }

  on('preview:schedule', schedule);
  on('pitch:changed', schedule);
  on('selection:changed', () => {
    if (state.selectedIndices.size === 0) {
      clearTimeout(timer);   // 予約済みの更新も取り消す
      preview.clear();
    } else { preview.newKey(); schedule(); }
  });
}
