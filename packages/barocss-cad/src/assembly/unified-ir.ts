// Unified Assembly Graph IR & SolvedAssemblyState Contract (`#4408` / ASM-01).
//
// Bridges the 16 canonical MateKind values from `@barocss/cad-model` with the 13 `AssemblyMateKind`
// values from `@barocss/cad/assembly` without lossy translation, normalizes the grounded base ID
// (`'root'` -> `'base'`), represents rigid vs. flexible subassembly mounting state (`#4395`),
// and exposes a single `SolvedAssemblyState` contract backed by the SE(3) solver.

import { flattenAssembly, type FlattenedAssemblyGraph } from './builder.js';
import { solveAssembly } from './solver.js';
import type {
  AssemblyLike,
  AssemblyMate,
  AssemblyMateKind,
  AssemblySolveOptions,
  AssemblySolveResult,
  Matrix4,
} from './types.js';
import type {
  AssemblyConflictSubset,
  AssemblySolveStatus3D,
  AssemblySuggestedFix,
  RigidPose3D,
} from '../document/assembly-mate-solver.js';

/** Canonical grounded base identifier shared across model/kernel/studio boundaries. */
export const UNIFIED_BASE_ID = 'base' as const;

/** The 16 canonical mate kinds across the unified assembly kernel IR. */
export const UNIFIED_MATE_KINDS = Object.freeze([
  'coincident',
  'concentric',
  'distance',
  'angle',
  'tangent',
  'lock',
  'cam',
  'fastened',
  'ball',
  'universal',
  'cylindrical',
  'path',
  'slot',
  'gear',
  'rack-pinion',
  'screw',
] as const);

export type UnifiedMateKind = (typeof UNIFIED_MATE_KINDS)[number];

/** Subassembly mount flexibility mode (`#4395`). */
export type UnifiedSubassemblyMode = 'rigid' | 'flexible';

/** Normalize legacy root/base identifiers to `UNIFIED_BASE_ID` (`'base'`). */
export function normalizeBaseId(id: string): string {
  return id === 'root' || id === UNIFIED_BASE_ID ? UNIFIED_BASE_ID : id;
}

/**
 * Losslessly map any `@barocss/cad/assembly` `AssemblyMateKind` or canonical `UnifiedMateKind`
 * to its canonical 16-kind `UnifiedMateKind`.
 */
export function toUnifiedMateKind(kind: AssemblyMateKind | UnifiedMateKind): UnifiedMateKind {
  switch (kind) {
    case 'rigid':
      return 'fastened';
    case 'revolute':
      return 'concentric';
    case 'slider':
      return 'cylindrical';
    case 'belt-pulley':
      return 'gear';
    case 'width':
      return 'distance';
    case 'cam-follower':
      return 'cam';
    case 'linear-spring-damper':
      return 'distance';
    case 'torsional-spring-damper':
      return 'angle';
    default:
      return kind;
  }
}

/**
 * Losslessly recover the original `AssemblyMateKind` when present on a unified mate edge,
 * or return the canonical `UnifiedMateKind` otherwise.
 */
export function fromUnifiedMateKind(
  edge: Pick<UnifiedAssemblyMateEdge, 'kind' | 'sourceKind'>,
): AssemblyMateKind | UnifiedMateKind {
  return edge.sourceKind ?? edge.kind;
}

/** Metadata preserved alongside canonical 16-kind edges so round-trip conversion is lossless. */
export interface UnifiedMateMetadata {
  readonly axialLocked?: boolean;
  readonly spinLocked?: boolean;
  readonly couplerVariant?: 'gear' | 'belt-pulley';
  readonly symmetricWidth?: boolean;
  readonly camVariant?: 'cam' | 'cam-follower';
  readonly forceOnly?: boolean;
  readonly springDamperVariant?: 'linear-spring-damper' | 'torsional-spring-damper';
  readonly limitsDeg?: readonly [number, number];
  readonly limitsMm?: readonly [number, number];
}

