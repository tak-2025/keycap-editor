/** 多色: 刻印の方式 (彫り込み / 埋め込み / 浮き出し) と、本体・刻印・画像のカラーパレット統合管理。 */
import { state } from '../../core/state.js';
import { on, emit } from '../../core/events.js';
import { LEGEND_MODES, legendModeAllowed, KEYBOARD_COLOR_LIMIT, colorUsage } from '../../core/colors.js';
import { effectiveParams } from '../../core/legend-policy.js';
import { applyParamToSelected } from './form.js';
import { setStatus } from '../../ui/status.js';

const byId = (id) => document.getElementById(id);
const COLOR_FIELDS = [
  { id: 'body-color', key: 'body_color', fallback: '#cccccc' },
  { id: 'legend-color', key: 'legend_color', fallback: '#222222' },
];

let activeColorSlot = 'body'; // 'body' | 'legend' | 'img-0' ...

export const currentLegendMode = () =>
  document.querySelector('[name="legend-mode"]:checked')?.value ?? 'engrave';

/** 指定していない (null) 色は、入力欄を薄くして「指定なし」と出す。 */
function setColorInput({ id, fallback }, value) {
  const input = byId(id);
  const unset = !value;
  input.value = unset ? fallback : value.toLowerCase();
  input.dataset.unset = unset ? '1' : '';
  byId(`${id}-state`).textContent = unset ? '指定なし' : input.value.toUpperCase();
  input.closest('.color-row').classList.toggle('unset', unset);
}

export function readColor(id) {
  const input = byId(id);
  return input.dataset.unset === '1' ? null : input.value.toUpperCase();
}

/** 統合カラーパレット (#mc-swatch-palette) とキーボード全体の色サマリ (#mc-keycolors-summary) を描画する */
function renderUnifiedColorPalette() {
  const bar = byId('mc-swatch-palette');
  const sumBox = byId('mc-keycolors-summary');
  if (!bar) return;
  const hasSel = state.selectedIndices.size > 0;
  const idx = [...state.selectedIndices][0];
  const p = (idx != null ? state.keyParams[idx] : null) ?? {};
  const kind = byId('legend-details')?.dataset.kind || 'text';
  const mode = currentLegendMode();
  const bodyHex = readColor('body-color');
  const legendHex = readColor('legend-color');

  bar.textContent = '';

  const addChip = ({ slot, label, hex, sub, isUnset, disabled, onClick }) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'color-swatch-chip' + (activeColorSlot === slot ? ' active' : '') + (isUnset ? ' is-unset' : '');
    btn.disabled = !!disabled;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', activeColorSlot === slot ? 'true' : 'false');
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.style.background = hex || '#cccccc';
    const txt = document.createElement('span');
    txt.className = 'swatch-label';
    txt.textContent = label;
    const meta = document.createElement('span');
    meta.className = 'swatch-meta';
    meta.textContent = sub;
    btn.append(sw, txt, meta);
    btn.addEventListener('click', () => {
      activeColorSlot = slot;
      onClick?.();
      renderUnifiedColorPalette();
    });
    bar.append(btn);
  };

  addChip({
    slot: 'body',
    label: '本体',
    hex: bodyHex || '#cccccc',
    sub: bodyHex || '指定なし',
    isUnset: !bodyHex,
    disabled: !hasSel,
    onClick: () => {
      const row = byId('body-color-row');
      row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      byId('body-color')?.focus();
    },
  });

  if (state.legendPolicy !== 'none' && (kind === 'text' || kind === 'both')) {
    const engrave = mode === 'engrave';
    addChip({
      slot: 'legend',
      label: '刻印文字',
      hex: engrave ? (bodyHex || '#cccccc') : (legendHex || '#222222'),
      sub: engrave ? '彫り込み' : (legendHex || '指定なし'),
      isUnset: engrave || !legendHex,
      disabled: !hasSel,
      onClick: () => {
        if (currentLegendMode() === 'engrave') {
          document.querySelector('[name="legend-mode"][value="inlay"]')?.click();
        }
        const row = byId('legend-color-row');
        row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        byId('legend-color')?.focus();
      },
    });
  }

  const pal = p.legend_image?.palette;
  if (state.legendPolicy !== 'none' && Array.isArray(pal) && (kind === 'image' || kind === 'both')) {
    pal.forEach((entry, i) => {
      addChip({
        slot: `img-${i}`,
        label: `画像色 ${i + 1}`,
        hex: entry.color,
        sub: entry.body ? '本体と同色' : entry.color,
        isUnset: !!entry.body,
        disabled: !hasSel,
        onClick: () => {
          const swBar = byId('legend-image-swatch-bar');
          const chip = swBar?.querySelectorAll('.color-swatch-chip')?.[i];
          chip?.click();
          byId('legend-image-palette')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        },
      });
    });
  }

  byId('body-color-row')?.classList.toggle('is-slot-active', activeColorSlot === 'body');
  byId('legend-color-row')?.classList.toggle('is-slot-active', activeColorSlot === 'legend');

  if (sumBox) {
    sumBox.textContent = '';
    if (state.keys.length > 0) {
      const eff = state.keyParams.map((kp, i) => effectiveParams(state.keys[i], kp ?? {}));
      const usage = colorUsage(eff);
      const msg = document.createElement('p');
      msg.className = 'image-keycolors-msg' + (usage.length > KEYBOARD_COLOR_LIMIT ? ' error' : '');
      msg.textContent = usage.length === 0
        ? `キーボード全体で使う色: 0 / ${KEYBOARD_COLOR_LIMIT} 色（すべて既定色）`
        : `キーボード全体で使う色: ${usage.length} / ${KEYBOARD_COLOR_LIMIT} 色（クリックで今の部位に適用）`;
      sumBox.append(msg);
      if (usage.length > 0) {
        const ul = document.createElement('ul');
        ul.className = 'image-keycolors-list';
        for (const u of usage) {
          const li = document.createElement('li');
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'image-keycolor-btn';
          chip.disabled = !hasSel;
          chip.title = `${u.color} を選択中の部位（${activeColorSlot === 'legend' ? '刻印文字' : '本体'}）に適用`;
          const sw = document.createElement('span');
          sw.className = 'swatch';
          sw.style.background = u.color;
          chip.append(sw, ` ${u.color} (${u.count}キー)`);
          chip.addEventListener('click', () => {
            if (!hasSel) return;
            const targetId = activeColorSlot === 'legend' ? 'legend-color' : 'body-color';
            if (targetId === 'legend-color' && currentLegendMode() === 'engrave') {
              document.querySelector('[name="legend-mode"][value="inlay"]')?.click();
            }
            const inp = byId(targetId);
            if (inp) {
              inp.value = u.color.toLowerCase();
              inp.dispatchEvent(new Event('input', { bubbles: true }));
            }
          });
          li.append(chip);
          ul.append(li);
        }
        sumBox.append(ul);
      }
    }
  }
}

