import { evaluateCurve } from '@barocss/cad';
import type { BaroCadNativeResult } from '@barocss/cad-interop/native';
import type { MeshCamera } from '@barocss/gpu';
import {
  add, check, cross, curvePose, displayVertex, dot, interpolate, multiply, rayTriangle,
  subtract, surfacePose, unit, viewerCurveId,
} from './viewer-math.js';
import { denseArray, finite, ownRecord } from './viewer-parse.js';
import type {
  Vec3,
  ViewerCurveEntry,
  ViewerGeometryMotionState,
  ViewerGeometryPick,
  ViewerGeometryPickOptions,
  ViewerGeometryPoint,
  ViewerGeometryRef,
  ViewerMotionState,
  ViewerPacket,
  ViewerPick,
} from './viewer-types.js';

export interface ViewerPickContext {
  canvas: HTMLCanvasElement;
  camera: MeshCamera;
  mmToSceneUnit: number;
  packets: ViewerPacket[];
  curves: ViewerCurveEntry[];
  motion: ViewerMotionState | null;
  geometryMotion: ViewerGeometryMotionState | null;
  visible(ref: ViewerGeometryRef): boolean;
  nativeModel(modelId: string): BaroCadNativeResult['model'] | null;
}

export function pickViewerSurface(context: ViewerPickContext, xCss: number, yCss: number): ViewerPick | null {
  finite(xCss, 'Pick X', 0, 4096);
  finite(yCss, 'Pick Y', 0, 4096);
  if (context.packets.length === 0) return null;
  const rect = context.canvas.getBoundingClientRect();
  check(rect.width > 0 && rect.height > 0, 'Canvas must have a visible CSS size for picking');
  check(xCss <= rect.width && yCss <= rect.height, 'Pick point is outside canvas');
  const { camera, mmToSceneUnit: scale } = context;
  const backward = unit(subtract(camera.eye, camera.target));
  const right = unit(cross(camera.up, backward)), up = cross(backward, right);
  const tangent = Math.tan(camera.fovY * Math.PI / 360);
  const aspect = context.canvas.width / context.canvas.height;
  const direction = unit(add(multiply(backward, -1), add(
    multiply(right, (2 * xCss / rect.width - 1) * tangent * aspect),
    multiply(up, (1 - 2 * yCss / rect.height) * tangent))));
  let best: ViewerPick | null = null;
  for (const entry of context.packets) {
    if (!context.visible({ kind: 'surface', modelId: entry.modelId,
      surfaceId: entry.packet.surfaceId })) continue;
    const { positions, indices, parameters } = entry.packet;
    const pose = surfacePose({ modelId: entry.modelId, surfaceId: entry.packet.surfaceId },
      context.motion, context.geometryMotion);
    for (let offset = 0; offset < indices.length; offset += 3) {
      const vertex = (index: number): Vec3 => displayVertex(positions.slice(index * 3, index * 3 + 3) as Vec3,
        pose, scale);
      const a = indices[offset], b = indices[offset + 1], c = indices[offset + 2];
      const hit = rayTriangle(camera.eye, direction, vertex(a), vertex(b), vertex(c));
      if (!hit) continue;
      const depth = dot(multiply(direction, hit.distance), multiply(backward, -1));
      if (depth < camera.near || depth > camera.far) continue;
      if (best && Math.abs(hit.distance - best.distanceScene) <= 1e-6) {
        best.ambiguous = true;
        continue;
      }
      if (best && hit.distance >= best.distanceScene) continue;
      const w = 1 - hit.u - hit.v;
      best = { ref: { modelId: entry.modelId, surfaceId: entry.packet.surfaceId },
        triangleIndex: offset / 3, distanceScene: hit.distance,
        positionScene: add(camera.eye, multiply(direction, hit.distance)),
        parameterUV: [0, 1].map(axis => w * parameters[a * 2 + axis]
          + hit.u * parameters[b * 2 + axis] + hit.v * parameters[c * 2 + axis]) as [number, number],
        approximate: true, ambiguous: false };
    }
  }
  return best;
}

