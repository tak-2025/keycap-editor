/** 出力のモーダル: 対象 / 形式 / まとめ方 / 造形エリアと並べ方 / 積層ピッチ を選んで、STL・3MF を作る。
 *  組み合わせから呼ぶエンジンの操作を決めるのは export-plan.js (純粋関数)、積層ピッチの丸めは layer-pitch.js。
 *  プレートごとの出力では、エンジンの platesPlan (旧 /api/plates/plan) の結果を上から見た図で見せる。
 *  形の生成と出力はエンジン (Web Worker。core/api.js) で、作っている間はボタンに進み具合を出す。 */
import { state } from '../../core/state.js';
import { request, emit } from '../../core/events.js';
import { generateAndDownload, runEngine, callEngine, downloadBytes, errorText } from '../../core/api.js';
import { buildKeycapRequest, safeLabel } from '../../core/requests.js';
import { setStatus } from '../../ui/status.js';
import { keyCount } from '../../core/key-edit.js';
import { parseQtyInput, parseSetsInput, effectiveCounts, sum, totalLabel, sanitizeFileName, zipKeyId, expandByCounts } from './export-options.js';
import { effectiveParams } from '../../core/legend-policy.js';
import { colorUsage, colorLimitMessage, KEYBOARD_COLOR_LIMIT } from '../../core/colors.js';
import { normalizeSlicer, withSlicer } from './slicer.js';
import { initialTilt, tiltPresetLabel, parseTiltInput, recommendLabel, sideLabel } from './tilt-default.js';
import { batchErrorsOf, batchErrorMessage } from './batch-errors.js';
import { warningsNote } from '../preview3d/warnings.js';
import { EXPORT_PRESETS, planExport, bundleAvailability, formatAvailability, effectiveBundle, sendsLayerHeight, quickStlBlockMessage } from './export-plan.js';
import { scheduleEstimate, initEstimateSettings } from './estimate.js';
import { alignRequest, summarizeChanges, initialLayerHeight, parseLayerHeight, LAYER_MIN, LAYER_MAX } from './layer-pitch.js';

const byId = (id) => document.getElementById(id);
const checked = (name) => document.querySelector(`[name="${name}"]:checked`)?.value;

// 造形エリア・スライサー・傾斜角は localStorage に保存して、次回開いたときに戻す (try/catch で囲む)。
// 以前の保存 (printBed: X/Y/Z だけ) も引き継ぐ。
const AREA_KEY = 'keyboardeditor.buildArea';
const OLD_BED_KEY = 'keyboardeditor.printBed';
const SLICER_KEY = 'keyboardeditor.slicer';
const TILT_KEY = 'keyboardeditor.plateTilt';   // 利用者が選んだ傾斜角 (なければ printer_type の既定)
const NAME_KEY = 'keyboardeditor.exportFileName';   // 前回入力したファイル名
const CHOICE_KEY = 'keyboardeditor.exportChoice';   // 前回の形式とまとめ方
const LAYER_KEY = 'keyboardeditor.layerPitch';      // {height?: 利用者が入れた値, align: そろえるか}
const AREA_IDS = { x: 'pl-plate-width', y: 'pl-plate-depth', z: 'pl-plate-height', colors: 'pl-colors' };

const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* 保存しない */ } };

function loadArea() {
  try {
    const v = JSON.parse(localStorage.getItem(AREA_KEY) || localStorage.getItem(OLD_BED_KEY) || 'null');
    if (!v) return;
    for (const k of Object.keys(AREA_IDS)) {
      if (Number.isFinite(v[k]) && v[k] > 0) byId(AREA_IDS[k]).value = k === 'colors' ? Math.min(v[k], KEYBOARD_COLOR_LIMIT) : v[k];   // 前に 5 以上を保存していても 4 に直す
    }
  } catch { /* 使えない環境では復元しない */ }
}

function loadSlicer() {
  const radio = document.querySelector(`[name="pl-slicer"][value="${normalizeSlicer(lsGet(SLICER_KEY))}"]`);
  if (radio) radio.checked = true;
}

const slicer = () => checked('pl-slicer') ?? 'bambu';
const saveSlicer = () => lsSet(SLICER_KEY, slicer());
const saveArea = (area) => lsSet(AREA_KEY, JSON.stringify(area));

function loadChoice() {
  try {
    const v = JSON.parse(lsGet(CHOICE_KEY) || 'null');
    for (const [name, val] of [['ex-format', v?.format], ['ex-bundle', v?.bundle]]) {
      const r = val && document.querySelector(`[name="${name}"][value="${val}"]`);
      if (r) r.checked = true;
    }
  } catch { /* 既定 */ }
}
const saveChoice = () => lsSet(CHOICE_KEY, JSON.stringify({ format: checked('ex-format'), bundle: checked('ex-bundle') }));

