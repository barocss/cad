import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { DisplayEdge, DisplayFace, DisplayMesh, Vec3 } from '@barocss/cad-model/engine/mesh';
import {
  rayInLocalSpace,
  rayIntersectsAabb,
  transformPoint,
  type HiddenCursorCandidateInstance,
} from './hiddenUnderCursor';

export type SelectOtherEntityKind = 'vertex' | 'edge' | 'face' | 'body' | 'instance-face';

export interface SelectOtherCandidate {
  id: string;
  kind: SelectOtherEntityKind;
  /** Ray travel distance from camera eye in world mm. */
  depth: number;
  label: string;
  detail: string;
  hidden: boolean;
  ghost: boolean;
  occluded: boolean;
  bodyIndex?: number;
  bodyKey?: string;
  faceIndex?: number;
  edgeIndex?: number;
  vertexAt?: Vec3;
  worldPoint: Vec3;
  instanceId?: string;
  instanceName?: string;
}

export interface SelectOtherInput {
  rayOrigin: Vec3;
  rayDir: Vec3;
  cursorX: number;
  cursorY: number;
  width: number;
  height: number;
  project: (p: Vec3) => readonly [number, number, number] | null;
  bodies: readonly BodyResult[];
  pickFilter?: 'all' | 'face' | 'edge' | 'body';
  hiddenBodies?: ReadonlySet<number>;
  docGhostBodies?: ReadonlySet<number>;
  bodyOffsets?: ReadonlyMap<number, Vec3>;
  bodyTransforms?: ReadonlyMap<number, Float64Array>;
  bodyNames?: readonly string[];
  instances?: readonly HiddenCursorCandidateInstance[];
  instanceTransforms?: ReadonlyMap<string, Float64Array> | null;
  edgeRadiusPx?: number;
  vertexRadiusPx?: number;
}

export interface SelectOtherPreviewGeometry {
  kind: 'point' | 'edges' | 'face';
  point?: readonly [number, number];
  edges: readonly (readonly [number, number, number, number])[];
  trianglePaths?: string;
}

const EPS = 1e-8;
const COINCIDENT_DEPTH_MM = 0.15;
const KIND_ORDER: Record<SelectOtherEntityKind, number> = {
  vertex: 0,
  edge: 1,
  face: 2,
  'instance-face': 3,
  body: 4,
};

function toWorldPoint(p: Vec3, transform?: Float64Array, offset?: Vec3): Vec3 {
  if (transform) return transformPoint(transform, p);
  if (offset) return [p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]];
  return [p[0], p[1], p[2]];
}

function humanFaceLabel(face: DisplayFace | undefined, index: number): string {
  if (!face?.name) return face?.kind === 'curved' ? `Curved face ${index + 1}` : `Face ${index + 1}`;
  const raw = face.name.includes('.') ? face.name.split('.').pop()! : face.name;
  const clean = raw.replace(/[_-]+/g, ' ').replace(/([a-z])(\d+)/gi, '$1 $2').trim();
  const title = clean ? clean[0].toUpperCase() + clean.slice(1) : `Face ${index + 1}`;
  return /face/i.test(title) ? title : `${title} face`;
}

function distSqToSegment2D(px: number, py: number, ax: number, ay: number, bx: number, by: number): { distSq: number; u: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return { distSq: (px - ax) * (px - ax) + (py - ay) * (py - ay), u: 0 };
  const u = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + u * dx;
  const cy = ay + u * dy;
  return { distSq: (px - cx) * (px - cx) + (py - cy) * (py - cy), u };
}