export function pickViewerGeometry(
  context: ViewerPickContext,
  pointInput: ViewerGeometryPoint,
  optionsInput?: ViewerGeometryPickOptions,
): ViewerGeometryPick | null {
  const point = ownRecord(pointInput, ['xCss', 'yCss'], 'Geometry pick point');
  const xCss = finite(point.xCss, 'Pick X', 0, 4096);
  const yCss = finite(point.yCss, 'Pick Y', 0, 4096);
  let tolerance = 4;
  let kinds: Array<'surface' | 'curve'> = ['surface', 'curve'];
  if (optionsInput !== undefined) {
    check(optionsInput !== null && typeof optionsInput === 'object'
      && Object.getPrototypeOf(optionsInput) === Object.prototype,
    'Geometry pick options must be plain data');
    const keys = Reflect.ownKeys(optionsInput);
    check(keys.length <= 2 && keys.every(key => key === 'curveTolerancePx' || key === 'kinds'),
      'Geometry pick options have unsupported fields');
    const options = ownRecord(optionsInput, keys as string[], 'Geometry pick options');
    if (Object.hasOwn(options, 'curveTolerancePx')) {
      tolerance = finite(options.curveTolerancePx, 'Curve pick tolerance', 0.5, 16);
    }
    if (Object.hasOwn(options, 'kinds')) {
      check(Array.isArray(options.kinds) && options.kinds.length <= 2,
        'Geometry pick kinds require 0..2 entries');
      kinds = denseArray(options.kinds, options.kinds.length, 'Geometry pick kinds').map(kind => {
        check(kind === 'surface' || kind === 'curve', 'Unknown geometry pick kind');
        return kind;
      });
      check(new Set(kinds).size === kinds.length, 'Duplicate geometry pick kind');
    }
  }
  const rect = context.canvas.getBoundingClientRect();
  check(rect.width > 0 && rect.height > 0, 'Canvas must have a visible CSS size for picking');
  check(xCss <= rect.width && yCss <= rect.height, 'Pick point is outside canvas');
  if (!kinds.length) return null;
  const surface = kinds.includes('surface') ? pickViewerSurface(context, xCss, yCss) : null;
  const { camera } = context;
  const backward = unit(subtract(camera.eye, camera.target));
  const forward = multiply(backward, -1);
  const right = unit(cross(camera.up, backward));
  const up = cross(backward, right);
  const tangent = Math.tan(camera.fovY * Math.PI / 360);
  const aspect = context.canvas.width / context.canvas.height;
  const depth = (position: Vec3) => dot(subtract(position, camera.eye), forward);
  const project = (position: Vec3, z: number): [number, number] => {
    const offset = subtract(position, camera.eye);
    return [rect.width * (1 + dot(offset, right) / (z * tangent * aspect)) / 2,
      rect.height * (1 - dot(offset, up) / (z * tangent)) / 2];
  };
  const candidates: { result: ViewerGeometryPick; depth: number; distance: number }[] = [];
  if (surface) candidates.push({ result: { kind: 'surface', ...surface },
    depth: depth(surface.positionScene), distance: 0 });
  for (const entry of kinds.includes('curve') ? context.curves : []) {
    if (!context.visible({ kind: 'curve', modelId: entry.modelId,
      curveId: viewerCurveId(entry) })) continue;
    const sample = entry.sample, curveId = viewerCurveId(entry);
    const nativeCurve = context.nativeModel(entry.modelId)?.objects.find(object => object.kind === 'curve'
      && object.id === curveId);
    const pose = curvePose({ modelId: entry.modelId, curveId }, context.geometryMotion);
    const displayed = (pointMM: number[]): Vec3 => displayVertex(pointMM as Vec3,
      pose, context.mmToSceneUnit).map(Math.fround) as Vec3;
    const view = (position: Vec3): Vec3 => {
      const offset = subtract(position, camera.eye);
      return [dot(offset, right), dot(offset, up), dot(offset, forward)];
    };
    const planes = (position: Vec3): number[] => [
      position[2] - camera.near, camera.far - position[2],
      position[0] + position[2] * tangent * aspect,
      position[2] * tangent * aspect - position[0],
      position[1] + position[2] * tangent,
      position[2] * tangent - position[1],
    ];
    // Consecutive segments share one displayed endpoint, camera-space point
    // and six clipping-plane distances; calculate each unique vertex once.
    let previous = sample.pointsMM.length ? displayed(sample.pointsMM[0]) : null;
    let previousView = previous === null ? null : view(previous);
    let previousPlanes = previousView === null ? null : planes(previousView);
    for (let index = 0; index + 1 < sample.pointsMM.length; index++) {
      const a = previous!;
      const b = displayed(sample.pointsMM[index + 1]);
      const secondView = view(b);
      const firstPlanes = previousPlanes!;
      const secondPlanes = planes(secondView);
      previous = b;
      previousView = secondView;
      previousPlanes = secondPlanes;
      let low = 0, high = 1;
      for (let plane = 0; plane < firstPlanes.length; plane++) {
        const start = firstPlanes[plane], end = secondPlanes[plane];
        if (start < 0 && end < 0) { low = 1; high = 0; break; }
        if (start < 0 || end < 0) {
          const boundary = start / (start - end);
          if (start < 0) low = Math.max(low, boundary);
          else high = Math.min(high, boundary);
        }
      }
      if (low > high) continue;
      const first = interpolate(a, b, low), second = interpolate(a, b, high);
      const zFirst = depth(first), zSecond = depth(second);
      if (zFirst <= 0 || zSecond <= 0) continue;
      const screenFirst = project(first, zFirst), screenSecond = project(second, zSecond);
      const dx = screenSecond[0] - screenFirst[0], dy = screenSecond[1] - screenFirst[1];
      const lengthSquared = dx * dx + dy * dy;
      const screenFraction = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1,
        ((xCss - screenFirst[0]) * dx + (yCss - screenFirst[1]) * dy) / lengthSquared));
      const closestX = screenFirst[0] + screenFraction * dx;
      const closestY = screenFirst[1] + screenFraction * dy;
      const screenDistancePx = Math.hypot(xCss - closestX, yCss - closestY);
      if (screenDistancePx > tolerance) continue;
      const denominator = (1 - screenFraction) * zSecond + screenFraction * zFirst;
      const visibleFraction = denominator === 0 ? 0 : screenFraction * zFirst / denominator;
      const segmentFraction = low + (high - low) * visibleFraction;
      const displayPositionScene = interpolate(a, b, segmentFraction);
      const depthScene = depth(displayPositionScene);
      const cover = context.packets.length ? pickViewerSurface(context, closestX, closestY) : null;
      if (cover && depth(cover.positionScene) <= depthScene + 1e-6) continue;
      const parameterInterval: [number, number] =
        [sample.parameters[index], sample.parameters[index + 1]];
      const parameterApprox = parameterInterval[0]
        + (parameterInterval[1] - parameterInterval[0]) * segmentFraction;
      check(nativeCurve && nativeCurve.kind === 'curve', 'Displayed Curve has no accepted native authority');
      const nativePointMM = [...evaluateCurve(nativeCurve, parameterApprox)] as Vec3;
      candidates.push({ result: { kind: 'curve',
        ref: { modelId: entry.modelId, curveId }, segmentIndex: index,
        parameterInterval, parameterApprox, displayPositionScene, nativePointMM,
        depthScene, screenDistancePx, approximate: true, ambiguous: false },
      depth: depthScene, distance: screenDistancePx });
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.depth - b.depth || a.distance - b.distance);
  const best = candidates[0];
  const ambiguous = candidates.slice(1).some(candidate =>
    Math.abs(candidate.depth - best.depth) <= 1e-6
    && Math.abs(candidate.distance - best.distance) <= 0.5);
  return { ...best.result, ambiguous: best.result.ambiguous || ambiguous };
}
