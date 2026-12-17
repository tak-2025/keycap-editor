/** キーの配置座標の計算 (archive/backend/layout/grid.py) */

/**
 * 各キーの [x_offset, y_offset]。sizes = [[幅, 奥行き], ...]。
 * keysPerRow が正なら N 個ごとに折り返す。なければ plateWidth 超過で折り返す。
 */
export function calcPositions(sizes, plateWidth, gap, keysPerRow = null) {
  const positions = [];
  let x = 0.0, y = 0.0, rowH = 0.0, countInRow = 0;
  for (const [keyW, keyD] of sizes) {
    const wrap = (keysPerRow !== null && keysPerRow !== undefined && keysPerRow > 0)
      ? countInRow >= keysPerRow
      : (x > 0 && x + keyW > plateWidth);
    if (wrap) {
      y += rowH + gap;
      x = 0.0; rowH = 0.0;
      countInRow = 0;
    }
    positions.push([x, y]);
    x += keyW + gap;
    rowH = Math.max(rowH, keyD);
    countInRow += 1;
  }
  return positions;
}
