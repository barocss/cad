import { commands, type Command } from '@barocss/cad-model/app';
import { PROJECT_TO_SKETCH } from './materialFootprint';
import { SKETCH_AT_MIDPOINT } from './midpointSketch';
import { SKETCH3D_COMMAND } from '../skeleton/useSkeletonEditor';
import type { DomainPackId } from './workspaceIa';

export type DesignRibbonDomainId =
  | 'solid'
  | 'surface'
  | 'sheet'
  | 'plastic'
  | 'parts'
  | 'mesh'
  | 'frames'
  | 'subd';

export interface DesignRibbonDomainMeta {
  readonly id: DesignRibbonDomainId;
  readonly label: string;
  readonly hint: string;
  readonly pack?: DomainPackId;
}

export const DESIGN_RIBBON_DOMAINS: readonly DesignRibbonDomainMeta[] = [
  { id: 'solid', label: 'Solid', hint: 'Core solid creation, modification, transform, pattern, and boolean tools' },
  { id: 'surface', label: 'Surface', hint: 'Surface patch, ruled, trim, extend, sew, thicken, and emboss tools' },
  { id: 'sheet', label: 'Sheet', hint: 'Sheet metal plates, flanges, reliefs, beads, perforations, and joinery' },
  { id: 'plastic', label: 'Plastic', hint: 'Enclosure ribs, lip & groove, snap-fit, bosses, vents, and connectors' },
  { id: 'parts', label: 'Parts', hint: 'Gears, belt drives, shafts, bearings, fasteners, and mounts' },
  { id: 'mesh', label: 'Mesh', hint: 'Mesh-to-B-Rep conversion, simplification, hollowing, and lattice infill' },
  { id: 'frames', label: 'Frames', hint: 'Structural frames, members, gussets, end caps, and weld beads', pack: 'frames' },
  { id: 'subd', label: 'SubD', hint: 'Subdivision primitives and cage editing', pack: 'subd' },
];

export interface RibbonSplitSpec {
  readonly id: string;
  readonly primaryId: string;
  readonly label: string;
  readonly sectionTitle: string;
  readonly menuIds: readonly string[];
}

export const SOLID_SKETCH_SPLIT: RibbonSplitSpec = {
  id: 'sketch',
  primaryId: 'sketch',
  label: 'Sketch',
  sectionTitle: 'Sketch & Curves',
  menuIds: ['sketch', 'sketch3d', 'project-to-sketch', 'sketch-at-midpoint'],
};

export const SOLID_CREATE_DIRECT_IDS = ['revolve', 'sweep-curve', 'hole', 'pipe'] as const;

export const SOLID_EXTRUDE_SPLIT: RibbonSplitSpec = {
  id: 'extrude',
  primaryId: 'extrude',
  label: 'Extrude',
  sectionTitle: 'Extrude',
  menuIds: ['extrude', 'thin-extrude'],
};

export const SOLID_LOFT_SPLIT: RibbonSplitSpec = {
  id: 'loft',
  primaryId: 'loft',
  label: 'Loft',
  sectionTitle: 'Loft & Turn',
  menuIds: ['loft', 'smooth-turn', 'ruled-turn'],
};

export const SOLID_PRIMITIVE_IDS = [
  'box',
  'cylinder',
  'sphere',
  'cone',
  'torus',
  'tube',
  'wedge',
  'prism',
  'coil',
  'capsule',
  'ellipsoid',
  'text',
  'smooth-screw',
] as const;

export const SOLID_FILLET_SPLIT: RibbonSplitSpec = {
  id: 'fillet',
  primaryId: 'fillet',
  label: 'Fillet',
  sectionTitle: 'Fillet & Round',
  menuIds: ['fillet', 'face-fillet', 'full-round'],
};

export const SOLID_MODIFY_DIRECT_IDS = ['chamfer', 'shell', 'draft', 'split'] as const;

