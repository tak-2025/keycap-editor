/**
 * キーキャップの本体 (外形 + 中の空洞)。archive/backend/geometry/body.py と stepped.py (二段・マルカン) の移植。
 *
 * 旧版は CadQuery の box / loft / revolve / fillet で作っていた。ここでは断面の点の列 (同じ点の数) を高さ順に積んだ
 * ロフト (solid.loft) で直接メッシュを作る。
 *   - テーパー・辺ごとの寄せ方: 底面と天面の断面を直線で結ぶ (旧 loft の ruled と同じ)
 *   - 側面の R (side_smooth): 縦の辺の fillet の代わりに、断面の角を最初から円弧にする (失敗しない。半径が大きすぎるときの
 *     半分にして付け直す動作と知らせは旧版と同じ)
 *   - 台座の上の縁の R (base_edge_r): 縁の近くを層に分け、層ごとに断面を R の円弧の分だけ内側に寄せて積む
 *   - マルカン: (半径, 高さ) の輪郭を Z 軸の周りに回す
 *
 * buildBody は {solid, lateral, kind} を返す。lateral = {lo, hi} は天面の縁のまわりの外側の面 (lo と hi の点を
 * 結ぶ直線の面)。天面の R (smooth.js) と天面の多角形 (ディッシュ・ホーミングの中心) を求めるのに使う。
 */
import {
  keyWidthMm, keyDepthMm, topWidthMm, topDepthMm, topCxMm, topCyMm, outlineSpec, upperSpec, isStepped,
  sidesActive, ringActive, ringArc, ringNeckD, ringUpperD, ringGrooveR, ringGrooveZc, ringGrooveCx, ringGrooveDz,
  ringArcTopChamfer, ringRimZ, ringBarbD, ringBarbProt, ringNeckZ, ringBarbLand, ringBarbTopZ,
  upperBaseWMm, upperBaseDMm, FIELD_CONSTRAINTS,
} from '../domain/params.js';
import { cavityCeilingZ, upperSizeAt } from '../layout/cavity.js';
import { topPlaneZ } from '../layout/top-plane.js';
import { StepError, CavityError } from './errors.js';
import * as S from './shapes.js';
import { track, loft, ringAt, revolveProfile, sub, add, unionAll, box } from './solid.js';
import { f, g, g2, sf, repr } from './pyfmt.js';

// 台座の空洞の天井 (= 肩の屋根) の厚み mm
export const ROOF_MM = 0.8;
export const MIN_BASE_CAVITY = 0.3;
export const RING_NECK_SHOULDER = 0.4;
export const RING_MAX_OVERHANG = 0.6;
export const RING_MIN_ABOVE = 0.8;
export const RING_ARC_RIM = 0.5;
export const STEP_MIN_UPPER = 0.6;

const EXT = 0.5;           // 空洞を底面より下まで伸ばす量 (同じ面での引き算を避ける。形は変わらない)
const OVERLAP = 0.01;      // 上段を台座に食い込ませる量 (面で接するだけの足し算を避ける)
const RING_SEGS = S.ELLIPSE_MESH_PTS;   // 回転体の周の分割 (楕円の断面と同じ 128。天面の R の外側の面と点をそろえる)
const EDGE_LAYERS = 10;    // 台座の縁の R の層の数

const RECT = S.shape('rect');

// ---------------------------------------------------------------------------
// 検査 (生成の前に StepError)
// ---------------------------------------------------------------------------

/** 外形 (outline_shape) にできない値は、生成の前に StepError にする */
export function checkOutline(p) {
  if (!['rect', 'round', 'polygon', 'star'].includes(p.outline_shape)) {
    throw new StepError(`外形 ${repr(p.outline_shape)} は rect / round / polygon / star のどれかにしてください`);
  }
  if (!['stadium', 'ellipse'].includes(p.round_style)) {
    throw new StepError(`丸の形 ${repr(p.round_style)} は stadium / ellipse のどちらかにしてください`);
  }
  if (['polygon', 'star'].includes(p.outline_shape) && !(p.outline_sides >= 3 && p.outline_sides <= 12)) {
    throw new StepError(`外形の辺の数 ${p.outline_sides} は 3〜12 にしてください`);
  }
  if (!['size', 'sides'].includes(p.top_inset_mode)) {
    throw new StepError(`上面の指定 ${repr(p.top_inset_mode)} は size / sides のどちらかにしてください`);
  }
  if (p.top_inset_mode === 'sides' && isStepped(p)) {
    throw new StepError('辺ごとの上面の指定 (sides) は二段では使えません。幅・奥行きで指定 (size) にしてください');
  }
  if (sidesActive(p) && (topWidthMm(p) < 3.0 || topDepthMm(p) < 3.0)) {
    throw new StepError(
      `辺ごとにすぼめると天面が ${f(topWidthMm(p), 2)} x ${f(topDepthMm(p), 2)}mm になります。`
      + `幅・奥行きとも 3mm 以上残る量 (左 + 右 は ${f(keyWidthMm(p) - 3, 2)}mm 以下、奥 + 手前 は ${f(keyDepthMm(p) - 3, 2)}mm 以下) にしてください`);
  }
  if (p.outline_shape === 'star' && !(p.outline_star_ratio >= 0.3 - 1e-9 && p.outline_star_ratio <= 0.8 + 1e-9)) {
    throw new StepError(`外形の星の内側の半径の比 ${g(p.outline_star_ratio)} は 0.3〜0.8 にしてください`);
  }
}

