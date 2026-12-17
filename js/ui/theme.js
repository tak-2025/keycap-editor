// テーマの切り替え。テーマを足すときは themes/ に CSS を1つ足し、THEMES に1行足す。
const THEMES = [
  { id: 'light', label: '☀ ライト' },
  { id: 'dark', label: '☾ ダーク' },
];
const KEY = 'keycap-theme';

function readSaved() {
  try { return localStorage.getItem(KEY); } catch { return null; }
}

function save(id) {
  try { localStorage.setItem(KEY, id); } catch { /* 使えない環境では保存しない */ }
}

function initialTheme() {
  const saved = readSaved();
  if (THEMES.some(t => t.id === saved)) return saved;
  const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  return dark && THEMES.some(t => t.id === 'dark') ? 'dark' : THEMES[0].id;
}

export function initTheme() {
  const root = document.documentElement;
  const btn = document.getElementById('theme-toggle');
  // ボタンの文字は、<html data-theme> の今の値から決める (属性が外から変わっても追従する)
  const renderLabel = () => {
    const t = THEMES.find(t => t.id === root.getAttribute('data-theme'));
    if (btn && t) btn.textContent = t.label;
  };
  root.setAttribute('data-theme', initialTheme());
  renderLabel();
  new MutationObserver(renderLabel).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  if (btn) {
    btn.addEventListener('click', () => {
      const i = THEMES.findIndex(t => t.id === root.getAttribute('data-theme'));
      const next = THEMES[(i + 1) % THEMES.length].id;
      root.setAttribute('data-theme', next);
      save(next);
    });
  }
}
