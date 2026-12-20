// Surface Unstitch (layer 3 feature — inverse of Sew):
// Splits a solid or multi-face stitched sheet B-rep into independent open sheet B-reps while
// preserving exact surface geometry, analytic descriptors, outer/inner loops, pcurves, face/edge
// names, and strict B-rep validity. When `faces` is omitted, explodes every face into its own
// single-face open sheet; when a strict subset of faces is named, detaches those faces as
// individual sheets and keeps the remaining connected face groups as open sheet bodies.
import { KernelError } from '../core/barocss-error.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import {
  buildBrep, checkBrep,
  type Brep, type BrepFaceInput, type BrepLoopInput,
} from '../brep/brep-core.js';
import {
  normalizeBrepEdgeNames,
  type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import type { Point } from '../types.js';

export interface UnstitchSurfaceSheetOptions {
  readonly id?: string;
  readonly brep: Brep;
  /** Optional subset of face names (or face ids) to detach. Omit to explode every face. */
  readonly faces?: readonly string[];
  readonly tolerance?: number;
}

export interface UnstitchSurfaceSheetReport {
  readonly sourceFaceCount: number;
  readonly detachedFaceCount: number;
  readonly sheetCount: number;
}

export interface UnstitchSurfaceSheetResult {
  readonly breps: readonly Brep[];
  readonly report: UnstitchSurfaceSheetReport;
}

export class UnstitchSurfaceError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY', detail: string) {
    super(`unstitch surface: ${detail}`, { code: refusal });
    this.name = 'UnstitchSurfaceError';
  }
}

