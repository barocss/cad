/**
 * Precision edge selectors (`near`, `pair`, `between`, `pocket_rim`, `horizontal`),
 * reusable edge-set `let` bindings (`+` / `-`), 1.0 mm straight-edge linear overrun
 * recovery, and structured top-3 nearest candidate diagnostics (#6082).
 */
import { parseAssignmentDecl } from './astDispatch.js';
import { getOrAttachEnvSymbols, isReservedExprIdentifier } from '../expr.js';
import { EDGE_FILTER_CANDIDATES, filterTargetEdges } from './edgeFilterClassification.js';
import {
  canonicalEdgeKey,
  resolvePersistentEdgeToken,
  type PersistentRefMatchResult,
} from './edgeKeyMatching.js';
import { parseQuotedString, parseVec3, splitTopLevelCommas } from './parseHelpers.js';
import {
  STRICT_NEAR_TOL,
  TIE_EPS,
  buildChamferNode,
  buildFaceMatcherForToken,
  collectOrderedEdgeGeom,
  extractNodeIdFromFaceAtom,
  fmtDist,
  fmtVec,
  formatNearestCandidates,
  getEdgeFaceAtoms,
  lexCmp,
  parseChamferProfileOptions,
  pointToEdgeMetrics,
  resolveChamferAlongBatches,
  resolveFeatureDirectNodeIds,
  type ChamferProfileSpec,
  type EdgeGeomInfo,
  type Vec3,
} from './precisionEdgeMatchers.js';
import { formatFaceNotFoundHint } from './semanticRefHelpers.js';
import {
  evaluateEdgeWhereSelector,
  parseEdgeWhereSelector,
  type EdgeWherePredicate,
} from './selectorDsl.js';
import {
  VALID_EDGE_FILTERS,
  type BarocadEdgeFilter,
  type BodyRecord,
  type GeometryScopeSpec,
  type SliceBody,
  type SliceEvaluatorContext,
} from './types.js';

export {
  buildChamferNode,
  parseChamferProfileOptions,
  resolveChamferAlongBatches,
  type ChamferProfileSpec,
};

export type EdgeSelectorAtom =
  | { readonly kind: 'filter'; readonly filter: BarocadEdgeFilter }
  | { readonly kind: 'near'; readonly points: readonly Vec3[]; readonly raw: string }
  | { readonly kind: 'pair'; readonly a: string; readonly b: string; readonly fnName: 'pair' | 'between' }
  | { readonly kind: 'pocket_rim'; readonly featureId: string }
  | { readonly kind: 'horizontal'; readonly target?: string }
  | { readonly kind: 'where'; readonly predicates: readonly EdgeWherePredicate[]; readonly raw: string }
  | { readonly kind: 'explicit'; readonly keys: readonly string[] }
  | { readonly kind: 'ref'; readonly name: string };

export type EdgeSetExpr =
  | { readonly kind: 'atom'; readonly atom: EdgeSelectorAtom }
  | { readonly kind: 'binary'; readonly op: '+' | '-'; readonly left: EdgeSetExpr; readonly right: EdgeSetExpr };

export interface EdgeSetBinding {
  readonly expr: EdgeSetExpr;
  readonly lineNo: number;
  readonly colNo: number;
}

export interface PrecisionEdgeEvalResult {
  readonly edges: string[];
  readonly isPrecision: boolean;
  readonly isExplicitKeys: boolean;
  readonly edgeFilter: BarocadEdgeFilter;
  readonly unresolvedEdges: { readonly req: string; readonly res: PersistentRefMatchResult }[];
}

function splitSingleCall(raw: string): { readonly fn: string; readonly inner: string } | null {
  const m = raw.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)$/);
  if (!m) return null;
  const openIdx = raw.indexOf('(');
  let depth = 0;
  for (let i = openIdx; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0 && i < raw.length - 1) return null;
    }
  }
  if (depth !== 0) return null;
  return { fn: m[1].toLowerCase(), inner: m[2].trim() };
}

