import { tessellateBrep } from '@barocss/cad';
import type { Quat, Vec3 as MutVec3 } from '../internal-types.js';
import { add, cross, dot, inverse, rotate, scale, sub } from '../math.js';
import {
  aabbDistance3D,
  aabbOverlap3D,
  assertFiniteNumber,
  assertNormalizedQuat,
  assertVec3,
  clamp,
  closestPointOnTriangle3D,
  closestPointsSegmentSegment3D,
  closestPointsTriangleTriangle3D,
  composePose,
  engineeringError,
  inverseTransformPoint,
  normalizePose,
  pointInsideClosedMesh,
  transformPoint,
  vec3DistSq,
  vec3Midpoint,
  type Aabb3,
} from './math.js';
import type {
  ClearanceMeshFace,
  ClearancePartInput,
  MotionClearanceInput,
  MotionClearanceResult,
  MotionClearanceStepSummary,
  MotionCollisionDetail,
} from './types.js';

interface PreparedBox {
  readonly kind: 'box';
  readonly halfExtentsMM: MutVec3;
  readonly localOffsetMM: MutVec3;
  readonly localOrientationXYZW: Quat;
}

interface PreparedSphere {
  readonly kind: 'sphere';
  readonly radiusMM: number;
  readonly localOffsetMM: MutVec3;
}

interface PreparedMesh {
  readonly kind: 'mesh';
  readonly vertices: readonly MutVec3[];
  readonly indices: readonly number[];
  readonly triangleFaceIds: readonly (string | null)[];
  readonly localAabb: Aabb3;
}

type PreparedGeometry = PreparedBox | PreparedSphere | PreparedMesh;

interface PreparedPart {
  readonly id: string;
  readonly geometry: PreparedGeometry;
  readonly initialPose: { positionMM: MutVec3; orientationXYZW: Quat };
  readonly localPivotRadiusMM: number;
}

interface WorldBox {
  readonly center: MutVec3;
  readonly orientation: Quat;
  readonly axes: readonly [MutVec3, MutVec3, MutVec3];
  readonly halfExtents: MutVec3;
}

interface PairDistanceResult {
  readonly distanceMM: number;
  readonly contactPointMM: MutVec3;
  readonly faceAId: string | null;
  readonly faceBId: string | null;
}

const BOX_CORNERS: readonly MutVec3[] = [
  [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
  [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
];

const BOX_EDGE_INDICES: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

const BOX_TRIANGLES: readonly (readonly [number, number, number, string])[] = [
  [0, 2, 1, 'box:-z'], [0, 3, 2, 'box:-z'],
  [4, 5, 6, 'box:+z'], [4, 6, 7, 'box:+z'],
  [0, 1, 5, 'box:-y'], [0, 5, 4, 'box:-y'],
  [2, 3, 7, 'box:+y'], [2, 7, 6, 'box:+y'],
  [0, 4, 7, 'box:-x'], [0, 7, 3, 'box:-x'],
  [1, 2, 6, 'box:+x'], [1, 6, 5, 'box:+x'],
];

function computeVerticesAabb(vertices: readonly MutVec3[]): Aabb3 {
  const min: MutVec3 = [Infinity, Infinity, Infinity];
  const max: MutVec3 = [-Infinity, -Infinity, -Infinity];
  for (const v of vertices) {
    for (let axis = 0; axis < 3; axis++) {
      if (v[axis] < min[axis]) min[axis] = v[axis];
      if (v[axis] > max[axis]) max[axis] = v[axis];
    }
  }
  return { min, max };
}

function buildTriangleFaceLookup(triCount: number, faces?: readonly ClearanceMeshFace[]): (string | null)[] {
  const lookup = new Array<string | null>(triCount).fill(null);
  if (faces === undefined) return lookup;
  if (!Array.isArray(faces)) {
    engineeringError('INVALID_CONFIG', 'mesh.faces must be an array');
  }
  for (let i = 0; i < faces.length; i++) {
    const face = faces[i];
    if (!face || typeof face !== 'object' || typeof face.faceId !== 'string') {
      engineeringError('INVALID_CONFIG', `mesh.faces[${i}] must be an object with string faceId`);
    }
    if (
      typeof face.indexOffset !== 'number'
      || !Number.isInteger(face.indexOffset)
      || face.indexOffset < 0
      || typeof face.indexCount !== 'number'
      || !Number.isInteger(face.indexCount)
      || face.indexCount < 0
    ) {
      engineeringError('INVALID_CONFIG', `mesh.faces[${i}] indexOffset and indexCount must be non-negative finite integers`);
    }
    const startTri = Math.max(0, Math.floor(face.indexOffset / 3));
    const countTri = Math.floor(face.indexCount / 3);
    const endTri = Math.min(triCount, startTri + countTri);
    for (let t = startTri; t < endTri; t++) {
      lookup[t] = face.faceId;
    }
  }
  return lookup;
}

function preparePart(raw: ClearancePartInput, index: number): PreparedPart {
  const label = `parts[${index}]`;
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || raw.id.length === 0) {
    engineeringError('INVALID_CONFIG', `${label}.id must be a non-empty string`);
  }
  const initialPose = normalizePose(raw.initialPose, `${label}.initialPose`);
  const g = raw.geometry;
  if (!g || typeof g !== 'object') {
    engineeringError('INVALID_CONFIG', `${label}.geometry is required`);
  }

  if (g.kind === 'box') {
    const halfExtentsMM = assertVec3(g.halfExtentsMM, `${label}.geometry.halfExtentsMM`);
    for (let axis = 0; axis < 3; axis++) {
      if (!(halfExtentsMM[axis] > 0)) {
        engineeringError('INVALID_CONFIG', `${label}.geometry.halfExtentsMM[${axis}] must be positive`);
      }
    }
    const localOffsetMM = g.localOffsetMM !== undefined
      ? assertVec3(g.localOffsetMM, `${label}.geometry.localOffsetMM`)
      : [0, 0, 0] as MutVec3;
    const localOrientationXYZW = g.localOrientationXYZW !== undefined
      ? assertNormalizedQuat(g.localOrientationXYZW, `${label}.geometry.localOrientationXYZW`)
      : [0, 0, 0, 1] as Quat;
    let localPivotRadiusMM = 0;
    for (const [sx, sy, sz] of BOX_CORNERS) {
      const corner = add(
        localOffsetMM,
        rotate(localOrientationXYZW, [sx * halfExtentsMM[0], sy * halfExtentsMM[1], sz * halfExtentsMM[2]]),
      );
      const r = Math.hypot(corner[0], corner[1], corner[2]);
      if (r > localPivotRadiusMM) localPivotRadiusMM = r;
    }
    return {
      id: raw.id,
      initialPose,
      localPivotRadiusMM,
      geometry: { kind: 'box', halfExtentsMM, localOffsetMM, localOrientationXYZW },
    };
  }

  if (g.kind === 'sphere') {
    const radiusMM = assertFiniteNumber(g.radiusMM, `${label}.geometry.radiusMM`, 1e-9, 1e9);
    const localOffsetMM = g.localOffsetMM !== undefined
      ? assertVec3(g.localOffsetMM, `${label}.geometry.localOffsetMM`)
      : [0, 0, 0] as MutVec3;
    return {
      id: raw.id,
      initialPose,
      localPivotRadiusMM: Math.hypot(localOffsetMM[0], localOffsetMM[1], localOffsetMM[2]) + radiusMM,
      geometry: { kind: 'sphere', radiusMM, localOffsetMM },
    };
  }

  if (g.kind === 'mesh') {
    const pos = g.positionsMM;
    const idx = g.indices;
    if (!pos || pos.length < 9 || pos.length % 3 !== 0) {
      engineeringError('INVALID_CONFIG', `${label}.geometry.positionsMM must have a positive multiple of 3 coordinates`);
    }
    if (!idx || idx.length < 3 || idx.length % 3 !== 0) {
      engineeringError('INVALID_CONFIG', `${label}.geometry.indices must have a positive multiple of 3 indices`);
    }
    const vertexCount = pos.length / 3;
    const vertices: MutVec3[] = [];
    let localPivotRadiusMM = 0;
    for (let i = 0; i < pos.length; i += 3) {
      const x = assertFiniteNumber(pos[i], `${label}.positionsMM[${i}]`);
      const y = assertFiniteNumber(pos[i + 1], `${label}.positionsMM[${i + 1}]`);
      const z = assertFiniteNumber(pos[i + 2], `${label}.positionsMM[${i + 2}]`);
      vertices.push([x, y, z]);
      const r = Math.hypot(x, y, z);
      if (r > localPivotRadiusMM) localPivotRadiusMM = r;
    }
    const indices: number[] = [];
    for (let i = 0; i < idx.length; i++) {
      const v = idx[i];
      if (!Number.isInteger(v) || v < 0 || v >= vertexCount) {
        engineeringError('INVALID_CONFIG', `${label}.indices[${i}] is out of range`);
      }
      indices.push(v);
    }
    return {
      id: raw.id,
      initialPose,
      localPivotRadiusMM,
      geometry: {
        kind: 'mesh',
        vertices,
        indices,
        triangleFaceIds: buildTriangleFaceLookup(indices.length / 3, g.faces),
        localAabb: computeVerticesAabb(vertices),
      },
    };
  }

  if (g.kind === 'brep') {
    const mesh = tessellateBrep(g.brep, g.segmentsPerQuarter !== undefined
      ? { segmentsPerQuarter: assertFiniteNumber(g.segmentsPerQuarter, `${label}.segmentsPerQuarter`, 1, 128) }
      : undefined);
    const vertices: MutVec3[] = [];
    let localPivotRadiusMM = 0;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const vx = mesh.positions[i];
      const vy = mesh.positions[i + 1];
      const vz = mesh.positions[i + 2];
      vertices.push([vx, vy, vz]);
      const r = Math.hypot(vx, vy, vz);
      if (r > localPivotRadiusMM) localPivotRadiusMM = r;
    }
    const indices = Array.from(mesh.indices);
    if (vertices.length === 0 || indices.length === 0) {
      engineeringError('INVALID_CONFIG', `${label}.geometry.brep tessellated to an empty mesh`);
    }
    const faces: ClearanceMeshFace[] = mesh.faces.map((f) => ({
      faceId: f.faceId,
      indexOffset: f.indexOffset,
      indexCount: f.indexCount,
    }));
    return {
      id: raw.id,
      initialPose,
      localPivotRadiusMM,
      geometry: {
        kind: 'mesh',
        vertices,
        indices,
        triangleFaceIds: buildTriangleFaceLookup(indices.length / 3, faces),
        localAabb: computeVerticesAabb(vertices),
      },
    };
  }

  engineeringError('INVALID_CONFIG', `${label}.geometry has unsupported kind`);
}

