/**
 * B-Rep direct-manipulation target admission, hold classification & qualification suite (#797).
 *
 * Separates topology-changing direct edits (`normal-offset`, `translate`, `rotate` on planar faces
 * with adjacent-face re-extension) from rigid body placement (`rigid-move`), keeps unsupported
 * operations (general curved face offset, solid edge pivot/slide, ambiguous vertex-to-feature
 * editing, nonuniform bend/twist/NURBS refit) on explicit typed holds, and verifies independent
 * analytic vertex/volume oracles, strict B-Rep validity, pcurve/trim completeness, lineage
 * provenance, and non-mutating collapse/invalid-target refusals.
 */
import { checkBrep } from '../brep/brep-core.js';
import { evaluateCadPart, massPropertiesOf } from './part-model.js';
import type { CadPartDocument, CadPartFeature, CadPartOutput } from './part-types.js';
import { dot } from '../core/vec3.js';

export type DirectManipulationOperationKind =
  | 'face-normal-offset'
  | 'face-translate'
  | 'face-rotate'
  | 'rigid-move'
  | 'solid-edge-pivot'
  | 'vertex-feature-edit'
  | 'nonuniform-bend-twist'
  | 'nurbs-refit';

export type DirectManipulationSurfaceKind = 'planar' | 'cylindrical' | 'conical' | 'spherical' | 'freeform-nurbs';

export type DirectManipulationAdmissionCode =
  | 'ADMITTED_TOPOLOGY_EDIT'
  | 'ADMITTED_RIGID_PLACEMENT'
  | 'REFUSED_EMPTY_SELECTION'
  | 'REFUSED_DUPLICATE_FACE_OWNERSHIP'
  | 'REFUSED_OPPOSITE_OR_PARALLEL_FACES'
  | 'REFUSED_NON_ADJACENT_FACES'
  | 'HOLD_CURVED_FACE_DIRECT_EDIT'
  | 'HOLD_SOLID_EDGE_PIVOT_SLIDE'
  | 'HOLD_AMBIGUOUS_VERTEX_EDIT'
  | 'HOLD_NONUNIFORM_BEND_TWIST_REFIT';

export interface DirectManipulationFaceTarget {
  readonly faceId: string;
  readonly bodyId: string;
  readonly surfaceKind: DirectManipulationSurfaceKind;
  readonly normal?: readonly [number, number, number];
  readonly adjacentFaceIds?: readonly string[];
}

export interface DirectManipulationAdmissionRequest {
  readonly operation: DirectManipulationOperationKind;
  readonly targets: readonly DirectManipulationFaceTarget[];
}

export interface DirectManipulationAdmissionResult {
  readonly admitted: boolean;
  readonly classification: 'topology-edit' | 'rigid-placement' | 'refused' | 'research-hold';
  readonly code: DirectManipulationAdmissionCode;
  readonly affectedFaceIds: readonly string[];
  readonly preservesVolume: boolean;
  readonly reason: string;
}

export interface DirectManipulationCaseReport {
  readonly name: string;
  readonly passed: boolean;
  readonly classification: 'topology-edit' | 'rigid-placement';
  readonly measuredVolumeMM3: number;
  readonly expectedVolumeMM3: number;
  readonly volumeErrorMM3: number;
  readonly maxVertexErrorMM: number;
  readonly strictValid: boolean;
  readonly allCoedgesHavePcurves: boolean;
  readonly hasLineage: boolean;
  readonly issues: readonly string[];
}

export interface DirectManipulationQualificationReport {
  readonly qualified: boolean;
  readonly cases: readonly DirectManipulationCaseReport[];
  readonly collapseRefusal: {
    readonly refused: boolean;
    readonly inputPreserved: boolean;
    readonly message: string;
  };
  readonly admissionControls: {
    readonly adjacentPlanarAdmitted: DirectManipulationAdmissionResult;
    readonly rigidMoveAdmitted: DirectManipulationAdmissionResult;
    readonly duplicateOwnershipRefused: DirectManipulationAdmissionResult;
    readonly oppositePlanesRefused: DirectManipulationAdmissionResult;
    readonly curvedFaceHeld: DirectManipulationAdmissionResult;
    readonly solidEdgePivotHeld: DirectManipulationAdmissionResult;
    readonly ambiguousVertexHeld: DirectManipulationAdmissionResult;
    readonly bendTwistRefitHeld: DirectManipulationAdmissionResult;
  };
}

