// Associative 3D-to-2D Sketch Projection & Intersection Resolver (#1195).
//
// Re-projects persistent `SketchProjectedRef` bindings from live upstream B-Rep bodies onto the
// active sketch plane during parametric evaluation, degrading gracefully with clear diagnostics
// when an upstream body or topological entity is missing or suppressed.

import { evaluateCadPart, type Brep, type CadPartFeature, type CadPartSnapshot } from '@barocss/cad';
import { featureId } from '../doc/ids';
import {
  dimNumber,
  type BodyRef,
  type Dim,
  type DocPlane,
  type LoopSegment,
  type SketchNode,
  type SketchProjectedRef,
  type StudioDoc,
} from '../doc/types';
import { evaluateConstructionPlaneNode } from './constructionPlanes';
import { faceBoundary } from './faceBoundary';
import { bodyMesh, type DisplayEdge, type DisplayFace, type DisplayMesh } from './mesh';
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from './vec3';

export interface AssociativeProjectionStatus {
  readonly refId: string;
  readonly entityName: string;
  readonly entityKind: 'edge' | 'face';
  readonly mode: 'project' | 'intersect';
  readonly sourceBody: BodyRef;
  readonly status: 'resolved' | 'broken';
  readonly reason?: string;
}

export interface ResolveAssociativeSketchProjectionsResult {
  readonly sketch: SketchNode;
  readonly statuses: readonly AssociativeProjectionStatus[];
  readonly resolvedCount: number;
  readonly brokenCount: number;
}

interface PlaneBasis {
  readonly origin: Vec3;
  readonly n: Vec3;
  readonly x: Vec3;
  readonly y: Vec3;
}

type ProjectedGeometry2D =
  | { readonly kind: 'circle'; readonly center: [number, number]; readonly radius: number }
  | { readonly kind: 'segment'; readonly a: [number, number]; readonly b: [number, number] }
  | { readonly kind: 'loop'; readonly points: [number, number][] }
  | { readonly kind: 'error'; readonly reason: string };

const DEFAULT_XY_PLANE: DocPlane = {
  origin: [0, 0, 0],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
};

const EPS = 1e-6;
const PLANE_EPS = 1e-4;
const CLEAN_ZERO = 1e-12;

function cleanNum(v: number): number {
  return Math.abs(v) < CLEAN_ZERO ? 0 : v;
}

function isFiniteVec3(v: readonly number[] | undefined): v is Vec3 {
  return Array.isArray(v) && v.length === 3
    && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

function buildPlaneBasis(plane: DocPlane): PlaneBasis | null {
  if (!isFiniteVec3(plane.origin) || !isFiniteVec3(plane.normal) || !isFiniteVec3(plane.xAxis)) {
    return null;
  }
  if (!(len(plane.normal) > 1e-12)) return null;
  const n = unit(plane.normal);
  const projX = sub(plane.xAxis, scale(n, dot(plane.xAxis, n)));
  let x: Vec3;
  if (len(projX) > 1e-9) {
    x = unit(projX);
  } else {
    const seed: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    x = unit(cross(seed, n));
  }
  const y = unit(cross(n, x));
  if (!isFiniteVec3(n) || !isFiniteVec3(x) || !isFiniteVec3(y)) return null;
  return { origin: plane.origin, n, x, y };
}

function projectPoint(basis: PlaneBasis, p: Vec3): [number, number] {
  const d = sub(p, basis.origin);
  return [cleanNum(dot(d, basis.x)), cleanNum(dot(d, basis.y))];
}

function sideSuffix(side: BodyRef['side']): string {
  if (side === 'negative') return '/0';
  if (side === 'positive') return '/1';
  if (side.startsWith('part')) return `/${side.slice(4)}`;
  return '';
}

function deduplicate2D(pts: readonly [number, number][], closed: boolean, tol = EPS): [number, number][] {
  const out: [number, number][] = [];
  for (const p of pts) {
    if (out.length > 0) {
      const prev = out[out.length - 1];
      if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) <= tol) continue;
    }
    out.push([cleanNum(p[0]), cleanNum(p[1])]);
  }
  if (closed && out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= tol) {
      out.pop();
    }
  }
  return out;
}

function signedArea2D(pts: readonly [number, number][]): number {
  if (pts.length < 3) return 0;
  let acc = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    acc += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * acc;
}

function extremalSegment2D(pts: readonly [number, number][]): [[number, number], [number, number]] | null {
  if (pts.length < 2) return null;
  let bestA = pts[0];
  let bestB = pts[1];
  let bestD2 = -1;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const dx = pts[j][0] - pts[i][0];
      const dy = pts[j][1] - pts[i][1];
      const d2 = dx * dx + dy * dy;
      if (d2 > bestD2) {
        bestD2 = d2;
        bestA = pts[i];
        bestB = pts[j];
      }
    }
  }
  if (bestD2 <= EPS * EPS) return null;
  return [[cleanNum(bestA[0]), cleanNum(bestA[1])], [cleanNum(bestB[0]), cleanNum(bestB[1])]];
}

function findEdgeByName(mesh: DisplayMesh, entityName: string): DisplayEdge | undefined {
  const exact = mesh.edges.find(e => e.names.includes(entityName));
  if (exact) return exact;
  if (entityName.includes('|')) {
    const parts = entityName.split('|');
    if (parts.length === 2) {
      const reversed = `${parts[1]}|${parts[0]}`;
      return mesh.edges.find(e => e.names.includes(reversed));
    }
  }
  return undefined;
}

