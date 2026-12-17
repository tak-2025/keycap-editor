/** プロジェクト (KCG 形式の JSON) の保存と読み込み。 */
import { serializeGroups, normalizeGroups } from '../../core/groups.js';
import { normalizePolicy, fillEmptyLegends, upgradeLegacyLegends } from '../../core/legend-policy.js';
import { state } from '../../core/state.js';
import { emit, on, request } from '../../core/events.js';
import { DEFAULT_PARAMS, KEY_UNIT_MM } from '../../core/constants.js';
import { setStatus } from '../../ui/status.js';
import { snapshotOf, setBaseline } from '../../core/dirty.js';
import { suggestedName, withLegacyRingGroove } from '../../core/project-file.js';
import { exportUsedUserFonts, restoreEmbeddedUserFonts } from '../../core/user-fonts.js';
import { askFileName } from './name-dialog.js';
import { configureGuard, initGuard, confirmReplace } from '../unsaved/guard.js';

/**
 * キーごとの設定を保存用に整形する。
 * source_id は開いている画面のメモリ内 Map の一時キーなので保存しない。
 */
function sanitizeKeyParamForSave(p) {
  const copy = { ...p };
  if (copy.legend_image_info && typeof copy.legend_image_info === 'object' && 'source_id' in copy.legend_image_info) {
    const { source_id: _sid, ...restInfo } = copy.legend_image_info;
    copy.legend_image_info = restInfo;
  }
  return copy;
}

/**
 * キーマップ (keys 配列) と全キー設定をまとめて JSON でダウンロード。
 * これ 1 ファイルで完全復元できる。
 */
export function buildProjectData() {
  const keyParams = state.keyParams.map(sanitizeKeyParamForSave);
  const rawParams = request('params:read');
  const params = rawParams ? sanitizeKeyParamForSave(rawParams) : rawParams;
  const userFonts = exportUsedUserFonts(keyParams, params);
  return {
    version: 5,
    exported_at: new Date().toISOString(),
    pitch_mm: state.pitch_mm,
    legend_policy: state.legendPolicy,   // 刻印の付け方 (全体の設定)
    groups: serializeGroups(state.groups),   // キーのグループ (名前・色・キー・基準のキー・基準に対する反転)。古いファイルにはない
    keys: state.keys.map(k => ({ ...k })),
    key_params: keyParams,
    params,
    global_settings: request('printSettings:read'),
    ...(userFonts.length > 0 ? { user_fonts: userFonts } : {}),
  };
}


let fileName = null;     // 開いた・保存したファイルの名前 (次の保存の初期の名前)
let fileHandle = null;   // 保存の画面 (showSaveFilePicker) で保存したファイル。あれば上書き保存できる

const canPick = () => typeof window.showSaveFilePicker === 'function' && window.isSecureContext;

function downloadAs(text, name) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

async function writeHandle(handle, text) {
  const w = await handle.createWritable();
  await w.write(text);
  await w.close();
}

/**
 * 保存。asNew なら保存先と名前を選ぶ。上書き保存 (asNew でない) は、保存したファイルがあればそこへ、なければ名前を付けて保存と同じ。
 * 保存の画面が使えない (Firefox・secure context でない) ときは、名前を入れるダイアログのあと、ダウンロードで保存する。
 * 保存できたら true。キャンセル・失敗は false (変更ありのまま)。
 */
