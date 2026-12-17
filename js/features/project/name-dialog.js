/** 保存するファイル名を入れる小さなダイアログ (ファイル保存の画面が使えないブラウザ用)。.json は自動で付く。 */
import { ensureJsonName } from '../../core/project-file.js';

/** 戻り値: 保存名 (.json つき)。キャンセルなら null */
export function askFileName(initial) {
  const el = document.getElementById('savename-modal');
  const input = document.getElementById('savename-input');
  if (!el) return Promise.resolve(ensureJsonName(initial));
  return new Promise((resolve) => {
    const opener = document.activeElement;
    const ac = new AbortController();
    const finish = (value) => {
      ac.abort();
      el.classList.add('hidden');
      if (opener?.isConnected) opener.focus();
      resolve(value);
    };
    const ok = () => {
      const name = ensureJsonName(input.value);
      if (!name) { input.focus(); return; }
      finish(name);
    };
    const opt = { signal: ac.signal };
    el.querySelector('[data-choice="ok"]').addEventListener('click', ok, opt);
    el.querySelector('[data-choice="cancel"]').addEventListener('click', () => finish(null), opt);
    el.querySelector('.modal-backdrop').addEventListener('click', () => finish(null), opt);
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
    input.value = initial;
    el.classList.remove('hidden');
    input.focus();
    input.select();
  });
}