function findFaceByName(mesh: DisplayMesh, entityName: string): DisplayFace | undefined {
  return mesh.faces.find(f => f.name === entityName || f.nativePlaneName === entityName);
}

function projectEdgeToPlane(
  edge: DisplayEdge,
  mode: 'project' | 'intersect',
  basis: PlaneBasis,
  entityName: string,
): ProjectedGeometry2D {
  if (edge.nativeCircle) {
    const { centre, normal, radius } = edge.nativeCircle;
    if (radius > EPS && Math.abs(dot(unit(normal), basis.n)) >= 1 - PLANE_EPS) {
      if (mode === 'intersect' && Math.abs(dot(sub(centre, basis.origin), basis.n)) > PLANE_EPS) {
        return { kind: 'error', reason: `Circular edge "${entityName}" does not intersect the sketch plane.` };
      }
      return {
        kind: 'circle',
        center: projectPoint(basis, centre),
        radius: cleanNum(radius),
      };
    }
  }

  if (mode === 'project') {
    const a = projectPoint(basis, edge.a);
    const b = projectPoint(basis, edge.b);
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= EPS) {
      return { kind: 'error', reason: `Edge "${entityName}" projects to a degenerate point on the sketch plane.` };
    }
    return { kind: 'segment', a, b };
  }

  // mode === 'intersect' for straight edge
  const da = dot(sub(edge.a, basis.origin), basis.n);
  const db = dot(sub(edge.b, basis.origin), basis.n);
  if (Math.abs(da) <= PLANE_EPS && Math.abs(db) <= PLANE_EPS) {
    const a = projectPoint(basis, edge.a);
    const b = projectPoint(basis, edge.b);
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= EPS) {
      return { kind: 'error', reason: `Edge "${entityName}" is degenerate on the sketch plane.` };
    }
    return { kind: 'segment', a, b };
  }
  if ((da > PLANE_EPS && db > PLANE_EPS) || (da < -PLANE_EPS && db < -PLANE_EPS)) {
    return { kind: 'error', reason: `Edge "${entityName}" does not intersect the sketch plane.` };
  }
  return { kind: 'error', reason: `Edge "${entityName}" intersects the sketch plane at a single point.` };
}

function intersectLoopWithPlane(loops3d: readonly (readonly Vec3[])[], basis: PlaneBasis): [number, number][] {
  const hits: [number, number][] = [];
  const pushUnique = (pt: [number, number]) => {
    for (const h of hits) {
      if (Math.hypot(h[0] - pt[0], h[1] - pt[1]) <= 1e-4) return;
    }
    hits.push(pt);
  };

  for (const loop of loops3d) {
    const m = loop.length;
    for (let i = 0; i < m; i++) {
      const p0 = loop[i];
      const p1 = loop[(i + 1) % m];
      const d0 = dot(sub(p0, basis.origin), basis.n);
      const d1 = dot(sub(p1, basis.origin), basis.n);
      if (Math.abs(d0) <= PLANE_EPS) {
        pushUnique(projectPoint(basis, p0));
      }
      if (Math.abs(d1) <= PLANE_EPS) {
        pushUnique(projectPoint(basis, p1));
      }
      if ((d0 > PLANE_EPS && d1 < -PLANE_EPS) || (d0 < -PLANE_EPS && d1 > PLANE_EPS)) {
        const t = d0 / (d0 - d1);
        const crossPt = add(p0, scale(sub(p1, p0), t));
        pushUnique(projectPoint(basis, crossPt));
      }
    }
  }
  return hits;
}

function projectFaceToPlane(
  mesh: DisplayMesh,
  face: DisplayFace,
  mode: 'project' | 'intersect',
  basis: PlaneBasis,
  entityName: string,
): ProjectedGeometry2D {
  if (face.exact?.kind === 'cylinder') {
    const { c, a, r } = face.exact;
    if (r > EPS && Math.abs(dot(unit(a), basis.n)) >= 1 - PLANE_EPS) {
      return {
        kind: 'circle',
        center: projectPoint(basis, c),
        radius: cleanNum(r),
      };
    }
  }

  const loops3d = faceBoundary(mesh, face.index);
  if (loops3d.length === 0) {
    return { kind: 'error', reason: `Face "${entityName}" has no extractable boundary loop.` };
  }

  if (mode === 'intersect') {
    const isCoplanar =
      face.kind === 'plane'
      && Math.abs(dot(unit(face.normal), basis.n)) >= 1 - PLANE_EPS
      && Math.abs(dot(sub(face.centroid, basis.origin), basis.n)) <= PLANE_EPS;
    if (!isCoplanar) {
      const hits = intersectLoopWithPlane(loops3d, basis);
      const seg = extremalSegment2D(hits);
      if (!seg) {
        return { kind: 'error', reason: `Face "${entityName}" does not intersect the sketch plane.` };
      }
      return { kind: 'segment', a: seg[0], b: seg[1] };
    }
  }

  let bestLoop: [number, number][] | null = null;
  let bestArea = 0;
  for (const loop3d of loops3d) {
    const projected = deduplicate2D(loop3d.map(p => projectPoint(basis, p)), true, EPS);
    if (projected.length < 3) continue;
    const area = Math.abs(signedArea2D(projected));
    if (area > bestArea) {
      bestArea = area;
      bestLoop = projected;
    }
  }

  if (bestLoop && bestArea > 1e-8) {
    return { kind: 'loop', points: bestLoop };
  }

  // Edge-on face: project to extremal 2D segment
  const flatPts = loops3d[0].map(p => projectPoint(basis, p));
  const seg = extremalSegment2D(flatPts);
  if (seg) {
    return { kind: 'segment', a: seg[0], b: seg[1] };
  }

  return { kind: 'error', reason: `Face "${entityName}" projects to degenerate geometry on the sketch plane.` };
}