/** 台座の外形の、中心からの内接円の半径 */
function inscribedRadius(p) {
  const w = keyWidthMm(p), d = keyDepthMm(p);
  if (p.outline_shape === 'rect' || p.outline_shape === 'round') return Math.min(w, d) / 2;
  const pts = S.points(outlineSpec(p), w, d);
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
    const ex = x1 - x0, ey = y1 - y0;
    const L2 = ex * ex + ey * ey;
    const t = L2 < 1e-12 ? 0.0 : Math.max(0.0, Math.min(1.0, -(x0 * ex + y0 * ey) / L2));
    best = Math.min(best, Math.hypot(x0 + t * ex, y0 + t * ey));
  }
  return best;
}

/** 円弧の溝の形に必要な、キャップの高さ (溝の中心 + 溝の半径 + 縁) */
export function ringArcMinHeight(p) {
  return ringGrooveZc(p) + ringGrooveR(p) + RING_ARC_RIM;
}

function checkArc(p, ctx) {
  const d = p.ring_t;
  const wire = (p.ring_od - p.ring_id) / 2;
  if (Math.abs(wire - d) > 0.5) {
    ctx.note(`針金は輪の左右両側にあるので、針金の太さは (外径 − 内径) ÷ 2 = ${g(wire)}mm になります。`
      + `入力した厚み ${g(d)}mm と違います。断面が丸い針金なら、厚みに ${g(wire)}mm `
      + '(ノギスで測った針金の太さ) を入れてください。断面が丸くない輪なら、はめ方を「首と返し」にしてください');
  }
  if (Math.abs(ringUpperD(p) / 2 - ringGrooveCx(p)) >= ringGrooveR(p) - 0.05) {
    throw new StepError(`はめ合いのきつさ ${g(p.ring_interference)}mm が輪の厚み ${g(d)}mm に対して合いません。`
      + '円弧の溝が上段の側面に掛かる (きつさは厚みの 2 倍未満) ようにしてください');
  }
  const need = ringArcMinHeight(p);
  if (p.cap_height < need - 1e-9) {
    throw new StepError(`キャップの高さ ${g(p.cap_height)}mm が低すぎます。台座 ${g(p.step_height)} + 隙間 ${g(p.ring_clearance)} + `
      + `輪の厚み ${g(d)} (溝の中心まで ${f(ringGrooveZc(p), 2)}mm、溝の半径 ${f(ringGrooveR(p), 2)}mm) の上に、`
      + `輪を押さえる縁 ${g(RING_ARC_RIM)}mm が要るので、${f(need, 2)}mm 以上にしてください`);
  }
  // 溝の底の内側に空洞を作れないとき (柱の半径 < 0.5mm) は、buildSteppedBody の cavityError が CavityError にする
}

/** マルカン (ring_fit) にできない値の組み合わせは、生成の前に StepError にする */
export function checkRing(p, ctx) {
  if (!p.ring_fit) return;
  if (!isStepped(p) || p.upper_shape !== 'round') {
    throw new StepError('マルカン (金属の輪) をはめられるのは、キャップの形が「二段」で上段が「丸」のときだけです');
  }
  if (p.ring_od < p.ring_id + 0.4 - 1e-9) {
    throw new StepError(`輪の外径 ${g(p.ring_od)}mm は内径 ${g(p.ring_id)}mm より 0.4mm 以上大きくしてください`);
  }
  if (!['arc', 'straight'].includes(p.ring_groove)) {
    throw new StepError(`マルカンのはめ方 ring_groove は arc か straight です (${repr(p.ring_groove)})`);
  }
  if (ringNeckD(p) < 4.0 - 1e-9) {
    throw new StepError(`輪の内径 ${g(p.ring_id)}mm では首が細すぎます (首の径 ${f(ringNeckD(p), 2)}mm。4mm 以上にしてください)`);
  }
  const ins = 2 * inscribedRadius(p);
  const arc = ringArc(p);
  const need = (arc ? ringUpperD(p) : ringNeckD(p)) + 2 * RING_NECK_SHOULDER;
  if (ins < need - 1e-9) {
    throw new StepError(`台座が小さすぎて上段の首が載りません (台座の内接円 ${f(ins, 2)}mm)。`
      + `${arc ? '上段の径' : '首の径'} ${f(need - 2 * RING_NECK_SHOULDER, 2)}mm + 両側 ${g(RING_NECK_SHOULDER)}mm = ${f(need, 2)}mm 以上にしてください`);
  }
  if (arc) {
    checkArc(p, ctx);
    return;
  }
  const zt = ringBarbTopZ(p);
  if (p.cap_height - zt < RING_MIN_ABOVE - 1e-9) {
    throw new StepError(`キャップの高さ ${g(p.cap_height)}mm が低すぎます。台座 ${g(p.step_height)} + 輪 ${g(p.ring_t)} + `
      + `隙間 ${g(p.ring_clearance)} + 返し ${f(zt - ringNeckZ(p), 2)}mm の上に ${g(RING_MIN_ABOVE)}mm 以上が要るので、`
      + `${f(zt + RING_MIN_ABOVE, 2)}mm 以上にしてください`);
  }
}