const saveName = () => lsSet(NAME_KEY, byId('ex-file-name').value);
/** 個数の上書きは空 (キーごとの設定)、セット数は 1 から始める。ファイル名は前回の入力を戻す */
function loadQtyAndName() {
  byId('ex-qty').value = '';
  byId('ex-sets').value = '1';
  byId('ex-file-name').value = sanitizeFileName(lsGet(NAME_KEY) || '');
}

function savedLayer() {
  try { return JSON.parse(lsGet(LAYER_KEY) || 'null') || {}; } catch { return {}; }
}
function saveLayer() {
  const v = parseLayerHeight(byId('ex-layer-height').value);
  lsSet(LAYER_KEY, JSON.stringify({ ...(v != null ? { height: v } : {}), align: byId('ex-layer-align').checked }));
}
/** 積層ピッチ (保存した値 > printer_type の初期値) と「そろえる」の表示を反映する。 */
function loadLayer() {
  const s = savedLayer();
  byId('ex-layer-height').value = initialLayerHeight(s.height ?? null, printerType());
  byId('ex-layer-align').checked = s.align !== false;
}

const num = (id, fallback) => {
  const v = parseFloat(byId(id).value);
  return Number.isFinite(v) ? v : fallback;
};

function readArea() {
  return {
    x: num('pl-plate-width', 200) || 200,
    y: num('pl-plate-depth', 200) || 200,
    z: num('pl-plate-height', 200) || 200,
    colors: Math.min(KEYBOARD_COLOR_LIMIT, Math.max(1, Math.round(num('pl-colors', 1)) || 1)),   // キーボード全体で 4 色まで
  };
}

let tiltAngle = 0;
let lastPlateCount = null;   // 配置の計算で分かったプレートの枚数 (1 行の説明に使う)

const printerType = () => request('printSettings:read').printer_type;

/** 傾斜角の初期値 (保存した値 > printer_type の既定) とボタンの表示を反映する。 */
function loadTilt() {
  tiltAngle = initialTilt(lsGet(TILT_KEY), printerType());
  syncTiltUi();
}

function syncTiltUi() {
  const pt = printerType();
  document.querySelectorAll('.tilt-preset-btn').forEach(b => {
    const a = parseFloat(b.dataset.angle);
    b.textContent = tiltPresetLabel(a, pt);
    b.classList.toggle('active', a === tiltAngle);
  });
  const free = byId('pl-tilt-input');   // 入力中は、打っている途中の文字を上書きしない
  if (document.activeElement !== free) free.value = String(tiltAngle);
  // 傾けるときは傾けた向きで床に置くので、天面を上 / 下は選べない (エンジンも 422 のエラーにする)
  const tilted = tiltAngle > 0;
  document.querySelectorAll('[name="pl-orientation"]').forEach(r => { r.disabled = tilted; });
  if (tilted) document.querySelector('[name="pl-orientation"][value="top_up"]').checked = true;
  byId('pl-orientation-note').classList.toggle('hidden', !(tilted && currentBundle() === 'plates'));
}

function targetIndices() {
  const scope = checked('pl-scope');
  return scope === 'selected' ? [...state.selectedIndices] : state.keys.map((_, i) => i);
}

/** 短い道 (quickStl) では、モーダルの個数・セット数の入力を見ず、キーごとの個数だけを使う */
let quickMode = false;

/** 個数の上書きとセット数 (入力欄から)。error があれば不正な入力 */
function qtyOptions() {
  if (quickMode) return { override: null, sets: 1, error: '' };
  const q = parseQtyInput(byId('ex-qty').value);
  const st = parseSetsInput(byId('ex-sets').value);
  return { override: q.value, sets: st.value ?? 1, error: q.error || st.error };
}

/** indices の各キーの実際の個数 = (上書き ?? キーごとの個数) × セット数 */
function countsFor(indices) {
  const { override, sets } = qtyOptions();
  return effectiveCounts(indices.map(i => keyCount(state.keys[i])), override, sets);
}

/** 入力した名前 (整形済み。なければ '')。短い道では使わない */
const fileBase = () => (quickMode ? '' : sanitizeFileName(byId('ex-file-name').value));

const layerPitch = () => parseLayerHeight(byId('ex-layer-height').value);
const alignOn = () => byId('ex-layer-align').checked;

/** 出力する 1 キー分の要求。「そろえる」がオンなら、出力のときだけ積層ピッチの倍数にする (state は変えない)。 */
function keyRequest(i, changes) {
  const req = buildKeycapRequest(state.keys[i], state.keyParams[i], request('printSettings:read'));
  const pitch = layerPitch();
  if (!alignOn() || pitch == null) return req;
  const r = alignRequest(req, pitch);
  changes?.push(...r.changes);
  return r.req;
}

/**
 * エンジンに渡すキー。実際の個数が 2 以上のキーは count を付ける (並べるのはエンジン。形の生成は 1 回)。
 * キーごとのファイル (batch) では、同じ形を何個も入れず 1 ファイルにして、名前に「_x5」を付ける (count は送らない)。
 * 入力したファイル名は、ZIP の中の名前の先頭として file_prefix でエンジンに渡す。
 */
