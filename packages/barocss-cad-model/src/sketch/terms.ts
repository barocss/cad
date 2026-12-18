// Explicit sketch constraints and point-to-point dimensions as the kernel's numerical solver terms.
// Edges and points are an outline's segment and point indices (see profile.ts); horizontal and vertical
// edges are kept in the outline's own `hv` lists, so they are not rules.
import type { solveXYNumericalSketch } from '@barocss/cad-solver/sketch';
import { endpointPerpendicular, hasEndpointMarker } from './endpointPerpendicular';
import { patternOffset, type SketchLinearPattern } from './linearPattern';

type Doc = Parameters<typeof solveXYNumericalSketch>[0];
export type KernelConstraint = Doc['constraints'][number];
export type KernelSegment = Doc['segments'][number];
export type KernelPoint = Doc['points'][number];

import type { SketchRule } from '../doc/sketchTypes';
import type { XY as P2 } from '../doc/drawingTypes';
export type { AxisDiameterRule, EdgeCircleGapRule, PatternCopyDimRule, SketchRevolutionAxis, SketchRule } from '../doc/sketchTypes';

const angle = (v: P2) => Math.atan2(v[1], v[0]);
const wrap = (a: number) => { const w = Math.atan2(Math.sin(a), Math.cos(a)); return w === -Math.PI ? Math.PI : w; };
const nearest = (current: number, options: number[]) => options.reduce((best, o) => Math.abs(wrap(current - o)) < Math.abs(wrap(current - best)) ? o : best);
function arcCenterRadius(a: P2, b: P2, bulge: number): { center: P2; radius: number } {
  const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const m: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const nx = -(b[1] - a[1]) / chord, ny = (b[0] - a[0]) / chord;
  const d = (chord / 2) * (1 - bulge * bulge) / (2 * bulge);
  const center: P2 = [m[0] + nx * d, m[1] + ny * d];
  return { center, radius: Math.hypot(a[0] - center[0], a[1] - center[1]) };
}

/** The angle a parallel / perpendicular rule holds between edges a and b, chosen nearest the current drawing. */
export function ruleAngle(kind: 'parallel' | 'perpendicular', points: readonly P2[], a: number, b: number): number {
  const n = points.length, dir = (i: number): P2 => [points[(i + 1) % n][0] - points[i][0], points[(i + 1) % n][1] - points[i][1]];
  return nearest(wrap(angle(dir(b)) - angle(dir(a))), kind === 'parallel' ? [0, Math.PI] : [Math.PI / 2, -Math.PI / 2]);
}

/**
 * The angle between straight edges a and b as a user reads it: when they share a point, between the edges
 * going out from it; otherwise between their drawn directions. `degrees` is in [0, 180], `sign` the turn
 * from a to b, and `flip` how many half turns (−1, 0, 1) the drawn directions add to it.
 */
export function edgeAngle(points: readonly P2[], a: number, b: number): { degrees: number; sign: number; flip: number } {
  const n = points.length, dir = (i: number): P2 => [points[(i + 1) % n][0] - points[i][0], points[(i + 1) % n][1] - points[i][1]];
  // From the shared point, an edge that ends there runs backwards.
  const fa = (a + 1) % n === b ? 1 : 0, fb = !fa && (b + 1) % n === a ? 1 : 0;
  const u = dir(a), w = dir(b), su: P2 = fa ? [-u[0], -u[1]] : u, sw: P2 = fb ? [-w[0], -w[1]] : w;
  const t = wrap(angle(sw) - angle(su));
  return { degrees: Math.abs(t) * 180 / Math.PI, sign: t < 0 ? -1 : 1, flip: fb - fa };
}

/**
 * Solver segments and constraints for the rules. Point i is `p<i>`, straight edge i `s<i>`, arc i's centre
 * `c<i>`; a distance adds its own segment between its points. An axis distance adds two helper points
 * beside its points (each tied to its point across the axis, the first at a set offset) and the measured
 * segment between them, so it never collapses when the points line up. Rules that no longer fit the
 * outline (an edge that became an arc, a point that is gone) are skipped.
 */
