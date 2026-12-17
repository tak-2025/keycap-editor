/**
 * キーキャップを部品に分けて作る (archive/backend/geometry/build.py の build_keycap_parts の移植)。
 *
 *   await initManifold();                       // 1 回だけ (wasm.js)
 *   const { parts, notes } = buildKeycapParts(params);
 *   // parts = [{name: 'body', role: 'body', manifold}, ...]。使い終わったら disposeParts(parts)
 *
 * 座標系: XY 平面がキートップの面、Z=0 が底面、Z+ が上。
 * 手順は旧版と同じ順: 天面の厚みの検査 → 本体 → 傾斜 → 天面の情報 → 縁の R → 凸 → (刻印) → 凹のディッシュ →
 * ホーミング → ステム → 1 つにつながっているかの検査。
 *
 * ホーミングは旧版どおり本体に足す (役割 body の 1 つの立体。触って分かる目印なので本体の色)。
 * options.splitHoming が true なら、ホーミングを本体から分けて役割 homing の部品にする (多色印刷で別の色にしたいとき)。
 *
 * 刻印 (legend) は legend.js。options.legend に makeLegendHook(reg) を渡す (使い方は legend.js の冒頭)。
 */
import { DEFAULTS, hasLegend, topWidthMm, topDepthMm, keyWidthMm, keyDepthMm, isStepped, isConvex } from '../domain/params.js';
import { getManifold } from './wasm.js';
import { runInArena, add, sub, countSolids, dropSlivers } from './solid.js';
import { buildBody, cavityCeilingPoints } from './body.js';
import { applyTilt, checkTiltThickness, hasTilt, topPlane } from './tilt.js';
import { topFace, filletTopEdges } from './smooth.js';
import { addDish, addConvex, convexHeightAt } from './dish.js';
import { homingSolid } from './homing.js';
import { addStem } from './stem.js';
import { TiltThicknessError } from './errors.js';
import { measureDims, bboxOf } from './dims.js';
import { str } from './pyfmt.js';

/**
 * 生成中の知らせ (同じ文は 1 回だけ)。
 * 刻印の知らせ (はみ出しなど) は、旧版と同じ順 (本体の知らせのあと、側面の R の知らせの前) に入れる:
 * body.js の側面の R が markLegendSlot() で位置を覚え、noteLegend() がそこに入れる。
 */
export function makeContext() {
  const notes = [];
  const ctx = {
    notes,
    legendSlot: null,
    note(msg) { if (!notes.includes(msg)) notes.push(msg); },
    markLegendSlot() { if (ctx.legendSlot === null) ctx.legendSlot = notes.length; },
    noteLegend(msg) {
      if (notes.includes(msg)) return;
      if (ctx.legendSlot === null) notes.push(msg);
      else notes.splice(ctx.legendSlot++, 0, msg);
    },
  };
  return ctx;
}

/** 既定値を補う (検証はしない。値の検証は params.js の normalizeParams、形にできない組み合わせはここで StepError など) */
export function withDefaults(params) {
  const p = { ...DEFAULTS };
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined) p[k] = v;
  return p;
}

/**
 * 部品の一覧を作る。戻り値 {parts, notes, face}。
 *   parts : [{name, role, color?, manifold}] (role は body | legend | image | homing)。manifold は呼び出し側が delete する (disposeParts)
 *           image は画像の刻印の色ごとの部品 (name は image_1 ...、color はパレットの色 #RRGGBB。image-legend.js)
 *   notes : 知らせ (「R を小さくして作りました」など) の文の配列
 *   face  : 天面 (縁の R の前) の {center, normal} (刻印・寸法線の表示用)
 * 形にできない値は LegendDepthError の仲間 (StepError / TiltThicknessError / DishDepthError) を投げる。
 *
 * options.legend: 刻印の差し込み口 (legend.js の makeLegendHook(reg) が作る)。({p, body, face, flat, ctx, prepared}) => {body, legend, afterDish}。
 *   旧版の刻印の位置 (縁の R と凸のあと、凹のディッシュの前) で呼ぶ。legend (別の部品) か legends (部品の配列。画像の刻印) を返したら、凹のディッシュを同じように彫り、
 *   ホーミングと重なる分を引く (旧版と同じ)。afterDish (raised) は、凹のディッシュを彫る関数を受け取り、ディッシュのあとの部品を返す。
 *   options.legend.prepare({p, ctx}) があれば、本体を作った直後 (旧版のはみ出しの検査の位置) に呼び、その戻り値を prepared として渡す。
 *   刻印があるのに legend を渡さなければ、刻印なしで作り legendSkipped = true を返す。
 */
export function buildKeycapParts(params, options = {}) {
  getManifold();
  const p = withDefaults(params);
  const ctx = makeContext();
  const out = runInArena(() => build(p, ctx, options), (r) => r.parts.map(x => x.manifold));
  return { ...out, notes: ctx.notes };
}

