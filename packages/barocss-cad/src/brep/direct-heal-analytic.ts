// Generalized Analytic-Extension Delete-Face & Heal Engine (#3597).
// Pure Layer 0 (`brep/`) module: zero upward imports into `features/`, `blend/`, `part/`, or `io/`.
import { booleanAnalytic, faceGeometry, type FaceGeometry } from './analytic-boolean.js';
import { planeDescriptorFromBilinear } from './analytic-descriptor.js';
import {
  BrepError,
  buildBrep,
  checkBrep,
  lineCurve,
  type Brep,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepFaceInput,
  type BrepLoop,
  type BrepLoopInput,
  type BrepVertex,
} from './brep-core.js';
import { attachOperationLineage } from './brep-lineage.js';
import { brepMassProperties } from './solid-mass.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';

export interface AnalyticPlane {
  readonly o: Point;
  readonly n: Point;
}

export interface AnalyticHealAdjacency {
  readonly faceById: ReadonlyMap<string, BrepFace>;
  readonly loopById: ReadonlyMap<string, BrepLoop>;
  readonly coedgeById: ReadonlyMap<string, BrepCoedge>;
  readonly edgeById: ReadonlyMap<string, BrepEdge>;
  readonly vertexById: ReadonlyMap<string, BrepVertex>;
  readonly faceNeighbors: ReadonlyMap<string, ReadonlySet<string>>;
  readonly faceGeo: ReadonlyMap<string, FaceGeometry>;
  readonly scaleMM: number;
  readonly tol: number;
}

export interface AnalyticHealHelpers {
  readonly rebuildBilinearPlaneSurface: (
    id: string,
    points: readonly Point[],
    origin: Point,
    normal: Point,
    xHint?: Point,
  ) => Surface;
  readonly affinePcurveOnBilinearPlane: (curve: Curve, surf: Surface, id: string) => Curve;
  readonly stableFaceName: (face: BrepFace) => string;
}

export type HealRefusalCode =
  | 'HEAL_NON_SOLID_BODY'
  | 'HEAL_INSUFFICIENT_SURVIVING_FACES'
  | 'HEAL_UNBOUNDED_OPENING'
  | 'HEAL_NON_PLANAR_NEIGHBORS'
  | 'HEAL_COLLATERAL_GEOMETRY_CONFLICT'
  | 'HEAL_EXTENSION_INVALID_SOLID';

export interface HealRefusalReceipt {
  readonly diagnosticCode: HealRefusalCode;
  readonly reasonCategory: string;
  readonly reason: string;
  readonly recoveryHint: string;
  readonly removedFaceNames: readonly string[];
  readonly neighborFaceNames: readonly string[];
  readonly survivingFaceCount: number;
  readonly attemptedStrategies: readonly string[];
}

export interface AnalyticExtensionAttempt {
  readonly brep: Brep | null;
  readonly strategy: string | null;
  readonly attemptedStrategies: readonly string[];
  readonly diagnosticHint?: {
    readonly code: HealRefusalCode;
    readonly category: string;
    readonly reason: string;
    readonly recoveryHint: string;
  };
}

function safeVol(brep: Brep): number {
  try {
    return brepMassProperties(brep, 1).volume;
  } catch {
    return 0;
  }
}

function sameOrientedPlane(a: AnalyticPlane, b: AnalyticPlane, distTol: number): boolean {
  if (dot(a.n, b.n) < 1 - 1e-6) return false;
  return Math.abs(dot(a.n, sub(b.o, a.o))) <= distTol;
}

function deduplicatePlanes(planes: readonly AnalyticPlane[], distTol: number): AnalyticPlane[] {
  const unique: AnalyticPlane[] = [];
  for (const p of planes) {
    const n = unit(p.n);
    const norm: AnalyticPlane = { o: p.o, n };
    if (!unique.some(q => sameOrientedPlane(q, norm, distTol))) {
      unique.push(norm);
    }
  }
  return unique;
}

function planeBasis(n: Point): { readonly u: Point; readonly v: Point } {
  const un = unit(n);
  const u = unit(Math.abs(un[0]) < 0.9 ? cross([1, 0, 0], un) : cross([0, 1, 0], un));
  const v = unit(cross(un, u));
  return { u, v };
}

function signedPolygonArea(pts: readonly Point[], n: Point): number {
  if (pts.length < 3) return 0;
  let acc: Point = [0, 0, 0];
  for (let i = 1; i + 1 < pts.length; i++) {
    acc = add(acc, cross(sub(pts[i], pts[0]), sub(pts[i + 1], pts[0])));
  }
  return 0.5 * dot(acc, n);
}

function deduplicateRingPoints(pts: readonly Point[], eps: number): Point[] {
  const out: Point[] = [];
  for (const p of pts) {
    if (out.length === 0 || len(sub(p, out[out.length - 1])) > eps) {
      out.push(p);
    }
  }
  while (out.length > 1 && len(sub(out[0], out[out.length - 1])) <= eps) {
    out.pop();
  }
  return out;
}

interface PolyFace {
  readonly plane: AnalyticPlane;
  readonly verts: Point[];
}

/**
 * Exact 3D half-space intersection `{ x : n_i · (x - o_i) <= 0 }` via Sutherland–Hodgman
 * 3D polygon clipping starting from a bounding cube. Returns `null` if empty or unbounded.
 */