export const SOLID_FACE_SPLIT: RibbonSplitSpec = {
  id: 'face-edit',
  primaryId: 'offset-face',
  label: 'Face tools',
  sectionTitle: 'Direct Face Edit',
  menuIds: ['offset-face', 'replace-face', 'transform-face', 'delete-face', 'pivot-face', 'split-face', 'remove-history'],
};

export const SOLID_THREAD_ID = 'face-thread';
export const SOLID_DOME_ID = 'face-dome';
export const SOLID_KNURL_ID = 'face-knurl';

export const SOLID_TRANSFORM_SPLIT: RibbonSplitSpec = {
  id: 'transform',
  primaryId: 'move',
  label: 'Transform',
  sectionTitle: 'Move & Align',
  menuIds: [
    'move',
    'rotate',
    'scale',
    'align',
    'distribute',
    'snap-move',
    'center-between-faces',
    'place-on-face',
  ],
};

export interface DomainRibbonGroup {
  readonly label: string;
  readonly ids: readonly string[];
}

export const DOMAIN_RIBBON_GROUPS: Record<Exclude<DesignRibbonDomainId, 'solid' | 'parts'>, readonly DomainRibbonGroup[]> = {
  surface: [
    { label: 'Create', ids: ['surface-extrude', 'surface-revolve', 'surface-sweep', 'surface-loft', 'surface-patch', 'offset-surface', 'ruled-surface', 'band-surface', 'blend-surface', 'network-surface'] },
    { label: 'Edit', ids: ['trim-surface', 'untrim-surface', 'extend-surface', 'split-face', 'reverse-surface', 'sew', 'unstitch-surface', 'cap-surface', 'thicken', 'boundary-fill'] },
    { label: 'Detail', ids: ['surface-emboss', 'project-curve'] },
  ],
  sheet: [
    { label: 'Base', ids: ['sheet-plate', 'sheet-profile', 'sheet-convert'] },
    { label: 'Bend', ids: ['sheet-flange', 'sheet-bend', 'sheet-hem', 'sheet-jog', 'sheet-path-flange', 'sheet-lofted-flange', 'sheet-gusset', 'sheet-corner-relief'] },
    { label: 'Form', ids: ['sheet-bead', 'sheet-louver', 'sheet-bridge-lance', 'sheet-extruded-hole', 'sheet-knockout', 'sheet-card-guide', 'sheet-half-shear', 'sheet-dimple', 'sheet-perforate'] },
    { label: 'Joinery', ids: ['tab-and-slot', 'finger-joint', 'dogbone'] },
  ],
  plastic: [
    { label: 'Enclosure', ids: ['rib', 'web', 'lip-groove', 'snap-fit', 'snap-groove', 'mounting-boss', 'crush-rib', 'plastic-rest'] },
    { label: 'Openings', ids: ['vent', 'living-hinge', 'keyhole-slot', 'captive-nut-slot', 'panel-cutout', 'connector', 'oring-gland'] },
    { label: 'Detail', ids: ['text-relief', 'cylindrical-wrap', 'profile-relief', 'explode-text'] },
  ],
  mesh: [
    { label: 'Reverse', ids: ['convert-mesh-to-cad', 'fit-mesh-section', 'decimate'] },
    { label: 'Print Prep', ids: ['hollow', 'lattice', 'split-bed', 'cell-grid'] },
  ],
  frames: [
    { label: 'Sketch', ids: ['sketch3d'] },
    { label: 'Members', ids: ['frame', 'frame-member'] },
    { label: 'Connections', ids: ['gusset', 'end-cap', 'frame-base-plate', 'frame-lug', 'frame-clamp', 'frame-splice', 'frame-corner-bracket', 'weld-bead'] },
  ],
  subd: [
    { label: 'Primitives', ids: ['subd-box', 'subd-sphere', 'subd-cylinder', 'subd-cone', 'subd-torus', 'subd-tube', 'subd-plane', 'subd-from-body'] },
    { label: 'Edit', ids: ['subd-edit'] },
  ],
};

