import {
  INCREMENT3_CLOSEST_POINT_VERDICT,
  KERNEL_THROUGHPUT_TARGETS,
  brepMassProperties,
  checkBrep,
  runKernelThroughputScalingSuite,
  type KernelThroughputScalingReport,
} from '@barocss/cad';
import type { BodyRef, LoopSegment, ModelNode, StudioDoc } from '../doc/types';
import { evaluateDoc, partBreps } from '../engine/evaluate';

export type StudioThroughputScene = 'hole-plate-64' | 'fillet-housing-12' | 'ellipse-manifold-48';

export interface StudioThroughputConfig {
  readonly scene: StudioThroughputScene;
}

export interface StudioThroughputReadout {
  readonly scene: StudioThroughputScene;
  readonly label: string;
  readonly qualified: boolean;
  readonly evalMs: number;
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly volumeMM3: number;
  readonly strictValid: boolean;
  readonly quick100FaceBoolMs: number;
  readonly quick100FaceBoolPassed: boolean;
  readonly quick500HoleFaces: number;
  readonly quick500HoleMs: number;
  readonly quickChainSlope: number;
  readonly increment3Verdict: string;
}

export interface StudioThroughputFullSuiteResult {
  readonly report: KernelThroughputScalingReport;
  readonly docIntact: boolean;
}

const DEFAULT_CONFIG: StudioThroughputConfig = {
  scene: 'hole-plate-64',
};

const ref = (node: number): BodyRef => ({ node, side: 'solid' });

function circleHole(cx: number, cy: number, r: number): LoopSegment[] {
  return [
    { kind: 'arc', start: [cx + r, cy], end: [cx - r, cy], center: [cx, cy], direction: 'cw' },
    { kind: 'arc', start: [cx - r, cy], end: [cx + r, cy], center: [cx, cy], direction: 'cw' },
  ];
}

function makePlate64HolesNode(): ModelNode {
  const cols = 8, rows = 8, pitch = 10, r = 2.5;
  const w = pitch * cols + pitch, d = pitch * rows + pitch;
  const holes: LoopSegment[][] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      holes.push(circleHole(pitch + col * pitch, pitch + row * pitch, r));
    }
  }
  return {
    id: 'n0',
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [0, 0], end: [w, 0] },
      { kind: 'line', start: [w, 0], end: [w, d] },
      { kind: 'line', start: [w, d], end: [0, d] },
      { kind: 'line', start: [0, d], end: [0, 0] },
    ],
    holes,
  };
}

function ellipsePolygonPoints(sides: number, rx: number, ry: number): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < sides; i++) {
    const a = (i * Math.PI * 2) / sides;
    pts.push([Number((rx * Math.cos(a)).toFixed(6)), Number((ry * Math.sin(a)).toFixed(6))]);
  }
  return pts;
}

/**
 * Build interactive high-face-count real 3D Studio scenes for #18 throughput benchmarking.
 */
export function buildThroughputDemoDoc(input?: Partial<StudioThroughputConfig>): StudioDoc {
  const scene = input?.scene ?? DEFAULT_CONFIG.scene;
  const sceneCode = scene === 'fillet-housing-12' ? 1 : scene === 'ellipse-manifold-48' ? 2 : 0;
  const params = {
    throughputDemo: 1,
    throughputScene: sceneCode,
  };

  let nodes: ModelNode[];
  if (scene === 'hole-plate-64') {
    // 64-hole precision manifold plate (90x90x8 mm, 134 native B-Rep faces — exact sketch max loop count)
    nodes = [
      makePlate64HolesNode(),
      { id: 'n1', kind: 'extrude', sketch: 0, height: 8 },
    ];
  } else if (scene === 'fillet-housing-12') {
    // Stepped rounded housing with central bore + 4 corner bosses
    nodes = [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 20 },
      { id: 'n2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 26 },
      { id: 'n4', kind: 'translate', parent: ref(3), offset: [0, 0, -2] },
      { id: 'n5', kind: 'difference', parent: ref(1), tool: ref(4) },
    ];
  } else {
    // D366 48-side ellipse manifold with stepped central bore
    nodes = [
      { id: 'n0', kind: 'sketch', profile: 'polygon', points: ellipsePolygonPoints(48, 36, 22) },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 14 },
      { id: 'n2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 20 },
      { id: 'n4', kind: 'translate', parent: ref(3), offset: [0, 0, -2] },
      { id: 'n5', kind: 'difference', parent: ref(1), tool: ref(4) },
    ];
  }

  const last = nodes.length - 1;
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: nodes.length,
    units: 'mm',
    parameters: params,
    nodes,
    outputs: { [`b${last}`]: ref(last) },
  };
}

export function readThroughputDemoConfig(doc: StudioDoc): StudioThroughputConfig | null {
  if (doc.parameters?.throughputDemo !== 1) return null;
  const sc = doc.parameters.throughputScene;
  const scene: StudioThroughputScene = sc === 1 ? 'fillet-housing-12' : sc === 2 ? 'ellipse-manifold-48' : 'hole-plate-64';
  return { scene };
}

/**
 * Evaluate the active 3D Studio scene and quick throughput scaling probe (#18).
 */
export function qualifyStudioThroughputDoc(doc: StudioDoc): StudioThroughputReadout | null {
  const cfg = readThroughputDemoConfig(doc);
  if (!cfg) return null;

  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const ev = evaluateDoc(doc, 1);
  const evalMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  const primary = partBreps(doc)[0]?.brep;
  const faceCount = primary ? primary.faces.length : 0;
  const edgeCount = primary ? primary.edges.length : 0;
  const volumeMM3 = primary ? brepMassProperties(primary, 1).volume : 0;
  const strictValid = primary ? checkBrep(primary, { strict: true }).valid : false;

  const quick = runKernelThroughputScalingSuite({ mode: 'quick' });
  const r500 = quick.holePlateRows[quick.holePlateRows.length - 1];

  const label =
    cfg.scene === 'hole-plate-64'
      ? '64-Hole Manifold Plate (134 faces)'
      : cfg.scene === 'fillet-housing-12'
        ? '12-Edge Box Fillet Housing'
        : 'D366 48-Side Ellipse Manifold';

  return {
    scene: cfg.scene,
    label,
    qualified: ev.ok && strictValid && quick.allCoreChecksValid && quick.hundredFaceBoolean.passedTarget,
    evalMs,
    faceCount,
    edgeCount,
    volumeMM3,
    strictValid,
    quick100FaceBoolMs: quick.hundredFaceBoolean.ms,
    quick100FaceBoolPassed: quick.hundredFaceBoolean.passedTarget,
    quick500HoleFaces: r500.faces,
    quick500HoleMs: r500.ms,
    quickChainSlope: quick.booleanChainSlope,
    increment3Verdict: `Rejected (${INCREMENT3_CLOSEST_POINT_VERDICT.candidates.length} A/B trials had shape DIFF; 100% bit-identical kept)`,
  };
}

/**
 * Run the full 2,000-hole (4,006-face) throughput scaling suite non-mutating from CAD Studio (#18).
 */
export function runStudioThroughputFullSuite(doc: StudioDoc): StudioThroughputFullSuiteResult {
  const before = JSON.stringify(doc);
  const report = runKernelThroughputScalingSuite({ mode: 'full' });
  return {
    report,
    docIntact: JSON.stringify(doc) === before,
  };
}

export { KERNEL_THROUGHPUT_TARGETS };
