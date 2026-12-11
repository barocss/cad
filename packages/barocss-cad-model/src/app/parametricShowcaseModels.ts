// Top-tier live-editable parametric engineering CAD models for BaroCSS CAD Studio.
// Every model uses native parametric feature trees (sketch, extrude, shell, rib, sweep,
// linear-pattern, union, hole) driven by named top-level parameters so users can inspect,
// edit every feature in the timeline, and adjust live parameter sliders in real time.

import { emptyDoc, prefixDoc, type StudioDoc } from '../engine/doc';

export type ParametricShowcaseId =
  | 'bearing-flange-hub'
  | 'aerospace-ribbed-bulkhead'
  | 'finned-thermal-heatsink'
  | 'curved-pipe-manifold';

export interface ParametricShowcaseMeta {
  readonly id: ParametricShowcaseId;
  readonly title: string;
  readonly subtitle: string;
  readonly build: () => StudioDoc;
}

/**
 * 1. CNC Precision Stepped Bearing Flange Hub:
 * Parametric circular base flange + coaxial stepped bearing boss + ISO 608 Ø22 bearing bore
 * + 4 M6 mounting holes on a 66 mm bolt circle.
 */
export function bearingFlangeHubDoc(): StudioDoc {
  const doc = emptyDoc();
  doc.parameters = {
    flange_radius: 42,
    flange_thick: 10,
    hub_radius: 23,
    hub_height: 26,
    bore_radius: 11,
    bolt_radius: 3.3,
  };
  doc.nodes = [
    { kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'flange_radius' } },
    { kind: 'extrude', sketch: 0, height: { parameter: 'flange_thick' } },
    { kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'hub_radius' } },
    { kind: 'extrude', sketch: 2, height: { parameter: 'hub_height' }, from: 0 },
    { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } },
    { kind: 'hole', parent: { node: 4, side: 'solid' }, center: [0, 0], radius: { parameter: 'bore_radius' } },
    { kind: 'hole', parent: { node: 5, side: 'solid' }, center: [32, 0], radius: { parameter: 'bolt_radius' } },
    { kind: 'hole', parent: { node: 6, side: 'solid' }, center: [-32, 0], radius: { parameter: 'bolt_radius' } },
    { kind: 'hole', parent: { node: 7, side: 'solid' }, center: [0, 32], radius: { parameter: 'bolt_radius' } },
    { kind: 'hole', parent: { node: 8, side: 'solid' }, center: [0, -32], radius: { parameter: 'bolt_radius' } },
  ];
  return prefixDoc(doc, doc.nodes.length);
}

/**
 * 2. Aerospace CNC Pocketed & Ribbed Structural Bulkhead:
 * Thin-walled shelled structural pocket frame with internal orthogonal stiffening ribs
 * and 4 precision floor datum mounting bores.
 */
export function aerospaceRibbedBulkheadDoc(): StudioDoc {
  const doc = emptyDoc();
  doc.parameters = {
    width: 136,
    depth: 82,
    height: 26,
    wall: 4.5,
    mount_radius: 4.5,
  };
  doc.nodes = [
    {
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [{ parameter: 'width' }, { parameter: 'depth' }],
    },
    { kind: 'extrude', sketch: 0, height: { parameter: 'height' } },
    {
      kind: 'shell',
      parent: { node: 1, side: 'solid' },
      open: ['n1.top'],
      thickness: { parameter: 'wall' },
    },
    // Internal longitudinal stiffening rib (X) overlapping monolithically into shell walls & floor
    {
      kind: 'rib',
      parent: { node: 2, side: 'solid' },
      min: [2, 39, 2],
      max: [134, 43, 21],
    },
    // Internal transverse stiffening rib (Y) overlapping monolithically into shell walls & floor
    {
      kind: 'rib',
      parent: { node: 3, side: 'solid' },
      min: [66, 2, 2],
      max: [70, 80, 21],
    },
    // 4 quadrant lightening/mounting bores in bulkhead web
    { kind: 'hole', parent: { node: 4, side: 'solid' }, center: [35, 21], radius: { parameter: 'mount_radius' } },
    { kind: 'hole', parent: { node: 5, side: 'solid' }, center: [101, 21], radius: { parameter: 'mount_radius' } },
    { kind: 'hole', parent: { node: 6, side: 'solid' }, center: [35, 61], radius: { parameter: 'mount_radius' } },
    { kind: 'hole', parent: { node: 7, side: 'solid' }, center: [101, 61], radius: { parameter: 'mount_radius' } },
  ];
  return prefixDoc(doc, doc.nodes.length);
}

/**
 * 3. High-Power Finned Thermal Heatsink:
 * Parametric aluminum spreader baseplate with 4 M4 corner mounting holes and a live
 * linear-patterned array of 8 vertical cooling fins seated flush on top of the baseplate.
 */
