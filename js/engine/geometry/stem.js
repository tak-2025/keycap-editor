/**
 * ステムソケット (MX / Choc v1 / Alps)。archive/backend/geometry/stem/*.py の移植。
 * ハウジングは空洞の天井 (cap_height − top_thickness) まで伸びて天面とつながる。深さが空洞より深いと底面より下に突き出す。
 */
import { effectiveStemDepth } from '../domain/params.js';
import { getManifold } from './wasm.js';
import { track, add, sub, cbox, box, cylinderZ, hull, unionAll, circleSegments, transform, frameMatrix } from './solid.js';
import { f } from './pyfmt.js';

// ---- MX (Cherry MX) ----
// 十字の長さは 4.0mm のまま (参考資料は 4.03〜4.1mm で、小さくすると穴が大きくなるため動かさない)。
// 腕の幅は Cherry の仕様 1.17mm (±0.02。KeyV2 は 1.15 / 1.25、Signature Plastics は 1.19)。旧値 1.27mm では実物 (Cherry MX) でゆるかった。
export const MX_CROSS_SIZE = 4.0;
export const MX_ARM_WIDTH_LR = 1.17;
export const MX_ARM_WIDTH_FB = 1.17;
// ---- Kailh Choc v2 (十字穴。MX と同じ形でひとまわり太い。旧 MX の値。実物の Choc v2 にちょうど合う) ----
export const CHOC_V2_CROSS_SIZE = 4.0;
export const CHOC_V2_ARM_WIDTH_LR = 1.27;
export const CHOC_V2_ARM_WIDTH_FB = 1.27;
// ---- Kailh Choc v1 ----
export const CHOC_V1_PIN_RADIUS = 0.70;
export const CHOC_V1_PIN_SPACING = 5.70;
export const CHOC_V1_HOUSING_W = 14.0;
export const CHOC_V1_HOUSING_D = 5.5;
// ---- Alps / Matias (近似値) ----
export const ALPS_NOTCH_W = 4.45;
export const ALPS_NOTCH_D = 2.25;
export const ALPS_HOUSING_W = 6.0;
export const ALPS_HOUSING_D = 6.5;

// スイッチがしっかり刺さる最小の深さの目安 (mm)
export const MIN_STEM_DEPTH = { mx: 2.0, choc_v2: 2.0, choc_v1: 2.0, alps: 2.0 };

const EXT = 0.5;         // 穴を下端より下まで伸ばす量 (同じ面での引き算を避ける)
const INTO = 0.02;       // ハウジングを天井に食い込ませる量 (面で接するだけの足し算を避ける)

/** 実際のステム深さ。stem_align_wall で深すぎるときは縮めて知らせる。浅すぎるなら注意する */
export function resolveStemDepth(p, ctx) {
  const depth = p.stem_depth;
  if (!p.stem_align_wall) return depth;
  const nw = effectiveStemDepth(p);
  if (nw < depth - 1e-9) {
    ctx.note(`ステムの深さを ${f(depth, 1)} → ${f(nw, 1)}mm にして外壁にそろえました`);
    const low = MIN_STEM_DEPTH[p.stem_type] ?? 2.0;
    if (nw < low - 1e-9) {
      ctx.note(`刺さりが浅くなります (深さ ${f(nw, 1)}mm、目安は ${f(low, 1)}mm 以上)。`
        + 'キャップを高くするか天面を薄くしてください');
    }
  }
  return nw;
}

/** 実際の MX のハウジングの外径 (十字の先端の壁が 0.5mm 未満なら広げる) */
export function mxHousingD(p) {
  const span = crossDims(p.stem_type).size + p.tolerance;
  return (p.mx_housing_d - span) / 2 < 0.5 - 1e-9 ? span + 1.0 : p.mx_housing_d;
}

function common(p, ctx) {
  const housingH = p.cap_height - p.top_thickness;
  const stemDepth = resolveStemDepth(p, ctx);
  const protrusion = Math.max(0.0, stemDepth - housingH);
  const total = Math.max(housingH, stemDepth);
  const zBase = -protrusion;
  return { stemDepth, total, zBase };
}

/** 底面中心の [w0, w1] x [d0, d1] の長方形から、高さ lead だけ上の [w, d] の長方形へすぼまる立体 (下が広い) */
function frustum(wb, db, wt, dt, z0, z1) {
  const pts = [];
  for (const [w, d, z] of [[wb, db, z0], [wt, dt, z1]]) {
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) pts.push([sx * w / 2, sy * d / 2, z]);
  }
  return hull(pts);
}

/** 十字穴の基本寸法 (公差を足す前)。mx 以外 (choc_v2) は Choc v2 */
export function crossDims(type) {
  return type === 'choc_v2'
    ? { size: CHOC_V2_CROSS_SIZE, armLr: CHOC_V2_ARM_WIDTH_LR, armFb: CHOC_V2_ARM_WIDTH_FB, label: 'Choc v2' }
    : { size: MX_CROSS_SIZE, armLr: MX_ARM_WIDTH_LR, armFb: MX_ARM_WIDTH_FB, label: 'MX' };
}

