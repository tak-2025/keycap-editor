/**
 * 画像の刻印 (legend_image) の画面。刻印の欄の「文字 / 画像」の切り替え、画像の読み込み (選ぶ・ドラッグ＆ドロップ)、
 * パレットの編集、2D の確認 (元の画像 / 印刷される形)、大きさ (倍率)・位置 (ドラッグ・矢印キー)、トリミング。
 * 値の形と検査はエンジン (engine/domain/legend-image.js)。画面側の計算は image-logic.js。
 * 形・色の割り当て・細部を消す処理は core/api.js の callEngine (imageSuggest / imageRegions) で呼ぶ。
 *
 * キーごとの項目: legend_image (エンジンへ渡す値)、legend_image_info (画面だけの付随情報: ファイル名・面積の数・色の数・トリミングの範囲など。
 * プロジェクトに保存するが、エンジンには渡さない)。
 */
import { state } from '../../core/state.js';
import { on, request } from '../../core/events.js';
import { callEngine, errorText } from '../../core/api.js';
import { buildKeycapRequest } from '../../core/requests.js';
import { effectiveParams } from '../../core/legend-policy.js';
import { colorUsage, imageColors, imageColorsUsed, KEYBOARD_COLOR_LIMIT } from '../../core/colors.js';
import { setStatus } from '../../ui/status.js';
import { legendTextInput } from './elements.js';
import { showLegendSvg } from './legend-svg.js';
import { ensureColorCount, refreshMulticolorUI } from './multicolor.js';
import { autoLegend, getSpecialStyle } from '../layout-import/labels.js';
import { bytesToBase64 } from '../../engine/domain/legend-image.js';   // 純 JS (base64)
import * as L from './image-logic.js';

