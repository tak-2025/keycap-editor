/**
 * 対話モードの画面 (全画面に近いモーダル)。選択と数値の入力だけで、順に聞きながら設定を進める。
 * 流れ: 1 読み込み → 2 ピッチと形 → 3 刻印 (→ 刻印の文字) → 4 フォント → 5 要約と完了。各ステップに「戻る」「スキップ (今の設定のまま)」「やめる」。
 * 選んだ内容は draft に貯め、「完了」で全キーにまとめて当てる (やめたら当てない。読み込んだキーボードは残る)。
 * 進み方・当てる内容の計算は wizard-logic.js (純粋)。読み込みは、今の読み込み (importFiles / zmkStudio / startSingleKeys / uploadProject) をそのまま使う。
 */
import { state } from '../../core/state.js';
import { emit, on, request } from '../../core/events.js';
import { setStatus } from '../../ui/status.js';
import { onThemeChange } from '../../ui/css-colors.js';
import { KEYBOARD_COLOR_LIMIT } from '../../core/colors.js';
import { importFiles, startSingleKeys, zmkStudio } from '../layout-import/index.js';
import { confirmReplace, markClean } from '../unsaved/guard.js';
import { uploadProject } from '../project/index.js';
import { showLegendFont, setFontChoiceInterceptor } from '../params-panel/legend-font.js';
import { ensureColorCount } from '../params-panel/multicolor.js';
import { shapeSummary } from './shape-file.js';
import { loadShapeSamples } from './shape-samples.js';
import { shapeThumb, redrawThumb } from './shape-thumb.js';
import {
  STEP_TITLES, LEGEND_CHOICES, LEGEND_LABELS, LEGEND_TEXT_MAX, newDraft, nextStep, prevStep, progressOf, legendOff,
  parsePitchInput, colorCandidates, planApply, colorNoticeFor, summaryLines,
} from './wizard-logic.js';

const byId = (id) => document.getElementById(id);
const h = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

let root = null, bodyEl = null, titleEl = null, progressEl = null, msgEl = null;
let draft = null;
let cur = 'start';
let opener = null;
let busy = false;       // 読み込み中 (カードを押せなくする)
let token = 0;          // ステップを描き直すたびに増やす (遅れて届いた見本の画像を、前の画面に出さない)
let samples = null;     // loadShapeSamples の結果 (開くたびに読み直す)
const thumbUrls = new Map();   // サンプルの id -> 画像 (data URL)
const thumbImgs = new Map();   // サンプルの id -> 今出している <img>

const isOpen = () => root && !root.classList.contains('hidden');
const ctx = () => ({ legendPolicy: state.legendPolicy, keyCount: state.keys.length, pitch_mm: state.pitch_mm });

function showMsg(text, kind = '') {
  msgEl.textContent = text ?? '';
  msgEl.hidden = !text;
  msgEl.className = `wizard-msg${kind ? ` ${kind}` : ''}`;
}

/** 「読み込めませんでした」の理由: 今の読み込みがステータスに出した文を借りる (エラーのときだけ) */
function lastStatusError(fallback) {
  const el = byId('generate-status');
  return el?.classList.contains('error') && el.textContent ? el.textContent : fallback;
}

// ------------------------------------------------------------ 開く・閉じる

export function openWizard() {
  if (isOpen()) return;
  opener = document.activeElement;
  draft = newDraft();
  samples = null;
  busy = false;
  root.classList.remove('hidden');
  go('start');
}

function closeWizard() {
  if (!isOpen()) return;
  token++;
  unmountFontPicker();
  root.classList.add('hidden');
  showMsg('');
  if (opener?.isConnected) opener.focus();
  opener = null;
}

// ------------------------------------------------------------ 移動

function go(step) {
  cur = step;
  render();
}

function resetStep(step) {
  if (step === 'cap') { draft.pitch = null; draft.shape = null; }
  else if (step === 'legend') { draft.legend = null; draft.bodyColor = null; draft.legendColor = null; }
  else if (step === 'legend-text') draft.legendText = '';
  else if (step === 'font') draft.font = null;
}

