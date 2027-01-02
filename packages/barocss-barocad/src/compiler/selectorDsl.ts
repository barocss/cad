/**
 * Conditional edge/face selector DSL for `.barocad` (`#6380`):
 * - Edge selector: `edges=where(<pred>, ...)` with `axis=x|y|z`, `concave`, `convex`,
 *   and midpoint coordinate comparisons (`x|y|z` with `>`, `>=`, `<`, `<=`, `=`, `!=`
 *   followed by a finite number, or `=min` / `=max`).
 * - Face selector: `face=max(x|y|z)`, `face=min(x|y|z)`, `face=where(<pred>, ...)` with
 *   `planar`, `cylindrical`, `normal=+x|-x|+y|-y|+z|-z`, and centroid coordinate comparisons.
 *
 * All helpers are top-level functions (no nested named block closures).
 */
import type { DisplayEdge, DisplayFace, DisplayMesh } from '@barocss/cad-model/engine';
import {
  buildFaceTriangles,
  classifyEdgeDihedral,
  collectEdgeSegments,
} from './edgeFilterClassification.js';

export type SelectorAxis = 'x' | 'y' | 'z';
export type SelectorCmpOp = '>' | '>=' | '<' | '<=' | '=' | '!=';

export type EdgeWherePredicate =
  | { readonly kind: 'axis'; readonly axis: SelectorAxis }
  | { readonly kind: 'dihedral'; readonly sign: 'concave' | 'convex' }
  | { readonly kind: 'coord'; readonly axis: SelectorAxis; readonly op: SelectorCmpOp; readonly value: number }
  | { readonly kind: 'extremum'; readonly axis: SelectorAxis; readonly extremum: 'min' | 'max' };

export type FaceWherePredicate =
  | { readonly kind: 'surface'; readonly surface: 'planar' | 'cylindrical' }
  | { readonly kind: 'normal'; readonly axis: SelectorAxis; readonly sign: 1 | -1 }
  | { readonly kind: 'coord'; readonly axis: SelectorAxis; readonly op: SelectorCmpOp; readonly value: number }
  | { readonly kind: 'extremum'; readonly axis: SelectorAxis; readonly extremum: 'min' | 'max' };

export type ParsedFaceSelector =
  | { readonly kind: 'extremum'; readonly axis: SelectorAxis; readonly extremum: 'min' | 'max'; readonly raw: string }
  | { readonly kind: 'where'; readonly predicates: readonly FaceWherePredicate[]; readonly raw: string };

type Vec3 = readonly [number, number, number];

interface FaceCandidate {
  readonly name: string;
  readonly kind: 'plane' | 'curved';
  readonly normal?: Vec3;
  readonly centroid?: Vec3;
  readonly exactKind?: DisplayFace['exact'] extends infer T ? (T extends { kind: infer K } ? K : never) : never;
}

const AXIS_INDEX: Readonly<Record<SelectorAxis, 0 | 1 | 2>> = { x: 0, y: 1, z: 2 };
const STRICT_NUM_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const AXIS_ALIGN_COS = Math.cos((5 * Math.PI) / 180);
const NORMAL_ALIGN_COS = 0.99;
const COORD_EQ_TOL = 1e-3;
const COORD_STRICT_EPS = 1e-6;

function splitWherePredicates(inner: string, label: string): string[] {
  const trimmed = inner.trim();
  if (!trimmed) {
    throw new Error(`${label}: empty where(...) selector`);
  }
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') {
      depth--;
      if (depth < 0) {
        throw new Error(`${label}: unbalanced parentheses/brackets in where(${inner})`);
      }
    } else if (ch === ',' && depth === 0) {
      const seg = trimmed.slice(start, i).trim();
      if (!seg) {
        throw new Error(`${label}: empty predicate in where(${inner})`);
      }
      parts.push(seg);
      start = i + 1;
    }
  }
  if (depth !== 0) {
    throw new Error(`${label}: unbalanced parentheses/brackets in where(${inner})`);
  }
  const tail = trimmed.slice(start).trim();
  if (!tail) {
    throw new Error(`${label}: trailing comma / empty predicate in where(${inner})`);
  }
  parts.push(tail);
  return parts;
}

