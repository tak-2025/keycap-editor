/**
 * Three.js 3Dプレビュー モジュール
 *
 * Three.js はキーが初めて選択されたときに動的ロードします（初期ロード短縮）。
 *
 * 使い方:
 *   const pv = new KeycapPreview(document.getElementById('preview-canvas'));
 *   await pv.load(params, colors);  // エンジン (Worker) で形を作って表示 (STL を介さず、TypedArray をそのまま渡す)
 *   pv.dispose();  // 後片付け
 */

import { cssColorHex, cssVar, onThemeChange } from '../../ui/css-colors.js';
import { displayColors, roleColor, partsToGeometries, shapeKey as shapeKeyOf, unionBox } from '../../core/preview-parts.js';
import { previewKeycap, errorText } from '../../core/api.js';
import { warningLines } from './warnings.js';
import { dimLines, dimsRows } from './dims-view.js';
import { shadowFrame } from './shadow.js';
import {
  VIEWS, DEFAULT_VIEW, SECTION_AXES, DEFAULT_SECTION_AXIS, isViewId, isSectionAxis,
  viewDir, fitDistance, sectionRange, clampOffset, sectionPlane, offsetText,
} from './view.js';

const DIMS_KEY = 'keycap.previewDims';
const VIEW_KEY = 'keycap.previewView';
const SECTION_KEY = 'keycap.previewSection';
const SECTION_AXIS_KEY = 'keycap.previewSectionAxis';
const EDGES_KEY = 'keycap.previewEdges';
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* 保存しない */ } };

/** 前に作れた形を残しているときの印の文 */
const STALE_NOTICE = '前に作れた形を表示しています（今の設定では作れません）';
// 前の形 (今の設定では作れない) の見た目: 半透明にして彩度を落とす
const STALE_OPACITY = 0.38;
const STALE_SATURATION = 0.25;
const STALE_EDGE_OPACITY = 0.22;
/** キー未選択のときに、プレビュー枠の中央へ出す案内 */
const EMPTY_GUIDE = '下の図でキーをクリックすると、ここに 3D で表示します';

export class KeycapPreview {
  /**
   * @param {HTMLElement} container  プレビューを表示する div 要素
   */
  constructor(container) {
    this.container = container;
    this._mesh = null;
    this._shapeKey = null;     // 今表示している形の要求 (params)。同じなら作り直さない
    this._colors = { body: null, legend: null };
    this._abortCtrl = null;
    this._frontGroup = null;
    this._animId = null;
    this._THREE = null;
    this._frontBox = null;
    this._dims = null;         // 今表示している形の寸法 (エンジンの実測 + 計算)
    this._dimBox = null;       // 寸法線を引く外接箱 (シーンの座標)
    this._baseZ = 0;           // シーンでの本体の底面の高さ (ステムの突き出し分)
    this._dimGroup = null;
    this._showDims = lsGet(DIMS_KEY) === '1';
    this._viewId = isViewId(lsGet(VIEW_KEY)) ? lsGet(VIEW_KEY) : DEFAULT_VIEW;   // いま選んでいる見る向き (マウスで回したら null)
    this._showSection = lsGet(SECTION_KEY) === '1';
    this._sectionAxis = isSectionAxis(lsGet(SECTION_AXIS_KEY)) ? lsGet(SECTION_AXIS_KEY) : DEFAULT_SECTION_AXIS;
    this._sectionOffset = 0;   // 切り口の、中心からのずれ (mm)。形が変わっても範囲に収める。覚えない
    this._showEdges = lsGet(EDGES_KEY) !== '0';   // 輪郭線は既定で出す
    this._edgeGroup = null;
    this._sectionGroup = null;
    this._sectionPlane = null;
    this._viewBtns = new Map();
    this._busy = false;
    this._stale = false;   // 今の設定では形を作れず、前に作れた形を薄く残しているとき true

    // Three.js は非同期ロード（このPromiseを load/clear が await する）
    this._setupPromise = this._setup();
  }