function onNext() {
  if (busy) return;
  if (cur === 'summary') { finish(); return; }
  const n = nextStep(cur, draft, ctx());
  if (n) go(n);
}

function onBack() {
  if (busy) return;
  const p = prevStep(cur, draft, ctx());
  if (p) go(p);
}

function onSkip() {
  if (busy || cur === 'summary') return;
  if (cur === 'start') {
    if (state.keys.length === 0) return;
    draft.source ??= 'existing';
  } else resetStep(cur);
  const n = nextStep(cur, draft, ctx());
  if (n) go(n);
}

/** 「完了」: 選んだ内容を全キーに当てて、普段の画面に戻る */
function finish() {
  const plan = planApply({ draft, keys: state.keys, keyParams: state.keyParams, legendPolicy: state.legendPolicy, pitch_mm: state.pitch_mm });
  const pitchChanged = plan.pitch_mm !== state.pitch_mm;
  state.keyParams = plan.keyParams;
  state.legendPolicy = plan.legendPolicy;
  state.pitch_mm = plan.pitch_mm;
  closeWizard();
  if (plan.colorsNeeded) ensureColorCount(plan.colorsNeeded);
  if (pitchChanged) emit('pitch:changed');
  emit('legend-policy:loaded');
  emit('selection:changed');   // 右のパネルを、選んでいるキーの新しい設定に合わせる
  emit('redraw');
  emit('preview:schedule');
  setStatus(`対話モードの設定を ${state.keys.length} キーに当てました`, 'ok');
}

// ------------------------------------------------------------ 描画

function render() {
  token++;
  unmountFontPicker();
  thumbImgs.clear();
  showMsg('');
  const c = ctx();
  const { index, total } = progressOf(cur, draft, c);
  progressEl.textContent = `${index} / ${total}`;
  titleEl.textContent = STEP_TITLES[cur];
  bodyEl.replaceChildren();
  bodyEl.scrollTop = 0;
  ({ start: renderStart, cap: renderCap, legend: renderLegend, 'legend-text': renderLegendText, font: renderFont, summary: renderSummary })[cur]();
  refreshButtons();
  const first = bodyEl.querySelector('input:not([disabled]):checked, button:not([disabled]), input:not([disabled])');
  (first ?? titleEl).focus({ preventScroll: true });
}

function refreshButtons() {
  const b = (n) => root.querySelector(`[data-wz="${n}"]`);
  b('back').disabled = busy || !prevStep(cur, draft, ctx());
  b('skip').hidden = cur === 'summary';
  b('skip').disabled = busy || (cur === 'start' && state.keys.length === 0);
  b('skip').title = cur === 'start' ? '今読み込んでいるキーボードのまま、次へ進みます' : 'このステップは、今の設定のまま進みます';
  b('next').textContent = cur === 'summary' ? '完了' : '次へ';
  b('next').disabled = busy || (cur === 'start' && !draft.source);
  b('cancel').disabled = false;
}

function setBusy(v, text = '') {
  busy = v;
  bodyEl.querySelectorAll('button.wizard-card, .wizard-card button').forEach(e => { if (!e.dataset.off) e.disabled = v; });
  if (v) showMsg(text, 'loading');
  refreshButtons();
}

// ---- 1. どうやって始めますか？

