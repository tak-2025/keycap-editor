/** 印刷の目安 (時間・材料) を出力のモーダルに出す。計算はエンジン (engine/export/estimate.js。旧 POST /api/print/estimate)。
 *  ここには、表示の文字列と、要求の組み立て、前提の保存 (localStorage) を置く。文字列と要求は純粋関数。 */

export const ASSUMPTIONS_KEY = 'keycap.estimateAssumptions';
export const DEFAULT_ASSUMPTIONS = { perimeters: 2, infill_pct: 15, outer_speed: 60, infill_speed: 100 };
const LIMITS = { perimeters: [1, 10, true], infill_pct: [0, 100, false], outer_speed: [5, 500, false], infill_speed: [5, 500, false] };

/** 秒 -> 「約 3 時間 20 分」「約 8 分」「1 分未満」「約 2 日 3 時間」 */
export function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '';
  const min = Math.round(sec / 60);
  if (min < 1) return '1 分未満';
  if (min < 60) return `約 ${min} 分`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h < 24) return m ? `約 ${h} 時間 ${m} 分` : `約 ${h} 時間`;
  const d = Math.floor(h / 24), hh = h % 24;
  return hh ? `約 ${d} 日 ${hh} 時間` : `約 ${d} 日`;
}

const round3 = (v) => (v >= 10 ? Math.round(v) : v >= 1 ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100);

/** g -> 「約 42 g」(10 g 未満は小数 1 桁、1 g 未満は 2 桁) */
export function formatGrams(g) {
  if (!Number.isFinite(g) || g < 0) return '';
  return `約 ${round3(g)} g`;
}

/** m -> 「14 m」「3.5 m」「0.33 m」 */
export function formatMeters(m) {
  if (!Number.isFinite(m) || m < 0) return '';
  return `${round3(m)} m`;
}

/** エンジンの返事 -> 「印刷の目安：約 3 時間 20 分、材料 約 42 g（14 m）」 */
export function formatEstimate(r) {
  if (!r || !Number.isFinite(r.seconds)) return '';
  const len = r.filament_m != null ? `（${formatMeters(r.filament_m)}）` : '';
  const plates = r.plate_count > 1 ? `（${r.plate_count} 回に分けて印刷）` : '';
  return `印刷の目安：${formatDuration(r.seconds)}${plates}、材料 ${formatGrams(r.grams)}${len}`;
}

/** 保存した前提 (壊れていたら既定値)。範囲外は既定値に戻す。 */
export function sanitizeAssumptions(raw) {
  const out = { ...DEFAULT_ASSUMPTIONS };
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, [lo, hi, int]] of Object.entries(LIMITS)) {
    const v = Number(raw[k]);
    if (Number.isFinite(v) && v >= lo && v <= hi && (!int || Number.isInteger(v))) out[k] = v;
  }
  return out;
}

export function loadAssumptions(storage = globalThis.localStorage) {
  try { return sanitizeAssumptions(JSON.parse(storage.getItem(ASSUMPTIONS_KEY))); } catch { return { ...DEFAULT_ASSUMPTIONS }; }
}
export function saveAssumptions(a, storage = globalThis.localStorage) {
  try { storage.setItem(ASSUMPTIONS_KEY, JSON.stringify(sanitizeAssumptions(a))); } catch { /* 保存できなくても動く */ }
}

/** まとめ方 ('per-key' | 'single' | 'plates') -> エンジンの group */
export const GROUPS = { 'per-key': 'each', single: 'one', plates: 'plates' };

/**
 * 要求の本体。keys = [{key_id, params, count?}]。積層ピッチが無効、キーが無ければ null。
 * o = { keys, bundle, printerType, layerHeight, tilt, area:{x,y,z}, margin, gap, rotate, assumptions }
 */
export function buildEstimateBody(o) {
  if (!o.keys?.length || !(o.layerHeight > 0)) return null;
  const a = sanitizeAssumptions(o.assumptions);
  return {
    keys: o.keys,
    group: GROUPS[o.bundle] ?? 'one',
    printer_type: o.printerType === 'sla' ? 'sla' : 'fdm',
    layer_height_mm: o.layerHeight,
    tilt_deg: o.tilt ?? 0,
    bed_x_mm: o.area.x, bed_y_mm: o.area.y, bed_z_mm: o.area.z,
    margin_mm: o.margin ?? 5, gap_mm: o.gap ?? 3, allow_rotate: !!o.rotate,
    ...a,
  };
}

// --- 画面 (DOM があるときだけ使う) ---------------------------------------------------

let timer = null, seq = 0, abort = null;
const el = (id) => document.getElementById(id);

function show(text, isError = false) {
  const box = el('ex-estimate-text');
  if (!box) return;
  box.textContent = text;
  box.classList.toggle('is-error', isError);
}

/** 今の出力の条件で、少し待ってから計算し直す。build は buildEstimateBody の引数 (assumptions 以外) を返す (null なら出さない)。 */
export function scheduleEstimate(build, delay = 500) {
  clearTimeout(timer);
  seq++;
  abort?.abort();
  const wrap = el('ex-estimate');
  if (!wrap || el('print-layout-modal')?.classList.contains('hidden')) return;
  let input = null;
  try { input = build(); } catch { input = null; }
  const body = input && buildEstimateBody({ ...input, assumptions: loadAssumptions() });
  wrap.classList.toggle('hidden', !body);
  if (!body) return;
  show('印刷の目安を計算中…');
  const mine = seq;
  timer = setTimeout(async () => {
    abort = new AbortController();
    const { runEngine, errorText } = await import('../../core/api.js');   // 純粋関数のテスト (node) で Worker が要らないように、ここで読む
    try {
      const r = await runEngine('estimate', body, { signal: abort.signal });
      if (mine === seq) show(formatEstimate(r));
    } catch (err) {
      if (err.name !== 'AbortError' && mine === seq) show(`印刷の目安を出せません: ${errorText(err)}`, true);
    }
  }, delay);
}

/** 前提の欄 (折りたたみ) を初期化。値が変わったら onChange (再計算)。 */
export function initEstimateSettings(onChange) {
  const ids = { perimeters: 'et-perimeters', infill_pct: 'et-infill', outer_speed: 'et-outer', infill_speed: 'et-inner' };
  const a = loadAssumptions();
  for (const [k, id] of Object.entries(ids)) {
    const input = el(id);
    if (!input) continue;
    input.value = String(a[k]);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      const next = sanitizeAssumptions({ ...loadAssumptions(), [k]: v });
      input.classList.toggle('invalid', next[k] !== v);
      saveAssumptions(next);
      onChange();
    });
  }
}
