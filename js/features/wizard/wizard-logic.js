/**
 * 対話モード (wizard) の純粋なロジック (DOM にも state にも触らない。node のテストから使う)。
 *   - ステップの進み方 (stepList / nextStep / prevStep)
 *   - 形の項目だけを全キーに当てる処理 (SHAPE_PARAM_KEYS / applyShapeToKeys)
 *   - 「完了」で state に書く内容の計算 (planApply)
 *   - 色の候補・要約
 * 画面は wizard-ui.js。
 */
import { SHARED_PARAM_KEYS, distributeParams } from '../params-panel/share-params.js';
import { fillEmptyLegends } from '../../core/legend-policy.js';
import { colorUsage, colorLimitMessage, KEYBOARD_COLOR_LIMIT } from '../../core/colors.js';
import { PITCH_MIN, PITCH_MAX } from './shape-file.js';

// ------------------------------------------------------------ 形の項目

/**
 * 「形」の項目。share-params.js の全キーに配る項目 (SHARED_PARAM_KEYS) のうち、刻印 (legend_*) と色 (body_color) を除いたもの。
 * 新しい形の項目を DEFAULT_PARAMS に足せば、自動でここに入る。
 */
export const SHAPE_PARAM_KEYS = SHARED_PARAM_KEYS.filter(k => !k.startsWith('legend_') && k !== 'body_color');

/** 設定から形の項目だけを取り出す */
export function pickShapeParams(params) {
  const out = {};
  for (const k of SHAPE_PARAM_KEYS) if (params[k] !== undefined) out[k] = params[k];
  return out;
}

/**
 * サンプルの形 (sample = {params, size}) を、全キーに当てる。形の項目だけを当て、刻印・色・ホーミング・mm 指定の寸法はキーのまま。
 * 上面の U 指定は、サンプルのキーとの差をそろえて各キーの大きさに換算する (distributeParams と同じ)。新しい設定の配列を返す。
 */
export function applyShapeToKeys(sample, keys, keyParams) {
  const shape = pickShapeParams(sample.params);
  return distributeParams(shape, sample.size, keys.map((k, i) => ({ existing: keyParams[i], size: { w: k?.w ?? 1, h: k?.h ?? 1 } })),
    { mm: false, shareImage: false });
}

// ------------------------------------------------------------ ステップ

export const LEGEND_CHOICES = ['none', 'engrave', 'raised', 'inlay'];
export const LEGEND_LABELS = { none: '無し', engrave: '彫り込み', raised: '浮き出し', inlay: '2 色（埋め込み）' };
export const LEGEND_TEXT_MAX = 12;

export const STEP_TITLES = {
  start: 'どうやって始めますか？',
  cap: 'どういうキーキャップを作りたいですか？',
  legend: '刻印はどうしますか？',
  'legend-text': '刻印の文字は？',
  font: '刻印のフォントはどうしますか？',
  summary: 'これで設定します',
};

/** 刻印を付けないか。draft.legend が未選択 (今のまま) のときは、今の刻印の付け方で見る */
export function legendOff(draft, ctx = {}) {
  return draft.legend === 'none' || (draft.legend == null && ctx.legendPolicy === 'none');
}

export function newDraft() {
  return {
    source: null,        // 'file' | 'zmk' | 'single' | 'existing' (読み込み済みのまま)
    pitch: null,         // 選んだピッチ (null = 今のまま)
    shape: null,         // 選んだサンプル {id, name, params, size, pitch_mm} (null = 変えない)
    legend: null,        // 'none' | 'engrave' | 'raised' | 'inlay' (null = 今のまま)
    bodyColor: null,     // 2 色のときの本体の色
    legendColor: null,   // 同、刻印の色
    legendText: '',      // 単キー作成のときの刻印の文字 (全キー共通)
    font: null,          // 選んだフォント (null = 今のまま)
  };
}

/** 今のステップの並び。刻印なしなら、文字とフォントは聞かない。文字は単キー作成のときだけ聞く */
export function stepList(draft, ctx = {}) {
  const list = ['start', 'cap', 'legend'];
  if (!legendOff(draft, ctx)) {
    if (draft.source === 'single') list.push('legend-text');
    list.push('font');
  }
  list.push('summary');
  return list;
}

export function nextStep(cur, draft, ctx) {
  const l = stepList(draft, ctx);
  const i = l.indexOf(cur);
  return i >= 0 && i < l.length - 1 ? l[i + 1] : null;
}

export function prevStep(cur, draft, ctx) {
  const l = stepList(draft, ctx);
  const i = l.indexOf(cur);
  return i > 0 ? l[i - 1] : null;
}

/** 「N / M」の表示 (ステップの並びは選び方で変わるので、今の並びでの番号) */
export function progressOf(cur, draft, ctx) {
  const l = stepList(draft, ctx);
  return { index: Math.max(0, l.indexOf(cur)) + 1, total: l.length };
}

// ------------------------------------------------------------ 入力の検査

/** ピッチの入力 (文字) の検査。{ok, value} か {ok: false, error} */
export function parsePitchInput(text) {
  const s = String(text ?? '').trim();
  if (s === '') return { ok: false, error: 'ピッチを入れてください' };
  const v = Number(s);
  if (!Number.isFinite(v) || v < PITCH_MIN || v > PITCH_MAX) return { ok: false, error: `ピッチは ${PITCH_MIN}〜${PITCH_MAX}mm の範囲で入力してください` };
  return { ok: true, value: v };
}

