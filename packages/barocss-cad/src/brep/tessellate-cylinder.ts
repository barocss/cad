import { BrepError, type Brep } from './brep-core.js';
import { evaluateCurve, surfaceDomain, surfaceEvaluator } from '../core/math.js';
import type { Curve, Point, Surface, XY } from '../types.js';
import { add as add3, cross, dot, scale as scale3, sub, unit } from '../core/vec3.js';
import { matchesPolygonBoundary, requestMultiRingCrossingChordSplits, turn } from './brep-planar-boundary.js';
import { hasDisjointSimpleRings, triangulatePolygon } from './polygon-triangulate.js';
import { circleOf, createEdgeAdjacency, edgeKey, type FaceParameters, type NativeMeshPreparationGuard } from './tessellate-edges.js';
import { eliminatePlanarCollinearSlivers } from './tessellate-planar-ruled.js';

/** sameU: one tolerance for "the same θ column" in the sample pre-pass and in the cells. */
export interface CylinderFrame { c: Point; a: Point; e1: Point; e2: Point; r: number; ref: number; outwardRadial: boolean; sameU: number; uv(p: Point): XY; at(u: number, v: number): Point }

/** Check all base span coefficients before using radial normals on a ruled face. */
export function hasCircularBase(surface: Surface, { c, a, r }: CylinderFrame): boolean {
  const points = surface.controlPoints.map(row => sub(row[0], c)), knots = surface.knotsU;
  const tolerance = 1e-9 * Math.max(1, r);
  for (let i = 0; i + 2 < points.length; i += 2) {
    // Consecutive clamped quadratic spans meet at a doubled knot. Their end poles are on the
    // circle; each middle pole is the intersection of the tangents with weight cos(half angle).
    if (i > 0 && knots[i + 1] !== knots[i + 2]) return false;
    const [start, middle, end] = [points[i], points[i + 1], points[i + 2]];
    if (![start, end].every(p => Math.abs(dot(p, a)) <= tolerance && Math.abs(Math.hypot(...p) - r) <= tolerance)) return false;
    const sum = add3(start, end), weight = surface.weights[i + 1][0];
    if (Math.abs(Math.hypot(...sum) - 2 * r * weight) > tolerance) return false;
    if (Math.hypot(...sub(middle, scale3(sum, 0.5 / (weight * weight)))) > tolerance) return false;
  }
  return true;
}