/** 色の数と選んでいる方式、キーを選んでいるかに合わせて、入力欄の有効/無効と説明を更新する。 */
export function refreshMulticolorUI() {
  const mode = currentLegendMode();
  const colors = state.colors;
  const hasSel = state.selectedIndices.size > 0;
  const colorsInput = byId('mc-colors');
  if (document.activeElement !== colorsInput) colorsInput.value = String(colors);

  byId('mc-select-note').textContent = hasSel ? '' : '色と方式を変えるには、キーボードの図でキーを選んでください。';
  const isBoth = byId('legend-details')?.dataset.kind === 'both';
  for (const m of LEGEND_MODES) {
    const radio = document.querySelector(`[name="legend-mode"][value="${m}"]`);
    const dis = !hasSel || (isBoth && m === 'engrave');
    // 色の数が 1 でも選べる (選んだときに、色の数を 2 に上げる)。文字＋画像のときは彫り込みは選べない
    radio.disabled = dis;
    radio.closest('label').classList.toggle('disabled', dis);
    radio.closest('label').title = isBoth && m === 'engrave'
      ? '文字＋画像のときは、埋め込みか浮き出しを選んでください'
      : (hasSel && !legendModeAllowed(m, colors) ? '選ぶと、色の数が 2 になります' : '');
  }
  const engrave = mode === 'engrave';
  byId('body-color').disabled = !hasSel;
  byId('body-color-clear-btn').disabled = !hasSel;
  byId('body-color-row').classList.toggle('disabled', !hasSel);
  byId('legend-color').disabled = !hasSel || engrave;
  byId('legend-color-clear-btn').disabled = !hasSel || engrave;
  byId('legend-color-row').classList.toggle('disabled', !hasSel || engrave);

  // 浮き出しのときは「刻印深さ」の代わりに「浮き出しの高さ」を出す
  byId('legend-depth-label').hidden = mode === 'raised';
  byId('legend-raise-label').hidden = mode !== 'raised';
  // 埋め込みを天面の厚みいっぱいまで入れるときは、刻印の深さは使わない
  byId('legend-inlay-full-label').hidden = mode !== 'inlay';
  const full = mode === 'inlay' && !!byId('legend-inlay-full')?.checked;
  byId('legend-depth').disabled = full;
  byId('legend-depth-label').classList.toggle('disabled', full);

  const note = byId('legend-mode-note');
  byId('legend-colors-now').textContent = String(colors);
  if (engrave) {
    note.textContent = '彫り込み: 刻印は本体に彫るだけで、別の色になりません。';
  } else if (mode === 'inlay') {
    note.textContent = full
      ? '埋め込み: 溝を天面の厚みいっぱいまで掘り、別パーツで埋めます（天面の裏まで届きます）。'
      : '埋め込み: 彫り込みと同じ溝を、別パーツで埋めます（刻印の深さをそのまま使います）。';
    const depth = parseFloat(byId('legend-depth')?.value);
    if (!full && depth < 0.6) note.textContent += ` 深さ ${depth}mm は 0.6mm 未満で浅く、下の色が透けたり印刷しにくいことがあります。`;
  } else {
    note.textContent = '浮き出し: 刻印を天面から盛り上げた別パーツにします（高さは「浮き出しの高さ」で決めます）。';
  }
  if (!engrave && colors < 2) note.textContent += ' 色の数が 1 のままだと、刻印は別の色になりません（色の数を 2 以上にしてください）。';
  byId('legend-color-note').textContent = engrave
    ? '刻印の色は、方式を埋め込みか浮き出しにすると選べます（彫り込みでは刻印が別の色になりません）。'
    : '';

  renderUnifiedColorPalette();
}