// ------------------------------------------------------------ 色

export const COLOR_PRESETS = ['#FFFFFF', '#222222', '#E53935', '#1E88E5', '#43A047', '#FDD835'];

/** 色の候補: すでに使っている色 (使っているキーの数つき) を先に、そのあとに定番の色 (重複なし) */
export function colorCandidates(keyParams) {
  const used = colorUsage(keyParams.map(p => p ?? {}));
  const usedSet = new Set(used.map(u => u.color));
  return {
    used,
    presets: COLOR_PRESETS.filter(c => !usedSet.has(c)),
  };
}

// ------------------------------------------------------------ 「完了」で当てる内容

/**
 * 選んだ内容を、今の状態に当てた結果を返す (state は書き換えない)。
 * 入力: { draft, keys, keyParams, legendPolicy, pitch_mm, style? }
 * 戻り値: { keyParams, legendPolicy, pitch_mm, colorsNeeded (色の数をこれ以上にする。0 = 触らない), filled (キーマップの文字を入れたキーの数) }
 */
export function planApply({ draft, keys, keyParams, legendPolicy, pitch_mm, style }) {
  let kp = keyParams.map(p => ({ ...p }));
  // ピッチ: 選んだ値が先。選んでいなければ、サンプルのピッチ (形を選んだとき)。どちらもなければ今のまま
  let pitch = pitch_mm;
  if (draft.pitch != null) pitch = draft.pitch;
  else if (draft.shape) pitch = draft.shape.pitch_mm;
  if (draft.shape) kp = applyShapeToKeys(draft.shape, keys, kp);

  let policy = legendPolicy;
  let colorsNeeded = 0;
  let filled = 0;
  if (draft.legend === 'none') {
    policy = 'none';
  } else if (draft.legend) {
    policy = 'single';
    kp = kp.map(p => {
      const q = { ...p, legend_mode: draft.legend };
      if (draft.legend === 'inlay') {
        if (draft.bodyColor) q.body_color = draft.bodyColor;
        if (draft.legendColor) q.legend_color = draft.legendColor;
      }
      return q;
    });
    if (draft.legend === 'inlay' || draft.legend === 'raised') colorsNeeded = 2;
  }
  if (policy !== 'none') {
    if (draft.source === 'single') {
      // 全キー共通の 1 つの文字 (空なら刻印なし)
      const text = [...(draft.legendText ?? '')].slice(0, LEGEND_TEXT_MAX).join('');
      kp = kp.map(p => ({ ...p, legend: text }));
    } else if (draft.legend && draft.legend !== 'none') {
      // 読み込んだキーボード: 刻印文字が空のキーに、キーマップの文字を入れる (手で入れた文字は残す)
      const r = fillEmptyLegends(keys, kp, style);
      kp = r.keyParams;
      filled = r.filled;
    }
    if (draft.font) kp = kp.map(p => ({ ...p, legend_font: draft.font }));
  }
  return { keyParams: kp, legendPolicy: policy, pitch_mm: pitch, colorsNeeded, filled };
}

/** 2 色にしたあとの、キーボード全体の色の数の知らせ (上限を超えるときだけ文。超えなければ null) */
export function colorNoticeFor(plannedKeyParams) {
  return colorLimitMessage(colorUsage(plannedKeyParams), KEYBOARD_COLOR_LIMIT);
}

// ------------------------------------------------------------ 要約

const SOURCE_NAMES = { file: 'ファイルを読み込み', zmk: 'キーボードから読み込み (ZMK)', single: '単キー作成', existing: '読み込み済みのキーボード' };

/** 完了の前の要約 [[項目, 値], ...] */
export function summaryLines(draft, ctx = {}) {
  const lines = [];
  lines.push(['始め方', `${SOURCE_NAMES[draft.source] ?? '—'}${ctx.keyCount ? `（${ctx.keyCount} キー）` : ''}`]);
  lines.push(['ピッチ', draft.pitch != null ? `${draft.pitch} mm`
    : draft.shape ? `${draft.shape.pitch_mm} mm（形のサンプルのピッチ）` : `今のまま（${ctx.pitch_mm} mm）`]);
  lines.push(['形状', draft.shape ? `${draft.shape.name}（全キーに当てる。刻印・色は当てません）` : '今のまま']);
  if (draft.legend == null) lines.push(['刻印', legendOff(draft, ctx) ? '今のまま（無刻印）' : '今のまま']);
  else lines.push(['刻印', LEGEND_LABELS[draft.legend]]);
  if (draft.legend === 'inlay') {
    lines.push(['本体の色', draft.bodyColor ?? '今のまま']);
    lines.push(['刻印の色', draft.legendColor ?? '今のまま']);
  }
  if (!legendOff(draft, ctx)) {
    if (draft.source === 'single') lines.push(['刻印の文字', draft.legendText ? `「${draft.legendText}」（全キー共通）` : '（空: 刻印なし）']);
    else if (draft.legend && draft.legend !== 'none') lines.push(['刻印の文字', 'キーマップの文字（空のキーだけ）']);
    lines.push(['フォント', draft.font ?? '今のまま']);
  }
  return lines;
}
