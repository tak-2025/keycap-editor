/**
 * ZMK Studio の protobuf メッセージ (純粋関数。DOM に触らない)。
 * 出典: https://github.com/zmkfirmware/zmk-studio-messages (proto/zmk/{studio,meta,core,keymap,behaviors}.proto, MIT)
 * 使うものだけを手で書いている。フィールド番号は .proto のとおり。
 * 出力の名前は公式クライアント (zmk-studio-ts-client) と同じ camelCase。
 * oneof のフィールドは、値が 0 や false でも「入っている」ものとして、キーを残す。
 */

// ---- 書き込み ----
function varint(n) {
  const out = [];
  let v = n >>> 0;
  while (v > 0x7f) { out.push((v & 0x7f) | 0x80); v >>>= 7; }
  out.push(v);
  return out;
}
const tag = (field, wire) => varint((field << 3) | wire);
const lenDelimited = (field, bytes) => [...tag(field, 2), ...varint(bytes.length), ...bytes];

/** 呼び出し名 → [Request の oneof のフィールド番号, その中のフィールド番号, 引数があるか] */
const REQUESTS = {
  getDeviceInfo: [3, 1],        // core.Request.get_device_info (bool)
  getLockState: [3, 2],         // core.Request.get_lock_state (bool)
  getKeymap: [5, 1],            // keymap.Request.get_keymap (bool)
  getPhysicalLayouts: [5, 6],   // keymap.Request.get_physical_layouts (bool)
  listAllBehaviors: [4, 1],     // behaviors.Request.list_all_behaviors (bool)
  getBehaviorDetails: [4, 2, true],   // behaviors.Request.get_behavior_details { behavior_id = 1 }
};

/**
 * Request を protobuf のバイト列にする。request_id は 0 のとき省略する (proto3 の決まり)。
 * @param {number} requestId
 * @param {string} name - REQUESTS のキー
 * @param {number} [arg] - getBehaviorDetails の behaviorId
 */
export function encodeRequest(requestId, name, arg) {
  const spec = REQUESTS[name];
  if (!spec) throw new Error(`未対応の呼び出し: ${name}`);
  const [sub, field, hasArg] = spec;
  let inner;
  if (hasArg) {
    const msg = arg ? [...tag(1, 0), ...varint(arg)] : [];
    inner = lenDelimited(field, msg);
  } else {
    inner = [...tag(field, 0), 1];
  }
  const out = [];
  if (requestId) out.push(...tag(1, 0), ...varint(requestId));
  out.push(...lenDelimited(sub, inner));
  return Uint8Array.from(out);
}

// ---- 読み取り ----
class Reader {
  constructor(buf) { this.buf = buf; this.pos = 0; }
  get done() { return this.pos >= this.buf.length; }
  /** 下位 32 ビットだけを返す (符号なし)。10 バイトの負の int32 も下位 32 ビットで足りる。 */
  varint() {
    let lo = 0;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.buf.length) throw new Error('メッセージが途中で切れています');
      const b = this.buf[this.pos++];
      if (i < 5) lo += (b & 0x7f) * 2 ** (7 * i);
      if (!(b & 0x80)) return lo % 2 ** 32;
    }
    throw new Error('varint が長すぎます');
  }
  bytes() {
    const n = this.varint();
    if (this.pos + n > this.buf.length) throw new Error('メッセージが途中で切れています');
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 2) this.bytes();
    else if (wire === 1) this.pos += 8;
    else if (wire === 5) this.pos += 4;
    else throw new Error(`未対応のワイヤ型: ${wire}`);
  }
}

const zigzag = (n) => (n >>> 1) ^ -(n & 1);
const utf8 = new TextDecoder();

/**
 * メッセージの定義。{ フィールド番号: [名前, 型, 繰り返し?] }
 * 型: uint32 / int32 / sint32 / bool / enum / string / bytes / メッセージ名
 */
