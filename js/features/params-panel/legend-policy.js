/** 刻印の付け方 (無刻印 / 刻印あり) のラジオと、それに合わせた右パネルの表示。 */
import { state } from '../../core/state.js';
import { on, emit } from '../../core/events.js';
import { normalizePolicy, registerAllLegends } from '../../core/legend-policy.js';
import { setStatus } from '../../ui/status.js';
import { legendTextInput } from './elements.js';
import { refreshPaletteState } from './symbol-palette.js';

const byId = (id) => document.getElementById(id);
const NOTES = {
  none: '全キーを刻印なしで作ります。キーごとの刻印文字は残してあるので、「刻印あり」に戻せば使えます（入力欄・パレット・「全キーにキーマップの文字を登録」は、刻印ありのときだけ使えます）。',
  single: '',
};

/** パネルの表示を、今の刻印の付け方と選択中のキーに合わせる。 */
export function refreshLegendPolicyUI() {
  const policy = state.legendPolicy;
  const radio = document.querySelector(`[name="legend-policy"][value="${policy}"]`);
  if (radio) radio.checked = true;
  byId('legend-policy-note').textContent = NOTES[policy];

  const single = policy !== 'none';
  const eff = byId('legend-effective');
  legendTextInput.hidden = !single;
  eff.hidden = single;
  if (!single) { eff.value = ''; eff.placeholder = '（無刻印）'; }
  byId('legend-from-keymap-btn').disabled = !single;
  const reg = byId('legend-register-all-btn');
  reg.disabled = !single || state.keys.length === 0;
  reg.title = !single ? '無刻印（全キー）のときは使えません。「刻印あり」にすると使えます'
    : state.keys.length === 0 ? 'キーボードを読み込むと使えます'
    : '全キーの刻印文字を、そのキーのラベルから「自動」と同じ規則で決めて書き込みます（手で入れた刻印文字は上書きされます）';
  refreshPaletteState();
}

/** 無刻印では「レジェンド」の欄を閉じ、「刻印の方式と色」は刻印に関わる行 (方式・刻印の色) だけ隠す */
function syncDetails(policy) {
  const single = policy !== 'none';
  byId('legend-details').open = single;
  byId('legend-mode-rows').hidden = !single;
}

export function setLegendPolicy(next) {
  const prev = state.legendPolicy;
  next = normalizePolicy(next);
  state.legendPolicy = next;
  if (prev !== next) syncDetails(next);
  refreshLegendPolicyUI();
  emit('redraw');
  emit('preview:schedule');
}

/** 全キーの刻印文字を、ラベルから決めて登録する (確認つき。手で入れた値は上書き。SVG は残す) */
function registerAll() {
  const n = state.keys.length;
  if (n === 0 || state.legendPolicy === 'none') return;
  if (!confirm(`全 ${n} キーの刻印文字を、キーマップの文字で登録し直します。手で入れた刻印文字は上書きされます（SVG は残します）。よろしいですか？`)) return;
  const { keyParams, filled, empty } = registerAllLegends(state.keys, state.keyParams);
  state.keyParams = keyParams;
  const idx = [...state.selectedIndices][0];
  if (idx !== undefined) legendTextInput.value = state.keyParams[idx]?.legend ?? '';
  setStatus(`${n} キーに登録しました（ラベルのない ${empty} キーは空）`, 'ok');
  emit('redraw');
  emit('preview:schedule');
}

export function setupLegendPolicy() {
  byId('legend-register-all-btn').addEventListener('click', registerAll);
  document.querySelectorAll('[name="legend-policy"]').forEach(r => {
    r.addEventListener('change', () => { if (r.checked) setLegendPolicy(r.value); });
  });
  on('selection:changed', refreshLegendPolicyUI);
  on('redraw', refreshLegendPolicyUI);
  // プロジェクトを読み込んだとき (表示だけ合わせる。欄の開閉も合わせる)
  on('legend-policy:loaded', () => { syncDetails(state.legendPolicy); refreshLegendPolicyUI(); });
  refreshLegendPolicyUI();
}
