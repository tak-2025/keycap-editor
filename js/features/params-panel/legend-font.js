/**
 * 刻印のフォントの選択 (見本つきの選択欄)、見本、フォントの追加と削除。
 * 一覧はエンジンの fontsList (旧 GET /api/fonts。同梱 / 自分で追加したもの)。
 * 選択欄は WAI-ARIA の「select-only combobox + listbox」: 閉じた状態は選んだフォントの名前をその書体で出し、
 * 開くと「自動」「用意されたフォント (書体ごとの見出し)」「追加したフォント」を、各行の名前と見本の文字をそのフォントで描く。
 * フォントの読み込みは、一覧を開いて見えた行と、選んだフォントだけ。起動時には読まない。
 * 見本は @font-face (FontFace) で、そのフォントのファイル (同梱は assets/fonts/、追加したものはブラウザの中のバイト列) を読んで表示する。
 * 日本語の字を持つかは、font.js の FontFace.has() で調べる (持たなければ「あ」を出さず「英数字のみ」と出す)。
 * 追加したフォントはサーバーに送らず、このブラウザの中 (IndexedDB、core/user-fonts.js) に残す。
 * legend_font の値は、fonts.json の id か、アップロードしたフォントの id。auto / dejavu は前のプロジェクトのままの意味。
 * ipa_gothic (前のプロジェクトに残っている値) は、ブラウザ版では使えないので BIZ UDゴシックとして見せる (エンジンも同じに置き換えて知らせる)。
 */
import { callEngine, errorText } from '../../core/api.js';
import { addUserFont, deleteUserFont, ensureUserFonts, userFontBytes } from '../../core/user-fonts.js';
import { setStatus } from '../../ui/status.js';
import { emit, on } from '../../core/events.js';
import { state } from '../../core/state.js';
import { autoLegend } from '../layout-import/labels.js';

const byId = (id) => document.getElementById(id);

// 見出し (書体) の順番と、fonts.json の family との対応。ここにない family は、その名前のまま最後に並べる
const FAMILY_GROUPS = [
  ['ゴシック', ['ゴシック', '日本語ゴシック', 'ゴシック（細め）', 'ゴシック（太め）']],
  ['丸ゴシック', ['丸ゴシック']],
  ['手書き風', ['手書き風']],
  ['等幅', ['等幅']],
  ['ドット絵風', ['ドット絵風']],
  ['装飾', ['ステンシル風', 'SF 風・角ばった', '太くてポップ', '日本語風の英字']],
];
const USER_GROUP = '追加したフォント';
const DEFAULT_SAMPLE = 'Aa あ ⌘';
const JP_PROBE = 'あ';
const BASIC = [
  { id: 'dejavu', name: 'DejaVu Sans', family: 'ゴシック', delivery: 'bundled' },
  { id: 'biz_udgothic', name: 'BIZ UDゴシック', family: '日本語ゴシック', delivery: 'bundled' },
];
const RETIRED = { ipa_gothic: 'biz_udgothic' };   // ブラウザ版では使えない id -> 代わりの id
const MAX_LOADING = 2;                            // 同時に読む見本のフォントの数 (数 MB あるものがある)

let fonts = null;            // null: まだ一覧を読んでいない
let wanted = 'auto';         // いま選んでいるフォントの id (一覧にない id も保つ)
const loaded = new Map();    // id -> font-family 名 (読み込めたもの)
const glyphs = new Map();    // id -> font.js の FontFace (字を持つかを調べる)
const pending = new Map();   // id -> Promise (読み込み中)
const warned = new Set();

let uploadEnabled = false;   // フォントの追加と削除を出すか (エンジンの一覧を読めたら true。ブラウザの中だけなので誰でも足せる)
let applyChoice = () => {};  // 選んだとき: 選択中のキーの legend_font を書き換えてプレビューを予約する
let interceptor = null;      // 対話モード: あれば、選んだとき applyChoice の代わりにこれを呼ぶ (キーは書き換えない)
let rows = [];               // [{ id, name, el, nameEl, sampleEl, badgeEl, plain }] (一覧の並びのとおり)
let activeIdx = -1;          // 開いているときの、キーボードの位置 (aria-activedescendant)
let observer = null;

function updateUploadUI() {
  byId('legend-font-add').hidden = !uploadEnabled;
}

export const fontsLoaded = () => fonts !== null;

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const cssFamily = (family) => `"${family}", sans-serif`;
const isCjk = (ch) => { const c = ch.codePointAt(0); return c >= 0x2E80 && c <= 0xFFEF; };

