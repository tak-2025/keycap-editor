/**
 * 保存していない変更の確認。作業を置き換える操作 (サンプル・読み込み・プロジェクトを開くなど) の前に
 * confirmReplace() を await する。変更がなければ何も出さず true。ブラウザを閉じる・再読み込みのときも確認する。
 * project/index.js とは、configureGuard で保存の中身の作り方と保存の動作を渡してもらってつなぐ (互いに import しない)。
 */
import { hasUnsavedChanges, getBaseline, setBaseline, snapshotOf } from '../../core/dirty.js';

let project = null;   // { build: () => 保存の中身, save: () => 保存できたら true }

export function configureGuard(p) {
  project = p;
}

export function isDirty() {
  return project ? hasUnsavedChanges(getBaseline(), project.build()) : false;
}

/** 今の状態を「保存済み」にする (読み込んだ直後など) */
export function markClean() {
  if (project) setBaseline(snapshotOf(project.build()));
}

let dialog = null;   // { el, resolve, opener }

function closeDialog(result) {
  if (!dialog) return;
  const { el, resolve, opener } = dialog;
  dialog = null;
  el.classList.add('hidden');
  if (opener?.isConnected) opener.focus();
  resolve(result);
}

function onKey(e) {
  if (!dialog) return;
  if (e.key === 'Escape') { e.preventDefault(); closeDialog('cancel'); return; }
  if (e.key !== 'Tab') return;
  // フォーカスをダイアログの中に閉じ込める
  const btns = [...dialog.el.querySelectorAll('button')];
  const i = btns.indexOf(document.activeElement);
  const next = e.shiftKey ? (i <= 0 ? btns.length - 1 : i - 1) : (i === btns.length - 1 ? 0 : i + 1);
  e.preventDefault();
  btns[next].focus();
}

/**
 * 変更があれば確認のダイアログを出す。続けてよいとき true、やめるとき false。
 * 「保存してから開く」は保存 (ダウンロード) を実行し、保存できたときだけ続ける。
 */
export async function confirmReplace() {
  if (!isDirty()) return true;
  const el = document.getElementById('unsaved-modal');
  if (!el) return true;
  if (dialog) return false;   // すでに出ている
  const choice = await new Promise((resolve) => {
    dialog = { el, resolve, opener: document.activeElement };
    el.classList.remove('hidden');
    el.querySelector('[data-choice="save"]').focus();
  });
  if (choice === 'save') return (await project.save()) === true;
  return choice === 'discard';
}

export function initGuard() {
  const el = document.getElementById('unsaved-modal');
  if (el) {
    el.querySelectorAll('[data-choice]').forEach(b => b.addEventListener('click', () => closeDialog(b.dataset.choice)));
    el.querySelector('.modal-backdrop').addEventListener('click', () => closeDialog('cancel'));
    document.addEventListener('keydown', onKey);
  }
  // ブラウザを閉じる・再読み込み: 標準の確認
  window.addEventListener('beforeunload', (e) => {
    if (!isDirty()) return;
    e.preventDefault();
    e.returnValue = '';
  });
}