function cloneLoopSegments(segs: readonly LoopSegment[]): LoopSegment[] {
  return segs.map(seg => {
    if (seg.kind === 'line') return { kind: 'line', start: [seg.start[0], seg.start[1]] };
    if (seg.kind === 'arc') {
      return {
        kind: 'arc',
        start: [seg.start[0], seg.start[1]],
        center: [seg.center[0], seg.center[1]],
        direction: seg.direction,
      };
    }
    return {
      ...seg,
      start: [seg.start[0], seg.start[1]],
      controlPoints: seg.controlPoints.map(cp => [cp[0], cp[1]] as [Dim, Dim]),
      knots: [...seg.knots],
      ...(seg.weights ? { weights: [...seg.weights] } : {}),
    };
  });
}

function cloneSketchNode(node: SketchNode): SketchNode {
  const base = { ...node } as Record<string, unknown>;
  if (node.regions) base.regions = node.regions.map(cloneLoopSegments);
  if (node.holes) base.holes = node.holes.map(cloneLoopSegments);
  if (node.profile === 'rectangle') {
    base.min = [node.min[0], node.min[1]];
    base.max = [node.max[0], node.max[1]];
  } else if (node.profile === 'circle') {
    base.center = [node.center[0], node.center[1]];
  } else if (node.profile === 'polygon') {
    base.points = node.points.map(p => [p[0], p[1]]);
  } else if (node.profile === 'loop') {
    base.segments = cloneLoopSegments(node.segments);
    if (node.end) base.end = [node.end[0], node.end[1]];
  }
  return base as unknown as SketchNode;
}

function resolveDimPair(pair: readonly [Dim, Dim], params: Readonly<Record<string, number>>): [number, number] | null {
  try {
    const x = dimNumber(pair[0], params);
    const y = dimNumber(pair[1], params);
    if (Number.isFinite(x) && Number.isFinite(y)) return [x, y];
  } catch {
    // fallback below
  }
  return null;
}

function orientSegmentPair(
  a: [number, number],
  b: [number, number],
  oldStart: [number, number] | null,
  oldEnd: [number, number] | null,
): readonly [[number, number], [number, number]] {
  if (!oldStart || !oldEnd) return [a, b];
  const direct = Math.hypot(oldStart[0] - a[0], oldStart[1] - a[1]) + Math.hypot(oldEnd[0] - b[0], oldEnd[1] - b[1]);
  const flipped = Math.hypot(oldStart[0] - b[0], oldStart[1] - b[1]) + Math.hypot(oldEnd[0] - a[0], oldEnd[1] - a[1]);
  return flipped + 1e-9 < direct ? [b, a] : [a, b];
}

function circleLoopSegments(center: [number, number], radius: number): LoopSegment[] {
  const [cx, cy] = center;
  return [
    { kind: 'arc', start: [cleanNum(cx + radius), cleanNum(cy)], center: [cx, cy], direction: 'ccw' },
    { kind: 'arc', start: [cleanNum(cx - radius), cleanNum(cy)], center: [cx, cy], direction: 'ccw' },
  ];
}

/**
 * Re-applies exact analytic tangent circular corner fillets from `existing` onto an updated
 * `N`-vertex projected polygon `basePts`, preserving both the user's corner radii and the
 * exact 1:1 segment/sideTags ordering when the upstream projected face resizes (#5325).
 */
