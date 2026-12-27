// Choice option catalogs for mechanical, sheet-metal, and structural-frame edit fields.
export const SHEET_GUSSET_PROFILE_CHOICE_OPTIONS = [
  { value: 'triangular', label: 'Triangular' },
  { value: 'flat', label: 'Flat back' },
] as const;
export const T_SLOT_NUT_STYLE_CHOICE_OPTIONS = [
  { value: 'din-508', label: 'DIN 508 (machined)' },
  { value: 'extrusion', label: 'Extrusion (2020/4040)' },
] as const;
export const SHEET_GUSSET_STYLE_CHOICE_OPTIONS = [
  { value: 'stamped', label: 'Stamped (hollow back)' },
  { value: 'solid', label: 'Solid rib' },
] as const;
export const SHEET_LOFTED_FORMING_CHOICE_OPTIONS = [
  { value: 'bent', label: 'Bent (press-brake)' },
  { value: 'formed', label: 'Formed (smooth roll)' },
] as const;
export const SHEET_LOFTED_SIDE_CHOICE_OPTIONS = [
  { value: 'outside', label: 'Outside' },
  { value: 'inside', label: 'Inside' },
  { value: 'midplane', label: 'Midplane' },
] as const;
export const DIMPLE_SHAPE_CHOICE_OPTIONS = [
  { value: 'round', label: 'Round' },
  { value: 'rectangle', label: 'Rectangle' },
  { value: 'hex', label: 'Hexagon' },
] as const;
export const RACK_ROOT_OPTIONS = [
  { value: 'spur-rack@1', label: 'Filleted' },
  { value: 'spur-rack@0', label: 'Schematic' },
] as const;
export const INTERNAL_GEAR_ROOT_OPTIONS = [
  { value: 'internal-gear@1', label: 'Cut by a pinion-type cutter' },
  { value: 'internal-gear@0', label: 'Schematic' },
] as const;
export const TURNBUCKLE_STYLE_OPTIONS = [
  { value: 'open-body', label: 'Open-body frame' },
  { value: 'hex-body', label: 'Hex-body sleeve' },
] as const;
export const CORNER_BRACKET_GUSSET_OPTIONS = [
  { value: 'twin-side', label: 'Twin side ribs' },
  { value: 'center', label: 'Center rib' },
  { value: 'none', label: 'No gusset (L-plate)' },
] as const;
export const CORNER_BRACKET_HOLES_OPTIONS = [
  { value: '1', label: '1 per leg' },
  { value: '2', label: '2 per leg' },
] as const;
export const ROD_END_STYLE_OPTIONS = [
  { value: 'male', label: 'Male threaded stud' },
  { value: 'female', label: 'Female tapped barrel' },
] as const;
export const SPUR_GEAR_ROOT_OPTIONS = [
  { value: 'spur-gear@1', label: 'Cut by the rack' },
  { value: 'spur-gear@0', label: 'Schematic' },
] as const;
export const HAND_RIGHT_LEFT_OPTIONS = [
  { value: 'right', label: 'Right' },
  { value: 'left', label: 'Left' },
] as const;
export const HAND_LEFT_RIGHT_OPTIONS = [
  { value: 'left', label: 'Left' },
  { value: 'right', label: 'Right' },
] as const;
export const CHAIN_LINKS_OPTIONS = [
  { value: 'whole', label: 'Whole' },
  { value: 'even', label: 'Even' },
] as const;
export const SPRING_HOOKS_OPTIONS = [
  { value: 'machine-loop', label: 'Machine loops' },
  { value: 'crossover', label: 'Crossover' },
] as const;
export const SPRING_ENDS_OPTIONS = [
  { value: 'closed-ground', label: 'Closed and ground' },
  { value: 'closed', label: 'Closed' },
  { value: 'open', label: 'Open' },
] as const;
export const RATCHET_HAND_CHOICE_OPTIONS = [
  { value: 'ccw', label: 'CCW (standard)' },
  { value: 'cw', label: 'CW (reversed)' },
] as const;
export const SHAFT_COLLAR_STYLE_OPTIONS = [
  { value: 'split-clamp', label: 'Split clamping collar' },
  { value: 'set-screw', label: 'DIN 705 set-screw collar' },
] as const;
export const EYE_BOLT_STYLE_OPTIONS = [
  { value: 'bolt', label: 'DIN 580 Eye Bolt (stud)' },
  { value: 'nut', label: 'DIN 582 Eye Nut (bored)' },
] as const;
export const FRAME_CORNERS_OPTIONS = [
  { value: 'mitre', label: 'Mitre' },
  { value: 'butt', label: 'Butt' },
  { value: 'cope', label: 'Cope' },
  { value: 'none', label: 'None' },
] as const;
export const FRAME_BASE_PLATE_BOLT_OPTIONS = [
  { value: '4-bolt', label: '4-bolt corner' },
  { value: '2-bolt', label: '2-bolt flange' },
  { value: 'none', label: 'Blank (no holes)' },
] as const;
export const FRAME_LUG_STYLE_OPTIONS = [
  { value: 'single', label: 'Single lifting lug' },
  { value: 'clevis', label: 'Twin clevis bracket' },
] as const;
export const FRAME_CLAMP_STYLE_OPTIONS = [
  { value: 'u-strap', label: 'Two-bolt U-strap' },
  { value: 'p-clip', label: 'Single-ear P-clip' },
] as const;
export const FRAME_SPLICE_ROWS_OPTIONS = [
  { value: '2', label: '2 rows (double)' },
  { value: '1', label: '1 row (single)' },
] as const;

