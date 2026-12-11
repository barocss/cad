// Real-World Industrial 10-Model Torture Suite (#1837 / Track 4A)
// Stress-tests BaroCSS CAD's B-rep kernel, parametric feature graph, STEP AP214 round-trip healing,
// and incremental rebuild latency across 10 genuine multi-feature mechanical engineering designs.
import { diagnoseAndHealStepSource } from '@barocss/cad-interop/step-healing';
import { emptyDoc, type StudioDoc } from '../doc/types';
import { evaluateDoc, exportStudioStep, rebuildFromScratch, type EvalResult } from './evaluate';

export interface IndustrialTortureModelSpec {
  readonly id: string;
  readonly name: string;
  readonly domain:
    | 'powertrain'
    | 'enclosure'
    | 'fluidics'
    | 'sheet-metal'
    | 'aerospace'
    | 'thermal'
    | 'structural';
  readonly description: string;
  readonly buildDoc: () => StudioDoc;
  /** Parameter tweak applied during incremental rebuild latency test. */
  readonly parameterEdit: Record<string, number>;
  /** Expected minimum closed solid volume in mm³ (guards against degenerate/empty output). */
  readonly minVolumeMm3: number;
  /** Expected minimum body count. */
  readonly minBodies: number;
  /** Whether to require STEP AP214 export + re-import healing round-trip. */
  readonly checkStepRoundTrip?: boolean;
}

export interface IndustrialTortureModelResult {
  readonly id: string;
  readonly name: string;
  readonly domain: IndustrialTortureModelSpec['domain'];
  readonly passed: boolean;
  readonly featureCount: number;
  readonly bodyCount: number;
  readonly totalVolumeMm3: number;
  readonly totalMassG: number;
  readonly totalTriangles: number;
  readonly coldBuildMs: number;
  readonly incrementalRebuildMs: number;
  readonly reusedFeatures: number;
  readonly evaluatedFeatures: number;
  readonly stepExportBytes: number;
  readonly stepRoundTripOk: boolean;
  readonly error?: string;
}

export interface IndustrialTortureSuiteReport {
  readonly total: number;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly totalColdMs: number;
  readonly totalIncrementalMs: number;
  readonly results: readonly IndustrialTortureModelResult[];
}

function makeDoc(parameters: Record<string, number>, nodes: StudioDoc['nodes']): StudioDoc {
  return {
    ...emptyDoc(),
    parameters,
    nodes,
  };
}

