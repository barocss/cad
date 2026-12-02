import type { Selection } from '@barocss/cad-model/app/commands';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import type { EdgeRef, FaceRef } from './renderer';
import { bodyEntirelyBehindEye } from './boxSelectionDepth';
import { transformPoint } from './hiddenUnderCursor';

export type DragSelectMode = 'box' | 'lasso';
export type LassoSelectionMode = 'replace' | 'add' | 'remove';

export interface LassoEnclosedResult {
  bodies: number[];
  faces: FaceRef[];
  edges: EdgeRef[];
  instances: string[];
}

function toWorldPoint(p: Vec3, transform?: Float64Array, offset?: Vec3): Vec3 {
  if (transform) return transformPoint(transform, p);
  if (offset) return [p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]];
  return [p[0], p[1], p[2]];
}

/** Ray-casting point-in-polygon check against a 2D closed polygon loop. */
export function pointInPolygon(px: number, py: number, polygon: readonly (readonly [number, number])[]): boolean {
  if (polygon.length < 3 || !Number.isFinite(px) || !Number.isFinite(py)) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersects = (yi > py) !== (yj > py)
      && px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Append a pointer vertex to a freehand lasso loop when spaced at least `minStep` px from the previous vertex. */
export function appendLassoPoint(points: [number, number][], x: number, y: number, minStep = 4): boolean {
  const last = points[points.length - 1];
  if (!last || Math.hypot(x - last[0], y - last[1]) >= minStep) {
    points.push([x, y]);
    return true;
  }
  return false;
}

function polygonBounds(polygon: readonly (readonly [number, number])[]): { minX: number; maxX: number; minY: number; maxY: number } | null {
  if (polygon.length < 3) return null;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of polygon) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX) || (maxX - minX < 3 && maxY - minY < 3)) return null;
  return { minX, maxX, minY, maxY };
}