function nearestFaceRayHits(origin: Vec3, dir: Vec3, mesh: DisplayMesh): Map<number, number> {
  const nearest = new Map<number, number>();
  if (!mesh.indices.length || !mesh.positions.length) return nearest;
  if (!rayIntersectsAabb(origin, dir, mesh.bounds.min, mesh.bounds.max, Infinity)) return nearest;
  const pos = mesh.positions;
  const idx = mesh.indices;
  const fov = mesh.faceOfVertex;
  for (let i = 0; i < idx.length; i += 3) {
    const face = fov[idx[i]];
    if (face < 0 || !mesh.faces[face]) continue;
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const e1x = pos[b] - ax, e1y = pos[b + 1] - ay, e1z = pos[b + 2] - az;
    const e2x = pos[c] - ax, e2y = pos[c + 1] - ay, e2z = pos[c + 2] - az;
    const px = dir[1] * e2z - dir[2] * e2y;
    const py = dir[2] * e2x - dir[0] * e2z;
    const pz = dir[0] * e2y - dir[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-10) continue;
    const invDet = 1 / det;
    const tx = origin[0] - ax, ty = origin[1] - ay, tz = origin[2] - az;
    const u = (tx * px + ty * py + tz * pz) * invDet;
    if (u < -1e-6 || u > 1 + 1e-6) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * invDet;
    if (v < -1e-6 || u + v > 1 + 1e-6) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
    if (t > 1e-4) {
      const prev = nearest.get(face);
      if (prev === undefined || t < prev) nearest.set(face, t);
    }
  }
  return nearest;
}

function edgePolylineSegments(mesh: DisplayMesh, edge: DisplayEdge): readonly [Vec3, Vec3][] {
  const segs: [Vec3, Vec3][] = [];
  const L = mesh.edgeLines;
  for (let s = 0; s * 6 < L.length; s++) {
    if (mesh.edgeOfSegment[2 * s] !== edge.index) continue;
    segs.push([[L[6 * s], L[6 * s + 1], L[6 * s + 2]], [L[6 * s + 3], L[6 * s + 4], L[6 * s + 5]]]);
  }
  return segs.length ? segs : [[edge.a, edge.b]];
}

function statusTag(depth: number, extra?: string): string {
  const parts: string[] = [];
  if (extra) parts.push(extra);
  parts.push(`${depth.toFixed(1)} mm`);
  return parts.join(' · ');
}

function rayInBodyLocal(rayOrigin: Vec3, dir: Vec3, transform?: Float64Array, offset?: Vec3): { origin: Vec3; dir: Vec3; scale: number } | null {
  if (transform) return rayInLocalSpace(rayOrigin, dir, transform);
  if (offset) {
    return {
      origin: [rayOrigin[0] - offset[0], rayOrigin[1] - offset[1], rayOrigin[2] - offset[2]],
      dir,
      scale: 1,
    };
  }
  return { origin: rayOrigin, dir, scale: 1 };
}

/**
 * Compute the ray-depth-ordered pick stack under the cursor across visible, occluded,
 * ghosted, and hidden bodies (and placed assembly instances).
 */
