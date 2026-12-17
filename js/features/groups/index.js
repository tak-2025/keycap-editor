/** キーのグループの欄 (右のパネルの上): 作る・外す・左右で分ける・一覧 (名前、色、選ぶ、追加、削除、基準の形にそろえる)・グループごとのキーの一覧 (基準・左右反転・上下反転)。 */
import { state } from '../../core/state.js';
import { on, emit } from '../../core/events.js';
import { setStatus } from '../../ui/status.js';
import { cssColor } from '../../ui/css-colors.js';
import {
  groupIndexOf, removeKeys, createGroup, addKeys, updateGroup, deleteGroup, setFlip, setBase, groupsFromSplit, linkFor,
} from '../../core/groups.js';
import { resyncKey, alignToBase } from '../../core/group-sync.js';
import { selectionText } from '../params-panel/selection-text.js';

const byId = (id) => document.getElementById(id);
const hex2 = (n) => n.toString(16).padStart(2, '0');

/** グループの色を <input type=color> 用の #rrggbb にする (CSS 変数名ならテーマの値) */
function colorToHex(color) {
  if (!color.startsWith('--')) return color.toLowerCase();
  const c = cssColor(color);
  return `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;
}

/** グループを変えたあとの共通の後始末 */
function commit() {
  emit('groups:changed');
  emit('redraw');
}

const selected = () => [...state.selectedIndices];

function render() {
  const sel = selected();
  const link = linkFor(state.groups, sel);
  const first = sel.length ? sel[sel.length - 1] : -1;
  const gi = first >= 0 ? groupIndexOf(state.groups, first) : -1;
  const g = gi >= 0 ? state.groups[gi] : null;

  byId('group-current').textContent = sel.length === 0 ? 'キーを選ぶと、そのキーのグループが出ます'
    : link.kind === 'multi' ? '複数のグループにまたがって選んでいます'
      : g ? `グループ: ${g.name}` : 'グループ: なし';

  const note = byId('group-link-note');
  if (link.kind === 'single') note.textContent = `この変更はグループ ${link.group.name} の ${link.group.keys.length} キーに反映されます`;
  else if (link.kind === 'multi') note.textContent = '複数のグループにまたがって選んでいるので、グループには連動せず、選んだキーにだけ反映します';
  else note.textContent = '';

  const inAny = sel.some(i => groupIndexOf(state.groups, i) >= 0);
  byId('group-make-btn').disabled = sel.length === 0;
  byId('group-remove-btn').disabled = !inAny;
  byId('group-split-btn').disabled = state.keys.length < 2;

  byId('group-list-summary').textContent = `グループの一覧 (${state.groups.length})`;
  renderList();
}

const closedGroups = new Set();   // 折りたたんだグループの id (描き直しても保つ)

/** グループの変更 (反転・基準) のあとの後始末: 右のパネルの値と図と 3D を更新する */
function afterChange() {
  emit('selection:changed');   // 右のパネルの値も更新する
  commit();
  emit('preview:schedule');
}

/** グループ g のキーの一覧 (行 = キー名・基準のラジオ・左右反転・上下反転) と、選んだキーへのまとめ操作 */
function renderKeyTable(g) {
  const box = document.createElement('details');
  box.className = 'group-keys';
  box.open = !closedGroups.has(g.id);
  box.addEventListener('toggle', () => { if (box.open) closedGroups.delete(g.id); else closedGroups.add(g.id); });
  const sum = document.createElement('summary');
  sum.textContent = `キーの一覧 (${g.keys.length})`;
  box.append(sum);

  // 選んでいるキーのうち、このグループにある基準以外のキーを、まとめて変える
  const targets = () => selected().filter(i => g.keys.includes(i) && i !== g.base);
  const bulk = document.createElement('div');
  bulk.className = 'group-bulk';
  const bulkBtn = (label, which, value) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn btn-secondary group-btn';
    b.textContent = label;
    b.disabled = targets().length === 0;
    b.title = '一覧で選んでいる行 (Shift+クリックで複数) をまとめて変える。基準のキーは変わらない';
    b.addEventListener('click', () => {
      for (const i of targets()) { state.groups = setFlip(state.groups, i, which, value); resyncKey(i); }
      afterChange();
    });
    return b;
  };
  const bulkLabel = document.createElement('span');
  bulkLabel.className = 'group-count';
  bulkLabel.textContent = '選んだキーを';
  bulk.append(bulkLabel, bulkBtn('左右反転', 'lr', true), bulkBtn('左右を戻す', 'lr', false), bulkBtn('上下反転', 'tb', true), bulkBtn('上下を戻す', 'tb', false));
  box.append(bulk);

  const head = document.createElement('div');
  head.className = 'group-key-row group-key-head';
  for (const t of ['キー', '基準', '左右反転', '上下反転']) {
    const sp = document.createElement('span');
    sp.textContent = t;
    head.append(sp);
  }
  box.append(head);

  const sel = new Set(state.selectedIndices);
  for (const k of g.keys) {
    const row = document.createElement('div');
    row.className = 'group-key-row' + (sel.has(k) ? ' selected' : '');
    row.dataset.key = String(k);
    row.addEventListener('click', (e) => {
      if (e.target.closest('input')) return;
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        if (state.selectedIndices.has(k)) state.selectedIndices.delete(k); else state.selectedIndices.add(k);
      } else {
        state.selectedIndices = new Set([k]);
      }
      emit('selection:changed');
      emit('redraw');
    });

    const name = document.createElement('span');
    name.className = 'group-key-name';
    name.textContent = selectionText(state.keys[k] ?? { w: 1, label: '' }, k);

    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = `group-base-${g.id}`;
    radio.className = 'group-base';
    radio.checked = g.base === k;
    radio.title = 'このキーを基準にする (反転は基準に対する向き。各キーの形は変わらない)';
    radio.addEventListener('change', () => {
      state.groups = setBase(state.groups, g.id, k);
      afterChange();
    });

    row.append(name, radio);
    for (const which of ['lr', 'tb']) {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = `group-flip-${which}`;
      cb.checked = !!g.flips[k]?.[which];
      cb.disabled = g.base === k;   // 基準のキーは反転なし
      cb.title = g.base === k ? '基準のキーは反転しない' : which === 'lr' ? '基準に対して左右反転 (左右チルトの符号が逆)' : '基準に対して上下反転 (前後チルトの符号が逆)';
      cb.addEventListener('change', () => {
        state.groups = setFlip(state.groups, k, which, cb.checked);
        resyncKey(k);   // 基準のキーの値から、このキーのチルトを入れ直す
        afterChange();
      });
      row.append(cb);
    }
    box.append(row);
  }
  return box;
}

function renderList() {
  const ul = byId('group-list');
  ul.replaceChildren();
  if (!state.groups.length) {
    const li = document.createElement('li');
    li.className = 'hint-text';
    li.textContent = 'グループはまだありません';
    ul.append(li);
    return;
  }
  for (const g of state.groups) {
    const li = document.createElement('li');
    li.className = 'group-row';
    li.dataset.groupId = String(g.id);

    const color = document.createElement('input');
    color.type = 'color';
    color.className = 'group-color';
    color.value = colorToHex(g.color);
    color.title = '色';
    color.addEventListener('change', () => {
      state.groups = updateGroup(state.groups, g.id, { color: color.value });
      commit();
    });

    const name = document.createElement('input');
    name.type = 'text';
    name.className = 'group-name';
    name.value = g.name;
    name.maxLength = 40;
    name.title = '名前';
    name.addEventListener('change', () => {
      state.groups = updateGroup(state.groups, g.id, { name: name.value.trim() || g.name });
      commit();
    });

    const count = document.createElement('span');
    count.className = 'group-count';
    count.textContent = `${g.keys.length} キー`;

    const mk = (label, title, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-secondary group-btn';
      b.textContent = label;
      b.title = title;
      b.addEventListener('click', fn);
      return b;
    };
    const pick = mk('選ぶ', 'このグループのキーを全部選ぶ', () => {
      state.selectedIndices = new Set(g.keys);
      emit('selection:changed');
      emit('redraw');
    });
    const add = mk('追加', '選んでいるキーをこのグループに入れる (元のグループからは外れる)', () => {
      if (!state.selectedIndices.size) { setStatus('キーを選択してください', 'error'); return; }
      state.groups = addKeys(state.groups, g.id, selected());
      setStatus(`選んだキーをグループ ${g.name} に入れました。形はそろえていません (「基準の形にそろえる」で、基準のキーの形を入れます)`, 'ok');
      commit();
    });
    const del = mk('削除', 'グループを消す (キーの値はそのまま)', () => {
      state.groups = deleteGroup(state.groups, g.id);
      setStatus(`グループ ${g.name} を削除しました (キーの値はそのまま)`, 'ok');
      commit();
    });
    const align = mk('基準の形にそろえる', '基準のキーの形 (チルトなど、キーごとに違う項目を除く) を、このグループの全キーに入れる (反転のキーは符号を逆にして)', () => {
      const n = alignToBase(g);
      setStatus(`${n} キーを基準のキーの形にそろえました`, 'ok');
      afterChange();
    });
    const head = document.createElement('div');
    head.className = 'group-head';
    const top = document.createElement('div');
    top.className = 'group-head-top';
    top.append(color, name, count);
    const actions = document.createElement('div');
    actions.className = 'group-head-actions';
    actions.append(pick, add, align, del);
    head.append(top, actions);
    li.append(head, renderKeyTable(g));
    ul.append(li);
  }
}

export function initGroups() {
  byId('group-make-btn').addEventListener('click', () => {
    const sel = selected();
    if (!sel.length) { setStatus('キーを選択してください (Shift を押しながらクリックで複数選べます)', 'error'); return; }
    state.groups = createGroup(state.groups, sel);
    const g = state.groups[state.groups.length - 1];
    setStatus(`グループ ${g.name} を作りました (${g.keys.length} キー、基準は ${selectionText(state.keys[g.base], g.base)})。形はそろえていません。そろえるときは「基準の形にそろえる」を押してください`, 'ok');
    commit();
  });

  byId('group-remove-btn').addEventListener('click', () => {
    state.groups = removeKeys(state.groups, selected());
    setStatus('選んだキーをグループから外しました', 'ok');
    commit();
  });

  byId('group-split-btn').addEventListener('click', () => {
    const res = groupsFromSplit(state.keys);
    if (!res) { setStatus('左右に分けられません (キーが片側にしかありません)', 'error'); return; }
    state.groups = res.groups;
    const g = res.groups[0];
    const right = Object.keys(g.flips).length;
    setStatus(`左右の半分で分けました (グループ ${g.name}: 左手 ${g.keys.length - right} キー / 右手 ${right} キー。基準は左手の最初のキー、右手には左右反転を付けました)`, 'ok');
    commit();
  });

  on('selection:changed', render);
  on('groups:changed', render);
  on('layout:loaded', render);
  render();
}
