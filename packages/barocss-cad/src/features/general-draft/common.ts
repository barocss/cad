/**
 * General Draft Engine (#3491) — Shared validation, face/normal queries, and topology helpers.
 */
import {
  BrepError,
  flipSense,
  lineCurve,
  loopVectorArea,
  surfaceNormalAtCentre,
  type Brep,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepLoop,
} from '../../brep/brep-core.js';
import { faceGeometry } from '../../brep/analytic-boolean.js';
import { measureBrepEdgeContinuity } from '../../brep/edge-continuity.js';
import { brepMassProperties } from '../../brep/solid-mass.js';
import { evaluateSurfaceD1 } from '../../core/derivatives.js';
import { curveDomain, evaluateCurve, surfaceDomain } from '../../core/math.js';
import { add, addScaled, clamp, cross, dist, dot, len, neg, scale, sub, subScaled } from '../../core/vec3.js';
import type { KernelDiagnostic } from '../../core/barocss-error.js';
import type { Curve, Point, Surface } from '../../types.js';
import type { DraftPlaneSpec, XY } from './types.js';

export const fmtD = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' || v == null ? String(v) : '[object]';

export function safeId(raw: unknown): string {
  if (typeof raw !== 'string') throw new BrepError('INPUT', '[INVALID_INPUT] Draft id must be a string.');
  const s = raw.replace(/[^A-Za-z0-9_-]/g, '_');
  return /^[A-Za-z_]/.test(s) ? s : `_${s}`;
}

export function assertDraftArgs<T extends object>(brep: unknown, options: unknown): asserts options is T {
  const b = brep as Partial<Brep> | null | undefined;
  if (
    !b || typeof b !== 'object' || Array.isArray(b)
    || !Array.isArray(b.bodies) || !Array.isArray(b.shells) || !Array.isArray(b.faces)
    || !Array.isArray(b.loops) || !Array.isArray(b.coedges) || !Array.isArray(b.edges)
    || !Array.isArray(b.vertices) || b.faces.length === 0
  ) {
    throw new BrepError('INPUT', '[INVALID_INPUT] Draft requires a valid non-empty B-rep.');
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new BrepError('INPUT', '[INVALID_INPUT] Draft options must be an object.');
  }
}

export function stableFaceName(face: BrepFace): string {
  return face.name ?? (face.id.split('/').pop() ?? face.id);
}

export function stableEdgeName(edge: BrepEdge): string {
  return edge.name ?? (edge.id.split('/').pop() ?? edge.id);
}

export function ensureNamedFacesAndEdges(brep: Brep): Brep {
  const needsFace = brep.faces.some(f => !f.name);
  const needsEdge = brep.edges.some(e => !e.name);
  if (!needsFace && !needsEdge) return brep;
  return {
    ...brep,
    faces: needsFace
      ? brep.faces.map((f, i) => (f.name ? f : { ...f, name: f.id.split('/').pop() ?? `face_${i}` }))
      : brep.faces,
    edges: needsEdge
      ? brep.edges.map((e, i) => (e.name ? e : { ...e, name: e.id.split('/').pop() ?? `edge_${i}` }))
      : brep.edges,
  };
}

export function safeVolume(brep: Brep): number {
  try {
    return brepMassProperties(brep, 1).volume;
  } catch {
    return 0;
  }
}

export function normalizePullDir(pullDirection: Point): Point {
  if (!Array.isArray(pullDirection) || pullDirection.length !== 3 || pullDirection.some(v => !Number.isFinite(v))) {
    throw new BrepError('INPUT', '[INVALID_INPUT] pullDirection must be a finite 3D vector.');
  }
  const l = len(pullDirection);
  if (!(l > 1e-12)) {
    throw new BrepError('INPUT', '[INVALID_INPUT] pullDirection must be non-zero.');
  }
  return scale(pullDirection, 1 / l);
}