const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const el = (name, attrs = {}) => {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

let apply = (/* key, value */) => {};
let schedule = () => {};

/** 選択中のキーの画像 */
const cur = { image: null, info: null };
/** 読み込んだ元の画像 (id -> {w, h, bytes, thumb})。メモリだけ (保存しない)。多くて 2 枚 */
const sources = new Map();
let lastRes = null;          // 直近の imageRegions の結果
let lastSel = '';
let regionTimer = null;
let regionSeq = 0;
const crop = { open: false, rect: [...L.FULL_RECT], square: false, view: null };

// ---------------------------------------------------------------- 値の出し入れ (form.js から)

/** 設定パネルの値 (readCurrentParams に足す) */
export function readImageParams() {
  return cur.image ? { legend_image: cur.image, ...(cur.info ? { legend_image_info: cur.info } : {}) } : {};
}

/** 選択キーのパラメータを画面に出す */
export function showLegendImage(params) {
  const sel = [...state.selectedIndices].join(',');
  const sameSel = sel === lastSel;
  lastSel = sel;
  cur.image = params.legend_image ?? null;
  cur.info = params.legend_image_info ?? null;
  const prevKind = $('legend-details').dataset.kind;
  const hasTxt = Boolean(params.legend || (params.legend_svg ?? '').trim());
  let kind = 'text';
  if (cur.image && hasTxt) kind = 'both';
  else if (cur.image) kind = (prevKind === 'both' && sameSel) ? 'both' : 'image';
  else if (sameSel && (prevKind === 'image' || prevKind === 'both')) kind = prevKind;
  setKind(kind);
  if (!sameSel) { activePalIdx = -1; closeCrop(); }
  hideError();
  renderControls(params);
}

function setKind(kind) {
  $('legend-details').dataset.kind = kind;
  const r = document.querySelector(`[name="legend-kind"][value="${kind}"]`);
  if (r) r.checked = true;
  refreshMulticolorUI();
}

const isBothKind = () => $('legend-details').dataset.kind === 'both';
const imageSizeOf = (p, img = cur.image) => img?.size_mm ?? (!isBothKind() ? (p?.legend_size_mm ?? null) : null);
const imageOffsetOf = (p, img = cur.image) => [
  img?.dx_mm ?? (!isBothKind() ? (p?.legend_dx_mm ?? 0) : 0),
  img?.dy_mm ?? (!isBothKind() ? (p?.legend_dy_mm ?? 0) : 0),
];
const preserveImageLayout = (from, to) => {
  const out = { ...to };
  if (from?.size_mm != null) out.size_mm = from.size_mm;
  if (from?.dx_mm) out.dx_mm = from.dx_mm;
  if (from?.dy_mm) out.dy_mm = from.dy_mm;
  return out;
};

const currentIndex = () => [...state.selectedIndices][0];

function showError(msg) { const e = $('legend-image-error'); e.textContent = msg; e.hidden = !msg; }
const hideError = () => showError('');

// ---------------------------------------------------------------- 画面の更新

function renderControls(params = null) {
  const img = cur.image;
  $('legend-image-body').hidden = !img;
  $('legend-image-clear').hidden = !img;
  $('legend-image-name').textContent = img ? `${cur.info?.name || (img.kind === 'svg' ? 'SVG' : '画像')} を刻印に使っています` : '';
  if (!img) { renderOverlays(); refreshKeyColors(); return; }
  const painted = img.palette.length;
  const input = $('legend-image-colors');
  if (document.activeElement !== input) input.value = String(L.clampColorCount(cur.info?.max_colors ?? painted));
  activePalIdx = -1;
  renderPalette();
  const mf = L.minFeatureOf(img);
  $('legend-image-minfeat').value = String(mf);
  $('legend-image-minfeat-val').textContent = mf.toFixed(2);
  const p = params ?? state.keyParams[currentIndex()] ?? {};
  const [dx, dy] = imageOffsetOf(p, img);
  setOffsetInputs(dx, dy);
  setScaleInputs(L.sizeToScale(imageSizeOf(p, img), lastRes?.auto_size_mm));
  const c = cropOf();
  $('legend-image-crop-state').textContent = c ? `トリミング済み${cur.info?.crop_lowres ? ' (元の画像がないため、保存された画素から切り出しました。解像度は下がります)' : ''}` : '';
  refreshKeyColors();
  scheduleRegions();
}

const cropOf = () => (cur.image?.kind === 'svg' ? cur.image.crop ?? null : (L.isFullRect(cur.info?.crop) ? null : cur.info.crop));
let activePalIdx = -1;

function selectPalRow(idx) {
  activePalIdx = idx;
  const bar = $('legend-image-swatch-bar');
  const ul = $('legend-image-palette');
  if (bar) {
    bar.querySelectorAll('.color-swatch-chip[data-pal-idx]').forEach((btn) => {
      const on = Number(btn.dataset.palIdx) === idx;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }
  if (ul) {
    [...ul.children].forEach((li, i) => li.classList.toggle('is-active', i === idx));
  }
}

function renderPalette() {
  const ul = $('legend-image-palette');
  ul.textContent = '';
  const img = cur.image;
  const shares = L.sharesOf(cur.info?.counts, img.palette.length);
  const bar = $('legend-image-swatch-bar');
  if (bar) bar.textContent = '';
  const firstPainted = img.palette.findIndex((e) => !e.body);
  if (activePalIdx < 0 || activePalIdx >= img.palette.length) {
    activePalIdx = firstPainted >= 0 ? firstPainted : 0;
  }
  img.palette.forEach((e, i) => {
    const li = document.createElement('li');
    li.className = 'image-pal-row' + (e.body ? ' is-body' : '');
    const color = document.createElement('input');
    color.type = 'color'; color.value = e.color.toLowerCase();
    color.setAttribute('list', 'legend-image-color-candidates');
    color.setAttribute('aria-label', `色 ${i + 1} の見本`);
    const hex = document.createElement('input');
    hex.type = 'text'; hex.value = e.color; hex.maxLength = 7; hex.spellcheck = false;
    hex.className = 'pal-hex'; hex.setAttribute('aria-label', `色 ${i + 1} の 16 進数`);
    const lab = document.createElement('label');
    lab.className = 'pal-body';
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = !!e.body;
    lab.append(cb, ' 本体の色にする（塗らない）');
    const share = document.createElement('span');
    share.className = 'pal-share'; share.title = '画像の面積の割合';
    share.textContent = shares[i] == null ? '' : `${shares[i]}%`;
    const applyBodyBtn = document.createElement('button');
    applyBodyBtn.type = 'button';
    applyBodyBtn.className = 'btn btn-xs pal-apply-body';
    applyBodyBtn.textContent = '本体の色に設定';
    applyBodyBtn.title = 'この色をキーキャップ本体の色に設定します';
    applyBodyBtn.addEventListener('click', () => {
      const bodyInp = $('body-color');
      if (bodyInp) {
        bodyInp.value = cur.image.palette[i].color.toLowerCase();
        bodyInp.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    li.append(color, hex, lab, applyBodyBtn, share);
    li.classList.toggle('is-active', i === activePalIdx);
    let chipSw = null, chipTxt = null, chipMeta = null;
    if (bar) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'color-swatch-chip' + (i === activePalIdx ? ' active' : '') + (e.body ? ' is-unset' : '');
      chip.dataset.palIdx = String(i);
      chip.setAttribute('role', 'tab');
      chip.setAttribute('aria-selected', i === activePalIdx ? 'true' : 'false');
      chipSw = document.createElement('span');
      chipSw.className = 'swatch';
      chipSw.style.background = e.color;
      chipTxt = document.createElement('span');
      chipTxt.className = 'swatch-label';
      chipTxt.textContent = `色${i + 1}: ${e.color}`;
      chipMeta = document.createElement('span');
      chipMeta.className = 'swatch-meta';
      chipMeta.textContent = (e.body ? '本体と同色 ' : '') + (shares[i] == null ? '' : `${shares[i]}%`);
      chip.append(chipSw, chipTxt, chipMeta);
      chip.addEventListener('click', () => selectPalRow(i));
      bar.append(chip);
    }
    ul.append(li);

    const setColor = (v) => {
      const c = L.normalizeHex(v);
      if (!c) return false;
      cur.image = recolored(cur.image, i, c);
      hex.value = c; color.value = c.toLowerCase();
      if (chipSw) chipSw.style.background = c;
      if (chipTxt) chipTxt.textContent = `色${i + 1}: ${c}`;
      refreshMulticolorUI();
      commit();
      return true;
    };
    color.addEventListener('input', () => setColor(color.value));
    hex.addEventListener('change', () => { if (!setColor(hex.value)) hex.value = cur.image.palette[i].color; });
    cb.addEventListener('change', () => {
      cur.image = L.withPaletteEntry(cur.image, i, { body: cb.checked });
      li.classList.toggle('is-body', cb.checked);
      if (chipMeta) chipMeta.textContent = (cb.checked ? '本体と同色 ' : '') + (shares[i] == null ? '' : `${shares[i]}%`);
      if (chipMeta?.parentElement) chipMeta.parentElement.classList.toggle('is-unset', cb.checked);
      refreshMulticolorUI();
      commit();
    });
  });
}

/** パレットの i 番目の色を変えた画像。画素 (SVG は塗りの値) も合わせて書き換え、色の入れ替えどおりに塗られるようにする (image-logic の recolorRaster) */
function recolored(img, i, c) {
  const old = img.palette[i].color;
  const next = L.withPaletteEntry(img, i, { color: c });
  if (old === c) return next;
  if (img.kind === 'raster') return { ...next, rgba: bytesToBase64(L.recolorRaster(atobBytes(img.rgba), img.palette, i, c)) };
  const r = L.recolorSvg(img.svg, cur.info?.fills, old, c);
  if (r.fills) { cur.info = { ...cur.info, fills: r.fills }; apply('legend_image_info', cur.info); }
  return { ...next, svg: r.svg };
}

/** 画像の値を選択キーに反映して、プレビューを予約する (パレットの行は作り直さない) */
function commit() {
  apply('legend_image', cur.image);
  const idx = currentIndex();
  const p = state.keyParams[idx] ?? {};
  const hasTxt = isBothKind() || Boolean(p.legend || (p.legend_svg ?? '').trim());
  const need = L.colorsNeeded(cur.image, p.body_color, p.legend_color, hasTxt);
  ensureColorCount(Math.min(KEYBOARD_COLOR_LIMIT, need));
  schedule();
}

// ---------------------------------------------------------------- キーボード全体の色

function refreshKeyColors() {
  const box = $('legend-image-keycolors');
  const idx = currentIndex();
  if (idx == null || !cur.image) { box.hidden = true; return; }
  box.hidden = false;
  const eff = state.keyParams.map((p, i) => effectiveParams(state.keys[i], p ?? {}));
  const usage = colorUsage(eff);
  const others = colorUsage(eff.filter((_, i) => !state.selectedIndices.has(i)));
  const mine = imageColorsUsed(eff[idx]) ? imageColors(eff[idx]) : [];
  const n = L.keyboardColorNotice(usage, others, mine, KEYBOARD_COLOR_LIMIT);
  const msg = $('legend-image-keycolors-msg');
  msg.textContent = n.text;
  msg.classList.toggle('error', n.over);
  msg.setAttribute('role', n.over ? 'alert' : 'status');
  const ul = $('legend-image-keycolors-list');
  ul.textContent = '';
  for (const u of usage) {
    const li = document.createElement('li');
    li.className = 'image-keycolor' + (n.added.includes(u.color) && n.over ? ' is-added' : '');
    const sw = document.createElement('span');
    sw.className = 'swatch'; sw.setAttribute('style', `background:${u.color}`);
    li.append(sw, ` ${u.color} (${u.count} キー)`);
    ul.append(li);
  }
  const dl = $('legend-image-color-candidates');
  dl.textContent = '';
  for (const u of others) { const o = document.createElement('option'); o.value = u.color.toLowerCase(); dl.append(o); }
}

// ---------------------------------------------------------------- 2D の確認 (imageRegions)

function scheduleRegions() {
  clearTimeout(regionTimer);
  regionTimer = setTimeout(refreshRegions, 150);
}

async function refreshRegions() {
  const idx = currentIndex();
  if (idx == null || !cur.image || !state.keys[idx]) { lastRes = null; renderOverlays(); return; }
  const seq = ++regionSeq;
  const req = buildKeycapRequest(state.keys[idx], effectiveParams(state.keys[idx], state.keyParams[idx]), request('printSettings:read'));
  if (!req.legend_image) { lastRes = null; renderOverlays(); showError('無刻印 (全キー) の設定のため、画像は使いません'); return; }
  let res;
  try { res = await callEngine('imageRegions', req); } catch (e) {
    if (seq !== regionSeq) return;
    lastRes = null; renderOverlays(); showError(errorText(e));
    return;
  }
  if (seq !== regionSeq) return;
  hideError();
  lastRes = res;
  fillSharesFallback(res);
  renderOverlays();
  const p = state.keyParams[idx] ?? {};
  const sc = $('legend-image-scale');
  if (document.activeElement !== sc && document.activeElement !== $('legend-image-scale-num')) setScaleInputs(L.sizeToScale(imageSizeOf(p, cur.image), res.auto_size_mm));
}

/** 面積の数が分からない (保存したプロジェクトを開いた) ときは、画素のラベルから数える */
function fillSharesFallback(res) {
  if (cur.info?.counts || !res.labels || !cur.image) return;
  const bytes = atobBytes(res.labels.data);
  const counts = new Array(cur.image.palette.length).fill(0);
  for (const b of bytes) if (b < counts.length) counts[b]++;
  cur.info = { ...(cur.info ?? {}), counts };
  const shares = L.sharesOf(counts, counts.length);
  $('legend-image-palette').querySelectorAll('.pal-share').forEach((s, i) => { s.textContent = shares[i] == null ? '' : `${shares[i]}%`; });
  $('legend-image-swatch-bar')?.querySelectorAll('.color-swatch-chip[data-pal-idx] .swatch-meta').forEach((m, i) => {
    const body = cur.image?.palette?.[i]?.body;
    m.textContent = (body ? '本体と同色 ' : '') + (shares[i] == null ? '' : `${shares[i]}%`);
  });
}

function atobBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const dataUrlCache = new WeakMap();

/** 元の画像 (保存されている画素 / SVG) を <image> に使う URL */
function imageHref(img) {
  if (dataUrlCache.has(img)) return dataUrlCache.get(img);
  let url;
  if (img.kind === 'svg') url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(img.svg)}`;
  else url = rgbaToDataUrl(atobBytes(img.rgba), img.width, img.height);
  dataUrlCache.set(img, url);
  return url;
}

function rgbaToDataUrl(bytes, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(bytes), w, h), 0, 0);
  return c.toDataURL('image/png');
}

function renderOverlays() {
  const src = $('legend-image-svg-src'), out = $('legend-image-svg-out');
  const compare = $('legend-image-compare');
  const notes = $('legend-image-notes');
  notes.textContent = '';
  const res = lastRes;
  compare.hidden = !res;
  if (!res || !cur.image) { src.textContent = ''; out.textContent = ''; return; }
  const vb = L.viewBoxOf(res.top, res.frame);
  for (const svg of [src, out]) {
    svg.textContent = '';
    svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
    svg.style.aspectRatio = `${vb.w} / ${vb.h}`;
    svg.append(el('rect', { class: 'image-2d-top', x: -res.top.width / 2, y: -res.top.depth / 2, width: res.top.width, height: res.top.depth }));
    const g = el('g', { class: 'image-2d-content' });
    svg.append(g);
    if (res.frame) {
      const [x0, y0, x1, y1] = res.frame;
      if (svg === src) {
        g.append(el('image', { href: imageHref(cur.image), x: x0, y: -y1, width: x1 - x0, height: y1 - y0, preserveAspectRatio: 'none' }));
      } else {
        const flip = el('g', { transform: 'scale(1,-1)' });
        for (const c of res.colors) flip.append(el('path', { class: 'image-2d-region', d: L.polygonsToPath(c.polygons), fill: c.color, 'fill-rule': 'evenodd' }));
        if (res.legend?.polygons?.length) {
          flip.append(el('path', {
            class: 'image-2d-region image-2d-text',
            d: L.polygonsToPath(res.legend.polygons),
            fill: res.legend.color || '#222222',
            'fill-rule': 'evenodd',
          }));
        }
        g.append(flip);
      }
      g.append(el('rect', { class: 'image-2d-frame', x: x0, y: -y1, width: x1 - x0, height: y1 - y0 }));
    }
  }
  for (const n of res.notes ?? []) { const li = document.createElement('li'); li.textContent = n; notes.append(li); }
  if (!res.frame) { const li = document.createElement('li'); li.textContent = '塗る部分が残らないため、画像の刻印は作られません'; notes.append(li); }
}

// ---------------------------------------------------------------- 大きさ (倍率) と位置

function setScaleInputs(pct) {
  $('legend-image-scale').value = String(pct);
  $('legend-image-scale-num').value = String(pct);
}

function onScale(pct) {
  const auto = lastRes?.auto_size_mm;
  const p = Math.min(150, Math.max(10, Math.round(Number(pct)) || 100));
  setScaleInputs(p);
  if (!(auto > 0) || !cur.image) return;
  const size = L.scaleToSizeMm(p, auto);
  cur.image = L.withImageSize(cur.image, size);
  apply('legend_image', cur.image);
  if (!isBothKind()) {
    apply('legend_size_mm', size);
    $('legend-size-mm').value = size ?? '';
  }
  schedule();
}

function setOffsetInputs(dx, dy) {
  $('legend-image-dx').value = String(dx);
  $('legend-image-dy').value = String(dy);
  if (!isBothKind()) {
    $('legend-dx-mm').value = String(dx);
    $('legend-dy-mm').value = String(dy);
  }
}

function setOffset(dx, dy) {
  dx = L.clampOffset(dx); dy = L.clampOffset(dy);
  if (cur.image) {
    cur.image = L.withImageOffset(cur.image, dx, dy);
    apply('legend_image', cur.image);
  }
  if (!isBothKind()) {
    apply('legend_dx_mm', dx); apply('legend_dy_mm', dy);
  }
  setOffsetInputs(dx, dy);
  schedule();
}

const offsetNow = () => {
  const p = state.keyParams[currentIndex()] ?? {};
  return imageOffsetOf(p, cur.image);
};

function setupPositionDrag() {
  const svg = $('legend-image-svg-out');
  let drag = null;
  svg.tabIndex = 0;
  svg.setAttribute('aria-label', '印刷される形。ドラッグか矢印キーで画像の位置を動かします');
  svg.addEventListener('pointerdown', (e) => {
    if (!lastRes?.frame) return;
    svg.setPointerCapture(e.pointerId);
    const r = svg.getBoundingClientRect();
    const [dx, dy] = offsetNow();
    drag = { x: e.clientX, y: e.clientY, dx, dy, k: svg.viewBox.baseVal.width / r.width };
    svg.focus();
    e.preventDefault();
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const mx = (e.clientX - drag.x) * drag.k, my = (e.clientY - drag.y) * drag.k;   // 画面の右・下が +
    // 動いている間は、図の中の画像だけ動かして見せる (形の再計算は指を離したあと)
    for (const g of document.querySelectorAll('.image-2d-content')) g.setAttribute('transform', `translate(${mx} ${my})`);
    drag.next = [drag.dx + mx, drag.dy - my];
    setOffsetInputs(L.clampOffset(drag.next[0]), L.clampOffset(drag.next[1]));
  });
  const end = () => {
    if (!drag) return;
    const next = drag.next; drag = null;
    if (next) setOffset(next[0], next[1]);
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  svg.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 1 : 0.1;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
    if (!d) return;
    e.preventDefault();
    const [dx, dy] = offsetNow();
    setOffset(dx + d[0], dy + d[1]);
  });
}

// ---------------------------------------------------------------- 画像の読み込み

async function readRaster(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('画像を読めませんでした。壊れていないか、PNG・JPG か確かめてください'); }
  const problem = L.sourceSizeProblem(bmp.width, bmp.height);
  if (problem) { bmp.close?.(); throw new Error(problem); }
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const data = ctx.getImageData(0, 0, c.width, c.height);
  bmp.close?.();
  // トリミングの図に使う縮小版
  const k = Math.min(1, 512 / Math.max(c.width, c.height));
  const t = document.createElement('canvas');
  t.width = Math.max(1, Math.round(c.width * k)); t.height = Math.max(1, Math.round(c.height * k));
  t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
  return { w: c.width, h: c.height, bytes: data.data, thumb: t.toDataURL('image/png') };
}

function rememberSource(src) {
  const id = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  sources.set(id, src);
  while (sources.size > 2) sources.delete(sources.keys().next().value);
  return id;
}

/** 画像のファイルを読み込んで、選択キーの刻印にする */
export async function importImageFile(file) {
  hideError();
  const kind = L.classifyImageFile(file);
  if (!kind) { showError(`PNG・JPG・SVG の画像を選んでください (${file?.name ?? ''})`); return; }
  if (state.selectedIndices.size === 0) { showError('キーボードの図でキーを選んでから、画像を読み込んでください'); return; }
  const maxColors = Math.min(isBothKind() ? 3 : 4, L.clampColorCount($('legend-image-colors').value));
  let res, info;
  try {
    if (kind === 'svg') {
      const svg = await file.text();
      res = await callEngine('imageSuggest', { svg, max_colors: maxColors });
      info = { name: file.name, counts: res.counts, max_colors: maxColors, bounds: res.bounds ?? null, fills: res.fills ?? null };
    } else {
      const src = await readRaster(file);
      res = await callEngine('imageSuggest', { width: src.w, height: src.h, rgba: src.bytes, max_colors: maxColors });
      info = { name: file.name, counts: res.counts, max_colors: maxColors, source: res.source, source_id: rememberSource(src), crop: null };
    }
  } catch (e) { showError(errorText(e)); return; }
  useImage(res.legend_image, info, true);
  setStatus(`${file.name} を刻印に使います`, 'ok');
  openCrop();
}

/** 画像を選択キーに入れる (画像だけのときは文字の刻印の値は外す)。fresh: 読み込み直後 (方式を埋め込みにする) */
function useImage(img, info, fresh) {
  const both = isBothKind();
  if (!both) clearTextLegend();
  activePalIdx = -1;
  cur.image = img; cur.info = info;
  apply('legend_image', img); apply('legend_image_info', info);
  if (fresh) {
    if (!both) { apply('legend_size_mm', null); $('legend-size-mm').value = ''; }
    const mode = document.querySelector('[name="legend-mode"]:checked')?.value ?? 'engrave';
    if (mode === 'engrave') document.querySelector('[name="legend-mode"][value="inlay"]')?.click();   // 色ごとの別の部品にする
  }
  setKind(both ? 'both' : 'image');
  renderControls();
  commit();
  const msg = $('legend-image-keycolors-msg');
  if (msg.classList.contains('error')) setStatus(msg.textContent, 'error');
}

function clearTextLegend() {
  apply('legend', ''); apply('legend_svg', ''); apply('legend_svg_name', '');
  legendTextInput.value = '';
  showLegendSvg({});
}

function clearImage() {
  cur.image = null; cur.info = null; lastRes = null;
  apply('legend_image', null); apply('legend_image_info', null);
  closeCrop();
  renderControls();
  schedule();
}

/** 色の数を変えて、画素・SVG から提案をやり直す (今の画像から。トリミング・細部の最小の大きさ・大きさ・位置は残す) */
async function resuggest(maxColors) {
  const img = cur.image;
  if (!img) return;
  hideError();
  let res;
  try {
    res = await callEngine('imageSuggest', img.kind === 'svg'
      ? { svg: img.svg, max_colors: maxColors }
      : { width: img.width, height: img.height, rgba: img.rgba, max_colors: maxColors });
  } catch (e) { showError(errorText(e)); return; }
  const next = preserveImageLayout(img, { ...res.legend_image, min_feature_mm: img.min_feature_mm ?? null });
  if (img.crop) next.crop = img.crop;
  cur.image = next;
  cur.info = { ...(cur.info ?? {}), counts: res.counts, max_colors: maxColors, ...(res.fills ? { fills: res.fills } : {}) };
  apply('legend_image', next); apply('legend_image_info', cur.info);
  activePalIdx = -1;
  renderPalette();
  refreshKeyColors();
  commit();
  const msg = $('legend-image-keycolors-msg');
  if (msg.classList.contains('error')) setStatus(msg.textContent, 'error');
}

// ---------------------------------------------------------------- トリミング

async function openCrop() {
  if (!cur.image) return;
  crop.open = true;
  $('legend-image-crop').hidden = false;
  $('legend-image-crop-btn').setAttribute('aria-expanded', 'true');
  const img = cur.image;
  const svg = $('legend-image-crop-svg');
  svg.textContent = '';
  crop.view = null;
  if (img.kind === 'svg') {
    // 全体 (トリミングなし) を描いて見せる
    let bounds = cur.info?.bounds;
    try {
      if (!bounds) { const s = await callEngine('imageSuggest', { svg: img.svg }); bounds = s.bounds; cur.info = { ...(cur.info ?? {}), bounds }; apply('legend_image_info', cur.info); }
      const idx = currentIndex();
      const req = buildKeycapRequest(state.keys[idx], effectiveParams(state.keys[idx], state.keyParams[idx]), request('printSettings:read'));
      const full = await callEngine('imageRegions', {
        ...req,
        legend_image: { ...req.legend_image, crop: undefined, size_mm: undefined, dx_mm: undefined, dy_mm: undefined },
        legend: '', legend_svg: '', legend_size_mm: undefined, legend_align: 'center', legend_dx_mm: 0, legend_dy_mm: 0,
      });
      if (!full.frame) throw new Error('塗る部分が残らないため、トリミングできません');
      const [x0, y0, x1, y1] = full.frame, w = x1 - x0, h = y1 - y0;
      crop.view = { aspect: w / h, bounds, kind: 'svg' };
      const g = el('g', { transform: `scale(${1000 / w} ${-1000 / w}) translate(${-x0} ${-y1})` });
      for (const c of full.colors) g.append(el('path', { d: L.polygonsToPath(c.polygons), fill: c.color, 'fill-rule': 'evenodd' }));
      svg.setAttribute('viewBox', `0 0 1000 ${1000 / crop.view.aspect}`);
      svg.append(el('rect', { class: 'image-crop-bg', x: 0, y: 0, width: 1000, height: 1000 / crop.view.aspect }), g);
    } catch (e) { showError(errorText(e)); return; }
    crop.rect = L.svgCropToRect(img.crop, bounds);
    $('legend-image-crop-note').textContent = '図の上をドラッグして、使う範囲を選びます (SVG は、選んだ範囲の中の形だけを使います)。';
  } else {
    const src = cur.info?.source_id ? sources.get(cur.info.source_id) : null;
    const href = src ? src.thumb : imageHref(img);
    const w = src ? src.w : img.width, h = src ? src.h : img.height;
    crop.view = { aspect: w / h, kind: 'raster', src };
    svg.setAttribute('viewBox', `0 0 1000 ${1000 / crop.view.aspect}`);
    svg.append(el('rect', { class: 'image-crop-bg', x: 0, y: 0, width: 1000, height: 1000 / crop.view.aspect }),
      el('image', { href, x: 0, y: 0, width: 1000, height: 1000 / crop.view.aspect, preserveAspectRatio: 'none' }));
    crop.rect = src ? (cur.info?.crop ? [...cur.info.crop] : [...L.FULL_RECT]) : [...L.FULL_RECT];
    $('legend-image-crop-note').textContent = src
      ? `読み込んだ画像 (${src.w}×${src.h} 画素) から切り出します。図の上をドラッグして、使う範囲を選びます。`
      : '元の画像がありません (保存したプロジェクトを開いたため)。保存されている画素から切り出すので、解像度は下がります。';
  }
  drawCrop();
}

function closeCrop() {
  crop.open = false; crop.view = null;
  $('legend-image-crop').hidden = true;
  $('legend-image-crop-btn').setAttribute('aria-expanded', 'false');
}

function drawCrop() {
  const svg = $('legend-image-crop-svg');
  if (!crop.view) return;
  svg.querySelectorAll('.crop-ui').forEach((n) => n.remove());
  const W = 1000, H = 1000 / crop.view.aspect;
  const [u0, v0, u1, v1] = crop.rect;
  const x0 = u0 * W, y0 = v0 * H, x1 = u1 * W, y1 = v1 * H;
  svg.append(el('path', { class: 'crop-ui image-crop-dim', 'fill-rule': 'evenodd', d: `M0 0H${W}V${H}H0Z M${x0} ${y0}V${y1}H${x1}V${y0}Z` }));
  svg.append(el('rect', { class: 'crop-ui image-crop-rect', x: x0, y: y0, width: x1 - x0, height: y1 - y0 }));
  for (const [cx, cy] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
    svg.append(el('rect', { class: 'crop-ui image-crop-handle', x: cx - 9, y: cy - 9, width: 18, height: 18 }));
  }
  const pc = (v) => String(Math.round(v * 100));
  const set = (id, v) => { const i = $(id); if (document.activeElement !== i) i.value = v; };
  set('crop-x', pc(u0)); set('crop-y', pc(v0)); set('crop-w', pc(u1 - u0)); set('crop-h', pc(v1 - v0));
}

function setRect(r, fixed = null) {
  let n = L.normalizeRect(r);
  if (crop.square && crop.view) n = L.normalizeRect(L.squareRect(n, crop.view.aspect, fixed ?? [n[0], n[1]]));
  crop.rect = n;
  drawCrop();
}

function setupCrop() {
  const svg = $('legend-image-crop-svg');
  let drag = null;
  const pt = (e) => {
    const r = svg.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  svg.addEventListener('pointerdown', (e) => {
    if (!crop.view) return;
    svg.setPointerCapture(e.pointerId);
    const [u, v] = pt(e);
    const r = crop.rect;
    const tol = 0.035;
    const corners = [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]];
    const hit = corners.findIndex(([cu, cv]) => Math.abs(cu - u) < tol && Math.abs(cv - v) < tol * crop.view.aspect);
    if (hit >= 0) drag = { mode: 'resize', fixed: corners[(hit + 2) % 4] };
    else if (u > r[0] && u < r[2] && v > r[1] && v < r[3] && !L.isFullRect(r)) drag = { mode: 'move', start: [u, v], rect: [...r] };
    else drag = { mode: 'new', start: [u, v] };
    $('legend-image-crop-stage').focus();
    e.preventDefault();
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const [u, v] = pt(e);
    if (drag.mode === 'move') setRect(L.moveRect(drag.rect, u - drag.start[0], v - drag.start[1]));
    else if (drag.mode === 'resize') setRect([drag.fixed[0], drag.fixed[1], u, v], drag.fixed);
    else setRect([drag.start[0], drag.start[1], u, v], drag.start);
  });
  const end = () => { drag = null; };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  $('legend-image-crop-stage').addEventListener('keydown', (e) => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!d) return;
    e.preventDefault();
    const s = 0.01, r = crop.rect;
    if (e.shiftKey) setRect([r[0], r[1], r[2] + d[0] * s, r[3] + d[1] * s], [r[0], r[1]]);
    else setRect(L.moveRect(r, d[0] * s, d[1] * s));
  });
  const fields = () => {
    const f = (id) => (parseFloat($(id).value) || 0) / 100;
    const x = f('crop-x'), y = f('crop-y');
    setRect([x, y, x + f('crop-w'), y + f('crop-h')], [x, y]);
  };
  for (const id of ['crop-x', 'crop-y', 'crop-w', 'crop-h']) $(id).addEventListener('change', fields);
  $('crop-square').addEventListener('change', () => { crop.square = $('crop-square').checked; setRect(crop.rect, [crop.rect[0], crop.rect[1]]); });
  $('legend-image-crop-btn').addEventListener('click', () => (crop.open ? closeCrop() : openCrop()));
  $('crop-close').addEventListener('click', closeCrop);
  $('crop-reset').addEventListener('click', () => setRect([...L.FULL_RECT]));
  $('crop-apply').addEventListener('click', applyCrop);
}

async function applyCrop() {
  const img = cur.image;
  if (!img || !crop.view) return;
  hideError();
  const r = crop.rect;
  if (img.kind === 'svg') {
    const c = L.rectToSvgCrop(r, cur.info?.bounds);
    const next = { ...img };
    if (c) next.crop = c; else delete next.crop;
    cur.image = next;
    apply('legend_image', next);
    closeCrop(); renderControls(); commit();
    return;
  }
  const src = cur.info?.source_id ? sources.get(cur.info.source_id) : null;
  const W = src ? src.w : img.width, H = src ? src.h : img.height;
  const box = L.rectToPixels(r, W, H);
  const bytes = src ? src.bytes : atobBytes(img.rgba);
  const sub = L.cropRgba(bytes, W, H, box);
  let res;
  try {
    res = await callEngine('imageSuggest', { width: box.w, height: box.h, rgba: sub, max_colors: L.clampColorCount($('legend-image-colors').value) });
  } catch (e) { showError(errorText(e)); return; }
  const next = preserveImageLayout(img, { ...res.legend_image, min_feature_mm: img.min_feature_mm ?? null });
  cur.image = next;
  cur.info = { ...(cur.info ?? {}), counts: res.counts, crop: src ? (L.isFullRect(r) ? null : r) : L.composeRect(cur.info?.crop, r), crop_lowres: !src && !L.isFullRect(r) };
  apply('legend_image', next); apply('legend_image_info', cur.info);
  closeCrop(); renderControls(); commit();
}

// ---------------------------------------------------------------- 取り付け

/** @param applyFn (key, value) => void 選択中のキーに 1 項目を反映する  @param scheduleFn プレビューの更新を予約する */
export function setupLegendImage(applyFn, scheduleFn) {
  apply = applyFn; schedule = scheduleFn;
  const details = $('legend-details');

  document.querySelectorAll('[name="legend-kind"]').forEach((r) => r.addEventListener('change', () => {
    if (!r.checked) return;
    if (r.value === 'image') {
      setKind('image');
      if (state.selectedIndices.size > 0) { clearTextLegend(); schedule(); }
    } else if (r.value === 'both') {
      const wasImage = details.dataset.kind === 'image';
      setKind('both');
      if (state.selectedIndices.size > 0) {
        const idx = currentIndex();
        const p = state.keyParams[idx] ?? {};
        if (wasImage && cur.image) {
          let nextImg = cur.image;
          if (nextImg.size_mm == null && p.legend_size_mm != null) nextImg = L.withImageSize(nextImg, p.legend_size_mm);
          if (nextImg.dx_mm == null && nextImg.dy_mm == null && (p.legend_dx_mm || p.legend_dy_mm)) {
            nextImg = L.withImageOffset(nextImg, p.legend_dx_mm ?? 0, p.legend_dy_mm ?? 0);
          }
          cur.image = nextImg;
          apply('legend_image', cur.image);
          apply('legend_size_mm', null); $('legend-size-mm').value = '';
          apply('legend_dx_mm', 0); $('legend-dx-mm').value = '0';
          apply('legend_dy_mm', 0); $('legend-dy-mm').value = '0';
        }
        if (!legendTextInput.value && !(p.legend_svg ?? '').trim()) {
          const auto = autoLegend(state.keys[idx]?.label, getSpecialStyle());
          if (auto) {
            legendTextInput.value = auto;
            apply('legend', auto);
          }
        }
        const mode = document.querySelector('[name="legend-mode"]:checked')?.value ?? 'engrave';
        if (mode === 'engrave') document.querySelector('[name="legend-mode"][value="inlay"]')?.click();
        if (cur.image && L.paintedCount(cur.image) >= 3) {
          $('legend-image-colors').value = '3';
          resuggest(3);
          return;
        }
        if (!cur.image && $('legend-image-colors').value === '4') {
          $('legend-image-colors').value = '3';
        }
        renderControls();
        commit();
      }
    } else {
      setKind('text');
      if (cur.image) clearImage();
    }
  }));

  const file = $('legend-image-file');
  $('legend-image-pick').addEventListener('click', () => file.click());
  file.addEventListener('change', () => { const f = file.files[0]; file.value = ''; if (f) importImageFile(f); });
  $('legend-image-clear').addEventListener('click', clearImage);

  // ドラッグ＆ドロップ (刻印の欄に画像を落とす)
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  for (const t of ['dragenter', 'dragover']) details.addEventListener(t, (e) => { if (!hasFiles(e)) return; e.preventDefault(); details.classList.add('drag-over'); });
  details.addEventListener('dragleave', (e) => { if (!details.contains(e.relatedTarget)) details.classList.remove('drag-over'); });
  details.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    details.classList.remove('drag-over');
    const f = e.dataTransfer.files[0];
    if (f) { if (details.dataset.kind === 'text') setKind('image'); importImageFile(f); }
  });

  $('legend-image-colors').addEventListener('change', () => {
    const n = L.clampColorCount($('legend-image-colors').value);
    $('legend-image-colors').value = String(n);
    resuggest(n);
  });
  $('legend-image-minfeat').addEventListener('input', () => {
    const v = Math.round(parseFloat($('legend-image-minfeat').value) * 100) / 100;
    $('legend-image-minfeat-val').textContent = v.toFixed(2);
    if (!cur.image) return;
    cur.image = L.withMinFeature(cur.image, v);
    commit();
  });

  $('legend-image-scale').addEventListener('input', () => onScale($('legend-image-scale').value));
  $('legend-image-scale-num').addEventListener('change', () => onScale($('legend-image-scale-num').value));
  for (const [id, axis] of [['legend-image-dx', 0], ['legend-image-dy', 1]]) {
    $(id).addEventListener('input', () => {
      const v = parseFloat($(id).value);
      if (!Number.isFinite(v)) return;
      const cur2 = offsetNow();
      cur2[axis] = v;
      setOffset(cur2[0], cur2[1]);
    });
  }
  $('legend-image-center').addEventListener('click', () => {
    if (!isBothKind()) {
      const c = document.querySelector('[name="legend-align"][value="center"]');
      if (c) c.checked = true;
      apply('legend_align', 'center');
    }
    setOffset(0, 0);
  });
  setupPositionDrag();
  setupCrop();

  on('preview:schedule', () => { if (cur.image) { scheduleRegions(); refreshKeyColors(); } });
  on('pitch:changed', () => { if (cur.image) scheduleRegions(); });
}

/** テスト用: 今の画像の状態 */
export const _imageState = () => ({ image: cur.image, info: cur.info, rect: crop.rect });