function keyPayload(indices, changes, { perKey = false } = {}) {
  const counts = countsFor(indices);
  return indices.map((i, k) => {
    const n = counts[k];
    const label = safeLabel(state.keys[i], i);
    return perKey
      ? { key_id: zipKeyId(i, label, n), params: keyRequest(i, changes) }
      : { key_id: `${i}_${label}`.slice(0, 64), params: keyRequest(i, changes), ...(n > 1 ? { count: n } : {}) };
  });
}


// --- プレートの配置図 ---------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs, parent) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
}

/** 1 枚分の図。造形エリアの座標 (mm) をそのまま viewBox にする。奥 (Y 大) が上。色は CSS (テーマの変数) 側。 */
function plateSvg(plan, plate, indices) {
  const { x: bx, y: by, margin } = plan.bed;
  const svg = svgEl('svg', { viewBox: `0 0 ${bx} ${by}`, role: 'img', 'aria-label': `プレート ${plate.index}` });
  svgEl('rect', { class: 'pl-plate-bed', x: 0, y: 0, width: bx, height: by }, svg);
  if (margin > 0) {
    svgEl('rect', { class: 'pl-plate-margin', x: margin, y: margin, width: bx - 2 * margin, height: by - 2 * margin }, svg);
  }
  for (const k of plate.keys) {
    const src = indices[k.index];
    const g = svgEl('g', {}, svg);
    svgEl('rect', {
      class: 'pl-plate-key' + (state.selectedIndices.has(src) ? ' selected' : ''),
      x: k.x, y: by - k.y - k.depth, width: k.width, height: k.depth, rx: 1.2,
    }, g);
    const text = String(state.keys[src]?.label ?? '').split('\n')[0].slice(0, 4);
    if (text && k.width >= 12) {
      const t = svgEl('text', { class: 'pl-plate-label', x: k.x + k.width / 2, y: by - k.y - k.depth / 2 }, g);
      t.textContent = text;
    }
    svgEl('title', {}, g).textContent = `#${src + 1} ${state.keys[src]?.label ?? ''}`.trim();
  }
  return svg;
}

function renderPlan(plan, indices) {
  const summary = byId('pl-plan-summary');
  const host = byId('pl-plates');
  byId('pl-plan-error').classList.add('hidden');
  summary.classList.remove('hint-text');
  const total = plan.plates.reduce((a, p) => a + p.keys.length, 0);
  summary.textContent = `${plan.plate_count} 枚 / 合計 ${total} キー`
    + (plan.tilt_deg > 0 ? ` (傾斜 ${plan.tilt_deg}°)` : '');
  host.replaceChildren();
  for (const plate of plan.plates) {
    const fig = document.createElement('div');
    fig.className = 'pl-plate';
    fig.appendChild(plateSvg(plan, plate, indices));
    const cap = document.createElement('span');
    cap.textContent = `プレート ${plate.index}: ${plate.keys.length} キー`;
    fig.appendChild(cap);
    host.appendChild(fig);
  }
  lastPlateCount = plan.plate_count;
  refresh(false);
}

function showPlanMessage(msg, isError) {
  byId('pl-plates').replaceChildren();
  const summary = byId('pl-plan-summary');
  const err = byId('pl-plan-error');
  if (isError) {
    summary.textContent = '';
    err.textContent = msg;
    err.classList.remove('hidden');
  } else {
    err.classList.add('hidden');
    summary.textContent = msg;
    summary.classList.add('hint-text');
  }
}

// プレートの設定をエンジンの platesPlan / platesExport に渡す形にする (plan と export で共通)
function platesBody(extra = {}) {
  const area = readArea();
  const indices = targetIndices();
  return {
    indices,
    body: {
      keys: keyPayload(indices),
      bed_x_mm: area.x, bed_y_mm: area.y, bed_z_mm: area.z,
      margin_mm: num('pl-margin', 5), gap_mm: num('pl-gap', 3),
      orientation: checked('pl-orientation'),
      colors: area.colors,
      allow_rotate: byId('pl-rotate').checked,
      tilt_deg: tiltAngle,
      ...extra,
    },
  };
}

let planSeq = 0;
let planTimer = null;
let planAbort = null;

function schedulePlan() {
  clearTimeout(planTimer);
  if (byId('print-layout-modal').classList.contains('hidden')) return;
  if (currentBundle() !== 'plates' || !currentPlan().ok) {
    planSeq++;
    planAbort?.abort();
    lastPlateCount = null;
    showPlanMessage('まとめ方でプレートごとを選ぶと、配置が表示されます。', false);
    return;
  }
  planTimer = setTimeout(runPlan, 300);
}