export function buildConvexPolyhedronFromHalfSpaces(
  rawPlanes: readonly AnalyticPlane[],
  center: Point,
  halfSpan: number,
  idPrefix: string,
  helpers: AnalyticHealHelpers,
): Brep | null {
  const distTol = Math.max(1e-5, 1e-6 * halfSpan);
  const planes = deduplicatePlanes(rawPlanes, distTol);
  if (planes.length < 4) return null;

  const S = Math.max(halfSpan, 50);
  const [cx, cy, cz] = center;
  const x0 = cx - S;
  const x1 = cx + S;
  const y0 = cy - S;
  const y1 = cy + S;
  const z0 = cz - S;
  const z1 = cz + S;

  // Initial 6 cube faces with outward normals and CCW vertex winding.
  let faces: PolyFace[] = [
    { plane: { o: [x1, cy, cz], n: [1, 0, 0] }, verts: [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]] },
    { plane: { o: [x0, cy, cz], n: [-1, 0, 0] }, verts: [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]] },
    { plane: { o: [cx, y1, cz], n: [0, 1, 0] }, verts: [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]] },
    { plane: { o: [cx, y0, cz], n: [0, -1, 0] }, verts: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]] },
    { plane: { o: [cx, cy, z1], n: [0, 0, 1] }, verts: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]] },
    { plane: { o: [cx, cy, z0], n: [0, 0, -1] }, verts: [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]] },
  ];

  const clipEps = Math.max(1e-7, 1e-8 * S);

  for (const cut of planes) {
    const nextFaces: PolyFace[] = [];
    const capCandidates: Point[] = [];

    for (const f of faces) {
      const n = f.verts.length;
      if (n < 3) continue;
      const dists = f.verts.map(v => dot(cut.n, sub(v, cut.o)));
      const allIn = dists.every(d => d <= clipEps);
      const allOut = dists.every(d => d > clipEps);
      if (allOut) continue;
      if (allIn) {
        for (let i = 0; i < n; i++) {
          if (Math.abs(dists[i]) <= clipEps) capCandidates.push(f.verts[i]);
        }
        nextFaces.push(f);
        continue;
      }

      const clipped: Point[] = [];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const pA = f.verts[i];
        const pB = f.verts[j];
        const dA = dists[i];
        const dB = dists[j];
        const inA = dA <= clipEps;
        const inB = dB <= clipEps;

        if (inA) {
          clipped.push(pA);
          if (Math.abs(dA) <= clipEps) capCandidates.push(pA);
        }
        if (inA !== inB) {
          const denom = dA - dB;
          if (Math.abs(denom) > 1e-15) {
            const t = dA / denom;
            const hit: Point = [
              pA[0] + t * (pB[0] - pA[0]),
              pA[1] + t * (pB[1] - pA[1]),
              pA[2] + t * (pB[2] - pA[2]),
            ];
            clipped.push(hit);
            capCandidates.push(hit);
          }
        }
      }

      const clean = deduplicateRingPoints(clipped, clipEps * 10);
      if (clean.length >= 3 && Math.abs(signedPolygonArea(clean, f.plane.n)) > 1e-8) {
        nextFaces.push({ plane: f.plane, verts: clean });
      }
    }

    // Build cap face on the cutting plane from unique intersection points.
    if (capCandidates.length >= 3) {
      const uniqueCap: Point[] = [];
      for (const p of capCandidates) {
        if (!uniqueCap.some(q => len(sub(p, q)) <= clipEps * 20)) {
          uniqueCap.push(p);
        }
      }
      if (uniqueCap.length >= 3) {
        let ctr: Point = [0, 0, 0];
        for (const p of uniqueCap) ctr = add(ctr, p);
        ctr = scale(ctr, 1 / uniqueCap.length);
        const { u, v } = planeBasis(cut.n);
        const ordered = [...uniqueCap].sort((a, b) => {
          const da = sub(a, ctr);
          const db = sub(b, ctr);
          return Math.atan2(dot(da, v), dot(da, u)) - Math.atan2(dot(db, v), dot(db, u));
        });
        const cleanCap = deduplicateRingPoints(ordered, clipEps * 10);
        if (cleanCap.length >= 3 && signedPolygonArea(cleanCap, cut.n) > 1e-8) {
          nextFaces.push({ plane: cut, verts: cleanCap });
        }
      }
    }

    faces = nextFaces;
    if (faces.length < 4) return null;
  }

  // Reject unbounded polyhedra: any vertex touching the artificial outer clip cube indicates an unbounded opening.
  const boundLimit = 0.85 * S;
  for (const f of faces) {
    for (const p of f.verts) {
      if (
        Math.abs(p[0] - cx) > boundLimit
        || Math.abs(p[1] - cy) > boundLimit
        || Math.abs(p[2] - cz) > boundLimit
      ) {
        return null;
      }
    }
  }

  // Assemble exact manifold B-Rep with shared deduplicated vertices and straight edges.
  const vertTol = Math.max(1e-5, 1e-6 * S);
  const vertices: { readonly id: string; readonly point: Point; readonly tolerance: number }[] = [];
  const getOrAddVertex = (p: Point): string => {
    for (const v of vertices) {
      if (len(sub(v.point, p)) <= vertTol) return v.id;
    }
    const id = `${idPrefix}_v${vertices.length}`;
    vertices.push({ id, point: p, tolerance: vertTol });
    return id;
  };

  const edgeByPair = new Map<string, { readonly id: string; readonly v0: string; readonly v1: string }>();
  const edges: { readonly id: string; readonly curve: Curve; readonly vertices: readonly [string, string]; readonly tolerance: number }[] = [];
  const vertPointById = (): Map<string, Point> => new Map(vertices.map(v => [v.id, v.point]));

  const faceVertexLoops: { readonly plane: AnalyticPlane; readonly vids: string[] }[] = [];
  for (const f of faces) {
    const vids: string[] = [];
    for (const p of f.verts) {
      const vid = getOrAddVertex(p);
      if (vids.length === 0 || vids[vids.length - 1] !== vid) vids.push(vid);
    }
    while (vids.length > 1 && vids[0] === vids[vids.length - 1]) vids.pop();
    if (vids.length < 3) continue;
    faceVertexLoops.push({ plane: f.plane, vids });
  }
  if (faceVertexLoops.length < 4) return null;

  const ptMap = vertPointById();
  const getOrAddEdge = (a: string, b: string): { readonly id: string; readonly sense: 'forward' | 'reversed' } => {
    const fwdKey = `${a}|${b}`;
    const existingFwd = edgeByPair.get(fwdKey);
    if (existingFwd) return { id: existingFwd.id, sense: 'forward' };
    const revKey = `${b}|${a}`;
    const existingRev = edgeByPair.get(revKey);
    if (existingRev) return { id: existingRev.id, sense: 'reversed' };

    const id = `${idPrefix}_e${edges.length}`;
    const p0 = ptMap.get(a)!;
    const p1 = ptMap.get(b)!;
    edges.push({
      id,
      curve: lineCurve(`${id}_c`, p0, p1),
      vertices: [a, b],
      tolerance: vertTol,
    });
    edgeByPair.set(fwdKey, { id, v0: a, v1: b });
    return { id, sense: 'forward' };
  };

  const edgeCurveById = (): Map<string, Curve> => new Map(edges.map(e => [e.id, e.curve]));

  const faceInputs: BrepFaceInput[] = [];
  for (let fi = 0; fi < faceVertexLoops.length; fi++) {
    const { plane, vids } = faceVertexLoops[fi];
    const pts = vids.map(vid => ptMap.get(vid)!);
    const surf = helpers.rebuildBilinearPlaneSurface(`${idPrefix}_s${fi}`, pts, plane.o, plane.n);
    const analytic = planeDescriptorFromBilinear(surf, 'forward');
    const uses: { readonly edge: string; readonly sense: 'forward' | 'reversed' }[] = [];
    for (let k = 0; k < vids.length; k++) {
      const a = vids[k];
      const b = vids[(k + 1) % vids.length];
      const ref = getOrAddEdge(a, b);
      uses.push({ edge: ref.id, sense: ref.sense });
    }
    const curveMap = edgeCurveById();
    const loopInput: BrepLoopInput = {
      kind: 'outer',
      uses: uses.map((u, ui) => ({
        edge: u.edge,
        sense: u.sense,
        pcurve: helpers.affinePcurveOnBilinearPlane(curveMap.get(u.edge)!, surf, `${idPrefix}_f${fi}_pc${ui}`),
      })),
    };
    faceInputs.push({
      id: `${idPrefix}_f${fi}`,
      surface: surf,
      sense: 'forward',
      loops: [loopInput],
      name: `${idPrefix}.f${fi}`,
      ...(analytic ? { analytic } : {}),
    });
  }

  try {
    const poly = buildBrep({
      source: { family: 'direct-modeling', id: idPrefix },
      vertices,
      edges,
      bodies: [{
        id: idPrefix,
        kind: 'solid',
        shells: [{ id: 's0', closed: true, faces: faceInputs }],
      }],
    });
    const chk = checkBrep(poly, { strict: true });
    if (!chk.valid) return null;
    if (!(safeVol(poly) > 1e-8)) return null;
    return poly;
  } catch {
    return null;
  }
}

