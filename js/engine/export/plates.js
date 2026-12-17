// プレート (造形エリア 1 枚分) の計画と出力、プリントレイアウト、一括 ZIP の組み立て。
// 旧 archive/backend/export/plates.py + print_layout.py + zip.py (+ api/routes の ZIP 構成) の移植。
//
// 形状生成 (geometry/build.js) には依存しない。パーツのメッシュは呼び出し側が作って渡す:
//   Mesh = manifold 形 { vertProperties: Float32Array, numProp, triVerts: Uint32Array }
//   Part = { role: 'body' | 'legend' | 'image' | 'homing', name, mesh, color? }   (image は画像の刻印の色ごとの部品。color = パレットの色)
//   partsByKey = 形ごとのパーツの一覧 ({ [paramsKey(params)]: Part[] } か Map か、(params, shapeKey) => Part[] の関数)
//   形のキー (shapeKey) は paramsKey(params): 色 (body_color / legend_color) を除いた全パラメータの JSON。
//   同じ形のキーは 1 回だけ生成すればよい。shapeGroups(keys) が、生成が要る形 (params) と、その形を使うキー ID を返す。
//
// キーの一覧 keys は [{ keyId, params }] (keyId は省略可。[keyId, params] の組や { key_id, params } でもよい)。
// 個数 (count) の展開は domain/counts.js の expandCounts でしてから渡す。
// 設定 settings は 旧 API の本文と同じ snake_case の名前 (bed_x_mm, margin_mm, tilt_deg ...)。省略した値は既定値。
//
// 計算 (配置・傾斜・検査・エラー文言) は旧版と同じ。出力は { files, plan, zip }:
//   files = { 名前: Uint8Array | string } (旧版の ZIP の中身。layout.json は文字列)、zip = それを fflate で ZIP にしたもの。

import { strToU8, zipSync } from '../../../vendor/fflate/fflate.js';   // Worker でも読めるように相対パス (vendor/sync.mjs)
import { PackingError, pack } from '../layout/packing.js';
import { heightOf, placementMatrix } from '../layout/plate.js';
import { TILT_EPS, compose, tiltExtent, tiltFloorMatrix, trisVertices } from '../layout/tilt.js';
import { affineMesh, bboxMesh } from '../layout/transform.js';
import { calcPositions } from '../layout/grid.js';
import { fullHeightMm, hasLegend, hasTextLegend, keyDepthMm, keyWidthMm } from '../domain/params.js';
import { imageColorsUsed, legendImageColors } from '../domain/legend-image.js';
import { meshToBinaryStl, mergeMeshes } from './stl.js';
import { SLICERS, build3mf } from './threemf.js';

export { PackingError };

// 実際のメッシュが外寸の見積りからはみ出してよい量 (mm)。浮動小数と STL の丸め用。
const TOL = 0.01;

export const MAX_BATCH_KEYS = 200;                 // 一括系 (batch_generate / print_layout / plates) のキー数の上限
export const LAYER_HEIGHT_MIN = 0.02;              // 積層ピッチ (layer_height_mm) の範囲 mm
export const LAYER_HEIGHT_MAX = 0.6;
export const FORMATS = ['stl', '3mf'];

// ---- エラー ----

/** あるキーの生成が、パラメータの問題で失敗した (inlay の厚み不足など)。どのキーかを keyIds に持つ。 */
export class PlateKeyError extends Error {
  constructor(keyIds, cause) {
    const label = keyIds.map((k) => (k == null ? '(key_id なし)' : String(k))).join(', ');
    super(`キー ${label}: ${cause?.message ?? cause}`);
    this.name = 'PlateKeyError';
    this.keyIds = keyIds;
    this.cause = cause;
  }
}

/** 使っている色の種類が、プリンターの色数より多い。 */
export class ColorLimitError extends Error {
  constructor(colors, limit) {
    super(`使っている色が ${colors.length} 色あり、プリンターの色数 ${limit} を超えています: ${colors.join(', ')}`);
    this.name = 'ColorLimitError';
    this.colors = colors;
    this.limit = limit;
  }
}

/** 設定や要求の値が範囲外 (旧版では API の検証で 422 にしていたもの)。 */
export class PlateSettingsError extends Error {
  constructor(message) { super(message); this.name = 'PlateSettingsError'; }
}

/** 一括の生成を途中で打ち切る (個別のキーのエラーとしては扱わない)。 */
export class BatchAborted extends Error {
  constructor(message) { super(message); this.name = 'BatchAborted'; }
}
/** 一括の生成が全体の時間の上限を超えた。 */
export class BatchTimeout extends BatchAborted {
  constructor(message) { super(message); this.name = 'BatchTimeout'; }
}
/** 同時生成の枠を待つ時間の上限を超えた。 */
export class SlotBusy extends BatchAborted {
  constructor(message) { super(message); this.name = 'SlotBusy'; }
}

