/** Canvas へのキー配置の描画と、クリックによるキー選択。 */
import { state } from '../../core/state.js';
import { on, emit } from '../../core/events.js';
import { onThemeChange } from '../../ui/css-colors.js';
import { drawLayout, hitTest, updateFit } from './canvas.js';
import { selectionSummary } from '../params-panel/selection-text.js';

const COLLAPSE_KEY = 'keycap.layoutCollapsed';
const lsGet = () => { try { return localStorage.getItem(COLLAPSE_KEY) === '1'; } catch { return false; } };
const lsSet = (v) => { try { localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0'); } catch { /* 保存しない */ } };

export function initKeySelect() {
  const canvas = document.getElementById('keyboard-canvas');
  const wrapper = document.getElementById('keyboard-canvas-wrapper');
  const canvasHint = document.getElementById('canvas-hint');
  const layoutInfo = document.getElementById('layout-info');

  // 表示の領域 (wrapper の内側) に収まるように拡大・縮小する
  const refit = () => {
    const cs = getComputedStyle(wrapper);
    const w = wrapper.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const h = wrapper.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    if (w <= 0 || h <= 0) return false;   // 閉じている間は測れない
    return updateFit(state.keys, { w, h });
  };
  const draw = () => {
    refit();
    drawLayout(canvas, state.keys, state.selectedIndices, state.keyParams);
  };

  on('layout:loaded', ({ info }) => {
    canvasHint.classList.add('hidden');
    layoutInfo.textContent = info;
  });
  on('pitch:changed', () => emit('redraw'));
  // 設定の変更 (スライダーの input など) で何度も redraw が来ても、次の描画のタイミングで 1 回だけ描く
  let drawRaf = 0;
  on('redraw', () => {
    if (drawRaf) return;
    drawRaf = requestAnimationFrame(() => { drawRaf = 0; draw(); });
  });

  // 窓の大きさやテーマが変わったら描き直す
  let raf = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => { if (refit()) draw(); });
  }).observe(wrapper);
  onThemeChange(() => { if (state.keys.length) draw(); });

  // 2D 図の折りたたみ: 見出しの帯で開閉する。閉じても選択の帯は使える (選択中のキーは帯に文字で出す)。
  // キーを読み込んでいないときは、空のカード (サンプルで試す など) が見えるよう、保存値にかかわらず開いて見せる
  // (保存値は変えない。読み込むと保存値どおりに戻る)。
  const section = document.getElementById('layout-section');
  const mainEl = document.querySelector('main');
  const toggle = document.getElementById('layout-toggle');
  const selText = document.getElementById('canvas-selection');
  let pref = lsGet();
  const applyCollapse = () => {
    const empty = state.keys.length === 0;
    const collapsed = pref && !empty;
    section.classList.toggle('collapsed', collapsed);
    mainEl.classList.toggle('layout-collapsed', collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.disabled = empty;
    selText.hidden = !collapsed;
    if (collapsed) selText.textContent = `選択中: ${selectionSummary(state.keys, [...state.selectedIndices])}`;
    // 3D 側の大きさ (ResizeObserver に加えて明示的に)、開き直したら 2D 図の大きさと描画を合わせる
    window.dispatchEvent(new Event('resize'));
    if (!collapsed) requestAnimationFrame(() => emit('redraw'));
  };
  toggle.addEventListener('click', () => { pref = !pref; lsSet(pref); applyCollapse(); });
  const refreshSelText = () => {
    if (!selText.hidden) selText.textContent = `選択中: ${selectionSummary(state.keys, [...state.selectedIndices])}`;
  };
  on('selection:changed', refreshSelText);
  on('layout:loaded', applyCollapse);
  applyCollapse();

  // 2D 図の上のボタン: 全キーを選択 / 選択解除 / 今の設定を全キーに適用 (右パネルの「全キーに適用」と同じ処理)
  const selectAllBtn = document.getElementById('select-all-btn');
  const selectNoneBtn = document.getElementById('select-none-btn');
  const applyAllBtn = document.getElementById('apply-all-top-btn');
  const setSelection = (indices) => {
    state.selectedIndices = new Set(indices);
    emit('selection:changed');
    emit('redraw');
  };
  selectAllBtn.addEventListener('click', () => setSelection(state.keys.map((_, i) => i)));
  selectNoneBtn.addEventListener('click', () => setSelection([]));
  applyAllBtn.addEventListener('click', () => document.getElementById('apply-all-btn').click());
  const refreshTools = () => {
    const has = state.keys.length > 0;
    selectAllBtn.disabled = !has || state.selectedIndices.size === state.keys.length;
    selectNoneBtn.disabled = state.selectedIndices.size === 0;
    applyAllBtn.disabled = !has;
  };
  on('selection:changed', refreshTools);
  on('layout:loaded', refreshTools);
  on('redraw', refreshTools);

  canvas.addEventListener('click', (e) => {
    if (!state.keys.length) return;
    const idx = hitTest(canvas, state.keys, e.clientX, e.clientY);
    if (idx < 0) {
      state.selectedIndices.clear();
    } else if (e.shiftKey || e.ctrlKey || e.metaKey) {
      if (state.selectedIndices.has(idx)) state.selectedIndices.delete(idx);
      else state.selectedIndices.add(idx);
    } else {
      state.selectedIndices = new Set([idx]);
    }
    // 空白クリックによる解除も、選択の変化として同じイベントで通知する
    emit('selection:changed');
    emit('redraw');
  });
}