function reapplyCornerFilletsToLoop(
  existing: readonly LoopSegment[],
  basePts: readonly [number, number][],
  params: Readonly<Record<string, number>>,
): LoopSegment[] | null {
  const n = basePts.length;
  if (n < 3 || existing.length <= n) return null;
  const m = existing.length;
  const starts: [number, number][] = [];
  const lineIndices: number[] = [];
  let arcCount = 0;
  for (let i = 0; i < m; i++) {
    const seg = existing[i];
    const pt = resolveDimPair(seg.start, params);
    if (!pt) return null;
    starts.push(pt);
    if (seg.kind === 'line') {
      lineIndices.push(i);
    } else if (seg.kind === 'arc') {
      arcCount++;
      if (existing[(i + 1) % m].kind === 'arc') return null;
    } else {
      return null;
    }
  }
  if (arcCount === 0 || lineIndices.length !== n) return null;

  const lineDirs: [number, number][] = [];
  const cornerRadii = new Array<number>(n).fill(0);
  for (let j = 0; j < n; j++) {
    const li = lineIndices[j];
    const nextIdx = (li + 1) % m;
    const dx = starts[nextIdx][0] - starts[li][0];
    const dy = starts[nextIdx][1] - starts[li][1];
    const len = Math.hypot(dx, dy);
    if (!(len > EPS)) return null;
    lineDirs.push([dx / len, dy / len]);
    const nextSeg = existing[nextIdx];
    if (nextSeg.kind === 'arc') {
      const center = resolveDimPair(nextSeg.center, params);
      if (!center) return null;
      const r = Math.hypot(starts[nextIdx][0] - center[0], starts[nextIdx][1] - center[1]);
      if (!(r > EPS)) return null;
      cornerRadii[(j + 1) % n] = r;
    }
  }

  const existArea = signedArea2D(starts);
  const baseArea = signedArea2D(basePts);
  const oriented: [number, number][] = (existArea * baseArea < 0 ? [...basePts].reverse() : [...basePts])
    .map(p => [p[0], p[1]]);

  let bestShift = 0;
  let bestScore = -Infinity;
  for (let shift = 0; shift < n; shift++) {
    let score = 0;
    for (let j = 0; j < n; j++) {
      const a = oriented[(j + shift) % n];
      const b = oriented[(j + shift + 1) % n];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      if (!(len > EPS)) return null;
      score += (dx / len) * lineDirs[j][0] + (dy / len) * lineDirs[j][1];
    }
    if (score > bestScore) {
      bestScore = score;
      bestShift = shift;
    }
  }

  const aligned: [number, number][] = Array.from({ length: n }, (_, j) => oriented[(j + bestShift) % n]);
  const setbacks = new Array<number>(n).fill(0);
  const t1s: ([number, number] | null)[] = new Array(n).fill(null);
  const t2s: ([number, number] | null)[] = new Array(n).fill(null);
  const centers: ([number, number] | null)[] = new Array(n).fill(null);
  const dirs: ('ccw' | 'cw' | null)[] = new Array(n).fill(null);

  for (let c = 0; c < n; c++) {
    const r = cornerRadii[c];
    if (!(r > 0)) continue;
    const prev = aligned[(c - 1 + n) % n];
    const curr = aligned[c];
    const next = aligned[(c + 1) % n];
    const dInX = prev[0] - curr[0], dInY = prev[1] - curr[1];
    const dOutX = next[0] - curr[0], dOutY = next[1] - curr[1];
    const lIn = Math.hypot(dInX, dInY), lOut = Math.hypot(dOutX, dOutY);
    if (!(lIn > EPS && lOut > EPS)) return null;
    const uInX = dInX / lIn, uInY = dInY / lIn;
    const uOutX = dOutX / lOut, uOutY = dOutY / lOut;
    const cosTheta = Math.max(-1, Math.min(1, uInX * uOutX + uInY * uOutY));
    const theta = Math.acos(cosTheta);
    if (!(theta > 1e-3 && Math.PI - theta > 1e-3)) return null;
    const half = theta / 2;
    const t = r / Math.tan(half);
    const bisX = uInX + uOutX, bisY = uInY + uOutY;
    const bisLen = Math.hypot(bisX, bisY);
    if (!(bisLen > EPS)) return null;
    const centerDist = r / Math.sin(half);
    const cx = curr[0] + (bisX / bisLen) * centerDist;
    const cy = curr[1] + (bisY / bisLen) * centerDist;
    const t1: [number, number] = [curr[0] + uInX * t, curr[1] + uInY * t];
    const t2: [number, number] = [curr[0] + uOutX * t, curr[1] + uOutY * t];
    const cross = (t1[0] - cx) * (t2[1] - cy) - (t1[1] - cy) * (t2[0] - cx);
    setbacks[c] = t;
    t1s[c] = t1;
    t2s[c] = t2;
    centers[c] = [cx, cy];
    dirs[c] = cross >= 0 ? 'ccw' : 'cw';
  }

  for (let j = 0; j < n; j++) {
    const a = aligned[j];
    const b = aligned[(j + 1) % n];
    const edgeLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!(setbacks[j] + setbacks[(j + 1) % n] < edgeLen - 1e-6)) return null;
  }

  const rebuilt: LoopSegment[] = [];
  for (let j = 0; j < n; j++) {
    const ls = t2s[j] ?? aligned[j];
    rebuilt.push({ kind: 'line', start: [cleanNum(ls[0]), cleanNum(ls[1])] });
    const c = (j + 1) % n;
    if (cornerRadii[c] > 0) {
      const t1 = t1s[c]!;
      const ctr = centers[c]!;
      rebuilt.push({
        kind: 'arc',
        start: [cleanNum(t1[0]), cleanNum(t1[1])],
        center: [cleanNum(ctr[0]), cleanNum(ctr[1])],
        direction: dirs[c]!,
      });
    }
  }

  if (existing[0].kind === 'arc') {
    rebuilt.unshift(rebuilt.pop()!);
  }
  return rebuilt.length === m ? rebuilt : null;
}

/**
 * Ensures `sketch.sideTags` matches the updated loop segment count so topology-changing
 * upstream projections or post-projection fillets never trip `sideTags.* must give N tags` (#5325).
 */
function reconcileSideTagsForLoop(
  sketch: SketchNode,
  loop: 'outer' | 'region' | 'hole',
  nextCount: number,
  loopIndex = 0,
): void {
  const tags = sketch.sideTags;
  if (!tags) return;
  const current = loop === 'outer'
    ? tags.outer
    : loop === 'region'
      ? tags.regions?.[loopIndex]
      : tags.holes?.[loopIndex];
  if (!current || current.length === nextCount) return;

  const used = new Set<string>();
  const addTags = (arr: readonly string[] | undefined) => {
    if (!arr) return;
    for (const t of arr) used.add(t);
  };
  if (loop !== 'outer') addTags(tags.outer);
  tags.regions?.forEach((arr, idx) => { if (!(loop === 'region' && idx === loopIndex)) addTags(arr); });
  tags.holes?.forEach((arr, idx) => { if (!(loop === 'hole' && idx === loopIndex)) addTags(arr); });

  const next: string[] = [];
  for (let i = 0; i < Math.min(current.length, nextCount); i++) {
    next.push(current[i]);
    used.add(current[i]);
  }
  let seq = 1;
  while (next.length < nextCount) {
    let cand = `e${seq++}`;
    while (used.has(cand)) cand = `e${seq++}`;
    used.add(cand);
    next.push(cand);
  }

  if (loop === 'outer') {
    tags.outer = next;
  } else if (loop === 'region' && tags.regions) {
    tags.regions[loopIndex] = next;
  } else if (loop === 'hole' && tags.holes) {
    tags.holes[loopIndex] = next;
  }
}

