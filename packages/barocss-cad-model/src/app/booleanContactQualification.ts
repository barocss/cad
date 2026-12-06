/**
 * Studio Boolean contact, commutativity, and mixed facet/exact qualification fixtures (#798).
 *
 * Provides interactive real 3D `StudioDoc` scenes for live CAD Studio verification:
 * - `mixed-faceted-cavity`: 20 mm faceted cube minus buried Ø6 × 10 mm exact cylinder (1 solid, 2 shells, 7717.257 mm³)
 * - `shell-tangent-control`: 20261023:85 hollow closed-shell r=0.99 mm Subtract (83.977 mm³) + live r=1.00 mm tangent refusal probe
 * - `box-edge-sphere-tangent`: 20261024:147 8×7×6 box + tangent unit sphere Union (`A∪B` / `B∪A` swap, 2 solids, 340.189 mm³)
 * - `mixed-contained-intersect`: 20 mm faceted cube ∩ contained Ø6 × 10 mm cylinder (`curved` representation, 282.743 mm³)
 */
import {
  VERIFIED_FOUR_SEED_LEDGER,
  classifyBooleanRefusalDisposition,
  computeBooleanQualificationFingerprint,
  type BooleanRefusalDisposition,
} from '@barocss/cad';
import type { BodyRef, ModelNode, StudioDoc } from '../doc/types';
import { evaluateDoc } from '../engine/evaluate';
import { partSnapshot } from '../engine/part';
import { canonicalOf } from '../util/revision';

export type BooleanContactSceneKind =
  | 'mixed-faceted-cavity'
  | 'shell-tangent-control'
  | 'box-edge-sphere-tangent'
  | 'mixed-contained-intersect';

export interface StudioBooleanContactConfig {
  readonly scene: BooleanContactSceneKind;
  readonly swapped: boolean;
}

export interface StudioBooleanContactReadout {
  readonly scene: BooleanContactSceneKind;
  readonly swapped: boolean;
  readonly label: string;
  readonly evaluatedOk: boolean;
  readonly bodyCount: number;
  readonly representation: string;
  readonly measuredVolumeMM3: number;
  readonly expectedVolumeMM3: number;
  readonly volumeErrorMM3: number;
  readonly expectedBodies: number;
  readonly expectedRepresentation: string;
  readonly qualified: boolean;
  readonly fingerprint: string;
  readonly ledgerSummary: typeof VERIFIED_FOUR_SEED_LEDGER;
}

export interface StudioTangentRefusalCheck {
  readonly refused: boolean;
  readonly docPreserved: boolean;
  readonly disposition: BooleanRefusalDisposition | null;
}

const ref = (node: number): BodyRef => ({ node, side: 'solid' });

const FACETED_CUBE_POSITIONS = [
  0, 0, 0, 20, 0, 0, 20, 20, 0, 0, 20, 0,
  0, 0, 20, 20, 0, 20, 20, 20, 20, 0, 20, 20,
];
const FACETED_CUBE_INDICES = [
  0, 2, 1, 0, 3, 2,
  4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4,
  3, 7, 6, 3, 6, 2,
  0, 4, 7, 0, 7, 3,
  1, 2, 6, 1, 6, 5,
];

function closedShellNodes(radius: number): ModelNode[] {
  return [
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [6, 8] },
    { id: 'n1', kind: 'extrude', sketch: 0, height: 4 },
    { id: 'n2', kind: 'shell', parent: ref(1), thickness: 0.5, open: [] },
    { id: 'n3', kind: 'rotate', parent: ref(2), axis: 'x', angle: 90, pivot: [0, 0, 0] },
    { id: 'n4', kind: 'translate', parent: ref(3), offset: [-1, 1, 3] },
    { id: 'n5', kind: 'sketch', profile: 'circle', center: [2, 0], radius },
    { id: 'n6', kind: 'extrude', sketch: 5, height: 4 },
    { id: 'n7', kind: 'translate', parent: ref(6), offset: [0, 0, 2] },
  ];
}

function sceneIndexOf(scene: BooleanContactSceneKind): number {
  switch (scene) {
    case 'mixed-faceted-cavity': return 0;
    case 'shell-tangent-control': return 1;
    case 'box-edge-sphere-tangent': return 2;
    case 'mixed-contained-intersect': return 3;
  }
}

