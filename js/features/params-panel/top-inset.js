/**
 * 上面の「辺ごとにすぼめる量」(top_inset_mode='sides') の計算。DOM に触らない (node のテストから使う)。
 *
 * 向き: l = 左 (-X) / r = 右 (+X) / b = 奥 (+Y、図では上) / f = 手前 (-Y、図では下)。値は底面の辺から内側への mm。
 * 天面の幅 = 底面 - (l + r)、奥行き = 底面 - (b + f)、天面の中心は ((l - r) / 2, (f - b) / 2) だけ (+X = 右、+Y = 奥) ずれる。
 * 「そろえる」の設定は top_inset_link (文字列。画面の設定としてキーの設定に残り、プロジェクトに保存される)。
 */

export const INSET_SIDES = ['l', 'r', 'b', 'f'];
export const INSET_MIN_TOP_MM = 3;   // backend と同じ: 天面は幅・奥行きとも 3mm 以上残す

const round2 = (v) => Math.round(v * 100) / 100;

/** top_inset_link の文字列 → { all, lr, bf }。'all' = 4 辺を同じ / 'lr,bf' = 左右と奥手前をそれぞれ同じ */
export function parseLink(s) {
  const t = String(s ?? '').split(',').map((x) => x.trim());
  if (t.includes('all')) return { all: true, lr: false, bf: false };
  return { all: false, lr: t.includes('lr'), bf: t.includes('bf') };
}

export function formatLink({ all, lr, bf }) {
  if (all) return 'all';
  return [lr ? 'lr' : '', bf ? 'bf' : ''].filter(Boolean).join(',');
}

/** チェックを 1 つ切り替えたあとの link。all を入れると lr / bf は外れ、lr / bf を入れると all は外れる */
export function toggleLink(link, name, on) {
  const cur = parseLink(link);
  if (name === 'all') return formatLink({ all: on, lr: false, bf: false });
  return formatLink({ ...cur, all: false, [name]: on });
}

/** 辺 side の値を v に変えたとき、そろえている相手も同じ値にした { l, r, b, f } を返す (元の values は変えない) */
export function linkedUpdate(values, side, v, link) {
  const { all, lr, bf } = parseLink(link);
  const out = { ...values, [side]: v };
  if (all) { for (const s of INSET_SIDES) out[s] = v; return out; }
  if (lr && (side === 'l' || side === 'r')) out.l = out.r = v;
  if (bf && (side === 'b' || side === 'f')) out.b = out.f = v;
  return out;
}

/** link を入れた直後に値をそろえる (l と b を基準にする) */
export function applyLink(values, link) {
  const { all, lr, bf } = parseLink(link);
  const out = { ...values };
  if (all) { for (const s of INSET_SIDES) out[s] = values.l; return out; }
  if (lr) out.r = values.l;
  if (bf) out.f = values.b;
  return out;
}

/** パラメータから { l, r, b, f } を読む (欠けていれば 0) */
export function insetsOf(p) {
  const n = (v) => (Number.isFinite(v) ? v : 0);
  return { l: n(p?.top_inset_l), r: n(p?.top_inset_r), b: n(p?.top_inset_b), f: n(p?.top_inset_f) };
}

/** 幅・奥行き指定 → 辺ごと。底面 (bw x bd) と天面 (tw x td) から、同じ形になる値 (中央なので左右・奥手前は同じ量)。天面が底面より大きい分は 0 */
export function sizeToSides(bw, bd, tw, td) {
  const x = Math.max(0, round2((bw - tw) / 2));
  const y = Math.max(0, round2((bd - td) / 2));
  return { l: x, r: x, b: y, f: y };
}

/** 辺ごと → 幅・奥行き指定。中心のずれは捨てる (w, d は天面の大きさ、dx, dy は捨てるずれ) */
export function sidesToSize(bw, bd, ins) {
  return {
    w: round2(bw - ins.l - ins.r), d: round2(bd - ins.b - ins.f),
    dx: round2((ins.l - ins.r) / 2), dy: round2((ins.f - ins.b) / 2),
  };
}

/** 天面の幅・奥行き・中心のずれ (sides のとき)。幅・奥行きが INSET_MIN_TOP_MM 未満なら ok=false */
export function topFromSides(bw, bd, ins) {
  const w = bw - ins.l - ins.r, d = bd - ins.b - ins.f;
  return { w, d, cx: (ins.l - ins.r) / 2, cy: (ins.f - ins.b) / 2, ok: w >= INSET_MIN_TOP_MM - 1e-9 && d >= INSET_MIN_TOP_MM - 1e-9 };
}

/**
 * 底面・上面の寸法 (mm) を、パラメータから求める (size 指定の値。pitch は 1U の mm、key は {w, h} の U)。
 * 上面は top_w_mm > top_width_u > 底面と同じ の順 (backend と同じ)。
 */
export function sizeOf(p, key, pitch) {
  const clr = p.bottom_clearance_mm ?? 1.55;
  const bw = p.bottom_w_mm ?? ((key?.w ?? 1) * pitch - clr);
  const bd = p.bottom_d_mm ?? ((key?.h ?? 1) * pitch - clr);
  const tw = p.top_w_mm ?? (p.top_width_u != null ? p.top_width_u * pitch - clr : bw);
  const td = p.top_d_mm ?? (p.top_depth_u != null ? p.top_depth_u * pitch - clr : bd);
  return { bw, bd, tw, td };
}

/**
 * 指定を切り替えたときの、そのキーへの変更分。
 *  size -> sides: 今の幅・奥行きから辺ごとの値を計算して入れる (同じ形のまま)。
 *  sides -> size: 辺ごとの値から幅・奥行きを計算して入れる (mm 指定の画面なら top_w_mm / top_d_mm、クリアランス指定なら top_width_u / top_depth_u)。中心のずれは捨てる。
 */
export function insetModePatch(p, mode, key, pitch, sizeMode) {
  const { bw, bd, tw, td } = sizeOf(p, key, pitch);
  if (mode === 'sides') {
    const s = sizeToSides(bw, bd, tw, td);
    return { top_inset_mode: 'sides', top_inset_l: s.l, top_inset_r: s.r, top_inset_b: s.b, top_inset_f: s.f };
  }
  const z = sidesToSize(bw, bd, insetsOf(p));
  const clr = p.bottom_clearance_mm ?? 1.55;
  const same = (a, b) => Math.abs(a - b) < 0.005;
  const patch = { top_inset_mode: 'size' };
  if (sizeMode === 'mm') {
    patch.top_w_mm = same(z.w, bw) ? null : z.w;
    patch.top_d_mm = same(z.d, bd) ? null : z.d;
  } else {
    const u = (v) => Math.round(((v + clr) / pitch) * 1000) / 1000;
    patch.top_width_u = same(z.w, bw) ? null : u(z.w);
    patch.top_depth_u = same(z.d, bd) ? null : u(z.d);
  }
  return patch;
}

/** 左右反転 / 上下反転のキーに配るときの入れ替え (反転しない向きはそのまま) */
export function flipInsets(p, { lr = false, tb = false } = {}) {
  const out = { ...p };
  if (lr && 'top_inset_l' in p) { out.top_inset_l = p.top_inset_r; out.top_inset_r = p.top_inset_l; }
  if (tb && 'top_inset_b' in p) { out.top_inset_b = p.top_inset_f; out.top_inset_f = p.top_inset_b; }
  return out;
}