function collectFaceSamplePoints(face: BrepFace, idx: AnalyticHealAdjacency): Point[] {
  const pts: Point[] = [];
  for (const lid of face.loops) {
    const lp = idx.loopById.get(lid);
    if (!lp) continue;
    for (const cid of lp.coedges) {
      const co = idx.coedgeById.get(cid);
      if (!co) continue;
      const ed = idx.edgeById.get(co.edge);
      if (!ed) continue;
      const [t0, t1] = curveDomain(ed.curve);
      pts.push(evaluateCurve(ed.curve, t0));
      pts.push(evaluateCurve(ed.curve, 0.5 * (t0 + t1)));
      pts.push(evaluateCurve(ed.curve, t1));
    }
  }
  return pts;
}

function sampleFaceRepresentativePoint(face: BrepFace, idx: AnalyticHealAdjacency): Point | null {
  const pts = collectFaceSamplePoints(face, idx);
  if (pts.length === 0) return null;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of pts) {
    cx += p[0];
    cy += p[1];
    cz += p[2];
  }
  const avg: Point = [cx / pts.length, cy / pts.length, cz / pts.length];
  const geo = idx.faceGeo.get(face.id);
  if (geo?.kind === 'plane') {
    const d = dot(sub(avg, geo.o), geo.n);
    return sub(avg, scale(geo.n, d));
  }
  if (face.surface.kind === 'surface') {
    try {
      const dom = surfaceDomain(face.surface);
      return evaluateSurface(face.surface, 0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1]));
    } catch {
      return avg;
    }
  }
  return avg;
}

function pointWithinFaceControlBounds(pt: Point, face: BrepFace, pad: number): boolean {
  if (face.surface.kind !== 'surface') return true;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const row of face.surface.controlPoints) {
    for (const cp of row) {
      if (cp[0] < minX) minX = cp[0];
      if (cp[1] < minY) minY = cp[1];
      if (cp[2] < minZ) minZ = cp[2];
      if (cp[0] > maxX) maxX = cp[0];
      if (cp[1] > maxY) maxY = cp[1];
      if (cp[2] > maxZ) maxZ = cp[2];
    }
  }
  return (
    pt[0] >= minX - pad && pt[0] <= maxX + pad
    && pt[1] >= minY - pad && pt[1] <= maxY + pad
    && pt[2] >= minZ - pad && pt[2] <= maxZ + pad
  );
}