// ---- Python 互換の書式 ----

/** Python の f"{v:.{n}f}" (同点は偶数丸め。toFixed は同点で大きい方) */
export function pyFixed(v, n) {
  const s = v.toFixed(n);
  const long = Math.abs(v).toFixed(Math.min(100, n + 30));
  const dot = long.indexOf('.');
  if (/^50*$/.test(long.slice(dot + 1 + n))) {
    const trunc = long.slice(0, dot + 1 + n).replace(/\.$/, '');
    if (Number(trunc[trunc.length - 1]) % 2 === 0) return (v < 0 ? '-' : '') + trunc;
  }
  return s;
}

/** Python の f"{v:g}" (有効数字 6 桁、末尾の 0 は消す) */
export function pyG(v) {
  if (v === 0) return '0';
  if (!Number.isFinite(v)) return String(v);
  const exp = Number(v.toExponential(5).split('e')[1]);
  if (exp < -4 || exp >= 6) {
    const [m, e] = v.toExponential(5).split('e');
    const mant = m.includes('.') ? m.replace(/0+$/, '').replace(/\.$/, '') : m;
    const ee = Number(e);
    return `${mant}e${ee < 0 ? '-' : '+'}${String(Math.abs(ee)).padStart(2, '0')}`;
  }
  const s = v.toFixed(Math.max(0, 5 - exp));
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

// Python の round(v, 4)
const round4 = (v) => Number(pyFixed(v, 4));

// ---- 設定・キーの正規化 ----

const SETTING_SPECS = {
  bed_x_mm: [180.0, 50.0, 600.0],
  bed_y_mm: [180.0, 50.0, 600.0],
  bed_z_mm: [180.0, 50.0, 600.0],
  margin_mm: [5.0, 0.0, 50.0],
  gap_mm: [3.0, 0.0, 20.0],
  tilt_deg: [0.0, 0.0, 180.0],
};

/** 既定値を補うだけ (旧 PlateSettings のデータクラス。範囲は検査しない。planPlates / exportPlates はこちらを使う)。 */
export function fillPlateSettings(raw = {}) {
  const src = raw ?? {};
  const out = {};
  for (const [name, [def]] of Object.entries(SETTING_SPECS)) out[name] = src[name] ?? def;
  out.orientation = src.orientation ?? 'top_up';
  out.colors = src.colors ?? 1;
  out.allow_rotate = Boolean(src.allow_rotate ?? false);
  return out;
}

/** 旧 PlateRequest (API) の検証 + 既定値。範囲外は PlateSettingsError。画面の入力を受けるところで使う。 */
export function normalizePlateSettings(raw = {}) {
  const out = fillPlateSettings(raw);
  for (const [name, [, lo, hi]] of Object.entries(SETTING_SPECS)) {
    const v = out[name];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) {
      throw new PlateSettingsError(`${name} は ${lo} 以上 ${hi} 以下の数にしてください: ${v}`);
    }
  }
  if (out.orientation !== 'top_up' && out.orientation !== 'top_down') {
    throw new PlateSettingsError(`orientation は top_up か top_down: ${out.orientation}`);
  }
  if (!Number.isInteger(out.colors) || out.colors < 1 || out.colors > 16) {
    throw new PlateSettingsError(`colors は 1 以上 16 以下の整数にしてください: ${out.colors}`);
  }
  return out;
}

/** 積層ピッチ (null 可) の範囲検査。 */
export function checkLayerHeight(v) {
  if (v == null) return null;
  if (typeof v !== 'number' || !(v >= LAYER_HEIGHT_MIN && v <= LAYER_HEIGHT_MAX)) {
    throw new PlateSettingsError(`layer_height_mm は ${LAYER_HEIGHT_MIN} 以上 ${LAYER_HEIGHT_MAX} 以下にしてください: ${v}`);
  }
  return v;
}

function checkFormat(fmt, slicer) {
  if (!FORMATS.includes(fmt)) throw new Error(`format は stl か 3mf: ${fmt}`);
  if (!SLICERS.includes(slicer)) throw new Error(`slicer は ${SLICERS.join(', ')} のどれか: ${slicer}`);
}

/** キーの一覧を [{ keyId, params }] にそろえる。 */
export function toKeyList(keys) {
  return keys.map((k) => {
    if (Array.isArray(k)) return { keyId: k[0] ?? null, params: k[1] };
    return { keyId: k.keyId ?? k.key_id ?? null, params: k.params };
  });
}

/** キー数の検査 (旧 API: 空は 400、200 個超は 400)。what = 「生成」「配置」など。 */
export function checkKeyCount(n, what = '生成') {
  if (n === 0) throw new PlateSettingsError('keys が空です');
  if (n > MAX_BATCH_KEYS) throw new PlateSettingsError(`一度に${what}できるキーは${MAX_BATCH_KEYS}個以下です`);
}

