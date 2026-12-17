/**
 * キーボードレイアウト Canvas 描画モジュール
 *
 * 全体 (回転したキーの隅を含む) が表示の領域いっぱいに収まる大きさで描く (幾何は geometry.js)。色は CSS の変数 (--canvas-*) から読む。
 * canvas.dataset.unitPx に今の 1U の px を入れる (hitTest とテスト用)。
 */

import { cssColor } from '../../ui/css-colors.js';
import { state } from '../../core/state.js';
import { emit } from '../../core/events.js';
import { flipOf } from '../../core/groups.js';
import { keyCount } from '../../core/key-edit.js';
import { effectiveParams } from '../../core/legend-policy.js';
import { parseHex, legendColorUsed, contrastRatio } from '../../core/colors.js';
import { keyPath } from './outline.js';
import { keyPlan } from './draw-plan.js';
import { layoutBounds, fitUnitPx, originPx, canvasSizePx, tiltBadge } from './geometry.js';

const KEY_GAP = 3;        // キー間隔 px
const KEY_RADIUS = 4;     // 角丸 px
const LEGEND_MIN_CONTRAST = 3;   // 刻印の色と背景のコントラスト比がこれ未満なら、縁取りをつける
const BODY_TINT = 0.5;    // 本体の色を、キーの塗りにうっすら混ぜる割合 (テーマの色に混ぜるので、白黒どちらでも文字が読める)