/** 選択キーのパラメータを入力欄に出す。 */
export function showMulticolor(params) {
  const mode = params.legend_mode ?? 'engrave';
  const radio = document.querySelector(`[name="legend-mode"][value="${mode}"]`);
  if (radio) radio.checked = true;
  for (const f of COLOR_FIELDS) setColorInput(f, params[f.key] ?? null);
  const fullEl = byId('legend-inlay-full');
  if (fullEl) fullEl.checked = params.legend_inlay_full === true;
  refreshMulticolorUI();
}

/** 色の数が n より少ないときだけ、n に上げる (画像のパレットの色が増えたとき) */
export function ensureColorCount(n) {
  if (n > state.colors) setColorCount(Math.min(n, KEYBOARD_COLOR_LIMIT));
}

/** 色の数を変える。プリント出力の「色の数」(pl-colors) の入力を通して state に反映する。 */
function setColorCount(n) {
  const pl = byId('pl-colors');
  pl.value = String(n);
  pl.dispatchEvent(new Event('input', { bubbles: true }));
}

export function setupMulticolor() {
  byId('legend-inlay-full')?.addEventListener('change', (e) => {
    applyParamToSelected('legend_inlay_full', e.target.checked);
    refreshMulticolorUI();
    emit('preview:schedule');
  });
  document.querySelectorAll('[name="legend-mode"]').forEach(radio => {
    radio.addEventListener('change', () => {
      applyParamToSelected('legend_mode', radio.value);
      if (radio.value !== 'engrave' && state.colors < 2) {
        setColorCount(2);
        setStatus('色の数を 2 にしました（埋め込みと浮き出しは、2 色以上で別の色になります）', 'ok');
        const toast = byId('legend-colors-toast');
        toast.textContent = ' 色の数を 2 にしました';
        setTimeout(() => { toast.textContent = ''; }, 6000);
      }
      refreshMulticolorUI();
      emit('preview:schedule');
    });
  });
  for (const f of COLOR_FIELDS) {
    const input = byId(f.id);
    input.addEventListener('input', () => {
      activeColorSlot = f.id === 'legend-color' ? 'legend' : 'body';
      input.dataset.unset = '';
      setColorInput(f, input.value);
      applyParamToSelected(f.key, input.value.toUpperCase());
      refreshMulticolorUI();
      emit('preview:schedule');
    });
    byId(`${f.id}-clear-btn`).addEventListener('click', () => {
      setColorInput(f, null);
      applyParamToSelected(f.key, null);
      refreshMulticolorUI();
      emit('preview:schedule');
    });
  }
  // 色の数: プリント出力の「色の数」(pl-colors) と同じ値。こちらで変えたら向こうの入力を通して state に反映する
  byId('mc-colors').addEventListener('input', () => {
    const n = Math.max(1, Math.min(KEYBOARD_COLOR_LIMIT, Math.round(parseFloat(byId('mc-colors').value)) || 1));
    if (n === state.colors) return;
    setColorCount(n);
  });
  byId('mc-colors').addEventListener('blur', refreshMulticolorUI);
  byId('legend-depth')?.addEventListener('input', refreshMulticolorUI);
  on('colors:changed', refreshMulticolorUI);
  on('redraw', refreshMulticolorUI);
  refreshMulticolorUI();
}
