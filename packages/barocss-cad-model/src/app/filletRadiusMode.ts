import { CadPartLimits } from '@barocss/cad';
import { prefixDoc } from '../doc/graph';
import { bodyKeyFor } from '../doc/ids';
import { emptyDoc, isDimObject, type ModelNode, type StudioDoc } from '../doc/types';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';
import type { DisplayEdge, Vec3 } from '../engine/mesh';
import { toSig } from '../engine/references';
import { isFiniteNum as finite, isObj as record } from '../util/guards';
import type { EditScope } from './editFieldContext';

const positive = (v: unknown): v is number => finite(v) && v > 0 && v <= CadPartLimits.length;
const only = (v: unknown, keys: readonly string[]) => record(v) && Object.keys(v).every(k => keys.includes(k));
const point = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(finite);
const equal = (a: Vec3, b: Vec3) => a.every((v, i) => v === b[i]);
const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const near3 = (a: Vec3, b: Vec3, tol = 1e-4) => dist3(a, b) <= tol;
const validConicRho = (v: unknown): v is number => finite(v) && v > 0 && v < 1;
const validG2Tension = (v: unknown): v is number => finite(v) && v > 0 && v < 1;
const NON_SOLID_PARENTS = new Set<string>(['sketch', 'driven-sketch', 'plane', 'plane-along-path', 'offset-plane', 'angled-plane', 'point-cloud']);

export type FilletRadiusModeRefusalCode =
  | 'NOT_A_FILLET'
  | 'UNSUPPORTED_SCOPE'
  | 'FEATURE_HELD'
  | 'GENERATED_FEATURE'
  | 'PER_EDGE_RADII'
  | 'INVALID_PARENT'
  | 'NO_EDGES'
  | 'PARAMETER_BOUND'
  | 'INVALID_RADIUS'
  | 'INVALID_CONIC_RHO'
  | 'MISSING_OR_INVALID_SIGNATURE'
  | 'SHARED_EDGE_UNSUPPORTED'
  | 'OPEN_SHEET_BOUNDARY'
  | 'CLOSED_LOOP_NOT_OPEN_CHAIN'
  | 'DISCONNECTED_OR_BRANCHING_CHAIN'
  | 'CURVED_ENDPOINTS_UNAVAILABLE'
  | 'INVALID_PARENT_GEOMETRY'
  | 'INVALID_STATIONS'
  | 'UNEQUAL_END_RADII'
  | 'HAS_INTERIOR_STATIONS';

export interface FilletRadiusModeRefusal {
  readonly eligible: false;
  readonly code: FilletRadiusModeRefusalCode;
  readonly reason: string;
}

export interface FilletRadiusModeEligible {
  readonly eligible: true;
  readonly mode: 'constant' | 'varying';
  readonly ends: [Vec3, Vec3];
  readonly edgeKind: 'line' | 'curve' | 'chain';
  readonly edgeCount: number;
}

export type FilletRadiusModeEligibility = FilletRadiusModeEligible | FilletRadiusModeRefusal;

export interface FilletRadiusModeOptions {
  /** Optional evaluated parent body (enables exact endpoint extraction on curved/arc edges and mixed chains without re-evaluating). */
  readonly parentBody?: BodyResult;
  /** Optional edit scope (direct/instance scopes are refused cleanly). */
  readonly scope?: Pick<EditScope, 'doc'>;
  /** Allow collapsing a varying fillet with unequal end radii or interior stations back to constant radius. */
  readonly allowCollapse?: boolean;
  /** Optional document parameters used if lazy parent evaluation is needed for an open curved edge. */
  readonly parameters?: Readonly<Record<string, number>>;
}

export type FilletRadiusModeSetResult =
  | { readonly ok: true; readonly nodes: ModelNode[]; readonly mode: 'constant' | 'varying'; readonly ends: [Vec3, Vec3] }
  | { readonly ok: false; readonly code: FilletRadiusModeRefusalCode | 'INVALID_MODE'; readonly reason: string; readonly nodes: ModelNode[] };

