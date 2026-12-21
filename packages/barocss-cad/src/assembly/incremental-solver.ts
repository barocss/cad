/**
 * Large-Assembly Incremental Connected-Component Solver & Lazy B-Rep Proxy Store (`#4418` / `ASM-15`).
 *
 * - `LazyAssemblyBrepStore`: lightweight proxy store deferring full B-Rep materialization until
 *   explicitly requested, enabling 1,000+ instance assemblies without eager B-Rep cloning.
 * - `partitionAssemblyComponents`: deterministic Union-Find subgraph partitioning of flattened leaves
 *   and mates into independent connected components.
 * - `solveAssemblyIncremental`: re-solves ONLY the connected component(s) affected by `dirtyPartIds`
 *   or `dirtyMateIds`, reusing cached poses for all untouched components.
 */
import type { Brep } from '../brep/brep-core.js';
import type { PartAnchor3D } from '../analysis/assembly-anchors.js';
import type { RigidPose3D } from '../document/assembly-mate-solver.js';
import {
  Assembly,
  flattenAssembly,
  type FlattenedAssemblyGraph,
} from './builder.js';
import { solveAssembly } from './solver.js';
import type {
  AssemblyLike,
  AssemblyMate,
  AssemblySolveOptions,
  AssemblySolveResult,
  ResolvedAssemblyBody,
} from './types.js';

export interface LazyBrepProxyDescriptor {
  readonly partKey: string;
  readonly boundsMinMM: readonly [number, number, number];
  readonly boundsMaxMM: readonly [number, number, number];
  readonly material?: string;
  readonly density?: number;
  readonly anchors?: readonly PartAnchor3D[];
  readonly loadBrep: () => Brep;
}

/**
 * Lightweight proxy registry that defers full B-Rep materialization until explicitly needed.
 * Tracks materialization counts for large-assembly memory/performance auditing.
 */
export class LazyAssemblyBrepStore {
  private readonly proxies = new Map<string, LazyBrepProxyDescriptor>();
  private readonly cache = new Map<string, Brep>();
  private loadCount = 0;

  register(descriptor: LazyBrepProxyDescriptor): void {
    this.proxies.set(descriptor.partKey, descriptor);
    this.cache.delete(descriptor.partKey);
  }

  has(partKey: string): boolean {
    return this.proxies.has(partKey);
  }

  getDescriptor(partKey: string): LazyBrepProxyDescriptor | undefined {
    return this.proxies.get(partKey);
  }

  isMaterialized(partKey: string): boolean {
    return this.cache.has(partKey);
  }

  get materializedCount(): number {
    return this.cache.size;
  }

  get totalLoadCalls(): number {
    return this.loadCount;
  }

  get registeredCount(): number {
    return this.proxies.size;
  }

  /** Lazily materialize and cache the full `Brep` for `partKey`. */
  materialize(partKey: string): Brep {
    const cached = this.cache.get(partKey);
    if (cached) return cached;
    const desc = this.proxies.get(partKey);
    if (!desc) {
      throw new RangeError(`LazyAssemblyBrepStore: unknown partKey "${partKey}"`);
    }
    const brep = desc.loadBrep();
    this.loadCount++;
    this.cache.set(partKey, brep);
    return brep;
  }

  evict(partKey: string): boolean {
    return this.cache.delete(partKey);
  }

  clearCache(): void {
    this.cache.clear();
  }
}

export interface AssemblyConnectedComponent {
  readonly componentId: number;
  readonly leafIds: readonly string[];
  readonly mateIds: readonly string[];
}