export function finnedThermalHeatsinkDoc(): StudioDoc {
  const doc = emptyDoc();
  doc.parameters = {
    length: 116,
    width: 72,
    base_thick: 8,
    fin_height: 26,
    fin_thick: 3.2,
    fin_spacing: 11.5,
    mount_radius: 2.2,
  };
  doc.nodes = [
    // Spreader baseplate
    {
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [{ parameter: 'length' }, { parameter: 'width' }],
    },
    { kind: 'extrude', sketch: 0, height: { parameter: 'base_thick' } },
    // 4 corner M4 mounting holes on spreader flange
    { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [7, 7], radius: { parameter: 'mount_radius' } },
    { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [109, 7], radius: { parameter: 'mount_radius' } },
    { kind: 'hole', parent: { node: 3, side: 'solid' }, center: [7, 65], radius: { parameter: 'mount_radius' } },
    { kind: 'hole', parent: { node: 4, side: 'solid' }, center: [109, 65], radius: { parameter: 'mount_radius' } },
    // Seed cooling fin extruded flush from base_thick
    {
      kind: 'sketch',
      profile: 'rectangle',
      min: [14, 4],
      max: [17.2, 68],
    },
    { kind: 'extrude', sketch: 6, height: { parameter: 'fin_height' }, from: { parameter: 'base_thick' } },
    // Live parametric linear pattern of 8 cooling fins across length
    {
      kind: 'linear-pattern',
      parent: { node: 7, side: 'solid' },
      axis: 'x',
      spacing: { parameter: 'fin_spacing' },
      count: 8,
    },
  ];
  return prefixDoc(doc, doc.nodes.length);
}

/**
 * 4. Swept 3D Curved Fluid Manifold:
 * Native smooth-bend parametric 3D pipe sweep rising from a bolted mounting flange
 * with live pipe radius, bend radius, and run length parameters.
 */
export function curvedPipeManifoldDoc(): StudioDoc {
  const doc = emptyDoc();
  doc.parameters = {
    flange_radius: 28,
    flange_thick: 8,
    pipe_radius: 11,
    riser_length: 36,
    bend_radius: 24,
    horizontal_run: 56,
    bolt_radius: 2.6,
  };
  doc.nodes = [
    // Bolted circular mounting flange at Z = 0..flange_thick
    { kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'flange_radius' } },
    { kind: 'extrude', sketch: 0, height: { parameter: 'flange_thick' } },
    { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 0], radius: { parameter: 'bolt_radius' } },
    { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [-20, 0], radius: { parameter: 'bolt_radius' } },
    { kind: 'hole', parent: { node: 3, side: 'solid' }, center: [0, 20], radius: { parameter: 'bolt_radius' } },
    { kind: 'hole', parent: { node: 4, side: 'solid' }, center: [0, -20], radius: { parameter: 'bolt_radius' } },
    // Native smooth-bend 3D swept pipe connected seamlessly into the flange
    { kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'pipe_radius' } },
    {
      kind: 'sweep',
      sketch: 6,
      path: [
        { kind: 'straight', length: { parameter: 'riser_length' } },
        { kind: 'bend', radius: { parameter: 'bend_radius' }, angle: 90, toward: 'x' },
        { kind: 'straight', length: { parameter: 'horizontal_run' } },
        { kind: 'bend', radius: { parameter: 'bend_radius' }, angle: 90, toward: 'y' },
        { kind: 'straight', length: 34 },
      ],
    },
    { kind: 'union', left: { node: 5, side: 'solid' }, right: { node: 7, side: 'solid' } },
  ];
  return prefixDoc(doc, doc.nodes.length);
}

export const PARAMETRIC_SHOWCASE_MODELS: readonly ParametricShowcaseMeta[] = [
  {
    id: 'bearing-flange-hub',
    title: 'CNC Bearing Flange Hub',
    subtitle: 'Stepped hub, Ø22 ISO 608 bearing bore & 4×M6 bolt circle',
    build: bearingFlangeHubDoc,
  },
  {
    id: 'aerospace-ribbed-bulkhead',
    title: 'Aerospace Ribbed Bulkhead',
    subtitle: 'Shelled structural frame with internal cross ribs & datum bores',
    build: aerospaceRibbedBulkheadDoc,
  },
  {
    id: 'finned-thermal-heatsink',
    title: 'Finned Thermal Heatsink',
    subtitle: '8-fin linear pattern cooling array on bolted spreader base',
    build: finnedThermalHeatsinkDoc,
  },
  {
    id: 'curved-pipe-manifold',
    title: '3D Swept Curved Manifold',
    subtitle: 'Smooth dual-90° bend pipe sweep united to 4-bolt flange',
    build: curvedPipeManifoldDoc,
  },
];