export const INDUSTRIAL_TORTURE_MODELS: readonly IndustrialTortureModelSpec[] = [
  // 1. Planetary Gearbox Stage: Flanged housing + concentric sun gear + internal ring gear
  {
    id: 'planetary-gearbox-stage',
    name: 'Planetary Gearbox Stage (Sun + Ring + Flanged Housing)',
    domain: 'powertrain',
    description: '18T M2 involute sun gear, 54T M2 internal ring gear, and 6-bolt flanged aluminum housing.',
    minVolumeMm3: 180_000,
    minBodies: 3,
    checkStepRoundTrip: true,
    parameterEdit: { housing_h: 46 },
    buildDoc: () =>
      makeDoc(
        {
          flange_r: 68,
          flange_t: 10,
          hub_r: 46,
          housing_h: 40,
          bore_r: 20,
          bolt_r: 3.3,
          gear_mod: 2,
          gear_w: 14,
        },
        [
          { id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'flange_r' } } as never,
          { id: 'n1', kind: 'extrude', sketch: 0, height: { parameter: 'flange_t' } } as never,
          { id: 'n2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'hub_r' } } as never,
          { id: 'n3', kind: 'extrude', sketch: 2, height: { parameter: 'housing_h' }, from: 0 } as never,
          { id: 'n4', kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } } as never,
          { id: 'n5', kind: 'hole', parent: { node: 4, side: 'solid' }, center: [0, 0], radius: { parameter: 'bore_r' } } as never,
          { id: 'n6', kind: 'hole', parent: { node: 5, side: 'solid' }, center: [57, 0], radius: { parameter: 'bolt_r' } } as never,
          { id: 'n7', kind: 'hole', parent: { node: 6, side: 'solid' }, center: [28.5, 49.36], radius: { parameter: 'bolt_r' } } as never,
          { id: 'n8', kind: 'hole', parent: { node: 7, side: 'solid' }, center: [-28.5, 49.36], radius: { parameter: 'bolt_r' } } as never,
          { id: 'n9', kind: 'hole', parent: { node: 8, side: 'solid' }, center: [-57, 0], radius: { parameter: 'bolt_r' } } as never,
          { id: 'n10', kind: 'hole', parent: { node: 9, side: 'solid' }, center: [-28.5, -49.36], radius: { parameter: 'bolt_r' } } as never,
          { id: 'n11', kind: 'hole', parent: { node: 10, side: 'solid' }, center: [28.5, -49.36], radius: { parameter: 'bolt_r' } } as never,
          {
            id: 'n12',
            kind: 'gear',
            module: { parameter: 'gear_mod' },
            teeth: 18,
            faceWidth: { parameter: 'gear_w' },
            bore: 10,
            center: [0, 0],
            from: 52,
            generator: 'spur-gear@1',
          } as never,
          {
            id: 'n13',
            kind: 'internal-gear',
            module: { parameter: 'gear_mod' },
            teeth: 54,
            faceWidth: { parameter: 'gear_w' },
            rim: 128,
            cutter: { teeth: 24 },
            center: [0, 0],
            from: 52,
            generator: 'internal-gear@1',
          } as never,
        ],
      ),
  },

  // 2. IP67 Molded Electronic Enclosure: Shell cavity + internal corner PCB bosses + floor pass-through bores
  {
    id: 'ip67-molded-enclosure',
    name: 'IP67 Molded Electronic Enclosure (Shell + Internal Standoffs)',
    domain: 'enclosure',
    description: 'Hollowed 120x84x38mm enclosure shell with 4 internal PCB mounting standoffs and cable gland port.',
    minVolumeMm3: 40_000,
    minBodies: 1,
    checkStepRoundTrip: true,
    parameterEdit: { gland_r: 9 },
    buildDoc: () =>
      makeDoc(
        {
          box_w: 120,
          box_d: 84,
          box_h: 38,
          wall_t: 3.5,
          boss_r: 5.5,
          boss_h: 14,
          gland_r: 7.5,
          screw_r: 1.6,
        },
        [
          { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-60, -42], max: [60, 42] } as never,
          { id: 'n1', kind: 'extrude', sketch: 0, height: { parameter: 'box_h' } } as never,
          { id: 'n2', kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.side1', 'n1.side1|n1.side2', 'n1.side2|n1.side3', 'n1.side0|n1.side3'], radius: 4 } as never,
          { id: 'n3', kind: 'shell', parent: { node: 2, side: 'solid' }, thickness: { parameter: 'wall_t' }, open: ['n1.top'] } as never,
          { id: 'n4', kind: 'sketch', profile: 'circle', center: [-44, -26], radius: { parameter: 'boss_r' } } as never,
          { id: 'n5', kind: 'extrude', sketch: 4, height: { parameter: 'boss_h' }, from: 2 } as never,
          { id: 'n6', kind: 'union', left: { node: 3, side: 'solid' }, right: { node: 5, side: 'solid' } } as never,
          { id: 'n7', kind: 'sketch', profile: 'circle', center: [44, -26], radius: { parameter: 'boss_r' } } as never,
          { id: 'n8', kind: 'extrude', sketch: 7, height: { parameter: 'boss_h' }, from: 2 } as never,
          { id: 'n9', kind: 'union', left: { node: 6, side: 'solid' }, right: { node: 8, side: 'solid' } } as never,
          { id: 'n10', kind: 'sketch', profile: 'circle', center: [44, 26], radius: { parameter: 'boss_r' } } as never,
          { id: 'n11', kind: 'extrude', sketch: 10, height: { parameter: 'boss_h' }, from: 2 } as never,
          { id: 'n12', kind: 'union', left: { node: 9, side: 'solid' }, right: { node: 11, side: 'solid' } } as never,
          { id: 'n13', kind: 'sketch', profile: 'circle', center: [-44, 26], radius: { parameter: 'boss_r' } } as never,
          { id: 'n14', kind: 'extrude', sketch: 13, height: { parameter: 'boss_h' }, from: 2 } as never,
          { id: 'n15', kind: 'union', left: { node: 12, side: 'solid' }, right: { node: 14, side: 'solid' } } as never,
          { id: 'n16', kind: 'hole', parent: { node: 15, side: 'solid' }, center: [0, 0], radius: { parameter: 'gland_r' } } as never,
          { id: 'n17', kind: 'hole', parent: { node: 16, side: 'solid' }, center: [-44, -26], radius: { parameter: 'screw_r' } } as never,
          { id: 'n18', kind: 'hole', parent: { node: 17, side: 'solid' }, center: [44, -26], radius: { parameter: 'screw_r' } } as never,
          { id: 'n19', kind: 'hole', parent: { node: 18, side: 'solid' }, center: [44, 26], radius: { parameter: 'screw_r' } } as never,
          { id: 'n20', kind: 'hole', parent: { node: 19, side: 'solid' }, center: [-44, 26], radius: { parameter: 'screw_r' } } as never,
        ],
      ),
  },

  // 3. Cross-Drilled Hydraulic Valve Manifold: Intersecting orthogonal X/Y/Z fluid bores (hard curved Boolean!)
  {
    id: 'hydraulic-valve-manifold',
    name: 'Cross-Drilled Hydraulic Valve Manifold (X/Y/Z Intersecting Bores)',
    domain: 'fluidics',
    description: '90x64x56mm steel manifold block with intersecting vertical and horizontal cross-drilled fluid galleries.',
    minVolumeMm3: 240_000,
    minBodies: 1,
    checkStepRoundTrip: true,
    parameterEdit: { mount_r: 4.5 },
    buildDoc: () =>
      makeDoc(
        {
          blk_h: 56,
          main_port_r: 9,
          cross_r: 6,
          mount_r: 3.5,
        },
        [
          { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-45, -32], max: [45, 32] } as never,
          { id: 'n1', kind: 'extrude', sketch: 0, height: { parameter: 'blk_h' } } as never,
          // Vertical main pressure gallery
          { id: 'n2', kind: 'hole', parent: { node: 1, side: 'solid' }, center: [0, 0], radius: { parameter: 'main_port_r' } } as never,
          // Horizontal X cross-gallery (rotated cylinder subtracted through center at z=28)
          { id: 'n3', kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'cross_r' } } as never,
          { id: 'n4', kind: 'extrude', sketch: 3, height: 110, from: -55 } as never,
          { id: 'n5', kind: 'rotate', parent: { node: 4, side: 'solid' }, axis: 'y', angle: Math.PI / 2, pivot: [0, 0, 0] } as never,
          { id: 'n6', kind: 'translate', parent: { node: 5, side: 'solid' }, offset: [0, 0, 28] } as never,
          { id: 'n7', kind: 'difference', parent: { node: 2, side: 'solid' }, tool: { node: 6, side: 'solid' } } as never,
          // Horizontal Y cross-gallery intersecting both Z and X galleries
          { id: 'n8', kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'cross_r' } } as never,
          { id: 'n9', kind: 'extrude', sketch: 8, height: 84, from: -42 } as never,
          { id: 'n10', kind: 'rotate', parent: { node: 9, side: 'solid' }, axis: 'x', angle: Math.PI / 2, pivot: [0, 0, 0] } as never,
          { id: 'n11', kind: 'translate', parent: { node: 10, side: 'solid' }, offset: [0, 0, 28] } as never,
          { id: 'n12', kind: 'difference', parent: { node: 7, side: 'solid' }, tool: { node: 11, side: 'solid' } } as never,
          // 4 corner bolt holes
          { id: 'n13', kind: 'hole', parent: { node: 12, side: 'solid' }, center: [-35, -22], radius: { parameter: 'mount_r' } } as never,
          { id: 'n14', kind: 'hole', parent: { node: 13, side: 'solid' }, center: [35, -22], radius: { parameter: 'mount_r' } } as never,
          { id: 'n15', kind: 'hole', parent: { node: 14, side: 'solid' }, center: [35, 22], radius: { parameter: 'mount_r' } } as never,
          { id: 'n16', kind: 'hole', parent: { node: 15, side: 'solid' }, center: [-35, 22], radius: { parameter: 'mount_r' } } as never,
        ],
      ),
  },

  // 4. Stepped Transmission Shaft: 4 steps, shoulder fillets, circlip grooves, keyseat, chamfers & cross-hole
  {
    id: 'stepped-transmission-shaft',
    name: 'Stepped Transmission Shaft (Fillets + Grooves + Keyseat + Cross-Hole)',
    domain: 'powertrain',
    description: '4-step precision drive shaft with retaining ring grooves, end-mill keyseat, end chamfers, and radial pin bore.',
    minVolumeMm3: 60_000,
    minBodies: 1,
    checkStepRoundTrip: true,
    parameterEdit: { journal_d: 32 },
    buildDoc: () =>
      makeDoc(
        {
          input_d: 24,
          journal_d: 30,
          collar_d: 44,
          output_d: 28,
        },
        [
          {
            id: 'n0',
            kind: 'shaft',
            center: [0, 0],
            chamfers: [1.5, 1.5],
            steps: [
              {
                diameter: { parameter: 'input_d' },
                length: 34,
                keyseats: [{ width: 6, depth: 3.5, length: 22, offset: 6, ends: 'end-mill' }],
              },
              {
                diameter: { parameter: 'journal_d' },
                length: 28,
                fillet: 1.5,
                grooves: [{ diameter: 27, width: 2.2, at: 8 }],
              },
              {
                diameter: { parameter: 'collar_d' },
                length: 22,
                fillet: 2,
              },
              {
                diameter: { parameter: 'output_d' },
                length: 42,
                grooves: [{ diameter: 25, width: 2.2, at: 32 }],
              },
            ],
            holes: [{ diameter: 5, at: 105, angle: 0 }],
            generator: 'shaft@0',
          } as never,
        ],
      ),
  },

  // 5. Aerospace Gusset Bracket: L-body + structural rib + relief bore + 6 bolt holes + chamfer
  {
    id: 'aerospace-gusset-bracket',
    name: 'Aerospace Gusset L-Bracket (Rib + Chamfer + Relief Bore + 6-Bolt)',
    domain: 'aerospace',
    description: 'CNC aluminum L-bracket with diagonal stiffening rib, lightened center bore, and 6 fastener holes.',
    minVolumeMm3: 45_000,
    minBodies: 1,
    checkStepRoundTrip: true,
    parameterEdit: { relief_r: 13 },
    buildDoc: () =>
      makeDoc(
        {
          base_t: 12,
          wall_h: 64,
          relief_r: 11,
          bolt_r: 3.2,
        },
        [
          { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [88, 56] } as never,
          { id: 'n1', kind: 'extrude', sketch: 0, height: { parameter: 'base_t' } } as never,
          { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [14, 56] } as never,
          { id: 'n3', kind: 'extrude', sketch: 2, height: { parameter: 'wall_h' }, from: 0 } as never,
          { id: 'n4', kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } } as never,
          { id: 'n5', kind: 'rib', parent: { node: 4, side: 'solid' }, min: [12, 24, 10], max: [66, 32, 54] } as never,
          { id: 'n6', kind: 'hole', parent: { node: 5, side: 'solid' }, center: [58, 28], radius: { parameter: 'relief_r' } } as never,
          { id: 'n7', kind: 'hole', parent: { node: 6, side: 'solid' }, center: [32, 10], radius: { parameter: 'bolt_r' } } as never,
          { id: 'n8', kind: 'hole', parent: { node: 7, side: 'solid' }, center: [76, 10], radius: { parameter: 'bolt_r' } } as never,
          { id: 'n9', kind: 'hole', parent: { node: 8, side: 'solid' }, center: [32, 46], radius: { parameter: 'bolt_r' } } as never,
          { id: 'n10', kind: 'hole', parent: { node: 9, side: 'solid' }, center: [76, 46], radius: { parameter: 'bolt_r' } } as never,
          { id: 'n11', kind: 'chamfer', parent: { node: 10, side: 'solid' }, edges: ['n1.side1|n1.top'], distance: 2 } as never,
        ],
      ),
  },

  // 6. High-Power Inverter Finned Heatsink: Base plate + 10-fin linear pattern union + 4 mounting holes
  {
    id: 'finned-inverter-heatsink',
    name: 'High-Power Finned Heatsink (10-Fin Union Array + Mounting Bores)',
    domain: 'thermal',
    description: '130x90mm extruded thermal base with 10 high-aspect-ratio cooling fins and 4 corner mounting bores.',
    minVolumeMm3: 150_000,
    minBodies: 1,
    checkStepRoundTrip: true,
    parameterEdit: { fin_h: 36 },
    buildDoc: () => {
      const nodes: StudioDoc['nodes'] = [
        { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-65, -45], max: [65, 45] } as never,
        { id: 'n1', kind: 'extrude', sketch: 0, height: { parameter: 'base_t' } } as never,
      ];
      let parentNode = 1;
      for (let i = 0; i < 10; i++) {
        const x0 = -54 + i * 11.5;
        const x1 = x0 + 3.5;
        const skIdx = nodes.length;
        nodes.push({ id: `n${skIdx}`, kind: 'sketch', profile: 'rectangle', min: [x0, -34], max: [x1, 34] } as never);
        const exIdx = nodes.length;
        nodes.push({ id: `n${exIdx}`, kind: 'extrude', sketch: skIdx, height: { parameter: 'fin_h' }, from: 8 } as never);
        const unIdx = nodes.length;
        nodes.push({ id: `n${unIdx}`, kind: 'union', left: { node: parentNode, side: 'solid' }, right: { node: exIdx, side: 'solid' } } as never);
        parentNode = unIdx;
      }
      for (const [cx, cy] of [[-58, -39], [58, -39], [58, 39], [-58, 39]]) {
        const hIdx = nodes.length;
        nodes.push({ id: `n${hIdx}`, kind: 'hole', parent: { node: parentNode, side: 'solid' }, center: [cx, cy], radius: { parameter: 'mount_r' } } as never);
        parentNode = hIdx;
      }
      return makeDoc({ base_t: 10, fin_h: 30, mount_r: 3.2 }, nodes);
    },
  },

  // 7. Aerodynamic Lofted Transition Duct: Multi-section smooth loft + mounting flange + through bore
  {
    id: 'aero-transition-duct-loft',
    name: 'Aerodynamic Lofted Transition Duct (Rect-to-Circle + Flange)',
    domain: 'aerospace',
    description: 'Smooth multi-section loft transitioning from 72x54mm intake to Ø44mm outlet with base mounting flange.',
    minVolumeMm3: 100_000,
    minBodies: 1,
    checkStepRoundTrip: true,
    parameterEdit: { bore_r: 16 },
    buildDoc: () =>
      makeDoc(
        {
          flange_t: 8,
          duct_h: 58,
          bore_r: 14,
          bolt_r: 3,
        },
        [
          // Bottom rectangular section & top circular section for smooth loft
          { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-36, -27], max: [36, 27] } as never,
          { id: 'n1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 22 } as never,
          {
            id: 'n2',
            kind: 'loft',
            sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 58 }],
            smooth: true,
          } as never,
          { id: 'n3', kind: 'sketch', profile: 'rectangle', min: [-48, -38], max: [48, 38] } as never,
          { id: 'n4', kind: 'extrude', sketch: 3, height: { parameter: 'flange_t' }, from: 0 } as never,
          { id: 'n5', kind: 'union', left: { node: 2, side: 'solid' }, right: { node: 4, side: 'solid' } } as never,
          { id: 'n6', kind: 'hole', parent: { node: 5, side: 'solid' }, center: [0, 0], radius: { parameter: 'bore_r' } } as never,
          { id: 'n7', kind: 'hole', parent: { node: 6, side: 'solid' }, center: [-42, -32], radius: { parameter: 'bolt_r' } } as never,
          { id: 'n8', kind: 'hole', parent: { node: 7, side: 'solid' }, center: [42, -32], radius: { parameter: 'bolt_r' } } as never,
          { id: 'n9', kind: 'hole', parent: { node: 8, side: 'solid' }, center: [42, 32], radius: { parameter: 'bolt_r' } } as never,
          { id: 'n10', kind: 'hole', parent: { node: 9, side: 'solid' }, center: [-42, 32], radius: { parameter: 'bolt_r' } } as never,
        ],
      ),
  },

  // 8. Sheet-Metal Rack Chassis Tray: Sheet-base + bent 90° side flanges + ventilation holes
  {
    id: 'sheet-metal-rack-chassis',
    name: 'Sheet-Metal 1U Server Chassis Tray (Base + Bent Flanges + Vents)',
    domain: 'sheet-metal',
    description: '2mm sheet-metal base with 90° bent side flanges, K-factor 0.44 bend allowance, and mounting holes.',
    minVolumeMm3: 30_000,
    minBodies: 1,
    checkStepRoundTrip: true,
    parameterEdit: { flange_len: 32 },
    buildDoc: () =>
      makeDoc(
        {
          sheet_t: 2,
          bend_r: 2,
          flange_len: 26,
          vent_r: 4,
        },
        [
          { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [160, 110] } as never,
          {
            id: 'n1',
            kind: 'sheet-base',
            sketch: 0,
            thickness: { parameter: 'sheet_t' },
            bendRadius: { parameter: 'bend_r' },
            kFactor: 0.44,
          } as never,
          {
            id: 'n2',
            kind: 'sheet-flange',
            parent: { node: 1, side: 'solid' },
            edges: ['n1.side0|n1.top'],
            length: { parameter: 'flange_len' },
            angle: Math.PI / 2,
            bendRadius: { parameter: 'bend_r' },
          } as never,
          {
            id: 'n3',
            kind: 'sheet-flange',
            parent: { node: 2, side: 'solid' },
            edges: ['n1.side2|n1.top'],
            length: { parameter: 'flange_len' },
            angle: Math.PI / 2,
            bendRadius: { parameter: 'bend_r' },
          } as never,
          { id: 'n4', kind: 'hole', parent: { node: 3, side: 'solid' }, center: [40, 55], radius: { parameter: 'vent_r' } } as never,
          { id: 'n5', kind: 'hole', parent: { node: 4, side: 'solid' }, center: [80, 55], radius: { parameter: 'vent_r' } } as never,
          { id: 'n6', kind: 'hole', parent: { node: 5, side: 'solid' }, center: [120, 55], radius: { parameter: 'vent_r' } } as never,
        ],
      ),
  },

  // 9. Helical + Bevel Gear & Coil Spring Powertrain Kit
  {
    id: 'helical-bevel-spring-kit',
    name: 'Helical Gear + Bevel Gear + Compression Spring Kit',
    domain: 'powertrain',
    description: '15° helical spur gear, 90° bevel gear, and closed-ground helical compression spring evaluated together.',
    minVolumeMm3: 30_000,
    minBodies: 3,
    checkStepRoundTrip: false,
    parameterEdit: { helical_w: 18 },
    buildDoc: () =>
      makeDoc(
        {
          helical_w: 15,
          bevel_w: 12,
          spring_d: 26,
        },
        [
          {
            id: 'n0',
            kind: 'gear',
            module: 2,
            helixAngle: 15,
            hand: 'right',
            teeth: 22,
            faceWidth: { parameter: 'helical_w' },
            bore: 12,
            center: [0, 0],
            generator: 'spur-gear@1',
          } as never,
          {
            id: 'n1',
            kind: 'bevel-gear',
            module: 2,
            teeth: 20,
            mateTeeth: 20,
            shaftAngle: 90,
            faceWidth: { parameter: 'bevel_w' },
            bore: 10,
            center: [78, 0],
            generator: 'bevel-gear@0',
          } as never,
          {
            id: 'n2',
            kind: 'spring',
            wire: 2.5,
            diameter: { parameter: 'spring_d' },
            activeCoils: 6,
            freeLength: 48,
            ends: 'closed-ground',
            center: [-68, 0],
            generator: 'spring@0',
          } as never,
        ],
      ),
  },

  // 10. Structural Tubular Weldment Frame + CNC Plate
  {
    id: 'structural-tubular-frame-plate',
    name: 'Structural Tubular Weldment Frame + CNC Mounting Plate',
    domain: 'structural',
    description: '3D rectangular tubular chassis frame (20x20x2mm SHS) combined with a 4-hole machined CNC mounting plate.',
    minVolumeMm3: 80_000,
    minBodies: 2,
    checkStepRoundTrip: true,
    parameterEdit: { plate_t: 10 },
    buildDoc: () =>
      makeDoc(
        {
          plate_t: 8,
          hole_r: 4,
        },
        [
          {
            id: 'n0',
            kind: 'frame',
            points: [
              [0, 0, 0],
              [220, 0, 0],
              [220, 140, 0],
              [0, 140, 0],
              [0, 0, 100],
              [220, 0, 100],
              [220, 140, 100],
              [0, 140, 100],
            ],
            segments: [
              [0, 1],
              [1, 2],
              [2, 3],
              [3, 0],
              [4, 5],
              [5, 6],
              [6, 7],
              [7, 4],
              [0, 4],
              [1, 5],
              [2, 6],
              [3, 7],
            ],
            section: { kind: 'rect-tube', width: 20, height: 20, wall: 2, outerRadius: 2 },
          } as never,
          { id: 'n1', kind: 'sketch', profile: 'rectangle', min: [40, 30], max: [180, 110] } as never,
          { id: 'n2', kind: 'extrude', sketch: 1, height: { parameter: 'plate_t' }, from: 110 } as never,
          { id: 'n3', kind: 'hole', parent: { node: 2, side: 'solid' }, center: [56, 46], radius: { parameter: 'hole_r' } } as never,
          { id: 'n4', kind: 'hole', parent: { node: 3, side: 'solid' }, center: [164, 46], radius: { parameter: 'hole_r' } } as never,
          { id: 'n5', kind: 'hole', parent: { node: 4, side: 'solid' }, center: [164, 94], radius: { parameter: 'hole_r' } } as never,
          { id: 'n6', kind: 'hole', parent: { node: 5, side: 'solid' }, center: [56, 94], radius: { parameter: 'hole_r' } } as never,
        ],
      ),
  },
];

