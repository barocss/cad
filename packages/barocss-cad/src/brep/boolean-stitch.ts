// Analytic boolean stitching, cubic/NURBS curve fitting, surface chart unwrapping, and self-touch checks.
import { curvePiece, curveReversed } from '../nurbs/curves/curve-segment.js';
import { BrepError, type Brep, checkBrep, lineCurve, buildBrep } from './brep-core.js';
import { untouchedBooleanSelfTouchIssue } from './brep-check-geometry.js';
import { analyticDescriptorForPiece } from './analytic-descriptor.js';
import { rulingDirection, cylinderRulingBinding, planarRulingBinding } from './native-chart-boundary.js';
import { triangulatePolygonWithHoles } from './brep-tessellate.js';
import { type XY, type CurveRegion2, regionRings, segAt as segAtAny, regionArea, type CurveSegment2, segIntegral } from './curved-arrangement.js';
import { nameEdges } from './prismatic-solid.js';
import { curveEvaluator, curveDomain } from '../core/math.js';
import { type BooleanTolerances, geometryScaleMM } from '../numeric-policy.js';
import { add, scale, unit, sub, len, dot, cross } from '../core/vec3.js';
import { Bvh3, SpatialHash3 } from '../core/bvh.js';
import type { Curve, Surface } from '../types.js';
import { type P3, type Curve3, arcAt, paramAt, type Surf, wrap, nurbsParam, to3, type GFace, normalOut, TWO_PI } from './analytic-surface.js';
import { Refused, INNER_QUARTERS, midOf, curve3, onCurve, pointOf, type Piece, type FrozenFace, type BooleanFaceSourceTrace, type NonManifoldMode, PointSet3, startOf, endOf, curve3Of, exactly, hypotWithin3, nearCurve, part, StitchIncidenceError, buildFaceBvh, DegenerateRays, propagateFrozenFaceCache, type BooleanEdgeSource, recordFaceSources } from './boolean-geometry.js';
import { faceViewOf, classify, clearWhere } from './boolean-regions.js';

const _volP: [number, number] = [0, 0], _volA: [number, number] = [0, 0], _volB: [number, number] = [0, 0];
const VOL_GL8: readonly (readonly [number, number])[] = (() => {
  const x = [0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363];
  const w = [0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];
  return [...x.map((v, i) => [(1 - v) / 2, w[i] / 2] as const), ...x.map((v, i) => [(1 + v) / 2, w[i] / 2] as const)];
})();
/**
 * A piece's sampled domain polygon triangulated; one whose outer ring passes a point twice — a piece pinched at a vertex,
 * two lobes meeting there within the tolerance — is cut there into simple rings, each triangulated; a lobe turning
 * the other way (a hole touching the boundary at that point) is triangulated reversed and counts negatively. (Ear clipping failed on the pinch. L4
 * fuzz 137, D209.) A hole goes with the lobe it lies in (a cylinder wall's piece whose cut loop touches the seam, with the
 * ball's own cut as a hole beside it: L4 fuzz 20261023 #110, D270).
 */
function triangulatePinched(outer: readonly XY[], holes: readonly (readonly XY[])[], tol: number): [number, number, number][] {
  try { return triangulatePolygonWithHoles(outer, holes); } catch (e) {
    if (!(e instanceof BrepError)) throw e;
    const rings: number[][] = [], stack: number[] = [];
    for (let i = 0; i < outer.length; i++) {
      const at = stack.findIndex(k => Math.hypot(outer[k][0] - outer[i][0], outer[k][1] - outer[i][1]) <= tol);
      if (at >= 0) { rings.push(stack.splice(at)); }
      stack.push(i);
    }
    rings.push(stack);
    if (rings.length < 2) throw e;
    const out: [number, number, number][] = [], areas = rings.map(r => { let area = 0; for (let i = 0; i < r.length; i++) { const a = outer[r[i]], b = outer[r[(i + 1) % r.length]]; area += a[0] * b[1] - b[0] * a[1]; } return area; });
    // (Each hole with the counter-clockwise lobe holding its first point; its indices are the caller's, after the outer ring's.)
    const owner = holes.map(h => rings.findIndex((r, k) => areas[k] > 0 && inRing(h[0], r, outer)));
    if (owner.some(k => k < 0)) throw e;
    const starts: number[] = []; let at = outer.length; for (const h of holes) { starts.push(at); at += h.length; }
    rings.forEach((r, k) => {
      // (A lobe turning the other way is a hole touching the boundary there: its triangles count negatively.)
      const area = areas[k], ring = area < 0 ? r.slice().reverse() : r, mine = holes.map((_, j) => j).filter(j => owner[j] === k);
      const index = ring.concat(mine.flatMap(j => holes[j].map((_, i) => starts[j] + i)));
      for (const [a, b, c] of triangulatePolygonWithHoles(ring.map(q => outer[q]), mine.map(j => holes[j]))) out.push(area < 0 ? [index[a], index[c], index[b]] : [index[a], index[b], index[c]]);
    });
    return out;
  }
}
/** Whether p lies inside the ring of `pts` indexed by `ring` (even-odd). */
function inRing(p: XY, ring: readonly number[], pts: readonly XY[]): boolean {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const a = pts[ring[i]], b = pts[ring[j]]; if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c; }
  return c;
}
/**
 * A result whose intersection curve crosses itself where the surfaces touch — a cylinder tangent inside a skew one (their
 * curve's loops cut at the touch, above), or a march through such a point (D238) — checked strictly: its boundary can
 * touch itself at that point alone (L4 fuzz 20261025 case 126, shrunk: a wall's loop touching itself, D248). One lump
 * touching itself is not a manifold solid (D205's ruling): refused, typed. A valid one (lumps meeting there, or no contact
 * left) is returned. (`touchedAt`: the touch points; none, no check.)
 */
export function touchChecked(result: Brep, touchedAt: readonly P3[]): Brep {
  if (!touchedAt.length) {
    const pinch = untouchedBooleanSelfTouchIssue(result);
    if (pinch) {
      const report = checkBrep(result);
      throw new BrepError('TOPOLOGY', `analytic Boolean: the result is not a manifold solid (the inputs touch along an edge or at a vertex): geometry: ${pinch}`, { ...report, valid: false, issues: [...report.issues, `geometry: ${pinch}`] });
    }
    return result;
  }
  const strict = checkBrep(result, { strict: true });
  if (!strict.valid) throw new Refused(`the inputs touch at (${touchedAt[0].map(v => +v.toFixed(4)).join(', ')}), where their curve crosses itself, and the result there is not a manifold solid: ${strict.issues[0]}`);
  return result;
}
/** Build a 3D point BVH over stitched vertices for O(log V) T-junction queries. */
function buildVertexBvh(points: readonly P3[]): Bvh3 {
  const n = points.length, boxes = new Float64Array(n * 6);
  for (let i = 0; i < n; i++) {
    const p = points[i], o = i * 6;
    boxes[o] = boxes[o + 3] = p[0];
    boxes[o + 1] = boxes[o + 4] = p[1];
    boxes[o + 2] = boxes[o + 5] = p[2];
  }
  return Bvh3.fromBoxes(boxes, n);
}
/** An input edge's curve between two of its parameters (either order), exactly, its ends at the stitched vertices p, q. */
function pieceOf(src: Curve, t0: number, t1: number, id: string, p: P3, q: P3): Curve {
  const piece = curvePiece(src, Math.min(t0, t1), Math.max(t0, t1), id), c = t0 <= t1 ? piece : curveReversed(piece), cp = c.controlPoints.map(x => [...x] as P3);
  cp[0] = p; cp[cp.length - 1] = q;
  // (On [0, 1], as the kernel's other edges: a walk back along a coedge then ends on its domain, not an ulp off it.)
  const lo = c.knots[0], span = c.knots[c.knots.length - 1] - lo;
  return { ...c, id, controlPoints: cp, knots: c.knots.map((k, i) => i === c.knots.length - 1 ? 1 : (k - lo) / span) };
}
/** A curve as a NURBS edge: lines degree 1; arcs rational quadratic in spans of at most a quarter turn. */
function nurbs(k: Curve3, id: string, p: P3, q: P3, tol = 0, strict = false, endTol = tol): Curve {
  if (k.kind === 'line') return lineCurve(id, p, q);
  if (k.kind === 'param' && k.src) return pieceOf(k.src, k.t0, k.t1, id, p, q);
  if (k.kind === 'param') return fitCubic(k, id, p, q, tol, strict, endTol);
  const spans = Math.max(1, Math.ceil(k.sweep / (Math.PI / 2) - 1e-12)), dt = k.sweep / spans, w = Math.cos(dt / 2);
  const cp: P3[] = [p], wt = [1], knots = [0, 0, 0];
  for (let s = 0; s < spans; s++) {
    const mid = arcAt(k, dt * (s + 0.5)), ctr = add(k.c, scale(unit(sub(mid, k.c)), k.r / w));
    cp.push(ctr, s === spans - 1 ? q : arcAt(k, dt * (s + 1))); wt.push(w, 1);
    if (s < spans - 1) knots.push((s + 1) / spans, (s + 1) / spans);
  }
  knots.push(1, 1, 1);
  return { kind: 'curve', id, degree: 2, knots, controlPoints: cp, weights: wt };
}