// ---- 形のキー (旧 cache.params_key) ----

const COLOR_FIELDS = ['body_color', 'legend_color'];

function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** 文字列のハッシュ (cyrb53 を 2 つ。16 進 26 桁)。画像の画素のような大きな値を、形のキーで短くするため */
export function hashString(str) {
  const one = (seed) => {
    let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
  };
  return `${one(0)}${one(0x9e3779b9)}`.slice(0, 26);
}

/**
 * 同じ形 = 同じ文字列。色は形に影響しないので入れない。
 * 画像の刻印 (legend_image) のパレットの色は、画素の割り当てを変えるので入れる。画素 (rgba) と SVG はハッシュにして短くする。
 */
export function paramsKey(params) {
  const d = { ...params };
  for (const f of COLOR_FIELDS) delete d[f];
  const img = d.legend_image;
  if (img && typeof img === 'object') {
    d.legend_image = { ...img };
    for (const k of ['rgba', 'svg']) {
      if (typeof img[k] === 'string') d.legend_image[k] = `#${img[k].length}:${hashString(img[k])}`;
    }
  }
  return stable(d);
}

/** 生成が要る形の一覧: { uniq: Map(shapeKey -> params), idsBy: Map(shapeKey -> keyId[]) } */
export function shapeGroups(keys) {
  const uniq = new Map(), idsBy = new Map();
  for (const { keyId, params } of toKeyList(keys)) {
    const k = paramsKey(params);
    if (!uniq.has(k)) uniq.set(k, params);
    if (!idsBy.has(k)) idsBy.set(k, []);
    idsBy.get(k).push(keyId);
  }
  return { uniq, idsBy };
}

function partsOf(partsByKey, shapeKey, params) {
  let v;
  if (typeof partsByKey === 'function') v = partsByKey(params, shapeKey);
  else if (partsByKey instanceof Map) v = partsByKey.get(shapeKey);
  else v = partsByKey?.[shapeKey];
  if (!Array.isArray(v) || !v.length) throw new Error('形のパーツがありません (partsByKey に paramsKey(params) の項目が必要です)');
  return v;
}

// ---- 色 ----

export const normColor = (c) => (c == null ? null : c.toUpperCase());

/**
 * 生成前に分かる部品の役割の一覧 (刻印を別部品にするのは inlay / raised で文字があるとき)。
 * 画像の刻印 (inlay / raised) は、塗る色ごとに 'image' (色は imageColorsOf)、文字もあれば 'legend' も入る。
 */
export function expectedRoles(p) {
  if (imageColorsUsed(p)) {
    return ['body', ...(hasTextLegend(p) ? ['legend'] : []), ...legendImageColors(p.legend_image).map(() => 'image')];
  }
  return (p.legend_mode !== 'engrave' && hasLegend(p)) ? ['body', 'legend'] : ['body'];
}

/** 部品の色。画像の刻印の部品 (role 'image') は部品が持つ色 (part.color = パレットの色) */
export function partColor(p, role, part = null) {
  if (role === 'image') return normColor(part?.color ?? null);
  return normColor(role === 'legend' ? p.legend_color : p.body_color);
}

/** 色を指定している部品の色の一覧 (出てきた順、重複なし、大文字の #RRGGBB)。画像の刻印の塗る色も入る。 */
export function colorsUsed(keys) {
  const out = [];
  const push = (c) => { if (c !== null && !out.includes(c)) out.push(c); };
  for (const { params: p } of toKeyList(keys)) {
    for (const role of expectedRoles(p)) if (role !== 'image') push(partColor(p, role));
    if (imageColorsUsed(p)) for (const c of legendImageColors(p.legend_image)) push(normColor(c));
  }
  return out;
}

/** 使っている色の種類が settings.colors を超えたら ColorLimitError。使っている色の一覧を返す。 */
export function checkColors(keys, settings) {
  const used = colorsUsed(keys);
  const limit = settings.colors ?? 1;
  if (used.length > limit) throw new ColorLimitError(used, limit);
  return used;
}