function build(p, ctx, options) {
  const wTop = topWidthMm(p), dTop = topDepthMm(p);
  const h = p.cap_height;

  checkTiltThickness(p, { cavityCeilingPoints, convexHeightAt });
  const { solid, lateral, floorZ } = buildBody(p, ctx);
  const legendHook = hasLegend(p) && typeof options.legend === 'function' ? options.legend : null;
  // 刻印の 2D の輪郭と知らせ (はみ出しなど)。SVG を読めなければここで LegendSvgError (旧版と同じ時点)
  const prepared = legendHook?.prepare ? legendHook.prepare({ p, ctx }) : undefined;
  let cap = applyTilt(solid, p);

  // 天面の情報 (縁の R の前に確定。ディッシュ・刻印・ホーミングが共用する)
  const plane = hasTilt(p) ? topPlane(p) : { origin: [0, 0, h], normal: [0, 0, 1] };
  const face = topFace(lateral, plane);

  // 天面の縁の R
  let flat = [face.poly];
  if (p.tilt_smooth > 0.001) {
    const floor = isStepped(p) ? { z: floorZ, hw: keyWidthMm(p) / 2, hd: keyDepthMm(p) / 2 } : null;
    const res = filletTopEdges(cap, lateral, face, p.tilt_smooth, ctx, floor);
    if (res) { cap = res.solid; flat = res.flat; }
  }

  // 凸は、先に盛り上がりを足してから刻印する
  const convex = isConvex(p);
  if (convex) cap = addConvex(cap, p, face, flat, wTop, dTop);

  // 刻印の部品: [{name, role, color?, manifold}]。文字は {name: 'legend', role: 'legend'} の 1 つ、画像は色ごと (role 'image')
  let legendParts = [];
  let legendAfterDish = null;
  let legendSkipped = false;
  const asParts = (r) => {
    if (!r) return [];
    if (Array.isArray(r)) return r.filter((x) => x && x.manifold);
    return [{ name: 'legend', role: 'legend', manifold: r }];
  };
  if (legendHook) {
    const r = legendHook({ p, body: cap, face, flat, ctx, prepared });
    cap = r.body ?? cap;
    legendParts = r.legends ? asParts(r.legends) : asParts(r.legend ?? null);
    legendAfterDish = r.afterDish ?? null;
  } else if (hasLegend(p)) {
    legendSkipped = true;
  }

  const dish = (m) => (convex ? m : addDish(m, p, face, wTop, dTop));
  cap = dish(cap);
  legendParts = legendParts.map((x) => ({ ...x, manifold: dish(x.manifold) }));
  // raised: ディッシュ後の天面に沿って盛り上げる
  if (legendAfterDish) legendParts = asParts(legendAfterDish(dish));

  // ホーミング (ディッシュの後で天面に盛る)
  const homing = homingSolid(p, face, flat, ctx);
  let homingPart = null;
  if (homing) {
    if (options.splitHoming) homingPart = homing;
    else cap = add(cap, homing);
    legendParts = legendParts.map((x) => ({ ...x, manifold: dropSlivers(sub(x.manifold, homing)) }))
      .filter((x) => x.manifold && x.manifold.volume() >= 1e-6);
  }

  cap = addStem(cap, p, ctx);
  // 天面の厚みいっぱいの埋め込みは、空洞の天井の先 (EPS) まで出るので、ステムの上端と重なることがある。重なる分は埋め込みの側に残す
  if (p.legend_mode === 'inlay' && p.legend_inlay_full === true) {
    for (const x of legendParts) cap = dropSlivers(sub(cap, x.manifold));
  }
  if (homingPart) {
    homingPart = dropSlivers(sub(homingPart, cap));   // 本体と重ならない分だけ
    if (!homingPart || homingPart.volume() < 1e-6) homingPart = null;
  }

  const n = countSolids(cap);
  if (n !== 1) {
    throw new TiltThicknessError(
      `本体が ${n} 個の solid に割れました (割れたままの形は返しません)。`
      + `条件: tilt_x=${str(p.tilt_x)}, tilt_y=${str(p.tilt_y)}, cap_height=${str(p.cap_height)}, `
      + `top_thickness=${str(p.top_thickness)}, ディッシュ=${p.dish_type}, 刻印=${hasLegend(p) ? p.legend_mode : 'なし'}。`
      + '天面の厚み・ディッシュ・チルトの組み合わせを見直してください (天面の厚みを増やすか、チルトを小さくする)');
  }

  const parts = [{ name: 'body', role: 'body', manifold: cap }];
  for (const x of legendParts) parts.push(x);
  if (homingPart) parts.push({ name: 'homing', role: 'homing', manifold: homingPart });
  return { parts, face: { center: face.center, normal: face.normal }, legendSkipped };
}

/**
 * 1 つの STL にまとめるときの部品 (旧 build_keycap_single_parts)。inlay は刻印の部品を入れず、溝のある本体だけ
 * (本体と刻印を重ねると同じ面が二重になり、色も分けられないため)。raised は盛り上がる部品が本体に接するだけなので、そのまま。
 * 使わない部品はここで解放する。
 */
export function buildKeycapSingleParts(params, options = {}) {
  const p = withDefaults(params);
  const r = buildKeycapParts(p, options);
  if (p.legend_mode === 'inlay' && r.parts.length > 1) {
    const isLegend = (x) => x.role === 'legend' || x.role === 'image';
    const keep = r.parts.filter((x) => !isLegend(x));
    disposeParts(r.parts.filter(isLegend));
    return { ...r, parts: keep };
  }
  return r;
}

/** 部品の manifold を解放する */
export function disposeParts(parts) {
  for (const x of parts || []) {
    try { x.manifold.delete(); } catch { /* 既に解放済み */ }
  }
}

/**
 * 1 個のキーを作り、メッシュ (manifold の Mesh: vertProperties / numProp / triVerts) と寸法と知らせにして返す。
 * WASM のメモリは解放済み。戻り値 {parts: [{name, role, mesh, volume}], dims, notes}
 */
export function generateKeycap(params, options = {}) {
  const p = withDefaults(params);
  const { parts, notes, legendSkipped } = buildKeycapParts(p, options);
  try {
    const dims = measureDims(p, bboxOf(parts.map(x => x.manifold)));
    return {
      parts: parts.map(x => ({
        name: x.name, role: x.role, ...(x.color ? { color: x.color } : {}), mesh: x.manifold.getMesh(), volume: x.manifold.volume(),
      })),
      dims, notes, legendSkipped,
    };
  } finally {
    disposeParts(parts);
  }
}