const refuseMode = (code: FilletRadiusModeRefusalCode, reason: string): FilletRadiusModeRefusal => ({
  eligible: false,
  code,
  reason,
});

interface SegmentEndpoints {
  readonly a: Vec3;
  readonly b: Vec3;
  readonly straight: boolean;
}

/**
 * Extracts the two ordered endpoints of a single open edge or multi-edge open chain using
 * Euclidean distance clustering (immune to grid-quantization seams). Returns a structured refusal
 * when edges form a closed loop, branch, or are disconnected.
 */
export function extractOpenChainEnds(
  segments: readonly SegmentEndpoints[],
  tol = 1e-4,
): { readonly ok: true; readonly ends: [Vec3, Vec3]; readonly edgeKind: 'line' | 'curve' | 'chain' }
  | { readonly ok: false; readonly code: 'NO_EDGES' | 'CLOSED_LOOP_NOT_OPEN_CHAIN' | 'DISCONNECTED_OR_BRANCHING_CHAIN'; readonly reason: string } {
  if (!segments.length) {
    return { ok: false, code: 'NO_EDGES', reason: 'Pick at least one open solid edge to use variable-radius fillet mode.' };
  }
  const clusters: { p: Vec3; degree: number }[] = [];
  const findOrAdd = (pt: Vec3): number => {
    for (let i = 0; i < clusters.length; i++) {
      if (near3(clusters[i].p, pt, tol)) {
        clusters[i].degree++;
        return i;
      }
    }
    clusters.push({ p: [pt[0], pt[1], pt[2]], degree: 1 });
    return clusters.length - 1;
  };

  const adj: number[][] = [];
  const addEdge = (u: number, v: number) => {
    while (adj.length <= Math.max(u, v)) adj.push([]);
    adj[u].push(v);
    adj[v].push(u);
  };

  for (const seg of segments) {
    if (!point(seg.a) || !point(seg.b)) {
      return { ok: false, code: 'NO_EDGES', reason: 'Selected edge endpoints contain non-finite coordinates.' };
    }
    const u = findOrAdd(seg.a);
    const v = findOrAdd(seg.b);
    if (u === v) {
      return {
        ok: false,
        code: 'CLOSED_LOOP_NOT_OPEN_CHAIN',
        reason: 'Closed circular or loop edges cannot use variable-radius mode; a varying radius needs one open chain with two distinct endpoints.',
      };
    }
    addEdge(u, v);
  }

  if (clusters.some(c => c.degree > 2)) {
    return {
      ok: false,
      code: 'DISCONNECTED_OR_BRANCHING_CHAIN',
      reason: 'Branching edges cannot use variable-radius mode; a varying radius needs the picked edges to form one open chain.',
    };
  }

  // Verify single connected component across all vertex clusters.
  const visited = new Uint8Array(clusters.length);
  const stack = [0];
  visited[0] = 1;
  let seen = 1;
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const nxt of adj[cur] ?? []) {
      if (!visited[nxt]) {
        visited[nxt] = 1;
        seen++;
        stack.push(nxt);
      }
    }
  }
  if (seen !== clusters.length) {
    return {
      ok: false,
      code: 'DISCONNECTED_OR_BRANCHING_CHAIN',
      reason: 'Disconnected edges cannot use variable-radius mode; a varying radius needs the picked edges to form one open chain.',
    };
  }

  const loose = clusters.filter(c => c.degree === 1).map(c => c.p);
  if (loose.length === 0) {
    return {
      ok: false,
      code: 'CLOSED_LOOP_NOT_OPEN_CHAIN',
      reason: 'Closed loops cannot use variable-radius mode; a varying radius needs the picked edges to form one open chain with two distinct endpoints.',
    };
  }
  if (loose.length !== 2) {
    return {
      ok: false,
      code: 'DISCONNECTED_OR_BRANCHING_CHAIN',
      reason: 'Variable-radius mode requires the picked edges to form one open chain with exactly two endpoints.',
    };
  }

  const firstStart = segments[0].a;
  const ends: [Vec3, Vec3] = dist3(loose[0], firstStart) <= dist3(loose[1], firstStart)
    ? [loose[0], loose[1]]
    : [loose[1], loose[0]];
  const edgeKind: 'line' | 'curve' | 'chain' = segments.length > 1
    ? 'chain'
    : (segments[0].straight ? 'line' : 'curve');
  return { ok: true, ends, edgeKind };
}