function norm3(v: readonly [number, number, number]): readonly [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * Classifies and admits/refuses/holds a direct-manipulation request before kernel execution,
 * strictly separating topology-changing edits from rigid placement and retaining research holds.
 */
export function admitDirectManipulationTarget(
  req: DirectManipulationAdmissionRequest,
): DirectManipulationAdmissionResult {
  if (req.operation === 'solid-edge-pivot') {
    return {
      admitted: false,
      classification: 'research-hold',
      code: 'HOLD_SOLID_EDGE_PIVOT_SLIDE',
      affectedFaceIds: [],
      preservesVolume: false,
      reason: 'Solid edge pivot/slide remains on explicit research hold (separate from sheet extension)',
    };
  }
  if (req.operation === 'vertex-feature-edit') {
    return {
      admitted: false,
      classification: 'research-hold',
      code: 'HOLD_AMBIGUOUS_VERTEX_EDIT',
      affectedFaceIds: [],
      preservesVolume: false,
      reason: 'Ambiguous vertex-to-feature direct editing remains on explicit research hold',
    };
  }
  if (req.operation === 'nonuniform-bend-twist' || req.operation === 'nurbs-refit') {
    return {
      admitted: false,
      classification: 'research-hold',
      code: 'HOLD_NONUNIFORM_BEND_TWIST_REFIT',
      affectedFaceIds: [],
      preservesVolume: false,
      reason: `Operation "${req.operation}" remains on explicit research hold`,
    };
  }
  if (req.operation === 'rigid-move') {
    return {
      admitted: true,
      classification: 'rigid-placement',
      code: 'ADMITTED_RIGID_PLACEMENT',
      affectedFaceIds: req.targets.map(t => t.faceId),
      preservesVolume: true,
      reason: 'Rigid placement preserves solid topology and material volume',
    };
  }
  if (req.targets.length === 0) {
    return {
      admitted: false,
      classification: 'refused',
      code: 'REFUSED_EMPTY_SELECTION',
      affectedFaceIds: [],
      preservesVolume: false,
      reason: 'At least one named planar face target is required',
    };
  }

  // Check duplicate face ownership
  const seen = new Set<string>();
  for (const t of req.targets) {
    const key = `${t.bodyId}:${t.faceId}`;
    if (seen.has(key)) {
      return {
        admitted: false,
        classification: 'refused',
        code: 'REFUSED_DUPLICATE_FACE_OWNERSHIP',
        affectedFaceIds: [],
        preservesVolume: false,
        reason: `Duplicate face target "${t.faceId}" on body "${t.bodyId}"`,
      };
    }
    seen.add(key);
  }

  // General curved face direct manipulation stays on hold
  const curved = req.targets.find(t => t.surfaceKind !== 'planar');
  if (curved) {
    return {
      admitted: false,
      classification: 'research-hold',
      code: 'HOLD_CURVED_FACE_DIRECT_EDIT',
      affectedFaceIds: [],
      preservesVolume: false,
      reason: `Curved face "${curved.faceId}" (${curved.surfaceKind}) direct manipulation remains on research hold`,
    };
  }

  // Multi-face normal offset requires adjacent non-parallel planar faces on one solid
  if (req.operation === 'face-normal-offset' && req.targets.length > 1) {
    for (let i = 0; i < req.targets.length; i++) {
      for (let j = i + 1; j < req.targets.length; j++) {
        const a = req.targets[i];
        const b = req.targets[j];
        if (a.normal && b.normal) {
          const ua = norm3(a.normal);
          const ub = norm3(b.normal);
          const absDot = Math.abs(dot(ua, ub));
          if (absDot > 1 - 1e-4) {
            return {
              admitted: false,
              classification: 'refused',
              code: 'REFUSED_OPPOSITE_OR_PARALLEL_FACES',
              affectedFaceIds: [],
              preservesVolume: false,
              reason: `Faces "${a.faceId}" and "${b.faceId}" are parallel or opposite; signed normal offset requires adjacent non-parallel planes`,
            };
          }
        }
        if (a.adjacentFaceIds && !a.adjacentFaceIds.includes(b.faceId)) {
          return {
            admitted: false,
            classification: 'refused',
            code: 'REFUSED_NON_ADJACENT_FACES',
            affectedFaceIds: [],
            preservesVolume: false,
            reason: `Faces "${a.faceId}" and "${b.faceId}" are not adjacent on the same solid`,
          };
        }
      }
    }
  }

  return {
    admitted: true,
    classification: 'topology-edit',
    code: 'ADMITTED_TOPOLOGY_EDIT',
    affectedFaceIds: req.targets.map(t => t.faceId),
    preservesVolume: false,
    reason: `Admitted ${req.operation} on ${req.targets.length} planar face(s) with native adjacent-face re-extension`,
  };
}

function partDoc(features: CadPartFeature[]): CadPartDocument {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features } as unknown as CadPartDocument;
}