function makeWorldBox(box: PreparedBox, pose: { positionMM: MutVec3; orientationXYZW: Quat }): WorldBox {
  const world = composePose(pose, box.localOffsetMM, box.localOrientationXYZW);
  const axes: [MutVec3, MutVec3, MutVec3] = [
    rotate(world.orientationXYZW, [1, 0, 0]),
    rotate(world.orientationXYZW, [0, 1, 0]),
    rotate(world.orientationXYZW, [0, 0, 1]),
  ];
  return { center: world.positionMM, orientation: world.orientationXYZW, axes, halfExtents: box.halfExtentsMM };
}

function worldBoxAabb(wb: WorldBox): Aabb3 {
  const rx = Math.abs(wb.axes[0][0]) * wb.halfExtents[0] + Math.abs(wb.axes[1][0]) * wb.halfExtents[1] + Math.abs(wb.axes[2][0]) * wb.halfExtents[2];
  const ry = Math.abs(wb.axes[0][1]) * wb.halfExtents[0] + Math.abs(wb.axes[1][1]) * wb.halfExtents[1] + Math.abs(wb.axes[2][1]) * wb.halfExtents[2];
  const rz = Math.abs(wb.axes[0][2]) * wb.halfExtents[0] + Math.abs(wb.axes[1][2]) * wb.halfExtents[1] + Math.abs(wb.axes[2][2]) * wb.halfExtents[2];
  return {
    min: [wb.center[0] - rx, wb.center[1] - ry, wb.center[2] - rz],
    max: [wb.center[0] + rx, wb.center[1] + ry, wb.center[2] + rz],
  };
}