/**
 * Verifies whether a surviving or deleted face (planar OR non-planar: cylinder, cone, sphere,
 * torus, NURBS) still matches a corresponding face at `sample` on `candidate` (#3647).
 */
export function faceSampleMatchesOnCandidate(
  origFace: BrepFace,
  origGeo: ReturnType<typeof faceGeometry> | undefined,
  sample: Point,
  candidate: Brep,
  surfTol: number,
): boolean {
  const pad = Math.max(0.5, 10 * surfTol);
  if (origGeo?.kind === 'plane') {
    for (const cf of candidate.faces) {
      const cfg = faceGeometry(cf);
      if (cfg?.kind === 'plane' && dot(cfg.n, origGeo.n) > 1 - 1e-4) {
        if (Math.abs(dot(sub(sample, cfg.o), cfg.n)) <= surfTol && pointWithinFaceControlBounds(sample, cf, pad)) {
          return true;
        }
      }
    }
    return false;
  }

  if (origGeo?.kind === 'cylinder') {
    for (const cf of candidate.faces) {
      const cfg = faceGeometry(cf);
      if (cfg?.kind !== 'cylinder') continue;
      if (Math.abs(dot(cfg.a, origGeo.a)) < 1 - 1e-4) continue;
      if (Math.abs(cfg.r - origGeo.r) > surfTol) continue;
      const diff = sub(cfg.c, origGeo.c);
      const perp = sub(diff, scale(origGeo.a, dot(diff, origGeo.a)));
      if (len(perp) > surfTol) continue;
      // Check sample lies on the cylinder carrier and within face bounds.
      const sRel = sub(sample, cfg.c);
      const sPerp = sub(sRel, scale(cfg.a, dot(sRel, cfg.a)));
      if (Math.abs(len(sPerp) - cfg.r) <= surfTol && pointWithinFaceControlBounds(sample, cf, pad)) {
        return true;
      }
    }
    return false;
  }

  // General non-planar faces (cone, sphere, torus, freeform NURBS): match analytic descriptor or surface proximity.
  const origAna = origFace.analytic;
  for (const cf of candidate.faces) {
    const cfg = faceGeometry(cf);
    if (cfg?.kind === 'plane') continue;
    if (origAna && cf.analytic && origAna.kind !== cf.analytic.kind) continue;
    if (origAna?.kind === 'sphere' && cf.analytic?.kind === 'sphere') {
      if (Math.abs(origAna.radius - cf.analytic.radius) > surfTol) continue;
      if (len(sub(origAna.center, cf.analytic.center)) > surfTol) continue;
      if (Math.abs(len(sub(sample, cf.analytic.center)) - cf.analytic.radius) > surfTol) continue;
      if (pointWithinFaceControlBounds(sample, cf, pad)) return true;
      continue;
    }
    if (origAna?.kind === 'torus' && cf.analytic?.kind === 'torus') {
      if (Math.abs(dot(unit(origAna.axis), unit(cf.analytic.axis))) < 1 - 1e-4) continue;
      if (Math.abs(origAna.majorRadius - cf.analytic.majorRadius) > surfTol) continue;
      if (Math.abs(origAna.minorRadius - cf.analytic.minorRadius) > surfTol) continue;
      if (len(sub(origAna.center, cf.analytic.center)) > surfTol) continue;
      if (pointWithinFaceControlBounds(sample, cf, pad)) return true;
      continue;
    }
    if (origAna?.kind === 'cone' && cf.analytic?.kind === 'cone') {
      const origAxis = unit(origAna.axis);
      const candAxis = unit(cf.analytic.axis);
      if (dot(origAxis, candAxis) < 1 - 1e-4) continue;
      if (Math.abs(origAna.halfAngle - cf.analytic.halfAngle) > 1e-3) continue;
      // Verify coaxiality: perpendicular offset between cone axes must be within surfTol (#3774).
      const originDiff = sub(cf.analytic.origin, origAna.origin);
      const axisPerp = sub(originDiff, scale(origAxis, dot(originDiff, origAxis)));
      if (len(axisPerp) > surfTol) continue;
      // Verify identical cone carrier (normal distance between coaxial cones at origAna.origin <= surfTol).
      const hAtOrig = dot(sub(origAna.origin, cf.analytic.origin), candAxis);
      const candRadAtOrig = cf.analytic.radius + hAtOrig * Math.tan(cf.analytic.halfAngle);
      const coneShiftNormal = Math.abs(candRadAtOrig - origAna.radius) * Math.cos(origAna.halfAngle);
      if (coneShiftNormal > surfTol) continue;
      // Verify sample lies on the valid cone nappe within surfTol and within face control bounds.
      const sRel = sub(sample, cf.analytic.origin);
      const sAxial = dot(sRel, candAxis);
      const sRad = len(sub(sRel, scale(candAxis, sAxial)));
      const expectedRad = cf.analytic.radius + sAxial * Math.tan(cf.analytic.halfAngle);
      if (expectedRad < -surfTol) continue;
      const sampleNormalDist = Math.abs(sRad - expectedRad) * Math.cos(cf.analytic.halfAngle);
      if (sampleNormalDist <= surfTol && pointWithinFaceControlBounds(sample, cf, pad)) {
        return true;
      }
      continue;
    }
    // Freeform NURBS: sample a 3x3 surface grid to check proximity to `sample`.
    if (cf.surface.kind === 'surface' && pointWithinFaceControlBounds(sample, cf, pad)) {
      try {
        const dom = surfaceDomain(cf.surface);
        let minDist = Infinity;
        for (let iu = 0; iu <= 4; iu++) {
          const u = dom.u[0] + ((dom.u[1] - dom.u[0]) * iu) / 4;
          for (let iv = 0; iv <= 4; iv++) {
            const v = dom.v[0] + ((dom.v[1] - dom.v[0]) * iv) / 4;
            const d = len(sub(evaluateSurface(cf.surface, u, v), sample));
            if (d < minDist) minDist = d;
          }
        }
        if (minDist <= Math.max(surfTol * 5, 0.25)) return true;
      } catch {
        // Ignore un-evaluable patch.
      }
    }
  }
  return false;
}

