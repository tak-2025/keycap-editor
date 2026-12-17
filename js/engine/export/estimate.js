// 印刷時間と材料の目安 (3D プリンター用)。形 (メッシュ) から、体積・表面積・高さ・1 層目の面積を求めて概算する。
// 旧 archive/backend/export/estimate.py と api/routes/print_estimate.py (要求の検査とまとめ方) の移植。式・前提・丸めは旧版と同じ。
//
// スライサーの代わりではない (サポート・ブリッジ・加減速は見ない)。
//   shapeMetrics(verts, tiltDeg)       : 平坦な頂点の配列 (3 頂点 x 3 成分で 1 三角形) -> ShapeMetrics
//   estimatePrint(groups, settings)    : プレート (または 1 個ずつの印刷) ごとの ShapeMetrics の配列 -> 合計と内訳
//   normalizeEstimateRequest(body)     : 旧 POST /api/print/estimate の本文の検査と既定値 (EstimateRequest)
//   estimateGroups(expanded, metrics, req, planFn) : まとめ方 (each / one / plates) で groups を作る
import { pyFixed } from './plates.js';
import { ParamsError } from '../domain/params.js';
import { LAYER_HEIGHT_MIN, LAYER_HEIGHT_MAX } from './plates.js';

export const FIRST_LAYER_BAND_MM = 0.2;   // 1 層目の面積: 最下面からこの高さ以内の面
export const FILAMENT_DIAMETER_MM = 1.75;

/** EstimateSettings の既定値 (旧版と同じ順・同じ名前。応答の assumptions にそのまま入る) */
export const ESTIMATE_DEFAULTS = Object.freeze({
  printer_type: 'fdm',          // fdm | sla
  layer_height_mm: 0.2,
  tilt_deg: 0.0,
  // FDM
  perimeters: 2,                // 外周の本数
  infill_pct: 15.0,             // 充填率 (%)
  outer_speed: 60.0,            // 外周 mm/s
  infill_speed: 100.0,          // 充填 mm/s
  nozzle_mm: 0.4,
  accel_factor: 0.6,            // 加減速・角で実際の速度が出ない分 (0〜1)
  layer_overhead_s: 3.0,        // 1 層ごとの固定時間 (リトラクト・Z 移動・ファン待ち) 1 プレート 1 層あたり
  travel_s: 0.5,                // 同じ層で、キー 1 個ぶん増える移動 (秒)
  plate_setup_s: 150.0,         // プレート 1 枚ごとの固定時間 (1 層目の低速・パージなど)
  density_g_cm3: 1.24,          // PLA
  // SLA
  exposure_s: 2.5,
  lift_s: 5.0,
  bottom_layers: 5,
  bottom_exposure_s: 25.0,
  resin_density_g_cm3: 1.1,
});

// Python の round(x, n) (浮動小数の値そのものを 10 進で丸める。ちょうど真ん中は偶数側)
const pyRound = (x, n) => Number(pyFixed(x, n));

/**
 * verts = 平坦な頂点の配列 (Float32Array など。三角形ごとに 9 個)。
 * 体積 (符号つき四面体の和)、表面積、傾けたときの Z の高さ、1 層目の面積 (底面への投影面積)。
 * 傾斜は X 軸まわり (最低点を z=0 に置く。高さは傾けたあとの Z の幅)。
 */
export function shapeMetrics(verts, tiltDeg = 0.0) {
  const n = Math.floor(verts.length / 9);
  const t = tiltDeg * Math.PI / 180;
  const st = Math.sin(t), ct = Math.cos(t);
  let vol6 = 0, area = 0, low = Infinity, high = -Infinity;
  const zmax = new Float64Array(n), proj = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 9;
    const ax = verts[o], ay = verts[o + 1], az = verts[o + 2];
    const bx = verts[o + 3], by = verts[o + 4], bz = verts[o + 5];
    const cx = verts[o + 6], cy = verts[o + 7], cz = verts[o + 8];
    // a . (b x c)
    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    area += 0.5 * Math.hypot(nx, ny, nz);
    const za = ay * st + az * ct, zb = by * st + bz * ct, zc = cy * st + cz * ct;
    const lo = Math.min(za, zb, zc), hi = Math.max(za, zb, zc);
    if (lo < low) low = lo;
    if (hi > high) high = hi;
    zmax[i] = hi;
    proj[i] = Math.abs(0.5 * (ny * st + nz * ct));   // 面積 x |法線の z| = 底面への投影面積
  }
  let first = 0;
  for (let i = 0; i < n; i++) if (zmax[i] <= low + FIRST_LAYER_BAND_MM) first += proj[i];
  if (!n) { low = 0; high = 0; }
  return { volume_mm3: Math.abs(vol6) / 6.0, area_mm2: area, height_mm: high - low, first_layer_area_mm2: first };
}