function card(title, desc, onClick) {
  const b = h('button', 'wizard-card');
  b.type = 'button';
  b.append(h('span', 'wizard-card-title', title), h('span', 'wizard-card-desc', desc));
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

/** 読み込みに成功したら、次へ進む。失敗・キャンセルなら、このステップに留まる */
async function runLoad(source, fn, busyText) {
  setBusy(true, busyText);
  let ok = false;
  try { ok = await fn(); } catch (e) { console.warn('wizard load:', e); }
  setBusy(false);
  if (!isOpen()) return;
  if (ok && state.keys.length > 0) {
    draft.source = source;
    go(nextStep('start', draft, ctx()));
  } else {
    showMsg(lastStatusError('読み込みませんでした。もう一度選んでください'), 'error');
  }
}

function renderStart() {
  bodyEl.append(h('p', 'hint-text', 'まず、キーボードの配置を用意します。選ぶと、次へ進みます。'));
  const grid = h('div', 'wizard-cards');

  // ファイルを読み込む (今の読み込みと同じ。複数可)
  const fileInput = h('input');
  fileInput.type = 'file';
  fileInput.multiple = true;
  fileInput.hidden = true;
  fileInput.accept = '.json,.dtsi,.dts,.keymap,.overlay,.vil';
  fileInput.addEventListener('change', async () => {
    const files = [...fileInput.files];
    fileInput.value = '';
    if (files.length === 0) return;
    setBusy(true, '読み込んでいます…');
    let done = [];
    try { done = await importFiles(files); } catch (e) { console.warn('wizard import:', e); }
    setBusy(false);
    if (!isOpen()) return;
    if (done.includes('プロジェクト')) { closeWizard(); return; }   // プロジェクトを開けたら、対話モードは終わり
    if (done.length > 0 && state.keys.length > 0) { draft.source = 'file'; go(nextStep('start', draft, ctx())); }
    else showMsg(lastStatusError('レイアウトを読み込めませんでした。KLE の JSON、vial.json、ZMK の *.dtsi などを選んでください'), 'error');
  });
  grid.append(card('ファイルを読み込む', 'KLE の JSON・vial.json・QMK の keymap.json・ZMK の *.dtsi / *.keymap（複数可）', () => fileInput.click()), fileInput);

  // キーボードから読む (ZMK)
  const studio = zmkStudio();
  const zmk = h('div', 'wizard-card wizard-card-group');
  zmk.append(h('span', 'wizard-card-title', 'キーボードから読む（ZMK）'),
    h('span', 'wizard-card-desc', 'ZMK のキーボードから、キーの配置とキーマップを直接読みます（Chrome / Edge）'));
  const row = h('div', 'wizard-card-row');
  const mk = (label, kind, supported, why) => {
    const b = h('button', 'btn btn-xs', label);
    b.type = 'button';
    b.disabled = !supported;
    if (!supported) { b.title = why; b.dataset.off = '1'; }
    b.addEventListener('click', () => runLoad('zmk', () => studio.run(kind), 'キーボードに接続しています…（ブラウザの画面で機器を選んでください）'));
    return b;
  };
  row.append(mk('USB でつなぐ', 'usb', studio.support.usb, 'このブラウザは USB (Web Serial) に対応していません'),
    mk('Bluetooth でつなぐ（実験的）', 'ble', studio.support.bluetooth, 'このブラウザは Bluetooth (Web Bluetooth) に対応していません'));
  zmk.append(row);
  if (!studio.support.any) zmk.append(h('span', 'wizard-card-why', studio.support.reason));
  grid.append(zmk);

  grid.append(card('単キー作成', '1U のキーを、指定した個数だけ並べて作り始めます', () => runLoad('single', () => startSingleKeys(), '')));

  // 過去のプロジェクトを開く (開けたら、対話モードは終わる)
  const projInput = h('input');
  projInput.type = 'file';
  projInput.accept = '.json';
  projInput.hidden = true;
  projInput.addEventListener('change', async () => {
    const file = projInput.files[0];
    projInput.value = '';
    if (!file) return;
    if (!(await confirmReplace())) { showMsg('開くのをやめました', ''); return; }
    setBusy(true, '開いています…');
    let ok = false;
    try { ok = await uploadProject(file); } catch (e) { console.warn('wizard open:', e); }
    setBusy(false);
    if (!isOpen()) return;
    if (ok) closeWizard();
    else showMsg(lastStatusError('プロジェクトを開けませんでした。アプリで保存した JSON を選んでください'), 'error');
  });
  grid.append(card('過去のプロジェクトを開く', '保存したプロジェクトを開きます。開けたら、設定の質問は飛ばして普段の画面に戻ります', () => projInput.click()), projInput);

  bodyEl.append(grid);
  if (state.keys.length > 0) {
    const sub = draft.source
      ? `読み込み済み: ${state.keys.length} キー。ほかの方法で読み直すこともできます。`
      : `いま ${state.keys.length} キーを読み込んでいます。「スキップ」で、このキーボードのまま進めます。`;
    bodyEl.append(h('p', 'hint-text wizard-now', sub));
  }
}

// ---- 2. ピッチと形状

function renderCap() {
  const myToken = token;
  // ピッチ
  const pitchSec = h('section', 'wizard-section');
  pitchSec.append(h('h3', null, 'ピッチ（キーの間隔 = 1U の寸法）'));
  const chips = h('div', 'wizard-chips');
  const custom = h('input', 'num-input');
  custom.type = 'number';
  custom.min = '15'; custom.max = '20'; custom.step = '0.05';
  custom.setAttribute('aria-label', 'ピッチを数値で指定 (mm)');
  const err = h('span', 'pitch-error hidden');
  err.setAttribute('role', 'alert');
  const nowPitch = () => draft.pitch ?? state.pitch_mm;
  const syncChips = () => chips.querySelectorAll('.pitch-chip').forEach(c => {
    const on_ = Math.abs(Number(c.dataset.pitch) - nowPitch()) < 1e-9;
    c.classList.toggle('active', on_);
    c.setAttribute('aria-pressed', String(on_));
  });
  for (const [v, label] of [[19.05, '19.05（MX）'], [18, '18'], [17, '17']]) {
    const c = h('button', 'btn pitch-chip', label);
    c.type = 'button';
    c.dataset.pitch = String(v);
    c.addEventListener('click', () => { draft.pitch = v; custom.value = ''; err.classList.add('hidden'); syncChips(); });
    chips.append(c);
  }
  const customLabel = h('label', 'pitch-custom');
  customLabel.append('数値で指定 ', custom, ' mm');
  custom.addEventListener('input', () => {
    if (custom.value.trim() === '') { err.classList.add('hidden'); return; }
    const r = parsePitchInput(custom.value);
    err.textContent = r.ok ? '' : r.error;
    err.classList.toggle('hidden', r.ok);
    custom.setAttribute('aria-invalid', String(!r.ok));
    if (r.ok) { draft.pitch = r.value; syncChips(); }
  });
  chips.append(customLabel);
  pitchSec.append(chips, err, h('p', 'hint-text', `いまのピッチ: ${state.pitch_mm} mm。選ばなければ、今のまま（形のサンプルを選んだときは、そのサンプルのピッチ）です。`));
  if (draft.pitch != null && ![19.05, 18, 17].includes(draft.pitch)) custom.value = String(draft.pitch);
  syncChips();
  bodyEl.append(pitchSec);

  // 形状
  const shapeSec = h('section', 'wizard-section');
  shapeSec.append(h('h3', null, '形状（サンプルから選ぶ）'));
  const list = h('div', 'wizard-shapes');
  list.setAttribute('role', 'radiogroup');
  list.setAttribute('aria-label', '形状のサンプル');
  shapeSec.append(list);
  const link = h('p', 'hint-text wizard-manage');
  const a = h('a', null, 'サンプルを管理');
  a.href = 'presets/manage.html';
  a.target = '_blank';
  a.rel = 'noopener';
  link.append(a, '（別のタブで開きます。サンプルの追加・並べ替え・削除）');
  // 公開版 (index.html に <meta name="keycap-public"> がある) には管理用ページが無いので、リンクを出さない。
  if (!document.querySelector('meta[name="keycap-public"]')) shapeSec.append(link);
  bodyEl.append(shapeSec);

  const addRow = ({ id, title, desc, lines, disabled, thumb }) => {
    const label = h('label', `wizard-shape${disabled ? ' is-disabled' : ''}`);
    const radio = h('input');
    radio.type = 'radio';
    radio.name = 'wz-shape';
    radio.value = id;
    radio.disabled = !!disabled;
    radio.checked = (draft.shape?.id ?? '') === id;
    const img = h('div', 'wizard-thumb');
    if (thumb) {
      const im = h('img');
      im.alt = '';
      im.width = 96; im.height = 96;
      if (thumbUrls.get(id)) im.src = thumbUrls.get(id); else { im.classList.add('pending'); thumbImgs.set(id, im); }
      img.append(im);
    } else img.textContent = thumb === false ? '' : '—';
    const text = h('div', 'wizard-shape-text');
    text.append(h('span', 'wizard-shape-name', title));
    if (desc) text.append(h('span', 'wizard-shape-desc', desc));
    if (lines) text.append(h('span', 'wizard-shape-lines', lines));
    label.append(radio, img, text);
    list.append(label);
    return radio;
  };

  const keep = addRow({ id: '', title: '形は変えない（今のまま）', desc: 'ピッチだけ変える、または今の形のまま進みます', thumb: false });
  keep.addEventListener('change', () => { draft.shape = null; });

  const fill = (res) => {
    if (myToken !== token) return;   // 別のステップに移った
    samples = res;
    list.querySelector('.wizard-loading')?.remove();
    if (!res.ok) {
      list.append(h('p', 'wizard-shape-error', res.error));
      return;
    }
    if (res.rows.length === 0) list.append(h('p', 'hint-text', 'サンプルがありません。「サンプルを管理」から足せます。'));
    const queue = [];
    for (const r of res.rows) {
      const bad = r.status !== 'ok';
      const radio = addRow({
        id: r.id, title: r.name, desc: r.description,
        lines: bad ? `読み込めません（${r.error}）` : shapeSummary(r.shape).filter(([k]) => ['大きさ', 'ピッチ', '外形', '高さ', '天面の厚み'].includes(k)).map(([k, v]) => `${k} ${v}`).join(' / '),
        disabled: bad, thumb: !bad,
      });
      if (!bad) {
        radio.addEventListener('change', () => { draft.shape = { id: r.id, name: r.name, params: r.shape.params, size: r.shape.size, pitch_mm: r.shape.pitch_mm }; });
        queue.push(r);
      }
    }
    for (const n of res.notes ?? []) list.append(h('p', 'wizard-shape-error', `一覧の ${n}`));
    // 見本の 3D は、1 つずつ順に作る (行ごとの WebGL は持たない)
    (async () => {
      for (const r of queue) {
        if (myToken !== token) return;
        if (!thumbUrls.has(r.id)) {
          const url = await shapeThumb({ id: r.id, ...r.shape }, request('printSettings:read'));
          if (url) thumbUrls.set(r.id, url);
        }
        const im = thumbImgs.get(r.id);
        if (im && myToken === token) {
          if (thumbUrls.get(r.id)) { im.src = thumbUrls.get(r.id); im.classList.remove('pending'); } else { im.classList.remove('pending'); im.classList.add('failed'); }
        }
      }
    })();
  };
  if (samples) fill(samples);
  else {
    list.append(h('p', 'hint-text wizard-loading', 'サンプルを読み込んでいます…'));
    loadShapeSamples().then(fill);
  }
}

// ---- 3. 刻印

function colorSwatches(kind) {
  const wrap = h('div', 'wizard-colors');
  const key = kind === 'body' ? 'bodyColor' : 'legendColor';
  const cand = colorCandidates(state.keyParams);
  const input = h('input');
  input.type = 'color';
  input.setAttribute('aria-label', kind === 'body' ? '本体の色を選ぶ' : '刻印の色を選ぶ');
  const state_ = h('span', 'hint-text wizard-color-state');
  const sync = () => {
    const v = draft[key];
    state_.textContent = v ? v : '今のまま';
    if (v) input.value = v.toLowerCase();
    wrap.querySelectorAll('.wizard-swatch').forEach(b => {
      const on_ = b.dataset.color === v;
      b.classList.toggle('active', on_);
      b.setAttribute('aria-pressed', String(on_));
    });
    refreshColorNotice();
  };
  const add = (color, title) => {
    const b = h('button', 'wizard-swatch');
    b.type = 'button';
    b.dataset.color = color;
    b.style.setProperty('--swatch', color);
    b.title = title;
    b.setAttribute('aria-label', `${kind === 'body' ? '本体' : '刻印'}の色 ${color}${title.includes('使用中') ? '（使用中）' : ''}`);
    b.addEventListener('click', () => { draft[key] = color; sync(); });
    wrap.append(b);
  };
  for (const u of cand.used) add(u.color, `${u.color}（使用中: ${u.count} キー）`);
  if (cand.used.length) wrap.append(h('span', 'wizard-swatch-sep'));
  for (const c of cand.presets) add(c, c);
  input.addEventListener('input', () => { draft[key] = input.value.toUpperCase(); sync(); });
  wrap.append(input, state_);
  sync();
  return wrap;
}

function refreshColorNotice() {
  const el = bodyEl.querySelector('.wizard-color-notice');
  if (!el) return;
  const plan = planApply({ draft, keys: state.keys, keyParams: state.keyParams, legendPolicy: state.legendPolicy, pitch_mm: state.pitch_mm });
  const note = colorNoticeFor(plan.keyParams);
  el.textContent = note ?? `キーボード全体で使える色は ${KEYBOARD_COLOR_LIMIT} 色までです。今の選び方なら範囲内です。`;
  el.classList.toggle('over', !!note);
}

function renderLegend() {
  const group = h('div', 'wizard-choices');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', '刻印の方式');
  const DESC = {
    none: '刻印なしで作ります（刻印の文字は残るので、あとで戻せます）',
    engrave: '本体に文字を彫り込みます（1 色）',
    raised: '文字を天面から盛り上げます（色の数を 2 にします）',
    inlay: '彫った溝を別の色で埋めます。本体の色と刻印の色を選びます（色の数を 2 にします）',
  };
  const colorsBox = h('div', 'wizard-colorbox');
  const renderColors = () => {
    colorsBox.replaceChildren();
    if (draft.legend !== 'inlay') return;
    draft.bodyColor ??= '#FFFFFF';
    draft.legendColor ??= '#222222';
    const b = h('div', 'wizard-colorrow');
    b.append(h('span', 'wizard-colorlabel', '本体の色'), colorSwatches('body'));
    const l = h('div', 'wizard-colorrow');
    l.append(h('span', 'wizard-colorlabel', '刻印の色'), colorSwatches('legend'));
    const note = h('p', 'wizard-color-notice hint-text');
    note.setAttribute('role', 'status');
    colorsBox.append(b, l, note);
    refreshColorNotice();
  };
  for (const v of LEGEND_CHOICES) {
    const label = h('label', 'wizard-choice');
    const radio = h('input');
    radio.type = 'radio';
    radio.name = 'wz-legend';
    radio.value = v;
    radio.checked = draft.legend === v;
    radio.addEventListener('change', () => { draft.legend = v; renderColors(); refreshButtons(); bodyEl.querySelector('.wizard-legend-keep')?.remove(); });
    const t = h('span', 'wizard-choice-text');
    t.append(h('span', 'wizard-choice-title', LEGEND_LABELS[v]), h('span', 'wizard-choice-desc', DESC[v]));
    label.append(radio, t);
    group.append(label);
  }
  bodyEl.append(group, colorsBox);
  renderColors();
  if (draft.legend == null) bodyEl.append(h('p', 'hint-text wizard-legend-keep', `選ばなければ、今のまま（${legendOff(draft, ctx()) ? '無刻印' : '刻印あり'}）です。`));
}

function renderLegendText() {
  bodyEl.append(h('p', 'hint-text', `作るキー ${state.keys.length} 個すべてに、同じ 1 つの文字を刻印します。空のままなら、刻印なしです（最大 ${LEGEND_TEXT_MAX} 文字）。`));
  const input = h('input', 'wizard-text');
  input.type = 'text';
  input.maxLength = LEGEND_TEXT_MAX;
  input.value = draft.legendText ?? '';
  input.placeholder = '例: A';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', '刻印の文字');
  input.addEventListener('input', () => { draft.legendText = input.value; });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); onNext(); } });
  bodyEl.append(input);
}