export function validateAngleDeg(angleDeg: number, label = 'angleDeg'): number {
  if (typeof angleDeg !== 'number' || !Number.isFinite(angleDeg) || Math.abs(angleDeg) < 1e-6 || Math.abs(angleDeg) >= 89) {
    throw new BrepError('INPUT', `[INVALID_INPUT] ${label} must be finite with 0 < |angle| < 89 degrees (got ${fmtD(angleDeg)}).`);
  }
  return (angleDeg * Math.PI) / 180;
}

export function draftFail(
  code: 'INPUT' | 'CAPABILITY' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY' | 'PARAMETER',
  detail: string,
  _diagnostic?: KernelDiagnostic,
): never {
  const brepCode: 'INPUT' | 'TOPOLOGY' | 'GEOMETRY' =
    code === 'INPUT' || code === 'PARAMETER' || code === 'SELECTION' || code === 'REFERENCE'
      ? 'INPUT'
      : 'GEOMETRY';
  throw new BrepError(brepCode, detail);
}

export function resolveFaceMatches(brep: Brep, refs: readonly string[]): BrepFace[] {
  if (!Array.isArray(refs) || refs.length === 0) {
    throw new BrepError('INPUT', '[INVALID_INPUT] At least one face name must be provided for draft.');
  }
  const out: BrepFace[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    if (typeof ref !== 'string') {
      throw new BrepError('INPUT', '[INVALID_INPUT] Face name must be a string.');
    }
    const exact = brep.faces.filter(f => f.name === ref || f.id === ref || stableFaceName(f) === ref);
    const matches = exact.length > 0
      ? exact
      : brep.faces.filter(f => (f.name ?? '').split('#')[0] === ref);
    if (matches.length === 0) {
      throw new BrepError('INPUT', `[INVALID_INPUT] No face named '${fmtD(ref)}' found on the target B-rep.`);
    }
    for (const m of matches) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        out.push(m);
      }
    }
  }
  return out;
}

export function classifyWallFaceKind(face: BrepFace, scaleMM: number): 'plane' | 'cylinder' | 'spline' | 'other' {
  try {
    const g = faceGeometry(face, scaleMM);
    if (g.kind === 'plane') return 'plane';
    if (g.kind === 'cylinder') return 'cylinder';
  } catch {
    // fall through
  }
  if (face.surface.kind === 'surface') {
    if (face.surface.degreeU > 1 || face.surface.degreeV > 1) return 'spline';
  }
  return 'other';
}

export function faceNormalAtPoint(face: BrepFace, pt: Point, scaleMM: number): Point | null {
  try {
    const g = faceGeometry(face, scaleMM);
    if (g.kind === 'plane') return g.n;
    if (g.kind === 'cylinder') {
      const d = sub(pt, g.c);
      const rad = subScaled(d, g.a, dot(d, g.a));
      const rl = len(rad);
      if (rl > 1e-12) return scale(rad, g.out / rl);
    }
  } catch {
    // fall through to NURBS sampling
  }
  if (face.surface.kind !== 'surface') return null;
  const surf = face.surface;
  const dom = surfaceDomain(surf);
  let bestU = 0.5 * (dom.u[0] + dom.u[1]);
  let bestV = 0.5 * (dom.v[0] + dom.v[1]);
  let bestD = Infinity;
  const uSteps = 8;
  const vSteps = 4;
  for (let iu = 0; iu <= uSteps; iu++) {
    const u = dom.u[0] + (dom.u[1] - dom.u[0]) * (iu / uSteps);
    for (let iv = 0; iv <= vSteps; iv++) {
      const v = dom.v[0] + (dom.v[1] - dom.v[0]) * (iv / vSteps);
      const epsU = 1e-4 * (dom.u[1] - dom.u[0]);
      const epsV = 1e-4 * (dom.v[1] - dom.v[0]);
      const uc = Math.min(dom.u[1] - epsU, Math.max(dom.u[0] + epsU, u));
      const vc = Math.min(dom.v[1] - epsV, Math.max(dom.v[0] + epsV, v));
      try {
        const ev = evaluateSurfaceD1(surf, uc, vc);
        const d = dist(ev.point, pt);
        if (d < bestD) {
          bestD = d;
          bestU = uc;
          bestV = vc;
        }
      } catch {
        // skip C0 knot
      }
    }
  }
  try {
    const ev = evaluateSurfaceD1(surf, bestU, bestV);
    const cr = cross(ev.du, ev.dv);
    const l = len(cr);
    if (l <= 1e-12) return null;
    const n = scale(cr, 1 / l);
    return face.sense === 'reversed' ? neg(n) : n;
  } catch {
    return null;
  }
}