async function runPlan() {
  const seq = ++planSeq;
  planAbort?.abort();
  planAbort = new AbortController();
  const { indices, body } = platesBody();
  if (!indices.length) { showPlanMessage('キーがありません', true); return; }
  showPlanMessage('配置を計算中…', false);
  try {
    let plan;
    try {
      plan = await callEngine('platesPlan', body, { signal: planAbort.signal });
    } catch (err) {
      if (err.name === 'AbortError' || seq !== planSeq) return;
      if (err.status) { lastPlateCount = null; showPlanMessage(errorText(err), true); refresh(false); return; }
      throw err;
    }
    if (seq !== planSeq) return;
    renderPlan(plan, expandByCounts(indices, countsFor(indices)));
  } catch (err) {
    if (err.name === 'AbortError' || seq !== planSeq) return;
    showPlanMessage(`配置の計算に失敗しました: ${err.message}`, true);
  }
}

// --- 組み合わせ -----------------------------------------------------------------------

/** 出力する対象のキーが使っている色と、その数 */
function usage() {
  return colorUsage(targetIndices().map(i => effectiveParams(state.keys[i], state.keyParams[i])));
}

const currentFormat = () => checked('ex-format') ?? 'stl';
const currentBundle = () => effectiveBundle(currentFormat(), checked('ex-bundle') ?? 'per-key');

function currentPlan() {
  const idx = targetIndices();
  const counts = countsFor(idx);
  return planExport({
    scope: checked('pl-scope'),
    count: idx.length,
    pieces: sum(counts),
    keyCount: idx.length === 1 ? counts[0] : 1,
    maxCount: Math.max(1, ...counts),
    selectedCount: state.selectedIndices.size,
    format: currentFormat(),
    bundle: currentBundle(),
    hasColors: usage().length > 0,
    slicer: slicer(),
    plateCount: lastPlateCount,
    keyLabel: idx.length === 1 ? state.keys[idx[0]]?.label : undefined,
    keyW: idx.length === 1 ? state.keys[idx[0]]?.w : undefined,
    fileBase: fileBase(),
  });
}

/** 個数・セット数・ファイル名の表示 (合計の行、「このキーを N 個」、ファイル名の placeholder)。入力が不正なら理由を返す */
function refreshQty(idx) {
  const o = qtyOptions();
  const counts = countsFor(idx);
  const pieces = sum(counts);
  const one = idx.length === 1;
  const base = idx.map(i => keyCount(state.keys[i]));
  const note = byId('ex-qty-note');
  note.textContent = one
    ? `このキーを ${counts[0]} 個${o.override == null && base[0] > 1 ? '（キーごとの設定）' : ''}`
    : (o.override == null ? '空のままなら、2D 図の上の「出力個数」(キーごとの設定) を使います' : `対象のすべてのキーを ${o.override} 個ずつ`);
  const total = byId('ex-qty-total');
  total.textContent = totalLabel({ keys: idx.length, pieces, override: o.override, sets: o.sets,
    perKeyVaries: new Set(base).size > 1 || base[0] > 1 });
  byId('ex-qty').classList.toggle('invalid', !!parseQtyInput(byId('ex-qty').value).error);
  byId('ex-sets').classList.toggle('invalid', !!parseSetsInput(byId('ex-sets').value).error);
  return o.error;
}

function setOption(inputSel, label, ok, reason) {
  document.querySelectorAll(inputSel).forEach(r => { r.disabled = !ok; });
  label.classList.toggle('is-disabled', !ok);
  label.title = ok ? '' : reason;
}

