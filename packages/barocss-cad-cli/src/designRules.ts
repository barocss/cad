// StudioDoc assembly design-rules validator bridge (#4841).
// Integrates real B-Rep geometry (DBG disassembly/interlock, BVH clearance matrix,
// 1D worst-case tolerance stackup, BVH fastener tool-access cone raycasting),
// real mate/DOF solver diagnostics (under-constrained, axial retention, loops/over-constraint),
// and sequential multi-step state carryover evaluation into `check`, CLI, and MCP.

import {
  evaluateAssemblyDesignRules,
  validateDesignRules,
  type AssemblyRuleComponent,
  type AssemblyTolerancePairSpec,
  type ConstraintPartEvidence,
  type DesignRuleCheckResult,
  type DesignRulesInput,
  type DesignRuleStatus,
  type DesignRuleVerdict,
  type FastenerAccessEvidence,
  type FastenerToolAccessSpec,
  type ProcessSequenceEvidence,
  type StateCarryoverEvaluationReport,
} from '@barocss/cad-cae';
import {
  assemblyRuntime,
  LOOP_REASON,
  type Mate,
  type MateFace,
  type Solved,
} from '@barocss/cad-model/assembly';
import type { PartInstance, StudioDoc } from '@barocss/cad-model/engine/doc';
import { snapshotOf } from '@barocss/cad-model/engine/evaluate';
import { matMul, rotationMatrix } from '@barocss/cad-model/engine/placement';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { roundNum } from './refusal.ts';

type MutMat3 = [number, number, number, number, number, number, number, number, number];
type MutVec3 = [number, number, number];
const IDENTITY_MAT3: MutMat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export interface DocDesignRulesOptions {
  /** Per-pair worst-case tolerance specs (uses measured BVH nominal clearances when `nominalClearanceMm` is omitted). */
  readonly tolerancePairs?: readonly AssemblyTolerancePairSpec[];
  /** Uniform worst-case tolerance stackup half-band (mm, >= 0) applied to all non-ignored assembly pairs when `tolerancePairs` is omitted. */
  readonly defaultToleranceStackMm?: number;
  /** Fastener/tool clearance raycast specifications in world mm. */
  readonly fasteners?: readonly FastenerToolAccessSpec[];
  /** Optional precomputed fastener access results (merged with raycast specs). */
  readonly fastenerEvidence?: readonly FastenerAccessEvidence[];
  /** Ordered multi-step process sequence for residual state carryover verification. */
  readonly processSequence?: ProcessSequenceEvidence;
  /** Explicit stationary anchor component ID for disassembly planning (defaults to grounded/base/largest body). */
  readonly baseComponentId?: string;
  /** Sliding clearance shrink epsilon for DBG disassembly planning (mm, default 0.05). */
  readonly slidingToleranceMM?: number;
  /** Minimum gap threshold for clearance matrix reporting (mm, default 0.5). */
  readonly minClearanceMM?: number;
  /** Intentionally mated/fastened pairs excluded from clearance matrix checks. */
  readonly ignoreClearancePairs?: readonly (readonly [string, string])[];
  /** Part IDs intentionally allowed free kinematic DOF (e.g. hinges, sliders). */
  readonly allowedFreeDofParts?: readonly string[];
  /** Optional pure precomputed evidence override (bypasses StudioDoc extraction when supplied). */
  readonly evidenceOverride?: DesignRulesInput;
}

export interface DocDesignRulesAssemblySummary {
  readonly componentIds: readonly string[];
  readonly instanceCount: number;
  readonly mateCount: number;
  readonly mateProblemCount: number;
  readonly baseComponentId: string | null;
  readonly fullyDisassemblable: boolean | null;
  readonly assemblyOrder: readonly string[];
  readonly interlockedIds: readonly string[];
  readonly clashCount: number;
  readonly globalMinClearanceMM: number | null;
}

export interface DocDesignRulesReport {
  readonly schema: 'barocss-cad-design-rules';
  readonly version: 1;
  readonly ok: boolean;
  readonly revision: string;
  readonly digest: string;
  readonly overallStatus: DesignRuleStatus;
  readonly overallVerdict: DesignRuleVerdict;
  readonly passCount: number;
  readonly failCount: number;
  readonly unknownCount: number;
  readonly unverifiedCount: number;
  readonly checks: readonly DesignRuleCheckResult[];
  readonly stepCarryover?: StateCarryoverEvaluationReport;
  readonly assemblySummary: DocDesignRulesAssemblySummary;
}

