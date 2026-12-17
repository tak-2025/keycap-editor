// 3MF (3D Manufacturing Format Core) をメッシュから XML + ZIP で直接組み立てる。
// 旧 archive/backend/export/threemf.py の移植 (XML の構造・メタデータ・色・パーツ・積層ピッチの扱いは同じ)。
// ZIP は fflate。1 ファイル = 1 プレート (標準の 3MF には複数プレートの仕組みがない)。
//
// 構造:
// - 部品 (Part) = メッシュ 1 つ + 名前 + 色 (任意)。メッシュは manifold-3d の Mesh と同じ形
//   { vertProperties: Float32Array, numProp, triVerts: Uint32Array }。
// - オブジェクト (ObjectSpec) = 部品の集まり。部品が 1 つなら <mesh> を持つ model オブジェクト、
//   2 つ以上なら、部品ごとのメッシュオブジェクトと、それを <components> で束ねる親オブジェクトにする。
// - 色は <basematerials> に集め、メッシュオブジェクトの pid / pindex で参照する (Part.color = "#RRGGBB")。
// - 配置は <build> の <item transform=...>。transform は 3MF の行ベクトル規約
//   (v' = v * M、並びは m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32)。引数の行列は 3x4 の列ベクトル規約。
// - 単位は millimeter。
// - 同じ ObjectSpec を指す BuildItem が複数あれば、object は 1 つだけ書き、build の item だけ増やす (prusa 以外)。
//
// slicer (generic | bambu | prusa):
//  - generic (既定) / bambu: 標準の components + Metadata/model_settings.config
//    (Bambu Studio / OrcaSlicer / Flash Studio が読む)。generic と bambu は同じ出力。
//    部品が 1 つの object は部品の extruder が読み込み時に消されるため、object にも extruder を書く。
//  - prusa: 1 つの object の中の複数 volume として書く。Metadata/Slic3r_PE_model.config で volume を
//    三角形の範囲 (firstid / lastid) で分け、volume ごとに extruder を書く。
//    インスタンスはキーごとに別の object にする (PrusaSlicer は同じ object のインスタンスを潰すため)。
//  - layerHeight (mm) は prusa / bambu の設定ファイルのオブジェクトに書く (generic では書かない)。

import { zipSync, strToU8 } from '../../../vendor/fflate/fflate.js';   // Worker でも読めるように相対パス (vendor/sync.mjs)

export const CORE_NS = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
export const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
export const MODEL_REL = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';

export const SLICERS = ['generic', 'prusa', 'bambu'];
export const PRUSA_CONFIG = 'Metadata/Slic3r_PE_model.config';
export const BAMBU_CONFIG = 'Metadata/model_settings.config';

const COLOR_RE = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;
const DIGITS = 5;

// ---- XML の文字列 (xml.sax.saxutils の escape / quoteattr と同じ) ----

export function escapeXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function quoteattr(s) {
  let data = escapeXml(s).replace(/\n/g, '&#10;').replace(/\r/g, '&#13;').replace(/\t/g, '&#9;');
  if (data.includes('"')) {
    if (data.includes("'")) return `"${data.replace(/"/g, '&quot;')}"`;
    return `'${data}'`;
  }
  return `"${data}"`;
}

// ---- 数値の文字列 (Python の f"{v:.5f}".rstrip("0").rstrip(".")) ----

// 小数点以下 5 桁。Python は同点 (厳密に 6 桁目が 5 だけ) のとき偶数丸め、toFixed は大きい方なので合わせる。
function fixed5(v) {
  const s = v.toFixed(5);
  const sc = Math.abs(v) * 1e5;
  if (Math.abs(sc - Math.floor(sc) - 0.5) > 1e-6) return s;   // 同点の可能性があるときだけ厳密に調べる
  const long = Math.abs(v).toFixed(60);
  const dot = long.indexOf('.');
  if (/^50*$/.test(long.slice(dot + 6))) {   // ちょうど同点
    const trunc = long.slice(0, dot + 6);
    if (Number(trunc[trunc.length - 1]) % 2 === 0) return (v < 0 ? '-' : '') + trunc;
  }
  return s;
}

export function num(v) {
  let s = fixed5(v);
  s = s.replace(/0+$/, '').replace(/\.$/, '');
  if (s === '' || s === '-0') s = '0';
  return s;
}