// ---- 4. フォント (今の選択欄を、そのまま借りる)

const PICKER_IDS = ['legend-font-label', 'legend-font-picker', 'legend-font-sample', 'legend-font-note'];
let pickerHome = null;   // [{el, parent, next}]

function mountFontPicker(container) {
  pickerHome = PICKER_IDS.map(id => {
    const el = byId(id);
    return { el, parent: el.parentNode, next: el.nextSibling };
  });
  for (const { el } of pickerHome) container.append(el);
}

function unmountFontPicker() {
  if (!pickerHome) return;
  setFontChoiceInterceptor(null);
  // 元の場所へ。元の次の兄弟が先に戻っているとは限らないので、順に戻す (逆順)
  for (const { el, parent, next } of [...pickerHome].reverse()) parent.insertBefore(el, next?.parentNode === parent ? next : null);
  pickerHome = null;
}

function renderFont() {
  bodyEl.append(h('p', 'hint-text', '一覧を開いて選びます。各行は、そのフォントでの見本です（日本語は「自動」か、日本語のフォントを選んでください）。選ばなければ、今のままです。'));
  const box = h('div', 'wizard-font');
  bodyEl.append(box);
  mountFontPicker(box);
  setFontChoiceInterceptor((id) => { draft.font = id; });
  showLegendFont({ legend_font: draft.font ?? state.keyParams[0]?.legend_font ?? 'auto' });
}