function buildSubsetSheet(
  src: Brep,
  faceIds: readonly string[],
  sheetId: string,
  tol: number,
  loopById: ReadonlyMap<string, Brep['loops'][number]>,
  coedgeById: ReadonlyMap<string, Brep['coedges'][number]>,
  edgeById: ReadonlyMap<string, Brep['edges'][number]>,
  vertexById: ReadonlyMap<string, Brep['vertices'][number]>,
  faceById: ReadonlyMap<string, Brep['faces'][number]>,
): Brep {
  const usedEdges = new Set<string>();
  const usedVertices = new Set<string>();

  const faces: BrepFaceInput[] = faceIds.map(fid => {
    const f = faceById.get(fid)!;
    const loops: BrepLoopInput[] = f.loops.map(lid => {
      const lp = loopById.get(lid)!;
      return {
        kind: lp.kind,
        uses: lp.coedges.map(cid => {
          const ce = coedgeById.get(cid)!;
          usedEdges.add(ce.edge);
          const e = edgeById.get(ce.edge)!;
          usedVertices.add(e.vertices[0]);
          usedVertices.add(e.vertices[1]);
          return {
            edge: ce.edge,
            sense: ce.sense,
            ...(ce.pcurve ? { pcurve: ce.pcurve } : {}),
          };
        }),
      };
    });
    return {
      id: f.id,
      ...(f.name ? { name: f.name } : {}),
      ...(f.color ? { color: f.color } : {}),
      ...(f.analytic ? { analytic: f.analytic } : {}),
      surface: f.surface,
      sense: f.sense,
      loops,
    };
  });

  const vertices: BrepVertexInput[] = [...usedVertices].map(vid => {
    const v = vertexById.get(vid)!;
    return {
      id: v.id,
      point: [v.point[0], v.point[1], v.point[2]] as Point,
      ...(v.tolerance !== undefined ? { tolerance: v.tolerance } : {}),
    };
  });

  const edges: BrepEdgeInput[] = [...usedEdges].map(eid => {
    const e = edgeById.get(eid)!;
    return {
      id: e.id,
      ...(e.name ? { name: e.name } : {}),
      curve: e.curve,
      vertices: [e.vertices[0], e.vertices[1]],
      ...(e.tolerance !== undefined ? { tolerance: e.tolerance } : {}),
    };
  });

  const brep = buildBrep({
    source: { family: 'unstitch-surface', id: sheetId },
    vertices,
    edges,
    bodies: [{
      id: `${sheetId}_sheet`,
      kind: 'sheet',
      shells: [{
        id: `${sheetId}_shell`,
        closed: false,
        faces,
      }],
    }],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);

  const chk = checkBrep(brep, { strict: true });
  if (!chk.valid) {
    throw new UnstitchSurfaceError('GEOMETRY', `unstitched sheet "${sheetId}" failed strict B-rep check: ${chk.issues[0] ?? 'invalid B-rep'}`);
  }
  return brep;
}

/** Partition a set of face IDs into edge-connected components so remaining faces stay stitched cleanly. */
function connectedFaceGroups(
  faceIds: readonly string[],
  faceById: ReadonlyMap<string, Brep['faces'][number]>,
  loopById: ReadonlyMap<string, Brep['loops'][number]>,
  coedgeById: ReadonlyMap<string, Brep['coedges'][number]>,
): string[][] {
  const allowed = new Set(faceIds);
  const edgeToFaces = new Map<string, string[]>();
  for (const fid of faceIds) {
    const f = faceById.get(fid)!;
    for (const lid of f.loops) {
      const lp = loopById.get(lid)!;
      for (const cid of lp.coedges) {
        const ce = coedgeById.get(cid)!;
        const list = edgeToFaces.get(ce.edge);
        if (list) list.push(fid);
        else edgeToFaces.set(ce.edge, [fid]);
      }
    }
  }
  const adj = new Map<string, Set<string>>();
  for (const fid of faceIds) adj.set(fid, new Set());
  for (const list of edgeToFaces.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        adj.get(list[i])!.add(list[j]);
        adj.get(list[j])!.add(list[i]);
      }
    }
  }
  const visited = new Set<string>();
  const groups: string[][] = [];
  for (const fid of faceIds) {
    if (visited.has(fid)) continue;
    const group: string[] = [];
    const queue = [fid];
    visited.add(fid);
    while (queue.length) {
      const cur = queue.shift()!;
      group.push(cur);
      for (const nxt of adj.get(cur)!) {
        if (allowed.has(nxt) && !visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    groups.push(group);
  }
  return groups;
}

/**
 * Unstitches a multi-face solid or stitched sheet B-rep into independent open sheet bodies.
 */
export function unstitchSurfaceSheet(options: UnstitchSurfaceSheetOptions): UnstitchSurfaceSheetResult {
  const id = options.id ?? 'unstitch_surface';
  const src = options.brep;
  if (!src.bodies.length || src.faces.length < 2) {
    throw new UnstitchSurfaceError('SELECTION', 'unstitch requires a body with at least 2 faces');
  }

  const allPts = src.vertices.map(v => v.point);
  if (options.tolerance !== undefined && (!Number.isFinite(options.tolerance) || !(options.tolerance > 0))) {
    throw new UnstitchSurfaceError('PARAMETER', `unstitch tolerance must be a finite positive number (got ${String(options.tolerance)})`);
  }
  const tol = options.tolerance ?? linearToleranceMM(geometryScaleMM(allPts));

  const faceById = new Map(src.faces.map(f => [f.id, f]));
  const loopById = new Map(src.loops.map(l => [l.id, l]));
  const coedgeById = new Map(src.coedges.map(c => [c.id, c]));
  const edgeById = new Map(src.edges.map(e => [e.id, e]));
  const vertexById = new Map(src.vertices.map(v => [v.id, v]));

  const requested = options.faces?.filter(name => typeof name === 'string' && name.length > 0) ?? [];
  let detachedIds: string[];
  let remainingIds: string[];

  if (requested.length === 0) {
    detachedIds = src.faces.map(f => f.id);
    remainingIds = [];
  } else {
    const selectedSet = new Set<string>();
    for (const refName of requested) {
      let matched = src.faces.filter(f => f.name === refName || f.id === refName);
      if (!matched.length) {
        matched = src.faces.filter(
          f => typeof f.name === 'string' && f.name.startsWith(refName + '#') && /^#\d+$/.test(f.name.slice(refName.length)),
        );
      }
      if (!matched.length) {
        throw new UnstitchSurfaceError('REFERENCE', `face "${refName}" not found on target body`);
      }
      for (const f of matched) selectedSet.add(f.id);
    }
    detachedIds = src.faces.filter(f => selectedSet.has(f.id)).map(f => f.id);
    remainingIds = src.faces.filter(f => !selectedSet.has(f.id)).map(f => f.id);
  }

  const groups: string[][] = [];
  if (remainingIds.length > 0) {
    for (const grp of connectedFaceGroups(remainingIds, faceById, loopById, coedgeById)) {
      groups.push(grp);
    }
  }
  for (const fid of detachedIds) {
    groups.push([fid]);
  }

  const breps = groups.map((faceIds, idx) =>
    buildSubsetSheet(
      src,
      faceIds,
      `${id}_${idx}`,
      tol,
      loopById,
      coedgeById,
      edgeById,
      vertexById,
      faceById,
    ),
  );

  return {
    breps,
    report: {
      sourceFaceCount: src.faces.length,
      detachedFaceCount: detachedIds.length,
      sheetCount: breps.length,
    },
  };
}
