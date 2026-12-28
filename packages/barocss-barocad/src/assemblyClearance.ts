import { bodyKey, emptyDoc, prefixDoc, unwrapTransformNodeIndex, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import {
  booleanAnalytic,
  brepMassProperties,
  measureMinClearance,
  partBreps,
  type Brep,
  type EvalResult,
} from '@barocss/cad-model/engine';
import {
  collectBearingsForNodes,
  collectDrivesForNodes,
  collectOringsForNodes,
  getUpstreamNodeRefs,
  remapNodeRefs,
} from './compiler/pathAndSweepBuilders.js';
import { collectRingsForNodes } from './compiler/wave7bMechanicalBuilders.js';
import {
  cloneEnvWithSymbols,
  combineAdditiveDim,
  evaluateBarocadExprDetailed,
  getOrAttachEnvSymbols,
} from './expr.js';
import type { BodyRecord } from './compiler/types.js';
import type { BarocadCheckResult, BarocadCompileSuccess } from './types.js';
import {
  aabbGapMm,
  buildMeshBvh,
  collectBodyBroadphasePairs,
  meshBvhsOverlapOrNear,
  type Aabb3,
  type MeshBvh,
} from './clearanceMeshBvh.js';
import {
  detectCoplanarOverlaps,
  type CoplanarOverlapEntry,
  type CoplanarOverlapPlane,
  type CoplanarPlaneAxis,
} from './coplanarOverlap.js';
export type { CoplanarOverlapEntry, CoplanarOverlapPlane, CoplanarPlaneAxis };

export type BarocadClearanceStatus = 'interference' | 'contained' | 'touching' | 'tight' | 'clear';

export interface AssemblyPairClearance {
  readonly bodyA: string;
  readonly bodyB: string;
  readonly minClearanceMm: number;
  readonly interferenceVolumeMm3: number;
  readonly status: BarocadClearanceStatus;
}

export interface AssemblyClearanceOptions {
  /** Threshold below which non-touching gaps are classified as `'tight'` (default: `0.5` mm). */
  readonly tightClearanceMm?: number;
  /** Surface contact tolerance (default: `1e-3` mm). */
  readonly touchToleranceMm?: number;
  /** Minimum Boolean intersection volume to flag as `'interference'` (default: `1e-4` mm³). */
  readonly interferenceVolumeTolMm3?: number;
  /** Angular tessellation hint passed to `@barocss/cad` `measureMinClearance`. */
  readonly segmentsPerQuarter?: number;
  /** Per-pair Boolean deadline in ms passed to `@barocss/cad` `measureMinClearance`. */
  readonly pairBudgetMs?: number;
  /**
   * Optional total Stage-2 exact Boolean volume budget (ms) for large broadphase sweeps
   * (`maxDistanceMm !== undefined` and `bodies.length >= 32`). Once exceeded, remaining
   * BVH-proven intersecting pairs are still reported as `status: 'interference'` with
   * `interferenceVolumeMm3: 0` (never fabricated) so dense 100-500 body sweeps finish fast.
   */
  readonly maxExactBooleanMs?: number;
  /**
   * Optional AABB broadphase cutoff in mm. When set (finite `>= 0`), pairs whose conservative
   * AABB gap exceeds `Math.max(maxDistanceMm, touchToleranceMm)` skip narrowphase B-Rep distance
   * measurement and are omitted from `pairs`. Omit to measure all pairs.
   */
  readonly maxDistanceMm?: number;
  /** Pairs of body IDs to skip during assembly analysis. */
  readonly ignorePairs?: readonly (readonly [string, string])[];
  /** Skip pairs belonging to the same welded `frame` node (default: `true`). */
  readonly excludeIntraFrame?: boolean;
}

export interface AssemblyClearanceReport {
  readonly pairs: readonly AssemblyPairClearance[];
  readonly overlappingPairs: readonly AssemblyPairClearance[];
  readonly containedPairs: readonly AssemblyPairClearance[];
  readonly tightClearancePairs: readonly AssemblyPairClearance[];
  readonly minClearanceMm: number | null;
  readonly totalInterferenceVolumeMm3: number;
  readonly hasInterference: boolean;
  readonly exactVolumeDeferredCount?: number;
  readonly coplanarOverlaps?: readonly CoplanarOverlapEntry[];
}

export interface DeferredAssemblyCheckSpec {
  readonly lineNo: number;
  readonly expr: string;
  readonly lhsRaw: string;
  readonly op: string;
  readonly rhsRaw: string;
  readonly scopePrefix?: string;
  readonly env: Record<string, number>;
}

interface PreparedBody {
  readonly id: string;
  readonly key: string;
  readonly nodeIdx?: number;
  readonly getBrep: () => Brep | null;
  readonly aabb: Aabb3;
  readonly bvh: MeshBvh | null;
  readonly mesh?: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number>; readonly normals?: ArrayLike<number> };
  readonly isClosed: boolean;
  readonly isTransmissive: boolean;
  readonly decalOfKey?: string;
  readonly frameRootIdx?: number;
}

