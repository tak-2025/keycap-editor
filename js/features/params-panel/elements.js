/** 右の設定パネルの DOM 参照。 */
const $ = (id) => document.getElementById(id);

export const selectedLabel = $('selected-key-label');
export const legendTextInput = $('legend-text');
export const stemDimsEl = $('stem-dimensions');
export const stemAlignEl = $('stem-align-wall');
export const stemAlignInfoEl = $('stem-align-info');

export const sliders = {
  cap_height:      $('cap-height'),
  top_thickness:   $('top-thickness'),
  wall_thickness:  $('wall-thickness'),
  tilt_x:          $('tilt-x'),
  tilt_y:          $('tilt-y'),
  tilt_smooth:     $('tilt-smooth'),
  side_smooth:     $('side-smooth'),
  step_height:     $('step-height'),
  step_inset:      $('step-inset'),
  base_corner_r:   $('base-corner-r'),
  base_edge_r:     $('base-edge-r'),
  outline_sides:   $('outline-sides'),
  outline_star_ratio: $('outline-star-ratio'),
  upper_sides:     $('upper-sides'),
  star_inner_ratio: $('star-inner-ratio'),
  dish_depth:      $('dish-depth'),
  convex_height:   $('convex-height'),
  dish_radius_pct: $('dish-radius-pct'),
  legend_depth:    $('legend-depth'),
  legend_raise_mm: $('legend-raise-mm'),
  homing_height:   $('homing-height'),
  homing_length:   $('homing-length'),
  homing_width:    $('homing-width'),
  homing_offset:   $('homing-offset'),
  tolerance:       $('tolerance'),
  stem_depth:      $('stem-depth'),
  fdm_stem_trim:   $('fdm-stem-trim'),
  mx_lead_in:      $('mx-lead-in'),
  mx_housing_d:    $('mx-housing-d'),
};

export const outputs = {
  cap_height:      $('cap-height-val'),
  top_thickness:   $('top-thickness-val'),
  wall_thickness:  $('wall-thickness-val'),
  tilt_x:          $('tilt-x-val'),
  tilt_y:          $('tilt-y-val'),
  tilt_smooth:     $('tilt-smooth-val'),
  side_smooth:     $('side-smooth-val'),
  step_height:     $('step-height-val'),
  step_inset:      $('step-inset-val'),
  base_corner_r:   $('base-corner-r-val'),
  base_edge_r:     $('base-edge-r-val'),
  outline_sides:   $('outline-sides-val'),
  outline_star_ratio: $('outline-star-ratio-val'),
  upper_sides:     $('upper-sides-val'),
  star_inner_ratio: $('star-inner-ratio-val'),
  dish_depth:      $('dish-depth-val'),
  convex_height:   $('convex-height-val'),
  dish_radius_pct: $('dish-radius-pct-val'),
  legend_depth:    $('legend-depth-val'),
  legend_raise_mm: $('legend-raise-mm-val'),
  homing_height:   $('homing-height-val'),
  homing_length:   $('homing-length-val'),
  homing_width:    $('homing-width-val'),
  homing_offset:   $('homing-offset-val'),
  tolerance:       $('tolerance-val'),
  stem_depth:      $('stem-depth-val'),
  fdm_stem_trim:   $('fdm-stem-trim-val'),
  mx_lead_in:      $('mx-lead-in-val'),
  mx_housing_d:    $('mx-housing-d-val'),
};