/** 3x4 (列ベクトル規約) -> 3MF の transform 属性 (行ベクトル規約)。 */
export function matrixToAttr(m) {
  const vals = [m[0][0], m[1][0], m[2][0],
    m[0][1], m[1][1], m[2][1],
    m[0][2], m[1][2], m[2][2],
    m[0][3], m[1][3], m[2][3]];
  return vals.map(num).join(' ');
}

// ---- メッシュ -> 頂点を共有するメッシュ (旧 array_to_mesh) ----

// numpy.rint (偶数丸め)
function rint(v) {
  const r = Math.round(v);
  return (Math.abs(v % 1) === 0.5 && r % 2 !== 0) ? r - 1 : r;
}
function round5(v) {
  return rint(v * 1e5) / 1e5 + 0;   // + 0 で -0 を 0 にする
}

const indexedCache = new WeakMap();

/**
 * manifold 形のメッシュ -> { vertices: [[x,y,z]...], triangles: [[a,b,c]...] }。
 * 頂点は XML の書き出しと同じ小数点以下 5 桁に丸めてからまとめる (最初に出てきた順に番号を振る)。
 * 頂点が重なる、または 3 点が一直線で面積 0 の三角形は捨てる。
 */
export function toIndexedMesh(mesh) {
  const hit = indexedCache.get(mesh);
  if (hit) return hit;
  const { vertProperties: vp, numProp: np, triVerts: tv } = mesh;
  const nt = Math.floor(tv.length / 3);
  const ids = new Map();          // "x,y,z" -> 新しい番号
  const vertices = [];
  const newId = new Map();        // 元の頂点番号 -> 新しい番号
  const idOf = (i) => {
    let id = newId.get(i);
    if (id !== undefined) return id;
    const x = round5(vp[i * np]), y = round5(vp[i * np + 1]), z = round5(vp[i * np + 2]);
    const key = `${x},${y},${z}`;
    id = ids.get(key);
    if (id === undefined) { id = vertices.length; ids.set(key, id); vertices.push([x, y, z]); }
    newId.set(i, id);
    return id;
  };
  // 頂点番号は、三角形の出てくる順に振る (旧版は三角形の頂点配列の出てくる順)
  const faces = [];
  for (let t = 0; t < nt; t++) {
    const a = idOf(tv[t * 3]), b = idOf(tv[t * 3 + 1]), c = idOf(tv[t * 3 + 2]);
    faces.push([a, b, c]);
  }
  const triangles = [];
  for (const [a, b, c] of faces) {
    if (a === b || b === c || a === c) continue;
    const pa = vertices[a], pb = vertices[b], pc = vertices[c];
    const ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2];
    const vx = pc[0] - pa[0], vy = pc[1] - pa[1], vz = pc[2] - pa[2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * cx + cy * cy + cz * cz < 1e-18) continue;
    triangles.push([a, b, c]);
  }
  const out = { vertices, triangles, vxml: null, txml: new Map() };
  indexedCache.set(mesh, out);
  return out;
}

function verticesXml(im) {
  if (im.vxml === null) {
    im.vxml = im.vertices.map(([x, y, z]) => `<vertex x="${num(x)}" y="${num(y)}" z="${num(z)}"/>`).join('');
  }
  return im.vxml;
}

function trianglesXml(im, offset = 0, extra = '') {
  const key = `${offset}|${extra}`;
  let s = im.txml.get(key);
  if (s === undefined) {
    s = im.triangles.map(([a, b, c]) => `<triangle v1="${a + offset}" v2="${b + offset}" v3="${c + offset}"${extra}/>`).join('');
    im.txml.set(key, s);
  }
  return s;
}

function meshXml(im, out) {
  out.push('<mesh><vertices>');
  out.push(verticesXml(im));
  out.push('</vertices><triangles>');
  out.push(trianglesXml(im));
  out.push('</triangles></mesh>');
}

function normColor(c) {
  if (!COLOR_RE.test(c)) throw new Error(`色は #RRGGBB の形式で指定してください: ${c}`);
  c = c.toUpperCase();
  return c.length === 9 ? c : c + 'FF';
}

/** 部品の色の一覧 (出てきた順、重複なし、#RRGGBBAA)。この順番 + 1 が extruder の番号。 */
export function usedColors(objects) {
  const colors = [];
  for (const obj of objects) {
    for (const p of obj.parts) {
      if (p.color != null) {
        const c = normColor(p.color);
        if (!colors.includes(c)) colors.push(c);
      }
    }
  }
  return colors;
}

