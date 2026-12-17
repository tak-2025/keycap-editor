/**
 * Python の書式 (f-string) と同じ文字列を作る小さな関数。エラーや知らせの文言を旧版と一字一句そろえるため。
 *   f(x, n)  = f"{x:.nf"}      g(x) = f"{x:g}"      g2(x) = f"{x:.2g}"      sf(x, n) = f"{x:+.nf}"
 *   str(x)   = str(float)       repr(s) = repr(str)
 */

/** x * 10^n がちょうど .5 になるときは偶数へ (Python の丸め)。それ以外は toFixed と同じ (どちらも 2 進の正確な値で丸める) */
export function f(x, n) {
  const s = x.toFixed(n);
  if (Math.abs(x) < 1e21) {
    // toFixed(100) は 2 進の値の正確な 10 進展開 (100 桁まで)。n 桁目の次が「5 のあと全部 0」ならちょうど半分
    const exact = Math.abs(x).toFixed(100);
    const dot = exact.indexOf('.');
    const rest = exact.slice(dot + 1 + n);
    if (/^50*$/.test(rest)) {
      const kept = exact.slice(0, dot + 1 + n).replace(/\.$/, '');
      const lastDigit = Number(kept[kept.length - 1]);
      const down = (x < 0 ? '-' : '') + kept;
      if (lastDigit % 2 === 0) return fixNegZero(down);   // 偶数なら切り捨て (toFixed は切り上げる)
    }
  }
  return fixNegZero(s);
}

function fixNegZero(s) {
  return /^-0(\.0*)?$/.test(s) ? s.slice(1) : s;
}

/** 符号つき (+.nf) */
export function sf(x, n) {
  const s = f(x, n);
  return s.startsWith('-') ? s : `+${s}`;
}

/** Python の 'g' (既定の精度 6)。末尾の 0 と小数点を落とし、指数は e+XX の形 */
export function g(x, prec = 6) {
  if (x === 0) return Object.is(x, -0) ? '-0' : '0';
  if (!Number.isFinite(x)) return x > 0 ? 'inf' : (x < 0 ? '-inf' : 'nan');
  const p = Math.max(1, prec);
  const [mant, expStr] = x.toExponential(p - 1).split('e');
  const exp = Number(expStr);
  if (exp < -4 || exp >= p) {
    let m = mant.includes('.') ? mant.replace(/0+$/, '').replace(/\.$/, '') : mant;
    const sign = exp < 0 ? '-' : '+';
    return `${m}e${sign}${String(Math.abs(exp)).padStart(2, '0')}`;
  }
  let s = x.toFixed(Math.max(0, p - 1 - exp));
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s;
}

export const g2 = (x) => g(x, 2);

/** str(float): 整数値でも 1 桁の小数を付ける (Python の float の表示) */
export function str(x) {
  if (Number.isInteger(x)) return `${x}.0`;
  return String(x);
}

/** repr(str) */
export function repr(s) {
  if (typeof s !== 'string') return String(s);
  return s.includes("'") && !s.includes('"') ? `"${s}"` : `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}