function addMx(cap, p, ctx) {
  const tol = p.tolerance;
  const cd = crossDims(p.stem_type);
  const span = cd.size + tol, armLr = cd.armLr + tol, armFb = cd.armFb + tol;
  const { stemDepth, total, zBase } = common(p, ctx);
  const minTip = 0.5;
  let housingD = p.mx_housing_d;
  if ((housingD - span) / 2 < minTip - 1e-9) {
    housingD = span + 2 * minTip;
    ctx.note(`${cd.label} ステムの外径を ${f(p.mx_housing_d, 2)}mm から ${f(housingD, 2)}mm に広げました `
      + `(十字の先端の壁が ${minTip}mm 未満になるため)`);
  }
  const hr = housingD / 2;
  const housing = cylinderZ(0, 0, hr, zBase, zBase + total + INTO, circleSegments(hr));
  const holes = [cbox(0, 0, span, armLr, zBase - EXT, zBase + stemDepth), cbox(0, 0, armFb, span, zBase - EXT, zBase + stemDepth)];
  // 底面のリードイン (下が広いテーパー)。口の外側にも壁 0.25mm は残す
  const leadIn = Math.max(0.0, Math.min(p.mx_lead_in, hr - span / 2 - 0.25));
  if (leadIn > 0.001) {
    const wd = leadIn * 2.0;
    // 下端の口を下へ EXT だけ同じ傾きで伸ばす
    const k = 1 + EXT / leadIn;
    holes.push(frustum(span + wd * k, armLr + wd * k, span, armLr, zBase - EXT, zBase + leadIn));
    holes.push(frustum(armFb + wd * k, span + wd * k, armFb, span, zBase - EXT, zBase + leadIn));
  }
  cap = sub(add(cap, housing), unionAll(holes));
  // エア抜き穴 (直径 1mm。旧版は両向きに押し出していたので、+y と -y は同じ形)
  const vent = (p.vent_direction || '+y').toLowerCase();
  if (vent !== 'none') {
    const ventR = 0.5, ventZ = zBase + total / 2, ventLen = hr + 1;
    const { CrossSection } = getManifold();
    const cyl = track(track(track(CrossSection.circle(ventR, circleSegments(ventR))).extrude(2 * ventLen)).translate([0, 0, -ventLen]));
    // 局所 z (押し出し) を Y か X に向ける
    const m = (vent === '+y' || vent === '-y')
      ? frameMatrix([1, 0, 0], [0, 0, 1], [0, -1, 0], [0, 0, ventZ])
      : frameMatrix([0, 1, 0], [0, 0, 1], [1, 0, 0], [0, 0, ventZ]);
    cap = sub(cap, transform(cyl, m));
  }
  // FDM 用片側削り (-X 側を平面で削る)
  if (p.printer_type === 'fdm' && p.fdm_stem_trim > 0.001) {
    const maxTrim = Math.max(0.0, hr - span / 2 - leadIn - 0.15);
    const trim = Math.min(p.fdm_stem_trim, maxTrim);
    if (trim > 0.001) {
      const cutX = -(hr - trim);
      const xMin = -(hr + 0.5);
      const ySize = (hr + 0.5) * 2;
      cap = sub(cap, box(xMin, cutX, -ySize / 2, ySize / 2, zBase - EXT, zBase + total));
    }
  }
  return cap;
}

function addChoc(cap, p, ctx) {
  const pinR = CHOC_V1_PIN_RADIUS + p.tolerance;
  const off = CHOC_V1_PIN_SPACING / 2;
  const { stemDepth, total, zBase } = common(p, ctx);
  const housing = cbox(0, 0, CHOC_V1_HOUSING_W, CHOC_V1_HOUSING_D, zBase, zBase + total + INTO);
  const segs = circleSegments(pinR);
  const holes = unionAll([cylinderZ(0, off, pinR, zBase - EXT, zBase + stemDepth, segs),
    cylinderZ(0, -off, pinR, zBase - EXT, zBase + stemDepth, segs)]);
  return sub(add(cap, housing), holes);
}

function addAlps(cap, p, ctx) {
  const tol = p.tolerance;
  const { stemDepth, total, zBase } = common(p, ctx);
  const housing = cbox(0, 0, ALPS_HOUSING_W + tol, ALPS_HOUSING_D + tol, zBase, zBase + total + INTO);
  const slot = cbox(0, 0, ALPS_NOTCH_W + tol, ALPS_NOTCH_D + tol, zBase - EXT, zBase + stemDepth);
  return sub(add(cap, housing), slot);
}

/** stem_type に応じたステムソケットを足す */
export function addStem(cap, p, ctx) {
  if (p.stem_type === 'mx' || p.stem_type === 'choc_v2') return addMx(cap, p, ctx);
  if (p.stem_type === 'choc_v1') return addChoc(cap, p, ctx);
  if (p.stem_type === 'alps') return addAlps(cap, p, ctx);
  return cap;
}