/** 上段の形の輪郭の点 (w x d の外接の四角に、中心を合わせて収める) */
export function shapePoints(p, w, d) {
  return S.points(upperSpec(p), w, d);
}

/** 二段にできない値の組み合わせは、生成の前に StepError にする */
export function checkStepped(p, ctx) {
  checkRing(p, ctx);
  const h = p.cap_height;
  let sh = p.step_height;
  if (sh < 0.6 - 1e-9) throw new StepError(`台座の高さ ${g(sh)}mm は 0.6mm 以上にしてください`);
  if (h - sh < STEP_MIN_UPPER - 1e-9) {
    throw new StepError(`台座の高さ ${g(sh)}mm が高すぎます。上段 (キャップの高さ ${g(h)}mm - 台座) が ${g(STEP_MIN_UPPER)}mm 以上残るよう、`
      + `台座を ${g(h - STEP_MIN_UPPER)}mm 以下にするか、キャップを高くしてください`);
  }
  if (!['rect', 'polygon', 'round', 'star'].includes(p.upper_shape)) {
    throw new StepError(`上段の形 ${repr(p.upper_shape)} は rect / polygon / round / star のどれかにしてください`);
  }
  if (['polygon', 'star'].includes(p.upper_shape) && !(p.upper_sides >= 3 && p.upper_sides <= 12)) {
    throw new StepError(`多角形の辺の数 ${p.upper_sides} は 3〜12 にしてください`);
  }
  const bw = upperBaseWMm(p), bd = upperBaseDMm(p);
  if (bw < 3.0 || bd < 3.0) {
    throw new StepError(`上段の付け根が小さすぎます (${f(bw, 1)} x ${f(bd, 1)}mm)。肩の幅 ${g(p.step_inset)}mm を小さくしてください`);
  }
  if (p.upper_shape === 'star' && !(p.star_inner_ratio >= 0.3 - 1e-9 && p.star_inner_ratio <= 0.8 + 1e-9)) {
    throw new StepError(`星の内側の半径の比 ${g(p.star_inner_ratio)} は 0.3〜0.8 にしてください`);
  }
  if (topWidthMm(p) < 3.0 || topDepthMm(p) < 3.0) throw new StepError('上段の天面が小さすぎます (3mm 以上にしてください)');
  if (p.outline_shape !== 'rect') {
    const base = outlineSpec(p);
    const w = keyWidthMm(p), d = keyDepthMm(p);
    if (shapePoints(p, bw, bd).some(([x, y]) => !S.contains(base, w, d, x, y))) {
      throw new StepError('上段の付け根が台座の外形からはみ出します。上段の形を台座の外形に合わせる (台座が丸なら上段も丸、'
        + '多角形・星なら同じ形) か、肩の幅を大きくしてください');
    }
  }
  if (p.tilt_x || p.tilt_y) {
    const z = topPlaneZ(p);
    const pts = shapePoints(p, topWidthMm(p), topDepthMm(p));
    const low = Math.min(...pts.map(([x, y]) => z(x, y)));
    if (ringActive(p)) sh = ringArc(p) ? ringRimZ(p) : ringBarbTopZ(p);
    if (low < sh + 0.4 - 1e-6) {
      throw new StepError(`チルトで上段の天面が台座の肩に近づきすぎます (最も低い所が${ringActive(p) ? '返しの上端' : '肩'}より ${sf(low - sh, 2)}mm)。`
        + 'チルトを小さくするか、台座を低く (または上段を高く) してください');
    }
  }
}

// ---------------------------------------------------------------------------
// 空洞の天井の範囲 (天面の厚みの検査用)
// ---------------------------------------------------------------------------

