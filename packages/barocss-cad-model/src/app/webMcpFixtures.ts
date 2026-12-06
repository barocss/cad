// Issue #796: Pure StudioDoc fixture builders for WebMCP L2 direct-edit and first-build policy parity.
// Kept free of `chat/*` imports to preserve strict `app` layer boundaries and startup bundle isolation.
import type { LoopSegment, StudioDoc } from '../doc/types';

export type WebMcpFixtureKind =
  | 'parametric-bracket'
  | 'standalone-extrude'
  | 'empty-part'
  | 'protected-assembly';

function circleHoleLoop(cx: number, cy: number, r: number): LoopSegment[] {
  return [
    { kind: 'arc', start: [cx + r, cy], end: [cx - r, cy], center: [cx, cy], direction: 'cw' },
    { kind: 'arc', start: [cx - r, cy], end: [cx + r, cy], center: [cx, cy], direction: 'cw' },
  ];
}

/** Empty native Studio part for first-build Box & Cylinder parity. */
export function buildWebMcpEmptyPartDoc(): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 0,
    units: 'mm',
    parameters: {},
    nodes: [],
    outputs: {},
  };
}

/** Exact 80 × 50 × 10 mm standalone rectangular Extrude fixture matching webmcp-stdio-approval-browser.mjs. */
export function buildWebMcpStandaloneExtrudeDoc(height = 10): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 2,
    units: 'mm',
    parameters: {},
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [80, 50] },
      { kind: 'extrude', id: 'n1', sketch: 0, height },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
  };
}

/**
 * Complex parametric 3D mounting flange bracket driven by named parameter `plateHeight` (default 10 mm):
 * 80 × 50 × plateHeight mm plate with 4 corner M6 mounting bores + central raised Ø24/Ø10 mm boss,
 * governed by passing hard requirement `R-MIN-VOL >= 28,000 mm³`.
 */
export function buildWebMcpParametricBracketDoc(plateHeight = 10): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 5,
    units: 'mm',
    parameters: {
      plateHeight,
      bossHeight: 16,
    },
    nodes: [
      {
        kind: 'sketch',
        id: 'n0',
        profile: 'rectangle',
        min: [0, 0],
        max: [80, 50],
        holes: [
          circleHoleLoop(10, 10, 3.2),
          circleHoleLoop(70, 10, 3.2),
          circleHoleLoop(10, 40, 3.2),
          circleHoleLoop(70, 40, 3.2),
          circleHoleLoop(40, 25, 5.0),
        ],
      },
      { kind: 'extrude', id: 'n1', sketch: 0, height: { parameter: 'plateHeight' } },
      {
        kind: 'sketch',
        id: 'n2',
        profile: 'circle',
        center: [40, 25],
        radius: 12,
        holes: [circleHoleLoop(40, 25, 5.0)],
      },
      { kind: 'extrude', id: 'n3', sketch: 2, height: { parameter: 'bossHeight' } },
      { kind: 'union', id: 'n4', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } },
    ],
    outputs: { b4: { node: 4, side: 'solid' } },
    requirements: [
      {
        id: 'R-MIN-VOL',
        source: 'Bracket solid volume must remain at least 28,000 mm³ for structural stiffness.',
        hard: true,
        check: { op: '>=', query: { fn: 'volume' }, value: 28_000, unit: 'mm3' },
      },
    ],
  };
}

/** Protected assembly fixture (placed instance + mate + locked interface) that MUST refuse direct apply. */
export function buildWebMcpProtectedAssemblyDoc(): StudioDoc {
  const base = buildWebMcpStandaloneExtrudeDoc(10);
  return {
    ...base,
    instances: [
      {
        id: 'inst-1',
        name: 'Housing Base',
        doc: buildWebMcpStandaloneExtrudeDoc(10),
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        part: { id: 'housing-base', rev: 'r1', source: 'locked/housing-base.bcad' },
      },
    ],
    mates: [
      {
        id: 'm1',
        kind: 'fastened',
        a: { part: 'inst-1', face: 'n1.bottom' },
        b: { part: 'inst-1', face: 'n1.top' },
      },
    ],
    interfaces: {
      version: 1,
      datums: ['DATUM_A'],
      keepouts: [],
      holePatterns: [],
      envelopes: [],
      budgets: {},
    },
  };
}

export function buildWebMcpFixtureDoc(kind: WebMcpFixtureKind): StudioDoc {
  if (kind === 'empty-part') return buildWebMcpEmptyPartDoc();
  if (kind === 'standalone-extrude') return buildWebMcpStandaloneExtrudeDoc(10);
  if (kind === 'protected-assembly') return buildWebMcpProtectedAssemblyDoc();
  return buildWebMcpParametricBracketDoc(10);
}