export const DOMAIN_INLINE_COMMAND_IDS: Record<Exclude<DesignRibbonDomainId, 'solid' | 'parts'>, readonly string[]> = {
  surface: DOMAIN_RIBBON_GROUPS.surface.flatMap(g => g.ids),
  sheet: DOMAIN_RIBBON_GROUPS.sheet.flatMap(g => g.ids),
  plastic: DOMAIN_RIBBON_GROUPS.plastic.flatMap(g => g.ids),
  mesh: DOMAIN_RIBBON_GROUPS.mesh.flatMap(g => g.ids),
  frames: DOMAIN_RIBBON_GROUPS.frames.flatMap(g => g.ids),
  subd: DOMAIN_RIBBON_GROUPS.subd.flatMap(g => g.ids),
};

export const PARTS_SPLITS: readonly RibbonSplitSpec[] = [
  {
    id: 'parts-gear',
    primaryId: 'gear',
    label: 'Gears',
    sectionTitle: 'Gears',
    menuIds: ['gear', 'gear-mesh', 'gear-rack', 'internal-gear', 'bevel-gear', 'worm-pair'],
  },
  {
    id: 'parts-drive',
    primaryId: 'pulley',
    label: 'Belt & Chain',
    sectionTitle: 'Drives',
    menuIds: ['sprocket', 'pulley', 'belt-drive'],
  },
  {
    id: 'parts-shaft',
    primaryId: 'shaft',
    label: 'Shafts & Keys',
    sectionTitle: 'Shaft & Hub',
    menuIds: ['shaft', 'key', 'keyway', 'coupling', 'retaining-ring'],
  },
];

export const PARTS_HARDWARE_IDS = ['bearing', 'fastener', 'pin', 'mount', 'pipe-flange', 'lobed-knob', 'handwheel', 'eye-bolt', 'shaft-collar', 't-slot-nut', 'clevis-fork', 'pillow-block'] as const;
export const PARTS_MECHANISM_IDS = ['spring', 'cam', 'ratchet-wheel', 'geneva-wheel', 'bellcrank', 'turnbuckle', 'jaw-coupling'] as const;
export const PARTS_DIRECT_IDS = [...PARTS_HARDWARE_IDS, ...PARTS_MECHANISM_IDS] as const;