/**
 * 1 個ぶんの FDM の押し出し量 (mm³) と押し出し時間 (秒)。
 *   外周の体積   shell  = min(体積, 表面積 x 外周の本数 x ノズル径)   (薄い壁は体積が上限)
 *   充填の体積   infill = (体積 - shell) x 充填率
 *   押し出し時間 t = (shell / (外周速度 x ノズル径 x 積層ピッチ) + infill / (充填速度 x ノズル径 x 積層ピッチ)) / accel_factor
 */
export function fdmExtrusion(m, s) {
  const lh = s.layer_height_mm;
  const shell = Math.min(m.volume_mm3, m.area_mm2 * s.perimeters * s.nozzle_mm);
  const infill = (m.volume_mm3 - shell) * s.infill_pct / 100.0;
  const qOut = s.outer_speed * s.nozzle_mm * lh;
  const qIn = s.infill_speed * s.nozzle_mm * lh;
  const t = (shell / qOut + infill / qIn) / Math.max(s.accel_factor, 0.05);
  return { used_mm3: shell + infill, extrude_s: t };
}

const layersOf = (h, lh) => Math.max(1, Math.ceil(h / lh - 1e-9));

/**
 * 1 枚のプレートに group の形をまとめて刷るときの時間 (秒)・材料 (mm³)。
 * FDM: 押し出し時間の合計 + 層の数 x layer_overhead_s + 各キーの層の数 x travel_s + plate_setup_s
 * SLA: 層の数 x (露光 + 持ち上げ) + 底の層の増分。層の数は一番高いキーで決まり、個数に関係しない。
 */
export function plateTime(group, s) {
  const lh = s.layer_height_mm;
  const hmax = Math.max(...group.map((m) => m.height_mm));
  const layers = layersOf(hmax, lh);
  const volume = group.reduce((a, m) => a + m.volume_mm3, 0);
  if (s.printer_type === 'sla') {
    const bottom = Math.min(s.bottom_layers, layers);
    const t = layers * (s.exposure_s + s.lift_s) + bottom * (s.bottom_exposure_s - s.exposure_s);
    return { seconds: t, layers, height_mm: hmax, volume_mm3: volume, used_mm3: volume };
  }
  let used = 0, extrude = 0, travel = 0;
  for (const m of group) {
    const e = fdmExtrusion(m, s);
    used += e.used_mm3;
    extrude += e.extrude_s;
    travel += layersOf(m.height_mm, lh) * s.travel_s;
  }
  const t = extrude + layers * s.layer_overhead_s + travel + s.plate_setup_s;
  return { seconds: t, layers, height_mm: hmax, volume_mm3: volume, used_mm3: used };
}

/** groups = プレート (または 1 個ずつの印刷) ごとの ShapeMetrics の配列。合計と内訳を返す。settings は ESTIMATE_DEFAULTS の一部 */
export function estimatePrint(groups, settings = {}) {
  const s = { ...ESTIMATE_DEFAULTS, ...settings };
  const sla = s.printer_type === 'sla';
  const plates = groups.map((g) => {
    const p = plateTime(g, s);
    const grams = p.used_mm3 / 1000.0 * (sla ? s.resin_density_g_cm3 : s.density_g_cm3);
    const lengthM = sla ? null : p.used_mm3 / (Math.PI * (FILAMENT_DIAMETER_MM / 2) ** 2) / 1000.0;
    return {
      keys: g.length, seconds: pyRound(p.seconds, 1), layers: p.layers,
      height_mm: pyRound(p.height_mm, 2), volume_mm3: pyRound(p.volume_mm3, 1),
      grams: pyRound(grams, 2), filament_m: lengthM === null ? null : pyRound(lengthM, 3),
    };
  });
  return {
    seconds: pyRound(plates.reduce((a, p) => a + p.seconds, 0), 1),
    grams: pyRound(plates.reduce((a, p) => a + p.grams, 0), 2),
    filament_m: sla ? null : pyRound(plates.reduce((a, p) => a + p.filament_m, 0), 3),
    plate_count: plates.length,
    plates,
    assumptions: { ...s },
  };
}

