// Surface Untrim (layer 3 feature — parametric surface untrimming):
// Restores trimmed surface faces by either:
// - `mode: 'internal'` (default): removing inner hole trim loops while preserving outer boundaries
//   and adjacent stitched faces on an open sheet (or extracting untrimmed sheet faces from a solid).
// - `mode: 'all'`: restoring each targeted face to its full underlying parametric domain
//   `[u0, u1] × [v0, v1]` via exact NURBS iso-curve extraction (handling collapsed poles and periodic seams).
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, surfaceDomain } from '../core/math.js';
import { dist, clone3, pointInPolygon2D, type Vec2 } from '../core/vec3.js';
import { extractSurfaceIsoCurveGeometry } from '../nurbs/surfaces/surface-isocurve.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import { buildBrep, type Brep, type BrepBuildInput, type BrepCoedge, type BrepEdge, type BrepFace, type BrepFaceInput, type BrepLoop, type BrepLoopInput, flipSense, brepMaps, checkBrepStrict, brepOuterLoop } from '../brep/brep-core.js';
import {
  closestSurfacePointUV,
  normalizeBrepEdgeNames,
  type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import type { Curve, FacetPatch, Point, Surface } from '../types.js';
import { appendToMapArray } from '../core/kernel-ssot-utils.js';

export type UntrimSurfaceMode = 'internal' | 'all';

export interface UntrimSurfaceSheetOptions {
  readonly id?: string;
  readonly brep: Brep;
  /** Optional subset of face names (or face ids) to untrim. Omit on a sheet to target all eligible faces. */
  readonly faces?: readonly string[];
  /** `'internal'` removes inner hole loops; `'all'` restores the full underlying parametric surface domain. */
  readonly mode?: UntrimSurfaceMode;
  readonly tolerance?: number;
}

export interface UntrimSurfaceSheetReport {
  readonly mode: UntrimSurfaceMode;
  readonly untrimmedFaceCount: number;
  readonly removedInnerLoopCount: number;
  readonly totalFaces: number;
}

export interface UntrimSurfaceSheetResult {
  readonly brep: Brep;
  readonly report: UntrimSurfaceSheetReport;
}

export class UntrimSurfaceError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY', detail: string) {
    super(`untrim surface: ${detail}`, { code: refusal });
    this.name = 'UntrimSurfaceError';
  }
}

const VALID_MODES: ReadonlySet<string> = new Set(['internal', 'all']);

function collapsedCurve(curve: Curve, tol: number): boolean {
  const pts = curve.controlPoints;
  if (pts.length < 2) return true;
  const p0 = pts[0];
  for (let i = 1; i < pts.length; i++) {
    if (dist(p0, pts[i]) > tol) return false;
  }
  return true;
}

function curvesCoincide(a: Curve, b: Curve, tol: number): 'forward' | 'reversed' | null {
  const [a0, a1] = curveDomain(a);
  const [b0, b1] = curveDomain(b);
  const pa0 = evaluateCurve(a, a0), pa1 = evaluateCurve(a, a1);
  const pb0 = evaluateCurve(b, b0), pb1 = evaluateCurve(b, b1);
  const sameEnds = dist(pa0, pb0) <= tol && dist(pa1, pb1) <= tol;
  const revEnds = dist(pa0, pb1) <= tol && dist(pa1, pb0) <= tol;
  if (!sameEnds && !revEnds) return null;
  const samples = 5;
  if (sameEnds) {
    let ok = true;
    for (let k = 1; k < samples; k++) {
      const f = k / samples;
      if (dist(evaluateCurve(a, a0 + (a1 - a0) * f), evaluateCurve(b, b0 + (b1 - b0) * f)) > tol * 4) {
        ok = false;
        break;
      }
    }
    if (ok) return 'forward';
  }
  if (revEnds) {
    let ok = true;
    for (let k = 1; k < samples; k++) {
      const f = k / samples;
      if (dist(evaluateCurve(a, a0 + (a1 - a0) * f), evaluateCurve(b, b1 - (b1 - b0) * f)) > tol * 4) {
        ok = false;
        break;
      }
    }
    if (ok) return 'reversed';
  }
  return null;
}

