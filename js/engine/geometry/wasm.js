/**
 * manifold-3d (WASM) の初期化。ブラウザと Node の両方で同じコードで動く。
 *
 * 読み込む場所は ver2/vendor/manifold-3d/ (npm の manifold-3d@3.5.4 の manifold.js / manifold.wasm / LICENSE の写し)。
 * node_modules ではなく vendor にした理由:
 *   - 静的な配信 (GitHub Pages / Hugging Face など) では node_modules を置かないことが多く、npm install なしで index.html を開けるようにしたい
 *   - ビルドツールを入れない方針なので、import map や bare specifier の解決に頼らず、相対パスだけで読めるようにしたい
 *   - manifold.js は ES モジュールで、manifold.wasm を import.meta.url からの相対で探すので、2 つを並べて置けば動く
 * vendor の中身が package.json の版と同じことは tests/engine/geometry_wasm.test.mjs が確かめる
 * (版を上げるときは npm install のあと node vendor/sync.mjs で写し直す)。
 */
import Module from '../../../vendor/manifold-3d/manifold.js';

let promise = null;
let wasm = null;

/** manifold を初期化する (何度呼んでも 1 回だけ)。戻り値は manifold のモジュール ({Manifold, CrossSection, ...}) */
export function initManifold() {
  if (!promise) {
    promise = (async () => {
      const m = await Module();
      m.setup();
      wasm = m;
      return m;
    })();
  }
  return promise;
}

/** 初期化済みの manifold のモジュール。initManifold() の前に呼ぶとエラー */
export function getManifold() {
  if (!wasm) throw new Error('manifold-3d が初期化されていません (先に await initManifold() を呼んでください)');
  return wasm;
}

export function isManifoldReady() {
  return wasm !== null;
}
