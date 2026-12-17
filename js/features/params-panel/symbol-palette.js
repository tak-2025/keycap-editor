/**
 * 刻印の記号のパレット。記号の一覧は data/legend_symbols.json (分類ごとのタブで出す)。
 * どの記号も、DejaVu Sans か、代わりの記号フォント (エンジンが 1 文字ずつ使う) に字がある。tests/engine/font_fonts.test.mjs で確かめている。
 * 押すと、刻印文字の入力欄のカーソルの位置に入る。
 */
import { state } from '../../core/state.js';
import { on } from '../../core/events.js';
import { setStatus } from '../../ui/status.js';

const BASES = ['data/'];   // 静的配信の ver2/data/
const TAB_KEY = 'legendPaletteTab';

/** 入力欄 input のカーソルの位置 (選択中ならその範囲を置き換え) に text を入れる。最大文字数を超える分は入れない。戻り値: 入れたか */
export function insertAtCursor(input, text) {
  const max = input.maxLength > 0 ? input.maxLength : Infinity;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  const next = input.value.slice(0, start) + text + input.value.slice(end);
  if ([...next].length > max) return false;
  input.value = next;
  const pos = start + text.length;
  input.setSelectionRange(pos, pos);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
  return true;
}

/** パレットを押せない理由 (押せるなら空文字)。刻印文字の入力欄が使えないとき、または記号を入れる先のキーがないとき */
export function paletteBlockedReason() {
  if (state.legendPolicy === 'none') return '無刻印（全キー）なので、記号は入れられません。「刻印あり」にすると入れられます';
  if (state.selectedIndices.size === 0) return 'キーを選ぶと記号を入れられます';
  return '';
}

/** パレットのボタンの押せる / 押せないと、その理由の表示を今の状態に合わせる */
export function refreshPaletteState() {
  const reason = paletteBlockedReason();
  document.querySelectorAll('#legend-palette button').forEach(b => { b.disabled = reason !== ''; });
  const note = document.getElementById('legend-palette-note');
  if (note) note.textContent = reason || FALLBACK_NOTE;
}

const FALLBACK_NOTE = '記号は、上で選んだフォントで表示します。そのフォントにない記号は、代わりのフォントで刻まれるので、形が違うことがあります';

async function loadSymbols() {
  for (const base of BASES) {
    try {
      const res = await fetch(`${base}legend_symbols.json`);
      if (res.ok) return await res.json();
    } catch { /* 次の候補へ */ }
  }
  console.warn('legend_symbols.json を読めませんでした。記号のパレットは出しません');
  return { categories: [], symbols: [] };
}

function savedTab() {
  try { return localStorage.getItem(TAB_KEY); } catch { return null; }
}
function saveTab(name) {
  try { localStorage.setItem(TAB_KEY, name); } catch { /* 保存できなくても動く */ }
}

export async function setupSymbolPalette(input) {
  const box = document.getElementById('legend-palette');
  const tabs = document.getElementById('legend-palette-tabs');
  const data = await loadSymbols();
  const symbols = data.symbols ?? [];
  const categories = data.categories?.length ? data.categories : [...new Set(symbols.map(s => s.category || 'その他'))];
  let active = categories.includes(savedTab()) ? savedTab() : categories[0];

  function render() {
    tabs.querySelectorAll('button').forEach(t => {
      const on = t.dataset.category === active;
      t.setAttribute('aria-selected', String(on));
      t.classList.toggle('active', on);
    });
    box.replaceChildren();
    for (const { char, name } of symbols.filter(s => (s.category || 'その他') === active)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = char;
      b.title = name;
      b.setAttribute('aria-label', name);
      b.disabled = paletteBlockedReason() !== '';
      b.addEventListener('click', () => {
        if (!insertAtCursor(input, char)) setStatus(`刻印文字は最大 ${input.maxLength} 文字です。消してから入れてください`, 'error');
      });
      box.appendChild(b);
    }
  }

  tabs.replaceChildren();
  for (const c of categories) {
    const t = document.createElement('button');
    t.type = 'button';
    t.dataset.category = c;
    t.setAttribute('role', 'tab');
    t.textContent = c;
    t.addEventListener('click', () => { active = c; saveTab(c); render(); });
    tabs.appendChild(t);
  }
  // 選んだフォントで表示する (フォントの見本と同じ FontFace)
  box.style.fontFamily = document.getElementById('legend-font-sample')?.style.fontFamily ?? '';   // 先に決まっていた分
  on('legend-font:face', (family) => { box.style.fontFamily = family ? `"${family}", sans-serif` : ''; });
  on('selection:changed', refreshPaletteState);
  on('redraw', refreshPaletteState);
  render();
  refreshPaletteState();
}