export function isFacePerpendicularToPull(face: BrepFace, pullDir: Point, scaleMM: number): boolean {
  try {
    const g = faceGeometry(face, scaleMM);
    if (g.kind === 'plane') return Math.abs(dot(g.n, pullDir)) <= 1e-3;
    if (g.kind === 'cylinder') return Math.abs(Math.abs(dot(g.a, pullDir)) - 1) <= 1e-3;
  } catch {
    // fall through
  }
  if (face.surface.kind !== 'surface') return false;
  const dom = surfaceDomain(face.surface);
  const uMid = 0.5 * (dom.u[0] + dom.u[1]);
  const vMid = 0.5 * (dom.v[0] + dom.v[1]);
  for (const [fu, fv] of [[0.25, 0.5], [0.5, 0.5], [0.75, 0.5]] as const) {
    const u = dom.u[0] + (dom.u[1] - dom.u[0]) * fu;
    const v = dom.v[0] + (dom.v[1] - dom.v[0]) * fv;
    try {
      const ev = evaluateSurfaceD1(face.surface, u, v);
      const cr = cross(ev.du, ev.dv);
      const l = len(cr);
      if (l > 1e-12 && Math.abs(dot(cr, pullDir) / l) > 1e-2) return false;
    } catch {
      const n = faceNormalAtPoint(face, evaluateCurve(lineCurve('tmp', [uMid, vMid, 0], [uMid, vMid, 0]), 0), scaleMM);
      if (n && Math.abs(dot(n, pullDir)) > 1e-2) return false;
    }
  }
  return true;
}

export function resolveNeutralCoord(brep: Brep, pullDir: Point, neutralPlane?: number | DraftPlaneSpec): number {
  let sMin = Infinity;
  let sMax = -Infinity;
  for (const v of brep.vertices) {
    const s = dot(v.point, pullDir);
    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
  }
  if (neutralPlane === undefined) return sMin;
  if (typeof neutralPlane === 'number') {
    if (!Number.isFinite(neutralPlane)) {
      throw new BrepError('INPUT', '[INVALID_INPUT] neutralPlane coordinate must be finite.');
    }
    return neutralPlane;
  }
  if (
    !neutralPlane || typeof neutralPlane !== 'object' || Array.isArray(neutralPlane)
    || !Array.isArray(neutralPlane.origin) || neutralPlane.origin.length !== 3
    || neutralPlane.origin.some(v => !Number.isFinite(v))
  ) {
    throw new BrepError('INPUT', '[INVALID_INPUT] neutralPlane must be a finite number or { origin, normal? }.');
  }
  if (neutralPlane.normal) {
    const nn = normalizePullDir(neutralPlane.normal);
    if (Math.abs(dot(nn, pullDir)) < 0.999) {
      throw new BrepError('INPUT', '[INVALID_INPUT] neutralPlane.normal must be parallel to pullDirection.');
    }
  }
  return dot(neutralPlane.origin, pullDir);
}

export function measureRailNormalAngleDeg(
  brep: Brep,
  edge: BrepEdge,
  faceA: BrepFace,
  faceB: BrepFace,
  pullDir: Point,
  scaleMM: number,
): number | null {
  const [t0, t1] = curveDomain(edge.curve);
  const p0 = evaluateCurve(edge.curve, t0);
  const p1 = evaluateCurve(edge.curve, t1);
  const chord = sub(p1, p0);
  const chordLen = len(chord);
  if (chordLen <= 1e-8) return null;
  if (Math.abs(dot(scale(chord, 1 / chordLen), pullDir)) < 0.85) return null;

  try {
    const cont = measureBrepEdgeContinuity(brep, edge.id);
    if (cont.status === 'measured' && Number.isFinite(cont.maximumAngleDegrees)) {
      return cont.maximumAngleDegrees;
    }
  } catch {
    // fall through to 3D normal sampling
  }

  const mid = evaluateCurve(edge.curve, 0.5 * (t0 + t1));
  const nA = faceNormalAtPoint(faceA, mid, scaleMM);
  const nB = faceNormalAtPoint(faceB, mid, scaleMM);
  if (!nA || !nB) return null;
  const c = clamp(dot(nA, nB), -1, 1);
  return (Math.acos(c) * 180) / Math.PI;
}