/** 選べる / 選べないの表示、1 行の説明、積層ピッチの注、生成ボタンの有効 / 無効をそろえる。 */
function refresh(replan = true) {
  const idx = targetIndices();
  const used = usage();
  // 形式: 色ごとの STL は多色の設定があるときだけ
  const fa = formatAvailability({ hasColors: used.length > 0 });
  setOption('[name="ex-format"][value="stl-color"]', byId('ex-format-color-label'), fa['stl-color'].ok, fa['stl-color'].reason);
  if (!fa[currentFormat()].ok) document.querySelector('[name="ex-format"][value="stl"]').checked = true;
  byId('ex-format-note').textContent = fa['stl-color'].ok ? '' : `色ごとの STL: ${fa['stl-color'].reason}`;
  const format = currentFormat();
  // まとめ方: 色ごとの STL はプレートごとだけ
  const ba = bundleAvailability(format);
  for (const b of ['per-key', 'single', 'plates']) {
    setOption(`[name="ex-bundle"][value="${b}"]`, byId(`ex-bundle-${b}-label`), ba[b].ok, ba[b].reason);
  }
  const wanted = checked('ex-bundle');
  const bundle = effectiveBundle(format, wanted);
  if (bundle !== wanted) document.querySelector(`[name="ex-bundle"][value="${bundle}"]`).checked = true;
  byId('ex-bundle-note').textContent = ba['per-key'].ok ? '' : ba['per-key'].reason;
  const qtyError = refreshQty(idx);
  byId('ex-bundle-per-key-text').textContent = idx.length === 1 ? (sum(countsFor(idx)) > 1 ? '1 ファイル (並べて 1 枚)' : '1 ファイル') : 'キーごとのファイル (ZIP)';

  // 並べ方の欄はまとめ方が「1枚」「プレートごと」のときだけ
  const layout = bundle !== 'per-key' || currentPlan().usesLayout;
  const plates = bundle === 'plates';
  byId('ex-layout-section').classList.toggle('hidden', !layout);
  // 配置図の列はプレートごとのときだけ。それ以外は設定欄を 2 列で広く使う
  byId('pl-preview-pane').classList.toggle('hidden', !plates);
  byId('pl-form').classList.toggle('has-layout', layout);
  byId('print-layout-modal').querySelector('.modal-content').classList.toggle('with-plan', plates);
  byId('pl-slicer-group').classList.toggle('hidden', format !== '3mf');
  document.querySelectorAll('#print-layout-modal [data-mode="plates"]').forEach(e => e.classList.toggle('hidden', !plates));
  document.querySelectorAll('#print-layout-modal [data-mode="single"]').forEach(e => {
    e.classList.toggle('hidden', plates || (e.id === 'pl-z-scale-row' && tiltAngle === 0));
  });
  syncTiltUi();
  const area = readArea();
  document.querySelectorAll('.bed-chip').forEach(c =>
    c.classList.toggle('active', parseFloat(c.dataset.x) === area.x && parseFloat(c.dataset.y) === area.y));

  // 色の数の警告: 色を使う出力 (プレートごと / 1 枚の 3MF) で、使っている色が色の数を超えるとき
  const p = currentPlan();
  const colored = p.kind === 'plates' || (p.kind === 'print-layout' && format === '3mf');
  const warn = p.ok && colored ? colorLimitMessage(used, area.colors) : null;
  const box = byId('pl-color-warning');
  box.textContent = warn ?? '';
  box.classList.toggle('hidden', !warn);

  // 積層ピッチ: 入力の検査と、そろえる値の注
  const pitch = layerPitch();
  const pitchUsed = alignOn() || (p.ok && sendsLayerHeight(format, slicer()));
  const pitchBad = pitchUsed && pitch == null;
  byId('ex-layer-height').classList.toggle('invalid', pitchBad);
  const note = byId('ex-layer-note');
  let noteText = '';
  if (!pitchBad && alignOn() && idx.length) {
    const changes = [];
    keyPayload(idx, changes);
    const s = summarizeChanges(changes);
    noteText = s ? `積層ピッチ ${+pitch.toFixed(4)}mm にそろえて出力します: ${s}`
      : `積層ピッチ ${+pitch.toFixed(4)}mm: そろえる値はありません (すでに倍数です)`;
  }
  note.textContent = noteText;
  note.classList.toggle('hidden', !noteText);

  // 生成ボタン
  const reason = qtyError ? qtyError : !p.ok ? p.reason
    : pitchBad ? `積層ピッチは ${LAYER_MIN}〜${LAYER_MAX}mm の数で入れてください`
    : warn ? warn : '';
  const rbox = byId('ex-reason');
  rbox.textContent = reason;
  rbox.classList.toggle('hidden', !reason);
  const gen = byId('pl-generate-btn');
  gen.disabled = !!reason;
  gen.title = reason;
  byId('ex-summary').textContent = p.ok && !qtyError ? `${p.summary}` : '';
  byId('ex-qty-total').classList.toggle('is-error', !!reason && (!p.ok && /合計|個まで/.test(p.reason) || !!qtyError));
  byId('ex-file-name').placeholder = p.ok ? p.fileName.replace(/\.[^.]+$/, '') : 'print_layout';
  if (replan) schedulePlan();
  runEstimate();
}

/** 印刷の目安 (estimate.js)。条件が変わったら少し待って計算し直す */
function runEstimate() {
  document.querySelector('.ex-estimate-settings')?.classList.toggle('hidden', printerType() === 'sla');   // 前提は FDM の話
  scheduleEstimate(() => {
    const idx = targetIndices();
    if (!idx.length || !currentPlan().ok) return null;
    const area = readArea();
    return { keys: keyPayload(idx), bundle: currentBundle(), printerType: printerType(), layerHeight: layerPitch() ?? 0.2,
      tilt: tiltAngle, area: { x: area.x, y: area.y, z: area.z }, margin: num('pl-margin', 5), gap: num('pl-gap', 3), rotate: byId('pl-rotate').checked };
  });
}

/** 目的別の選択 (export-plan.js の EXPORT_PRESETS) を、対象・形式・まとめ方・傾斜角の入力に反映する */
function applyPreset(name) {
  const p = EXPORT_PRESETS[name];
  if (!p) return;
  const set = (group, value) => {
    const r = document.querySelector(`[name="${group}"][value="${value}"]`);
    if (r && !r.disabled) r.checked = true;
  };
  set('pl-scope', p.scope);
  set('ex-format', p.format);
  set('ex-bundle', p.bundle);
  if (p.tilt !== undefined) {
    tiltAngle = p.tilt;
    lsSet(TILT_KEY, String(tiltAngle));
  }
  saveChoice();
  refresh();
}