/**
 * Checks whether a viewport selection of display edges is eligible for creation-time variable-radius filleting,
 * returning exact ordered endpoints or a structured refusal code + user-facing message.
 */
export function diagnoseVariableFilletSelection(
  edges: readonly DisplayEdge[],
): { readonly eligible: true; readonly ends: [Vec3, Vec3]; readonly edgeKind: 'line' | 'curve' | 'chain'; readonly edgeCount: number }
  | FilletRadiusModeRefusal {
  if (!edges.length) {
    return refuseMode('NO_EDGES', 'Pick one or more edges on a solid body to apply a variable-radius fillet.');
  }
  if (edges.some(e => e.boundary)) {
    return refuseMode('OPEN_SHEET_BOUNDARY', 'Open sheet boundary edges cannot be filleted; thicken the sheet into a solid first.');
  }
  const chain = extractOpenChainEnds(edges.map(e => ({ a: e.a, b: e.b, straight: e.straight })));
  if (!chain.ok) return refuseMode(chain.code, chain.reason);
  return { eligible: true, ends: chain.ends, edgeKind: chain.edgeKind, edgeCount: edges.length };
}

function tryExactRectangularPrismEnds(
  nodes: readonly ModelNode[],
  parentIdx: number,
  sig: { k?: unknown; p?: unknown; d?: unknown; s?: unknown; n?: unknown },
): { readonly matched: 'not-rect-prism' }
  | { readonly matched: 'exact'; readonly ends: [Vec3, Vec3] }
  | { readonly matched: 'refused'; readonly refusal: FilletRadiusModeRefusal } {
  const ex = nodes[parentIdx];
  if (!ex || ex.kind !== 'extrude' || !Number.isInteger(ex.sketch) || ex.sketch < 0 || ex.sketch >= parentIdx) {
    return { matched: 'not-rect-prism' };
  }
  const sk = nodes[ex.sketch];
  if (!sk || sk.kind !== 'sketch' || sk.profile !== 'rectangle') {
    return { matched: 'not-rect-prism' };
  }
  // If the sketch has a custom plane/holes or the extrude has draft/cut/fromObject/to, treat as a general solid.
  if (!only(sk, ['id', 'kind', 'profile', 'min', 'max']) || !only(ex, ['id', 'kind', 'sketch', 'height', 'from', 'draft'])
    || (ex.draft !== undefined && ex.draft !== 0)) {
    return { matched: 'not-rect-prism' };
  }
  if (isDimObject(ex.height) || isDimObject(ex.from) || sk.min.some(isDimObject) || sk.max.some(isDimObject)) {
    return { matched: 'refused', refusal: refuseMode('PARAMETER_BOUND', 'Unbind the parent box dimensions before switching between constant and variable radius.') };
  }
  if (!Array.isArray(sk.min) || !Array.isArray(sk.max) || sk.min.length !== 2 || sk.max.length !== 2 || ![...sk.min, ...sk.max].every(finite)) {
    return { matched: 'refused', refusal: refuseMode('INVALID_PARENT_GEOMETRY', 'Parent rectangular sketch has non-finite bounds.') };
  }
  if (!positive(ex.height) || (ex.from !== undefined && !finite(ex.from))) {
    return { matched: 'refused', refusal: refuseMode('INVALID_PARENT_GEOMETRY', 'Parent extrusion height must be a finite positive length.') };
  }
  const low: Vec3 = [sk.min[0] as number, sk.min[1] as number, ex.from ?? 0];
  const high: Vec3 = [sk.max[0] as number, sk.max[1] as number, (ex.from ?? 0) + ex.height];
  if (!point(low) || !point(high) || !low.every((v, i) => v < high[i])) {
    return { matched: 'refused', refusal: refuseMode('INVALID_PARENT_GEOMETRY', 'Parent rectangular block has collapsed or invalid dimensions.') };
  }
  if (!only(sig, ['k', 'p', 'd', 's']) || sig.k !== 'line' || !point(sig.p) || !point(sig.d) || !finite(sig.s) || sig.s <= 0) {
    return { matched: 'refused', refusal: refuseMode('MISSING_OR_INVALID_SIGNATURE', 'Stored straight-edge signature is missing or malformed; re-select the edge.') };
  }
  const candidates: [Vec3, Vec3][] = [];
  for (let axis = 0; axis < 3; axis++) {
    for (let mask = 0; mask < 4; mask++) {
      const other = [0, 1, 2].filter(i => i !== axis);
      const a: Vec3 = [...low];
      const b: Vec3 = [...low];
      other.forEach((k, j) => { a[k] = b[k] = mask & (1 << j) ? high[k] : low[k]; });
      b[axis] = high[axis];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (!finite(length) || length <= 0) {
        return { matched: 'refused', refusal: refuseMode('INVALID_PARENT_GEOMETRY', 'Parent rectangular block has a degenerate edge length.') };
      }
      const direction: Vec3 = [0, 0, 0];
      direction[axis] = 1;
      if (sig.d[axis] === -1) {
        direction[axis] = -1;
        const tmp: Vec3 = [...a];
        a.splice(0, 3, ...b);
        b.splice(0, 3, ...tmp);
      }
      const s = toSig({ kind: 'line', at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], dir: direction, size: length });
      if (point(s.p) && finite(s.s) && equal(s.p, sig.p) && s.s === sig.s && equal(s.d!, sig.d)) {
        candidates.push([a, b]);
      }
    }
  }
  if (candidates.length !== 1) {
    return { matched: 'refused', refusal: refuseMode('MISSING_OR_INVALID_SIGNATURE', 'Stored edge signature is stale or ambiguous on the parent block; re-select the edge.') };
  }
  return { matched: 'exact', ends: candidates[0] };
}

