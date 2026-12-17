/**
 * レイアウト・キーマップの読み込み。結果は state に入れ、events で通知する。
 * ボタンは「ファイルを読み込む」1 つ (空のキャンバスへのドラッグ＆ドロップも同じ)。ファイルの種類は detect.js が判別する (複数可)。
 *   レイアウト: KLE の JSON / Vial の vial.json / ZMK の *.dtsi / プロジェクト JSON
 *   キーマップ: ZMK の *.keymap / QMK の keymap.json / Vial の .vil
 * キーマップは state.keymap に持ち、選んだレイヤー (state.keymapLayer) のラベルをキーに当てる。
 */
import { state } from '../../core/state.js';
import { emit, on } from '../../core/events.js';
import { DEFAULT_PARAMS } from '../../core/constants.js';
import { singleKeyLayout } from '../../core/key-edit.js';
import { askSingleKeyCount } from './count-dialog.js';
import { syncAutoLegends } from '../../core/legend-policy.js';
import { setStatus } from '../../ui/status.js';
import { parseKLE } from './kle.js';
import { parseZmkLayouts } from './zmk_layout.js';
import { parseZmkKeymap } from './zmk_keymap.js';
import { parseQmkKeymap } from './qmk_keymap.js';
import { parseVialJson, parseVil } from './vial.js';
import { classifyImport, LAYOUT_TYPES } from './detect.js';
import { labelsForLayer, relabel, layerTitle } from './keymap.js';
import {
  loadLabelTables, zmkTableLoaded, setSpecialStyle, getSpecialStyle, savedSpecialStyle, saveSpecialStyle,
} from './labels.js';
import { SAMPLE_KLE } from './sample.js';
import { confirmReplace, isDirty, markClean } from '../unsaved/guard.js';
import { initStudioUi } from '../zmk-studio/ui.js';
import { applyProjectData } from '../project/index.js';

const byId = (id) => document.getElementById(id);

function populateLayoutSelect(select, layouts) {
  select.innerHTML = '';
  layouts.forEach(l => {
    const opt = document.createElement('option');
    opt.value = l.name;
    opt.textContent = l.label;
    select.appendChild(opt);
  });
  select.classList.remove('hidden');
}

/** レイヤー選択欄: レイヤーが複数あるときだけ出す */
function refreshLayerSelect() {
  const select = byId('keymap-layer-select');
  const layers = state.keymap?.layers ?? [];
  select.classList.toggle('hidden', layers.length < 2);
  select.innerHTML = '';
  layers.forEach((layer, i) => {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = layerTitle(layer, i);
    select.appendChild(opt);
  });
  select.value = String(state.keymapLayer);
}

/** 選んだレイヤーのラベルをキーに当てる。警告があればステータスに出す。戻り値: 警告 (なければ null) */
let groupsNote = '';   // レイアウトを読み直してグループを消したときの知らせ (直後のキーマップ適用のステータスにも添える)

function applyKeymap() {
  refreshLayerSelect();
  if (!state.keymap || state.keys.length === 0) return null;
  const { labels, warning } = labelsForLayer(state.keymap, state.keymapLayer, state.keys);
  const oldKeys = state.keys;
  state.keys = relabel(state.keys, labels);
  // 刻印文字: 空のキーと、前のラベルから自動で入れたままのキーだけ、新しいラベルに合わせる (手で入れた値は残す)
  state.keyParams = syncAutoLegends(oldKeys, state.keys, state.keyParams).keyParams;
  state.keyLabels = state.keys.map(k => k.label);
  emit('selection:changed');   // 「選択中: ○」の表示も更新する
  emit('redraw');
  const layer = state.keymap.layers[state.keymapLayer];
  if (warning) setStatus(`警告: ${warning}${groupsNote}`, 'error');
  else setStatus(`キーマップを当てました (${layerTitle(layer, state.keymapLayer)})${groupsNote}`, 'ok');
  groupsNote = '';
  return warning;
}

/** 読み込み直後に先頭のキーを選ぶ (3D プレビューがすぐ出る)。すでに選んでいるキーがあれば何もしない */
function selectFirstKey() {
  if (state.keys.length === 0 || state.selectedIndices.size > 0) return;
  state.selectedIndices = new Set([0]);
  emit('selection:changed');
  emit('redraw');
}

function setKeys(keys, info, { keepLayoutSelect = false } = {}) {
  state.keys = keys;
  state.keyLabels = keys.map(k => k.label);
  state.keyParams = keys.map(() => ({ ...DEFAULT_PARAMS }));
  state.selectedIndices.clear();
  // レイアウトを読み直すと、キーの番号が変わるので、グループは消す
  const hadGroups = state.groups.length > 0;
  state.groups = [];
  groupsNote = hadGroups ? ' レイアウトを読み直したので、グループを消しました' : '';
  setStatus(groupsNote.trim(), groupsNote ? 'ok' : '');   // 前の読み込みの警告を残さない
  if (!keepLayoutSelect) byId('zmk-layout-select').classList.add('hidden');   // 前の ZMK の物理レイアウト選択欄を残さない
  emit('layout:loaded', { info });
}

