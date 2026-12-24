// Replace a planar face of a closed solid B-rep with an independent open surface sheet (`kind: 'sheet'`),
// extending or trimming adjacent side walls up to the target sheet (analytic curved or NURBS freeform)
// and sewing into a strict-valid closed manifold solid (#5296).
import { booleanAnalytic } from '../brep/analytic-boolean.js';
import { faceGeometry } from '../brep/boolean-geometry.js';
import { BrepError, checkBrep, type Brep, type BrepCoedge, type BrepEdge, type BrepFace, type BrepLoop } from '../brep/brep-core.js';
import { transformBrep } from '../brep/brep-transform.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import { extrudeProfileWithHoles } from '../brep/brep-sweep.js';
import { CadNumericPolicy, linearToleranceMM } from '../numeric-policy.js';
import type { Point, Surface } from '../types.js';
import type { ProfileSegmentInput } from './extruded-profile-solid.js';
import { splitSolidWithSheet } from './split-by-tool.js';

export interface ReplaceFaceWithSheetOptions {
  readonly id?: string;
}

type XY = readonly [number, number];

function dot3(a: Point, b: Point): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function sub3(a: Point, b: Point): Point {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function cross3(a: Point, b: Point): Point {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function unit3(v: Point): Point | null {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : null;
}

function buildOrthonormalBasis(normal: Point): { readonly eX: Point; readonly eY: Point; readonly n: Point } {
  const n = unit3(normal);
  if (!n) throw new BrepError('GEOMETRY', 'Replace face: replaced planar face has degenerate normal.');
  const ref: Point = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const eX = unit3(cross3(ref, n));
  if (!eX) throw new BrepError('GEOMETRY', 'Replace face: could not build planar face basis.');
  const eY = unit3(cross3(n, eX));
  if (!eY) throw new BrepError('GEOMETRY', 'Replace face: could not build planar face basis.');
  return { eX, eY, n };
}

function signedArea2D(pts: readonly XY[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return 0.5 * a;
}

/** Extract exact 2D profile segments and witness points from a planar B-rep face loop. */
function extractLoop2D(
  loop: BrepLoop,
  coedges: ReadonlyMap<string, BrepCoedge>,
  edges: ReadonlyMap<string, BrepEdge>,
  vertices: ReadonlyMap<string, Point>,
  origin: Point,
  eX: Point,
  eY: Point,
): { readonly segments: ProfileSegmentInput[]; readonly poly2D: XY[]; readonly witnesses3D: Point[] } {
  const to2D = (p: Point): [number, number] => {
    const d = sub3(p, origin);
    return [dot3(d, eX), dot3(d, eY)];
  };
  const segments: ProfileSegmentInput[] = [];
  const poly2D: XY[] = [];
  const witnesses3D: Point[] = [];

  for (const cid of loop.coedges) {
    const ce = coedges.get(cid);
    const ed = ce ? edges.get(ce.edge) : undefined;
    if (!ce || !ed) throw new BrepError('GEOMETRY', 'Replace face: broken loop coedge topology on replaced face.');
    const vStart = vertices.get(ce.sense === 'forward' ? ed.vertices[0] : ed.vertices[1]);
    const vEnd = vertices.get(ce.sense === 'forward' ? ed.vertices[1] : ed.vertices[0]);
    if (!vStart || !vEnd) throw new BrepError('GEOMETRY', 'Replace face: missing vertex on replaced face.');
    witnesses3D.push(vStart);

    const [t0, t1] = curveDomain(ed.curve);
    const pMid = evaluateCurve(ed.curve, 0.5 * (t0 + t1));
    witnesses3D.push(pMid);

    if (ed.curve.degree === 1 && ed.curve.controlPoints.length === 2) {
      const s2 = to2D(vStart);
      segments.push({ kind: 'line', start: s2 });
      poly2D.push(s2);
    } else {
      // Check if the edge is an exact circular arc in the face plane (3-pt circumcircle test).
      const pA = vStart;
      const pB = pMid;
      const pC = vEnd;
      const a2 = to2D(pA), b2 = to2D(pB), c2 = to2D(pC);
      const det = 2 * (a2[0] * (b2[1] - c2[1]) + b2[0] * (c2[1] - a2[1]) + c2[0] * (a2[1] - b2[1]));
      let emittedArc = false;
      if (Math.abs(det) > 1e-10) {
        const sA = a2[0] * a2[0] + a2[1] * a2[1];
        const sB = b2[0] * b2[0] + b2[1] * b2[1];
        const sC = c2[0] * c2[0] + c2[1] * c2[1];
        const cx = (sA * (b2[1] - c2[1]) + sB * (c2[1] - a2[1]) + sC * (a2[1] - b2[1])) / det;
        const cy = (sA * (c2[0] - b2[0]) + sB * (a2[0] - c2[0]) + sC * (b2[0] - a2[0])) / det;
        const r = Math.hypot(a2[0] - cx, a2[1] - cy);
        if (Number.isFinite(r) && r > 1e-5) {
          // Verify quarter samples lie on circle (cx, cy, r)
          const q1 = to2D(evaluateCurve(ed.curve, t0 + 0.25 * (t1 - t0)));
          const q3 = to2D(evaluateCurve(ed.curve, t0 + 0.75 * (t1 - t0)));
          const err1 = Math.abs(Math.hypot(q1[0] - cx, q1[1] - cy) - r);
          const err3 = Math.abs(Math.hypot(q3[0] - cx, q3[1] - cy) - r);
          if (err1 <= 1e-4 * Math.max(1, r) && err3 <= 1e-4 * Math.max(1, r)) {
            const cross2 = (b2[0] - a2[0]) * (c2[1] - a2[1]) - (b2[1] - a2[1]) * (c2[0] - a2[0]);
            const direction: 'ccw' | 'cw' = cross2 >= 0 ? 'ccw' : 'cw';
            segments.push({ kind: 'arc', start: a2, center: [cx, cy], direction });
            // Sample intermediate points for 2D polygon area/coverage checks
            const steps = 8;
            for (let k = 0; k < steps; k++) {
              const frac = ce.sense === 'forward' ? k / steps : 1 - k / steps;
              const p = evaluateCurve(ed.curve, t0 + frac * (t1 - t0));
              poly2D.push(to2D(p));
              if (k > 0) witnesses3D.push(p);
            }
            emittedArc = true;
          }
        }
      }
      if (!emittedArc) {
        const steps = 16;
        for (let k = 0; k < steps; k++) {
          const frac = ce.sense === 'forward' ? k / steps : 1 - k / steps;
          const p = evaluateCurve(ed.curve, t0 + frac * (t1 - t0));
          const p2 = to2D(p);
          segments.push({ kind: 'line', start: p2 });
          poly2D.push(p2);
          if (k > 0) witnesses3D.push(p);
        }
      }
    }
  }
  return { segments, poly2D, witnesses3D };
}

function reverseSegments2D(segments: readonly ProfileSegmentInput[]): ProfileSegmentInput[] {
  const n = segments.length;
  const out: ProfileSegmentInput[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const seg = segments[i];
    const nextSeg = segments[(i + 1) % n];
    if (seg.kind === 'line') {
      out.push({ kind: 'line', start: [nextSeg.start[0], nextSeg.start[1]] });
    } else if (seg.kind === 'arc') {
      out.push({
        kind: 'arc',
        start: [nextSeg.start[0], nextSeg.start[1]],
        center: [seg.center[0], seg.center[1]],
        direction: seg.direction === 'ccw' ? 'cw' : 'ccw',
      });
    } else {
      out.push(seg);
    }
  }
  return out;
}

interface SheetSurfaceGrid {
  readonly surface: Surface;
  readonly u0: number;
  readonly u1: number;
  readonly v0: number;
  readonly v1: number;
  readonly nU: number;
  readonly nV: number;
  readonly pts: Point[];
}

function buildSheetGrids(sheetBrep: Brep): SheetSurfaceGrid[] {
  const grids: SheetSurfaceGrid[] = [];
  for (const f of sheetBrep.faces) {
    if (f.surface.kind !== 'surface') continue;
    const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(f.surface);
    const nU = 16, nV = 16;
    const pts: Point[] = [];
    for (let iu = 0; iu <= nU; iu++) {
      const u = u0 + ((u1 - u0) * iu) / nU;
      for (let iv = 0; iv <= nV; iv++) {
        const v = v0 + ((v1 - v0) * iv) / nV;
        pts.push(evaluateSurface(f.surface, u, v));
      }
    }
    grids.push({ surface: f.surface, u0, u1, v0, v1, nU, nV, pts });
  }
  return grids;
}

/**
 * Intersect the infinite line `L(w) = p + w * n` with a NURBS surface face of `sheetBrep`
 * by coarse grid seed + 2D Newton-Raphson solving `(S(u,v) - p) · eX = 0, (S(u,v) - p) · eY = 0`.
 * Returns the axial coordinate `w = (S(u,v) - p) · n` if a valid hit lies within the surface domain.
 */
function intersectLineWithSheet(
  p: Point,
  eX: Point,
  eY: Point,
  n: Point,
  grids: readonly SheetSurfaceGrid[],
  tol: number,
): number | null {
  let bestHitW: number | null = null;
  let bestAbsW = Infinity;

  for (const g of grids) {
    // 1. Find best grid seed minimizing perpendicular distance to the ray line.
    let bestIu = 0, bestIv = 0, bestD2 = Infinity;
    for (let iu = 0; iu <= g.nU; iu++) {
      for (let iv = 0; iv <= g.nV; iv++) {
        const sp = g.pts[iu * (g.nV + 1) + iv];
        const d = sub3(sp, p);
        const fx = dot3(d, eX), fy = dot3(d, eY);
        const d2 = fx * fx + fy * fy;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIu = iu;
          bestIv = iv;
        }
      }
    }

    // 2. Refine with 2D Newton-Raphson clamped to [u0, u1] x [v0, v1].
    const uSpan = g.u1 - g.u0, vSpan = g.v1 - g.v0;
    const nudgeKnot = (val: number, lo: number, hi: number, span: number) => {
      const frac = (val - lo) / span;
      if (Math.abs(frac - 0.5) < 1e-7 || Math.abs(frac - 0.25) < 1e-7 || Math.abs(frac - 0.75) < 1e-7) {
        return Math.min(hi - 1e-7 * span, val + 1e-5 * span);
      }
      return val;
    };
    let u = nudgeKnot(g.u0 + (uSpan * bestIu) / g.nU, g.u0, g.u1, uSpan);
    let v = nudgeKnot(g.v0 + (vSpan * bestIv) / g.nV, g.v0, g.v1, vSpan);
    let converged = false;
    let hitPoint: Point | null = null;

    for (let iter = 0; iter < 16; iter++) {
      let d1;
      try {
        d1 = evaluateSurfaceD1(g.surface, u, v);
      } catch {
        u = Math.min(g.u1 - 1e-7 * uSpan, Math.max(g.u0 + 1e-7 * uSpan, u + 1e-4 * uSpan));
        v = Math.min(g.v1 - 1e-7 * vSpan, Math.max(g.v0 + 1e-7 * vSpan, v + 1e-4 * vSpan));
        d1 = evaluateSurfaceD1(g.surface, u, v);
      }
      const d = sub3(d1.point, p);
      const fx = dot3(d, eX);
      const fy = dot3(d, eY);
      const err = Math.hypot(fx, fy);
      if (err <= tol) {
        converged = true;
        hitPoint = d1.point;
        break;
      }
      const j00 = dot3(d1.du, eX), j01 = dot3(d1.dv, eX);
      const j10 = dot3(d1.du, eY), j11 = dot3(d1.dv, eY);
      const det = j00 * j11 - j01 * j10;
      if (!Number.isFinite(det) || Math.abs(det) < 1e-14) break;
      const du = -(j11 * fx - j01 * fy) / det;
      const dv = -(-j10 * fx + j00 * fy) / det;
      const uNext = Math.max(g.u0, Math.min(g.u1, u + du));
      const vNext = Math.max(g.v0, Math.min(g.v1, v + dv));
      if (Math.abs(uNext - u) < 1e-13 && Math.abs(vNext - v) < 1e-13) {
        const dFinal = sub3(evaluateSurface(g.surface, uNext, vNext), p);
        if (Math.hypot(dot3(dFinal, eX), dot3(dFinal, eY)) <= tol) {
          converged = true;
          hitPoint = evaluateSurface(g.surface, uNext, vNext);
        }
        break;
      }
      u = uNext;
      v = vNext;
    }

    if (converged && hitPoint) {
      const w = dot3(sub3(hitPoint, p), n);
      if (Math.abs(w) < bestAbsW) {
        bestAbsW = Math.abs(w);
        bestHitW = w;
      }
    }
  }
  return bestHitW;
}

/**
 * Replace a planar face of a closed solid B-rep with an independent open surface sheet (`kind: 'sheet'`).
 * Extends or trims the solid's adjacent walls up to the target sheet and returns a strict-valid closed solid.
 */
export function replaceFaceWithSheet(
  brep: Brep,
  faceName: string,
  sheetBrep: Brep,
  options: ReplaceFaceWithSheetOptions = {},
): Brep {
  const id = options.id ?? 'replace_face_sheet';
  if (!brep || brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
    throw new BrepError('INPUT', 'Replace face: target must be one closed solid B-rep.');
  }
  if (!sheetBrep || sheetBrep.bodies.length !== 1 || sheetBrep.bodies[0].kind !== 'sheet' || sheetBrep.faces.length < 1) {
    throw new BrepError('INPUT', 'Replace face: reference target must be one nonempty open surface sheet.');
  }
  if (typeof faceName !== 'string' || !faceName.trim()) {
    throw new BrepError('INPUT', 'Replace face: a non-empty face name is required.');
  }
  const matched = brep.faces.filter(f => f.name === faceName || f.id === faceName);
  if (matched.length !== 1) {
    throw new BrepError('INPUT', `Replace face: face "${faceName}" is missing or ambiguous on the target solid.`);
  }
  const targetFace: BrepFace = matched[0];
  const geom = faceGeometry(targetFace);
  if (geom.kind !== 'plane') {
    throw new BrepError('GEOMETRY', `Replace face: replaced face "${faceName}" must be planar (got ${geom.kind}).`);
  }

  const outwardNormal: Point = [geom.n[0], geom.n[1], geom.n[2]];
  const origin: Point = [geom.o[0], geom.o[1], geom.o[2]];
  const { eX, eY, n } = buildOrthonormalBasis(outwardNormal);

  // Extract outer + inner loops of the replaced planar face in its local (eX, eY) frame.
  const loopMap = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeMap = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeMap = new Map(brep.edges.map(e => [e.id, e]));
  const vertMap = new Map(brep.vertices.map(v => [v.id, v.point]));

  let outerSegs: ProfileSegmentInput[] | null = null;
  const holeSegs: ProfileSegmentInput[][] = [];
  const witnesses3D: Point[] = [];

  for (const lid of targetFace.loops) {
    const lp = loopMap.get(lid);
    if (!lp) continue;
    const extracted = extractLoop2D(lp, coedgeMap, edgeMap, vertMap, origin, eX, eY);
    witnesses3D.push(...extracted.witnesses3D);
    const area = signedArea2D(extracted.poly2D);
    if (lp.kind === 'outer') {
      outerSegs = area >= 0 ? extracted.segments : reverseSegments2D(extracted.segments);
    } else {
      holeSegs.push(area <= 0 ? extracted.segments : reverseSegments2D(extracted.segments));
    }
  }
  if (!outerSegs || outerSegs.length < 1 || witnesses3D.length < 3) {
    throw new BrepError('GEOMETRY', 'Replace face: could not extract boundary loops of the replaced planar face.');
  }

  // Compute solid extent along outward normal n (origin is on replaced face => wFace = 0).
  let wSolidMin = Infinity;
  let maxCoord = 1;
  for (const v of brep.vertices) {
    const w = dot3(sub3(v.point, origin), n);
    if (w < wSolidMin) wSolidMin = w;
    maxCoord = Math.max(maxCoord, Math.abs(v.point[0]), Math.abs(v.point[1]), Math.abs(v.point[2]));
  }
  if (!Number.isFinite(wSolidMin) || !(wSolidMin < -1e-6)) {
    throw new BrepError('GEOMETRY', 'Replace face: solid has degenerate thickness opposite the replaced face.');
  }

  // Build sheet surface grids & verify every footprint witness ray intersects the open surface sheet.
  const grids = buildSheetGrids(sheetBrep);
  if (grids.length === 0) {
    throw new BrepError('INPUT', 'Replace face: target open surface sheet has no NURBS/analytic surface faces.');
  }
  const linearTol = Math.max(1e-3, linearToleranceMM(maxCoord) * 10);
  const hitTol = Math.max(1e-3, 1e-4 * maxCoord);
  let minHitW = Infinity;
  let maxHitW = -Infinity;
  for (const wPt of witnesses3D) {
    const w = intersectLineWithSheet(wPt, eX, eY, n, grids, hitTol);
    if (w === null) {
      throw new BrepError(
        'GEOMETRY',
        'Replace face: target open surface sheet does not completely cover the replaced face footprint.',
      );
    }
    if (w < minHitW) minHitW = w;
    if (w > maxHitW) maxHitW = w;
  }

  // Ensure the target sheet does not cross or collapse onto the opposite side of the solid.
  if (!(minHitW > wSolidMin + linearTol)) {
    throw new BrepError(
      'GEOMETRY',
      'Replace face: target open surface sheet reaches or crosses the opposite side of the solid.',
    );
  }

  // Compute max sheet extent along n over all sheet samples to ensure the extended solid fully crosses the sheet.
  let wSheetMax = maxHitW;
  for (const g of grids) {
    for (const sp of g.pts) {
      const w = dot3(sub3(sp, origin), n);
      if (w > wSheetMax) wSheetMax = w;
    }
  }
  if (Math.abs(wSheetMax) > CadNumericPolicy.coordinateAbs) {
    throw new BrepError('GEOMETRY', 'Replace face: target open surface sheet exceeds modeling coordinate range.');
  }

  // Extend the solid past wSheetMax + margin when any part of the sheet rises above (or near) the replaced face.
  const solidThickness = -wSolidMin;
  const margin = Math.max(5, 0.25 * Math.max(10, solidThickness));
  let workingSolid: Brep = brep;
  if (wSheetMax + margin > -linearTol) {
    const overlap = Math.min(0.5, 0.25 * solidThickness);
    const extHeight = Math.max(margin, wSheetMax + margin) + overlap;
    const localExt = extrudeProfileWithHoles({
      id: `${id}_ext`,
      outer: outerSegs,
      ...(holeSegs.length ? { holes: holeSegs } : {}),
      from: -overlap,
      height: extHeight,
    });
    const worldExt = transformBrep(localExt, {
      matrix: [
        eX[0], eY[0], n[0],
        eX[1], eY[1], n[1],
        eX[2], eY[2], n[2],
      ],
      offset: origin,
    });
    workingSolid = booleanAnalytic(brep, worldExt, 'union', { id: `${id}_union` });
    const extCheck = checkBrep(workingSolid, { strict: true });
    if (!extCheck.valid || workingSolid.bodies.length !== 1 || workingSolid.bodies[0].kind !== 'solid') {
      throw new BrepError('GEOMETRY', `Replace face: extending solid up to target sheet failed: ${extCheck.issues.join('; ')}`);
    }
  }

  // Split the extended solid with the open surface sheet and select the piece retaining the opposite solid base.
  const split = splitSolidWithSheet(workingSolid, sheetBrep, { outputSide: 'both', id });
  if (split.pieces.length < 2) {
    throw new BrepError(
      'GEOMETRY',
      'Replace face: target open surface sheet did not cleanly partition the extended solid.',
    );
  }

  let kept: Brep | null = null;
  let bestBaseDiff = Infinity;
  for (const piece of split.pieces) {
    if (piece.bodies.length !== 1 || piece.bodies[0].kind !== 'solid') continue;
    let pieceMinW = Infinity;
    for (const v of piece.vertices) {
      const w = dot3(sub3(v.point, origin), n);
      if (w < pieceMinW) pieceMinW = w;
    }
    const baseDiff = Math.abs(pieceMinW - wSolidMin);
    if (baseDiff < bestBaseDiff) {
      bestBaseDiff = baseDiff;
      kept = piece;
    }
  }

  if (!kept) {
    throw new BrepError('GEOMETRY', 'Replace face: could not identify the retained solid body after sheet trim.');
  }

  const finalCheck = checkBrep(kept, { strict: true });
  if (!finalCheck.valid || kept.bodies.length !== 1 || kept.bodies[0].kind !== 'solid') {
    throw new BrepError('GEOMETRY', `Replace face: resulting solid failed strict B-rep check: ${finalCheck.issues.join('; ')}`);
  }
  const vol = brepMassProperties(kept, 1).volume;
  if (!Number.isFinite(vol) || !(vol > 0)) {
    throw new BrepError('GEOMETRY', 'Replace face: resulting solid has non-positive volume.');
  }

  return kept;
}