function worldPartAabb(part: PreparedPart, pose: { positionMM: MutVec3; orientationXYZW: Quat }): Aabb3 {
  const g = part.geometry;
  if (g.kind === 'sphere') {
    const center = transformPoint(pose, g.localOffsetMM);
    const r = g.radiusMM;
    return {
      min: [center[0] - r, center[1] - r, center[2] - r],
      max: [center[0] + r, center[1] + r, center[2] + r],
    };
  }
  if (g.kind === 'box') {
    return worldBoxAabb(makeWorldBox(g, pose));
  }
  // Transform local AABB center and half-extents for O(1) broad-phase AABB.
  const lc: MutVec3 = [
    (g.localAabb.min[0] + g.localAabb.max[0]) * 0.5,
    (g.localAabb.min[1] + g.localAabb.max[1]) * 0.5,
    (g.localAabb.min[2] + g.localAabb.max[2]) * 0.5,
  ];
  const lh: MutVec3 = [
    (g.localAabb.max[0] - g.localAabb.min[0]) * 0.5,
    (g.localAabb.max[1] - g.localAabb.min[1]) * 0.5,
    (g.localAabb.max[2] - g.localAabb.min[2]) * 0.5,
  ];
  const wc = transformPoint(pose, lc);
  const ax = rotate(pose.orientationXYZW, [1, 0, 0]);
  const ay = rotate(pose.orientationXYZW, [0, 1, 0]);
  const az = rotate(pose.orientationXYZW, [0, 0, 1]);
  const rx = Math.abs(ax[0]) * lh[0] + Math.abs(ay[0]) * lh[1] + Math.abs(az[0]) * lh[2];
  const ry = Math.abs(ax[1]) * lh[0] + Math.abs(ay[1]) * lh[1] + Math.abs(az[1]) * lh[2];
  const rz = Math.abs(ax[2]) * lh[0] + Math.abs(ay[2]) * lh[1] + Math.abs(az[2]) * lh[2];
  return {
    min: [wc[0] - rx, wc[1] - ry, wc[2] - rz],
    max: [wc[0] + rx, wc[1] + ry, wc[2] + rz],
  };
}

function sphereSphereDistance(
  cA: MutVec3, rA: number, cB: MutVec3, rB: number,
): PairDistanceResult {
  const delta = sub(cB, cA);
  const centerDist = Math.hypot(...delta);
  const distanceMM = centerDist - rA - rB;
  const dir: MutVec3 = centerDist > 1e-12 ? scale(delta, 1 / centerDist) : [1, 0, 0];
  const pA = add(cA, scale(dir, rA));
  const pB = sub(cB, scale(dir, rB));
  return { distanceMM, contactPointMM: vec3Midpoint(pA, pB), faceAId: null, faceBId: null };
}

function closestPointOnWorldBox(wb: WorldBox, point: MutVec3): { point: MutVec3; inside: boolean; minFaceDepth: number; faceId: string } {
  const local = rotate(inverse(wb.orientation), sub(point, wb.center));
  const he = wb.halfExtents;
  const inside = Math.abs(local[0]) <= he[0] && Math.abs(local[1]) <= he[1] && Math.abs(local[2]) <= he[2];
  if (!inside) {
    const clamped: MutVec3 = [
      clamp(local[0], -he[0], he[0]),
      clamp(local[1], -he[1], he[1]),
      clamp(local[2], -he[2], he[2]),
    ];
    let bestAxis = 0;
    let bestOverflow = -1;
    for (let axis = 0; axis < 3; axis++) {
      const over = Math.abs(local[axis]) - he[axis];
      if (over > bestOverflow) { bestOverflow = over; bestAxis = axis; }
    }
    const axisName = bestAxis === 0 ? 'x' : bestAxis === 1 ? 'y' : 'z';
    const faceId = `box:${local[bestAxis] >= 0 ? '+' : '-'}${axisName}`;
    return {
      point: add(wb.center, rotate(wb.orientation, clamped)),
      inside: false,
      minFaceDepth: 0,
      faceId,
    };
  }

  let bestAxis = 0;
  let bestSign = 1;
  let minDepth = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    for (const sign of [-1, 1]) {
      const depth = he[axis] - sign * local[axis];
      if (depth < minDepth) { minDepth = depth; bestAxis = axis; bestSign = sign; }
    }
  }
  const onFace: MutVec3 = [local[0], local[1], local[2]];
  onFace[bestAxis] = bestSign * he[bestAxis];
  const axisName = bestAxis === 0 ? 'x' : bestAxis === 1 ? 'y' : 'z';
  return {
    point: add(wb.center, rotate(wb.orientation, onFace)),
    inside: true,
    minFaceDepth: minDepth,
    faceId: `box:${bestSign > 0 ? '+' : '-'}${axisName}`,
  };
}

function sphereBoxDistance(cS: MutVec3, rS: number, wb: WorldBox): PairDistanceResult {
  const closest = closestPointOnWorldBox(wb, cS);
  if (closest.inside) {
    return {
      distanceMM: -(rS + closest.minFaceDepth),
      contactPointMM: closest.point,
      faceAId: null,
      faceBId: closest.faceId,
    };
  }
  const delta = sub(closest.point, cS);
  const d = Math.hypot(...delta);
  const distanceMM = d - rS;
  const dir: MutVec3 = d > 1e-12 ? scale(delta, 1 / d) : [1, 0, 0];
  const onSphere = add(cS, scale(dir, rS));
  return {
    distanceMM,
    contactPointMM: vec3Midpoint(onSphere, closest.point),
    faceAId: null,
    faceBId: closest.faceId,
  };
}

function worldBoxCorners(wb: WorldBox): MutVec3[] {
  return BOX_CORNERS.map(([sx, sy, sz]) =>
    add(
      wb.center,
      add(
        scale(wb.axes[0], sx * wb.halfExtents[0]),
        add(scale(wb.axes[1], sy * wb.halfExtents[1]), scale(wb.axes[2], sz * wb.halfExtents[2])),
      ),
    ),
  );
}

function worldBoxSupport(wb: WorldBox, direction: MutVec3): MutVec3 {
  let out: MutVec3 = [...wb.center];
  for (let i = 0; i < 3; i++) {
    const p = dot(wb.axes[i], direction);
    const offset = Math.abs(p) <= 1e-12 ? 0 : p > 0 ? wb.halfExtents[i] : -wb.halfExtents[i];
    out = add(out, scale(wb.axes[i], offset));
  }
  return out;
}