/** 画像の刻印の縮小表示 (キーの図用)。legend_image の値ごとに 1 つ作って使い回す。ラスターは画素から、SVG は <img> で読む */
const thumbs = new WeakMap();
function thumbOf(img) {
  let t = thumbs.get(img);
  if (t) return t.ready ? t.src : null;
  t = { ready: false, src: null };
  thumbs.set(img, t);
  try {
    if (img.kind === 'svg') {
      const im = new Image();
      im.onload = () => { t.src = im; t.ready = true; emit('redraw'); };
      im.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(img.svg)}`;
    } else {
      const s = atob(img.rgba), bytes = new Uint8ClampedArray(s.length);
      for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
      const cv = document.createElement('canvas');
      cv.width = img.width; cv.height = img.height;
      cv.getContext('2d').putImageData(new ImageData(bytes, img.width, img.height), 0, 0);
      t.src = cv; t.ready = true;
    }
  } catch { /* 描けないときは何も出さない */ }
  return t.ready ? t.src : null;
}

let unitPx = 54;          // 今の 1U の px (updateFit で決まる)

const rgb = (c, a = c.a) => `rgba(${c.r},${c.g},${c.b},${a})`;
const mix = (a, b, t) => ({
  r: Math.round(a.r + (b.r - a.r) * t),
  g: Math.round(a.g + (b.g - a.g) * t),
  b: Math.round(a.b + (b.b - a.b) * t),
  a: 1,
});

/**
 * 表示の領域 (avail: {w, h} の px) いっぱいに全体 (回転したキーの隅を含む) が収まる 1U の px を決める。
 * @returns {boolean} 変わったか
 */
export function updateFit(keys, avail) {
  const next = fitUnitPx(layoutBounds(keys), avail);
  if (next == null) return false;
  const changed = Math.abs(next - unitPx) > 1e-6;
  unitPx = next;
  return changed;
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {Array} keys  parseKLE() の返り値
 * @param {Set<number>} selectedIndices  選択中キーのインデックス集合
 * @param {Array} keyParams  キーごとのパラメータ [{cap_height, tilt_x, ...}]
 */
export function drawLayout(canvas, keys, selectedIndices, keyParams) {
  if (!keys.length) return;
  const U = unitPx;

  // キャンバスサイズをキー配置 (回転したキーの隅を含む) に合わせる
  const bounds = layoutBounds(keys);
  const origin = originPx(bounds, U);
  const size = canvasSizePx(bounds, U);
  canvas.width  = size.w;
  canvas.height = size.h;
  canvas.dataset.unitPx = String(U);
  canvas.dataset.originX = String(origin.x);
  canvas.dataset.originY = String(origin.y);

  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const c = {
    bg: cssColor('--canvas-key-bg'), tilt: cssColor('--canvas-key-tilt'),
    border: cssColor('--canvas-key-border'), selBg: cssColor('--canvas-key-selected-bg'),
    selBorder: cssColor('--canvas-key-selected-border'), gloss: cssColor('--canvas-key-gloss'),
    label: cssColor('--canvas-label'), selLabel: cssColor('--canvas-label-selected'),
    tiltText: cssColor('--canvas-tilt-text'),
  };

  // キー → グループの色
  const groupColors = new Map();
  for (const g of state.groups) {
    const col = g.color.startsWith('--') ? cssColor(g.color) : { ...parseHex(g.color), a: 1 };
    for (const k of g.keys) groupColors.set(k, col);
  }

  keys.forEach((key, i) => {
    const x = origin.x + key.x * U + KEY_GAP / 2;
    const y = origin.y + key.y * U + KEY_GAP / 2;
    const w = key.w * U - KEY_GAP;
    const h = key.h * U - KEY_GAP;

    const isSelected = selectedIndices.has(i);
    const params = keyParams[i] || {};

    // --- 背景色: チルト強度で色を変える ---
    const tiltMag = Math.sqrt(
      (params.tilt_x || 0) ** 2 + (params.tilt_y || 0) ** 2
    );
    const tiltAlpha = Math.min(tiltMag / 20, 1);

    ctx.save();

    // キーの回転対応
    if (key.rotation_angle) {
      const cx = origin.x + key.rotation_x * U;
      const cy = origin.y + key.rotation_y * U;
      ctx.translate(cx, cy);
      ctx.rotate(key.rotation_angle * Math.PI / 180);
      ctx.translate(-cx, -cy);
    }

    // キー本体 (チルトがあれば tilt の色に寄せる)
    const path = () => keyPath(ctx, x, y, w, h, params, KEY_RADIUS, roundRect);   // 外形 (四角 / 丸 / 多角形 / 星)
    path();
    const body = parseHex(params.body_color);
    const base = mix(c.bg, c.tilt, tiltAlpha);
    const fill = isSelected ? c.selBg : (body ? mix(base, body, BODY_TINT) : base);
    ctx.fillStyle = rgb(fill);
    ctx.fill();

    // キー枠線
    ctx.strokeStyle = rgb(isSelected ? c.selBorder : c.border);
    ctx.lineWidth = isSelected ? 2 : 1;
    ctx.stroke();

    // グループのキーは、縁をグループの色にする (選択中は内側に選択の枠を残す)
    const gcol = groupColors.get(i);
    if (gcol) {
      ctx.strokeStyle = rgb(gcol);
      ctx.lineWidth = 3;
      path();
      ctx.stroke();
      if (isSelected) {
        ctx.strokeStyle = rgb(c.selBorder);
        ctx.lineWidth = 1;
        roundRect(ctx, x + 2.5, y + 2.5, w - 5, h - 5, KEY_RADIUS);
        ctx.stroke();
      }
    }

    // 本体の色の見本 (下端の帯。選択中でも色が分かる)
    if (body) {
      ctx.save();
      path();
      ctx.clip();
      ctx.fillStyle = rgb({ ...body, a: 1 });
      ctx.fillRect(x, y + h - 5, w, 5);
      ctx.restore();
    }

    // キートップハイライト (上1/3)
    ctx.save();
    path();
    ctx.clip();
    roundRect(ctx, x + 3, y + 3, w - 6, (h - 6) * 0.4, KEY_RADIUS - 1);
    ctx.fillStyle = rgb(c.gloss);
    ctx.fill();
    ctx.restore();

    // 設定の反映: 天面の輪郭 / 二段の上段 / マルカンの輪 / ホーミング (実寸 mm → 図の px の倍率で描く)
    const ep = effectiveParams(key, params);
    const plan = keyPlan(key, ep, state.pitch_mm);
    const sx = w / plan.keyW, sy = h / plan.keyD;
    const cxp = x + w / 2, cyp = y + h / 2;
    ctx.strokeStyle = rgb(c.border);
    ctx.lineWidth = 1;
    if (plan.top) {
      keyPath(ctx, cxp + (plan.top.cx ?? 0) * sx - plan.top.w * sx / 2, cyp - (plan.top.cy ?? 0) * sy - plan.top.d * sy / 2, plan.top.w * sx, plan.top.d * sy, plan.base, KEY_RADIUS, roundRect);
      ctx.stroke();
    }
    if (plan.upper) {
      keyPath(ctx, cxp - plan.upper.w * sx / 2, cyp - plan.upper.d * sy / 2, plan.upper.w * sx, plan.upper.d * sy, plan.upper.shape, KEY_RADIUS, roundRect);
      ctx.stroke();
    }
    if (plan.ring) {
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.ellipse(cxp, cyp, plan.ring.od * sx / 2, plan.ring.od * sy / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (plan.homing) {
      const hm = plan.homing;
      ctx.fillStyle = rgb(c.tiltText);
      const hx = cxp + hm.x * sx, hy = cyp + hm.y * sy;
      if (hm.type === 'bar') {
        const bw = Math.max(4, hm.len * sx), bh = Math.max(2, hm.wid * sy);
        ctx.fillRect(hx - bw / 2, hy - bh / 2, bw, bh);
      } else {
        ctx.beginPath();
        ctx.arc(hx, hy, Math.max(2, hm.wid * Math.min(sx, sy)), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // ラベル (刻印の文字・大きさ・揃え・ずれを反映)
    // 刻印の色を指定している (埋め込み・浮き出しで文字がある) なら、文字をその色で描く。
    // 背景 (キーの塗り) との差が小さいときは、テーマの文字色で縁取りをして読めるようにする。
    const noLegend = state.legendPolicy === 'none';   // 無刻印: 刻印の色では描かず、薄く描く
    if (plan.image) {
      const th = thumbOf(ep.legend_image);
      const b = plan.image;
      if (th) ctx.drawImage(th, cxp + b.x0 * sx, cyp + b.y0 * sy, b.w * sx, b.h * sy);
    }
    const legendRgb = legendColorUsed(ep) ? parseHex(params.legend_color) : null;
    const lg = plan.legend;
    const text = lg ? lg.text : '';
    const fontPx = lg && lg.sizeMm ? Math.max(6, lg.sizeMm * Math.min(sx, sy)) : Math.max(10, Math.min(13, w * 0.2));
    const tx = cxp + (lg ? lg.anchor.x * sx : 0), ty = cyp + (lg ? lg.anchor.y * sy : 0);
    ctx.fillStyle = rgb(legendRgb ? { ...legendRgb, a: 1 } : isSelected ? c.selLabel : c.label);
    ctx.font = `${fontPx}px system-ui`;
    ctx.textAlign = lg ? lg.anchor.textAlign : 'center';
    ctx.textBaseline = lg ? lg.anchor.baseline : 'middle';
    const maxW = Math.max(8, w - 6);
    if (text && (plan.image || (legendRgb && contrastRatio(legendRgb, fill) < LEGEND_MIN_CONTRAST))) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3;
      ctx.strokeStyle = rgb(plan.image ? fill : (isSelected ? c.selLabel : c.label));
      ctx.strokeText(text, tx, ty, maxW);
    }
    if (noLegend) ctx.globalAlpha = 0.4;
    ctx.fillText(text, tx, ty, maxW);
    ctx.globalAlpha = 1;
    ctx.textBaseline = 'middle';

    // 反転しているキー (グループの基準に対して) は、左上の角に ↔ / ↕ の印
    const fl = flipOf(state.groups, i);
    if (fl.lr || fl.tb) {
      ctx.fillStyle = rgb(c.tiltText);
      ctx.font = '10px system-ui';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText((fl.lr ? '↔' : '') + (fl.tb ? '↕' : ''), x + 3, y + 2);
      ctx.textBaseline = 'middle';
    }

    // 個数 (2 以上) は右上の角に「×N」
    const cnt = keyCount(key);
    if (cnt > 1) {
      ctx.fillStyle = rgb(c.tiltText);
      ctx.font = 'bold 11px system-ui';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText(`×${cnt}`, x + w - 3, y + 2, w - 6);
      ctx.textBaseline = 'middle';
    }

    // チルト値を表示 (小さく)
    if (tiltMag > 0.1) {
      const text = tiltLabel(params);
      const badge = tiltBadge(w, h, text.length);
      if (badge) {
        ctx.fillStyle = rgb(c.tiltText);
        ctx.font = `${badge.fontPx}px system-ui`;
        ctx.textAlign = 'center';
        ctx.fillText(text, x + badge.x, y + badge.y, badge.maxWidth);
      }
    }

    ctx.restore();
  });
}

/** キーに出すチルトの文字: 両方あれば「前後 / 左右」、片方だけならその片方 */
export function tiltLabel(params) {
  const fmt = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}°`;
  const tx = params.tilt_x || 0, ty = params.tilt_y || 0;
  const hasX = Math.abs(tx) >= 0.05, hasY = Math.abs(ty) >= 0.05;
  if (hasX && hasY) return `${fmt(tx)} / ${fmt(ty)}`;
  return fmt(hasY ? ty : tx);
}

/** Canvas座標からキーインデックスを返す。ヒットしなければ -1 */
export function hitTest(canvas, keys, clientX, clientY) {
  const U = parseFloat(canvas.dataset?.unitPx) || unitPx;
  const ox = parseFloat(canvas.dataset?.originX) || 0;
  const oy = parseFloat(canvas.dataset?.originY) || 0;
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width  / rect.width;
  const scaleY = canvas.height / rect.height;
  const px = (clientX - rect.left) * scaleX;
  const py = (clientY - rect.top)  * scaleY;

  for (let i = keys.length - 1; i >= 0; i--) {
    const key = keys[i];
    const kx = ox + key.x * U + KEY_GAP / 2;
    const ky = oy + key.y * U + KEY_GAP / 2;
    const kw = key.w * U - KEY_GAP;
    const kh = key.h * U - KEY_GAP;
    // 描画と同じ回転 (rotation_x, rotation_y を中心に rotation_angle) の逆を、クリック位置にかける
    let qx = px, qy = py;
    if (key.rotation_angle) {
      const cx = ox + key.rotation_x * U;
      const cy = oy + key.rotation_y * U;
      const a = -key.rotation_angle * Math.PI / 180;
      const dx = px - cx, dy = py - cy;
      qx = cx + dx * Math.cos(a) - dy * Math.sin(a);
      qy = cy + dx * Math.sin(a) + dy * Math.cos(a);
    }
    if (qx >= kx && qx <= kx + kw && qy >= ky && qy <= ky + kh) {
      return i;
    }
  }
  return -1;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}