function checkSlicer(slicer) {
  if (!SLICERS.includes(slicer)) throw new Error(`slicer は ${SLICERS.join(', ')} のどれか: ${slicer}`);
}

/**
 * model XML を作る。layout (省略可) には設定ファイル用の情報が { objects: [[topId, name, vols]] } で入る
 * (vols = [[partId, partName, extruder|null, firstTri, lastTri]])。
 * objects = [{ name, parts: [{ mesh, name?, color? }] }], items = [{ objectIndex, transform? }]
 */
export function buildModelXml(objects, items, { title = 'Keycap plate', slicer = 'generic', layout = { objects: [] } } = {}) {
  checkSlicer(slicer);
  const colors = usedColors(objects);
  const colorIdx = new Map(colors.map((c, i) => [c, i]));
  const prusa = slicer === 'prusa';
  for (const obj of objects) {
    if (!obj.parts.length) throw new Error(`オブジェクト ${obj.name} に部品がありません`);
  }

  const out = ['<?xml version="1.0" encoding="UTF-8"?>',
    `<model unit="millimeter" xml:lang="en-US" xmlns="${CORE_NS}">`,
    `<metadata name="Title">${escapeXml(title)}</metadata>`,
    '<metadata name="Application">keyboardeditor</metadata>',
    '<resources>'];
  let nextId = 1;
  let matId = null;
  if (colors.length) {
    matId = nextId++;
    out.push(`<basematerials id="${matId}">`);
    colors.forEach((c, i) => out.push(`<base name="color${i + 1}" displaycolor="${c}"/>`));
    out.push('</basematerials>');
  }

  const cidx = (p) => (p.color == null ? null : colorIdx.get(normColor(p.color)));
  const partName = (p) => (p.name === undefined ? 'part' : p.name);

  const writeObjectPrusa = (obj) => {
    const oid = nextId++;
    out.push(`<object id="${oid}" type="model" name=${quoteattr(obj.name)}><mesh><vertices>`);
    for (const p of obj.parts) out.push(verticesXml(toIndexedMesh(p.mesh)));
    out.push('</vertices><triangles>');
    let voff = 0, toff = 0;
    const vols = [];
    for (const p of obj.parts) {
      const im = toIndexedMesh(p.mesh);
      const ci = cidx(p);
      const extra = ci === null ? '' : ` pid="${matId}" p1="${ci}"`;
      out.push(trianglesXml(im, voff, extra));
      const n = im.triangles.length;
      vols.push([0, partName(p), ci === null ? null : ci + 1, toff, toff + n - 1]);
      voff += im.vertices.length;
      toff += n;
    }
    out.push('</triangles></mesh></object>');
    layout.objects.push([oid, obj.name, vols]);
    return oid;
  };

  const writeObject = (obj) => {
    const partIds = [];
    const vols = [];
    for (const p of obj.parts) {
      const pid = nextId++;
      partIds.push(pid);
      const ci = cidx(p);
      let attrs = `id="${pid}" type="model" name=${quoteattr(obj.parts.length > 1 ? partName(p) : obj.name)}`;
      if (ci !== null) attrs += ` pid="${matId}" pindex="${ci}"`;
      out.push(`<object ${attrs}>`);
      meshXml(toIndexedMesh(p.mesh), out);
      out.push('</object>');
      vols.push([pid, partName(p), ci === null ? null : ci + 1, 0, 0]);
    }
    let top;
    if (obj.parts.length === 1) {
      top = partIds[0];
    } else {
      top = nextId++;
      out.push(`<object id="${top}" type="model" name=${quoteattr(obj.name)}><components>`);
      for (const pid of partIds) out.push(`<component objectid="${pid}"/>`);
      out.push('</components></object>');
    }
    layout.objects.push([top, obj.name, vols]);
    return top;
  };

  const written = new Map();
  const build = [];
  for (const it of items) {
    const obj = objects[it.objectIndex];
    let top;
    if (prusa) {
      top = writeObjectPrusa(obj);      // インスタンスは別 object にする (潰されるため)
    } else {
      top = written.get(it.objectIndex);
      if (top === undefined) { top = writeObject(obj); written.set(it.objectIndex, top); }
    }
    const t = it.transform != null ? ` transform="${matrixToAttr(it.transform)}"` : '';
    build.push(`<item objectid="${top}"${t}/>`);
  }
  out.push('</resources><build>');
  out.push(...build);
  out.push('</build></model>');
  return out.join('');
}