/** KLE / サンプル: ラベルは KLE のものを使う。前のキーマップは外す。 */
function loadKLE(raw) {
  state.keymap = null;
  const keys = parseKLE(raw);
  setKeys(keys, `${keys.length} キー`);
  // KLE のラベルがそのまま刻印になる (空の刻印文字を、ラベルから自動で入れる)
  state.keyParams = syncAutoLegends(state.keys, state.keys, state.keyParams).keyParams;
  refreshLayerSelect();
  emit('redraw');
  selectFirstKey();
}

function loadVialLayout(obj) {
  const { name, keys } = parseVialJson(obj);
  setKeys(keys, `${keys.length} キー (Vial: ${name})`);
  applyKeymap();
  emit('redraw');
  selectFirstKey();
}

function loadZmkLayout(layout) {
  // 物理配置だけの状態。ラベルはキーマップが当てる (なければ keyN)
  setKeys(layout.keys.map((k, i) => ({ ...k, label: `key${i}` })), `${layout.keys.length} キー (ZMK: ${layout.label})`, { keepLayoutSelect: true });
  applyKeymap();
  emit('redraw');
  selectFirstKey();
}

function setKeymap(keymap) {
  state.keymap = keymap;
  state.keymapLayer = 0;
  applyKeymap();
}

/** ZMK Studio (キーボードから直接) で読んだ物理レイアウトとキーマップを取り込む。 */
async function applyStudioResult({ deviceName, layouts, keymap }) {
  if (layouts.layouts.length === 0) throw new Error('キーボードが物理レイアウトを返しませんでした');
  if (keymap.layers.length === 0) throw new Error('キーボードのキーマップにレイヤーがありません');
  if (!(await confirmReplace())) { setStatus('キーボードの読み込みをやめました', ''); return false; }
  const active = layouts.layouts[layouts.activeIndex];
  state.zmkLayouts = layouts.layouts;
  const select = byId('zmk-layout-select');
  populateLayoutSelect(select, layouts.layouts);
  select.value = active.name;
  state.keymap = keymap;       // レイアウトを入れる前に決めておく (前のキーマップが一瞬当たらないように)
  state.keymapLayer = 0;
  loadZmkLayout(active);
  const warning = applyKeymap();
  markClean();
  if (!warning) setStatus(`${deviceName} から読み込みました (${active.keys.length} キー、${keymap.layers.length} レイヤー)${groupsNote}`, 'ok');
  return true;
}

/** 1 ファイル分を取り込む。戻り値は画面に出す名前。 */
async function importOne({ type, data, file }) {
  switch (type) {
    case 'project': await applyProjectData(data, file?.name ?? null); return 'プロジェクト';
    case 'kle': loadKLE(data); return 'KLE';
    case 'vial': loadVialLayout(data); return 'vial.json';
    case 'zmk-layout': {
      const layouts = parseZmkLayouts(data);
      if (layouts.length === 0) throw new Error('物理レイアウト定義が見つかりません (key_physical_attrs が未検出)');
      state.zmkLayouts = layouts;
      populateLayoutSelect(byId('zmk-layout-select'), layouts);
      loadZmkLayout(layouts[0]);
      return 'ZMK レイアウト';
    }
    case 'zmk-keymap': {
      const layers = parseZmkKeymap(data);
      if (layers.length === 0) throw new Error('キーマップレイヤーが見つかりません');
      setKeymap({ kind: 'zmk', name: 'ZMK', layers });
      return 'ZMK キーマップ';
    }
    case 'qmk-keymap': setKeymap(parseQmkKeymap(data)); return 'QMK keymap.json';
    case 'vil': setKeymap(parseVil(data)); return 'Vial キーマップ (.vil)';
    default: throw new Error(`未対応の種類: ${type}`);
  }
}

/** 読み込めなかった理由を、分かる言葉にする */
function importErrorText(name, err) {
  return `「${name}」を読み込めませんでした。${err.message}`;
}

/** 選んだファイルを全部読む。レイアウトを先に、キーマップを後に取り込む (選んだ順に関係なく)。 */
export async function importFiles(files) {
  await tablesReady;
  const items = [];
  const errors = [];
  for (const file of files) {
    try {
      items.push({ file, ...classifyImport(file.name, await file.text()) });
    } catch (err) {
      errors.push(importErrorText(file.name, err));
    }
  }
  items.sort((a, b) => Number(!LAYOUT_TYPES.includes(a.type)) - Number(!LAYOUT_TYPES.includes(b.type)));
  // レイアウトを読むと作業を置き換える。キーマップだけを今のレイアウトに重ねるときは置き換えないので、確認しない
  const replaces = items.some(it => LAYOUT_TYPES.includes(it.type));
  const wasDirty = isDirty();
  if (replaces && !(await confirmReplace())) {
    setStatus('読み込みをやめました', '');
    return [];
  }
  const done = [];
  for (const item of items) {
    try {
      done.push(await importOne(item));
    } catch (err) {
      errors.push(importErrorText(item.file.name, err));
    }
  }
  if (done.length && (replaces || !wasDirty)) markClean();   // 読み込んだ直後は変更なし (変更ありの作業にキーマップだけ重ねたときは、変更ありのまま)
  // 読めなかったファイルは、読めたもののステータスに続けて (または単独で) 画面下に出す
  if (errors.length) setStatus(`${errors.join(' / ')}${done.length ? ` (読めたもの: ${done.join('、')})` : ''}`, 'error');
  return done;
}

