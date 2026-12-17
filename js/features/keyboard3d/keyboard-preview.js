/**
 * キーボード全体 3D プレビュー
 *
 * 全キーの形をエンジン (Worker のプールで並列に) 作り、KLE/ZMK 座標に配置して
 * キーボード全体を Three.js で俯瞰表示する。メッシュは STL を介さず、TypedArray をそのまま BufferGeometry にする。
 */

import { state } from '../../core/state.js';
import { cssColorHex, onThemeChange } from '../../ui/css-colors.js';
import { displayColors, roleColor, partsToGeometries, shapeKey, unionBox } from '../../core/preview-parts.js';
import { previewOnPool } from '../../core/api.js';
import { setStatus } from '../../ui/status.js';

export class KeyboardPreview {
  constructor() {
    this._THREE = null;
    this._meshes = [];
    this._abortCtrl = null;
    this._animId = null;
  }

  /**
   * モーダルを開いて全キーの 3D プレビューを表示する。
   *
   * @param {Object}   opts
   * @param {Array}    opts.keys         KLE/ZMK キー配列 (x, y, w, h, rot, rx, ry, label)
   * @param {Array}    opts.keyParams    キーごとのパラメータ配列
   * @param {Function} opts.buildRequest keyParams[i] + keys[i] → API リクエスト body を作る関数
   */
  async open({ keys, keyParams, buildRequest }) {
    const modal = document.getElementById('kb-preview-modal');
    const container = document.getElementById('kb-preview-container');
    const progress = document.getElementById('kb-preview-progress');
    const progressText = document.getElementById('kb-preview-progress-text');
    const progressBar = document.getElementById('kb-preview-bar');

    modal.classList.remove('hidden');
    progress.classList.remove('hidden');
    progressBar.style.width = '0%';
    progressText.textContent = `0 / ${keys.length}`;
    this.failed = [];

    // Three.js 遅延ロード
    if (!this._THREE) {
      const [THREE, { OrbitControls }] = await Promise.all([
        import('three'),
        import('three/addons/controls/OrbitControls.js'),
      ]);
      this._THREE = THREE;
      this._OrbitControls = OrbitControls;
    }

    const THREE = this._THREE;

    // 前回のリソースを破棄
    this._dispose();

    // --- Renderer ---
    const w = container.clientWidth || 800;
    const h = container.clientHeight || 600;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    container.innerHTML = '';
    container.appendChild(this.renderer.domElement);

    // --- Scene ---
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(cssColorHex('--kb-preview-bg'));

    // --- Camera ---
    this.camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 2000);
    this.camera.up.set(0, 0, 1);