const currentList = () => fonts ?? BASIC;
const selectedEntry = () => currentList().find((f) => f.id === wanted);
const isMissing = () => wanted !== 'auto' && !selectedEntry();

// ------------------------------------------------------------ フォントの読み込み

async function fontBytes(id) {
  const user = userFontBytes(id);
  if (user) return user;
  const e = currentList().find((f) => f.id === id);
  if (!e?.url) throw new Error('見本のファイルがありません');
  const r = await fetch(e.url);
  if (!r.ok) throw new Error(`見本のファイルを読めません (HTTP ${r.status})`);
  return new Uint8Array(await r.arrayBuffer());
}

/** 見本を書くフォントを読み込む (1 回だけ)。戻り値は font-family 名 */
export function ensureFace(id) {
  if (loaded.has(id)) return Promise.resolve(loaded.get(id));
  if (!pending.has(id)) {
    pending.set(id, (async () => {
      const bytes = await fontBytes(id);
      const family = `legendfont-${id}`;
      const face = new FontFace(family, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      await face.load();
      document.fonts.add(face);
      try {   // 字を持つかの判定 (font.js)。読めなくても、見本は出す
        const { FontFace: GlyphFace } = await import('../../engine/geometry/font.js');
        glyphs.set(id, new GlyphFace(bytes, id));
      } catch { /* 判定なし = 全部の字を出す */ }
      loaded.set(id, family);
      return family;
    })().finally(() => pending.delete(id)));
  }
  return pending.get(id);
}

// 一覧の行の読み込みは、同時に MAX_LOADING 個まで
let running = 0;
const queue = [];
function pump() {
  while (running < MAX_LOADING && queue.length) {
    const fn = queue.shift();
    running++;
    Promise.resolve(fn()).catch(() => {}).finally(() => { running--; pump(); });
  }
}
function enqueue(fn) {
  queue.push(fn);
  pump();
}

// ------------------------------------------------------------ 見本の文字

/**
 * 見本の文字: 選んでいるキーの刻印文字 (入力欄) → 空なら、そのキーのキーマップの文字 → なければ例。
 * キーを選んでいないときは入力欄の文字ではなく例 (前のキーの文字を残さない)。
 */
function sampleText() {
  const last = [...state.selectedIndices].pop();
  if (last == null) return DEFAULT_SAMPLE;
  return byId('legend-text').value || autoLegend(state.keys[last]?.label) || DEFAULT_SAMPLE;
}

const FALLBACK_SAMPLE = 'Aa 123';

/**
 * そのフォントで見本に出す文字と、日本語の字を持たないか (englishOnly)、刻印の文字に入っていない字 (lacking)。
 * 例の文字 (DEFAULT_SAMPLE) の「あ」は、持たないフォントでは黙って外す。
 * 刻印の文字にそのフォントで描けない日本語の字があるときは、代わりの文字 (Aa 123) を出し、lacking に入っていない字を入れる。
 */
function sampleFor(id, text) {
  const g = glyphs.get(id);
  if (!g) return { text, englishOnly: false, lacking: [] };
  const englishOnly = !g.has(JP_PROBE);
  if (text === DEFAULT_SAMPLE) {
    return { text: [...text].filter((ch) => !isCjk(ch) || g.has(ch)).join('').replace(/\s+/g, ' ').trim(), englishOnly, lacking: [] };
  }
  const lacking = [...new Set([...text].filter((ch) => isCjk(ch) && !g.has(ch)))];
  return lacking.length ? { text: FALLBACK_SAMPLE, englishOnly, lacking } : { text, englishOnly, lacking };
}

// ------------------------------------------------------------ 一覧 (listbox)

function groupsOf(list) {
  const out = [];
  const bundled = list.filter((f) => f.delivery !== 'user');
  const used = new Set();
  for (const [label, families] of FAMILY_GROUPS) {
    const items = bundled.filter((f) => families.includes(f.family));
    items.forEach((f) => used.add(f.id));
    if (items.length) out.push({ label, items });
  }
  const rest = new Map();
  for (const f of bundled.filter((x) => !used.has(x.id))) {
    if (!rest.has(f.family)) rest.set(f.family, []);
    rest.get(f.family).push(f);
  }
  for (const [label, items] of rest) out.push({ label, items });
  const user = list.filter((f) => f.delivery === 'user');
  if (user.length) out.push({ label: USER_GROUP, items: user });
  return out;
}

let seq = 0;
/** 一覧の 1 行。hint があるときは、そのフォントでは書かない行 (自動・見つからないフォント) */
function makeRow(id, name, { hint = '', title = '' } = {}) {
  const row = el('div', 'font-opt');
  row.id = `legend-font-opt-${seq++}`;
  row.setAttribute('role', 'option');
  row.dataset.id = id;
  if (title) row.title = title;
  const head = el('div', 'font-opt-head');
  const nameEl = el('span', 'font-opt-name', name);
  const badgeEl = el('span', 'font-opt-badge', '英数字のみ');
  badgeEl.hidden = true;
  head.append(nameEl, badgeEl);
  const sampleEl = el('div', 'font-opt-sample', hint);
  const lackEl = el('div', 'font-opt-lack');
  lackEl.hidden = true;
  row.append(head, sampleEl, lackEl);
  if (hint) row.classList.add('font-opt-plain');
  return { id, name, el: row, nameEl, sampleEl, badgeEl, lackEl, plain: !!hint };
}

const paintAll = () => rows.forEach((r) => { if (!r.plain) paintRow(r); });

/** 一覧を作り直す。wanted が一覧にないときは、その id を「見つかりません」の行として残す */
export function renderFontSelect() {
  const list = byId('legend-font-list');
  const wasOpen = !list.hidden;
  if (observer) observer.disconnect();
  list.replaceChildren();
  rows = [];
  const add = (parent, r) => { rows.push(r); parent.appendChild(r.el); };

  add(list, makeRow('auto', '自動', { hint: '刻印の文字に合わせて選びます (日本語は BIZ UDゴシック)' }));
  if (isMissing()) {
    add(list, makeRow(wanted, `${wanted}（見つかりません・自動で作ります）`, { hint: '一覧にないフォントです' }));
  }
  let g = 0;
  for (const { label, items } of groupsOf(currentList())) {
    const grp = el('div', 'font-group');
    grp.setAttribute('role', 'group');
    const head = el('div', 'font-group-label', label);
    head.id = `legend-font-grp-${g++}`;
    grp.setAttribute('aria-labelledby', head.id);
    grp.appendChild(head);
    for (const f of items) add(grp, makeRow(f.id, f.name, { title: f.note ?? '' }));
    list.appendChild(grp);
  }
  rows.forEach((r, i) => {
    r.el.setAttribute('aria-selected', r.id === wanted ? 'true' : 'false');
    r.el.addEventListener('click', () => choose(r.id));
    r.el.addEventListener('mousemove', () => { if (activeIdx !== i) setActive(i, { scroll: false }); });
  });
  paintAll();
  updateFontUI();
  if (wasOpen) { observeRows(); setActive(Math.max(0, rows.findIndex((r) => r.id === wanted))); }
}

/** 行の名前と見本を、読み込めていればそのフォントで、まだなら控えめな表示 (読み込み中) で出す */
function paintRow(r) {
  const family = loaded.get(r.id);
  const text = sampleText();
  if (!family) {
    r.el.classList.toggle('loading', !r.failed);
    if (r.failed) r.el.removeAttribute('aria-busy'); else r.el.setAttribute('aria-busy', 'true');
    r.sampleEl.style.fontFamily = '';
    r.sampleEl.textContent = r.failed ? '見本を読めませんでした' : text;
    r.badgeEl.hidden = true;
    r.lackEl.hidden = true;
    r.el.classList.remove('lacks');
    return;
  }
  const s = sampleFor(r.id, text);
  r.el.classList.remove('loading');
  r.el.removeAttribute('aria-busy');
  r.sampleEl.style.fontFamily = cssFamily(family);
  r.sampleEl.textContent = s.text || FALLBACK_SAMPLE;
  r.badgeEl.hidden = !s.englishOnly;
  r.el.classList.toggle('lacks', s.lacking.length > 0);
  r.lackEl.hidden = s.lacking.length === 0;
  r.lackEl.textContent = s.lacking.length ? `この刻印の文字 (${s.lacking.slice(0, 4).join('')}${s.lacking.length > 4 ? '…' : ''}) は入っていません` : '';
}

function loadRow(r) {
  if (r.plain || loaded.has(r.id) || r.queued) return;
  r.queued = true;
  enqueue(async () => {
    try { await ensureFace(r.id); } catch { r.failed = true; }
    r.queued = false;
    if (rows.includes(r)) paintRow(r);
  });
}

function observeRows() {
  const list = byId('legend-font-list');
  if (typeof IntersectionObserver === 'undefined') { rows.forEach(loadRow); return; }
  observer ??= new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const r = rows.find((x) => x.el === e.target);
      if (r) loadRow(r);
    }
  }, { root: list, rootMargin: '80px 0px' });
  observer.disconnect();
  for (const r of rows) if (!r.plain) observer.observe(r.el);
}

