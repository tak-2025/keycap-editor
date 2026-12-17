/**
 * ZMK Studio の RPC クライアント。transport (通信路) の上で、要求を送って応答を request_id で受け取る。
 * DOM にも navigator にも触らない (通信路は渡してもらう)。
 *
 * transport の形:
 *   { label: string,
 *     write(bytes: Uint8Array): Promise<void>,
 *     onData(fn: (bytes: Uint8Array) => void): void,
 *     onClose(fn: (reason?: Error) => void): void,
 *     close(): Promise<void> }
 *
 * 公式クライアントと同じく、要求は 1 つずつ順に送る (ファームウェアは並行して受けない)。
 */
import { encodeFrame, FrameDecoder } from './framing.js';
import { encodeRequest, decodeResponse, META_ERRORS, LOCK_STATE } from './proto.js';

export class StudioError extends Error {
  /** @param {string} code - closed / timeout / unlock_required / protocol / no_response / rpc_error */
  constructor(code, message, cause) {
    super(message, cause ? { cause } : undefined);
    this.name = 'StudioError';
    this.code = code;
  }
}

const META_MESSAGES = {
  UNLOCK_REQUIRED: 'キーボードがロックされています。Studio のアンロックのキーを押してください',
  RPC_NOT_FOUND: 'このファームウェアは、この操作に対応していません',
  MSG_DECODE_FAILED: 'キーボードが要求を読めませんでした',
  MSG_ENCODE_FAILED: 'キーボードが応答を作れませんでした',
  GENERIC: 'キーボードがエラーを返しました',
};

export class StudioRpc {
  constructor(transport, { timeoutMs = 8000 } = {}) {
    this.transport = transport;
    this.timeoutMs = timeoutMs;
    this.nextId = 1;            // request_id は 0 を使わない (proto3 では 0 が省略されるため)
    this.pending = new Map();   // requestId -> { resolve, reject, timer }
    this.queue = Promise.resolve();
    this.listeners = new Set();
    this.closed = false;
    this.decoder = new FrameDecoder();
    transport.onData((bytes) => this._onData(bytes));
    transport.onClose((reason) => this._onClose(reason));
  }

  get label() { return this.transport.label; }

  /** 通知 (ロック状態の変化など) を受ける。戻り値は解除関数。 */
  onNotification(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _onData(bytes) {
    let frames;
    try {
      frames = this.decoder.push(bytes);
    } catch (err) {
      this._fail(new StudioError('protocol', `キーボードからの応答の形式が不正です (${err.message})`, err));
      return;
    }
    for (const frame of frames) {
      let res;
      try {
        res = decodeResponse(frame);
      } catch (err) {
        this._fail(new StudioError('protocol', `キーボードからの応答を読めませんでした (${err.message})`, err));
        return;
      }
      if (res.requestResponse) {
        const p = this.pending.get(res.requestResponse.requestId);
        if (!p) continue;   // 待っていない応答 (タイムアウト後など)
        this.pending.delete(res.requestResponse.requestId);
        clearTimeout(p.timer);
        p.resolve(res.requestResponse);
      } else if (res.notification) {
        for (const fn of [...this.listeners]) fn(res.notification);
      }
    }
  }

  _onClose(reason) {
    this._fail(new StudioError('closed', 'キーボードとの接続が切れました', reason));
  }

  _fail(err) {
    this.closed = true;
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }

  /**
   * 要求を送って、応答のうち該当するサブシステムの部分を返す。
   * meta のエラー (ロック中・未対応など) は StudioError にする。
   * @param {string} name - getKeymap など (proto.js の REQUESTS)
   * @param {number} [arg]
   */
  call(name, arg) {
    const run = () => this._callNow(name, arg);
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async _callNow(name, arg) {
    if (this.closed) throw new StudioError('closed', 'キーボードとの接続が切れています');
    const id = this.nextId++;
    const response = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new StudioError('timeout', 'キーボードから応答がありません (時間切れ)'));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
    response.catch(() => {});   // write が先に失敗したときの、未処理の拒否を出さない
    try {
      await this.transport.write(encodeFrame(encodeRequest(id, name, arg)));
    } catch (err) {
      const p = this.pending.get(id);
      if (p) { clearTimeout(p.timer); this.pending.delete(id); }
      throw new StudioError('closed', `キーボードに送れませんでした (${err?.message ?? err})`, err);
    }
    const rr = await response;
    if (rr.meta) {
      if (rr.meta.noResponse) throw new StudioError('no_response', 'キーボードがこの要求に応答しませんでした');
      if (rr.meta.simpleError !== undefined) {
        const cond = META_ERRORS[rr.meta.simpleError] ?? 'GENERIC';
        throw new StudioError(cond === 'UNLOCK_REQUIRED' ? 'unlock_required' : 'rpc_error', META_MESSAGES[cond] ?? META_MESSAGES.GENERIC);
      }
    }
    return rr;
  }

  // ---- 型付きの呼び出し ----
  async getDeviceInfo() {
    const rr = await this.call('getDeviceInfo');
    if (!rr.core?.getDeviceInfo) throw new StudioError('protocol', 'キーボードが機器情報を返しませんでした');
    return rr.core.getDeviceInfo;
  }

  /** @returns {Promise<boolean>} アンロック済みなら true */
  async isUnlocked() {
    const rr = await this.call('getLockState');
    return rr.core?.getLockState === LOCK_STATE.UNLOCKED;
  }

  async getKeymap() {
    const rr = await this.call('getKeymap');
    if (!rr.keymap?.getKeymap) throw new StudioError('protocol', 'キーボードがキーマップを返しませんでした');
    return rr.keymap.getKeymap;
  }

  async getPhysicalLayouts() {
    const rr = await this.call('getPhysicalLayouts');
    if (!rr.keymap?.getPhysicalLayouts) throw new StudioError('protocol', 'キーボードが物理レイアウトを返しませんでした');
    return rr.keymap.getPhysicalLayouts;
  }

  async listAllBehaviors() {
    const rr = await this.call('listAllBehaviors');
    return rr.behaviors?.listAllBehaviors?.behaviors ?? [];
  }

  async getBehaviorDetails(behaviorId) {
    const rr = await this.call('getBehaviorDetails', behaviorId);
    if (!rr.behaviors?.getBehaviorDetails) throw new StudioError('protocol', `behavior ${behaviorId} の詳細を返しませんでした`);
    return rr.behaviors.getBehaviorDetails;
  }

  async close() {
    this.closed = true;
    try { await this.transport.close(); } catch { /* 既に切れていてもよい */ }
  }
}

/** 通知がロック状態の変化なら、アンロックされたかどうかを返す (関係のない通知は undefined) */
export function unlockedFromNotification(n) {
  const s = n?.core?.lockStateChanged;
  return s === undefined ? undefined : s === LOCK_STATE.UNLOCKED;
}