    // --- Lights ---
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.5));
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.0);
    dirLight.position.set(100, -150, 200);
    dirLight.castShadow = true;
    this.scene.add(dirLight);
    const fillLight = new THREE.DirectionalLight(cssColorHex('--preview-fill-light'), 0.3);
    fillLight.position.set(-100, 100, 50);
    this.scene.add(fillLight);
    this._fillLight = fillLight;

    // --- Controls ---
    this.controls = new this._OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 20;
    this.controls.maxDistance = 800;

    // --- Grid ---
    this._addGrid(THREE);
    this._offTheme = onThemeChange(() => this._applyTheme());

    // 初期フレーム
    this.renderer.render(this.scene, this.camera);

    // --- Resize ---
    this._resizeObs = new ResizeObserver(() => {
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      if (cw === 0 || ch === 0) return;
      this.camera.aspect = cw / ch;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(cw, ch);
    });
    this._resizeObs.observe(container);

    // --- アニメーションループ ---
    this._animId = null;
    const animate = () => {
      this._animId = requestAnimationFrame(animate);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    animate();

    // --- キーマップ全体の中心を算出してオフセット ---
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const key of keys) {
      const lx = key.x * state.pitch_mm;
      const rx = (key.x + key.w) * state.pitch_mm;
      const ty = key.y * state.pitch_mm;
      const by = (key.y + key.h) * state.pitch_mm;
      if (lx < minX) minX = lx;
      if (rx > maxX) maxX = rx;
      if (ty < minY) minY = ty;
      if (by > maxY) maxY = by;
    }
    this._layoutOffsetX = (minX + maxX) / 2;
    this._layoutOffsetY = (minY + maxY) / 2;

    // --- 全キーの形を作って配置 ---
    this._abortCtrl = new AbortController();
    const signal = this._abortCtrl.signal;
    const material = new THREE.MeshStandardMaterial({
      color: cssColorHex('--preview-mesh'),
      roughness: 0.45,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });

    let loaded = 0;
    const CONCURRENCY = 8;   // 同時に Worker へ送る数 (Worker は届いた順に 1 つずつ作る。閉じたら残りは送らない)

    // 並列リクエストキュー (共有カーソル方式)
    const queue = keys.map((key, i) => ({ key, params: keyParams[i], index: i }));
    let cursor = 0;
    const workers = [];

    for (let c = 0; c < Math.min(CONCURRENCY, queue.length); c++) {
      workers.push(this._processQueue(queue, () => cursor++, {
        buildRequest, material, signal, THREE,
        onLoaded: () => {
          loaded++;
          const pct = Math.round((loaded / keys.length) * 100);
          progressBar.style.width = `${pct}%`;
          progressText.textContent = `${loaded} / ${keys.length}`;
        },
      }));
    }

    await Promise.all(workers);

    if (signal.aborted) return;

    // プログレス非表示
    progress.classList.add('hidden');
    if (this.failed.length) {
      // 番号とキーの名前 (例: 「#2 Esc」)。理由は最初のキーの文言 (空洞を作れないときは、どの項目をどう変えれば作れるか)
      const list = this.failed.slice(0, 5).map(f => (f.label ? `#${f.index + 1} ${f.label}` : `#${f.index + 1}`)).join(', ');
      setStatus(`全体 3D: ${this.failed.length} キーは作れませんでした (${list}${this.failed.length > 5 ? ' ほか' : ''})。${this.failed[0].error}`, 'error');
    }

    // カメラを全体にフィット
    this._fitCameraToAll();

    // 閉じるボタン
    const closeBtn = document.getElementById('kb-preview-close-btn');
    closeBtn.onclick = () => this.close();
    const backdrop = modal.querySelector('.modal-backdrop');
    if (backdrop) backdrop.onclick = () => this.close();
  }

  /** キュー処理ワーカー (CONCURRENCY 個走る) */
  async _processQueue(queue, nextIdx, ctx) {
    const { buildRequest, material, signal, THREE, onLoaded } = ctx;

    for (;;) {
      const i = nextIdx();
      if (i >= queue.length || signal.aborted) return;

      const { key, params, index } = queue[i];
      const reqBody = buildRequest(key, params, index);

      try {
        let parts;
        try {
          ({ parts } = await previewOnPool(reqBody, shapeKey(reqBody), { signal }));
        } catch (err) {
          if (err.name === 'AbortError' || signal.aborted) return;
          // 作れないキーは飛ばして続ける (数と名前は画面に出す)
          this.failed.push({ index, label: String(key.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 20), error: err.message });
          onLoaded();
          continue;
        }
        if (signal.aborted) return;

        // 本体と刻印は同じ原点で動かす。XY中心を本体 (と刻印) の中心に、Z はモデル原点 (Z=0 = ステム接地面) を維持
        const geos = partsToGeometries(THREE, parts);
        const box = unionBox(geos);
        const cx = (box.max.x + box.min.x) / 2;
        const cy = (box.max.y + box.min.y) / 2;
        const mesh = new THREE.Group();   // 1 キー分 (本体と、あれば刻印)
        parts.forEach((p, n) => {
          geos[n].translate(-cx, -cy, 0);
          const m = new THREE.Mesh(geos[n], material.clone());
          m.userData.role = p.role;
          m.userData.color = p.color;                     // 画像の刻印の部品の色 (パレットの色)
          m.userData.bodyColor = params?.body_color;      // 指定した色 (なければテーマの既定色。テーマを変えても残す)
          m.userData.legendColor = params?.legend_color;
          m.material.color.set(this._partColor(m));
          m.castShadow = true;
          mesh.add(m);
        });

        // KLE/ZMK 座標 → mm 位置に配置 (中心原点)
        const posX = (key.x + key.w / 2) * state.pitch_mm - this._layoutOffsetX;
        const posY = -((key.y + key.h / 2) * state.pitch_mm - this._layoutOffsetY);

        // 回転がある場合
        if (key.rotation_angle) {
          const pivotX = (key.rotation_x ?? key.x) * state.pitch_mm - this._layoutOffsetX;
          const pivotY = -((key.rotation_y ?? key.y) * state.pitch_mm - this._layoutOffsetY);
          const group = new THREE.Group();
          group.position.set(pivotX, pivotY, 0);
          group.rotation.z = -key.rotation_angle * (Math.PI / 180);

          mesh.position.set(posX - pivotX, posY - pivotY, 0);
          group.add(mesh);
          this.scene.add(group);
          this._meshes.push(group);
        } else {
          mesh.position.set(posX, posY, 0);
          this.scene.add(mesh);
          this._meshes.push(mesh);
        }
      } catch (err) {
        if (err.name === 'AbortError') return;
        // エラーは無視して続行
      }

      onLoaded();
    }
  }

  _fitCameraToAll() {
    const THREE = this._THREE;
    const box = new THREE.Box3();
    for (const obj of this._meshes) {
      box.expandByObject(obj);
    }
    if (box.isEmpty()) return;

    const center = new THREE.Vector3();
    box.getCenter(center);
    const size = new THREE.Vector3();
    box.getSize(size);

    const maxDim = Math.max(size.x, size.y, size.z);
    const dist = maxDim * 1.4;

    this.camera.position.set(center.x + dist * 0.3, center.y - dist * 0.6, dist * 0.8);
    this.camera.lookAt(center);
    this.controls.target.copy(center);
    this.controls.update();
  }

  close() {
    if (this._abortCtrl) this._abortCtrl.abort();
    this._dispose();
    const modal = document.getElementById('kb-preview-modal');
    modal.classList.add('hidden');
  }

  _addGrid(THREE) {
    this._grid = new THREE.GridHelper(400, 40, cssColorHex('--preview-grid-main'), cssColorHex('--preview-grid-sub'));
    this._grid.rotation.x = Math.PI / 2;
    this._grid.position.z = -0.5;
    this.scene.add(this._grid);
  }

  /** テーマの切り替え時に、CSS の変数から色を読み直す。 */
  _applyTheme() {
    if (!this.renderer) return;
    const THREE = this._THREE;
    this.scene.background.set(cssColorHex('--kb-preview-bg'));
    this._fillLight.color.set(cssColorHex('--preview-fill-light'));
    this.scene.remove(this._grid);
    this._grid.geometry.dispose();
    this._grid.material.dispose();
    this._addGrid(THREE);
    for (const obj of this._meshes) obj.traverse(c => { if (c.isMesh) c.material.color.set(this._partColor(c)); });
  }

  /** 部品の表示色。本体は body_color、刻印は legend_color (どちらも指定なしならテーマの既定色。刻印は本体と同じ色) */
  _partColor(m) {
    const d = displayColors(m.userData.bodyColor, m.userData.legendColor, cssColorHex('--preview-mesh'));
    return roleColor(m.userData.role, m.userData.color, d);
  }

  _dispose() {
    if (this._offTheme) { this._offTheme(); this._offTheme = null; }
    if (this._animId) {
      cancelAnimationFrame(this._animId);
      this._animId = null;
    }
    if (this._resizeObs) {
      this._resizeObs.disconnect();
      this._resizeObs = null;
    }
    for (const obj of this._meshes) {
      obj.traverse(child => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) {
          if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
          else child.material.dispose();
        }
      });
      if (obj.parent) obj.parent.remove(obj);
    }
    this._meshes = [];
    if (this.controls) { this.controls.dispose(); this.controls = null; }
    if (this.renderer) { this.renderer.dispose(); this.renderer = null; }
    const container = document.getElementById('kb-preview-container');
    if (container) container.innerHTML = '';
  }
}