function setActive(i, { scroll = true } = {}) {
  const btn = byId('legend-font');
  rows.forEach((r, k) => r.el.classList.toggle('active', k === i));
  activeIdx = i;
  const r = rows[i];
  if (r) {
    btn.setAttribute('aria-activedescendant', r.el.id);
    if (scroll) r.el.scrollIntoView({ block: 'nearest' });
  } else {
    btn.removeAttribute('aria-activedescendant');
  }
}

const isOpen = () => !byId('legend-font-list').hidden;

function openList() {
  if (isOpen()) return;
  byId('legend-font-list').hidden = false;
  byId('legend-font').setAttribute('aria-expanded', 'true');
  paintAll();
  observeRows();
  setActive(Math.max(0, rows.findIndex((r) => r.id === wanted)));
  byId('legend-font-picker').scrollIntoView({ block: 'nearest' });
}

function closeList() {
  if (!isOpen()) return;
  byId('legend-font-list').hidden = true;
  const btn = byId('legend-font');
  btn.setAttribute('aria-expanded', 'false');
  btn.removeAttribute('aria-activedescendant');
  rows.forEach((r) => r.el.classList.remove('active'));
  if (observer) observer.disconnect();
}

function choose(id) {
  closeList();
  byId('legend-font').focus();
  if (id === wanted) return;
  wanted = id;
  renderFontSelect();
  if (interceptor) interceptor(wanted); else applyChoice(wanted);
}

