// Official Unified `CadPluginV3` Domain Pack Manifest for `@barocss/cad-parts` (#3585 Wave 4 K5).
import {
  defineCadPluginV3,
  type CadPluginV3,
  type FeatureNodeSpec,
  type SelectionActionSpec,
} from '@barocss/cad/plugin';
import {
  CAD_PARTS_GEAR_KINDS,
  CAD_PARTS_MACHINE_KINDS,
  hexStandoffHandler,
  involuteSplineHubHandler,
  involuteSplineShaftHandler,
  parallelSplineHubHandler,
  parallelSplineShaftHandler,
} from './registry.js';

const BODY_ROOT_EXCEPTIONS = new Set<string>(['connector-opening', 'oring-gland', 'keyway']);

const PARTS_NODE_SPECS: readonly FeatureNodeSpec[] = Object.freeze([
  ...CAD_PARTS_GEAR_KINDS.map((kind): FeatureNodeSpec => ({
    kind,
    category: 'solid',
    isBodyRoot: true,
  })),
  ...CAD_PARTS_MACHINE_KINDS.map((kind): FeatureNodeSpec => ({
    kind,
    category: BODY_ROOT_EXCEPTIONS.has(kind) ? 'modify' : 'solid',
    isBodyRoot: !BODY_ROOT_EXCEPTIONS.has(kind),
  })),
  {
    kind: 'hex-standoff',
    label: 'Hex Standoff',
    category: 'solid',
    isBodyRoot: true,
    evaluate: hexStandoffHandler,
  },
  // Namespaced alias supporting `.bcad` auto-resolve (`parts:*`) via `ensureNodePluginsLoaded` (#3583/#3585).
  {
    kind: 'parts:hex-standoff',
    label: 'Hex Standoff',
    category: 'solid',
    isBodyRoot: true,
    evaluate: hexStandoffHandler,
  },
  {
    kind: 'involute-spline-shaft',
    label: 'Involute Spline Shaft',
    category: 'solid',
    isBodyRoot: true,
    evaluate: involuteSplineShaftHandler,
  },
  {
    kind: 'parts:involute-spline-shaft',
    label: 'Involute Spline Shaft',
    category: 'solid',
    isBodyRoot: true,
    evaluate: involuteSplineShaftHandler,
  },
  {
    kind: 'involute-spline-hub',
    label: 'Involute Spline Hub',
    category: 'solid',
    isBodyRoot: true,
    evaluate: involuteSplineHubHandler,
  },
  {
    kind: 'parts:involute-spline-hub',
    label: 'Involute Spline Hub',
    category: 'solid',
    isBodyRoot: true,
    evaluate: involuteSplineHubHandler,
  },
  {
    kind: 'parallel-spline-shaft',
    label: 'Parallel Spline Shaft',
    category: 'solid',
    isBodyRoot: true,
    evaluate: parallelSplineShaftHandler,
  },
  {
    kind: 'parts:parallel-spline-shaft',
    label: 'Parallel Spline Shaft',
    category: 'solid',
    isBodyRoot: true,
    evaluate: parallelSplineShaftHandler,
  },
  {
    kind: 'parallel-spline-hub',
    label: 'Parallel Spline Hub',
    category: 'solid',
    isBodyRoot: true,
    evaluate: parallelSplineHubHandler,
  },
  {
    kind: 'parts:parallel-spline-hub',
    label: 'Parallel Spline Hub',
    category: 'solid',
    isBodyRoot: true,
    evaluate: parallelSplineHubHandler,
  },
]);

const PARTS_ACTIONS: readonly SelectionActionSpec[] = Object.freeze([
  {
    id: 'cad-parts.insert-spur-gear',
    label: 'Spur Gear',
    labelKey: 'plugins.parts.spurGear',
    entities: ['empty', 'face'],
    priority: 70,
    group: 'parts',
  },
  {
    id: 'cad-parts.insert-bearing',
    label: 'Rolling Bearing',
    labelKey: 'plugins.parts.bearing',
    entities: ['empty', 'face', 'edge'],
    priority: 68,
    group: 'parts',
  },
  {
    id: 'cad-parts.insert-hex-standoff',
    label: 'Hex Standoff',
    labelKey: 'plugins.parts.hexStandoff',
    entities: ['empty', 'face'],
    priority: 66,
    group: 'parts',
  },
  {
    id: 'cad-parts.add-keyway',
    label: 'Keyway',
    labelKey: 'plugins.parts.keyway',
    entities: ['face'],
    minCount: 1,
    maxCount: 1,
    priority: 64,
    group: 'parts',
  },
  {
    id: 'cad-parts.add-oring-gland',
    label: 'O-Ring Gland',
    labelKey: 'plugins.parts.oringGland',
    entities: ['face'],
    minCount: 1,
    maxCount: 1,
    priority: 62,
    group: 'parts',
  },
]);

/**
 * Official `@barocss/cad-parts` `CadPluginV3` domain pack manifest (`channel: 'stable'`).
 * Register dynamically on `CadPluginHostV3` or auto-resolve from `.bcad` via `ensureNodePluginsLoaded`.
 */
export const cadPartsPluginV3: Readonly<CadPluginV3> = defineCadPluginV3({
  apiVersion: 3,
  id: 'com.barocss.cad-parts',
  name: 'BaroCSS Standard Mechanical Parts',
  version: '0.5.113',
  channel: 'stable',
  description: 'Standard mechanical parts: gears, drives, shafts, bearings, springs, cams, O-rings, and hex standoffs.',
  permissions: ['brep:read', 'brep:write', 'catalog:read'],
  contributes: {
    nodes: PARTS_NODE_SPECS,
    actions: PARTS_ACTIONS,
  },
});
