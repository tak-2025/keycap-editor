/**
 * 寸法の一覧 (mm)。プレビューの寸法線と表が使う。archive/backend/geometry/dims.py の移植。
 * 実測 (生成したメッシュの外接箱) : 底面の幅・奥行き、最高点、全高、ステムの突き出し。
 * パラメータからの計算 : 天面・台座・内側・ステムの穴の寸法 (傾斜やディッシュは考えない基準の値)。
 */
import {
  keyWidthMm, keyDepthMm, topWidthMm, topDepthMm, topCxMm, topCyMm, isStepped, outlineSpec,
  ringActive, ringArc, ringNeckD, ringBarbD, ringBarbTopZ, ringNeckZ, ringGrooveZc, ringGrooveR, ringUpperD,
  upperBaseWMm, upperBaseDMm, effectiveStemDepth,
} from '../domain/params.js';
import { cavityCeilingZ } from '../layout/cavity.js';
import { insetExtent } from './shapes.js';
import { ROOF_MM, MIN_BASE_CAVITY, baseCavityOk } from './body.js';
import {
  ALPS_HOUSING_D, ALPS_HOUSING_W, ALPS_NOTCH_D, ALPS_NOTCH_W, CHOC_V1_HOUSING_D, CHOC_V1_HOUSING_W,
  CHOC_V1_PIN_RADIUS, CHOC_V1_PIN_SPACING, crossDims,
} from './stem.js';

/** Python の round(v, 2) (2 進の値で偶数丸め) */
function r2(v) {
  if (v === null || v === undefined) return null;
  const x = Number(v);
  const s = x * 100;
  const fl = Math.floor(s);
  const diff = s - fl;
  let k;
  if (Math.abs(diff - 0.5) < 1e-9 && Number((fl + 0.5) / 100) === x) k = fl % 2 === 0 ? fl : fl + 1;
  else k = Math.round(s);
  return k / 100 + 0;
}

function mapR(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[k] = typeof v === 'string' ? v : r2(v);
  return out;
}

function stemDims(p, protrusion) {
  const t = p.stem_type, tol = p.tolerance;
  if (t === 'none') return null;
  const out = { hole_depth: effectiveStemDepth(p), protrusion };
  if (t === 'mx' || t === 'choc_v2') {
    const cd = crossDims(t);
    const span = cd.size + tol;
    let housingD = p.mx_housing_d;
    if ((housingD - span) / 2 < 0.5 - 1e-9) housingD = span + 1.0;
    Object.assign(out, { cross_length: span, arm_width: Math.max(cd.armLr, cd.armFb) + tol, housing_d: housingD });
  } else if (t === 'choc_v1') {
    Object.assign(out, { pin_d: 2 * (CHOC_V1_PIN_RADIUS + tol), pin_spacing: CHOC_V1_PIN_SPACING,
      housing_w: CHOC_V1_HOUSING_W, housing_d: CHOC_V1_HOUSING_D });
  } else if (t === 'alps') {
    Object.assign(out, { slot_w: ALPS_NOTCH_W + tol, slot_d: ALPS_NOTCH_D + tol,
      housing_w: ALPS_HOUSING_W + tol, housing_d: ALPS_HOUSING_D + tol });
  }
  const d = mapR(out);
  d.type = t;
  return d;
}

/** bbox = [[minx, miny, minz], [maxx, maxy, maxz]] (生成したメッシュ全体。底面 = Z 0) */
export function measureDims(p, bbox) {
  const [[x0, y0, z0], [x1, y1, z1]] = bbox;
  const protrusion = Math.max(0.0, -z0);
  const wt = p.wall_thickness;
  const w = keyWidthMm(p), d = keyDepthMm(p);
  const outer = {
    bottom_w: x1 - x0, bottom_d: y1 - y0,
    top_w: topWidthMm(p), top_d: topDepthMm(p),
    top_dx: topCxMm(p), top_dy: topCyMm(p),
    cap_height: p.cap_height, max_height: z1,
    total_height: z1 - z0,
  };
  if (isStepped(p)) Object.assign(outer, { base_w: w, base_d: d, base_height: p.step_height });
  let ring = null;
  if (ringActive(p)) {
    ring = { neck_d: ringNeckD(p), neck_h: p.ring_t + p.ring_clearance, barb_d: ringBarbD(p),
      barb_h: ringBarbTopZ(p) - ringNeckZ(p), ring_id: p.ring_id, ring_od: p.ring_od,
      ring_t: p.ring_t, groove: p.ring_groove };
    if (ringArc(p)) {
      Object.assign(ring, { groove_d: ringNeckD(p), groove_z: ringGrooveZc(p), groove_r: ringGrooveR(p),
        upper_d: ringUpperD(p), barb_d: null, barb_h: null });
    }
  }
  const ceil = cavityCeilingZ(p);
  let inner = null;
  if (ceil !== null) {
    let ow = w - 2 * wt, od = d - 2 * wt;
    if (p.outline_shape !== 'rect') [ow, od] = insetExtent(outlineSpec(p), w, d, wt);
    if (isStepped(p) && !(p.step_height - ROOF_MM > MIN_BASE_CAVITY && baseCavityOk(p))) {
      ow = upperBaseWMm(p) - 2 * wt;
      od = upperBaseDMm(p) - 2 * wt;
    }
    inner = { opening_w: ow, opening_d: od, cavity_depth: ceil, top_thickness: p.cap_height - ceil, wall_thickness: wt };
  }
  return {
    outer: mapR(outer),
    inner: inner ? mapR(inner) : null,
    ring: ring ? mapR(ring) : null,
    stem: stemDims(p, protrusion),
    measured: ['outer.bottom_w', 'outer.bottom_d', 'outer.max_height', 'outer.total_height', 'stem.protrusion'],
  };
}

/** manifold (または manifold の配列) 全体の外接箱 [[minx, miny, minz], [maxx, maxy, maxz]] */
export function bboxOf(solids) {
  const list = Array.isArray(solids) ? solids : [solids];
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const s of list) {
    const b = s.boundingBox();
    for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], b.min[i]); hi[i] = Math.max(hi[i], b.max[i]); }
  }
  return [lo, hi];
}