export function ruleTerms(
  rules: readonly SketchRule[],
  points: readonly P2[],
  bulges: readonly number[],
  circles: readonly P2[] = [],
  radii: readonly number[] = [],
  patterns: readonly SketchLinearPattern[] = [],
): { points: KernelPoint[]; segments: KernelSegment[]; constraints: KernelConstraint[] } {
  const n = points.length, line = (i: number) => i >= 0 && i < n && !bulges[i], arc = (i: number) => i >= 0 && i < n && !!bulges[i], point = (i: number) => i >= 0 && i < n;
  const helpers: KernelPoint[] = [], segments: KernelSegment[] = [], constraints: KernelConstraint[] = [];
  /** A circle centre as a solver point `k<j>` (added once). */
  const centre = (j: number) => { if (!helpers.some(h => h.id === 'k' + j)) helpers.push({ id: 'k' + j, position: [circles[j][0], circles[j][1]] }); return 'k' + j; };
  /** A straight (m null) or axis (m 0: X, 1: Y) distance between solver points ia and ib at a and b. */
  const distance = (k: number, ia: string, a: P2, ib: string, b: P2, m: 0 | 1 | null, value: number) => {
    const id = 'u' + k;
    if (m === null) {
      segments.push({ id: 'd' + k, startPointId: ia, endPointId: ib });
      constraints.push({ id, kind: 'length', segmentId: 'd' + k, length: value }); return;
    }
    // Measured along axis m; the helpers sit 10 mm past both points across it (axis o).
    const o = 1 - m, across = Math.max(a[o], b[o]) + 10, along = Math.abs(b[m] - a[m]) >= 0.01 ? b[m] : a[m] + value;
    const at = (u: number, v: number): P2 => m === 0 ? [u, v] : [v, u];
    helpers.push({ id: 'ha' + k, position: at(a[m], across) }, { id: 'hb' + k, position: at(along, across) });
    const tie = m === 0 ? 'vertical' : 'horizontal', run = m === 0 ? 'horizontal' : 'vertical';
    segments.push({ id: 'xa' + k, startPointId: ia, endPointId: 'ha' + k }, { id: 'xb' + k, startPointId: ib, endPointId: 'hb' + k },
      { id: 'xm' + k, startPointId: 'ha' + k, endPointId: 'hb' + k });
    constraints.push({ id: id + 'a', kind: tie, segmentId: 'xa' + k }, { id: id + 'o', kind: 'length', segmentId: 'xa' + k, length: across - a[o] },
      { id: id + 'b', kind: tie, segmentId: 'xb' + k }, { id: id + 'r', kind: run, segmentId: 'xm' + k }, { id, kind: 'length', segmentId: 'xm' + k, length: value });
  };
  // Every attached circle's centre is solved (an unplaced one shows as its two free degrees of freedom).
  circles.forEach((_, j) => centre(j));
  rules.forEach((r, k) => {
    const id = 'u' + k;
    if (r.kind === 'perpendicular' && hasEndpointMarker(r)) {
      const match = endpointPerpendicular(points, bulges, r.a, r.b);
      if (r.at === 'shared-endpoint' && match)
        constraints.push({ id, kind: 'signed-angle', segmentA: 's' + match.line, segmentB: match.radiusSegment, angle: match.angle });
    } else if ((r.kind === 'parallel' || r.kind === 'perpendicular') && line(r.a) && line(r.b))
      constraints.push({ id, kind: 'signed-angle', segmentA: 's' + r.a, segmentB: 's' + r.b, angle: ruleAngle(r.kind, points, r.a, r.b) });
    else if (r.kind === 'equal' && line(r.a) && line(r.b)) constraints.push({ id, kind: 'equal-length', segmentA: 's' + r.a, segmentB: 's' + r.b });
    else if (r.kind === 'fix' && point(r.point)) constraints.push({ id, kind: 'fixed', pointId: 'p' + r.point, target: [r.at[0], r.at[1]] });
    else if (r.kind === 'coincident' && point(r.point) && arc(r.arc)) constraints.push({ id, kind: 'coincident', pointA: 'p' + r.point, pointB: 'c' + r.arc });
    else if ((r.kind === 'distance' || r.kind === 'dx' || r.kind === 'dy') && point(r.a) && point(r.b) && r.a !== r.b)
      distance(k, 'p' + r.a, points[r.a], 'p' + r.b, points[r.b], r.kind === 'distance' ? null : r.kind === 'dx' ? 0 : 1, r.value);
    else if ((r.kind === 'cdist' || r.kind === 'cdx' || r.kind === 'cdy') && point(r.a) && r.circle >= 0 && r.circle < circles.length)
      distance(k, 'p' + r.a, points[r.a], centre(r.circle), circles[r.circle], r.kind === 'cdist' ? null : r.kind === 'cdx' ? 0 : 1, r.value);
    else if (r.kind === 'cedge' && line(r.edge) && r.circle >= 0 && r.circle < circles.length)
      distance(k, 'p' + r.edge, points[r.edge], centre(r.circle), circles[r.circle], r.axis, r.value);
    else if (r.kind === 'cgap' && line(r.edge) && r.circle >= 0 && r.circle < circles.length
      && (r.axis === 0 || r.axis === 1) && (r.side === -1 || r.side === 1)
      && Number.isFinite(r.value) && r.value > 0 && Number.isFinite(radii[r.circle]) && radii[r.circle] > 0)
      distance(k, 'p' + r.edge, points[r.edge], centre(r.circle), circles[r.circle], r.axis, r.value + radii[r.circle]);
    else if ((r.kind === 'ccdist' || r.kind === 'ccdx' || r.kind === 'ccdy') && r.a !== r.b && r.a >= 0 && r.b >= 0 && r.a < circles.length && r.b < circles.length)
      distance(k, centre(r.a), circles[r.a], centre(r.b), circles[r.b], r.kind === 'ccdist' ? null : r.kind === 'ccdx' ? 0 : 1, r.value);
    else if (r.kind === 'symmetric' && point(r.a) && point(r.b) && r.a !== r.b && line(r.line)) {
      // A helper M: the pair's middle (a–M and M–b in line and of one length), on the edge's line (in line
      // with its end farther from M), and the pair square to the edge.
      const A = points[r.a], B = points[r.b], la = r.line, lb = (r.line + 1) % n, L0 = points[la], L1 = points[lb];
      const M: P2 = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2], far = Math.hypot(M[0] - L0[0], M[1] - L0[1]) >= Math.hypot(M[0] - L1[0], M[1] - L1[1]) ? la : lb;
      helpers.push({ id: 'sm' + k, position: M });
      segments.push({ id: 'sa' + k, startPointId: 'p' + r.a, endPointId: 'sm' + k }, { id: 'sb' + k, startPointId: 'sm' + k, endPointId: 'p' + r.b },
        { id: 'sab' + k, startPointId: 'p' + r.a, endPointId: 'p' + r.b }, { id: 'sl' + k, startPointId: 'p' + far, endPointId: 'sm' + k });
      const dir = (p: P2, q: P2) => angle([q[0] - p[0], q[1] - p[1]]), edge = dir(L0, L1);
      const toM = far === la ? dir(L0, M) : dir(L1, M), across = dir(A, B);
      constraints.push({ id: id + 'c', kind: 'signed-angle', segmentA: 'sa' + k, segmentB: 'sb' + k, angle: 0 },
        { id: id + 'e', kind: 'equal-length', segmentA: 'sa' + k, segmentB: 'sb' + k },
        { id: id + 'm', kind: 'signed-angle', segmentA: 's' + r.line, segmentB: 'sl' + k, angle: nearest(wrap(toM - edge), [0, Math.PI, -Math.PI]) },
        { id, kind: 'signed-angle', segmentA: 's' + r.line, segmentB: 'sab' + k, angle: nearest(wrap(across - edge), [Math.PI / 2, -Math.PI / 2]) });
    }
    else if (r.kind === 'csym' && r.a !== r.b && r.a >= 0 && r.b >= 0 && r.a < circles.length && r.b < circles.length && line(r.line)) {
      const A = circles[r.a], B = circles[r.b], la = r.line, lb = (r.line + 1) % n, L0 = points[la], L1 = points[lb];
      const M: P2 = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2], far = Math.hypot(M[0] - L0[0], M[1] - L0[1]) >= Math.hypot(M[0] - L1[0], M[1] - L1[1]) ? la : lb;
      const ca = centre(r.a), cb = centre(r.b);
      helpers.push({ id: 'sm' + k, position: M });
      segments.push({ id: 'sa' + k, startPointId: ca, endPointId: 'sm' + k }, { id: 'sb' + k, startPointId: 'sm' + k, endPointId: cb },
        { id: 'sab' + k, startPointId: ca, endPointId: cb }, { id: 'sl' + k, startPointId: 'p' + far, endPointId: 'sm' + k });
      const dir = (p: P2, q: P2) => angle([q[0] - p[0], q[1] - p[1]]), edge = dir(L0, L1);
      const toM = far === la ? dir(L0, M) : dir(L1, M), across = dir(A, B);
      constraints.push({ id: id + 'c', kind: 'signed-angle', segmentA: 'sa' + k, segmentB: 'sb' + k, angle: 0 },
        { id: id + 'e', kind: 'equal-length', segmentA: 'sa' + k, segmentB: 'sb' + k },
        { id: id + 'm', kind: 'signed-angle', segmentA: 's' + r.line, segmentB: 'sl' + k, angle: nearest(wrap(toM - edge), [0, Math.PI, -Math.PI]) },
        { id, kind: 'signed-angle', segmentA: 's' + r.line, segmentB: 'sab' + k, angle: nearest(wrap(across - edge), [Math.PI / 2, -Math.PI / 2]) });
    }
    else if (r.kind === 'ctan' && line(r.edge) && r.circle >= 0 && r.circle < circles.length && radii[r.circle] > 0) {
      // The touching point F: on the edge's line (in line with its farther end), the circle's radius from
      // its centre, square to the edge.
      const a = points[r.edge], b = points[(r.edge + 1) % n], c = circles[r.circle], d: P2 = [b[0] - a[0], b[1] - a[1]], l2 = d[0] * d[0] + d[1] * d[1] || 1;
      const t = ((c[0] - a[0]) * d[0] + (c[1] - a[1]) * d[1]) / l2, F: P2 = [a[0] + d[0] * t, a[1] + d[1] * t], far = t < 0.5 ? (r.edge + 1) % n : r.edge;
      const off = Math.hypot(F[0] - c[0], F[1] - c[1]), cross = d[0] * (F[1] - c[1]) - d[1] * (F[0] - c[0]);
      // (Drawn through the centre: the side the edge runs to its left.)
      const side = off > 1e-9 ? Math.sign(cross) || 1 : 1, foot: P2 = off > 1e-9 ? F : [c[0] - d[1] / Math.sqrt(l2) * radii[r.circle], c[1] + d[0] / Math.sqrt(l2) * radii[r.circle]];
      helpers.push({ id: 'tf' + k, position: foot });
      segments.push({ id: 'tl' + k, startPointId: 'p' + far, endPointId: 'tf' + k }, { id: 'tr' + k, startPointId: centre(r.circle), endPointId: 'tf' + k });
      constraints.push({ id: id + 'l', kind: 'signed-angle', segmentA: 's' + r.edge, segmentB: 'tl' + k, angle: far === r.edge ? 0 : Math.PI },
        { id: id + 'p', kind: 'signed-angle', segmentA: 's' + r.edge, segmentB: 'tr' + k, angle: side * Math.PI / 2 }, { id, kind: 'length', segmentId: 'tr' + k, length: radii[r.circle] });
    }
    else if (r.kind === 'actan' && arc(r.arc) && r.circle >= 0 && r.circle < circles.length && radii[r.circle] > 0) {
      // Touching point T lies on the arc's circle (|T - C| = R_arc) and on the attached circle (|T - K| = r_c),
      // with radii C->T and K->T collinear (0 internal, pi external): +2 vars, 3 rows => net -1 DOF.
      const { center: C, radius: R } = arcCenterRadius(points[r.arc], points[(r.arc + 1) % n], bulges[r.arc]);
      const K = circles[r.circle], rc = radii[r.circle];
      const dx = K[0] - C[0], dy = K[1] - C[1], dist = Math.hypot(dx, dy);
      const external = Math.abs(dist - (R + rc)) <= Math.abs(dist - Math.abs(R - rc));
      const dirSign = !external && R < rc ? -1 : 1;
      const ux = dist > 1e-9 ? dirSign * dx / dist : 1, uy = dist > 1e-9 ? dirSign * dy / dist : 0;
      const tc: P2 = [C[0] + ux * R, C[1] + uy * R];
      const tk: P2 = [K[0] + ux * (external ? -rc : rc), K[1] + uy * (external ? -rc : rc)];
      let T: P2 = [(tc[0] + tk[0]) / 2, (tc[1] + tk[1]) / 2];
      if (Math.hypot(T[0] - C[0], T[1] - C[1]) < 0.01 || Math.hypot(T[0] - K[0], T[1] - K[1]) < 0.01) {
        T = [C[0] + ux * (R + 0.25 * rc), C[1] + uy * (R + 0.25 * rc)];
      }
      helpers.push({ id: 'at' + k, position: T });
      segments.push({ id: 'ata' + k, startPointId: 'c' + r.arc, endPointId: 'at' + k }, { id: 'atc' + k, startPointId: centre(r.circle), endPointId: 'at' + k });
      constraints.push(
        { id: id + 'r', kind: 'equal-length', segmentA: 'ata' + k, segmentB: 'ra' + r.arc },
        { id: id + 'c', kind: 'length', segmentId: 'atc' + k, length: rc },
        { id, kind: 'signed-angle', segmentA: 'ata' + k, segmentB: 'atc' + k, angle: external ? Math.PI : 0 },
      );
    }
    else if (r.kind === 'cctan' && r.a !== r.b && r.a >= 0 && r.b >= 0 && r.a < circles.length && r.b < circles.length && radii[r.a] > 0 && radii[r.b] > 0) {
      const A = circles[r.a], B = circles[r.b], ra = radii[r.a], rb = radii[r.b];
      const dist = Math.hypot(B[0] - A[0], B[1] - A[1]), ext = ra + rb, intr = Math.abs(ra - rb);
      const target = intr >= 0.001 && Math.abs(dist - intr) < Math.abs(dist - ext) ? intr : ext;
      segments.push({ id: 'ct' + k, startPointId: centre(r.a), endPointId: centre(r.b) });
      constraints.push({ id, kind: 'length', segmentId: 'ct' + k, length: target });
    }
    else if (r.kind === 'cconc' && r.a !== r.b && r.a >= 0 && r.b >= 0 && r.a < circles.length && r.b < circles.length)
      constraints.push({ id, kind: 'coincident', pointA: centre(r.a), pointB: centre(r.b) });
    else if (r.kind === 'carcconc' && arc(r.arc) && r.circle >= 0 && r.circle < circles.length)
      constraints.push({ id, kind: 'coincident', pointA: 'c' + r.arc, pointB: centre(r.circle) });
    else if (r.kind === 'angle' && line(r.a) && line(r.b)) {
      const e = edgeAngle(points, r.a, r.b);
      constraints.push({ id, kind: 'signed-angle', segmentA: 's' + r.a, segmentB: 's' + r.b, angle: wrap(e.sign * r.value * Math.PI / 180 + e.flip * Math.PI) });
    }
    else if (r.kind === 'adia' && point(r.point)
      && (r.axis === 'x' || r.axis === 'y') && (r.side === -1 || r.side === 1)
      && Number.isFinite(r.value) && r.value >= 0.002) {
      // Exact signed radial lock: fix one helper at (side * D/2, across) and tie the point to it along the free axis.
      const m = r.axis === 'y' ? 0 : 1, o = 1 - m;
      const target = r.side * (r.value / 2);
      const coords = points.map(pt => pt[o]);
      const minAcross = Math.min(...coords), maxAcross = Math.max(...coords);
      const offset = Math.max(1000, (maxAcross - minAcross) * 4);
      const across = maxAcross + offset <= 5e5 ? maxAcross + offset : minAcross - offset;
      const anchorPos: P2 = m === 0 ? [target, across] : [across, target];
      helpers.push({ id: 'ap' + k, position: anchorPos });
      segments.push({ id: 'as' + k, startPointId: 'ap' + k, endPointId: 'p' + r.point });
      constraints.push(
        { id: id + 'f', kind: 'fixed', pointId: 'ap' + k, target: anchorPos },
        { id, kind: m === 0 ? 'vertical' : 'horizontal', segmentId: 'as' + k },
      );
    }
    else if ((r.kind === 'pcdx' || r.kind === 'pcdy') && point(r.a)
      && (r.side === -1 || r.side === 1) && Number.isFinite(r.value) && r.value >= 0.001) {
      const pat = patterns.find(p => p.id === r.pattern);
      if (pat && Number.isInteger(r.ordinal) && r.ordinal >= 1 && r.ordinal < pat.count
        && pat.seedCircle >= 0 && pat.seedCircle < circles.length) {
        // Exact signed offset chain: C_seed[m] - p_a[m] = side * value - offset[m],
        // encoded with 3 helpers (+6 vars) and 7 scalar equations => net -1 DOF on seed, zero extra DOF,
        // and strictly positive segment lengths even when C_seed[m] - p_a[m] <= 0.
        const m: 0 | 1 = r.kind === 'pcdx' ? 0 : 1, o = 1 - m;
        const aPt = points[r.a], seedPt = circles[pat.seedCircle];
        const off = patternOffset(pat, r.ordinal);
        const targetDelta = r.side * r.value - off[m];
        const across = Math.max(aPt[o], seedPt[o]) + 10;
        const shift = Math.max(20, Math.abs(targetDelta) + 20, Math.abs(seedPt[m] - aPt[m]) + 20);
        const at = (u: number, v: number): P2 => m === 0 ? [u, v] : [v, u];
        const hp = 'pp' + k, h0 = 'p0' + k, hb = 'pb' + k;
        helpers.push(
          { id: hp, position: at(aPt[m], across) },
          { id: h0, position: at(aPt[m] - shift, across) },
          { id: hb, position: at(seedPt[m], across) },
        );
        const tie = m === 0 ? 'vertical' : 'horizontal', run = m === 0 ? 'horizontal' : 'vertical';
        segments.push(
          { id: 'pt' + k, startPointId: 'p' + r.a, endPointId: hp },
          { id: 'ps' + k, startPointId: hp, endPointId: h0 },
          { id: 'pm' + k, startPointId: h0, endPointId: hb },
          { id: 'pk' + k, startPointId: centre(pat.seedCircle), endPointId: hb },
        );
        constraints.push(
          { id: id + 'a', kind: tie, segmentId: 'pt' + k },
          { id: id + 'o', kind: 'length', segmentId: 'pt' + k, length: across - aPt[o] },
          { id: id + 's', kind: run, segmentId: 'ps' + k },
          { id: id + 'l', kind: 'length', segmentId: 'ps' + k, length: shift },
          { id: id + 'r', kind: run, segmentId: 'pm' + k },
          { id: id + 'm', kind: 'length', segmentId: 'pm' + k, length: shift + targetDelta },
          { id, kind: tie, segmentId: 'pk' + k },
        );
      }
    }
  });
  return { points: helpers, segments, constraints };
}