/** 空洞の天井の真上の範囲の輪郭の点。四角は、上面寸法から壁を引いた長方形の四隅 */
export function cavityCeilingPoints(p) {
  if (isStepped(p)) {
    const [wc, dc] = upperSizeAt(p, p.cap_height - p.top_thickness);
    return S.insetPoints(upperSpec(p), wc, dc, p.wall_thickness);
  }
  const hw = (topWidthMm(p) - p.wall_thickness * 2) / 2;
  const hd = (topDepthMm(p) - p.wall_thickness * 2) / 2;
  const cx = topCxMm(p), cy = topCyMm(p);
  if (p.outline_shape === 'rect') {
    const out = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) out.push([cx + sx * hw, cy + sy * hd]);
    return out;
  }
  return S.insetPoints(outlineSpec(p), topWidthMm(p), topDepthMm(p), p.wall_thickness).map(([x, y]) => [x + cx, y + cy]);
}

export { cavityCeilingZ };

// ---------------------------------------------------------------------------
// 空洞を作れないときのエラー (中を埋めた形は作らない)
// ---------------------------------------------------------------------------

/**
 * field を 0.1mm 刻みで dir (+1 / -1) の向きに動かして、空洞を作れる (cavityCeilingZ が null でない) 最初の値。
 * 入力の範囲 (FIELD_CONSTRAINTS) の中で見つからなければ null。画面の項目の目安の数値に使う
 * (目安の値にすれば、空洞の条件はちょうど満たす)。
 */
function nearestCavityValue(p, field, dir) {
  const { ge, le } = FIELD_CONSTRAINTS[field];
  const cur = p[field];
  const start = dir > 0 ? Math.floor(cur * 10 + 1e-6) : Math.ceil(cur * 10 - 1e-6);
  for (let k = 1; k <= 200; k++) {
    const v = (start + dir * k) / 10;
    if (v < ge - 1e-9 || v > le + 1e-9) return null;
    if (cavityCeilingZ({ ...p, [field]: v }) !== null) return v;
  }
  return null;
}

/** 「「高さ」を 3.1mm 以上にする」のような直し方の文の列 (目安が見つからない項目は入れない) */
function cavityFixes(p, items) {
  const out = [];
  for (const [field, dir, label] of items) {
    const v = nearestCavityValue(p, field, dir);
    if (v !== null) out.push(`「${label}」を ${f(v, 1)}mm ${dir > 0 ? '以上' : '以下'}にする`);
  }
  return out;
}

function joinFixes(fixes, other) {
  const all = other ? [...fixes, other] : fixes;
  if (!all.length) return '';
  return all.length === 1 ? `${all[0]}と作れます` : `${all.slice(0, -1).join('か、')}か、${all[all.length - 1]}と作れます`;
}

/**
 * 設計どおりの空洞を作れない値なら CavityError を返す (作れるなら null)。
 * 旧版は、空洞を作れないとき中を埋めた形 (空洞なし / 二段は台座の中だけの空洞) を作っていた。ver2 では作らない
 * (ユーザーの指示: 「中を埋める処理を廃止して欲しい。それなら作れない方がマシ」)。
 * 文言の項目名は画面のラベル (index.html の「高さ」「天面厚み」「側壁厚み」「台座の高さ」「輪の内径」)。
 * マルカンの空洞は首の内側の柱なので、マルカンの文言では「台座」「上段」と言わない。
 */
export function cavityError(p) {
  if (cavityCeilingZ(p) !== null) return null;
  const innerH = p.cap_height - p.top_thickness;
  const wt = p.wall_thickness;
  const H = ['cap_height', +1, '高さ'], T = ['top_thickness', -1, '天面厚み'], W = ['wall_thickness', -1, '側壁厚み'];
  const SH = ['step_height', -1, '台座の高さ'];
  // 文は 2 つ: 「何が足りないか」と「どの項目をどう変えれば作れるか」
  const err = (head, why, fixes) => new CavityError(`${head} (${why})。${fixes ? `${fixes}。` : ''}`);
  const low = `「高さ」−「天面厚み」= ${f(innerH, 2)}mm で、空洞に要る 0.5mm を超えません`;
  const thin = (what) => `${what}から「側壁厚み」${g(wt)}mm を両側で引くと、内側が${ringArc(p) && ringActive(p) ? ' 1mm 未満' : ' 0.5mm 以下'}しか残りません`;
  if (ringActive(p)) {
    const head = 'マルカンの中に空洞を作れません';
    if (innerH <= 0.5) return err(head, low, joinFixes(cavityFixes(p, [T, H])));
    const big = 'もっと内径の大きい輪 (「輪の内径」) にする';
    const what = ringArc(p) ? `溝の底の径 ${f(ringNeckD(p), 2)}mm ` : `空洞の天井の高さでの首の径 ${f(upperSizeAt(p, innerH)[0], 2)}mm `;
    return err(head, thin(what), joinFixes(cavityFixes(p, [W]), big));
  }
  if (isStepped(p)) {
    const head = '上段の中に空洞を作れません';
    const sh = p.step_height;
    if (innerH - sh <= 0.5) {
      return err(head, `「高さ」−「天面厚み」= ${f(innerH, 2)}mm が「台座の高さ」${g(sh)}mm より 0.5mm を超えて高くありません`,
        joinFixes(cavityFixes(p, [H, T, SH])));
    }
    const [wc, dc] = upperSizeAt(p, innerH);
    return err(head, thin(`空洞の天井の高さでの上段の大きさ ${f(wc, 2)} x ${f(dc, 2)}mm `), joinFixes(cavityFixes(p, [W]), '上面を大きくする'));
  }
  const head = '中に空洞を作れません';
  if (innerH <= 0.5) return err(head, low, joinFixes(cavityFixes(p, [H, T])));
  return err(head, thin('底面・上面の大きさ'), joinFixes(cavityFixes(p, [W]), '底面・上面を大きくする'));
}

