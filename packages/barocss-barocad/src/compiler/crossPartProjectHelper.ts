import {
  type DocPlane,
  type LoopSegment,
  type ModelNode,
} from '@barocss/cad-model/doc';
import { partBreps, type Brep } from '@barocss/cad-model/engine';
import {
  evaluateCurve,
  project3DEdgeToSketch,
  project3DFaceToSketch,
  type SketchPlane,
} from '@barocss/cad-model/sketch';
import {
  assertAllowedKvKeys,
  cross3,
  dot3,
  eulerXYZToMat3,
  evalLengthExpr,
  mulMat3Vec3,
  parseKvArgs,
} from './parseHelpers.js';
import { reflectVec3 } from './placeTransforms.js';
import {
  buildOffsetShape,
  shapeToSketchNode,
  sketchNodeToClosedLoopSegments,
} from './sketchShapeHelpers.js';
import type { BodyRecord, GeometryScopeSpec, Mat3, SketchRecord, SliceEvaluatorContext } from './types.js';

const VALID_PROJECT_KEYS: ReadonlySet<string> = new Set(['face', 'edge', 'axis', 'offset', 'r', 'radius']);

const PLANAR_DIR_MAP: Readonly<Record<string, readonly [number, number, number]>> = {
  top: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [1, 0, 0],
  back: [-1, 0, 0],
  left: [0, 1, 0],
  right: [0, -1, 0],
};

interface ResolvedProjectTarget {
  readonly bodyId: string;
  readonly selector: string;
  readonly rec: BodyRecord;
  readonly inWorldSpace: boolean;
}

interface CylindricalCandidate {
  readonly name: string;
  readonly origin: readonly [number, number, number];
  readonly worldOrigin: readonly [number, number, number];
  readonly worldAxis: readonly [number, number, number];
  readonly axis: readonly [number, number, number];
  readonly radius: number;
  readonly isInner: boolean;
  readonly center: readonly [number, number, number];
}

function cylAxisLineDist(
  p: readonly [number, number, number],
  lineOrigin: readonly [number, number, number],
  lineAxis: readonly [number, number, number],
): number {
  const dx = p[0] - lineOrigin[0];
  const dy = p[1] - lineOrigin[1];
  const dz = p[2] - lineOrigin[2];
  const t = dx * lineAxis[0] + dy * lineAxis[1] + dz * lineAxis[2];
  return Math.hypot(dx - t * lineAxis[0], dy - t * lineAxis[1], dz - t * lineAxis[2]);
}

function dedupeProjectedCylinders(candidates: readonly CylindricalCandidate[]): CylindricalCandidate[] {
  const unique: CylindricalCandidate[] = [];
  for (const c of candidates) {
    const dup = unique.some((u) => {
      if (u.isInner !== c.isInner) return false;
      if (Math.abs(u.radius - c.radius) > 1e-3) return false;
      const align = Math.abs(
        u.worldAxis[0] * c.worldAxis[0] + u.worldAxis[1] * c.worldAxis[1] + u.worldAxis[2] * c.worldAxis[2],
      );
      if (align < 1 - 1e-4) return false;
      return cylAxisLineDist(c.worldOrigin, u.worldOrigin, u.worldAxis) < 1e-3;
    });
    if (!dup) unique.push(c);
  }
  return unique;
}

function sortCylindersByWorldOrigin(pool: readonly CylindricalCandidate[]): CylindricalCandidate[] {
  return [...pool].sort((a, b) => {
    if (Math.abs(a.worldOrigin[0] - b.worldOrigin[0]) > 1e-3) return a.worldOrigin[0] - b.worldOrigin[0];
    if (Math.abs(a.worldOrigin[1] - b.worldOrigin[1]) > 1e-3) return a.worldOrigin[1] - b.worldOrigin[1];
    return a.worldOrigin[2] - b.worldOrigin[2];
  });
}

