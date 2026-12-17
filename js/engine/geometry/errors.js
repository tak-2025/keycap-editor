/**
 * 形を作れないときのエラー (archive/backend/geometry/legend.py の例外の階層と同じ)。
 * どれも LegendDepthError の仲間 (旧 API はすべて 422 にしていた)。画面は message をそのまま見せる。
 * 刻印の SVG / フォントのエラーは font.js / legend-layout.js (Phase 3) が持つ。
 */

/** 刻印の溝を、天面の厚みの中に収められない (以下のエラーの親) */
export class LegendDepthError extends Error {
  constructor(message) { super(message); this.name = 'LegendDepthError'; }
}
/** ディッシュを、チルト後の天面の厚みの中に収められない */
export class DishDepthError extends LegendDepthError {
  constructor(message) { super(message); this.name = 'DishDepthError'; }
}
/** チルトで天面が空洞の天井に近づき、残りの天面が薄すぎる (または本体が割れる) */
export class TiltThicknessError extends LegendDepthError {
  constructor(message) { super(message); this.name = 'TiltThicknessError'; }
}
/** 二段・外形・マルカンなど、形にできない値の組み合わせ */
export class StepError extends LegendDepthError {
  constructor(message) { super(message); this.name = 'StepError'; }
}
/**
 * 設計どおりの空洞を作れない (天面・壁が厚すぎる、キャップが低すぎるなど)。
 * 旧版は中を埋めた形 (空洞なし、または二段の台座の中だけの空洞) を作っていたが、ver2 では作らずにこのエラーにする
 * (geometry/body.js の cavityError)。
 */
export class CavityError extends LegendDepthError {
  constructor(message) { super(message); this.name = 'CavityError'; }
}