export function colorTag(c) {
  return c == null ? 'nocolor' : c.replace(/^#+/, '').toLowerCase();
}

// ---- 計画 (形を作らず、外寸だけで配置を決める) ----

function placementJson(pl, keyId) {
  return {
    index: pl.index, key_id: keyId,
    x: round4(pl.x), y: round4(pl.y), rotation: pl.rotation,
    width: round4(pl.width), depth: round4(pl.depth),
  };
}

/** 配置だけを計算する。入らないキーがあれば PackingError。 */
export function planPlates(keys, settings) {
  const s = fillPlateSettings(settings);
  const list = toKeyList(keys);
  const tilt = s.tilt_deg > TILT_EPS ? s.tilt_deg : 0.0;
  if (tilt && s.orientation !== 'top_up') {
    throw new PackingError('傾斜角を指定したときは、天面を下にできません (傾けた向きで床に置くため)。'
      + '向きを「天面を上」にするか、傾斜角を 0 にしてください。');
  }
  // 傾けると外形が変わる: 外接直方体を回した大きさで見積もる (実メッシュはこれ以下。出力時に実際の形で検査する)
  // 高さは cap_height ではなく全高 (ステムの突き出し・浮き出し・ホーミングを含む)。傾けると奥行きに効く
  const exts = list.map(({ params: p }) => (tilt
    ? tiltExtent(keyWidthMm(p), keyDepthMm(p), fullHeightMm(p), tilt)
    : [keyWidthMm(p), keyDepthMm(p), fullHeightMm(p)]));
  const tooTall = [];
  exts.forEach((e, i) => { if (e[2] > s.bed_z_mm + 1e-9) tooTall.push(`#${i} (高さ ${pyFixed(e[2], 1)}mm)`); });
  if (tooTall.length) {
    throw new PackingError(`造形エリアの高さ ${pyG(s.bed_z_mm)}mm を超えるキー: ${tooTall.join(', ')}`
      + (tilt ? ` (傾斜 ${pyG(tilt)} 度を含む)` : ''));
  }
  const sizes = exts.map((e) => [e[0], e[1]]);
  const plates = pack(sizes, s.bed_x_mm, s.bed_y_mm, s.margin_mm, s.gap_mm, s.allow_rotate);
  return {
    bed: { x: s.bed_x_mm, y: s.bed_y_mm, z: s.bed_z_mm, margin: s.margin_mm, gap: s.gap_mm },
    orientation: s.orientation,
    colors: s.colors,
    allow_rotate: s.allow_rotate,
    tilt_deg: tilt,
    plate_count: plates.length,
    plates: plates.map((plate, n) => ({
      index: n + 1,
      keys: plate.map((pl) => placementJson(pl, list[pl.index].keyId)),
    })),
  };
}

// ---- 3MF の objects / items (旧 ObjectBuilder) ----

/**
 * 3MF の objects / items を作る (プレートと 1 枚の 3MF で共通)。
 * 同じ形・同じ色のキーは 1 つの object を共有する (prusa を除く。prusa はインスタンスが潰されるため別 object)。
 * メッシュは呼び出し側のものをそのまま使う (同じ Mesh オブジェクトなら XML も使い回される)。
 */
export class ObjectBuilder {
  constructor(slicer) {
    this.slicer = slicer;
    this.objects = [];
    this.items = [];
    this._index = new Map();
  }

  /** parts = [{ role, name, mesh }]。matrix = 配置の 3x4 行列。 */
  add(i, keyId, params, shapeKey, parts, matrix) {
    const colors = parts.map((pt) => partColor(params, pt.role, pt));
    const idxKey = `${shapeKey}\u0000${JSON.stringify(colors)}`;
    let oi = this._index.get(idxKey);
    if (oi === undefined || this.slicer === 'prusa') {
      const name = keyId == null ? `key_${i}` : `key_${i}_${keyId}`;
      this.objects.push({
        name,
        parts: parts.map((pt, j) => ({ mesh: pt.mesh, name: pt.name, color: colors[j] })),
      });
      oi = this.objects.length - 1;
      this._index.set(idxKey, oi);
    }
    this.items.push({ objectIndex: oi, transform: matrix });
  }
}

/**
 * 1 枚のプレートの 3MF 用 { objects, items }。
 * plateKeys = [{ index, keyId, params }]、matrices = plateKeys と同じ順の配置の 3x4 行列。
 */
export function buildPlateObjects(plateKeys, partsByKey, matrices, slicer = 'generic') {
  if (!SLICERS.includes(slicer)) throw new Error(`slicer は ${SLICERS.join(', ')} のどれか: ${slicer}`);
  const b = new ObjectBuilder(slicer);
  plateKeys.forEach((pk, n) => {
    const k = paramsKey(pk.params);
    b.add(pk.index, pk.keyId ?? pk.key_id ?? null, pk.params, k, partsOf(partsByKey, k, pk.params), matrices[n]);
  });
  return { objects: b.objects, items: b.items };
}

// ---- メッシュの補助 ----

/** 三角形に使われている頂点の [x,y,z] の並び (傾斜の計算用) */
function meshVertices(mesh) {
  const { vertProperties: vp, numProp: np, triVerts } = mesh;
  const seen = new Uint8Array(Math.floor(vp.length / np));
  const out = [];
  for (let i = 0; i < triVerts.length; i++) {
    const v = triVerts[i];
    if (seen[v]) continue;
    seen[v] = 1;
    out.push([vp[v * np], vp[v * np + 1], vp[v * np + 2]]);
  }
  return out;
}

function bboxOfMeshes(meshes) {
  let lo = null, hi = null;
  for (const m of meshes) {
    const [a, b] = bboxMesh(m);
    lo = lo ? lo.map((v, i) => Math.min(v, a[i])) : a;
    hi = hi ? hi.map((v, i) => Math.max(v, b[i])) : b;
  }
  if (!lo) throw new Error('三角形がありません');
  return [lo, hi];
}

function transformBbox(bbox, m) {
  const [[x0, y0, z0], [x1, y1, z1]] = bbox;
  const pts = [];
  for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) {
    pts.push([0, 1, 2].map((r) => m[r][0] * x + m[r][1] * y + m[r][2] * z + m[r][3]));
  }
  return [[0, 1, 2].map((r) => Math.min(...pts.map((p) => p[r]))),
    [0, 1, 2].map((r) => Math.max(...pts.map((p) => p[r])))];
}