/** 目的別ボタンの押せる / 押せないを、選んでいるキーの有無に合わせる */
function refreshPresets() {
  const none = state.selectedIndices.size === 0;
  document.querySelectorAll('#ex-presets [data-preset]').forEach(b => {
    const needSel = EXPORT_PRESETS[b.dataset.preset]?.scope === 'selected';
    b.disabled = needSel && none;
    b.title = b.disabled ? 'キーを選択してください' : b.dataset.title;
  });
}

// --- おすすめ傾斜角 (ベッドに接する面積が大きい角度。エンジンの recommendTilt に、作った形の頂点を渡す) ---

let recommendSeq = 0;
let recommendedAngle = null;

function setTilt(angle) {
  tiltAngle = angle;
  lsSet(TILT_KEY, String(tiltAngle));
  refresh();
}

function clearRecommend() {
  recommendSeq++;
  recommendedAngle = null;
  byId('pl-tilt-recommend').textContent = '';
  byId('pl-tilt-recommend').title = '';
  byId('pl-tilt-apply-btn').classList.add('hidden');
  byId('pl-tilt-side-btns').replaceChildren();
  byId('pl-tilt-recommend-btn').disabled = false;
}

/** 対象の先頭のキーの形で調べる (複数のキーを選んでいても、先頭の 1 個だけ) */
async function runRecommend() {
  const indices = targetIndices();
  const out = byId('pl-tilt-recommend');
  if (!indices.length) { out.textContent = 'キーがありません'; return; }
  const seq = ++recommendSeq;
  const btn = byId('pl-tilt-recommend-btn');
  btn.disabled = true;
  out.textContent = '調べています…';
  byId('pl-tilt-apply-btn').classList.add('hidden');
  byId('pl-tilt-side-btns').replaceChildren();
  try {
    let j;
    try {
      j = await runEngine('recommendTilt', { params: keyRequest(indices[0]) });
    } catch (err) {
      if (seq === recommendSeq) out.textContent = `調べられませんでした: ${errorText(err)}`;
      return;
    }
    if (seq !== recommendSeq) return;
    recommendedAngle = j.best.angle;
    const sides = j.side_candidates ?? [];
    const others = j.candidates.slice(1).filter(c => sides.every(s => Math.abs(s.angle - c.angle) >= 1)).slice(0, 2).map(c => `${c.angle}°（${c.area_mm2} mm²）`).join('、');
    out.textContent = recommendLabel(j) + (others ? ` / 次点: ${others}` : '')
      + (indices.length > 1 ? ` — 先頭のキー (#${indices[0] + 1}) の形で計算` : '');
    out.title = out.textContent;
    byId('pl-tilt-apply-btn').classList.remove('hidden');
    // 側面を下にする角度: テーパーの壁がベッドにぴったり付く (ボタンで傾斜角にできる)
    byId('pl-tilt-side-btns').replaceChildren(...sides.map(c => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-xs';
      b.textContent = `${sideLabel(c)} にする`;
      b.title = 'この壁を下 (ベッド側) にして印刷する角度。テーパーの壁がベッドにぴったり付きます';
      b.addEventListener('click', () => setTilt(c.angle));
      return b;
    }));
  } catch (e) {
    if (seq === recommendSeq) out.textContent = `調べられませんでした: ${e.message}`;
  } finally {
    if (seq === recommendSeq) btn.disabled = false;
  }
}

// --- モーダル -------------------------------------------------------------------------

function openModal(modal) {
  const selCount = state.selectedIndices.size;
  byId('pl-all-count').textContent = `${state.keys.length}`;
  byId('pl-sel-count').textContent = `${selCount}`;
  // 選んだキーがなければ「選んだキー」を選べなくして「全キー」にする。あれば「選んだキー」から始める
  setOption('[name="pl-scope"][value="selected"]', byId('pl-scope-selected-label'), selCount > 0, 'キーを選択してください');
  document.querySelector(`[name="pl-scope"][value="${selCount > 0 ? 'selected' : 'all'}"]`).checked = true;
  loadChoice();
  loadQtyAndName();
  loadTilt();
  clearRecommend();
  loadLayer();
  lastPlateCount = null;
  refreshPresets();
  modal.classList.remove('hidden');
  refresh();
}

/** エンジンの操作を呼ぶ。エラーは画面に出す文 (detail の message) にする */
async function engineRun(op, body, onProgress) {
  try {
    return await runEngine(op, body, { onProgress });
  } catch (err) {
    throw new Error(errorText(err));
  }
}