function boxBoxDistance(a: WorldBox, b: WorldBox): PairDistanceResult {
  // 1. SAT overlap check across 15 axes (3 of A, 3 of B, 9 cross products).
  const delta = sub(b.center, a.center);
  let bestOverlap = Infinity;
  let bestAxis: MutVec3 = [1, 0, 0];
  let separated = false;

  const testAxis = (raw: MutVec3): void => {
    const len = Math.hypot(...raw);
    if (len < 1e-12) return;
    const axis = scale(raw, 1 / len);
    const rA =
      a.halfExtents[0] * Math.abs(dot(a.axes[0], axis)) +
      a.halfExtents[1] * Math.abs(dot(a.axes[1], axis)) +
      a.halfExtents[2] * Math.abs(dot(a.axes[2], axis));
    const rB =
      b.halfExtents[0] * Math.abs(dot(b.axes[0], axis)) +
      b.halfExtents[1] * Math.abs(dot(b.axes[1], axis)) +
      b.halfExtents[2] * Math.abs(dot(b.axes[2], axis));
    const signed = dot(delta, axis);
    const overlap = rA + rB - Math.abs(signed);
    if (overlap < 0) {
      separated = true;
      return;
    }
    if (overlap < bestOverlap) {
      bestOverlap = overlap;
      bestAxis = signed < 0 ? scale(axis, -1) : axis;
    }
  };

  for (const ax of a.axes) { testAxis(ax); if (separated) break; }
  if (!separated) for (const bx of b.axes) { testAxis(bx); if (separated) break; }
  if (!separated) {
    outer: for (const ax of a.axes) {
      for (const bx of b.axes) {
        testAxis(cross(ax, bx));
        if (separated) break outer;
      }
    }
  }

  if (!separated) {
    const pA = worldBoxSupport(a, bestAxis);
    const pB = worldBoxSupport(b, scale(bestAxis, -1));
    return {
      distanceMM: -bestOverlap,
      contactPointMM: vec3Midpoint(pA, pB),
      faceAId: closestPointOnWorldBox(a, pB).faceId,
      faceBId: closestPointOnWorldBox(b, pA).faceId,
    };
  }

  // 2. Separated: exact Euclidean distance via vertex-to-box (16) and edge-to-edge (144).
  const cornersA = worldBoxCorners(a);
  const cornersB = worldBoxCorners(b);
  let bestDistSq = Infinity;
  let bestA: MutVec3 = cornersA[0];
  let bestB: MutVec3 = cornersB[0];
  let bestFaceA: string | null = null;
  let bestFaceB: string | null = null;

  for (const vA of cornersA) {
    const qB = closestPointOnWorldBox(b, vA);
    const dSq = vec3DistSq(vA, qB.point);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestA = vA;
      bestB = qB.point;
      bestFaceA = closestPointOnWorldBox(a, qB.point).faceId;
      bestFaceB = qB.faceId;
    }
  }
  for (const vB of cornersB) {
    const qA = closestPointOnWorldBox(a, vB);
    const dSq = vec3DistSq(qA.point, vB);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestA = qA.point;
      bestB = vB;
      bestFaceA = qA.faceId;
      bestFaceB = closestPointOnWorldBox(b, qA.point).faceId;
    }
  }
  for (const [i0, i1] of BOX_EDGE_INDICES) {
    const p1 = cornersA[i0], q1 = cornersA[i1];
    for (const [j0, j1] of BOX_EDGE_INDICES) {
      const seg = closestPointsSegmentSegment3D(p1, q1, cornersB[j0], cornersB[j1]);
      if (seg.distanceSq < bestDistSq) {
        bestDistSq = seg.distanceSq;
        bestA = seg.pointA;
        bestB = seg.pointB;
        bestFaceA = closestPointOnWorldBox(a, seg.pointB).faceId;
        bestFaceB = closestPointOnWorldBox(b, seg.pointA).faceId;
      }
    }
  }

  return {
    distanceMM: Math.sqrt(bestDistSq),
    contactPointMM: vec3Midpoint(bestA, bestB),
    faceAId: bestFaceA,
    faceBId: bestFaceB,
  };
}

interface WorldMeshView {
  readonly vertices: readonly MutVec3[];
  readonly indices: readonly number[];
  readonly triangleFaceIds: readonly (string | null)[];
  readonly triangleAabbs: readonly Aabb3[];
}

function buildWorldMeshFromPrepared(mesh: PreparedMesh, pose: { positionMM: MutVec3; orientationXYZW: Quat }): WorldMeshView {
  const vertices = mesh.vertices.map((v) => transformPoint(pose, v));
  const triCount = mesh.indices.length / 3;
  const triangleAabbs: Aabb3[] = new Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const a = vertices[mesh.indices[t * 3]];
    const b = vertices[mesh.indices[t * 3 + 1]];
    const c = vertices[mesh.indices[t * 3 + 2]];
    triangleAabbs[t] = {
      min: [Math.min(a[0], b[0], c[0]), Math.min(a[1], b[1], c[1]), Math.min(a[2], b[2], c[2])],
      max: [Math.max(a[0], b[0], c[0]), Math.max(a[1], b[1], c[1]), Math.max(a[2], b[2], c[2])],
    };
  }
  return { vertices, indices: mesh.indices, triangleFaceIds: mesh.triangleFaceIds, triangleAabbs };
}

function buildWorldMeshFromBox(wb: WorldBox): WorldMeshView {
  const vertices = worldBoxCorners(wb);
  const indices: number[] = [];
  const triangleFaceIds: string[] = [];
  const triangleAabbs: Aabb3[] = [];
  for (const [i0, i1, i2, faceId] of BOX_TRIANGLES) {
    indices.push(i0, i1, i2);
    triangleFaceIds.push(faceId);
    const a = vertices[i0], b = vertices[i1], c = vertices[i2];
    triangleAabbs.push({
      min: [Math.min(a[0], b[0], c[0]), Math.min(a[1], b[1], c[1]), Math.min(a[2], b[2], c[2])],
      max: [Math.max(a[0], b[0], c[0]), Math.max(a[1], b[1], c[1]), Math.max(a[2], b[2], c[2])],
    });
  }
  return { vertices, indices, triangleFaceIds, triangleAabbs };
}

function sphereMeshDistance(
  cS: MutVec3, rS: number, mesh: PreparedMesh, meshPose: { positionMM: MutVec3; orientationXYZW: Quat },
): PairDistanceResult {
  // Work in mesh local frame to avoid transforming mesh vertices.
  const localCenter = inverseTransformPoint(meshPose, cS);
  const triCount = mesh.indices.length / 3;
  let bestDistSq = Infinity;
  let bestPointLocal: MutVec3 = mesh.vertices[0];
  let bestFaceId: string | null = null;

  for (let t = 0; t < triCount; t++) {
    const a = mesh.vertices[mesh.indices[t * 3]];
    const b = mesh.vertices[mesh.indices[t * 3 + 1]];
    const c = mesh.vertices[mesh.indices[t * 3 + 2]];
    const q = closestPointOnTriangle3D(localCenter, a, b, c);
    const dSq = vec3DistSq(localCenter, q);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestPointLocal = q;
      bestFaceId = mesh.triangleFaceIds[t];
    }
  }

  const boundaryDist = Math.sqrt(bestDistSq);
  const inside = pointInsideClosedMesh(localCenter, mesh.vertices, mesh.indices);
  const signedDistMM = inside ? -(rS + boundaryDist) : boundaryDist - rS;
  const bestPointWorld = transformPoint(meshPose, bestPointLocal);
  const delta = sub(bestPointWorld, cS);
  const d = Math.hypot(...delta);
  const contactPointMM = inside || d <= 1e-12
    ? bestPointWorld
    : vec3Midpoint(add(cS, scale(delta, rS / d)), bestPointWorld);

  return { distanceMM: signedDistMM, contactPointMM, faceAId: null, faceBId: bestFaceId };
}

