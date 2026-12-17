/** プレート出力の傾斜角の初期値: FDM は水平 (0°)、SLA (光造形) は 105°。保存した値があればそれを優先する。 */
export const SLA_TILT_DEG = 105;

export function defaultTilt(printerType) {
  return printerType === 'sla' ? SLA_TILT_DEG : 0;
}

/** saved = localStorage の文字列 (なし・壊れた値は null/NaN)。 */
export function initialTilt(saved, printerType) {
  const v = saved == null || saved === '' ? NaN : Number(saved);
  return Number.isFinite(v) && v >= 0 && v <= 180 ? v : defaultTilt(printerType);
}

export function tiltPresetLabel(angle, printerType) {
  if (angle === 0) return '0°（水平）';
  if (angle === SLA_TILT_DEG && printerType === 'sla') return `${angle}°（推奨）`;
  return `${angle}°`;
}

/** 入力欄の文字列 → 傾斜角 (0〜180 度、0.1 刻みに丸める)。空・壊れた値・範囲外は null。 */
export function parseTiltInput(text) {
  const t = String(text ?? '').trim();
  if (t === '') return null;
  const v = Number(t);
  if (!Number.isFinite(v) || v < 0 || v > 180) return null;
  return Math.round(v * 10) / 10;
}

/** /api/print/recommend-tilt の結果 → 「おすすめ: 90°（接地 87.5 mm²）」。結果が無ければ ''。 */
export function recommendLabel(result) {
  const b = result?.best;
  if (!b || !Number.isFinite(b.angle) || !Number.isFinite(b.area_mm2)) return '';
  return `おすすめ: ${b.angle}°（接地 ${b.area_mm2} mm²）`;
}

const SIDE_NAMES = { front: '側面（前）', back: '側面（後）' };

/** 側面を下にする候補 → 「側面（前）98.8°（接地 186.67 mm²）」。壊れた値は ''。 */
export function sideLabel(c) {
  if (!c || !Number.isFinite(c.angle) || !Number.isFinite(c.area_mm2)) return '';
  return `${SIDE_NAMES[c.side] ?? '側面'} ${c.angle}°（接地 ${c.area_mm2} mm²）`;
}