function aabbStrictlyEncloses(outer: Aabb3, inner: Aabb3, tol: number): boolean {
  return (
    outer.minX < inner.minX - tol &&
    outer.maxX > inner.maxX + tol &&
    outer.minY < inner.minY - tol &&
    outer.maxY > inner.maxY + tol &&
    outer.minZ < inner.minZ - tol &&
    outer.maxZ > inner.maxZ + tol
  );
}

function isBodyTransmissive(
  doc: StudioDoc,
  key: string,
  bodyAppearances?: Readonly<Record<string, { readonly transmission?: number; readonly opacity?: number }>>,
): boolean {
  const app = bodyAppearances?.[key] ?? doc.render?.appearances?.[key];
  if (!app) return false;
  return (
    (typeof app.transmission === 'number' && Number.isFinite(app.transmission) && app.transmission >= 0.2) ||
    (typeof app.opacity === 'number' && Number.isFinite(app.opacity) && app.opacity <= 0.75)
  );
}

const DEFAULT_TIGHT_CLEARANCE_MM = 0.5;
const DEFAULT_TOUCH_TOL_MM = 1e-3;
const DEFAULT_INTERFERENCE_VOL_TOL_MM3 = 1e-4;
const ASM_QUERY_RE = /\b(?:clearance|interference)\s*\(/i;
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const VOLUME_DIM = 'compound:3:0' as const;

export function containsAssemblyQuery(raw: string): boolean {
  return ASM_QUERY_RE.test(raw);
}

function validateNonNegativeFiniteOption(val: number | undefined, fallback: number, name: string): number {
  if (val === undefined) return fallback;
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
    throw new RangeError(`analyzeBarocadAssemblyClearance: ${name} must be a finite number >= 0 (got ${String(val)})`);
  }
  return val;
}

function validatePositiveFiniteOption(val: number | undefined, name: string): number | undefined {
  if (val === undefined) return undefined;
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
    throw new RangeError(`analyzeBarocadAssemblyClearance: ${name} must be a finite number > 0 (got ${String(val)})`);
  }
  return val;
}