// ---------------------------------------------------------------------------
// 側面の R (縦の辺の fillet) を断面の角の円弧で作る
// ---------------------------------------------------------------------------

/**
 * 側面の R を付けた断面の組を作る。make(r) は半径 r の断面の組 (どれかが作れなければ null) を返す関数。
 * 旧 _fillet_side_edges と同じく、付けられないときは半分ずつ小さくし、小さくしたこと・付けられなかったことを知らせる。
 * check(rings) が false なら (星の形が大きく変わるなど)、付けられなかったのと同じに扱う。
 */
function withSideRadius(r0, make, ctx, check = () => true) {
  ctx.markLegendSlot?.();   // 刻印の知らせは、旧版と同じく側面の R の知らせより前 (build.js の makeContext)
  let r = r0;
  while (r >= 0.1) {
    const rings = make(r);
    if (rings && check(rings)) {
      if (r < r0 - 1e-9) ctx.note(`側面の R は ${g(r0)}mm では付けられなかったので、${g2(r)}mm にして作りました`);
      return rings;
    }
    r /= 2;
  }
  ctx.note('側面の R を付けられなかったので、R なしで作りました（半径を小さくしてください）');
  return null;
}

/** 星で R を付けたとき、断面の面積が 5% を超えて変わったら使わない (旧 _fillet_ok の体積の検査に当たる) */
function areaKept(before, after) {
  const a0 = Math.abs(S.signedArea(before)), a1 = Math.abs(S.signedArea(after));
  return Math.abs(a1 - a0) < 0.05 * a0;
}

// ---------------------------------------------------------------------------
// 通常の本体
// ---------------------------------------------------------------------------

/** 底面 Z=0 の中空の本体 (通常 / 二段)。戻り値 {solid, lateral: {lo, hi}} */
export function buildBody(p, ctx) {
  checkOutline(p);
  if (p.ring_fit && !isStepped(p)) checkRing(p, ctx);
  if (isStepped(p)) return buildSteppedBody(p, ctx);
  return buildNormalBody(p, ctx);
}

function buildNormalBody(p, ctx) {
  const spec = p.outline_shape === 'rect' ? RECT : outlineSpec(p);
  const w = keyWidthMm(p), d = keyDepthMm(p);
  const wTop = topWidthMm(p), dTop = topDepthMm(p);
  const h = p.cap_height, wt = p.wall_thickness;
  const innerH = h - p.top_thickness;
  const cx = topCxMm(p), cy = topCyMm(p);
  const ceiling = cavityCeilingZ(p);
  if (ceiling === null) throw cavityError(p);   // 中を埋めた形は作らない
  const t = innerH / h;

  // 外形の断面 (底面と天面)
  let outerLo = S.sectionRing(spec, w, d);
  let outerHi = S.translatePts(S.sectionRing(spec, wTop, dTop), cx, cy);
  // 空洞の断面 (底面と天井)。四角のテーパーは旧版どおり天井の大きさ = 天面 - 2 x 壁 (それ以外は天井の高さでの外形 - 壁)
  let cavLo, cavHi;
  if (p.outline_shape === 'rect') {
    cavLo = S.sectionRing(RECT, w, d, wt);
    cavHi = S.translatePts(S.sectionRing(RECT, wTop, dTop, wt), cx * t, cy * t);
  } else {
    cavLo = S.sectionRing(spec, w, d, wt);
    cavHi = S.translatePts(S.sectionRing(spec, w + (wTop - w) * t, d + (dTop - d) * t, wt), cx * t, cy * t);
  }

  // 側面の R (丸 / 長円は縦の辺がないので効かない)。空洞の縦の辺 (凸の角) にも同じ半径が付く (旧版は |Z の辺すべて)
  if (p.side_smooth > 0.001 && p.outline_shape !== 'round') {
    const segsOuter = S.cornerSegments(outerLo);
    const cavCorners = S.sectionHasCorners(spec, wt);
    const segsCav = cavCorners ? S.cornerSegments(cavLo) : null;
    const rings = withSideRadius(p.side_smooth, (r) => {
      const a = S.roundCorners(outerLo, r, segsOuter), b = S.roundCorners(outerHi, r, segsOuter);
      if (!a || !b) return null;
      if (!cavCorners) return [a, b, cavLo, cavHi];
      const c = S.roundCorners(cavLo, r, segsCav), e = S.roundCorners(cavHi, r, segsCav);
      return c && e ? [a, b, c, e] : null;
    }, ctx, (rs) => spec.kind !== 'star' || areaKept(outerLo, rs[0]));
    if (rings) [outerLo, outerHi, cavLo, cavHi] = rings;
  }

  // 空洞は底面より下まで伸ばす (傾きをそのまま延長)
  const below = cavLo.map(([x, y], i) => [x + (x - cavHi[i][0]) * EXT / innerH, y + (y - cavHi[i][1]) * EXT / innerH, -EXT]);
  const solid = sub(loft([ringAt(outerLo, 0), ringAt(outerHi, h)]), loft([below, ringAt(cavLo, 0), ringAt(cavHi, innerH)]));
  return {
    solid,
    lateral: { lo: ringAt(outerLo, 0), hi: ringAt(outerHi, h) },
    floorZ: null,
  };
}

