/**
 * 3D プレビューの「見る向き」と「断面」の計算 (純粋関数。Three.js に依存しない)。
 * 座標は形の座標 (XY が底面、Z+ が上、前は -Y)。box = {min: {x,y,z}, max: {x,y,z}} (形の外接箱 mm)。
 */

/** 見る向きの一覧 (表示の順)。dir は注視点からカメラへの向き (正規化前)。上・下は真上 / 真下だと上方向 (Z) と平行になるので、わずかに前へずらす */
export const VIEWS = [
  { id: 'oblique', label: '斜め', title: '斜め上から (既定)', dir: [0.7, -1, 0.8] },
  { id: 'front', label: '正面', title: '正面 (前) から', dir: [0, -1, 0] },
  { id: 'side', label: '横', title: '横 (右) から', dir: [1, 0, 0] },
  { id: 'top', label: '上', title: '真上から', dir: [0, -0.02, 1] },
  { id: 'bottom', label: '下', title: '真下 (裏側) から。くり抜きとステムが見える', dir: [0, -0.02, -1] },
];

export const DEFAULT_VIEW = 'oblique';

export function isViewId(id) {
  return VIEWS.some(v => v.id === id);
}

const unit = (v) => { const L = Math.hypot(...v); return v.map(x => x / L); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** 正規化した、注視点からカメラへの向き。知らない id は既定 */
export function viewDir(id) {
  const v = VIEWS.find(x => x.id === id) ?? VIEWS[0];
  return unit(v.dir);
}

export function boxCenter(box) {
  return ['x', 'y', 'z'].map(k => (box.min[k] + box.max[k]) / 2);
}

/**
 * 見る向き dir (注視点からカメラへ) のまま、箱がちょうど画角に入る距離 (注視点 = 箱の中心から)。
 * 箱の 8 つの角を、カメラの右・上・奥行きの向きに分けて、画角に入る距離を求める。margin 倍の余白を付け、minDist 未満にはしない。
 * fov は縦の画角 (度)、aspect は 幅 / 高さ、up はカメラの上方向 (既定は Z)。
 */
export function fitDistance(box, dir, { fov = 40, aspect = 1, minDist = 0, margin = 1.12, up = [0, 0, 1] } = {}) {
  const c = boxCenter(box);
  const d = unit(dir);
  const fwd = d.map(x => -x);
  const right = unit(cross(fwd, up));
  const upv = unit(cross(right, fwd));
  const tv = Math.tan((fov * Math.PI / 180) / 2);
  const th = tv * aspect;
  let dist = 0;
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
    const o = [x - c[0], y - c[1], z - c[2]];
    const depth = dot(o, d);   // カメラ側に出ている分
    dist = Math.max(dist, depth + Math.abs(dot(o, right)) / th, depth + Math.abs(dot(o, upv)) / tv);
  }
  return Math.max(dist * margin, minDist);
}

// ---- 断面 ----

/** 断面の向き。x = 左右の中心を通る面 (横から見た断面)、y = 前後の中心を通る面 (正面から見た断面) */
export const SECTION_AXES = [
  { id: 'x', label: '左右', title: '左右方向の中心で切る (横から見た断面)' },
  { id: 'y', label: '前後', title: '前後方向の中心で切る (正面から見た断面)' },
];

export const DEFAULT_SECTION_AXIS = 'x';

export function isSectionAxis(id) {
  return id === 'x' || id === 'y';
}

/** 切り口の位置の範囲: 中心 center (その軸の箱の中心) と、中心からのずれの範囲 [min, max] (= ± 箱の半分の幅) */
export function sectionRange(box, axis) {
  const a = axis === 'y' ? 'y' : 'x';
  const half = (box.max[a] - box.min[a]) / 2;
  return { center: (box.max[a] + box.min[a]) / 2, min: -half, max: half };
}

/** 中心からのずれ offset を、範囲に収める (数でなければ 0) */
export function clampOffset(box, axis, offset) {
  const { min, max } = sectionRange(box, axis);
  const v = Number.isFinite(offset) ? offset : 0;
  return Math.min(max, Math.max(min, v));
}

/**
 * 切り取る平面。Three.js の clippingPlanes は「平面からの符号付きの距離が負の側」を消す (normal・constant の向き)。
 *   x: 切り口より x が大きい側を消す → 横 (+x) から切り口が見える
 *   y: 切り口より y が小さい側 (前側) を消す → 正面 (-y) から切り口が見える
 * 戻り値: {normal, constant, point (平面上の点), viewFrom (切り口を見るカメラの向き)}。offset は範囲に収める。
 */
export function sectionPlane(box, axis, offset = 0) {
  const a = axis === 'y' ? 'y' : 'x';
  const pos = sectionRange(box, a).center + clampOffset(box, a, offset);
  const c = boxCenter(box);
  if (a === 'x') {
    return { normal: [-1, 0, 0], constant: pos, point: [pos, c[1], c[2]], viewFrom: [1, -0.45, 0.45] };
  }
  return { normal: [0, 1, 0], constant: -pos, point: [c[0], pos, c[2]], viewFrom: [0.45, -1, 0.45] };
}

/** 表示用の位置の文字 (mm、符号付き、小数 1 桁) */
export function offsetText(v) {
  const r = Math.round((Number.isFinite(v) ? v : 0) * 10) / 10;
  return (r > 0 ? '+' : r < 0 ? '−' : '±') + Math.abs(r).toFixed(1);
}
