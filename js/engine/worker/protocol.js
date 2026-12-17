/**
 * Worker とのメッセージのやりとり (cad-worker.js と、Worker のない所で同じ動きをする InProcessWorker で共用)。
 * 形式は cad-worker.js の説明を参照。
 */
import { serializeError } from '../service.js';
import { collectTransfer } from '../engine-errors.js';

export { collectTransfer };

const yieldNow = () => new Promise((r) => setTimeout(r, 0));

/**
 * engine (service.js の createEngine) を、メッセージで呼べるようにする。
 * post(msg, transfer) で返し、listen(fn) で受け取る関数を登録する。
 * 要求は 1 つずつ順に処理する (形の生成は同期で重いので、並べても速くならない)。
 */
export function handleMessages(engine, post, listen) {
  const queue = [];
  const cancelled = new Set();
  let running = false;
  let current = null;   // 実行中の要求の id
  const aborted = (id, message = '取り消しました') => post({ type: 'error', id, error: { name: 'AbortError', message, status: 0 } });

  listen((m) => {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'cancel') {
      const i = queue.findIndex((q) => q.id === m.id);
      if (i >= 0) { queue.splice(i, 1); aborted(m.id); } else if (current === m.id) cancelled.add(m.id);   // 実行中なら、形を 1 つ作るごとに確かめて止める
      return;
    }
    if (m.type !== 'call') return;
    if (m.lane) {   // 同じ lane の、まだ始まっていない古い要求は捨てる (プレビューは最新だけ作ればよい)
      for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i].lane === m.lane) { const [old] = queue.splice(i, 1); aborted(old.id, '新しい要求に置き換えました'); }
      }
    }
    queue.push(m);
    pump();
  });

  async function pump() {
    if (running) return;
    running = true;
    try {
      while (queue.length) {
        const m = queue.shift();
        current = m.id;
        const ctx = {
          cancelled: () => cancelled.has(m.id),
          progress: (info) => post({ type: 'progress', id: m.id, info }),
          parts: Array.isArray(m.parts) ? new Map(m.parts.map((e) => [e.key, e.entry])) : undefined,
        };
        try {
          const result = await engine.call(m.op, m.body, ctx);
          if (cancelled.has(m.id)) aborted(m.id);
          else post({ type: 'result', id: m.id, result }, [...collectTransfer(result)]);
        } catch (e) {
          post({ type: 'error', id: m.id, error: serializeError(e) });
        }
        cancelled.delete(m.id);
        current = null;
        await yieldNow();   // 次の要求の前に、届いている取り消し・新しい要求を受け取る
      }
    } finally {
      running = false;
    }
  }
}

/**
 * Worker のない所 (Node のテストなど) で、Worker と同じメッセージの形で engine を呼ぶ。
 * メッセージは structuredClone で渡す (transfer も同じように効く) ので、Worker で動くときと同じ制約で試せる。
 */
export class InProcessWorker {
  constructor(engine) {
    this.onmessage = null;
    this._listener = null;
    this._closed = false;
    handleMessages(engine, (msg, transfer = []) => {
      const data = structuredClone(msg, { transfer });
      setTimeout(() => { if (!this._closed) this.onmessage?.({ data }); }, 0);
    }, (fn) => { this._listener = fn; });
  }

  postMessage(msg, transfer = []) {
    const data = structuredClone(msg, { transfer });
    setTimeout(() => { if (!this._closed) this._listener(data); }, 0);
  }

  terminate() { this._closed = true; }
}