// ---------------------------------------------------------------------------
// 二段 (台座 + 上段)
// ---------------------------------------------------------------------------

export function baseEdgeRLimit(p) {
  return Math.max(0.0, Math.min(p.step_height, p.step_inset) - 0.1);
}

export function baseCavityOk(p) {
  const w = keyWidthMm(p), d = keyDepthMm(p), wt = p.wall_thickness;
  if (p.outline_shape === 'rect') return w - 2 * wt > 0.5 && d - 2 * wt > 0.5;
  return S.innerOk(outlineSpec(p), w, d, wt);
}

/**
 * 台座の柱。縦の角の R (base_corner_r) → 上の縁の R (base_edge_r) の順。底の縁には付けない。
 * 縁の R は、縁の近くを層に分け、層ごとに断面を R の円弧の分だけ内側に寄せて積む (= 縁の fillet の面)。
 */
function roundedBase(p, ctx) {
  const w = keyWidthMm(p), d = keyDepthMm(p), sh = p.step_height;
  const spec = p.outline_shape === 'rect' ? RECT : outlineSpec(p);
  const raw = S.sectionRing(spec, w, d);
  const smooth = p.outline_shape === 'round';
  const segs = smooth ? null : S.cornerSegments(raw);
  let rc = p.base_corner_r;
  let re = p.base_edge_r;
  // 縦の角の R (丸 / 長円には効かない)
  let useRc = 0;
  if (rc > 0.001 && !smooth) {
    const cap = Math.min(w, d) / 2 - 0.05;
    if (rc > cap) {
      rc = cap;
      ctx.note(`台座の角の R が大きすぎるので、${g2(rc)}mm に下げて作りました`);
    }
    useRc = tryRadius(rc, (r) => S.roundCorners(raw, r, segs), '台座の角の R', ctx);
  }
  const section = (inset) => {
    if (smooth) return inset ? S.offsetSmooth(raw, inset) : raw;
    return useRc > 0 ? S.offsetRounded(raw, inset, useRc, segs) : (inset ? S.offsetPolygon(raw, inset) : raw);
  };
  const lo = section(0);
  if (re > 0.001) {
    const lim = baseEdgeRLimit(p);
    if (re > lim) {
      ctx.note(`台座の縁の R が大きすぎるので、${g2(lim)}mm に下げて作りました`);
      re = lim;
    }
    if (re > 0.001) {
      const layersFor = (r) => {
        const rings = [ringAt(lo, 0), ringAt(lo, sh - r)];
        for (let j = 1; j <= EDGE_LAYERS; j++) {
          const th = (Math.PI / 2) * j / EDGE_LAYERS;
          const inset = r * (1 - Math.cos(th));
          const ring = section(inset);
          if (!ring || S.signedArea(ring) <= 0) return null;
          rings.push(ringAt(ring, sh - r * (1 - Math.sin(th))));
        }
        return rings;
      };
      let rings = null;
      const got = tryRadius(re, (r) => (rings = layersFor(r)), '台座の縁の R', ctx);
      if (got > 0 && rings) return loft(rings);
    }
  }
  return loft([ringAt(lo, 0), ringAt(lo, sh)]);
}

