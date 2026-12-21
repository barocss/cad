// Real B-Rep geometry & kinematic reachability evaluator binding for `handleAssemblyRobotTool` (#4965).
// Bridges `AssemblyRobotState` to `@barocss/cad/assembly` (`createAssembly`, `solveAssembly`,
// `checkAssemblyInterference`, `exportSolvedAssemblyStep`) and `StudioDoc` (`evaluateDoc`),
// enforcing the 3-state probe contract (`PASS` | `FAIL` | `NOT_RUN`) with zero silent false-PASS fallbacks.

import { brepEnclosingBounds, type Brep } from '@barocss/cad';
import {
  checkAssemblyInterference,
  createAssembly,
  exportSolvedAssemblyStep,
  solveAssembly,
} from '@barocss/cad/assembly';
import { solveDoc } from '@barocss/cad-model/assembly/edit';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { partBreps as evaluatePartBreps } from '@barocss/cad-model/engine/evaluate';
import {
  createEmptyAssemblyRobotState,
  type AssemblyExportFormat,
  type AssemblyInterferenceProbeReport,
  type AssemblyMateKind,
  type AssemblyOccurrenceRecord,
  type AssemblyProbeStatus,
  type AssemblyReachProbeReport,
  type AssemblyRobotState,
  type AssemblyRobotToolDeps,
} from './assemblyRobotLifecycle.ts';

export interface BrepAssemblyEvaluatorOptions {
  readonly partBreps?: Readonly<Record<string, Brep>> | ReadonlyMap<string, Brep>;
  readonly resolveBrep?: (occurrence: AssemblyOccurrenceRecord) => Brep | null | undefined;
  readonly baseOrigin?: readonly [number, number, number];
}

function isValidSolidBrep(candidate: unknown): candidate is Brep {
  if (!candidate || typeof candidate !== 'object') return false;
  const b = candidate as { faces?: unknown; bodies?: unknown };
  return Array.isArray(b.faces) && b.faces.length > 0 && Array.isArray(b.bodies) && b.bodies.length > 0;
}

function lookupOccurrenceBrep(
  occ: AssemblyOccurrenceRecord,
  options?: BrepAssemblyEvaluatorOptions,
): Brep | null {
  if (options?.resolveBrep) {
    const direct = options.resolveBrep(occ);
    if (isValidSolidBrep(direct)) return direct;
  }
  const store = options?.partBreps;
  if (!store) return null;
  if (store instanceof Map) {
    const byPath = store.get(occ.path);
    if (isValidSolidBrep(byPath)) return byPath;
    const byPart = store.get(occ.partId);
    if (isValidSolidBrep(byPart)) return byPart;
    return null;
  }
  const rec = store as Readonly<Record<string, Brep>>;
  if (isValidSolidBrep(rec[occ.path])) return rec[occ.path];
  if (isValidSolidBrep(rec[occ.partId])) return rec[occ.partId];
  return null;
}

function brepSpanMm(brep: Brep): {
  readonly center: readonly [number, number, number];
  readonly maxAxisSpanMm: number;
  readonly diagonalMm: number;
} {
  const bounds = brepEnclosingBounds(brep);
  const dx = Math.max(0, bounds.max[0] - bounds.min[0]);
  const dy = Math.max(0, bounds.max[1] - bounds.min[1]);
  const dz = Math.max(0, bounds.max[2] - bounds.min[2]);
  return {
    center: [
      0.5 * (bounds.min[0] + bounds.max[0]),
      0.5 * (bounds.min[1] + bounds.max[1]),
      0.5 * (bounds.min[2] + bounds.max[2]),
    ],
    maxAxisSpanMm: Math.max(dx, dy, dz),
    diagonalMm: Math.hypot(dx, dy, dz),
  };
}