function sameUnderlyingSurface(a: Surface | FacetPatch, b: Surface | FacetPatch, ptTol: number): boolean {
  if (a.kind !== 'surface' || b.kind !== 'surface') return false;
  if (a === b) return true;
  if (a.degreeU !== b.degreeU || a.degreeV !== b.degreeV) return false;
  if (a.knotsU.length !== b.knotsU.length || a.knotsV.length !== b.knotsV.length) return false;
  const nU = a.controlPoints.length;
  if (nU === 0 || b.controlPoints.length !== nU) return false;
  const nV = a.controlPoints[0].length;
  if (nV === 0 || b.controlPoints[0]?.length !== nV) return false;
  const uSpan = Math.max(1, Math.abs(a.knotsU[a.knotsU.length - 1] - a.knotsU[0]));
  const vSpan = Math.max(1, Math.abs(a.knotsV[a.knotsV.length - 1] - a.knotsV[0]));
  for (let i = 0; i < a.knotsU.length; i++) {
    if (Math.abs(a.knotsU[i] - b.knotsU[i]) > 1e-7 * uSpan) return false;
  }
  for (let i = 0; i < a.knotsV.length; i++) {
    if (Math.abs(a.knotsV[i] - b.knotsV[i]) > 1e-7 * vSpan) return false;
  }
  for (let i = 0; i < nU; i++) {
    if (a.controlPoints[i].length !== nV || b.controlPoints[i].length !== nV) return false;
    for (let j = 0; j < nV; j++) {
      if (Math.abs(a.weights[i][j] - b.weights[i][j]) > 1e-7) return false;
      if (dist(a.controlPoints[i][j], b.controlPoints[i][j]) > ptTol) return false;
    }
  }
  return true;
}

function sampleLoopUV(
  surface: Surface,
  lp: BrepLoop,
  coedgeById: ReadonlyMap<string, BrepCoedge>,
  edgeById: ReadonlyMap<string, BrepEdge>,
): Vec2[] {
  const poly: Vec2[] = [];
  for (const cid of lp.coedges) {
    const ce = coedgeById.get(cid);
    if (!ce) continue;
    const edge = edgeById.get(ce.edge);
    if (!edge) continue;
    const [t0, t1] = curveDomain(edge.curve);
    const steps = edge.curve.degree <= 1 && edge.curve.controlPoints.length <= 2 ? 2 : 12;
    const rev = ce.sense === 'reversed';
    for (let k = 0; k < steps; k++) {
      const f = k / steps;
      const t = rev ? t1 - (t1 - t0) * f : t0 + (t1 - t0) * f;
      const uv = closestSurfacePointUV(surface, evaluateCurve(edge.curve, t));
      poly.push([uv.u, uv.v]);
    }
  }
  return poly;
}

function minDistSqToPoly2D(p: Vec2, poly: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j][0], ay = poly[j][1];
    const dx = poly[i][0] - ax, dy = poly[i][1] - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 1e-24 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / l2)) : 0;
    const ex = p[0] - (ax + dx * t), ey = p[1] - (ay + dy * t);
    const d2 = ex * ex + ey * ey;
    if (d2 < best) best = d2;
  }
  return best;
}