function checkInside(bbox, m, s, i) {
  const [lo, hi] = transformBbox(bbox, m);
  if (lo[0] < s.margin_mm - TOL || lo[1] < s.margin_mm - TOL
    || hi[0] > s.bed_x_mm - s.margin_mm + TOL || hi[1] > s.bed_y_mm - s.margin_mm + TOL) {
    throw new PackingError(`キー #${i} の実際の形が、見積りの外寸から造形エリアの外にはみ出します`);
  }
}

const ZIP_MTIME = new Date(1980, 0, 1);

/** { 名前: Uint8Array | string } -> ZIP (Uint8Array)。時刻は固定。 */
export function zipFiles(files) {
  const input = {};
  for (const [name, data] of Object.entries(files)) {
    input[name] = [typeof data === 'string' ? strToU8(data) : data, { level: 6, mtime: ZIP_MTIME }];
  }
  return zipSync(input);
}

// ---- プレートの出力 ----

/**
 * プレートごとのファイルと layout.json を作る。戻り値 { files, plan, zip }。
 *
 * - 3mf: plate_01.3mf ... キーごとに部品 (本体 / 刻印) を components で束ね、部品ごとに色を付ける。
 * - stl: 色の指定がなければ plate_01.stl ...。指定があれば、プレートごと・部品の役割ごと・色ごとに
 *   別の STL (plate_01_body_ffffff.stl, plate_01_legend_000000.stl)。同じ座標系なので、
 *   スライサーで「部品として読み込む」と位置がそろう。
 * 色の種類が settings.colors を超えたら ColorLimitError (形の検査の前に判定する)。
 * 入らなければ PackingError。
 * slicer / layerHeightMm は 3mf のみ (threemf.js の説明を参照)。
 */
