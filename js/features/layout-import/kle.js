/**
 * KLE JSON パーサー
 * keyboard-layout-editor.com の serialized JSON を解析して
 * キー配列を返す。
 *
 * 参考: https://github.com/ijprest/keyboard-layout-editor/wiki/Serialized-Data-Format
 *
 * 返却するキーオブジェクト:
 *   { x, y, w, h, label, rotation_angle, rotation_x, rotation_y }
 *   x, y: ユニット単位の位置 (左上原点)
 *   w, h: ユニット単位のサイズ
 */

export function parseKLE(raw) {
  // KLE の serialized data format (kle-serial と同じ規則)
  //  - 行 (配列) の外にあるオブジェクト (メタデータ) は無視する
  //  - 新しい行の先頭では x = rx に戻り、y は +1 される
  //  - rx / ry を指定すると、x / y がその値 (回転の原点) にリセットされる。r だけなら位置は変わらない
  //  - c, t, a, f, f2, p は次のキーへ引き継がれる。x, y, w, h, x2, y2, w2, h2, n, l, d, g は 1 キーで終わる
  //  - d (decal) のキーは位置だけ進めて、キーとしては出力しない
  const keys = [];
  if (!Array.isArray(raw)) return keys;

  let curX = 0, curY = 0;
  let rotA = 0, rotX = 0, rotY = 0;
  let c = null, t = null, a = 4, f = null, f2 = null, p = null; // 引き継ぐもの

  const fresh = () => ({ w: 1, h: 1, x2: 0, y2: 0, w2: null, h2: null, d: false, g: false });
  let one = fresh();

  for (const row of raw) {
    if (!Array.isArray(row)) continue;   // メタデータ

    for (const item of row) {
      if (typeof item === 'string') {
        const w2 = one.w2 ?? one.w, h2 = one.h2 ?? one.h;
        if (!one.d) {
          keys.push({
            x: curX, y: curY, w: one.w, h: one.h,
            x2: one.x2, y2: one.y2, w2, h2,
            label: item.split('\n')[0],
            labels: item.split('\n'),
            rotation_angle: rotA, rotation_x: rotX, rotation_y: rotY,
            ghost: one.g, color: c, textColor: t, align: a, fontSize: f, fontSize2: f2, profile: p,
          });
        }
        curX += one.w;
        one = fresh();
      } else if (typeof item === 'object' && item !== null) {
        if (item.r != null) rotA = item.r;
        if (item.rx != null) { rotX = item.rx; curX = rotX; curY = rotY; }
        if (item.ry != null) { rotY = item.ry; curY = rotY; curX = rotX; }
        if (item.x != null) curX += item.x;
        if (item.y != null) curY += item.y;
        if (item.w != null) one.w = item.w;
        if (item.h != null) one.h = item.h;
        if (item.x2 != null) one.x2 = item.x2;
        if (item.y2 != null) one.y2 = item.y2;
        if (item.w2 != null) one.w2 = item.w2;
        if (item.h2 != null) one.h2 = item.h2;
        if (item.d != null) one.d = !!item.d;
        if (item.g != null) one.g = !!item.g;
        if (item.c != null) c = item.c;
        if (item.t != null) t = item.t;
        if (item.a != null) a = item.a;
        if (item.f != null) { f = item.f; f2 = null; }
        if (item.f2 != null) f2 = item.f2;
        if (item.p != null) p = item.p;
      }
    }

    curY += 1;
    curX = rotX;
  }

  return keys;
}

export function kleJsonFromText(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('無効なJSONです');
  }
}