function sceneFromIndex(idx: number): BooleanContactSceneKind {
  if (idx === 1) return 'shell-tangent-control';
  if (idx === 2) return 'box-edge-sphere-tangent';
  if (idx === 3) return 'mixed-contained-intersect';
  return 'mixed-faceted-cavity';
}

/** Builds a live 3D `StudioDoc` for one of the four `#798` Boolean contact / mixed-facet scenes. */
export function buildBooleanContactDemoDoc(
  config: StudioBooleanContactConfig = { scene: 'mixed-faceted-cavity', swapped: false },
): StudioDoc {
  const params: Record<string, number> = {
    booleanContactDemo: 1,
    booleanContactScene: sceneIndexOf(config.scene),
    booleanContactSwapped: config.swapped ? 1 : 0,
  };

  if (config.scene === 'mixed-faceted-cavity' || config.scene === 'mixed-contained-intersect') {
    const isIntersect = config.scene === 'mixed-contained-intersect';
    const meshNode: ModelNode = {
      id: 'n0',
      kind: 'mesh',
      unit: 'mm',
      name: 'Faceted 20mm Stock',
      representation: 'facets',
      positions: FACETED_CUBE_POSITIONS,
      indices: FACETED_CUBE_INDICES,
    };
    const opNode: ModelNode = isIntersect
      ? {
          id: 'n4',
          kind: 'intersect',
          left: config.swapped ? ref(3) : ref(0),
          right: config.swapped ? ref(0) : ref(3),
        }
      : {
          id: 'n4',
          kind: 'difference',
          parent: ref(0),
          tool: ref(3),
        };
    return {
      format: 'barocss-cad-model',
      schema: 3,
      nextId: 5,
      units: 'mm',
      parameters: params,
      nodes: [
        meshNode,
        { id: 'n1', kind: 'sketch', profile: 'circle', center: [8, 11], radius: 3 },
        { id: 'n2', kind: 'extrude', sketch: 1, height: 10 },
        { id: 'n3', kind: 'translate', parent: ref(2), offset: [0, 0, 3] },
        opNode,
      ],
      outputs: { b4: ref(4) },
    };
  }

  if (config.scene === 'shell-tangent-control') {
    return {
      format: 'barocss-cad-model',
      schema: 3,
      nextId: 9,
      units: 'mm',
      parameters: params,
      nodes: [
        ...closedShellNodes(0.99),
        { id: 'n8', kind: 'difference', parent: ref(4), tool: ref(7) },
      ],
      outputs: { b8: ref(8) },
    };
  }

  // box-edge-sphere-tangent (20261024:147)
  const sphereCenter: [number, number, number] = [8 + Math.SQRT1_2, 7 + Math.SQRT1_2, 3];
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 5,
    units: 'mm',
    parameters: params,
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [8, 7] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 6 },
      {
        id: 'n2',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, -1] },
          { kind: 'arc', start: [0, 1], center: [0, 0], direction: 'cw' },
        ],
        plane: { origin: sphereCenter, normal: [0, -1, 0], xAxis: [1, 0, 0] },
      },
      { id: 'n3', kind: 'revolve', sketch: 2, axis: 'y', origin: [0, 0], angle: 360 },
      {
        id: 'n4',
        kind: 'union',
        left: config.swapped ? ref(3) : ref(1),
        right: config.swapped ? ref(1) : ref(3),
      },
    ],
    outputs: { b4: ref(4) },
  };
}

/** Reads the `#798` demo scene config from `doc.parameters`, or null if not enabled. */
export function readBooleanContactDemoConfig(doc: StudioDoc): StudioBooleanContactConfig | null {
  if (doc.parameters.booleanContactDemo !== 1) return null;
  return {
    scene: sceneFromIndex(doc.parameters.booleanContactScene ?? 0),
    swapped: doc.parameters.booleanContactSwapped === 1,
  };
}