// ---- 要求の検査 (旧 EstimateRequest) ----

const FIELDS = {
  group: { lit: ['each', 'one', 'plates'], def: 'one' },
  printer_type: { lit: ['fdm', 'sla'], def: 'fdm' },
  layer_height_mm: { ge: LAYER_HEIGHT_MIN, le: LAYER_HEIGHT_MAX, def: 0.2 },
  tilt_deg: { ge: 0.0, le: 180.0, def: 0.0 },
  bed_x_mm: { ge: 50.0, le: 600.0, def: 180.0 },
  bed_y_mm: { ge: 50.0, le: 600.0, def: 180.0 },
  bed_z_mm: { ge: 50.0, le: 600.0, def: 180.0 },
  margin_mm: { ge: 0.0, le: 50.0, def: 5.0 },
  gap_mm: { ge: 0.0, le: 20.0, def: 3.0 },
  allow_rotate: { bool: true, def: false },
  perimeters: { ge: 1, le: 10, int: true, def: 2 },
  infill_pct: { ge: 0.0, le: 100.0, def: 15.0 },
  outer_speed: { ge: 5.0, le: 500.0, def: 60.0 },
  infill_speed: { ge: 5.0, le: 500.0, def: 100.0 },
  density_g_cm3: { ge: 0.5, le: 3.0, def: 1.24 },
  exposure_s: { ge: 0.1, le: 60.0, def: 2.5 },
  lift_s: { ge: 0.0, le: 60.0, def: 5.0 },
};

/** 本文の検査 (keys 以外)。範囲外は ParamsError (旧版の 422 と同じ扱い)。keys は 1〜200 個 */
export function normalizeEstimateRequest(body = {}) {
  const out = {};
  const errors = [];
  const keys = body.keys;
  if (!Array.isArray(keys) || keys.length < 1) errors.push({ field: 'keys', type: 'too_short', msg: 'List should have at least 1 item after validation, not 0' });
  else if (keys.length > 200) errors.push({ field: 'keys', type: 'too_long', msg: 'List should have at most 200 items after validation' });
  for (const [k, f] of Object.entries(FIELDS)) {
    const v = body[k];
    if (v === undefined || v === null) { out[k] = f.def; continue; }
    if (f.lit) {
      if (f.lit.includes(v)) out[k] = v;
      else errors.push({ field: k, type: 'literal_error', msg: `Input should be ${f.lit.map((x) => `'${x}'`).join(' or ')}` });
    } else if (f.bool) {
      out[k] = !!v;
    } else {
      const n = Number(v);
      if (typeof v === 'boolean' || !Number.isFinite(n)) errors.push({ field: k, type: 'float_type', msg: 'Input should be a valid number' });
      else if (f.int && !Number.isInteger(n)) errors.push({ field: k, type: 'int_from_float', msg: 'Input should be a valid integer' });
      else if (n < f.ge) errors.push({ field: k, type: 'greater_than_equal', msg: `Input should be greater than or equal to ${f.ge}` });
      else if (n > f.le) errors.push({ field: k, type: 'less_than_equal', msg: `Input should be less than or equal to ${f.le}` });
      else out[k] = n;
    }
  }
  if (errors.length) throw new ParamsError(errors);
  out.keys = keys;
  return out;
}

/** 要求 -> estimatePrint の settings (旧 EstimateSettings(...))。傾斜は 0.001 度以下なら 0 */
export function estimateSettings(req) {
  const tilt = req.tilt_deg > 0.001 ? req.tilt_deg : 0.0;
  return {
    ...ESTIMATE_DEFAULTS,
    printer_type: req.printer_type, layer_height_mm: req.layer_height_mm, tilt_deg: tilt,
    perimeters: req.perimeters, infill_pct: req.infill_pct, outer_speed: req.outer_speed,
    infill_speed: req.infill_speed, density_g_cm3: req.density_g_cm3,
    exposure_s: req.exposure_s, lift_s: req.lift_s,
  };
}

/**
 * まとめ方で groups を作る。metrics = 個数ぶん並べたキーごとの ShapeMetrics、
 * plan = group が plates のときだけ使う配置 (planPlates の戻り値)。
 */
export function estimateGroups(metrics, group, plan = null) {
  if (group === 'each') return metrics.map((m) => [m]);
  if (group === 'one') return [metrics];
  return plan.plates.map((pl) => pl.keys.map((k) => metrics[k.index]));
}
