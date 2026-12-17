/**
 * キーボードに接続してから、キーマップを取り終えるまでの流れ (DOM に触らない。通信路は渡してもらう)。
 *   接続 → 機器情報 → ロック状態 → (ロック中ならアンロックを待つ) → 物理レイアウト・キーマップ・behavior → 変換
 * 進み具合は onProgress({ step, message }) で知らせる。step: device / locked / unlocked / reading
 */
import { StudioRpc, StudioError, unlockedFromNotification } from './rpc.js';
import { convertLayouts, convertKeymap, usedBehaviorIds } from './convert.js';

/**
 * アンロックを待つ。通知 (lockStateChanged) を待ちつつ、念のため一定間隔でも getLockState で確かめる。
 * @param {StudioRpc} rpc
 * @param {{ timeoutMs?: number, pollMs?: number, signal?: AbortSignal }} [opts]
 */
export async function waitForUnlock(rpc, { timeoutMs = 120000, pollMs = 3000, signal } = {}) {
  if (await rpc.isUnlocked()) return;
  await new Promise((resolve, reject) => {
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      clearInterval(poll);
      off();
      signal?.removeEventListener('abort', onAbort);
      err ? reject(err) : resolve();
    };
    const off = rpc.onNotification((n) => { if (unlockedFromNotification(n) === true) finish(); });
    const timeout = setTimeout(() => finish(new StudioError('timeout', 'アンロックを待っている間に時間切れになりました。もう一度やり直してください')), timeoutMs);
    const poll = setInterval(() => {
      rpc.isUnlocked().then((ok) => { if (ok) finish(); }, (err) => finish(err));
    }, pollMs);
    const onAbort = () => finish(new StudioError('cancelled', '読み込みを中止しました'));
    if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort);
  });
}

/**
 * キーボードから物理レイアウトとキーマップを読む。
 * @param {StudioRpc} rpc - つないだ直後の RPC
 * @param {{ onProgress?: Function, unlockTimeoutMs?: number, pollMs?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<{ deviceName: string, layouts: object, keymap: object }>}
 *   layouts: convertLayouts の結果 / keymap: { kind: 'zmk', name, layers }
 */
export async function readKeyboard(rpc, { onProgress = () => {}, unlockTimeoutMs, pollMs, signal } = {}) {
  const checkAbort = () => {
    if (signal?.aborted) throw new StudioError('cancelled', '読み込みを中止しました');
  };
  checkAbort();
  const info = await rpc.getDeviceInfo();
  checkAbort();
  const deviceName = info.name || 'ZMK キーボード';
  onProgress({ step: 'device', message: `${deviceName} につながりました` });

  if (!(await rpc.isUnlocked())) {
    onProgress({ step: 'locked', message: 'キーボードで Studio のアンロックのキーを押してください' });
    await waitForUnlock(rpc, { timeoutMs: unlockTimeoutMs, pollMs, signal });
    onProgress({ step: 'unlocked', message: 'アンロックされました' });
  }
  checkAbort();

  onProgress({ step: 'reading', message: 'キーマップを読んでいます…' });
  const physical = await rpc.getPhysicalLayouts();
  checkAbort();
  const keymap = await rpc.getKeymap();
  checkAbort();
  // behavior の一覧にあるもののうち、キーマップで使っているものだけ詳細 (display-name と引数の種類) を取る
  const listed = new Set(await rpc.listAllBehaviors());
  checkAbort();
  const behaviors = new Map();
  for (const id of usedBehaviorIds(keymap)) {
    if (listed.size === 0 || listed.has(id)) {
      behaviors.set(id, await rpc.getBehaviorDetails(id));
      checkAbort();
    }
  }

  return { deviceName, layouts: convertLayouts(physical), keymap: convertKeymap(keymap, behaviors) };
}
