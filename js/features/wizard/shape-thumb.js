/**
 * 対話モードの形状の一覧に出す、小さな 3D の見本。
 * 1 つの WebGLRenderer (画面に出さない canvas) を使い回して、形を 1 枚ずつ画像 (data URL) にする。
 * 行ごとに WebGL を持たないので、サンプルが増えても重くならない。形は core/api.js の previewOnPool (プールの Worker。画面の 3D プレビューを待たせない)。
 * 作った形の部品 (positions / normals) は覚えておき、テーマを切り替えたときは、形を作り直さず画像だけ描き直す。
 */
import * as THREE from 'three';
import { previewOnPool } from '../../core/api.js';
import { buildKeycapRequest } from '../../core/requests.js';
import { partsBox, partsToGeometries, splitColors, shapeKey } from '../../core/preview-parts.js';
import { cssColorHex } from '../../ui/css-colors.js';

const SIZE = 192;   // 画像の一辺 (px)。表示は 96px 前後 (高解像度の画面でもにじまない)
let renderer = null;
const partsCache = new Map();   // sample.id -> parts

function ensureRenderer() {
  if (renderer) return renderer;
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(SIZE, SIZE, false);
  renderer.setPixelRatio(1);
  return renderer;
}

/** サンプル {id, params, size, pitch_mm} の形を作る (プレビューと同じ要求。色は付けない) */
async function buildParts(sample, printSettings) {
  const key = { w: sample.size.w, h: sample.size.h };
  const { req } = splitColors({ ...buildKeycapRequest(key, { ...sample.params, legend: '', legend_svg: '', legend_image: undefined }, printSettings), pitch_mm: sample.pitch_mm });
  const res = await previewOnPool(req, shapeKey(req));
  return res.parts;
}

/** 部品を 1 枚の画像にする (data URL)。形を作れていなければ null */
function draw(parts) {
  const box = partsBox(parts);
  if (!box) return null;
  const r = ensureRenderer();
  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 0.45));
  scene.add(new THREE.HemisphereLight(0xffffff, cssColorHex('--preview-ground-light'), 0.7));
  const sun = new THREE.DirectionalLight(0xffffff, 1.1);
  sun.position.set(20, -30, 40);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(cssColorHex('--preview-fill-light'), 0.4);
  fill.position.set(-20, 20, 10);
  scene.add(fill);

  const color = cssColorHex('--preview-mesh');
  const geos = partsToGeometries(THREE, parts);
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.05 });
  for (const g of geos) scene.add(new THREE.Mesh(g, mat));

  const c = new THREE.Vector3((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2);
  const radius = Math.hypot(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z) / 2 || 1;
  const cam = new THREE.PerspectiveCamera(32, 1, 0.1, 500);
  cam.up.set(0, 0, 1);
  const dir = new THREE.Vector3(30, -40, 30).normalize();
  cam.position.copy(c).addScaledVector(dir, (radius / Math.sin((cam.fov * Math.PI) / 360)) * 1.05);
  cam.lookAt(c);

  r.setClearColor(0x000000, 0);
  r.render(scene, cam);
  const url = r.domElement.toDataURL('image/png');
  for (const g of geos) g.dispose();
  mat.dispose();
  return url;
}

/** サンプルの見本の画像。作れなければ null (エラーは投げない: 見本がなくても選べる) */
export async function shapeThumb(sample, printSettings) {
  try {
    if (!partsCache.has(sample.id)) partsCache.set(sample.id, await buildParts(sample, printSettings));
    return draw(partsCache.get(sample.id));
  } catch (e) {
    console.warn('形の見本を作れませんでした', sample.id, e);
    return null;
  }
}

/** テーマが変わったときの描き直し (作ってある形だけ。作っていないものは null) */
export function redrawThumb(sample) {
  const parts = partsCache.get(sample.id);
  return parts ? draw(parts) : null;
}