function pushUniqueAxis(axes: MutVec3[], v: MutVec3, maxAxes: number): void {
  if (axes.length >= maxAxes) return;
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-9)) return;
  const nx = v[0] / len;
  const ny = v[1] / len;
  const nz = v[2] / len;
  for (let i = 0; i < axes.length; i++) {
    const a = axes[i];
    if (Math.abs(a[0] * nx + a[1] * ny + a[2] * nz) > 1 - 1e-6) return;
  }
  axes.push([nx, ny, nz]);
}

function collectMeshAxes(mesh: WorldMeshView, maxFaceAxes: number, maxEdgeDirs: number): {
  readonly faceNormals: MutVec3[];
  readonly edgeDirs: MutVec3[];
} {
  const faceNormals: MutVec3[] = [];
  const edgeDirs: MutVec3[] = [];
  const triCount = mesh.indices.length / 3;
  for (let t = 0; t < triCount; t++) {
    const v0 = mesh.vertices[mesh.indices[t * 3]];
    const v1 = mesh.vertices[mesh.indices[t * 3 + 1]];
    const v2 = mesh.vertices[mesh.indices[t * 3 + 2]];
    const e1 = sub(v1, v0);
    const e2 = sub(v2, v0);
    pushUniqueAxis(faceNormals, cross(e1, e2), maxFaceAxes);
    if (edgeDirs.length < maxEdgeDirs) {
      pushUniqueAxis(edgeDirs, e1, maxEdgeDirs);
      pushUniqueAxis(edgeDirs, e2, maxEdgeDirs);
      pushUniqueAxis(edgeDirs, sub(v2, v1), maxEdgeDirs);
    }
  }
  return { faceNormals, edgeDirs };
}

function computeMeshMeshPenetrationDepth(a: WorldMeshView, b: WorldMeshView): number {
  const axesA = collectMeshAxes(a, 64, 24);
  const axesB = collectMeshAxes(b, 64, 24);
  const candidateAxes: MutVec3[] = [];
  for (const n of axesA.faceNormals) pushUniqueAxis(candidateAxes, n, 128);
  for (const n of axesB.faceNormals) pushUniqueAxis(candidateAxes, n, 192);
  for (const ea of axesA.edgeDirs) {
    for (const eb of axesB.edgeDirs) {
      pushUniqueAxis(candidateAxes, cross(ea, eb), 256);
    }
  }
  if (candidateAxes.length === 0) return 0;

  let minOverlap = Infinity;
  for (const axis of candidateAxes) {
    let minA = Infinity;
    let maxA = -Infinity;
    for (let i = 0; i < a.vertices.length; i++) {
      const p = dot(a.vertices[i], axis);
      if (p < minA) minA = p;
      if (p > maxA) maxA = p;
    }
    let minB = Infinity;
    let maxB = -Infinity;
    for (let i = 0; i < b.vertices.length; i++) {
      const p = dot(b.vertices[i], axis);
      if (p < minB) minB = p;
      if (p > maxB) maxB = p;
    }
    const overlap = Math.min(maxA, maxB) - Math.max(minA, minB);
    if (overlap < minOverlap) minOverlap = overlap;
  }
  return Number.isFinite(minOverlap) && minOverlap > 0 ? minOverlap : 0;
}

function meshMeshDistance(a: WorldMeshView, b: WorldMeshView, aabbA: Aabb3, aabbB: Aabb3): PairDistanceResult {
  const triCountA = a.indices.length / 3;
  const triCountB = b.indices.length / 3;
  let bestDist = Infinity;
  let bestPointA: MutVec3 = a.vertices[0];
  let bestPointB: MutVec3 = b.vertices[0];
  let bestFaceA: string | null = a.triangleFaceIds[0] ?? null;
  let bestFaceB: string | null = b.triangleFaceIds[0] ?? null;

  for (let ta = 0; ta < triCountA; ta++) {
    const boxA = a.triangleAabbs[ta];
    const a0 = a.vertices[a.indices[ta * 3]];
    const a1 = a.vertices[a.indices[ta * 3 + 1]];
    const a2 = a.vertices[a.indices[ta * 3 + 2]];
    for (let tb = 0; tb < triCountB; tb++) {
      if (aabbDistance3D(boxA, b.triangleAabbs[tb]) >= bestDist) continue;
      const b0 = b.vertices[b.indices[tb * 3]];
      const b1 = b.vertices[b.indices[tb * 3 + 1]];
      const b2 = b.vertices[b.indices[tb * 3 + 2]];
      const res = closestPointsTriangleTriangle3D(a0, a1, a2, b0, b1, b2);
      if (res.intersecting) {
        const depth = computeMeshMeshPenetrationDepth(a, b);
        return {
          distanceMM: depth > 1e-9 ? -depth : 0,
          contactPointMM: res.pointA,
          faceAId: a.triangleFaceIds[ta],
          faceBId: b.triangleFaceIds[tb],
        };
      }
      if (res.distance < bestDist) {
        bestDist = res.distance;
        bestPointA = res.pointA;
        bestPointB = res.pointB;
        bestFaceA = a.triangleFaceIds[ta];
        bestFaceB = b.triangleFaceIds[tb];
      }
    }
  }

  // Handle strict containment (one solid mesh completely enclosed inside the other without boundary crossing).
  if (aabbOverlap3D(aabbA, aabbB, 1e-6)) {
    const probeA = a.vertices[a.indices[0]];
    const probeB = b.vertices[b.indices[0]];
    if (pointInsideClosedMesh(probeA, b.vertices, b.indices) ||
        pointInsideClosedMesh(probeB, a.vertices, a.indices)) {
      return {
        distanceMM: -Math.max(bestDist, 1e-6),
        contactPointMM: vec3Midpoint(bestPointA, bestPointB),
        faceAId: bestFaceA,
        faceBId: bestFaceB,
      };
    }
  }

  return {
    distanceMM: bestDist,
    contactPointMM: vec3Midpoint(bestPointA, bestPointB),
    faceAId: bestFaceA,
    faceBId: bestFaceB,
  };
}

