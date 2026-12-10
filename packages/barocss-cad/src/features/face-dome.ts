// Solid -> Modify -> Dome (#2815):
// Builds an exact closed watertight 2-manifold convex (raised) or concave (dished)
// spherical or elliptical dome solid fitted to any planar circular, rectangular, or
// polygonal face loop, ready for clean non-tangent Boolean union or difference.
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { cross, dot, len, sub, unit } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import {
  buildBrep, checkBrep, lineCurve, type Brep, type BrepBuildInput, type BrepFaceInput,
} from '../brep/brep-core.js';
import { buildPlaneSurface, normalizeBrepEdgeNames } from '../brep/freeform-surface-utils.js';
import type { Curve, Point } from '../types.js';

export type FaceDomeShape = 'elliptical' | 'spherical';
export type FaceDomeDirection = 'convex' | 'concave';

export interface FaceDomeOptions {
  readonly id?: string;
  /** Ordered 2D CCW boundary polygon points [u, v] in the face plane frame (mm). */
  readonly boundary2D: readonly (readonly [number, number])[];
  /** Dome rise (convex) or dish depth (concave) in mm. */
  readonly height: number;
  /** Dome meridian curvature law. */
  readonly shape: FaceDomeShape;
  /** Convex (raised outward) or concave (dished inward). */
  readonly direction: FaceDomeDirection;
  /** Smooth multi-ring pillow dome (true) vs faceted architectural dome (false). */
  readonly continuous?: boolean;
  /** Perimeter flat seating flange inset in mm (default 0). */
  readonly inset?: number;
  /** Radial/axial embed skirt depth for clean non-tangent Boolean integration (mm). */
  readonly embed?: number;
}

export interface FaceDomeReport {
  readonly shape: FaceDomeShape;
  readonly direction: FaceDomeDirection;
  readonly height: number;
  readonly inset: number;
  readonly continuous: boolean;
  readonly faceArea: number;
}

export class FaceDomeError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY' | 'CAPABILITY', detail: string) {
    super(`dome: ${detail}`, { code: refusal });
    this.name = 'FaceDomeError';
  }
}

/** Extract a clean ordered 2D CCW boundary polygon from a planar B-rep face's outer loop. */
export function extractPlanarFaceLoop2D(
  brep: Brep,
  faceId: string,
  origin: Point,
  e1: Point,
  e2: Point,
): [number, number][] {
  const face = brep.faces.find(f => f.id === faceId);
  if (!face) throw new FaceDomeError('REFERENCE', `face ${faceId} not found`);
  const loopsById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgesById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgesById = new Map(brep.edges.map(e => [e.id, e]));

  const outerLoop = face.loops.map(lid => loopsById.get(lid)).find(l => l && l.kind === 'outer');
  if (!outerLoop || !outerLoop.coedges.length) {
    throw new FaceDomeError('GEOMETRY', 'picked face has no outer boundary loop');
  }

  const project2 = (p: Point): [number, number] => {
    const d = sub(p, origin);
    return [dot(d, e1), dot(d, e2)];
  };

  const pts: [number, number][] = [];
  for (const cid of outerLoop.coedges) {
    const ce = coedgesById.get(cid);
    if (!ce) continue;
    const edge = edgesById.get(ce.edge);
    if (!edge) continue;
    const [t0, t1] = curveDomain(edge.curve);
    const isLine = edge.curve.degree === 1 && edge.curve.controlPoints.length === 2;
    const segs = isLine ? 4 : 12;
    for (let k = 0; k < segs; k++) {
      const f = k / segs;
      const t = ce.sense === 'forward' ? t0 + f * (t1 - t0) : t1 - f * (t1 - t0);
      const p2 = project2(evaluateCurve(edge.curve, t));
      const prev = pts[pts.length - 1];
      if (!prev || Math.hypot(p2[0] - prev[0], p2[1] - prev[1]) > 1e-4) {
        pts.push(p2);
      }
    }
  }

  // Drop closing duplicate if coincident with first point
  if (pts.length > 2 && Math.hypot(pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1]) < 1e-4) {
    pts.pop();
  }
  if (pts.length < 3) {
    throw new FaceDomeError('GEOMETRY', 'picked face boundary is degenerate');
  }

  // Ensure CCW orientation in (e1, e2)
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  if (area2 < 0) pts.reverse();
  return pts;
}

