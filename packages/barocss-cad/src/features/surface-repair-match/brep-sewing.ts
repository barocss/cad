// Class-A Surface Repair & Continuity Matching (#3452) — Sheet Sewing, Seam Lookup & Face Rebuilding.
import { curveDomain, evaluateCurve, surfaceDomain } from '../../core/math.js';
import { dist } from '../../core/vec3.js';
import { indexById } from '../../core/kernel-ssot-utils.js';
import { extractSurfaceIsoCurveGeometry } from '../../nurbs/surfaces/surface-isocurve.js';
import {
  buildBrep,
  type Brep,
  type BrepFace,
  type BrepFaceInput,
  type BrepLoopInput,
} from '../../brep/brep-core.js';
import {
  normalizeBrepEdgeNames,
  type BrepEdgeInput,
  type BrepVertexInput,
} from '../../brep/freeform-surface-utils.js';
import type { Curve, Point, Surface } from '../../types.js';
import { srmInputError } from './math-frames.js';

export function srmCurvesMatch(a: Curve, b: Curve, tol: number): 'forward' | 'reversed' | null {
  const [a0, a1] = curveDomain(a);
  const [b0, b1] = curveDomain(b);
  const pa0 = evaluateCurve(a, a0);
  const pa1 = evaluateCurve(a, a1);
  const pb0 = evaluateCurve(b, b0);
  const pb1 = evaluateCurve(b, b1);
  const fwd = dist(pa0, pb0) <= tol && dist(pa1, pb1) <= tol;
  const rev = dist(pa0, pb1) <= tol && dist(pa1, pb0) <= tol;
  if (!fwd && !rev) return null;
  if (fwd) {
    let ok = true;
    for (let k = 1; k < 5; k++) {
      const f = k / 5;
      if (dist(evaluateCurve(a, a0 + (a1 - a0) * f), evaluateCurve(b, b0 + (b1 - b0) * f)) > tol * 6) {
        ok = false;
        break;
      }
    }
    if (ok) return 'forward';
  }
  if (rev) {
    let ok = true;
    for (let k = 1; k < 5; k++) {
      const f = k / 5;
      if (dist(evaluateCurve(a, a0 + (a1 - a0) * f), evaluateCurve(b, b1 - (b1 - b0) * f)) > tol * 6) {
        ok = false;
        break;
      }
    }
    if (ok) return 'reversed';
  }
  return null;
}

export function srmSewOpenSheet(id: string, surfaces: readonly Surface[], tolerance: number): Brep {
  const vertices: BrepVertexInput[] = [];
  const edges: BrepEdgeInput[] = [];
  const faces: BrepFaceInput[] = [];

  const getOrAddVertex = (pt: Point): string => {
    for (let i = 0; i < vertices.length; i++) {
      if (dist(vertices[i].point, pt) <= tolerance) return vertices[i].id;
    }
    const vid = `${id}_v${vertices.length}`;
    vertices.push({ id: vid, point: [pt[0], pt[1], pt[2]], tolerance });
    return vid;
  };

  for (let fi = 0; fi < surfaces.length; fi++) {
    const surf = surfaces[fi];
    const dom = surfaceDomain(surf);
    const isoSpecs: readonly { readonly axis: 'u' | 'v'; readonly param: number; readonly rev: boolean }[] = [
      { axis: 'v', param: dom.v[0], rev: false },
      { axis: 'u', param: dom.u[1], rev: false },
      { axis: 'v', param: dom.v[1], rev: true },
      { axis: 'u', param: dom.u[0], rev: true },
    ];
    const uses: Array<{ readonly edge: string; readonly sense: 'forward' | 'reversed' }> = [];

    for (let si = 0; si < isoSpecs.length; si++) {
      const spec = isoSpecs[si];
      const iso = extractSurfaceIsoCurveGeometry(surf, {
        fixedAxis: spec.axis,
        parameter: spec.param,
        curveId: `${id}_f${fi}_iso${si}`,
      });
      const [t0, t1] = curveDomain(iso);
      const pStart = evaluateCurve(iso, t0);
      const pEnd = evaluateCurve(iso, t1);
      const pMid = evaluateCurve(iso, 0.5 * (t0 + t1));
      if (dist(pStart, pEnd) <= tolerance && dist(pStart, pMid) <= tolerance) continue;

      let matchedEdgeId: string | null = null;
      let matchedSense: 'forward' | 'reversed' = spec.rev ? 'reversed' : 'forward';
      for (let ei = 0; ei < edges.length; ei++) {
        const rel = srmCurvesMatch(iso, edges[ei].curve, tolerance * 4);
        if (rel) {
          matchedEdgeId = edges[ei].id;
          const sameDir = rel === 'forward';
          matchedSense = (spec.rev ? !sameDir : sameDir) ? 'forward' : 'reversed';
          break;
        }
      }

      if (matchedEdgeId) {
        uses.push({ edge: matchedEdgeId, sense: matchedSense });
      } else {
        const sv = getOrAddVertex(pStart);
        const ev = getOrAddVertex(pEnd);
        const eid = `${id}_e${edges.length}`;
        edges.push({ id: eid, curve: iso, vertices: [sv, ev], tolerance });
        uses.push({ edge: eid, sense: spec.rev ? 'reversed' : 'forward' });
      }
    }

    faces.push({
      id: `${id}_f${fi}`,
      surface: surf,
      sense: 'forward',
      loops: [{ kind: 'outer', uses }],
    });
  }

  const built = buildBrep({
    source: { family: 'surface-repair-match', id },
    vertices,
    edges,
    bodies: [{
      id: `${id}_sheet`,
      kind: 'sheet',
      shells: [{ id: `${id}_shell`, closed: false, faces }],
    }],
    tolerance,
  });
  normalizeBrepEdgeNames(built);
  return built;
}