function evaluatePairNarrowPhase(
  partA: PreparedPart,
  poseA: { positionMM: MutVec3; orientationXYZW: Quat },
  aabbA: Aabb3,
  partB: PreparedPart,
  poseB: { positionMM: MutVec3; orientationXYZW: Quat },
  aabbB: Aabb3,
  meshCache: Map<string, WorldMeshView>,
): PairDistanceResult {
  const gA = partA.geometry;
  const gB = partB.geometry;

  if (gA.kind === 'sphere' && gB.kind === 'sphere') {
    return sphereSphereDistance(
      transformPoint(poseA, gA.localOffsetMM), gA.radiusMM,
      transformPoint(poseB, gB.localOffsetMM), gB.radiusMM,
    );
  }
  if (gA.kind === 'sphere' && gB.kind === 'box') {
    return sphereBoxDistance(transformPoint(poseA, gA.localOffsetMM), gA.radiusMM, makeWorldBox(gB, poseB));
  }
  if (gA.kind === 'box' && gB.kind === 'sphere') {
    const res = sphereBoxDistance(transformPoint(poseB, gB.localOffsetMM), gB.radiusMM, makeWorldBox(gA, poseA));
    return { distanceMM: res.distanceMM, contactPointMM: res.contactPointMM, faceAId: res.faceBId, faceBId: res.faceAId };
  }
  if (gA.kind === 'box' && gB.kind === 'box') {
    return boxBoxDistance(makeWorldBox(gA, poseA), makeWorldBox(gB, poseB));
  }
  if (gA.kind === 'sphere' && gB.kind === 'mesh') {
    return sphereMeshDistance(transformPoint(poseA, gA.localOffsetMM), gA.radiusMM, gB, poseB);
  }
  if (gA.kind === 'mesh' && gB.kind === 'sphere') {
    const res = sphereMeshDistance(transformPoint(poseB, gB.localOffsetMM), gB.radiusMM, gA, poseA);
    return { distanceMM: res.distanceMM, contactPointMM: res.contactPointMM, faceAId: res.faceBId, faceBId: res.faceAId };
  }

  const getWorldMesh = (part: PreparedPart, pose: { positionMM: MutVec3; orientationXYZW: Quat }): WorldMeshView => {
    const cached = meshCache.get(part.id);
    if (cached) return cached;
    const built = part.geometry.kind === 'mesh'
      ? buildWorldMeshFromPrepared(part.geometry, pose)
      : buildWorldMeshFromBox(makeWorldBox(part.geometry as PreparedBox, pose));
    meshCache.set(part.id, built);
    return built;
  };

  return meshMeshDistance(getWorldMesh(partA, poseA), getWorldMesh(partB, poseB), aabbA, aabbB);
}

function slerpQuat(q0: Quat, q1: Quat, u: number): Quat {
  let dotQ = q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2] + q0[3] * q1[3];
  let x1 = q1[0], y1 = q1[1], z1 = q1[2], w1 = q1[3];
  if (dotQ < 0) {
    dotQ = -dotQ;
    x1 = -x1; y1 = -y1; z1 = -z1; w1 = -w1;
  }
  if (dotQ > 0.999995) {
    const rx = q0[0] + u * (x1 - q0[0]);
    const ry = q0[1] + u * (y1 - q0[1]);
    const rz = q0[2] + u * (z1 - q0[2]);
    const rw = q0[3] + u * (w1 - q0[3]);
    const invLen = 1 / Math.hypot(rx, ry, rz, rw);
    return [rx * invLen, ry * invLen, rz * invLen, rw * invLen];
  }
  const theta0 = Math.acos(clamp(dotQ, -1, 1));
  const sinTheta0 = Math.sin(theta0);
  const s0 = Math.sin((1 - u) * theta0) / sinTheta0;
  const s1 = Math.sin(u * theta0) / sinTheta0;
  return [
    s0 * q0[0] + s1 * x1,
    s0 * q0[1] + s1 * y1,
    s0 * q0[2] + s1 * z1,
    s0 * q0[3] + s1 * w1,
  ];
}

function quatAngleRad(q0: Quat, q1: Quat): number {
  const d = Math.abs(q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2] + q0[3] * q1[3]);
  return 2 * Math.acos(clamp(d, 0, 1));
}

function interpolatePose(
  p0: { positionMM: MutVec3; orientationXYZW: Quat },
  p1: { positionMM: MutVec3; orientationXYZW: Quat },
  u: number,
): { positionMM: MutVec3; orientationXYZW: Quat } {
  return {
    positionMM: [
      p0.positionMM[0] + u * (p1.positionMM[0] - p0.positionMM[0]),
      p0.positionMM[1] + u * (p1.positionMM[1] - p0.positionMM[1]),
      p0.positionMM[2] + u * (p1.positionMM[2] - p0.positionMM[2]),
    ],
    orientationXYZW: slerpQuat(p0.orientationXYZW, p1.orientationXYZW, u),
  };
}

function sweptPartAabb(
  p0: MutVec3,
  p1: MutVec3,
  a0: Aabb3,
  a1: Aabb3,
  pivotRadiusMM: number,
  rotAngleRad: number,
): Aabb3 {
  if (rotAngleRad <= 1e-9) {
    return {
      min: [
        Math.min(a0.min[0], a1.min[0]),
        Math.min(a0.min[1], a1.min[1]),
        Math.min(a0.min[2], a1.min[2]),
      ],
      max: [
        Math.max(a0.max[0], a1.max[0]),
        Math.max(a0.max[1], a1.max[1]),
        Math.max(a0.max[2], a1.max[2]),
      ],
    };
  }
  // Exact conservative bound: intersection of swept pivot-radius sphere and endpoint union padded by max chord error.
  const pad = 2 * pivotRadiusMM * Math.sin(Math.min(Math.PI, rotAngleRad) * 0.25);
  return {
    min: [
      Math.max(Math.min(p0[0], p1[0]) - pivotRadiusMM, Math.min(a0.min[0], a1.min[0]) - pad),
      Math.max(Math.min(p0[1], p1[1]) - pivotRadiusMM, Math.min(a0.min[1], a1.min[1]) - pad),
      Math.max(Math.min(p0[2], p1[2]) - pivotRadiusMM, Math.min(a0.min[2], a1.min[2]) - pad),
    ],
    max: [
      Math.min(Math.max(p0[0], p1[0]) + pivotRadiusMM, Math.max(a0.max[0], a1.max[0]) + pad),
      Math.min(Math.max(p0[1], p1[1]) + pivotRadiusMM, Math.max(a0.max[1], a1.max[1]) + pad),
      Math.min(Math.max(p0[2], p1[2]) + pivotRadiusMM, Math.max(a0.max[2], a1.max[2]) + pad),
    ],
  };
}

function aabbMinExtent(a: Aabb3): number {
  return Math.min(a.max[0] - a.min[0], a.max[1] - a.min[1], a.max[2] - a.min[2]);
}

/**
 * Evaluate minimum clearance and collision events across sampled rigid/articulated motion steps.
 * Uses AABB broad-phase pruning followed by exact sphere/box/mesh/B-Rep narrow-phase distance verification.
 */