function transposeMat3(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

function worldPointToScopeLocal(
  pt: readonly [number, number, number],
  scope: GeometryScopeSpec | undefined,
): [number, number, number] {
  const frame = scope?.projectFrame ?? scope;
  if (!frame) return [pt[0], pt[1], pt[2]];
  const at = frame.instanceAt;
  const dx = pt[0] - at[0];
  const dy = pt[1] - at[1];
  const dz = pt[2] - at[2];
  const rot = frame.instanceRot;
  const hasRot = Math.abs(rot[0]) > 1e-9 || Math.abs(rot[1]) > 1e-9 || Math.abs(rot[2]) > 1e-9;
  let lx = dx;
  let ly = dy;
  let lz = dz;
  if (hasRot) {
    const rMat = eulerXYZToMat3(rot);
    // Transpose of orthonormal rotation matrix is its exact inverse.
    [lx, ly, lz] = mulMat3Vec3(transposeMat3(rMat), [dx, dy, dz]);
  }
  if (frame.instanceMirror) {
    return reflectVec3([lx, ly, lz], frame.instanceMirror);
  }
  return [lx, ly, lz];
}

function worldDirToScopeLocal(
  dir: readonly [number, number, number],
  scope: GeometryScopeSpec | undefined,
): [number, number, number] {
  const frame = scope?.projectFrame ?? scope;
  if (!frame) return [dir[0], dir[1], dir[2]];
  const rot = frame.instanceRot;
  const hasRot = Math.abs(rot[0]) > 1e-9 || Math.abs(rot[1]) > 1e-9 || Math.abs(rot[2]) > 1e-9;
  let lx = dir[0];
  let ly = dir[1];
  let lz = dir[2];
  if (hasRot) {
    const rMat = eulerXYZToMat3(rot);
    [lx, ly, lz] = mulMat3Vec3(transposeMat3(rMat), [dir[0], dir[1], dir[2]]);
  }
  if (frame.instanceMirror) {
    return reflectVec3([lx, ly, lz], frame.instanceMirror);
  }
  return [lx, ly, lz];
}

function localDirToWorld(
  dir: readonly [number, number, number],
  rot: readonly [number, number, number] | undefined,
  mirror: 'xy' | 'xz' | 'yz' | undefined,
): [number, number, number] {
  let vx = dir[0];
  let vy = dir[1];
  let vz = dir[2];
  if (mirror) {
    [vx, vy, vz] = reflectVec3([vx, vy, vz], mirror);
  }
  if (rot && (Math.abs(rot[0]) > 1e-9 || Math.abs(rot[1]) > 1e-9 || Math.abs(rot[2]) > 1e-9)) {
    [vx, vy, vz] = mulMat3Vec3(eulerXYZToMat3(rot), [vx, vy, vz]);
  }
  const len = Math.hypot(vx, vy, vz) || 1;
  return [vx / len, vy / len, vz / len];
}

function loadBodyBrep(
  bodyId: string,
  rec: BodyRecord,
  sliceCtx: SliceEvaluatorContext,
): Brep {
  const cached = sliceCtx.getTargetBrep?.(rec.nodeIdx, (rec.side ?? 'solid') as 'solid');
  if (cached) return cached;
  const { subDoc, targetKey } = sliceCtx.buildNodeSliceDoc([rec.nodeIdx]);
  const breps = partBreps(subDoc);
  const entry = breps.find((e) => e.key === targetKey) ?? breps.at(-1);
  if (!entry) throw new Error(`project: body "${bodyId}" has no evaluated B-Rep`);
  return entry.brep;
}

function resolveProjectTargetBody(
  ref: string,
  scope: GeometryScopeSpec | undefined,
  localBodies: ReadonlyMap<string, BodyRecord>,
  emittedBodies: ReadonlyMap<string, BodyRecord>,
): ResolvedProjectTarget {
  const trimmed = ref.trim();
  if (!trimmed.includes('.')) {
    throw new Error(`Invalid project target "${ref}" (expected <partOrBody>.<face|bore|edge|axis>)`);
  }

  // Deterministic self-cycle guard: a part cannot project its own placed prefix before it has been emitted.
  if (scope?.prefix) {
    const selfPrefix = `${scope.prefix}.`;
    if (trimmed.startsWith(selfPrefix) && !emittedBodies.has(trimmed.slice(0, trimmed.lastIndexOf('.')))) {
      const candLocal = trimmed.slice(selfPrefix.length);
      const localDot = candLocal.lastIndexOf('.');
      if (localDot <= 0 || !localBodies.has(candLocal.slice(0, localDot))) {
        throw new Error(`project: cyclic self-reference "${ref}" inside part "${scope.prefix}"`);
      }
    }
  }

  // 1. Longest-prefix match against localBodies then emittedBodies.
  let fallbackBodyId = '';
  let fallbackSelector = '';
  let searchFrom = trimmed.length - 1;
  while (searchFrom > 0) {
    const dotIdx = trimmed.lastIndexOf('.', searchFrom);
    if (dotIdx <= 0) break;
    if (dotIdx < trimmed.length - 1) {
      const candBody = trimmed.slice(0, dotIdx);
      const candSel = trimmed.slice(dotIdx + 1);
      const localRec = localBodies.get(candBody);
      if (localRec) {
        return { bodyId: candBody, selector: candSel, rec: localRec, inWorldSpace: false };
      }
      const emittedRec = emittedBodies.get(candBody);
      if (emittedRec) {
        return { bodyId: candBody, selector: candSel, rec: emittedRec, inWorldSpace: true };
      }
      if (!fallbackBodyId) {
        fallbackBodyId = candBody;
        fallbackSelector = candSel;
      }
    }
    searchFrom = dotIdx - 1;
  }

  // 2. Placed-part shorthand: `<placedPartId>.<selector>` when the placed part has 1 non-decal body.
  if (fallbackBodyId && fallbackSelector) {
    const partPrefix = `${fallbackBodyId}.`;
    const partBodies: { id: string; rec: BodyRecord }[] = [];
    for (const [key, rec] of emittedBodies) {
      if (rec.decalOf) continue;
      if (key.startsWith(partPrefix)) {
        partBodies.push({ id: key, rec });
      }
    }
    if (partBodies.length === 1) {
      return {
        bodyId: partBodies[0].id,
        selector: fallbackSelector,
        rec: partBodies[0].rec,
        inWorldSpace: true,
      };
    }
    if (partBodies.length > 1) {
      const cands = partBodies.map((b) => `${b.id}.${fallbackSelector}`).sort();
      throw new Error(
        `project: ambiguous part target "${fallbackBodyId}" has ${partBodies.length} bodies; qualify with body ID (${cands.slice(0, 4).join(', ')})`,
      );
    }
  }

  const avail = [...localBodies.keys(), ...emittedBodies.keys()].filter((k) => !emittedBodies.get(k)?.decalOf).slice(0, 6);
  const availHint = avail.length > 0 ? ` (available: ${avail.join(', ')})` : '';
  throw new Error(`project: unknown body or placed part "${fallbackBodyId || trimmed}"${availHint}`);
}

function extractFaceLoops3D(
  brep: Brep,
  face: Brep['faces'][number],
  scope: GeometryScopeSpec | undefined,
  inWorldSpace: boolean,
): [number, number, number][][] {
  const loopById = new Map(brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(brep.edges.map((e) => [e.id, e]));
  const vertexById = new Map(brep.vertices.map((v) => [v.id, v]));

  const xform = (p: readonly [number, number, number]): [number, number, number] =>
    inWorldSpace ? worldPointToScopeLocal(p, scope) : [p[0], p[1], p[2]];

  const loops3d: [number, number, number][][] = [];
  for (const lid of face.loops) {
    const loop = loopById.get(lid);
    if (!loop) continue;
    const pts: [number, number, number][] = [];
    for (const cid of loop.coedges) {
      const ce = coedgeById.get(cid);
      const edge = ce ? edgeById.get(ce.edge) : undefined;
      if (!edge) continue;
      const isRev = ce!.sense === 'reversed';
      const v0 = vertexById.get(isRev ? edge.vertices[1] : edge.vertices[0]);
      if (edge.curve && edge.curve.degree >= 2) {
        const steps = 16;
        const u0 = edge.curve.knots[edge.curve.degree] ?? 0;
        const u1 = edge.curve.knots[edge.curve.controlPoints.length] ?? 1;
        for (let k = 0; k < steps; k++) {
          const frac = isRev ? 1 - k / steps : k / steps;
          const p = evaluateCurve(edge.curve, u0 + (u1 - u0) * frac);
          pts.push(xform([p[0], p[1], p[2]]));
        }
      } else if (v0) {
        pts.push(xform([v0.point[0], v0.point[1], v0.point[2]]));
      }
    }
    if (pts.length >= 3) loops3d.push(pts);
  }
  return loops3d;
}

function collectCylindricalFaces(
  brep: Brep,
  scope: GeometryScopeSpec | undefined,
  inWorldSpace: boolean,
): CylindricalCandidate[] {
  const loopById = new Map(brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(brep.edges.map((e) => [e.id, e]));
  const vertexById = new Map(brep.vertices.map((v) => [v.id, v]));

  const out: CylindricalCandidate[] = [];
  for (const f of brep.faces) {
    if (f.analytic?.kind !== 'cylinder') continue;
    const rawOrigin = f.analytic.origin;
    const rawAxis = f.analytic.axis;
    const aLen = Math.hypot(rawAxis[0], rawAxis[1], rawAxis[2]);
    if (!(aLen > 1e-12) || !(f.analytic.radius > 1e-6)) continue;
    const axisUnit: [number, number, number] = [rawAxis[0] / aLen, rawAxis[1] / aLen, rawAxis[2] / aLen];

    // Compute midpoint along the cylinder axis from its loop vertices.
    let tMin = Infinity;
    let tMax = -Infinity;
    for (const lid of f.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coedgeById.get(cid);
        const edge = ce ? edgeById.get(ce.edge) : undefined;
        if (!edge) continue;
        for (const vid of edge.vertices) {
          const v = vertexById.get(vid);
          if (!v) continue;
          const t = dot3([v.point[0] - rawOrigin[0], v.point[1] - rawOrigin[1], v.point[2] - rawOrigin[2]], axisUnit);
          if (t < tMin) tMin = t;
          if (t > tMax) tMax = t;
        }
      }
    }
    const tMid = Number.isFinite(tMin) && Number.isFinite(tMax) ? 0.5 * (tMin + tMax) : 0;
    const rawCenter: [number, number, number] = [
      rawOrigin[0] + axisUnit[0] * tMid,
      rawOrigin[1] + axisUnit[1] * tMid,
      rawOrigin[2] + axisUnit[2] * tMid,
    ];

    const localOrigin = inWorldSpace ? worldPointToScopeLocal(rawOrigin, scope) : rawOrigin;
    const localCenter = inWorldSpace ? worldPointToScopeLocal(rawCenter, scope) : rawCenter;
    const localAxisRaw = inWorldSpace ? worldDirToScopeLocal(axisUnit, scope) : axisUnit;
    const laLen = Math.hypot(localAxisRaw[0], localAxisRaw[1], localAxisRaw[2]) || 1;
    const localAxis: [number, number, number] = [localAxisRaw[0] / laLen, localAxisRaw[1] / laLen, localAxisRaw[2] / laLen];

    const isInner = f.analytic.outward !== undefined
      ? f.analytic.outward === -1
      : f.sense === 'reversed';
    out.push({
      name: f.name ?? '',
      origin: localOrigin,
      worldOrigin: [rawOrigin[0], rawOrigin[1], rawOrigin[2]],
      worldAxis: axisUnit,
      axis: localAxis,
      radius: f.analytic.radius,
      isInner,
      center: localCenter,
    });
  }
  const deduped = dedupeProjectedCylinders(out);
  deduped.sort((a, b) =>
    (a.radius - b.radius)
    || (a.center[0] - b.center[0])
    || (a.center[1] - b.center[1])
    || (a.center[2] - b.center[2])
    || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return deduped;
}

function toSketchPlane(plane: DocPlane): SketchPlane {
  return {
    origin: [Number(plane.origin[0]), Number(plane.origin[1]), Number(plane.origin[2])],
    normal: [Number(plane.normal[0]), Number(plane.normal[1]), Number(plane.normal[2])],
    xAxis: [Number(plane.xAxis[0]), Number(plane.xAxis[1]), Number(plane.xAxis[2])],
  };
}

function projectCylinderAsSketchNode(
  cyl: CylindricalCandidate,
  plane: DocPlane,
  radiusOverride: number | undefined,
  offsetDist: number | undefined,
  refLabel: string,
): Extract<ModelNode, { kind: 'sketch' }> {
  const sketchPlane = toSketchPlane(plane);
  const baseRadius = radiusOverride !== undefined ? radiusOverride : cyl.radius;
  const effectiveRadius = offsetDist !== undefined ? baseRadius + offsetDist : baseRadius;
  if (!Number.isFinite(effectiveRadius) || !(effectiveRadius > 1e-6)) {
    throw new Error(`project: "${refLabel}" effective projected radius (${effectiveRadius} mm) must be > 0`);
  }

  // Intersect cylinder axis with sketch plane when non-parallel to plane, else project cylinder center.
  const denom = dot3(cyl.axis, sketchPlane.normal);
  let projCenter: [number, number, number] = [cyl.center[0], cyl.center[1], cyl.center[2]];
  if (Math.abs(denom) > 1e-6) {
    const t = dot3(
      [
        sketchPlane.origin[0] - cyl.origin[0],
        sketchPlane.origin[1] - cyl.origin[1],
        sketchPlane.origin[2] - cyl.origin[2],
      ],
      sketchPlane.normal,
    ) / denom;
    projCenter = [
      cyl.origin[0] + cyl.axis[0] * t,
      cyl.origin[1] + cyl.axis[1] * t,
      cyl.origin[2] + cyl.axis[2] * t,
    ];
  }

  const shape = project3DEdgeToSketch(
    {
      kind: 'circle',
      center: projCenter,
      normal: [cyl.axis[0], cyl.axis[1], cyl.axis[2]],
      radius: effectiveRadius,
    },
    sketchPlane,
  );
  if (!shape || (shape.kind === 'polygon' && shape.closed === false)) {
    throw new Error(
      `project: cylinder/axis "${refLabel}" is perpendicular to the sketch plane and cannot project as a closed profile`,
    );
  }
  return shapeToSketchNode(shape, plane);
}

function fitCircle3Points2D(
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
): { readonly cx: number; readonly cy: number; readonly r: number } | null {
  const ax = a[0], ay = a[1];
  const bx = b[0], by = b[1];
  const cx0 = c[0], cy0 = c[1];
  const d = 2 * (ax * (by - cy0) + bx * (cy0 - ay) + cx0 * (ay - by));
  if (Math.abs(d) <= 1e-9) return null;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx0 * cx0 + cy0 * cy0;
  const ux = (a2 * (by - cy0) + b2 * (cy0 - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx0 - bx) + b2 * (ax - cx0) + c2 * (bx - ax)) / d;
  const r = Math.hypot(ax - ux, ay - uy);
  if (!Number.isFinite(r) || !(r > 1e-6)) return null;
  return { cx: ux, cy: uy, r };
}

function cppSignedLoopArea2D(segs: readonly LoopSegment[]): number {
  const pts: [number, number][] = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const next = segs[(i + 1) % segs.length];
    const end = (s.kind === 'line' || s.kind === 'arc') && s.end ? s.end : next.start;
    if (s.kind === 'arc') {
      const cx = Number(s.center[0]), cy = Number(s.center[1]);
      const sx = Number(s.start[0]), sy = Number(s.start[1]);
      const ex = Number(end[0]), ey = Number(end[1]);
      const r = Math.hypot(sx - cx, sy - cy);
      const a0 = Math.atan2(sy - cy, sx - cx);
      const a1 = Math.atan2(ey - cy, ex - cx);
      const twoPi = Math.PI * 2;
      const sweep = s.direction === 'cw'
        ? -(((a0 - a1) % twoPi + twoPi) % twoPi || twoPi)
        : (((a1 - a0) % twoPi + twoPi) % twoPi || twoPi);
      const steps = 8;
      for (let k = 0; k < steps; k++) {
        const ang = a0 + (sweep * k) / steps;
        pts.push([cx + r * Math.cos(ang), cy + r * Math.sin(ang)]);
      }
    } else {
      pts.push([Number(s.start[0]), Number(s.start[1])]);
    }
  }
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    area2 += p[0] * q[1] - q[0] * p[1];
  }
  return 0.5 * area2;
}

function reverseClosedLoopSegments2D(segs: readonly LoopSegment[]): LoopSegment[] {
  const n = segs.length;
  const out: LoopSegment[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const s = segs[i];
    const next = segs[(i + 1) % n];
    const endPt: [number, number] = (s.kind === 'line' || s.kind === 'arc') && s.end
      ? [Number(s.end[0]), Number(s.end[1])]
      : [Number(next.start[0]), Number(next.start[1])];
    const startPt: [number, number] = [Number(s.start[0]), Number(s.start[1])];
    if (s.kind === 'line') {
      out.push({ kind: 'line', start: endPt, end: startPt });
    } else if (s.kind === 'arc') {
      out.push({
        kind: 'arc',
        start: endPt,
        end: startPt,
        center: [Number(s.center[0]), Number(s.center[1])],
        direction: s.direction === 'cw' ? 'ccw' : 'cw',
      });
    } else {
      out.push({
        kind: 'nurbs',
        start: endPt,
        degree: s.degree,
        knots: s.knots.map((kv) => 1 - kv).reverse(),
        controlPoints: [...s.controlPoints].reverse().map((cp) => [Number(cp[0]), Number(cp[1])]),
        ...(s.weights ? { weights: [...s.weights].reverse() } : {}),
      });
    }
  }
  return out;
}

const cppXform = (
  p: readonly [number, number, number],
  scope: GeometryScopeSpec | undefined,
  inWorldSpace: boolean,
): [number, number, number] => (inWorldSpace ? worldPointToScopeLocal(p, scope) : [p[0], p[1], p[2]]);

const cppToPlane2D = (
  p3: readonly [number, number, number],
  sp: SketchPlane,
  yAxis: readonly [number, number, number],
): [number, number] => {
  const dx = p3[0] - sp.origin[0];
  const dy = p3[1] - sp.origin[1];
  const dz = p3[2] - sp.origin[2];
  return [dot3([dx, dy, dz], sp.xAxis), dot3([dx, dy, dz], yAxis)];
};

const cppCcwDelta = (a0: number, a1: number): number => {
  const twoPi = Math.PI * 2;
  return ((a1 - a0) % twoPi + twoPi) % twoPi;
};

function extractParallelPlanarFaceLoops2D(
  brep: Brep,
  face: Brep['faces'][number],
  sp: SketchPlane,
  scope: GeometryScopeSpec | undefined,
  inWorldSpace: boolean,
): { readonly outer: LoopSegment[]; readonly holes: LoopSegment[][] } | null {
  const loopById = new Map(brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(brep.edges.map((e) => [e.id, e]));
  const vertexById = new Map(brep.vertices.map((v) => [v.id, v]));

  const yAxis = cross3(sp.normal, sp.xAxis);

  let outer: LoopSegment[] | null = null;
  const holes: LoopSegment[][] = [];

  for (const lid of face.loops) {
    const loop = loopById.get(lid);
    if (!loop) continue;
    const segs: LoopSegment[] = [];
    for (const cid of loop.coedges) {
      const ce = coedgeById.get(cid);
      const edge = ce ? edgeById.get(ce.edge) : undefined;
      if (!edge) continue;
      const isRev = ce!.sense === 'reversed';
      if (edge.curve && edge.curve.degree >= 2) {
        const steps = 16;
        const u0 = edge.curve.knots[edge.curve.degree] ?? 0;
        const u1 = edge.curve.knots[edge.curve.controlPoints.length] ?? 1;
        const samples: [number, number][] = [];
        for (let k = 0; k <= steps; k++) {
          const frac = isRev ? 1 - k / steps : k / steps;
          const p = evaluateCurve(edge.curve, u0 + (u1 - u0) * frac);
          samples.push(cppToPlane2D(cppXform([p[0], p[1], p[2]], scope, inWorldSpace), sp, yAxis));
        }
        const q0 = samples[0];
        const qMid = samples[steps >> 1];
        const qEnd = samples[steps];
        const endGap = Math.hypot(qEnd[0] - q0[0], qEnd[1] - q0[1]);
        if (endGap <= 1e-5) {
          // Closed single-coedge curve (e.g. full circle).
          const fit = fitCircle3Points2D(samples[0], samples[5], samples[11]);
          const tol = fit ? 1e-4 * Math.max(1, fit.r) : 0;
          const isCircle = fit !== null && samples.every((q) => Math.abs(Math.hypot(q[0] - fit.cx, q[1] - fit.cy) - fit.r) <= tol);
          if (isCircle && fit) {
            const c2: [number, number] = [fit.cx, fit.cy];
            const crossVal = (samples[0][0] - fit.cx) * (samples[4][1] - fit.cy) - (samples[0][1] - fit.cy) * (samples[4][0] - fit.cx);
            const direction: 'ccw' | 'cw' = crossVal >= 0 ? 'ccw' : 'cw';
            segs.push({ kind: 'arc', start: q0, end: qMid, center: c2, direction });
            segs.push({ kind: 'arc', start: qMid, end: q0, center: c2, direction });
            continue;
          }
        } else {
          const fit = fitCircle3Points2D(q0, qMid, qEnd);
          const tol = fit ? 1e-4 * Math.max(1, fit.r) : 0;
          const isArc = fit !== null && samples.every((q) => Math.abs(Math.hypot(q[0] - fit.cx, q[1] - fit.cy) - fit.r) <= tol);
          if (isArc && fit) {
            const a0 = Math.atan2(q0[1] - fit.cy, q0[0] - fit.cx);
            const aM = Math.atan2(qMid[1] - fit.cy, qMid[0] - fit.cx);
            const aE = Math.atan2(qEnd[1] - fit.cy, qEnd[0] - fit.cx);
            const direction: 'ccw' | 'cw' = cppCcwDelta(a0, aM) < cppCcwDelta(a0, aE) ? 'ccw' : 'cw';
            segs.push({ kind: 'arc', start: q0, end: qEnd, center: [fit.cx, fit.cy], direction });
            continue;
          }
        }
        for (let k = 0; k < steps; k++) {
          if (Math.hypot(samples[k + 1][0] - samples[k][0], samples[k + 1][1] - samples[k][1]) > 1e-8) {
            segs.push({ kind: 'line', start: samples[k], end: samples[k + 1] });
          }
        }
      } else {
        const vStart = vertexById.get(isRev ? edge.vertices[1] : edge.vertices[0]);
        const vEnd = vertexById.get(isRev ? edge.vertices[0] : edge.vertices[1]);
        if (!vStart || !vEnd) continue;
        const p0 = cppToPlane2D(cppXform([vStart.point[0], vStart.point[1], vStart.point[2]], scope, inWorldSpace), sp, yAxis);
        const p1 = cppToPlane2D(cppXform([vEnd.point[0], vEnd.point[1], vEnd.point[2]], scope, inWorldSpace), sp, yAxis);
        if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 1e-8) {
          segs.push({ kind: 'line', start: p0, end: p1 });
        }
      }
    }
    if (segs.length === 0) continue;
    const oriented = cppSignedLoopArea2D(segs) < 0 ? reverseClosedLoopSegments2D(segs) : segs;
    if (loop.kind === 'inner') {
      holes.push(oriented);
    } else if (!outer) {
      outer = oriented;
    } else {
      holes.push(oriented);
    }
  }
  return outer ? { outer, holes } : null;
}

function projectPlanarFaceNode(
  brep: Brep,
  face: Brep['faces'][number],
  plane: DocPlane,
  offsetDist: number | undefined,
  scope: GeometryScopeSpec | undefined,
  inWorldSpace: boolean,
  refLabel: string,
): Extract<ModelNode, { kind: 'sketch' }> {
  if (face.analytic?.kind !== 'plane') {
    throw new Error(`project: face "${refLabel}" is not planar (kind=${face.analytic?.kind ?? 'nurbs'})`);
  }
  const faceSense = face.sense === 'reversed' ? -1 : 1;
  const rawNormal: [number, number, number] = [
    face.analytic.normal[0] * faceSense,
    face.analytic.normal[1] * faceSense,
    face.analytic.normal[2] * faceSense,
  ];
  const fNormal = inWorldSpace ? worldDirToScopeLocal(rawNormal, scope) : rawNormal;
  const sp = toSketchPlane(plane);
  const fLen = Math.hypot(fNormal[0], fNormal[1], fNormal[2]) || 1;
  const spLen = Math.hypot(sp.normal[0], sp.normal[1], sp.normal[2]) || 1;
  const parallelCos = Math.abs(dot3(fNormal, sp.normal)) / (fLen * spLen);

  // #6490: Preserve exact analytic circular fillet arcs on parallel planar projections so inward offsets
  // with |d| >= r shrink/eliminate arcs cleanly without chord-flip artifacts.
  if (parallelCos >= 1 - 1e-6) {
    const exactLoops = extractParallelPlanarFaceLoops2D(brep, face, sp, scope, inWorldSpace);
    if (exactLoops) {
      let outerNode: Extract<ModelNode, { kind: 'sketch' }> = {
        kind: 'sketch',
        profile: 'loop',
        segments: exactLoops.outer,
        plane,
      };
      if (offsetDist !== undefined && Math.abs(offsetDist) > 1e-9) {
        outerNode = shapeToSketchNode(buildOffsetShape(outerNode, offsetDist, 'round', 'project offset'), plane);
      }
      if (exactLoops.holes.length === 0) return outerNode;
      const outerSegs = sketchNodeToClosedLoopSegments(outerNode);
      return { kind: 'sketch', profile: 'loop', segments: outerSegs, holes: exactLoops.holes, plane };
    }
  }

  const loops3d = extractFaceLoops3D(brep, face, scope, inWorldSpace);
  if (loops3d.length === 0) {
    throw new Error(`project: face "${refLabel}" produced no valid closed boundary loops`);
  }
  const proj = project3DFaceToSketch(
    { outerLoop: loops3d[0], innerLoops: loops3d.slice(1), normal: fNormal },
    sp,
  );
  if (proj.shapes.length === 0) {
    throw new Error(`project: face "${refLabel}" projects degenerately onto sketch plane`);
  }
  let outerNode = shapeToSketchNode(proj.shapes[0], plane);
  if (offsetDist !== undefined && Math.abs(offsetDist) > 1e-9) {
    outerNode = shapeToSketchNode(buildOffsetShape(outerNode, offsetDist, 'round', 'project offset'), plane);
  }
  const holeLoops: LoopSegment[][] = [];
  for (const hs of proj.shapes.slice(1)) {
    holeLoops.push(sketchNodeToClosedLoopSegments(shapeToSketchNode(hs, plane)));
  }
  if (holeLoops.length === 0) return outerNode;
  const outerSegs = sketchNodeToClosedLoopSegments(outerNode);
  return { kind: 'sketch', profile: 'loop', segments: outerSegs, holes: holeLoops, plane };
}

function projectEdgeSelector(
  brep: Brep,
  selector: string,
  plane: DocPlane,
  offsetDist: number | undefined,
  scope: GeometryScopeSpec | undefined,
  inWorldSpace: boolean,
  refLabel: string,
): { readonly profileNode: Extract<ModelNode, { kind: 'sketch' }>; readonly isPath?: boolean; readonly pathPoints3D?: [number, number, number][] } {
  const lower = selector.toLowerCase();
  const cyls = collectCylindricalFaces(brep, scope, inWorldSpace);
  const boreMatch = lower.match(/^(?:bore|hole|inner)(?:_(\d+))?$/);
  if (boreMatch) {
    const innerCyls = cyls.filter((c) => c.isInner);
    const basePool = innerCyls.length > 0 ? innerCyls : cyls;
    if (boreMatch[1] !== undefined) {
      const sortedPool = sortCylindersByWorldOrigin(basePool);
      const idx = Number.parseInt(boreMatch[1], 10);
      if (!Number.isInteger(idx) || idx < 1 || idx > sortedPool.length) {
        throw new Error(
          `project: no cylindrical bore "${selector}" found on "${refLabel}" (found ${sortedPool.length} cylinder(s); 1-based bore_1..bore_${Math.max(1, sortedPool.length)})`,
        );
      }
      return { profileNode: projectCylinderAsSketchNode(sortedPool[idx - 1], plane, undefined, offsetDist, refLabel) };
    }
    if (basePool.length === 0) {
      throw new Error(`project: no cylindrical bore "${selector}" found on "${refLabel}" (found 0 cylinder(s))`);
    }
    return { profileNode: projectCylinderAsSketchNode(basePool[0], plane, undefined, offsetDist, refLabel) };
  }
  const outerMatch = lower.match(/^(?:outer|cylinder)(?:_(\d+))?$/);
  if (outerMatch) {
    const outerCyls = cyls.filter((c) => !c.isInner);
    const basePool = outerCyls.length > 0 ? outerCyls : cyls;
    if (outerMatch[1] !== undefined) {
      const sortedPool = sortCylindersByWorldOrigin(basePool);
      const idx = Number.parseInt(outerMatch[1], 10);
      if (!Number.isInteger(idx) || idx < 1 || idx > sortedPool.length) {
        throw new Error(
          `project: no outer cylinder "${selector}" found on "${refLabel}" (found ${sortedPool.length} cylinder(s); 1-based outer_1..outer_${Math.max(1, sortedPool.length)})`,
        );
      }
      return { profileNode: projectCylinderAsSketchNode(sortedPool[idx - 1], plane, undefined, offsetDist, refLabel) };
    }
    if (basePool.length === 0) {
      throw new Error(`project: no outer cylinder "${selector}" found on "${refLabel}"`);
    }
    return { profileNode: projectCylinderAsSketchNode(basePool[basePool.length - 1], plane, undefined, offsetDist, refLabel) };
  }

  // Edge index or edge name lookup on B-Rep edges.
  const vertexById = new Map(brep.vertices.map((v) => [v.id, v]));
  const edgeIdxMatch = lower.match(/^edge_(\d+)$/);
  let edge = edgeIdxMatch ? brep.edges[Number(edgeIdxMatch[1])] : undefined;
  if (!edge) {
    edge = brep.edges.find((e) => e.id === selector);
  }
  if (!edge) {
    throw new Error(`project: edge "${selector}" not found on "${refLabel}" (body has ${brep.edges.length} edges)`);
  }
  const xform = (p: readonly [number, number, number]): [number, number, number] =>
    inWorldSpace ? worldPointToScopeLocal(p, scope) : [p[0], p[1], p[2]];
  const pts3d: [number, number, number][] = [];
  if (edge.curve && edge.curve.degree >= 2) {
    const steps = 24;
    const u0 = edge.curve.knots[edge.curve.degree] ?? 0;
    const u1 = edge.curve.knots[edge.curve.controlPoints.length] ?? 1;
    for (let k = 0; k <= steps; k++) {
      const p = evaluateCurve(edge.curve, u0 + ((u1 - u0) * k) / steps);
      pts3d.push(xform([p[0], p[1], p[2]]));
    }
  } else {
    const v0 = vertexById.get(edge.vertices[0]);
    const v1 = vertexById.get(edge.vertices[1]);
    if (v0 && v1) {
      pts3d.push(xform([v0.point[0], v0.point[1], v0.point[2]]), xform([v1.point[0], v1.point[1], v1.point[2]]));
    }
  }
  const closed = pts3d.length >= 4 && Math.hypot(
    pts3d[0][0] - pts3d[pts3d.length - 1][0],
    pts3d[0][1] - pts3d[pts3d.length - 1][1],
    pts3d[0][2] - pts3d[pts3d.length - 1][2],
  ) <= 1e-4;
  const shape = project3DEdgeToSketch(
    pts3d.length === 2
      ? { kind: 'segment', start: pts3d[0], end: pts3d[1] }
      : { kind: 'polyline', points: pts3d, closed },
    toSketchPlane(plane),
  );
  if (!shape) {
    throw new Error(`project: edge "${refLabel}" projects degenerately onto sketch plane`);
  }
  let node = shapeToSketchNode(shape, plane);
  if (closed && offsetDist !== undefined && Math.abs(offsetDist) > 1e-9) {
    node = shapeToSketchNode(buildOffsetShape(node, offsetDist, 'round', 'project offset'), plane);
  }
  if (!closed) {
    const skPlane = toSketchPlane(plane);
    const yAxis = cross3(skPlane.normal, skPlane.xAxis);
    const p2d = node.profile === 'polygon' ? node.points : [];
    const pathPoints3D = p2d.map((p): [number, number, number] => [
      skPlane.origin[0] + skPlane.xAxis[0] * Number(p[0]) + yAxis[0] * Number(p[1]),
      skPlane.origin[1] + skPlane.xAxis[1] * Number(p[0]) + yAxis[1] * Number(p[1]),
      skPlane.origin[2] + skPlane.xAxis[2] * Number(p[0]) + yAxis[2] * Number(p[1]),
    ]);
    return { profileNode: node, isPath: true, pathPoints3D };
  }
  return { profileNode: node };
}

export function buildCrossPartProjectedSketch(
  rawArgs: string,
  env: Readonly<Record<string, number>>,
  plane: DocPlane,
  sliceCtx: SliceEvaluatorContext,
  localBodies: ReadonlyMap<string, BodyRecord>,
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  scope?: GeometryScopeSpec,
): Pick<SketchRecord, 'profileNode' | 'isPath' | 'pathPoints3D'> {
  const trimmed = rawArgs.trim();
  let mode: 'auto' | 'face' | 'edge' | 'axis' = 'auto';
  let targetRef = '';
  let kvText = trimmed;

  // Support positional `project <partOrBody>.<face|bore|edge|axis> [offset=<e>] [r=<e>]`
  // alongside keyword `project face=... | edge=... | axis=...`.
  const posMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_.-]*)(?=\s|$)([\s\S]*)$/);
  if (posMatch && !posMatch[1].includes('=') && posMatch[1].includes('.')) {
    targetRef = posMatch[1].replace(/^["']|["']$/g, '').trim();
    kvText = posMatch[2].trim();
  }

  const kv = kvText ? parseKvArgs(kvText) : {};
  assertAllowedKvKeys(kv, VALID_PROJECT_KEYS, 'project');
  const explicitKinds = (kv.face !== undefined ? 1 : 0) + (kv.edge !== undefined ? 1 : 0) + (kv.axis !== undefined ? 1 : 0);
  if (targetRef && explicitKinds > 0) {
    throw new Error('project: specify either positional <target>.<sel> or face=/edge=/axis=, not both');
  }
  if (explicitKinds > 1) {
    throw new Error('project: specify only one of face=, edge=, or axis=');
  }
  if (kv.face !== undefined) {
    mode = 'face';
    targetRef = kv.face.replace(/^["']|["']$/g, '').trim();
  } else if (kv.edge !== undefined) {
    mode = 'edge';
    targetRef = kv.edge.replace(/^["']|["']$/g, '').trim();
  } else if (kv.axis !== undefined) {
    mode = 'axis';
    targetRef = kv.axis.replace(/^["']|["']$/g, '').trim();
  }
  if (!targetRef) {
    throw new Error('project requires <partOrBody>.<face|bore|edge|axis> or face=<bodyId>.<faceSel>');
  }

  const offsetDist = kv.offset !== undefined ? evalLengthExpr(kv.offset, env, 'project offset') : undefined;
  if (offsetDist !== undefined && !Number.isFinite(offsetDist)) {
    throw new Error(`project offset must be finite, got "${kv.offset}"`);
  }
  const rRaw = kv.r ?? kv.radius;
  const radiusOverride = rRaw !== undefined ? evalLengthExpr(rRaw, env, 'project r') : undefined;
  if (radiusOverride !== undefined && (!Number.isFinite(radiusOverride) || !(radiusOverride > 0))) {
    throw new Error(`project r must be a positive finite length, got "${rRaw}"`);
  }

  const resolved = resolveProjectTargetBody(targetRef, scope, localBodies, emittedBodies);
  const brep = loadBodyBrep(resolved.bodyId, resolved.rec, sliceCtx);
  const sel = resolved.selector;
  const lowerSel = sel.toLowerCase();

  // Explicit `axis=` or `<target>.axis` / `<target>.axis_<k>` (including `axis=<target>.bore_<n>`)
  const axisMatch = lowerSel.match(/^(?:axis|bore|hole|inner)(?:_(\d+))?$/);
  if (mode === 'axis' || /^axis(?:_\d+)?$/.test(lowerSel)) {
    const cyls = collectCylindricalFaces(brep, scope, resolved.inWorldSpace);
    const innerCyls = cyls.filter((c) => c.isInner);
    const basePool = innerCyls.length > 0 ? innerCyls : cyls;
    if (axisMatch?.[1] !== undefined) {
      const sortedPool = sortCylindersByWorldOrigin(basePool);
      const idx = Number.parseInt(axisMatch[1], 10);
      if (sortedPool.length === 0 || !Number.isInteger(idx) || idx < 1 || idx > sortedPool.length) {
        throw new Error(
          `project: no cylindrical axis "${sel}" found on "${resolved.bodyId}" (found ${sortedPool.length} cylinder(s); 1-based 1..${Math.max(1, sortedPool.length)})`,
        );
      }
      return {
        profileNode: projectCylinderAsSketchNode(sortedPool[idx - 1], plane, radiusOverride, offsetDist, targetRef),
      };
    }
    if (basePool.length === 0) {
      throw new Error(`project: no cylindrical axis "${sel}" found on "${resolved.bodyId}"`);
    }
    return {
      profileNode: projectCylinderAsSketchNode(basePool[0], plane, radiusOverride, offsetDist, targetRef),
    };
  }

  // Explicit `edge=` or positional bore/hole/inner/outer/cylinder/edge_<k>
  const isPositionalEdgeOrBore =
    mode === 'auto' && /^(?:bore|hole|inner|outer|cylinder|edge)(?:_\d+)?$/i.test(lowerSel);
  if (mode === 'edge' || isPositionalEdgeOrBore) {
    return projectEdgeSelector(brep, sel, plane, offsetDist, scope, resolved.inWorldSpace, targetRef);
  }

  // Planar face resolution (both `project face=<target>.<sel>` and positional `project <target>.<faceSel>`).
  let face = brep.faces.find((f) => f.name === sel);
  if (!face && PLANAR_DIR_MAP[lowerSel]) {
    const targetDir = localDirToWorld(PLANAR_DIR_MAP[lowerSel], resolved.rec.emittedRot, resolved.rec.emittedMirror);
    let bestScore = -Infinity;
    for (const f of brep.faces) {
      if (f.analytic?.kind !== 'plane') continue;
      const s = f.sense === 'reversed' ? -1 : 1;
      const fn = [f.analytic.normal[0] * s, f.analytic.normal[1] * s, f.analytic.normal[2] * s];
      const align = fn[0] * targetDir[0] + fn[1] * targetDir[1] + fn[2] * targetDir[2];
      if (align < 0.99) continue;
      const org = f.analytic.origin;
      const score = org[0] * targetDir[0] + org[1] * targetDir[1] + org[2] * targetDir[2];
      if (score > bestScore) {
        bestScore = score;
        face = f;
      }
    }
    if (!face) {
      // Fallback for inline-rotated bodies without placed emittedRot: match semantic `.top`/`.bottom`/etc. suffix first,
      // then highest positive planar alignment (> 0.5).
      const suffix = `.${lowerSel}`;
      face = brep.faces.find((f) => f.analytic?.kind === 'plane' && f.name?.toLowerCase().endsWith(suffix));
      if (!face) {
        let bestAlign = 0.5;
        for (const f of brep.faces) {
          if (f.analytic?.kind !== 'plane') continue;
          const s = f.sense === 'reversed' ? -1 : 1;
          const fn = [f.analytic.normal[0] * s, f.analytic.normal[1] * s, f.analytic.normal[2] * s];
          const align = fn[0] * targetDir[0] + fn[1] * targetDir[1] + fn[2] * targetDir[2];
          if (align > bestAlign) {
            bestAlign = align;
            face = f;
          }
        }
      }
    }
  }
  if (!face) {
    throw new Error(`project: face "${sel}" not found on body "${resolved.bodyId}"`);
  }
  return {
    profileNode: projectPlanarFaceNode(brep, face, plane, offsetDist, scope, resolved.inWorldSpace, targetRef),
  };
}