/** Find all visible, pickable bodies, faces, edges, and placed instances strictly enclosed by `polygon`. */
export function findLassoEnclosedEntities(input: {
  polygon: readonly (readonly [number, number])[];
  bodies: readonly BodyResult[];
  pickFilter?: 'all' | 'face' | 'edge' | 'body';
  hiddenBodies?: ReadonlySet<number>;
  skipBodies?: ReadonlySet<number>;
  bodyOffsets?: ReadonlyMap<number, Vec3>;
  bodyTransforms?: ReadonlyMap<number, Float64Array>;
  eye?: Vec3;
  forward?: Vec3;
  project: (p: Vec3) => readonly [number, number, number];
  instances?: readonly { id: string; hidden?: boolean; ghost?: boolean; bodies: readonly BodyResult[] }[];
  instanceTransforms?: ReadonlyMap<string, Float64Array> | null;
}): LassoEnclosedResult {
  const bounds = polygonBounds(input.polygon);
  if (!bounds) return { bodies: [], faces: [], edges: [], instances: [] };

  const filter = input.pickFilter ?? 'all';
  const eye = input.eye;
  const forward = input.forward;

  const isWorldPointInside = (wp: Vec3): boolean => {
    if (eye && forward) {
      const dz = (wp[0] - eye[0]) * forward[0] + (wp[1] - eye[1]) * forward[1] + (wp[2] - eye[2]) * forward[2];
      if (!(dz > 1e-4)) return false;
    }
    const q = input.project(wp);
    if (!Number.isFinite(q[0]) || !Number.isFinite(q[1]) || q[2] < -1 || q[2] > 1.05) return false;
    if (q[0] < bounds.minX || q[0] > bounds.maxX || q[1] < bounds.minY || q[1] > bounds.maxY) return false;
    return pointInPolygon(q[0], q[1], input.polygon);
  };

  const bodies: number[] = [];
  const faces: FaceRef[] = [];
  const edges: EdgeRef[] = [];
  const instances: string[] = [];

  input.bodies.forEach((b, bi) => {
    if (input.hiddenBodies?.has(bi) || input.skipBodies?.has(bi)) return;
    const mesh = b.mesh;
    const tr = input.bodyTransforms?.get(bi);
    const off = tr ? undefined : input.bodyOffsets?.get(bi);

    if (filter === 'face') {
      const P = mesh.positions;
      const vertCount = Math.floor(P.length / 3);
      const faceAllIn = new Map<number, boolean>();
      const faceHasVert = new Map<number, boolean>();
      for (let v = 0; v < Math.min(vertCount, mesh.faceOfVertex.length); v++) {
        const f = mesh.faceOfVertex[v];
        if (f < 0 || f >= mesh.faces.length) continue;
        faceHasVert.set(f, true);
        if (faceAllIn.get(f) === false) continue;
        const k = v * 3;
        const ok = isWorldPointInside(toWorldPoint([P[k], P[k + 1], P[k + 2]], tr, off));
        faceAllIn.set(f, ok);
      }
      for (let f = 0; f < mesh.faces.length; f++) {
        if (!faceHasVert.get(f)) continue;
        if (faceAllIn.get(f) && isWorldPointInside(toWorldPoint(mesh.faces[f].centroid, tr, off))) {
          faces.push({ body: bi, face: f });
        }
      }
      return;
    }

    if (filter === 'edge') {
      const segsByEdge = new Map<number, [Vec3, Vec3][]>();
      const L = mesh.edgeLines;
      for (let s = 0; s * 6 < L.length; s++) {
        const edgeIdx = mesh.edgeOfSegment[2 * s];
        const list = segsByEdge.get(edgeIdx) ?? [];
        list.push([[L[6 * s], L[6 * s + 1], L[6 * s + 2]], [L[6 * s + 3], L[6 * s + 4], L[6 * s + 5]]]);
        segsByEdge.set(edgeIdx, list);
      }
      for (const edge of mesh.edges) {
        const segs = segsByEdge.get(edge.index);
        if (!segs?.length) {
          const mid: Vec3 = [(edge.a[0] + edge.b[0]) * 0.5, (edge.a[1] + edge.b[1]) * 0.5, (edge.a[2] + edge.b[2]) * 0.5];
          if (
            isWorldPointInside(toWorldPoint(edge.a, tr, off))
            && isWorldPointInside(toWorldPoint(mid, tr, off))
            && isWorldPointInside(toWorldPoint(edge.b, tr, off))
          ) {
            edges.push({ body: bi, edge: edge.index });
          }
          continue;
        }
        let allIn = true;
        for (const [p0, p1] of segs) {
          const mid: Vec3 = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5, (p0[2] + p1[2]) * 0.5];
          if (
            !isWorldPointInside(toWorldPoint(p0, tr, off))
            || !isWorldPointInside(toWorldPoint(mid, tr, off))
            || !isWorldPointInside(toWorldPoint(p1, tr, off))
          ) {
            allIn = false;
            break;
          }
        }
        if (allIn) edges.push({ body: bi, edge: edge.index });
      }
      return;
    }

    const P = b.pointCloud?.positions ?? mesh.positions;
    if (!tr && !off && eye && forward && bodyEntirelyBehindEye({ bounds: mesh.bounds, positions: P }, eye, forward)) return;
    const totalFloats = P.length;
    if (totalFloats < 3) return;
    const step = Math.max(3, Math.floor(totalFloats / 3 / 400) * 3);
    let total = 0;
    let inside = 0;
    for (let k = 0; k < totalFloats; k += step) {
      total++;
      if (!isWorldPointInside(toWorldPoint([P[k], P[k + 1], P[k + 2]], tr, off))) {
        inside = -1;
        break;
      }
      inside++;
    }
    if (inside > 0 && inside === total) bodies.push(bi);
  });

  if (filter === 'all' || filter === 'body') {
    for (const inst of input.instances ?? []) {
      if (inst.hidden || inst.ghost || !inst.bodies.length) continue;
      const pose = input.instanceTransforms?.get(inst.id);
      let allIn = true;
      let checkedAny = false;
      for (const body of inst.bodies) {
        const P = body.mesh.positions;
        if (P.length < 3) continue;
        const step = Math.max(3, Math.floor(P.length / 3 / 200) * 3);
        for (let k = 0; k < P.length; k += step) {
          checkedAny = true;
          if (!isWorldPointInside(toWorldPoint([P[k], P[k + 1], P[k + 2]], pose))) {
            allIn = false;
            break;
          }
        }
        if (!allIn) break;
      }
      if (checkedAny && allIn) instances.push(inst.id);
    }
  }

  return { bodies, faces, edges, instances };
}