export function checkMotionClearance(input: MotionClearanceInput): MotionClearanceResult {
  if (!input || typeof input !== 'object') {
    engineeringError('INVALID_CONFIG', 'checkMotionClearance input must be an object');
  }
  if (!Array.isArray(input.parts) || input.parts.length === 0) {
    engineeringError('INVALID_CONFIG', 'parts must be a non-empty array');
  }
  if (!Array.isArray(input.steps) || input.steps.length === 0) {
    engineeringError('INVALID_CONFIG', 'steps must be a non-empty array');
  }

  const collisionToleranceMM = input.collisionToleranceMM !== undefined
    ? assertFiniteNumber(input.collisionToleranceMM, 'collisionToleranceMM', 0, 1e6)
    : 1e-6;
  const stopOnFirstCollision = input.stopOnFirstCollision ?? false;

  const seenIds = new Set<string>();
  const preparedParts = input.parts.map((p, idx) => {
    const prepared = preparePart(p, idx);
    if (seenIds.has(prepared.id)) {
      engineeringError('INVALID_CONFIG', `duplicate part id: ${prepared.id}`);
    }
    seenIds.add(prepared.id);
    return prepared;
  });

  const ignored = new Set<string>();
  if (input.ignorePairs !== undefined) {
    if (!Array.isArray(input.ignorePairs)) {
      engineeringError('INVALID_CONFIG', 'ignorePairs must be an array');
    }
    for (const pair of input.ignorePairs) {
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') {
        engineeringError('INVALID_CONFIG', 'ignorePairs entries must be [partAId, partBId] string tuples');
      }
      const key = pair[0] < pair[1] ? `${pair[0]}\u0000${pair[1]}` : `${pair[1]}\u0000${pair[0]}`;
      ignored.add(key);
    }
  }

  const eligiblePairs: Array<[number, number]> = [];
  for (let i = 0; i < preparedParts.length; i++) {
    for (let j = i + 1; j < preparedParts.length; j++) {
      const idA = preparedParts[i].id;
      const idB = preparedParts[j].id;
      const key = idA < idB ? `${idA}\u0000${idB}` : `${idB}\u0000${idA}`;
      if (!ignored.has(key)) eligiblePairs.push([i, j]);
    }
  }

  let globalMinClearanceMM = Infinity;
  let globalMinStepIndex: number | null = null;
  let globalMinTime: number | null = null;
  let globalMinPair: readonly [string, string] | null = null;
  let globalMinPointMM: MutVec3 | null = null;
  let globalMinFaces: readonly [string | null, string | null] | null = null;
  let firstCollision: MotionCollisionDetail | null = null;

  let broadPhasePairsTested = 0;
  let narrowPhasePairsEvaluated = 0;
  const stepSummaries: MotionClearanceStepSummary[] = [];

  let prevPoses: Array<{ positionMM: MutVec3; orientationXYZW: Quat }> | null = null;
  let prevAabbs: Aabb3[] | null = null;
  let prevT = 0;

  for (let stepIndex = 0; stepIndex < input.steps.length; stepIndex++) {
    const step = input.steps[stepIndex];
    if (!step || typeof step !== 'object') {
      engineeringError('INVALID_CONFIG', `steps[${stepIndex}] must be an object`);
    }
    const t = assertFiniteNumber(step.t, `steps[${stepIndex}].t`);
    const posesMap = step.poses !== undefined ? step.poses : {};
    if (typeof posesMap !== 'object' || posesMap === null || Array.isArray(posesMap)) {
      engineeringError('INVALID_CONFIG', `steps[${stepIndex}].poses must be an object`);
    }

    const stepPoses = preparedParts.map((part) => {
      const rawPose = Object.hasOwn(posesMap, part.id) ? posesMap[part.id] : undefined;
      return rawPose !== undefined ? normalizePose(rawPose, `steps[${stepIndex}].poses[${part.id}]`) : part.initialPose;
    });
    const stepAabbs = preparedParts.map((part, idx) => worldPartAabb(part, stepPoses[idx]));
    const meshCache = new Map<string, WorldMeshView>();

    let stepMinClearanceMM = Infinity;
    let stepMinTime = t;
    let stepClosestPair: readonly [string, string] | null = null;
    let stepContactPointMM: MutVec3 | null = null;
    let stepFaceAId: string | null = null;
    let stepFaceBId: string | null = null;
    let stepCollides = false;

    // Sort candidate pairs by AABB lower bound so broad-phase pruning cuts distant pairs aggressively.
    const candidates = eligiblePairs.map(([i, j]) => {
      broadPhasePairsTested++;
      return { i, j, lb: aabbDistance3D(stepAabbs[i], stepAabbs[j]) };
    });
    candidates.sort((a, b) => a.lb - b.lb);

    for (const { i, j, lb } of candidates) {
      // Exact Euclidean distance >= AABB distance. Skip narrow-phase when pair cannot beat step minimum or collide.
      if (lb > collisionToleranceMM && lb >= stepMinClearanceMM) {
        continue;
      }
      narrowPhasePairsEvaluated++;
      const res = evaluatePairNarrowPhase(
        preparedParts[i], stepPoses[i], stepAabbs[i],
        preparedParts[j], stepPoses[j], stepAabbs[j],
        meshCache,
      );
      const pair: readonly [string, string] = [preparedParts[i].id, preparedParts[j].id];

      if (res.distanceMM < stepMinClearanceMM) {
        stepMinClearanceMM = res.distanceMM;
        stepMinTime = t;
        stepClosestPair = pair;
        stepContactPointMM = res.contactPointMM;
        stepFaceAId = res.faceAId;
        stepFaceBId = res.faceBId;
      }

      if (res.distanceMM <= collisionToleranceMM) {
        stepCollides = true;
        if (!firstCollision) {
          firstCollision = {
            stepIndex,
            t,
            pair,
            clearanceMM: res.distanceMM,
            contactPointMM: res.contactPointMM,
            faceAId: res.faceAId,
            faceBId: res.faceBId,
          };
        }
      }
    }

    // Continuous inter-step swept collision / clearance check to prevent discrete keyframe tunneling
    if (prevPoses !== null && prevAabbs !== null) {
      const partRotAngles = preparedParts.map((_, idx) =>
        quatAngleRad(prevPoses![idx].orientationXYZW, stepPoses[idx].orientationXYZW),
      );
      const sweptAabbs = preparedParts.map((part, idx) =>
        sweptPartAabb(
          prevPoses![idx].positionMM,
          stepPoses[idx].positionMM,
          prevAabbs![idx],
          stepAabbs[idx],
          part.localPivotRadiusMM,
          partRotAngles[idx],
        ),
      );

      for (const [i, j] of eligiblePairs) {
        const dPosI = sub(stepPoses[i].positionMM, prevPoses[i].positionMM);
        const dPosJ = sub(stepPoses[j].positionMM, prevPoses[j].positionMM);
        const relTrans = Math.hypot(dPosI[0] - dPosJ[0], dPosI[1] - dPosJ[1], dPosI[2] - dPosJ[2]);
        const relRotDisp =
          preparedParts[i].localPivotRadiusMM * partRotAngles[i] +
          preparedParts[j].localPivotRadiusMM * partRotAngles[j];
        const relDisp = relTrans + relRotDisp;
        if (relDisp <= 1e-9) continue;

        const sweptLb = aabbDistance3D(sweptAabbs[i], sweptAabbs[j]);
        if (sweptLb > collisionToleranceMM && sweptLb >= stepMinClearanceMM && sweptLb >= globalMinClearanceMM) {
          continue;
        }

        const minChar = Math.max(1e-3, Math.min(aabbMinExtent(stepAabbs[i]), aabbMinExtent(stepAabbs[j])));
        const subSteps = Math.max(4, Math.min(512, Math.ceil((2 * relDisp) / minChar)));
        const pair: readonly [string, string] = [preparedParts[i].id, preparedParts[j].id];

        const evalAtU = (u: number): PairDistanceResult | null => {
          broadPhasePairsTested++;
          const subPoseI = interpolatePose(prevPoses![i], stepPoses[i], u);
          const subPoseJ = interpolatePose(prevPoses![j], stepPoses[j], u);
          const subAabbI = worldPartAabb(preparedParts[i], subPoseI);
          const subAabbJ = worldPartAabb(preparedParts[j], subPoseJ);
          const subLb = aabbDistance3D(subAabbI, subAabbJ);
          if (subLb > collisionToleranceMM && subLb >= stepMinClearanceMM) {
            return null;
          }
          narrowPhasePairsEvaluated++;
          const subMeshCache = new Map<string, WorldMeshView>();
          return evaluatePairNarrowPhase(
            preparedParts[i], subPoseI, subAabbI,
            preparedParts[j], subPoseJ, subAabbJ,
            subMeshCache,
          );
        };

        const recordSubSample = (u: number, subRes: PairDistanceResult): void => {
          const subT = prevT + u * (t - prevT);
          if (subRes.distanceMM < stepMinClearanceMM) {
            stepMinClearanceMM = subRes.distanceMM;
            stepMinTime = subT;
            stepClosestPair = pair;
            stepContactPointMM = subRes.contactPointMM;
            stepFaceAId = subRes.faceAId;
            stepFaceBId = subRes.faceBId;
          }
          if (subRes.distanceMM <= collisionToleranceMM) {
            stepCollides = true;
            if (!firstCollision || subT < firstCollision.t) {
              firstCollision = {
                stepIndex,
                t: subT,
                pair,
                clearanceMM: subRes.distanceMM,
                contactPointMM: subRes.contactPointMM,
                faceAId: subRes.faceAId,
                faceBId: subRes.faceBId,
              };
            }
          }
        };

        let bestPairU = -1;
        let bestPairDist = Infinity;
        let prevSampleDist = Infinity;
        let hasInteriorDip = false;
        const endMinLb = Math.min(
          aabbDistance3D(prevAabbs[i], prevAabbs[j]),
          aabbDistance3D(stepAabbs[i], stepAabbs[j]),
        );
        for (let k = 1; k < subSteps; k++) {
          const u = k / subSteps;
          const subRes = evalAtU(u);
          if (!subRes) {
            prevSampleDist = Infinity;
            continue;
          }
          recordSubSample(u, subRes);
          if (subRes.distanceMM < bestPairDist) {
            bestPairDist = subRes.distanceMM;
            bestPairU = u;
          }
          if (subRes.distanceMM < endMinLb - 1e-6 || (prevSampleDist < Infinity && subRes.distanceMM > prevSampleDist + 1e-9)) {
            hasInteriorDip = true;
          }
          prevSampleDist = subRes.distanceMM;
        }

        // Golden-section local refinement only when an interior local minimum exists (avoids redundant work on monotonic steps).
        if (
          bestPairU >= 0 &&
          hasInteriorDip &&
          (bestPairDist <= stepMinClearanceMM + 1e-6 || bestPairDist <= collisionToleranceMM)
        ) {
          const du = 1 / subSteps;
          let lo = Math.max(0, bestPairU - du);
          let hi = Math.min(1, bestPairU + du);
          const phi = 0.6180339887498949;
          let cU = hi - phi * (hi - lo);
          let dU = lo + phi * (hi - lo);
          let fC = evalAtU(cU);
          let fD = evalAtU(dU);
          if (fC) recordSubSample(cU, fC);
          if (fD) recordSubSample(dU, fD);
          for (let iter = 0; iter < 12; iter++) {
            const vC = fC ? fC.distanceMM : Infinity;
            const vD = fD ? fD.distanceMM : Infinity;
            if (vC <= vD) {
              hi = dU;
              dU = cU;
              fD = fC;
              cU = hi - phi * (hi - lo);
              fC = evalAtU(cU);
              if (fC) recordSubSample(cU, fC);
            } else {
              lo = cU;
              cU = dU;
              fC = fD;
              dU = lo + phi * (hi - lo);
              fD = evalAtU(dU);
              if (fD) recordSubSample(dU, fD);
            }
          }
        }
      }
    }

    prevPoses = stepPoses;
    prevAabbs = stepAabbs;
    prevT = t;

    if (stepMinClearanceMM < globalMinClearanceMM) {
      globalMinClearanceMM = stepMinClearanceMM;
      globalMinStepIndex = stepIndex;
      globalMinTime = stepMinTime;
      globalMinPair = stepClosestPair;
      globalMinPointMM = stepContactPointMM;
      globalMinFaces = stepClosestPair ? [stepFaceAId, stepFaceBId] : null;
    }

    stepSummaries.push({
      stepIndex,
      t,
      minClearanceMM: stepMinClearanceMM,
      collides: stepCollides,
      closestPair: stepClosestPair,
      contactPointMM: stepContactPointMM,
      faceAId: stepFaceAId,
      faceBId: stepFaceBId,
    });

    if (stopOnFirstCollision && firstCollision) {
      break;
    }
  }

  return {
    collides: firstCollision !== null,
    minClearanceMM: globalMinClearanceMM,
    minClearanceStepIndex: globalMinStepIndex,
    minClearanceTime: globalMinTime,
    minClearancePair: globalMinPair,
    minClearancePointMM: globalMinPointMM,
    minClearanceFaces: globalMinFaces,
    firstCollision,
    stepSummaries,
    stats: {
      stepsEvaluated: stepSummaries.length,
      broadPhasePairsTested,
      narrowPhasePairsEvaluated,
    },
  };
}
