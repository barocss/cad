// Official Unified `CadPluginV3` Domain Pack Manifest for `@barocss/cad-frames` (#3585 Wave 4 K5).
import {
  defineCadPluginV3,
  type CadPluginV3,
  type FeatureNodeSpec,
  type PartOperationHandler,
  type SelectionActionSpec,
} from '@barocss/cad/plugin';
import {
  buildFrameCornerBracket,
  type FrameCornerBracketGussetStyle,
} from './frame-corner-bracket.js';
import { CAD_FRAMES_OPERATION_KINDS } from './registry.js';

const CONDITIONAL_JOIN_KINDS = new Set<string>([
  'frame-base-plate',
  'frame-lug',
  'frame-clamp',
  'frame-splice',
]);

const cornerBracketHandler: PartOperationHandler = (feature, ctx) => {
  const gussetStyle = (feature.gussetStyle ?? 'twin-side') as FrameCornerBracketGussetStyle;
  const legLength = ctx.dim((feature.legLength ?? 40) as number, 'legLength', true);
  const legHeight = ctx.dim((feature.legHeight ?? 40) as number, 'legHeight', true);
  const width = ctx.dim((feature.width ?? 30) as number, 'width', true);
  const wallThickness = ctx.dim((feature.wallThickness ?? 4) as number, 'wallThickness', true);
  const gussetThickness = ctx.dim((feature.gussetThickness ?? 4) as number, 'gussetThickness', true);
  const boltDiameter = ctx.dim((feature.boltDiameter ?? 6.5) as number, 'boltDiameter', true);
  const slotLength = ctx.dim((feature.slotLength ?? 0) as number, 'slotLength', false);
  const holesPerLeg = feature.holesPerLeg === 2 ? 2 : 1;

  return () => {
    const brep = buildFrameCornerBracket(
      {
        gussetStyle,
        legLength,
        legHeight,
        width,
        wallThickness,
        gussetThickness,
        boltDiameter,
        slotLength,
        holesPerLeg,
      },
      ctx.at,
      (code, message) => ctx.fail(code === 'INPUT' ? 'FORMAT' : code, message),
    );
    return { kind: 'solid', brep };
  };
};

const FRAMES_NODE_SPECS: readonly FeatureNodeSpec[] = Object.freeze([
  ...CAD_FRAMES_OPERATION_KINDS.map((kind): FeatureNodeSpec => ({
    kind,
    category: 'frame',
    isBodyRoot: CONDITIONAL_JOIN_KINDS.has(kind) ? (n => !n.join) : true,
  })),
  // Namespaced structural bracket supporting `.bcad` auto-resolve (`frames:*`) via `ensureNodePluginsLoaded` (#3583/#3585).
  {
    kind: 'frames:corner-bracket',
    label: 'Frame Corner Bracket',
    category: 'frame',
    isBodyRoot: true,
    evaluate: cornerBracketHandler,
  },
]);

const FRAMES_ACTIONS: readonly SelectionActionSpec[] = Object.freeze([
  {
    id: 'cad-frames.create-frame',
    label: 'Structural Frame',
    labelKey: 'plugins.frames.createFrame',
    entities: ['sketch', 'curve', 'empty'],
    priority: 74,
    group: 'frames',
  },
  {
    id: 'cad-frames.add-gusset',
    label: 'Corner Gusset',
    labelKey: 'plugins.frames.gusset',
    entities: ['body', 'face'],
    minCount: 1,
    priority: 72,
    group: 'frames',
  },
  {
    id: 'cad-frames.add-end-cap',
    label: 'Member End Cap',
    labelKey: 'plugins.frames.endCap',
    entities: ['face'],
    minCount: 1,
    priority: 70,
    group: 'frames',
  },
  {
    id: 'cad-frames.add-base-plate',
    label: 'Base Plate',
    labelKey: 'plugins.frames.basePlate',
    entities: ['face'],
    minCount: 1,
    maxCount: 1,
    priority: 68,
    group: 'frames',
  },
  {
    id: 'cad-frames.add-corner-bracket',
    label: '90° Corner Bracket',
    labelKey: 'plugins.frames.cornerBracket',
    entities: ['empty', 'face'],
    priority: 66,
    group: 'frames',
  },
  {
    id: 'cad-frames.export-cut-list',
    label: 'Export Cut List',
    labelKey: 'plugins.frames.cutList',
    entities: ['body'],
    minCount: 1,
    priority: 64,
    group: 'frames',
  },
]);

/**
 * Official `@barocss/cad-frames` `CadPluginV3` domain pack manifest (`channel: 'stable'`).
 * Register dynamically on `CadPluginHostV3` or auto-resolve from `.bcad` via `ensureNodePluginsLoaded`.
 */
export const cadFramesPluginV3: Readonly<CadPluginV3> = defineCadPluginV3({
  apiVersion: 3,
  id: 'com.barocss.cad-frames',
  name: 'BaroCSS Structural Frames & Weldments',
  version: '0.5.17',
  channel: 'stable',
  description: 'Structural frames, EN/AISC steel sections, mitre/cope joints, gussets, weld beads, brackets, and cut lists.',
  permissions: ['brep:read', 'brep:write', 'catalog:read'],
  contributes: {
    nodes: FRAMES_NODE_SPECS,
    actions: FRAMES_ACTIONS,
  },
});
