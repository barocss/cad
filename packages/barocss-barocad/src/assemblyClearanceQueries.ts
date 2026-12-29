import { bodyKey, type StudioDoc } from '@barocss/cad-model/doc';
import type { EvalResult } from '@barocss/cad-model/engine';
import {
  cloneEnvWithSymbols,
  combineAdditiveDim,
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
  readonly mesh?: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> };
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
}

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const VOLUME_DIM = 'compound:3:0' as const;

interface ParsedAssemblyQuery {
  readonly fn: 'clearance' | 'interference' | 'min_wall';
  readonly argA: string;
  readonly argB?: string;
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
      const m = raw.slice(i).match(/^(clearance|interference|min_wall)\s*\(/i);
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
          queries.push({ fn, argA: args[0], placeholder, start: i, end: closeIdx + 1 });
        } else {
          if (args.length !== 2 || !args[0] || !args[1]) {
            throw new Error(`${fn}(...) requires exactly 2 body/part identifiers (got "${inside.trim()}")`);
          }
          if (!IDENT_RE.test(args[0]) || !IDENT_RE.test(args[1])) {
            throw new Error(`${fn}(...) arguments must be body/part identifiers (got "${args[0]}", "${args[1]}")`);
          }
          queries.push({ fn, argA: args[0], argB: args[1], placeholder, start: i, end: closeIdx + 1 });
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
  resolvedArgs: readonly (readonly [string, string?])[],
): string {
  if (queries.length === 0) return raw;
  let out = '';
  let cursor = 0;
  for (let i = 0; i < queries.length; i++) {
    const q = queries[i];
    const [rA, rB] = resolvedArgs[i];
    out += raw.slice(cursor, q.start) + (q.fn === 'min_wall' ? `min_wall(${rA})` : `${q.fn}(${rA}, ${rB})`);
    cursor = q.end;
  }
  out += raw.slice(cursor);
  return out;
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
  const measureCached = (a: TBody, b: TBody) => {
    const key = deps.pairKey(a.key, b.key);
    const hit = pairCache.get(key);
    if (hit) return hit;
    const measured = deps.measurePair(a, b, deps.touchTolMm, deps.interferenceVolTolMm3)!;
    pairCache.set(key, measured);
    return measured;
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

  for (const dc of deferredChecks) {
    try {
      const nextIdx = { value: 0 };
      const lhsRw = rewriteAssemblyQueries(dc.lhsRaw, nextIdx);
      const rhsRw = rewriteAssemblyQueries(dc.rhsRaw, nextIdx);
      const allQueries = [...lhsRw.queries, ...rhsRw.queries];
      const evalEnv = cloneEnvWithSymbols(dc.env);
      const syms = getOrAttachEnvSymbols(evalEnv);

      const lhsResolvedArgs: [string, string?][] = [];
      const rhsResolvedArgs: [string, string?][] = [];
      let lhsDeferred = false;
      let rhsDeferred = false;
      let minWallHit: { readonly target: string; readonly measured: MinWallMeasurement } | undefined;
      for (let qi = 0; qi < allQueries.length; qi++) {
        const q = allQueries[qi];
        const isLhs = qi < lhsRw.queries.length;
        if (q.fn === 'min_wall') {
          const resA = resolveGroupBodies(q.argA, dc.scopePrefix, emittedBodies, doc, preparedByKey, 'min_wall', q.argA);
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
        const argB = q.argB!;
        if (q.argA === argB) {
          throw new Error(`Cannot evaluate ${q.fn}(${q.argA}, ${argB}) on the same body/part`);
        }
        const pairLabel = `${q.argA}, ${argB}`;
        const resA = resolveGroupBodies(q.argA, dc.scopePrefix, emittedBodies, doc, preparedByKey, q.fn, pairLabel);
        const resB = resolveGroupBodies(argB, dc.scopePrefix, emittedBodies, doc, preparedByKey, q.fn, pairLabel);
        const keysA = new Set(resA.bodies.map((b) => b.key));
        if (resB.bodies.some((b) => keysA.has(b.key))) {
          throw new Error(`Overlapping body references in ${q.fn}(${q.argA}, ${argB})`);
        }
        if (isLhs) lhsResolvedArgs.push([resA.resolvedName, resB.resolvedName]);
        else rhsResolvedArgs.push([resA.resolvedName, resB.resolvedName]);
        const pairMeasurements: AssemblyQueryPairMeasurement[] = [];
        for (const ba of resA.bodies) {
          for (const bb of resB.bodies) {
            pairMeasurements.push(measureCached(ba, bb));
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
      if (lhsDeferred || rhsDeferred) {
        const lhsVal = lhsDeferred ? Number.NaN : evaluateBarocadExprDetailed(lhsRw.rewritten, evalEnv).value;
        const rhsVal = rhsDeferred ? Number.NaN : evaluateBarocadExprDetailed(rhsRw.rewritten, evalEnv).value;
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
      } else {
        checksOut.push({ expr: `${qualifiedLhs} ${dc.op} ${qualifiedRhs}`, passed, lhs, rhs });
      }
    } catch (err) {
      errorsOut.push(`Line ${dc.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
