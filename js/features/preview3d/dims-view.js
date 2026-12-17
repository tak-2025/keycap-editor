/**
 * 寸法 (/api/preview が返す dims) の見せ方。DOM・Three.js に触らない純粋な関数だけ。
 * dims の中身は backend/geometry/dims.py (outer / inner / stem、mm)。
 */

/** mm の数字。小数 1〜2 桁 (17.5, 1.47)。null / 非数は '-'。 */
export function fmtMm(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '-';
  const s = (Math.round(v * 100) / 100).toFixed(2);
  return s.endsWith('0') ? s.slice(0, -1) : s;
}

const pair = (a, b) => (a == null || b == null ? null : `${fmtMm(a)} × ${fmtMm(b)}`);
const one = (a) => (a == null ? null : fmtMm(a));

/** 表の行。[{group, rows: [[名前, 値の文字列]]}]。値のない行は出さない。 */
export function dimsRows(dims) {
  if (!dims) return [];
  const o = dims.outer ?? {};
  const i = dims.inner;
  const s = dims.stem;
  const groups = [];
  const add = (group, rows) => {
    const r = rows.filter(([, v]) => v != null);
    if (r.length) groups.push({ group, rows: r });
  };
  add('外形', [
    ['底面 (幅 × 奥行き)', pair(o.bottom_w, o.bottom_d)],
    ['天面 (幅 × 奥行き)', pair(o.top_w, o.top_d)],
    ['天面の中心のずれ (右・奥が +)', o.top_dx || o.top_dy ? pair(o.top_dx, o.top_dy) : null],
    ['台座 (幅 × 奥行き)', pair(o.base_w, o.base_d)],
    ['台座の高さ', one(o.base_height)],
    ['本体の高さ', one(o.cap_height)],
    ['最高点 (刻印・突起を含む)', one(o.max_height)],
    ['全体 (ステムの先から)', one(o.total_height)],
  ]);
  add('内側', i ? [
    ['開口 (幅 × 奥行き)', pair(i.opening_w, i.opening_d)],
    ['空洞の深さ', one(i.cavity_depth)],
    ['天面の厚み', one(i.top_thickness)],
    ['側壁の厚み', one(i.wall_thickness)],
  ] : [['空洞', 'なし (小さすぎて作らない)']]);
  const r = dims.ring;
  if (r) {
    const arc = r.groove === 'arc';
    add('マルカン', [
      ...(arc ? [
        ['溝の底の径', one(r.groove_d)],
        ['溝の中心の高さ (Z)', one(r.groove_z)],
        ['溝の円弧の半径', one(r.groove_r)],
        ['上段の径', one(r.upper_d)],
      ] : [
        ['首の径', one(r.neck_d)],
        ['首の高さ (肩から返しの下面)', one(r.neck_h)],
        ['返しの径', one(r.barb_d)],
        ['返しの高さ', one(r.barb_h)],
      ]),
      ['輪 (内径 × 外径 × 厚み)', r.ring_id == null ? null : `${fmtMm(r.ring_id)} × ${fmtMm(r.ring_od)} × ${fmtMm(r.ring_t)}`],
    ]);
  }
  if (s) {
    const t = s.type;
    add('ステム', [
      ['種類', t === 'mx' ? 'MX' : t === 'choc_v2' ? 'Kailh Choc v2' : t === 'choc_v1' ? 'Choc v1' : t === 'alps' ? 'Alps' : t],
      ['十字穴 (長さ × 腕の幅)', t === 'mx' || t === 'choc_v2' ? pair(s.cross_length, s.arm_width) : null],
      ['円筒の外径', t === 'mx' || t === 'choc_v2' ? one(s.housing_d) : null],
      ['ピン穴の径', t === 'choc_v1' ? one(s.pin_d) : null],
      ['ピン穴の間隔', t === 'choc_v1' ? one(s.pin_spacing) : null],
      ['スロット (幅 × 奥行き)', t === 'alps' ? pair(s.slot_w, s.slot_d) : null],
      ['ハウジング (幅 × 奥行き)', t === 'choc_v1' || t === 'alps' ? pair(s.housing_w, s.housing_d) : null],
      ['穴の深さ', one(s.hole_depth)],
      ['底面からの突き出し', s.protrusion > 0 ? one(s.protrusion) : null],
    ]);
  }
  return groups;
}

/**
 * 3D の上に描く寸法線。座標はシーン (底面 = baseZ、box = 外接箱 {min, max})。
 * @returns {{from: number[], to: number[], text: string}[]}  端の 3D 座標 [x, y, z] と数字
 */
export function dimLines(dims, box, baseZ, gap = 2.2) {
  const o = dims?.outer;
  if (!o || !box) return [];
  const { min, max } = box;
  // 幅の線は奥側に引く: 手前には「FRONT」の札があり、数字の札と重なるため
  const backY = max.y + gap;
  const rightX = max.x + gap;
  const lines = [
    { from: [min.x, backY, baseZ], to: [max.x, backY, baseZ], text: fmtMm(o.bottom_w) },
    { from: [rightX, min.y, baseZ], to: [rightX, max.y, baseZ], text: fmtMm(o.bottom_d) },
    // 高さは奥の左の角に引く (手前の「FRONT」の札と数字の札が重ならないように)
    { from: [min.x - gap, max.y, baseZ], to: [min.x - gap, max.y, baseZ + o.max_height], text: fmtMm(o.max_height) },
  ];
  if (o.top_w != null && o.cap_height != null) {
    const dx = o.top_dx ?? 0;   // 辺ごとの指定で天面が片寄っているとき
    lines.push({ from: [dx - o.top_w / 2, backY, baseZ + o.cap_height], to: [dx + o.top_w / 2, backY, baseZ + o.cap_height], text: fmtMm(o.top_w) });
  }
  return lines;
}
