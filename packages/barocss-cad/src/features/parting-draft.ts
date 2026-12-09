// Two-Sided / Symmetric Parting-Plane Draft (#2479):
// Splits a straight prism along an interior parting plane perpendicular to the pull direction,
// drafts the +pull half inward away from the parting plane by `angle1Rad` and the -pull half
// inward away from the parting plane by `angle2Rad`, and stitches both halves cleanly along
// their identical parting-plane cross-section into one strict watertight solid B-rep with zero
// internal faces and zero mold undercuts.
import {
  buildBrep, checkBrep,
  type AnalyticSurfaceDescriptor, type Brep, type BrepFaceInput, type BrepLoopInput,
} from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import {
  normalizeBrepEdgeNames,
  type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import { evaluateCurve } from '../core/math.js';
import { dot, unit } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import type { Curve, Point, Surface } from '../types.js';
import { draftPlanarWallGroup } from './planar-group-draft.js';
import { draftTangentCurvedWallGroup } from './tangent-curved-draft.js';
import { draftCircularWallIfAdmitted } from './bored-cap-offset.js';

type Fail = (
  code: 'INPUT' | 'CAPABILITY' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY' | 'PARAMETER',
  detail: string,
  diagnostic?: KernelDiagnostic,
) => never;

function remapPointAlongAxis(p: Point, axis: Point, sMin: number, span: number, newMin: number, newSpan: number): Point {
  const s = dot(p, axis);
  const t = (s - sMin) / span;
  const sNew = newMin + t * newSpan;
  const ds = sNew - s;
  return [p[0] + ds * axis[0], p[1] + ds * axis[1], p[2] + ds * axis[2]];
}

function remapAnalytic(
  a: AnalyticSurfaceDescriptor | undefined,
  axis: Point,
  sMin: number,
  span: number,
  newMin: number,
  newSpan: number,
): AnalyticSurfaceDescriptor | undefined {
  if (!a) return undefined;
  const mapPt = (p: Point) => remapPointAlongAxis(p, axis, sMin, span, newMin, newSpan);
  if (a.kind === 'plane') return { ...a, origin: mapPt(a.origin) };
  if (a.kind === 'cylinder') return { ...a, origin: mapPt(a.origin) };
  if (a.kind === 'cone') return { ...a, origin: mapPt(a.origin) };
  return undefined;
}

/**
 * Linearly remaps a straight prism along `axis` from `[sMin, sMax]` to `[newMin, newMax]`,
 * preserving exact transverse cross-section, vertex/edge/face IDs, face names, and strict B-rep validity.
 */
function remapPrismSpan(
  brep: Brep,
  axis: Point,
  sMin: number,
  sMax: number,
  newMin: number,
  newMax: number,
): Brep | undefined {
  const span = sMax - sMin;
  const newSpan = newMax - newMin;
  if (!(span > 1e-9) || !(newSpan > 1e-9)) return undefined;
  const mapPt = (p: Point) => remapPointAlongAxis(p, axis, sMin, span, newMin, newSpan);

  // Verify the body is a straight prism along `axis`: every vertex must lie on sMin or sMax
  const tol = linearToleranceMM(geometryScaleMM(brep.vertices.map(v => v.point))) * 4;
  for (const v of brep.vertices) {
    const s = dot(v.point, axis);
    if (Math.abs(s - sMin) > tol && Math.abs(s - sMax) > tol) return undefined;
  }

  const vertices = brep.vertices.map(v => ({ ...v, point: mapPt(v.point) }));
  const edges = brep.edges.map(e => ({
    ...e,
    curve: {
      ...e.curve,
      controlPoints: e.curve.controlPoints.map(mapPt),
    } as Curve,
  }));
  const faces = brep.faces.map(f => {
    if (f.surface.kind !== 'surface') return f;
    const surf: Surface = {
      ...f.surface,
      controlPoints: f.surface.controlPoints.map(row => row.map(mapPt)),
    };
    return {
      ...f,
      surface: surf,
      ...(f.analytic ? { analytic: remapAnalytic(f.analytic, axis, sMin, span, newMin, newSpan) } : {}),
    };
  });
  return { ...brep, vertices, edges, faces };
}

function isPartingCapFace(brep: Brep, face: Brep['faces'][number], axis: Point, partingAt: number, expectedSign: 1 | -1, tol: number): boolean {
  const g = faceGeometry(face);
  if (g.kind !== 'plane') return false;
  if (dot(g.n, axis) * expectedSign < 1 - 1e-5) return false;
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vertById = new Map(brep.vertices.map(v => [v.id, v]));
  for (const lid of face.loops) {
    const lp = loopById.get(lid);
    if (!lp) continue;
    for (const cid of lp.coedges) {
      const ce = coedgeById.get(cid);
      const ed = ce ? edgeById.get(ce.edge) : undefined;
      if (!ed) continue;
      for (const vid of ed.vertices) {
        const pt = vertById.get(vid)?.point;
        if (!pt || Math.abs(dot(pt, axis) - partingAt) > tol) return false;
      }
    }
  }
  return true;
}

function dist3(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function edgeMidpoint(curve: Curve): Point {
  const u0 = curve.knots[curve.degree];
  const u1 = curve.knots[curve.knots.length - curve.degree - 1];
  return evaluateCurve(curve, (u0 + u1) * 0.5);
}

/**
 * Stitches `lowerBrep` (spanning [sMin, partingAt]) and `upperBrep` (spanning [partingAt, sMax])
 * by dropping both interior parting cap faces and welding their identical parting-plane boundary
 * vertices and edges into one manifold closed solid B-rep.
 */
function stitchPartingHalves(
  lowerBrep: Brep,
  upperBrep: Brep,
  axis: Point,
  partingAt: number,
  id: string,
): Brep | undefined {
  const allPts = [...lowerBrep.vertices.map(v => v.point), ...upperBrep.vertices.map(v => v.point)];
  const tol = Math.max(1e-5, linearToleranceMM(geometryScaleMM(allPts)) * 4);

  const lowerDrop = new Set(lowerBrep.faces.filter(f => isPartingCapFace(lowerBrep, f, axis, partingAt, 1, tol)).map(f => f.id));
  const upperDrop = new Set(upperBrep.faces.filter(f => isPartingCapFace(upperBrep, f, axis, partingAt, -1, tol)).map(f => f.id));
  if (lowerDrop.size !== 1 || upperDrop.size !== 1) return undefined;

  const vertices: BrepVertexInput[] = [];
  const edges: BrepEdgeInput[] = [];
  const faces: BrepFaceInput[] = [];

  const lowerVertMap = new Map<string, string>();
  const upperVertMap = new Map<string, string>();
  const lowerEdgeMap = new Map<string, { id: string; flipped: boolean }>();
  const upperEdgeMap = new Map<string, { id: string; flipped: boolean }>();

  // 1) Collect all kept vertices from lower half
  const lowerUsedVerts = new Set<string>();
  const lowerUsedEdges = new Set<string>();
  const lowerLoopMap = new Map(lowerBrep.loops.map(l => [l.id, l]));
  const lowerCoedgeMap = new Map(lowerBrep.coedges.map(c => [c.id, c]));
  const lowerEdgeById = new Map(lowerBrep.edges.map(e => [e.id, e]));
  const lowerVertById = new Map(lowerBrep.vertices.map(v => [v.id, v]));

  for (const f of lowerBrep.faces) {
    if (lowerDrop.has(f.id)) continue;
    for (const lid of f.loops) {
      for (const cid of lowerLoopMap.get(lid)!.coedges) {
        const ce = lowerCoedgeMap.get(cid)!;
        lowerUsedEdges.add(ce.edge);
        const ed = lowerEdgeById.get(ce.edge)!;
        lowerUsedVerts.add(ed.vertices[0]);
        lowerUsedVerts.add(ed.vertices[1]);
      }
    }
  }

  const mergedVertPoints = new Map<string, Point>();
  let vSeq = 0;
  for (const vid of lowerUsedVerts) {
    const v = lowerVertById.get(vid)!;
    const newId = `${id}_v${vSeq++}`;
    lowerVertMap.set(vid, newId);
    mergedVertPoints.set(newId, [v.point[0], v.point[1], v.point[2]]);
    vertices.push({ id: newId, point: [v.point[0], v.point[1], v.point[2]], ...(v.tolerance !== undefined ? { tolerance: v.tolerance } : {}) });
  }

  // Track parting-plane vertices from lower half for welding with upper half
  const lowerPartingVerts = [...lowerUsedVerts]
    .map(vid => ({ newId: lowerVertMap.get(vid)!, pt: mergedVertPoints.get(lowerVertMap.get(vid)!)! }))
    .filter(item => Math.abs(dot(item.pt, axis) - partingAt) <= tol);

  // 2) Collect all kept vertices from upper half, welding any vertex on the parting plane
  const upperUsedVerts = new Set<string>();
  const upperUsedEdges = new Set<string>();
  const upperLoopMap = new Map(upperBrep.loops.map(l => [l.id, l]));
  const upperCoedgeMap = new Map(upperBrep.coedges.map(c => [c.id, c]));
  const upperEdgeById = new Map(upperBrep.edges.map(e => [e.id, e]));
  const upperVertById = new Map(upperBrep.vertices.map(v => [v.id, v]));

  for (const f of upperBrep.faces) {
    if (upperDrop.has(f.id)) continue;
    for (const lid of f.loops) {
      for (const cid of upperLoopMap.get(lid)!.coedges) {
        const ce = upperCoedgeMap.get(cid)!;
        upperUsedEdges.add(ce.edge);
        const ed = upperEdgeById.get(ce.edge)!;
        upperUsedVerts.add(ed.vertices[0]);
        upperUsedVerts.add(ed.vertices[1]);
      }
    }
  }

  for (const vid of upperUsedVerts) {
    const v = upperVertById.get(vid)!;
    const pt: Point = [v.point[0], v.point[1], v.point[2]];
    let weldedId: string | undefined;
    if (Math.abs(dot(pt, axis) - partingAt) <= tol) {
      for (const cand of lowerPartingVerts) {
        if (dist3(pt, cand.pt) <= tol) {
          weldedId = cand.newId;
          break;
        }
      }
    }
    if (weldedId) {
      upperVertMap.set(vid, weldedId);
    } else {
      const newId = `${id}_v${vSeq++}`;
      upperVertMap.set(vid, newId);
      mergedVertPoints.set(newId, pt);
      vertices.push({ id: newId, point: pt, ...(v.tolerance !== undefined ? { tolerance: v.tolerance } : {}) });
    }
  }

  // 3) Emit lower edges and index parting edges for welding
  let eSeq = 0;
  const lowerPartingEdges: { newId: string; v0: string; v1: string; mid: Point }[] = [];
  for (const eid of lowerUsedEdges) {
    const e = lowerEdgeById.get(eid)!;
    const newId = `${id}_e${eSeq++}`;
    const v0 = lowerVertMap.get(e.vertices[0])!;
    const v1 = lowerVertMap.get(e.vertices[1])!;
    lowerEdgeMap.set(eid, { id: newId, flipped: false });
    edges.push({
      id: newId,
      ...(e.name ? { name: `${e.name}_lo` } : {}),
      curve: { ...e.curve, id: `${newId}_c` },
      vertices: [v0, v1],
      ...(e.tolerance !== undefined ? { tolerance: e.tolerance } : {}),
    });
    const p0 = mergedVertPoints.get(v0)!;
    const p1 = mergedVertPoints.get(v1)!;
    if (Math.abs(dot(p0, axis) - partingAt) <= tol && Math.abs(dot(p1, axis) - partingAt) <= tol) {
      lowerPartingEdges.push({ newId, v0, v1, mid: edgeMidpoint(e.curve) });
    }
  }

  // 4) Emit upper edges, welding matched parting edges
  for (const eid of upperUsedEdges) {
    const e = upperEdgeById.get(eid)!;
    const v0 = upperVertMap.get(e.vertices[0])!;
    const v1 = upperVertMap.get(e.vertices[1])!;
    const p0 = mergedVertPoints.get(v0)!;
    const p1 = mergedVertPoints.get(v1)!;
    let match: { id: string; flipped: boolean } | undefined;
    if (Math.abs(dot(p0, axis) - partingAt) <= tol && Math.abs(dot(p1, axis) - partingAt) <= tol) {
      const mid = edgeMidpoint(e.curve);
      for (const cand of lowerPartingEdges) {
        if (cand.v0 === v0 && cand.v1 === v1 && dist3(mid, cand.mid) <= tol * 4) {
          match = { id: cand.newId, flipped: false };
          break;
        }
        if (cand.v0 === v1 && cand.v1 === v0 && dist3(mid, cand.mid) <= tol * 4) {
          match = { id: cand.newId, flipped: true };
          break;
        }
      }
    }
    if (match) {
      upperEdgeMap.set(eid, match);
    } else {
      const newId = `${id}_e${eSeq++}`;
      upperEdgeMap.set(eid, { id: newId, flipped: false });
      edges.push({
        id: newId,
        ...(e.name ? { name: `${e.name}_hi` } : {}),
        curve: { ...e.curve, id: `${newId}_c` },
        vertices: [v0, v1],
        ...(e.tolerance !== undefined ? { tolerance: e.tolerance } : {}),
      });
    }
  }

  // 5) Emit kept faces from lower and upper halves
  const emitFaces = (
    src: Brep,
    drop: ReadonlySet<string>,
    loopMap: ReadonlyMap<string, Brep['loops'][number]>,
    coedgeMap: ReadonlyMap<string, Brep['coedges'][number]>,
    edgeMap: ReadonlyMap<string, { id: string; flipped: boolean }>,
    tag: 'lo' | 'hi',
  ) => {
    for (const f of src.faces) {
      if (drop.has(f.id)) continue;
      const loops: BrepLoopInput[] = f.loops.map(lid => {
        const lp = loopMap.get(lid)!;
        return {
          kind: lp.kind,
          uses: lp.coedges.map(cid => {
            const ce = coedgeMap.get(cid)!;
            const mapped = edgeMap.get(ce.edge)!;
            const sense: 'forward' | 'reversed' = mapped.flipped
              ? (ce.sense === 'forward' ? 'reversed' : 'forward')
              : ce.sense;
            return {
              edge: mapped.id,
              sense,
            };
          }),
        };
      });
      faces.push({
        id: `${id}_${tag}_${f.id}`,
        ...(f.name ? { name: `${f.name}.${tag}` } : {}),
        ...(f.color ? { color: f.color } : {}),
        ...(f.analytic ? { analytic: f.analytic } : {}),
        surface: f.surface,
        sense: f.sense,
        loops,
      });
    }
  };

  emitFaces(lowerBrep, lowerDrop, lowerLoopMap, lowerCoedgeMap, lowerEdgeMap, 'lo');
  emitFaces(upperBrep, upperDrop, upperLoopMap, upperCoedgeMap, upperEdgeMap, 'hi');

  const stitched = buildBrep({
    source: { family: 'draft', id },
    vertices,
    edges,
    bodies: [{
      id: `${id}_solid`,
      kind: 'solid',
      shells: [{
        id: `${id}_shell`,
        closed: true,
        faces,
      }],
    }],
    tolerance: linearToleranceMM(geometryScaleMM(allPts)),
  });
  normalizeBrepEdgeNames(stitched);
  const chk = checkBrep(stitched, { strict: true });
  if (!chk.valid) return undefined;
  return stitched;
}

/**
 * Drafts a straight solid prism on BOTH sides of an interior parting plane `partingAt` along `pullVec`:
 * - Upper half (`s >= partingAt`) tapers inward away from `partingAt` along `+pullVec` by `angle1Rad`
 * - Lower half (`s <= partingAt`) tapers inward away from `partingAt` along `-pullVec` by `angle2Rad`
 */
export function draftTwoSidedPartingPlane(
  brep: Brep,
  names: readonly string[],
  pullVec: Point,
  partingAt: number | undefined,
  angle1Rad: number,
  angle2Rad: number,
  id: string,
  fail: Fail,
): Brep | undefined {
  const axis = unit(pullVec);
  const negAxis: Point = [-axis[0], -axis[1], -axis[2]];
  let sMin = Infinity, sMax = -Infinity;
  for (const v of brep.vertices) {
    const s = dot(v.point, axis);
    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
  }
  if (!Number.isFinite(sMin) || !Number.isFinite(sMax) || sMax - sMin <= 1e-6) return undefined;
  const zP = partingAt ?? (sMin + sMax) * 0.5;
  const margin = Math.max(1e-4, (sMax - sMin) * 1e-4);
  if (!(zP > sMin + margin && zP < sMax - margin)) {
    fail('SELECTION', `Two-sided parting draft: parting coordinate (${zP.toFixed(2)} mm) must lie strictly between the body ends (${sMin.toFixed(2)}..${sMax.toFixed(2)} mm).`);
  }

  const upperStock = remapPrismSpan(brep, axis, sMin, sMax, zP, sMax);
  const lowerStock = remapPrismSpan(brep, axis, sMin, sMax, sMin, zP);
  if (!upperStock || !lowerStock) return undefined;

  const resolvedFaces = names.flatMap(nm => brep.faces.filter(fc => fc.name === nm || (fc.name ?? '').split('#')[0] === nm));
  const allPlanar = resolvedFaces.length > 0 && resolvedFaces.every(fc => faceGeometry(fc).kind === 'plane');
  const isCardinalZ = Math.abs(Math.abs(axis[2]) - 1) <= 1e-9 && Math.abs(axis[0]) <= 1e-9 && Math.abs(axis[1]) <= 1e-9;

  let upperDrafted: Brep | undefined;
  let lowerDrafted: Brep | undefined;

  if (allPlanar) {
    upperDrafted = draftPlanarWallGroup(upperStock, names, axis, zP, angle1Rad, `${id}_hi`, fail);
    lowerDrafted = draftPlanarWallGroup(lowerStock, names, negAxis, -zP, angle2Rad, `${id}_lo`, fail);
  } else if (isCardinalZ && resolvedFaces.every(fc => faceGeometry(fc).kind === 'cylinder')) {
    const posZ = axis[2] > 0 ? 'z' : '-z';
    const negZ = axis[2] > 0 ? '-z' : 'z';
    const worldZ = axis[2] > 0 ? zP : -zP;
    upperDrafted = draftCircularWallIfAdmitted(upperStock, names, angle1Rad, posZ, worldZ)
      ?? draftTangentCurvedWallGroup(upperStock, names, axis, zP, angle1Rad, `${id}_hi`, fail);
    lowerDrafted = draftCircularWallIfAdmitted(lowerStock, names, angle2Rad, negZ, worldZ)
      ?? draftTangentCurvedWallGroup(lowerStock, names, negAxis, -zP, angle2Rad, `${id}_lo`, fail);
  } else {
    upperDrafted = draftTangentCurvedWallGroup(upperStock, names, axis, zP, angle1Rad, `${id}_hi`, fail);
    lowerDrafted = draftTangentCurvedWallGroup(lowerStock, names, negAxis, -zP, angle2Rad, `${id}_lo`, fail);
  }

  if (!upperDrafted || !lowerDrafted) return undefined;
  return stitchPartingHalves(lowerDrafted, upperDrafted, axis, zP, id);
}