function computeBodyAabbFromMesh(mesh: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> }): Aabb3 | null {
  if (!mesh || mesh.indices.length < 3 || mesh.positions.length < 9) return null;
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  const pos = mesh.positions;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const x = pos[i];
    const y = pos[i + 1];
    const z = pos[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new RangeError('Assembly clearance encountered non-finite mesh vertex coordinates');
    }
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function computeBodyAabbFromBrep(brep: Brep): Aabb3 | null {
  if (!brep || !Array.isArray(brep.faces) || brep.faces.length === 0) return null;
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  let hasPt = false;
  for (const v of brep.vertices) {
    const [x, y, z] = v.point;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new RangeError('Assembly clearance encountered non-finite B-Rep vertex coordinates');
    }
    hasPt = true;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  for (const f of brep.faces) {
    const surf = f.surface as { controlPoints?: readonly (readonly (readonly [number, number, number])[])[] } | undefined;
    const cps = surf?.controlPoints;
    if (!Array.isArray(cps)) continue;
    for (const row of cps) {
      if (!Array.isArray(row)) continue;
      for (const pt of row) {
        const [x, y, z] = pt;
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          throw new RangeError('Assembly clearance encountered non-finite B-Rep control point');
        }
        hasPt = true;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    }
  }
  return hasPt ? { minX, minY, minZ, maxX, maxY, maxZ } : null;
}

function nowMs(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

function measurePreparedPair(
  a: PreparedBody,
  b: PreparedBody,
  touchTol: number,
  interferenceVolTol: number,
  segmentsPerQuarter?: number,
  pairBudgetMs?: number,
  maxDistanceMm?: number,
  exactBudgetState?: { readonly limitMs: number; spentMs: number; deferredCount: number },
): { minClearanceMm: number; interferenceVolumeMm3: number; interfering: boolean } | null {
  const boxGap = aabbGapMm(a.aabb, b.aabb);
  if (maxDistanceMm !== undefined && boxGap > Math.max(maxDistanceMm, touchTol)) {
    return null;
  }

  let runExactBoolean = boxGap <= touchTol;
  if (a.bvh && b.bvh) {
    const np = meshBvhsOverlapOrNear(
      a.bvh,
      b.bvh,
      touchTol,
      maxDistanceMm ?? Math.max(touchTol + 0.25, boxGap),
      a.isClosed,
      b.isClosed,
    );
    if (maxDistanceMm !== undefined && !np.withinDist) {
      return null;
    }
    if (!np.intersecting && !np.contained && !np.budgetExceeded) {
      // Meshes do not intersect and neither encloses the other: skip heavy exact B-Rep Boolean.
      runExactBoolean = false;
      if (maxDistanceMm !== undefined && np.minDistUpper > touchTol + 0.05) {
        return { minClearanceMm: np.minDistUpper, interferenceVolumeMm3: 0, interfering: false };
      }
      if (maxDistanceMm !== undefined && np.minDistUpper <= touchTol) {
        return { minClearanceMm: Math.max(0, np.minDistUpper), interferenceVolumeMm3: 0, interfering: false };
      }
    } else if (exactBudgetState && exactBudgetState.spentMs >= exactBudgetState.limitMs) {
      // BVH triangle narrowphase already proved real interference/containment; defer exact Boolean
      // volume honestly (0, never fabricated) once the sweep's exact-volume budget is exhausted.
      if (np.intersecting || np.contained) {
        exactBudgetState.deferredCount++;
        return { minClearanceMm: 0, interferenceVolumeMm3: 0, interfering: true };
      }
      return { minClearanceMm: Math.max(0, np.minDistUpper), interferenceVolumeMm3: 0, interfering: false };
    } else {
      runExactBoolean = true;
    }
  }

  const stage2T0 = exactBudgetState ? nowMs() : 0;
  const brepA = a.getBrep();
  const brepB = b.getBrep();
  if (!brepA || !brepB) {
    if (exactBudgetState) exactBudgetState.spentMs += nowMs() - stage2T0;
    return null;
  }
  const res = measureMinClearance(brepA, brepB, {
    touchToleranceMm: touchTol,
    exactCurvedBoolean: runExactBoolean,
    ...(segmentsPerQuarter !== undefined ? { segmentsPerQuarter } : {}),
    ...(pairBudgetMs !== undefined ? { pairBudgetMs } : {}),
  });
  let rawVol = 0;
  let exactKnown = Boolean(res.exactBooleanChecked);
  if (res.exactBooleanChecked) {
    rawVol = res.exactIntersectionVolumeMm3 ?? 0;
  } else if (res.interfering) {
    // `measureMinClearance` skips Boolean volume computation on pure-planar pairs;
    // compute exact intersection volume via `@barocss/cad` `booleanAnalytic` + `brepMassProperties`.
    try {
      const inter = booleanAnalytic(brepA, brepB, 'intersection', { id: 'asm_inter' });
      exactKnown = true;
      if (inter.bodies.length > 0 && inter.faces.length > 0) {
        const vol = brepMassProperties(inter, 1).volume;
        rawVol = Number.isFinite(vol) && vol > 0 ? vol : 0;
      } else {
        rawVol = 0;
      }
    } catch {
      // Preserve `interfering = true` without fabricating a volume if the Boolean kernel refuses.
      exactKnown = false;
      rawVol = 0;
    }
  }
  if (exactBudgetState) {
    exactBudgetState.spentMs += nowMs() - stage2T0;
  }
  const interferenceVolumeMm3 = Number.isFinite(rawVol) && rawVol > interferenceVolTol ? rawVol : 0;
  const interfering = interferenceVolumeMm3 > 0 || (res.interfering && !exactKnown);
  const rawDist = res.minClearanceMm;
  const minClearanceMm = interfering
    ? 0
    : !Number.isFinite(rawDist)
      ? rawDist
      : rawDist > 0
        ? rawDist
        : 0;
  return { minClearanceMm, interferenceVolumeMm3, interfering };
}

function pairSetKey(a: string, b: string): string {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

function unionAabb(a: Aabb3, b: Aabb3): Aabb3 {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    minZ: Math.min(a.minZ, b.minZ),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
    maxZ: Math.max(a.maxZ, b.maxZ),
  };
}

function resolveConservativeAabb(
  brep: Brep,
  evalBody: { readonly mesh: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> } } | undefined,
): Aabb3 | null {
  const meshBox = evalBody ? computeBodyAabbFromMesh(evalBody.mesh) : null;
  if (evalBody && !meshBox) return null;
  const brepBox = computeBodyAabbFromBrep(brep);
  if (meshBox && brepBox) return unionAabb(meshBox, brepBox);
  return brepBox ?? meshBox;
}

function buildFrameRootByBodyKey(doc: StudioDoc, candidateKeys: readonly string[]): Map<string, number> {
  const map = new Map<string, number>();
  const nodes = doc.nodes ?? [];
  const matchers: { baseKey: string; partPrefix: string; rootIdx: number }[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const rootIdx = unwrapTransformNodeIndex(nodes, i);
    if (nodes[rootIdx]?.kind !== 'frame') continue;
    const baseKey = bodyKey({ node: i, side: 'solid' }, nodes);
    const part0Key = bodyKey({ node: i, side: 'part0' }, nodes);
    const partPrefix = part0Key.endsWith('0') ? part0Key.slice(0, -1) : `${baseKey}_part`;
    matchers.push({ baseKey, partPrefix, rootIdx });
  }
  if (matchers.length === 0) return map;
  for (const k of candidateKeys) {
    for (const m of matchers) {
      if (k === m.baseKey || (k.startsWith(m.partPrefix) && /^\d+$/.test(k.slice(m.partPrefix.length)))) {
        map.set(k, m.rootIdx);
        break;
      }
    }
  }
  return map;
}

function extractSingleNodeBrep(doc: StudioDoc, nodeIdx: number, targetSide: string, targetKey: string): Brep | null {
  const nodes = doc.nodes ?? [];
  if (nodeIdx < 0 || nodeIdx >= nodes.length) return null;
  const visited = new Set<number>();
  const stack: number[] = [nodeIdx];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur < 0 || cur >= nodes.length || visited.has(cur)) continue;
    visited.add(cur);
    for (const ref of getUpstreamNodeRefs(nodes[cur])) {
      if (!visited.has(ref)) stack.push(ref);
    }
  }
  const sorted = [...visited].sort((x, y) => x - y);
  const oldToNew = new Map<number, number>();
  const subNodes: ModelNode[] = [];
  for (const oldIdx of sorted) {
    oldToNew.set(oldIdx, subNodes.length);
    const remapped = remapNodeRefs(nodes[oldIdx], oldToNew);
    subNodes.push({ ...(remapped as Record<string, unknown>), id: nodes[oldIdx]?.id ?? `n${oldIdx}` } as ModelNode);
  }
  const subBearings = collectBearingsForNodes(subNodes, doc.bearings?.rows);
  const subDrives = collectDrivesForNodes(subNodes, doc.drives?.rows);
  const subOrings = collectOringsForNodes(subNodes, doc.orings?.rows);
  const subRings = collectRingsForNodes(subNodes, doc.rings?.rows);
  const subDoc = prefixDoc({
    ...emptyDoc(),
    parameters: { ...(doc.parameters ?? {}) },
    nodes: subNodes,
    ...(subBearings ? { bearings: subBearings } : {}),
    ...(subDrives ? { drives: subDrives } : {}),
    ...(subOrings ? { orings: subOrings } : {}),
    ...(subRings ? { rings: subRings } : {}),
    ...(doc.connectors ? { connectors: doc.connectors } : {}),
  }, subNodes.length);
  const entries = partBreps(subDoc);
  const hit = entries.find((e) => e.key === targetKey);
  if (hit) return hit.brep;
  const lastNewIdx = oldToNew.get(nodeIdx);
  if (lastNewIdx !== undefined) {
    const side = targetSide as 'solid' | 'negative' | 'positive' | `part${number}`;
    const fallbackKey = bodyKey({ node: lastNewIdx, side }, subDoc.nodes);
    const fallback = entries.find((e) => e.key === fallbackKey);
    if (fallback) return fallback.brep;
  }
  return entries.length === 1 ? entries[0].brep : null;
}