  // =====================
  // 初期化（Three.js 遅延ロード）
  // =====================
  async _setup() {
    const [THREE, { OrbitControls }] = await Promise.all([
      import('three'),
      import('three/addons/controls/OrbitControls.js'),
    ]);
    this._THREE = THREE;

    const w = this.container.clientWidth  || 300;
    const h = this.container.clientHeight || 260;

    // --- Renderer ---
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, stencil: true });   // stencil: 断面の切り口を塗るのに使う
    this.renderer.localClippingEnabled = true;
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    this.container.appendChild(this.renderer.domElement);

    // --- Scene ---
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(cssColorHex('--preview-bg'));

    // --- Camera ---
    this.camera = new THREE.PerspectiveCamera(40, w / h, 0.1, 500);
    this.camera.position.set(30, -40, 30);
    this.camera.up.set(0, 0, 1);

    // --- Lights ---
    // 空洞の内側 (上からの光が届かない面) が真っ暗にならないように、環境光を弱めて半球光と下からの補助光を足す
    const ambient = new THREE.AmbientLight(0xffffff, 0.3);
    this.scene.add(ambient);
    this._hemi = new THREE.HemisphereLight(0xffffff, cssColorHex('--preview-ground-light'), 0.7);
    this.scene.add(this._hemi);
    this._underLight = new THREE.DirectionalLight(0xffffff, 0.55);   // 下 (くり抜きの中) から。影は作らない
    this._underLight.position.set(-6, 10, -30);
    this.scene.add(this._underLight);

    const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
    dirLight.position.set(20, -30, 40);
    dirLight.castShadow = true;
    // 影の範囲は形が届くたびに _fitShadow で合わせる (既定の ±5 のままだと、範囲の境目が形の段に見えた)
    dirLight.shadow.mapSize.set(2048, 2048);
    dirLight.shadow.bias = -0.0005;
    dirLight.shadow.normalBias = 0.02;
    this.scene.add(dirLight);
    this.scene.add(dirLight.target);
    this._dirLight = dirLight;

    const fillLight = new THREE.DirectionalLight(cssColorHex('--preview-fill-light'), 0.4);
    fillLight.position.set(-20, 20, 10);
    this.scene.add(fillLight);
    this._fillLight = fillLight;

    // --- Controls ---
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 10;
    this.controls.maxDistance = 150;
    this.controls.target.set(0, 0, 0);
    // メッシュなし時もカメラ操作で再描画
    // 利用者が動かしたら、別のキーを選ぶ (newKey) まで、形が変わってもカメラを動かさない
    this.controls.addEventListener('start', () => { this._userMoved = true; this._setViewId(null); });
    this.controls.addEventListener('change', () => {
      this._updateGridFade();
      if (!this._animId && this.renderer) {
        this.renderer.render(this.scene, this.camera);
      }
    });

    // --- Grid helper ---
    this._addGrid();

    // --- Placeholder text ---
    this._statusEl = document.createElement('div');
    this._statusEl.id = 'preview-status';
    this._statusEl.style.cssText = `
      position:absolute; inset:0; display:flex; align-items:center;
      justify-content:center; color:var(--text-dim); font-size:13px; pointer-events:none;
    `;
    this._statusEl.textContent = EMPTY_GUIDE;
    this.container.style.position = 'relative';
    this.container.appendChild(this._statusEl);

    // --- 更新中バッジ (形を作っている間だけ、隅に小さく出す) ---
    this._busyEl = document.createElement('div');
    this._busyEl.id = 'preview-busy';
    this._busyEl.textContent = '更新中…';
    this._busyEl.style.cssText = `
      position:absolute; top:8px; right:8px; display:none; padding:2px 8px; z-index:3;
      font-size:12px; color:var(--text-dim); background:var(--surface);
      border:1px solid var(--border); border-radius:var(--radius-sm); pointer-events:none;
    `;
    this.container.appendChild(this._busyEl);

    // --- 前の形の印 (今の設定では作れず、前に作れた形を薄く残しているとき) ---
    this._staleEl = document.createElement('div');
    this._staleEl.id = 'preview-stale';
    this._staleEl.setAttribute('role', 'status');
    this._staleEl.textContent = STALE_NOTICE;
    this._staleEl.hidden = true;
    this.container.appendChild(this._staleEl);

    // --- 形を作るときの注意 (黄色の帯。エラーの帯と同じ、プレビューの下) ---
    this._warnEl = document.createElement('div');
    this._warnEl.id = 'preview-warnings';
    this._warnEl.setAttribute('role', 'status');
    this._warnEl.hidden = true;
    this.container.appendChild(this._warnEl);

    this._setupDimsUi();

    // --- Resize observer ---
    this._resizeObs = new ResizeObserver(() => this._onResize());
    this._resizeObs.observe(this.container);

    // テーマが変わったら色を付け直す
    this._offTheme = onThemeChange(() => this.applyTheme());

    // 初期フレームを1回描画
    this.renderer.render(this.scene, this.camera);
  }

  _addGrid() {
    const THREE = this._THREE;
    this._grid = new THREE.GridHelper(60, 12, cssColorHex('--preview-grid-main'), cssColorHex('--preview-grid-sub'));
    this._grid.rotation.x = Math.PI / 2;
    this._grid.position.z = -0.5;
    this._grid.material.transparent = true;
    this._grid.material.depthWrite = false;
    this.scene.add(this._grid);
    this._updateGridFade();
  }

  /** 下から見るときは、床のグリッドが形の手前に重なって邪魔なので、ほぼ透明にする */
  _updateGridFade() {
    if (!this._grid || !this.camera) return;
    const below = this.camera.position.z < this._grid.position.z;
    this._grid.material.opacity = below ? 0.08 : 1;
  }

  /** CSS の変数から色を読み直す (テーマの切り替え時)。 */
  applyTheme() {
    if (!this.renderer) return;
    this.scene.background.set(cssColorHex('--preview-bg'));
    this._fillLight.color.set(cssColorHex('--preview-fill-light'));
    this._hemi.groundColor.set(cssColorHex('--preview-ground-light'));
    this.scene.remove(this._grid);
    this._grid.geometry.dispose();
    this._grid.material.dispose();
    this._addGrid();
    this._applyColors();
    this._buildAux();
    if (this._frontBox) this._addFrontIndicator(this._frontBox);
    this._drawDimLines();
    this.renderer.render(this.scene, this.camera);
  }

  // =====================
  // レンダリングループ（メッシュがある間だけ動作）
  // =====================
  _animate() {
    if (!this._mesh) {
      this._animId = null;
      return;
    }
    this._animId = requestAnimationFrame(() => this._animate());
    this.controls.update();
    this._updateGridFade();
    this.renderer.render(this.scene, this.camera);
  }

  _startAnimate() {
    if (!this._animId) this._animate();
  }

  _onResize() {
    if (!this.renderer) return;
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w === 0 || h === 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this._placeDimsTable();
  }

  // =====================
  // 形の生成 (エンジン) & 表示
  // =====================

  /**
   * 本体と刻印の色を材質に付ける。色だけが変わったときは、これだけ呼ぶ (形は作り直さない)。
   * 指定なし (null) は、本体はテーマの既定色、刻印は本体と同じ色。
   * 画像の刻印の部品 (role 'image') は、部品の color (パレットの色) で塗る。
   * テスト用に、材質の色を container の data-body-color / data-legend-color / data-image-colors に出す。
   */
  _applyColors(render = true) {
    if (!this._mesh) return;
    const { body, legend } = displayColors(this._colors.body, this._colors.legend, cssColorHex('--preview-mesh'));
    let legendHex = '';
    let bodyHex = '';
    const imageHex = [];
    for (const m of this._mesh.children) {
      m.material.color.set(roleColor(m.userData.role, m.userData.color, { body, legend }));
      this._applyStaleLook(m);
      const hex = '#' + m.material.color.getHexString().toUpperCase();
      if (m.userData.role === 'legend') legendHex = hex;
      else if (m.userData.role === 'image') imageHex.push(hex);
      else bodyHex = hex;
    }
    this.container.dataset.bodyColor = bodyHex;
    this.container.dataset.legendColor = legendHex;
    this.container.dataset.imageColors = imageHex.join(',');   // 画像の刻印の部品の表示色 (テスト用)
    if (render && this.renderer) this.renderer.render(this.scene, this.camera);
  }

  /** 前の形のときは、半透明にして彩度を落とし、影を落とさない / 受けない。色を付けたあとに呼ぶ。 */
  _applyStaleLook(m) {
    const mat = m.material;
    const stale = this._stale;
    if (stale) {
      const hsl = {};
      mat.color.getHSL(hsl);
      mat.color.setHSL(hsl.h, hsl.s * STALE_SATURATION, hsl.l);
    }
    if (mat.transparent !== stale) { mat.transparent = stale; mat.needsUpdate = true; }
    mat.opacity = stale ? STALE_OPACITY : 1;
    if (m.receiveShadow === stale) { m.receiveShadow = !stale; mat.needsUpdate = true; }
    m.castShadow = !stale;
  }

  /**
   * 前の形の表示にする / 元に戻す。形があるときだけ見た目を変える (形がなければ印も出さない)。
   * rebuild=false は、このあと形ごと作り直すとき (輪郭線・断面は作り直しで合う)。
   */
  _setStale(on, rebuild = true) {
    on = !!on && !!this._mesh;
    if (on === this._stale) return;
    this._stale = on;
    if (this._staleEl) this._staleEl.hidden = !on;
    if (on) this.container.dataset.stale = '1'; else delete this.container.dataset.stale;
    if (this._dimsEl) { this._dimsEl.title = on ? '前に作れた形の寸法' : ''; this._dimsEl.classList.toggle('stale', on || this._busy); }
    if (this._dimGroup) this._dimGroup.visible = !on && !this._busy;   // 寸法線は、今の形ではないので消す
    if (!rebuild || !this._mesh) return;
    this._buildAux();
    this._applyColors(false);
    if (this.renderer && !this._animId) this.renderer.render(this.scene, this.camera);
  }

  /** 色だけを変える (形は変わっていないとき)。 */
  setColors(colors) {
    this._colors = { body: colors?.body ?? null, legend: colors?.legend ?? null };
    this._applyColors();
  }

  _disposeMesh() {
    if (!this._mesh) return;
    this._clearAux();
    this.scene.remove(this._mesh);
    for (const m of this._mesh.children) { m.geometry.dispose(); m.material.dispose(); }
    this._mesh = null;
    delete this.container.dataset.bodyColor;
    delete this.container.dataset.legendColor;
    delete this.container.dataset.imageColors;
  }

  /**
   * @param colors {body, legend} 本体と刻印の色 '#RRGGBB' (なければ表示の既定色)。要求 (params) には入れない
   *
   * 形の要求 (params) が前回と同じで、すでに表示しているなら、形は作り直さず、色だけ付け直す。
   */
  async load(params, colors) {
    await this._setupPromise;

    const shapeKey = shapeKeyOf(params);
    if (this._mesh && shapeKey === this._shapeKey) {
      if (this._abortCtrl) this._abortCtrl.abort();   // 途中の別の要求 (すでに別の形に変えて戻した分) は捨てる
      this._setStatus('');
      this._setBusy(false);
      this._setStale(false, false);
      this.setColors(colors);   // 注意の帯は、前に表示した形のまま
      return;
    }

    // 前の要求を取り消す (Worker は、まだ始まっていない古いプレビューを捨てる)
    if (this._abortCtrl) this._abortCtrl.abort();
    const ctrl = new AbortController();
    this._abortCtrl = ctrl;

    this._setStatus('');
    this._setBusy(true);

    let r;
    try {
      r = await previewKeycap(params, { signal: ctrl.signal });
    } catch (err) {
      if (err.name === 'AbortError' || ctrl.signal.aborted) return;  // キャンセルは正常 (新しい要求がバッジを引き継ぐ)
      this._setBusy(false);
      this._setWarnings([]);   // エラーのときは、エラーの帯だけ
      this._setStatus(`エラー: ${errorText(err)}`, true);
      this._setStale(true);   // 残っている形は、今の設定では作れない前の形。薄くして印を出す (形がなければ何もしない)
      return;
    }
    if (ctrl.signal.aborted) return;
    this._setBusy(false);
    const { parts, dims, warnings } = r;
    this._setWarnings(warnings ?? []);

    // TypedArray -> Three.js ジオメトリ (本体と刻印は同じ原点で中心に移動する)
    const geos = partsToGeometries(this._THREE, parts);
    const box = unionBox(geos);
    const cx = (box.max.x + box.min.x) / 2;
    const cy = (box.max.y + box.min.y) / 2;
    const cz = box.min.z;  // 底面をZ=0に合わせる
    for (const g of geos) { g.translate(-cx, -cy, -cz); g.computeBoundingBox(); }
    const all = unionBox(geos);

    // 古いメッシュ削除
    this._disposeMesh();
    this._setStale(false, false);

    const THREE = this._THREE;
    const group = new THREE.Group();
    parts.forEach((p, i) => {
      const mesh = new THREE.Mesh(geos[i], new THREE.MeshStandardMaterial({
        roughness: 0.45,
        metalness: 0.08,
        side: THREE.DoubleSide,
        shadowSide: THREE.BackSide,   // 影には裏の面を描く (表の面が自分の影で縞になる shadow acne を防ぐ。形は閉じている)
        polygonOffset: true,          // 輪郭線 (別のメッシュ) が面に埋もれないよう、面だけ少し奥へ。影の深さには効かない
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
        clipShadows: true,            // 断面で切り取った側の影も消す
      }));
      mesh.userData.role = p.role;
      mesh.userData.color = p.color;   // 画像の刻印の部品の色 (パレットの色)
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    });
    this._mesh = group;
    this._shapeKey = shapeKey;
    this._colors = { body: colors?.body ?? null, legend: colors?.legend ?? null };
    this.scene.add(this._mesh);
    this._dimBox = all;
    this._buildAux();           // 輪郭線と断面 (切り取り・切り口の面)。外接箱は断面の範囲に使う
    this._applyColors(false);   // 描くのはアニメーションのループに任せる (ここでも描くと、形が変わるたびに 2 回描いていた)
    this.container.dataset.shapeSeq = String(Number(this.container.dataset.shapeSeq ?? 0) + 1);   // 形を描き替えた回数 (速さの計測・テスト用)

    this._dims = dims;
    this._baseZ = -cz;
    this._renderDimsTable();
    this._drawDimLines();

    // カメラをキャップのサイズに合わせてリセット (選んでいる見る向きのまま)
    if (!this._userMoved) {
      if (this._showSection && this._viewId === null) this._lookAtCut(); else this._fitCamera(all);
    }
    this._updateSectionUi();
    this._fitShadow(all);
    // 前後インジケーター
    this._addFrontIndicator(all);
    this._setStatus('');
    // レンダリングループ開始
    this._startAnimate();
  }

  _addFrontIndicator(box) {
    const THREE = this._THREE;
    this._frontBox = box;

    // 前のインジケーターを削除
    if (this._frontGroup) {
      this._frontGroup.traverse(obj => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
          else obj.material.dispose();
        }
      });
      this.scene.remove(this._frontGroup);
      this._frontGroup = null;
    }

    const group = new THREE.Group();
    const cx = (box.max.x + box.min.x) / 2;
    const frontY = box.min.y;
    const topZ  = box.max.z;
    const depth  = box.max.y - box.min.y;
    const arrowLen = Math.max(depth * 0.35, 2.0);

    // 矢印: 上空から前面(-Y方向)を指す
    const arrowDir    = new THREE.Vector3(0, -1, 0);
    const arrowOrigin = new THREE.Vector3(cx, frontY + arrowLen, topZ + 1.5);
    const arrow = new THREE.ArrowHelper(
      arrowDir, arrowOrigin, arrowLen,
      cssColorHex('--preview-front'),   // 矢の色
      arrowLen * 0.35,   // head 長さ
      arrowLen * 0.22,   // head 幅
    );
    group.add(arrow);

    // "FRONT" ラベル (canvas sprite)
    const canvas = document.createElement('canvas');
    canvas.width  = 160;
    canvas.height = 56;
    const ctx = canvas.getContext('2d');
    ctx.globalAlpha = 0.88;
    ctx.fillStyle = cssVar('--preview-front');
    const r = 8;
    ctx.beginPath();
    ctx.moveTo(r, 0); ctx.lineTo(160 - r, 0);
    ctx.quadraticCurveTo(160, 0, 160, r);
    ctx.lineTo(160, 56 - r); ctx.quadraticCurveTo(160, 56, 160 - r, 56);
    ctx.lineTo(r, 56); ctx.quadraticCurveTo(0, 56, 0, 56 - r);
    ctx.lineTo(0, r); ctx.quadraticCurveTo(0, 0, r, 0);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = cssVar('--preview-front-text');
    ctx.font = 'bold 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('FRONT', 80, 28);

    const tex = new THREE.CanvasTexture(canvas);
    const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(5.0, 1.75, 1);
    sprite.position.set(cx, frontY - 3.5, topZ + 1.5);
    group.add(sprite);

    this._frontGroup = group;
    this.scene.add(group);
  }

  /** 別のキーを選んだ: 次に形が届いたとき、カメラを形に合わせ直す */
  newKey() {
    this._userMoved = false;
    // 前の形が残っているだけ (今の設定では作れない) なら、別のキーには関係ないので捨てる。作れなければエラーの帯だけになる
    if (this._stale) { this.clear(); this._setStatus(''); }
  }

  /** 影のカメラの範囲を、形 (外接箱 box) 全体が入るように合わせる (shadow.js) */
  _fitShadow(box) {
    const light = this._dirLight;
    if (!light) return;
    const fr = shadowFrame(box);
    light.position.set(...fr.position);
    light.target.position.set(...fr.target);
    const cam = light.shadow.camera;
    cam.left = cam.bottom = -fr.half;
    cam.right = cam.top = fr.half;
    cam.near = fr.near;
    cam.far = fr.far;
    cam.updateProjectionMatrix();
    light.target.updateMatrixWorld();
  }

  /**
   * 見る向き (this._viewId。マウスで回した後は斜め) のまま、形 (外接箱 box) がちょうど入る距離まで寄せる (余白は少し残す)。
   * 計算は view.js の fitDistance。
   */
  _fitCamera(box, dirOverride = null) {
    const THREE = this._THREE;
    const c = [(box.max.x + box.min.x) / 2, (box.max.y + box.min.y) / 2, (box.max.z + box.min.z) / 2];
    const target = new THREE.Vector3(...c);
    const d = dirOverride ?? viewDir(this._viewId ?? DEFAULT_VIEW);
    const up = [this.camera.up.x, this.camera.up.y, this.camera.up.z];
    // 真上・真下から見るときは、前の印 (FRONT の札。箱の前に約 4mm はみ出す) も画面に入れる
    const fitBox = Math.abs(d[2]) > 0.9 ? { min: { ...box.min, y: box.min.y - 4 }, max: box.max } : box;
    const dist = fitDistance(fitBox, d, { fov: this.camera.fov, aspect: this.camera.aspect, minDist: this.controls.minDistance, up });
    this.camera.position.copy(target).addScaledVector(new THREE.Vector3(...d), dist);
    this.controls.target.copy(target);
    this.camera.lookAt(target);
    this.controls.update();
    this._updateGridFade();
  }

  /** 注意 (黄色の帯) を出す / 消す。複数あれば 1 行ずつ。 */
  _setWarnings(list) {
    const lines = warningLines(list);
    const el = this._warnEl;
    if (!el) return;
    el.replaceChildren(...lines.map(t => { const d = document.createElement('div'); d.textContent = t; return d; }));
    el.hidden = lines.length === 0;
  }

  /** 通信中のバッジ (「更新中…」) を出す / 消す */
  _setBusy(on) {
    this._busy = on;
    if (this._busyEl) this._busyEl.style.display = on ? 'block' : 'none';
    // 生成中は前の寸法が古いかもしれないので、線は消し、表は薄くする
    if (this._dimGroup) this._dimGroup.visible = !on && !this._stale;
    if (this._dimsEl) this._dimsEl.classList.toggle('stale', on || this._stale);
    if (this.renderer && this._mesh && !this._animId) this.renderer.render(this.scene, this.camera);
  }

  // =====================
  // 操作の部品 (左上): 見る向き / 断面 / 寸法 / 輪郭線
  // =====================
  _toolBtn(id, text, title, pressed, onClick) {
    const b = document.createElement('button');
    b.id = id;
    b.type = 'button';
    b.className = 'btn preview-tool-btn';
    b.textContent = text;
    b.title = title;
    if (pressed !== null) b.setAttribute('aria-pressed', String(pressed));
    b.addEventListener('click', onClick);
    return b;
  }

  _toolGroup(label, ...children) {
    const g = document.createElement('div');
    g.className = 'preview-tool-group';
    g.setAttribute('role', 'group');
    g.setAttribute('aria-label', label);
    g.append(...children);
    return g;
  }

  _setupDimsUi() {
    const bar = document.createElement('div');
    bar.id = 'preview-dims-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '3D プレビューの表示');

    // 見る向き (どれか 1 つ。マウスで回したら、どれも押していない状態)
    const views = VIEWS.map(v => {
      const b = this._toolBtn(`preview-view-${v.id}`, v.label, v.title, v.id === this._viewId, () => this._selectView(v.id));
      this._viewBtns.set(v.id, b);
      return b;
    });
    bar.appendChild(this._toolGroup('見る向き', ...views));

    // 断面
    this._sectionBtn = this._toolBtn('preview-section-btn', '断面', 'キャップを縦の面で切って、くり抜き・壁・天面の厚みを見る', this._showSection, () => this._toggleSection());
    this._sectionAxisBtns = new Map(SECTION_AXES.map(a => [a.id,
      this._toolBtn(`preview-section-axis-${a.id}`, a.label, a.title, a.id === this._sectionAxis, () => this._setSectionAxis(a.id))]));
    this._sectionSlider = document.createElement('input');
    this._sectionSlider.type = 'range';
    this._sectionSlider.id = 'preview-section-offset';
    this._sectionSlider.className = 'preview-section-slider';
    this._sectionSlider.step = '0.1';
    this._sectionSlider.value = '0';
    this._sectionSlider.setAttribute('aria-label', '切り口の位置 (中心からのずれ mm)');
    this._sectionSlider.title = '切り口の位置 (中心からのずれ。ダブルクリックで中心へ)';
    this._sectionSlider.addEventListener('input', () => {
      this._sectionOffset = parseFloat(this._sectionSlider.value);
      this._updateSectionPlane();
      this._updateSectionUi();
      this._renderNow();
    });
    this._sectionSlider.addEventListener('dblclick', () => {   // 中心へ戻す
      this._sectionOffset = 0;
      this._updateSectionPlane();
      this._updateSectionUi();
      this._renderNow();
    });
    this._sectionOut = document.createElement('output');
    this._sectionOut.id = 'preview-section-offset-val';
    this._sectionOut.className = 'preview-section-val';
    this._sectionOut.setAttribute('for', 'preview-section-offset');
    this._sectionOpts = document.createElement('span');
    this._sectionOpts.id = 'preview-section-opts';
    this._sectionOpts.className = 'preview-section-opts';
    this._sectionOpts.append(...this._sectionAxisBtns.values(), this._sectionSlider, this._sectionOut);
    bar.appendChild(this._toolGroup('断面', this._sectionBtn, this._sectionOpts));

    // 寸法と輪郭線
    const dimsBtn = this._toolBtn('preview-dims-btn', '寸法', '3D の上に寸法線 (mm) を出す / 隠す', this._showDims, () => {
      this._showDims = !this._showDims;
      lsSet(DIMS_KEY, this._showDims ? '1' : '0');
      dimsBtn.setAttribute('aria-pressed', String(this._showDims));
      this._drawDimLines();
      this._renderNow();
    });
    this._edgesBtn = this._toolBtn('preview-edges-btn', '輪郭線', '角の輪郭を細い線で描く / 隠す', this._showEdges, () => {
      this._showEdges = !this._showEdges;
      lsSet(EDGES_KEY, this._showEdges ? '1' : '0');
      this._edgesBtn.setAttribute('aria-pressed', String(this._showEdges));
      this._buildAux();
      this._renderNow();
    });
    bar.appendChild(this._toolGroup('表示', dimsBtn, this._edgesBtn));
    this.container.appendChild(bar);
    this._bar = bar;

    this._dimsEl = document.createElement('details');
    this._dimsEl.id = 'preview-dims-table';
    this._dimsEl.hidden = true;
    this.container.appendChild(this._dimsEl);
    this._updateSectionUi();
    this._placeDimsTable();
  }

  /** 寸法一覧は、折り返した操作の部品の下に置く */
  _placeDimsTable() {
    if (this._dimsEl && this._bar) this._dimsEl.style.top = `${this._bar.offsetHeight + 16}px`;
  }

  _renderNow() {
    if (this.renderer && !this._animId) this.renderer.render(this.scene, this.camera);
  }

  // ---- 見る向き ----
  _setViewId(id) {
    this._viewId = id;
    for (const [k, b] of this._viewBtns) b.setAttribute('aria-pressed', String(k === id));
  }

  _selectView(id) {
    this._setViewId(id);
    lsSet(VIEW_KEY, id);
    this._userMoved = false;   // 次に形が変わっても、この向きのまま寄せる
    if (this._dimBox && this._mesh) this._fitCamera(this._dimBox);
    this._renderNow();
  }

  // ---- 断面 ----
  _toggleSection() {
    this._showSection = !this._showSection;
    lsSet(SECTION_KEY, this._showSection ? '1' : '0');
    this._buildAux();
    this._updateSectionUi();
    if (this._showSection) this._lookAtCut();
    this._renderNow();
  }

  _setSectionAxis(axis) {
    if (axis === this._sectionAxis) return;
    this._sectionAxis = axis;
    lsSet(SECTION_AXIS_KEY, axis);
    this._sectionOffset = 0;
    this._buildAux();
    this._updateSectionUi();
    if (this._showSection) this._lookAtCut();
    this._renderNow();
  }

  /** 切り口が見える向きへカメラを回す (断面を入れたとき・向きを変えたとき) */
  _lookAtCut() {
    if (!this._dimBox || !this._mesh) return;
    const sp = sectionPlane(this._dimBox, this._sectionAxis, 0);
    const L = Math.hypot(...sp.viewFrom);
    this._setViewId(null);
    this._userMoved = false;
    this._fitCamera(this._dimBox, sp.viewFrom.map(x => x / L));
  }

  /** 断面の部品の状態 (押した印・スライダーの範囲と値) を合わせる */
  _updateSectionUi() {
    if (!this._sectionBtn) return;
    this._sectionBtn.setAttribute('aria-pressed', String(this._showSection));
    for (const [k, b] of this._sectionAxisBtns) b.setAttribute('aria-pressed', String(k === this._sectionAxis));
    this._sectionOpts.hidden = !this._showSection;
    if (this._dimBox) {
      const r = sectionRange(this._dimBox, this._sectionAxis);
      this._sectionOffset = clampOffset(this._dimBox, this._sectionAxis, this._sectionOffset);
      this._sectionSlider.min = String(Math.floor(r.min * 10) / 10);
      this._sectionSlider.max = String(Math.ceil(r.max * 10) / 10);
      this._sectionSlider.value = String(this._sectionOffset);
      this._sectionSlider.disabled = false;
    } else {
      this._sectionSlider.disabled = true;
    }
    this._sectionOut.textContent = offsetText(this._sectionOffset) + ' mm';
    this.container.dataset.section = this._showSection ? this._sectionAxis : '';
    this._placeDimsTable();
  }

  /** 切り口の平面と、切り口を塗る面を、いまのずれの位置に合わせる */
  _updateSectionPlane() {
    if (!this._sectionPlane || !this._dimBox) return;
    const sp = sectionPlane(this._dimBox, this._sectionAxis, this._sectionOffset);
    this._sectionPlane.normal.set(...sp.normal);
    this._sectionPlane.constant = sp.constant;
    for (const cap of this._sectionGroup?.userData.caps ?? []) {
      cap.position.set(...sp.point);
      cap.quaternion.setFromUnitVectors(new this._THREE.Vector3(0, 0, 1), this._sectionPlane.normal);
    }
  }

  // ---- 輪郭線と断面の部品 (形ができるたび・切り替えるたびに作り直す) ----
  _clearAux() {
    for (const g of [this._edgeGroup, this._sectionGroup]) {
      if (!g) continue;
      g.traverse(o => {
        // 断面の部品は形の geometry を借りているだけなので、片付けるのは材質と、自分で作った geometry だけ
        if (o.geometry && o.userData.ownGeometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
      this.scene.remove(g);
    }
    this._edgeGroup = null;
    this._sectionGroup = null;
    this._sectionPlane = null;
    if (this._mesh) {
      for (const m of this._mesh.children) {
        if (m.material.clippingPlanes) { m.material.clippingPlanes = null; m.material.needsUpdate = true; }
      }
    }
  }

  _buildAux() {
    if (!this.renderer) return;
    this._clearAux();
    if (!this._mesh || !this._dimBox) return;
    const THREE = this._THREE;

    let planes = null;
    if (this._showSection) {
      const sp = sectionPlane(this._dimBox, this._sectionAxis, this._sectionOffset);
      this._sectionPlane = new THREE.Plane(new THREE.Vector3(...sp.normal), sp.constant);
      planes = [this._sectionPlane];
      for (const m of this._mesh.children) { m.material.clippingPlanes = planes; m.material.needsUpdate = true; }
    }

    if (this._showEdges) {
      const g = new THREE.Group();
      for (const m of this._mesh.children) {
        const lines = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 30), new THREE.LineBasicMaterial({   // 30 度以上折れた角だけ
          color: cssColorHex('--preview-edge'), transparent: true, opacity: this._stale ? STALE_EDGE_OPACITY : 0.6, clippingPlanes: planes,
        }));
        lines.userData.ownGeometry = true;
        g.add(lines);
      }
      this._edgeGroup = g;
      this.scene.add(g);
    }

    if (planes) {
      // 切り口を塗る (ステンシル): 部品ごとに、切る平面で切った奥側の面を +1、手前側の面を -1 で数え、数が 0 でない所 (= 立体の中) に平面を塗る。
      // 部品が複数 (本体 + 刻印 + ホーミング) でも、同じ平面で切る
      const g = new THREE.Group();
      const caps = [];
      const b = this._dimBox;
      const ext = Math.max(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
      const stencil = (side, op) => new THREE.MeshBasicMaterial({
        side, colorWrite: false, depthWrite: false, depthTest: false, clippingPlanes: planes,
        stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilFail: op, stencilZFail: op, stencilZPass: op,
      });
      this._mesh.children.forEach((m, i) => {
        const back = new THREE.Mesh(m.geometry, stencil(THREE.BackSide, THREE.IncrementWrapStencilOp));
        const front = new THREE.Mesh(m.geometry, stencil(THREE.FrontSide, THREE.DecrementWrapStencilOp));
        back.renderOrder = front.renderOrder = i + 1;
        const cap = new THREE.Mesh(new THREE.PlaneGeometry(ext * 3, ext * 3), new THREE.MeshBasicMaterial({
          color: cssColorHex(m.userData.role === 'body' ? '--preview-section' : '--preview-section-alt'),
          side: THREE.DoubleSide,
          transparent: this._stale, opacity: this._stale ? STALE_OPACITY : 1,
          stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
          stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
        }));
        cap.userData.ownGeometry = true;
        cap.renderOrder = i + 1.1;
        cap.onAfterRender = (r) => r.clearStencil();
        g.add(back, front, cap);
        caps.push(cap);
      });
      g.userData.caps = caps;
      this._sectionGroup = g;
      this.scene.add(g);
      this._updateSectionPlane();
    }
  }

  _renderDimsTable() {
    const el = this._dimsEl;
    if (!el) return;
    const groups = dimsRows(this._dims);
    el.hidden = groups.length === 0;
    const open = el.open;
    el.textContent = '';
    if (!groups.length) return;
    const sum = document.createElement('summary');
    sum.textContent = '寸法一覧 (mm)';
    el.appendChild(sum);
    const table = document.createElement('table');
    for (const g of groups) {
      const head = table.insertRow();
      const th = document.createElement('th');
      th.colSpan = 2;
      th.textContent = g.group;
      head.appendChild(th);
      for (const [k, v] of g.rows) {
        const r = table.insertRow();
        r.insertCell().textContent = k;
        r.insertCell().textContent = v;
      }
    }
    el.appendChild(table);
    el.open = open;
  }

  _clearDimLines() {
    if (!this._dimGroup) return;
    this._dimGroup.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) { o.material.map?.dispose(); o.material.dispose(); }
    });
    this.scene.remove(this._dimGroup);
    this._dimGroup = null;
  }

  /** 寸法線を引き直す ([寸法] が入っていて、形があるときだけ)。文字は Sprite なので、回しても正面を向く。 */
  _drawDimLines() {
    if (!this.renderer) return;
    this._clearDimLines();
    if (!this._showDims || !this._mesh || !this._dims) return;
    const THREE = this._THREE;
    const color = cssColorHex('--preview-dim');
    const group = new THREE.Group();
    const V = (a) => new THREE.Vector3(...a);
    const tick = 0.7;
    for (const { from, to, text } of dimLines(this._dims, this._dimBox, this._baseZ)) {
      const a = V(from), b = V(to);
      const dir = b.clone().sub(a).normalize();
      // 端の目盛りは、線と、(線に垂直な) 向きの違う 2 方向に出す
      const pts = [a, b];
      const perp = Math.abs(dir.z) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
      for (const end of [a, b]) {
        pts.push(end.clone().addScaledVector(perp, tick), end.clone().addScaledVector(perp, -tick));
      }
      const geo = new THREE.BufferGeometry().setFromPoints([
        pts[0], pts[1], pts[2], pts[3], pts[4], pts[5],
      ]);
      const line = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true }));
      line.renderOrder = 10;
      group.add(line);
      const mid = a.clone().add(b).multiplyScalar(0.5);
      const sprite = this._dimLabel(text);
      sprite.position.copy(mid).addScaledVector(perp, 1.2);
      group.add(sprite);
    }
    group.visible = !this._busy;
    this._dimGroup = group;
    this.scene.add(group);
  }

  _dimLabel(text) {
    const THREE = this._THREE;
    const W = 160, H = 64;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = cssVar('--preview-dim-bg');
    ctx.globalAlpha = 0.92;
    ctx.fillRect(4, 8, W - 8, H - 16);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = cssVar('--preview-dim');
    ctx.lineWidth = 2;
    ctx.strokeRect(4, 8, W - 8, H - 16);
    ctx.fillStyle = cssVar('--preview-dim-text');
    ctx.font = 'bold 30px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, W / 2, H / 2 + 1);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false, transparent: true }));
    sprite.scale.set(4.4, 1.76, 1);
    sprite.renderOrder = 11;
    return sprite;
  }

  /** isError: モデルや札と重ならないよう、プレビューの下の帯に背景つきで出す。 */
  _setStatus(msg, isError = false) {
    const el = this._statusEl;
    el.textContent = msg;
    el.style.display = msg ? 'flex' : 'none';
    const s = el.style;
    if (isError) {
      s.inset = 'auto 0 0 0'; s.padding = '8px 12px'; s.textAlign = 'left'; s.justifyContent = 'flex-start';
      s.background = 'var(--error-bg)'; s.color = 'var(--error-text)'; s.borderTop = '1px solid var(--error-border)';
      s.lineHeight = '1.5'; s.zIndex = '2';
    } else {
      s.inset = '0'; s.padding = ''; s.textAlign = ''; s.justifyContent = 'center';
      s.background = ''; s.color = 'var(--text-dim)'; s.borderTop = ''; s.lineHeight = ''; s.zIndex = '';
    }
  }

  /** プレビューをクリア（キー未選択時） */
  clear() {
    if (this._abortCtrl) this._abortCtrl.abort();  // 読み込み中のものも捨てる
    this._frontBox = null;
    if (!this.renderer) return;  // まだセットアップ未完了

    this._disposeMesh();
    this._setStale(false, false);
    this._clearDimLines();
    this._dims = null;
    this._renderDimsTable();
    this._shapeKey = null;
    if (this._frontGroup) {
      this._frontGroup.traverse(obj => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
          else obj.material.dispose();
        }
      });
      this.scene.remove(this._frontGroup);
      this._frontGroup = null;
    }
    this._setBusy(false);
    this._setWarnings([]);
    this._setStatus(EMPTY_GUIDE);
    // クリア後に1フレーム描画（ループは次フレームで自動停止）
    this.renderer.render(this.scene, this.camera);
  }

  /** リソース解放 */
  dispose() {
    if (this._animId) cancelAnimationFrame(this._animId);
    if (this._abortCtrl) this._abortCtrl.abort();
    if (this._resizeObs) this._resizeObs.disconnect();
    if (this._offTheme) this._offTheme();
    if (this.controls) this.controls.dispose();
    if (this.renderer) this.renderer.dispose();
    this.container.innerHTML = '';
  }
}