export function collectSelectOtherCandidates(input: SelectOtherInput): SelectOtherCandidate[] {
  const dLen = Math.hypot(input.rayDir[0], input.rayDir[1], input.rayDir[2]);
  if (!Number.isFinite(dLen) || dLen < EPS) return [];
  const dir: Vec3 = [input.rayDir[0] / dLen, input.rayDir[1] / dLen, input.rayDir[2] / dLen];
  const filter = input.pickFilter ?? 'all';
  const edgeRadiusPx = input.edgeRadiusPx ?? 7;
  const vertexRadiusPx = input.vertexRadiusPx ?? 7;
  const edgeRadSq = edgeRadiusPx * edgeRadiusPx;

  const inView = (q: readonly [number, number, number] | null): q is readonly [number, number, number] =>
    !!q && Number.isFinite(q[0]) && Number.isFinite(q[1]) && q[2] >= -1 && q[2] <= 1.05;

  const depthAlongRay = (p: Vec3) =>
    (p[0] - input.rayOrigin[0]) * dir[0] + (p[1] - input.rayOrigin[1]) * dir[1] + (p[2] - input.rayOrigin[2]) * dir[2];

  const raw: SelectOtherCandidate[] = [];

  input.bodies.forEach((body, bi) => {
    const mesh = body.mesh;
    const hidden = !!input.hiddenBodies?.has(bi);
    const ghost = !!input.docGhostBodies?.has(bi);
    const tr = input.bodyTransforms?.get(bi);
    const off = tr ? undefined : input.bodyOffsets?.get(bi);
    const bodyLabel = input.bodyNames?.[bi] || `Body ${bi + 1}`;
    const localRay = rayInBodyLocal(input.rayOrigin, dir, tr, off);

    if (localRay) {
      const faceHits = nearestFaceRayHits(localRay.origin, localRay.dir, mesh);
      if (filter === 'body') {
        let bestFaceDist = Infinity;
        for (const t of faceHits.values()) {
          const d = t / localRay.scale;
          if (d < bestFaceDist) bestFaceDist = d;
        }
        if (Number.isFinite(bestFaceDist)) {
          raw.push({
            id: `body:${bi}`,
            kind: 'body',
            depth: bestFaceDist,
            label: bodyLabel,
            detail: '',
            hidden,
            ghost,
            occluded: false,
            bodyIndex: bi,
            bodyKey: body.key,
            worldPoint: [
              input.rayOrigin[0] + dir[0] * bestFaceDist,
              input.rayOrigin[1] + dir[1] * bestFaceDist,
              input.rayOrigin[2] + dir[2] * bestFaceDist,
            ],
          });
        }
      } else if (filter === 'all' || filter === 'face') {
        for (const [faceIdx, t] of faceHits) {
          const depth = t / localRay.scale;
          const face = mesh.faces[faceIdx];
          raw.push({
            id: `face:${bi}:${faceIdx}`,
            kind: 'face',
            depth,
            label: `${humanFaceLabel(face, faceIdx)} · ${bodyLabel}`,
            detail: '',
            hidden,
            ghost,
            occluded: false,
            bodyIndex: bi,
            bodyKey: body.key,
            faceIndex: faceIdx,
            worldPoint: [
              input.rayOrigin[0] + dir[0] * depth,
              input.rayOrigin[1] + dir[1] * depth,
              input.rayOrigin[2] + dir[2] * depth,
            ],
          });
        }
      }
    }

    if (filter === 'all' || filter === 'edge') {
      const edgeBest = new Map<number, { depth: number; worldPoint: Vec3 }>();
      const L = mesh.edgeLines;
      for (let s = 0; s * 6 < L.length; s++) {
        const edgeIdx = mesh.edgeOfSegment[2 * s];
        if (!mesh.edges[edgeIdx]) continue;
        const p0 = toWorldPoint([L[6 * s], L[6 * s + 1], L[6 * s + 2]], tr, off);
        const p1 = toWorldPoint([L[6 * s + 3], L[6 * s + 4], L[6 * s + 5]], tr, off);
        const q0 = input.project(p0);
        const q1 = input.project(p1);
        if (!inView(q0) || !inView(q1)) continue;
        const { distSq, u } = distSqToSegment2D(input.cursorX, input.cursorY, q0[0], q0[1], q1[0], q1[1]);
        if (distSq > edgeRadSq) continue;
        const wp: Vec3 = [
          p0[0] + (p1[0] - p0[0]) * u,
          p0[1] + (p1[1] - p0[1]) * u,
          p0[2] + (p1[2] - p0[2]) * u,
        ];
        const depth = depthAlongRay(wp);
        if (!(depth > 1e-4)) continue;
        const prev = edgeBest.get(edgeIdx);
        if (!prev || depth < prev.depth) edgeBest.set(edgeIdx, { depth, worldPoint: wp });
      }
      for (const [edgeIdx, hit] of edgeBest) {
        const edge = mesh.edges[edgeIdx];
        const edgeLabel = edge?.straight ? 'Edge' : 'Curved edge';
        raw.push({
          id: `edge:${bi}:${edgeIdx}`,
          kind: 'edge',
          depth: hit.depth,
          label: `${edgeLabel} · ${bodyLabel}`,
          detail: '',
          hidden,
          ghost,
          occluded: false,
          bodyIndex: bi,
          bodyKey: body.key,
          edgeIndex: edgeIdx,
          worldPoint: hit.worldPoint,
        });
      }
    }

    if (filter === 'all') {
      const seenVerts = new Set<string>();
      for (const edge of mesh.edges) {
        for (const pt of [edge.a, edge.b]) {
          const key = `${Math.round(pt[0] * 1000)}:${Math.round(pt[1] * 1000)}:${Math.round(pt[2] * 1000)}`;
          if (seenVerts.has(key)) continue;
          seenVerts.add(key);
          const wp = toWorldPoint(pt, tr, off);
          const depth = depthAlongRay(wp);
          if (!(depth > 1e-4)) continue;
          const q = input.project(wp);
          if (!inView(q)) continue;
          if (Math.hypot(q[0] - input.cursorX, q[1] - input.cursorY) >= vertexRadiusPx) continue;
          raw.push({
            id: `vertex:${bi}:${key}`,
            kind: 'vertex',
            depth,
            label: `Vertex · ${bodyLabel}`,
            detail: '',
            hidden,
            ghost,
            occluded: false,
            bodyIndex: bi,
            bodyKey: body.key,
            vertexAt: [pt[0], pt[1], pt[2]],
            worldPoint: wp,
          });
        }
      }
    }
  });

  if (filter === 'all' || filter === 'face' || filter === 'body') {
    for (const inst of input.instances ?? []) {
      const pose = input.instanceTransforms?.get(inst.id);
      const localRay = pose ? rayInLocalSpace(input.rayOrigin, dir, pose) : { origin: input.rayOrigin, dir, scale: 1 };
      if (!localRay) continue;
      inst.bodies.forEach((body, bi) => {
        const look = inst.looks?.get(body.key);
        const hidden = !!(inst.hidden || look?.hidden);
        const ghost = !!(inst.ghost || look?.ghost);
        const hits = nearestFaceRayHits(localRay.origin, localRay.dir, body.mesh);
        const instLabel = inst.name || inst.id;
        for (const [faceIdx, t] of hits) {
          const depth = t / localRay.scale;
          raw.push({
            id: `inst:${inst.id}:${bi}:${faceIdx}`,
            kind: 'instance-face',
            depth,
            label: `${humanFaceLabel(body.mesh.faces[faceIdx], faceIdx)} · ${instLabel}`,
            detail: '',
            hidden,
            ghost,
            occluded: false,
            bodyIndex: bi,
            bodyKey: body.key,
            faceIndex: faceIdx,
            instanceId: inst.id,
            instanceName: instLabel,
            worldPoint: [
              input.rayOrigin[0] + dir[0] * depth,
              input.rayOrigin[1] + dir[1] * depth,
              input.rayOrigin[2] + dir[2] * depth,
            ],
          });
          if (filter === 'body') break;
        }
      });
    }
  }

  let firstVisibleDepth = Infinity;
  for (const item of raw) {
    if (!item.hidden && !item.ghost && item.depth < firstVisibleDepth) firstVisibleDepth = item.depth;
  }

  for (const item of raw) {
    item.occluded = !item.hidden && !item.ghost && Number.isFinite(firstVisibleDepth) && item.depth > firstVisibleDepth + 0.05;
    const typeTag = item.kind === 'vertex'
      ? 'Vertex'
      : item.kind === 'edge'
        ? `Edge ${(item.edgeIndex ?? 0) + 1}`
        : item.kind === 'body'
          ? 'Body'
          : `Face ${(item.faceIndex ?? 0) + 1}`;
    item.detail = statusTag(item.depth, typeTag);
  }

  raw.sort((a, b) => {
    if (Math.abs(a.depth - b.depth) <= COINCIDENT_DEPTH_MM) {
      const kd = KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
      if (kd !== 0) return kd;
    }
    return a.depth - b.depth;
  });

  return raw;
}