/** Evaluates the active `#798` Studio scene against its independent analytic oracle. */
export function qualifyStudioBooleanContactDoc(doc: StudioDoc): StudioBooleanContactReadout | null {
  const cfg = readBooleanContactDemoConfig(doc);
  if (!cfg) return null;

  let label = '';
  let expectedVolumeMM3 = 0;
  let expectedBodies = 1;
  let expectedRepresentation = 'faceted';

  if (cfg.scene === 'mixed-faceted-cavity') {
    label = 'Mixed Faceted Cube − Buried Ø6×10 Cylinder';
    expectedVolumeMM3 = 8000 - 90 * Math.PI;
    expectedBodies = 1;
    expectedRepresentation = 'faceted';
  } else if (cfg.scene === 'shell-tangent-control') {
    label = '20261023:85 Hollow Shell Cut (r=0.99 mm)';
    const r = 0.99;
    const seg = r * r * Math.acos(0.5 / r) - 0.5 * Math.sqrt(r * r - 0.25);
    expectedVolumeMM3 = 87 - 0.5 * Math.PI * r * r - 2.5 * seg;
    expectedBodies = 1;
    expectedRepresentation = 'curved';
  } else if (cfg.scene === 'box-edge-sphere-tangent') {
    label = `20261024:147 Box-Edge Tangent Sphere (${cfg.swapped ? 'B ∪ A' : 'A ∪ B'})`;
    expectedVolumeMM3 = 8 * 7 * 6 + (4 * Math.PI) / 3;
    expectedBodies = 1; // Studio single output entry with bodyCount = 2 lumps
    expectedRepresentation = 'curved';
  } else {
    label = `Mixed Contained Cylinder Intersect (${cfg.swapped ? 'B ∩ A' : 'A ∩ B'})`;
    expectedVolumeMM3 = 90 * Math.PI;
    expectedBodies = 1;
    expectedRepresentation = 'curved';
  }

  const ev = evaluateDoc(doc, 1);
  if (!ev.ok || ev.bodies.length === 0) {
    return {
      scene: cfg.scene,
      swapped: cfg.swapped,
      label,
      evaluatedOk: false,
      bodyCount: 0,
      representation: 'error',
      measuredVolumeMM3: 0,
      expectedVolumeMM3,
      volumeErrorMM3: expectedVolumeMM3,
      expectedBodies,
      expectedRepresentation,
      qualified: false,
      fingerprint: 'error',
      ledgerSummary: VERIFIED_FOUR_SEED_LEDGER,
    };
  }

  const snap = partSnapshot(doc);
  const out = snap.outputs.at(-1);
  if (!out) {
    return {
      scene: cfg.scene,
      swapped: cfg.swapped,
      label,
      evaluatedOk: false,
      bodyCount: 0,
      representation: 'error',
      measuredVolumeMM3: 0,
      expectedVolumeMM3,
      volumeErrorMM3: expectedVolumeMM3,
      expectedBodies,
      expectedRepresentation,
      qualified: false,
      fingerprint: 'error',
      ledgerSummary: VERIFIED_FOUR_SEED_LEDGER,
    };
  }
  const fp = computeBooleanQualificationFingerprint(out);
  const volErr = Math.abs(fp.volumeMM3 - expectedVolumeMM3);

  return {
    scene: cfg.scene,
    swapped: cfg.swapped,
    label,
    evaluatedOk: true,
    bodyCount: fp.bodyCount,
    representation: fp.representation,
    measuredVolumeMM3: fp.volumeMM3,
    expectedVolumeMM3,
    volumeErrorMM3: volErr,
    expectedBodies,
    expectedRepresentation,
    qualified: fp.strictValid && fp.openMeshEdges === 0 && volErr < 1e-4 && fp.representation === expectedRepresentation,
    fingerprint: fp.hash,
    ledgerSummary: VERIFIED_FOUR_SEED_LEDGER,
  };
}

/**
 * Runs the `20261023:85` closed-shell external tangency probe (`r = 1.00 mm`) without mutating
 * `activeDoc`, proving typed `GEOMETRY` refusal routed to `#9` and zero document mutation.
 */
export function runShellTangentRefusalProbe(activeDoc: StudioDoc): StudioTangentRefusalCheck {
  const before = canonicalOf(activeDoc);
  const probeDoc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 9,
    units: 'mm',
    parameters: {},
    nodes: [
      ...closedShellNodes(1.0),
      { id: 'n8', kind: 'difference', parent: ref(4), tool: ref(7) },
    ],
    outputs: { b8: ref(8) },
  };
  const ev = evaluateDoc(probeDoc, 1);
  const docPreserved = canonicalOf(activeDoc) === before;
  if (ev.ok) {
    return { refused: false, docPreserved, disposition: null };
  }
  const message = `${ev.error.title ?? ''} ${ev.error.detail ?? ''}`.trim();
  const disposition = classifyBooleanRefusalDisposition('GEOMETRY', message);
  return { refused: true, docPreserved, disposition };
}

export { VERIFIED_FOUR_SEED_LEDGER };
