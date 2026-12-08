import { commands, type Command } from '@barocss/cad-model/app';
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
  menuIds: ['offset-face', 'replace-face', 'transform-face', 'delete-face', 'pivot-face', 'remove-history'],
};

export const SOLID_THREAD_ID = 'face-thread';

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

export const DOMAIN_INLINE_COMMAND_IDS: Record<Exclude<DesignRibbonDomainId, 'solid' | 'parts'>, readonly string[]> = {
  surface: [
    'surface-patch',
    'ruled-surface',
    'band-surface',
    'trim-surface',
    'extend-surface',
    'sew',
    'thicken',
    'surface-emboss',
    'project-curve',
  ],
  sheet: [
    'sheet-plate',
    'sheet-profile',
    'sheet-flange',
    'sheet-path-flange',
    'sheet-corner-relief',
    'sheet-bead',
    'sheet-perforate',
    'tab-and-slot',
    'finger-joint',
    'dogbone',
  ],
  plastic: [
    'rib',
    'lip-groove',
    'snap-fit',
    'mounting-boss',
    'vent',
    'connector',
    'oring-gland',
    'text-relief',
    'cylindrical-wrap',
    'profile-relief',
    'explode-text',
  ],
  mesh: [
    'convert-mesh-to-cad',
    'fit-mesh-section',
    'decimate',
    'hollow',
    'lattice',
    'split-bed',
    'cell-grid',
  ],
  frames: [
    'frame',
    'frame-member',
    'gusset',
    'end-cap',
    'weld-bead',
  ],
  subd: [
    'subd-box',
    'subd-torus',
    'subd-tube',
    'subd-edit',
  ],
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

export const PARTS_DIRECT_IDS = ['bearing', 'fastener', 'pin', 'mount', 'spring', 'cam'] as const;

const COMMAND_BY_ID = new Map<string, Command>(commands.map(c => [c.id, c]));

export function resolveCommandsById(ids: readonly string[]): Command[] {
  const out: Command[] = [];
  for (const id of ids) {
    const cmd = COMMAND_BY_ID.get(id);
    if (cmd) out.push(cmd);
  }
  return out;
}

export function visibleDesignDomains(activePacks?: ReadonlySet<DomainPackId>): DesignRibbonDomainMeta[] {
  return DESIGN_RIBBON_DOMAINS.filter(d => !d.pack || Boolean(activePacks?.has(d.pack)));
}