function isLoopSubsumedByHoleUV(islandUV: readonly Vec2[], holeUV: readonly Vec2[], uvTol: number): boolean {
  if (islandUV.length < 3 || holeUV.length < 3) return false;
  const uvTolSq = uvTol * uvTol;
  let anyStrictlyInside = false;
  for (let i = 0; i < islandUV.length; i++) {
    const pt = islandUV[i];
    const onBnd = minDistSqToPoly2D(pt, holeUV) <= uvTolSq;
    if (onBnd) continue;
    if (!pointInPolygon2D(pt, holeUV)) return false;
    anyStrictlyInside = true;
  }
  if (anyStrictlyInside) return true;
  // All island vertices sit on the hole boundary (exact cap): test an interior probe point of islandUV.
  for (let i = 0, j = islandUV.length - 1; i < islandUV.length; j = i++) {
    const ax = islandUV[j][0], ay = islandUV[j][1];
    const bx = islandUV[i][0], by = islandUV[i][1];
    const dx = bx - ax, dy = by - ay;
    const segLen = Math.hypot(dx, dy);
    if (segLen <= uvTol * 4) continue;
    const mx = 0.5 * (ax + bx), my = 0.5 * (ay + by);
    const nx = -dy / segLen, ny = dx / segLen;
    const eps = Math.min(segLen * 0.1, Math.max(uvTol * 2, 1e-4));
    for (const s of [1, -1]) {
      const probe: Vec2 = [mx + s * eps * nx, my + s * eps * ny];
      if (pointInPolygon2D(probe, islandUV)) {
        return pointInPolygon2D(probe, holeUV);
      }
    }
  }
  return false;
}

/**
 * Restores trimmed surface faces by removing internal hole loops (`mode: 'internal'`)
 * or restoring the full underlying parametric surface domain (`mode: 'all'`).
 */