export function exportPlates(keys, settings, fmt, partsByKey, { slicer = 'generic', layerHeightMm = null } = {}) {
  checkFormat(fmt, slicer);
  const s = fillPlateSettings(settings);
  const list = toKeyList(keys);
  const plan = planPlates(list, s);
  const used = checkColors(list, s);

  // 形ごとのパーツ・外形
  const partsBy = new Map(), bboxBy = new Map(), tiltBy = new Map();
  for (const { params } of list) {
    const k = paramsKey(params);
    if (partsBy.has(k)) continue;
    const parts = partsOf(partsByKey, k, params);
    partsBy.set(k, parts);
    bboxBy.set(k, bboxOfMeshes(parts.map((p) => p.mesh)));
  }
  // 傾斜: キーごとに傾けて最低点を z=0 に寄せる行列。傾けたあとの外形に置き換える
  if (s.tilt_deg > TILT_EPS) {
    for (const [k, parts] of partsBy) {
      const verts = parts.flatMap((p) => meshVertices(p.mesh));
      const [tm, ext] = tiltFloorMatrix(bboxBy.get(k), verts, s.tilt_deg);
      tiltBy.set(k, tm);
      bboxBy.set(k, [[0.0, 0.0, 0.0], ext]);
    }
  }
  const colored = used.length > 0;

  const files = {};
  const fileNames = {};
  for (const plate of plan.plates) {
    const groups = new Map();   // role\0color -> { role, color, meshes }
    const plateKeys = [], matrices = [];
    for (const pl of plate.keys) {
      const i = pl.index;
      const { keyId, params } = list[i];
      const k = paramsKey(params);
      const bbox = bboxBy.get(k);
      if (heightOf(bbox) > s.bed_z_mm + TOL) {
        throw new PackingError(`キー #${i} の高さ ${pyFixed(heightOf(bbox), 1)}mm が造形エリアの高さ ${pyG(s.bed_z_mm)}mm を超えます`);
      }
      let m = placementMatrix(bbox, s.orientation, pl.rotation, pl.x, pl.y);
      checkInside(bbox, m, s, i);
      if (tiltBy.has(k)) m = compose(m, tiltBy.get(k));   // 先に傾け、次に配置
      if (fmt === 'stl') {
        for (const pt of partsBy.get(k)) {
          const color = colored ? partColor(params, pt.role, pt) : null;
          const gk = `${pt.role}\u0000${color}`;
          if (!groups.has(gk)) groups.set(gk, { role: pt.role, color, meshes: [] });
          groups.get(gk).meshes.push(affineMesh(pt.mesh, m));
        }
      } else {
        plateKeys.push({ index: i, keyId, params });
        matrices.push(m);
      }
    }
    const n = plate.index;
    const nn = String(n).padStart(2, '0');
    let names;
    if (fmt === '3mf') {
      const { objects, items } = buildPlateObjects(plateKeys, partsBy, matrices, slicer);
      names = [`plate_${nn}.3mf`];
      files[names[0]] = build3mf(objects, items, { title: `Plate ${n}`, slicer, layerHeight: layerHeightMm });
    } else if (!colored) {
      names = [`plate_${nn}.stl`];
      const all = [...groups.values()];
      const bodyFirst = all.filter((g) => g.role === 'body' && g.color === null)
        .concat(all.filter((g) => !(g.role === 'body' && g.color === null)));
      files[names[0]] = meshToBinaryStl(emptyOr(bodyFirst.flatMap((g) => g.meshes)));
    } else {
      names = [];
      const sorted = [...groups.values()].sort((a, b) => cmp([a.role !== 'body', a.role, String(a.color ?? 'None')],
        [b.role !== 'body', b.role, String(b.color ?? 'None')]));
      for (const g of sorted) {
        const fname = `plate_${nn}_${g.role}_${colorTag(g.color)}.stl`;
        names.push(fname);
        files[fname] = meshToBinaryStl(emptyOr(g.meshes));
      }
    }
    fileNames[nn] = names;
  }
  files['layout.json'] = JSON.stringify(
    { ...plan, format: fmt, colors_used: used, files: fileNames }, null, 2);
  return { files, plan, zip: zipFiles(files) };
}

function cmp(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
}

const EMPTY_MESH = { vertProperties: new Float32Array(0), numProp: 3, triVerts: new Uint32Array(0) };
function emptyOr(meshes) { return meshes.length ? mergeMeshes(meshes) : EMPTY_MESH; }

/** キーキャップ 1 つの 3MF (部品ごとに色。生成時の座標のまま、変換なし)。parts = [{ role, name, mesh }] */
export function keycap3mf(parts, params, { title = 'Keycap', slicer = 'generic', layerHeightMm = null } = {}) {
  const obj = { name: 'keycap', parts: parts.map((pt) => ({ mesh: pt.mesh, name: pt.name, color: partColor(params, pt.role, pt) })) };
  return build3mf([obj], [{ objectIndex: 0, transform: null }], { title, slicer, layerHeight: layerHeightMm });
}

// ---- プリントレイアウト (全キーを 1 枚に並べる) ----

function checkBedBbox(bbox, bedX, bedY, bedZ) {
  const [[x0, y0, z0], [x1, y1, z1]] = bbox;
  const over = [];
  if (bedX != null && bedY != null) {   // X は折り返しの基準でもあるので、Y も指定された時だけ検査する
    if (x1 - x0 > bedX + 0.01) over.push(`横 ${pyFixed(x1 - x0, 1)}mm > X ${pyG(bedX)}mm`);
    if (y1 - y0 > bedY + 0.01) over.push(`奥行き ${pyFixed(y1 - y0, 1)}mm > Y ${pyG(bedY)}mm`);
  }
  if (bedZ != null && z1 - z0 > bedZ + 0.01) over.push(`高さ ${pyFixed(z1 - z0, 1)}mm > Z ${pyG(bedZ)}mm`);
  if (over.length) {
    throw new PackingError(`プレートに入りきりません (${over.join(', ')})。`
      + 'プレートを大きくするか、キーの数・間隔・傾きを減らしてください。');
  }
}

/** 傾けたキーの並べ方 (STL と 3MF で共通)。Y が分かれば棚詰め、なければ行で折り返す。 */
function tiltedPositions(sizes, plateWidth, gap, keysPerRow, bedY) {
  if ((keysPerRow == null) && bedY != null) {
    const plates = pack(sizes, plateWidth, bedY, 0.0, gap);
    if (plates.length > 1) {
      throw new PackingError(`プレート ${pyG(plateWidth)}x${pyG(bedY)}mm に全部は入りません (${plates.length} 枚必要)。`
        + 'プレートを大きくするか、キーを減らしてください。');
    }
    const pos = new Map(plates[0].map((pl) => [pl.index, [pl.x, pl.y]]));
    return sizes.map((_s, i) => pos.get(i));
  }
  return calcPositions(sizes, plateWidth, gap, keysPerRow);
}