function resolveParentBodyLazy(
  nodes: readonly ModelNode[],
  parentRef: { readonly node: number; readonly side: string },
  parameters?: Readonly<Record<string, number>>,
): BodyResult | null {
  try {
    const base: StudioDoc = { ...emptyDoc(), nodes: [...nodes], ...(parameters ? { parameters: { ...parameters } } : {}) };
    const sub = prefixDoc(base, parentRef.node + 1);
    const res = evaluateDoc(sub, 0);
    if (!res.ok) return null;
    const key = bodyKeyFor(sub.nodes, parentRef.node, parentRef.side);
    return res.bodies.find(b => b.key === key) ?? (res.bodies.length === 1 ? res.bodies[0] : null);
  } catch {
    return null;
  }
}

function endsFromParentBody(
  body: BodyResult,
  edgeNames: readonly string[],
): { readonly ok: true; readonly ends: [Vec3, Vec3]; readonly edgeKind: 'line' | 'curve' | 'chain' }
  | { readonly ok: false; readonly refusal: FilletRadiusModeRefusal } {
  const matched: DisplayEdge[] = [];
  const seenEdgeIdx = new Set<number>();
  for (const name of edgeNames) {
    const edge = body.mesh.edges.find(e => e.names.includes(name));
    if (!edge) {
      return { ok: false, refusal: refuseMode('CURVED_ENDPOINTS_UNAVAILABLE', `Parent edge "${name}" could not be resolved on the evaluated solid.`) };
    }
    if (edge.boundary) {
      return { ok: false, refusal: refuseMode('OPEN_SHEET_BOUNDARY', 'Open sheet boundary edges cannot use variable-radius fillet mode.') };
    }
    if (edgeNames.length === 1 && edge.names.length > 1) {
      return { ok: false, refusal: refuseMode('SHARED_EDGE_UNSUPPORTED', 'Merged multi-segment display edges cannot switch to variable-radius mode; pick an individual edge.') };
    }
    if (!seenEdgeIdx.has(edge.index)) {
      seenEdgeIdx.add(edge.index);
      matched.push(edge);
    }
  }
  const chain = extractOpenChainEnds(matched.map(e => ({ a: e.a, b: e.b, straight: e.straight })));
  if (!chain.ok) return { ok: false, refusal: refuseMode(chain.code, chain.reason) };
  return { ok: true, ends: chain.ends, edgeKind: chain.edgeKind };
}