export interface UnifiedAssemblyNode {
  readonly id: string;
  readonly name: string;
  readonly partNumber: string;
  readonly parentPath: string | null;
  readonly level: number;
  readonly fixed: boolean;
  /** True when this node is the canonical grounded base (`'base'`). */
  readonly isBase: boolean;
  readonly initialPose: RigidPose3D;
}

export interface UnifiedAssemblySubassemblyNode {
  readonly id: string;
  readonly path: string;
  readonly parentPath: string | null;
  readonly fixed: boolean;
  readonly mode: UnifiedSubassemblyMode;
}

export interface UnifiedAssemblyMateEdge {
  readonly id: string;
  readonly kind: UnifiedMateKind;
  /** Exact original mate kind from `@barocss/cad/assembly` (or canonical kind) for lossless round-trip. */
  readonly sourceKind: AssemblyMateKind | UnifiedMateKind;
  readonly partA: string;
  readonly partB: string;
  readonly metadata: UnifiedMateMetadata;
  readonly raw?: AssemblyMate;
}

export interface UnifiedAssemblyGraph {
  readonly name: string;
  readonly baseId: typeof UNIFIED_BASE_ID;
  readonly nodes: readonly UnifiedAssemblyNode[];
  readonly subassemblies: readonly UnifiedAssemblySubassemblyNode[];
  readonly mates: readonly UnifiedAssemblyMateEdge[];
  readonly isAcyclic: boolean;
  readonly hasClosedLoops: boolean;
}

export interface SolvedAssemblyState {
  readonly ok: boolean;
  readonly status: AssemblySolveStatus3D;
  readonly baseId: typeof UNIFIED_BASE_ID;
  readonly solverPath: 'dag-fast-path' | 'se3-lm';
  readonly poses: Readonly<Record<string, RigidPose3D>>;
  readonly transforms: Readonly<Record<string, Matrix4>>;
  readonly dof: number;
  readonly rank: number;
  readonly residualMm: number;
  readonly residualRad: number;
  readonly redundantMateIds: readonly string[];
  readonly conflictingMateIds: readonly string[];
  readonly conflictingSubsets: readonly AssemblyConflictSubset[];
  readonly suggestedFixes: readonly AssemblySuggestedFix[];
  readonly underConstrainedBodyIds: readonly string[];
  readonly graph: UnifiedAssemblyGraph;
  readonly detail: AssemblySolveResult;
}

function targetPartId(target: unknown): string {
  if (target && typeof target === 'object' && 'part' in target) {
    const p = (target as { part: unknown }).part;
    if (typeof p === 'string') return normalizeBaseId(p);
  }
  return UNIFIED_BASE_ID;
}

function extractMateMetadata(mate: AssemblyMate): UnifiedMateMetadata {
  switch (mate.kind) {
    case 'revolute':
      return { axialLocked: true, limitsDeg: mate.limitsDeg };
    case 'slider':
      return { spinLocked: true, limitsMm: mate.limitsMm };
    case 'cylindrical':
      return {
        ...(mate.axialOffsetMm !== undefined ? { axialLocked: true } : {}),
        ...(mate.angleDeg !== undefined ? { spinLocked: true } : {}),
        ...(mate.limitsDeg ? { limitsDeg: mate.limitsDeg } : {}),
        ...(mate.limitsMm ? { limitsMm: mate.limitsMm } : {}),
      };
    case 'universal':
      return mate.limitsDeg ? { limitsDeg: mate.limitsDeg } : {};
    case 'gear':
      return { couplerVariant: 'gear' };
    case 'belt-pulley':
      return { couplerVariant: 'belt-pulley' };
    case 'width':
      return { symmetricWidth: true };
    case 'cam':
      return { camVariant: 'cam' };
    case 'cam-follower':
      return { camVariant: 'cam-follower' };
    case 'slot':
      return mate.limitsMm ? { limitsMm: mate.limitsMm } : {};
    case 'path':
      return mate.limitsMm ? { limitsMm: mate.limitsMm } : {};
    case 'screw':
      return {
        ...(mate.limitsDeg ? { limitsDeg: mate.limitsDeg } : {}),
        ...(mate.limitsMm ? { limitsMm: mate.limitsMm } : {}),
      };
    case 'linear-spring-damper':
      return {
        forceOnly: true,
        springDamperVariant: 'linear-spring-damper',
        ...(mate.minLengthMm !== undefined && mate.maxLengthMm !== undefined
          ? { limitsMm: [mate.minLengthMm, mate.maxLengthMm] as const }
          : {}),
      };
    case 'torsional-spring-damper':
      return {
        forceOnly: true,
        springDamperVariant: 'torsional-spring-damper',
        ...(mate.minAngleDeg !== undefined && mate.maxAngleDeg !== undefined
          ? { limitsDeg: [mate.minAngleDeg, mate.maxAngleDeg] as const }
          : {}),
      };
    default:
      return {};
  }
}

