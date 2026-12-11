/**
 * Studio B-Rep Direct Manipulation Qualification & Interactive Scenes (#797).
 *
 * Exposes real 3D `StudioDoc` fixtures for:
 * - `block-adjacent-offset`: 20×12×8 mm block with signed normal-offset on adjacent top + front planes (+2 mm -> 2800 mm³, -2 mm -> 1200 mm³, rigid move -> 1920 mm³)
 * - `oblique-prism-reextend`: triangular prism with walls x=0 and 3x+4y=24, height 5 mm (+1 mm -> corner (-1, 8), 213.33 mm³; -1 mm -> corner (1, 4), 53.33 mm³; rigid move -> 120 mm³)
 * - Non-mutating collapse (`-8 mm`) & hold-matrix probe (`runStudioDirectManipAudit`).
 */
import {
  brepMassProperties,
  checkBrep,
  runDirectManipulationQualificationSuite,
  type DirectManipulationQualificationReport,
} from '@barocss/cad';
import type { BodyRef, ModelNode, StudioDoc } from '../doc/types';
import { evaluateDoc, partBreps } from '../engine/evaluate';
import { canonicalOf } from '../util/revision';

export type DirectManipSceneKind = 'block-adjacent-offset' | 'oblique-prism-reextend';
export type DirectManipEditMode = 'normal-offset' | 'rigid-move';

export interface StudioDirectManipConfig {
  readonly scene: DirectManipSceneKind;
  readonly mode: DirectManipEditMode;
  readonly distanceMM: number;
}

export interface StudioDirectManipReadout {
  readonly config: StudioDirectManipConfig;
  readonly label: string;
  readonly classification: 'topology-edit' | 'rigid-placement';
  readonly strictValid: boolean;
  readonly allCoedgesHavePcurves: boolean;
  readonly hasLineage: boolean;
  readonly measuredVolumeMM3: number;
  readonly expectedVolumeMM3: number;
  readonly volumeErrorMM3: number;
  readonly sharedCornerXY?: readonly [number, number];
  readonly qualified: boolean;
  readonly kernelReport: DirectManipulationQualificationReport;
}

export interface StudioDirectManipAuditResult {
  readonly collapseRefused: boolean;
  readonly docPreserved: boolean;
  readonly heldCount: number;
  readonly summary: string;
}

const ref = (node: number): BodyRef => ({ node, side: 'solid' });

/** Builds an interactive `#797` B-Rep direct-manipulation `StudioDoc`. */
export function buildDirectManipDemoDoc(
  config: StudioDirectManipConfig = { scene: 'oblique-prism-reextend', mode: 'normal-offset', distanceMM: 1 },
): StudioDoc {
  const params: Record<string, number> = {
    directManipDemo: 1,
    directManipScene: config.scene === 'oblique-prism-reextend' ? 1 : 0,
    directManipRigid: config.mode === 'rigid-move' ? 1 : 0,
    directManipDist: config.distanceMM,
  };

  if (config.scene === 'block-adjacent-offset') {
    const baseNodes: ModelNode[] = [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 12] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 8 },
    ];
    const editNode: ModelNode =
      config.mode === 'rigid-move'
        ? { id: 'n2', kind: 'translate', parent: ref(1), offset: [4, -2, 3] }
        : {
            id: 'n2',
            kind: 'transform-face',
            parent: ref(1),
            faces: ['n1.top', 'n1.side0'],
            mode: 'normal-offset',
            distance: config.distanceMM,
          };
    return {
      format: 'barocss-cad-model',
      schema: 3,
      nextId: 3,
      units: 'mm',
      parameters: params,
      nodes: [...baseNodes, editNode],
      outputs: { b2: ref(2) },
    };
  }

  // oblique-prism-reextend: walls x=0, y=0, 3x+4y=24, height=5
  const prismBase: ModelNode[] = [
    {
      id: 'n0',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [8, 0] },
        { kind: 'line', start: [0, 6] },
      ],
    },
    { id: 'n1', kind: 'extrude', sketch: 0, height: 5 },
  ];
  const editNode: ModelNode =
    config.mode === 'rigid-move'
      ? { id: 'n2', kind: 'translate', parent: ref(1), offset: [-1, 2, 0] }
      : {
          id: 'n2',
          kind: 'transform-face',
          parent: ref(1),
          faces: ['n1.side1', 'n1.side2'],
          mode: 'normal-offset',
          distance: config.distanceMM,
        };
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 3,
    units: 'mm',
    parameters: params,
    nodes: [...prismBase, editNode],
    outputs: { b2: ref(2) },
  };
}

