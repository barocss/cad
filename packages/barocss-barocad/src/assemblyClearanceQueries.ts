import { bodyKey, type StudioDoc } from '@barocss/cad-model/doc';
import type { EvalResult } from '@barocss/cad-model/engine';
import {
  cloneEnvWithSymbols,
  combineAdditiveDim,
  evaluateBarocadComparison,
  evaluateBarocadExprDetailed,
  getOrAttachEnvSymbols,
} from './expr.js';
import { measureMeshMinWallThickness, type MinWallMeasurement } from './compiler/minWallCheck.js';
import type { BodyRecord } from './compiler/types.js';
import type { BarocadCheckResult } from './types.js';

export interface DeferredAssemblyCheckSpec {
  readonly lineNo: number;
  readonly expr: string;
  readonly lhsRaw: string;
  readonly op: string;
  readonly rhsRaw: string;
  readonly scopePrefix?: string;
  readonly env: Record<string, number>;
}

export interface PreparedAssemblyBodyRef {
  readonly id: string;
  readonly key: string;
  readonly aabb?: {
    readonly minX: number;
    readonly minY: number;
    readonly minZ: number;
    readonly maxX: number;
    readonly maxY: number;
    readonly maxZ: number;
  };
  readonly mesh?: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> };
  /** True when the body originates from a hollow `shell` container node (supports open=top & clearance>0 cavity containment). */
  readonly isHollowContainer?: boolean;
  /** True for closed volumetric solids; false for zero-volume open reference sheets (`offset_surface`, `surface_patch`). */
  readonly isClosed?: boolean;
}

/** Floor/contact Z tolerance (mm) used by `check grounded` (matches joint contact tol). */
export const GROUNDED_Z_TOL_MM = 0.25;

/**
 * Linear Z comparison tolerance (mm) for `check min_z`.
 * Absorbs ~1e-6 mm B-Rep boolean/cutaway floating-point drift on z=0 planes
 * without loosening `evaluateBarocadComparison`'s strict 1e-9 epsilon for general checks.
 */
export const MIN_Z_COMPARE_EPS_MM = 1e-5;

function evaluateMinZComparison(lhs: number, op: string, rhs: number): boolean {
  if (Number.isNaN(lhs) || Number.isNaN(rhs)) return false;
  if (!Number.isFinite(lhs) || !Number.isFinite(rhs)) {
    return evaluateBarocadComparison(lhs, op, rhs);
  }
  const eps = Math.max(MIN_Z_COMPARE_EPS_MM, 1e-9 * Math.max(1, Math.abs(lhs), Math.abs(rhs)));
  const diff = lhs - rhs;
  switch (op) {
    case '==': return Math.abs(diff) <= eps;
    case '!=': return Math.abs(diff) > eps;
    case '<': return diff < -eps;
    case '<=': return diff <= eps;
    case '>': return diff > eps;
    case '>=': return diff >= -eps;
    default: return false;
  }
}

export interface AssemblyQueryPairMeasurement {
  readonly minClearanceMm: number;
  readonly interferenceVolumeMm3: number;
  readonly interfering: boolean;
  readonly volumeDeferred?: boolean;
  readonly exactVolumeDeferred?: boolean;
}

export interface AssemblyQueryDeps<TBody extends PreparedAssemblyBodyRef> {
  readonly buildPreparedBodies: (doc: StudioDoc, evalRes: EvalResult) => TBody[];
  readonly measurePair: (
    a: TBody,
    b: TBody,
    touchTol: number,
    interferenceVolTol: number,
  ) => AssemblyQueryPairMeasurement | null;
  readonly pairKey: (a: string, b: string) => string;
  readonly touchTolMm: number;
  readonly interferenceVolTolMm3: number;
  readonly isSurfaceDecal?: (body: TBody) => boolean;
  readonly isIntraFrameSibling?: (a: TBody, b: TBody) => boolean;
}

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const VOLUME_DIM = 'compound:3:0' as const;
export const DEFAULT_CONTACT_TOL_MM = 0.25;

type AssemblyQueryFn =
  | 'clearance'
  | 'interference'
  | 'min_wall'
  | 'floating_parts'
  | 'max_air_gap'
  | 'min_z'
  | 'grounded';