function boundsOfPoints2D(pts: readonly [number, number][]): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  if (!(maxX > minX + EPS && maxY > minY + EPS)) return null;
  return { minX: cleanNum(minX), minY: cleanNum(minY), maxX: cleanNum(maxX), maxY: cleanNum(maxY) };
}

function isAxisAlignedRectLoop(pts: readonly [number, number][], b: { minX: number; minY: number; maxX: number; maxY: number }): boolean {
  if (pts.length !== 4) return false;
  for (const [x, y] of pts) {
    const onX = Math.abs(x - b.minX) <= PLANE_EPS || Math.abs(x - b.maxX) <= PLANE_EPS;
    const onY = Math.abs(y - b.minY) <= PLANE_EPS || Math.abs(y - b.maxY) <= PLANE_EPS;
    if (!onX || !onY) return false;
  }
  return true;
}

function clearStaleOuterOutline(sketch: SketchNode): void {
  if (sketch.outline !== undefined) delete sketch.outline;
  if (sketch.profile === 'loop' && sketch.slot !== undefined) delete sketch.slot;
}

function applyProjectedGeometry(
  sketch: SketchNode,
  ref: SketchProjectedRef,
  geom: Exclude<ProjectedGeometry2D, { kind: 'error' }>,
  params: Readonly<Record<string, number>>,
): string | null {
  const { target } = ref;

  if (target.kind === 'circle') {
    if (geom.kind !== 'circle') {
      return `Target "circle" requires circular projected geometry (got "${geom.kind}").`;
    }
    if (!Number.isFinite(geom.center[0]) || !Number.isFinite(geom.center[1]) || !Number.isFinite(geom.radius) || !(geom.radius > EPS)) {
      return 'Projected circle has non-finite or degenerate geometry.';
    }
    if (sketch.profile === 'circle') {
      sketch.center = [geom.center[0], geom.center[1]];
      sketch.radius = geom.radius;
      return null;
    }
    if (sketch.profile === 'loop' && sketch.segments.length === 2 && sketch.segments.every(s => s.kind === 'arc')) {
      sketch.segments = circleLoopSegments(geom.center, geom.radius);
      clearStaleOuterOutline(sketch);
      return null;
    }
    return `Sketch profile "${sketch.profile}" does not support target kind "circle".`;
  }

  if (target.kind === 'rectangle') {
    if (geom.kind === 'loop') {
      const b = boundsOfPoints2D(geom.points);
      if (!b) return 'Projected loop has degenerate bounding box for rectangle target.';
      const rectPts: [number, number][] = geom.points.length === 4
        ? geom.points.map(p => [p[0], p[1]])
        : [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]];
      if (sketch.profile === 'rectangle') {
        sketch.min = [b.minX, b.minY];
        sketch.max = [b.maxX, b.maxY];
        reconcileSideTagsForLoop(sketch, 'outer', 4);
        return null;
      }
      if (sketch.profile === 'polygon') {
        sketch.points = rectPts;
        clearStaleOuterOutline(sketch);
        reconcileSideTagsForLoop(sketch, 'outer', rectPts.length);
        return null;
      }
      if (sketch.profile === 'loop') {
        const filleted = reapplyCornerFilletsToLoop(sketch.segments, rectPts, params);
        const finalSegs: LoopSegment[] = filleted ?? rectPts.map(p => ({ kind: 'line' as const, start: [p[0], p[1]] as [number, number] }));
        sketch.segments = finalSegs;
        clearStaleOuterOutline(sketch);
        reconcileSideTagsForLoop(sketch, 'outer', finalSegs.length);
        return null;
      }
      return `Sketch profile "${sketch.profile}" does not support target kind "rectangle".`;
    }
    if (geom.kind === 'circle') {
      if (sketch.profile !== 'rectangle') {
        return `Sketch profile "${sketch.profile}" does not support target kind "rectangle".`;
      }
      const [cx, cy] = geom.center;
      const r = geom.radius;
      if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r) || !(r > EPS)) {
        return 'Projected circle has non-finite or degenerate geometry.';
      }
      sketch.min = [cleanNum(cx - r), cleanNum(cy - r)];
      sketch.max = [cleanNum(cx + r), cleanNum(cy + r)];
      return null;
    }
    return `Target "rectangle" requires loop or circle projected geometry (got "${geom.kind}").`;
  }

  if (target.kind === 'loop') {
    const nextSegs: LoopSegment[] | null =
      geom.kind === 'circle'
        ? circleLoopSegments(geom.center, geom.radius)
        : geom.kind === 'loop'
          ? geom.points.map(p => ({ kind: 'line' as const, start: [p[0], p[1]] as [number, number] }))
          : null;
    if (!nextSegs) {
      return `Target "loop" requires loop or circle projected geometry (got "${geom.kind}").`;
    }

    if (target.loop === 'outer') {
      if (sketch.profile === 'polygon') {
        if (geom.kind !== 'loop') {
          return `Polygon outer loop target requires loop projected geometry (got "${geom.kind}").`;
        }
        sketch.points = geom.points.map(p => [p[0], p[1]]);
        clearStaleOuterOutline(sketch);
        reconcileSideTagsForLoop(sketch, 'outer', sketch.points.length);
        return null;
      }
      if (sketch.profile === 'rectangle') {
        if (geom.kind !== 'loop') {
          return `Rectangle outer loop target requires loop projected geometry (got "${geom.kind}").`;
        }
        const b = boundsOfPoints2D(geom.points);
        if (!b) return 'Projected loop has degenerate bounding box for rectangle outer loop.';
        if (isAxisAlignedRectLoop(geom.points, b)) {
          sketch.min = [b.minX, b.minY];
          sketch.max = [b.maxX, b.maxY];
          reconcileSideTagsForLoop(sketch, 'outer', 4);
          return null;
        }
        const rec = sketch as unknown as Record<string, unknown>;
        delete rec.min;
        delete rec.max;
        delete rec.outline;
        rec.profile = 'loop';
        rec.segments = nextSegs;
        reconcileSideTagsForLoop(sketch, 'outer', nextSegs.length);
        return null;
      }
      if (sketch.profile === 'loop') {
        const preserved = geom.kind === 'loop' ? reapplyCornerFilletsToLoop(sketch.segments, geom.points, params) : null;
        const finalSegs = preserved ?? nextSegs;
        sketch.segments = finalSegs;
        clearStaleOuterOutline(sketch);
        reconcileSideTagsForLoop(sketch, 'outer', finalSegs.length);
        return null;
      }
      return `Sketch profile "${sketch.profile}" does not support outer target kind "loop".`;
    }

    const loopIndex = target.loopIndex ?? 0;
    if (target.loop === 'region') {
      if (!sketch.regions || loopIndex < 0 || loopIndex >= sketch.regions.length) {
        return `Target region loop index ${loopIndex} is out of bounds.`;
      }
      const preserved = geom.kind === 'loop' ? reapplyCornerFilletsToLoop(sketch.regions[loopIndex], geom.points, params) : null;
      const finalSegs = preserved ?? nextSegs;
      sketch.regions[loopIndex] = finalSegs;
      if (sketch.regionLengths !== undefined) delete sketch.regionLengths;
      reconcileSideTagsForLoop(sketch, 'region', finalSegs.length, loopIndex);
      return null;
    }
    if (target.loop === 'hole') {
      if (!sketch.holes || loopIndex < 0 || loopIndex >= sketch.holes.length) {
        return `Target hole loop index ${loopIndex} is out of bounds.`;
      }
      const preserved = geom.kind === 'loop' ? reapplyCornerFilletsToLoop(sketch.holes[loopIndex], geom.points, params) : null;
      const finalSegs = preserved ?? nextSegs;
      sketch.holes[loopIndex] = finalSegs;
      if (sketch.holeOutlines !== undefined) delete sketch.holeOutlines;
      reconcileSideTagsForLoop(sketch, 'hole', finalSegs.length, loopIndex);
      return null;
    }
    return `Unsupported target loop "${String(target.loop)}".`;
  }

  // target.kind === 'segment'
  if (sketch.profile === 'polygon' && (target.loop === 'outer' || target.loop === 'open')) {
    if (geom.kind !== 'segment') {
      return `Polygon segment target requires segment projected geometry (got "${geom.kind}").`;
    }
    const segIdx = target.segmentIndex;
    const isClosed = target.loop !== 'open' && sketch.closed !== false;
    const maxIdx = isClosed ? sketch.points.length : sketch.points.length - 1;
    if (segIdx < 0 || segIdx >= maxIdx) {
      return `Target segment index ${segIdx} is out of bounds for polygon.`;
    }
    const nextIdx = isClosed ? (segIdx + 1) % sketch.points.length : segIdx + 1;
    const oldStart = resolveDimPair(sketch.points[segIdx], params);
    const oldEnd = resolveDimPair(sketch.points[nextIdx], params);
    const [p0, p1] = orientSegmentPair(geom.a, geom.b, oldStart, oldEnd);
    sketch.points[segIdx] = p0;
    sketch.points[nextIdx] = p1;
    clearStaleOuterOutline(sketch);
    return null;
  }

  let segs: LoopSegment[] | undefined;
  const isOpen = target.loop === 'open' || (target.loop === 'outer' && sketch.profile === 'loop' && sketch.closed === false);
  if (target.loop === 'outer' || target.loop === 'open') {
    if (sketch.profile !== 'loop') {
      return `Sketch profile "${sketch.profile}" does not support target kind "segment".`;
    }
    segs = sketch.segments;
  } else if (target.loop === 'region') {
    segs = sketch.regions?.[target.loopIndex ?? 0];
  } else if (target.loop === 'hole') {
    segs = sketch.holes?.[target.loopIndex ?? 0];
  }
  if (!segs || target.segmentIndex < 0 || target.segmentIndex >= segs.length) {
    return `Target segment index ${target.segmentIndex} on "${target.loop}" is out of bounds.`;
  }

  const segIdx = target.segmentIndex;
  const seg = segs[segIdx];

  if (geom.kind === 'segment') {
    const oldStart = resolveDimPair(seg.start, params);
    let oldEnd: [number, number] | null = null;
    if (isOpen) {
      if (segIdx + 1 < segs.length) {
        oldEnd = resolveDimPair(segs[segIdx + 1].start, params);
      } else if (sketch.profile === 'loop' && sketch.end) {
        oldEnd = resolveDimPair(sketch.end, params);
      }
    } else {
      oldEnd = resolveDimPair(segs[(segIdx + 1) % segs.length].start, params);
    }

    const [p0, p1] = orientSegmentPair(geom.a, geom.b, oldStart, oldEnd);
    segs[segIdx] = { kind: 'line', start: p0 };
    if (isOpen) {
      if (segIdx + 1 < segs.length) {
        segs[segIdx + 1] = { ...segs[segIdx + 1], start: p1 };
      } else if (sketch.profile === 'loop') {
        sketch.end = p1;
      }
    } else {
      const nextIdx = (segIdx + 1) % segs.length;
      segs[nextIdx] = { ...segs[nextIdx], start: p1 };
    }
    if (target.loop === 'outer' || target.loop === 'open') clearStaleOuterOutline(sketch);
    else if (target.loop === 'region' && sketch.regionLengths !== undefined) delete sketch.regionLengths;
    else if (target.loop === 'hole' && sketch.holeOutlines !== undefined) delete sketch.holeOutlines;
    return null;
  }

  if (geom.kind === 'circle' && seg.kind === 'arc') {
    const [cx, cy] = geom.center;
    const r = geom.radius;
    const oldStart = resolveDimPair(seg.start, params);
    const nextIdx = isOpen ? segIdx + 1 : (segIdx + 1) % segs.length;
    const oldEnd = isOpen && nextIdx >= segs.length
      ? (sketch.profile === 'loop' && sketch.end ? resolveDimPair(sketch.end, params) : null)
      : resolveDimPair(segs[nextIdx].start, params);
    const projectToCircle = (pt: [number, number] | null, fallbackAngle: number): [number, number] => {
      if (pt) {
        const dx = pt[0] - cx;
        const dy = pt[1] - cy;
        const d = Math.hypot(dx, dy);
        if (d > EPS) return [cleanNum(cx + (dx / d) * r), cleanNum(cy + (dy / d) * r)];
      }
      return [cleanNum(cx + Math.cos(fallbackAngle) * r), cleanNum(cy + Math.sin(fallbackAngle) * r)];
    };
    const nextStart = projectToCircle(oldStart, 0);
    const nextEnd = projectToCircle(oldEnd, Math.PI);
    segs[segIdx] = { kind: 'arc', start: nextStart, center: [cx, cy], direction: seg.direction };
    if (isOpen) {
      if (nextIdx < segs.length) segs[nextIdx] = { ...segs[nextIdx], start: nextEnd };
      else if (sketch.profile === 'loop') sketch.end = nextEnd;
    } else {
      segs[nextIdx] = { ...segs[nextIdx], start: nextEnd };
    }
    if (target.loop === 'outer' || target.loop === 'open') clearStaleOuterOutline(sketch);
    else if (target.loop === 'region' && sketch.regionLengths !== undefined) delete sketch.regionLengths;
    else if (target.loop === 'hole' && sketch.holeOutlines !== undefined) delete sketch.holeOutlines;
    return null;
  }

  return `Target "segment" cannot apply projected geometry of kind "${geom.kind}".`;
}