const FIT_PIECES = 16; // 49 control points: within the legacy 64-point curve profile
const FIT_REFINEMENT_PIECES: readonly number[] = Object.freeze([21, 32, 64]); // 64, 97, 193 poles (within CadNurbsLimits.maxCurvePoles = 1024)
const FIT_MAX_DEPTH = 14;
type FitTangentMode = 'five-point' | 'catmull' | 'fd';
/** 3-point Gauss–Legendre nodes and weights on [0, 1] for exact oblique-line Green's integrals in cylinder domains. */
const GL3_U: readonly number[] = Object.freeze([0.11270166537925831, 0.5, 0.8872983346207417]);
const GL3_W: readonly number[] = Object.freeze([0.2777777777777778, 0.4444444444444444, 0.2777777777777778]);
/** A C¹ cubic Bézier chain through the curve (Hermite data at n + 1 points), adaptively refined when a single 16-span fit exceeds `tol`. */
function fitCubic(k: Extract<Curve3, { kind: 'param' }>, id: string, p: P3, q: P3, tol: number, strict = false, endTol = tol): Curve {
  let best = fitWith(k, id, p, q, FIT_PIECES, strict, strict ? 'five-point' : 'fd');
  if (!strict) return best.curve;
  if (best.endShift > Math.max(tol, endTol)) {
    throw new BrepError('GEOMETRY', `analytic Boolean: stitched parametric edge fit exceeds requested accuracy (t0=${k.t0}, t1=${k.t1}, achievedMM=${best.endShift}, requestedMM=${Math.max(tol, endTol)})`);
  }
  if (best.interiorError <= tol) return best.curve;
  const alt = fitWith(k, id, p, q, FIT_PIECES, true, 'catmull');
  if (alt.interiorError < best.interiorError) best = alt;
  if (best.interiorError <= tol) return best.curve;
  for (let ri = 0; ri < FIT_REFINEMENT_PIECES.length; ri++) {
    const n = FIT_REFINEMENT_PIECES[ri];
    const primary = fitWith(k, id, p, q, n, true, 'five-point');
    if (primary.interiorError < best.interiorError) best = primary;
    if (best.interiorError <= tol) return best.curve;
    const secondary = fitWith(k, id, p, q, n, true, 'catmull');
    if (secondary.interiorError < best.interiorError) best = secondary;
    if (best.interiorError <= tol) return best.curve;
  }
  throw new BrepError('GEOMETRY', `analytic Boolean: stitched parametric edge fit exceeds requested accuracy (t0=${k.t0}, t1=${k.t1}, achievedMM=${best.interiorError}, requestedMM=${tol})`);
}
/** Five-point first-derivative stencils (×12h) at a grid's two ends, next to them, and inside: the strict edge fit's tangents (D175, D182). */
const FIVE_POINT_START: readonly number[] = Object.freeze([-25, 48, -36, 16, -3]);
const FIVE_POINT_SECOND: readonly number[] = Object.freeze([-3, -10, 18, -6, 1]);
const FIVE_POINT_PENULTIMATE: readonly number[] = Object.freeze([-1, 6, -18, 10, 3]);
const FIVE_POINT_END: readonly number[] = Object.freeze([3, -16, 36, -48, 25]);
const FIVE_POINT_CENTRAL: readonly number[] = Object.freeze([1, -8, 0, 8, -1]);
function fitWith(
  k: Extract<Curve3, { kind: 'param' }>,
  id: string,
  p: P3,
  q: P3,
  n: number,
  strict = false,
  mode: FitTangentMode = strict ? 'five-point' : 'fd',
): { curve: Curve; error: number; interiorError: number; endShift: number; worstSpan: number } {
  const k0 = paramAt(k, 0), k1 = paramAt(k, 1);
  const dp = sub(p, k0), dq = sub(q, k1);
  const endShift = Math.max(len(dp), len(dq));
  const blendEnds = strict && endShift > 0;
  const at = (u: number): P3 => {
    if (u <= 0) return p;
    if (u >= 1) return q;
    const base = paramAt(k, u);
    return blendEnds ? add(base, add(scale(dp, 1 - u), scale(dq, u))) : base;
  };
  const h = 1e-6;
  const d = (u: number) => {
    const ua = Math.max(0, u - h), ub = Math.min(1, u + h);
    const a = blendEnds ? at(ua) : paramAt(k, ua), b = blendEnds ? at(ub) : paramAt(k, ub);
    return scale(sub(b, a), 1 / (ub - ua));
  };
  let handles: P3[] | undefined;
  if (mode !== 'fd') {
    const samples: P3[] = [];
    for (let i = 0; i <= n; i++) samples.push(at(i / n));
    handles = [];
    if (mode === 'five-point') {
      // Fourth-order five-point tangents on the actual Bezier grid. A handle is
      // (span / 3) * derivative: the grid spacing cancels to 1/36. Subtract the
      // local point before weighting, without dividing coordinate noise by 1e-6.
      // Reuse each handle on both sides of a node to retain the C1 chain.
      // (Plain loops, the stencils at module level: this runs per fitted edge, D182.)
      for (let i = 0; i <= n; i++) {
        const p0 = samples[i], start = Math.max(0, Math.min(n - 4, i - 2));
        const coefficients = i === 0 ? FIVE_POINT_START : i === 1 ? FIVE_POINT_SECOND : i === n - 1 ? FIVE_POINT_PENULTIMATE : i === n ? FIVE_POINT_END : FIVE_POINT_CENTRAL;
        let hx = 0, hy = 0, hz = 0;
        for (let j = 0; j < 5; j++) { const sq = samples[start + j], w = coefficients[j] / 36; hx += (sq[0] - p0[0]) * w; hy += (sq[1] - p0[1]) * w; hz += (sq[2] - p0[2]) * w; }
        handles.push([hx, hy, hz]);
      }
    } else {
      // Local second-order Bessel / Catmull-Rom tangents (1/6 of centered chord; 3-point one-sided at ends):
      // avoids 5-point Gibbs overshoot across piecewise C1 junctions in marched curves.
      for (let i = 0; i <= n; i++) {
        if (i === 0) {
          const s0 = samples[0], s1 = samples[1], s2 = samples[2];
          handles.push([(-3 * s0[0] + 4 * s1[0] - s2[0]) / 6, (-3 * s0[1] + 4 * s1[1] - s2[1]) / 6, (-3 * s0[2] + 4 * s1[2] - s2[2]) / 6]);
        } else if (i === n) {
          const sn = samples[n], sm1 = samples[n - 1], sm2 = samples[n - 2];
          handles.push([(3 * sn[0] - 4 * sm1[0] + sm2[0]) / 6, (3 * sn[1] - 4 * sm1[1] + sm2[1]) / 6, (3 * sn[2] - 4 * sm1[2] + sm2[2]) / 6]);
        } else {
          const prev = samples[i - 1], next = samples[i + 1];
          handles.push([(next[0] - prev[0]) / 6, (next[1] - prev[1]) / 6, (next[2] - prev[2]) / 6]);
        }
      }
    }
  }
  {
    const cp: P3[] = [at(0)], knots = [0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
      const u0 = i / n, u1 = (i + 1) / n, P0 = at(u0), P1 = at(u1), du = (u1 - u0) / 3;
      let h0 = handles ? handles[i] : scale(d(u0), du);
      let h1 = handles ? handles[i + 1] : scale(d(u1), du);
      if (!handles) {
        // Guard finite-difference Hermite handles against derivative blow-up at grazing/sqrt branch points
        // (e.g. tangent cylinder×cylinder cusps where |d(u)| → ∞ and a huge handle creates a backwards loop).
        const chordVec = sub(P1, P0), chord = len(chordVec);
        if (len(h0) > 2 * chord) h0 = scale(chordVec, 1 / 3);
        if (len(h1) > 2 * chord) h1 = scale(chordVec, 1 / 3);
      }
      cp.push(add(P0, h0), sub(P1, h1), P1);
      if (i < n - 1) knots.push(u1, u1, u1);
    }
    knots.push(1, 1, 1, 1);
    const curve: Curve = { kind: 'curve', id, degree: 3, knots, controlPoints: cp, weights: cp.map(() => 1) };
    const ev = curveEvaluator(curve);
    let err = strict ? endShift : 0, interiorError = 0, worstSpan = Math.floor(n / 2), worstInterior = -1;
    for (let i = 0; i < n; i++) for (const f of INNER_QUARTERS) {
      const u = (i + f) / n, pt = ev(u);
      const interior = len(sub(pt, at(u)));
      if (interior > interiorError) interiorError = interior;
      if (interior > worstInterior) { worstInterior = interior; worstSpan = i; }
      const dRaw = endShift > 0 && strict ? len(sub(pt, paramAt(k, u))) : interior;
      if (dRaw > err) err = dRaw;
    }
    return { curve, error: err, interiorError, endShift, worstSpan };
  }
}
/** A parametric curve in pieces (adaptively subdividing its parameter range) each of which one fit holds within tol. */
function fitPieces(k: Curve3, tol: number, depth = 0, strict = false): Curve3[] {
  if (k.kind !== 'param') return [k];
  const p0 = k.at(k.t0), p1 = k.at(k.t1);
  let fit = fitWith(k, 'fit', p0, p1, FIT_PIECES, strict, strict ? 'five-point' : 'fd');
  if (fit.error <= tol) return [k];
  if (depth >= FIT_MAX_DEPTH || (!strict && depth >= 10)) {
    for (let ri = 0; ri < FIT_REFINEMENT_PIECES.length; ri++) {
      const n = FIT_REFINEMENT_PIECES[ri];
      const refined = fitWith(k, 'fit', p0, p1, n, strict, strict ? 'five-point' : 'catmull');
      if (refined.error < fit.error) fit = refined;
      if (fit.error <= tol) return [k];
      const alt = fitWith(k, 'fit', p0, p1, n, strict, strict ? 'catmull' : 'fd');
      if (alt.error < fit.error) fit = alt;
      if (fit.error <= tol) return [k];
    }
    if (!strict) return [k];
    throw new BrepError('GEOMETRY', `analytic Boolean: parametric edge fit did not meet the requested accuracy (t0=${k.t0}, t1=${k.t1}, depth=${depth}, achievedMM=${fit.error}, requestedMM=${tol})`);
  }
  const splitFrac = depth >= 6 ? Math.min(0.75, Math.max(0.25, (fit.worstSpan + 0.5) / FIT_PIECES)) : 0.5;
  const m = k.t0 + (k.t1 - k.t0) * splitFrac;
  return [...fitPieces({ ...k, t1: m }, tol, depth + 1, strict), ...fitPieces({ ...k, t0: m }, tol, depth + 1, strict)];
}

/** A region's boundary length (exact for lines and arcs; 16 chords for general curves). */
function regionLength(region: CurveRegion2): number {
  let total = 0;
  for (const ring of regionRings(region)) for (const g of ring) {
    if (g.kind === 'line') { total += Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]); continue; }
    if (g.kind === 'arc') { total += Math.abs(g.sweep) * g.r; continue; }
    let last = segAtAny(g, 0);
    for (let k = 1; k <= 16; k++) { const q = segAtAny(g, k / 16); total += Math.hypot(q[0] - last[0], q[1] - last[1]); last = q; }
  }
  return total;
}

