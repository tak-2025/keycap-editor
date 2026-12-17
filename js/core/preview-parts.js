/**
 * 3D プレビュー用: エンジンが返す部品 (本体と刻印が別のメッシュ) の扱いと、表示の色。
 * 部品は {role, positions: Float32Array, normals: Float32Array} (三角形ごとに 3 頂点。STL を介さない)。
 * 色は要求にもエンジンのキャッシュのキーにも入れない。表示するとき (材質) に付ける。
 * 純粋関数だけ (DOM・Three.js に触らない)。
 */

const HEX = /^#[0-9a-fA-F]{6}$/;

/** 色の指定 (#RRGGBB) なら大文字で返し、そうでなければ null。 */
export function normColor(c) {
  return typeof c === 'string' && HEX.test(c) ? c.toUpperCase() : null;
}

/** プレビューの要求から色を外す (色だけ変わったときは形を作り直さない)。{req, colors: {body, legend}} */
export function splitColors(params) {
  const { body_color, legend_color, ...req } = params ?? {};
  return { req, colors: { body: body_color ?? null, legend: legend_color ?? null } };
}

/** 形を表す文字列 (キーの順番によらない。同じ形なら同じ文字列) */
export function shapeKey(params) {
  const p = params ?? {};
  return JSON.stringify(Object.keys(p).sort().filter(k => p[k] !== undefined).map(k => [k, p[k]]));
}

/** 部品の positions 全体の外接箱 {min, max} ({x, y, z})。部品がなければ null */
export function partsBox(parts) {
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  let any = false;
  for (const p of parts ?? []) {
    const a = p.positions;
    for (let i = 0; i + 2 < a.length; i += 3) {
      any = true;
      if (a[i] < min.x) min.x = a[i];
      if (a[i] > max.x) max.x = a[i];
      if (a[i + 1] < min.y) min.y = a[i + 1];
      if (a[i + 1] > max.y) max.y = a[i + 1];
      if (a[i + 2] < min.z) min.z = a[i + 2];
      if (a[i + 2] > max.z) max.z = a[i + 2];
    }
  }
  return any ? { min, max } : null;
}

/** 複数のジオメトリ全体の外接箱 {min, max} (computeBoundingBox 済みの Three.js のジオメトリ)。 */
export function unionBox(geometries) {
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const g of geometries) {
    g.computeBoundingBox();
    for (const k of ['x', 'y', 'z']) {
      min[k] = Math.min(min[k], g.boundingBox.min[k]);
      max[k] = Math.max(max[k], g.boundingBox.max[k]);
    }
  }
  return { min, max };
}

/**
 * 部品 -> Three.js の BufferGeometry (TypedArray をそのまま属性にする。写さない)。
 * THREE は three.js のモジュール (このファイルは three を import しない)。
 */
export function partsToGeometries(THREE, parts) {
  return parts.map(p => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(p.normals, 3));
    return g;
  });
}

/**
 * 表示する色。本体は body_color (なければ fallback = テーマの既定色)。
 * 刻印は legend_color (なければ今までどおり本体と同じ色)。
 * @returns {{body: string|number, legend: string|number}}
 */
export function displayColors(bodyColor, legendColor, fallback) {
  const body = normColor(bodyColor) ?? fallback;
  return { body, legend: normColor(legendColor) ?? body };
}

/**
 * 部品 1 つの表示色。画像の刻印の部品 (role 'image') は部品が持つ色 (パレットの色)、刻印は legend、それ以外は本体。
 * d は displayColors の結果。partColor は部品の color (画像の部品だけが持つ)。色が読めないときは本体の色。
 */
export function roleColor(role, partColor, d) {
  if (role === 'image') return normColor(partColor) ?? d.body;
  return role === 'legend' ? d.legend : d.body;
}