export function validateHealedCandidate(
  original: Brep,
  candidate: Brep,
  deleteIds: ReadonlySet<string>,
  neighborIds: ReadonlySet<string>,
  idx: AnalyticHealAdjacency,
  volBefore: number,
  expectedDirection: 'grow' | 'shrink',
): { readonly ok: boolean; readonly reason?: string } {
  const chk = checkBrep(candidate, { strict: true });
  if (!chk.valid) {
    return { ok: false, reason: `healed candidate failed strict B-rep check: ${chk.issues[0] ?? 'invalid'}` };
  }
  let fullyDeletedShellCount = 0;
  for (const sh of original.shells) {
    if (sh.faces.length > 0 && sh.faces.every(fid => deleteIds.has(fid))) {
      fullyDeletedShellCount++;
    }
  }
  const expectedShellCount = original.shells.length - fullyDeletedShellCount;
  if (
    candidate.bodies.length !== 1
    || expectedShellCount < 1
    || candidate.shells.length !== expectedShellCount
    || !candidate.shells.every(s => s.closed)
  ) {
    return { ok: false, reason: 'healed candidate did not preserve closed solid body shell structure' };
  }
  const volAfter = safeVol(candidate);
  if (!(volAfter > 1e-8)) {
    return { ok: false, reason: 'healed candidate has non-positive volume' };
  }
  const deltaV = volAfter - volBefore;
  const volTol = Math.max(1e-4, 1e-6 * Math.max(volBefore, 1));
  if (expectedDirection === 'grow' && deltaV <= volTol) {
    return { ok: false, reason: 'concave fill did not increase solid volume' };
  }
  if (expectedDirection === 'shrink' && deltaV >= -volTol) {
    return { ok: false, reason: 'protrusion trim did not decrease solid volume' };
  }

  // Verify deleted faces (planar AND non-planar) were genuinely removed from the healed boundary (#3647).
  const surfTol = Math.max(1e-3, 10 * idx.tol);
  let deletedChecked = 0;
  let deletedStillPresent = 0;
  for (const fid of deleteIds) {
    const f = idx.faceById.get(fid);
    if (!f) continue;
    const g = idx.faceGeo.get(fid);
    const sample = sampleFaceRepresentativePoint(f, idx);
    if (!sample) continue;
    deletedChecked++;
    if (faceSampleMatchesOnCandidate(f, g, sample, candidate, surfTol)) {
      deletedStillPresent++;
    }
  }
  if (deletedChecked > 0 && deletedStillPresent === deletedChecked) {
    return { ok: false, reason: 'deleted faces remained unchanged on candidate boundary' };
  }

  // Collateral damage check: EVERY unrelated surviving face (planar AND non-planar cylinders,
  // fillets, bosses, cones, spheres, tori, NURBS) outside deleteIds U neighborIds must survive (#3647)!
  for (const f of original.faces) {
    if (deleteIds.has(f.id) || neighborIds.has(f.id)) continue;
    const g = idx.faceGeo.get(f.id);
    const sample = sampleFaceRepresentativePoint(f, idx);
    if (!sample) continue;
    if (!faceSampleMatchesOnCandidate(f, g, sample, candidate, surfTol)) {
      return { ok: false, reason: `unrelated surviving face "${f.name ?? f.id}" was collaterally altered` };
    }
  }

  return { ok: true };
}

/**
 * Generalized analytic-extension healing beyond inner-loop removal & 4-neighbor blend strips (#3597):
 * - Strategy 3a: Exact concave planar cavity/notch/slot/corner-bevel/multi-chamfer fill
 *   (`cap = ∩(outward(N) ∪ reversed(D))` → `booleanAnalytic(brep, cap, 'union')`).
 * - Strategy 3b: Concave curved-face local envelope fill (semi-circular edge grooves, converging
 *   3-edge fillets + spherical corner) (`env = ∩(outward(N) ∪ localAABB(D))` → `union`).
 * - Strategy 3c: Convex protrusion / side tab / lug / stepped shoulder trim
 *   (`trim = ∩(reversed(hostPlanes(N)) ∪ paddedOutward(D, flushN))` → `difference`).
 */
