// Assembly Interference Analysis (with exact Boolean intersection volume), Minimum Clearance,
// Hierarchical BOM (indented / flat / per-parent #30863), Exploded Transforms & STEP AP242 Export.
import { booleanAnalytic } from '../brep/analytic-boolean.js';
import { BrepError, type Brep } from '../brep/brep-core.js';
import { brepEnclosingBounds } from '../brep/brep-enclosing-bounds.js';
import { brepMassProperties, brepSurfaceArea } from '../brep/solid-mass.js';
import { transformBrep } from '../brep/brep-transform.js';
import { add, len, scale, sub, unit, dotSub } from '../core/vec3.js';
import { withOperationDeadline } from '../core/cancel.js';
import {
  checkAssemblyInterference as checkAnchoredInterference,
  measureMinClearance as measureBrepPairClearance,
  transformPartAnchor,
  type ClearanceOptions,
  type ClearanceResult3D,
  type PartAnchor3D,
} from '../analysis/assembly-anchors.js';
import type { RigidPose3D } from '../document/assembly-mate-solver.js';
import {
  exportStepAssembly,
  importStepAssembly,
  STEP_IDENTITY_PLACEMENT,
  type StepAssembly,
  type StepAssemblyDefinition,
  type StepAssemblyImportOptions,
  type StepAssemblyOccurrence,
  type StepPlacement,
} from '../io/step-assembly.js';
import type { Point } from '../types.js';
import { flattenAssembly, poseToMatrix4Tuple, quatToMat3, resolveAssemblyOccurrenceId } from './builder.js';
import type {
  AssemblyBomMode,
  AssemblyBomOptions,
  AssemblyBomReport,
  AssemblyBomRow,
  AssemblyClearancePair,
  AssemblyClearanceSummary,
  AssemblyIntentionalInterference,
  AssemblyInterferenceOptions,
  AssemblyInterferencePairDetail,
  AssemblyInterferenceSummary,
  AssemblyUncheckedPair,
  AssemblyLike,
  AssemblySolveResult,
  ExplodedAssemblyResult,
  ExplodedTransformOptions,
  ExportSolvedAssemblyStepOptions,
  Matrix4,
  ResolvedAssemblyBody,
} from './types.js';
import { indexById } from '../core/kernel-ssot-utils.js';

const MM3_TO_M3 = 1e-9;
const FALLBACK_DIR: readonly [number, number, number] = Object.freeze([1, 0, 0] as const);

function aabbOverlapVolume(
  a: { readonly min: Point; readonly max: Point },
  b: { readonly min: Point; readonly max: Point },
): number {
  const dx = Math.min(a.max[0], b.max[0]) - Math.max(a.min[0], b.min[0]);
  const dy = Math.min(a.max[1], b.max[1]) - Math.max(a.min[1], b.min[1]);
  const dz = Math.min(a.max[2], b.max[2]) - Math.max(a.min[2], b.min[2]);
  return dx > 0 && dy > 0 && dz > 0 ? dx * dy * dz : 0;
}

export interface BodyTlasNode {
  readonly min: Point;
  readonly max: Point;
  readonly bodyIndices: readonly number[];
  readonly left: BodyTlasNode | null;
  readonly right: BodyTlasNode | null;
}

function aabbIntersects(
  a: { readonly min: Point; readonly max: Point },
  b: { readonly min: Point; readonly max: Point },
  pad = 0,
): boolean {
  return a.max[0] + pad >= b.min[0] && a.min[0] - pad <= b.max[0]
    && a.max[1] + pad >= b.min[1] && a.min[1] - pad <= b.max[1]
    && a.max[2] + pad >= b.min[2] && a.min[2] - pad <= b.max[2];
}

/** Build a balanced Top-Level Acceleration Structure (TLAS) BVH over body AABBs (#4413). */
export function buildBodyTlas(bodies: readonly { readonly bounds: { readonly min: Point; readonly max: Point } }[], leafSize = 8): BodyTlasNode | null {
  if (bodies.length === 0) return null;
  const build = (indices: number[]): BodyTlasNode => {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const idx of indices) {
      const b = bodies[idx].bounds;
      if (b.min[0] < minX) minX = b.min[0];
      if (b.min[1] < minY) minY = b.min[1];
      if (b.min[2] < minZ) minZ = b.min[2];
      if (b.max[0] > maxX) maxX = b.max[0];
      if (b.max[1] > maxY) maxY = b.max[1];
      if (b.max[2] > maxZ) maxZ = b.max[2];
    }
    const min: Point = [minX, minY, minZ];
    const max: Point = [maxX, maxY, maxZ];
    if (indices.length <= leafSize) {
      return { min, max, bodyIndices: indices, left: null, right: null };
    }
    const ext = [maxX - minX, maxY - minY, maxZ - minZ];
    const axis = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2;
    indices.sort((i, j) => {
      const ci = bodies[i].bounds.min[axis] + bodies[i].bounds.max[axis];
      const cj = bodies[j].bounds.min[axis] + bodies[j].bounds.max[axis];
      return ci - cj;
    });
    const mid = indices.length >> 1;
    return {
      min,
      max,
      bodyIndices: [],
      left: build(indices.slice(0, mid)),
      right: build(indices.slice(mid)),
    };
  };
  return build(Array.from({ length: bodies.length }, (_, i) => i));
}