/** Reads the `#797` demo config from `doc.parameters`, or null if not enabled. */
export function readDirectManipDemoConfig(doc: StudioDoc): StudioDirectManipConfig | null {
  if (doc.parameters.directManipDemo !== 1) return null;
  return {
    scene: doc.parameters.directManipScene === 1 ? 'oblique-prism-reextend' : 'block-adjacent-offset',
    mode: doc.parameters.directManipRigid === 1 ? 'rigid-move' : 'normal-offset',
    distanceMM: doc.parameters.directManipDist ?? 1,
  };
}

/** Qualifies the active `#797` Studio scene against exact analytic volume & vertex oracles. */
export function qualifyStudioDirectManipDoc(doc: StudioDoc): StudioDirectManipReadout | null {
  const config = readDirectManipDemoConfig(doc);
  if (!config) return null;

  const kernelReport = runDirectManipulationQualificationSuite();
  const classification = config.mode === 'rigid-move' ? 'rigid-placement' : 'topology-edit';

  let label = '';
  let expectedVolumeMM3 = 0;
  if (config.scene === 'block-adjacent-offset') {
    const d = config.distanceMM;
    label =
      config.mode === 'rigid-move'
        ? '20×12×8 Block · Rigid Move (Volume Invariant)'
        : `20×12×8 Block · Top+Front Normal Offset (${d >= 0 ? '+' : ''}${d} mm)`;
    expectedVolumeMM3 = config.mode === 'rigid-move' ? 1920 : 20 * (12 + d) * (8 + d);
  } else {
    const d = config.distanceMM;
    label =
      config.mode === 'rigid-move'
        ? 'Oblique Prism · Rigid Move (Volume Invariant)'
        : `Oblique Prism · x=0 & 3x+4y=24 Offset (${d >= 0 ? '+' : ''}${d} mm)`;
    if (config.mode === 'rigid-move') {
      expectedVolumeMM3 = 120;
    } else {
      const xEnd = (24 + 5 * d) / 3;
      const yEnd = (24 + 8 * d) / 4;
      expectedVolumeMM3 = (5 * (xEnd + d) * yEnd) / 2;
    }
  }

  const brepEntries = partBreps(doc);
  const brep = brepEntries[0]?.brep;
  if (!brep) {
    return {
      config,
      label,
      classification,
      strictValid: false,
      allCoedgesHavePcurves: false,
      hasLineage: false,
      measuredVolumeMM3: 0,
      expectedVolumeMM3,
      volumeErrorMM3: expectedVolumeMM3,
      qualified: false,
      kernelReport,
    };
  }

  const chk = checkBrep(brep, { strict: true });
  const measuredVolumeMM3 = brepMassProperties(brep, 1).volume;
  const volumeErrorMM3 = Math.abs(measuredVolumeMM3 - expectedVolumeMM3);
  const allCoedgesHavePcurves = brep.coedges.every(c => !!c.pcurve);
  const hasLineage =
    config.mode === 'rigid-move' ||
    !!brep.lineage?.entries.some(e => e.opKind === 'transform-face');

  let sharedCornerXY: readonly [number, number] | undefined;
  if (config.scene === 'oblique-prism-reextend') {
    const topCorner = brep.vertices.reduce((best, v) => (v.point[1] > best.point[1] ? v : best));
    sharedCornerXY = [topCorner.point[0], topCorner.point[1]];
  }

  return {
    config,
    label,
    classification,
    strictValid: chk.valid,
    allCoedgesHavePcurves,
    hasLineage,
    measuredVolumeMM3,
    expectedVolumeMM3,
    volumeErrorMM3,
    sharedCornerXY,
    qualified: chk.valid && allCoedgesHavePcurves && hasLineage && volumeErrorMM3 < 1e-4 && kernelReport.qualified,
    kernelReport,
  };
}

/**
 * Probes `-8 mm` collapse refusal and the `#797` target admission / research-hold matrix
 * without mutating `activeDoc`.
 */
export function runStudioDirectManipAudit(activeDoc: StudioDoc): StudioDirectManipAuditResult {
  const before = canonicalOf(activeDoc);
  const collapseDoc = buildDirectManipDemoDoc({
    scene: 'block-adjacent-offset',
    mode: 'normal-offset',
    distanceMM: -8,
  });
  const ev = evaluateDoc(collapseDoc, 1);
  const collapseRefused = !ev.ok;
  const docPreserved = canonicalOf(activeDoc) === before;
  const report = runDirectManipulationQualificationSuite();
  const holds = [
    report.admissionControls.curvedFaceHeld,
    report.admissionControls.solidEdgePivotHeld,
    report.admissionControls.ambiguousVertexHeld,
    report.admissionControls.bendTwistRefitHeld,
  ].filter(h => !h.admitted && h.classification === 'research-hold').length;

  return {
    collapseRefused,
    docPreserved,
    heldCount: holds,
    summary: `Collapse -8mm refused: ${collapseRefused ? 'YES' : 'NO'} · Holds enforced: ${holds}/4 (curved/edge/vertex/refit) · Doc intact: ${docPreserved ? 'YES' : 'NO'}`,
  };
}