function splitTopLevelSelectorCall(raw: string): { readonly fn: string; readonly inner: string } | null {
  const trimmed = raw.trim();
  const m = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)$/);
  if (!m) return null;
  const openIdx = trimmed.indexOf('(');
  let depth = 0;
  for (let i = openIdx; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0 && i < trimmed.length - 1) return null;
    }
  }
  if (depth !== 0) return null;
  return { fn: m[1].toLowerCase(), inner: m[2].trim() };
}

function parseCoordPredicate(
  part: string,
  label: string,
): Extract<EdgeWherePredicate, { kind: 'coord' | 'extremum' }> | null {
  const m = part.match(/^([xyz])\s*(>=|<=|!=|>|<|=)\s*(.+)$/i);
  if (!m) return null;
  const axis = m[1].toLowerCase() as SelectorAxis;
  const op = m[2] as SelectorCmpOp;
  const valRaw = m[3].trim();
  const valLower = valRaw.toLowerCase();
  if (valLower === 'min' || valLower === 'max') {
    if (op !== '=') {
      throw new Error(`${label}: predicate "${part}" only supports "=" with "${valLower}" (got "${op}")`);
    }
    return { kind: 'extremum', axis, extremum: valLower };
  }
  if (!STRICT_NUM_RE.test(valRaw)) {
    throw new Error(`${label}: expected finite number or min/max in "${part}" (got "${valRaw}")`);
  }
  const value = Number(valRaw);
  if (!Number.isFinite(value)) {
    throw new Error(`${label}: non-finite number in "${part}" (got "${valRaw}")`);
  }
  return { kind: 'coord', axis, op, value };
}

function matchesCoordOp(actual: number, op: SelectorCmpOp, target: number): boolean {
  switch (op) {
    case '>': return actual > target + COORD_STRICT_EPS;
    case '>=': return actual >= target - COORD_STRICT_EPS;
    case '<': return actual < target - COORD_STRICT_EPS;
    case '<=': return actual <= target + COORD_STRICT_EPS;
    case '=': return Math.abs(actual - target) <= COORD_EQ_TOL;
    case '!=': return Math.abs(actual - target) > COORD_EQ_TOL;
  }
}

function computeEdgeMidpoint(edge: DisplayEdge, segsByEdge: ReadonlyMap<number, readonly [Vec3, Vec3][]>): Vec3 {
  const segs = segsByEdge.get(edge.index);
  if (!segs || segs.length === 0) {
    return [
      0.5 * (edge.a[0] + edge.b[0]),
      0.5 * (edge.a[1] + edge.b[1]),
      0.5 * (edge.a[2] + edge.b[2]),
    ];
  }
  let wSum = 0;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < segs.length; i++) {
    const [p0, p1] = segs[i];
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
    if (len <= 1e-12) continue;
    wSum += len;
    sx += len * 0.5 * (p0[0] + p1[0]);
    sy += len * 0.5 * (p0[1] + p1[1]);
    sz += len * 0.5 * (p0[2] + p1[2]);
  }
  if (wSum <= 1e-12) {
    return [
      0.5 * (edge.a[0] + edge.b[0]),
      0.5 * (edge.a[1] + edge.b[1]),
      0.5 * (edge.a[2] + edge.b[2]),
    ];
  }
  return [sx / wSum, sy / wSum, sz / wSum];
}

function edgeMatchesAxis(
  edge: DisplayEdge,
  segsByEdge: ReadonlyMap<number, readonly [Vec3, Vec3][]>,
  axis: SelectorAxis,
): boolean {
  const axisIdx = AXIS_INDEX[axis];
  const rawSegs = segsByEdge.get(edge.index);
  const segs: readonly [Vec3, Vec3][] = rawSegs && rawSegs.length > 0 ? rawSegs : [[edge.a, edge.b]];
  let hasLen = false;
  for (let i = 0; i < segs.length; i++) {
    const [p0, p1] = segs[i];
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dy, dz);
    if (len <= 1e-9) continue;
    hasLen = true;
    const comp = axisIdx === 0 ? dx : axisIdx === 1 ? dy : dz;
    if (Math.abs(comp) / len < AXIS_ALIGN_COS) return false;
  }
  return hasLen;
}