export const PIPE_FLANGE_STYLE_OPTIONS = [
  { value: 'slip-on', label: 'Slip-on collar' },
  { value: 'weld-neck', label: 'Weld-neck tapered' },
  { value: 'blind', label: 'Blind cover' },
] as const;
export const LOBED_KNOB_POCKET_OPTIONS = [
  { value: 'top', label: 'Top hex-nut pocket' },
  { value: 'bottom', label: 'Bottom hex-nut pocket' },
  { value: 'none', label: 'None (plain bore)' },
] as const;
export const SHEET_CARD_GUIDE_STYLE_OPTIONS = [
  { value: 'lanced', label: 'Lanced bridge rails' },
  { value: 'embossed', label: 'Embossed sealed rails' },
] as const;
export const SHEET_HALF_SHEAR_SHAPE_OPTIONS = [
  { value: 'round', label: 'Round dowel' },
  { value: 'obround', label: 'Obround locator' },
] as const;
export const SHEET_HALF_SHEAR_RECESS_OPTIONS = [
  { value: 'yes', label: 'Stamped half-shear (with opposite recess)' },
  { value: 'no', label: 'Solid projection boss (no recess)' },
] as const;
export const SHEET_HALF_SHEAR_DIRECTION_OPTIONS = [
  { value: 'up', label: 'Outward (+face normal)' },
  { value: 'down', label: 'Opposite side (−face normal)' },
] as const;
export const SHEET_LANCE_TAB_DIRECTION_OPTIONS = SHEET_HALF_SHEAR_DIRECTION_OPTIONS;
export const SHEET_FLAT_CUT_SHAPE_CHOICE_OPTIONS = [
  { value: 'circle', label: 'Round hole' },
  { value: 'rectangle', label: 'Rectangle cutout' },
  { value: 'slot', label: 'Stadium slot' },
] as const;
export const SPLIT_LINE_MODE_CHOICE_OPTIONS = [
  { value: 'intersection', label: 'Plane intersection' },
  { value: 'silhouette', label: 'Silhouette parting line' },
  { value: 'projection', label: 'Sketch projection' },
] as const;
export const SPLIT_LINE_AXIS_CHOICE_OPTIONS = [
  { value: 'x', label: 'X axis' },
  { value: 'y', label: 'Y axis' },
  { value: 'z', label: 'Z axis' },
] as const;
export const FRAME_MULTI_OPTIONS = [
  { value: 'order', label: 'Ordered trim' },
  { value: 'none', label: 'None' },
] as const;
export const FRAME_TEE_OPTIONS = [
  { value: 'butt', label: 'Butt' },
  { value: 'cope', label: 'Cope' },
  { value: 'none', label: 'None' },
] as const;
export const FRAME_NOTCH_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'holesaw', label: 'Hole saw' },
  { value: 'v', label: 'V notch' },
] as const;
export const MEMBER_DIRECTION_OPTIONS = [
  { value: '1', label: 'Its own direction' },
  { value: '-1', label: 'The other way' },
] as const;
export const MEMBER_END_OPTIONS = [
  { value: 'end', label: 'Its end' },
  { value: 'start', label: 'Its start' },
] as const;
export const END_CAP_FIT_OPTIONS = [
  { value: 'over', label: 'Over the end' },
  { value: 'inset', label: 'In the bore (a plug)' },
] as const;
export const END_START_OPTIONS = [
  { value: 'end', label: 'End' },
  { value: 'start', label: 'Start' },
] as const;
export const SHEET_DIRECTION_NORMAL_OPTIONS = [
  { value: 'up', label: 'Up (normal)' },
  { value: 'down', label: 'Down (reverse)' },
] as const;
export const SHEET_DIRECTION_UP_DOWN_OPTIONS = [
  { value: 'up', label: 'Up' },
  { value: 'down', label: 'Down' },
] as const;
export const CORNER_OVERLAP_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'butt', label: 'Butt' },
  { value: 'partial', label: 'Partial overlap' },
  { value: 'full', label: 'Full overlap' },
  { value: 'miter', label: 'Miter' },
] as const;
export const SHEET_HEM_TYPE_OPTIONS = [
  { value: 'open', label: 'Open (180° + gap)' },
  { value: 'closed', label: 'Closed (flat 180°)' },
  { value: 'teardrop', label: 'Teardrop' },
  { value: 'rolled', label: 'Rolled' },
] as const;
export const SHEET_BEAD_END_OPTIONS = [
  { value: 'rounded', label: 'Rounded' },
  { value: 'lance', label: 'Lance' },
  { value: 'flat', label: 'Flat' },
] as const;
export const SHEET_PERFORATE_PATTERN_OPTIONS = [
  { value: 'hex', label: 'Hexagonal' },
  { value: 'round', label: 'Round' },
  { value: 'square', label: 'Square' },
  { value: 'slotted', label: 'Slotted' },
] as const;
export const FINGER_JOINT_START_OPTIONS = [
  { value: 'tab', label: 'Tab' },
  { value: 'slot', label: 'Slot' },
] as const;
export const DOGBONE_STYLE_OPTIONS = [
  { value: 'classic-dogbone', label: 'Classic dogbone' },
  { value: 't-bone', label: 'T-bone' },
  { value: 'minimal', label: 'Minimal' },
] as const;
export const DOGBONE_FLUSH_WALL_OPTIONS = [
  { value: 'auto', label: 'Longer wall' },
  { value: 'flip', label: 'Adjacent wall' },
] as const;