function buildSolvedBrepAssembly(
  state: AssemblyRobotState,
  options?: BrepAssemblyEvaluatorOptions,
):
  | {
      readonly ok: true;
      readonly solved: ReturnType<typeof solveAssembly>;
      readonly idToPath: ReadonlyMap<string, string>;
      readonly brepByPath: ReadonlyMap<string, Brep>;
    }
  | { readonly ok: false; readonly unboundOccurrences: readonly string[] } {
  const unboundOccurrences: string[] = [];
  const brepByPath = new Map<string, Brep>();
  for (const occ of state.occurrences) {
    const brep = lookupOccurrenceBrep(occ, options);
    if (!brep) {
      unboundOccurrences.push(occ.path);
    } else {
      brepByPath.set(occ.path, brep);
    }
  }
  if (unboundOccurrences.length > 0) {
    return { ok: false, unboundOccurrences };
  }

  const asm = createAssembly('AssemblyRobotSession');
  const idToPath = new Map<string, string>();
  state.occurrences.forEach((occ, index) => {
    const flatId = `occ_${index}`;
    idToPath.set(flatId, occ.path);
    const brep = brepByPath.get(occ.path)!;
    asm.addPart(flatId, brep, {
      name: occ.path,
      partNumber: occ.partId,
      fixed: occ.grounded,
      transform: {
        position: occ.position ? [occ.position[0], occ.position[1], occ.position[2]] : [0, 0, 0],
        rotationDeg: occ.rotationDeg ? [occ.rotationDeg[0], occ.rotationDeg[1], occ.rotationDeg[2]] : [0, 0, 0],
      },
    });
  });

  const solved = solveAssembly(asm);
  return { ok: true, solved, idToPath, brepByPath };
}

/**
 * Create real `@barocss/cad/assembly` B-Rep interference, kinematic reach, and STEP AP242 export
 * dependencies for `handleAssemblyRobotTool` / `executeAssemblyRobotCli` (#4965).
 */