function collectSubassemblies(
  assembly: AssemblyLike,
  parentPath: string | null,
  out: UnifiedAssemblySubassemblyNode[],
): void {
  for (const sub of assembly.subassemblies) {
    const path = parentPath ? `${parentPath}/${sub.id}` : sub.id;
    const hasFreeChild = sub.assembly.parts.some(p => !p.fixed)
      || sub.assembly.subassemblies.some(s => !s.fixed);
    out.push({
      id: sub.id,
      path,
      parentPath,
      fixed: sub.fixed,
      mode: sub.fixed && !hasFreeChild ? 'rigid' : 'flexible',
    });
    collectSubassemblies(sub.assembly, path, out);
  }
}

function detectClosedLoops(nodeIds: readonly string[], edges: readonly UnifiedAssemblyMateEdge[]): boolean {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let cur = x;
    while ((parent.get(cur) ?? cur) !== cur) cur = parent.get(cur)!;
    let fix = x;
    while ((parent.get(fix) ?? fix) !== cur) {
      const next = parent.get(fix) ?? fix;
      parent.set(fix, cur);
      fix = next;
    }
    return cur;
  };
  for (const id of nodeIds) parent.set(id, id);
  for (const e of edges) {
    if (e.metadata.forceOnly) continue;
    if (e.partA === e.partB) continue;
    const ra = find(e.partA);
    const rb = find(e.partB);
    if (ra === rb) return true;
    parent.set(ra, rb);
  }
  return false;
}

/**
 * Build a unified, lossless `UnifiedAssemblyGraph` IR from any `AssemblyLike` tree.
 * Normalizes `'root'` / `'base'` identifiers to `UNIFIED_BASE_ID` (`'base'`) and preserves
 * subassembly rigid/flexible mount mode (`#4395`).
 */