/** 旧 _try_fillet: r → r/2 の 2 回だけ試す。付けた半径 (付けられなければ 0) を返す */
function tryRadius(r0, make, label, ctx) {
  let r = r0;
  for (let i = 0; i < 2; i++) {
    if (make(r)) {
      if (r < r0) ctx.note(`${label}は ${g(r0)}mm では付けられなかったので、${g2(r)}mm にして作りました`);
      return r;
    }
    r /= 2;
  }
  ctx.note(`${label}を付けられなかったので、R なしで作りました（半径を小さくしてください）`);
  return 0;
}

/** 天面の大きさを、ユーザーが頼んだ大きさより下げたかの判定に使う「頼んだ大きさ」 */
function askedTopSizes(p) {
  const asked = [p.top_w_mm, p.top_d_mm].filter(v => v != null);
  for (const u of [p.top_width_u, p.top_depth_u]) if (u != null) asked.push(u * p.pitch_mm - p.bottom_clearance_mm);
  return asked;
}

function circleRing(r, z) {
  return ringAt(S.ellipsePts(r, r, 0, 0, RING_SEGS), z);
}

/** マルカンの上段 (首と返し) の (半径, 高さ) の輪郭。旧 _ring_upper */
function ringUpperProfile(p, ctx) {
  const sh = p.step_height, h = p.cap_height;
  const rn = ringNeckD(p) / 2, rt = topWidthMm(p) / 2;
  const z1 = ringNeckZ(p), zt = ringBarbTopZ(p);
  const prot = ringBarbProt(p);
  const ins = 2 * inscribedRadius(p);
  if (ins < p.ring_od - 1e-9) {
    ctx.note(`輪の外径 ${g(p.ring_od)}mm が台座の内接円 ${f(ins, 2)}mm より大きく、輪が台座からはみ出します`);
  }
  const pts = [[rn, sh - OVERLAP], [rn, z1]];
  if (prot > 0.02) {
    const rb = rn + prot;
    pts.push([rb, z1], [rb, z1 + ringBarbLand(p)], [rn, zt]);
    if (prot > RING_MAX_OVERHANG) {
      ctx.note(`返しの張り出しが ${f(prot, 2)}mm あり、FDM では下面が垂れることがあります。はめ合いのきつさか隙間を小さくしてください`);
    }
  }
  pts.push([rt, h]);
  const neck = ringNeckD(p) + 0.01;
  if (askedTopSizes(p).some(v => v > neck)) {
    ctx.note(`上段の天面を、輪を上から通せる大きさ (首の径 ${f(ringNeckD(p), 2)}mm) に下げて作りました`);
  }
  return { profile: pts, lo: circleRing(rn, zt), hi: circleRing(rt, h) };
}

/** 円弧の溝の上段の輪郭。旧 _ring_arc_upper (溝は threePointArc の円弧を細かく分けた点) */
function ringArcUpperProfile(p, ctx) {
  const sh = p.step_height, h = p.cap_height;
  const ru = ringUpperD(p) / 2, rt = topWidthMm(p) / 2;
  const zc = ringGrooveZc(p), rg = ringGrooveR(p), cx = ringGrooveCx(p), dz = ringGrooveDz(p);
  const ins = 2 * inscribedRadius(p);
  if (ins < p.ring_od - 1e-9) {
    ctx.note(`輪の外径 ${g(p.ring_od)}mm が台座の内接円 ${f(ins, 2)}mm より大きく、輪が台座からはみ出します`);
  }
  const lim = ringUpperD(p) - 2 * ringArcTopChamfer(p);
  if (askedTopSizes(p).some(v => v > lim + 0.01)) {
    ctx.note(`上段の天面を、輪を上から入れられる大きさ (径 ${f(lim, 2)}mm。内径より小さい) に下げて作りました`);
  }
  const pts = [[ru, sh - OVERLAP], [ru, zc - dz]];
  // 溝の円弧: 中心 (cx, zc)、半径 rg。下の交点から、内側 (半径の小さい側) を回って上の交点へ
  // (中心は円筒の外側にあるので、下の交点は角度 -π より少し上、上の交点は +π より少し下。-π を通って時計回りに回る)
  const start = Math.atan2(-dz, ru - cx), end = Math.atan2(dz, ru - cx) - 2 * Math.PI;
  const n = 32;
  for (let k = 1; k < n; k++) {
    const a = start + (end - start) * k / n;
    pts.push([cx + rg * Math.cos(a), zc + rg * Math.sin(a)]);
  }
  pts.push([ru, zc + dz], [ru, h - ringArcTopChamfer(p)], [rt, h]);
  return { profile: pts, lo: circleRing(ru, h - ringArcTopChamfer(p)), hi: circleRing(rt, h) };
}