/** Conservative O(edges) check directly on input B-rep loops that a frozen face keeps its loops 1:1 without ringsOf(). */
function frozenFaceKeepsLoops(
  surf: Surf,
  L: readonly (readonly Brep['coedges'][number][])[],
  R: { edges: Map<string, Brep['edges'][number]>; vertices: Map<string, Brep['vertices'][number]> },
  tol: number,
  exactEdges: boolean,
): boolean {
  if (surf.kind === 'cylinder' && surf.mappedChord) return false;
  if (surf.kind === 'nurbs' && (!exactEdges || surf.poles.length > 0)) return false;
  const minChord = 2 * tol;
  for (let i = 0; i < L.length; i++) {
    const loop = L[i];
    for (let j = 0; j < loop.length; j++) {
      const e = R.edges.get(loop[j].edge)!;
      if (e.vertices[0] === e.vertices[1]) return false;
      const p0 = R.vertices.get(e.vertices[0])!.point as P3;
      const p1 = R.vertices.get(e.vertices[1])!.point as P3;
      if (!(len(sub(p0, p1)) > minChord)) return false;
      // On a plane, a degree-2 edge slightly tilted off the plane maps as a fitted curve rather than an exact arc.
      if (surf.kind === 'plane' && e.curve.degree === 2) {
        const cps = e.curve.controlPoints;
        for (let ci = 0; ci < cps.length; ci++) {
          if (Math.abs(dot(sub(cps[ci], surf.o), surf.n)) > tol) return false;
        }
      }
      // On a cylinder, only axis-aligned generators (degree 1) and cross-section arcs (degree 2, constant axial height)
      // map to exact 1:1 segments; short chords or tilted curves can split during rebuild.
      if (surf.kind === 'cylinder') {
        if (e.curve.degree === 1 && e.curve.controlPoints.length === 2) {
          const d = sub(p1, p0), axial = dot(d, surf.a);
          if (len(sub(d, scale(surf.a, axial))) > Math.max(tol, 1e-9 * surf.r)) return false;
        } else if (e.curve.degree === 2) {
          const cps = e.curve.controlPoints, h0 = dot(cps[0], surf.a);
          for (let ci = 1; ci < cps.length; ci++) {
            if (Math.abs(dot(cps[ci], surf.a) - h0) > tol) return false;
          }
        } else {
          return false;
        }
      }
    }
  }
  return true;
}

/** `names`: per piece, its face's name as given (a face split keeps every other face's name exactly, D149). */
/**
 * Each edge whose uses fall in separate lumps (pieces joined through edges used once each way), exactly one forward
 * and one reversed use in each lump: every further lump's uses move to a copy of the edge.
 */
function splitTouchingEdges(loops: { edge: string; sense: string; index: number }[][][], edges: { id: string }[], id: string, count: number): void {
  const uses = new Map<number, { piece: number; use: { edge: string; sense: string; index: number } }[]>();
  loops.forEach((ls, pi) => { for (const ring of ls) for (const u of ring) { const l = uses.get(u.index); if (l) l.push({ piece: pi, use: u }); else uses.set(u.index, [{ piece: pi, use: u }]); } });
  const root = Array.from({ length: count }, (_, i) => i), find = (x: number): number => { while (root[x] !== x) x = root[x] = root[root[x]]; return x; };
  for (const l of uses.values()) if (l.length === 2 && l[0].use.sense !== l[1].use.sense) root[find(l[0].piece)] = find(l[1].piece);
  for (const [edge, incidences] of uses) {
    if (incidences.length < 4 || incidences.length % 2 !== 0) continue;
    const byComponent = new Map<number, typeof incidences>();
    for (const incidence of incidences) {
      const component = find(incidence.piece), group = byComponent.get(component);
      if (group) group.push(incidence);
      else byComponent.set(component, [incidence]);
    }
    const groups = Array.from(byComponent.values());
    if (groups.length !== incidences.length / 2 ||
      groups.some(group => group.length !== 2 || group[0].use.sense === group[1].use.sense)) continue;
    for (let i = 1; i < groups.length; i++) {
      const index = edges.length, copy = Object.assign({}, edges[edge], { id: `${id}_e${index}` });
      edges.push(copy);
      for (const { use } of groups[i]) {
        use.edge = copy.id;
        use.index = index;
      }
    }
  }
}
/**
 * A loop's uses of one edge out and straight back (consecutive, either sense first, round its end) taken out, again until
 * none (or `keep` uses are left). With a cylinder's face, an edge on its seam stays: the face meets it both ways.
 */
function unspike(ring: { index: number; sense: string }[], keep: number, seamOf?: { surf: Surf }, edges?: readonly { k?: Curve3; mid?: P3; curve?: Curve }[], seamTol = 0): void {
  for (let again = true; again && ring.length >= Math.max(2, keep);) {
    again = false;
    for (let i = 0; i < ring.length && ring.length >= Math.max(2, keep); i++) {
      const j = (i + 1) % ring.length;
      if (ring[i].index !== ring[j].index || ring[i].sense === ring[j].sense) continue;
      if (seamOf && edges) {
        const rec = edges[ring[i].index];
        const mid = rec.mid ?? (rec.mid = midOf(rec.k ?? (rec.k = curve3(rec.curve!, true))));
        if (onFaceSeam(seamOf, mid, seamTol)) continue;
      }
      if (j > i) ring.splice(i, 2); else { ring.splice(i, 1); ring.splice(0, 1); }
      again = true; break;
    }
  }
}
/** A point a face's loops pass at two distinct vertices (within `tol` of each other), or null. */
function twicePassed(rings: readonly (readonly { index: number; sense: string }[])[], edgeList: readonly { vertices: readonly [string, string] }[], vertexPoints: ReadonlyMap<string, P3>, tol: number): P3 | null {
  const seen = new Set<string>(), pts: P3[] = [];
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length; i++) {
      const u = ring[i], v = edgeList[u.index].vertices, vid = u.sense === 'forward' ? v[0] : v[1];
      if (seen.has(vid)) continue;
      seen.add(vid);
      const pt = vertexPoints.get(vid);
      if (pt) pts.push(pt);
    }
  }
  const n = pts.length;
  if (n < 2) return null;
  if (n <= 16) {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (len(sub(pts[i], pts[j])) <= tol) return pts[i];
    return null;
  }
  const hash = new SpatialHash3(tol > 0 ? tol * 4 : 1e-6);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const match = hash.findFirstInRadius(p[0], p[1], p[2], tol, k => len(sub(pts[k], p)) <= tol);
    if (match >= 0) return pts[match];
    hash.insert(p[0], p[1], p[2], i);
  }
  return null;
}
/** Whether x lies on a cylinder face's seam (θ = ref ± π), within seamTol along its wall. */
function onCylinderSeam(f: { surf: Surf }, x: P3, seamTol: number): boolean {
  const s = f.surf; if (s.kind !== 'cylinder') return false;
  const d = sub(x, s.c), th = Math.atan2(dot(d, s.e2), dot(d, s.e1));
  return (Math.PI - Math.abs(wrap(th - s.ref))) * s.r <= seamTol;
}
/** Whether x lies on a face's closed periodic seam where the same face meets both sides of the edge. */
function onFaceSeam(f: { surf: Surf }, x: P3, seamTol: number): boolean {
  if (f.surf.kind === 'cylinder') return onCylinderSeam(f, x, seamTol);
  if (f.surf.kind !== 'nurbs') return false;
  const s = f.surf;
  const closesU = INNER_QUARTERS.every(t => len(sub(s.ev(s.U[0], s.V[0] + t * (s.V[1] - s.V[0])), s.ev(s.U[1], s.V[0] + t * (s.V[1] - s.V[0])))) <= seamTol);
  const closesV = INNER_QUARTERS.every(t => len(sub(s.ev(s.U[0] + t * (s.U[1] - s.U[0]), s.V[0]), s.ev(s.U[0] + t * (s.U[1] - s.U[0]), s.V[1]))) <= seamTol);
  if (!closesU && !closesV) return false;
  const p = nurbsParam(s, x);
  if (closesU && len(sub(s.ev(s.U[0], p[1]), x)) <= seamTol) return true;
  if (closesV && len(sub(s.ev(p[0], s.V[0]), x)) <= seamTol) return true;
  return false;
}
/**
 * Hierarchically sorts indices by 3D coordinates (x, then y, then z) using transitive gap clustering
 * within `eps` on each axis so tied groups advance strictly to the next axis without comparator non-transitivity.
 */
function clusterSortAxis(
  indices: readonly number[],
  coordsOf: (i: number) => P3,
  axis: number,
  eps: number,
  fallback?: (group: readonly number[]) => number[],
): number[] {
  if (indices.length <= 1) return [...indices];
  const sorted = [...indices].sort((a, b) => coordsOf(a)[axis] - coordsOf(b)[axis]);
  if (axis >= 2 && !fallback) return sorted;
  const out: number[] = [];
  let start = 0;
  for (let k = 1; k <= sorted.length; k++) {
    if (k < sorted.length && coordsOf(sorted[k])[axis] - coordsOf(sorted[k - 1])[axis] <= eps) continue;
    const group = sorted.slice(start, k);
    if (group.length > 1) {
      const resolved = axis < 2 ? clusterSortAxis(group, coordsOf, axis + 1, eps, fallback) : fallback!(group);
      for (let j = 0; j < resolved.length; j++) out.push(resolved[j]);
    } else out.push(group[0]);
    start = k;
  }
  return out;
}
/** Interior fractions at which the two sides of a lens are checked against each other, both ways (#30866). */
const LENS_SAMPLES: readonly number[] = Object.freeze([0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]);
const LENS_KEY_STRIDE = 67108864;

/**
 * Collapses each thin lens left open by a Boolean (#30866): two edges between the same two vertices, each used once, by
 * two different faces, run opposite ways, and within `lensTol` (tolA + tolB) of each other at every sample both ways,
 * become one edge used once each way. A pair apart by more is left (the rollback guard). Returns how many collapsed.
 */