/** Concise display labels for stacked 2-tier ribbon tiles (accessible aria-label keeps full command.label). */
export const RIBBON_SHORT_LABELS: Readonly<Record<string, string>> = {
  'sweep-curve': 'Sweep',
  'offset-face': 'Face',
  'face-thread': 'Thread',
  'face-dome': 'Dome',
  'face-knurl': 'Knurl',
  'surface-extrude': 'Extrude',
  'surface-revolve': 'Revolve',
  'surface-sweep': 'Sweep',
  'surface-loft': 'Loft',
  'surface-patch': 'Patch',
  'offset-surface': 'Offset',
  'ruled-surface': 'Ruled',
  'band-surface': 'Band',
  'blend-surface': 'Blend',
  'network-surface': 'Network',
  'trim-surface': 'Trim',
  'untrim-surface': 'Untrim',
  'extend-surface': 'Extend',
  'cap-surface': 'Cap',
  'reverse-surface': 'Flip',
  'unstitch-surface': 'Unstitch',
  'surface-emboss': 'Emboss',
  'project-curve': 'Project',
  'boundary-fill': 'Boundary Fill',
  sketch: 'Sketch',
  sketch3d: '3D Sketch',
  'project-to-sketch': 'Project',
  'sketch-at-midpoint': 'Midpoint',
  'split-face': 'Split Face',
  'sheet-plate': 'Plate',
  'sheet-profile': 'Profile',
  'sheet-convert': 'Convert',
  'sheet-flange': 'Flange',
  'sheet-bend': 'Bend',
  'sheet-hem': 'Hem',
  'sheet-jog': 'Jog',
  'sheet-path-flange': 'Path Flange',
  'sheet-lofted-flange': 'Lofted Flange',
  'sheet-gusset': 'Gusset',
  'sheet-corner-relief': 'Relief',
  'sheet-bead': 'Bead',
  'sheet-louver': 'Louver',
  'sheet-bridge-lance': 'Bridge',
  'sheet-extruded-hole': 'Burring',
  'sheet-knockout': 'Knock-out',
  'sheet-card-guide': 'Card Guide',
  'sheet-half-shear': 'Half-Shear',
  'sheet-dimple': 'Dimple',
  'sheet-perforate': 'Perforate',
  'tab-and-slot': 'Tab & Slot',
  'finger-joint': 'Finger Joint',
  'lip-groove': 'Lip & Groove',
  'snap-fit': 'Snap-fit',
  'snap-groove': 'Snap Groove',
  'keyhole-slot': 'Keyhole',
  'captive-nut-slot': 'Nut Trap',
  'panel-cutout': 'Panel Cutout',
  'mounting-boss': 'Boss',
  'crush-rib': 'Crush Rib',
  'plastic-rest': 'Rest',
  'living-hinge': 'Living Hinge',
  'frame-base-plate': 'Base Plate',
  'frame-lug': 'Lug',
  'frame-clamp': 'Clamp',
  'frame-splice': 'Splice',
  'frame-corner-bracket': 'Corner Bracket',
  web: 'Web',
  connector: 'Connector',
  'oring-gland': 'O-Ring',
  'text-relief': 'Text Relief',
  'cylindrical-wrap': 'Wrap',
  'profile-relief': 'Profile',
  'explode-text': 'Explode',
  gear: 'Gears',
  pulley: 'Drives',
  shaft: 'Shafts',
  pin: 'Pin',
  'pipe-flange': 'Flange',
  'lobed-knob': 'Star Knob',
  'eye-bolt': 'Eye Bolt',
  'shaft-collar': 'Shaft Collar',
  'clevis-fork': 'Clevis Fork',
  'pillow-block': 'Pillow Block',
  'ratchet-wheel': 'Ratchet',
  'geneva-wheel': 'Geneva',
  handwheel: 'Handwheel',
  bellcrank: 'Bellcrank',
  turnbuckle: 'Turnbuckle',
  'jaw-coupling': 'Jaw Coupling',
  'convert-mesh-to-cad': 'To B-Rep',
  'fit-mesh-section': 'Fit Section',
  decimate: 'Simplify',
  hollow: 'Hollow',
  lattice: 'Lattice',
  'split-bed': 'Split Bed',
  'cell-grid': 'Cell Grid',
  'frame-member': 'Member',
  'end-cap': 'End Cap',
  'weld-bead': 'Weld Bead',
  'subd-box': 'Box',
  'subd-sphere': 'Sphere',
  'subd-cylinder': 'Cylinder',
  'subd-cone': 'Cone',
  'subd-torus': 'Torus',
  'subd-tube': 'Tube',
  'subd-plane': 'Plane',
  'subd-from-body': 'To SubD',
  'subd-edit': 'Edit Cage',
};

export function ribbonShortLabel(cmd: Command): string {
  return RIBBON_SHORT_LABELS[cmd.id] ?? cmd.label;
}

const STUDIO_EXTRA_COMMANDS: readonly Command[] = [
  SKETCH3D_COMMAND,
  PROJECT_TO_SKETCH,
  SKETCH_AT_MIDPOINT,
];

const COMMAND_BY_ID = new Map<string, Command>([
  ...commands.map(c => [c.id, c] as const),
  ...STUDIO_EXTRA_COMMANDS.map(c => [c.id, c] as const),
]);

export function resolveCommandsById(ids: readonly string[], extraCommands?: readonly Command[]): Command[] {
  const extraById = extraCommands?.length ? new Map<string, Command>(extraCommands.map(c => [c.id, c])) : null;
  const out: Command[] = [];
  for (const id of ids) {
    const cmd = COMMAND_BY_ID.get(id) ?? extraById?.get(id);
    if (cmd) out.push(cmd);
  }
  return out;
}

export function visibleDesignDomains(_activePacks?: ReadonlySet<DomainPackId>): DesignRibbonDomainMeta[] {
  return [...DESIGN_RIBBON_DOMAINS];
}