/** キーボードなしで、1U のキー n 個だけのレイアウトで始める (最初のキーを選んだ状態。3D がすぐ出る) */
export function loadSingleKey(n = 1) {
  state.keymap = null;
  setKeys(singleKeyLayout(n), n === 1 ? '1 キー (単キー)' : `${n} キー (単キー)`);
  refreshLayerSelect();
  emit('redraw');
  selectFirstKey();
}

/** サンプルの KLE (60% キーボード) を読み込む */
export function loadSample() {
  loadKLE(SAMPLE_KLE);
}

/** キャンバスにファイルをドラッグ＆ドロップして読み込む */
function setupDrop(target) {
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  target.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    target.classList.add('dragging');
  });
  target.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  target.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) target.classList.remove('dragging');
  });
  target.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    target.classList.remove('dragging');
    const files = [...e.dataTransfer.files];
    if (files.length) await importFiles(files);
  });
}

let tablesReady = Promise.resolve();
const LABEL_BASES = ['data/'];   // 静的配信の ver2/data/

/** キーボードから読む前に、ZMK のラベル表を確実に読んでおく。読めなければ、長い名前のまま刻印に出る前に止める */
async function ensureZmkLabels() {
  await tablesReady;
  if (!zmkTableLoaded()) tablesReady = loadLabelTables(LABEL_BASES);
  await tablesReady;
  if (!zmkTableLoaded()) {
    throw new Error('ラベルの表 (zmk_key_labels.json) を読めませんでした。data/ のある場所 (ver2/ を python -m http.server などで配信したページ) から開き直してください');
  }
}

/** file input の change を、読み込み → 後始末 (value 空に) まで面倒を見る形で登録する。 */
function onFilesChosen(input) {
  input.addEventListener('change', async (e) => {
    const files = [...e.target.files];
    if (files.length === 0) return;
    await importFiles(files);
    input.value = '';
  });
}

export function initLayoutImport() {
  tablesReady = loadLabelTables(LABEL_BASES);

  // 特殊キーの表記 (文字 / 記号)。変えたら、読み込み済みのキーマップのラベルも付け直す
  setSpecialStyle(savedSpecialStyle());
  document.querySelectorAll('[name="special-key-style"]').forEach(radio => {
    radio.checked = radio.value === getSpecialStyle();
    radio.addEventListener('change', () => {
      setSpecialStyle(radio.value);
      saveSpecialStyle(radio.value);
      if (state.keymap) applyKeymap();
    });
  });

  onFilesChosen(byId('layout-file-input'));
  setupDrop(byId('keyboard-canvas-wrapper'));

  const zmkLayoutSelect = byId('zmk-layout-select');
  zmkLayoutSelect.addEventListener('change', () => {
    if (!state.zmkLayouts) return;
    const layout = state.zmkLayouts.find(l => l.name === zmkLayoutSelect.value);
    if (layout) loadZmkLayout(layout);
  });

  // レイヤーを選び直したら、その場でラベルを切り替える
  byId('keymap-layer-select').addEventListener('change', (e) => {
    state.keymapLayer = Number(e.target.value);
    applyKeymap();
  });

  // プロジェクトを開いたとき (keymap が外れる) など
  on('layout:loaded', refreshLayerSelect);

  studio = initStudioUi({ onResult: applyStudioResult, ready: ensureZmkLabels });

  // サンプル: ツールバーのボタンと、空のキャンバスのカードのボタン
  const guarded = (load) => async () => {
    if (!(await confirmReplace())) return;
    load();
    markClean();
  };
  for (const id of ['load-sample-btn', 'hint-sample-btn']) byId(id).addEventListener('click', guarded(loadSample));
  // 単キー作成: 個数を聞いて、キーボードなしで、その数の 1U のキーから作り始める
  for (const id of ['single-key-btn', 'hint-single-btn']) byId(id).addEventListener('click', startSingleKeys);
}

/** 単キー作成: 個数を聞いて読み込む。作れたら true (キャンセル・確認でやめたら false)。対話モードも使う */
export async function startSingleKeys() {
  const n = await askSingleKeyCount();
  if (n == null) return false;
  if (!(await confirmReplace())) return false;
  loadSingleKey(n);
  markClean();
  return true;
}

let studio = null;   // initStudioUi の戻り値 { support, run }

/** キーボードから読む (ZMK Studio) の、つなぎ方 (USB / Bluetooth) が使えるかと、読み込みの実行。対話モードも使う */
export function zmkStudio() {
  return studio ?? { support: { any: false, usb: false, bluetooth: false, reason: '準備中です' }, run: async () => false };
}