function collapseThinLensEdges(
  edges: readonly { readonly id: string; readonly v: readonly [number, number] }[],
  loops: readonly (readonly { edge: string; sense: 'forward' | 'reversed'; index: number }[][])[],
  useCount: Int32Array, usePiece0: Int32Array, usePiece1: Int32Array, useSense0: Int8Array, useSense1: Int8Array,
  fwdCount: Int32Array, revCount: Int32Array,
  curveOf: (e: number) => Curve3, lensTol: number,
): number {
  const once = new Map<number, number[]>();
  for (let e = 0; e < edges.length; e++) {
    if (useCount[e] !== 1) continue;
    const a = edges[e].v[0], b = edges[e].v[1];
    if (a === b) continue;
    const key = (a < b ? a : b) * LENS_KEY_STRIDE + (a < b ? b : a), list = once.get(key);
    if (list) list.push(e); else once.set(key, [e]);
  }
  const from = (e: number) => (useSense0[e] > 0 ? edges[e].v[0] : edges[e].v[1]);
  let n = 0;
  for (const list of once.values()) {
    if (list.length !== 2) continue;
    const keep = list[0], drop = list[1];
    if (usePiece0[keep] === usePiece0[drop] || from(keep) === from(drop)) continue;
    const kk = curveOf(keep), kd = curveOf(drop);
    if (!LENS_SAMPLES.every(u => onCurve(kk, pointOf(kd, u), lensTol) !== null && onCurve(kd, pointOf(kk, u), lensTol) !== null)) continue;
    // drop's one use, from its start to keep's start, onto keep: keep is then run once each way.
    const pi = usePiece0[drop], start = from(drop), sense: 'forward' | 'reversed' = edges[keep].v[0] === start ? 'forward' : 'reversed';
    for (const ring of loops[pi]) for (let k = 0; k < ring.length; k++) if (ring[k].index === drop) ring[k] = { edge: edges[keep].id, sense, index: keep };
    const sgn = sense === 'forward' ? 1 : -1;
    usePiece1[keep] = pi; useSense1[keep] = sgn; useCount[keep] = 2;
    if (sgn > 0) fwdCount[keep]++; else revCount[keep]++;
    useCount[drop] = 0; fwdCount[drop] = 0; revCount[drop] = 0;
    n++;
  }
  return n;
}

