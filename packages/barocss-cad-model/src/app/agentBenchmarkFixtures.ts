// Pure StudioDoc fixtures for the Agent Benchmark Workbench (R04 Gripper, R09 End-Plate, R10 Rover Chassis).
// Kept free of `chat/*` and `team/*` imports to preserve strict `app` layer boundaries.
import { emptyDoc, type StudioDoc } from '../doc/types';

function boxDoc(w: number, d: number, h: number, material?: string): StudioDoc {
  const doc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 2,
    units: 'mm',
    parameters: {},
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [w, d], sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] } },
      { kind: 'extrude', id: 'n1', sketch: 0, height: h },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
  };
  if (material) {
    doc.bodies = { b1: { material } };
  }
  return doc;
}

/**
 * R10 3-Part Rover Chassis assembly:
 * - Deck (p1): 240 × 160 × 8 mm al6061 grounded at origin
 * - BatteryPack (p2): 100 × 70 × 35 mm steel at [70, 45, 8] (`X ∈ [70, 170]`)
 * - SensorMast (p3): 30 × 30 × 80 mm al6061 at [mastX, 65, 8]
 *   - Feasible `mastX = 180`: 10 mm clearance gap, 0 interference, 60 mm tipping stability margin
 *   - Collision control `mastX = 165`: 5 × 30 × 35 = 5,250 mm³ interference while retaining 60 mm stability
 */
export function buildRoverChassisFixtureDoc(mastX = 180): StudioDoc {
  return {
    ...emptyDoc(),
    instances: [
      { id: 'p1', name: 'Deck', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0], doc: boxDoc(240, 160, 8, 'al6061') },
      { id: 'p2', name: 'BatteryPack', position: [70, 45, 8], rotation: [0, 0, 0], doc: boxDoc(100, 70, 35, 'steel') },
      { id: 'p3', name: 'SensorMast', position: [mastX, 65, 8], rotation: [0, 0, 0], doc: boxDoc(30, 30, 80, 'al6061') },
    ],
    mates: [
      { id: 'm1', kind: 'coincident', a: { part: 'p1', face: 'n1.top' }, b: { part: 'p2', face: 'n1.bottom' } },
      { id: 'm2', kind: 'distance', a: { part: 'p1', face: 'origin:yz' }, b: { part: 'p2', face: 'origin:yz' }, distance: 70 },
      { id: 'm3', kind: 'distance', a: { part: 'p1', face: 'origin:xz' }, b: { part: 'p2', face: 'origin:xz' }, distance: 45 },
      { id: 'm4', kind: 'coincident', a: { part: 'p1', face: 'n1.top' }, b: { part: 'p3', face: 'n1.bottom' } },
      { id: 'm5', kind: 'distance', a: { part: 'p1', face: 'origin:yz' }, b: { part: 'p3', face: 'origin:yz' }, distance: mastX },
      { id: 'm6', kind: 'distance', a: { part: 'p1', face: 'origin:xz' }, b: { part: 'p3', face: 'origin:xz' }, distance: 65 },
    ],
  };
}

/**
 * R04 Parallel Gripper assembly:
 * - Palm (p1): 80 × 30 × 12 mm grounded at origin
 * - LeftFinger (p2): 10 × 20 × leftHeight mm seated flush at [15, 5, 12]
 * - RightFinger (p3): 10 × 20 × rightHeight mm seated flush at [55, 5, 12] (30 mm jaw opening)
 */
export function buildParallelGripperFixtureDoc(leftHeight = 50, rightHeight = 50): StudioDoc {
  return {
    ...emptyDoc(),
    instances: [
      { id: 'p1', name: 'Palm', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0], doc: boxDoc(80, 30, 12, 'al6061') },
      { id: 'p2', name: 'LeftFinger', position: [15, 5, 12], rotation: [0, 0, 0], doc: boxDoc(10, 20, leftHeight, 'al6061') },
      { id: 'p3', name: 'RightFinger', position: [55, 5, 12], rotation: [0, 0, 0], doc: boxDoc(10, 20, rightHeight, 'al6061') },
    ],
    mates: [
      { id: 'm1', kind: 'coincident', a: { part: 'p1', face: 'n1.top' }, b: { part: 'p2', face: 'n1.bottom' } },
      { id: 'm2', kind: 'distance', a: { part: 'p1', face: 'origin:yz' }, b: { part: 'p2', face: 'origin:yz' }, distance: 15 },
      { id: 'm3', kind: 'distance', a: { part: 'p1', face: 'origin:xz' }, b: { part: 'p2', face: 'origin:xz' }, distance: 5 },
      { id: 'm4', kind: 'coincident', a: { part: 'p1', face: 'n1.top' }, b: { part: 'p3', face: 'n1.bottom' } },
      { id: 'm5', kind: 'distance', a: { part: 'p1', face: 'origin:yz' }, b: { part: 'p3', face: 'origin:yz' }, distance: 55 },
      { id: 'm6', kind: 'distance', a: { part: 'p1', face: 'origin:xz' }, b: { part: 'p3', face: 'origin:xz' }, distance: 5 },
    ],
  };
}

/**
 * R09 Gearbox End-Plate:
 * 90 × 90 × 10 mm aluminum plate with native Ø32 mm centered bearing bore and 4× Ø6.5 mm circular-pattern
 * bolt holes on PCD 60 mm at `phaseDeg` (45° nominal vs 0° phase-rotated control).
 */
export function buildGearboxEndPlateFixtureDoc(phaseDeg = 45): StudioDoc {
  const rad = (phaseDeg * Math.PI) / 180;
  const hx = Number((45 + 30 * Math.cos(rad)).toFixed(4));
  const hy = Number((45 + 30 * Math.sin(rad)).toFixed(4));
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 4,
    units: 'mm',
    parameters: {},
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [90, 90], sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] } },
      { kind: 'extrude', id: 'n1', sketch: 0, height: 10 },
      { kind: 'hole', id: 'n2', parent: { node: 1, side: 'solid' }, center: [45, 45], radius: 16 },
      { kind: 'hole', id: 'n3', parent: { node: 2, side: 'solid' }, center: [hx, hy], radius: 3.25, pattern: { count: 4, about: [45, 45] } },
    ],
    outputs: { b3: { node: 3, side: 'solid' } },
    bodies: { b3: { material: 'al6061' } },
  };
}