/** Check which selected faces/edges in `prev` are enclosed by `polygon` (for Alt-remove sub-entity parity in `'all'` mode). */
export function enclosedSelectedSubEntities(input: {
  polygon: readonly (readonly [number, number])[];
  selection: Selection;
  bodies: readonly BodyResult[];
  bodyOffsets?: ReadonlyMap<number, Vec3>;
  bodyTransforms?: ReadonlyMap<number, Float64Array>;
  eye?: Vec3;
  forward?: Vec3;
  project: (p: Vec3) => readonly [number, number, number];
}): { faces: FaceRef[]; edges: EdgeRef[] } {
  const faces = input.selection.faces.length
    ? findLassoEnclosedEntities({ ...input, pickFilter: 'face' }).faces
    : [];
  const edges = input.selection.edges.length
    ? findLassoEnclosedEntities({ ...input, pickFilter: 'edge' }).edges
    : [];
  return { faces, edges };
}

function dedupeFaces(list: readonly FaceRef[]): FaceRef[] {
  const seen = new Set<string>();
  const out: FaceRef[] = [];
  for (const item of list) {
    const key = `${item.body}:${item.face}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

function dedupeEdges(list: readonly EdgeRef[]): EdgeRef[] {
  const seen = new Set<string>();
  const out: EdgeRef[] = [];
  for (const item of list) {
    const key = `${item.body}:${item.edge}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

/** Merge/subtract lasso hits with existing selection honoring replace, Shift-add, and Alt-remove parity. */
export function applyLassoSelectionUpdate(
  prevSelection: Selection,
  prevInstances: readonly string[],
  hit: LassoEnclosedResult,
  pickFilter: 'all' | 'face' | 'edge' | 'body',
  mode: LassoSelectionMode,
  subHits?: { faces: FaceRef[]; edges: EdgeRef[] },
): { selection: Selection; instanceSelection?: string[] } {
  if (pickFilter === 'face') {
    if (mode === 'replace') return { selection: { faces: hit.faces, edges: [], bodies: [] }, instanceSelection: [] };
    if (mode === 'add') return { selection: { faces: dedupeFaces([...prevSelection.faces, ...hit.faces]), edges: [], bodies: [] } };
    const drop = new Set(hit.faces.map(f => `${f.body}:${f.face}`));
    return {
      selection: {
        ...prevSelection,
        faces: prevSelection.faces.filter(f => !drop.has(`${f.body}:${f.face}`)),
      },
    };
  }

  if (pickFilter === 'edge') {
    if (mode === 'replace') return { selection: { faces: [], edges: hit.edges, bodies: [] }, instanceSelection: [] };
    if (mode === 'add') return { selection: { faces: [], edges: dedupeEdges([...prevSelection.edges, ...hit.edges]), bodies: [] } };
    const drop = new Set(hit.edges.map(e => `${e.body}:${e.edge}`));
    return {
      selection: {
        ...prevSelection,
        edges: prevSelection.edges.filter(e => !drop.has(`${e.body}:${e.edge}`)),
      },
    };
  }

  if (mode === 'replace') {
    return {
      selection: { faces: [], edges: [], bodies: hit.bodies },
      instanceSelection: hit.instances,
    };
  }

  if (mode === 'add') {
    if (hit.instances.length > 0 && hit.bodies.length === 0) {
      return {
        selection: prevSelection,
        instanceSelection: [...new Set([...prevInstances, ...hit.instances])],
      };
    }
    return {
      selection: {
        faces: [],
        edges: [],
        bodies: [...new Set([...prevSelection.bodies, ...hit.bodies])],
      },
      instanceSelection: hit.instances.length ? [...new Set([...prevInstances, ...hit.instances])] : undefined,
    };
  }

  // mode === 'remove'
  const dropBodies = new Set(hit.bodies);
  const dropFaces = new Set((subHits?.faces ?? []).map(f => `${f.body}:${f.face}`));
  const dropEdges = new Set((subHits?.edges ?? []).map(e => `${e.body}:${e.edge}`));
  const dropInstances = new Set(hit.instances);

  return {
    selection: {
      ...prevSelection,
      bodies: prevSelection.bodies.filter(b => !dropBodies.has(b)),
      faces: prevSelection.faces.filter(f => !dropBodies.has(f.body) && !dropFaces.has(`${f.body}:${f.face}`)),
      edges: prevSelection.edges.filter(e => !dropBodies.has(e.body) && !dropEdges.has(`${e.body}:${e.edge}`)),
    },
    ...(prevInstances.length ? { instanceSelection: prevInstances.filter(id => !dropInstances.has(id)) } : {}),
  };
}