// 文字で頭出し: 打った文字で始まる名前へ (同じ字を続けて打つと、その字で始まるものを順に巡る)
let typed = '';
let typedTimer = 0;
function typeAhead(ch) {
  clearTimeout(typedTimer);
  typedTimer = setTimeout(() => { typed = ''; }, 700);
  typed += ch.toLowerCase();
  const cycle = [...typed].every((c) => c === typed[0]);
  const key = cycle ? typed[0] : typed;
  const start = cycle ? activeIdx + 1 : Math.max(activeIdx, 0);
  for (let k = 0; k < rows.length; k++) {
    const i = (start + k) % rows.length;
    if (rows[i].name.toLowerCase().startsWith(key)) {
      if (!isOpen()) openList();
      setActive(i);
      return;
    }
  }
}

function onKeydown(ev) {
  if (ev.ctrlKey || ev.metaKey) return;
  const open = isOpen();
  const last = rows.length - 1;
  switch (ev.key) {
    case 'ArrowDown':
      ev.preventDefault();
      if (!open) openList(); else setActive(Math.min(activeIdx + 1, last));
      return;
    case 'ArrowUp':
      ev.preventDefault();
      if (!open) openList(); else setActive(Math.max(activeIdx - 1, 0));
      return;
    case 'Home': ev.preventDefault(); if (!open) openList(); setActive(0); return;
    case 'End': ev.preventDefault(); if (!open) openList(); setActive(last); return;
    case 'PageDown': if (open) { ev.preventDefault(); setActive(Math.min(activeIdx + 6, last)); } return;
    case 'PageUp': if (open) { ev.preventDefault(); setActive(Math.max(activeIdx - 6, 0)); } return;
    case 'Enter':
    case ' ':
      ev.preventDefault();
      if (!open) openList(); else if (ev.key === ' ' && typed) typeAhead(' '); else choose(rows[activeIdx]?.id ?? wanted);
      return;
    case 'Escape':
      if (open) { ev.preventDefault(); ev.stopPropagation(); closeList(); }
      return;
    case 'Tab':
      if (open) {
        const id = rows[activeIdx]?.id;
        closeList();
        if (id && id !== wanted) { wanted = id; renderFontSelect(); applyChoice(wanted); }
      }
      return;
    default:
      if (ev.key.length === 1 && !ev.altKey) { ev.preventDefault(); typeAhead(ev.key); }
  }
}

// ------------------------------------------------------------ 閉じた状態・見本・メモ

function updateFontUI() {
  const e = selectedEntry();
  byId('legend-font').value = wanted;
  byId('legend-font-current').textContent = wanted === 'auto' ? '自動' : e ? e.name : `${wanted}（見つかりません・自動で作ります）`;
  byId('legend-font-del').hidden = e?.delivery !== 'user' || !uploadEnabled;
  const bits = [];
  if (e?.license) bits.push(`ライセンス: ${e.license}`);
  if (e?.note) bits.push(e.note);
  byId('legend-font-note').textContent = bits.join(' / ');
  updateSample();
}

