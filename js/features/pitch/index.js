/**
 * キーピッチ (キーボード全体の 1U の寸法) の選択欄。
 * 変更は state.pitch_mm に入れ、'pitch:changed' で通知する (プロジェクト読み込みも同じイベント)。
 * 受け取った側が図・3D・四隅の高さ・placeholder・底面クリアランスの表示を更新する。
 */
import { state } from '../../core/state.js';
import { on, emit } from '../../core/events.js';

export const PITCH_MIN = 15;
export const PITCH_MAX = 20;

/** 底面クリアランスのプリセットボタンの表示を、今のピッチでの底面の外寸にする。 */
function updateClearanceLabels() {
  document.querySelectorAll('.clearance-preset-btn').forEach(btn => {
    const clr = parseFloat(btn.dataset.clearance);
    const size = (state.pitch_mm - clr).toFixed(2);
    btn.textContent = `${btn.dataset.label ? btn.dataset.label + ' ' : ''}${size}mm`;
    btn.title = `1U の底面の外寸 ${size}mm（ピッチ ${state.pitch_mm}mm − クリアランス ${clr}mm）`;
  });
  document.querySelectorAll('.pitch-now').forEach(el => { el.textContent = String(state.pitch_mm); });
}

function syncUI() {
  const input = document.getElementById('pitch-custom');
  const chips = document.querySelectorAll('.pitch-chip');
  let matched = false;
  chips.forEach(chip => {
    const on_ = Math.abs(parseFloat(chip.dataset.pitch) - state.pitch_mm) < 1e-9;
    chip.classList.toggle('active', on_);
    chip.setAttribute('aria-pressed', String(on_));
    matched ||= on_;
  });
  // 入力欄はユーザーが打っている途中は触らない
  if (document.activeElement !== input) input.value = matched ? '' : String(state.pitch_mm);
  updateClearanceLabels();
}

function showError(msg) {
  const el = document.getElementById('pitch-error');
  const input = document.getElementById('pitch-custom');
  el.textContent = msg ?? '';
  el.classList.toggle('hidden', !msg);
  input.classList.toggle('invalid', !!msg);
  input.setAttribute('aria-invalid', String(!!msg));
}

function setPitch(v) {
  if (v === state.pitch_mm) { syncUI(); return; }
  state.pitch_mm = v;
  emit('pitch:changed');
}

export function initPitch() {
  const input = document.getElementById('pitch-custom');

  document.querySelectorAll('.pitch-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      showError(null);
      setPitch(parseFloat(chip.dataset.pitch));
      input.value = '';
    });
  });

  input.addEventListener('input', () => {
    if (input.value.trim() === '') { showError(null); return; }
    const v = Number(input.value);
    if (!Number.isFinite(v) || v < PITCH_MIN || v > PITCH_MAX) {
      showError(`ピッチは ${PITCH_MIN}〜${PITCH_MAX}mm の範囲で入力してください（今は ${state.pitch_mm}mm のまま）`);
      return;
    }
    showError(null);
    setPitch(v);
  });
  // 欄を離れたら、範囲外の入力は今の値に戻す
  input.addEventListener('blur', () => { showError(null); syncUI(); });

  on('pitch:changed', () => { showError(null); syncUI(); });
  syncUI();
}
