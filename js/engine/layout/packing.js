/**
 * キーキャップの底面の外寸を、造形エリアに詰めて並べる (棚詰め / shelf packing)。
 * archive/backend/layout/packing.py の移植 (アルゴリズムの説明はそちらの docstring)。
 *
 * 座標は造形エリアの左下を原点とした mm。x, y は回転後の外寸の左下の角。
 * rotation=90 は Z 軸まわりの反時計回りで、このとき幅と奥行きが入れ替わる。
 */

const EPS = 1e-9;

/** 造形エリアに入らないキーがある */
export class PackingError extends Error {
  constructor(message) { super(message); this.name = 'PackingError'; }
}

// Python の str(float) 相当 (5 -> "5.0")
const pyFloat = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

/**
 * sizes[i] = [幅, 奥行き] を詰めて、プレートごとの Placement ({index, x, y, rotation, width, depth}) の配列を返す。
 * 入らないキー (どの向きでも 1 枚のプレートに収まらない) があれば PackingError。
 */
export function pack(sizes, bedX, bedY, margin = 5.0, gap = 3.0, allowRotate = false) {
  const usableW = bedX - 2 * margin;
  const usableD = bedY - 2 * margin;
  if (usableW <= 0 || usableD <= 0) {
    throw new PackingError('余白が大きすぎて、造形エリアに置ける場所がありません');
  }

  // 向きを決める。回転が許されるなら、収まる向きのうち棚が低くなる (奥行きが小さい) 方を選ぶ
  const oriented = [];   // [index, w, d, rotation]
  const tooBig = [];
  sizes.forEach(([w, d], i) => {
    const cands = [];   // [棚の高さ, rotation, w, d]
    if (w <= usableW + EPS && d <= usableD + EPS) cands.push([d, 0, w, d]);
    if (allowRotate && d <= usableW + EPS && w <= usableD + EPS) cands.push([w, 90, d, w]);
    if (!cands.length) {
      tooBig.push(`#${i} (${w.toFixed(1)}x${d.toFixed(1)}mm)`);
      return;
    }
    // Python の min(cands) (タプルの辞書順)
    let best = cands[0];
    for (const c of cands.slice(1)) {
      for (let k = 0; k < 4; k++) {
        if (c[k] < best[k]) { best = c; break; }
        if (c[k] > best[k]) break;
      }
    }
    oriented.push([i, best[2], best[3], best[1]]);
  });
  if (tooBig.length) {
    throw new PackingError(
      `造形エリアの使える範囲 ${usableW.toFixed(1)}x${usableD.toFixed(1)}mm (余白 ${pyFloat(margin)}mm を除く) に入らないキー: `
      + tooBig.join(', '));
  }

  // 高さの降順、幅の降順、番号の昇順
  oriented.sort((a, b) => (-a[2] - -b[2]) || (-a[1] - -b[1]) || (a[0] - b[0]));

  const plates = [];   // {shelves: [{y, h, x}], nextY, items: []}
  for (const [i, w, d, rot] of oriented) {
    let placed = false;
    for (const plate of plates) {
      if (place(plate, i, w, d, rot, usableW, usableD, gap)) { placed = true; break; }
    }
    if (!placed) {
      const plate = { shelves: [], nextY: 0.0, items: [] };
      plates.push(plate);
      place(plate, i, w, d, rot, usableW, usableD, gap);   // 空のプレートには必ず入る
    }
  }

  return plates.map(plate => {
    const items = plate.items.map(([i, x, y, rot, w, d]) => ({
      index: i, x: x + margin, y: y + margin, rotation: rot, width: w, depth: d,
    }));
    items.sort((a, b) => a.index - b.index);
    return items;
  });
}

function place(plate, i, w, d, rot, usableW, usableD, gap) {
  for (const shelf of plate.shelves) {
    if (d <= shelf.h + EPS && shelf.x + w <= usableW + EPS) {
      plate.items.push([i, shelf.x, shelf.y, rot, w, d]);
      shelf.x += w + gap;
      return true;
    }
  }
  const y = plate.nextY;
  if (y + d <= usableD + EPS) {
    plate.shelves.push({ y, h: d, x: w + gap });
    plate.items.push([i, 0.0, y, rot, w, d]);
    plate.nextY = y + d + gap;
    return true;
  }
  return false;
}