export function projectTo2D(p: Point, o3: Point, e1: Point, e2: Point): XY {
  const r = sub(p, o3);
  return [dot(r, e1), dot(r, e2)];
}

export function liftTo3D(xy: XY, s: number, o3: Point, e1: Point, e2: Point, d: Point): Point {
  return addScaled(add(o3, addScaled(scale(e1, xy[0]), e2, xy[1])), d, s);
}

export function evalPartingSFromSamples(samples2D: readonly { readonly xy: XY; readonly s: number }[], xy: XY): number {
  let bestD2 = Infinity;
  let bestS = samples2D[0].s;
  for (let i = 0; i < samples2D.length - 1; i++) {
    const a = samples2D[i];
    const b = samples2D[i + 1];
    const dx = b.xy[0] - a.xy[0];
    const dy = b.xy[1] - a.xy[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 1e-18
      ? clamp(((xy[0] - a.xy[0]) * dx + (xy[1] - a.xy[1]) * dy) / l2, 0, 1)
      : 0;
    const px = a.xy[0] + t * dx;
    const py = a.xy[1] + t * dy;
    const d2 = (xy[0] - px) * (xy[0] - px) + (xy[1] - py) * (xy[1] - py);
    if (d2 < bestD2) {
      bestD2 = d2;
      bestS = a.s + t * (b.s - a.s);
    }
  }
  return bestS;
}

export function orientLoopUses(
  uses: { edge: string; sense: 'forward' | 'reversed' }[],
  curveOf: ReadonlyMap<string, Curve>,
  outward: Point,
): { edge: string; sense: 'forward' | 'reversed' }[] {
  return dot(loopVectorArea(uses.map(u => ({ curve: curveOf.get(u.edge)!, sense: u.sense }))), outward) >= 0
    ? uses
    : uses.slice().reverse().map(u => ({ edge: u.edge, sense: (flipSense(u.sense)) as 'forward' | 'reversed' }));
}

export function surfaceSenseForOutward(surf: Surface, outward: Point): 'forward' | 'reversed' {
  return dot(surfaceNormalAtCentre(surf), outward) >= 0 ? 'forward' : 'reversed';
}

export function findFaceByNameOrNormal(
  brep: Brep,
  targetName: string,
  targetNormal: Point,
  scaleMM: number,
  excludeId?: string,
): BrepFace | null {
  const byName = brep.faces.find(
    f => f.id !== excludeId && (f.name === targetName || f.id === targetName || stableFaceName(f) === targetName),
  );
  if (byName) return byName;
  let best: BrepFace | null = null;
  let bestDot = Math.cos((45 * Math.PI) / 180);
  for (const f of brep.faces) {
    if (f.id === excludeId) continue;
    try {
      const g = faceGeometry(f, scaleMM);
      if (g.kind === 'plane') {
        const d = dot(g.n, targetNormal);
        if (d > bestDot) {
          bestDot = d;
          best = f;
        }
      }
    } catch {
      // ignore
    }
  }
  return best;
}

export function collectFaceEdgeIdSet(
  face: BrepFace,
  loopById: ReadonlyMap<string, BrepLoop>,
  coedgeById: ReadonlyMap<string, BrepCoedge>,
): Set<string> {
  const set = new Set<string>();
  for (const lid of face.loops) {
    const lp = loopById.get(lid);
    if (!lp) continue;
    for (const cid of lp.coedges) {
      const co = coedgeById.get(cid);
      if (co) set.add(co.edge);
    }
  }
  return set;
}
