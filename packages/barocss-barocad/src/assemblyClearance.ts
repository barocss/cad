import { bodyKey, unwrapTransformNodeIndex, type StudioDoc } from '@barocss/cad-model/doc';
import {
  booleanAnalytic,
  brepMassProperties,
  measureMinClearance,
  partBreps,
  type Brep,
  type EvalResult,
} from '@barocss/cad-model/engine';
import {
  cloneEnvWithSymbols,
  combineAdditiveDim,
  evaluateBarocadExprDetailed,
  getOrAttachEnvSymbols,
} from './expr.js';
import type { BodyRecord } from './compiler/types.js';
import type { BarocadCheckResult, BarocadCompileSuccess } from './types.js';

export type BarocadClearanceStatus = 'interference' | 'touching' | 'tight' | 'clear';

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
  readonly tightClearancePairs: readonly AssemblyPairClearance[];
  readonly minClearanceMm: number | null;
  readonly totalInterferenceVolumeMm3: number;
  readonly hasInterference: boolean;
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

interface Aabb3 {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

interface PreparedBody {
  readonly id: string;
  readonly key: string;
  readonly brep: Brep;
  readonly aabb: Aabb3;
  readonly frameRootIdx?: number;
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

function aabbGapMm(a: Aabb3, b: Aabb3): number {
  const dx = Math.max(b.minX - a.maxX, a.minX - b.maxX, 0);
  const dy = Math.max(b.minY - a.maxY, a.minY - b.maxY, 0);
  const dz = Math.max(b.minZ - a.maxZ, a.minZ - b.maxZ, 0);
  return Math.hypot(dx, dy, dz);
}

function measurePreparedPair(
  a: PreparedBody,
  b: PreparedBody,
  touchTol: number,
  interferenceVolTol: number,
  segmentsPerQuarter?: number,
  pairBudgetMs?: number,
  maxDistanceMm?: number,
): { minClearanceMm: number; interferenceVolumeMm3: number; interfering: boolean } | null {
  const boxGap = aabbGapMm(a.aabb, b.aabb);
  if (maxDistanceMm !== undefined && boxGap > Math.max(maxDistanceMm, touchTol)) {
    return null;
  }
  const exactCurvedBoolean = boxGap <= touchTol;
  const res = measureMinClearance(a.brep, b.brep, {
    touchToleranceMm: touchTol,
    exactCurvedBoolean,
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
      const inter = booleanAnalytic(a.brep, b.brep, 'intersection', { id: 'asm_inter' });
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

function buildPreparedBodiesFromDoc(
  doc: StudioDoc,
  evalRes: EvalResult | undefined,
): PreparedBody[] {
  const brepByKey = new Map<string, Brep>();
  for (const entry of partBreps(doc)) {
    brepByKey.set(entry.key, entry.brep);
  }
  const bodyByKey = new Map<string, { readonly mesh: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> } }>();
  if (evalRes?.ok) {
    for (const b of evalRes.bodies) {
      bodyByKey.set(b.key, b);
    }
  }
  const docBodies = doc.bodies ?? {};
  const frameRootByKey = buildFrameRootByBodyKey(doc, [...Object.keys(docBodies), ...brepByKey.keys()]);
  const out: PreparedBody[] = [];
  const seenKeys = new Set<string>();
  for (const [key, meta] of Object.entries(docBodies)) {
    const brep = brepByKey.get(key);
    if (!brep) continue;
    const aabb = resolveConservativeAabb(brep, bodyByKey.get(key));
    if (!aabb) continue;
    seenKeys.add(key);
    const frameRootIdx = frameRootByKey.get(key);
    out.push({ id: meta.name || key, key, brep, aabb, ...(frameRootIdx !== undefined ? { frameRootIdx } : {}) });
  }
  for (const [key, brep] of brepByKey) {
    if (seenKeys.has(key)) continue;
    const aabb = resolveConservativeAabb(brep, bodyByKey.get(key));
    if (!aabb) continue;
    const frameRootIdx = frameRootByKey.get(key);
    out.push({ id: key, key, brep, aabb, ...(frameRootIdx !== undefined ? { frameRootIdx } : {}) });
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

  const bodies = buildPreparedBodiesFromDoc(result.doc, result.evalResult);
  if (bodies.length < 2) {
    return {
      pairs: [],
      overlappingPairs: [],
      tightClearancePairs: [],
      minClearanceMm: null,
      totalInterferenceVolumeMm3: 0,
      hasInterference: false,
    };
  }

  const pairs: AssemblyPairClearance[] = [];
  const overlappingPairs: AssemblyPairClearance[] = [];
  const tightClearancePairs: AssemblyPairClearance[] = [];
  let minClearanceMm = Infinity;
  let totalInterferenceVolumeMm3 = 0;
  let hasInterference = false;

  const excludeIntraFrame = options.excludeIntraFrame !== false;
  for (let i = 0; i < bodies.length; i++) {
    for (let j = i + 1; j < bodies.length; j++) {
      const a = bodies[i];
      const b = bodies[j];
      if (excludeIntraFrame && a.frameRootIdx !== undefined && a.frameRootIdx === b.frameRootIdx) continue;
      if (ignored.has(pairSetKey(a.id, b.id)) || ignored.has(pairSetKey(a.key, b.key))) continue;
      const measured = measurePreparedPair(a, b, touchTol, interferenceVolTol, segmentsPerQuarter, pairBudgetMs, maxDistanceMm);
      if (!measured) continue;
      let status: BarocadClearanceStatus;
      if (measured.interfering) {
        status = 'interference';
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
      } else if (status === 'tight') {
        tightClearancePairs.push(entry);
      }
      if (entry.minClearanceMm < minClearanceMm) {
        minClearanceMm = entry.minClearanceMm;
      }
    }
  }

  return {
    pairs,
    overlappingPairs,
    tightClearancePairs,
    minClearanceMm: pairs.length === 0 || !Number.isFinite(minClearanceMm) ? null : minClearanceMm,
    totalInterferenceVolumeMm3,
    hasInterference,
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