function prusaConfig(layout, layerHeight) {
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<config>'];
  for (const [oid, name, vols] of layout.objects) {
    out.push(` <object id="${oid}" instances_count="1">`);
    out.push(`  <metadata type="object" key="name" value=${quoteattr(name)}/>`);
    if (layerHeight != null) {   // PrusaSlicer 3mf.cpp: オブジェクトの設定は <metadata type="object" key=オプション名 value=値/>
      out.push(`  <metadata type="object" key="layer_height" value="${num(layerHeight)}"/>`);
    }
    for (const [, vname, extruder, first, last] of vols) {
      out.push(`  <volume firstid="${first}" lastid="${last}">`);
      out.push(`   <metadata type="volume" key="name" value=${quoteattr(vname)}/>`);
      out.push('   <metadata type="volume" key="volume_type" value="ModelPart"/>');
      if (extruder !== null) out.push(`   <metadata type="volume" key="extruder" value="${extruder}"/>`);
      out.push('  </volume>');
    }
    out.push(' </object>');
  }
  out.push('</config>');
  return out.join('\n');
}

function bambuConfig(layout, layerHeight) {
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<config>'];
  for (const [top, name, vols] of layout.objects) {
    out.push(`  <object id="${top}">`);
    out.push(`    <metadata key="name" value=${quoteattr(name)}/>`);
    // 部品が 1 つの object は、読み込み時に部品の extruder が消されるため、object 側にも書く
    const withExt = vols.find((v) => v[2] !== null);
    if (withExt) out.push(`    <metadata key="extruder" value="${withExt[2]}"/>`);
    if (layerHeight != null) {   // BambuStudio bbs_3mf.cpp: オブジェクトの設定は <metadata key=オプション名 value=値/>
      out.push(`    <metadata key="layer_height" value="${num(layerHeight)}"/>`);
    }
    for (const [pid, vname, extruder] of vols) {
      out.push(`    <part id="${pid}" subtype="normal_part">`);
      out.push(`      <metadata key="name" value=${quoteattr(vname)}/>`);
      if (extruder !== null) out.push(`      <metadata key="extruder" value="${extruder}"/>`);
      out.push('    </part>');
    }
    out.push('  </object>');
  }
  out.push('</config>');
  return out.join('\n');
}

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8"?>' +
  `<Types xmlns="${CT_NS}">` +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>' +
  '<Default Extension="config" ContentType="text/xml"/>' +
  '</Types>';

const RELS = '<?xml version="1.0" encoding="UTF-8"?>' +
  `<Relationships xmlns="${REL_NS}">` +
  `<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="${MODEL_REL}"/>` +
  '</Relationships>';

// ZIP の時刻は固定 (同じ入力から同じバイト列を作る)
const ZIP_MTIME = new Date(1980, 0, 1);

/** 3MF の ZIP の中身 { パス: 文字列 } (ZIP にする前。順番は ZIP と同じ)。 */
export function build3mfFiles(objects, items, { title = 'Keycap plate', slicer = 'generic', layerHeight = null } = {}) {
  const layout = { objects: [] };
  const model = buildModelXml(objects, items, { title, slicer, layout });
  const hasColor = objects.some((o) => o.parts.some((p) => p.color != null));
  const files = {
    '[Content_Types].xml': CONTENT_TYPES,
    '_rels/.rels': RELS,
    '3D/3dmodel.model': model,
  };
  const lh = slicer !== 'generic' ? layerHeight : null;
  if (hasColor || lh != null) {
    if (slicer === 'prusa') files[PRUSA_CONFIG] = prusaConfig(layout, lh);
    else files[BAMBU_CONFIG] = bambuConfig(layout, lh);
  }
  return files;
}

/** 3MF ファイルのバイト列 (Uint8Array)。slicer は generic | prusa | bambu。 */
export function build3mf(objects, items, opts = {}) {
  const files = build3mfFiles(objects, items, opts);
  const zipInput = {};
  for (const [name, text] of Object.entries(files)) zipInput[name] = [strToU8(text), { level: 1, mtime: ZIP_MTIME }];
  return zipSync(zipInput);
}