interface ParsedAssemblyQuery {
  readonly fn: AssemblyQueryFn;
  readonly argA: string;
  readonly argB?: string;
  readonly hasParens?: boolean;
  readonly placeholder: string;
  readonly start: number;
  readonly end: number;
}

export interface AssemblyConnectivityMetrics {
  readonly floatingParts: number;
  readonly maxAirGapMm: number;
}

function computeBodyMinZ(body: PreparedAssemblyBodyRef): number | undefined {
  // Prefer exact tessellated world mesh vertex Z bounds over conservative B-Rep
  // control-point AABBs (rational NURBS fillet corners & revolved cylinders overshoot
  // the true surface by ~0.4–0.5 * r, causing false min_z / grounded failures).
  if (body.mesh && body.mesh.positions.length >= 3) {
    let localMin = Infinity;
    for (let i = 2; i < body.mesh.positions.length; i += 3) {
      const z = body.mesh.positions[i];
      if (Number.isFinite(z) && z < localMin) localMin = z;
    }
    if (Number.isFinite(localMin)) return localMin;
  }
  const aabbMinZ = body.aabb?.minZ;
  return aabbMinZ !== undefined && Number.isFinite(aabbMinZ) ? aabbMinZ : undefined;
}

function isBodyGrounded(body: PreparedAssemblyBodyRef): { valid: boolean; grounded: boolean } {
  const minZ = computeBodyMinZ(body);
  if (minZ === undefined) return { valid: false, grounded: false };
  return { valid: true, grounded: Math.abs(minZ) <= GROUNDED_Z_TOL_MM };
}

/**
 * Computes connected-component floating part count and Prim MST max air gap (mm)
 * across all prepared assembly bodies using a contact threshold (default `0.25 mm`,
 * matching `measureJoints`'s `air_gap` threshold).
 *
 * A connected component is grounded (NOT floating) if it contains at least one
 * body resting on `z = 0` (`|minZ| <= GROUNDED_Z_TOL_MM`). Multiple independent
 * grounded assemblies therefore report `floatingParts = 0`. Components with no
 * grounded body are counted as floating; if the entire assembly hovers (no
 * grounded body at all), all bodies are counted as floating.
 */
const CAVITY_ENCLOSE_TOL_MM = 1e-3;

function enclosesInHollowCavity(outer: PreparedAssemblyBodyRef, inner: PreparedAssemblyBodyRef): boolean {
  if (!outer.isHollowContainer || !outer.aabb || !inner.aabb) return false;
  return (
    outer.aabb.minX < inner.aabb.minX - CAVITY_ENCLOSE_TOL_MM &&
    outer.aabb.maxX > inner.aabb.maxX + CAVITY_ENCLOSE_TOL_MM &&
    outer.aabb.minY < inner.aabb.minY - CAVITY_ENCLOSE_TOL_MM &&
    outer.aabb.maxY > inner.aabb.maxY + CAVITY_ENCLOSE_TOL_MM &&
    outer.aabb.minZ < inner.aabb.minZ - CAVITY_ENCLOSE_TOL_MM &&
    outer.aabb.maxZ >= inner.aabb.maxZ - CAVITY_ENCLOSE_TOL_MM
  );
}

/**
 * Shared cavity-containment predicate used by both `analyzeBarocadAssemblyClearance`
 * and `check floating_parts` (`#6543`). Recognizes a non-interfering inner body whose
 * X/Y/Z extent lies inside a hollow `shell` container (including `open=top` tanks and
 * `hollow_fill` bodies offset by `clearance > DEFAULT_CONTACT_TOL_MM`).
 */
export function isHollowContainedPair(
  a: PreparedAssemblyBodyRef,
  b: PreparedAssemblyBodyRef,
  measured?: AssemblyQueryPairMeasurement | null,
): boolean {
  if (measured?.interfering) return false;
  return enclosesInHollowCavity(a, b) || enclosesInHollowCavity(b, a);
}

