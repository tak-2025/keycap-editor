/** キーを足す・消す・個数 (2 図の上の帯)。単キー (キーボードなし) で何個かのデザインを作る使い方と、読み込んだキーボードの調整の両方で使える。 */
import { state } from '../../core/state.js';
import { emit, on } from '../../core/events.js';
import { DEFAULT_PARAMS } from '../../core/constants.js';
import { keyCount, setCount, newKey, nextKeyPosition, groupsAfterRemove, clampCount } from '../../core/key-edit.js';
import { distributeParams } from '../params-panel/share-params.js';
import { setStatus } from '../../ui/status.js';

const byId = (id) => document.getElementById(id);

/** 新しいキーの設定: 選んでいるキー (先頭) の形の設定を引き継ぐ (刻印・ホーミング・mm 寸法は引き継がない)。なければ既定値 */
function paramsForNewKey(size) {
  const from = [...state.selectedIndices][0];
  if (from == null || !state.keys[from]) return { ...DEFAULT_PARAMS };
  const k = state.keys[from];
  return distributeParams({ ...DEFAULT_PARAMS, ...state.keyParams[from] }, { w: k.w, h: k.h },
    [{ existing: { ...DEFAULT_PARAMS }, size: { w: size, h: 1 } }])[0];
}

function afterEdit() {
  byId('layout-info').textContent = `${state.keys.length} キー`;
  emit('selection:changed');
  emit('redraw');
}

export function addKey(widthU) {
  if (!state.keys.length) return -1;
  const params = paramsForNewKey(widthU);
  const { x, y } = nextKeyPosition(state.keys);
  state.keys.push(newKey(x, widthU, y));
  state.keyLabels.push('');
  state.keyParams.push(params);
  const idx = state.keys.length - 1;
  state.selectedIndices = new Set([idx]);
  afterEdit();
  return idx;
}

export function removeSelected() {
  const gone = [...state.selectedIndices];
  if (!gone.length || gone.length >= state.keys.length) return false;   // 最後の 1 キーは残す
  const set = new Set(gone);
  const keep = (_v, i) => !set.has(i);
  state.groups = groupsAfterRemove(state.groups, gone);
  state.keys = state.keys.filter(keep);
  state.keyLabels = state.keyLabels.filter(keep);
  state.keyParams = state.keyParams.filter(keep);
  state.selectedIndices = new Set();
  emit('groups:changed');
  afterEdit();
  return true;
}

export function initKeyEdit() {
  const addBtn = byId('add-key-btn');
  const removeBtn = byId('remove-key-btn');
  const sizeSel = byId('add-key-size');
  const countInput = byId('key-count-input');

  addBtn.addEventListener('click', () => addKey(Number(sizeSel.value)));
  removeBtn.addEventListener('click', removeSelected);

  // 個数: 選んでいるキーすべてに入れる。入力の途中 (空欄など) は state を変えず、確定 (change) で範囲に直す
  countInput.addEventListener('input', () => {
    const n = Number(countInput.value);
    if (!Number.isInteger(n) || n < 1 || n > 200) return;
    setCount(state.keys, [...state.selectedIndices], n);
    emit('redraw');
  });
  countInput.addEventListener('change', () => {
    const n = clampCount(countInput.value);
    countInput.value = String(n);
    setCount(state.keys, [...state.selectedIndices], n);
    emit('redraw');
    const sel = state.selectedIndices.size;
    if (sel) setStatus(`個数 ${n} (${sel} キー)。出力のとき、同じ形を ${n} 個並べます`, 'ok');
  });

  const refresh = () => {
    const sel = [...state.selectedIndices];
    addBtn.disabled = state.keys.length === 0;
    removeBtn.disabled = sel.length === 0 || sel.length >= state.keys.length;
    countInput.disabled = sel.length === 0;
    if (document.activeElement !== countInput) {
      countInput.value = String(sel.length ? keyCount(state.keys[sel[sel.length - 1]]) : 1);
    }
  };
  on('selection:changed', refresh);
  on('layout:loaded', refresh);
  on('redraw', refresh);
  refresh();
}
