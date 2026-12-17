/**
 * ZMK Studio の通信路 (ブラウザの Web Serial / Web Bluetooth)。Chrome / Edge 系だけで使える。
 * どちらも rpc.js が期待する形の transport を返す:
 *   { label, write(bytes), onData(fn), onClose(fn), close() }
 *
 * 出典: zmk-studio-ts-client の src/transport/serial.ts と gatt.ts
 *   USB (シリアル): requestPort({}) で選んで、baudRate 12500 で開く (USB CDC なので値は実際には使われない)
 *   Bluetooth (GATT): サービス 00000000-0196-6107-c967-c5cfb1c2482a、
 *                     RPC のキャラクタリスティック 00000001-0196-6107-c967-c5cfb1c2482a (通知で受信、応答なし書き込みで送信)
 */
import { StudioError } from './rpc.js';

export const STUDIO_SERVICE_UUID = '00000000-0196-6107-c967-c5cfb1c2482a';
export const STUDIO_RPC_CHARACTERISTIC_UUID = '00000001-0196-6107-c967-c5cfb1c2482a';
export const SERIAL_BAUD_RATE = 12500;
/** BLE の 1 回の書き込みの最大バイト数 (ATT の既定の MTU 23 から 3 を引いた値より小さく取る) */
export const BLE_WRITE_CHUNK = 20;

/**
 * このブラウザで使える通信路。
 * @param {object} [nav] - navigator (テスト用に差し替えられる)
 * @param {boolean} [secure] - isSecureContext (同上)
 * @param {object} [loc] - location (同上。origin / port / pathname)
 * @returns {{ usb: boolean, bluetooth: boolean, any: boolean, reason: string }}
 */
export function studioSupport(
  nav = typeof navigator !== 'undefined' ? navigator : {},
  secure = typeof isSecureContext !== 'undefined' ? isSecureContext : undefined,
  loc = typeof location !== 'undefined' ? location : null,
) {
  const usb = !!nav.serial;
  const bluetooth = !!nav.bluetooth;
  let reason = '';
  if (!usb && !bluetooth) {
    // Web Serial / Web Bluetooth は安全なコンテキスト (https / localhost / 127.0.0.1) でしか出てこない
    if (loc && secure === false) {
      reason = `今のアドレス（${loc.origin}）では USB / Bluetooth を使えません。ブラウザの決まりで、${localhostUrl(loc)} か https で開いたときだけ使えます`;
    } else {
      reason = 'このブラウザは Web Serial / Web Bluetooth に対応していません。Chrome か Edge で開いてください（Brave は brave://flags で Web Bluetooth を有効にし、設定の Web Serial も許可してください）';
    }
  }
  return { usb, bluetooth, any: usb || bluetooth, reason, secure: secure !== false };
}

/** 今のポート・パスのまま localhost で開き直す URL */
export function localhostUrl(loc) {
  return `http://localhost${loc.port ? ':' + loc.port : ''}${loc.pathname ?? '/'}`;
}

function cancelled() {
  return new StudioError('cancelled', '接続を中止しました (機器が選ばれませんでした)');
}

/** 機器を選ぶダイアログで「キャンセル」したときは NotFoundError が来る */
const isCancel = (e) => e?.name === 'NotFoundError' || e?.name === 'AbortError';

/** USB (Web Serial) */
export async function connectSerial(nav = navigator) {
  if (!nav.serial) throw new StudioError('unsupported', 'このブラウザは USB (Web Serial) に対応していません。Chrome か Edge で開いてください');
  let port;
  try {
    port = await nav.serial.requestPort({});
  } catch (e) {
    if (isCancel(e)) throw cancelled();
    throw new StudioError('connect', `USB の機器を選べませんでした (${e?.message ?? e})`, e);
  }
  try {
    await port.open({ baudRate: SERIAL_BAUD_RATE });
  } catch (e) {
    if (e?.name === 'NetworkError' || e?.name === 'InvalidStateError') {
      throw new StudioError('connect', 'USB のポートを開けませんでした。ほかのアプリ (ZMK Studio の画面など) が使っていないか、確かめてください', e);
    }
    throw new StudioError('connect', `USB のポートを開けませんでした (${e?.message ?? e})`, e);
  }
  const info = port.getInfo?.() ?? {};
  const label = info.usbVendorId !== undefined
    ? `USB ${info.usbVendorId.toString(16).padStart(4, '0')}:${(info.usbProductId ?? 0).toString(16).padStart(4, '0')}`
    : 'USB';

  let dataFn = () => {};
  let closeFn = () => {};
  let closed = false;
  const reader = port.readable.getReader();
  const writer = port.writable.getWriter();
  const notifyClose = (reason) => { if (!closed) { closed = true; closeFn(reason); } };

  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) dataFn(value);
      }
      notifyClose();
    } catch (e) {
      notifyClose(e);
    }
  })();

  return {
    label,
    write: (bytes) => writer.write(bytes),
    onData: (fn) => { dataFn = fn; },
    onClose: (fn) => { closeFn = fn; },
    async close() {
      closed = true;
      try { await reader.cancel(); } catch { /* 既に切れている */ }
      try { reader.releaseLock(); } catch { /* 既に解放済み */ }
      try { await writer.close(); } catch { /* 既に切れている (USB を抜いたときなど) */ }
      try { writer.releaseLock(); } catch { /* 既に解放済み */ }   // close が失敗してもロックを残さない
      try { await port.close(); } catch { /* 既に切れている */ }
    },
  };
}