/** Query all unique overlapping body index pairs `[i, j]` (`i < j`) from a TLAS BVH (#4413). */
export function queryTlasOverlapPairs(
  bodies: readonly { readonly bounds: { readonly min: Point; readonly max: Point } }[],
  root: BodyTlasNode | null = buildBodyTlas(bodies),
  paddingMm = 0,
): readonly (readonly [number, number])[] {
  if (!root || bodies.length < 2) return [];
  const seen = new Set<string>();
  const out: [number, number][] = [];
  const pushPair = (a: number, b: number) => {
    const i = a < b ? a : b;
    const j = a < b ? b : a;
    const key = `${i}:${j}`;
    if (seen.has(key)) return;
    if (!aabbIntersects(bodies[i].bounds, bodies[j].bounds, paddingMm)) return;
    seen.add(key);
    out.push([i, j]);
  };
  const visit = (a: BodyTlasNode, b: BodyTlasNode) => {
    if (!aabbIntersects(a, b, paddingMm)) return;
    const aLeaf = !a.left || !a.right;
    const bLeaf = !b.left || !b.right;
    if (aLeaf && bLeaf) {
      if (a === b) {
        for (let i = 0; i < a.bodyIndices.length; i++) {
          for (let j = i + 1; j < a.bodyIndices.length; j++) {
            pushPair(a.bodyIndices[i], a.bodyIndices[j]);
          }
        }
      } else {
        for (const ia of a.bodyIndices) {
          for (const ib of b.bodyIndices) pushPair(ia, ib);
        }
      }
      return;
    }
    if (a === b && a.left && a.right) {
      visit(a.left, a.left);
      visit(a.right, a.right);
      visit(a.left, a.right);
      return;
    }
    if (!aLeaf && a.left && a.right) {
      visit(a.left, b);
      visit(a.right, b);
    } else if (b.left && b.right) {
      visit(a, b.left);
      visit(a, b.right);
    }
  };
  visit(root, root);
  return out;
}