export function computeAssemblyConnectivity<TBody extends PreparedAssemblyBodyRef>(
  rawBodies: readonly TBody[],
  measurePairCached: (a: TBody, b: TBody) => AssemblyQueryPairMeasurement | null,
  contactTolMm = DEFAULT_CONTACT_TOL_MM,
): AssemblyConnectivityMetrics {
  const bodies = rawBodies.some((b) => b.isClosed === true)
    ? rawBodies.filter((b) => b.isClosed !== false)
    : rawBodies;
  const n = bodies.length;
  if (n === 0) {
    return { floatingParts: 0, maxAirGapMm: 0 };
  }
  if (n === 1) {
    const g = isBodyGrounded(bodies[0]);
    return { floatingParts: g.valid && !g.grounded ? 1 : 0, maxAirGapMm: 0 };
  }

  const dist: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(Infinity));
  for (let i = 0; i < n; i++) {
    dist[i][i] = 0;
  }

  const adj: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const m = measurePairCached(bodies[i], bodies[j]);
      if (!m) continue;
      const d = m.interfering ? 0 : m.minClearanceMm;
      if (!Number.isFinite(d)) {
        throw new Error(
          `Non-finite clearance distance between "${bodies[i].id}" and "${bodies[j].id}" during connectivity check`,
        );
      }
      const hollowContained = isHollowContainedPair(bodies[i], bodies[j], m);
      const clamped = hollowContained ? 0 : Math.max(0, d);
      dist[i][j] = clamped;
      dist[j][i] = clamped;
      if (clamped <= contactTolMm || hollowContained) {
        adj[i].push(j);
        adj[j].push(i);
      }
    }
  }

  // Connected components via BFS on contact graph (edge iff surface distance <= contactTolMm)
  const visited = new Uint8Array(n);
  let largestComponentSize = 0;
  let groundedBodyCount = 0;
  let anyComponentGrounded = false;
  let anyValidZ = false;
  for (let start = 0; start < n; start++) {
    if (visited[start]) continue;
    visited[start] = 1;
    let size = 0;
    let compGrounded = false;
    const queue: number[] = [start];
    for (let qi = 0; qi < queue.length; qi++) {
      const u = queue[qi];
      size++;
      const g = isBodyGrounded(bodies[u]);
      if (g.valid) anyValidZ = true;
      if (g.grounded) compGrounded = true;
      for (const v of adj[u]) {
        if (!visited[v]) {
          visited[v] = 1;
          queue.push(v);
        }
      }
    }
    if (size > largestComponentSize) largestComponentSize = size;
    if (compGrounded) {
      anyComponentGrounded = true;
      groundedBodyCount += size;
    }
  }
  const floatingParts = !anyValidZ
    ? Math.max(0, n - largestComponentSize)
    : anyComponentGrounded
      ? Math.max(0, n - groundedBodyCount)
      : n;

  // Prim's MST max edge weight: 0 when all parts are flush-connected, exact gap between
  // disconnected clusters or single floating parts (no false positives on 3-tier stacks).
  const inMst = new Uint8Array(n);
  const minEdge = new Float64Array(n).fill(Infinity);
  minEdge[0] = 0;
  let maxAirGapMm = 0;
  for (let step = 0; step < n; step++) {
    let u = -1;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      if (!inMst[i] && minEdge[i] < best) {
        best = minEdge[i];
        u = i;
      }
    }
    if (u < 0) {
      throw new Error('Disconnected or unmeasurable body pair encountered during max_air_gap check');
    }
    inMst[u] = 1;
    if (best > maxAirGapMm) maxAirGapMm = best;
    for (let v = 0; v < n; v++) {
      if (!inMst[v] && dist[u][v] < minEdge[v]) {
        minEdge[v] = dist[u][v];
      }
    }
  }

  return { floatingParts, maxAirGapMm };
}