export function cylinderDifferential(frame: CylinderFrame): NonNullable<FaceParameters['analytic']> {
  const radial = (p: Point) => { const q = sub(p, frame.c), x = dot(q, frame.e1), y = dot(q, frame.e2), r2 = x * x + y * y; if (!(r2 > 0 && Number.isFinite(r2))) throw new RangeError('Cylinder projection is singular'); return { x, y, r2 }; };
  const finite = (q: XY): XY => { if (!q.every(Number.isFinite)) throw new RangeError('Cylinder projection is not finite'); return q; };
  return {
    partials: u => { const t = u / frame.r; return [[-Math.sin(t) * frame.e1[0] + Math.cos(t) * frame.e2[0], -Math.sin(t) * frame.e1[1] + Math.cos(t) * frame.e2[1], -Math.sin(t) * frame.e1[2] + Math.cos(t) * frame.e2[2]], frame.a]; },
    project: (p, seed) => { radial(p); const q = frame.uv(p), turn = 2 * Math.PI * frame.r; return finite([q[0] + turn * Math.round((seed[0] - q[0]) / turn), q[1]]); },
    projectDerivative: (p, d) => { const { x, y, r2 } = radial(p); return finite([frame.r * (x * dot(d, frame.e2) - y * dot(d, frame.e1)) / r2, dot(d, frame.a)]); },
  };
}
/** A surface that extrudes a circular arc along its axis, with (U, V) = (r·θ unwrapped about the face centre, height). */
export function cylinderFrame(S: Surface): CylinderFrame | null {
  if (S.degreeV !== 1 || S.controlPoints[0]?.length !== 2) return null;
  const base: Curve = { kind: 'curve', id: 'base', degree: S.degreeU, knots: S.knotsU, controlPoints: S.controlPoints.map(r => r[0]), weights: S.weights.map(w => w[0]) };
  const circle = circleOf(base); if (!circle) return null;
  const axis = sub(S.controlPoints[0][1], S.controlPoints[0][0]), size = Math.max(1, circle.r, Math.hypot(...axis));
  // An extrusion only when every row moves by the same vector (a loft between circles is not one).
  if (!S.controlPoints.every((r, i) => Math.hypot(...sub(sub(r[1], r[0]), axis)) <= 1e-9 * size && S.weights[i][0] === S.weights[i][1])) return null;
  const big = [0, 1, 2].reduce((m, i) => Math.abs(axis[i]) > Math.abs(axis[m]) ? i : m, 0), a = unit(axis[big] > 0 ? axis : [-axis[0], -axis[1], -axis[2]]);
  if (Math.abs(Math.abs(dot(cross(circle.e1, circle.e2), a)) - 1) > 1e-9) return null;
  // θ counter-clockwise about a (e1 × e2 = a): then (U, V) is right-handed about the radial, which the winding
  // relies on. (The arc may turn either way about a, and a's sign follows its largest component, which flips
  // with rounding for an axis at 45°.)
  const e1 = circle.e1, e2: Point = dot(cross(circle.e1, circle.e2), a) > 0 ? circle.e2 : [-circle.e2[0], -circle.e2[1], -circle.e2[2]], c = circle.c, r = circle.r;
  const u0 = S.knotsU[0], u1 = S.knotsU[S.knotsU.length - 1];
  const mid = evaluateSurfaceLocal(S, (u0 + u1) / 2, 0.5), d = sub(mid, c), ref = Math.atan2(dot(d, e2), dot(d, e1));
  const radial = unit(sub(d, [a[0] * dot(d, a), a[1] * dot(d, a), a[2] * dot(d, a)]));
  const du = evaluateSurfaceLocal(S, (u0 + u1) / 2 + 1e-6 * (u1 - u0), 0.5), dv = evaluateSurfaceLocal(S, (u0 + u1) / 2, 0.5 + 1e-6);
  const nParam = cross(sub(du, mid), sub(dv, mid));
  const wrap = (x: number) => ((x + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  return { c, a, e1, e2, r, ref, outwardRadial: dot(nParam, radial) > 0, sameU: 1e-11 * Math.max(1, r),
    uv: p => { const q = sub(p, c); return [r * (ref + wrap(Math.atan2(dot(q, e2), dot(q, e1)) - ref)), dot(q, a)]; },
    at: (u, v) => { const t = u / r; return [c[0] + a[0] * v + r * (Math.cos(t) * e1[0] + Math.sin(t) * e2[0]), c[1] + a[1] * v + r * (Math.cos(t) * e1[1] + Math.sin(t) * e2[1]), c[2] + a[2] * v + r * (Math.cos(t) * e1[2] + Math.sin(t) * e2[2])]; } };
}
function evaluateSurfaceLocal(S: Surface, u: number, v: number): Point {
  // Linear in v over [0, 1] knots: blend the two rows of the u-curve.
  const row = (k: 0 | 1): Curve => ({ kind: 'curve', id: 'row', degree: S.degreeU, knots: S.knotsU, controlPoints: S.controlPoints.map(r => r[k]), weights: S.weights.map(w => w[k]) });
  const p = evaluateCurve(row(0), u), q = evaluateCurve(row(1), u), [v0, v1] = [S.knotsV[0], S.knotsV[S.knotsV.length - 1]], t = (v - v0) / (v1 - v0);
  return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
}
/**
 * A trimmed cylinder face: its loops (the shared edge samples) triangulated in (r·θ, height), then
 * every interior edge spanning more than one angular step is bisected (with both triangles beside
 * it, so the mesh stays conforming). Boundary edges are never split: the face meets its neighbours
 * exactly at the shared edge samples.
 */
/** Whether the boundary a → m → b turns by less than 45° at m (in space). */
function smoothAt(a: Point, m: Point, b: Point): boolean {
  const ux = m[0] - a[0], uy = m[1] - a[1], uz = m[2] - a[2], vx = b[0] - m[0], vy = b[1] - m[1], vz = b[2] - m[2];
  const d = ux * vx + uy * vy + uz * vz;
  return d > 0 && d * d > 0.5 * (ux * ux + uy * uy + uz * uz) * (vx * vx + vy * vy + vz * vz);
}
/** Whether a triangle's three corners lie on one smooth run of the boundary (`runs`: each point's runs, two at most). */
function onOneRun(runs: readonly (readonly number[])[], a: number, b: number, c: number): boolean {
  const ra = runs[a], rb = runs[b], rc = runs[c];
  if (!ra || !rb || !rc) return false;
  for (const r of ra) if (rb.includes(r) && rc.includes(r)) return true;
  return false;
}
/**
 * Triangles of a curved face whose corners all lie on one smooth run of its boundary, turned over with their neighbours
 * while that leaves fewer of them (each flip a convex quadrilateral in `uv`, the triangles' counter-clockwise domain).
 */
function unfoldRunTriangles(tris: [number, number, number][], uv: readonly XY[], runs: readonly (readonly number[])[], capacity?: NativeMeshPreparationGuard, faceId = ''): void {
  const owner = new Map<number, number>();
  for (let t = 0; t < tris.length; t++) for (let e = 0; e < 3; e++) { capacity?.check('unfold-entries', faceId, owner.size + 1); owner.set(tris[t][e] * 1e7 + tris[t][(e + 1) % 3], t); }
  for (let pass = 0, flipped = true; flipped && pass < 50; pass++) {
    flipped = false;
    for (let t = 0; t < tris.length; t++) {
      if (!onOneRun(runs, tris[t][0], tris[t][1], tris[t][2])) continue;
      for (let e = 0; e < 3; e++) {
        const tri = tris[t], a = tri[e], b = tri[(e + 1) % 3], c = tri[(e + 2) % 3], s = owner.get(b * 1e7 + a);
        if (s === undefined || s === t) continue;
        const o = tris[s], w = o[0] !== a && o[0] !== b ? o[0] : o[1] !== a && o[1] !== b ? o[1] : o[2];
        if (!(turn(uv[a], uv[w], uv[c]) > 0 && turn(uv[w], uv[b], uv[c]) > 0)) continue;
        const before = 1 + (onOneRun(runs, o[0], o[1], o[2]) ? 1 : 0), after = (onOneRun(runs, a, w, c) ? 1 : 0) + (onOneRun(runs, w, b, c) ? 1 : 0);
        if (after >= before) continue;
        for (const q of [tri, o]) for (let f = 0; f < 3; f++) owner.delete(q[f] * 1e7 + q[(f + 1) % 3]);
        tris[t] = [a, w, c]; tris[s] = [w, b, c];
        for (let f = 0; f < 3; f++) { capacity?.check('unfold-entries', faceId, owner.size + 2); owner.set(tris[t][f] * 1e7 + tris[t][(f + 1) % 3], t); owner.set(tris[s][f] * 1e7 + tris[s][(f + 1) % 3], s); }
        flipped = true; break;
      }
    }
  }
}
function pointInRing2D(p: XY, ring: readonly XY[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
}

export function cylinderTriangles(face: Brep['faces'][number], frame0: CylinderFrame, parts: { points: Point[]; seam: boolean }[][], step: number, capacity?: NativeMeshPreparationGuard): { pts: Point[]; tris: [number, number, number][]; uv: XY[] } | { crossingRings: XY[][] } {
  if (capacity) { let count = 0; for (const r of parts) for (const c of r) count += c.points.length; capacity.check('boundary', face.id, count); capacity.check('face-points', face.id, count); }
  const rings = parts.map(r => r.flatMap(c => c.points)), pts: Point[] = rings.flat(), outward = frame0.outwardRadial === (face.sense === 'forward');
  // A full-turn wall: its domain is centred opposite the seam; the seam going up lies on the right
  // when loops run counter-clockwise in (U, V) (outward radial), and points on the domain's edges take
  // the side of their neighbours along their coedge.
  let frame = frame0, uv: XY[];
  if (parts.some(r => r.some(c => c.seam))) {
    const p0 = parts.flat().find(c => c.seam)!.points[0], d = sub(p0, frame0.c), ref = Math.atan2(dot(d, frame0.e2), dot(d, frame0.e1)) + Math.PI, r = frame0.r;
    const wrap = (x: number) => ((x + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    frame = { ...frame0, ref, uv: p => { const q = sub(p, frame0.c); return [r * (ref + wrap(Math.atan2(dot(q, frame0.e2), dot(q, frame0.e1)) - ref)), dot(q, frame0.a)]; } };
    const lo = r * (ref - Math.PI), hi = r * (ref + Math.PI), edge = (u: number) => Math.abs(u - lo) < 1e-9 * r || Math.abs(u - hi) < 1e-9 * r;
    uv = parts.flatMap(ring => ring.flatMap((c, ci) => {
      const local = c.points.map(p => frame.uv(p));
      if (c.seam) {
        const next = ring[(ci + 1) % ring.length].points[0], up = frame.uv(next)[1] > local[0][1], right = up === outward;
        return local.map(([, v]) => [right ? hi : lo, v] as XY);
      }
      return local.map((q, i) => {
        if (!edge(q[0])) return q;
        const n = local.find((x, j) => j !== i && !edge(x[0])) ?? frame.uv(ring[(ci + 1) % ring.length].points[0]);
        return [Math.abs(n[0] - lo) < Math.abs(n[0] - hi) ? lo : hi, q[1]] as XY;
      });
    }));
  } else {
    // Lift each seam-free loop continuously onto the cylinder's universal cover (r·θ, v) so loops
    // spanning up to 359.999° (e.g. near-tangent unequal cylinders) never get sliced by a ±π branch cut (#4386).
    const TAU_C = 2 * Math.PI;
    const wrapPi = (x: number) => ((x + Math.PI) % TAU_C + TAU_C) % TAU_C - Math.PI;
    const rawTheta = (p: Point): number => {
      const q = sub(p, frame0.c);
      return Math.atan2(dot(q, frame0.e2), dot(q, frame0.e1));
    };
    const r = frame0.r;
    const unwrappedRings: XY[][] = [];
    let outerCenterTheta = frame0.ref;
    for (let ri = 0; ri < rings.length; ri++) {
      const ring = rings[ri];
      if (ring.length === 0) { unwrappedRings.push([]); continue; }
      const thetas: number[] = new Array(ring.length);
      let th = rawTheta(ring[0]);
      if (ri > 0) {
        th = outerCenterTheta + wrapPi(th - outerCenterTheta);
      }
      thetas[0] = th;
      let minTh = th, maxTh = th;
      for (let i = 1; i < ring.length; i++) {
        const raw = rawTheta(ring[i]);
        // Snap by an exact integer turn instead of accumulating (th + wrapPi(raw - th)),
        // so revisiting a shared 3D vertex (e.g. a figure-8 pinch) yields bit-identical U.
        th = raw + TAU_C * Math.round((th - raw) / TAU_C);
        thetas[i] = th;
        if (th < minTh) minTh = th;
        if (th > maxTh) maxTh = th;
      }
      const closeStep = wrapPi(rawTheta(ring[0]) - th);
      const netTurn = (th + closeStep) - thetas[0];
      if (Math.abs(netTurn) < Math.PI) {
        if (ri === 0) {
          // Use the geometric angular midpoint of the outer loop's span rather than a vertex-density-biased
          // mean so holes near the far end of a >180° cylindrical face are not wrapped into the wrong ±2π period (#5037).
          outerCenterTheta = 0.5 * (minTh + maxTh);
          unwrappedRings.push(ring.map((p, i) => [r * thetas[i], dot(sub(p, frame0.c), frame0.a)] as XY));
        } else {
          const ringMid = 0.5 * (minTh + maxTh);
          const baseShift = TAU_C * Math.round((outerCenterTheta - ringMid) / TAU_C);
          if (baseShift !== 0) for (let i = 0; i < thetas.length; i++) thetas[i] += baseShift;
          let ringUV: XY[] = ring.map((p, i) => [r * thetas[i], dot(sub(p, frame0.c), frame0.a)] as XY);
          const outerRing = unwrappedRings[0];
          if (outerRing && outerRing.length >= 3) {
            const countInside = (uShift: number): number => {
              let count = 0;
              for (let i = 0; i < ringUV.length; i++) {
                if (pointInRing2D([ringUV[i][0] + uShift, ringUV[i][1]], outerRing)) count++;
              }
              return count;
            };
            let bestK = 0;
            let bestCount = countInside(0);
            if (bestCount < ringUV.length) {
              const periodU = r * TAU_C;
              for (const k of [-1, 1, -2, 2]) {
                const c = countInside(k * periodU);
                if (c > bestCount) {
                  bestCount = c;
                  bestK = k;
                  if (bestCount === ringUV.length) break;
                }
              }
              if (bestK !== 0) {
                const du = bestK * periodU;
                ringUV = ringUV.map(([u, v]) => [u + du, v] as XY);
              }
            }
          }
          unwrappedRings.push(ringUV);
        }
      } else {
        // Non-zero winding loop without explicit seam: fall back to default chart.
        unwrappedRings.push(ring.map(p => frame0.uv(p)));
      }
    }
    uv = unwrappedRings.flat();
  }
  // Rings run counter-clockwise about the outward normal; in (U, V) that is counter-clockwise when the
  // outward normal is radial. Otherwise mirror U for the triangulation.
  let area = 0; const outerN = rings[0].length;
  for (let i = 0; i < outerN; i++) { const a = uv[i], b = uv[(i + 1) % outerN]; area += a[0] * b[1] - b[0] * a[1]; }
  const flip = area < 0, flat = (q: XY): XY => flip ? [-q[0], q[1]] : q;
  // Ears narrowest in U first: a zipper of strips across the face, not slivers spanning its width (and
  // samples along a straight run are never convex ears, so no zero-area triangles).
  let off = 0; const ringsUV = rings.map(r => { const out = uv.slice(off, off + r.length).map(flat); off += r.length; return out; });
  const uWidth = (a: XY, b: XY, c: XY) => Math.max(a[0], b[0], c[0]) - Math.min(a[0], b[0], c[0]);
  let rawTris: [number, number, number][] | null;
  try {
    rawTris = triangulatePolygon(ringsUV[0], ringsUV.slice(1), uWidth, false, capacity, face.id);
  } catch (e) {
    if (e instanceof BrepError && e.code === 'GEOMETRY' && e.message.includes('hole is not inside')) {
      return { crossingRings: ringsUV };
    }
    throw e;
  }
  if (!rawTris) {
    return { crossingRings: ringsUV };
  }
  const tris = rawTris.map(t => [...t] as [number, number, number]);
  // (A triangle whose corners all lie on one smooth run of the boundary (turning under 45° at each point, in space) has
  // no point off it: where the run is planar — a plane's cut, in one edge or several — the triangle lies in that plane,
  // and the planar neighbour, whose own triangles they are, takes the same ones: the mesh has them twice, their chords
  // four times. They are turned over towards the face's own points: L4 fuzz 5, the notch tees, D193. A corner's ear
  // stays.)
  const runs: number[][] = [];
  let run = 0;
  for (const r of rings) {
    const n = r.length, corner = r.map((p, i) => !smoothAt(r[(i + n - 1) % n], p, r[(i + 1) % n])), first = corner.indexOf(true), seg: number[] = new Array(n);
    for (let k = 0, i = first < 0 ? 0 : first; k < n; k++, i = (i + 1) % n) { if (k > 0 && corner[i]) run++; seg[i] = run; }
    run++;
    for (let i = 0; i < n; i++) { const a = seg[(i + n - 1) % n], b = seg[i]; runs.push(a === b ? [a] : [a, b]); }
  }
  const flatUv = ringsUV.flat();
  unfoldRunTriangles(tris, flatUv, runs, capacity, face.id);
  eliminatePlanarCollinearSlivers(flatUv, tris);
  // Constrained Delaunay (Lawson flips) + scanline U-column Steiner insertion in the anisotropic
  // (r·θ, height * 0.05) metric. Cylinders are flat along V and curved only along U: placing interior
  // Steiner points on U-columns and maintaining anisotropic Delaunay edges keeps axial strips aligned
  // with U-columns and prevents dense micro-edge clusters on cylinder-cylinder trims (#4234, #4297)
  // from propagating sub-1e-4 mm needle slivers across the face while keeping boundary edges untouched.
  const orientUv = (a: number, b: number, c: number) => {
    const pa = flatUv[a], pb = flatUv[b], pc = flatUv[c];
    return (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]);
  };
  const orientPtUv = (a: number, b: number, p: XY) => {
    const pa = flatUv[a], pb = flatUv[b];
    return (pb[0] - pa[0]) * (p[1] - pa[1]) - (pb[1] - pa[1]) * (p[0] - pa[0]);
  };
  const vMetricScale = 0.05;
  const incircleUv = (a: number, b: number, c: number, d: number) => {
    const pd = flatUv[d];
    const r0x = flatUv[a][0] - pd[0], r0y = (flatUv[a][1] - pd[1]) * vMetricScale;
    const r1x = flatUv[b][0] - pd[0], r1y = (flatUv[b][1] - pd[1]) * vMetricScale;
    const r2x = flatUv[c][0] - pd[0], r2y = (flatUv[c][1] - pd[1]) * vMetricScale;
    return (r0x * r0x + r0y * r0y) * (r1x * r2y - r1y * r2x)
      + (r1x * r1x + r1y * r1y) * (r2x * r0y - r2y * r0x)
      + (r2x * r2x + r2y * r2y) * (r0x * r1y - r0y * r1x);
  };
  const adj = createEdgeAdjacency(tris.length * 3, face.id, capacity);
  const link = (t: number) => { const tri = tris[t]; adj.link(tri[0], tri[1], tri[2], t); };
  const unlink = (t: number) => { const tri = tris[t]; adj.unlink(tri[0], tri[1], tri[2], t); };
  for (let t = 0; t < tris.length; t++) link(t);
  const across = adj.across;

  const tryFlipEdge = (x: number, y: number, queue?: [number, number][]): boolean => {
    let t1 = -1, t2 = -1;
    adj.forEachIncident(x, y, t => { if (t1 < 0) t1 = t; else if (t2 < 0) t2 = t; });
    if (t1 < 0 || t2 < 0) return false;
    const tri1 = tris[t1], tri2 = tris[t2];
    const ix = tri1.indexOf(x), iy = tri1.indexOf(y);
    if (ix < 0 || iy < 0) return false;
    // Ensure (u, v) is directed CCW in tri1: tri1 = [u, v, c], tri2 = [v, u, d].
    const u = iy === (ix + 1) % 3 ? x : y;
    const v = iy === (ix + 1) % 3 ? y : x;
    const c = tri1[3 - ix - iy];
    const d = tri2[0] !== u && tri2[0] !== v ? tri2[0] : tri2[1] !== u && tri2[1] !== v ? tri2[1] : tri2[2];
    if (d === c) return false;
    const luv2 = (flatUv[v][0] - flatUv[u][0]) ** 2 + (flatUv[v][1] - flatUv[u][1]) ** 2;
    const lcd2 = (flatUv[d][0] - flatUv[c][0]) ** 2 + (flatUv[d][1] - flatUv[c][1]) ** 2;
    if (!(luv2 > 1e-24 && lcd2 > 1e-24)) return false;
    if (orientUv(u, v, c) <= 0) return false;
    const oNew1 = orientUv(c, u, d);
    const oNew2 = orientUv(d, v, c);
    if (oNew1 <= 1e-12 * lcd2 || oNew2 <= 1e-12 * lcd2) return false;
    const luvM2 = (flatUv[v][0] - flatUv[u][0]) ** 2 + ((flatUv[v][1] - flatUv[u][1]) * vMetricScale) ** 2;
    if (incircleUv(u, v, c, d) <= 1e-9 * luvM2 * luvM2) return false;
    unlink(t1);
    unlink(t2);
    tris[t1] = [c, u, d];
    tris[t2] = [d, v, c];
    link(t1);
    link(t2);
    if (queue) {
      queue.push([c, u], [u, d], [d, v], [v, c]);
    }
    return true;
  };

  const restoreDelaunay = (seeds: [number, number][], maxFlips = 512) => {
    let flips = 0;
    while (seeds.length > 0 && flips < maxFlips) {
      const [a, b] = seeds.pop()!;
      if (tryFlipEdge(a, b, seeds)) flips++;
    }
  };

  if (tris.length > 1) {
    const maxPasses = Math.min(tris.length * 2, 128);
    for (let pass = 0, flipped = true; flipped && pass < maxPasses; pass++) {
      flipped = false;
      for (let t = 0; t < tris.length; t++) {
        const tri = tris[t];
        for (let e = 0; e < 3; e++) {
          const x = tri[e], y = tri[(e + 1) % 3];
          const o = across(t, x, y);
          if (o === undefined || o <= t) continue;
          if (tryFlipEdge(x, y)) { flipped = true; break; }
        }
      }
    }
  }

  const span = frame.r * step;
  // Phase 1: Insert clean interior Steiner points on evenly spaced U-columns using exact even-odd
  // scanline intersections with all trim rings, then restore Constrained Delaunay around each point.
  let uMin = Infinity, uMax = -Infinity;
  for (let i = 0; i < flatUv.length; i++) {
    const u = flatUv[i][0];
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
  }
  if (uMax - uMin > span && span > 0) {
    const nCols = Math.min(256, Math.ceil((uMax - uMin) / span));
    const minClearance = 0.05 * span;
    const minClearance2 = minClearance * minClearance;
    const locateTriangle = (p: XY): number => {
      for (let t = 0; t < tris.length; t++) {
        const [a, b, c] = tris[t];
        const w0 = orientPtUv(b, c, p);
        if (w0 <= 0) continue;
        const w1 = orientPtUv(c, a, p);
        if (w1 <= 0) continue;
        const w2 = orientPtUv(a, b, p);
        if (w2 <= 0) continue;
        return t;
      }
      return -1;
    };
    const vHits: number[] = [];
    for (let col = 1; col < nCols; col++) {
      const uCol = uMin + (uMax - uMin) * col / nCols;
      vHits.length = 0;
      for (let ri = 0; ri < ringsUV.length; ri++) {
        const ring = ringsUV[ri];
        const rn = ring.length;
        for (let i = 0; i < rn; i++) {
          const p = ring[i], q = ring[(i + 1) % rn];
          if ((p[0] <= uCol && q[0] > uCol) || (q[0] <= uCol && p[0] > uCol)) {
            vHits.push(p[1] + (q[1] - p[1]) * ((uCol - p[0]) / (q[0] - p[0])));
          }
        }
      }
      if (vHits.length < 2) continue;
      vHits.sort((a, b) => a - b);
      for (let k = 0; k + 1 < vHits.length; k += 2) {
        const v0 = vHits[k], v1 = vHits[k + 1], lenV = v1 - v0;
        if (lenV <= 2 * minClearance) continue;
        const vStep = Math.max(span * 8, lenV / 4);
        const nRows = Math.max(1, Math.min(4, Math.round(lenV / vStep)));
        for (let row = 0; row < nRows; row++) {
          const v = v0 + lenV * (row + 0.5) / nRows;
          const p: XY = [uCol, v];
          const t = locateTriangle(p);
          if (t < 0) continue;
          const [a, b, c] = tris[t];
          const da2 = (flatUv[a][0] - uCol) ** 2 + (flatUv[a][1] - v) ** 2;
          const db2 = (flatUv[b][0] - uCol) ** 2 + (flatUv[b][1] - v) ** 2;
          const dc2 = (flatUv[c][0] - uCol) ** 2 + (flatUv[c][1] - v) ** 2;
          if (da2 < minClearance2 || db2 < minClearance2 || dc2 < minClearance2) continue;
          const lab = Math.hypot(flatUv[b][0] - flatUv[a][0], flatUv[b][1] - flatUv[a][1]);
          const lbc = Math.hypot(flatUv[c][0] - flatUv[b][0], flatUv[c][1] - flatUv[b][1]);
          const lca = Math.hypot(flatUv[a][0] - flatUv[c][0], flatUv[a][1] - flatUv[c][1]);
          if (
            !(lab > 0 && orientPtUv(a, b, p) >= 0.02 * span * lab)
            || !(lbc > 0 && orientPtUv(b, c, p) >= 0.02 * span * lbc)
            || !(lca > 0 && orientPtUv(c, a, p) >= 0.02 * span * lca)
          ) continue;
          const m = pts.length;
          const rawU = flip ? -uCol : uCol;
          capacity?.check('face-points', face.id, pts.length + 1);
          capacity?.check('face-triangles', face.id, tris.length + 2);
          pts.push(frame.at(rawU, v));
          uv.push([rawU, v]);
          flatUv.push(p);
          unlink(t);
          tris[t] = [a, b, m];
          link(t);
          const nt1 = tris.length;
          tris.push([b, c, m]);
          link(nt1);
          const nt2 = tris.length;
          tris.push([c, a, m]);
          link(nt2);
          restoreDelaunay([[a, b], [b, c], [c, a]], 256);
        }
      }
    }
  }

  // Phase 2: Residual Delaunay-preserving bisection for any triangle still wider than one angular step
  // (e.g. narrow tips or curved trim pockets between scanline columns). Restoring Delaunay immediately
  // after each split prevents micro-edge fans from propagating across the cylinder (#4234, #4297).
  const width = (a: number, b: number) => Math.hypot(uv[a][0] - uv[b][0], (uv[a][1] - uv[b][1]) / 20) + 1e-15 * (a + b) / (a * b + 1);
  const widest = (t: number): [number, number] => {
    const tri = tris[t], a = tri[0], b = tri[1], c = tri[2];
    let x = a, y = b;
    if (width(b, c) > width(x, y)) { x = b; y = c; }
    if (width(c, a) > width(x, y)) { x = c; y = a; }
    return [x, y];
  };
  const bisect = (a: number, b: number) => {
    const m = pts.length, mid: XY = [(uv[a][0] + uv[b][0]) / 2, (uv[a][1] + uv[b][1]) / 2];
    const midFlat: XY = flip ? [-mid[0], mid[1]] : [mid[0], mid[1]];
    capacity?.check('face-points', face.id, pts.length + 1);
    pts.push(frame.at(mid[0], mid[1])); uv.push(mid); flatUv.push(midFlat);
    const outerEdges: [number, number][] = [];
    adj.forEachIncident(a, b, t => {
      const tri = tris[t], i = tri.indexOf(a), j = tri.indexOf(b), c = tri[3 - i - j];
      unlink(t);
      // Keep the winding: (x, y, c) with (x, y) in the triangle's own order.
      const x = j === (i + 1) % 3 ? a : b;
      const y = j === (i + 1) % 3 ? b : a;
      capacity?.check('face-triangles', face.id, tris.length + 1);
      tri[0] = x; tri[1] = m; tri[2] = c;
      link(t);
      const nt = tris.length;
      tris.push([m, y, c]);
      link(nt);
      outerEdges.push([x, c], [c, y]);
    });
    restoreDelaunay(outerEdges, 256);
  };
  const initialTris = Math.max(1, tris.length);
  const maxBisections = Math.min(100_000, Math.max(4_000, initialTris * 32));
  const minBisectWidth = 1e-6 * span;
  for (let t = 0, guard = 0; t < tris.length && guard < maxBisections; guard++) {
    const [a, b] = widest(t), [p0, p1, p2] = tris[t];
    if (Math.max(uv[p0][0], uv[p1][0], uv[p2][0]) - Math.min(uv[p0][0], uv[p1][0], uv[p2][0]) <= span * 1.001) { t++; continue; }
    // The longest-edge propagation path from t (with cycle & degenerate-edge guards so near-tangent
    // cylinder-cylinder loops can never trigger infinite bisection / OOM, #4386).
    let cur = t, [x, y] = [a, b];
    const visited = new Set<number>([cur]);
    let cycled = false;
    for (let depth = 0; depth < 1000; depth++) {
      const next = across(cur, x, y);
      if (next === undefined) break; // a boundary edge (cannot happen when wider than a step)
      const [p, q] = widest(next);
      if (edgeKey(p, q) === edgeKey(x, y)) break;
      if (visited.has(next)) { cycled = true; break; }
      visited.add(next);
      cur = next; [x, y] = [p, q];
    }
    if (cycled || across(cur, x, y) === undefined || width(x, y) <= minBisectWidth) { t++; continue; }
    // Prevent sliver-fan bisection cascades along near-tangent cylinder-cylinder intersections (#4234).
    {
      const px = pts[x][0], py = pts[x][1], pz = pts[x][2];
      const dx = px - pts[y][0], dy = py - pts[y][1], dz = pz - pts[y][2];
      const maxC = Math.max(1, Math.abs(px), Math.abs(py), Math.abs(pz), Math.abs(pts[y][0]), Math.abs(pts[y][1]), Math.abs(pts[y][2]));
      const minAlt = Math.max(2e-5, 2e-6 * maxC);
      let safe = true;
      adj.forEachIncident(x, y, ti => {
        if (!safe) return;
        const tri = tris[ti], c = tri[0] !== x && tri[0] !== y ? tri[0] : tri[1] !== x && tri[1] !== y ? tri[1] : tri[2];
        const vx = pts[c][0] - px, vy = pts[c][1] - py, vz = pts[c][2] - pz;
        const wx = pts[c][0] - pts[y][0], wy = pts[c][1] - pts[y][1], wz = pts[c][2] - pts[y][2];
        const area2 = Math.hypot(-dy * vz + dz * vy, -dz * vx + dx * vz, -dx * vy + dy * vx);
        const maxOpp = Math.max(Math.hypot(vx, vy, vz), Math.hypot(wx, wy, wz));
        if (area2 <= 2 * minAlt * maxOpp) safe = false;
      });
      if (!safe) { t++; continue; }
    }
    bisect(x, y);
  }
  // Wound for the outward normal.
  return { pts, uv, tris: tris.map(([a, b, c]) => (outward !== flip) ? [a, b, c] : [a, c, b]) };
}

/**
 * A loop's coedges without its spurs: an edge run out into the face and straight back (a coedge followed by the same edge
 * the other way, its ends too) bounds nothing, and in the ring its points stack triangles of no area there, each chord
 * used once. A Boolean leaves one where an edge's two sides came to lie on one surface (L4 fuzz 20261025 case 120: two
 * equal balls meeting in a wall's plane, D247). A loop that is spurs alone stays as it is.
 */