function parseSingleSelectorAtom(
  raw: string,
  env: Readonly<Record<string, number>>,
  edgeSetBindings: ReadonlyMap<string, EdgeSetBinding>,
): EdgeSelectorAtom {
  const trimmed = raw.trim();
  const call = splitSingleCall(trimmed);
  if (call) {
    if (call.fn === 'edges') {
      if (!call.inner) throw new Error('edges(...) requires a selector argument');
      return parseSingleSelectorAtom(call.inner, env, edgeSetBindings);
    }
    if (call.fn === 'near') {
      if (!call.inner) throw new Error('edges=near(...) requires at least one 3D point [x, y, z]');
      const ptTokens = splitTopLevelCommas(call.inner);
      if (ptTokens.length === 0) throw new Error('edges=near(...) requires at least one 3D point [x, y, z]');
      const points: Vec3[] = [];
      for (const ptRaw of ptTokens) {
        if (!ptRaw.startsWith('[') || !ptRaw.endsWith(']')) {
          throw new Error(`Invalid edges=near(...) point "${ptRaw}" (expected [x, y, z])`);
        }
        const pt = parseVec3(ptRaw, env, [0, 0, 0], 'length', 'edges=near point');
        if (!pt.every(Number.isFinite)) {
          throw new Error(`edges=near(...) point "${ptRaw}" must have finite coordinates`);
        }
        points.push(pt);
      }
      return { kind: 'near', points, raw: trimmed };
    }
    if (call.fn === 'pair' || call.fn === 'between') {
      const args = splitTopLevelCommas(call.inner);
      if (args.length !== 2 || !args[0] || !args[1]) {
        throw new Error(`edges=${call.fn}(...) requires exactly 2 feature/face arguments`);
      }
      return { kind: 'pair', a: args[0], b: args[1], fnName: call.fn };
    }
    if (call.fn === 'pocket_rim') {
      const args = splitTopLevelCommas(call.inner);
      if (args.length !== 1 || !args[0]) {
        throw new Error('edges=pocket_rim(...) requires exactly 1 feature ID');
      }
      return { kind: 'pocket_rim', featureId: (parseQuotedString(args[0]) ?? args[0]).trim() };
    }
    if (call.fn === 'horizontal') {
      if (!call.inner) return { kind: 'horizontal' };
      const args = splitTopLevelCommas(call.inner);
      if (args.length !== 1 || !args[0]) {
        throw new Error('edges=horizontal(...) accepts at most 1 feature/face target');
      }
      return { kind: 'horizontal', target: (parseQuotedString(args[0]) ?? args[0]).trim() };
    }
    if (call.fn === 'where') {
      return { kind: 'where', predicates: parseEdgeWhereSelector(call.inner, trimmed), raw: trimmed };
    }
    throw new Error(
      `Invalid edges selector "${trimmed}" (expected where(...) | near(...) | pair(a, b) | between(a, b) | pocket_rim(id) | horizontal([target]) | filter)`,
    );
  }

  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const items = splitTopLevelCommas(trimmed.slice(1, -1))
      .map((s) => s.trim().replace(/^["']|["']$/g, '').trim())
      .filter(Boolean);
    if (items.length === 0) throw new Error(`Invalid edges list "${trimmed}" (must contain at least one edge key)`);
    return { kind: 'explicit', keys: items };
  }

  const unquoted = trimmed.replace(/^["']|["']$/g, '').trim();
  if (edgeSetBindings.has(unquoted)) {
    return { kind: 'ref', name: unquoted };
  }
  const lower = unquoted.toLowerCase() as BarocadEdgeFilter;
  if (VALID_EDGE_FILTERS.has(lower)) {
    return { kind: 'filter', filter: lower };
  }
  throw new Error(
    `Invalid edges filter "${raw}" (expected all | top | bottom | front | back | left | right | vertical | horizontal | outer | junction | concave | convex | near(...) | pair(...) | between(...) | pocket_rim(...) | <edge_set>)`,
  );
}

export function parseEdgeSetExpr(
  raw: string,
  env: Readonly<Record<string, number>>,
  edgeSetBindings: ReadonlyMap<string, EdgeSetBinding>,
): EdgeSetExpr {
  const s = raw.trim();
  if (!s) throw new Error('Empty edge-set expression');

  if (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')') {
        depth--;
        if (depth === 0 && i < s.length - 1) {
          wrapsAll = false;
          break;
        }
      }
    }
    if (wrapsAll && depth === 0) return parseEdgeSetExpr(s.slice(1, -1), env, edgeSetBindings);
  }

  let paren = 0;
  let bracket = 0;
  let quote: '"' | "'" | null = null;
  let splitIdx = -1;
  let splitOp: '+' | '-' = '+';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote !== null) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket--;
    else if (paren === 0 && bracket === 0 && (ch === '+' || ch === '-') && i > 0) {
      splitIdx = i;
      splitOp = ch;
    }
  }
  if (splitIdx > 0) {
    const leftRaw = s.slice(0, splitIdx).trim();
    const rightRaw = s.slice(splitIdx + 1).trim();
    if (!leftRaw || !rightRaw) {
      throw new Error(`Invalid edge-set expression "${raw}" around "${splitOp}"`);
    }
    return {
      kind: 'binary',
      op: splitOp,
      left: parseEdgeSetExpr(leftRaw, env, edgeSetBindings),
      right: parseEdgeSetExpr(rightRaw, env, edgeSetBindings),
    };
  }
  return { kind: 'atom', atom: parseSingleSelectorAtom(s, env, edgeSetBindings) };
}