/**
 * Evaluates variable-radius fillet eligibility for any solid edge (straight, circular/curved arc, or open chain)
 * across arbitrary solids (extrude, revolve, loft, sweep, boolean, draft, shell, multi-feature), returning either
 * exact ordered endpoints or a structured refusal code and user-facing reason message.
 */
export function diagnoseFilletRadiusMode(
  nodes: readonly ModelNode[],
  index: number,
  options?: FilletRadiusModeOptions,
): FilletRadiusModeEligibility {
  if (options?.scope?.doc?.direct !== undefined || options?.scope?.doc?.instances?.length) {
    return refuseMode('UNSUPPORTED_SCOPE', 'Variable-radius mode is only available on editable base-part fillet features.');
  }
  if (!Number.isInteger(index) || index < 0 || index >= nodes.length) {
    return refuseMode('NOT_A_FILLET', 'Feature index is out of range.');
  }
  const f = nodes[index];
  if (!f || f.kind !== 'fillet') {
    return refuseMode('NOT_A_FILLET', 'Select a fillet feature to switch between constant and variable radius.');
  }
  if (f.held || f.suppressed) {
    return refuseMode('FEATURE_HELD', 'Resolve or unsuppress this fillet before changing its radius mode.');
  }
  if ('made' in f && (f as { made?: unknown }).made !== undefined) {
    return refuseMode('GENERATED_FEATURE', 'Generated composite fillets cannot switch radius mode directly.');
  }
  if (f.edgeRadii !== undefined) {
    return refuseMode('PER_EDGE_RADII', 'Per-edge radius fillets cannot switch to endpoint variable-radius mode.');
  }
  if (!only(f.parent, ['node', 'side']) || !Number.isInteger(f.parent.node) || f.parent.node < 0 || f.parent.node >= index
    || typeof f.parent.side !== 'string' || !f.parent.side || !nodes[f.parent.node] || NON_SOLID_PARENTS.has(nodes[f.parent.node].kind)) {
    return refuseMode('INVALID_PARENT', 'Fillet parent solid reference is missing, invalid, or points to a non-solid feature.');
  }

  // Validate radius / conic rho / G2 tension numeric guards.
  if (isDimObject(f.radius)) {
    return refuseMode('PARAMETER_BOUND', 'Unbind the fillet radius parameter before switching between constant and variable radius.');
  }
  if (f.radius !== undefined && !positive(f.radius)) {
    return refuseMode('INVALID_RADIUS', 'Fillet radius must be a finite number greater than 0 mm and within model limits.');
  }
  if (f.radius === undefined && !f.radii) {
    return refuseMode('INVALID_RADIUS', 'Fillet radius is missing.');
  }
  if (f.section !== undefined) {
    const secKind = record(f.section) ? (f.section as { kind?: unknown }).kind : undefined;
    if (secKind !== 'circular' && secKind !== 'conic' && secKind !== 'g2') {
      return refuseMode('INVALID_CONIC_RHO', 'Fillet section definition is invalid.');
    }
    if (secKind === 'conic' && !validConicRho((f.section as { rho?: unknown }).rho)) {
      return refuseMode('INVALID_CONIC_RHO', 'Conic rho must be a finite number strictly between 0 and 1.');
    }
    if (secKind === 'g2' && (f.section as { tension?: unknown }).tension !== undefined && !validG2Tension((f.section as { tension?: unknown }).tension)) {
      return refuseMode('INVALID_CONIC_RHO', 'G2 section tension must be a finite number strictly between 0 and 1.');
    }
  }

  if (!Array.isArray(f.edges) || f.edges.length === 0 || !f.edges.every(e => typeof e === 'string' && e.length > 0 && !e.includes('+'))) {
    return refuseMode('NO_EDGES', 'Pick one or more individual solid edges to enable variable-radius mode.');
  }

  // Validate existing signatures when present (or required if no live parentBody is provided).
  const hasParentBody = options?.parentBody !== undefined;
  const sigs = f.sigs;
  if (sigs !== undefined) {
    if (!record(sigs)) {
      return refuseMode('MISSING_OR_INVALID_SIGNATURE', 'Stored edge signatures are malformed; re-select the edge.');
    }
    const sigKeys = Object.keys(sigs);
    if (sigKeys.length !== f.edges.length || !f.edges.every(name => Object.hasOwn(sigs, name))) {
      return refuseMode('MISSING_OR_INVALID_SIGNATURE', 'Stored edge signatures do not match the selected fillet edges; re-select the edge.');
    }
    for (const name of f.edges) {
      const sig = sigs[name];
      if (!record(sig) || !point(sig.p) || !finite(sig.s) || sig.s < 0) {
        return refuseMode('MISSING_OR_INVALID_SIGNATURE', `Stored geometry signature for edge "${name}" is malformed or non-finite.`);
      }
      if (sig.n !== undefined) {
        return refuseMode('SHARED_EDGE_UNSUPPORTED', `Edge "${name}" is a merged display edge; pick an individual native edge for variable-radius mode.`);
      }
      if (sig.k === 'line') {
        if (!point(sig.d) || !finite(sig.s) || sig.s <= 1e-9) {
          return refuseMode('MISSING_OR_INVALID_SIGNATURE', `Straight edge "${name}" signature has invalid direction or length.`);
        }
        const dLen = Math.hypot(sig.d[0], sig.d[1], sig.d[2]);
        if (!finite(dLen) || Math.abs(dLen - 1) > 1e-4) {
          return refuseMode('MISSING_OR_INVALID_SIGNATURE', `Straight edge "${name}" signature direction must be a unit vector.`);
        }
      } else if (sig.k === 'curve') {
        if (sig.s <= 1e-6) {
          return refuseMode('CLOSED_LOOP_NOT_OPEN_CHAIN', 'Closed circular or loop edges cannot use variable-radius mode; select an open straight or curved edge.');
        }
      } else {
        return refuseMode('MISSING_OR_INVALID_SIGNATURE', `Unsupported edge signature kind "${String(sig.k)}" on "${name}".`);
      }
    }
  } else if (!hasParentBody && !f.radii) {
    return refuseMode('MISSING_OR_INVALID_SIGNATURE', 'Edge geometry signature is missing; re-select the edge or provide the evaluated parent body.');
  }

  let ends: [Vec3, Vec3] | undefined;
  let edgeKind: 'line' | 'curve' | 'chain' = f.edges.length > 1 ? 'chain' : 'line';
  let requireExactEnds = false;

  // 1. Exact rectangular prism fast path (preserves full double-precision fractional box corners).
  if (f.edges.length === 1 && sigs && sigs[f.edges[0]]?.k === 'line') {
    const rectCheck = tryExactRectangularPrismEnds(nodes, f.parent.node, sigs[f.edges[0]]);
    if (rectCheck.matched === 'refused') return rectCheck.refusal;
    if (rectCheck.matched === 'exact') {
      ends = rectCheck.ends;
      edgeKind = 'line';
      requireExactEnds = true;
    }
  }

  // 2. Live parentBody path (handles arbitrary straight, circular/curved arc, and mixed chains).
  if (!ends && options?.parentBody) {
    const fromBody = endsFromParentBody(options.parentBody, f.edges);
    if (!fromBody.ok) return fromBody.refusal;
    ends = fromBody.ends;
    edgeKind = fromBody.edgeKind;
  }

  // 3. Signature-based straight edge / straight open-chain reconstruction (zero evaluation cost).
  if (!ends && sigs && f.edges.every(name => sigs[name]?.k === 'line')) {
    const segments: SegmentEndpoints[] = f.edges.map(name => {
      const sig = sigs[name]!;
      const half = sig.s * 0.5;
      const d = sig.d!;
      const a: Vec3 = [sig.p[0] - d[0] * half, sig.p[1] - d[1] * half, sig.p[2] - d[2] * half];
      const b: Vec3 = [sig.p[0] + d[0] * half, sig.p[1] + d[1] * half, sig.p[2] + d[2] * half];
      return { a, b, straight: true };
    });
    const chain = extractOpenChainEnds(segments);
    if (!chain.ok) return refuseMode(chain.code, chain.reason);
    ends = chain.ends;
    edgeKind = chain.edgeKind;
  }

  // 4. Curved / arc or mixed edge chain without caller-supplied parentBody:
  //    Reuse valid authored varying endpoints if already varying, or lazily evaluate the parent solid.
  if (!ends) {
    const evaluatedParent = resolveParentBodyLazy(nodes, f.parent, options?.parameters ?? options?.scope?.doc?.parameters);
    if (evaluatedParent) {
      const fromBody = endsFromParentBody(evaluatedParent, f.edges);
      if (!fromBody.ok) return fromBody.refusal;
      ends = fromBody.ends;
      edgeKind = fromBody.edgeKind;
    } else if (f.radii && Array.isArray(f.radii) && f.radii.length >= 2) {
      const first = f.radii[0], last = f.radii[f.radii.length - 1];
      if (record(first) && record(last) && point(first.at) && point(last.at) && first.atEnd === true && last.atEnd === true && !near3(first.at, last.at, 1e-6)) {
        ends = [[...first.at] as Vec3, [...last.at] as Vec3];
        edgeKind = f.edges.length > 1 ? 'chain' : 'curve';
      }
    }
    if (!ends) {
      return refuseMode('CURVED_ENDPOINTS_UNAVAILABLE', 'Could not resolve open endpoints on the curved edge; evaluate the parent solid or re-select the edge.');
    }
  }

  // Validate existing variable-radius station schedule when already in varying mode.
  if (f.radii !== undefined) {
    if (!Array.isArray(f.radii) || f.radii.length < 2) {
      return refuseMode('INVALID_STATIONS', 'Variable-radius fillet must list at least two endpoint stations.');
    }
    for (let k = 0; k < f.radii.length; k++) {
      const st = f.radii[k];
      if (!record(st) || !point(st.at)) {
        return refuseMode('INVALID_STATIONS', `Variable-radius station ${k} is malformed or has non-finite coordinates.`);
      }
      if (isDimObject(st.radius)) {
        return refuseMode('PARAMETER_BOUND', 'Unbind variable-radius station parameters before changing radius mode.');
      }
      if (!positive(st.radius)) {
        return refuseMode('INVALID_RADIUS', `Variable-radius station ${k} radius must be a finite number greater than 0 mm.`);
      }
      const allowedKeys = st.fraction !== undefined ? ['at', 'radius', 'fraction'] : ['at', 'radius', 'atEnd'];
      if (!only(st, allowedKeys)) {
        return refuseMode('INVALID_STATIONS', `Variable-radius station ${k} contains unsupported fields.`);
      }
    }
    const first = f.radii[0];
    const last = f.radii[f.radii.length - 1];
    if (first.atEnd !== true || last.atEnd !== true) {
      return refuseMode('INVALID_STATIONS', 'Start and end stations must be anchored at the chain endpoints (atEnd: true).');
    }
    if (near3(first.at, last.at, 1e-6)) {
      return refuseMode('INVALID_STATIONS', 'Start and end stations cannot coincide at the same endpoint.');
    }
    const matchesEnds = requireExactEnds
      ? (equal(first.at, ends[0]) && equal(last.at, ends[1])) || (equal(first.at, ends[1]) && equal(last.at, ends[0]))
      : (near3(first.at, ends[0], 1e-3) && near3(last.at, ends[1], 1e-3)) || (near3(first.at, ends[1], 1e-3) && near3(last.at, ends[0], 1e-3));
    if (!matchesEnds) {
      return refuseMode('INVALID_STATIONS', 'Stored variable-radius endpoints no longer match the edge endpoints; re-select the edge.');
    }
    if (f.radii.length > 2 && !options?.allowCollapse) {
      return refuseMode('HAS_INTERIOR_STATIONS', 'Remove interior radius stations before collapsing back to a constant radius.');
    }
    const r0 = first.radius as number;
    const r1 = last.radius as number;
    if ((r0 !== r1 || (f.radius !== undefined && r0 !== f.radius)) && !options?.allowCollapse) {
      return refuseMode('UNEQUAL_END_RADII', 'Set start and end radii equal before collapsing back to a constant radius.');
    }
  }

  return {
    eligible: true,
    mode: f.radii === undefined ? 'constant' : 'varying',
    ends,
    edgeKind,
    edgeCount: f.edges.length,
  };
}