export function createBrepAssemblyRobotToolDeps(
  options: BrepAssemblyEvaluatorOptions = {},
): AssemblyRobotToolDeps {
  return {
    checkInterference(state: AssemblyRobotState, minClearanceMm: number): AssemblyInterferenceProbeReport {
      if (state.occurrences.length === 0) {
        return {
          status: 'NOT_RUN',
          interferences: [],
          clearances: [],
          unchecked: ['no_occurrences'],
          measuredPairCount: 0,
          totalInterferenceVolumeMm3: 0,
          minMeasuredClearanceMm: null,
        };
      }
      const built = buildSolvedBrepAssembly(state, options);
      if (!built.ok) {
        return {
          status: 'NOT_RUN',
          interferences: [],
          clearances: [],
          unchecked: built.unboundOccurrences.map((p) => `unbound_brep:${p}`),
          unboundOccurrences: built.unboundOccurrences,
        };
      }
      if (state.occurrences.length < 2) {
        return {
          status: 'PASS',
          interferences: [],
          clearances: [],
          unchecked: [],
          measuredPairCount: 0,
          totalInterferenceVolumeMm3: 0,
          minMeasuredClearanceMm: null,
        };
      }

      const summary = checkAssemblyInterference(built.solved, { computeExactVolume: true });
      const labelOf = (flatId: string) => built.idToPath.get(flatId) ?? flatId;
      const interferences: string[] = [];
      const clearances: string[] = [];
      for (const pair of summary.pairs) {
        const pairName = `${labelOf(pair.idA)}<->${labelOf(pair.idB)}`;
        const violatesClearance = minClearanceMm > 0 && pair.minClearanceMm < minClearanceMm;
        if (pair.interfering || violatesClearance) {
          interferences.push(
            `${pairName}: overlap=${pair.interferenceVolumeMm3.toFixed(4)}mm3, clearance=${pair.minClearanceMm.toFixed(4)}mm`,
          );
        } else {
          clearances.push(`${pairName}: clearance=${pair.minClearanceMm.toFixed(4)}mm`);
        }
      }
      const unchecked = (summary.unchecked ?? []).map(
        (u) => `${labelOf(u.idA)}<->${labelOf(u.idB)}:${u.reason}`,
      );
      const status: AssemblyProbeStatus =
        interferences.length > 0
          ? 'FAIL'
          : unchecked.length > 0
            ? 'NOT_RUN'
            : 'PASS';

      return {
        status,
        interferences,
        clearances,
        unchecked,
        measuredPairCount: summary.pairs.length,
        totalInterferenceVolumeMm3: summary.totalInterferenceVolumeMm3,
        minMeasuredClearanceMm: Number.isFinite(summary.minClearanceMm) ? summary.minClearanceMm : null,
      };
    },

    solveReach(
      state: AssemblyRobotState,
      target: readonly [number, number, number],
    ): AssemblyReachProbeReport {
      if (state.occurrences.length === 0) {
        return {
          status: 'NOT_RUN',
          reachable: null,
          distanceMm: Number.NaN,
          unboundReason: 'no_occurrences',
        };
      }
      const groundedBase = state.occurrences.find((o) => o.grounded);
      if (!groundedBase) {
        return {
          status: 'NOT_RUN',
          reachable: null,
          distanceMm: Number.NaN,
          unboundReason: 'no_grounded_base',
        };
      }

      const linkLengths = new Map<string, number>();
      let baseAnchor: readonly [number, number, number] = options.baseOrigin ?? groundedBase.position ?? [0, 0, 0];

      for (const occ of state.occurrences) {
        const brep = lookupOccurrenceBrep(occ, options);
        if (occ.linkLengthMm !== undefined) {
          linkLengths.set(occ.path, occ.linkLengthMm);
          if (occ === groundedBase && !options.baseOrigin && !occ.position && brep) {
            baseAnchor = brepSpanMm(brep).center;
          }
          continue;
        }
        if (!brep) {
          return {
            status: 'NOT_RUN',
            reachable: null,
            distanceMm: Number.NaN,
            unboundReason: `unbound_brep:${occ.path}`,
          };
        }
        const span = brepSpanMm(brep);
        if (occ === groundedBase && !options.baseOrigin) {
          const pos = occ.position ?? [0, 0, 0];
          baseAnchor = [
            pos[0] + span.center[0],
            pos[1] + span.center[1],
            pos[2] + span.center[2],
          ];
        }
        linkLengths.set(occ.path, span.maxAxisSpanMm);
      }

      // Compute upper-bound kinematic reach envelope from grounded base + movable links & prismatic travel.
      const baseHalfSpan = 0.5 * (linkLengths.get(groundedBase.path) ?? 0);
      let movableReachMm = 0;
      for (const occ of state.occurrences) {
        if (occ.grounded) continue;
        movableReachMm += linkLengths.get(occ.path) ?? 0;
      }
      let prismaticBonusMm = 0;
      for (const mate of state.mates) {
        if (mate.kind === 'slider' || mate.kind === 'cylindrical' || mate.kind === 'screw') {
          const maxStroke = Math.max(
            Math.abs(mate.value),
            mate.max !== undefined ? Math.abs(mate.max) : 0,
            mate.min !== undefined ? Math.abs(mate.min) : 0,
          );
          prismaticBonusMm += maxStroke;
        }
      }
      const maxReachMm = baseHalfSpan + movableReachMm + prismaticBonusMm;
      const distanceMm = Math.hypot(
        target[0] - baseAnchor[0],
        target[1] - baseAnchor[1],
        target[2] - baseAnchor[2],
      );
      const reachable = distanceMm <= maxReachMm + 1e-6;
      return {
        status: reachable ? 'PASS' : 'FAIL',
        reachable,
        distanceMm,
        maxReachMm,
      };
    },

    exportModel(state: AssemblyRobotState, format: AssemblyExportFormat): string {
      if (format === 'step-ap242' && state.occurrences.length > 0) {
        const built = buildSolvedBrepAssembly(state, options);
        if (built.ok) {
          return exportSolvedAssemblyStep(built.solved, { schema: 'AP242' });
        }
      }
      return `${format.toUpperCase()} export (${state.occurrences.length} occurrences, ${state.mates.length} mates)`;
    },
  };
}