/**
 * Intercepts `let <id> = edges(...) [+|- ...]` or `let <id> = <existingEdgeSet> [+|- ...]`
 * declarations before numeric `let` evaluation.
 */
export function tryEmitEdgeSetLetDeclaration(
  text: string,
  lineNo: number,
  indent: number,
  env: Record<string, number>,
  declaredVars: Set<string>,
  edgeSetBindings: Map<string, EdgeSetBinding>,
): boolean {
  const decl = parseAssignmentDecl(text, 'let');
  if (!decl) return false;
  const { name, rhs } = decl;
  const startsWithEdges = /^\(*\s*edges\s*\(/i.test(rhs);
  const firstIdentMatch = rhs.match(/^\(*\s*([A-Za-z_][A-Za-z0-9_]*)\b/);
  const startsWithEdgeSetRef = Boolean(firstIdentMatch && edgeSetBindings.has(firstIdentMatch[1]));
  if (!startsWithEdges && !startsWithEdgeSetRef) return false;

  if (isReservedExprIdentifier(name)) {
    throw new Error(`Cannot declare let "${name}" ("${name}" is a reserved math constant or built-in function)`);
  }
  const sym = getOrAttachEnvSymbols(env);
  if (declaredVars.has(name) || sym.formulas.has(name) || edgeSetBindings.has(name)) {
    throw new Error(`Duplicate let, parameter, or fn name "${name}"`);
  }
  const expr = parseEdgeSetExpr(rhs, env, edgeSetBindings);
  const eqIdx = text.indexOf('=');
  const colNo = indent + (eqIdx >= 0 ? eqIdx + 2 : 1);
  declaredVars.add(name);
  edgeSetBindings.set(name, { expr, lineNo, colNo });
  return true;
}

function isSimplePrecisionSyntax(raw: string, edgeSetBindings: ReadonlyMap<string, EdgeSetBinding>): boolean {
  const t = raw.trim();
  if (/^(?:edges|near|pair|between|pocket_rim|horizontal|where)\s*\(/i.test(t)) return true;
  if (t.startsWith('(')) return true;
  if (edgeSetBindings.has(t)) return true;
  if (/[+-]/.test(t) && !t.startsWith('[')) {
    const first = t.match(/^\(*\s*([A-Za-z_][A-Za-z0-9_]*)/)?.[1];
    if (
      first &&
      (first.toLowerCase() === 'edges' ||
        edgeSetBindings.has(first) ||
        VALID_EDGE_FILTERS.has(first.toLowerCase() as BarocadEdgeFilter))
    ) {
      return true;
    }
  }
  return false;
}

function evaluateEdgeSetAtom(
  atom: EdgeSelectorAtom,
  op: string,
  targetId: string,
  lineNo: number,
  colNo: number,
  body: SliceBody,
  localBodies: ReadonlyMap<string, BodyRecord>,
  ctx: SliceEvaluatorContext,
  scope: GeometryScopeSpec,
  edgeSetBindings: ReadonlyMap<string, EdgeSetBinding>,
  geomsCache: { value?: EdgeGeomInfo[] },
  unresolvedEdges: { readonly req: string; readonly res: PersistentRefMatchResult }[],
  allowEmptyFilter: boolean,
): string[] {
  const getGeoms = (): EdgeGeomInfo[] => {
    if (!geomsCache.value) geomsCache.value = collectOrderedEdgeGeom(body.mesh, ctx, localBodies.get(targetId));
    return geomsCache.value;
  };
  const locTag = `Col ${colNo} (${lineNo}:${colNo})`;

  if (atom.kind === 'filter') return filterTargetEdges(body.mesh, atom.filter);
  if (atom.kind === 'where') {
    return evaluateEdgeWhereSelector(body.mesh, atom.predicates, atom.raw, op, targetId, locTag);
  }
  if (atom.kind === 'explicit') {
    const out: string[] = [];
    const allMeshNames = body.mesh.edges.flatMap((e) => e.names ?? []);
    for (const req of atom.keys) {
      const res = resolvePersistentEdgeToken(req, allMeshNames, atom.keys);
      if (res.match) {
        if (!out.includes(res.match)) out.push(res.match);
      } else {
        unresolvedEdges.push({ req, res });
      }
    }
    return out;
  }
  if (atom.kind === 'ref') {
    const binding = edgeSetBindings.get(atom.name);
    if (!binding) throw new Error(`${locTag}: Unknown edge-set binding "${atom.name}" in ${op} on "${targetId}"`);
    return evaluateEdgeSetExpr(
      binding.expr, op, targetId, lineNo, colNo, body, localBodies, ctx, scope, edgeSetBindings, geomsCache, unresolvedEdges, allowEmptyFilter,
    );
  }

  if (atom.kind === 'near') {
    const geoms = getGeoms();
    if (geoms.length === 0) {
      throw new Error(`${locTag}: ${op} edges=near(...) matched 0 edges on "${targetId}" (body has no edges)`);
    }
    const matched: string[] = [];
    for (const q of atom.points) {
      const scored = geoms.map((info) => ({ info, ...pointToEdgeMetrics(q, info) }));
      scored.sort((a, b) => (a.dist - b.dist) || lexCmp(a.info.name, b.info.name));

      const strictHits = scored.filter((s) => s.dist <= STRICT_NEAR_TOL);
      if (strictHits.length === 1 || (strictHits.length > 1 && strictHits[1].dist - strictHits[0].dist > TIE_EPS)) {
        const win = strictHits[0].info.name;
        if (!matched.includes(win)) matched.push(win);
        continue;
      }
      if (strictHits.length > 1) {
        throw new Error(
          `${locTag}: ${op} edges=near([${fmtVec(q)}]) is ambiguous on "${targetId}" (${strictHits.length} edges tied at ${fmtDist(strictHits[0].dist)} mm); nearest candidates: ${formatNearestCandidates(strictHits)}`,
        );
      }

      const overrunHits = scored
        .filter((s) => s.linearOverrun !== undefined)
        .sort(
          (a, b) =>
            (a.linearOverrun!.overrun - b.linearOverrun!.overrun) ||
            (a.linearOverrun!.perpDist - b.linearOverrun!.perpDist) ||
            lexCmp(a.info.name, b.info.name),
        );
      if (
        overrunHits.length === 1 ||
        (overrunHits.length > 1 && overrunHits[1].linearOverrun!.overrun - overrunHits[0].linearOverrun!.overrun > TIE_EPS)
      ) {
        const win = overrunHits[0];
        ctx.warnings.push(
          `Line ${lineNo}, Col ${colNo} (${lineNo}:${colNo}): ${op} edges=near([${fmtVec(q)}]) on "${targetId}" recovered straight edge "${win.info.name}" via linear overrun (${fmtDist(win.linearOverrun!.overrun)} mm <= 1.0 mm; recommended midpoint [${fmtVec(win.info.mid)}])`,
        );
        if (!matched.includes(win.info.name)) matched.push(win.info.name);
        continue;
      }
      if (overrunHits.length > 1) {
        throw new Error(
          `${locTag}: ${op} edges=near([${fmtVec(q)}]) is ambiguous on "${targetId}" (${overrunHits.length} straight-edge overruns tied at ${fmtDist(overrunHits[0].linearOverrun!.overrun)} mm); nearest candidates: ${formatNearestCandidates(overrunHits)}`,
        );
      }

      throw new Error(
        `${locTag}: ${op} edges=near([${fmtVec(q)}]) matched 0 edges on "${targetId}" (nearest distance ${fmtDist(scored[0].dist)} mm > 0.001 mm); nearest candidates: ${formatNearestCandidates(scored)}`,
      );
    }
    return matched;
  }

  if (atom.kind === 'pair') {
    const idsA = localBodies.has(atom.a) ? resolveFeatureDirectNodeIds(atom.a, localBodies, ctx, scope) : null;
    const idsB = localBodies.has(atom.b) ? resolveFeatureDirectNodeIds(atom.b, localBodies, ctx, scope) : null;
    const matcherA = buildFaceMatcherForToken(atom.a, body, localBodies, ctx, scope, idsB ?? undefined);
    const matcherB = buildFaceMatcherForToken(atom.b, body, localBodies, ctx, scope, idsA ?? undefined);
    if (!matcherA || !matcherB) {
      const missing = !matcherA ? atom.a : atom.b;
      const featNames = [...localBodies.keys()];
      const hint = formatFaceNotFoundHint(body, undefined, missing);
      const featSuffix = featNames.length > 0 ? `; features: ${featNames.slice(0, 8).join(', ')}` : '';
      throw new Error(
        `${locTag}: ${op} edges=${atom.fnName}(${atom.a}, ${atom.b}) could not resolve "${missing}" on "${targetId}"${hint}${featSuffix}`,
      );
    }
    const runMatch = (fnA: (f: string) => boolean, fnB: (f: string) => boolean): string[] => {
      const hits: string[] = [];
      for (const e of body.mesh.edges ?? []) {
        const name = e.names?.[0];
        if (!name) continue;
        const pair = getEdgeFaceAtoms(e, body.mesh);
        if (!pair) continue;
        const [f0, f1] = pair;
        if ((fnA(f0) && fnB(f1)) || (fnA(f1) && fnB(f0))) {
          if (!hits.includes(name)) hits.push(name);
        }
      }
      return hits;
    };
    let hits = runMatch(matcherA.matchesFace, matcherB.matchesFace);
    if (hits.length === 0 && (matcherA.fallbackRelaxed || matcherB.fallbackRelaxed)) {
      hits = runMatch(
        matcherA.fallbackRelaxed ?? matcherA.matchesFace,
        matcherB.fallbackRelaxed ?? matcherB.matchesFace,
      );
    }
    if (hits.length === 0) {
      const sample = getGeoms().slice(0, 3).map((info) => ({ info, dist: 0 }));
      throw new Error(
        `${locTag}: ${op} edges=${atom.fnName}(${atom.a}, ${atom.b}) matched 0 shared edges on "${targetId}"; sample edges: ${formatNearestCandidates(sample)}`,
      );
    }
    return hits;
  }

  if (atom.kind === 'pocket_rim') {
    const cutIds = resolveFeatureDirectNodeIds(atom.featureId, localBodies, ctx, scope);
    if (!cutIds) {
      const featNames = [...localBodies.keys()];
      throw new Error(
        `${locTag}: ${op} edges=pocket_rim(${atom.featureId}) unknown feature "${atom.featureId}" on "${targetId}"${featNames.length > 0 ? ` (features: ${featNames.slice(0, 8).join(', ')})` : ''}`,
      );
    }
    const hits: string[] = [];
    for (const e of body.mesh.edges ?? []) {
      const name = e.names?.[0];
      if (!name) continue;
      const pair = getEdgeFaceAtoms(e, body.mesh);
      if (!pair) continue;
      const n0 = extractNodeIdFromFaceAtom(pair[0]);
      const n1 = extractNodeIdFromFaceAtom(pair[1]);
      const in0 = n0 !== null && cutIds.has(n0);
      const in1 = n1 !== null && cutIds.has(n1);
      if (in0 !== in1 && !hits.includes(name)) hits.push(name);
    }
    if (hits.length === 0) {
      const sample = getGeoms().slice(0, 3).map((info) => ({ info, dist: 0 }));
      throw new Error(
        `${locTag}: ${op} edges=pocket_rim(${atom.featureId}) matched 0 rim edges on "${targetId}"; sample edges: ${formatNearestCandidates(sample)}`,
      );
    }
    return hits;
  }

  const allHoriz = filterTargetEdges(body.mesh, 'horizontal');
  if (!atom.target) {
    if (allHoriz.length === 0 && !allowEmptyFilter) {
      throw new Error(`${locTag}: ${op} edges=horizontal matched 0 edges on "${targetId}"`);
    }
    return allHoriz;
  }
  const targetMatcher = buildFaceMatcherForToken(atom.target, body, localBodies, ctx, scope);
  if (!targetMatcher) {
    const featNames = [...localBodies.keys()];
    const hint = formatFaceNotFoundHint(body, undefined, atom.target);
    const featSuffix = featNames.length > 0 ? `; features: ${featNames.slice(0, 8).join(', ')}` : '';
    throw new Error(
      `${locTag}: ${op} edges=horizontal(${atom.target}) could not resolve "${atom.target}" on "${targetId}"${hint}${featSuffix}`,
    );
  }
  const horizSet = new Set(allHoriz.map(canonicalEdgeKey));
  const matchScoped = (fn: (f: string) => boolean): string[] => {
    const out: string[] = [];
    for (const e of body.mesh.edges ?? []) {
      const name = e.names?.[0];
      if (!name || !horizSet.has(canonicalEdgeKey(name))) continue;
      const pair = getEdgeFaceAtoms(e, body.mesh);
      if (!pair) continue;
      if ((fn(pair[0]) || fn(pair[1])) && !out.includes(name)) out.push(name);
    }
    return out;
  };
  let scoped = matchScoped(targetMatcher.matchesFace);
  if (scoped.length === 0 && targetMatcher.fallbackRelaxed) {
    scoped = matchScoped(targetMatcher.fallbackRelaxed);
  }
  if (scoped.length === 0) {
    const sample = getGeoms().slice(0, 3).map((info) => ({ info, dist: 0 }));
    throw new Error(
      `${locTag}: ${op} edges=horizontal(${atom.target}) matched 0 horizontal edges on "${targetId}"; sample edges: ${formatNearestCandidates(sample)}`,
    );
  }
  return scoped;
}

function evaluateEdgeSetExpr(
  expr: EdgeSetExpr,
  op: string,
  targetId: string,
  lineNo: number,
  colNo: number,
  body: SliceBody,
  localBodies: ReadonlyMap<string, BodyRecord>,
  ctx: SliceEvaluatorContext,
  scope: GeometryScopeSpec,
  edgeSetBindings: ReadonlyMap<string, EdgeSetBinding>,
  geomsCache: { value?: EdgeGeomInfo[] },
  unresolvedEdges: { readonly req: string; readonly res: PersistentRefMatchResult }[],
  allowEmptyFilter: boolean,
): string[] {
  if (expr.kind === 'atom') {
    return evaluateEdgeSetAtom(
      expr.atom, op, targetId, lineNo, colNo, body, localBodies, ctx, scope, edgeSetBindings, geomsCache, unresolvedEdges, allowEmptyFilter,
    );
  }
  const left = evaluateEdgeSetExpr(
    expr.left, op, targetId, lineNo, colNo, body, localBodies, ctx, scope, edgeSetBindings, geomsCache, unresolvedEdges, true,
  );
  const right = evaluateEdgeSetExpr(
    expr.right, op, targetId, lineNo, colNo, body, localBodies, ctx, scope, edgeSetBindings, geomsCache, unresolvedEdges, true,
  );
  if (expr.op === '+') {
    const out = [...left];
    const seen = new Set(left.map(canonicalEdgeKey));
    for (const e of right) {
      const k = canonicalEdgeKey(e);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(e);
      }
    }
    return out;
  }
  const drop = new Set(right.map(canonicalEdgeKey));
  return left.filter((e) => !drop.has(canonicalEdgeKey(e)));
}

/**
 * Parses and evaluates the `edges=` argument for `fillet` or `chamfer`, supporting
 * legacy semantic filters, explicit edge-key lists, precision selectors (`near`, `pair`,
 * `between`, `pocket_rim`, `horizontal`), and reusable `let` edge-set bindings.
 */
export function resolveFilletChamferEdges(
  rawEdges: string | undefined,
  op: 'fillet' | 'chamfer',
  targetId: string,
  lineNo: number,
  colNo: number,
  body: SliceBody,
  env: Readonly<Record<string, number>>,
  localBodies: ReadonlyMap<string, BodyRecord>,
  ctx: SliceEvaluatorContext,
  scope: GeometryScopeSpec,
  edgeSetBindings: ReadonlyMap<string, EdgeSetBinding>,
): PrecisionEdgeEvalResult {
  if (rawEdges === undefined) {
    return {
      edges: filterTargetEdges(body.mesh, 'all'),
      isPrecision: false,
      isExplicitKeys: false,
      edgeFilter: 'all',
      unresolvedEdges: [],
    };
  }
  const trimmed = rawEdges.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const items = splitTopLevelCommas(trimmed.slice(1, -1))
      .map((s) => s.trim().replace(/^["']|["']$/g, '').trim())
      .filter(Boolean);
    if (items.length === 0) {
      throw new Error(`Invalid ${op} edges list "${rawEdges}" (must contain at least one edge key)`);
    }
    const edges: string[] = [];
    const unresolvedEdges: { readonly req: string; readonly res: PersistentRefMatchResult }[] = [];
    const allMeshNames = body.mesh.edges.flatMap((e) => e.names ?? []);
    for (const req of items) {
      const res = resolvePersistentEdgeToken(req, allMeshNames, items);
      if (res.match) {
        if (!edges.includes(res.match)) edges.push(res.match);
      } else {
        unresolvedEdges.push({ req, res });
      }
    }
    return { edges, isPrecision: false, isExplicitKeys: true, edgeFilter: 'all', unresolvedEdges };
  }

  if (isSimplePrecisionSyntax(trimmed, edgeSetBindings)) {
    const expr = parseEdgeSetExpr(trimmed, env, edgeSetBindings);
    const unresolvedEdges: { readonly req: string; readonly res: PersistentRefMatchResult }[] = [];
    const geomsCache: { value?: EdgeGeomInfo[] } = {};
    const edges = evaluateEdgeSetExpr(
      expr, op, targetId, lineNo, colNo, body, localBodies, ctx, scope, edgeSetBindings, geomsCache, unresolvedEdges, false,
    );
    if (edges.length === 0 && unresolvedEdges.length === 0) {
      const sample = (geomsCache.value ?? collectOrderedEdgeGeom(body.mesh, ctx, localBodies.get(targetId))).slice(0, 3).map((info) => ({ info, dist: 0 }));
      throw new Error(
        `Col ${colNo} (${lineNo}:${colNo}): ${op} edges=${trimmed} evaluated to 0 edges on "${targetId}"; sample edges: ${formatNearestCandidates(sample)}`,
      );
    }
    return { edges, isPrecision: true, isExplicitKeys: false, edgeFilter: 'all', unresolvedEdges };
  }

  const rawFilter = trimmed.replace(/^["']|["']$/g, '').trim().toLowerCase() as BarocadEdgeFilter;
  if (!VALID_EDGE_FILTERS.has(rawFilter)) {
    throw new Error(
      `Invalid ${op} edges filter "${rawEdges}" (expected ${EDGE_FILTER_CANDIDATES.join(' | ')} | near(...) | pair(...) | between(...) | pocket_rim(...) | horizontal(...))`,
    );
  }
  return {
    edges: filterTargetEdges(body.mesh, rawFilter),
    isPrecision: false,
    isExplicitKeys: false,
    edgeFilter: rawFilter,
    unresolvedEdges: [],
  };
}
