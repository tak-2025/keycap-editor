/** キーボード全体の 3D プレビュー (モーダル)。 */
import { state } from '../../core/state.js';
import { request } from '../../core/events.js';
import { buildKeycapRequest } from '../../core/requests.js';
import { setStatus } from '../../ui/status.js';
import { KeyboardPreview } from './keyboard-preview.js';

export function initKeyboard3d() {
  let kbPreview = null;
  document.getElementById('kb-preview-btn').addEventListener('click', () => {
    if (!state.keys.length) {
      setStatus('キーが読み込まれていません', 'error');
      return;
    }
    if (!kbPreview) kbPreview = new KeyboardPreview();
    kbPreview.open({
      keys: state.keys,
      keyParams: state.keyParams,
      // 色は形に関係しないので要求に入れない (プレビューのキャッシュを効かせる)。本体と刻印の色は表示側で付ける
      buildRequest: (key, p, _idx) => {
        const { body_color: _b, legend_color: _l, ...req } =
          buildKeycapRequest(key, p, request('printSettings:read'));
        return req;
      },
    });
  });
}
