/**
 * 形の生成と出力の窓口 (画面から呼ぶのはここだけ)。旧版は backend (HTTP) を呼んでいたが、
 * 今はブラウザの中のエンジン (js/engine/service.js) を Web Worker (js/engine/worker/client.js) で呼ぶ。サーバーは要らない。
 *
 * 操作の名前と旧 API の対応は service.js の先頭を参照。
 *
 * テスト用のフック (smoke): window.__engineHook = { onRequest({id, op, body, pool}), onDone({id, op, ok, error}),
 *   intercept(op, body) } を置くと、要求と終わりを知らせる。intercept が undefined 以外を返したら、エンジンを呼ばずにそれを結果にする
 *   (出力の要求の中身だけを確かめるとき)。
 */
import { createCadClient } from '../engine/worker/client.js';

let client = null;
let seq = 0;

/** エンジンの client (初めて使うときに Worker を作る) */
export function cad() {
  if (!client) client = createCadClient();
  return client;
}

/** 起動のとき: プレビューの Worker を作り、WASM とフォントの一覧を読ませておく (待たなくてよい) */
export function warmUpEngine() {
  return invoke('presets', null, {}, () => cad().warmUp()).catch(() => null);
}

async function invoke(op, body, extra, run) {
  const h = globalThis.__engineHook;
  const id = ++seq;
  try { h?.onRequest?.({ id, op, body, ...extra }); } catch { /* フックの失敗は無視 */ }
  let ok = false, error = null;
  try {
    const fake = h?.intercept?.(op, body);
    const r = fake !== undefined ? await fake : await run();
    ok = true;
    return r;
  } catch (e) {
    error = e?.name === 'AbortError' ? 'AbortError' : (e?.message ?? String(e));
    throw e;
  } finally {
    try { h?.onDone?.({ id, op, ok, error, ...extra }); } catch { /* 無視 */ }
  }
}

/** 単体の 3D プレビュー: {legend_mode, dims, warnings, parts: [{name, role, positions, normals}]} */
export function previewKeycap(params, { signal } = {}) {
  return invoke('preview', params, {}, () => cad().preview(params, { signal }));
}

/** 全体の 3D の 1 キー分 (プールで並列に作る)。key は形を表す文字列 */
export function previewOnPool(params, key, { signal } = {}) {
  return invoke('preview', params, { pool: true }, () => cad().previewOnPool(params, key, { signal }));
}

/**
 * 重い操作 (batch / printLayout / platesExport / estimate / recommendTilt) と、軽い操作 (platesPlan など)。
 * onProgress({phase, done, total}) で進み具合が届く。
 */
export function runEngine(op, body, { signal, onProgress } = {}) {
  return invoke(op, body, {}, () => cad().run(op, body, { signal, onProgress }));
}

/** 軽い操作 (プレビューの Worker で。フォントの一覧など) */
export function callEngine(op, body, { signal } = {}) {
  return invoke(op, body, {}, () => cad().call(op, body, { signal }));
}

/**
 * キーキャップ 1 つの STL (または 3MF) を作ってダウンロード。
 * @param {Object} params    KeycapRequest のフィールド
 * @param {string} filename  保存するファイル名
 * @param {Object} query     {format, slicer, layer_height_mm} (旧版の URL のクエリ)
 * @returns {Promise<string[]>} 形を作るときの注意
 */
export async function generateAndDownload(params, filename = 'keycap.stl', query = {}) {
  const r = await invoke('generate', { params, ...query }, {}, () => cad().run('generate', { params, ...query }));
  downloadBytes(r.bytes, filename, query.format === '3mf' ? 'model/3mf' : 'application/octet-stream');
  return Array.isArray(r.warnings) ? r.warnings : [];
}

/** プリセットの一覧 (旧 GET /api/presets) */
export function fetchPresets() {
  return callEngine('presets');
}

/** バイト列をファイルとして保存させる */
export function downloadBytes(bytes, filename, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** エラーを画面に出す文 (旧版の errorMessage(res) と同じ: detail が文字列ならそれ、オブジェクトなら message) */
export function errorText(e) {
  const d = e?.detail;
  if (typeof d === 'string') return d;
  if (d && typeof d === 'object') return d.message ?? JSON.stringify(d);
  return e?.message ?? String(e);
}
