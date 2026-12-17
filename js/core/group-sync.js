/**
 * グループの連動 (state を書き換える。DOM には触らない)。
 * 配る規則は「全キーに適用」と同じ (share-params.js の distributeParams)。違いは反転だけ。
 * 反転のフラグは「グループの基準のキーに対して」。どのキーを変えても:
 *   1. 変えたキーの値を、自分の反転で符号を戻して「基準の向き」にする
 *   2. 各キーの反転に合わせて符号を付ける
 *   = 変えたキーと相手の反転が違うときだけ、チルトの符号が逆になる (基準のキーは反転なし)。
 *   (元が左右反転で +3 → 基準 (反転なし) には -3、左右反転には +3)
 */
import { state } from './state.js';
import { distributeParams } from '../features/params-panel/share-params.js';
import { linkFor, flipOf } from './groups.js';

const sizeOf = (key) => ({ w: key?.w ?? 1, h: key?.h ?? 1 });

/** 元のキー src のパラメータを、targets (添字の配列。src は除く) に配る。state.keyParams を書き換える。配ったキーの数を返す */
export function shareFromKey(src, targets) {
  const fs = flipOf(state.groups, src);
  const list = targets.filter(i => i !== src);
  if (!list.length) return 0;
  const out = distributeParams(state.keyParams[src], sizeOf(state.keys[src]), list.map(i => {
    const ft = flipOf(state.groups, i);
    return { existing: state.keyParams[i], size: sizeOf(state.keys[i]), flip: { lr: fs.lr !== ft.lr, tb: fs.tb !== ft.tb } };
  }));
  list.forEach((i, n) => { state.keyParams[i] = out[n]; });
  return list.length;
}

/** 選択中のキーの変更を、同じグループのキーに反映する。反映したキーの数 (複数グループにまたがる・グループなしは 0) */
export function syncGroupsFromSelection() {
  const link = linkFor(state.groups, [...state.selectedIndices]);
  if (link.kind !== 'single') return 0;
  return shareFromKey(link.src, link.group.keys);
}

/** グループ g の全キーを、基準のキーの形にそろえる (反転のキーはチルトの符号を付けて)。そろえたキーの数を返す */
export function alignToBase(g) {
  return shareFromKey(g.base, g.keys);
}

/** 全キーに適用のあと: 各グループを基準のキーの値でそろえ直す (反転を反映する) */
export function resyncAllGroups() {
  for (const g of state.groups) alignToBase(g);
}

/** キー idx の反転を変えたあと: 基準のキーの値から、idx の値を入れ直す (idx が基準なら何もしない) */
export function resyncKey(idx) {
  const g = state.groups.find(x => x.keys.includes(idx));
  if (!g || g.base === idx) return 0;
  return shareFromKey(g.base, [idx]);
}
