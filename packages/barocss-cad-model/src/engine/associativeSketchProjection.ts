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

function buildPlaneBasis(plane: DocPlane): PlaneBasis {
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
    if (sketch.profile === 'circle') {
      sketch.center = [geom.center[0], geom.center[1]];
      sketch.radius = geom.radius;
      return null;
    }
    if (sketch.profile === 'loop' && sketch.segments.length === 2 && sketch.segments.every(s => s.kind === 'arc')) {
      sketch.segments = circleLoopSegments(geom.center, geom.radius);
      return null;
    }
    return `Sketch profile "${sketch.profile}" does not support target kind "circle".`;
  }

  if (target.kind === 'rectangle') {
    if (sketch.profile !== 'rectangle') {
      return `Sketch profile "${sketch.profile}" does not support target kind "rectangle".`;
    }
    if (geom.kind === 'loop') {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [x, y] of geom.points) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      if (!(maxX > minX + EPS && maxY > minY + EPS)) {
        return 'Projected loop has degenerate bounding box for rectangle target.';
      }
      sketch.min = [cleanNum(minX), cleanNum(minY)];
      sketch.max = [cleanNum(maxX), cleanNum(maxY)];
      return null;
    }
    if (geom.kind === 'circle') {
      const [cx, cy] = geom.center;
      const r = geom.radius;
      sketch.min = [cleanNum(cx - r), cleanNum(cy - r)];
      sketch.max = [cleanNum(cx + r), cleanNum(cy + r)];
      return null;
    }
    return `Target "rectangle" requires loop or circle projected geometry (got "${geom.kind}").`;
  }

  if (target.kind === 'loop') {
    if (sketch.profile === 'polygon') {
      if (target.loop !== 'outer') {
        return `Polygon sketch only supports target loop "outer" (got "${target.loop}").`;
      }
      if (geom.kind !== 'loop') {
        return `Polygon outer loop target requires loop projected geometry (got "${geom.kind}").`;
      }
      sketch.points = geom.points.map(p => [p[0], p[1]]);
      if (sketch.sideTags && sketch.sideTags.outer.length !== sketch.points.length) {
        delete sketch.sideTags;
      }
      return null;
    }
    if (sketch.profile !== 'loop') {
      return `Sketch profile "${sketch.profile}" does not support target kind "loop".`;
    }
    const nextSegs: LoopSegment[] | null =
      geom.kind === 'circle'
        ? circleLoopSegments(geom.center, geom.radius)
        : geom.kind === 'loop'
          ? geom.points.map(p => ({ kind: 'line' as const, start: [p[0], p[1]] as [number, number] }))
          : null;
    if (!nextSegs) {
      return `Target "loop" requires loop or circle projected geometry (got "${geom.kind}").`;
    }
    const curvedEditGuard = (prev: readonly LoopSegment[]) =>
      geom.kind === 'loop' && prev.some(s => s.kind === 'arc')
        ? 'Target "loop" was locally edited with curved segments; keeping edited geometry instead of overwriting with projected lines.'
        : null;
    if (target.loop === 'outer') {
      const guardErr = curvedEditGuard(sketch.segments);
      if (guardErr) return guardErr;
      sketch.segments = nextSegs;
      if (sketch.sideTags && sketch.sideTags.outer.length !== nextSegs.length) {
        delete sketch.sideTags;
      }
      return null;
    }
    const loopIndex = target.loopIndex ?? 0;
    if (target.loop === 'region') {
      if (!sketch.regions || loopIndex < 0 || loopIndex >= sketch.regions.length) {
        return `Target region loop index ${loopIndex} is out of bounds.`;
      }
      const guardErr = curvedEditGuard(sketch.regions[loopIndex]);
      if (guardErr) return guardErr;
      sketch.regions[loopIndex] = nextSegs;
      if (sketch.sideTags?.regions?.[loopIndex] && sketch.sideTags.regions[loopIndex].length !== nextSegs.length) {
        delete sketch.sideTags;
      }
      return null;
    }
    if (target.loop === 'hole') {
      if (!sketch.holes || loopIndex < 0 || loopIndex >= sketch.holes.length) {
        return `Target hole loop index ${loopIndex} is out of bounds.`;
      }
      const guardErr = curvedEditGuard(sketch.holes[loopIndex]);
      if (guardErr) return guardErr;
      sketch.holes[loopIndex] = nextSegs;
      if (sketch.sideTags?.holes?.[loopIndex] && sketch.sideTags.holes[loopIndex].length !== nextSegs.length) {
        delete sketch.sideTags;
      }
      return null;
    }
    return `Unsupported target loop "${String(target.loop)}".`;
  }

  // target.kind === 'segment'
  if (sketch.profile === 'polygon') {
    if (target.loop !== 'outer' && target.loop !== 'open') {
      return `Polygon sketch only supports "outer" or "open" segment targets.`;
    }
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
    return null;
  }

  if (sketch.profile !== 'loop') {
    return `Sketch profile "${sketch.profile}" does not support target kind "segment".`;
  }

  let segs: LoopSegment[] | undefined;
  const isOpen = target.loop === 'open' || (target.loop === 'outer' && sketch.closed === false);
  if (target.loop === 'outer' || target.loop === 'open') {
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
      } else if (sketch.end) {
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
      } else {
        sketch.end = p1;
      }
    } else {
      const nextIdx = (segIdx + 1) % segs.length;
      segs[nextIdx] = { ...segs[nextIdx], start: p1 };
    }
    return null;
  }

  if (geom.kind === 'circle' && seg.kind === 'arc') {
    const [cx, cy] = geom.center;
    const r = geom.radius;
    const oldStart = resolveDimPair(seg.start, params);
    const nextIdx = isOpen ? segIdx + 1 : (segIdx + 1) % segs.length;
    const oldEnd = isOpen && nextIdx >= segs.length
      ? (sketch.end ? resolveDimPair(sketch.end, params) : null)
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
      else sketch.end = nextEnd;
    } else {
      segs[nextIdx] = { ...segs[nextIdx], start: nextEnd };
    }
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