/** UI eligibility helper returning `{ mode, ends }` when eligible or `undefined` when ineligible. */
export function filletRadiusMode(
  nodes: readonly ModelNode[],
  index: number,
  options?: FilletRadiusModeOptions,
): { mode: 'constant' | 'varying'; ends: [Vec3, Vec3] } | undefined {
  const res = diagnoseFilletRadiusMode(nodes, index, options);
  return res.eligible ? { mode: res.mode, ends: res.ends } : undefined;
}

/** Switches a fillet node between constant and varying radius mode, returning a structured result with refusal code & reason on failure. */
export function setFilletRadiusModeChecked(
  nodes: readonly ModelNode[],
  index: number,
  value: unknown,
  options?: FilletRadiusModeOptions,
): FilletRadiusModeSetResult {
  const out = [...nodes];
  if (value !== 'constant' && value !== 'varying') {
    return { ok: false, code: 'INVALID_MODE', reason: 'Radius mode must be "constant" or "varying".', nodes: out };
  }
  const info = diagnoseFilletRadiusMode(nodes, index, options);
  if (!info.eligible) {
    return { ok: false, code: info.code, reason: info.reason, nodes: out };
  }
  if (info.mode === value) {
    return { ok: true, nodes: out, mode: info.mode, ends: info.ends };
  }
  const f = nodes[index];
  if (!f || f.kind !== 'fillet') {
    return { ok: false, code: 'NOT_A_FILLET', reason: 'Select a fillet feature to switch between constant and variable radius.', nodes: out };
  }
  if (value === 'constant') {
    const baseRadius = f.radii ? (f.radii[0].radius as number) : (f.radius as number);
    const next = { ...f, radius: baseRadius };
    delete next.radii;
    out[index] = next;
  } else {
    const baseRadius = f.radius as number;
    out[index] = {
      ...f,
      radii: info.ends.map(at => ({ at: [...at] as Vec3, radius: baseRadius, atEnd: true as const })),
    };
  }
  return { ok: true, nodes: out, mode: value, ends: info.ends };
}

export function setFilletRadiusMode(
  nodes: readonly ModelNode[],
  index: number,
  value: unknown,
  options?: FilletRadiusModeOptions,
): ModelNode[] {
  return setFilletRadiusModeChecked(nodes, index, value, options).nodes;
}