function mateReferencedPartIds(mate: AssemblyMate, mateById?: ReadonlyMap<string, AssemblyMate>): readonly string[] {
  const out: string[] = [];
  if ('targetA' in mate && mate.targetA && 'part' in mate.targetA) {
    out.push(mate.targetA.part);
  }
  if ('targetB' in mate && mate.targetB && 'part' in mate.targetB) {
    out.push(mate.targetB.part);
  }
  if ('slotTarget' in mate && mate.slotTarget && 'part' in mate.slotTarget) {
    out.push(mate.slotTarget.part);
  }
  if ('pathTarget' in mate && mate.pathTarget && 'part' in mate.pathTarget) {
    out.push(mate.pathTarget.part);
  }
  if ('followerTarget' in mate && mate.followerTarget && 'part' in mate.followerTarget) {
    out.push(mate.followerTarget.part);
  }
  if ('widthTargets' in mate && mate.widthTargets) {
    out.push(mate.widthTargets[0].part, mate.widthTargets[1].part);
  }
  if ('tabTargets' in mate && mate.tabTargets) {
    out.push(mate.tabTargets[0].part, mate.tabTargets[1].part);
  }
  if (mateById) {
    const refIds: (string | undefined)[] = [];
    if ('driverMateId' in mate) refIds.push(mate.driverMateId, mate.drivenMateId);
    if ('pinionMateId' in mate) refIds.push(mate.pinionMateId, mate.rackMateId);
    if ('camMateId' in mate) refIds.push(mate.camMateId, mate.followerMateId);
    for (const rid of refIds) {
      const ref = rid ? mateById.get(rid) : undefined;
      if (ref && ref !== mate) out.push(...mateReferencedPartIds(ref));
    }
  }
  if ('partA' in mate && typeof (mate as { partA?: unknown }).partA === 'string') {
    out.push((mate as { partA: string }).partA);
  }
  if ('partB' in mate && typeof (mate as { partB?: unknown }).partB === 'string') {
    out.push((mate as { partB: string }).partB);
  }
  return out;
}

/**
 * Partition a flattened assembly graph into independent connected components using Union-Find.
 */
export function partitionAssemblyComponents(
  graph: FlattenedAssemblyGraph,
): readonly AssemblyConnectedComponent[] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let cur = x;
    while (parent.get(cur) !== cur) {
      cur = parent.get(cur) ?? cur;
    }
    let node = x;
    while (node !== cur) {
      const next = parent.get(node) ?? cur;
      parent.set(node, cur);
      node = next;
    }
    return cur;
  };
  const union = (a: string, b: string): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  for (const leaf of graph.leaves) {
    parent.set(leaf.id, leaf.id);
  }
  const mateById = new Map(graph.mates.map((m) => [m.id, m]));
  for (const mate of graph.mates) {
    const refs = mateReferencedPartIds(mate, mateById).filter((id) => parent.has(id));
    for (let i = 1; i < refs.length; i++) {
      union(refs[0], refs[i]);
    }
  }

  const leavesByRoot = new Map<string, string[]>();
  for (const leaf of graph.leaves) {
    const r = find(leaf.id);
    const list = leavesByRoot.get(r);
    if (list) list.push(leaf.id);
    else leavesByRoot.set(r, [leaf.id]);
  }

  const matesByRoot = new Map<string, string[]>();
  for (const mate of graph.mates) {
    const refs = mateReferencedPartIds(mate, mateById).filter((id) => parent.has(id));
    if (refs.length === 0) continue;
    const r = find(refs[0]);
    const list = matesByRoot.get(r);
    if (list) list.push(mate.id);
    else matesByRoot.set(r, [mate.id]);
  }

  const components: AssemblyConnectedComponent[] = [];
  let idx = 0;
  for (const [root, leafIds] of leavesByRoot.entries()) {
    components.push(
      Object.freeze({
        componentId: idx++,
        leafIds: Object.freeze(leafIds),
        mateIds: Object.freeze(matesByRoot.get(root) ?? []),
      }),
    );
  }
  return Object.freeze(components);
}

export interface IncrementalAssemblySolveOptions extends AssemblySolveOptions {
  readonly dirtyPartIds?: readonly string[];
  readonly dirtyMateIds?: readonly string[];
}

export interface IncrementalAssemblySolveReport {
  readonly result: AssemblySolveResult;
  readonly totalComponents: number;
  readonly solvedComponentCount: number;
  readonly reusedComponentCount: number;
  readonly solvedLeafCount: number;
  readonly reusedLeafCount: number;
}

/**
 * Incrementally solve an assembly by re-solving ONLY connected components touched by
 * `dirtyPartIds` / `dirtyMateIds` and reusing cached poses from `previousResult` for all
 * untouched components (`#4418`).
 */