function buildPreparedBodiesFromDoc(
  doc: StudioDoc,
  evalRes: EvalResult | undefined,
  lazyBreps = false,
  bodyAppearances?: Readonly<Record<string, { readonly transmission?: number; readonly opacity?: number }>>,
): PreparedBody[] {
  const docBodies = doc.bodies ?? {};
  const lazyBrepCache = new Map<string, Brep | null>();
  let eagerBrepByKey: Map<string, Brep> | null = null;
  const ensureEagerBreps = (): Map<string, Brep> => {
    if (!eagerBrepByKey) {
      eagerBrepByKey = new Map<string, Brep>();
      for (const entry of partBreps(doc)) {
        eagerBrepByKey.set(entry.key, entry.brep);
      }
    }
    return eagerBrepByKey;
  };

  if (lazyBreps && evalRes?.ok && evalRes.bodies.length > 0) {
    const bodyByKey = new Map<string, (typeof evalRes.bodies)[number]>();
    for (const b of evalRes.bodies) bodyByKey.set(b.key, b);
    const frameRootByKey = buildFrameRootByBodyKey(doc, [...Object.keys(docBodies), ...bodyByKey.keys()]);
    const out: PreparedBody[] = [];
    const seenKeys = new Set<string>();
    const pushLazy = (key: string, id: string, evalBody: (typeof evalRes.bodies)[number]): void => {
      const aabb = computeBodyAabbFromMesh(evalBody.mesh);
      if (!aabb) return;
      const bvh = buildMeshBvh(evalBody.mesh.positions, evalBody.mesh.indices);
      const isClosed = typeof evalBody.volume === 'number' && Number.isFinite(evalBody.volume) && evalBody.volume > 0;
      const frameRootIdx = frameRootByKey.get(key);
      const nodeIdx = evalBody.ref?.node;
      const targetSide = evalBody.ref?.side ?? 'solid';
      const getBrep = (): Brep | null => {
        if (lazyBrepCache.has(key)) return lazyBrepCache.get(key)!;
        if (eagerBrepByKey) {
          const hit = eagerBrepByKey.get(key) ?? null;
          lazyBrepCache.set(key, hit);
          return hit;
        }
        let brep: Brep | null = null;
        if (nodeIdx !== undefined) {
          brep = extractSingleNodeBrep(doc, nodeIdx, targetSide, key);
        }
        if (!brep) {
          brep = ensureEagerBreps().get(key) ?? null;
        }
        lazyBrepCache.set(key, brep);
        return brep;
      };
      const decalOfKey = doc.render?.materials?.[`barocad:decal:${key}`];
      out.push({ id, key, ...(nodeIdx !== undefined ? { nodeIdx } : {}), getBrep, aabb, bvh, mesh: evalBody.mesh, isClosed, isTransmissive: isBodyTransmissive(doc, key, bodyAppearances), ...(decalOfKey ? { decalOfKey } : {}), ...(frameRootIdx !== undefined ? { frameRootIdx } : {}) });
    };
    for (const [key, meta] of Object.entries(docBodies)) {
      const evalBody = bodyByKey.get(key);
      if (!evalBody) continue;
      seenKeys.add(key);
      pushLazy(key, meta.name || key, evalBody);
    }
    for (const [key, evalBody] of bodyByKey) {
      if (seenKeys.has(key)) continue;
      pushLazy(key, key, evalBody);
    }
    return out;
  }

  const brepByKey = ensureEagerBreps();
  const bodyByKey = new Map<string, { readonly volume?: number | null; readonly mesh: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> } }>();
  if (evalRes?.ok) {
    for (const b of evalRes.bodies) {
      bodyByKey.set(b.key, b);
    }
  }
  const frameRootByKey = buildFrameRootByBodyKey(doc, [...Object.keys(docBodies), ...brepByKey.keys()]);
  const out: PreparedBody[] = [];
  const seenKeys = new Set<string>();
  const pushBody = (key: string, id: string, brep: Brep): void => {
    const evalBody = bodyByKey.get(key);
    const aabb = resolveConservativeAabb(brep, evalBody);
    if (!aabb) return;
    const bvh = evalBody ? buildMeshBvh(evalBody.mesh.positions, evalBody.mesh.indices) : null;
    const isClosed = typeof evalBody?.volume === 'number' && Number.isFinite(evalBody.volume) && evalBody.volume > 0;
    const frameRootIdx = frameRootByKey.get(key);
    const decalOfKey = doc.render?.materials?.[`barocad:decal:${key}`];
    out.push({ id, key, getBrep: () => brep, aabb, bvh, ...(evalBody ? { mesh: evalBody.mesh } : {}), isClosed, isTransmissive: isBodyTransmissive(doc, key, bodyAppearances), ...(decalOfKey ? { decalOfKey } : {}), ...(frameRootIdx !== undefined ? { frameRootIdx } : {}) });
  };
  for (const [key, meta] of Object.entries(docBodies)) {
    const brep = brepByKey.get(key);
    if (!brep) continue;
    seenKeys.add(key);
    pushBody(key, meta.name || key, brep);
  }
  for (const [key, brep] of brepByKey) {
    if (seenKeys.has(key)) continue;
    pushBody(key, key, brep);
  }
  return out;
}