export async function saveProject({ asNew = false } = {}) {
  if (state.keys.length === 0) {
    setStatus('キーが読み込まれていません。KLEやZMKを先に読み込んでください。', 'error');
    return false;
  }
  const data = buildProjectData();
  const text = JSON.stringify(data, null, 2);
  const snap = snapshotOf(data);
  let name = null;
  try {
    if (!asNew && fileHandle) {
      try {
        await writeHandle(fileHandle, text);
        name = fileHandle.name ?? fileName;
      } catch (err) {
        console.warn('上書き保存できませんでした。名前を付けて保存にします', err);
        fileHandle = null;
      }
    }
    if (name === null) {
      if (canPick()) {
        const handle = await window.showSaveFilePicker({
          suggestedName: suggestedName(fileName),
          types: [{ description: 'Keycap プロジェクト (JSON)', accept: { 'application/json': ['.json'] } }],
        });
        await writeHandle(handle, text);
        fileHandle = handle;
        name = handle.name ?? suggestedName(fileName);
      } else {
        name = await askFileName(suggestedName(fileName));
        if (name === null) return false;
        downloadAs(text, name);
        fileHandle = null;
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError') return false;   // 保存の画面でキャンセル
    console.error('KCG save failed:', err);
    setStatus(`保存できませんでした: ${err.message}`, 'error');
    return false;
  }
  fileName = name;
  setBaseline(snap);   // 保存したので、変更なしに戻す
  setStatus(`${name} を保存しました（${state.keys.length} キー）`, 'ok');
  emit('export:done');
  return true;
}

/** パース済みのプロジェクトオブジェクト (data) を読み込み、キーマップ + 設定を一括復元する。 */
export async function applyProjectData(data, sourceFileName = null) {
  if (!data || !data.version || typeof data.params !== 'object') {
    alert('無効なファイルです（version / params が見つかりません）。');
    return false;
  }

  try {
    // プロジェクトに埋め込まれたユーザーフォント (user_fonts) と IndexedDB のフォントを先にエンジンへ復元し、フォント一覧も更新する
    await restoreEmbeddedUserFonts(data.user_fonts);
    emit('user-fonts:restored');

    // 古いファイル (ring_groove なし) のマルカンは、形が変わらないよう「首と返し」で読む
    data.params = withLegacyRingGroove(data.params);
    if (Array.isArray(data.key_params)) data.key_params = data.key_params.map(withLegacyRingGroove);
    // 古いファイル (pitch_mm なし) は既定値 19.05 として読む
    const pitch = Number(data.pitch_mm);
    state.pitch_mm = Number.isFinite(pitch) && pitch >= 15 && pitch <= 20 ? pitch : KEY_UNIT_MM;
    emit('pitch:changed');
    // 古いファイル (legend_policy なし) は「刻印（単一キー）」。キーごとの値は変えない
    // 前の「刻印 (全キー)」('all') は「刻印あり」として読み、刻印文字が空のキーにだけ自動の値を入れる (見えていた刻印に近づける)
    const wasAll = data.legend_policy === 'all';
    let filledCount = 0;
    const fillOld = () => {
      state.keyParams = upgradeLegacyLegends(state.keys, state.keyParams).keyParams;   // 古い「Backspac」を付け直す
      if (!wasAll || state.keys.length === 0) return;
      const r = fillEmptyLegends(state.keys, state.keyParams);
      state.keyParams = r.keyParams;
      filledCount = r.filled;
    };
    const filledNote = () => (filledCount > 0 ? `。前の「刻印 (全キー)」だったので、刻印文字が空の ${filledCount} キーに自動の値を入れました` : '');
    state.legendPolicy = normalizePolicy(data.legend_policy);
    emit('legend-policy:loaded');

    state.keymap = null; // プロジェクトに保存したラベルが正。以前のキーマップは当てない
    document.getElementById('zmk-layout-select')?.classList.add('hidden');   // 前の ZMK の物理レイアウト選択欄を残さない
    if (data.version >= 2 && Array.isArray(data.keys) && data.keys.length > 0) {
      // v2 以降: keys が含まれているので完全復元
      state.keys = data.keys.map(k => ({ ...k }));
      state.keyLabels = state.keys.map(k => k.label ?? '');
      state.groups = normalizeGroups(data.groups, state.keys.length);   // 古いプロジェクト (groups なし) はグループなし
      emit('groups:changed');

      if (Array.isArray(data.key_params) && data.key_params.length === state.keys.length) {
        state.keyParams = data.key_params.map(p => sanitizeKeyParamForSave({ ...DEFAULT_PARAMS, ...(p?.params ?? p) }));
      } else {
        state.keyParams = state.keys.map(() => sanitizeKeyParamForSave({ ...DEFAULT_PARAMS, ...data.params }));
      }

      fillOld();
      state.selectedIndices.clear();
      emit('layout:loaded', {
        info: `${state.keys.length} キー (プロジェクト)`,
        params: sanitizeKeyParamForSave({ ...DEFAULT_PARAMS, ...data.params }),
        globalSettings: data.global_settings,
      });
      emit('redraw');
      setStatus(`プロジェクトを読み込みました（${state.keys.length} キー）${filledNote()}`, 'ok');
    } else {
      // keys なし: パラメータのみ復元
      emit('params:load', {
        params: sanitizeKeyParamForSave({ ...DEFAULT_PARAMS, ...data.params }),
        globalSettings: data.global_settings,
      });
      if (state.keys.length > 0 && Array.isArray(data.key_params)) {
        if (data.key_params.length === state.keys.length) {
          state.keyParams = data.key_params.map(kp => sanitizeKeyParamForSave({ ...DEFAULT_PARAMS, ...(kp.params ?? kp) }));
        } else {
          state.keyParams = state.keys.map(() => sanitizeKeyParamForSave({ ...DEFAULT_PARAMS, ...data.params }));
        }
        fillOld();
        emit('redraw');
      }
      setStatus(`設定を読み込みました（キーマップは別途読み込みが必要です）${filledNote()}`, 'ok');
    }

    if (state.selectedIndices.size > 0) emit('selection:changed');
    setBaseline(snapshotOf(buildProjectData()));   // 開いた直後は変更なし
    if (sourceFileName) fileName = sourceFileName; // 次の保存の初期の名前
    fileHandle = null;      // 開いたファイルへは書けない (次の保存で保存先を選ぶ)
    return true;
  } catch (e) {
    console.error('KCG load failed:', e);
    setStatus(`読み込みエラー: ${e.message}`, 'error');
    alert(`プロジェクトの読み込み中にエラー:\n${e.message}\n\nブラウザをリロード（Ctrl+F5）してから再試行してください。`);
    return false;
  }
}

/** プロジェクト JSON を読み込み、キーマップ + 設定を一括復元する。開けたら true (対話モードが、開けたかを知るのに使う) */
export async function uploadProject(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch (e) {
    alert(`JSON の解析に失敗しました: ${e.message}`);
    return false;
  }
  return applyProjectData(data, file.name);
}

export function initProject() {
  configureGuard({ build: buildProjectData, save: () => saveProject({ asNew: true }) });
  initGuard();
  document.getElementById('kcg-save-btn').addEventListener('click', () => saveProject());
  document.getElementById('kcg-saveas-btn').addEventListener('click', () => saveProject({ asNew: true }));
  // 別のレイアウトを読み込んだら、前のファイルの名前・保存先は引き継がない
  on('layout:loaded', () => { fileName = null; fileHandle = null; });
  // Ctrl+S: ブラウザの標準の保存を止めて、上書き保存
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (document.querySelector('.modal:not(.hidden)')) return;
      saveProject();
    }
  });

  const input = document.getElementById('kcg-upload-input');
  input.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    // 開く前に、今の作業に保存していない変更があれば確認する (選んだファイルは持ったまま)
    if (await confirmReplace()) await uploadProject(file);
    input.value = '';
  });
}
