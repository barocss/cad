// Official Unified `CadPluginV3` Domain Pack Manifest for `@barocss/cad-sheet` (#3585 Wave 4 K5).
import {
  brepFromPrismatic,
  defineCadPluginV3,
  prismaticFromProfile,
  type CadPluginV3,
  type FeatureNodeNamedRefSpec,
  type FeatureNodeSpec,
  type PartOperationHandler,
  type SelectionActionSpec,
} from '@barocss/cad/plugin';
import {
  CAD_JOINERY_OPERATION_KINDS,
  CAD_SHEET_OPERATION_KINDS,
} from './registry.js';

const EDGE_REF: FeatureNodeNamedRefSpec = Object.freeze({ key: 'edges', edge: true });
const FACE_REF: FeatureNodeNamedRefSpec = Object.freeze({ key: 'faces', edge: false });

const SHEET_BODY_ROOTS = new Set<string>(['sheet-base', 'sheet-contour', 'sheet-lofted-flange']);
const SHEET_EDGE_MODIFIERS = new Set<string>(['sheet-flange', 'sheet-corner-relief']);

const sheetPlateHandler: PartOperationHandler = (feature, ctx) => {
  const width = ctx.dim((feature.width ?? 60) as number, 'width', true);
  const depth = ctx.dim((feature.depth ?? 40) as number, 'depth', true);
  const thickness = ctx.dim((feature.thickness ?? 2) as number, 'thickness', true);
  return () => {
    const prism = prismaticFromProfile({
      outer: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [width, 0] },
        { kind: 'line', start: [width, depth] },
        { kind: 'line', start: [0, depth] },
      ],
      height: thickness,
      tag: ctx.at,
    });
    return { kind: 'solid', brep: brepFromPrismatic(prism) };
  };
};

const SHEET_NODE_SPECS: readonly FeatureNodeSpec[] = Object.freeze([
  ...CAD_SHEET_OPERATION_KINDS.map((kind): FeatureNodeSpec => {
    if (kind === 'sheet-path-flange') {
      return {
        kind,
        category: 'sheet',
        isBodyRoot: n => !n.parent,
        namedRefSpec: n => (n.parent && Array.isArray(n.edges) && n.edges.length > 0 ? EDGE_REF : null),
      };
    }
    return {
      kind,
      category: 'sheet',
      isBodyRoot: SHEET_BODY_ROOTS.has(kind),
      ...(SHEET_EDGE_MODIFIERS.has(kind) ? { namedRefSpec: EDGE_REF } : {}),
    };
  }),
  ...CAD_JOINERY_OPERATION_KINDS.map((kind): FeatureNodeSpec => ({
    kind,
    category: 'modify',
    isBodyRoot: false,
    ...(kind === 'dogbone'
      ? {
          namedRefSpec: n =>
            Array.isArray(n.edges) && n.edges.length > 0
              ? EDGE_REF
              : Array.isArray(n.faces) && n.faces.length > 0
                ? FACE_REF
                : null,
        }
      : {}),
  })),
  // Namespaced sheet-metal blank supporting `.bcad` auto-resolve (`sheet:*`) via `ensureNodePluginsLoaded` (#3583/#3585).
  {
    kind: 'sheet:plate',
    label: 'Sheet Metal Plate',
    category: 'sheet',
    isBodyRoot: true,
    evaluate: sheetPlateHandler,
  },
]);

const SHEET_ACTIONS: readonly SelectionActionSpec[] = Object.freeze([
  {
    id: 'cad-sheet.create-base',
    label: 'Sheet Base Flange',
    labelKey: 'plugins.sheet.baseFlange',
    entities: ['sketch', 'empty'],
    priority: 75,
    group: 'sheet',
  },
  {
    id: 'cad-sheet.add-flange',
    label: 'Edge Flange',
    labelKey: 'plugins.sheet.edgeFlange',
    entities: ['edge'],
    minCount: 1,
    priority: 74,
    group: 'sheet',
  },
  {
    id: 'cad-sheet.add-hem',
    label: 'Sheet Hem',
    labelKey: 'plugins.sheet.hem',
    entities: ['edge'],
    minCount: 1,
    priority: 72,
    group: 'sheet',
  },
  {
    id: 'cad-sheet.add-corner-relief',
    label: 'Corner Relief',
    labelKey: 'plugins.sheet.cornerRelief',
    entities: ['edge', 'vertex'],
    minCount: 1,
    priority: 70,
    group: 'sheet',
  },
  {
    id: 'cad-sheet.unfold-flat-pattern',
    label: 'Unfold Flat Pattern',
    labelKey: 'plugins.sheet.flatPattern',
    entities: ['body', 'face'],
    minCount: 1,
    maxCount: 1,
    priority: 68,
    group: 'sheet',
  },
  {
    id: 'cad-sheet.add-tab-and-slot',
    label: 'Tab & Slot Joinery',
    labelKey: 'plugins.sheet.tabAndSlot',
    entities: ['edge', 'face'],
    minCount: 1,
    priority: 66,
    group: 'sheet',
  },
]);

/**
 * Official `@barocss/cad-sheet` `CadPluginV3` domain pack manifest (`channel: 'stable'`).
 * Register dynamically on `CadPluginHostV3` or auto-resolve from `.bcad` via `ensureNodePluginsLoaded`.
 */
export const cadSheetPluginV3: Readonly<CadPluginV3> = defineCadPluginV3({
  apiVersion: 3,
  id: 'com.barocss.cad-sheet',
  name: 'BaroCSS Sheet Metal & Joinery',
  version: '0.5.101',
  channel: 'stable',
  description: 'Sheet metal forming, flanges, hems, corner reliefs, flat-pattern unfolding, nesting, and CNC joinery.',
  permissions: ['brep:read', 'brep:write', 'catalog:read'],
  contributes: {
    nodes: SHEET_NODE_SPECS,
    actions: SHEET_ACTIONS,
  },
});