/** 見本の文字を、選んだフォントで書く (下の見本の欄、閉じた状態の名前、開いている一覧の各行) */
export async function updateSample() {
  const box = byId('legend-font-sample');
  const prev = byId('legend-font-preview');
  const text = sampleText();
  box.textContent = text;
  prev.textContent = '';
  paintAll();
  const id = wanted;
  const e = selectedEntry();
  box.title = '';
  if (id === 'auto' || !e) {
    box.style.fontFamily = '';
    prev.style.fontFamily = '';
    emit('legend-font:face', '');
    return;
  }
  try {
    const family = await ensureFace(id);
    if (wanted === id) {
      box.style.fontFamily = cssFamily(family);
      prev.style.fontFamily = cssFamily(family);
      prev.textContent = sampleFor(id, text).text || FALLBACK_SAMPLE;   // 閉じた状態の小さな見本 (名前は UI のフォント)
      if (text === DEFAULT_SAMPLE) box.textContent = sampleFor(id, text).text;   // 日本語の字を持たないフォントでは「あ」を出さない
      emit('legend-font:face', family);
    }
    paintAll();
  } catch {
    if (wanted === id) {
      box.style.fontFamily = '';
      prev.style.fontFamily = '';
      emit('legend-font:face', '');
      box.title = 'このフォントの見本を読めませんでした';
    }
  }
}

/** 選んだキーの legend_font を画面に出す。一覧にないフォントなら「フォント ○○ がありません」と知らせる (自動で作る)。 */
export function showLegendFont(params) {
  const raw = params.legend_font || 'auto';
  wanted = RETIRED[raw] ?? raw;   // ipa_gothic は BIZ UDゴシックとして見せる
  if (fonts) {
    const missing = wanted !== 'auto' && !fonts.some((f) => f.id === wanted);
    if (missing && !warned.has(wanted)) {
      warned.add(wanted);
      setStatus(`フォント ${wanted} がありません。自動で作ります`, 'error');
    }
  }
  renderFontSelect();
}

export const currentFontValue = () => wanted || 'auto';

/** 対話モード用: 選んだときの動作を差し替える (fn(id))。null で元に戻す。選択欄そのものは、ここのものをそのまま使う */
export function setFontChoiceInterceptor(fn) { interceptor = fn; }

async function refreshFonts(select) {
  await ensureUserFonts();   // 前に追加したフォント (IndexedDB) を先にエンジンへ入れる
  const data = await callEngine('fontsList');
  fonts = data.fonts;
  for (const f of fonts) warned.delete(f.id);
  uploadEnabled = data.upload_enabled === true;
  updateUploadUI();
  if (select) wanted = select;
  showLegendFont({ legend_font: wanted });
  return data;
}

/** @param apply (id) => void  選択中のキーの legend_font を書き換えてプレビューを予約する */
export function setupLegendFont(apply) {
  applyChoice = apply;
  on('user-fonts:restored', () => { refreshFonts().catch(() => {}); });
  const btn = byId('legend-font');
  const list = byId('legend-font-list');
  btn.addEventListener('click', () => { if (isOpen()) closeList(); else openList(); });
  btn.addEventListener('keydown', onKeydown);
  btn.addEventListener('blur', () => { if (isOpen()) closeList(); });
  list.addEventListener('mousedown', (ev) => ev.preventDefault());   // 行を押してもボタンのフォーカスを外さない
  byId('legend-text').addEventListener('input', () => updateSample());

  const file = byId('legend-font-file');
  byId('legend-font-add').addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files[0];
    file.value = '';
    if (!f) return;
    try {
      setStatus(`${f.name} を追加しています…`, 'loading');
      const r = await addUserFont(f);
      await refreshFonts(r.id);
      apply(r.id);
      setStatus(`フォント ${r.name} を追加しました`, 'ok');
    } catch (e) {
      setStatus(`フォントを追加できません: ${errorText(e)}`, 'error');
    }
  });
  byId('legend-font-del').addEventListener('click', async () => {
    const e = selectedEntry();
    if (e?.delivery !== 'user') return;
    if (!window.confirm(`アップロードしたフォント「${e.name}」を消します。このフォントを使っているキーは、自動で作られます。`)) return;
    try {
      await deleteUserFont(e.id);
      await refreshFonts('auto');
      apply('auto');
      setStatus(`フォント ${e.name} を消しました`, 'ok');
    } catch (err) {
      setStatus(`フォントを消せません: ${errorText(err)}`, 'error');
    }
  });

  updateUploadUI();
  renderFontSelect();
  refreshFonts().catch(() => { /* エンジンを読めない: 基本の 2 つだけで動く */ });
}