export function buildUnifiedAssemblyGraph(
  assembly: AssemblyLike,
  preFlattened?: FlattenedAssemblyGraph,
): UnifiedAssemblyGraph {
  const flat = preFlattened ?? flattenAssembly(assembly);
  const nodes: UnifiedAssemblyNode[] = flat.leaves.map(leaf => ({
    id: leaf.id,
    name: leaf.name,
    partNumber: leaf.partNumber,
    parentPath: leaf.parentPath,
    level: leaf.level,
    fixed: leaf.fixed,
    isBase: normalizeBaseId(leaf.id) === UNIFIED_BASE_ID,
    initialPose: leaf.initialPose,
  }));

  const subassemblies: UnifiedAssemblySubassemblyNode[] = [];
  collectSubassemblies(assembly, null, subassemblies);

  const movingPartOfReferencedMate = (refId: string | undefined): string => {
    if (!refId) return UNIFIED_BASE_ID;
    const ref = flat.mates.find(m => m.id === refId);
    if (!ref) return UNIFIED_BASE_ID;
    if ('targetB' in ref && ref.targetB) {
      const b = targetPartId(ref.targetB);
      if (b !== UNIFIED_BASE_ID) return b;
    }
    if ('followerTarget' in ref && ref.followerTarget) {
      const f = targetPartId(ref.followerTarget);
      if (f !== UNIFIED_BASE_ID) return f;
    }
    if ('targetA' in ref && ref.targetA) return targetPartId(ref.targetA);
    return UNIFIED_BASE_ID;
  };

  const mates: UnifiedAssemblyMateEdge[] = flat.mates.map(mate => {
    let partA: string = UNIFIED_BASE_ID;
    let partB: string = UNIFIED_BASE_ID;
    if ('targetA' in mate && mate.targetA && 'targetB' in mate && mate.targetB) {
      partA = targetPartId(mate.targetA);
      partB = targetPartId(mate.targetB);
    } else if (mate.kind === 'slot') {
      partA = targetPartId(mate.slotTarget);
      partB = targetPartId(mate.followerTarget);
    } else if (mate.kind === 'path') {
      partA = targetPartId(mate.pathTarget ?? mate.targetA);
      partB = targetPartId(mate.followerTarget ?? mate.targetB);
    } else if (mate.kind === 'width') {
      partA = targetPartId(mate.widthTargets[0]);
      partB = targetPartId(mate.tabTargets[0]);
    } else if ('driverMateId' in mate && mate.driverMateId && 'drivenMateId' in mate && mate.drivenMateId) {
      partA = movingPartOfReferencedMate(mate.driverMateId);
      partB = movingPartOfReferencedMate(mate.drivenMateId);
    } else if ('pinionMateId' in mate && mate.pinionMateId && 'rackMateId' in mate && mate.rackMateId) {
      partA = movingPartOfReferencedMate(mate.pinionMateId);
      partB = movingPartOfReferencedMate(mate.rackMateId);
    } else if ((mate.kind === 'cam' || mate.kind === 'cam-follower') && mate.camMateId) {
      partA = movingPartOfReferencedMate(mate.camMateId);
      partB = mate.followerMateId
        ? movingPartOfReferencedMate(mate.followerMateId)
        : mate.targetB
          ? targetPartId(mate.targetB)
          : UNIFIED_BASE_ID;
    } else if ('sourceMateId' in mate && 'targetMateId' in mate) {
      const src = flat.mates.find(m => m.id === (mate as { sourceMateId?: string }).sourceMateId);
      const dst = flat.mates.find(m => m.id === (mate as { targetMateId?: string }).targetMateId);
      partA = src && 'targetB' in src ? targetPartId(src.targetB) : UNIFIED_BASE_ID;
      partB = dst && 'targetB' in dst ? targetPartId(dst.targetB) : UNIFIED_BASE_ID;
    } else if ('centerTarget' in mate) {
      partA = targetPartId((mate as { centerTarget: unknown }).centerTarget);
      partB = partA;
    }
    return {
      id: mate.id,
      kind: toUnifiedMateKind(mate.kind),
      sourceKind: mate.kind,
      partA,
      partB,
      metadata: extractMateMetadata(mate),
      raw: mate,
    };
  });

  const hasClosedLoops = detectClosedLoops(nodes.map(n => n.id), mates);

  return {
    name: assembly.name,
    baseId: UNIFIED_BASE_ID,
    nodes,
    subassemblies,
    mates,
    isAcyclic: !hasClosedLoops,
    hasClosedLoops,
  };
}

/**
 * Evaluate an `AssemblyLike` into the unified `SolvedAssemblyState` contract backed by the
 * SE(3) Levenberg-Marquardt solver (with DAG fast-path classification).
 */
export function solveUnifiedAssembly(
  assembly: AssemblyLike,
  options?: AssemblySolveOptions,
): SolvedAssemblyState {
  const graph = buildUnifiedAssemblyGraph(assembly);
  const detail = solveAssembly(assembly, options);
  const sd = detail.solverDetail;
  return {
    ok: detail.ok,
    status: detail.status,
    baseId: UNIFIED_BASE_ID,
    solverPath: graph.isAcyclic && detail.ok ? 'dag-fast-path' : 'se3-lm',
    poses: detail.poses,
    transforms: detail.transforms,
    dof: detail.degreesOfFreedom,
    rank: sd.rank,
    residualMm: detail.residualMm,
    residualRad: detail.residualRad,
    redundantMateIds: sd.redundantMateIds,
    conflictingMateIds: sd.conflictingMateIds,
    conflictingSubsets: sd.conflictingSubsets ?? [],
    suggestedFixes: sd.suggestedFixes ?? [],
    underConstrainedBodyIds: sd.underConstrainedBodyIds,
    graph,
    detail,
  };
}