function computeAxisBounds(points: readonly (Vec3 | undefined)[]): { readonly min: [number, number, number]; readonly max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!p) continue;
    for (let a = 0; a < 3; a++) {
      if (p[a] < min[a]) min[a] = p[a];
      if (p[a] > max[a]) max[a] = p[a];
    }
  }
  return { min, max };
}

/** Parses the inner predicate list of `edges=where(<pred>, ...)`. */
export function parseEdgeWhereSelector(inner: string, raw: string): EdgeWherePredicate[] {
  const label = `edges=${raw}`;
  const parts = splitWherePredicates(inner, label);
  const predicates: EdgeWherePredicate[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const lower = part.toLowerCase();
    if (lower === 'concave' || lower === 'convex') {
      predicates.push({ kind: 'dihedral', sign: lower });
      continue;
    }
    const axisMatch = part.match(/^axis\s*=\s*([xyz])$/i);
    if (axisMatch) {
      predicates.push({ kind: 'axis', axis: axisMatch[1].toLowerCase() as SelectorAxis });
      continue;
    }
    const coord = parseCoordPredicate(part, label);
    if (coord) {
      predicates.push(coord);
      continue;
    }
    throw new Error(
      `${label}: unknown edge predicate "${part}" (expected axis=x|y|z | concave | convex | x|y|z <op> <number|min|max>)`,
    );
  }
  return predicates;
}

