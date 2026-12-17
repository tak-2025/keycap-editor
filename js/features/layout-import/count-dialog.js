/** 「単キー作成」の個数を聞く小さなダイアログ。Enter で作成、Esc でキャンセル。範囲外・数でない値はその場で知らせる。 */
import { parseSingleKeyCount } from '../../core/key-edit.js';

/** 戻り値: 個数 (整数)。キャンセルなら null */
export function askSingleKeyCount() {
  const el = document.getElementById('singlekeys-modal');
  const input = document.getElementById('singlekeys-input');
  const err = document.getElementById('singlekeys-error');
  if (!el || !input) return Promise.resolve(1);
  return new Promise((resolve) => {
    const opener = document.activeElement;
    const ac = new AbortController();
    const finish = (value) => {
      ac.abort();
      el.classList.add('hidden');
      if (opener?.isConnected) opener.focus();
      resolve(value);
    };
    const showError = (msg) => {
      err.textContent = msg;
      err.hidden = !msg;
      input.setAttribute('aria-invalid', msg ? 'true' : 'false');
    };
    const ok = () => {
      const r = parseSingleKeyCount(input.value);
      if (!r.ok) { showError(r.error); input.focus(); input.select(); return; }
      finish(r.n);
    };
    const opt = { signal: ac.signal };
    el.querySelector('[data-choice="ok"]').addEventListener('click', ok, opt);
    el.querySelector('[data-choice="cancel"]').addEventListener('click', () => finish(null), opt);
    el.querySelector('.modal-backdrop').addEventListener('click', () => finish(null), opt);
    input.addEventListener('input', () => {
      const r = parseSingleKeyCount(input.value);
      showError(r.ok ? '' : r.error);
    }, opt);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); finish(null); }
      else if (e.key === 'Enter' && e.target === input) { e.preventDefault(); ok(); }
      else if (e.key === 'Tab') {
        const els = [input, ...el.querySelectorAll('button')];
        const i = els.indexOf(document.activeElement);
        const next = e.shiftKey ? (i <= 0 ? els.length - 1 : i - 1) : (i === els.length - 1 ? 0 : i + 1);
        e.preventDefault();
        els[next].focus();
      }
    }, opt);
    input.value = '1';
    showError('');
    el.classList.remove('hidden');
    input.focus();
    input.select();
  });
}