const IDENT = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]];
const translation = (px, py) => [[1, 0, 0, px], [0, 1, 0, py], [0, 0, 1, 0]];

function layoutOpts(o = {}) {
  return {
    plateWidthMm: o.plateWidthMm ?? 200.0,
    gapMm: o.gapMm ?? 2.0,
    keysPerRow: o.keysPerRow ?? null,
    tiltDeg: o.tiltDeg ?? 0.0,
    zScale: o.zScale ?? 1.0,
    bedYMm: o.bedYMm ?? null,
    bedZMm: o.bedZMm ?? null,
    slicer: o.slicer ?? 'generic',
    layerHeightMm: o.layerHeightMm ?? null,
    colorsLimit: o.colorsLimit ?? null,
  };
}

/**
 * 全キーを、傾斜・Z 補正・棚詰めを含めて並べる。{ placed: [{ index, keyId, params, shapeKey, matrix }], bbox }。
 * 傾斜 (tiltDeg > 0) のときは、キーを 1 個ずつ自分の中心まわりに X 軸で回し、最低点を z=0 にして、
 * 回したあとの外形をもとに行と列へ並べ直す。プレートに入りきらなければ PackingError (2 枚には分けない)。
 */
function layoutKeys(list, partsByKey, o) {
  const tilt = o.tiltDeg > TILT_EPS ? o.tiltDeg : 0.0;
  const zs = Math.abs(o.zScale - 1.0) > 0.001 ? o.zScale : 1.0;
  const zm = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, zs, 0]];
  const baseBy = new Map();   // 形 -> { m (傾けて原点に寄せる行列、Z 補正を含む), size, bbox (変換後) }
  const partsBy = new Map();
  for (const { params } of list) {
    const k = paramsKey(params);
    if (baseBy.has(k)) continue;
    const parts = partsOf(partsByKey, k, params);
    partsBy.set(k, parts);
    const bbox = bboxOfMeshes(parts.map((p) => p.mesh));
    let m, size, m0;
    if (tilt) {
      const [tm, ext] = tiltFloorMatrix(bbox, parts.flatMap((p) => meshVertices(p.mesh)), tilt);
      m = tm; size = [ext[0], ext[1]];
    } else {
      m = IDENT; size = [keyWidthMm(params), keyDepthMm(params)];
    }
    m0 = m;
    if (zs !== 1.0) m = compose(zm, m);
    baseBy.set(k, { m, size, tilt: tilt ? m0 : IDENT, bbox: transformBbox(bbox, m) });
  }
  const sizes = list.map(({ params }) => baseBy.get(paramsKey(params)).size);
  const positions = tilt
    ? tiltedPositions(sizes, o.plateWidthMm, o.gapMm, o.keysPerRow, o.bedYMm)
    : calcPositions(sizes, o.plateWidthMm, o.gapMm, o.keysPerRow);
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const placed = list.map(({ keyId, params }, i) => {
    const shapeKey = paramsKey(params);
    const b = baseBy.get(shapeKey);
    const [px, py] = positions[i];
    const t = translation(px, py);
    const [a0, a1] = transformBbox(b.bbox, t);
    lo = lo.map((v, j) => Math.min(v, a0[j]));
    hi = hi.map((v, j) => Math.max(v, a1[j]));
    return { index: i, keyId, params, shapeKey, matrix: compose(t, b.m), tilt: b.tilt, zs, px, py };
  });
  return { placed, partsBy, bbox: [lo, hi] };
}

/**
 * 全キーを並べた 1 つの 3MF (Uint8Array)。キーごとに部品 (本体 / 刻印) を束ね、部品ごとに色を付ける
 * (プレートの 3MF と同じ ObjectBuilder)。opts = { plateWidthMm, gapMm, keysPerRow, tiltDeg, zScale, bedYMm, bedZMm,
 * slicer, layerHeightMm, colorsLimit }。colorsLimit を渡すと、使っている色の種類がそれを超えたら ColorLimitError。
 */
export function buildPrintLayout3mf(keys, partsByKey, opts = {}) {
  const o = layoutOpts(opts);
  if (!SLICERS.includes(o.slicer)) throw new Error(`slicer は ${SLICERS.join(', ')} のどれか: ${o.slicer}`);
  const list = toKeyList(keys);
  if (o.colorsLimit != null) checkColors(list, { colors: o.colorsLimit });
  const { placed, partsBy, bbox } = layoutKeys(list, partsByKey, o);
  const b = new ObjectBuilder(o.slicer);
  for (const pk of placed) b.add(pk.index, pk.keyId, pk.params, pk.shapeKey, partsBy.get(pk.shapeKey), pk.matrix);
  checkBedBbox(bbox, o.plateWidthMm, o.bedYMm, o.bedZMm);
  return build3mf(b.objects, b.items, { title: 'Print layout', slicer: o.slicer, layerHeight: o.layerHeightMm });
}