/** Build a closed watertight 2-manifold dome solid in local face coordinates (z=0 on face, +z along face normal). */
export function buildFaceDomeSolid(opts: FaceDomeOptions): { brep: Brep; faceArea: number } {
  const id = opts.id ?? 'dome';
  const { boundary2D, height: h, shape, direction } = opts;
  const continuous = opts.continuous !== false;
  const inset = opts.inset ?? 0;

  if (shape !== 'elliptical' && shape !== 'spherical') {
    throw new FaceDomeError('PARAMETER', 'dome shape must be "elliptical" or "spherical"');
  }
  if (direction !== 'convex' && direction !== 'concave') {
    throw new FaceDomeError('PARAMETER', 'dome direction must be "convex" or "concave"');
  }
  if (!(Number.isFinite(h) && h >= 0.3 && h <= 500)) {
    throw new FaceDomeError('PARAMETER', 'dome height must be between 0.3 and 500 mm');
  }
  if (!(Number.isFinite(inset) && inset >= 0)) {
    throw new FaceDomeError('PARAMETER', 'dome rim inset must be non-negative');
  }
  if (boundary2D.length < 3) {
    throw new FaceDomeError('GEOMETRY', 'dome boundary must have at least 3 points');
  }

  // Compute exact 2D polygon area and centroid
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  const K = boundary2D.length;
  for (let i = 0; i < K; i++) {
    const [x0, y0] = boundary2D[i];
    const [x1, y1] = boundary2D[(i + 1) % K];
    const cr = x0 * y1 - x1 * y0;
    area2 += cr;
    cx += (x0 + x1) * cr;
    cy += (y0 + y1) * cr;
  }
  const faceArea = Math.abs(area2) * 0.5;
  if (!(faceArea > 0.25)) {
    throw new FaceDomeError('GEOMETRY', 'picked face area is too small for a dome');
  }
  const c2: [number, number] = [cx / (3 * area2), cy / (3 * area2)];

  // Compute radial profile stats from centroid
  let rMin = Infinity;
  let rSum = 0;
  for (let i = 0; i < K; i++) {
    const r = Math.hypot(boundary2D[i][0] - c2[0], boundary2D[i][1] - c2[1]);
    if (r < rMin) rMin = r;
    rSum += r;
  }
  const rAvg = rSum / K;
  if (!(rMin > 0.25)) {
    throw new FaceDomeError('GEOMETRY', 'picked face is too narrow for a dome');
  }

  // Clean minimum seating bezel avoids coplanar side-wall overlap and sub-0.1 mm sliver rings in strict B-rep checks
  const minBezel = Math.min(0.4, Math.max(0.25, rMin * 0.025));
  const effInset = Math.max(inset, minBezel);
  if (effInset >= rMin * 0.85) {
    throw new FaceDomeError('PARAMETER', `rim inset (${inset} mm) exceeds available face width (max ${(rMin * 0.8).toFixed(2)} mm)`);
  }
  const shrinkScale = (rMin - effInset) / rMin;
  const rimPts: [number, number][] = boundary2D.map(p => [
    c2[0] + (p[0] - c2[0]) * shrinkScale,
    c2[1] + (p[1] - c2[1]) * shrinkScale,
  ]);
  const rRef = rAvg * shrinkScale;

  // Dome height law z(t) for radial fraction t in [0, 1] (t=1 at rim -> z=0, t=0 at apex -> z=h)
  const zOfT = (t: number): number => {
    if (t >= 1) return 0;
    if (t <= 0) return h;
    if (shape === 'elliptical') {
      return h * Math.sqrt(Math.max(0, 1 - t * t));
    }
    // Spherical circular-arc cap through (rRef, 0) and (0, h)
    const hEff = Math.min(h, rRef * 0.995);
    const Rs = (rRef * rRef + hEff * hEff) / (2 * hEff);
    const zArc = Math.sqrt(Math.max(0, Rs * Rs - (t * rRef) * (t * rRef))) - (Rs - hEff);
    return zArc * (h / hEff);
  };

  const sgn = direction === 'convex' ? 1 : -1;
  const embed = opts.embed ?? Math.min(0.45, Math.max(0.2, h * 0.15));
  const tol = linearToleranceMM(Math.max(rRef * 2, h, 20));
  const M = continuous ? 6 : 2;

  const vertices: { id: string; point: Point; tolerance: number }[] = [];
  const edges: { id: string; curve: Curve; vertices: [string, string]; tolerance: number }[] = [];
  const edgeMap = new Map<string, { id: string; v0: string; v1: string }>();
  const faces: BrepFaceInput[] = [];

  const addVertex = (p: Point): number => {
    const idx = vertices.length;
    vertices.push({ id: `${id}_v${idx}`, point: p, tolerance: tol });
    return idx;
  };

  const getEdge = (a: number, b: number): { edge: string; sense: 'forward' | 'reversed' } => {
    const va = vertices[a].id;
    const vb = vertices[b].id;
    const kFwd = `${va}>${vb}`;
    const foundFwd = edgeMap.get(kFwd);
    if (foundFwd) return { edge: foundFwd.id, sense: 'forward' };
    const kRev = `${vb}>${va}`;
    const foundRev = edgeMap.get(kRev);
    if (foundRev) return { edge: foundRev.id, sense: 'reversed' };
    const eid = `${id}_e${edges.length}`;
    edges.push({
      id: eid,
      curve: lineCurve(eid, vertices[a].point, vertices[b].point),
      vertices: [va, vb],
      tolerance: tol,
    });
    edgeMap.set(kFwd, { id: eid, v0: va, v1: vb });
    return { edge: eid, sense: 'forward' };
  };

  const addPolyFace = (name: string, idxs: readonly number[]) => {
    const pts = idxs.map(i => vertices[i].point);
    const p0 = pts[0];
    let nx = 0; let ny = 0; let nz = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-12) return;
    const n: Point = [nx / nLen, ny / nLen, nz / nLen];

    let xAxis = unit(sub(pts[1], p0));
    if (len(xAxis) < 1e-12) {
      xAxis = unit(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n));
    }
    const yAxis = unit(cross(n, xAxis));

    let minU = Infinity; let maxU = -Infinity;
    let minV = Infinity; let maxV = -Infinity;
    for (const p of pts) {
      const d = sub(p, p0);
      const u = dot(d, xAxis);
      const v = dot(d, yAxis);
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const pad = Math.max(0.5, (maxU - minU + maxV - minV) * 0.2);
    const fid = `${id}_f${faces.length}`;
    const { surface, analytic } = buildPlaneSurface(
      `${fid}_s`,
      p0,
      xAxis,
      yAxis,
      minU - pad,
      maxU + pad,
      minV - pad,
      maxV + pad,
    );
    const uses = idxs.map((vi, k) => getEdge(vi, idxs[(k + 1) % idxs.length]));
    faces.push({
      id: fid,
      name,
      surface,
      analytic,
      sense: 'forward',
      loops: [{ kind: 'outer', uses }],
    });
  };

  // Build skirt ring at z = -sgn * embed, plus M elevation rings from rim (r=0, z=0) up to r=M-1, plus central apex
  const skirtRing = rimPts.map(p => addVertex([p[0], p[1], -sgn * embed]));
  const domeRings: number[][] = [];
  for (let r = 0; r < M; r++) {
    // Cosine spacing concentrates elevation rings near the steep rim for silky elliptical smoothness
    const phi = (Math.PI * 0.5 * r) / M;
    const t = Math.cos(phi);
    const z = sgn * zOfT(t);
    domeRings.push(
      rimPts.map(p => addVertex([
        c2[0] + (p[0] - c2[0]) * t,
        c2[1] + (p[1] - c2[1]) * t,
        z,
      ])),
    );
  }
  const apex = addVertex([c2[0], c2[1], sgn * h]);

  // Helper to emit a triangle or quad oriented outward regardless of convex (sgn=+1) vs concave (sgn=-1)
  const addOriented = (name: string, idxs: readonly number[]) => {
    addPolyFace(name, sgn > 0 ? idxs : [...idxs].reverse());
  };

  // Flat base cap closing skirt ring (outward normal = -sgn * Z)
  addOriented(`${id}.base`, [...skirtRing].reverse());

  // Vertical embedding skirt connecting skirtRing -> domeRings[0]
  for (let k = 0; k < K; k++) {
    const kNext = (k + 1) % K;
    addOriented(`${id}.skirt_${k}`, [skirtRing[k], skirtRing[kNext], domeRings[0][kNext], domeRings[0][k]]);
  }

  // Elevation bands connecting domeRings[r] -> domeRings[r+1] (triangulated into exact flat triangles)
  for (let r = 0; r < M - 1; r++) {
    const r0 = domeRings[r];
    const r1 = domeRings[r + 1];
    for (let k = 0; k < K; k++) {
      const kNext = (k + 1) % K;
      addOriented(`${id}.bandA_${r}_${k}`, [r0[k], r0[kNext], r1[kNext]]);
      addOriented(`${id}.bandB_${r}_${k}`, [r0[k], r1[kNext], r1[k]]);
    }
  }

  // Crown fan connecting top ring domeRings[M-1] -> apex
  const topRing = domeRings[M - 1];
  for (let k = 0; k < K; k++) {
    const kNext = (k + 1) % K;
    addOriented(`${id}.crown_${k}`, [topRing[k], topRing[kNext], apex]);
  }

  const input: BrepBuildInput = {
    source: { family: 'face-dome', id },
    vertices,
    edges,
    bodies: [{
      id: `${id}_body`,
      kind: 'solid',
      shells: [{ id: `${id}_shell`, closed: true, faces }],
    }],
    tolerance: tol,
  };
  const brep = buildBrep(input);
  normalizeBrepEdgeNames(brep);
  const check = checkBrep(brep, { strict: true });
  if (!check.valid) {
    throw new FaceDomeError(
      'GEOMETRY',
      `dome produced invalid B-rep (${check.issues.slice(0, 3).join('; ')})`,
    );
  }
  return { brep, faceArea };
}