/** 計画 (export-plan.js) に従って、エンジンで作ってダウンロードする。onProgress({done, total}) は形を作る進み具合。 */
async function runExport(p, { format, indices, onProgress }) {
  const changes = [];
  const lh = sendsLayerHeight(format === 'stl-color' ? 'stl' : format, slicer()) ? layerPitch() : null;
  const withLh = (o) => (lh != null ? { ...o, layer_height_mm: lh } : o);
  const area = readArea();
  const is3mf = format === '3mf';
  let bytes, extra = '', notes = '';
  if (p.kind === 'single-key') {
    const req = keyRequest(indices[0], changes);
    const query = withLh(p.query);
    try {
      notes = warningsNote(await generateAndDownload(req, p.fileName, query));
    } catch (err) {
      throw new Error(errorText(err));
    }
  } else if (p.kind === 'batch') {
    const body = withLh({ keys: keyPayload(indices, changes, { perKey: true }), ...(fileBase() ? { file_prefix: fileBase() } : {}), ...(is3mf ? { format: '3mf', slicer: slicer() } : {}) });
    const r = await engineRun(p.op, body, onProgress);
    bytes = r.bytes;
    const failed = batchErrorsOf(r);   // 理由の全文 (なければ旧 X-Batch-Errors と同じ形のヘッダー。理由は 60 文字まで)
    if (failed.length || r.errors_header) {
      extra = batchErrorMessage(failed) || '一部のキーは作れませんでした';
    }
    if (r.warnings?.length) notes = warningsNote(r.warnings);
  } else if (p.kind === 'print-layout') {
    const keysPerRowRaw = byId('pl-keys-per-row').value;
    const keysPerRow = keysPerRowRaw !== '' ? parseInt(keysPerRowRaw, 10) : null;
    const zScale = parseFloat(byId('pl-z-scale').value) || 1.0;
    const body = withLh({
      keys: keyPayload(indices, changes),
      plate_width_mm: area.x, plate_depth_mm: area.y, plate_height_mm: area.z,
      keys_per_row: (Number.isFinite(keysPerRow) && keysPerRow > 0) ? keysPerRow : null,
      gap_mm: num('pl-gap', 2),
      tilt_deg: quickMode ? 0 : tiltAngle,   // 短い道 (個数が 2 以上の 1 キー) は水平に並べる
      z_scale: !quickMode && tiltAngle > 0 ? zScale : 1.0,
      ...(is3mf ? { format: '3mf', slicer: slicer(), colors: area.colors } : {}),
    });
    bytes = (await engineRun(p.op, body, onProgress)).bytes;
  } else {
    const fmt = is3mf ? '3mf' : 'stl';
    const r = platesBody({ format: fmt });
    keyPayload(indices, changes);   // 丸めた値の一覧 (platesBody の中でも同じ丸めを使う)
    bytes = (await engineRun(p.op, withLh(withSlicer(r.body, fmt, slicer())), onProgress)).bytes;
  }
  if (bytes) downloadBytes(bytes, p.fileName, p.fileName.endsWith('.zip') ? 'application/zip' : p.fileName.endsWith('.3mf') ? 'model/3mf' : 'application/octet-stream');
  return { changes, extra, notes };
}

function layerStatus(changes) {
  const s = summarizeChanges(changes);
  return s ? ` (積層 ${+layerPitch().toFixed(4)}mm にそろえた: ${s})` : '';
}

async function generate(modal) {
  const area = readArea();
  saveArea(area);
  saveChoice();
  saveLayer();
  if (currentFormat() === '3mf') saveSlicer();
  const p = currentPlan();
  if (!p.ok) return;
  const btn = byId('pl-generate-btn');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '生成中…';
  const indices = targetIndices();
  try {
    const onProgress = (x) => { if (x.phase === 'shapes' && x.total > 1) btn.textContent = `生成中… ${x.done} / ${x.total}`; else if (x.phase === 'assemble') btn.textContent = '仕上げ中…'; };
    const { changes, extra, notes } = await runExport(p, { format: currentFormat(), indices, onProgress });
    modal.classList.add('hidden');
    const tail = layerStatus(changes) + (notes ? ` ${notes}` : '');
    setStatus(extra ? `${p.fileName} をダウンロードしました。${extra}`
      : `${p.fileName} をダウンロードしました (${p.kind === 'single-key' || p.kind === 'batch' ? indices.length : sum(countsFor(indices))} キー)${tail}`, extra ? 'error' : 'ok');
    emit('export:done');
  } catch (err) {
    setStatus(`出力エラー: ${err.message}`, 'error');
  } finally {
    btn.textContent = label;
    refresh(false);
  }
}