function hostPartId(partPath: string): string {
  const idx = partPath.indexOf('/');
  return idx >= 0 ? partPath.slice(0, idx) : partPath;
}

function applyMat3(m: MutMat3, v: readonly [number, number, number]): MutVec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function len3(a: readonly [number, number, number]): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function unit3(a: readonly [number, number, number]): [number, number, number] {
  const l = len3(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
}

function pointToLineDistance(
  p: readonly [number, number, number],
  linePt: readonly [number, number, number],
  lineDirUnit: readonly [number, number, number],
): number {
  const dx = p[0] - linePt[0];
  const dy = p[1] - linePt[1];
  const dz = p[2] - linePt[2];
  const proj = dx * lineDirUnit[0] + dy * lineDirUnit[1] + dz * lineDirUnit[2];
  const px = dx - proj * lineDirUnit[0];
  const py = dy - proj * lineDirUnit[1];
  const pz = dz - proj * lineDirUnit[2];
  return Math.hypot(px, py, pz);
}

function worldFaceDirection(
  doc: StudioDoc,
  partId: string,
  face: MateFace | undefined,
): { readonly dir: [number, number, number]; readonly point: [number, number, number] } | null {
  if (!face) return null;
  let R: MutMat3 = IDENTITY_MAT3;
  let t: MutVec3 = [0, 0, 0];
  if (partId !== 'base') {
    const inst = (doc.instances ?? []).find((i) => i.id === hostPartId(partId));
    if (inst) {
      R = rotationMatrix(inst.rotation) as MutMat3;
      t = [inst.position[0], inst.position[1], inst.position[2]];
    }
  }
  if (face.kind === 'plane') {
    const n = unit3(applyMat3(R, face.normal));
    const p = applyMat3(R, face.point);
    return { dir: n, point: [p[0] + t[0], p[1] + t[1], p[2] + t[2]] };
  }
  if (face.kind === 'cylinder' || face.kind === 'cone' || face.kind === 'circle' || face.kind === 'line') {
    const a = unit3(applyMat3(R, face.axis));
    const p = applyMat3(R, face.point);
    return { dir: a, point: [p[0] + t[0], p[1] + t[1], p[2] + t[2]] };
  }
  return null;
}

function collectWorldComponents(
  doc: StudioDoc,
  snapByRev: Map<string, ReturnType<typeof snapshotOf>>,
): AssemblyRuleComponent[] {
  const components: AssemblyRuleComponent[] = [];
  const getSnap = (d: StudioDoc): ReturnType<typeof snapshotOf> => {
    const rev = revisionOf(d);
    let snap = snapByRev.get(rev);
    if (!snap) {
      snap = snapshotOf(d);
      snapByRev.set(rev, snap);
    }
    return snap;
  };

  // Base part solids
  if (doc.nodes.length > 0) {
    const snap = getSnap(doc);
    let baseIdx = 0;
    for (const out of snap.outputs) {
      if (out.brep.bodies.some((b) => b.kind === 'solid') && out.brep.vertices.length > 0) {
        const id = baseIdx === 0 ? 'base' : `base:${out.id}`;
        baseIdx += 1;
        components.push({
          id,
          brep: out.brep,
          grounded: true,
        });
      }
    }
  }

  // Placed assembly instances (recursively traversing sub-assemblies with exact composed rigid frames)
  const collectInstance = (
    inst: PartInstance,
    idPrefix: string,
    parentR: MutMat3,
    parentT: MutVec3,
    inheritedGrounded: boolean,
  ) => {
    const localR = rotationMatrix(inst.rotation) as MutMat3;
    const worldR = matMul(parentR, localR) as MutMat3;
    const off = applyMat3(parentR, inst.position);
    const worldT: MutVec3 = [parentT[0] + off[0], parentT[1] + off[1], parentT[2] + off[2]];
    const isGrounded = inheritedGrounded || inst.grounded === true;

    if (inst.doc.nodes.length > 0) {
      const snap = getSnap(inst.doc);
      let solidIdx = 0;
      for (const out of snap.outputs) {
        if (out.brep.bodies.some((b) => b.kind === 'solid') && out.brep.vertices.length > 0) {
          const id = solidIdx === 0 ? idPrefix : `${idPrefix}:${out.id}`;
          solidIdx += 1;
          components.push({
            id,
            brep: out.brep,
            transform: { rotation: [...worldR], translation: [...worldT] },
            grounded: isGrounded,
          });
        }
      }
    }

    for (const child of inst.doc.instances ?? []) {
      if (child.hidden) continue;
      collectInstance(child, `${idPrefix}/${child.id}`, worldR, worldT, isGrounded);
    }
  };

  for (const inst of doc.instances ?? []) {
    if (inst.hidden) continue;
    collectInstance(inst, inst.id, IDENTITY_MAT3, [0, 0, 0], false);
  }

  return components;
}

function buildConstraintEvidence(
  doc: StudioDoc,
  solvedDoc: StudioDoc,
  solved: Solved | undefined,
  problems: readonly { readonly mate: string; readonly reason: string }[],
  allowedFreeDofParts: ReadonlySet<string>,
): ConstraintPartEvidence[] | undefined {
  const instances = (solvedDoc.instances ?? []).filter((i) => !i.hidden);
  const hasBase = solvedDoc.nodes.length > 0;
  if (instances.length === 0 && !hasBase) return undefined;

  const mates: readonly Mate[] = solvedDoc.mates ?? [];
  const tables = assemblyRuntime.tablesFor(solvedDoc);
  const mateById = new Map(mates.map((m) => [m.id, m]));

  // Map solver problems to moving part IDs and track already-recorded mate IDs to avoid double-counting
  const redundantReasonsByPart = new Map<string, string[]>();
  const recordedMateIds = new Set<string>();
  const addRedundant = (partId: string, reason: string, mateId?: string) => {
    if (mateId !== undefined) {
      if (recordedMateIds.has(mateId)) return;
      recordedMateIds.add(mateId);
    }
    let list = redundantReasonsByPart.get(partId);
    if (!list) {
      list = [];
      redundantReasonsByPart.set(partId, list);
    }
    list.push(reason);
  };

  for (const prob of problems) {
    const mate = mateById.get(prob.mate);
    const targetId = mate ? hostPartId(mate.b.part) : 'assembly';
    const isLoop = prob.reason.includes(LOOP_REASON);
    addRedundant(
      targetId,
      isLoop
        ? `closed_loop_mate:${prob.mate}(${prob.reason})`
        : `mate_conflict:${prob.mate}(${prob.reason})`,
      prob.mate,
    );
  }

  // Group mates by moving part `hostPartId(m.b.part)` to detect deterministic redundancies:
  // 1. Mates targeting a grounded instance as moving part
  // 2. Duplicate mates on identical face pairs
  // 3. Extra locating mates on a part locked by an active `fastened` / `lock` mate (order-independent!)
  // 4. Parallel same-axis planar (`coincident` / `distance`) mates on the same moving part
  // 5. Collinear duplicate `concentric` mates on the same moving part
  const matesByMoving = new Map<string, Mate[]>();
  for (const m of mates) {
    const bId = hostPartId(m.b.part);
    let list = matesByMoving.get(bId);
    if (!list) {
      list = [];
      matesByMoving.set(bId, list);
    }
    list.push(m);
  }

  const instById = new Map(instances.map((i) => [i.id, i]));
  for (const [partId, partMates] of matesByMoving) {
    const inst = instById.get(partId);
    if (inst?.grounded) {
      for (const m of partMates) {
        addRedundant(partId, `grounded_part_mated:${m.id}`, m.id);
      }
      continue;
    }

    // Pre-scan for the primary active (non-conflicting) rigid lock mate so order ([distance, lock] vs [lock, distance]) is invariant
    const primaryRigidMate =
      partMates.find(
        (m) => !recordedMateIds.has(m.id) && (m.kind === 'fastened' || m.kind === 'lock'),
      ) ?? null;

    const seenExact = new Set<string>();
    const planarNormals: Array<{ mateId: string; dir: [number, number, number] }> = [];
    const concentricAxes: Array<{
      mateId: string;
      dir: [number, number, number];
      point: [number, number, number];
    }> = [];

    for (const m of partMates) {
      if (recordedMateIds.has(m.id)) continue;

      const exactKey = `${m.kind}|${m.a.part}:${m.a.face}|${m.b.part}:${m.b.face}`;
      if (seenExact.has(exactKey)) {
        addRedundant(partId, `duplicate_mate:${m.id}`, m.id);
        continue;
      }
      seenExact.add(exactKey);

      if (m.kind === 'fastened' || m.kind === 'lock') {
        if (primaryRigidMate !== null && m.id !== primaryRigidMate.id) {
          addRedundant(
            partId,
            `duplicate_rigid_mate:${m.id}(already_locked_by=${primaryRigidMate.id})`,
            m.id,
          );
        }
        continue;
      }

      if (primaryRigidMate !== null) {
        addRedundant(
          partId,
          `redundant_with_rigid_mate:${m.id}(locked_by=${primaryRigidMate.id})`,
          m.id,
        );
        continue;
      }

      const fa = tables(m.a.part)?.[m.a.face];
      const worldA = worldFaceDirection(solvedDoc, m.a.part, fa);
      if (worldA && (m.kind === 'coincident' || m.kind === 'distance') && fa?.kind === 'plane') {
        const dupParallel = planarNormals.find(
          (prev) => Math.abs(dot3(prev.dir, worldA.dir)) > 0.999,
        );
        if (dupParallel) {
          addRedundant(
            partId,
            `redundant_parallel_planar_mate:${m.id}(parallel_to=${dupParallel.mateId})`,
            m.id,
          );
        } else {
          planarNormals.push({ mateId: m.id, dir: worldA.dir });
        }
      } else if (worldA && m.kind === 'concentric') {
        const dupAxis = concentricAxes.find(
          (prev) =>
            Math.abs(dot3(prev.dir, worldA.dir)) > 0.999
            && pointToLineDistance(worldA.point, prev.point, prev.dir) < 1e-3,
        );
        if (dupAxis) {
          addRedundant(
            partId,
            `redundant_collinear_concentric_mate:${m.id}(collinear_with=${dupAxis.mateId})`,
            m.id,
          );
        } else {
          concentricAxes.push({ mateId: m.id, dir: worldA.dir, point: worldA.point });
        }
      }
    }
  }

  const evidence: ConstraintPartEvidence[] = [];
  if (hasBase) {
    const reasons = redundantReasonsByPart.get('base') ?? [];
    evidence.push({
      partId: 'base',
      remainingDof: 0,
      axialRetained: true,
      turns: 0,
      slides: 0,
      grounded: true,
      redundantConstraints: reasons.length,
      redundantReasons: reasons,
    });
  }

  for (const inst of instances) {
    const reasons = redundantReasonsByPart.get(inst.id) ?? [];
    if (inst.grounded) {
      evidence.push({
        partId: inst.id,
        remainingDof: 0,
        axialRetained: true,
        turns: 0,
        slides: 0,
        grounded: true,
        redundantConstraints: reasons.length,
        redundantReasons: reasons,
      });
      continue;
    }

    const freedom = solved?.freedom[inst.id];
    const turns = freedom ? freedom.turns : 3;
    const slides = freedom ? freedom.slides : 3;
    const rawDof = turns + slides;
    const isIntentionalJoint = allowedFreeDofParts.has(inst.id);
    const remainingDof = isIntentionalJoint ? 0 : rawDof;
    const axialRetained = isIntentionalJoint ? true : slides === 0;

    evidence.push({
      partId: inst.id,
      remainingDof,
      axialRetained,
      turns,
      slides,
      grounded: false,
      redundantConstraints: reasons.length,
      redundantReasons: reasons,
    });
  }

  // Include any unattached solver problem targeting a missing/unresolved part
  for (const [partId, reasons] of redundantReasonsByPart) {
    if (partId !== 'base' && !instById.has(partId)) {
      evidence.push({
        partId,
        remainingDof: 0,
        axialRetained: true,
        redundantConstraints: reasons.length,
        redundantReasons: reasons,
      });
    }
  }

  return evidence;
}

/**
 * Evaluates all deterministic assembly design rules directly on a `StudioDoc`:
 * 1. Collision-free disassembly/assembly sequence & mutual interlock (`planExplodedAssembly`)
 * 2. Per-part constraint completeness (DOF + axial retention) & over-constraint / loops (`solveAssembly`)
 * 3. Worst-case tolerance interference (`analyzeAssemblyClearanceMatrix` + `analyzeToleranceStackUp1D`)
 * 4. Fastener / tool accessibility cone obstruction (BVH multi-ray probe)
 * 5. Sequential multi-step residual state carryover (when `processSequence` is provided)
 */
export function evaluateDocDesignRules(
  doc: StudioDoc,
  options: DocDesignRulesOptions = {},
): DocDesignRulesReport {
  const revision = revisionOf(doc);
  const digest = digestOf(doc);

  if (options.evidenceOverride) {
    const pure = validateDesignRules(options.evidenceOverride);
    return {
      schema: 'barocss-cad-design-rules',
      version: 1,
      ok: pure.overallStatus === 'PASS',
      revision,
      digest,
      overallStatus: pure.overallStatus,
      overallVerdict: pure.overallVerdict,
      passCount: pure.passCount,
      failCount: pure.failCount,
      unknownCount: pure.unknownCount,
      unverifiedCount: pure.unverifiedCount,
      checks: pure.checks,
      ...(pure.stepCarryover ? { stepCarryover: pure.stepCarryover } : {}),
      assemblySummary: {
        componentIds: [],
        instanceCount: doc.instances?.length ?? 0,
        mateCount: doc.mates?.length ?? 0,
        mateProblemCount: 0,
        baseComponentId: null,
        fullyDisassemblable: null,
        assemblyOrder: [],
        interlockedIds: [],
        clashCount: 0,
        globalMinClearanceMM: null,
      },
    };
  }

  const hasAssembly = (doc.instances?.length ?? 0) > 0 || (doc.mates?.length ?? 0) > 0;
  let solvedDoc = doc;
  let lastSolved: Solved | undefined;
  let mateProblems: Array<{ mate: string; reason: string }> = [];

  if (hasAssembly && (doc.instances?.length ?? 0) > 0) {
    const settled = assemblyRuntime.editCore.settleDoc(doc, (d) =>
      assemblyRuntime.matesCore.solveAssembly(
        d.instances!,
        d.mates ?? [],
        assemblyRuntime.tablesFor(d),
        doc.instances ?? [],
      ),
    );
    solvedDoc = settled.doc;
    lastSolved = settled.last;
    mateProblems = [
      ...(settled.last?.problems ?? []),
      ...settled.unsettled.map((patternId) => ({
        mate: patternId,
        reason: `Pattern "${patternId}" did not settle due to cyclic mates.`,
      })),
    ];
  }

  const snapByRev = new Map<string, ReturnType<typeof snapshotOf>>();
  const components = collectWorldComponents(solvedDoc, snapByRev);
  const allowedFreeDofParts = new Set(options.allowedFreeDofParts ?? []);
  const constraints = buildConstraintEvidence(
    doc,
    solvedDoc,
    lastSolved,
    mateProblems,
    allowedFreeDofParts,
  );

  const report = evaluateAssemblyDesignRules({
    components,
    constraints,
    ...(options.tolerancePairs ? { tolerancePairs: options.tolerancePairs } : {}),
    ...(options.defaultToleranceStackMm !== undefined
      ? { defaultToleranceStackMm: options.defaultToleranceStackMm }
      : {}),
    ...(options.fasteners !== undefined ? { fasteners: options.fasteners } : {}),
    ...(options.fastenerEvidence !== undefined
      ? { fastenerEvidence: options.fastenerEvidence }
      : {}),
    ...(options.processSequence !== undefined ? { processSequence: options.processSequence } : {}),
    disassemblyOptions: {
      ...(options.baseComponentId ? { baseComponentId: options.baseComponentId } : {}),
      ...(options.slidingToleranceMM !== undefined
        ? { slidingToleranceMM: options.slidingToleranceMM }
        : {}),
    },
    clearanceOptions: {
      ...(options.minClearanceMM !== undefined ? { minClearanceMM: options.minClearanceMM } : {}),
      ...(options.ignoreClearancePairs ? { ignorePairs: options.ignoreClearancePairs } : {}),
    },
  });

  return {
    schema: 'barocss-cad-design-rules',
    version: 1,
    ok: report.overallStatus === 'PASS',
    revision,
    digest,
    overallStatus: report.overallStatus,
    overallVerdict: report.overallVerdict,
    passCount: report.passCount,
    failCount: report.failCount,
    unknownCount: report.unknownCount,
    unverifiedCount: report.unverifiedCount,
    checks: report.checks,
    ...(report.stepCarryover ? { stepCarryover: report.stepCarryover } : {}),
    assemblySummary: {
      componentIds: report.componentIds,
      instanceCount: solvedDoc.instances?.length ?? 0,
      mateCount: solvedDoc.mates?.length ?? 0,
      mateProblemCount: mateProblems.length,
      baseComponentId: report.disassemblyPlan?.baseComponentId ?? null,
      fullyDisassemblable: report.disassemblyPlan?.fullyDisassemblable ?? null,
      assemblyOrder: report.disassemblyPlan?.assemblyOrder ?? [],
      interlockedIds: report.disassemblyPlan?.interlockedIds ?? [],
      clashCount: report.clearanceMatrix?.clashes.length ?? 0,
      globalMinClearanceMM:
        report.clearanceMatrix !== null
          ? roundNum(report.clearanceMatrix.globalMinClearanceMM, 4)
          : null,
    },
  };
}
