/** 積層ピッチ: 入力の検査・初期値と、出力のときだけ値を積層ピッチの倍数にそろえる処理
 *  (純粋関数。DOM に触らない)。プレビューの値と、キーごとに保存した値は変えない。 */

export const LAYER_MIN = 0.02;   // エンジン (engine/export/plates.js) の layer_height_mm の範囲と同じ (旧 archive/backend/api/schemas.py と同じ)
export const LAYER_MAX = 0.6;

/** printer_type ごとの初期値: FDM 0.2 / SLA 0.05 */
export function defaultLayerHeight(printerType) {
  return printerType === 'sla' ? 0.05 : 0.2;
}

/** 範囲の中の数なら数、そうでなければ null。 */
export function parseLayerHeight(v) {
  const n = v == null || v === '' ? NaN : Number(v);
  return Number.isFinite(n) && n >= LAYER_MIN - 1e-9 && n <= LAYER_MAX + 1e-9 ? n : null;
}

/** 保存した値 (localStorage の文字列。なし・壊れた値は null) があればそれを、なければ printer_type の初期値。 */
export function initialLayerHeight(saved, printerType) {
  return parseLayerHeight(saved) ?? defaultLayerHeight(printerType);
}

const EPS = 1e-9;
const round4 = (v) => Number(v.toFixed(4));

/**
 * v を pitch の倍数にそろえる。四捨五入で 0 にならない (最低 1 層)。
 * [min, max] からはみ出すときは、範囲の中で一番近い倍数にする。範囲の中に倍数がなければ元の値のまま。
 * v が 0 のとき (ホーミングの 0 など) は 0 のまま。負の値は絶対値でそろえる。
 */
export function alignToPitch(v, pitch, min, max) {
  if (!Number.isFinite(v) || !(pitch > 0) || Math.abs(v) < EPS) return v;
  const sign = v < 0 ? -1 : 1;
  const a = Math.abs(v);
  const lo = sign > 0 ? Math.max(min, 0) : Math.max(-max, 0);
  const hi = sign > 0 ? max : -min;
  const nLo = Math.max(1, Math.ceil(lo / pitch - EPS));
  const nHi = Math.floor(hi / pitch + EPS);
  if (nHi < nLo) return v;
  const n = Math.min(nHi, Math.max(nLo, Math.round(a / pitch + EPS)));
  return sign * round4(n * pitch);
}

/** 刻印があるか (文字か SVG) */
const hasLegend = (r) => !!(r.legend && String(r.legend).length) || !!(r.legend_svg && String(r.legend_svg).length);

/**
 * そろえる値。min / max はエンジンの検査 (engine/export/plates.js。旧 archive/backend/api/schemas.py と同じ) の範囲。
 * when: その値が形に効くときだけそろえる (効かない値は変えない)。
 */
export const ALIGN_FIELDS = [
  { field: 'legend_depth', label: '刻印の深さ', min: 0.1, max: 1.0,
    when: (r) => hasLegend(r) && r.legend_mode !== 'raised' },
  { field: 'legend_raise_mm', label: '浮き出しの高さ', min: 0.2, max: 1.0,
    when: (r) => hasLegend(r) && r.legend_mode === 'raised' },
  { field: 'top_thickness', label: '天面の厚み', min: 0.8, max: 15.0, when: () => true },
  { field: 'convex_height', label: '凸の高さ', min: 0.2, max: 1.0,
    when: (r) => r.dish_type !== 'none' && r.dish_shape === 'convex' },
  { field: 'homing_height', label: 'ホーミングの高さ', min: -1.5, max: 1.5,
    when: (r) => r.homing_type && r.homing_type !== 'none' },
];

/** KeycapRequest を積層ピッチにそろえた写し {req, changes:[{field,label,from,to}]}。元の req は変えない。 */
export function alignRequest(req, pitch) {
  const out = { ...req };
  const changes = [];
  for (const f of ALIGN_FIELDS) {
    const from = req[f.field];
    if (typeof from !== 'number' || !f.when(req)) continue;
    const to = alignToPitch(from, pitch, f.min, f.max);
    if (Math.abs(to - from) > 1e-6) {
      out[f.field] = to;
      changes.push({ field: f.field, label: f.label, from, to });
    }
  }
  return { req: out, changes };
}

/** 複数キー分の変更を、同じものをまとめて短い文にする。例: 「刻印の深さ 0.3 → 0.4mm、天面の厚み 1.25 → 1.2mm」。変更なしは ''。 */
export function summarizeChanges(changes) {
  const byField = new Map();
  for (const c of changes) {
    const pair = `${+c.from.toFixed(4)} → ${+c.to.toFixed(4)}`;
    if (!byField.has(c.field)) byField.set(c.field, { label: c.label, pairs: [] });
    const e = byField.get(c.field);
    if (!e.pairs.includes(pair)) e.pairs.push(pair);
  }
  return [...byField.values()].map(e => {
    const shown = e.pairs.slice(0, 3).join('、') + (e.pairs.length > 3 ? ` ほか ${e.pairs.length - 3} 通り` : '');
    return `${e.label} ${shown}mm`;
  }).join('、');
}