/**
 * Analyzes pairwise minimum Euclidean clearance (mm) and exact Boolean intersection volume (mm³)
 * across all compiled solid/sheet bodies using AABB broadphase and `@barocss/cad` `measureMinClearance`.
 */
export function analyzeBarocadAssemblyClearance(
  result: BarocadCompileSuccess,
  options: AssemblyClearanceOptions = {},
): AssemblyClearanceReport {
  if (!result || result.ok !== true || !result.doc) {
    throw new TypeError('analyzeBarocadAssemblyClearance requires a successful BarocadCompileSuccess result');
  }
  const tightClearanceMm = validateNonNegativeFiniteOption(options.tightClearanceMm, DEFAULT_TIGHT_CLEARANCE_MM, 'tightClearanceMm');
  const touchTol = validateNonNegativeFiniteOption(options.touchToleranceMm, DEFAULT_TOUCH_TOL_MM, 'touchToleranceMm');
  const interferenceVolTol = validateNonNegativeFiniteOption(
    options.interferenceVolumeTolMm3,
    DEFAULT_INTERFERENCE_VOL_TOL_MM3,
    'interferenceVolumeTolMm3',
  );
  const segmentsPerQuarter = validatePositiveFiniteOption(options.segmentsPerQuarter, 'segmentsPerQuarter');
  if (segmentsPerQuarter !== undefined && !Number.isInteger(segmentsPerQuarter)) {
    throw new RangeError(`analyzeBarocadAssemblyClearance: segmentsPerQuarter must be an integer > 0 (got ${segmentsPerQuarter})`);
  }
  const pairBudgetMs = validatePositiveFiniteOption(options.pairBudgetMs, 'pairBudgetMs');
  const maxDistanceMm = options.maxDistanceMm === undefined
    ? undefined
    : validateNonNegativeFiniteOption(options.maxDistanceMm, 0, 'maxDistanceMm');

  const ignored = new Set<string>();
  for (const pair of options.ignorePairs ?? []) {
    if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && typeof pair[1] === 'string') {
      ignored.add(pairSetKey(pair[0], pair[1]));
    }
  }

  const useLazyBreps = maxDistanceMm !== undefined && Boolean(result.evalResult?.ok && result.evalResult.bodies.length >= 32);
  const bodies = buildPreparedBodiesFromDoc(result.doc, result.evalResult, useLazyBreps, result.render?.bodyAppearances);
  if (bodies.length < 2) {
    return {
      pairs: [],
      overlappingPairs: [],
      containedPairs: [],
      tightClearancePairs: [],
      minClearanceMm: null,
      totalInterferenceVolumeMm3: 0,
      hasInterference: false,
    };
  }

  const pairs: AssemblyPairClearance[] = [];
  const overlappingPairs: AssemblyPairClearance[] = [];
  const containedPairs: AssemblyPairClearance[] = [];
  const tightClearancePairs: AssemblyPairClearance[] = [];
  let minClearanceMm = Infinity;
  let totalInterferenceVolumeMm3 = 0;
  let hasInterference = false;

  const excludeIntraFrame = options.excludeIntraFrame !== false;
  const effectivePairBudgetMs = pairBudgetMs ?? (bodies.length >= 32 ? 150 : undefined);
  const maxExactBooleanMs = validatePositiveFiniteOption(options.maxExactBooleanMs, 'maxExactBooleanMs');
  const exactBudgetState = maxDistanceMm !== undefined && (maxExactBooleanMs !== undefined || bodies.length >= 32)
    ? { limitMs: maxExactBooleanMs ?? 1500, spentMs: 0, deferredCount: 0 }
    : undefined;
  const candidatePairs: [number, number][] = maxDistanceMm !== undefined
    ? collectBodyBroadphasePairs(bodies.map((b) => b.aabb), Math.max(maxDistanceMm, touchTol))
    : [];
  const coplanarPairs: [number, number][] = [];
  const visitPair = (i: number, j: number): void => {
    const a = bodies[i];
    const b = bodies[j];
    if (excludeIntraFrame && a.frameRootIdx !== undefined && a.frameRootIdx === b.frameRootIdx) return;
    if (a.decalOfKey === b.key || b.decalOfKey === a.key) return;
    if (ignored.has(pairSetKey(a.id, b.id)) || ignored.has(pairSetKey(a.key, b.key))) return;
    if (aabbGapMm(a.aabb, b.aabb) <= 0.05) coplanarPairs.push([i, j]);
    const measured = measurePreparedPair(a, b, touchTol, interferenceVolTol, segmentsPerQuarter, effectivePairBudgetMs, maxDistanceMm, exactBudgetState);
    if (!measured) return;
    let status: BarocadClearanceStatus;
    if (measured.interfering) {
      const opticalContained =
        (a.isTransmissive && aabbStrictlyEncloses(a.aabb, b.aabb, touchTol)) ||
        (b.isTransmissive && aabbStrictlyEncloses(b.aabb, a.aabb, touchTol));
      status = opticalContained ? 'contained' : 'interference';
    } else if (measured.minClearanceMm <= touchTol) {
      status = 'touching';
    } else if (measured.minClearanceMm < tightClearanceMm) {
      status = 'tight';
    } else {
      status = 'clear';
    }
    const entry: AssemblyPairClearance = {
      bodyA: a.id,
      bodyB: b.id,
      minClearanceMm: measured.minClearanceMm,
      interferenceVolumeMm3: measured.interferenceVolumeMm3,
      status,
    };
    pairs.push(entry);
    if (status === 'interference') {
      hasInterference = true;
      overlappingPairs.push(entry);
      totalInterferenceVolumeMm3 += entry.interferenceVolumeMm3;
    } else if (status === 'contained') {
      containedPairs.push(entry);
    } else if (status === 'tight') {
      tightClearancePairs.push(entry);
    }
    if (status !== 'contained' && entry.minClearanceMm < minClearanceMm) {
      minClearanceMm = entry.minClearanceMm;
    }
  };
  if (maxDistanceMm !== undefined) {
    for (let k = 0; k < candidatePairs.length; k++) {
      visitPair(candidatePairs[k][0], candidatePairs[k][1]);
    }
  } else {
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        visitPair(i, j);
      }
    }
  }

  const coplanarOverlaps = detectCoplanarOverlaps(bodies, coplanarPairs);
  return {
    pairs,
    overlappingPairs,
    containedPairs,
    tightClearancePairs,
    minClearanceMm: pairs.length === 0 || !Number.isFinite(minClearanceMm) ? null : minClearanceMm,
    totalInterferenceVolumeMm3,
    hasInterference,
    ...(exactBudgetState && exactBudgetState.deferredCount > 0 ? { exactVolumeDeferredCount: exactBudgetState.deferredCount } : {}),
    ...(coplanarOverlaps.length > 0 ? { coplanarOverlaps } : {}),
  };
}

