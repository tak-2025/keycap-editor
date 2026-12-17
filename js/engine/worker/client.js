/**
 * 画面 (メインスレッド) から形の生成と出力を呼ぶ口。重い仕事は Web Worker (cad-worker.js) でするので、画面は止まらない。
 *
 *   const cad = createCadClient();                 // ブラウザ: Worker / Node: InProcessWorker (Worker なしで同じ動き)
 *   const r = await cad.preview(params, { signal });               // 単体のプレビュー (最新の要求だけ作る)
 *   const z = await cad.run('batch', body, { signal, onProgress }); // 重い操作 (形はプールで並列に作る)
 *   const t = await cad.call('platesPlan', body);                  // 軽い操作
 *
 * Worker の分け方:
 *   - プレビュー用 1 つ (lane 'preview': まだ始まっていない古いプレビューは捨てる)。一括出力の最中でもプレビューは待たされない
 *   - プール (poolSize 個。初めて使うときに作る): 全体の 3D・一括出力・プレート・目安。形ごとに同じ Worker に送るので、
 *     同じ形の 2 回目は Worker のキャッシュに当たる
 * 取り消し: signal (AbortController) を abort すると、始まる前の要求は捨て、重い操作は形を 1 つ作るごとに止まる。
 *   約束 (Promise) は name が 'AbortError' のエラーで終わる。
 * フォント: addFont / deleteFont は全部の Worker に送る (あとで作る Worker にも、覚えておいて送る)。
 */
// 画面のスレッドでは、形の生成のコード (service.js) を読まない。Worker のない所だけ、InProcessWorker で読む
import { deserializeError, EngineAborted, collectTransfer } from '../engine-errors.js';

const HEAVY = new Set(['batch', 'printLayout', 'platesExport', 'estimate', 'recommendTilt']);

function defaultPoolSize() {
  const hc = globalThis.navigator?.hardwareConcurrency ?? 2;
  return Math.max(1, Math.min(4, hc - 1));
}

/** 文字列のハッシュ (形をどの Worker に送るかを決める) */
function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

let sharedEngine = null;

/** Worker のない所で、service.js を読み込んでから InProcessWorker に渡す (読み込みの間に来たメッセージは貯めておく) */
class LazyInProcessWorker {
  constructor() {
    this.onmessage = null;
    this._queue = [];
    this._inner = null;
    Promise.all([import('../service.js'), import('./protocol.js')]).then(([svc, proto]) => {
      sharedEngine ??= svc.createEngine();
      this._inner = new proto.InProcessWorker(sharedEngine);
      this._inner.onmessage = (e) => this.onmessage?.(e);
      for (const [m, t] of this._queue) this._inner.postMessage(m, t);
      this._queue = null;
    });
  }
  postMessage(m, t = []) { if (this._inner) this._inner.postMessage(m, t); else this._queue.push([m, t]); }
  terminate() { if (this._inner) this._inner.terminate(); else this._queue = []; }
}

class Port {
  constructor(worker, onCrash) {
    this.worker = worker;
    this.pending = new Map();   // id -> {resolve, reject, onProgress}
    worker.onmessage = (e) => this._receive(e.data);
    worker.onerror = (e) => {   // Worker が読み込めない・落ちた: 待っている要求をすべて失敗にする
      e?.preventDefault?.();
      const err = new Error(`形を作るスレッドが止まりました: ${e?.message ?? '読み込みに失敗'}`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      this.dead = true;   // 次に使うときに作り直す
      onCrash?.(err);
    };
  }

  _receive(m) {
    const p = this.pending.get(m?.id);
    if (!p) return;
    if (m.type === 'progress') { p.onProgress?.(m.info); return; }
    this.pending.delete(m.id);
    if (m.type === 'result') p.resolve(m.result);
    else p.reject(deserializeError(m.error));
  }

  /** 1 つの要求。signal で取り消せる */
  request(id, msg, { signal, onProgress, transfer = [] } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(new EngineAborted()); return; }
      const cleanup = () => signal?.removeEventListener('abort', onAbort);
      const onAbort = () => {
        this.worker.postMessage({ type: 'cancel', id });
        this.pending.delete(id);
        cleanup();
        reject(new EngineAborted());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, {
        resolve: (v) => { cleanup(); resolve(v); },
        reject: (e) => { cleanup(); reject(e); },
        onProgress,
      });
      this.worker.postMessage({ ...msg, id }, transfer);
    });
  }
}

export class CadClient {
  /**
   * @param {{createWorker?: () => Worker, poolSize?: number}} opts
   *   createWorker を省くと、Worker があればモジュール Worker (cad-worker.js)、なければ InProcessWorker (同じ engine を共有)
   */
  constructor(opts = {}) {
    this.poolSize = Math.max(1, opts.poolSize ?? defaultPoolSize());
    if (opts.createWorker) {
      this._create = opts.createWorker;
    } else if (typeof Worker !== 'undefined' && typeof window !== 'undefined') {
      this._create = () => new Worker(new URL('./cad-worker.js', import.meta.url), { type: 'module', name: 'cad' });
    } else {
      this._create = () => new LazyInProcessWorker();   // Node: Worker の代わり。全部の「Worker」で 1 つの engine を共有する
    }
    this._seq = 0;
    this._previewPort = null;
    this._pool = [];
    this._broadcasts = [];   // あとで作る Worker にも送る (ユーザーのフォント)
  }

