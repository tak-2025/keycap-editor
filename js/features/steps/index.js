/**
 * 4段階の流れの表示: 1 読み込み → 2 キーを選ぶ → 3 形を調整 → 4 出力。
 * 今の状態から「終わった段階」と「今の段階」を決めて表示するだけ。強制はしない
 * (どの段階のボタンも押せる。押すと対応する場所に移って、一瞬強調する)。
 */
import { state } from '../../core/state.js';
import { on } from '../../core/events.js';

let exported = false; // STL / ZIP / プリント出力 / プロジェクト保存のどれかが済んだか

function stepInfo() {
  const n = state.keys.length;
  const sel = state.selectedIndices.size;
  const loaded = n > 0;
  const selected = sel > 0;
  return [
    { done: loaded,
      desc: loaded ? `${n} キー読み込み済み` : 'KLE・ZMK・サンプルを読み込む' },
    { done: selected,
      desc: !loaded ? 'まず読み込みから' : selected ? `${sel} キー選択中` : '図のキーをクリック（Shift で複数）' },
    { done: false,
      desc: selected ? '右のパネルで調整（3D で確認）' : 'キーを選ぶと調整できる' },
    { done: exported,
      desc: exported ? '出力しました（続けて出力できます）' : loaded ? 'STL・ZIP・プロジェクト保存' : '読み込み後に出力できる' },
  ];
}

function currentStep(info) {
  if (!info[0].done) return 1;
  if (!info[1].done) return 2;
  return 3;
}

function render() {
  const info = stepInfo();
  const cur = currentStep(info);
  document.querySelectorAll('#steps .step').forEach((li, i) => {
    li.classList.toggle('done', info[i].done);
    li.classList.toggle('current', i + 1 === cur);
    li.querySelector('.step-desc').textContent = info[i].desc;
    const btn = li.querySelector('.step-btn');
    if (i + 1 === cur) btn.setAttribute('aria-current', 'step'); else btn.removeAttribute('aria-current');
  });
}

/** 段階に対応する場所 */
const TARGETS = { 1: '#group-load', 2: '#keyboard-canvas-wrapper', 3: '#param-section', 4: '#group-output' };

function flash(el) {
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  el.addEventListener('animationend', () => el.classList.remove('flash'), { once: true });
}

export function initSteps() {
  document.querySelectorAll('#steps .step').forEach(li => {
    li.querySelector('.step-btn').addEventListener('click', () => {
      const el = document.querySelector(TARGETS[li.dataset.step]);
      el.scrollIntoView({ block: 'nearest' });
      flash(el);
    });
  });
  on('layout:loaded', () => { exported = false; render(); });
  on('selection:changed', render);
  on('export:done', () => { exported = true; render(); });
  render();
}
