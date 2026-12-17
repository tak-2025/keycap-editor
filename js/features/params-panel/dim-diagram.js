/** 寸法の説明図: 入力欄にフォーカス / ホバーすると、対応する寸法を図の中で強調する。 */
const diagram = document.getElementById('dim-diagram');

function setActive(dim) {
  if (!diagram) return;
  diagram.dataset.active = dim ?? '';
  diagram.querySelectorAll('[data-dim]').forEach((el) => {
    el.classList.toggle('dim-on', el.dataset.dim.split(' ').includes(dim));
  });
}

export function setupDimDiagram() {
  const form = document.getElementById('param-form');
  if (!diagram || !form) return;
  const dimOf = (target) => target.closest?.('[data-dim]')?.dataset.dim ?? null;
  const inForm = (e) => form.contains(e.target) && !diagram.contains(e.target);
  form.addEventListener('focusin', (e) => { if (inForm(e)) setActive(dimOf(e.target)); });
  form.addEventListener('focusout', () => setActive(null));
  form.addEventListener('mouseover', (e) => { if (inForm(e)) setActive(dimOf(e.target)); });
  form.addEventListener('mouseout', (e) => { if (inForm(e)) setActive(null); });
}