/** The overlap of two bodies: its exact volume and mean depth 2·V/A (#29179); surfaces unchecked failures (#4413). */
function exactIntersectionMm3(
  bodyA: ResolvedAssemblyBody,
  bodyB: ResolvedAssemblyBody,
  pairBudgetMs = 5000,
): { readonly volume: number; readonly depth: number; readonly unchecked?: AssemblyUncheckedPair } {
  const boxVol = aabbOverlapVolume(bodyA.bounds, bodyB.bounds);
  if (!(boxVol > 0)) return NO_OVERLAP;
  let outerCancelled = false;
  try {
    const budget = Number.isFinite(pairBudgetMs) && pairBudgetMs > 0 ? pairBudgetMs : 5000;
    const inter = withOperationDeadline(budget, deadline => {
      try {
        return booleanAnalytic(bodyA.brep, bodyB.brep, 'intersection', { id: 'asm_inter' });
      } catch (err) {
        if (deadline.outerAborted()) outerCancelled = true;
        throw err;
      }
    });
    if (!inter.bodies.length || !inter.faces.length) return NO_OVERLAP;
    const vol = brepMassProperties(inter, 1).volume;
    if (!Number.isFinite(vol)) {
      return {
        volume: boxVol,
        depth: boxDepth(bodyA, bodyB),
        unchecked: { idA: bodyA.id, idB: bodyB.id, reason: 'non-finite-volume' },
      };
    }
    if (!(vol > 0)) return NO_OVERLAP;
    let area = 0;
    try { area = brepSurfaceArea(inter); } catch { area = 0; }
    return { volume: vol, depth: Number.isFinite(area) && area > 0 ? (2 * vol) / area : boxDepth(bodyA, bodyB) };
  } catch (err) {
    if (outerCancelled) throw err;
    return {
      volume: boxVol,
      depth: boxDepth(bodyA, bodyB),
      unchecked: {
        idA: bodyA.id,
        idB: bodyB.id,
        reason: 'boolean-error',
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

const NO_OVERLAP = Object.freeze({ volume: 0, depth: 0 });

/** The smallest extent of the two bounds' overlap box: an upper bound on any overlap's depth. */
function boxDepth(a: ResolvedAssemblyBody, b: ResolvedAssemblyBody): number {
  let d = Infinity;
  for (let k = 0; k < 3; k++) d = Math.min(d, Math.min(a.bounds.max[k], b.bounds.max[k]) - Math.max(a.bounds.min[k], b.bounds.min[k]));
  return Math.max(0, d);
}

const pairKey = (a: string, b: string): string => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

function intentionalIndex(
  list: readonly AssemblyIntentionalInterference[] | undefined,
  resolveId: (raw: string) => string,
): ReadonlyMap<string, AssemblyIntentionalInterference> {
  const out = new Map<string, AssemblyIntentionalInterference>();
  for (const it of list ?? []) {
    if (typeof it.idA !== 'string' || typeof it.idB !== 'string') {
      throw new BrepError('INPUT', `checkAssemblyInterference: an intentional interference needs two distinct part ids (got ${String(it.idA)}, ${String(it.idB)})`);
    }
    const idA = resolveId(it.idA);
    const idB = resolveId(it.idB);
    if (idA === idB) {
      throw new BrepError('INPUT', `checkAssemblyInterference: an intentional interference needs two distinct part ids (got ${String(it.idA)}, ${String(it.idB)})`);
    }
    for (const [name, v] of [['maxVolumeMm3', it.maxVolumeMm3], ['maxDepthMm', it.maxDepthMm]] as const) {
      if (v !== undefined && !(Number.isFinite(v) && v >= 0)) throw new BrepError('INPUT', `checkAssemblyInterference: ${name} of ${it.idA}/${it.idB} must be a finite number >= 0 (got ${v})`);
    }
    out.set(pairKey(idA, idB), it);
  }
  return out;
}

/**
 * Broad-phase AABB + exact mesh-clearance + exact Boolean intersection volume analysis
 * across every part pair of a solved assembly.
 */
export function checkAssemblyInterference(
  solved: AssemblySolveResult,
  options: AssemblyInterferenceOptions = {},
): AssemblyInterferenceSummary {
  const bodyById = indexById(solved.resolvedBodies);
  const flattened = options.intentional?.length || options.ignorePairs?.length
    ? flattenAssembly(solved.assembly)
    : null;
  const resolveId = (raw: string): string => {
    if (bodyById.has(raw)) return raw;
    if (flattened) {
      const hit = resolveAssemblyOccurrenceId(raw, flattened);
      if (hit && bodyById.has(hit)) return hit;
    }
    return raw;
  };
  const resolvedIgnorePairs = options.ignorePairs?.map(
    ([a, b]) => [resolveId(a), resolveId(b)] as readonly [string, string],
  );
  const computeExactVolume = options.computeExactVolume !== false;
  const rawReport = checkAnchoredInterference(
    solved.resolvedBodies.map(b => ({ id: b.id, brep: b.brep })),
    {
      segmentsPerQuarter: options.segmentsPerQuarter,
      touchToleranceMm: options.touchToleranceMm,
      ignorePairs: resolvedIgnorePairs,
      exactCurvedBoolean: computeExactVolume,
      pairBudgetMs: options.pairBudgetMs,
    },
  );
  const touchTol = options.touchToleranceMm ?? 1e-3;
  const intended = intentionalIndex(options.intentional, resolveId);
  const inferDepth = options.inferPressFitMaxDepthMm;
  if (inferDepth !== undefined && !(Number.isFinite(inferDepth) && inferDepth > 0)) {
    throw new BrepError('INPUT', `checkAssemblyInterference: inferPressFitMaxDepthMm must be a finite number > 0 (got ${inferDepth})`);
  }
  const pairs: AssemblyInterferencePairDetail[] = [];
  const unchecked: AssemblyUncheckedPair[] = [];
  let totalInterferenceVolumeMm3 = 0;
  let interferingPairCount = 0;
  let minClearanceMm = Infinity;
  let collisionPairCount = 0;
  let intentionalPairCount = 0;
  let totalCollisionVolumeMm3 = 0;

  for (const p of rawReport.pairs) {
    let interferenceVolumeMm3 = 0;
    let interferenceDepthMm = 0;
    let interfering = p.interfering;
    const bA = bodyById.get(p.idA);
    const bB = bodyById.get(p.idB);
    const hasAabbOverlap = bA && bB ? aabbOverlapVolume(bA.bounds, bB.bounds) > 1e-6 : false;
    if ((interfering || (p.minClearanceMm <= touchTol && hasAabbOverlap)) && computeExactVolume && bA && bB) {
      if (p.exactBooleanChecked) {
        const vol = p.exactIntersectionVolumeMm3 ?? 0;
        if (vol > 1e-6) {
          const area = p.exactIntersectionAreaMm2 ?? 0;
          interfering = true;
          interferenceVolumeMm3 = vol;
          interferenceDepthMm = Number.isFinite(area) && area > 0 ? (2 * vol) / area : boxDepth(bA, bB);
        } else {
          interfering = false;
        }
      } else {
        const overlap = exactIntersectionMm3(bA, bB, options.pairBudgetMs);
        if (overlap.unchecked) unchecked.push(overlap.unchecked);
        // Ground-truth solid penetration: positive Boolean intersection volume separates true interference from flush contact.
        if (overlap.volume > 1e-6) {
          interfering = true;
          interferenceVolumeMm3 = overlap.volume;
          interferenceDepthMm = overlap.depth;
        } else {
          interfering = false;
        }
      }
    } else if (interfering && bA && bB) {
      interferenceDepthMm = boxDepth(bA, bB);
    }
    if (interfering) {
      interferingPairCount++;
      totalInterferenceVolumeMm3 += interferenceVolumeMm3;
    }
    const pairClearance = interfering ? 0 : p.minClearanceMm;
    if (pairClearance < minClearanceMm) minClearanceMm = pairClearance;
    // How the pair meets (#29179): a declared overlap within its allowance, or an inferred thin press-fit shell, is
    // intentional; any other overlap is a collision.
    const declared = intended.get(pairKey(p.idA, p.idB));
    let classification: AssemblyInterferencePairDetail['classification'];
    let extra: Pick<AssemblyInterferencePairDetail, 'intentionalKind' | 'inferred' | 'allowanceExceeded'> = {};
    if (!interfering) classification = pairClearance <= touchTol ? 'contact' : 'clear';
    else if (declared) {
      const within = (declared.maxVolumeMm3 === undefined || interferenceVolumeMm3 <= declared.maxVolumeMm3)
        && (declared.maxDepthMm === undefined || interferenceDepthMm <= declared.maxDepthMm);
      classification = within ? 'intentional' : 'collision';
      extra = within ? { intentionalKind: declared.kind ?? 'press-fit' } : { intentionalKind: declared.kind ?? 'press-fit', allowanceExceeded: true };
    } else if (inferDepth !== undefined && interferenceVolumeMm3 > 0 && interferenceDepthMm <= inferDepth) {
      classification = 'intentional';
      extra = { intentionalKind: 'press-fit', inferred: true };
    } else classification = 'collision';
    if (classification === 'collision') {
      collisionPairCount++;
      totalCollisionVolumeMm3 += interferenceVolumeMm3;
    } else if (classification === 'intentional') intentionalPairCount++;
    pairs.push({
      idA: p.idA,
      idB: p.idB,
      interfering,
      interferenceVolumeMm3,
      minClearanceMm: pairClearance,
      closestPointA: p.closestPointA,
      closestPointB: p.closestPointB,
      classification,
      interferenceDepthMm,
      ...extra,
    });
  }

  return {
    hasInterference: interferingPairCount > 0,
    interferingPairCount,
    totalInterferenceVolumeMm3,
    minClearanceMm: pairs.length === 0 ? Infinity : minClearanceMm,
    pairs,
    hasCollision: collisionPairCount > 0,
    collisionPairCount,
    intentionalPairCount,
    totalCollisionVolumeMm3,
    unchecked,
  };
}

/**
 * Measure exact minimum surface-to-surface clearance (mm) and closest points across a solved assembly,
 * or directly between two B-Rep solids.
 */
export function measureMinClearance(
  solved: AssemblySolveResult,
  options?: AssemblyInterferenceOptions,
): AssemblyClearanceSummary;
export function measureMinClearance(
  brepA: Brep,
  brepB: Brep,
  options?: ClearanceOptions,
): ClearanceResult3D;
export function measureMinClearance(
  first: AssemblySolveResult | Brep,
  second?: AssemblyInterferenceOptions | Brep,
  third?: ClearanceOptions,
): AssemblyClearanceSummary | ClearanceResult3D {
  if (!first || typeof first !== 'object') {
    throw new BrepError('INPUT', 'measureMinClearance: first argument must be a solved assembly or valid B-rep');
  }
  if ('resolvedBodies' in first) {
    const rawOpts = (second ?? {}) as AssemblyInterferenceOptions;
    // Surface-to-surface clearance queries do not require exact 3D Boolean overlap volumes unless explicitly requested (#4904).
    const opts: AssemblyInterferenceOptions = {
      ...rawOpts,
      computeExactVolume: rawOpts.computeExactVolume ?? false,
    };
    const report = checkAssemblyInterference(first, opts);
    const pairs: AssemblyClearancePair[] = report.pairs.map(p => ({
      idA: p.idA,
      idB: p.idB,
      minClearanceMm: p.minClearanceMm,
      interfering: p.interfering,
      closestPointA: p.closestPointA,
      closestPointB: p.closestPointB,
    }));
    let closestPair: AssemblyClearancePair | null = null;
    for (const p of pairs) {
      if (!closestPair || p.minClearanceMm < closestPair.minClearanceMm) closestPair = p;
    }
    return {
      minClearanceMm: closestPair ? closestPair.minClearanceMm : Infinity,
      closestPair,
      pairs,
    };
  }
  return measureBrepPairClearance(first, second as Brep, third);
}

/**
 * Generate an exact mass/volume Bill of Materials for a hierarchical assembly (or solved assembly)
 * supporting `'indented'`, `'flat'`, and `'per-parent'` (`#30863`) rollup modes.
 */
export function generateAssemblyBom(
  input: AssemblyLike | AssemblySolveResult,
  options: AssemblyBomOptions = {},
): AssemblyBomReport {
  const assembly: AssemblyLike = 'resolvedBodies' in input ? input.assembly : input;
  const mode: AssemblyBomMode = options.mode ?? 'indented';
  const volCache = new WeakMap<Brep, number>();
  const volumeOf = (brep: Brep): number => {
    let v = volCache.get(brep);
    if (v === undefined) {
      try { v = Math.max(0, brepMassProperties(brep, 1).volume); } catch { v = 0; }
      volCache.set(brep, v);
    }
    return v;
  };

  interface LeafOccurrence {
    readonly partNumber: string;
    readonly name: string;
    readonly material: string;
    readonly density: number;
    readonly level: number;
    readonly parentId: string | null;
    readonly parentPartNumber: string | null;
    readonly path: string;
    readonly unitVolumeMm3: number;
    readonly unitMassKg: number;
  }

  interface SubOccurrence {
    readonly partNumber: string;
    readonly name: string;
    readonly level: number;
    readonly parentId: string | null;
    readonly path: string;
    readonly children: readonly (LeafOccurrence | SubOccurrence)[];
    readonly totalVolumeMm3: number;
    readonly totalMassKg: number;
  }

  const allLeaves: LeafOccurrence[] = [];
  const subInstanceCounts = new Map<string, number>();

  const collectNode = (
    asm: AssemblyLike,
    prefix: string | null,
    parentPartNumber: string | null,
    level: number,
  ): { entries: (LeafOccurrence | SubOccurrence)[]; vol: number; mass: number } => {
    const entries: (LeafOccurrence | SubOccurrence)[] = [];
    let vol = 0;
    let mass = 0;

    for (const p of asm.parts) {
      const path = prefix ? `${prefix}/${p.id}` : p.id;
      const uVol = volumeOf(p.brep);
      const uMass = uVol * p.density * MM3_TO_M3;
      const occ: LeafOccurrence = {
        partNumber: p.partNumber,
        name: p.name,
        material: p.material,
        density: p.density,
        level,
        parentId: prefix,
        parentPartNumber,
        path,
        unitVolumeMm3: uVol,
        unitMassKg: uMass,
      };
      allLeaves.push(occ);
      entries.push(occ);
      vol += uVol;
      mass += uMass;
    }

    for (const s of asm.subassemblies) {
      const path = prefix ? `${prefix}/${s.id}` : s.id;
      subInstanceCounts.set(s.partNumber, (subInstanceCounts.get(s.partNumber) ?? 0) + 1);
      const child = collectNode(s.assembly, path, s.partNumber, level + 1);
      const subOcc: SubOccurrence = {
        partNumber: s.partNumber,
        name: s.name,
        level,
        parentId: prefix,
        path,
        children: child.entries,
        totalVolumeMm3: child.vol,
        totalMassKg: child.mass,
      };
      entries.push(subOcc);
      vol += child.vol;
      mass += child.mass;
    }

    return { entries, vol, mass };
  };

  const tree = collectNode(assembly, null, null, 0);
  const uniquePartNumbers = new Set(allLeaves.map(l => l.partNumber));
  const totalQtyByPart = new Map<string, number>();
  for (const l of allLeaves) {
    totalQtyByPart.set(l.partNumber, (totalQtyByPart.get(l.partNumber) ?? 0) + 1);
  }

  const rows: AssemblyBomRow[] = [];

  if (mode === 'flat') {
    const groups = new Map<string, LeafOccurrence[]>();
    for (const l of allLeaves) {
      const arr = groups.get(l.partNumber);
      if (arr) arr.push(l); else groups.set(l.partNumber, [l]);
    }
    let idx = 1;
    for (const [pn, list] of groups) {
      const first = list[0];
      const qty = list.length;
      rows.push({
        itemNumber: String(idx++),
        kind: 'part',
        partNumber: pn,
        name: first.name,
        material: first.material,
        density: first.density,
        level: 0,
        parentId: null,
        path: first.path,
        quantity: qty,
        perParentQuantity: qty,
        totalQuantity: qty,
        unitVolumeMm3: first.unitVolumeMm3,
        totalVolumeMm3: first.unitVolumeMm3 * qty,
        unitMassKg: first.unitMassKg,
        totalMassKg: first.unitMassKg * qty,
        occurrencePaths: list.map(x => x.path),
      });
    }
  } else if (mode === 'per-parent') {
    // Group per (direct parentId, partNumber) so each subassembly instance reports exact per-parent qty (#30863).
    const emitPerParent = (
      entries: readonly (LeafOccurrence | SubOccurrence)[],
      parentId: string | null,
      level: number,
      itemPrefix: string,
    ): void => {
      const partGroups = new Map<string, LeafOccurrence[]>();
      const subGroups = new Map<string, SubOccurrence[]>();
      for (const e of entries) {
        if ('children' in e) {
          const arr = subGroups.get(e.partNumber);
          if (arr) arr.push(e); else subGroups.set(e.partNumber, [e]);
        } else {
          const arr = partGroups.get(e.partNumber);
          if (arr) arr.push(e); else partGroups.set(e.partNumber, [e]);
        }
      }
      let seq = 1;
      for (const [pn, list] of partGroups) {
        const first = list[0];
        const perParentQty = list.length;
        const parentMultiplier = first.parentPartNumber ? (subInstanceCounts.get(first.parentPartNumber) ?? 1) : 1;
        const totalQty = totalQtyByPart.get(pn) ?? perParentQty * parentMultiplier;
        rows.push({
          itemNumber: itemPrefix ? `${itemPrefix}.${seq}` : String(seq),
          kind: 'part',
          partNumber: pn,
          name: first.name,
          material: first.material,
          density: first.density,
          level,
          parentId,
          path: first.path,
          quantity: perParentQty,
          perParentQuantity: perParentQty,
          totalQuantity: totalQty,
          unitVolumeMm3: first.unitVolumeMm3,
          totalVolumeMm3: first.unitVolumeMm3 * perParentQty,
          unitMassKg: first.unitMassKg,
          totalMassKg: first.unitMassKg * perParentQty,
          occurrencePaths: list.map(x => x.path),
        });
        seq++;
      }
      for (const [pn, list] of subGroups) {
        const first = list[0];
        const perParentQty = list.length;
        const itemNum = itemPrefix ? `${itemPrefix}.${seq}` : String(seq);
        rows.push({
          itemNumber: itemNum,
          kind: 'subassembly',
          partNumber: pn,
          name: first.name,
          material: 'Subassembly',
          density: 0,
          level,
          parentId,
          path: first.path,
          quantity: perParentQty,
          perParentQuantity: perParentQty,
          totalQuantity: subInstanceCounts.get(pn) ?? perParentQty,
          unitVolumeMm3: first.totalVolumeMm3,
          totalVolumeMm3: first.totalVolumeMm3 * perParentQty,
          unitMassKg: first.totalMassKg,
          totalMassKg: first.totalMassKg * perParentQty,
          occurrencePaths: list.map(x => x.path),
        });
        emitPerParent(first.children, first.path, level + 1, itemNum);
        seq++;
      }
    };
    emitPerParent(tree.entries, null, 0, '');
  } else {
    // `'indented'` — full hierarchical occurrence tree
    const emitIndented = (entries: readonly (LeafOccurrence | SubOccurrence)[], itemPrefix: string): void => {
      let seq = 1;
      for (const e of entries) {
        const itemNum = itemPrefix ? `${itemPrefix}.${seq}` : String(seq);
        if ('children' in e) {
          rows.push({
            itemNumber: itemNum,
            kind: 'subassembly',
            partNumber: e.partNumber,
            name: e.name,
            material: 'Subassembly',
            density: 0,
            level: e.level,
            parentId: e.parentId,
            path: e.path,
            quantity: 1,
            perParentQuantity: 1,
            totalQuantity: subInstanceCounts.get(e.partNumber) ?? 1,
            unitVolumeMm3: e.totalVolumeMm3,
            totalVolumeMm3: e.totalVolumeMm3,
            unitMassKg: e.totalMassKg,
            totalMassKg: e.totalMassKg,
            occurrencePaths: [e.path],
          });
          emitIndented(e.children, itemNum);
        } else {
          rows.push({
            itemNumber: itemNum,
            kind: 'part',
            partNumber: e.partNumber,
            name: e.name,
            material: e.material,
            density: e.density,
            level: e.level,
            parentId: e.parentId,
            path: e.path,
            quantity: 1,
            perParentQuantity: 1,
            totalQuantity: totalQtyByPart.get(e.partNumber) ?? 1,
            unitVolumeMm3: e.unitVolumeMm3,
            totalVolumeMm3: e.unitVolumeMm3,
            unitMassKg: e.unitMassKg,
            totalMassKg: e.unitMassKg,
            occurrencePaths: [e.path],
          });
        }
        seq++;
      }
    };
    emitIndented(tree.entries, '');
  }

  return {
    assemblyName: assembly.name,
    mode,
    totalPartCount: allLeaves.length,
    uniquePartCount: uniquePartNumbers.size,
    totalVolumeMm3: tree.vol,
    totalMassKg: tree.mass,
    rows,
  };
}

/**
 * Compute deterministic exploded-view rigid transforms & transformed world B-Reps for a solved assembly
 * (radially outward from the assembly center or along an explicit explosion axis).
 */
export function computeExplodedTransforms(
  solved: AssemblySolveResult,
  options: ExplodedTransformOptions = {},
): ExplodedAssemblyResult {
  const explodeScale = options.scale ?? 1;
  const anchorFixed = options.anchorFixed !== false;
  const rawAxis = options.axis && len(options.axis) > 1e-9 ? unit(options.axis) : null;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let fMinX = Infinity, fMinY = Infinity, fMinZ = Infinity;
  let fMaxX = -Infinity, fMaxY = -Infinity, fMaxZ = -Infinity;
  for (const b of solved.resolvedBodies) {
    minX = Math.min(minX, b.bounds.min[0]);
    minY = Math.min(minY, b.bounds.min[1]);
    minZ = Math.min(minZ, b.bounds.min[2]);
    maxX = Math.max(maxX, b.bounds.max[0]);
    maxY = Math.max(maxY, b.bounds.max[1]);
    maxZ = Math.max(maxZ, b.bounds.max[2]);
    if (b.fixed) {
      fMinX = Math.min(fMinX, b.bounds.min[0]);
      fMinY = Math.min(fMinY, b.bounds.min[1]);
      fMinZ = Math.min(fMinZ, b.bounds.min[2]);
      fMaxX = Math.max(fMaxX, b.bounds.max[0]);
      fMaxY = Math.max(fMaxY, b.bounds.max[1]);
      fMaxZ = Math.max(fMaxZ, b.bounds.max[2]);
    }
  }
  const hasFixed = anchorFixed && Number.isFinite(fMinX);
  const center: Point = options.center ?? (
    hasFixed
      ? [0.5 * (fMinX + fMaxX), 0.5 * (fMinY + fMaxY), 0.5 * (fMinZ + fMaxZ)]
      : Number.isFinite(minX)
        ? [0.5 * (minX + maxX), 0.5 * (minY + maxY), 0.5 * (minZ + maxZ)]
        : [0, 0, 0]
  );
  const diag = Number.isFinite(minX)
    ? Math.max(10, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ))
    : 50;

  // For axial explosions, pre-rank moving bodies by their projection along `rawAxis`
  // so stacked coaxial parts & fasteners lift monotonically out of bores with zero collision.
  const axialDispById = new Map<string, number>();
  if (rawAxis && explodeScale !== 0) {
    const moving = solved.resolvedBodies
      .filter(b => !(anchorFixed && b.fixed))
      .map(b => {
        const bCenter: Point = [
          0.5 * (b.bounds.min[0] + b.bounds.max[0]),
          0.5 * (b.bounds.min[1] + b.bounds.max[1]),
          0.5 * (b.bounds.min[2] + b.bounds.max[2]),
        ];
        const proj = dotSub(bCenter, center, rawAxis);
        const halfExtent =
          0.5 * (
            Math.abs(rawAxis[0]) * (b.bounds.max[0] - b.bounds.min[0]) +
            Math.abs(rawAxis[1]) * (b.bounds.max[1] - b.bounds.min[1]) +
            Math.abs(rawAxis[2]) * (b.bounds.max[2] - b.bounds.min[2])
          );
        return { id: b.id, proj, halfExtent };
      })
      .sort((a, b) => a.proj - b.proj);
    // Group parts at nearly the same axial level (e.g. symmetric fastener kits) so they lift together.
    let levelIdx = 0;
    let prevProj = moving.length > 0 ? moving[0].proj : 0;
    const baseGap = diag * 0.14;
    for (let k = 0; k < moving.length; k++) {
      if (k > 0 && Math.abs(moving[k].proj - prevProj) > 2.0) {
        levelIdx++;
        prevProj = moving[k].proj;
      }
      const sign = moving[k].proj >= -1e-4 ? 1 : -1;
      const dist = (baseGap * (levelIdx + 1) + Math.abs(moving[k].proj) * 0.45) * explodeScale;
      axialDispById.set(moving[k].id, sign * dist);
    }
  }

  const transforms: Record<string, Matrix4> = {};
  const poses: Record<string, RigidPose3D> = {};
  const displacements: Record<string, Point> = {};
  const resolvedBodies: ResolvedAssemblyBody[] = [];

  for (let i = 0; i < solved.resolvedBodies.length; i++) {
    const b = solved.resolvedBodies[i];
    const bCenter: Point = [
      0.5 * (b.bounds.min[0] + b.bounds.max[0]),
      0.5 * (b.bounds.min[1] + b.bounds.max[1]),
      0.5 * (b.bounds.min[2] + b.bounds.max[2]),
    ];
    let disp: Point = [0, 0, 0];
    if (!(anchorFixed && b.fixed) && explodeScale !== 0) {
      const offsetVec = sub(bCenter, center);
      if (rawAxis) {
        const axialShift = axialDispById.get(b.id) ?? diag * 0.15 * explodeScale;
        disp = scale(rawAxis, axialShift);
      } else {
        const dist = len(offsetVec);
        const dir = dist > 1e-4 ? scale(offsetVec, 1 / dist) : FALLBACK_DIR;
        const mag = Math.max(dist, diag * 0.18) * explodeScale * 0.65;
        disp = scale(dir, mag);
      }
    }

    const expPose: RigidPose3D = {
      position: add(b.pose.position, disp),
      rotation: b.pose.rotation,
    };
    const mat4 = poseToMatrix4Tuple(expPose);
    transforms[b.id] = mat4;
    poses[b.id] = expPose;
    displacements[b.id] = disp;

    const expBrep = transformBrep(b.localBrep, {
      matrix: quatToMat3(expPose.rotation),
      offset: expPose.position,
    });
    const expAnchors: Record<string, PartAnchor3D> = {};
    for (const [k, a] of Object.entries(b.worldAnchors)) {
      expAnchors[k] = transformPartAnchor(a, { position: disp, rotation: [0, 0, 0, 1] });
    }

    resolvedBodies.push({
      ...b,
      pose: expPose,
      transform: mat4,
      brep: expBrep,
      bounds: brepEnclosingBounds(expBrep),
      worldAnchors: expAnchors,
    });
  }

  return {
    scale: explodeScale,
    center,
    axis: rawAxis,
    transforms,
    poses,
    displacements,
    resolvedBodies,
  };
}

function sanitizeStepDefId(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_.-]/g, '_');
}

/**
 * Export a solved assembly (optionally in its exploded state) as a multi-level STEP AP242 assembly
 * preserving subassembly hierarchy, shared part definitions, and exact rigid placements.
 */
export function exportSolvedAssemblyStep(
  solved: AssemblySolveResult,
  options: ExportSolvedAssemblyStepOptions = {},
): string {
  const bodies = options.exploded ? options.exploded.resolvedBodies : solved.resolvedBodies;
  const bodyById = indexById(bodies);
  const definitions: StepAssemblyDefinition[] = [];
  const defById = new Map<string, StepAssemblyDefinition>();
  const brepDefMap = new WeakMap<Brep, string>();

  const ensureLeafDef = (body: ResolvedAssemblyBody): string => {
    const existing = brepDefMap.get(body.localBrep);
    if (existing) return existing;
    const base = sanitizeStepDefId(`PART_${body.partNumber}`);
    let defId = base;
    let suffix = 2;
    while (defById.has(defId)) defId = `${base}_${suffix++}`;
    const def: StepAssemblyDefinition = {
      id: defId,
      name: body.name,
      breps: [body.localBrep],
      occurrences: [],
    };
    defById.set(defId, def);
    brepDefMap.set(body.localBrep, defId);
    definitions.push(def);
    return defId;
  };

  const buildSubDef = (asm: AssemblyLike, defId: string, prefix: string | null): StepAssemblyDefinition => {
    const occurrences: StepAssemblyOccurrence[] = [];
    for (const p of asm.parts) {
      const fullId = prefix ? `${prefix}/${p.id}` : p.id;
      const body = bodyById.get(fullId)!;
      const partDefId = ensureLeafDef(body);
      const placement: StepPlacement = {
        matrix: quatToMat3(body.pose.rotation),
        offset: body.pose.position,
      };
      occurrences.push({
        id: sanitizeStepDefId(fullId),
        name: body.name,
        definitionId: partDefId,
        placement,
        referenceDesignator: fullId,
      });
    }
    for (const sub of asm.subassemblies) {
      const subPath = prefix ? `${prefix}/${sub.id}` : sub.id;
      const subDefId = sanitizeStepDefId(`SUB_${subPath}`);
      buildSubDef(sub.assembly, subDefId, subPath);
      occurrences.push({
        id: sanitizeStepDefId(subPath),
        name: sub.name,
        definitionId: subDefId,
        // Child occurrences already hold solved world placements, so subassembly container uses identity placement.
        placement: STEP_IDENTITY_PLACEMENT,
        referenceDesignator: subPath,
      });
    }
    const def: StepAssemblyDefinition = {
      id: defId,
      name: asm.name,
      breps: [],
      occurrences,
    };
    defById.set(defId, def);
    definitions.push(def);
    return def;
  };

  const rootId = sanitizeStepDefId(`ASM_${solved.assembly.name}`);
  buildSubDef(solved.assembly, rootId, null);

  return exportStepAssembly(
    {
      schema: options.schema ?? 'AP242',
      rootId,
      definitions,
    },
    {
      ...options,
      schema: options.schema ?? 'AP242',
    },
  );
}

/** Import a multi-level STEP AP214/AP242 assembly graph back into structured definitions & placements. */
export function importAssemblyFromStep(
  stepText: string,
  options?: StepAssemblyImportOptions,
): StepAssembly {
  return importStepAssembly(stepText, options);
}