function summarizeBodies(ev: Extract<EvalResult, { ok: true }>) {
  let totalVolumeMm3 = 0;
  let totalMassG = 0;
  let totalTriangles = 0;
  for (const b of ev.bodies) {
    totalVolumeMm3 += b.volume ?? 0;
    totalMassG += b.mass ?? 0;
    totalTriangles += Math.floor((b.mesh?.indices?.length ?? 0) / 3);
  }
  return {
    bodyCount: ev.bodies.length,
    totalVolumeMm3: Number(totalVolumeMm3.toFixed(1)),
    totalMassG: Number(totalMassG.toFixed(1)),
    totalTriangles,
  };
}

/** Runs one industrial torture model through cold build, incremental parameter edit, and STEP AP214 round-trip. */
export function runIndustrialTortureModel(spec: IndustrialTortureModelSpec): IndustrialTortureModelResult {
  const baseDoc = spec.buildDoc();
  const tCold0 = performance.now();
  // Force cold evaluation (no prior snapshot reuse) to measure true cold build cost
  const coldScratch = rebuildFromScratch(baseDoc, 1);
  if (!coldScratch.ok) {
    return {
      id: spec.id,
      name: spec.name,
      domain: spec.domain,
      passed: false,
      featureCount: baseDoc.nodes.length,
      bodyCount: 0,
      totalVolumeMm3: 0,
      totalMassG: 0,
      totalTriangles: 0,
      coldBuildMs: Number((performance.now() - tCold0).toFixed(2)),
      incrementalRebuildMs: 0,
      reusedFeatures: 0,
      evaluatedFeatures: 0,
      stepExportBytes: 0,
      stepRoundTripOk: false,
      error: `${coldScratch.error.code}: ${coldScratch.error.title} — ${coldScratch.error.detail}`,
    };
  }
  // Seed main evaluator cache with baseDoc
  const baseEval = evaluateDoc(baseDoc, 1, 8, false);
  const coldBuildMs = Number((performance.now() - tCold0).toFixed(2));
  if (!baseEval.ok) {
    return {
      id: spec.id,
      name: spec.name,
      domain: spec.domain,
      passed: false,
      featureCount: baseDoc.nodes.length,
      bodyCount: 0,
      totalVolumeMm3: 0,
      totalMassG: 0,
      totalTriangles: 0,
      coldBuildMs,
      incrementalRebuildMs: 0,
      reusedFeatures: 0,
      evaluatedFeatures: 0,
      stepExportBytes: 0,
      stepRoundTripOk: false,
      error: `${baseEval.error.code}: ${baseEval.error.title} — ${baseEval.error.detail}`,
    };
  }

  const metrics = summarizeBodies(baseEval);

  // Measure incremental parameter-change rebuild
  const editedDoc: StudioDoc = {
    ...baseDoc,
    parameters: { ...baseDoc.parameters, ...spec.parameterEdit },
  };
  const tInc0 = performance.now();
  const incEval = evaluateDoc(editedDoc, 2, 8, false);
  const incrementalRebuildMs = Number((performance.now() - tInc0).toFixed(2));

  if (!incEval.ok) {
    return {
      id: spec.id,
      name: spec.name,
      domain: spec.domain,
      passed: false,
      featureCount: baseDoc.nodes.length,
      ...metrics,
      coldBuildMs,
      incrementalRebuildMs,
      reusedFeatures: 0,
      evaluatedFeatures: 0,
      stepExportBytes: 0,
      stepRoundTripOk: false,
      error: `Incremental edit failed: ${incEval.error.code}: ${incEval.error.title} — ${incEval.error.detail}`,
    };
  }

  let stepExportBytes = 0;
  let stepRoundTripOk = true;
  let stepError: string | undefined;
  if (spec.checkStepRoundTrip) {
    try {
      const step = exportStudioStep(baseDoc, { name: spec.id });
      stepExportBytes = new TextEncoder().encode(step.text).byteLength;
      if (!step.text.includes('ISO-10303-21')) {
        stepRoundTripOk = false;
        stepError = 'STEP output missing ISO-10303-21 header';
      } else {
        const healed = diagnoseAndHealStepSource(step.text);
        stepRoundTripOk = healed.totalBodiesAudited >= 1 && healed.afterWatertightCount >= 1 && healed.overallHealthAfter >= 70;
        if (!stepRoundTripOk) {
          stepError = `STEP re-import health=${healed.overallHealthAfter}, watertight=${healed.afterWatertightCount}/${healed.totalBodiesAudited}`;
        }
      }
    } catch (err) {
      stepRoundTripOk = false;
      stepError = err instanceof Error ? err.message : String(err);
    }
  }

  const volumeOk = metrics.totalVolumeMm3 >= spec.minVolumeMm3;
  const bodiesOk = metrics.bodyCount >= spec.minBodies;
  const passed = volumeOk && bodiesOk && stepRoundTripOk;

  return {
    id: spec.id,
    name: spec.name,
    domain: spec.domain,
    passed,
    featureCount: baseDoc.nodes.length,
    ...metrics,
    coldBuildMs,
    incrementalRebuildMs,
    reusedFeatures: incEval.rebuild?.reused.length ?? 0,
    evaluatedFeatures: incEval.rebuild?.evaluated.length ?? 0,
    stepExportBytes,
    stepRoundTripOk,
    ...(!passed
      ? {
          error:
            stepError ??
            (!bodiesOk
              ? `Expected >= ${spec.minBodies} bodies, got ${metrics.bodyCount}`
              : `Expected volume >= ${spec.minVolumeMm3} mm³, got ${metrics.totalVolumeMm3}`),
        }
      : {}),
  };
}

/** Runs all 10 real-world industrial CAD torture models and returns timing + geometry telemetry. */
export function runIndustrialTortureSuite(
  models: readonly IndustrialTortureModelSpec[] = INDUSTRIAL_TORTURE_MODELS,
): IndustrialTortureSuiteReport {
  const results = models.map(runIndustrialTortureModel);
  const passedCount = results.filter(r => r.passed).length;
  return {
    total: results.length,
    passedCount,
    failedCount: results.length - passedCount,
    totalColdMs: Number(results.reduce((s, r) => s + r.coldBuildMs, 0).toFixed(2)),
    totalIncrementalMs: Number(results.reduce((s, r) => s + r.incrementalRebuildMs, 0).toFixed(2)),
    results,
  };
}
