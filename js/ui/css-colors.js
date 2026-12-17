/** CSS の変数から色を読む (Canvas / Three.js 用)。色は themes/*.css にだけ書く。 */

let probe = null;

/** 変数 (例 '--canvas-key-bg') の値の文字列。 */
export function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** 変数の色を {r, g, b, a} (r,g,b は 0-255, a は 0-1) にする。#hex / rgb() / rgba() に対応。 */
export function cssColor(name) {
  probe ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = '#000';
  probe.fillStyle = cssVar(name);
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  return { r, g, b, a: a / 255 };
}

/** Three.js の色 (0xRRGGBB の数値)。 */
export function cssColorHex(name) {
  const { r, g, b } = cssColor(name);
  return (r << 16) | (g << 8) | b;
}

/** <html data-theme> が変わったら cb を呼ぶ。止めるときは返り値の関数を呼ぶ。 */
export function onThemeChange(cb) {
  const obs = new MutationObserver(cb);
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => obs.disconnect();
}
