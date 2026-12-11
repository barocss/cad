// Issue #793: Pure StudioDoc assembly fixtures for versioned multi-agent CAD delivery
// across part, assembly, drawing (1:1 SVG), and STEP AP214 exchange.
// Free of `chat/*` and `team/*` imports to preserve strict `app` layer boundaries.
import { emptyDoc, type StudioDoc } from '../doc/types';
import { defaultDrawing, readDrawing } from '../drawing/types';

function rectanglePart(w: number, d: number, h: number): StudioDoc {
  return {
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
}

const statedField = <T,>(value: T, source: string) => ({
  value,
  basis: 'stated' as const,
  said: 'verified' as const,
  source,
});

function buildSizedBlock(
  width: number,
  depth: number,
  height: number,
  reqId: string,
  targetHeightMm: number,
  source: string,
): StudioDoc {
  return {
    ...rectanglePart(width, depth, height),
    brief: {
      version: 1,
      material: statedField('al6061', source),
    },
    requirements: [
      {
        id: reqId,
        source,
        hard: true,
        basis: 'stated',
        said: 'verified',
        check: {
          query: { fn: 'bbox', axis: 'z' },
          op: '==',
          value: targetHeightMm,
          unit: 'mm',
          tol: 0.001,
        },
      },
    ],
  };
}

/**
 * Exact #793 assembly fixture:
 * - `p1` Mounting riser: 28 × 14 × riserHeight mm at [0, 0, 0] (target: 6 mm -> 2,352 mm³)
 * - `p2` Gauge block:    12 × 8 × gaugeHeight mm at [gaugeX, 0, 0] (target: 4 mm -> 384 mm³)
 * - Combined target volume: 2,736 mm³, with 1:1 assembly drawing (`Riser and gauge block`).
 */
export function buildMultiAgentAssemblyFixtureDoc(
  riserHeight = 5,
  gaugeHeight = 3,
  gaugeX = 45,
): StudioDoc {
  const riser = buildSizedBlock(
    28,
    14,
    riserHeight,
    'height',
    6,
    'Set the mounting riser height to 6 mm in its local Z frame.',
  );
  const gauge = buildSizedBlock(
    12,
    8,
    gaugeHeight,
    'height',
    4,
    'Set the gauge block height to 4 mm in its local Z frame.',
  );
  return {
    ...emptyDoc(),
    brief: {
      version: 1,
      purpose: statedField(
        'Set the riser height against a separate gauge block',
        'Review both available height changes and integrate under one Studio approval.',
      ),
      process: statedField('cnc-milling', 'Mill aluminum 6061 fixture blocks.'),
      material: statedField('al6061', 'Use 6061-T6 aluminum alloy.'),
    },
    instances: [
      { id: 'p1', name: 'Mounting riser', position: [0, 0, 0], rotation: [0, 0, 0], doc: riser },
      { id: 'p2', name: 'Gauge block', position: [gaugeX, 0, 0], rotation: [0, 0, 0], doc: gauge },
    ],
    drawing: readDrawing({
      ...defaultDrawing(),
      scope: { kind: 'assembly' },
      scale: 1,
      title: 'Riser and gauge block',
    }),
  };
}

/**
 * Conflict-control fixture for #793 (`PARTS_MEET` before approval):
 * - `p1` Riser post at `[16, 0, 0]`: 10 × 10 × 6 mm (`X ∈ [16, 26], Z ∈ [0, 6]`).
 *   Worker 1 raises `extrusion-height` to 14 mm (`Z ∈ [0, 14]`) — passes alone with 4 mm X-clearance from `p2`!
 * - `p2` Overhead bridge at `[0, 0, 10]`: 12 × 10 × 5 mm (`X ∈ [0, 12], Z ∈ [10, 15]`).
 *   Worker 2 widens `rectangle-width` to 20 mm (`X ∈ [0, 20]`) — passes alone with 4 mm Z-clearance above `p1`!
 * Combined integration overlaps in `[16, 20] × [0, 10] × [10, 14]` (160 mm³) → blocked with `PARTS_MEET` BEFORE approval!
 */
export function buildMultiAgentConflictFixtureDoc(): StudioDoc {
  const p1: StudioDoc = {
    ...rectanglePart(10, 10, 6),
    brief: { version: 1, material: statedField('al6061', 'Conflict control part p1') },
    requirements: [
      {
        id: 'height',
        source: 'Set p1 riser post height to 14 mm in local Z frame.',
        hard: true,
        basis: 'stated',
        said: 'verified',
        check: { query: { fn: 'bbox', axis: 'z' }, op: '==', value: 14, unit: 'mm', tol: 0.001 },
      },
    ],
  };
  const p2: StudioDoc = {
    ...rectanglePart(12, 10, 5),
    brief: { version: 1, material: statedField('al6061', 'Conflict control part p2') },
    requirements: [
      {
        id: 'width',
        source: 'Set p2 overhead bridge width to 20 mm in local X frame.',
        hard: true,
        basis: 'stated',
        said: 'verified',
        check: { query: { fn: 'bbox', axis: 'x' }, op: '==', value: 20, unit: 'mm', tol: 0.001 },
      },
    ],
  };
  return {
    ...emptyDoc(),
    brief: {
      version: 1,
      purpose: statedField('Non-interfering two-part fixture', 'p1 and p2 must not interpenetrate.'),
      process: statedField('cnc-milling', 'CNC mill both blocks.'),
      material: statedField('al6061', '6061-T6 aluminum.'),
    },
    instances: [
      { id: 'p1', name: 'Riser post', position: [16, 0, 0], rotation: [0, 0, 0], doc: p1 },
      { id: 'p2', name: 'Overhead bridge', position: [0, 0, 10], rotation: [0, 0, 0], doc: p2 },
    ],
  };
}