/**
 * Pure associative projection resolver invoked during `buildPartDocument` / `evaluateDoc`
 * before lowering a `SketchNode` that carries `projectedRefs`.
 *
 * Missing or suppressed upstream bodies/entities NEVER throw: static fallback 2D coordinates are
 * preserved and a `'broken'` diagnostic entry is emitted in `statuses`.
 */
export function resolveAssociativeSketchProjections(
  doc: StudioDoc,
  sketchIndex: number,
  node: SketchNode,
  prefixFeatures: readonly CadPartFeature[],
  prefixEnds: ReadonlyMap<number, number>,
  gone: ReadonlySet<number>,
  params: Readonly<Record<string, number>> = doc.parameters ?? {},
): ResolveAssociativeSketchProjectionsResult {
  const refs = node.projectedRefs;
  if (!refs?.length) {
    return { sketch: node, statuses: [], resolvedCount: 0, brokenCount: 0 };
  }

  const working = cloneSketchNode(node);
  const statuses: AssociativeProjectionStatus[] = [];
  let resolvedCount = 0;
  let brokenCount = 0;

  let fullSnapshot: CadPartSnapshot | null | undefined;
  const perNodeSnapshots = new Map<number, CadPartSnapshot | null>();
  const meshCache = new Map<string, DisplayMesh | null>();

  const evalPrefix = (featuresSlice: readonly CadPartFeature[]): CadPartSnapshot | null => {
    try {
      return evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: params,
        features: [...featuresSlice],
      });
    } catch {
      return null;
    }
  };

  const getFullSnapshot = (): CadPartSnapshot | null => {
    if (fullSnapshot === undefined) {
      fullSnapshot = evalPrefix(prefixFeatures);
    }
    return fullSnapshot;
  };

  // Resolve sketch plane (inline `node.plane`, live `node.planeRef`, or default XY)
  let sketchPlane: DocPlane = node.plane ?? DEFAULT_XY_PLANE;
  if (!node.plane && node.planeRef !== undefined && !gone.has(node.planeRef)) {
    try {
      const snap = getFullSnapshot();
      const brepsById = new Map<string, Brep>((snap?.outputs ?? []).map(o => [o.id, o.brep]));
      const planePrefixEnd = prefixEnds.get(node.planeRef) ?? prefixFeatures.length;
      sketchPlane = evaluateConstructionPlaneNode(
        doc,
        node.planeRef,
        prefixFeatures.slice(0, planePrefixEnd),
        brepsById,
      ).plane;
    } catch {
      // Keep default XY fallback if construction plane failed
    }
  }
  const basis = buildPlaneBasis(sketchPlane);
  if (!basis) {
    const brokenStatuses: AssociativeProjectionStatus[] = refs.map(ref => ({
      refId: ref.id,
      entityName: ref.entityName,
      entityKind: ref.entityKind,
      mode: ref.mode,
      sourceBody: ref.sourceBody,
      status: 'broken',
      reason: 'Sketch plane has non-finite or degenerate frame.',
    }));
    return {
      sketch: working,
      statuses: brokenStatuses,
      resolvedCount: 0,
      brokenCount: brokenStatuses.length,
    };
  }

  const getBodyMesh = (sourceBody: BodyRef): { mesh: DisplayMesh } | { reason: string } => {
    const idx = sourceBody.node;
    if (!Number.isInteger(idx) || idx < 0 || idx >= sketchIndex) {
      return { reason: `Source body node index ${idx} is out of range for sketch ${sketchIndex}.` };
    }
    const sourceNode = doc.nodes[idx];
    if (!sourceNode || sourceNode.suppressed || gone.has(idx)) {
      const fid = sourceNode ? featureId(doc.nodes, idx) : `#${idx}`;
      return { reason: `Source body "${fid}" is missing or suppressed.` };
    }
    const cacheKey = `${idx}:${sourceBody.side}`;
    if (meshCache.has(cacheKey)) {
      const cached = meshCache.get(cacheKey);
      return cached ? { mesh: cached } : { reason: `Source body "${featureId(doc.nodes, idx)}" has no live solid output.` };
    }

    const fid = featureId(doc.nodes, idx);
    const suffix = sideSuffix(sourceBody.side);
    const wantedId = `${fid}${suffix}`;

    const findOutput = (snap: CadPartSnapshot | null) =>
      snap?.outputs.find(o => o.id === wantedId)
      ?? (!suffix ? snap?.outputs.find(o => o.id === fid) : undefined);

    let out = findOutput(getFullSnapshot());
    if (!out) {
      const end = prefixEnds.get(idx + 1);
      if (end !== undefined) {
        let nodeSnap = perNodeSnapshots.get(idx);
        if (nodeSnap === undefined) {
          nodeSnap = evalPrefix(prefixFeatures.slice(0, end));
          perNodeSnapshots.set(idx, nodeSnap);
        }
        out = findOutput(nodeSnap);
      }
    }

    if (!out || !out.brep?.bodies?.length) {
      meshCache.set(cacheKey, null);
      return { reason: `Source body "${fid}" is unavailable in the evaluated prefix.` };
    }

    try {
      const mesh = bodyMesh(out.brep, 0);
      meshCache.set(cacheKey, mesh);
      return { mesh };
    } catch {
      meshCache.set(cacheKey, null);
      return { reason: `Source body "${fid}" could not be tessellated for projection.` };
    }
  };

  for (const ref of refs) {
    const bodyRes = getBodyMesh(ref.sourceBody);
    if ('reason' in bodyRes) {
      brokenCount++;
      statuses.push({
        refId: ref.id,
        entityName: ref.entityName,
        entityKind: ref.entityKind,
        mode: ref.mode,
        sourceBody: ref.sourceBody,
        status: 'broken',
        reason: bodyRes.reason,
      });
      continue;
    }

    let projected: ProjectedGeometry2D;
    if (ref.entityKind === 'edge') {
      const edge = findEdgeByName(bodyRes.mesh, ref.entityName);
      if (!edge) {
        projected = { kind: 'error', reason: `Edge "${ref.entityName}" not found on source body.` };
      } else {
        projected = projectEdgeToPlane(edge, ref.mode, basis, ref.entityName);
      }
    } else {
      const face = findFaceByName(bodyRes.mesh, ref.entityName);
      if (!face) {
        projected = { kind: 'error', reason: `Face "${ref.entityName}" not found on source body.` };
      } else {
        projected = projectFaceToPlane(bodyRes.mesh, face, ref.mode, basis, ref.entityName);
      }
    }

    if (projected.kind === 'error') {
      brokenCount++;
      statuses.push({
        refId: ref.id,
        entityName: ref.entityName,
        entityKind: ref.entityKind,
        mode: ref.mode,
        sourceBody: ref.sourceBody,
        status: 'broken',
        reason: projected.reason,
      });
      continue;
    }

    const applyErr = applyProjectedGeometry(working, ref, projected, params);
    if (applyErr) {
      brokenCount++;
      statuses.push({
        refId: ref.id,
        entityName: ref.entityName,
        entityKind: ref.entityKind,
        mode: ref.mode,
        sourceBody: ref.sourceBody,
        status: 'broken',
        reason: applyErr,
      });
      continue;
    }

    resolvedCount++;
    statuses.push({
      refId: ref.id,
      entityName: ref.entityName,
      entityKind: ref.entityKind,
      mode: ref.mode,
      sourceBody: ref.sourceBody,
      status: 'resolved',
    });
  }

  return {
    sketch: working,
    statuses,
    resolvedCount,
    brokenCount,
  };
}