// ---- 5. 要約

function renderSummary() {
  const dl = h('dl', 'wizard-summary');
  for (const [k, v] of summaryLines(draft, ctx())) dl.append(h('dt', null, k), h('dd', null, v));
  bodyEl.append(h('p', 'hint-text', '「完了」で、次の内容を全キーに当てます。'), dl);
  const plan = planApply({ draft, keys: state.keys, keyParams: state.keyParams, legendPolicy: state.legendPolicy, pitch_mm: state.pitch_mm });
  const note = colorNoticeFor(plan.keyParams);
  if (note) bodyEl.append(h('p', 'wizard-color-notice over hint-text', note));
}

// ------------------------------------------------------------ 起動

export function initWizard() {
  root = byId('wizard-modal');
  if (!root) return;
  bodyEl = byId('wizard-body');
  titleEl = byId('wizard-title');
  progressEl = byId('wizard-progress');
  msgEl = byId('wizard-msg');

  for (const id of ['wizard-btn', 'hint-wizard-btn']) byId(id)?.addEventListener('click', openWizard);
  root.querySelector('[data-wz="next"]').addEventListener('click', onNext);
  root.querySelector('[data-wz="back"]').addEventListener('click', onBack);
  root.querySelector('[data-wz="skip"]').addEventListener('click', onSkip);
  root.querySelector('[data-wz="cancel"]').addEventListener('click', closeWizard);
  // 背景を押しても閉じない (入力を失う操作は「やめる」だけ)

  document.addEventListener('keydown', (e) => {
    if (!isOpen()) return;
    // 上に別のモーダル (保存の確認・個数・ファイル名) が出ているときは、そちらに任せる
    if ([...document.querySelectorAll('.modal:not(.hidden)')].some(m => m !== root)) return;
    if (e.key === 'Escape') { e.preventDefault(); closeWizard(); return; }
    if (e.key !== 'Tab') return;
    const els = [...root.querySelectorAll('button, input, a[href], [tabindex="0"]')].filter(x => !x.disabled && !x.hidden && x.offsetParent !== null && x.type !== 'hidden');
    if (els.length === 0) return;
    const i = els.indexOf(document.activeElement);
    const next = e.shiftKey ? (i <= 0 ? els.length - 1 : i - 1) : (i === els.length - 1 ? 0 : i + 1);
    e.preventDefault();
    els[next].focus();
  });

  // テーマを切り替えたら、形の見本の色を描き直す
  onThemeChange(() => {
    if (!isOpen() || cur !== 'cap' || !samples?.ok) return;
    for (const r of samples.rows) {
      if (r.status !== 'ok') continue;
      const url = redrawThumb({ id: r.id, ...r.shape });
      if (!url) continue;
      thumbUrls.set(r.id, url);
      const im = thumbImgs.get(r.id) ?? root.querySelector(`input[value="${CSS.escape(r.id)}"]`)?.closest('label')?.querySelector('img');
      if (im) im.src = url;
    }
  });
  on('layout:loaded', () => { if (isOpen() && cur === 'start') refreshButtons(); });
}
