import { assertAllowedKvKeys } from './parseHelpers.js';

export type CommandSpecDomain =
  | 'core'
  | 'enclosure'
  | 'hardware'
  | 'sheet_frame'
  | 'surface_subd'
  | 'render_mate';

export interface CommandSpec {
  readonly name: string;
  readonly domain: CommandSpecDomain;
  readonly keys: readonly string[];
  readonly required?: readonly string[];
  readonly aliases?: Readonly<Record<string, string>>;
  readonly example?: string;
}

const HARDWARE_PLACE_KEYS = ['axis', 'at', 'rot', 'anchor', 'color', 'material'] as const;
const SOLID_COMMON_KEYS = ['at', 'rot', 'color', 'material'] as const;

export const BAROCAD_COMMAND_SPECS: Readonly<Record<string, CommandSpec>> = {
  box: {
    name: 'box',
    domain: 'core',
    keys: ['size', 'anchor', ...SOLID_COMMON_KEYS],
    required: ['size'],
    example: 'box b size=[40,30,20] anchor=base',
  },
  cylinder: {
    name: 'cylinder',
    domain: 'core',
    keys: ['r', 'd', 'h', 'axis', 'anchor', ...SOLID_COMMON_KEYS],
    required: ['h'],
    aliases: { radius: 'r', height: 'h', depth: 'h' },
    example: 'cylinder c r=12 h=30 axis=z anchor=base',
  },
  sphere: {
    name: 'sphere',
    domain: 'core',
    keys: ['r', ...SOLID_COMMON_KEYS],
    required: ['r'],
    aliases: { radius: 'r' },
    example: 'sphere s r=15',
  },
  cone: {
    name: 'cone',
    domain: 'core',
    keys: ['r1', 'r2', 'h', 'axis', 'anchor', ...SOLID_COMMON_KEYS],
    required: ['r1', 'h'],
    aliases: { r: 'r1', height: 'h' },
    example: 'cone c r1=15 r2=5 h=25 axis=z',
  },
  torus: {
    name: 'torus',
    domain: 'core',
    keys: ['R', 'r', 'axis', ...SOLID_COMMON_KEYS],
    required: ['R', 'r'],
    aliases: { major: 'R', minor: 'r' },
    example: 'torus t R=20 r=5 axis=z',
  },
  tube: {
    name: 'tube',
    domain: 'core',
    keys: ['od', 'r_out', 'id', 'r_in', 'h', 'chamfer', 'axis', 'anchor', ...SOLID_COMMON_KEYS],
    required: ['h'],
    aliases: { height: 'h', depth: 'h' },
    example: 'tube t od=30 id=20 h=40 axis=z',
  },
  dome: {
    name: 'dome',
    domain: 'core',
    keys: ['r', 'h', 'wall', 'angle', ...SOLID_COMMON_KEYS],
    required: ['r'],
    aliases: { radius: 'r', height: 'h', cap_height: 'h', rise: 'h', t: 'wall', thickness: 'wall' },
    example: 'dome d r=20 h=12 wall=2',
  },
  extrude: {
    name: 'extrude',
    domain: 'core',
    keys: ['depth', 'symmetric', 'draft', 'pivot', ...SOLID_COMMON_KEYS],
    required: ['depth'],
    aliases: { height: 'depth', h: 'depth' },
    example: 'sketch s on xy:\n  rect w=30 h=20\nextrude b from s depth=10',
  },
  revolve: {
    name: 'revolve',
    domain: 'core',
    keys: ['axis', 'angle', 'pivot', ...SOLID_COMMON_KEYS],
    example: 'sketch s on xz:\n  polygon [[10,0],[20,0],[20,15],[10,15]]\nrevolve r from s axis=z angle=360',
  },
  loft: {
    name: 'loft',
    domain: 'core',
    keys: ['smooth', 'closed', 'start_continuity', 'end_continuity', 'guide', 'guides', ...SOLID_COMMON_KEYS],
    example: 'sketch s1 on xy:\n  rect w=30 h=30\nsketch s2 on xy at=[0,0,25]:\n  circle r=10\nloft l from [s1,s2] smooth=true',
  },
  sweep: {
    name: 'sweep',
    domain: 'core',
    keys: ['profile', 'path', 'guide', 'smooth', 'twist', 'scale', ...SOLID_COMMON_KEYS],
    required: ['profile', 'path'],
    example: 'sketch p on xy:\n  circle r=4\nsketch r on xz:\n  move [0,0]\n  line [30,0]\n  line [30,20]\nsweep s profile=p path=r smooth=true',
  },
  fillet: {
    name: 'fillet',
    domain: 'core',
    keys: ['r', 'r1', 'r2', 'edges', 'continuity', 'corner', 'corner_solution', 'setback'],
    aliases: { radius: 'r' },
    example: 'box b size=[30,30,20]\nfillet b r=3 edges=top',
  },
  chamfer: {
    name: 'chamfer',
    domain: 'core',
    keys: ['d', 'd1', 'd2', 'angle', 'flip', 'along', 'edges'],
    aliases: { distance: 'd' },
    example: 'box b size=[30,30,20]\nchamfer b d=2 edges=top',
  },
  scale: {
    name: 'scale',
    domain: 'core',
    keys: ['factor', 'x', 'y', 'z', 'pivot', 'color', 'material'],
    example: 'box b size=[20,20,20]\nscale b factor=1.5',
  },
  defeature: {
    name: 'defeature',
    domain: 'core',
    keys: ['holes', 'fillets', 'chamfers', 'pockets', 'bosses', 'keep_faces'],
    example: 'box b size=[30,30,10]\nhole b d=4 through=true at=[0,0,0] axis=z\ndefeature b holes=6',
  },
  split_line: {
    name: 'split_line',
    domain: 'core',
    keys: ['face', 'faces', 'mode', 'axis', 'offset', 'pull', 'sketch'],
    example: 'box b size=[30,20,10]\nsplit_line b face=top mode=intersection axis=x offset=0',
  },
  split: {
    name: 'split',
    domain: 'core',
    keys: ['plane', 'axis', 'normal', 'at', 'tool', 'gap', 'keep', 'as'],
    example: 'box b size=[20,20,20]\nsplit b plane=xy keep=positive',
  },
  offset_face: {
    name: 'offset_face',
    domain: 'core',
    keys: ['face', 'd', 'as'],
    aliases: { distance: 'd' },
    example: 'box b size=[20,20,10]\noffset_face b face=top d=5',
  },
  delete_face: {
    name: 'delete_face',
    domain: 'core',
    keys: ['face', 'faces', 'generalized', 'expand_coaxial', 'as'],
    example: 'box b size=[30,30,10]\nhole b d=4 through=true at=[0,0,0] axis=z\ndelete_face b face=curved generalized=true',
  },
  split_face: {
    name: 'split_face',
    domain: 'core',
    keys: ['face', 'pull', 'curve', 'curves', 'dir', 'names', 'as'],
    example: 'cylinder c r=10 h=20 axis=z\nsplit_face c face=curved pull=[1,0,0]',
  },
  paint_face: {
    name: 'paint_face',
    domain: 'core',
    keys: ['face', 'faces', 'side', 'color', 'material'],
    example: 'box b size=[20,20,10]\npaint_face b face=top color="#ff5500"',
  },
  clone: {
    name: 'clone',
    domain: 'core',
    keys: ['at', 'rot', 'color', 'material'],
    example: 'box b size=[10,10,10]\nclone c from b at=[25,0,0]',
  },
  transform: {
    name: 'transform',
    domain: 'core',
    keys: ['at', 'rot', 'pivot', 'color', 'material'],
    example: 'box b size=[20,20,20]\ntransform b at=[10,0,0] rot=[0,0,45]',
  },
  draft: {
    name: 'draft',
    domain: 'core',
    keys: ['angle', 'axis'],
    required: ['angle'],
    example: 'box b size=[30,30,20]\ndraft b angle=3 axis=z',
  },
  material: {
    name: 'material',
    domain: 'core',
    keys: [
      'preset', 'base', 'metalness', 'roughness', 'opacity',
      'clearcoat', 'clearcoat_roughness', 'emissive', 'emissive_strength',
      'finish', 'finish_scale', 'finish_strength', 'finish_axis',
      'brush_dir', 'mapping', 'transmission', 'ior', 'film', 'alpha_cutout', 'open_area',
    ],
    aliases: { color: 'base', metallic: 'metalness' },
    example: 'material steel preset=stainless_brushed\nbox b size=[20,20,20] material=steel',
  },
  gear: {
    name: 'gear',
    domain: 'hardware',
    keys: ['teeth', 'module', 'h', 'bore', 'internal', 'rim', 'pressure_angle', 'phase', ...HARDWARE_PLACE_KEYS],
    required: ['teeth', 'module', 'h'],
    aliases: { height: 'h' },
    example: 'gear g teeth=20 module=2 h=10 bore=8',
  },
  rack: {
    name: 'rack',
    domain: 'hardware',
    keys: ['teeth', 'module', 'h', 'base_h', 'pressure_angle', 'phase', ...HARDWARE_PLACE_KEYS],
    required: ['teeth', 'module', 'h'],
    aliases: { height: 'h' },
    example: 'rack rk teeth=12 module=2 h=10',
  },
  shaft: {
    name: 'shaft',
    domain: 'hardware',
    keys: ['steps', 'grooves', 'holes', 'chamfer', ...HARDWARE_PLACE_KEYS],
    required: ['steps'],
    example: 'shaft s steps=[[12,8],[8,24]] axis=z',
  },
  bearing: {
    name: 'bearing',
    domain: 'hardware',
    keys: ['code', 'od', 'id', 'w', 'chamfer', 'type', 'shaft', 'step', 'against', ...HARDWARE_PLACE_KEYS],
    example: 'bearing b code="608"',
  },
  bolt: {
    name: 'bolt',
    domain: 'hardware',
    keys: ['size', 'length', 'head', 'modelled', ...HARDWARE_PLACE_KEYS],
    required: ['size', 'length'],
    aliases: { len: 'length' },
    example: 'bolt b size="M6" length=20 head=socket',
  },
  nut: {
    name: 'nut',
    domain: 'hardware',
    keys: ['size', 'modelled', ...HARDWARE_PLACE_KEYS],
    required: ['size'],
    example: 'nut n size="M6"',
  },
  hole: {
    name: 'hole',
    domain: 'enclosure',
    keys: ['d', 'thread', 'axis', 'at', 'through', 'depth', 'cb_d', 'cb_depth', 'cs_d', 'cs_angle', 'side'],
    aliases: {
      diameter: 'd',
      r: 'd',
      radius: 'd',
      countersink_d: 'cs_d',
      countersink_angle: 'cs_angle',
    },
    example: 'box b size=[40,40,10]\nhole b d=6 through=true at=[0,0,0] axis=z',
  },
  shell: {
    name: 'shell',
    domain: 'enclosure',
    keys: ['t', 'open', 'floor_t', 'ceiling_t', 'face_thickness'],
    required: ['t'],
    aliases: { thickness: 't' },
    example: 'box b size=[40,30,20]\nshell b t=2 open=top',
  },
  boss: {
    name: 'boss',
    domain: 'enclosure',
    keys: ['od', 'id', 'h', 'at', 'face', 'style', 'draft', 'ribs', 'hole_depth', 'rib_t', 'rib_h', 'rib_len', 'as'],
    required: ['od', 'h'],
    aliases: { height: 'h' },
    example: 'box b size=[60,40,20]\nshell b t=2 open=top\nboss b od=8 id=3.2 h=10 at=[0,0] face=floor',
  },
  rib: {
    name: 'rib',
    domain: 'enclosure',
    keys: ['from', 'to', 't', 'h', 'draft', 'at_z', 'face', 'dir', 'as'],
    required: ['from', 'to', 't'],
    aliases: { thickness: 't', height: 'h' },
    example: 'box b size=[60,40,20]\nshell b t=2 open=top\nrib b from=[-20,0] to=[20,0] t=1.5 h=8 face=floor',
  },
  snap_fit: {
    name: 'snap_fit',
    domain: 'enclosure',
    keys: ['at', 'len', 'w', 't', 'tip_t', 'hook', 'dir', 'entry', 'retention', 'face', 'as'],
    required: ['at'],
    aliases: { length: 'len', width: 'w' },
    example: 'box b size=[60,40,20]\nshell b t=2 open=top\nsnap_fit b at=[0,16] len=10 w=6 t=1.5 hook=1.2 face=floor',
  },
  lip_groove: {
    name: 'lip_groove',
    domain: 'enclosure',
    keys: ['kind', 'h', 't', 'clearance', 'side', 'face', 'as'],
    required: ['h', 't'],
    aliases: { mode: 'kind', height: 'h', thickness: 't' },
    example: 'box b size=[60,40,20]\nshell b t=3 open=top\nlip_groove b kind=lip h=2 t=1.2 side=inner face=top',
  },
  thin_extrude: {
    name: 'thin_extrude',
    domain: 'surface_subd',
    keys: [
      'from', 't', 'depth', 'wall_side', 'end_cap', 'extent', 'depth2',
      'offset', 'draft', 'draft2', 'at', 'rot', 'color', 'material',
    ],
    required: ['from', 't', 'depth'],
    aliases: { wall: 't', height: 'depth' },
    example: 'sketch s on xy:\n  rect w=30 h=20\nthin_extrude w from s t=2 depth=15',
  },
  control_knob: {
    name: 'control_knob',
    domain: 'hardware',
    keys: ['od', 'h', 'style', 'skirt_d', 'skirt_h', 'bore', 'pointer', ...HARDWARE_PLACE_KEYS],
    required: ['od', 'h'],
    aliases: { height: 'h' },
    example: 'control_knob k od=24 h=16 style=knurled',
  },
  toggle_switch: {
    name: 'toggle_switch',
    domain: 'hardware',
    keys: ['bushing_d', 'bushing_h', 'lever_len', 'lever_angle', 'nut', ...HARDWARE_PLACE_KEYS],
    example: 'toggle_switch sw lever_len=14 lever_angle=25',
  },
  rubber_foot: {
    name: 'rubber_foot',
    domain: 'hardware',
    keys: ['od', 'h', 'taper_deg', 'recess_d', 'bolt_d', ...HARDWARE_PLACE_KEYS],
    required: ['od', 'h'],
    aliases: { height: 'h' },
    example: 'rubber_foot ft od=18 h=8',
  },
  panel_socket: {
    name: 'panel_socket',
    domain: 'hardware',
    keys: ['od', 'body_d', 'bore_d', 'flange_h', 'body_h', 'pin_count', 'pin_ring_d', 'pin_d', ...HARDWARE_PLACE_KEYS],
    required: ['od'],
    example: 'panel_socket sk od=22 pin_count=4',
  },
  mate: {
    name: 'mate',
    domain: 'render_mate',
    keys: ['axis', 'at', 'limits', 'ratio', 'effort', 'velocity', 'damping'],
    example: 'part a:\n  box b1 size=[10,10,10]\npart b:\n  box b2 size=[10,10,10]\nplace a as pa at=[0,0,0]\nplace b as pb at=[10,0,0]\nmate m1 fastened pa pb',
  },
  cutaway: {
    name: 'cutaway',
    domain: 'render_mate',
    keys: ['plane', 'offset', 'keep', 'quadrant', 'exclude'],
    example: 'box b size=[20,20,20]\ncutaway plane=x offset=0 keep=positive',
  },
  explode: {
    name: 'explode',
    domain: 'render_mate',
    keys: ['grid', 'radial', 'z_ground', 'gap', 'axis', 'factor', 'from'],
    example: 'part a:\n  box b1 size=[10,10,10]\npart b:\n  box b2 size=[10,10,10]\nplace a as pa\nplace b as pb at=[10,0,0]\nexplode grid=true gap=15',
  },
  frame: {
    name: 'frame',
    domain: 'sheet_frame',
    keys: ['path', 'segments', 'profile', 'size', 'od', 'wall', 'flange', 'web', 'r', 'corner', 'tee', 'gap', 'closed', 'at', 'rot', 'color', 'material'],
    aliases: { d: 'od', t: 'wall' },
    example: 'frame f path=[[0,0,0],[100,0,0],[100,60,0]] profile=rect size=[20,20] wall=2',
  },
  sheet_dimple: {
    name: 'sheet_dimple',
    domain: 'sheet_frame',
    keys: ['shape', 'size', 'len', 'depth', 'draft', 'hole_d', 'angle', 'dir', 'at', 'face', 'as'],
    required: ['size', 'depth'],
    example: 'sketch s on xy:\n  rect w=80 h=60\nsheet p from s t=1.5 r=2\nsheet_dimple p shape=round size=12 depth=3 face=top',
  },
  sheet_bead: {
    name: 'sheet_bead',
    domain: 'sheet_frame',
    keys: ['from', 'path', 'closed', 'w', 'depth', 'draft', 'fillet_r', 'end', 'dir', 'face', 'as'],
    required: ['w', 'depth'],
    example: 'sketch s on xy:\n  rect w=80 h=60\nsheet p from s t=1.5 r=2\nsheet_bead p path=[[20,30],[60,30]] w=6 depth=2 face=top',
  },
  sheet_knockout: {
    name: 'sheet_knockout',
    domain: 'sheet_frame',
    keys: ['d', 'od', 'kerf', 'tabs', 'tab_w', 'angle', 'depth', 'at', 'face', 'as'],
    required: ['d'],
    example: 'sketch s on xy:\n  rect w=80 h=60\nsheet p from s t=1.5 r=2\nsheet_knockout p d=20 tabs=2 face=top',
  },
  sheet_perforate: {
    name: 'sheet_perforate',
    domain: 'sheet_frame',
    keys: ['pattern', 'hole', 'slot_len', 'pitch', 'pitch_y', 'margin', 'bend_margin', 'angle', 'boundary', 'face', 'as'],
    required: ['hole', 'pitch'],
    example: 'sketch s on xy:\n  rect w=80 h=60\nsheet p from s t=1.5 r=2\nsheet_perforate p hole=4 pitch=10 pattern=hex face=top',
  },
  sheet_lofted_flange: {
    name: 'sheet_lofted_flange',
    domain: 'sheet_frame',
    keys: ['t', 'r', 'k', 'forming', 'facets', 'side', 'seam_gap', 'at', 'rot', 'color', 'material'],
    aliases: { thickness: 't', bend_r: 'r' },
    required: ['t', 'r'],
    example: 'sketch s1 on xy:\n  rect w=40 h=40\nsketch s2 on xy at=[0,0,30]:\n  circle r=16\nsheet_lofted_flange lf from [s1,s2] t=1.5 r=2',
  },
  linear_feature_pattern: {
    name: 'linear_feature_pattern',
    domain: 'surface_subd',
    keys: ['axis', 'spacing', 'count', 'source', 'as'],
    required: ['axis', 'spacing', 'count'],
    example: 'box b size=[60,20,10]\nhole b d=4 through=true at=[-15,0,0] axis=z\nlinear_feature_pattern b axis=x spacing=15 count=3',
  },
  rectangular_feature_pattern: {
    name: 'rectangular_feature_pattern',
    domain: 'surface_subd',
    keys: ['axis', 'spacing', 'count', 'axis2', 'spacing2', 'count2', 'source', 'as'],
    required: ['axis', 'spacing', 'count', 'axis2', 'spacing2', 'count2'],
    example: 'box b size=[60,40,10]\nhole b d=4 through=true at=[-15,-10,0] axis=z\nrectangular_feature_pattern b axis=x spacing=15 count=3 axis2=y spacing2=20 count2=2',
  },
  circular_feature_pattern: {
    name: 'circular_feature_pattern',
    domain: 'surface_subd',
    keys: ['axis', 'axis_vec', 'pivot', 'count', 'span', 'full', 'source', 'as'],
    required: ['count'],
    example: 'cylinder b r=30 h=10\nhole b d=4 through=true at=[20,0,0] axis=z\ncircular_feature_pattern b axis=z count=6',
  },
  curve_feature_pattern: {
    name: 'curve_feature_pattern',
    domain: 'surface_subd',
    keys: ['path', 'spacing', 'count', 'source', 'as'],
    required: ['path', 'spacing', 'count'],
    example: 'box b size=[60,30,10]\nsketch p on xy:\n  move [-15,0]\n  line [15,0]\nhole b d=4 through=true at=[-15,0,0] axis=z\ncurve_feature_pattern b path=p spacing=15 count=3',
  },
  cable_grommet: {
    name: 'cable_grommet',
    domain: 'enclosure',
    keys: ['style', 'bore', 'span', 'flange_d', 'flange_depth', 'collar_h', 'collar_wall', 'depth', 'angle', 'at', 'face', 'as'],
    required: ['bore'],
    example: 'box b size=[60,40,4]\ncable_grommet b bore=8 at=[0,0] face=top',
  },
  finger_joint: {
    name: 'finger_joint',
    domain: 'enclosure',
    keys: ['count', 'w', 'clearance', 'start_tab', 'as'],
    example: 'box a size=[40,20,4]\nbox b size=[40,20,4] at=[0,10,10] rot=[90,0,0]\nfinger_joint a b count=5 clearance=0.1',
  },
  living_hinge: {
    name: 'living_hinge',
    domain: 'enclosure',
    keys: ['pattern', 'len', 'w', 'slit_w', 'pitch', 'bridge', 'depth', 'angle', 'at', 'face', 'as'],
    required: ['len', 'w', 'slit_w', 'pitch', 'bridge'],
    example: 'box b size=[60,30,3]\nliving_hinge b len=20 w=24 slit_w=1 pitch=3 bridge=2 face=top',
  },
  pipe: {
    name: 'pipe',
    domain: 'hardware',
    keys: ['path', 'r', 'wall', 'corner_r', 'bend_r', 'smooth', 'at', 'rot', 'color', 'material'],
    required: ['path', 'r'],
    aliases: { radius: 'r', t: 'wall', thickness: 'wall' },
    example: 'pipe p path=[[0,0,0],[40,0,0],[40,40,0]] r=5 wall=1 bend_r=12',
  },
  helix: {
    name: 'helix',
    domain: 'hardware',
    keys: ['r', 'pitch', 'turns', 'wire', 'left', 'at', 'rot', 'color', 'material'],
    required: ['r', 'pitch', 'turns', 'wire'],
    aliases: { R: 'r', radius: 'r', p: 'pitch', n: 'turns', wire_r: 'wire' },
    example: 'helix h r=10 pitch=4 turns=3 wire=1',
  },
  place: {
    name: 'place',
    domain: 'render_mate',
    keys: ['at', 'rot', 'color', 'material', 'mirror', 'mirror_keep', 'pattern', 'gap', 'flush', 'coaxial', 'align', 'align_offset', 'offset', 'tangent'],
    example: 'part a:\n  box b size=[10,10,10]\nplace a as a1 at=[20,0,0]',
  },
  sheet: {
    name: 'sheet',
    domain: 'sheet_frame',
    keys: ['t', 'r', 'k', 'reverse', 'at', 'rot', 'color', 'material'],
    required: ['t'],
    aliases: { thickness: 't', bend_r: 'r' },
    example: 'sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2 r=2 k=0.5',
  },
  sheet_convert: {
    name: 'sheet_convert',
    domain: 'sheet_frame',
    keys: ['t', 'r', 'k', 'face', 'as'],
    aliases: { thickness: 't', bend_r: 'r' },
    example: 'box b size=[60,40,2]\nsheet_convert b r=2 face=top',
  },
  flange: {
    name: 'flange',
    domain: 'sheet_frame',
    keys: ['edge', 'len', 'angle', 'r', 'dir', 'position', 'measure', 'corner', 'gap', 'as'],
    required: ['edge', 'len'],
    aliases: { length: 'len', bend_r: 'r' },
    example: 'sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2 r=2\nflange sh edge=front len=20 angle=90 dir=up',
  },
  hem: {
    name: 'hem',
    domain: 'sheet_frame',
    keys: ['edge', 'len', 'type', 'gap', 'r', 'angle', 'dir', 'as'],
    required: ['edge'],
    aliases: { length: 'len', radius: 'r' },
    example: 'sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=1.5 r=2\nhem sh edge=front type=closed len=10 dir=up',
  },
  louver: {
    name: 'louver',
    domain: 'sheet_frame',
    keys: ['w', 'h', 'depth', 'count', 'spacing', 'at', 'face', 'dir', 'angle', 'as'],
    required: ['w', 'h'],
    aliases: { width: 'w', height: 'h' },
    example: 'sketch s on xy:\n  rect w=80 h=60\nsheet sh from s t=1.5 r=2\nlouver sh w=30 h=8 depth=4 count=3 face=top',
  },
  corner_relief: {
    name: 'corner_relief',
    domain: 'sheet_frame',
    keys: ['type', 'r', 'w', 'h', 'size', 'edge', 'as'],
    aliases: { shape: 'type' },
    example: 'sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2 r=2\ncorner_relief sh type=circular r=3',
  },
  thicken: {
    name: 'thicken',
    domain: 'surface_subd',
    keys: ['t', 'dir', 'as', 'color', 'material'],
    required: ['t'],
    aliases: { thickness: 't', side: 'dir' },
    example: 'sketch s on xy:\n  rect w=40 h=30\nsurface_patch p from s\nthicken p t=2 dir=both',
  },
  cap: {
    name: 'cap',
    domain: 'surface_subd',
    keys: ['mode', 'as', 'color', 'material'],
    example: 'sketch s on xy:\n  circle r=15\nsurface_extrude cy from s depth=20\ncap cy mode=solid',
  },
  surface_patch: {
    name: 'surface_patch',
    domain: 'surface_subd',
    keys: ['continuity', 'bulge', 'at', 'rot', 'color', 'material'],
    example: 'sketch s on xy:\n  circle r=15\nsurface_patch p from s continuity=C0',
  },
};

export function buildCommandKeySet(spec: CommandSpec): Set<string> {
  const keys = new Set<string>(spec.keys);
  if (spec.aliases) {
    for (const alias of Object.keys(spec.aliases)) {
      keys.add(alias);
    }
  }
  return keys;
}

const COMMAND_SPEC_KEY_SETS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(BAROCAD_COMMAND_SPECS).map(([name, spec]) => [name, buildCommandKeySet(spec)]),
);

export function getCommandSpec(name: string): CommandSpec | undefined {
  return Object.prototype.hasOwnProperty.call(BAROCAD_COMMAND_SPECS, name)
    ? BAROCAD_COMMAND_SPECS[name]
    : undefined;
}

export function assertCommandSpecKeys(
  kv: Readonly<Record<string, string>>,
  specName: string,
): void {
  const allowed = COMMAND_SPEC_KEY_SETS.get(specName);
  if (!allowed) {
    throw new Error(`Unknown CommandSpec "${specName}"`);
  }
  assertAllowedKvKeys(kv, allowed, specName);
}