/** 短い道: 選んでいるキー 1 つを、保存してある積層ピッチの設定の STL ですぐ保存する (モーダルを開かない)。 */
export async function quickStl(btn) {
  if (state.selectedIndices.size === 0) {
    setStatus('キーを選択してください', 'error');
    return;
  }
  const i = [...state.selectedIndices][0];
  const key = state.keys[i];
  const blocked = quickStlBlockMessage([{ label: key.label, params: effectiveParams(key, state.keyParams[i]) }]);
  if (blocked) {
    setStatus(blocked, 'error');
    return;
  }
  const s = savedLayer();
  // モーダルを開いていなくても、保存した積層ピッチの設定 (なければ初期値) を使う
  byId('ex-layer-height').value = initialLayerHeight(s.height ?? null, printerType());
  byId('ex-layer-align').checked = s.align !== false;
  const p = planExport({ scope: 'selected', count: 1, selectedCount: 1, format: 'stl', bundle: 'per-key',
    hasColors: false, slicer: slicer(), keyLabel: key.label, keyW: key.w, keyCount: keyCount(key),
    pieces: keyCount(key), maxCount: keyCount(key) });
  setStatus('生成中…', 'loading');
  btn.disabled = true;
  quickMode = true;   // モーダルの個数・セット数・ファイル名は使わない
  try {
    const { changes, notes } = await runExport(p, { format: 'stl', indices: [i] });
    setStatus(`${p.fileName} をダウンロードしました${layerStatus(changes)}${notes ? ` ${notes}` : ''}`, 'ok');
    emit('export:done');
  } catch (err) {
    setStatus(`エラー: ${err.message}`, 'error');
  } finally {
    quickMode = false;
    btn.disabled = state.selectedIndices.size === 0;
  }
}

export function initExportDialog() {
  const modal = byId('print-layout-modal');
  loadArea();
  loadSlicer();
  state.colors = readArea().colors;
  emit('colors:changed');

  byId('export-btn').addEventListener('click', () => {
    if (!state.keys.length) {
      setStatus('キーが読み込まれていません', 'error');
      return;
    }
    openModal(modal);
  });
  document.querySelectorAll('#ex-presets [data-preset]').forEach(b => {
    b.dataset.title = b.title;
    b.addEventListener('click', () => applyPreset(b.dataset.preset));
  });
  byId('pl-cancel-btn').addEventListener('click', () => modal.classList.add('hidden'));
  // 最初の .modal-backdrop はこのモーダルのもの (従来どおり)
  document.querySelector('.modal-backdrop')?.addEventListener('click', () => modal.classList.add('hidden'));

  document.querySelectorAll('.tilt-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => setTilt(parseFloat(btn.dataset.angle)));
  });
  byId('pl-tilt-input').addEventListener('input', (e) => {
    const v = parseTiltInput(e.target.value);
    e.target.classList.toggle('invalid', v === null);
    if (v !== null) setTilt(v);
  });
  byId('pl-tilt-input').addEventListener('blur', (e) => { e.target.classList.remove('invalid'); syncTiltUi(); });   // 空や範囲外のまま離れたら今の値に戻す
  byId('pl-tilt-recommend-btn').addEventListener('click', runRecommend);
  byId('pl-tilt-apply-btn').addEventListener('click', () => { if (recommendedAngle !== null) setTilt(recommendedAngle); });
  document.querySelectorAll('[name="pl-scope"]').forEach(r => r.addEventListener('change', clearRecommend));
  document.querySelectorAll('.bed-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      byId('pl-plate-width').value = chip.dataset.x;
      byId('pl-plate-depth').value = chip.dataset.y;
      saveArea(readArea());
      refresh();
    });
  });
  for (const id of ['pl-plate-width', 'pl-plate-depth', 'pl-plate-height', 'pl-colors']) {
    byId(id).addEventListener('input', () => {
      const area = readArea();
      saveArea(area);
      if (state.colors !== area.colors) { state.colors = area.colors; emit('colors:changed'); }
      refresh();
    });
  }
  byId('pl-colors').addEventListener('change', () => { byId('pl-colors').value = String(readArea().colors); });   // 4 を超える入力は 4 に戻す
  document.querySelectorAll('[name="pl-slicer"]').forEach(r => r.addEventListener('change', () => { saveSlicer(); refresh(false); }));
  for (const id of ['pl-gap', 'pl-margin', 'pl-rotate']) byId(id).addEventListener('input', schedulePlan);
  document.querySelectorAll('[name="ex-format"], [name="ex-bundle"]').forEach(r => r.addEventListener('change', () => {
    refresh();
    saveChoice();
  }));
  document.querySelectorAll('[name="pl-orientation"], [name="pl-scope"]').forEach(r => r.addEventListener('change', () => refresh()));
  for (const id of ['ex-qty', 'ex-sets']) byId(id).addEventListener('input', () => refresh());
  byId('ex-file-name').addEventListener('input', () => { saveName(); refresh(); });
  byId('ex-layer-height').addEventListener('input', () => { saveLayer(); refresh(); });
  byId('ex-layer-align').addEventListener('change', () => { saveLayer(); refresh(); });

  initEstimateSettings(runEstimate);
  for (const id of ['pl-gap', 'pl-margin', 'pl-rotate']) byId(id).addEventListener('input', runEstimate);
  byId('pl-generate-btn').addEventListener('click', () => generate(modal));
}
