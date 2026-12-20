// Surface Untrim (layer 3 feature — parametric surface untrimming):
// Restores trimmed surface faces by either:
// - `mode: 'internal'` (default): removing inner hole trim loops while preserving outer boundaries
//   and adjacent stitched faces on an open sheet (or extracting untrimmed sheet faces from a solid).
// - `mode: 'all'`: restoring each targeted face to its full underlying parametric domain
//   `[u0, u1] × [v0, v1]` via exact NURBS iso-curve extraction (handling collapsed poles and periodic seams).
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, surfaceDomain } from '../core/math.js';
import { dist } from '../core/vec3.js';
import { extractSurfaceIsoCurve } from '../nurbs/surfaces/surface-isocurve.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import {
  buildBrep, checkBrep,
  type Brep, type BrepBuildInput, type BrepFace, type BrepFaceInput, type BrepLoopInput,
} from '../brep/brep-core.js';
import {
  normalizeBrepEdgeNames,
  type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import type { Curve, Point } from '../types.js';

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
  const loopById = new Map(src.loops.map(l => [l.id, l]));
  const coedgeById = new Map(src.coedges.map(c => [c.id, c]));
  const edgeById = new Map(src.edges.map(e => [e.id, e]));
  const vertexById = new Map(src.vertices.map(v => [v.id, v]));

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

  const outputSourceFaces: BrepFace[] = isSolid
    ? src.faces.filter(f => targetFaceIds.has(f.id))
    : [...src.faces];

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
    const copy: Point = [pt[0], pt[1], pt[2]];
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
        { curve: extractSurfaceIsoCurve(s, { fixedAxis: 'v', parameter: v0, curveId: `${id}_f${fi}_v0` }).curve, reversed: false },
        { curve: extractSurfaceIsoCurve(s, { fixedAxis: 'u', parameter: u1, curveId: `${id}_f${fi}_u1` }).curve, reversed: false },
        { curve: extractSurfaceIsoCurve(s, { fixedAxis: 'v', parameter: v1, curveId: `${id}_f${fi}_v1` }).curve, reversed: true },
        { curve: extractSurfaceIsoCurve(s, { fixedAxis: 'u', parameter: u0, curveId: `${id}_f${fi}_u0` }).curve, reversed: true },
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
              ? (naturalSense === 'forward' ? 'reversed' : 'forward')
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
        ? [...uses].reverse().map(u => ({ edge: u.edge, sense: (u.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed' }))
        : uses;

      faces.push({
        id: f.id,
        ...(f.name ? { name: f.name } : {}),
        ...(f.color ? { color: f.color } : {}),
        ...(f.analytic ? { analytic: f.analytic } : {}),
        surface: s,
        sense: f.sense,
        loops: [{ kind: 'outer', uses: finalUses }],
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
        const list = edgeToFaces.get(u.edge);
        if (list) list.push(idx);
        else edgeToFaces.set(u.edge, [idx]);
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

  const chk = checkBrep(brep, { strict: true });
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
