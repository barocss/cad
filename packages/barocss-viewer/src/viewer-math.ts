import type { AdaptiveCurveSamplingResult, WideAdaptiveCurveSamplingResult } from '@barocss/cad';
import type { BaroCadNativeResult } from '@barocss/cad-interop/native';
import { validateMeshCamera } from '@barocss/gpu';
import type { MeshCamera } from '@barocss/gpu';
import type { DrawnItem } from './presenter.js';
import type {
  DisplayTransform,
  Quat,
  ReadVec3,
  Vec3,
  ViewerCurveEntry,
  ViewerCurveRef,
  ViewerGeometryMotionState,
  ViewerGeometryRef,
  ViewerMotionState,
  ViewerPacket,
  ViewerRef,
} from './viewer-types.js';

export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new RangeError(message);
}

export function sameRef(a: ViewerRef | null, b: ViewerRef | null): boolean {
  return !!a && !!b && a.modelId === b.modelId && a.surfaceId === b.surfaceId;
}

export function sameGeometryRef(a: ViewerGeometryRef, b: ViewerGeometryRef): boolean {
  if (a.kind === 'surface' && b.kind === 'surface') {
    return a.modelId === b.modelId && a.surfaceId === b.surfaceId;
  }
  return a.kind === 'curve' && b.kind === 'curve'
    && a.modelId === b.modelId && a.curveId === b.curveId;
}

export function refKey(ref: ViewerRef): string {
  return `${ref.modelId}\0${ref.surfaceId}`;
}

export function geometryKey(ref: ViewerGeometryRef): string {
  return ref.kind === 'surface' ? `surface\0${ref.modelId}\0${ref.surfaceId}`
    : `curve\0${ref.modelId}\0${ref.curveId}`;
}

