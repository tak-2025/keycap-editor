/** 設定パネルのボタン操作: 全キーに適用、コピー/ペースト、チルト反転。 */
import { state } from '../../core/state.js';
import { emit } from '../../core/events.js';
import { syncGroupsFromSelection, resyncAllGroups } from '../../core/group-sync.js';
import { setStatus } from '../../ui/status.js';
import { readCurrentParams, loadParamsToUI, currentSizeMode } from './form.js';
import { distributeParams, convertTopU, NOT_SHARED_NOTE } from './share-params.js';
import { autoLegend, getSpecialStyle } from '../layout-import/labels.js';

const sizeOf = (key) => ({ w: key?.w ?? 1, h: key?.h ?? 1 });

/**
 * 全キーに適用するときに、他のキーに画像の刻印がある場合の「画像のみ除外 / 画像を含むキーをすべて除外 / 除外しない / キャンセル」の確認ダイアログ。
 * 戻り値: 'exclude' (画像のみ除外・文字＋画像は対象) | 'exclude_all' (両方除外) | 'include' (除外しない) | 'cancel'
 */
function askImageKeysChoice(imageOnlyCount, bothCount) {
  const el = document.getElementById('apply-all-image-modal');
  const desc = document.getElementById('apply-all-image-desc');
  if (!el || !desc) return Promise.resolve('include');
  const parts = [];
  if (imageOnlyCount > 0) parts.push(`画像のみのキーが ${imageOnlyCount} キー`);
  if (bothCount > 0) parts.push(`文字＋画像のキーが ${bothCount} キー`);
  desc.textContent = `選択中以外に、${parts.join('、')}あります。どのキーを全キー適用の対象にしますか？`;

  const btnImageOnly = el.querySelector('[data-choice="exclude"]');
  const btnAllImg = el.querySelector('[data-choice="exclude_all"]');
  if (btnImageOnly) btnImageOnly.hidden = imageOnlyCount === 0;
  if (btnAllImg) {
    btnAllImg.textContent = bothCount > 0
      ? (imageOnlyCount > 0 ? '画像・文字＋画像とも除外' : '文字＋画像のキーを除外')
      : '画像のみのキーを除外';
    btnAllImg.hidden = bothCount === 0 && imageOnlyCount > 0; // 画像のみしかない場合は btnImageOnly 1つで十分
  }

  return new Promise((resolve) => {
    const opener = document.activeElement;
    const ac = new AbortController();
    const finish = (choice) => {
      ac.abort();
      el.classList.add('hidden');
      if (opener?.isConnected) opener.focus();
      resolve(choice);
    };
    const opt = { signal: ac.signal };
    el.querySelectorAll('[data-choice]').forEach((b) => {
      b.addEventListener('click', () => finish(b.dataset.choice), opt);
    });
    el.querySelector('.modal-backdrop')?.addEventListener('click', () => finish('cancel'), opt);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); finish('cancel'); }
      else if (e.key === 'Tab') {
        const btns = [...el.querySelectorAll('button:not([hidden])')];
        const i = btns.indexOf(document.activeElement);
        const next = e.shiftKey ? (i <= 0 ? btns.length - 1 : i - 1) : (i === btns.length - 1 ? 0 : i + 1);
        e.preventDefault();
        btns[next]?.focus();
      }
    }, opt);
    el.classList.remove('hidden');
    const defaultBtn = !btnImageOnly?.hidden ? btnImageOnly : btnAllImg;
    defaultBtn?.focus();
  });
}

function flipTilt(btnId, key, label) {
  document.getElementById(btnId).addEventListener('click', () => {
    if (state.selectedIndices.size === 0) {
      setStatus('キーを選択してください', 'error');
      return;
    }
    for (const i of state.selectedIndices) {
      state.keyParams[i] = { ...state.keyParams[i], [key]: -state.keyParams[i][key] };
    }
    syncGroupsFromSelection();
    const idx = [...state.selectedIndices][0];
    loadParamsToUI(state.keyParams[idx]);
    setStatus(`${state.selectedIndices.size} キーの${label}チルトを反転しました`, 'ok');
    emit('redraw');
    emit('preview:schedule');
  });
}