export function srmFindSharedSeamEdge(brep: Brep, faceIdA: string, faceIdB: string): string | null {
  const loopById = indexById(brep.loops);
  const coedgeById = indexById(brep.coedges);
  const edgesForFace = (faceId: string): Set<string> => {
    const set = new Set<string>();
    const face = brep.faces.find((f) => f.id === faceId);
    if (!face) return set;
    for (let li = 0; li < face.loops.length; li++) {
      const loop = loopById.get(face.loops[li]);
      if (!loop) continue;
      for (let ci = 0; ci < loop.coedges.length; ci++) {
        const ce = coedgeById.get(loop.coedges[ci]);
        if (ce) set.add(ce.edge);
      }
    }
    return set;
  };
  const setA = edgesForFace(faceIdA);
  const setB = edgesForFace(faceIdB);
  for (const eid of setA) {
    if (setB.has(eid)) return eid;
  }
  return null;
}

export function srmBuildFullDomainFaceBrep(
  id: string,
  face: BrepFace,
  keepInnerLoops: readonly (readonly { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[])[],
  tolerance: number,
): Brep {
  if (face.surface.kind !== 'surface') {
    throw srmInputError(`face "${face.id}" does not have a NURBS surface`);
  }
  const surf = face.surface;
  const dom = surfaceDomain(surf);
  const isoSpecs: readonly { readonly axis: 'u' | 'v'; readonly param: number; readonly rev: boolean }[] = [
    { axis: 'v', param: dom.v[0], rev: false },
    { axis: 'u', param: dom.u[1], rev: false },
    { axis: 'v', param: dom.v[1], rev: true },
    { axis: 'u', param: dom.u[0], rev: true },
  ];

  const vertices: BrepVertexInput[] = [];
  const edges: BrepEdgeInput[] = [];
  const outerUses: Array<{ readonly edge: string; readonly sense: 'forward' | 'reversed' }> = [];

  const getOrAddVertex = (pt: Point): string => {
    for (let i = 0; i < vertices.length; i++) {
      if (dist(vertices[i].point, pt) <= tolerance) return vertices[i].id;
    }
    const vid = `${id}_v${vertices.length}`;
    vertices.push({ id: vid, point: [pt[0], pt[1], pt[2]] });
    return vid;
  };

  for (let i = 0; i < isoSpecs.length; i++) {
    const spec = isoSpecs[i];
    const iso = extractSurfaceIsoCurveGeometry(surf, {
      fixedAxis: spec.axis,
      parameter: spec.param,
      curveId: `${id}_iso_${i}`,
    });
    const [t0, t1] = curveDomain(iso);
    const pStart = evaluateCurve(iso, t0);
    const pEnd = evaluateCurve(iso, t1);
    const pMid = evaluateCurve(iso, 0.5 * (t0 + t1));
    if (dist(pStart, pEnd) <= tolerance && dist(pStart, pMid) <= tolerance) {
      continue;
    }

    let matchedEdgeId: string | null = null;
    let matchedSense: 'forward' | 'reversed' = spec.rev ? 'reversed' : 'forward';
    for (let ei = 0; ei < edges.length; ei++) {
      const rel = srmCurvesMatch(iso, edges[ei].curve, tolerance * 4);
      if (rel) {
        matchedEdgeId = edges[ei].id;
        const sameDir = rel === 'forward';
        matchedSense = (spec.rev ? !sameDir : sameDir) ? 'forward' : 'reversed';
        break;
      }
    }

    if (matchedEdgeId) {
      outerUses.push({ edge: matchedEdgeId, sense: matchedSense });
    } else {
      const startV = getOrAddVertex(pStart);
      const endV = getOrAddVertex(pEnd);
      const eid = `${id}_outer_e${edges.length}`;
      edges.push({
        id: eid,
        curve: iso,
        vertices: [startV, endV],
        tolerance,
      });
      outerUses.push({ edge: eid, sense: spec.rev ? 'reversed' : 'forward' });
    }
  }

  const loops: BrepLoopInput[] = [{ kind: 'outer', uses: outerUses }];
  for (let li = 0; li < keepInnerLoops.length; li++) {
    const loopItems = keepInnerLoops[li];
    const uses: Array<{ readonly edge: string; readonly sense: 'forward' | 'reversed' }> = [];
    for (let ci = 0; ci < loopItems.length; ci++) {
      const item = loopItems[ci];
      const [t0, t1] = curveDomain(item.curve);
      const startV = getOrAddVertex(evaluateCurve(item.curve, t0));
      const endV = getOrAddVertex(evaluateCurve(item.curve, t1));
      const eid = `${id}_hole${li}_e${ci}`;
      edges.push({
        id: eid,
        curve: item.curve,
        vertices: [startV, endV],
        tolerance,
      });
      uses.push({ edge: eid, sense: item.sense });
    }
    if (uses.length > 0) {
      loops.push({ kind: 'inner', uses });
    }
  }

  const faceInput: BrepFaceInput = {
    id: face.id,
    ...(face.name ? { name: face.name } : {}),
    surface: surf,
    ...(face.analytic ? { analytic: face.analytic } : {}),
    sense: face.sense,
    loops,
  };

  const built = buildBrep({
    source: { family: 'untrim-face', id },
    vertices,
    edges,
    bodies: [{
      id: `${id}_sheet`,
      kind: 'sheet',
      shells: [{ id: `${id}_shell`, closed: false, faces: [faceInput] }],
    }],
    tolerance,
  });
  normalizeBrepEdgeNames(built);
  return built;
}

export function srmBuildTrimmedFaceWithFilteredHoles(
  id: string,
  brep: Brep,
  face: BrepFace,
  keepHoleSet: ReadonlySet<number>,
  tolerance: number,
): Brep {
  const loopById = indexById(brep.loops);
  const coedgeById = indexById(brep.coedges);
  const edgeById = indexById(brep.edges);
  const vertexById = indexById(brep.vertices);

  const usedVertexIds = new Set<string>();
  const usedEdgeIds = new Set<string>();
  const loops: BrepLoopInput[] = [];

  let innerIndex = 0;
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopById.get(face.loops[li]);
    if (!loop) continue;
    if (loop.kind === 'inner') {
      const keep = keepHoleSet.has(innerIndex);
      innerIndex++;
      if (!keep) continue;
    }
    const uses: Array<{ readonly edge: string; readonly sense: 'forward' | 'reversed' }> = [];
    for (let ci = 0; ci < loop.coedges.length; ci++) {
      const ce = coedgeById.get(loop.coedges[ci]);
      if (!ce) continue;
      usedEdgeIds.add(ce.edge);
      const e = edgeById.get(ce.edge);
      if (e) {
        usedVertexIds.add(e.vertices[0]);
        usedVertexIds.add(e.vertices[1]);
      }
      uses.push({ edge: ce.edge, sense: ce.sense });
    }
    if (uses.length > 0) {
      loops.push({ kind: loop.kind, uses });
    }
  }

  const vertices: BrepVertexInput[] = [];
  for (const vid of usedVertexIds) {
    const v = vertexById.get(vid);
    if (v) vertices.push({ id: v.id, point: [v.point[0], v.point[1], v.point[2]] });
  }

  const edges: BrepEdgeInput[] = [];
  for (const eid of usedEdgeIds) {
    const e = edgeById.get(eid);
    if (e) {
      edges.push({
        id: e.id,
        ...(e.name ? { name: e.name } : {}),
        curve: e.curve,
        vertices: [e.vertices[0], e.vertices[1]],
        ...(e.tolerance !== undefined ? { tolerance: e.tolerance } : {}),
      });
    }
  }

  const faceInput: BrepFaceInput = {
    id: face.id,
    ...(face.name ? { name: face.name } : {}),
    surface: face.surface,
    ...(face.analytic ? { analytic: face.analytic } : {}),
    sense: face.sense,
    loops,
  };

  const built = buildBrep({
    source: { family: 'untrim-face', id },
    vertices,
    edges,
    bodies: [{
      id: `${id}_sheet`,
      kind: 'sheet',
      shells: [{ id: `${id}_shell`, closed: false, faces: [faceInput] }],
    }],
    tolerance,
  });
  normalizeBrepEdgeNames(built);
  return built;
}
