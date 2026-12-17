/**
 * ZMK Studio のフレーム形式 (純粋関数。DOM に触らない)。
 * 出典: zmk-studio-ts-client の src/framing.ts (lib/framing.js)
 *   フレーム = SoF(0xAB) + 本体 + EoF(0xAD)。本体の中の 0xAB / 0xAC / 0xAD は、手前に ESC(0xAC) を付けてそのまま送る。
 */
export const SOF = 0xab;
export const ESC = 0xac;
export const EOF = 0xad;

/** 本体 (protobuf のバイト列) を 1 フレームにする */
export function encodeFrame(payload) {
  const out = [SOF];
  for (const b of payload) {
    if (b === SOF || b === ESC || b === EOF) out.push(ESC);
    out.push(b);
  }
  out.push(EOF);
  return Uint8Array.from(out);
}

/**
 * 受信したバイト列からフレームを取り出す。BLE の通知や USB の読み取りは、フレームの途中で切れることがあるので、
 * 状態を持ち越して、何回かの push にまたがるフレームも組み立てる。
 * 形式が壊れていたら (SoF 以外で始まる、フレームの途中の SoF) Error を投げる。
 */
export class FrameDecoder {
  constructor() { this.reset(); }

  reset() {
    this.state = 'idle';   // idle | data | escaped
    this.data = [];
  }

  /** @param {Uint8Array} chunk @returns {Uint8Array[]} 完成したフレームの本体 */
  push(chunk) {
    const frames = [];
    for (const b of chunk) {
      if (this.state === 'idle') {
        if (b !== SOF) { this.reset(); throw new Error('フレームの先頭 (SoF) がありません'); }
        this.state = 'data';
      } else if (this.state === 'data') {
        if (b === SOF) { this.reset(); throw new Error('フレームの途中に SoF があります'); }
        if (b === ESC) this.state = 'escaped';
        else if (b === EOF) { frames.push(Uint8Array.from(this.data)); this.reset(); }
        else this.data.push(b);
      } else {
        this.data.push(b);
        this.state = 'data';
      }
    }
    return frames;
  }
}
