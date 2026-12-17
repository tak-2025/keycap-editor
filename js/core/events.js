/**
 * 部品間の通知。部品どうしは直接呼ばず、ここと state を通す。
 *
 * 主なイベント:
 *   layout:loaded {info, params?, globalSettings?}  レイアウトを読み込み、state を差し替えた
 *   redraw                                           キー配列・パラメータが変わった (Canvas と四隅の高さを更新)
 *   groups:changed                                   グループ (state.groups) が変わった
   selection:changed                                選択が変わった (選んだ・変えた・空白クリックで全部外した、のどれも)
 *   export:done                                      STL / ZIP / プリント出力 / プロジェクト保存のどれかが済んだ
 *   preview:schedule                                 3D プレビューの更新を予約
 *   colors:changed                                   色の数 (state.colors) が変わった (選べる刻印の方式を更新)
 *   params:load {params, globalSettings?}            設定パネルに値を流し込む
 * request (値を返す問い合わせ):
 *   params:read          現在の設定パネルのキー用パラメータ
 *   printSettings:read   全体共通の印刷設定
 */
const handlers = new Map();

export function on(name, fn) {
  if (!handlers.has(name)) handlers.set(name, []);
  handlers.get(name).push(fn);
}

export function emit(name, payload) {
  for (const fn of handlers.get(name) ?? []) fn(payload);
}

/** 最初に登録されたハンドラの戻り値を返す。 */
export function request(name, payload) {
  const fn = handlers.get(name)?.[0];
  if (!fn) throw new Error(`request handler not found: ${name}`);
  return fn(payload);
}