/**
 * 機器の選択画面に出す条件。
 * フィルターは「広告」の中身にしか効かない。ZMK の広告は HID (0x1812) と電池 (0x180F) の 16 bit UUID しか持たず、
 * Studio の 128 bit サービスは入っていない (app/src/ble.c の zmk_ble_ad)。なので Studio の UUID だけで絞ると、キーボードは一覧に出ない。
 * HID は Web Bluetooth のブロック対象で絞れないため、全 ZMK 機器の広告に入る電池サービスで絞る (Torabo-Float の web/src/ble.ts と同じ)。
 * Studio の UUID は将来の広告のために OR で残す。optionalServices には必須 (宣言しないと getPrimaryService が拒否される)。
 */
export const BLE_FILTERS = [{ services: ['battery_service'] }, { services: [STUDIO_SERVICE_UUID] }];

/** Bluetooth (Web Bluetooth の GATT)。allDevices: true なら、周りのすべての Bluetooth 機器から選ぶ (一覧に出ないときの予備) */
export async function connectBluetooth(nav = navigator, { allDevices = false } = {}) {
  if (!nav.bluetooth) throw new StudioError('unsupported', 'このブラウザは Bluetooth (Web Bluetooth) に対応していません。Chrome か Edge で開いてください');
  let dev;
  try {
    const optionalServices = [STUDIO_SERVICE_UUID];
    dev = await nav.bluetooth.requestDevice(allDevices ? { acceptAllDevices: true, optionalServices } : { filters: BLE_FILTERS, optionalServices });
  } catch (e) {
    if (isCancel(e)) throw cancelled();
    throw new StudioError('connect', `Bluetooth の機器を選べませんでした (${e?.message ?? e})`, e);
  }
  let char;
  try {
    if (!dev.gatt) throw new Error('GATT がありません');
    if (!dev.gatt.connected) await dev.gatt.connect();
    let svc;
    try {
      svc = await dev.gatt.getPrimaryService(STUDIO_SERVICE_UUID);
    } catch (e) {
      if (e?.name === 'NotFoundError') {
        throw new StudioError('no_service', `「${dev.name || 'この機器'}」に ZMK Studio のサービスがありません。ZMK Studio 対応のファームウェアか、選んだ機器が合っているか確かめてください。ファームウェアを更新した直後は、OS の Bluetooth 設定でキーボードを削除して、ペアリングし直してください`, e);
      }
      throw e;
    }
    char = await svc.getCharacteristic(STUDIO_RPC_CHARACTERISTIC_UUID);
    // 再接続のときに通知が失われるので、いったん止めてから始める (公式クライアントと同じ)
    await char.stopNotifications();
    await char.startNotifications();
  } catch (e) {
    try { dev.gatt?.disconnect(); } catch { /* 無視 */ }
    if (e instanceof StudioError) throw e;
    throw new StudioError('connect', `Bluetooth でキーボードにつなげませんでした。Studio 対応のファームウェアか、ペアリングの状態を確かめてください (${e?.message ?? e})`, e);
  }

  let dataFn = () => {};
  let closeFn = () => {};
  let closed = false;
  const onValue = (ev) => {
    const v = ev.target?.value;
    if (v) dataFn(new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice());
  };
  const onDisc = () => {
    if (closed) return;
    closed = true;
    closeFn();
  };
  char.addEventListener('characteristicvaluechanged', onValue);
  dev.addEventListener('gattserverdisconnected', onDisc);

  return {
    label: dev.name || 'Bluetooth',
    async write(bytes) {
      for (let i = 0; i < bytes.length; i += BLE_WRITE_CHUNK) {
        const chunk = bytes.slice(i, i + BLE_WRITE_CHUNK);
        if (char.writeValueWithoutResponse) await char.writeValueWithoutResponse(chunk);
        else await char.writeValue(chunk);   // 古い実装 (Torabo-Float と同じ逃げ道)
      }
    },
    onData: (fn) => { dataFn = fn; },
    onClose: (fn) => { closeFn = fn; },
    async close() {
      closed = true;
      char.removeEventListener('characteristicvaluechanged', onValue);
      dev.removeEventListener('gattserverdisconnected', onDisc);
      try { dev.gatt?.disconnect(); } catch { /* 既に切れている */ }
    },
  };
}