export function untrimSurfaceSheet(options: UntrimSurfaceSheetOptions): UntrimSurfaceSheetResult {
  const id = options.id ?? 'untrim_surface';
  const mode: UntrimSurfaceMode = options.mode ?? 'internal';
  if (!VALID_MODES.has(mode)) {
    throw new UntrimSurfaceError('PARAMETER', `untrim surface mode must be "internal" or "all" (got "${String(mode)}")`);
  }

  const src = options.brep;
  if (!src.bodies.length || !src.faces.length) {
    throw new UntrimSurfaceError('INPUT', 'target body has no faces to untrim');
  }

  const isSolid = src.bodies.some(b => b.kind === 'solid');
  const { loops: loopById, coedges: coedgeById, edges: edgeById, vertices: vertexById } = brepMaps(src);

  const requested = options.faces?.filter(Boolean) ?? [];
  if (isSolid && !requested.length) {
    throw new UntrimSurfaceError('SELECTION', 'untrim on a solid requires picking one or more faces (or Unstitch the solid into a surface first)');
  }

  const targetFaceIds = new Set<string>();
  if (requested.length) {
    for (const sel of requested) {
      let matched = src.faces.filter(f => f.name === sel || f.id === sel);
      if (!matched.length) {
        matched = src.faces.filter(
          f => typeof f.name === 'string' && f.name.startsWith(sel + '#') && /^#\d+$/.test(f.name.slice(sel.length)),
        );
      }
      if (!matched.length) {
        throw new UntrimSurfaceError('REFERENCE', `face "${sel}" was not found on the target body`);
      }
      for (const f of matched) targetFaceIds.add(f.id);
    }
  } else {
    for (const f of src.faces) targetFaceIds.add(f.id);
  }

  if (options.tolerance !== undefined && (!Number.isFinite(options.tolerance) || options.tolerance <= 0)) {
    throw new UntrimSurfaceError('PARAMETER', `untrim surface tolerance must be a finite positive number (got ${String(options.tolerance)})`);
  }

  const allPts = src.vertices.map(v => v.point);
  const tol = options.tolerance ?? linearToleranceMM(geometryScaleMM(allPts));
  const weldTol = Math.max(tol * 2, 1e-5);

  const rawSourceFaces: BrepFace[] = isSolid
    ? src.faces.filter(f => targetFaceIds.has(f.id))
    : [...src.faces];

  // Drop co-surfacial island/fragment faces on the exact same underlying surface that would
  // overlap a healed hole region (mode='internal') or full-domain restore (mode='all') (#6590).
  const subsumedIndices = new Set<number>();
  if (rawSourceFaces.length > 1) {
    const surfTol = Math.max(weldTol * 10, 1e-4);
    const outerUVCache = new Map<number, Vec2[]>();
    const getOuterUV = (idx: number, surf: Surface): Vec2[] => {
      let cached = outerUVCache.get(idx);
      if (cached) return cached;
      const outerLp = rawSourceFaces[idx].loops.map(lid => loopById.get(lid)!).find(lp => lp.kind === 'outer');
      cached = outerLp ? sampleLoopUV(surf, outerLp, coedgeById, edgeById) : [];
      outerUVCache.set(idx, cached);
      return cached;
    };

    for (let i = 0; i < rawSourceFaces.length; i++) {
      if (subsumedIndices.has(i)) continue;
      const f = rawSourceFaces[i];
      if (!targetFaceIds.has(f.id) || f.surface.kind !== 'surface') continue;
      const fSurf = f.surface;

      if (mode === 'all') {
        for (let j = 0; j < rawSourceFaces.length; j++) {
          if (j === i || subsumedIndices.has(j)) continue;
          const g = rawSourceFaces[j];
          if (!sameUnderlyingSurface(fSurf, g.surface, surfTol)) continue;
          if (!targetFaceIds.has(g.id) || i < j) {
            subsumedIndices.add(j);
          }
        }
        continue;
      }

      // mode === 'internal': collect removed inner loops of f only if another face shares fSurf.
      const innerLoops = f.loops.map(lid => loopById.get(lid)!).filter(lp => lp.kind === 'inner');
      if (!innerLoops.length) continue;
      const sameSurfSiblings: number[] = [];
      for (let j = 0; j < rawSourceFaces.length; j++) {
        if (j === i || subsumedIndices.has(j)) continue;
        if (sameUnderlyingSurface(fSurf, rawSourceFaces[j].surface, surfTol)) {
          sameSurfSiblings.push(j);
        }
      }
      if (!sameSurfSiblings.length) continue;

      const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(fSurf);
      const uvTol = Math.max(1e-4 * Math.hypot(u1 - u0, v1 - v0), 1e-6);
      const holePolys = innerLoops.map(lp => sampleLoopUV(fSurf, lp, coedgeById, edgeById));

      for (const j of sameSurfSiblings) {
        const islandUV = getOuterUV(j, fSurf);
        if (holePolys.some(holeUV => isLoopSubsumedByHoleUV(islandUV, holeUV, uvTol))) {
          subsumedIndices.add(j);
        }
      }
    }
  }

  const outputSourceFaces: BrepFace[] = subsumedIndices.size > 0
    ? rawSourceFaces.filter((_, idx) => !subsumedIndices.has(idx))
    : rawSourceFaces;

  const vertices: BrepVertexInput[] = [];
  const edges: BrepEdgeInput[] = [];
  const faces: BrepFaceInput[] = [];

  const copiedVertices = new Set<string>();
  const copiedEdges = new Set<string>();
  let nextVert = 0;
  let nextEdge = 0;

  const ensureSrcVertex = (vid: string) => {
    if (copiedVertices.has(vid)) return;
    copiedVertices.add(vid);
    const v = vertexById.get(vid)!;
    vertices.push({
      id: v.id,
      point: [v.point[0], v.point[1], v.point[2]] as Point,
      ...(v.tolerance !== undefined ? { tolerance: v.tolerance } : {}),
    });
  };

  const ensureSrcEdge = (eid: string) => {
    if (copiedEdges.has(eid)) return;
    copiedEdges.add(eid);
    const e = edgeById.get(eid)!;
    ensureSrcVertex(e.vertices[0]);
    ensureSrcVertex(e.vertices[1]);
    edges.push({
      id: e.id,
      ...(e.name ? { name: e.name } : {}),
      curve: e.curve,
      vertices: [e.vertices[0], e.vertices[1]],
      ...(e.tolerance !== undefined ? { tolerance: e.tolerance } : {}),
    });
  };

  const weldNewVertex = (pt: Point, pool: { id: string; point: Point }[]): { id: string; point: Point } => {
    let best: { id: string; point: Point } | null = null;
    let bestDist = weldTol;
    for (const existing of pool) {
      const d = dist(existing.point, pt);
      if (d <= bestDist) {
        best = existing;
        bestDist = d;
      }
    }
    if (best) return best;
    const vid = `${id}_v_${nextVert++}`;
    const copy: Point = clone3(pt);
    const entry = { id: vid, point: copy };
    pool.push(entry);
    vertices.push({ id: vid, point: copy, tolerance: tol });
    return entry;
  };

  let untrimmedFaceCount = 0;
  let removedInnerLoopCount = 0;

  for (let fi = 0; fi < outputSourceFaces.length; fi++) {
    const f = outputSourceFaces[fi];
    const isTarget = targetFaceIds.has(f.id);

    if (isTarget && mode === 'all') {
      const innerCount = f.loops.filter(lid => loopById.get(lid)?.kind === 'inner').length;
      removedInnerLoopCount += innerCount;
      untrimmedFaceCount++;

      const s = f.surface;
      if (s.kind !== 'surface') {
        throw new UntrimSurfaceError('GEOMETRY', `face "${f.name ?? f.id}" is a faceted patch with no analytical/NURBS surface domain to untrim`);
      }
      const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(s);
      const rawSides: { curve: Curve; reversed: boolean }[] = [
        { curve: extractSurfaceIsoCurveGeometry(s, { fixedAxis: 'v', parameter: v0, curveId: `${id}_f${fi}_v0` }), reversed: false },
        { curve: extractSurfaceIsoCurveGeometry(s, { fixedAxis: 'u', parameter: u1, curveId: `${id}_f${fi}_u1` }), reversed: false },
        { curve: extractSurfaceIsoCurveGeometry(s, { fixedAxis: 'v', parameter: v1, curveId: `${id}_f${fi}_v1` }), reversed: true },
        { curve: extractSurfaceIsoCurveGeometry(s, { fixedAxis: 'u', parameter: u0, curveId: `${id}_f${fi}_u0` }), reversed: true },
      ];

      const activeSides = rawSides.filter(side => !collapsedCurve(side.curve, weldTol));
      if (activeSides.length < 2) {
        throw new UntrimSurfaceError('GEOMETRY', `face "${f.name ?? f.id}" has a degenerate underlying surface domain`);
      }

      const faceVerts: { id: string; point: Point }[] = [];
      const createdEdges: { id: string; curve: Curve }[] = [];
      const uses: { edge: string; sense: 'forward' | 'reversed' }[] = [];

      for (const side of activeSides) {
        let matchedEdgeId: string | null = null;
        let matchedSense: 'forward' | 'reversed' = side.reversed ? 'reversed' : 'forward';
        for (const prev of createdEdges) {
          const match = curvesCoincide(prev.curve, side.curve, weldTol);
          if (match) {
            matchedEdgeId = prev.id;
            const naturalSense = match === 'forward' ? 'forward' : 'reversed';
            matchedSense = side.reversed
              ? (flipSense(naturalSense))
              : naturalSense;
            break;
          }
        }
        if (matchedEdgeId) {
          uses.push({ edge: matchedEdgeId, sense: matchedSense });
        } else {
          const [t0, t1] = curveDomain(side.curve);
          const p0 = evaluateCurve(side.curve, t0);
          const p1 = evaluateCurve(side.curve, t1);
          const vStart = weldNewVertex(p0, faceVerts);
          const vEnd = weldNewVertex(p1, faceVerts);
          const g0 = dist(p0, vStart.point);
          const g1 = dist(p1, vEnd.point);
          const edgeTol = Math.max(tol, g0 * 2, g1 * 2);
          const eid = `${id}_e_${nextEdge++}`;
          edges.push({
            id: eid,
            curve: side.curve,
            vertices: [vStart.id, vEnd.id],
            tolerance: edgeTol,
          });
          createdEdges.push({ id: eid, curve: side.curve });
          uses.push({ edge: eid, sense: side.reversed ? 'reversed' : 'forward' });
        }
      }

      const finalUses = f.sense === 'reversed'
        ? [...uses].reverse().map(u => ({ edge: u.edge, sense: (flipSense(u.sense)) as 'forward' | 'reversed' }))
        : uses;

      faces.push({
        id: f.id,
        ...(f.name ? { name: f.name } : {}),
        ...(f.color ? { color: f.color } : {}),
        ...(f.analytic ? { analytic: f.analytic } : {}),
        surface: s,
        sense: f.sense,
        loops: [brepOuterLoop(finalUses)],
      });
      continue;
    }

    const keptLoops: BrepLoopInput[] = [];
    let faceDroppedInner = 0;
    for (const lid of f.loops) {
      const lp = loopById.get(lid)!;
      if (isTarget && mode === 'internal' && lp.kind === 'inner') {
        faceDroppedInner++;
        continue;
      }
      keptLoops.push({
        kind: lp.kind,
        uses: lp.coedges.map(cid => {
          const ce = coedgeById.get(cid)!;
          ensureSrcEdge(ce.edge);
          return {
            edge: ce.edge,
            sense: ce.sense,
            ...(ce.pcurve ? { pcurve: ce.pcurve } : {}),
          };
        }),
      });
    }
    if (faceDroppedInner > 0) {
      removedInnerLoopCount += faceDroppedInner;
      untrimmedFaceCount++;
    }

    faces.push({
      id: f.id,
      ...(f.name ? { name: f.name } : {}),
      ...(f.color ? { color: f.color } : {}),
      ...(f.analytic ? { analytic: f.analytic } : {}),
      surface: f.surface,
      sense: f.sense,
      loops: keptLoops,
    });
  }

  if (mode === 'internal' && removedInnerLoopCount === 0) {
    throw new UntrimSurfaceError(
      'SELECTION',
      'no internal hole trim loops found on the selected face(s); switch Mode to "All edges" to restore the full untrimmed surface boundary',
    );
  }

  // Partition output faces into edge-connected open shells so non-adjacent solid faces,
  // multi-shell sheets, and mode='all' untrimmed faces stay strictly valid (#3725).
  const edgeToFaces = new Map<string, number[]>();
  faces.forEach((f, idx) => {
    for (const lp of f.loops) {
      for (const u of lp.uses) {
        appendToMapArray(edgeToFaces, u.edge, idx);
      }
    }
  });
  const visited = new Uint8Array(faces.length);
  const shells: BrepBuildInput['bodies'][number]['shells'][number][] = [];
  for (let start = 0; start < faces.length; start++) {
    if (visited[start]) continue;
    const comp: BrepFaceInput[] = [];
    const queue = [start];
    visited[start] = 1;
    while (queue.length) {
      const cur = queue.shift()!;
      comp.push(faces[cur]);
      for (const lp of faces[cur].loops) {
        for (const u of lp.uses) {
          for (const nb of edgeToFaces.get(u.edge) ?? []) {
            if (!visited[nb]) {
              visited[nb] = 1;
              queue.push(nb);
            }
          }
        }
      }
    }
    shells.push({
      id: shells.length === 0 ? `${id}_shell` : `${id}_shell_${shells.length}`,
      closed: false,
      faces: comp,
    });
  }

  const brep = buildBrep({
    source: { family: 'untrim-surface', id },
    vertices,
    edges,
    bodies: [{
      id: `${id}_sheet`,
      kind: 'sheet',
      shells,
    }],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);

  const chk = checkBrepStrict(brep);
  if (!chk.valid) {
    throw new UntrimSurfaceError('GEOMETRY', `untrimmed surface "${id}" failed strict B-rep check: ${chk.issues[0] ?? 'invalid B-rep'}`);
  }

  return {
    brep,
    report: {
      mode,
      untrimmedFaceCount,
      removedInnerLoopCount,
      totalFaces: brep.faces.length,
    },
  };
}
