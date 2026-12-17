/** 折りたためる欄 (details[data-persist]) の開閉保存と、上部パレット (#param-section-palette) による表示セクション切り替え。 */
const PREFIX = 'keycap.panelOpen.';

const SECTION_DETAILS = {
  shape: ['cap-shape-details'],
  dish: ['cap-shape-details', 'dish-details'],
  size: ['cap-shape-details', 'size-details'],
  tilt: ['cap-shape-details', 'tilt-details'],
  homing: ['cap-shape-details', 'homing-details'],
  step: ['cap-shape-details', 'step-details'],
  legend: ['legend-details', 'legend-extra-details'],
  color: ['legend-details'],
  other: ['group-details', 'print-details'],
};

export function selectParamSection(sec) {
  const form = document.getElementById('param-form');
  const nav = document.getElementById('param-section-palette');
  if (!form || !nav) return;
  const next = sec || 'all';
  form.dataset.sec = next;
  for (const btn of nav.querySelectorAll('.section-pal-btn')) {
    const active = btn.dataset.sec === next;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  const toOpen = SECTION_DETAILS[next] ?? [];
  for (const id of toOpen) {
    const d = document.getElementById(id);
    if (d && !d.open) d.open = true;
  }
  const panel = document.getElementById('param-section');
  if (panel && next !== 'all') panel.scrollTop = 0;
}

export function setupAdvancedToggle() {
  for (const el of document.querySelectorAll('details[data-persist][id]')) {
    const key = PREFIX + el.id;
    try {
      const v = localStorage.getItem(key);
      if (v === '1') el.open = true; else if (v === '0') el.open = false;
    } catch { /* 保存値なし */ }
    el.addEventListener('toggle', () => {
      try { localStorage.setItem(key, el.open ? '1' : '0'); } catch { /* 保存しない */ }
    });
  }
  try { localStorage.removeItem('keycap.advancedOpen'); } catch { /* 古い保存値の掃除 */ }

  const nav = document.getElementById('param-section-palette');
  if (nav) {
    nav.addEventListener('click', (e) => {
      const btn = e.target.closest('.section-pal-btn');
      if (!btn) return;
      const form = document.getElementById('param-form');
      const cur = form?.dataset.sec || 'all';
      const target = btn.dataset.sec || 'all';
      // 同じボタンをもう一度押したら「すべて」に戻す
      selectParamSection(cur === target && target !== 'all' ? 'all' : target);
    });
  }
}