// 旧版の STL は、傾け -> Z 補正 -> 平行移動を倍精度で順に行い、最後に 1 度だけ float32 にする。
// 行列にまとめると丸めの順序が変わって最終桁が違うことがあるので、STL ではその順に計算する。
function stepwise(mesh, pk) {
  const { vertProperties: vp, numProp: np, triVerts } = mesh;
  const n = Math.floor(vp.length / np);
  const out = new Float32Array(n * 3);
  const t = pk.tilt;
  for (let i = 0; i < n; i++) {
    const x = vp[i * np], y = vp[i * np + 1], z = vp[i * np + 2];
    const X = t[0][0] * x + t[0][1] * y + t[0][2] * z + t[0][3];
    const Y = t[1][0] * x + t[1][1] * y + t[1][2] * z + t[1][3];
    let Z = t[2][0] * x + t[2][1] * y + t[2][2] * z + t[2][3];
    if (pk.zs !== 1.0) Z *= pk.zs;
    out[i * 3] = X + pk.px; out[i * 3 + 1] = Y + pk.py; out[i * 3 + 2] = Z;
  }
  return { vertProperties: out, numProp: 3, triVerts: triVerts.slice() };
}

/**
 * 全キー (全部品をまとめたもの) を並べた 1 つの Binary STL (Uint8Array)。並べ方は buildPrintLayout3mf と同じ。
 * keys が空なら空の STL。
 */
export function buildPrintLayoutStl(keys, partsByKey, opts = {}) {
  const o = layoutOpts(opts);
  const list = toKeyList(keys);
  const { placed, partsBy, bbox } = layoutKeys(list, partsByKey, o);
  const meshes = placed.map((pk) => stepwise(mergeMeshes(partsBy.get(pk.shapeKey).map((p) => p.mesh)), pk));
  if (meshes.length) checkBedBbox(bbox, o.plateWidthMm, o.bedYMm, o.bedZMm);
  return meshToBinaryStl(emptyOr(meshes));
}

// ---- 一括 ZIP (旧 zip.build_batch_zip と api/routes/batch.py) ----

const SAFE_RE = /[^\p{L}\p{N}_\-.]/gu;
const safeName = (s, max) => Array.from(String(s).replace(SAFE_RE, '_')).slice(0, max).join('');

/** keycap_{key_id}.{ext} のファイル名 (ファイル名として安全な文字に変換、key_id は 64 文字、接頭辞は 100 文字まで)。 */
export function batchFileName(keyId, ext = 'stl', filePrefix = '') {
  return `${safeName(filePrefix || '', 100) || 'keycap'}_${safeName(keyId, 64)}.${ext}`;
}

/**
 * [{ keyId, params }] から keycap_{key_id}.{ext} を詰めた ZIP を作る。戻り値 { files, zip, errors }。
 * generate(params, keyId) は、そのキーのファイルの中身 (Uint8Array | string) を返す関数 (STL なら全部品をまとめたもの、
 * 3mf なら keycap3mf(...))。生成に失敗したキーはスキップし、errors に { key_id, error } を入れる。
 * BatchAborted (BatchTimeout, SlotBusy) は個別のエラーにせず、そのまま投げる。
 * 同じファイル名が重なったときは、あとのものが前のものを置き換える (旧版は同名のエントリが 2 つできた)。
 */
export function buildBatchZip(items, generate, { ext = 'stl', filePrefix = '' } = {}) {
  const files = {};
  const errors = [];
  for (const { keyId, params } of toKeyList(items)) {
    const filename = batchFileName(keyId, ext, filePrefix);
    try {
      files[filename] = generate(params, keyId);
    } catch (e) {
      if (e instanceof BatchAborted) throw e;
      errors.push({ key_id: keyId, error: String(e?.message ?? e) });
    }
  }
  return { files, zip: zipFiles(files), errors };
}

/** X-Batch-Errors 相当の文字列 (理由は 60 文字まで、全体は 4000 文字まで、Python の json.dumps と同じ ASCII のみの形)。errors が空なら null。 */
export function batchErrorsHeader(errors) {
  if (!errors.length) return null;
  const q = (v) => JSON.stringify(v).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const items = errors.map((e) => `{"key_id": ${q(e.key_id)}, "error": ${q(Array.from(String(e.error)).slice(0, 60).join(''))}}`);
  return `[${items.join(', ')}]`.slice(0, 4000);
}