export function tryHealByAnalyticExtension(
  brep: Brep,
  deleteIds: ReadonlySet<string>,
  idx: AnalyticHealAdjacency,
  opId: string,
  volBefore: number,
  helpers: AnalyticHealHelpers,
): AnalyticExtensionAttempt {
  const attemptedStrategies: string[] = [];
  const survivingCount = brep.faces.length - deleteIds.size;
  if (survivingCount < 3) {
    return {
      brep: null,
      strategy: null,
      attemptedStrategies,
      diagnosticHint: {
        code: 'HEAL_INSUFFICIENT_SURVIVING_FACES',
        category: 'insufficient-surviving-faces',
        reason: `deleting ${deleteIds.size} face(s) leaves only ${survivingCount} surviving face(s), insufficient to bound a closed 3D solid`,
        recoveryHint: 'Select fewer faces so at least 4 bounding faces remain to close the solid.',
      },
    };
  }

  // ---- Strategy 3v: Full inner void-shell removal on multi-shell hollow solids (#3774) ----
  if (brep.bodies.length === 1 && brep.shells.length >= 2) {
    const deletedShellIds = new Set<string>();
    let facesInDeletedShells = 0;
    for (const sh of brep.shells) {
      if (sh.faces.length > 0 && sh.faces.every(fid => deleteIds.has(fid))) {
        deletedShellIds.add(sh.id);
        facesInDeletedShells += sh.faces.length;
      }
    }
    if (
      deletedShellIds.size > 0
      && deletedShellIds.size < brep.shells.length
      && facesInDeletedShells === deleteIds.size
    ) {
      attemptedStrategies.push('void-shell-removal');
      const survivingShells = brep.shells.filter(sh => !deletedShellIds.has(sh.id));
      const survivingShellIdSet = new Set(survivingShells.map(sh => sh.id));
      const survivingFaces = brep.faces.filter(f => survivingShellIdSet.has(f.shell));
      const survivingLoopIds = new Set<string>();
      for (const f of survivingFaces) {
        for (const lid of f.loops) survivingLoopIds.add(lid);
      }
      const survivingLoops = brep.loops.filter(lp => survivingLoopIds.has(lp.id));
      const survivingCoedgeIds = new Set<string>();
      for (const lp of survivingLoops) {
        for (const cid of lp.coedges) survivingCoedgeIds.add(cid);
      }
      const survivingCoedges = brep.coedges.filter(co => survivingCoedgeIds.has(co.id));
      const survivingEdgeIds = new Set<string>();
      for (const co of survivingCoedges) survivingEdgeIds.add(co.edge);
      const survivingEdges = brep.edges.filter(ed => survivingEdgeIds.has(ed.id));
      const survivingVertexIds = new Set<string>();
      for (const ed of survivingEdges) {
        survivingVertexIds.add(ed.vertices[0]);
        survivingVertexIds.add(ed.vertices[1]);
      }
      const survivingVertices = brep.vertices.filter(v => survivingVertexIds.has(v.id));
      const prunedCandidate: Brep = {
        ...brep,
        source: { family: 'direct-modeling', id: opId },
        bodies: [{ ...brep.bodies[0], shells: survivingShells.map(sh => sh.id) }],
        shells: survivingShells,
        faces: survivingFaces,
        loops: survivingLoops,
        coedges: survivingCoedges,
        edges: survivingEdges,
        vertices: survivingVertices,
      };
      const emptyNeighbors = new Set<string>();
      const v = validateHealedCandidate(brep, prunedCandidate, deleteIds, emptyNeighbors, idx, volBefore, 'grow');
      if (v.ok) {
        return {
          brep: attachOperationLineage(prunedCandidate, [brep], opId, 'delete-face-heal'),
          strategy: 'void-shell-removal',
          attemptedStrategies,
        };
      }
    }
  }

  // Collect surviving neighbor faces touching the deleted set.
  const neighborIds = new Set<string>();
  for (const fid of deleteIds) {
    for (const nb of idx.faceNeighbors.get(fid) ?? []) {
      if (!deleteIds.has(nb)) neighborIds.add(nb);
    }
  }

  const neighborPlanesRaw: AnalyticPlane[] = [];
  let nonPlanarNeighborCount = 0;
  for (const nbId of neighborIds) {
    const g = idx.faceGeo.get(nbId);
    if (g?.kind === 'plane') {
      neighborPlanesRaw.push({ o: g.o, n: g.n });
    } else {
      nonPlanarNeighborCount++;
    }
  }

  if (nonPlanarNeighborCount > 0 || neighborPlanesRaw.length < 3) {
    return {
      brep: null,
      strategy: null,
      attemptedStrategies,
      diagnosticHint: {
        code: nonPlanarNeighborCount > 0 ? 'HEAL_NON_PLANAR_NEIGHBORS' : 'HEAL_UNBOUNDED_OPENING',
        category: nonPlanarNeighborCount > 0 ? 'non-planar-neighbors' : 'unbounded-opening',
        reason: nonPlanarNeighborCount > 0
          ? `deleted face boundary touches ${nonPlanarNeighborCount} non-planar neighbor face(s) without an analytic planar closure`
          : `only ${neighborPlanesRaw.length} planar neighbor face(s) border the opening; at least 3 non-coplanar planes are required`,
        recoveryHint: nonPlanarNeighborCount > 0
          ? 'Include adjacent curved blend faces in the selection so the outer boundary sits on planar support faces, or use a Boolean/trim operation.'
          : 'Select a bounded local feature (notch, corner bevel, slot, or tab) rather than an outer shell wall.',
      },
    };
  }

  // Compute body center & span + deleted-region AABB.
  let bMinX = Infinity, bMinY = Infinity, bMinZ = Infinity;
  let bMaxX = -Infinity, bMaxY = -Infinity, bMaxZ = -Infinity;
  for (const v of brep.vertices) {
    const [x, y, z] = v.point;
    if (x < bMinX) bMinX = x;
    if (y < bMinY) bMinY = y;
    if (z < bMinZ) bMinZ = z;
    if (x > bMaxX) bMaxX = x;
    if (y > bMaxY) bMaxY = y;
    if (z > bMaxZ) bMaxZ = z;
  }
  const bodyCenter: Point = [0.5 * (bMinX + bMaxX), 0.5 * (bMinY + bMaxY), 0.5 * (bMinZ + bMaxZ)];
  const bodySpan = Math.max(bMaxX - bMinX, bMaxY - bMinY, bMaxZ - bMinZ, idx.scaleMM, 10);
  const halfSpan = Math.max(3 * bodySpan, 200);
  const distTol = Math.max(1e-4, 1e-5 * bodySpan);

  const neighborPlanes = deduplicatePlanes(neighborPlanesRaw, distTol);

  // Collect deleted face vertices & plane geometries.
  const deletedPlanesRaw: AnalyticPlane[] = [];
  let allDeletedPlanar = true;
  const delPts: Point[] = [];
  for (const fid of deleteIds) {
    const f = idx.faceById.get(fid)!;
    const g = idx.faceGeo.get(fid);
    if (g?.kind === 'plane') {
      deletedPlanesRaw.push({ o: g.o, n: g.n });
    } else {
      allDeletedPlanar = false;
    }
    for (const p of collectFaceSamplePoints(f, idx)) delPts.push(p);
  }
  if (delPts.length === 0) {
    return { brep: null, strategy: null, attemptedStrategies };
  }

  let dMinX = Infinity, dMinY = Infinity, dMinZ = Infinity;
  let dMaxX = -Infinity, dMaxY = -Infinity, dMaxZ = -Infinity;
  for (const [x, y, z] of delPts) {
    if (x < dMinX) dMinX = x;
    if (y < dMinY) dMinY = y;
    if (z < dMinZ) dMinZ = z;
    if (x > dMaxX) dMaxX = x;
    if (y > dMaxY) dMaxY = y;
    if (z > dMaxZ) dMaxZ = z;
  }
  const delCenter: Point = [0.5 * (dMinX + dMaxX), 0.5 * (dMinY + dMaxY), 0.5 * (dMinZ + dMaxZ)];

  let sawCollateralConflict = false;
  let sawInvalidClosure = false;

  // Classify neighbor planes relative to the deleted vertices:
  // A host plane where deleted vertices protrude onto the positive (+normal) side indicates a protrusion/tab.
  const protrudeTol = Math.max(1e-3, 1e-4 * bodySpan);
  const cutHostPlanes: AnalyticPlane[] = [];
  const flushNeighborPlanes: AnalyticPlane[] = [];
  for (const p of neighborPlanes) {
    let maxSigned = -Infinity;
    for (const pt of delPts) {
      const s = dot(p.n, sub(pt, p.o));
      if (s > maxSigned) maxSigned = s;
    }
    if (maxSigned > protrudeTol) {
      cutHostPlanes.push(p);
    } else {
      flushNeighborPlanes.push(p);
    }
  }

  // ---- Strategy 3a: Exact Concave Planar Half-Space Fill (corner bevel, L-notch, U-slot, multi-chamfer corner) ----
  if (allDeletedPlanar && deletedPlanesRaw.length > 0 && cutHostPlanes.length === 0) {
    attemptedStrategies.push('analytic-planar-concave-fill');
    const revDeleted: AnalyticPlane[] = deletedPlanesRaw.map(p => ({ o: p.o, n: scale(p.n, -1) }));
    const plug = buildConvexPolyhedronFromHalfSpaces(
      [...neighborPlanes, ...revDeleted],
      delCenter,
      halfSpan,
      `${opId}_plug`,
      helpers,
    );
    if (plug) {
      try {
        const merged = booleanAnalytic(brep, plug, 'union', { id: opId });
        const v = validateHealedCandidate(brep, merged, deleteIds, neighborIds, idx, volBefore, 'grow');
        if (v.ok) {
          return {
            brep: attachOperationLineage(merged, [brep], opId, 'delete-face-heal'),
            strategy: 'analytic-planar-concave-fill',
            attemptedStrategies,
          };
        }
        if (v.reason?.includes('collaterally')) sawCollateralConflict = true;
        else sawInvalidClosure = true;
      } catch {
        sawInvalidClosure = true;
      }
    }
  }

  // ---- Strategy 3b: Convex Protrusion / Tab / Lug / Stepped Shoulder Trim (difference) ----
  if (cutHostPlanes.length > 0) {
    attemptedStrategies.push('analytic-protrusion-trim');
    const pad = Math.max(0.5, 0.05 * bodySpan);
    const revHosts: AnalyticPlane[] = cutHostPlanes.map(p => ({ o: p.o, n: scale(p.n, -1) }));
    const paddedAabb: AnalyticPlane[] = [
      { o: [dMaxX + pad, delCenter[1], delCenter[2]], n: [1, 0, 0] },
      { o: [dMinX - pad, delCenter[1], delCenter[2]], n: [-1, 0, 0] },
      { o: [delCenter[0], dMaxY + pad, delCenter[2]], n: [0, 1, 0] },
      { o: [delCenter[0], dMinY - pad, delCenter[2]], n: [0, -1, 0] },
      { o: [delCenter[0], delCenter[1], dMaxZ + pad], n: [0, 0, 1] },
      { o: [delCenter[0], delCenter[1], dMinZ - pad], n: [0, 0, -1] },
    ];
    const paddedFlush: AnalyticPlane[] = flushNeighborPlanes.map(p => ({
      o: add(p.o, scale(p.n, pad)),
      n: p.n,
    }));
    const trimVol = buildConvexPolyhedronFromHalfSpaces(
      [...revHosts, ...paddedFlush, ...paddedAabb],
      delCenter,
      halfSpan,
      `${opId}_trim`,
      helpers,
    );
    if (trimVol) {
      try {
        const trimmed = booleanAnalytic(brep, trimVol, 'difference', { id: opId });
        const v = validateHealedCandidate(brep, trimmed, deleteIds, neighborIds, idx, volBefore, 'shrink');
        if (v.ok) {
          return {
            brep: attachOperationLineage(trimmed, [brep], opId, 'delete-face-heal'),
            strategy: 'analytic-protrusion-trim',
            attemptedStrategies,
          };
        }
        if (v.reason?.includes('collaterally')) sawCollateralConflict = true;
        else sawInvalidClosure = true;
      } catch {
        sawInvalidClosure = true;
      }
    }
  }

  // ---- Strategy 3c: Concave Curved Local Envelope Fill (cylindrical edge groove, converging 3-edge corner fillets) ----
  if (!allDeletedPlanar && cutHostPlanes.length === 0) {
    attemptedStrategies.push('analytic-curved-envelope-fill');
    // Pad interior AABB boundaries slightly into the host solid so curved grooves/fillets intersect
    // transversely rather than tangentially, while exact outward neighborPlanes clamp the exterior flush!
    const dSpan = Math.max(dMaxX - dMinX, dMaxY - dMinY, dMaxZ - dMinZ, 1);
    const padCandidates = [0, Math.min(Math.max(0.5, 0.1 * dSpan), 0.15 * bodySpan)];
    for (const inPad of padCandidates) {
      const aabbPlanes: AnalyticPlane[] = [
        { o: [dMaxX + inPad, delCenter[1], delCenter[2]], n: [1, 0, 0] },
        { o: [dMinX - inPad, delCenter[1], delCenter[2]], n: [-1, 0, 0] },
        { o: [delCenter[0], dMaxY + inPad, delCenter[2]], n: [0, 1, 0] },
        { o: [delCenter[0], dMinY - inPad, delCenter[2]], n: [0, -1, 0] },
        { o: [delCenter[0], delCenter[1], dMaxZ + inPad], n: [0, 0, 1] },
        { o: [delCenter[0], delCenter[1], dMinZ - inPad], n: [0, 0, -1] },
      ];
      const localEnv = buildConvexPolyhedronFromHalfSpaces(
        [...neighborPlanes, ...aabbPlanes],
        delCenter,
        halfSpan,
        `${opId}_env`,
        helpers,
      );
      if (!localEnv) continue;
      // Guard: ensure the local envelope is NOT trivially enclosing the entire body when a full outer shell wall is deleted.
      const envVol = safeVol(localEnv);
      if (envVol < 0.999 * volBefore || deleteIds.size >= 3) {
        try {
          const merged = booleanAnalytic(brep, localEnv, 'union', { id: opId });
          const v = validateHealedCandidate(brep, merged, deleteIds, neighborIds, idx, volBefore, 'grow');
          if (v.ok) {
            return {
              brep: attachOperationLineage(merged, [brep], opId, 'delete-face-heal'),
              strategy: 'analytic-curved-envelope-fill',
              attemptedStrategies,
            };
          }
          if (v.reason?.includes('collaterally')) sawCollateralConflict = true;
          else sawInvalidClosure = true;
        } catch {
          sawInvalidClosure = true;
        }
      }
    }
  }

  // Diagnose why analytic extension could not close the opening into a structured refusal hint.
  if (sawCollateralConflict) {
    return {
      brep: null,
      strategy: null,
      attemptedStrategies,
      diagnosticHint: {
        code: 'HEAL_COLLATERAL_GEOMETRY_CONFLICT',
        category: 'collateral-geometry-conflict',
        reason: 'extending adjacent faces would collaterally modify unrelated surviving faces on the body',
        recoveryHint: 'Include intersecting adjacent faces in the selection or remove obstructing nearby features first.',
      },
    };
  }

  // Check whether neighbor planes alone can bound the opening on the deleted side (vs unbounded outer wall removal).
  const checkBounded = buildConvexPolyhedronFromHalfSpaces(
    [...neighborPlanes, ...deletedPlanesRaw.map(p => ({ o: p.o, n: scale(p.n, -1) }))],
    bodyCenter,
    halfSpan,
    `${opId}_chk`,
    helpers,
  );
  if (!checkBounded && !sawInvalidClosure) {
    return {
      brep: null,
      strategy: null,
      attemptedStrategies,
      diagnosticHint: {
        code: 'HEAL_UNBOUNDED_OPENING',
        category: 'unbounded-opening',
        reason: 'adjacent surviving planes do not converge to a bounded finite closure across the deleted face(s)',
        recoveryHint: 'Select a bounded local feature (hole, blend, notch, slot, corner bevel, or tab); deleting an outer shell wall leaves an open half-space.',
      },
    };
  }

  return {
    brep: null,
    strategy: null,
    attemptedStrategies,
    diagnosticHint: {
      code: 'HEAL_EXTENSION_INVALID_SOLID',
      category: 'extension-invalid-solid',
      reason: 'analytic plane extension could not produce a strictly valid closed manifold solid',
      recoveryHint: 'Select the complete set of faces belonging to the feature to remove, or edit via a Boolean operation.',
    },
  };
}

/** Build a structured `BrepError` carrying a `KernelDiagnostic` receipt for unhealable face deletions (#3597). */
export function buildHealRefusalError(receipt: HealRefusalReceipt): BrepError {
  const diagnostic: KernelDiagnostic = {
    diagnosticCode: receipt.diagnosticCode,
    entityIds: receipt.removedFaceNames,
    measured: receipt.survivingFaceCount,
    limit: 4,
    unit: 'count',
    recoveryHint: receipt.recoveryHint,
    context: {
      operation: 'delete-face-heal',
      reasonCategory: receipt.reasonCategory,
      removedFaceNames: receipt.removedFaceNames,
      neighborFaceNames: receipt.neighborFaceNames,
      attemptedStrategies: receipt.attemptedStrategies,
      detail: receipt.reason,
    },
  };
  return new BrepError(
    'GEOMETRY',
    `CAPABILITY: cannot heal deletion of [${receipt.removedFaceNames.join(', ')}]: ${receipt.reason}`,
    undefined,
    undefined,
    diagnostic,
  );
}
