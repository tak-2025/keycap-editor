/**
 * 刻印にする SVG の読み込み。SVG の文字列はキーのパラメータ legend_svg に入れる (プロジェクトにも保存される)。
 * 読めるかどうかの本検査は backend (geometry/svg.py)。ここでは、大きすぎるファイルを送らないための確認だけする。
 */
import { setStatus } from '../../ui/status.js';

export const MAX_SVG_BYTES = 50000;   // backend の MAX_SVG_BYTES と同じ

const byId = (id) => document.getElementById(id);

/** SVG の文字列として送ってよいか。送れないときは理由の文字列、よければ null。 */
export function svgProblem(text) {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > MAX_SVG_BYTES) return `SVG が大きすぎます (${bytes} バイト。上限 ${MAX_SVG_BYTES} バイト)。単純な形にしてください`;
  if (!/<svg[\s>]/i.test(text)) return 'SVG ではないようです (<svg> がありません)';
  return null;
}

/** パラメータの SVG を、画面 (ファイル名・外すボタン・隠し欄) に出す。 */
export function showLegendSvg(params) {
  const svg = params.legend_svg ?? '';
  byId('legend-svg-data').value = svg;
  byId('legend-svg-name-data').value = params.legend_svg_name ?? '';
  byId('legend-svg-clear').hidden = !svg;
  byId('legend-svg-name').textContent = svg ? `${params.legend_svg_name || 'SVG'} を刻印に使っています` : '';
}

/** @param apply (key, value) => void  選択中のキーに 1 項目を反映する  @param schedule プレビューの更新を予約する */
export function setupLegendSvg(apply, schedule) {
  const input = byId('legend-svg-file');
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    const text = await file.text();
    const problem = svgProblem(text);
    if (problem) { setStatus(`SVG を読み込めません: ${problem}`, 'error'); return; }
    apply('legend_svg', text);
    apply('legend_svg_name', file.name);
    showLegendSvg({ legend_svg: text, legend_svg_name: file.name });
    setStatus(`${file.name} を刻印に使います`, 'ok');
    schedule();
  });
  byId('legend-svg-clear').addEventListener('click', () => {
    apply('legend_svg', '');
    apply('legend_svg_name', '');
    showLegendSvg({});
    schedule();
  });
}