function normalizeGroundedBoolLiteral(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'true') return '1';
  if (trimmed === 'false') return '0';
  return raw;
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
      const slice = raw.slice(i);
      const mNoArg = slice.match(/^(floating_parts|max_air_gap|min_z|grounded)(?![A-Za-z0-9_.])/i);
      if (mNoArg) {
        const fn = mNoArg[1].toLowerCase() as 'floating_parts' | 'max_air_gap' | 'min_z' | 'grounded';
        let end = i + mNoArg[0].length;
        let hasParens = false;
        const afterWs = raw.slice(end).match(/^\s*\(/);
        if (afterWs) {
          hasParens = true;
          const openIdx = end + afterWs[0].length - 1;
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
          const inside = raw.slice(openIdx + 1, closeIdx).trim();
          if (inside.length > 0) {
            throw new Error(`${fn}() takes no arguments (got "${inside}")`);
          }
          end = closeIdx + 1;
        }
        const placeholder = `__barocad_asm_q_${nextIdx.value++}`;
        queries.push({ fn, argA: '', hasParens, placeholder, start: i, end });
        out += placeholder;
        i = end;
        continue;
      }
      const m = slice.match(/^(clearance|interference|min_wall)\s*\(/i);
      if (m) {
        const fn = m[1].toLowerCase() as 'clearance' | 'interference' | 'min_wall';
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
        const placeholder = `__barocad_asm_q_${nextIdx.value++}`;
        if (fn === 'min_wall') {
          if (args.length !== 1 || !args[0]) {
            throw new Error(`min_wall(...) requires exactly 1 body/part identifier (got "${inside.trim()}")`);
          }
          if (!IDENT_RE.test(args[0])) {
            throw new Error(`min_wall(...) argument must be a body/part identifier (got "${args[0]}")`);
          }
          queries.push({ fn, argA: args[0], hasParens: true, placeholder, start: i, end: closeIdx + 1 });
        } else {
          if (args.length !== 2 || !args[0] || !args[1]) {
            throw new Error(`${fn}(...) requires exactly 2 body/part identifiers (got "${inside.trim()}")`);
          }
          if (!IDENT_RE.test(args[0]) || !IDENT_RE.test(args[1])) {
            throw new Error(`${fn}(...) arguments must be body/part identifiers (got "${args[0]}", "${args[1]}")`);
          }
          queries.push({ fn, argA: args[0], argB: args[1], hasParens: true, placeholder, start: i, end: closeIdx + 1 });
        }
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
  resolvedArgs: readonly (readonly [string?, string?])[],
): string {
  if (queries.length === 0) return raw;
  let out = '';
  let cursor = 0;
  for (let i = 0; i < queries.length; i++) {
    const q = queries[i];
    const [rA, rB] = resolvedArgs[i];
    const formatted = q.fn === 'floating_parts' || q.fn === 'max_air_gap' || q.fn === 'min_z' || q.fn === 'grounded'
      ? raw.slice(q.start, q.end)
      : q.fn === 'min_wall'
        ? `min_wall(${rA})`
        : `${q.fn}(${rA}, ${rB})`;
    out += raw.slice(cursor, q.start) + formatted;
    cursor = q.end;
  }
  out += raw.slice(cursor);
  return out;
}

function computeAssemblyMinZ<TBody extends PreparedAssemblyBodyRef>(
  bodies: readonly TBody[],
): { readonly bodyCount: number; readonly minZ: number; readonly isGrounded: boolean } {
  if (bodies.length === 0) {
    return { bodyCount: 0, minZ: 0, isGrounded: false };
  }
  let minZ = Infinity;
  for (const body of bodies) {
    const bodyMinZ = computeBodyMinZ(body);
    if (bodyMinZ === undefined || !Number.isFinite(bodyMinZ)) {
      throw new Error(`min_z/grounded: body "${body.id}" has no valid world Z bound`);
    }
    if (bodyMinZ < minZ) minZ = bodyMinZ;
  }
  if (!Number.isFinite(minZ)) {
    throw new Error('min_z/grounded: computed assembly minimum Z is non-finite');
  }
  return {
    bodyCount: bodies.length,
    minZ,
    isGrounded: Math.abs(minZ) <= GROUNDED_Z_TOL_MM,
  };
}

function resolveGroupBodies<TBody extends PreparedAssemblyBodyRef>(
  rawId: string,
  scopePrefix: string | undefined,
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  doc: StudioDoc,
  preparedByKey: ReadonlyMap<string, TBody>,
  fnName: string,
  displayPair: string,
): { resolvedName: string; bodies: TBody[] } {
  const candidates = scopePrefix && !rawId.includes('.')
    ? [`${scopePrefix}.${rawId}`, rawId]
    : [rawId];

  for (const name of candidates) {
    const exact = emittedBodies.get(name);
    if (exact) {
      const sides: readonly ('solid' | `part${number}`)[] = exact.partCount && exact.partCount > 1
        ? Array.from({ length: exact.partCount }, (_, k) => `part${k}` as const)
        : ['solid'];
      const bodies: TBody[] = [];
      for (const side of sides) {
        const key = bodyKey({ node: exact.nodeIdx, side }, doc.nodes);
        const prep = preparedByKey.get(key);
        if (prep) bodies.push(prep);
      }
      if (bodies.length > 0) return { resolvedName: name, bodies };
    }
    const prefix = `${name}.`;
    const matched: TBody[] = [];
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
  measurements: readonly {
    readonly minClearanceMm: number;
    readonly interferenceVolumeMm3: number;
    readonly interfering?: boolean;
    readonly volumeDeferred?: boolean;
    readonly exactVolumeDeferred?: boolean;
  }[],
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
      if (m.interfering && (m.exactVolumeDeferred || m.volumeDeferred)) {
        throw new Error(`Exact interference volume deferred for interference(${pairLabel}) (bodies collide)`);
      }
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
export function evaluateDeferredAssemblyChecksImpl<TBody extends PreparedAssemblyBodyRef>(
  deferredChecks: readonly DeferredAssemblyCheckSpec[],
  doc: StudioDoc,
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  evalRes: EvalResult,
  checksOut: BarocadCheckResult[],
  errorsOut: string[],
  deps: AssemblyQueryDeps<TBody>,
  warningsOut?: string[],
): void {
  if (deferredChecks.length === 0) return;
  const preparedList = deps.buildPreparedBodies(doc, evalRes);
  const preparedByKey = new Map<string, TBody>();
  for (const p of preparedList) preparedByKey.set(p.key, p);

  const pairCache = new Map<string, AssemblyQueryPairMeasurement>();
  const minWallCache = new Map<string, MinWallMeasurement>();
  let connectivityCache: AssemblyConnectivityMetrics | null = null;
  const measureCached = (a: TBody, b: TBody): AssemblyQueryPairMeasurement | null => {
    const key = deps.pairKey(a.key, b.key);
    const hit = pairCache.get(key);
    if (hit) return hit;
    const measured = deps.measurePair(a, b, deps.touchTolMm, deps.interferenceVolTolMm3);
    if (measured) pairCache.set(key, measured);
    return measured;
  };
  const getConnectivityCached = (): AssemblyConnectivityMetrics => {
    if (!connectivityCache) {
      const connBodies = deps.isSurfaceDecal
        ? preparedList.filter((b) => !deps.isSurfaceDecal!(b))
        : preparedList;
      connectivityCache = computeAssemblyConnectivity(
        connBodies,
        (a, b) => {
          if (deps.isIntraFrameSibling?.(a, b)) {
            return { minClearanceMm: 0, interferenceVolumeMm3: 0, interfering: false };
          }
          return measureCached(a, b);
        },
        DEFAULT_CONTACT_TOL_MM,
      );
    }
    return connectivityCache;
  };
  const measureMinWallCached = (body: TBody): MinWallMeasurement => {
    const hit = minWallCache.get(body.key);
    if (hit) return hit;
    if (!body.mesh) {
      throw new Error(`min_wall: body "${body.id}" has no evaluated mesh`);
    }
    const measured = measureMeshMinWallThickness(body.mesh.positions, body.mesh.indices);
    minWallCache.set(body.key, measured);
    return measured;
  };

  let cachedAssemblyZ: { readonly bodyCount: number; readonly minZ: number; readonly isGrounded: boolean } | undefined;
  const getAssemblyZ = () => {
    if (!cachedAssemblyZ) cachedAssemblyZ = computeAssemblyMinZ(preparedList);
    return cachedAssemblyZ;
  };

  for (const dc of deferredChecks) {
    try {
      const nextIdx = { value: 0 };
      const lhsRw = rewriteAssemblyQueries(dc.lhsRaw, nextIdx);
      const rhsRw = rewriteAssemblyQueries(dc.rhsRaw, nextIdx);
      const allQueries = [...lhsRw.queries, ...rhsRw.queries];
      const evalEnv = cloneEnvWithSymbols(dc.env);
      const syms = getOrAttachEnvSymbols(evalEnv);

      const lhsResolvedArgs: [string?, string?][] = [];
      const rhsResolvedArgs: [string?, string?][] = [];
      let lhsDeferred = false;
      let rhsDeferred = false;
      let minWallHit: { readonly target: string; readonly measured: MinWallMeasurement } | undefined;
      let sawGrounded = false;
      let sawMinZ = false;
      for (let qi = 0; qi < allQueries.length; qi++) {
        const q = allQueries[qi];
        const isLhs = qi < lhsRw.queries.length;
        if (q.fn === 'floating_parts' || q.fn === 'max_air_gap') {
          if (isLhs) lhsResolvedArgs.push(['']);
          else rhsResolvedArgs.push(['']);
          const conn = getConnectivityCached();
          if (q.fn === 'floating_parts') {
            evalEnv[q.placeholder] = conn.floatingParts;
            syms.varDims.set(q.placeholder, 'scalar');
          } else {
            evalEnv[q.placeholder] = conn.maxAirGapMm;
            syms.varDims.set(q.placeholder, 'length');
          }
          continue;
        }
        if (q.fn === 'min_z' || q.fn === 'grounded') {
          const zInfo = getAssemblyZ();
          if (isLhs) lhsResolvedArgs.push(['']);
          else rhsResolvedArgs.push(['']);
          if (q.fn === 'min_z') {
            sawMinZ = true;
            evalEnv[q.placeholder] = zInfo.minZ;
            syms.varDims.set(q.placeholder, 'length');
          } else {
            sawGrounded = true;
            evalEnv[q.placeholder] = zInfo.isGrounded ? 1 : 0;
            syms.varDims.set(q.placeholder, 'scalar');
          }
          continue;
        }
        if (q.fn === 'min_wall') {
          const argA = q.argA!;
          const resA = resolveGroupBodies(argA, dc.scopePrefix, emittedBodies, doc, preparedByKey, 'min_wall', argA);
          if (isLhs) lhsResolvedArgs.push([resA.resolvedName]);
          else rhsResolvedArgs.push([resA.resolvedName]);
          let worst: MinWallMeasurement | undefined;
          for (const body of resA.bodies) {
            const m = measureMinWallCached(body);
            if (!worst || m.minWallMm < worst.minWallMm) worst = m;
          }
          if (!worst || !Number.isFinite(worst.minWallMm)) {
            throw new Error(`Non-finite wall thickness for min_wall(${resA.resolvedName})`);
          }
          if (isLhs || !minWallHit) {
            minWallHit = { target: resA.resolvedName, measured: worst };
          }
          evalEnv[q.placeholder] = worst.minWallMm;
          syms.varDims.set(q.placeholder, 'length');
          continue;
        }
        const argA = q.argA!;
        const argB = q.argB!;
        if (argA === argB) {
          throw new Error(`Cannot evaluate ${q.fn}(${argA}, ${argB}) on the same body/part`);
        }
        const pairLabel = `${argA}, ${argB}`;
        const resA = resolveGroupBodies(argA, dc.scopePrefix, emittedBodies, doc, preparedByKey, q.fn, pairLabel);
        const resB = resolveGroupBodies(argB, dc.scopePrefix, emittedBodies, doc, preparedByKey, q.fn, pairLabel);
        const keysA = new Set(resA.bodies.map((b) => b.key));
        if (resB.bodies.some((b) => keysA.has(b.key))) {
          throw new Error(`Overlapping body references in ${q.fn}(${argA}, ${argB})`);
        }
        if (isLhs) lhsResolvedArgs.push([resA.resolvedName, resB.resolvedName]);
        else rhsResolvedArgs.push([resA.resolvedName, resB.resolvedName]);
        const pairMeasurements: AssemblyQueryPairMeasurement[] = [];
        for (const ba of resA.bodies) {
          for (const bb of resB.bodies) {
            const measured = measureCached(ba, bb);
            if (measured) pairMeasurements.push(measured);
          }
        }
        const deferredCollision =
          q.fn === 'interference' &&
          pairMeasurements.some((m) => m.interfering && (m.exactVolumeDeferred || m.volumeDeferred));
        if (deferredCollision) {
          if (isLhs) lhsDeferred = true;
          else rhsDeferred = true;
          evalEnv[q.placeholder] = 0;
          syms.varDims.set(q.placeholder, VOLUME_DIM);
          continue;
        }
        const value = resolveAssemblyQueryAggregate(q.fn, pairLabel, pairMeasurements);
        evalEnv[q.placeholder] = value;
        syms.varDims.set(q.placeholder, q.fn === 'clearance' ? 'length' : VOLUME_DIM);
      }

      const qualifiedLhs = qualifyExprWithResolvedQueries(dc.lhsRaw, lhsRw.queries, lhsResolvedArgs);
      const qualifiedRhs = qualifyExprWithResolvedQueries(dc.rhsRaw, rhsRw.queries, rhsResolvedArgs);
      const lhsEvalExpr = sawGrounded ? normalizeGroundedBoolLiteral(lhsRw.rewritten) : lhsRw.rewritten;
      const rhsEvalExpr = sawGrounded ? normalizeGroundedBoolLiteral(rhsRw.rewritten) : rhsRw.rewritten;
      if (lhsDeferred || rhsDeferred) {
        const lhsVal = lhsDeferred ? Number.NaN : evaluateBarocadExprDetailed(lhsEvalExpr, evalEnv).value;
        const rhsVal = rhsDeferred ? Number.NaN : evaluateBarocadExprDetailed(rhsEvalExpr, evalEnv).value;
        const note = 'exact interference volume deferred (bodies collide)';
        checksOut.push({
          expr: `${qualifiedLhs} ${dc.op} ${qualifiedRhs}`,
          passed: false,
          lhs: lhsVal,
          rhs: rhsVal,
          note,
        });
        warningsOut?.push(`Line ${dc.lineNo}: check ${qualifiedLhs} ${dc.op} ${qualifiedRhs} failed — ${note}`);
        continue;
      }

      const lhsDet = evaluateBarocadExprDetailed(lhsEvalExpr, evalEnv);
      const rhsDet = evaluateBarocadExprDetailed(rhsEvalExpr, evalEnv);
      const volumeVsScalar =
        (lhsDet.dim === VOLUME_DIM && rhsDet.dim === 'scalar') ||
        (rhsDet.dim === VOLUME_DIM && lhsDet.dim === 'scalar');
      if (!volumeVsScalar) {
        combineAdditiveDim(lhsDet.dim, rhsDet.dim, `check ${dc.op}`);
      }
      const lhs = lhsDet.value;
      const rhs = rhsDet.value;
      const passed = sawMinZ && !sawGrounded
        ? evaluateMinZComparison(lhs, dc.op, rhs)
        : evaluateBarocadComparison(lhs, dc.op, rhs);
      if (minWallHit) {
        const loc = minWallHit.measured.location;
        const mw = minWallHit.measured.minWallMm;
        const note = `min_wall(${minWallHit.target}) = ${mw.toFixed(3)} mm ${passed ? 'satisfies' : 'violates'} ${dc.op} ${rhs.toFixed(3)} mm (at [${loc[0].toFixed(2)}, ${loc[1].toFixed(2)}, ${loc[2].toFixed(2)}])`;
        checksOut.push({
          expr: `${qualifiedLhs} ${dc.op} ${qualifiedRhs}`,
          passed,
          lhs,
          rhs,
          note,
          minWallMm: mw,
          thresholdMm: rhs,
        });
      } else if (sawGrounded) {
        const zInfo = getAssemblyZ();
        const note = `grounded = ${zInfo.isGrounded ? 'true' : 'false'} (min_z = ${zInfo.minZ.toFixed(3)} mm, tol = ±${GROUNDED_Z_TOL_MM} mm)`;
        checksOut.push({ expr: `${qualifiedLhs} ${dc.op} ${qualifiedRhs}`, passed, lhs, rhs, note });
      } else if (sawMinZ) {
        const zInfo = getAssemblyZ();
        const note = `min_z = ${zInfo.minZ.toFixed(3)} mm ${passed ? 'satisfies' : 'violates'} ${dc.op} ${rhs.toFixed(3)} mm`;
        checksOut.push({ expr: `${qualifiedLhs} ${dc.op} ${qualifiedRhs}`, passed, lhs, rhs, note });
      } else {
        checksOut.push({ expr: `${qualifiedLhs} ${dc.op} ${qualifiedRhs}`, passed, lhs, rhs });
      }
    } catch (err) {
      errorsOut.push(`Line ${dc.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
