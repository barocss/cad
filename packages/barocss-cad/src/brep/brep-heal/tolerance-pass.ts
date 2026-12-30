import { add, cross, dist, len, sub, dotSub, div3 } from '../../core/vec3.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../../core/math.js';
import type { Point, Surface } from '../../types.js';
import { type Brep, type BrepFace, forEachFaceCoedge } from '../brep-core.js';
import { indexById, appendToMapArray } from '../../core/kernel-ssot-utils.js';

/**
 * Measures actual geometric gaps on edges/vertices whose declared tolerances are inflated (e.g.
 * external imports or loose stitch defaults past strict cap) and tightens them back down to the
 * measured geometric residual (#4390).
 */
function distanceToSurfaceApprox(surface: Surface, p: Point): number | null {
  if (
    surface.degreeU === 1
    && surface.degreeV === 1
    && surface.controlPoints.length === 2
    && surface.controlPoints[0].length === 2
  ) {
    const [[p00, p01], [p10, p11]] = surface.controlPoints;
    const u = sub(p10, p00);
    const v = sub(p01, p00);
    const n = cross(u, v);
    const nl = len(n);
    if (nl > 1e-12 && dist(p11, add(p10, v)) <= 1e-9 * Math.max(1, len(u), len(v))) {
      return Math.abs(dotSub(p, p00, div3(n, nl)));
    }
  }
  // General NURBS surface: coarse 12x12 grid + damped coordinate descent
  const dom = surfaceDomain(surface);
  const u0 = dom.u[0], u1 = dom.u[1], v0 = dom.v[0], v1 = dom.v[1];
  let bestU = 0.5 * (u0 + u1), bestV = 0.5 * (v0 + v1), bestD = Infinity;
  const N = 12;
  for (let i = 0; i <= N; i++) {
    const u = u0 + (u1 - u0) * i / N;
    for (let j = 0; j <= N; j++) {
      const v = v0 + (v1 - v0) * j / N;
      const d = dist(evaluateSurface(surface, u, v), p);
      if (d < bestD) { bestD = d; bestU = u; bestV = v; }
    }
  }
  let stepU = (u1 - u0) / N, stepV = (v1 - v0) / N;
  for (let iter = 0; iter < 24 && bestD > 1e-12; iter++) {
    let improved = false;
    for (const [du, dv] of [[stepU, 0], [-stepU, 0], [0, stepV], [0, -stepV]]) {
      const nu = Math.min(u1, Math.max(u0, bestU + du));
      const nv = Math.min(v1, Math.max(v0, bestV + dv));
      const d = dist(evaluateSurface(surface, nu, nv), p);
      if (d < bestD) { bestD = d; bestU = nu; bestV = nv; improved = true; }
    }
    if (!improved) { stepU *= 0.5; stepV *= 0.5; }
  }
  return Number.isFinite(bestD) ? bestD : null;
}

export function tightenOversizedTolerancesPass(brep: Brep): Brep {
  const TIGHTEN_TRIGGER = 1e-4;
  const MIN_TIGHT_TOL = 1e-6;
  const hasOversizedEdge = brep.edges.some(e => e.tolerance > TIGHTEN_TRIGGER);
  const hasOversizedVertex = brep.vertices.some(v => v.tolerance > TIGHTEN_TRIGGER);
  if (!hasOversizedEdge && !hasOversizedVertex) return brep;

  const vertexById = indexById(brep.vertices);
  const facesByEdge = new Map<string, BrepFace[]>();
  const coedgeById = indexById(brep.coedges);
  const loopById = indexById(brep.loops);
  for (const face of brep.faces) {
    forEachFaceCoedge(face, loopById, coedgeById, ce => { let list = facesByEdge.get(ce.edge);
        if (!list) { list = []; facesByEdge.set(ce.edge, list); }
        if (!list.includes(face)) list.push(face); });
  }

  let changed = false;
  const nextEdges = hasOversizedEdge
    ? brep.edges.map(edge => {
        if (edge.tolerance <= TIGHTEN_TRIGGER || (edge.toleranceGrowth && edge.toleranceGrowth.length > 0)) return edge;
        const [t0, t1] = curveDomain(edge.curve);
        const v0 = vertexById.get(edge.vertices[0]);
        const v1 = vertexById.get(edge.vertices[1]);
        let maxGap = 0;
        const p0 = evaluateCurve(edge.curve, t0);
        const p1 = evaluateCurve(edge.curve, t1);
        if (v0) maxGap = Math.max(maxGap, dist(p0, v0.point));
        if (v1) maxGap = Math.max(maxGap, dist(p1, v1.point));
        const incFaces = facesByEdge.get(edge.id) ?? [];
        const samples: Point[] = [p0];
        for (let k = 1; k < 8; k++) samples.push(evaluateCurve(edge.curve, t0 + (t1 - t0) * k / 8));
        samples.push(p1);
        for (const face of incFaces) {
          if (face.surface.kind === 'facets') return edge;
          for (const pt of samples) {
            const d = distanceToSurfaceApprox(face.surface, pt);
            if (d === null) return edge;
            if (d > maxGap) maxGap = d;
          }
        }
        const tightened = Math.max(MIN_TIGHT_TOL, maxGap * 2);
        if (tightened < edge.tolerance * 0.99) {
          changed = true;
          const { toleranceGrowth, ...rest } = edge;
          const keptGrowth = toleranceGrowth?.filter(rec => rec.newTolMM <= tightened + 1e-15);
          return { ...rest, tolerance: tightened, ...(keptGrowth && keptGrowth.length > 0 ? { toleranceGrowth: keptGrowth } : {}) };
        }
        return edge;
      })
    : brep.edges;

  let nextVertices = brep.vertices;
  if (hasOversizedVertex) {
    const endpointsByV = new Map<string, Point[]>();
    for (const edge of nextEdges) {
      const [t0, t1] = curveDomain(edge.curve);
      const p0 = evaluateCurve(edge.curve, t0);
      const p1 = evaluateCurve(edge.curve, t1);
      appendToMapArray(endpointsByV, edge.vertices[0], p0);
      appendToMapArray(endpointsByV, edge.vertices[1], p1);
    }
    nextVertices = brep.vertices.map(v => {
      if (v.tolerance <= TIGHTEN_TRIGGER || (v.toleranceGrowth && v.toleranceGrowth.length > 0)) return v;
      const eps = endpointsByV.get(v.id);
      if (!eps || eps.length === 0) return v;
      let maxGap = 0;
      for (const p of eps) {
        const d = dist(v.point, p);
        if (d > maxGap) maxGap = d;
      }
      const tightened = Math.max(MIN_TIGHT_TOL, maxGap * 2);
      if (tightened < v.tolerance * 0.99) {
        changed = true;
        const { toleranceGrowth, ...rest } = v;
        const keptGrowth = toleranceGrowth?.filter(rec => rec.newTolMM <= tightened + 1e-15);
        return { ...rest, tolerance: tightened, ...(keptGrowth && keptGrowth.length > 0 ? { toleranceGrowth: keptGrowth } : {}) };
      }
      return v;
    });
  }

  if (!changed) return brep;
  return { ...brep, edges: nextEdges, vertices: nextVertices };
}