export function stitch(pieces: Piece[], id: string, tols: BooleanTolerances, exactEdges = false, inputTol = 0, names?: readonly (string | undefined)[], edgeFitTolerance?: number, frozen?: ReadonlyMap<Piece, FrozenFace>, trace?: BooleanFaceSourceTrace, nonManifold: NonManifoldMode | 'sheet' = 'refuse'): Brep {
  // (Frozen faces — far from the other operand, kept whole — keep their input loops; their edges are put in first, and a
  // neighbour's boundary along one finds it as a copy of a curve is found. If that does not close up, the whole is rebuilt.)
  if (frozen?.size) { try { return stitchWith(pieces, id, tols, exactEdges, inputTol, names, edgeFitTolerance, frozen, trace, nonManifold); } catch (e) { if (!(e instanceof BrepError)) throw e; } }
  return stitchWith(pieces, id, tols, exactEdges, inputTol, names, edgeFitTolerance, undefined, trace, nonManifold);
}
function stitchWith(pieces: Piece[], id: string, tols: BooleanTolerances, exactEdges = false, inputTol = 0, names?: readonly (string | undefined)[], edgeFitTolerance?: number, frozen?: ReadonlyMap<Piece, FrozenFace>, trace?: BooleanFaceSourceTrace, nonManifold: NonManifoldMode | 'sheet' = 'refuse'): Brep {
  const tol = tols.baseTol, { solveTol, edgeFitTol, curveSnapTol, vertexMergeTol, marchTol, broadPhasePadTol } = tols;
  const frozenAt = pieces.map(p => frozen?.get(p) ?? null);
  // Vertices merge a little more loosely than curves are fitted: an edge meeting a surface it touches
  // (a double root, as where a fillet meets a sloping side) lands within √ε of its true point.
  const set = new PointSet3(vertexMergeTol);
  // A closed curve (a full circle as one edge) starts and ends at one vertex: split it in halves.
  const open = (k: Curve3): Curve3[] => {
    if (len(sub(startOf(k), endOf(k))) > tol) return [k];
    if (k.kind === 'arc') return [{ ...k, sweep: k.sweep / 2 }, { ...k, u: unit(sub(arcAt(k, k.sweep / 2), k.c)), sweep: k.sweep / 2 }];
    if (k.kind === 'param') { const m = (k.t0 + k.t1) / 2; return [{ ...k, t1: m }, { ...k, t0: m }]; }
    return [k];
  };
  // Curves of no length (a domain side at a pole) are not edges.
  const point = (k: Curve3) => [0.25, 0.5, 0.75, 1].every(u => len(sub(pointOf(k, u), startOf(k))) <= tol);
  // (A piece of an input edge's own curve stays that curve: no fit, D90.)
  const fitTol = edgeFitTolerance ?? edgeFitTol;
  const ringsOf = (p: Piece) => regionRings(p.region).map(r => r.flatMap(g => { const k = curve3Of(p.face, g, solveTol); return point(k) ? [] : open(exactEdges && k.kind === 'param' && k.exact ? exactly(k, solveTol) : k).flatMap(x => x.kind === 'param' && x.src ? [x] : fitPieces(x, fitTol, 0, edgeFitTolerance !== undefined)); }));
  // (A frozen face's input records, its loops outer first.)
  const recordsOf = new Map<Brep, { edges: Map<string, Brep['edges'][number]>; vertices: Map<string, Brep['vertices'][number]>; loops: Map<string, Brep['loops'][number]>; coedges: Map<string, Brep['coedges'][number]> }>();
  const records = (b: Brep) => {
    let r = recordsOf.get(b);
    if (!r) {
      const eMap = new Map<string, Brep['edges'][number]>();
      for (let i = 0; i < b.edges.length; i++) { const e = b.edges[i]; eMap.set(e.id, e); }
      const vMap = new Map<string, Brep['vertices'][number]>();
      for (let i = 0; i < b.vertices.length; i++) { const v = b.vertices[i]; vMap.set(v.id, v); }
      const lMap = new Map<string, Brep['loops'][number]>();
      for (let i = 0; i < b.loops.length; i++) { const l = b.loops[i]; lMap.set(l.id, l); }
      const cMap = new Map<string, Brep['coedges'][number]>();
      for (let i = 0; i < b.coedges.length; i++) { const c = b.coedges[i]; cMap.set(c.id, c); }
      r = { edges: eMap, vertices: vMap, loops: lMap, coedges: cMap };
      recordsOf.set(b, r);
    }
    return r;
  };
  const loopsOf = new Map<FrozenFace, Brep['coedges'][number][][]>();
  const frozenLoops = (z: FrozenFace) => { let L = loopsOf.get(z); if (!L) { const R = records(z.brep), outer = z.face.loops.find(l => R.loops.get(l)!.kind === 'outer')!; L = [outer, ...z.face.loops.filter(l => l !== outer)].map(l => R.loops.get(l)!.coedges.map(c => R.coedges.get(c)!)); loopsOf.set(z, L); } return L; };
  // (A frozen face stays frozen only where its rebuilt boundary would be its input loops one for one — no curve left out,
  // halved or fitted in pieces — so the result's edges are the full rebuild's.)
  const rings = pieces.map((p, pi) => {
    const z = frozenAt[pi];
    if (!z) return ringsOf(p);
    const L = frozenLoops(z);
    if (edgeFitTolerance === undefined && frozenFaceKeepsLoops(p.face.surf, L, records(z.brep), tol, exactEdges)) return [];
    const rs = ringsOf(p);
    if (rs.length !== L.length || rs.some((r, i) => r.length !== L[i].length)) { frozenAt[pi] = null; return rs; }
    return [];
  });
  // (Frozen faces' vertices go in as their pieces come, at their input points. Non-frozen curve endpoint IDs are cached
  // in ringEnds so alias merging and loop building avoid redundant startOf/endOf + PointSet3.find calls.)
  const addedVertex = new Map<Brep, Map<string, number>>();
  const ringEnds: (Int32Array[] | null)[] = new Array(rings.length);
  for (let pi = 0; pi < rings.length; pi++) {
    const z = frozenAt[pi];
    if (z) {
      ringEnds[pi] = null;
      const R = records(z.brep); let seen = addedVertex.get(z.brep); if (!seen) { seen = new Map(); addedVertex.set(z.brep, seen); }
      for (const loop of frozenLoops(z)) for (const c of loop) for (const v of R.edges.get(c.edge)!.vertices) if (!seen.has(v)) seen.set(v, set.add(R.vertices.get(v)!.point as P3));
      continue;
    }
    const ps = rings[pi];
    const re: Int32Array[] = new Array(ps.length);
    for (let ri = 0; ri < ps.length; ri++) {
      const ring = ps[ri], ev = new Int32Array(ring.length * 2);
      for (let ki = 0; ki < ring.length; ki++) {
        const k = ring[ki];
        ev[ki * 2] = set.add(startOf(k));
        ev[ki * 2 + 1] = set.add(endOf(k));
      }
      re[ri] = ev;
    }
    ringEnds[pi] = re;
  }
  const P = set.points;
  // Consecutive pieces of one ring meet at one vertex: a traced curve's end lands within its tracing
  // tolerance of the exact curve it meets, more loosely than vertices merge.
  const alias = new Int32Array(P.length);
  for (let i = 0; i < P.length; i++) alias[i] = i;
  const canon = (i: number): number => { while (alias[i] !== i) i = alias[i] = alias[alias[i]]; return i; };
  for (let pi = 0; pi < rings.length; pi++) {
    const re = ringEnds[pi];
    if (!re) continue;
    for (let ri = 0; ri < re.length; ri++) {
      const ev = re[ri], rLen = ev.length >> 1;
      for (let i = 0; i < rLen; i++) {
        const nextI = i + 1 < rLen ? i + 1 : 0;
        const a = canon(ev[i * 2 + 1]), b = canon(ev[nextI * 2]);
        if (a !== b && len(sub(P[a], P[b])) <= marchTol) alias[b] = a;
      }
    }
  }
  // Split at every vertex lying on a curve (T-junctions between neighbouring pieces).
  const edges: { id: string; k?: Curve3; v: [number, number]; mid?: P3; by: number; curve?: Curve }[] = [], between = new Map<number, number[]>();
  const edgeCurveOf = (rec: { k?: Curve3; curve?: Curve }): Curve3 => rec.k ?? (rec.k = curve3(rec.curve!, true));
  const edgeMidOf = (rec: { k?: Curve3; mid?: P3; curve?: Curve }): P3 => rec.mid ?? (rec.mid = midOf(edgeCurveOf(rec)));
  // (A traced curve met again by the piece that made it is two curves within the tolerance of each other — a lens the
  // inputs' graze left, collapsed into one edge used both ways by one face. Such a result is checked strictly before it
  // is returned: RB K9, D186. A seam met twice only adds that check.)
  let piece = -1, collapsed = 0;
  const EDGE_KEY_STRIDE = 67108864;
  const edgeOf = (k: Curve3, a: number, b: number) => {
    const lo = a < b ? a : b, hi = a < b ? b : a, key = lo * EDGE_KEY_STRIDE + hi, list = between.get(key);
    // The same curve from either face: a parametric piece's midpoint depends on the face that
    // parametrized it, so it is looked for on the other copy rather than compared.
    // A traced curve is within its tracing tolerance of the exact one it copies.
    let e = -1;
    let mid: P3 | undefined;
    if (list !== undefined) {
      const kLoose = k.kind === 'param' && !k.exact;
      for (let li = 0; li < list.length; li++) {
        const i = list[li], ek = edgeCurveOf(edges[i]);
        const eps = kLoose || (ek.kind === 'param' && !ek.exact) ? marchTol : curveSnapTol;
        if (mid === undefined) mid = midOf(k);
        const em = edgeMidOf(edges[i]);
        if (hypotWithin3(em[0] - mid[0], em[1] - mid[1], em[2] - mid[2], eps) || onCurve(ek, mid, eps) !== null) {
          e = i;
          break;
        }
      }
    }
    if (e < 0) {
      e = edges.length;
      edges.push(mid !== undefined ? { id: `${id}_e${e}`, k, v: [a, b], mid, by: piece } : { id: `${id}_e${e}`, k, v: [a, b], by: piece });
      if (list) list.push(e); else between.set(key, [e]);
    } else if (edges[e].by === piece && (k.kind === 'param' || edgeCurveOf(edges[e]).kind === 'param')) collapsed++;
    return { edge: edges[e].id, sense: (edges[e].v[0] === a ? 'forward' : 'reversed') as 'forward' | 'reversed', index: e };
  };
  // (Frozen faces' edges first, each once: their input curves, between their vertices; k/mid materialized lazily on collision.)
  const frozenEdge = new Map<Brep, Map<string, number>>();
  pieces.forEach((_, pi) => {
    const z = frozenAt[pi]; if (!z) return;
    const R = records(z.brep), vIdx = addedVertex.get(z.brep)!; let seen = frozenEdge.get(z.brep); if (!seen) { seen = new Map(); frozenEdge.set(z.brep, seen); }
    for (const loop of frozenLoops(z)) for (const c of loop) {
      if (seen.has(c.edge)) continue;
      const e = R.edges.get(c.edge)!, a = canon(vIdx.get(e.vertices[0])!), b = canon(vIdx.get(e.vertices[1])!);
      if (a === b) throw new BrepError('TOPOLOGY', 'analytic Boolean: a frozen face has a closed edge');
      const i = edges.length, lo = a < b ? a : b, hi = a < b ? b : a, key = lo * EDGE_KEY_STRIDE + hi, list = between.get(key);
      edges.push({ id: `${id}_e${i}`, v: [a, b], by: -1, curve: e.curve });
      if (list) list.push(i); else between.set(key, [i]);
      seen.set(c.edge, i);
    }
  });
  // (Only the vertices in a curve's box can lie on it: a 3D point BVH over P, so flat/elongated bodies are O(log V).)
  const vertexBvh = buildVertexBvh(P), nearHits: number[] = [];
  const loops = rings.map((ps, pi) => {
    const z = frozenAt[pi];
    if (z) {
      const fMap = frozenEdge.get(z.brep)!;
      return frozenLoops(z).map(loop => loop.map(c => { const i = fMap.get(c.edge)!; return { edge: edges[i].id, sense: c.sense, index: i }; }));
    }
    piece = pi;
    const re = ringEnds[pi]!;
    return ps.map((ring, ri) => {
      const ev = re[ri];
      const out: ReturnType<typeof edgeOf>[] = [];
      for (let ki = 0; ki < ring.length; ki++) {
        const k = ring[ki], a = canon(ev[ki * 2]), b = canon(ev[ki * 2 + 1]);
        const hits = nearCurve(vertexBvh, k, tol, nearHits);
        let stops: { t: number; v: number }[] | null = null;
        for (let hi = 0; hi < hits.length; hi++) {
          const v = hits[hi];
          if (v === a || v === b || alias[v] !== v) continue;
          const t = onCurve(k, P[v], tol);
          if (t !== null) {
            if (stops === null) stops = [{ t: 0, v: a }];
            stops.push({ t, v });
          }
        }
        if (stops === null) {
          if (a !== b) out.push(edgeOf(part(k, 0, 1, P[a], P[b]), a, b));
        } else {
          stops.sort((x, y) => x.t - y.t);
          stops.push({ t: 1, v: b });
          for (let i = 0; i + 1 < stops.length; i++) {
            if (stops[i].v !== stops[i + 1].v) out.push(edgeOf(part(k, stops[i].t, stops[i + 1].t, P[stops[i].v], P[stops[i + 1].v]), stops[i].v, stops[i + 1].v));
          }
        }
      }
      return out;
    });
  });
  // (A planar piece's loop that runs out along an edge and straight back along it — a cut ending inside the face, the tip
  // it cut off too small to keep — bounds nothing there: both uses go, and the edge with them; a hole that is nothing
  // else — a slit where a body touches the face along a line — goes whole. Planes, and cylinders off their seam: a seam
  // of a periodic face is met both ways, a cone's even one after the other at its apex. L4 fuzz seed 20261024 #41,
  // 20261023 #149, D201. On a cylinder: a ruling lying along another face's edge cut the wall there and divided nothing,
  // a slit up the wall; the commutativity check's 20261024 #96, D273.)
  loops.forEach((ls, pi) => {
    const f = pieces[pi].face;
    if (frozenAt[pi]) return;
    ls.forEach((ring, k) => unspike(ring, k > 0 ? 0 : 3, f.surf.kind !== 'plane' ? f : undefined, edges, marchTol));
    for (let k = ls.length - 1; k > 0; k--) if (!ls[k].length) ls.splice(k, 1);
  });
  const keepNonManifold = nonManifold === 'keep';
  const sheetMode = nonManifold === 'sheet';
  // (Lumps touching along a curve: its edge uses are paired by lump — the pieces joined through every edge used once
  // each way — and every further lump's pair gets an edge of its own, so each lump is a body on its own, as lumps apart
  // are. In `nonManifold: 'keep'` mode, keep shared 2k-use edges intact for general bodies (#9).)
  if (nonManifold === 'split') splitTouchingEdges(loops, edges, id, pieces.length);
  // Vertices: one per disc of faces around a point in solid/split modes; shared geometric vertex in `keep` mode (#9).
  const vSlots = edges.length * 2;
  const vparent = new Int32Array(vSlots);
  for (let i = 0; i < vSlots; i++) vparent[i] = i;
  const vfind = (x: number): number => { while (vparent[x] !== x) x = vparent[x] = vparent[vparent[x]]; return x; };
  const slotOf = (p: number, e: number): number => (p === edges[e].v[0] ? (e << 1) : (e << 1) | 1);
  if (!keepNonManifold) {
    for (let pi = 0; pi < loops.length; pi++) {
      const ls = loops[pi];
      for (let li = 0; li < ls.length; li++) {
        const ring = ls[li], rLen = ring.length;
        for (let k = 0; k < rLen; k++) {
          const u = ring[k], n = ring[k + 1 < rLen ? k + 1 : 0];
          const uv = edges[u.index].v, nv = edges[n.index].v;
          const pu = u.sense === 'forward' ? uv[1] : uv[0];
          const pn = n.sense === 'forward' ? nv[0] : nv[1];
          const ra = vfind(slotOf(pu, u.index)), rb = vfind(slotOf(pn, n.index));
          if (ra !== rb) vparent[ra] = rb;
        }
      }
    }
  }
  const vertexIds = new Array<string | undefined>(keepNonManifold ? P.length : vSlots), vertexList: { id: string; point: P3 }[] = [];
  const vertexAt = (p: number, e: number) => {
    const r = keepNonManifold ? p : vfind(slotOf(p, e));
    let v = vertexIds[r];
    if (v === undefined) { v = `${id}_v${vertexList.length}`; vertexIds[r] = v; vertexList.push({ id: v, point: P[p] }); }
    return v;
  };
  // Every edge is used once in each direction (or 2k balanced uses in `keep` mode).
  const edgeLen = edges.length;
  const useCount = new Int32Array(edgeLen);
  const fwdCount = new Int32Array(edgeLen);
  const revCount = new Int32Array(edgeLen);
  const usePiece0 = new Int32Array(edgeLen), usePiece1 = new Int32Array(edgeLen);
  const useSense0 = new Int8Array(edgeLen), useSense1 = new Int8Array(edgeLen);
  for (let pi = 0; pi < loops.length; pi++) {
    const ls = loops[pi];
    for (let li = 0; li < ls.length; li++) {
      const ring = ls[li];
      for (let k = 0; k < ring.length; k++) {
        const u = ring[k], idx = u.index, cnt = useCount[idx], sgn = u.sense === 'forward' ? 1 : -1;
        if (cnt === 0) { usePiece0[idx] = pi; useSense0[idx] = sgn; }
        else if (cnt === 1) { usePiece1[idx] = pi; useSense1[idx] = sgn; }
        useCount[idx] = cnt + 1;
        if (sgn > 0) fwdCount[idx]++; else revCount[idx]++;
      }
    }
  }
  // (#30866: the two sides of a lens thinner than the two operands' curve tolerances together — two edges between the
  // same two vertices, each used once, by two faces, run opposite ways, and lying within tolA + tolB of each other all
  // along — are collapsed into one edge used both ways, rather than refused as an open edge. The rollback guard: a pair
  // apart anywhere by more than that is left as it is (and refused below), and a collapsed result is checked strictly
  // before it is returned, as the merged slivers above are.)
  if (!keepNonManifold && !sheetMode) collapsed += collapseThinLensEdges(edges, loops, useCount, usePiece0, usePiece1, useSense0, useSense1, fwdCount, revCount, e => edgeCurveOf(edges[e]), 2 * Math.max(curveSnapTol, inputTol));
  let hasNonManifoldEdge = false;
  for (let e = 0; e < edgeLen; e++) {
    const cnt = useCount[e];
    if (cnt === 0) continue;
    if (keepNonManifold) {
      if (cnt < 2 || cnt % 2 !== 0 || fwdCount[e] !== revCount[e]) {
        throw new StitchIncidenceError(`analytic Boolean: the result has an open or unbalanced edge (edge ${e} from ${P[edges[e].v[0]].map(x => +x.toFixed(4))} to ${P[edges[e].v[1]].map(x => +x.toFixed(4))} has ${cnt} uses: fwd ${fwdCount[e]}, rev ${revCount[e]})`);
      }
      if (cnt > 2) hasNonManifoldEdge = true;
    } else if (sheetMode) {
      if (cnt > 2 || (cnt === 2 && useSense0[e] === useSense1[e])) {
        throw new StitchIncidenceError(`analytic Boolean: the result is not a manifold sheet (edge ${e} from ${P[edges[e].v[0]].map(x => +x.toFixed(4))} to ${P[edges[e].v[1]].map(x => +x.toFixed(4))} has ${cnt} uses)`);
      }
    } else if (cnt !== 2 || useSense0[e] === useSense1[e]) {
      throw new StitchIncidenceError(`analytic Boolean: the result is not a manifold solid (edge ${e} from ${P[edges[e].v[0]].map(x => +x.toFixed(4))} to ${P[edges[e].v[1]].map(x => +x.toFixed(4))} has ${cnt} uses; the inputs touch along an edge or at a vertex)`);
    }
  }
  // Shells by connectivity, signed volume by the divergence theorem (exact on these pieces).
  const root = new Int32Array(pieces.length);
  for (let i = 0; i < pieces.length; i++) root[i] = i;
  const find = (x: number): number => { while (root[x] !== x) x = root[x] = root[root[x]]; return x; };
  for (let e = 0; e < edgeLen; e++) if (useCount[e] === 2) root[find(usePiece0[e])] = find(usePiece1[e]);
  const volume = (pi: number) => {
    const p = pieces[pi], s = p.face.surf, region = p.region;
    if (s.kind === 'plane') return dot(s.n, s.o) * regionArea(region) / 3;
    if (s.kind === 'nurbs') {
      // Tetrahedra from the origin over the piece triangulated in its domain (the shell's sign and size).
      const sample = (r: readonly CurveSegment2[]) => r.flatMap(g => Array.from({ length: 16 }, (_, k) => segAtAny(g, k / 16)));
      let outer = sample(region.outer), holes = region.holes.map(sample);
      let area = 0; for (let i = 0; i < outer.length; i++) { const a = outer[i], b = outer[(i + 1) % outer.length]; area += a[0] * b[1] - b[0] * a[1]; }
      const flip = area < 0; if (flip) { outer = outer.slice().reverse(); holes = holes.map(h => h.slice().reverse()); }
      const pts = outer.concat(holes.flat()).map(q => to3(p.face, q)); let v = 0;
      for (const [a, b, c] of triangulatePinched(outer, holes, tol)) v += dot(pts[a], cross(pts[b], pts[c])) / 6;
      return flip ? -v : v;
    }
    // ∫ x·n dA over the piece by Green's theorem in (U, V): ∮ F(U) dV for lines, arcs, and parametric curves.
    const cperpA = dot(s.c, s.e1), cperpB = dot(s.c, s.e2);
    const F = (U: number) => { const th = U / (s.s * s.r); return s.s * s.r * (cperpA * Math.sin(th) - cperpB * Math.cos(th)) + s.r * U; };
    const G = (U: number) => { const th = U / (s.s * s.r); return s.r * s.r * (-cperpA * Math.cos(th) - cperpB * Math.sin(th)) + 0.5 * s.r * U * U; };
    let acc = 0;
    for (const ring of [region.outer, ...region.holes]) for (const g of ring) {
      if (g.kind === 'line') {
        const dv = g.b[1] - g.a[1];
        if (dv === 0) continue;
        const du = g.b[0] - g.a[0];
        if (Math.abs(du) <= 1e-12 * Math.max(1, s.r)) acc += F(0.5 * (g.a[0] + g.b[0])) * dv;
        else if (Math.abs(du) >= 1e-3 * s.r) acc += (dv / du) * (G(g.b[0]) - G(g.a[0]));
        else {
          for (let qi = 0; qi < 3; qi++) acc += F(g.a[0] + du * GL3_U[qi]) * dv * GL3_W[qi];
        }
      } else if (g.kind === 'curve' && g.f.into) {
        // Fast 4-piece × 8-point Gauss divergence integral for shell sign/volume (exact to <1e-12 on smooth curves).
        const fInto = g.f.into, gt0 = g.t0, gdt = g.t1 - gt0;
        const piecesN = 4, h = 1e-6;
        for (let k = 0; k < piecesN; k++) {
          for (let gi = 0; gi < VOL_GL8.length; gi++) {
            const u = (k + VOL_GL8[gi][0]) / piecesN;
            const ua = u > h ? u - h : 0, ub = u + h < 1 ? u + h : 1;
            fInto(gt0 + gdt * u, _volP);
            fInto(gt0 + gdt * ua, _volA);
            fInto(gt0 + gdt * ub, _volB);
            acc += F(_volP[0]) * ((_volB[1] - _volA[1]) / (ub - ua)) * VOL_GL8[gi][1] / piecesN;
          }
        }
      } else {
        acc += segIntegral(g, (x, dx) => F(x[0]) * dx[1]);
      }
    }
    return s.s * acc / 3;
  };
  const shells = new Map<number, number[]>(); pieces.forEach((_, i) => { const r = find(i), list = shells.get(r); if (list) list.push(i); else shells.set(r, [i]); });
  // Drop detached 0-volume degenerate 1-face spur shells (e.g. a single non-spherical face whose
  // only loop traverses one open edge forward and backward, #4368) when real shells exist.
  const droppedSpurPieces = new Set<number>();
  if (!sheetMode && shells.size > 1) {
    const spurRoots: number[] = [];
    for (const [root, members] of shells) {
      if (members.length !== 1) continue;
      const pi = members[0];
      const fl = loops[pi];
      const allSpurLoops = fl.length > 0 && fl.every(
        ring => ring.length === 2 && ring[0].index === ring[1].index && ring[0].sense !== ring[1].sense,
      );
      if (!allSpurLoops) continue;
      // A single plane or cylinder (Gaussian curvature K = 0) can never bound a closed 3D solid
      // shell; after collapseThinLensEdges its pre-collapse 2D region can still report a tiny
      // residual integral even though its collapsed boundary is a single forward/reversed spur.
      // For NURBS, guard by volume so real closed 1-face spheres (polar seam) are always kept.
      const sk = pieces[pi].face.surf.kind;
      if (sk !== 'nurbs' || Math.abs(volume(pi)) <= Math.max(1e-9, tol * tol * tol)) {
        spurRoots.push(root);
      }
    }
    if (spurRoots.length > 0 && spurRoots.length < shells.size) {
      for (const root of spurRoots) {
        for (const pi of shells.get(root)!) droppedSpurPieces.add(pi);
        shells.delete(root);
      }
    }
  }
  const asFaces = (members: number[]): GFace[] => members.map(i => faceViewOf(pieces[i]));
  const shellIndexCache = new Map<number[], { faces: GFace[]; bvh: Bvh3 }>();
  const shellIndex = (members: number[]) => {
    let entry = shellIndexCache.get(members);
    if (!entry) { const faces = asFaces(members); entry = { faces, bvh: buildFaceBvh(faces) }; shellIndexCache.set(members, entry); }
    return entry;
  };
  // With general surfaces the volume is approximate (domain-triangulated pieces): its sign comes from
  // whether a point just outside a face lies within the shell (a cavity's faces face its void); exact
  // triangulated volume is evaluated lazily only on a vote tie or multi-body cavity nesting tie-break.
  const reach = P.reduce((r, x) => Math.max(r, len(x)), 1);
  interface ShellGroup { readonly members: number[]; volume: number; unsure: boolean; readonly getVolume?: () => number }
  const groups: ShellGroup[] = sheetMode ? [] : [...shells.values()].map(m => {
    if (!m.some(i => pieces[i].face.surf.kind === 'nurbs')) {
      const v = m.reduce((acc, i) => acc + volume(i), 0);
      return { members: m, volume: v, unsure: Math.abs(v) <= tol * reach * m.reduce((acc, i) => acc + regionLength(pieces[i].region), 0) };
    }
    // (A point by a seam or an edge can be misjudged: several pieces vote, the volume's sign breaks a tie.)
    const { faces, bvh } = shellIndex(m), voters = m.filter((_, k) => k % Math.max(1, Math.floor(m.length / 7)) === 0).slice(0, 7);
    const votes = voters.reduce((acc, i) => { const p = pieces[i], x = p.key, n = normalOut(Object.assign({}, p.face, { out: p.out }), x); return acc + (classify(add(x, scale(n, broadPhasePadTol)), null, faces, tols, bvh) === 'in' ? 1 : -1); }, 0);
    let cachedVol: number | undefined;
    const rawVol = () => cachedVol ?? (cachedVol = m.reduce((acc, i) => acc + volume(i), 0));
    const inward = votes > 0 || (votes === 0 && rawVol() < 0);
    const sign = inward ? -1 : 1;
    return { members: m, volume: sign * tol, unsure: false, getVolume: () => sign * Math.max(Math.abs(rawVol()), tol) };
  });
  const shellContainsPiece = (pi: number, idx: { faces: readonly GFace[]; bvh: Bvh3 }): boolean => {
    const p = pieces[pi];
    try { return classify(p.key, null, idx.faces, tols, idx.bvh) === 'in'; }
    catch (e) {
      if (!(e instanceof DegenerateRays)) throw e;
      return clearWhere(p.face, p.region, idx.faces, tols, idx.bvh) === 'in';
    }
  };
  // A shell without a sure sign is a cavity when an odd number of the other shells enclose it, else an outer one.
  for (const g of groups) {
    if (!g.unsure) continue;
    const depth = groups.filter(o => { if (o === g) return false; return shellContainsPiece(g.members[0], shellIndex(o.members)); }).length;
    g.volume = (depth % 2 ? -1 : 1) * Math.max(Math.abs(g.volume), tol * tol * tol);
  }
  const volumeOfGroup = (g: ShellGroup) => g.getVolume ? g.getVolume() : g.volume;
  const bodies = groups.filter(g => g.volume > 0).map(g => ({ outer: g, cavities: [] as ShellGroup[] }));
  for (const c of groups.filter(g => g.volume <= 0)) {
    let best = -1;
    bodies.forEach((bd, k) => { if (shellContainsPiece(c.members[0], shellIndex(bd.outer.members)) && (best < 0 || volumeOfGroup(bd.outer) < volumeOfGroup(bodies[best].outer))) best = k; });
    if (best < 0) throw new BrepError('TOPOLOGY', 'analytic Boolean: a cavity lies in no outer shell');
    bodies[best].cavities.push(c);
  }
  // Names: the piece's face name (numbered canonically by edge bbox centre, falling back to key on ties); edges by their two faces.
  const edgeCurves = edges.map(e => e.curve ? Object.assign({}, e.curve, { id: e.id }) : nurbs(e.k!, e.id, P[e.v[0]], P[e.v[1]], fitTol, edgeFitTolerance !== undefined, vertexMergeTol));
  const pieceCenters: (P3 | undefined)[] = new Array(pieces.length);
  const centerAt = (pi: number): P3 => {
    let c = pieceCenters[pi];
    if (c) return c;
    let lo0 = Infinity, lo1 = Infinity, lo2 = Infinity, hi0 = -Infinity, hi1 = -Infinity, hi2 = -Infinity;
    const faceLoops = loops[pi];
    for (let li = 0; li < faceLoops.length; li++) {
      const ring = faceLoops[li];
      for (let ui = 0; ui < ring.length; ui++) {
        const cps = edgeCurves[ring[ui].index].controlPoints;
        for (let ci = 0; ci < cps.length; ci++) {
          const q = cps[ci];
          if (q[0] < lo0) lo0 = q[0]; if (q[0] > hi0) hi0 = q[0];
          if (q[1] < lo1) lo1 = q[1]; if (q[1] > hi1) hi1 = q[1];
          if (q[2] < lo2) lo2 = q[2]; if (q[2] > hi2) hi2 = q[2];
        }
      }
    }
    c = lo0 <= hi0 ? [(lo0 + hi0) * 0.5, (lo1 + hi1) * 0.5, (lo2 + hi2) * 0.5] : pieces[pi].key;
    pieceCenters[pi] = c;
    return c;
  };
  const keyAt = (pi: number): P3 => pieces[pi].key;
  const fallbackByKey = (group: readonly number[]) => clusterSortAxis(group, keyAt, 0, marchTol);
  const faceNames: string[] = [], byName = new Map<string, number[]>();
  pieces.forEach((p, i) => { const n = p.face.name ?? `${id}.face`, list = byName.get(n); if (list) list.push(i); else byName.set(n, [i]); });
  for (const [n, list] of byName) {
    if (list.length === 1) { faceNames[list[0]] = n; continue; }
    clusterSortAxis(list, centerAt, 0, marchTol, fallbackByKey).forEach((i, k) => { faceNames[i] = `${n}#${k + 1}`; });
  }
  if (names) names.forEach((n, i) => { if (n !== undefined) faceNames[i] = n; });
  const edgeList = edges.map((e, i) => {
    let edgeName = '';
    if (useCount[i] === 2) {
      const n0 = faceNames[usePiece0[i]], n1 = faceNames[usePiece1[i]];
      edgeName = n0 === n1 ? n0 : n0 < n1 ? `${n0}|${n1}` : `${n1}|${n0}`;
    } else if (useCount[i] === 1) {
      edgeName = faceNames[usePiece0[i]];
    }
    return {
      id: e.id,
      curve: edgeCurves[i],
      vertices: [vertexAt(e.v[0], i), vertexAt(e.v[1], i)] as [string, string],
      name: edgeName,
    };
  });
  nameEdges(edgeList);
  // (A planar face whose boundary passes one point at two vertices: two of the inputs touch along a line there, apart,
  // and the body they make touches itself along it — not a manifold solid, though every edge is used once each way. Its
  // face's loops touch there: refused, typed, rather than returned failing the strict check. The commutativity check's
  // 20261024 #51 and 20261023 #114, D275.)
  const vertexPoints = new Map<string, P3>();
  for (let vi = 0; vi < vertexList.length; vi++) vertexPoints.set(vertexList[vi].id, vertexList[vi].point);
  let hadPinchedFace = false;
  loops.forEach((ls, pi) => {
    if (!frozenAt[pi] && pieces[pi].face.surf.kind === 'plane') {
      const at = twicePassed(ls, edgeList, vertexPoints, vertexMergeTol);
      if (at) {
        if (keepNonManifold) { hadPinchedFace = true; }
        else throw new BrepError('GEOMETRY', `analytic Boolean: the result touches itself at (${at.map(x => +x.toFixed(4))}): a face's boundary passes that point twice; the inputs touch along a line there`);
      }
    }
  });
  const surface = (pi: number): { surface: Surface; sense: 'forward' | 'reversed' } => {
    const p = pieces[pi], s = p.face.surf, z = frozenAt[pi];
    if (z) return { surface: { ...(z.face.surface as Surface), id: `${id}_s${pi}` }, sense: z.face.sense };
    if (s.kind === 'nurbs') return { surface: s.S, sense: s.sense * p.out > 0 ? 'forward' : 'reversed' };
    // (A plane or cylinder piece is spanned over its edges' control points in its own coordinates.)
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    const faceLoops = loops[pi];
    if (s.kind === 'plane') {
      const ox = s.o[0], oy = s.o[1], oz = s.o[2];
      const e1x = s.e1[0], e1y = s.e1[1], e1z = s.e1[2];
      const e2x = s.e2[0], e2y = s.e2[1], e2z = s.e2[2];
      for (let li = 0; li < faceLoops.length; li++) {
        const ring = faceLoops[li];
        for (let ui = 0; ui < ring.length; ui++) {
          const cps = edgeList[ring[ui].index].curve.controlPoints;
          for (let ci = 0; ci < cps.length; ci++) {
            const x = cps[ci], dx = x[0] - ox, dy = x[1] - oy, dz = x[2] - oz;
            const u = dx * e1x + dy * e1y + dz * e1z, v = dx * e2x + dy * e2y + dz * e2z;
            if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
          }
        }
      }
      const at = (u: number, v: number) => to3(p.face, [u, v]), pad = tol;
      // ∂S/∂u × ∂S/∂v = e1 × e2 = n.
      return { surface: { kind: 'surface', id: `${id}_s${pi}`, degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
        controlPoints: [[at(u0 - pad, v0 - pad), at(u0 - pad, v1 + pad)], [at(u1 + pad, v0 - pad), at(u1 + pad, v1 + pad)]], weights: [[1, 1], [1, 1]] }, sense: p.out > 0 ? 'forward' : 'reversed' };
    }
    const cx = s.c[0], cy = s.c[1], cz = s.c[2];
    const ax = s.a[0], ay = s.a[1], az = s.a[2];
    const e1x = s.e1[0], e1y = s.e1[1], e1z = s.e1[2];
    const e2x = s.e2[0], e2y = s.e2[1], e2z = s.e2[2];
    const sr = s.s * s.r, ref = s.ref;
    const angleOf = (x: readonly number[]): number => {
      const dx = x[0] - cx, dy = x[1] - cy, dz = x[2] - cz;
      return Math.atan2(dx * e2x + dy * e2y + dz * e2z, dx * e1x + dy * e1y + dz * e1z);
    };
    for (let li = 0; li < faceLoops.length; li++) {
      const ring = faceLoops[li];
      for (let ui = 0; ui < ring.length; ui++) {
        const cps = edgeList[ring[ui].index].curve.controlPoints;
        for (let ci = 0; ci < cps.length; ci++) {
          const x = cps[ci], dx = x[0] - cx, dy = x[1] - cy, dz = x[2] - cz;
          const th = Math.atan2(dx * e2x + dy * e2y + dz * e2z, dx * e1x + dy * e1y + dz * e1z);
          const u = sr * (ref + wrap(th - ref)), v = dx * ax + dy * ay + dz * az;
          if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
        }
      }
    }
    // An arc of the cylinder from the smallest to the largest θ (CCW about a) extruded along a: ∂u × ∂v is radial.
    let th0 = Math.min(u0, u1) / (s.s * s.r), th1 = Math.max(u0, u1) / (s.s * s.r);
    let lo = Math.min(th0, th1), hi = Math.max(th0, th1);
    // When s.ref ± π cuts through a partial cylinder face (e.g. near-tangent cylinder intersections, #4594),
    // wrap(th - ref) splits the loop across -π/+π and produces a near-360° open chart with its seam slicing
    // through an interior edge. Continuously unwrapping each loop along its coedge traversal yields the exact
    // branch-cut-free angular span [uLo, uHi] whenever the face is null-homotopic on S¹ and spans < 2π.
    if (faceLoops.length > 0 && faceLoops[0].length > 0) {
      const unwrapRing = (ring: readonly (typeof faceLoops)[number][number][], seedTh: number | null): { lo: number; hi: number; delta: number } | null => {
        let curTh: number | null = null;
        let firstTh = 0;
        let rLo = Infinity, rHi = -Infinity;
        for (let ui = 0; ui < ring.length; ui++) {
          const use = ring[ui];
          const curve = edgeList[use.index].curve;
          const cps = curve.controlPoints;
          const [t0, t1] = curveDomain(curve);
          const ev = curve.degree > 1 ? curveEvaluator(curve) : null;
          const nSamp = ev ? Math.max(8, Math.min(32, cps.length)) : Math.max(1, cps.length - 1);
          let edgeLo = Infinity, edgeHi = -Infinity;
          for (let k = 0; k <= nSamp; k++) {
            const frac = use.sense === 'forward' ? k / nSamp : 1 - k / nSamp;
            const pt = ev ? ev(t0 + (t1 - t0) * frac) : cps[Math.round(frac * (cps.length - 1))];
            const raw = angleOf(pt);
            if (curTh === null) {
              curTh = seedTh === null ? raw : seedTh + wrap(raw - seedTh);
              firstTh = curTh;
            } else {
              curTh += wrap(raw - curTh);
            }
            if (curTh < edgeLo) edgeLo = curTh;
            if (curTh > edgeHi) edgeHi = curTh;
            if (curTh < rLo) rLo = curTh;
            if (curTh > rHi) rHi = curTh;
          }
          // Also include control points snapped to this edge's continuously unwrapped angle span.
          if (curTh !== null) {
            const edgeMid = 0.5 * (edgeLo + edgeHi);
            for (let ci = 0; ci < cps.length; ci++) {
              const raw = angleOf(cps[ci]);
              const uTh = edgeMid + wrap(raw - edgeMid);
              if (uTh < rLo) rLo = uTh;
              if (uTh > rHi) rHi = uTh;
            }
          }
        }
        return curTh === null ? null : { lo: rLo, hi: rHi, delta: curTh - firstTh };
      };
      const outerSpan = unwrapRing(faceLoops[0], null);
      if (outerSpan && Math.abs(outerSpan.delta) < 1e-3 && outerSpan.hi - outerSpan.lo < TWO_PI - 1e-5) {
        let uLo = outerSpan.lo, uHi = outerSpan.hi;
        let ok = true;
        const mid = 0.5 * (uLo + uHi);
        for (let li = 1; li < faceLoops.length; li++) {
          const innerSpan = unwrapRing(faceLoops[li], mid);
          if (!innerSpan || Math.abs(innerSpan.delta) >= 1e-3) { ok = false; break; }
          if (innerSpan.lo < uLo) uLo = innerSpan.lo;
          if (innerSpan.hi > uHi) uHi = innerSpan.hi;
        }
        if (ok && uHi - uLo < TWO_PI - 1e-5) {
          lo = uLo;
          hi = uHi;
        }
      }
    }
    const base: Curve3 = { kind: 'arc', c: add(s.c, scale(s.a, v0)), n: s.a, r: s.r, u: unit(add(scale(s.e1, Math.cos(lo)), scale(s.e2, Math.sin(lo)))), sweep: Math.max(hi - lo, 1e-9) };
    const curve = nurbs(base, `${id}_b${pi}`, arcAt(base, 0), arcAt(base, base.sweep));
    return { surface: { kind: 'surface', id: `${id}_s${pi}`, degreeU: curve.degree, degreeV: 1, knotsU: [...curve.knots], knotsV: [0, 0, 1, 1],
      controlPoints: curve.controlPoints.map(q => [q, add(q, scale(s.a, v1 - v0))]), weights: curve.weights.map(w => [w, w]) }, sense: s.s * p.out > 0 ? 'forward' : 'reversed' };
  };
  const faceInput = (pi: number) => {
    const chart = surface(pi), inherited = pieces[pi].face.nativeRulings, z = frozenAt[pi];
    const analytic = z ? z.face.analytic : analyticDescriptorForPiece(pieces[pi].face.surf, pieces[pi].out, pieces[pi].face.analytic, chart.surface);
    const roundoff = inherited ? 512 * Number.EPSILON * Math.max(1, geometryScaleMM(chart.surface.controlPoints.flat())) : 0;
    return { id: 'f' + pi, name: faceNames[pi], ...chart, ...(analytic ? { analytic } : {}), loops: loops[pi].map((uses2, li) => ({
      kind: li === 0 ? 'outer' as const : 'inner' as const,
      uses: uses2.map(u => {
        const edge = edgeList[u.index].curve;
        // The Boolean rebuilds the retained cylinder or planar peer. Rebind its inherited whole
        // ruling to that final chart, never copy the old UV coordinates onto the new surface.
        const pcurve = inherited?.some(source => rulingDirection(edge, source.controlPoints, roundoff) !== undefined)
          ? cylinderRulingBinding(edge, chart.surface, roundoff) ?? planarRulingBinding(edge, chart.surface, roundoff) : undefined;
        return pcurve ? { edge: u.edge, sense: u.sense, pcurve } : { edge: u.edge, sense: u.sense };
      }),
    })) };
  };
  if (droppedSpurPieces.size > 0) {
    for (const pi of droppedSpurPieces) {
      for (const ring of loops[pi]) {
        for (const u of ring) useCount[u.index] = Math.max(0, useCount[u.index] - 1);
      }
    }
  }
  const usedEdges: (typeof edgeList)[number][] = [];
  const usedVertices = new Set<string>();
  for (let i = 0; i < edgeList.length; i++) {
    if (useCount[i] === 0) continue;
    const e = edgeList[i];
    usedEdges.push(e);
    usedVertices.add(e.vertices[0]);
    usedVertices.add(e.vertices[1]);
  }
  let builtBodies: { id: string; kind: 'solid' | 'general' | 'sheet'; shells: { id: string; closed: boolean; faces: ReturnType<typeof faceInput>[] }[] }[];
  if (sheetMode) {
    builtBodies = [{
      id: `${id}_body0`,
      kind: 'sheet',
      shells: [...shells.values()].map((members, si) => ({ id: 's' + si, closed: false, faces: members.map(faceInput) })),
    }];
  } else if (!keepNonManifold) {
    builtBodies = bodies.map((bd, k) => ({
      id: `${id}_body${k}`,
      kind: 'solid' as const,
      shells: [bd.outer].concat(bd.cavities).map((g, si) => ({ id: 's' + si, closed: true, faces: g.members.map(faceInput) })),
    }));
  } else {
    // Group touching lumps (sharing any non-manifold edge or shared vertex) into one `'general'` body (#9).
    const bParent = Array.from({ length: bodies.length }, (_, i) => i);
    const bFind = (x: number): number => { while (bParent[x] !== x) x = bParent[x] = bParent[bParent[x]]; return x; };
    const bUnion = (x: number, y: number) => { const rx = bFind(x), ry = bFind(y); if (rx !== ry) bParent[rx] = ry; };
    const pieceBody = new Int32Array(pieces.length).fill(-1);
    bodies.forEach((bd, bi) => {
      for (const g of [bd.outer].concat(bd.cavities)) for (const pi of g.members) pieceBody[pi] = bi;
    });
    const edgeOwners = new Map<number, number>();
    const vertOwners = new Map<string, number>();
    for (let pi = 0; pi < loops.length; pi++) {
      const bi = pieceBody[pi];
      if (bi < 0) continue;
      for (const ring of loops[pi]) {
        for (const u of ring) {
          const prevE = edgeOwners.get(u.index);
          if (prevE !== undefined && prevE !== bi) bUnion(prevE, bi);
          else edgeOwners.set(u.index, bi);
          const ev = edgeList[u.index].vertices;
          for (let vk = 0; vk < 2; vk++) {
            const prevV = vertOwners.get(ev[vk]);
            if (prevV !== undefined && prevV !== bi) bUnion(prevV, bi);
            else vertOwners.set(ev[vk], bi);
          }
        }
      }
    }
    const grouped = new Map<number, number[]>();
    for (let bi = 0; bi < bodies.length; bi++) {
      const r = bFind(bi);
      const list = grouped.get(r);
      if (list) list.push(bi); else grouped.set(r, [bi]);
    }
    let outIdx = 0;
    builtBodies = [];
    for (const members of grouped.values()) {
      const allShells: ShellGroup[] = [];
      for (const bi of members) allShells.push(bodies[bi].outer, ...bodies[bi].cavities);
      const isGeneral = members.length > 1 || hasNonManifoldEdge || hadPinchedFace;
      builtBodies.push({
        id: `${id}_body${outIdx++}`,
        kind: isGeneral ? 'general' : 'solid',
        shells: allShells.map((g, si) => ({ id: 's' + si, closed: true, faces: g.members.map(faceInput) })),
      });
    }
  }
  const result = buildBrep({ source: { family: 'analytic-boolean', id },
    vertices: vertexList.filter(v => usedVertices.has(v.id)),
    edges: usedEdges,
    bodies: builtBodies,
    tolerance: Math.max(tol, inputTol) });
  // Solids that touch at a vertex give a non-manifold result; refuse it plainly (unless `nonManifold: 'keep'`).
  const report = checkBrep(result, keepNonManifold ? { allowNonManifold: true } : undefined);
  if (!report.valid) throw new BrepError('TOPOLOGY', `analytic Boolean: the result is not a manifold solid (the inputs touch along an edge or at a vertex): ${report.issues[0]}`, report);
  // A collapsed sliver (above) can leave a face's loops crossing — a wrong body, its volume off: refused, typed (D186).
  if (collapsed && !keepNonManifold) {
    const strict = checkBrep(result, { strict: true });
    if (!strict.valid) throw new BrepError('GEOMETRY', `analytic Boolean: the inputs graze within ${+(vertexMergeTol).toPrecision(3)} mm (the merge radius) and the sliver between them cannot be built: ${strict.issues[0]}`, strict);
  }
  if (!sheetMode) propagateFrozenFaceCache(result, frozenAt, bodies, tol);
  if (trace) {
    const edgeSources = trace.edgeOwners ? new Map<string, BooleanEdgeSource>() : undefined;
    if (edgeSources) {
      const outputIds = new Set(result.edges.map(edge => edge.id));
      for (const edge of edges) {
        if (!outputIds.has(edge.id)) continue;
        // The first selected edge wins in edgeOf. A later coincident native copy does not supply its provenance.
        let curve: Curve, t0: number, t1: number;
        if (edge.curve) { curve = edge.curve; [t0, t1] = curveDomain(curve); }
        else if (edge.k?.kind === 'param' && edge.k.src) { curve = edge.k.src; t0 = edge.k.t0; t1 = edge.k.t1; }
        else continue;
        const owners = trace.edgeOwners!.get(curve);
        if (owners) edgeSources.set(edge.id, { curve, t0, t1, owners });
      }
    }
    recordFaceSources(result, pieces, bodies, id, trace, edgeSources);
  }
  return result;
}
