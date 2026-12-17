/**
 * 「キーボードから読む (ZMK)」ボタンの画面まわり。
 * 押すと「USB」「Bluetooth」が出る。選ぶと、機器を選ぶ → つなぐ → (ロック中ならアンロックを待つ) → 読む → onResult に渡す。
 * 通信は transport.js、RPC は rpc.js、流れは session.js、データの変換は convert.js が受け持つ。ここは画面だけ。
 */
import { setStatus } from '../../ui/status.js';
import { StudioRpc, StudioError } from './rpc.js';
import { readKeyboard } from './session.js';
import { connectSerial, connectBluetooth, studioSupport } from './transport.js';
import { loadHidUsageTable } from './convert.js';

const byId = (id) => document.getElementById(id);

/** エラーを画面に出す日本語にする */
export function describeError(err) {
  if (err instanceof StudioError) return err.message;
  return `キーボードの読み込みに失敗しました (${err?.message ?? err})`;
}

/**
 * @param {{ onResult: (result: object) => void, ready?: () => Promise<any>, nav?: object }} opts
 *   onResult: 読み込めたとき { deviceName, layouts, keymap } を受け取る。false を返したら「取り込まなかった」(確認でやめた) 扱い
 *   ready: 先に終わらせておく読み込み (ラベル表など)
 * 戻り値: 対話モードから同じ読み込みを使うための { support, run(kind, opts) }。run は取り込めたら true (失敗・中止・やめたは false)。
 */
export function initStudioUi({ onResult, ready = () => Promise.resolve(), nav = navigator, tableBases = ['data/'] }) {
  const support = studioSupport(nav);
  const btn = byId('studio-btn');
  const usbBtn = byId('studio-usb-btn');
  const bleBtn = byId('studio-ble-btn');
  const bleAllBtn = byId('studio-ble-all-btn');
  const reason = byId('studio-reason');
  const idleLabel = btn?.textContent;
  let abort = null;   // 読み込み中なら AbortController
  const controls = { support, run: (kind, opts) => run(kind, opts) };
  if (!btn) return controls;

  if (!support.any) {
    btn.disabled = true;
    btn.title = support.reason;
    reason.textContent = support.reason;
    reason.classList.remove('hidden');
    return controls;
  }
  usbBtn.disabled = !support.usb;
  bleBtn.disabled = !support.bluetooth;
  if (!support.usb) usbBtn.title = 'このブラウザは USB (Web Serial) に対応していません';
  if (!support.bluetooth) bleBtn.title = 'このブラウザは Bluetooth (Web Bluetooth) に対応していません';

  const toggleChoices = (open) => {
    usbBtn.classList.toggle('hidden', !open);
    bleBtn.classList.toggle('hidden', !open);
    bleAllBtn.classList.toggle('hidden', !open || bleBtn.disabled);
    btn.setAttribute('aria-expanded', String(open));
  };

  async function run(kind, opts = {}) {
    toggleChoices(false);
    abort = new AbortController();
    btn.textContent = '読み込みを中止';
    let rpc = null;
    let taken = false;
    try {
      // 機器を選ぶダイアログは、クリック直後 (ユーザー操作が有効なうち) に出す。表の読み込みはそのあと
      setStatus(kind === 'usb' ? '接続するキーボードを選んでください (USB)…' : '接続するキーボードを選んでください (Bluetooth)…', '');
      const transport = kind === 'usb' ? await connectSerial(nav) : await connectBluetooth(nav, opts);
      rpc = new StudioRpc(transport);
      await ready();
      await loadHidUsageTable(tableBases);
      const result = await readKeyboard(rpc, {
        signal: abort.signal,
        onProgress: ({ message }) => setStatus(message, ''),
      });
      taken = (await onResult(result)) !== false;
    } catch (err) {
      if (err instanceof StudioError && err.code === 'cancelled') setStatus('キーボードの接続を中止しました', '');
      else setStatus(describeError(err), 'error');
      console.warn('ZMK:', err);
    } finally {
      await rpc?.close();
      abort = null;
      btn.textContent = idleLabel;
    }
    return taken;
  }

  btn.addEventListener('click', () => {
    if (abort) { abort.abort(); return; }   // 読み込み中は「中止」
    toggleChoices(usbBtn.classList.contains('hidden'));
  });
  usbBtn.addEventListener('click', () => run('usb'));
  bleBtn.addEventListener('click', () => run('ble'));
  bleAllBtn.addEventListener('click', () => run('ble', { allDevices: true }));
  return controls;
}