/** Evaluates `edges=where(...)` against a display mesh; throws strictly on 0 matches. */
export function isEdgeWhereSelector(raw: string): boolean {
  return /^where\s*\(/i.test(raw.trim());
}

export function evaluateEdgeSelectorDsl(
  mesh: DisplayMesh,
  raw: string,
  targetId: string,
  op: string,
  locTag?: string,
): string[] {
  const trimmed = raw.trim();
  const call = splitTopLevelSelectorCall(trimmed);
  if (!call || call.fn !== 'where') {
    throw new Error(`Invalid edges selector "${raw}" (expected where(<pred>, ...))`);
  }
  const predicates = parseEdgeWhereSelector(call.inner, trimmed);
  return evaluateEdgeWhereSelector(mesh, predicates, trimmed, op, targetId, locTag);
}

export function evaluateEdgeWhereSelector(
  mesh: DisplayMesh,
  predicates: readonly EdgeWherePredicate[],
  raw: string,
  op: string,
  targetId: string,
  locTag?: string,
): string[] {
  const prefix = locTag ? `${locTag}: ` : '';
  const edges = mesh.edges ?? [];
  const namedEdges: DisplayEdge[] = [];
  for (let i = 0; i < edges.length; i++) {
    if (edges[i].names?.[0]) namedEdges.push(edges[i]);
  }
  if (namedEdges.length === 0) {
    throw new Error(`${prefix}${op} edges=${raw} matched 0 edges on "${targetId}" (body has no edges)`);
  }

  const needsDihedral = predicates.some((p) => p.kind === 'dihedral');
  const needsSegs = needsDihedral || predicates.some((p) => p.kind === 'axis' || p.kind === 'coord' || p.kind === 'extremum');
  const segsByEdge = needsSegs ? collectEdgeSegments(mesh) : new Map<number, [Vec3, Vec3][]>();
  const trisByFace = needsDihedral ? buildFaceTriangles(mesh) : null;

  let dihedralTol = 1e-4;
  if (needsDihedral) {
    const { min, max } = mesh.bounds;
    const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    dihedralTol = Math.max(1e-4, Math.min(1e-2, diag * 1e-5));
  }

  const midpoints = namedEdges.map((e) => computeEdgeMidpoint(e, segsByEdge));
  const bounds = computeAxisBounds(midpoints);

  const out: string[] = [];
  for (let i = 0; i < namedEdges.length; i++) {
    const edge = namedEdges[i];
    const name = edge.names[0];
    const mid = midpoints[i];
    let ok = true;
    for (let j = 0; j < predicates.length; j++) {
      const pred = predicates[j];
      if (pred.kind === 'axis') {
        if (!edgeMatchesAxis(edge, segsByEdge, pred.axis)) {
          ok = false;
          break;
        }
      } else if (pred.kind === 'dihedral') {
        const cls = classifyEdgeDihedral(mesh, edge, trisByFace!, segsByEdge, dihedralTol);
        if (cls !== pred.sign) {
          ok = false;
          break;
        }
      } else if (pred.kind === 'coord') {
        const idx = AXIS_INDEX[pred.axis];
        if (!matchesCoordOp(mid[idx], pred.op, pred.value)) {
          ok = false;
          break;
        }
      } else {
        const idx = AXIS_INDEX[pred.axis];
        const target = pred.extremum === 'min' ? bounds.min[idx] : bounds.max[idx];
        if (!Number.isFinite(target) || Math.abs(mid[idx] - target) > COORD_EQ_TOL) {
          ok = false;
          break;
        }
      }
    }
    if (ok && !out.includes(name)) out.push(name);
  }
  if (out.length === 0) {
    throw new Error(`${prefix}${op} edges=${raw} matched 0 edges on "${targetId}"`);
  }
  return out;
}

/** True when a `face=` token uses the Selector DSL (`where(...)`, `max(...)`, or `min(...)`). */
export function isFaceSelectorDsl(raw: string): boolean {
  return /^(?:where|max|min)\s*\(/i.test(raw.trim());
}

/** Parses `face=max(x|y|z)`, `face=min(x|y|z)`, or `face=where(<pred>, ...)`. */
export function parseFaceSelectorDsl(raw: string): ParsedFaceSelector {
  const trimmed = raw.trim();
  const label = `face=${trimmed}`;
  const call = splitTopLevelSelectorCall(trimmed);
  if (!call) {
    throw new Error(
      `Invalid face selector "${raw}" (expected max(x|y|z) | min(x|y|z) | where(<pred>, ...))`,
    );
  }
  if (call.fn === 'max' || call.fn === 'min') {
    const axisLower = call.inner.toLowerCase();
    if (axisLower !== 'x' && axisLower !== 'y' && axisLower !== 'z') {
      throw new Error(`${label}: expected axis x | y | z inside ${call.fn}(...), got "${call.inner}"`);
    }
    return { kind: 'extremum', axis: axisLower, extremum: call.fn, raw: trimmed };
  }
  if (call.fn === 'where') {
    const parts = splitWherePredicates(call.inner, label);
    const predicates: FaceWherePredicate[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = part.toLowerCase();
      if (lower === 'planar' || lower === 'cylindrical') {
        predicates.push({ kind: 'surface', surface: lower });
        continue;
      }
      const normMatch = part.match(/^normal\s*=\s*([+-])\s*([xyz])$/i);
      if (normMatch) {
        predicates.push({
          kind: 'normal',
          sign: normMatch[1] === '-' ? -1 : 1,
          axis: normMatch[2].toLowerCase() as SelectorAxis,
        });
        continue;
      }
      const coord = parseCoordPredicate(part, label);
      if (coord) {
        predicates.push(coord);
        continue;
      }
      throw new Error(
        `${label}: unknown face predicate "${part}" (expected planar | cylindrical | normal=+x|-x|+y|-y|+z|-z | x|y|z <op> <number|min|max>)`,
      );
    }
    return { kind: 'where', predicates, raw: trimmed };
  }
  throw new Error(
    `Invalid face selector "${raw}" (expected max(x|y|z) | min(x|y|z) | where(<pred>, ...))`,
  );
}

function collectSelectorFaceCandidates(mesh: DisplayMesh): FaceCandidate[] {
  const out: FaceCandidate[] = [];
  for (let i = 0; i < mesh.faces.length; i++) {
    const f = mesh.faces[i];
    if (!f.name) continue;
    if (f.nativeFaces?.length) {
      const singleExact = f.nativeFaces.length === 1 ? f.exact?.kind : undefined;
      for (let j = 0; j < f.nativeFaces.length; j++) {
        const nf = f.nativeFaces[j];
        if (!nf.name) continue;
        out.push({
          name: nf.name,
          kind: nf.kind,
          normal: nf.normal,
          centroid: nf.centroid,
          exactKind: singleExact,
        });
      }
    } else {
      out.push({
        name: f.name,
        kind: f.kind,
        normal: f.normal,
        centroid: f.centroid,
        exactKind: f.exact?.kind,
      });
    }
  }
  return out;
}

function faceMatchesSurface(c: FaceCandidate, surface: 'planar' | 'cylindrical'): boolean {
  if (surface === 'planar') {
    return c.exactKind !== undefined ? c.exactKind === 'plane' : c.kind === 'plane';
  }
  return c.exactKind !== undefined ? c.exactKind === 'cylinder' : c.kind === 'curved';
}

function faceMatchesNormal(c: FaceCandidate, axis: SelectorAxis, sign: 1 | -1): boolean {
  const n = c.normal;
  if (!n) return false;
  const len = Math.hypot(n[0], n[1], n[2]);
  if (len <= 1e-9) return false;
  const idx = AXIS_INDEX[axis];
  return ((n[idx] * sign) / len) >= NORMAL_ALIGN_COS;
}

/** Evaluates `face=max(...)` / `face=min(...)` / `face=where(...)`; throws strictly on 0 matches. */
export function evaluateFaceSelectorDsl(
  mesh: DisplayMesh,
  raw: string,
  targetId: string,
  op: string,
): string[] {
  const parsed = parseFaceSelectorDsl(raw);
  const candidates = collectSelectorFaceCandidates(mesh);
  if (candidates.length === 0) {
    throw new Error(`${op} face=${parsed.raw} matched 0 faces on "${targetId}" (body has no named faces)`);
  }
  const bounds = computeAxisBounds(candidates.map((c) => c.centroid));
  const out: string[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (parsed.kind === 'extremum') {
      const idx = AXIS_INDEX[parsed.axis];
      const target = parsed.extremum === 'min' ? bounds.min[idx] : bounds.max[idx];
      if (c.centroid && Number.isFinite(target) && Math.abs(c.centroid[idx] - target) <= COORD_EQ_TOL) {
        if (!out.includes(c.name)) out.push(c.name);
      }
      continue;
    }
    let ok = true;
    for (let j = 0; j < parsed.predicates.length; j++) {
      const pred = parsed.predicates[j];
      if (pred.kind === 'surface') {
        if (!faceMatchesSurface(c, pred.surface)) {
          ok = false;
          break;
        }
      } else if (pred.kind === 'normal') {
        if (!faceMatchesNormal(c, pred.axis, pred.sign)) {
          ok = false;
          break;
        }
      } else if (pred.kind === 'coord') {
        const idx = AXIS_INDEX[pred.axis];
        if (!c.centroid || !matchesCoordOp(c.centroid[idx], pred.op, pred.value)) {
          ok = false;
          break;
        }
      } else {
        const idx = AXIS_INDEX[pred.axis];
        const target = pred.extremum === 'min' ? bounds.min[idx] : bounds.max[idx];
        if (!c.centroid || !Number.isFinite(target) || Math.abs(c.centroid[idx] - target) > COORD_EQ_TOL) {
          ok = false;
          break;
        }
      }
    }
    if (ok && !out.includes(c.name)) out.push(c.name);
  }

  if (out.length === 0) {
    throw new Error(`${op} face=${parsed.raw} matched 0 faces on "${targetId}"`);
  }
  return out;
}
