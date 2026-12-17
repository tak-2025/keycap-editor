/** 全体で共有する定数。 */

// キー 1U のピッチ (mm) の既定値。実際の値は state.pitch_mm (設定可能) から読む。
export const KEY_UNIT_MM = 19.05;

export const PREVIEW_DEBOUNCE_MS = 400;

// キーごとの既定パラメータ
export const DEFAULT_PARAMS = {
  cap_height: 5.0,
  top_thickness: 1.5,
  wall_thickness: 1.2,
  bottom_w_mm: null,
  bottom_d_mm: null,
  bottom_clearance_mm: 1.55,
  top_w_mm: null,
  top_d_mm: null,
  top_width_u: null,
  top_depth_u: null,
  top_inset_mode: 'size',   // 上面の指定: size=幅・奥行き (中央) / sides=辺ごとにすぼめる量 (二段では使えない)
  top_inset_l: 0.0,         // sides: 左・右・奥・手前の辺を底面から内側へ寄せる量 mm
  top_inset_r: 0.0,
  top_inset_b: 0.0,
  top_inset_f: 0.0,
  top_inset_link: '',       // 画面だけの設定: そろえる辺 (''=なし / 'lr' 左右 / 'bf' 奥と手前 / 'lr,bf' 両方 / 'all' 4 辺)
  tilt_x: 0.0,
  tilt_y: 0.0,
  tilt_smooth: 0.0,
  side_smooth: 0.0,
  outline_shape: 'rect',    // 外形 (上から見た形): rect=四角 / round=丸 / polygon=多角形 / star=星 (二段のときは台座の形)
  round_style: 'stadium',   // 丸の形 (幅と奥行きが違うとき): stadium=長円 / ellipse=楕円
  outline_sides: 6,         // 外形が多角形のときの辺の数 / 星の頂点の数
  outline_star_ratio: 0.5,  // 外形が星のときの内側の半径 / 外側の半径
  cap_style: 'normal',      // 二段: normal=ふつう / stepped=二段 (低い台座の上に一回り小さい上段)
  step_height: 1.5,         // 二段の台座の高さ mm
  step_inset: 1.0,          // 二段の肩の幅 mm
  base_corner_r: 0,         // 二段の台座の縦の角の R mm
  base_edge_r: 0,           // 二段の台座の上の縁の R mm
  upper_shape: 'rect',      // 上段の形: rect=四角 / polygon=多角形 / round=丸 / star=星
  upper_sides: 6,           // 多角形の辺の数 / 星の頂点の数
  ring_fit: false,          // マルカン (金属の輪) をはめる (二段で上段が丸のときだけ)
  ring_id: 10,              // 輪の内径 mm
  ring_od: 14,              // 輪の外径 mm
  ring_t: 2,                // 輪の厚み mm
  ring_interference: 0.3,   // はめ合いのきつさ mm
  ring_clearance: 0.15,     // 輪が収まる首の隙間 mm
  ring_groove: 'arc',       // マルカンのはめ方: arc=円弧の溝 (上から押し込む) / straight=首と返し (古いプロジェクトは straight で読む)
  star_inner_ratio: 0.5,    // 星の内側の半径 / 外側の半径
  dish_type: 'none',
  dish_depth: 0.5,
  dish_radius_pct: 90.0,
  dish_shape: 'concave',   // 天面の形: concave=ディッシュ (凹) / convex=コンベックス (凸)。dish_type が none ならフラット
  dish_axis: 'y',          // 円柱の向き: y=前後に通す (従来) / x=左右に通す
  convex_height: 0.5,
  legend: '',
  legend_depth: 0.3,
  legend_inlay_full: false, // 埋め込み (inlay) のとき、埋め込みを天面の厚み (top_thickness) いっぱいまで入れる
  legend_raise_mm: 0.4,     // 浮き出し (raised) のときの盛り上がり mm
  legend_font: 'auto',
  legend_size_mm: null,     // 刻印の大きさ mm (null=自動。1U は 4.0)
  legend_align: 'center',   // 揃え: top-left / top / top-right / left / center / right / bottom-left / bottom / bottom-right
  legend_dx_mm: 0,          // 揃えた位置からのずれ mm (+ = 右)
  legend_dy_mm: 0,          // 同 (+ = 奥 = 画面の上)
  legend_svg: '',           // 刻印にする SVG の文字列 (空=使わない。あれば刻印文字より優先)
  legend_svg_name: '',      // 画面に出す SVG のファイル名 (エンジンには渡さない)
  legend_mode: 'engrave',   // 多色のときの刻印: engrave=彫り込み / inlay=埋め込み / raised=浮き出し
  body_color: null,         // #RRGGBB (null=指定なし)
  legend_color: null,
  homing_type: 'none',
  homing_height: 0.4,
  homing_length: 3.0,
  homing_width: 0.8,
  homing_offset: 0,         // ホーミングの中心からの距離 mm (手前が正。0=自動: 旧位置+1.5mm)
};

// キー単位ではなく全体共通の印刷設定 (スライダー)
export const GLOBAL_SLIDER_KEYS = new Set(['tolerance', 'stem_depth', 'fdm_stem_trim', 'mx_lead_in', 'mx_housing_d']);