interface ParsedAssemblyQuery {
  readonly fn: 'clearance' | 'interference';
  readonly argA: string;
  readonly argB: string;
  readonly placeholder: string;
  readonly start: number;
  readonly end: number;
}

function rewriteAssemblyQueries(
  raw: string,
  nextIdx: { value: number },
): { rewritten: string; queries: ParsedAssemblyQuery[] } {
  const queries: ParsedAssemblyQuery[] = [];
  let out = '';
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    const isWordStart = (i === 0 || !/[A-Za-z0-9_.]/.test(raw[i - 1])) && /[A-Za-z]/.test(ch);
    if (isWordStart) {
      const m = raw.slice(i).match(/^(clearance|interference)\s*\(/i);
      if (m) {
        const fn = m[1].toLowerCase() as 'clearance' | 'interference';
        const openIdx = i + m[0].length - 1;
        let depth = 1;
        let closeIdx = -1;
        for (let k = openIdx + 1; k < raw.length; k++) {
          if (raw[k] === '(') depth++;
          else if (raw[k] === ')') {
            depth--;
            if (depth === 0) { closeIdx = k; break; }
          }
        }
        if (closeIdx < 0) {
          throw new Error(`Unterminated ${fn}(...) call in check expression "${raw}"`);
        }
        const inside = raw.slice(openIdx + 1, closeIdx);
        const args = inside.split(',').map((s) => s.trim());
        if (args.length !== 2 || !args[0] || !args[1]) {
          throw new Error(`${fn}(...) requires exactly 2 body/part identifiers (got "${inside.trim()}")`);
        }
        if (!IDENT_RE.test(args[0]) || !IDENT_RE.test(args[1])) {
          throw new Error(`${fn}(...) arguments must be body/part identifiers (got "${args[0]}", "${args[1]}")`);
        }
        const placeholder = `__barocad_asm_q_${nextIdx.value++}`;
        queries.push({ fn, argA: args[0], argB: args[1], placeholder, start: i, end: closeIdx + 1 });
        out += placeholder;
        i = closeIdx + 1;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return { rewritten: out, queries };
}

function qualifyExprWithResolvedQueries(
  raw: string,
  queries: readonly ParsedAssemblyQuery[],
  resolvedPairs: readonly (readonly [string, string])[],
): string {
  if (queries.length === 0) return raw;
  let out = '';
  let cursor = 0;
  for (let i = 0; i < queries.length; i++) {
    const q = queries[i];
    const [rA, rB] = resolvedPairs[i];
    out += raw.slice(cursor, q.start) + `${q.fn}(${rA}, ${rB})`;
    cursor = q.end;
  }
  out += raw.slice(cursor);
  return out;
}

function resolveGroupBodies(
  rawId: string,
  scopePrefix: string | undefined,
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  doc: StudioDoc,
  preparedByKey: ReadonlyMap<string, PreparedBody>,
  fnName: string,
  displayPair: string,
): { resolvedName: string; bodies: PreparedBody[] } {
  const candidates = scopePrefix && !rawId.includes('.')
    ? [`${scopePrefix}.${rawId}`, rawId]
    : [rawId];

  for (const name of candidates) {
    const exact = emittedBodies.get(name);
    if (exact) {
      const sides: readonly ('solid' | `part${number}`)[] = exact.partCount && exact.partCount > 1
        ? Array.from({ length: exact.partCount }, (_, k) => `part${k}` as const)
        : ['solid'];
      const bodies: PreparedBody[] = [];
      for (const side of sides) {
        const key = bodyKey({ node: exact.nodeIdx, side }, doc.nodes);
        const prep = preparedByKey.get(key);
        if (prep) bodies.push(prep);
      }
      if (bodies.length > 0) return { resolvedName: name, bodies };
    }
    const prefix = `${name}.`;
    const matched: PreparedBody[] = [];
    for (const [emittedId, rec] of emittedBodies) {
      if (!emittedId.startsWith(prefix)) continue;
      const sides: readonly ('solid' | `part${number}`)[] = rec.partCount && rec.partCount > 1
        ? Array.from({ length: rec.partCount }, (_, k) => `part${k}` as const)
        : ['solid'];
      for (const side of sides) {
        const key = bodyKey({ node: rec.nodeIdx, side }, doc.nodes);
        const prep = preparedByKey.get(key);
        if (prep) matched.push(prep);
      }
    }
    if (matched.length > 0) return { resolvedName: name, bodies: matched };
  }
  throw new Error(`Unknown body or part "${rawId}" in ${fnName}(${displayPair})`);
}

/**
 * Aggregates pairwise clearance/interference measurements for a deferred `check` query.
 * Throws instead of silently clamping to `0` when any measurement or aggregate is non-finite.
 */
export function resolveAssemblyQueryAggregate(
  fn: 'clearance' | 'interference',
  pairLabel: string,
  measurements: readonly { readonly minClearanceMm: number; readonly interferenceVolumeMm3: number }[],
): number {
  let minDist = Infinity;
  let totalVol = 0;
  for (const m of measurements) {
    if (fn === 'clearance') {
      if (!Number.isFinite(m.minClearanceMm)) {
        throw new Error(`Non-finite clearance distance for clearance(${pairLabel}); check for empty or degenerate geometry`);
      }
      if (m.minClearanceMm < minDist) minDist = m.minClearanceMm;
    } else {
      if (!Number.isFinite(m.interferenceVolumeMm3)) {
        throw new Error(`Non-finite interference volume for interference(${pairLabel}); check for empty or degenerate geometry`);
      }
      totalVol += m.interferenceVolumeMm3;
    }
  }
  if (fn === 'clearance') {
    if (!Number.isFinite(minDist)) {
      throw new Error(`Non-finite clearance distance for clearance(${pairLabel}); check for empty or degenerate geometry`);
    }
    return minDist;
  }
  if (!Number.isFinite(totalVol)) {
    throw new Error(`Non-finite interference volume for interference(${pairLabel}); check for empty or degenerate geometry`);
  }
  return totalVol;
}

/**
 * Evaluates deferred `check` statements referencing `clearance(a, b)` or `interference(a, b)`
 * after all parts/subassemblies are instantiated and evaluated into world B-Reps.
 */
export function evaluateDeferredAssemblyChecks(
  deferredChecks: readonly DeferredAssemblyCheckSpec[],
  doc: StudioDoc,
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  evalRes: EvalResult,
  checksOut: BarocadCheckResult[],
  errorsOut: string[],
): void {
  if (deferredChecks.length === 0) return;
  const preparedList = buildPreparedBodiesFromDoc(doc, evalRes);
  const preparedByKey = new Map<string, PreparedBody>();
  for (const p of preparedList) preparedByKey.set(p.key, p);

  const pairCache = new Map<string, { minClearanceMm: number; interferenceVolumeMm3: number; interfering: boolean }>();
  const measureCached = (a: PreparedBody, b: PreparedBody) => {
    const key = pairSetKey(a.key, b.key);
    const hit = pairCache.get(key);
    if (hit) return hit;
    const measured = measurePreparedPair(a, b, DEFAULT_TOUCH_TOL_MM, DEFAULT_INTERFERENCE_VOL_TOL_MM3)!;
    pairCache.set(key, measured);
    return measured;
  };

  for (const dc of deferredChecks) {
    try {
      const nextIdx = { value: 0 };
      const lhsRw = rewriteAssemblyQueries(dc.lhsRaw, nextIdx);
      const rhsRw = rewriteAssemblyQueries(dc.rhsRaw, nextIdx);
      const allQueries = [...lhsRw.queries, ...rhsRw.queries];
      const evalEnv = cloneEnvWithSymbols(dc.env);
      const syms = getOrAttachEnvSymbols(evalEnv);

      const lhsResolvedPairs: [string, string][] = [];
      const rhsResolvedPairs: [string, string][] = [];
      for (let qi = 0; qi < allQueries.length; qi++) {
        const q = allQueries[qi];
        if (q.argA === q.argB) {
          throw new Error(`Cannot evaluate ${q.fn}(${q.argA}, ${q.argB}) on the same body/part`);
        }
        const pairLabel = `${q.argA}, ${q.argB}`;
        const resA = resolveGroupBodies(q.argA, dc.scopePrefix, emittedBodies, doc, preparedByKey, q.fn, pairLabel);
        const resB = resolveGroupBodies(q.argB, dc.scopePrefix, emittedBodies, doc, preparedByKey, q.fn, pairLabel);
        const keysA = new Set(resA.bodies.map((b) => b.key));
        if (resB.bodies.some((b) => keysA.has(b.key))) {
          throw new Error(`Overlapping body references in ${q.fn}(${q.argA}, ${q.argB})`);
        }
        if (qi < lhsRw.queries.length) lhsResolvedPairs.push([resA.resolvedName, resB.resolvedName]);
        else rhsResolvedPairs.push([resA.resolvedName, resB.resolvedName]);
        const pairMeasurements: { readonly minClearanceMm: number; readonly interferenceVolumeMm3: number }[] = [];
        for (const ba of resA.bodies) {
          for (const bb of resB.bodies) {
            pairMeasurements.push(measureCached(ba, bb));
          }
        }
        const value = resolveAssemblyQueryAggregate(q.fn, pairLabel, pairMeasurements);
        evalEnv[q.placeholder] = value;
        syms.varDims.set(q.placeholder, q.fn === 'clearance' ? 'length' : VOLUME_DIM);
      }

      const lhsDet = evaluateBarocadExprDetailed(lhsRw.rewritten, evalEnv);
      const rhsDet = evaluateBarocadExprDetailed(rhsRw.rewritten, evalEnv);
      const volumeVsScalar =
        (lhsDet.dim === VOLUME_DIM && rhsDet.dim === 'scalar') ||
        (rhsDet.dim === VOLUME_DIM && lhsDet.dim === 'scalar');
      if (!volumeVsScalar) {
        combineAdditiveDim(lhsDet.dim, rhsDet.dim, `check ${dc.op}`);
      }
      const lhs = lhsDet.value;
      const rhs = rhsDet.value;
      const passed = dc.op === '<'
        ? lhs < rhs
        : dc.op === '<='
          ? lhs <= rhs
          : dc.op === '>'
            ? lhs > rhs
            : dc.op === '>='
              ? lhs >= rhs
              : dc.op === '=='
                ? Math.abs(lhs - rhs) < 1e-6
                : Math.abs(lhs - rhs) >= 1e-6;
      const qualifiedLhs = qualifyExprWithResolvedQueries(dc.lhsRaw, lhsRw.queries, lhsResolvedPairs);
      const qualifiedRhs = qualifyExprWithResolvedQueries(dc.rhsRaw, rhsRw.queries, rhsResolvedPairs);
      checksOut.push({ expr: `${qualifiedLhs} ${dc.op} ${qualifiedRhs}`, passed, lhs, rhs });
    } catch (err) {
      errorsOut.push(`Line ${dc.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