export function solveAssemblyIncremental(
  assembly: AssemblyLike,
  previousResult: AssemblySolveResult | null,
  options: IncrementalAssemblySolveOptions = {},
): IncrementalAssemblySolveReport {
  const graph = flattenAssembly(assembly);
  const components = partitionAssemblyComponents(graph);

  const dirtyParts = new Set(options.dirtyPartIds ?? []);
  const dirtyMates = new Set(options.dirtyMateIds ?? []);
  const hasPrev = previousResult !== null && previousResult.resolvedBodies.length > 0;

  if (!hasPrev || (dirtyParts.size === 0 && dirtyMates.size === 0)) {
    const full = solveAssembly(assembly, options);
    return Object.freeze({
      result: full,
      totalComponents: components.length,
      solvedComponentCount: components.length,
      reusedComponentCount: 0,
      solvedLeafCount: graph.leaves.length,
      reusedLeafCount: 0,
    });
  }

  const prevBodyById = new Map<string, ResolvedAssemblyBody>(
    previousResult.resolvedBodies.map((b) => [b.id, b]),
  );
  const prevPoseById = new Map<string, RigidPose3D>(
    Object.entries(previousResult.poses),
  );
  const leafById = new Map(graph.leaves.map((l) => [l.id, l]));
  const mateById = new Map(graph.mates.map((m) => [m.id, m]));

  const mergedBodies = new Map<string, ResolvedAssemblyBody>();
  const mergedPoses: Record<string, RigidPose3D> = {};
  const mergedTransforms: Record<string, AssemblySolveResult["transforms"][string]> = { ...previousResult.transforms };
  let solvedComponentCount = 0;
  let reusedComponentCount = 0;
  let solvedLeafCount = 0;
  let reusedLeafCount = 0;
  let overallConverged = true;
  let maxResidualMm = 0;

  for (const comp of components) {
    const isDirty =
      comp.leafIds.some((id) => dirtyParts.has(id) || !prevBodyById.has(id)) ||
      comp.mateIds.some((id) => dirtyMates.has(id));

    if (!isDirty) {
      reusedComponentCount++;
      reusedLeafCount += comp.leafIds.length;
      for (const id of comp.leafIds) {
        const pb = prevBodyById.get(id);
        const pp = prevPoseById.get(id);
        if (pb) mergedBodies.set(id, pb);
        if (pp) mergedPoses[id] = pp;
      }
      continue;
    }

    solvedComponentCount++;
    solvedLeafCount += comp.leafIds.length;
    const subAsm = new Assembly(`${assembly.name}__comp_${comp.componentId}`);
    for (const id of comp.leafIds) {
      const leaf = leafById.get(id)!;
      subAsm.addPart(leaf.id, leaf.brep, {
        name: leaf.name,
        partNumber: leaf.partNumber,
        material: leaf.material,
        density: leaf.density,
        transform: leaf.initialPose,
        fixed: leaf.fixed,
        anchors: Object.values(leaf.anchors),
        metadata: leaf.metadata,
      });
    }
    for (const mid of comp.mateIds) {
      const m = mateById.get(mid);
      if (m) subAsm.addMate(m);
    }

    const subResult = solveAssembly(subAsm, options);
    if (!subResult.ok) overallConverged = false;
    if (subResult.residualMm > maxResidualMm) maxResidualMm = subResult.residualMm;
    for (const b of subResult.resolvedBodies) {
      mergedBodies.set(b.id, b);
    }
    for (const [k, v] of Object.entries(subResult.poses)) {
      mergedPoses[k] = v;
    }
    for (const [k, v] of Object.entries(subResult.transforms)) {
      mergedTransforms[k] = v;
    }
  }

  const orderedBodies = graph.leaves
    .map((l) => mergedBodies.get(l.id))
    .filter((b): b is ResolvedAssemblyBody => b !== undefined);

  const mergedResult: AssemblySolveResult = Object.freeze({
    ...previousResult,
    ok: overallConverged,
    residualMm: maxResidualMm,
    bodies: Object.freeze(orderedBodies),
    poses: Object.freeze(mergedPoses),
    transforms: Object.freeze(mergedTransforms),
  });

  return Object.freeze({
    result: mergedResult,
    totalComponents: components.length,
    solvedComponentCount,
    reusedComponentCount,
    solvedLeafCount,
    reusedLeafCount,
  });
}