export function setupActions() {
  document.getElementById('apply-all-btn').addEventListener('click', async () => {
    if (!state.keys.length) return;
    const params = readCurrentParams();
    // 刻印の文字・ホーミング・mm の寸法はキーごとに違うので、各キーのまま残す (share-params.js の distributeParams)
    // 文字＋画像のときは背景画像 (legend_image / legend_image_info) も全キーに配り、文字が未設定のキーにはキーマップの文字を入れる
    // 上面の U 指定は、元のキー (選択中の先頭) との差をそろえて、各キーの大きさに換算して配る
    const srcIdx = [...state.selectedIndices][0];
    const from = sizeOf(state.keys[srcIdx]);
    const isBoth = document.getElementById('legend-details')?.dataset.kind === 'both' || Boolean(params.legend_image && (params.legend || (params.legend_svg ?? '').trim()));

    // 選択中以外のキーに「画像のみ」「文字＋画像」の刻印があるか調べ、あればどう除外するか確認する
    const imageOnlyIndices = new Set();
    const bothIndices = new Set();
    state.keyParams.forEach((p, i) => {
      if (state.selectedIndices.has(i) || !p?.legend_image) return;
      if (p.legend || (p.legend_svg ?? '').trim()) bothIndices.add(i);
      else imageOnlyIndices.add(i);
    });
    const skippedIndices = new Set();
    if (imageOnlyIndices.size > 0 || bothIndices.size > 0) {
      const choice = await askImageKeysChoice(imageOnlyIndices.size, bothIndices.size);
      if (choice === 'cancel') return;
      if (choice === 'exclude') {
        for (const i of imageOnlyIndices) skippedIndices.add(i);
      } else if (choice === 'exclude_all') {
        for (const i of imageOnlyIndices) skippedIndices.add(i);
        for (const i of bothIndices) skippedIndices.add(i);
      }
    }

    state.keyParams = distributeParams(params, from,
      state.keys.map((k, i) => ({
        existing: state.keyParams[i],
        size: sizeOf(k),
        skip: skippedIndices.has(i),
      })), { mm: currentSizeMode() === 'mm', shareImage: isBoth });
    if (isBoth) {
      const style = getSpecialStyle();
      state.keyParams = state.keyParams.map((p, i) => {
        if (skippedIndices.has(i)) return p;
        if (p.legend || (p.legend_svg ?? '').trim()) return p;
        const legend = autoLegend(state.keys[i]?.label, style) || '';
        return legend ? { ...p, legend } : p;
      });
    }
    // グループのキーは、反転の指定に合わせてチルトをそろえ直す
    resyncAllGroups();
    const exclNote = skippedIndices.size > 0 ? `、${skippedIndices.size} キーを除外` : '';
    setStatus(`全キーに適用しました（${NOT_SHARED_NOTE}${exclNote}）`, 'ok');
    emit('redraw');
    emit('preview:schedule');
  });

  // コピー / ペースト
  const pasteBtn = document.getElementById('paste-params-btn');
  document.getElementById('copy-params-btn').addEventListener('click', () => {
    if (state.selectedIndices.size === 0) {
      setStatus('コピー元のキーを選択してください', 'error');
      return;
    }
    const idx = [...state.selectedIndices][0];
    state.copiedParams = { ...state.keyParams[idx] };
    state.copiedSize = sizeOf(state.keys[idx]);
    pasteBtn.disabled = false;
    setStatus(`${state.keys[idx].label || `key${idx}`} の設定をコピーしました`, 'ok');
  });
  pasteBtn.addEventListener('click', () => {
    if (!state.copiedParams || state.selectedIndices.size === 0) return;
    const isCopiedBoth = Boolean(state.copiedParams.legend_image && (state.copiedParams.legend || (state.copiedParams.legend_svg ?? '').trim()));
    const style = getSpecialStyle();
    for (const i of state.selectedIndices) {
      // 刻印はキーごとに異なるので保持 (全キーに適用は share-params.js の一覧を除く。ペーストは設定のコピーなので刻印だけ保持)
      // 上面の U 指定は、コピー元のキーとの差をそろえて換算する
      const to = sizeOf(state.keys[i]);
      const from = state.copiedSize ?? to;
      const ownLegend = state.keyParams[i].legend || (isCopiedBoth ? (autoLegend(state.keys[i]?.label, style) || '') : '');
      state.keyParams[i] = {
        ...state.copiedParams, legend: ownLegend,
        top_width_u: convertTopU(state.copiedParams.top_width_u, from.w, to.w),
        top_depth_u: convertTopU(state.copiedParams.top_depth_u, from.h, to.h),
      };
    }
    syncGroupsFromSelection();
    loadParamsToUI(state.keyParams[[...state.selectedIndices][0]]);
    setStatus(`${state.selectedIndices.size} キーに設定をペーストしました`, 'ok');
    emit('redraw');
    emit('preview:schedule');
  });

  flipTilt('flip-tilt-x-btn', 'tilt_x', '前後');
  flipTilt('flip-tilt-y-btn', 'tilt_y', '左右');
}