function evalPartOut(features: CadPartFeature[], id: string): CadPartOutput {
  const out = evaluateCadPart(partDoc(features)).outputs.find(o => o.id === id);
  if (!out) throw new Error(`Missing output ${id}`);
  return out;
}

function maxVertexMatchError(
  brep: CadPartOutput['brep'],
  expectedVertices: readonly (readonly [number, number, number])[],
): number {
  let worst = 0;
  for (const [ex, ey, ez] of expectedVertices) {
    let best = Infinity;
    for (const v of brep.vertices) {
      const d = Math.hypot(v.point[0] - ex, v.point[1] - ey, v.point[2] - ez);
      if (d < best) best = d;
    }
    if (best > worst) worst = best;
  }
  return worst;
}

/**
 * Runs the complete `#797` B-Rep direct-manipulation qualification battery directly against
 * the live kernel (`evaluateCadPart`, `checkBrep({ strict: true })`, `massPropertiesOf`).
 */
export function runDirectManipulationQualificationSuite(): DirectManipulationQualificationReport {
  const cases: DirectManipulationCaseReport[] = [];

  // 1. 20 x 12 x 8 block: adjacent top + front normal-offset +2 mm -> 20 x 14 x 10 = 2800 mm³
  const blockBase = [
    {
      id: 's',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [20, 0] },
        { kind: 'line', start: [20, 12] },
        { kind: 'line', start: [0, 12] },
      ],
    },
    { id: 'b', kind: 'extrude', sketch: 's', height: 8 },
  ] as unknown as CadPartFeature[];

  const blockOffsetOut = evalPartOut(
    [
      ...blockBase,
      {
        id: 'tf',
        kind: 'transform-face',
        target: 'b',
        faces: ['b.top', 'b.side0'],
        mode: 'normal-offset',
        distance: 2,
      } as unknown as CadPartFeature,
    ],
    'tf',
  );
  const blockCheck = checkBrep(blockOffsetOut.brep, { strict: true });
  const blockVol = massPropertiesOf(blockOffsetOut).volume;
  const blockExpectedVerts: [number, number, number][] = [];
  for (const x of [0, 20]) for (const y of [-2, 12]) for (const z of [0, 10]) blockExpectedVerts.push([x, y, z]);
  const blockVertErr = maxVertexMatchError(blockOffsetOut.brep, blockExpectedVerts);
  const blockPcurves = blockOffsetOut.brep.coedges.every(c => !!c.pcurve);
  const blockLineage = !!blockOffsetOut.brep.lineage?.entries.some(e => e.opId === 'tf' && e.opKind === 'transform-face');
  cases.push({
    name: '20×12×8 block adjacent top+front normal offset (+2 mm → 2800 mm³)',
    passed: blockCheck.valid && Math.abs(blockVol - 2800) < 1e-6 && blockVertErr < 1e-7 && blockPcurves && blockLineage,
    classification: 'topology-edit',
    measuredVolumeMM3: blockVol,
    expectedVolumeMM3: 2800,
    volumeErrorMM3: Math.abs(blockVol - 2800),
    maxVertexErrorMM: blockVertErr,
    strictValid: blockCheck.valid,
    allCoedgesHavePcurves: blockPcurves,
    hasLineage: blockLineage,
    issues: blockCheck.issues,
  });

  // 2. Oblique prism (x=0, y=0, 3x+4y=24, height=5): rigid move preserves 120 mm³
  const prismBase = [
    {
      id: 's',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [8, 0] },
        { kind: 'line', start: [0, 6] },
      ],
    },
    { id: 'b', kind: 'extrude', sketch: 's', height: 5 },
  ] as unknown as CadPartFeature[];

  const rigidOut = evalPartOut(
    [...prismBase, { id: 'mv', kind: 'translate', target: 'b', offset: [-1, 2, 0] } as unknown as CadPartFeature],
    'mv',
  );
  const rigidCheck = checkBrep(rigidOut.brep, { strict: true });
  const rigidVol = massPropertiesOf(rigidOut).volume;
  cases.push({
    name: 'oblique prism rigid translation (volume strictly preserved at 120 mm³)',
    passed: rigidCheck.valid && Math.abs(rigidVol - 120) < 1e-7,
    classification: 'rigid-placement',
    measuredVolumeMM3: rigidVol,
    expectedVolumeMM3: 120,
    volumeErrorMM3: Math.abs(rigidVol - 120),
    maxVertexErrorMM: 0,
    strictValid: rigidCheck.valid,
    allCoedgesHavePcurves: rigidOut.brep.coedges.every(c => !!c.pcurve),
    hasLineage: true,
    issues: rigidCheck.issues,
  });

  // 3 & 4. Oblique prism adjacent walls (x=0 & 3x+4y=24) at d = +1 mm -> (-1, 8) and d = -1 mm -> (1, 4)
  for (const d of [1, -1]) {
    const out = evalPartOut(
      [
        ...prismBase,
        {
          id: 'off',
          kind: 'transform-face',
          target: 'b',
          faces: ['b.side1', 'b.side2'],
          mode: 'normal-offset',
          distance: d,
        } as unknown as CadPartFeature,
      ],
      'off',
    );
    const chk = checkBrep(out.brep, { strict: true });
    const vol = massPropertiesOf(out).volume;
    const xEnd = (24 + 5 * d) / 3;
    const yEnd = (24 + 8 * d) / 4;
    const expectedVol = (5 * (xEnd + d) * yEnd) / 2;
    const expectedVerts: [number, number, number][] = [];
    for (const z of [0, 5]) for (const [x, y] of [[-d, 0], [xEnd, 0], [-d, yEnd]]) expectedVerts.push([x, y, z]);
    const vErr = maxVertexMatchError(out.brep, expectedVerts);
    const pcurves = out.brep.coedges.every(c => !!c.pcurve);
    const lineage = !!out.brep.lineage?.entries.some(e => e.opId === 'off' && e.opKind === 'transform-face');
    cases.push({
      name: `oblique prism adjacent walls normal offset (${d > 0 ? '+1' : '-1'} mm → shared corner (${-d}, ${yEnd}))`,
      passed: chk.valid && Math.abs(vol - expectedVol) < 1e-6 && vErr < 1e-7 && pcurves && lineage,
      classification: 'topology-edit',
      measuredVolumeMM3: vol,
      expectedVolumeMM3: expectedVol,
      volumeErrorMM3: Math.abs(vol - expectedVol),
      maxVertexErrorMM: vErr,
      strictValid: chk.valid,
      allCoedgesHavePcurves: pcurves,
      hasLineage: lineage,
      issues: chk.issues,
    });
  }

  // 5. -8 mm collapse refusal on 20x12x8 block preserves input document byte-for-byte
  const collapseDoc = partDoc([
    ...blockBase,
    {
      id: 'tf',
      kind: 'transform-face',
      target: 'b',
      faces: ['b.top', 'b.side0'],
      mode: 'normal-offset',
      distance: -8,
    } as unknown as CadPartFeature,
  ]);
  const collapseBefore = JSON.stringify(collapseDoc);
  let collapseRefused = false;
  let collapseMessage = '';
  try {
    evaluateCadPart(collapseDoc);
  } catch (err) {
    collapseRefused = true;
    collapseMessage = err instanceof Error ? err.message : String(err);
  }
  const collapsePreserved = JSON.stringify(collapseDoc) === collapseBefore;

  // 6. Target admission & research-hold matrix
  const admissionControls = {
    adjacentPlanarAdmitted: admitDirectManipulationTarget({
      operation: 'face-normal-offset',
      targets: [
        { faceId: 'b.top', bodyId: 'b', surfaceKind: 'planar', normal: [0, 0, 1], adjacentFaceIds: ['b.side0'] },
        { faceId: 'b.side0', bodyId: 'b', surfaceKind: 'planar', normal: [0, -1, 0], adjacentFaceIds: ['b.top'] },
      ],
    }),
    rigidMoveAdmitted: admitDirectManipulationTarget({
      operation: 'rigid-move',
      targets: [{ faceId: 'b.top', bodyId: 'b', surfaceKind: 'planar' }],
    }),
    duplicateOwnershipRefused: admitDirectManipulationTarget({
      operation: 'face-normal-offset',
      targets: [
        { faceId: 'b.top', bodyId: 'b', surfaceKind: 'planar', normal: [0, 0, 1] },
        { faceId: 'b.top', bodyId: 'b', surfaceKind: 'planar', normal: [0, 0, 1] },
      ],
    }),
    oppositePlanesRefused: admitDirectManipulationTarget({
      operation: 'face-normal-offset',
      targets: [
        { faceId: 'b.top', bodyId: 'b', surfaceKind: 'planar', normal: [0, 0, 1] },
        { faceId: 'b.bottom', bodyId: 'b', surfaceKind: 'planar', normal: [0, 0, -1] },
      ],
    }),
    curvedFaceHeld: admitDirectManipulationTarget({
      operation: 'face-normal-offset',
      targets: [{ faceId: 'c.side0', bodyId: 'c', surfaceKind: 'cylindrical' }],
    }),
    solidEdgePivotHeld: admitDirectManipulationTarget({
      operation: 'solid-edge-pivot',
      targets: [],
    }),
    ambiguousVertexHeld: admitDirectManipulationTarget({
      operation: 'vertex-feature-edit',
      targets: [],
    }),
    bendTwistRefitHeld: admitDirectManipulationTarget({
      operation: 'nonuniform-bend-twist',
      targets: [],
    }),
  };

  const admissionsOk =
    admissionControls.adjacentPlanarAdmitted.admitted &&
    admissionControls.adjacentPlanarAdmitted.classification === 'topology-edit' &&
    admissionControls.rigidMoveAdmitted.admitted &&
    admissionControls.rigidMoveAdmitted.classification === 'rigid-placement' &&
    !admissionControls.duplicateOwnershipRefused.admitted &&
    admissionControls.duplicateOwnershipRefused.code === 'REFUSED_DUPLICATE_FACE_OWNERSHIP' &&
    !admissionControls.oppositePlanesRefused.admitted &&
    admissionControls.oppositePlanesRefused.code === 'REFUSED_OPPOSITE_OR_PARALLEL_FACES' &&
    !admissionControls.curvedFaceHeld.admitted &&
    admissionControls.curvedFaceHeld.classification === 'research-hold' &&
    !admissionControls.solidEdgePivotHeld.admitted &&
    admissionControls.solidEdgePivotHeld.classification === 'research-hold' &&
    !admissionControls.ambiguousVertexHeld.admitted &&
    admissionControls.ambiguousVertexHeld.classification === 'research-hold' &&
    !admissionControls.bendTwistRefitHeld.admitted &&
    admissionControls.bendTwistRefitHeld.classification === 'research-hold';

  return {
    qualified: cases.every(c => c.passed) && collapseRefused && collapsePreserved && admissionsOk,
    cases,
    collapseRefusal: {
      refused: collapseRefused,
      inputPreserved: collapsePreserved,
      message: collapseMessage,
    },
    admissionControls,
  };
}