/** マルカンの空洞 (首の内側に収まる。壁は wall_thickness 以上)。Z=0 から天井まで */
function ringCavity(p) {
  const wt = p.wall_thickness;
  const innerH = p.cap_height - p.top_thickness;
  const r0 = ringNeckD(p) / 2 - wt;
  if (ringArc(p)) {
    const wc = Math.min(r0, upperSizeAt(p, innerH)[0] / 2 - wt);
    const prof = wc < r0 - 1e-6
      ? [[r0, -EXT], [r0, innerH - (r0 - wc)], [wc, innerH]]
      : [[r0, -EXT], [r0, innerH]];
    return revolveProfile(prof, RING_SEGS);
  }
  const zt = ringBarbTopZ(p);
  const pts = [[r0, -EXT]];
  if (innerH > zt) pts.push([r0, zt]);
  pts.push([upperSizeAt(p, innerH)[0] / 2 - wt, innerH]);
  return revolveProfile(pts, RING_SEGS);
}

/** 台座の空洞 (高さ bh)。作れないなら null */
function baseCavity(p, bh) {
  const w = keyWidthMm(p), d = keyDepthMm(p), wt = p.wall_thickness;
  if (!(bh > MIN_BASE_CAVITY && baseCavityOk(p))) return null;
  let ring;
  if (p.outline_shape === 'rect') {
    ring = S.sectionRing(RECT, w, d, wt);
    const cr = p.base_corner_r - wt;   // 台座の角の R を付けても壁の厚みが保たれるよう、空洞の角にも R - 壁厚
    if (p.base_corner_r > 0.001 && cr > 0.05) {
      const r = Math.min(cr, (Math.min(w, d) - 2 * wt) / 2 - 0.01);
      ring = S.roundCorners(ring, r, S.cornerSegments(ring)) || ring;
    }
  } else {
    ring = S.sectionRing(outlineSpec(p), w, d, wt);
  }
  return loft([ringAt(ring, -EXT), ringAt(ring, bh)]);
}

function buildSteppedBody(p, ctx) {
  checkStepped(p, ctx);
  if (cavityCeilingZ(p) === null) throw cavityError(p);   // 中を埋めた形 (旧版の台座の中だけの空洞 / 空洞なし) は作らない
  const h = p.cap_height, sh = p.step_height, wt = p.wall_thickness;
  const bw = upperBaseWMm(p), bd = upperBaseDMm(p);
  const tw = topWidthMm(p), td = topDepthMm(p);
  const uspec = upperSpec(p);
  const base = roundedBase(p, ctx);
  const ring = ringActive(p);

  let upper, lateral;
  if (ring) {
    const r = ringArc(p) ? ringArcUpperProfile(p, ctx) : ringUpperProfile(p, ctx);
    upper = revolveProfile(r.profile, RING_SEGS);
    lateral = { lo: r.lo, hi: r.hi };
  } else {
    let lo = S.sectionRing(uspec, bw, bd), hi = S.sectionRing(uspec, tw, td);
    // 上段の側面の R (丸は辺がないので効かない。知らせも出さない)
    if (p.side_smooth > 0.001 && p.upper_shape !== 'round') {
      const segs = S.cornerSegments(lo);
      const rings = withSideRadius(p.side_smooth, (r) => {
        const a = S.roundCorners(lo, r, segs), b = S.roundCorners(hi, r, segs);
        return a && b ? [a, b] : null;
      }, ctx, (rs) => p.upper_shape !== 'star' || areaKept(lo, rs[0]));
      if (rings) [lo, hi] = rings;
    }
    // 付け根を台座に少し食い込ませる (傾きをそのまま延長)
    const k = OVERLAP / (h - sh);
    const below = lo.map(([x, y], i) => [x + (x - hi[i][0]) * k, y + (y - hi[i][1]) * k, sh - OVERLAP]);
    upper = loft([below, ringAt(lo, sh), ringAt(hi, h)]);
    lateral = { lo: ringAt(lo, sh), hi: ringAt(hi, h) };
  }
  const outer = add(base, upper);
  const result = (solid) => ({ solid, lateral, floorZ: sh });

  const innerH = h - p.top_thickness;

  let cav;
  if (ring) {
    cav = ringCavity(p);
  } else {
    const [ciW, ciD] = upperSizeAt(p, innerH);
    const a = S.sectionRing(uspec, bw, bd, wt);
    cav = loft([ringAt(a, -EXT), ringAt(a, sh), ringAt(S.sectionRing(uspec, ciW, ciD, wt), innerH)]);
  }
  // マルカンは空洞の天井が台座の肩より低いこともある。台座の中の空洞も天井より上に出さない (天面の厚みを保つ)。
  // 二段は天井が台座より 0.5mm 以上高いので、ここは sh - ROOF_MM のまま
  const cb = baseCavity(p, Math.min(sh - ROOF_MM, innerH));
  if (cb) cav = add(cav, cb);
  return result(sub(outer, cav));
}

export { inscribedRadius, unionAll, box, track };
