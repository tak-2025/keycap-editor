/**
 * 形の生成と出力を、画面とは別のスレッドでする Web Worker (旧 backend の export/isolated.py の代わり)。
 * 中身は service.js (createEngine) そのまま。ここは、メッセージの受け渡し・順番待ち・取り消し・進み具合だけ。
 *
 * 受け取るメッセージ:
 *   {type: 'call', id, op, body, lane?}  操作を呼ぶ。lane が同じで、まだ始まっていない古い要求は捨てる (プレビューの追い越し)
 *   {type: 'cancel', id}                 取り消し (始まる前なら捨てる。重い操作は、形を 1 つ作るごとに確かめて止める)
 * 返すメッセージ:
 *   {type: 'progress', id, info}         進み具合 ({phase: 'shapes', done, total})
 *   {type: 'result', id, result}         結果 (TypedArray の buffer は transfer で渡す。写しはしない)
 *   {type: 'error', id, error}           エラー (serializeError の形。取り消しは name: 'AbortError')
 */
import { createEngine } from '../service.js';
import { handleMessages } from './protocol.js';

const engine = createEngine();
handleMessages(engine, (msg, transfer) => self.postMessage(msg, transfer), (fn) => { self.onmessage = (e) => fn(e.data); });