  _newPort() {
    const port = new Port(this._create());
    for (const [op, body] of this._broadcasts) port.request(this._id(), { type: 'call', op, body }).catch(() => {});
    return port;
  }
  _id() { return ++this._seq; }

  get previewPort() {
    if (!this._previewPort || this._previewPort.dead) this._previewPort = this._newPort();
    return this._previewPort;
  }
  _poolPort(i) {
    while (this._pool.length < this.poolSize) this._pool.push(this._newPort());
    const k = i % this.poolSize;
    if (this._pool[k].dead) this._pool[k] = this._newPort();
    return this._pool[k];
  }

  /** 起動を早める: プレビューの Worker を作り、WASM とフォントの一覧を読ませておく */
  warmUp() { return this.call('presets', null, { target: 'preview' }); }

  /**
   * 軽い操作。target: 'preview' (既定) | 'pool' (key で Worker を選ぶ)。lane は、まだ始まっていない同じ lane の古い要求を捨てる
   */
  call(op, body, { signal, onProgress, target = 'preview', key = '', lane, parts, transfer } = {}) {
    const port = target === 'pool' ? this._poolPort(hash(key)) : this.previewPort;
    const msg = { type: 'call', op, body, lane };
    if (parts) msg.parts = parts;
    return port.request(this._id(), msg, { signal, onProgress, transfer });
  }

  /** 単体の 3D プレビュー (プレビュー用の Worker。新しい要求が来たら、始まっていない古い要求は捨てる) */
  preview(params, { signal } = {}) {
    return this.call('preview', params, { signal, lane: 'preview' });
  }

  /** 全体の 3D など、たくさんのプレビュー: プールで形ごとに分けて作る。key は形を表す文字列 (同じ形を同じ Worker に) */
  previewOnPool(params, key, { signal } = {}) {
    return this.call('preview', params, { signal, target: 'pool', key });
  }

  /**
   * 重い操作 (batch / printLayout / platesExport / estimate / recommendTilt)。
   * 1. 要る形の一覧をもらう (値の検査で落ちるならここ)  2. 形をプールで並列に作る (進み具合を onProgress へ)
   * 3. 作った部品を transfer で 1 つの Worker に渡して組み立てる。
   */
  async run(op, body, { signal, onProgress } = {}) {
    if (!HEAVY.has(op)) return this.call(op, body, { signal, onProgress, target: 'pool' });
    const shapes = await this.call('shapes', { op, body }, { signal, target: 'pool' });
    const total = shapes.length;
    onProgress?.({ phase: 'shapes', done: 0, total });
    if (total <= 1 || this.poolSize === 1) {
      // 並列にする意味がない: 組み立てる Worker が自分で作る (進み具合はその Worker から)
      const r = await this.call(op, body, { signal, onProgress, target: 'pool', key: shapes[0]?.key ?? '' });
      return r;
    }
    let done = 0;
    const ctrl = new AbortController();
    const abort = () => ctrl.abort();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const entries = await Promise.all(shapes.map(async ({ key, params }) => {
        const r = await this.call('genShape', { key, params }, { signal: ctrl.signal, target: 'pool', key });
        onProgress?.({ phase: 'shapes', done: ++done, total });
        return r;
      }));
      if (signal?.aborted) throw new EngineAborted();
      onProgress?.({ phase: 'assemble', done: total, total });
      return await this.call(op, body, {
        signal, target: 'pool', key: shapes[0].key, parts: entries, transfer: [...collectTransfer(entries)],
      });
    } catch (e) {
      ctrl.abort();   // 1 つ失敗 (取り消し) したら、残りの形は作らない
      throw e;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  /** ユーザーのフォントを足す (検査はプレビューの Worker でする。通ったら全部の Worker に入れる) */
  async addFont(bytes, filename = '') {
    const info = await this.call('fontsAdd', { bytes, filename });
    const body = { bytes, filename };
    this._broadcasts.push(['fontsAdd', body]);
    await Promise.all(this._pool.map((p) => p.request(this._id(), { type: 'call', op: 'fontsAdd', body }).catch(() => {})));
    return info;
  }

  /** ユーザーのフォントを消す (全部の Worker から) */
  async deleteFont(id) {
    const r = await this.call('fontsDelete', { id });
    this._broadcasts.push(['fontsDelete', { id }]);
    await Promise.all(this._pool.map((p) => p.request(this._id(), { type: 'call', op: 'fontsDelete', body: { id } }).catch(() => {})));
    return r;
  }

  terminate() {
    for (const p of [this._previewPort, ...this._pool]) p?.worker.terminate();
    this._previewPort = null;
    this._pool = [];
  }
}

export function createCadClient(opts) { return new CadClient(opts); }
