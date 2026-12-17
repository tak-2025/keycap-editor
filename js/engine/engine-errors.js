/**
 * エンジンのエラー (画面のスレッドでも読む小さなモジュール。形の生成のコードは読み込まない)。
 *   EngineError  : 旧 API の HTTP エラーに当たるもの {status, detail, message}
 *   EngineAborted: 取り消し (name は 'AbortError')
 */
export class EngineError extends Error {
  constructor(status, detail) {
    super(typeof detail === 'string' ? detail : (detail?.message ?? JSON.stringify(detail)));
    this.name = 'EngineError';
    this.status = status;
    this.detail = detail;
  }
}

export class EngineAborted extends Error {
  constructor(message = '取り消しました') { super(message); this.name = 'AbortError'; }
}

/** Worker から届いたエラー ({name, status, detail, message}) を戻す */
export function deserializeError(o) {
  if (o?.name === 'AbortError') return new EngineAborted(o.message);
  return new EngineError(o?.status ?? 500, o?.detail ?? o?.message ?? '不明なエラー');
}

/** 値の中の TypedArray / ArrayBuffer の buffer (transfer で、写さずに渡すもの) */
export function collectTransfer(value, out = new Set()) {
  if (value == null || typeof value !== 'object') return out;
  if (ArrayBuffer.isView(value)) { if (value.buffer instanceof ArrayBuffer) out.add(value.buffer); return out; }
  if (value instanceof ArrayBuffer) { out.add(value); return out; }
  if (Array.isArray(value)) { for (const v of value) collectTransfer(v, out); return out; }
  for (const v of Object.values(value)) collectTransfer(v, out);
  return out;
}
