/**
 * Sub-block, mode-specific, and internal sub-clause option key allowlists centralized as SSoT
 * (mode-specific variants like `pattern linear` vs `pattern circular`, `sketch` sub-commands,
 * `render:`/`tour:`/`study:` directives, `param`/`datum`/`part`/`subassembly`/`cut` options).
 */
export const BAROCAD_SUBCOMMAND_KEYS: Readonly<Record<string, readonly string[]>> = {
  // Pattern modes
  'pattern:linear': ['count', 'step', 'separate', 'rot', 'at', 'color', 'material'],
  'pattern:circular': ['count', 'axis', 'angle', 'center', 'separate', 'rot', 'at', 'color', 'material'],

  // Sketch header & sub-commands
  'sketch:header': ['at', 'rot', 'tilt'],
  'sketch:circle': ['r', 'radius', 'd', 'cx', 'cy'],
  'sketch:circle_hole': ['r', 'radius', 'd', 'cx', 'cy'],
  'sketch:rect': ['w', 'width', 'h', 'height', 'cx', 'cy', 'r', 'rot'],
  'sketch:slot': ['w', 'width', 'h', 'height', 'cx', 'cy', 'rot'],
  'sketch:ellipse': ['rx', 'a', 'ry', 'b', 'cx', 'cy', 'rot'],
  'sketch:ngon': ['sides', 'r', 'radius', 'd', 'flat', 'corner_r', 'cx', 'cy', 'rot'],
  'sketch:polygon': ['corner_r'],
  'sketch:spline': ['closed'],
  'sketch:path': ['smooth', 'corner_r'],
  'sketch:move_line': ['to'],
  'sketch:arc': ['to', 'r', 'radius', 'cw', 'large', 'via', 'center'],
  'sketch:bezier': ['c1', 'c2', 'to'],
  'sketch:conic': ['to', 'via', 'rho'],
  'sketch:offset': ['d', 'distance', 'join'],
  'sketch:mirror': ['axis', 'at'],
  'sketch:circ_hole_pat': ['count', 'r', 'radius', 'd', 'start', 'span', 'cx', 'cy', 'align'],
  'sketch:lin_hole_pat': ['count', 'step', 'cx', 'cy'],
  'sketch:equation_curve': ['x', 'y', 't', 'unit', 'close', 'samples'],
  'sketch:pt': ['at', 'fixed'],
  'sketch:circ': ['r', 'radius', 'd', 'fixed'],
  'sketch:smooth_corners': ['r', 'radius', 'g2', 'continuity'],
  'sketch:fillet_corners': ['v', 'r', 'radius'],
  'sketch:chamfer_corners': ['v', 'd', 'd1', 'd2'],
  'sketch:text': ['size', 'cx', 'cy'],
  'sketch:svg_path': ['scale', 'cx', 'cy'],
  'sketch:project': ['face', 'edge', 'axis', 'offset', 'r', 'radius'],

  // Render / tour / study sub-directives
  'render:camera': ['pos', 'target'],
  'render:section': ['offset', 'flip', 'outline', 'outline_width'],
  'render:isolate': ['ghost_opacity'],
  'render:turntable': ['seconds'],
  'render:output': ['format'],
  'tour:view': ['zoom', 'fov'],
  'tour:camera': ['az', 'el', 'pos', 'target', 'fov', 'zoom'],
  'tour:section': ['offset', 'flip', 'outline', 'outline_width'],
  'tour:isolate': ['ghost_opacity'],
  'tour:callout': ['at', 'offset', 'side', 'color'],
  'study:load': ['dir'],

  // Structural / declaration options & inline clauses
  'template:subassembly': ['color', 'material', 'at', 'rot'],
  'template:part': ['color', 'material', 'at', 'rot', 'process', 'finish_spec', 'tol'],
  'param:options': ['type', 'unit', 'label'],
  'datum:axis': ['axis', 'at'],
  'boundary_fill:plane': ['normal', 'origin'],
  'cut:import': ['target', 'import', 'at', 'rot', 'params', 'as'],
};