/** Project 2D screen-space preview geometry (edges / face triangles / vertex point) for a hovered Select Other item. */
export function projectSelectOtherPreview(input: {
  candidate: SelectOtherCandidate;
  bodies: readonly BodyResult[];
  bodyOffsets?: ReadonlyMap<number, Vec3>;
  bodyTransforms?: ReadonlyMap<number, Float64Array>;
  instances?: readonly { id: string; bodies: readonly BodyResult[] }[];
  instanceTransforms?: ReadonlyMap<string, Float64Array> | null;
  project: (p: Vec3) => readonly [number, number, number];
}): SelectOtherPreviewGeometry | null {
  const { candidate } = input;
  if (candidate.kind === 'vertex') {
    const q = input.project(candidate.worldPoint);
    if (!Number.isFinite(q[0]) || !Number.isFinite(q[1])) return null;
    return { kind: 'point', point: [q[0], q[1]], edges: [] };
  }

  const mesh = candidate.kind === 'instance-face'
    ? input.instances?.find(it => it.id === candidate.instanceId)?.bodies[candidate.bodyIndex ?? -1]?.mesh
    : candidate.bodyIndex !== undefined
      ? input.bodies[candidate.bodyIndex]?.mesh
      : undefined;
  if (!mesh) return null;

  const tr = candidate.kind === 'instance-face'
    ? input.instanceTransforms?.get(candidate.instanceId!)
    : candidate.bodyIndex !== undefined ? input.bodyTransforms?.get(candidate.bodyIndex) : undefined;
  const off = candidate.kind === 'instance-face' || tr || candidate.bodyIndex === undefined
    ? undefined
    : input.bodyOffsets?.get(candidate.bodyIndex);

  const projectLocal = (p: Vec3): readonly [number, number] | null => {
    const wp = toWorldPoint(p, tr, off);
    const q = input.project(wp);
    return Number.isFinite(q[0]) && Number.isFinite(q[1]) ? [q[0], q[1]] : null;
  };

  if (candidate.kind === 'edge' && candidate.edgeIndex !== undefined) {
    const edge = mesh.edges[candidate.edgeIndex];
    if (!edge) return null;
    const edges: [number, number, number, number][] = [];
    for (const [a, b] of edgePolylineSegments(mesh, edge)) {
      const qa = projectLocal(a), qb = projectLocal(b);
      if (qa && qb) edges.push([qa[0], qa[1], qb[0], qb[1]]);
    }
    return { kind: 'edges', edges };
  }

  if (candidate.kind === 'body') {
    const edges: [number, number, number, number][] = [];
    const L = mesh.edgeLines;
    for (let s = 0; s * 6 < L.length; s++) {
      const qa = projectLocal([L[6 * s], L[6 * s + 1], L[6 * s + 2]]);
      const qb = projectLocal([L[6 * s + 3], L[6 * s + 4], L[6 * s + 5]]);
      if (qa && qb) edges.push([qa[0], qa[1], qb[0], qb[1]]);
    }
    return { kind: 'edges', edges };
  }

  if ((candidate.kind === 'face' || candidate.kind === 'instance-face') && candidate.faceIndex !== undefined) {
    const face = candidate.faceIndex;
    const edges: [number, number, number, number][] = [];
    for (const edge of mesh.edges) {
      if (edge.faces[0] !== face && edge.faces[1] !== face) continue;
      for (const [a, b] of edgePolylineSegments(mesh, edge)) {
        const qa = projectLocal(a), qb = projectLocal(b);
        if (qa && qb) edges.push([qa[0], qa[1], qb[0], qb[1]]);
      }
    }
    const paths: string[] = [];
    const pos = mesh.positions;
    const idx = mesh.indices;
    const fov = mesh.faceOfVertex;
    for (let i = 0; i + 2 < idx.length; i += 3) {
      if (fov[idx[i]] !== face) continue;
      const ia = idx[i] * 3, ib = idx[i + 1] * 3, ic = idx[i + 2] * 3;
      const qa = projectLocal([pos[ia], pos[ia + 1], pos[ia + 2]]);
      const qb = projectLocal([pos[ib], pos[ib + 1], pos[ib + 2]]);
      const qc = projectLocal([pos[ic], pos[ic + 1], pos[ic + 2]]);
      if (qa && qb && qc) {
        paths.push(`M${qa[0].toFixed(1)},${qa[1].toFixed(1)}L${qb[0].toFixed(1)},${qb[1].toFixed(1)}L${qc[0].toFixed(1)},${qc[1].toFixed(1)}Z`);
      }
    }
    return { kind: 'face', edges, trianglePaths: paths.join('') };
  }

  return null;
}