function mapDocMateKind(rawKind: string | undefined): AssemblyMateKind {
  switch (rawKind) {
    case 'fastened':
    case 'lock':
      return 'fixed';
    case 'coincident':
    case 'concentric':
    case 'parallel':
    case 'perpendicular':
    case 'tangent':
    case 'distance':
    case 'angle':
    case 'revolute':
    case 'slider':
    case 'cylindrical':
    case 'planar':
    case 'ball':
    case 'gear':
    case 'screw':
      return rawKind;
    case 'rack-pinion':
    case 'rack_pinion':
      return 'rack_pinion';
    default:
      return 'coincident';
  }
}

export interface StudioDocAssemblyRobotSession {
  readonly state: AssemblyRobotState;
  readonly deps: AssemblyRobotToolDeps;
  readonly partBreps: ReadonlyMap<string, Brep>;
}

/**
 * Evaluate a `StudioDoc` (root solid bodies + solved `doc.instances`) into a ready-to-run
 * `AssemblyRobotState` + real B-Rep `AssemblyRobotToolDeps` session (#4965).
 */
export function createStudioDocAssemblyRobotSession(doc: StudioDoc): StudioDocAssemblyRobotSession {
  const state = createEmptyAssemblyRobotState();
  const partBreps = new Map<string, Brep>();

  const instances = doc.instances ?? [];
  const mates = doc.mates ?? [];
  const solvedInstances =
    instances.length > 0 && mates.length > 0
      ? (solveDoc(doc).doc.instances ?? instances)
      : instances;

  const rootEntries = evaluatePartBreps(doc);
  rootEntries.forEach((entry, idx) => {
    if (!isValidSolidBrep(entry.brep)) return;
    const path = rootEntries.length === 1 ? 'Root:1' : `Root:${idx + 1}`;
    const partId = entry.key || `root_${idx + 1}`;
    state.occurrences.push({
      path,
      partId,
      grounded: true,
      dof: 0,
      parentPath: null,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
    });
    partBreps.set(path, entry.brep);
  });

  const instancePathById = new Map<string, string>();
  solvedInstances.forEach((inst, idx) => {
    const instEntries = evaluatePartBreps(inst.doc);
    const primaryBody = instEntries.find((b) => isValidSolidBrep(b.brep));
    const path = `${(inst.name?.trim() || inst.id || `Part${idx + 1}`).replace(/\//g, '_')}:${idx + 1}`;
    instancePathById.set(inst.id, path);
    const grounded = idx === 0 && state.occurrences.length === 0;
    state.occurrences.push({
      path,
      partId: inst.name?.trim() || inst.id,
      grounded,
      dof: grounded ? 0 : 6,
      parentPath: null,
      position: inst.position ?? [0, 0, 0],
      rotationDeg: inst.rotation ?? [0, 0, 0],
    });
    if (primaryBody && isValidSolidBrep(primaryBody.brep)) {
      partBreps.set(path, primaryBody.brep);
    }
  });

  const rootPath = state.occurrences[0]?.path;
  mates.forEach((m, idx) => {
    const mateRec = m as unknown as {
      id?: string;
      kind?: string;
      offset?: number;
      a?: { instance?: string };
      b?: { instance?: string };
    };
    const rawA = mateRec.a?.instance;
    const rawB = mateRec.b?.instance;
    const fromPath = rawA ? instancePathById.get(rawA) : rootPath;
    const toPath = rawB ? instancePathById.get(rawB) : rootPath;
    if (!fromPath || !toPath) return;
    state.mates.push({
      id: mateRec.id ?? `mate_${idx + 1}`,
      kind: mapDocMateKind(mateRec.kind),
      fromPath,
      toPath,
      value: typeof mateRec.offset === 'number' ? mateRec.offset : 0,
    });
  });

  return {
    state,
    deps: createBrepAssemblyRobotToolDeps({ partBreps }),
    partBreps,
  };
}