export function add(a: ReadVec3, b: ReadVec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function subtract(a: ReadVec3, b: ReadVec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function multiply(a: ReadVec3, n: number): Vec3 {
  return [a[0] * n, a[1] * n, a[2] * n];
}

export function dot(a: ReadVec3, b: ReadVec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: ReadVec3, b: ReadVec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function unit(a: ReadVec3): Vec3 {
  check(a.every(Number.isFinite), 'Degenerate camera vector');
  const length = Math.hypot(...a);
  check(Number.isFinite(length) && length > 1e-12, 'Degenerate camera vector');
  return multiply(a, 1 / length);
}

export function rotated(q: Quat, v: Vec3): Vec3 {
  const t = multiply(cross([q[0], q[1], q[2]], v), 2);
  return add(v, add(multiply(t, q[3]), cross([q[0], q[1], q[2]], t)));
}

export function displayVertex(native: Vec3, pose: DisplayTransform | undefined, mmToSceneUnit: number): Vec3 {
  if (!pose) return multiply(native, mmToSceneUnit);
  const scaled = native.map((value, axis) => value * pose.scale[axis]) as Vec3;
  return multiply(add(pose.translation, rotated(pose.rotationXYZW, scaled)), mmToSceneUnit);
}

export function surfacePose(ref: ViewerRef, motion: ViewerMotionState | null,
  geometryMotion: ViewerGeometryMotionState | null): DisplayTransform | undefined {
  return geometryMotion?.displayPoses.find(value => value.ref.kind === 'surface'
    && sameRef(value.ref, ref)) ?? motion?.displayPoses.find(value => sameRef(value.ref, ref));
}

export function curvePose(ref: ViewerCurveRef, geometryMotion: ViewerGeometryMotionState | null):
  DisplayTransform | undefined {
  return geometryMotion?.displayPoses.find(value => value.ref.kind === 'curve'
    && value.ref.modelId === ref.modelId && value.ref.curveId === ref.curveId);
}

export function viewerCurveId(entry: ViewerCurveEntry): string {
  if (entry.sampleVersion === 3) return entry.sample.curveId;
  return entry.sampleVersion === 2 ? entry.sample.model.objects[0].id : entry.sample.curve.id;
}

export function isGpuCurveSample(
  sample: BaroCadNativeResult['curves'][number]['sample'],
): sample is AdaptiveCurveSamplingResult {
  return sample.report.dto.version === 0;
}

export function isWideGpuCurveSample(
  sample: BaroCadNativeResult['curves'][number]['sample'],
): sample is WideAdaptiveCurveSamplingResult {
  return sample.report.dto.version === 1;
}

export function cameraForBounds(low: Vec3, high: Vec3, width: number, height: number): MeshCamera {
  check(
    low.every(Number.isFinite) && high.every(Number.isFinite)
      && low.every((value, axis) => value <= high[axis]),
    'Scene bounds must be finite ordered coordinates',
  );
  check(
    Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0,
    'Viewport dimensions must be finite and positive',
  );
  const target = low.map((n, axis) => (n + high[axis]) / 2) as Vec3;
  const radius = Math.max(0.01, Math.hypot(...high.map((n, axis) => n - target[axis])));
  const halfFov = 45 * Math.PI / 360;
  const distance = radius * 1.3 / Math.sin(Math.atan(Math.tan(halfFov) * Math.min(1, width / height)));
  check(Number.isFinite(distance) && distance + radius * 2 < 10000, 'Scene cannot fit within camera clipping bounds');
  return validateMeshCamera({ eye: add(target, multiply(unit([1, 1, 1]), distance)), target, up: [0, 1, 0],
    fovY: 45, near: Math.max(0.0001, distance - radius * 2), far: distance + radius * 2 });
}

export function fittedCamera(packets: ViewerPacket[], curves: ViewerCurveEntry[], scale: number, width: number, height: number,
  motion: ViewerMotionState | null = null, geometryMotion: ViewerGeometryMotionState | null = null): MeshCamera {
  const low: Vec3 = [Infinity, Infinity, Infinity], high: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const entry of packets) {
    const pose = surfacePose({ modelId: entry.modelId, surfaceId: entry.packet.surfaceId }, motion, geometryMotion);
    for (let offset = 0; offset < entry.packet.positions.length; offset += 3) {
      const point = displayVertex(entry.packet.positions.slice(offset, offset + 3) as Vec3, pose, scale);
      for (let axis = 0; axis < 3; axis++) {
        low[axis] = Math.min(low[axis], point[axis]);
        high[axis] = Math.max(high[axis], point[axis]);
      }
    }
  }
  for (const entry of curves) {
    const pose = curvePose({ modelId: entry.modelId, curveId: viewerCurveId(entry) }, geometryMotion);
    for (const raw of entry.sample.pointsMM) {
      const point = displayVertex(raw as Vec3, pose, scale);
      for (let axis = 0; axis < 3; axis++) {
        low[axis] = Math.min(low[axis], point[axis]);
        high[axis] = Math.max(high[axis], point[axis]);
      }
    }
  }
  return cameraForBounds(low, high, width, height);
}

export function rayTriangle(origin: ReadVec3, direction: ReadVec3, a: ReadVec3, b: ReadVec3, c: ReadVec3):
  { distance: number; u: number; v: number } | null {
  const edge1 = subtract(b, a), edge2 = subtract(c, a), p = cross(direction, edge2), determinant = dot(edge1, p);
  if (Math.abs(determinant) < 1e-10) return null;
  const inverse = 1 / determinant, offset = subtract(origin, a), u = dot(offset, p) * inverse;
  if (u < -1e-8 || u > 1 + 1e-8) return null;
  const q = cross(offset, edge1), v = dot(direction, q) * inverse;
  if (v < -1e-8 || u + v > 1 + 1e-8) return null;
  const distance = dot(edge2, q) * inverse;
  return Number.isFinite(distance) && distance > 0 ? { distance, u, v } : null;
}

export function interpolate(a: Vec3, b: Vec3, fraction: number): Vec3 {
  return add(multiply(a, 1 - fraction), multiply(b, fraction));
}

/** A UV sphere (scene units). */
export function sphereItem(centre: Vec3, radius: number, color: Vec3): DrawnItem {
  const positions: number[] = [], normals: number[] = [], indices: number[] = [], rings = 24, segments = 48;
  for (let i = 0; i <= rings; i++) for (let j = 0; j <= segments; j++) {
    const t = (i / rings) * Math.PI, p = (j / segments) * Math.PI * 2;
    const n: Vec3 = [Math.sin(t) * Math.cos(p), Math.cos(t), Math.sin(t) * Math.sin(p)];
    normals.push(...n); positions.push(centre[0] + n[0] * radius, centre[1] + n[1] * radius, centre[2] + n[2] * radius);
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < segments; j++) {
    const a = i * (segments + 1) + j, b = a + segments + 1;
    indices.push(a, a + 1, b, a + 1, b + 1, b);
  }
  return { kind: 'triangles', positions, normals, indices, color };
}