const MESSAGES = {
  Response: { 1: ['requestResponse', 'RequestResponse'], 2: ['notification', 'Notification'] },
  RequestResponse: {
    1: ['requestId', 'uint32'], 2: ['meta', 'MetaResponse'], 3: ['core', 'CoreResponse'],
    4: ['behaviors', 'BehaviorsResponse'], 5: ['keymap', 'KeymapResponse'],
  },
  Notification: { 2: ['core', 'CoreNotification'], 5: ['keymap', 'KeymapNotification'] },
  MetaResponse: { 1: ['noResponse', 'bool'], 2: ['simpleError', 'enum'] },
  CoreResponse: { 1: ['getDeviceInfo', 'DeviceInfo'], 2: ['getLockState', 'enum'], 4: ['resetSettings', 'bool'] },
  CoreNotification: { 1: ['lockStateChanged', 'enum'] },
  DeviceInfo: { 1: ['name', 'string'], 2: ['serialNumber', 'bytes'] },
  KeymapResponse: { 1: ['getKeymap', 'Keymap'], 6: ['getPhysicalLayouts', 'PhysicalLayouts'] },
  KeymapNotification: { 1: ['unsavedChangesStatusChanged', 'bool'] },
  Keymap: { 1: ['layers', 'Layer', true], 2: ['availableLayers', 'uint32'], 3: ['maxLayerNameLength', 'uint32'] },
  Layer: { 1: ['id', 'uint32'], 2: ['name', 'string'], 3: ['bindings', 'BehaviorBinding', true] },
  BehaviorBinding: { 1: ['behaviorId', 'sint32'], 2: ['param1', 'uint32'], 3: ['param2', 'uint32'] },
  PhysicalLayouts: { 1: ['activeLayoutIndex', 'uint32'], 2: ['layouts', 'PhysicalLayout', true] },
  PhysicalLayout: { 1: ['name', 'string'], 2: ['keys', 'KeyPhysicalAttrs', true] },
  KeyPhysicalAttrs: {
    1: ['width', 'sint32'], 2: ['height', 'sint32'], 3: ['x', 'sint32'], 4: ['y', 'sint32'],
    5: ['r', 'sint32'], 6: ['rx', 'sint32'], 7: ['ry', 'sint32'],
  },
  BehaviorsResponse: { 1: ['listAllBehaviors', 'ListAllBehaviors'], 2: ['getBehaviorDetails', 'BehaviorDetails'] },
  ListAllBehaviors: { 1: ['behaviors', 'uint32', true] },
  BehaviorDetails: { 1: ['id', 'uint32'], 2: ['displayName', 'string'], 3: ['metadata', 'ParametersSet', true] },
  ParametersSet: { 1: ['param1', 'ParamValue', true], 2: ['param2', 'ParamValue', true] },
  ParamValue: {
    1: ['name', 'string'], 2: ['nil', 'Empty'], 3: ['constant', 'uint32'], 4: ['range', 'Range'],
    5: ['hidUsage', 'HidUsageLimit'], 6: ['layerId', 'Empty'],
  },
  Range: { 1: ['min', 'int32'], 2: ['max', 'int32'] },
  HidUsageLimit: { 1: ['keyboardMax', 'uint32'], 2: ['consumerMax', 'uint32'] },
  Empty: {},
};

const SCALARS = {
  uint32: (r) => r.varint(),
  int32: (r) => r.varint() | 0,
  sint32: (r) => zigzag(r.varint()),
  bool: (r) => r.varint() !== 0,
  enum: (r) => r.varint(),
};

const DEFAULTS = { uint32: 0, int32: 0, sint32: 0, bool: false, enum: 0, string: '' };
/** oneof のメンバーは 0 でもワイヤに出る (= 無いことに意味がある) ので、既定値を入れない */
const ONEOF_ALL = new Set(['MetaResponse', 'CoreResponse', 'CoreNotification', 'KeymapResponse', 'KeymapNotification', 'BehaviorsResponse']);
const ONEOF_FIELDS = { ParamValue: new Set(['nil', 'constant', 'range', 'hidUsage', 'layerId']) };

function decodeMessage(name, buf) {
  const schema = MESSAGES[name];
  const r = new Reader(buf);
  const out = {};
  // 繰り返しのフィールドは、なくても空の配列にする
  for (const [fname, type, rep] of Object.values(schema)) {
    if (rep) out[fname] = [];
    // proto3 は値が 0 / false / "" のスカラーをワイヤに出さない (実機の nanopb もそう)。省かれていたら既定値にする
    else if (type in DEFAULTS && !ONEOF_ALL.has(name) && !ONEOF_FIELDS[name]?.has(fname)) out[fname] = DEFAULTS[type];
  }
  while (!r.done) {
    const t = r.varint();
    const field = t >>> 3;
    const wire = t & 7;
    const def = schema[field];
    if (!def) { r.skip(wire); continue; }   // 知らないフィールドは読み飛ばす
    const [fname, type, rep] = def;
    if (type in SCALARS) {
      if (wire === 2 && rep) {   // packed (proto3 の repeated の標準)
        const sub = new Reader(r.bytes());
        while (!sub.done) out[fname].push(SCALARS[type](sub));
      } else if (wire === 0) {
        const v = SCALARS[type](r);
        if (rep) out[fname].push(v); else out[fname] = v;
      } else r.skip(wire);
    } else if (type === 'string' || type === 'bytes') {
      if (wire !== 2) { r.skip(wire); continue; }
      const b = r.bytes();
      out[fname] = type === 'string' ? utf8.decode(b) : Uint8Array.from(b);
    } else {
      if (wire !== 2) { r.skip(wire); continue; }
      const v = decodeMessage(type, r.bytes());
      if (rep) out[fname].push(v); else out[fname] = v;
    }
  }
  return out;
}

/**
 * Response を読む。
 * @returns {{ requestResponse?: object, notification?: object }}
 *   requestResponse: { requestId, meta?, core?, keymap?, behaviors? }  (requestId が省略されていたら 0)
 */
export function decodeResponse(bytes) {
  const res = decodeMessage('Response', bytes);
  if (res.requestResponse && res.requestResponse.requestId === undefined) res.requestResponse.requestId = 0;
  return res;
}

/** meta.ErrorConditions (.proto の enum の順) */
export const META_ERRORS = ['GENERIC', 'UNLOCK_REQUIRED', 'RPC_NOT_FOUND', 'MSG_DECODE_FAILED', 'MSG_ENCODE_FAILED'];
/** core.LockState */
export const LOCK_STATE = { LOCKED: 0, UNLOCKED: 1 };
