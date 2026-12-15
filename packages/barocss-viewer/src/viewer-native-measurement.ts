import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '@barocss/cad';
import type { BaroCadNativeResult } from '@barocss/cad-interop/native';
import type { MeshCamera } from '@barocss/gpu';
import { isScenePointKeptBySectionPlane, type SceneClipPlane } from './section-plane.js';
import { check, cross, displayVertex, dot, multiply, subtract, unit } from './viewer-math.js';
import {
  nativeDistance,
  parseNativeCurveParameter,
  parseNativeParameter,
  parseNativePointInput,
  tagCurvePoint,
  tagSurfacePoint,
} from './viewer-parse.js';
import type {
  Vec3,
  ViewerDocumentBody,
  ViewerNativeCurveMeasurement,
  ViewerNativeCurveParameter,
  ViewerNativeCurvePoint,
  ViewerNativePoint,
  ViewerNativePointDistance,
  ViewerNativePointInput,
  ViewerNativePointProjection,
  ViewerNativeSurfaceCurveMeasurement,
  ViewerNativeSurfaceMeasurement,
  ViewerNativeSurfaceParameter,
  ViewerNativeSurfacePoint,
} from './viewer-types.js';

export type NativeModelLookup = (modelId: string) => BaroCadNativeResult['model'] | null;

export function evaluateNativePointInModel(
  input: ViewerNativePointInput,
  model: BaroCadNativeResult['model'],
): ViewerNativePoint {
  if (input.kind === 'surface') {
    const surface = model.objects.find(object => object.kind === 'surface' && object.id === input.surfaceId);
    check(surface && surface.kind === 'surface', 'Native Surface reference is unknown');
    const domain = surfaceDomain(surface);
    check(
      input.u >= domain.u[0] && input.u <= domain.u[1]
        && input.v >= domain.v[0] && input.v <= domain.v[1],
      'Native U/V parameters must be inside the original Surface domain',
    );
    return {
      kind: 'surface',
      ref: { modelId: input.modelId, surfaceId: input.surfaceId },
      u: input.u,
      v: input.v,
      pointMM: [...evaluateSurface(surface, input.u, input.v)] as Vec3,
    };
  }
  const curve = model.objects.find(object => object.kind === 'curve' && object.id === input.curveId);
  check(curve && curve.kind === 'curve', 'Native Curve reference is unknown');
  const domain = curveDomain(curve);
  check(
    input.t >= domain[0] && input.t <= domain[1],
    'Native Curve parameter must be inside the original domain',
  );
  return {
    kind: 'curve',
    ref: { modelId: input.modelId, curveId: input.curveId },
    t: input.t,
    pointMM: [...evaluateCurve(curve, input.t)] as Vec3,
  };
}

export function measureNativeSurfacePair(
  firstInput: ViewerNativeSurfaceParameter,
  secondInput: ViewerNativeSurfaceParameter,
  nativeModel: NativeModelLookup,
): { result: ViewerNativeSurfaceMeasurement; latest: ViewerNativePointDistance } {
  const first = parseNativeParameter(firstInput);
  const second = parseNativeParameter(secondInput);
  const model = nativeModel(first.modelId);
  check(model && second.modelId === first.modelId, 'Both points must belong to the accepted native model');
  const evalPoint = (input: ViewerNativeSurfaceParameter): ViewerNativeSurfacePoint => {
    const surface = model.objects.find(object => object.kind === 'surface' && object.id === input.surfaceId);
    check(surface && surface.kind === 'surface', 'Native Surface reference is unknown');
    const domain = surfaceDomain(surface);
    check(
      input.u >= domain.u[0] && input.u <= domain.u[1]
        && input.v >= domain.v[0] && input.v <= domain.v[1],
      'Native U/V parameters must be inside the original Surface domain',
    );
    return {
      ref: { modelId: input.modelId, surfaceId: input.surfaceId },
      u: input.u,
      v: input.v,
      pointMM: [...evaluateSurface(surface, input.u, input.v)] as Vec3,
    };
  };
  const firstPoint = evalPoint(first);
  const secondPoint = evalPoint(second);
  const distanceMM = Math.hypot(...subtract(firstPoint.pointMM, secondPoint.pointMM));
  check(Number.isFinite(distanceMM), 'Native point distance is not finite');
  const result: ViewerNativeSurfaceMeasurement = {
    first: firstPoint,
    second: secondPoint,
    distanceMM,
    space: 'native-authored',
    certification: 'not-certified',
  };
  const latest = nativeDistance(tagSurfacePoint(firstPoint), tagSurfacePoint(secondPoint));
  return { result, latest };
}

export function measureNativeCurvePair(
  firstInput: ViewerNativeCurveParameter,
  secondInput: ViewerNativeCurveParameter,
  nativeModel: NativeModelLookup,
): { result: ViewerNativeCurveMeasurement; latest: ViewerNativePointDistance } {
  const first = parseNativeCurveParameter(firstInput);
  const second = parseNativeCurveParameter(secondInput);
  const model = nativeModel(first.modelId);
  check(model && second.modelId === first.modelId, 'Both Curve points must belong to the accepted native model');
  const evalPoint = (input: ViewerNativeCurveParameter): ViewerNativeCurvePoint => {
    const curve = model.objects.find(object => object.kind === 'curve' && object.id === input.curveId);
    check(curve && curve.kind === 'curve', 'Native Curve reference is unknown');
    const domain = curveDomain(curve);
    check(
      input.t >= domain[0] && input.t <= domain[1],
      'Native Curve parameter must be inside the original domain',
    );
    return {
      ref: { modelId: input.modelId, curveId: input.curveId },
      t: input.t,
      pointMM: [...evaluateCurve(curve, input.t)] as Vec3,
    };
  };
  const firstPoint = evalPoint(first);
  const secondPoint = evalPoint(second);
  const distanceMM = Math.hypot(...subtract(firstPoint.pointMM, secondPoint.pointMM));
  check(Number.isFinite(distanceMM), 'Native Curve chord distance is not finite');
  const result: ViewerNativeCurveMeasurement = {
    first: firstPoint,
    second: secondPoint,
    distanceMM,
    metric: 'straight-chord',
    space: 'native-authored',
    certification: 'not-certified',
  };
  const latest = nativeDistance(tagCurvePoint(firstPoint), tagCurvePoint(secondPoint));
  return { result, latest };
}

export function measureNativeSurfaceCurvePair(
  surfaceInput: ViewerNativeSurfaceParameter,
  curveInput: ViewerNativeCurveParameter,
  nativeModel: NativeModelLookup,
): { result: ViewerNativeSurfaceCurveMeasurement; latest: ViewerNativePointDistance } {
  const surfaceParameter = parseNativeParameter(surfaceInput);
  const curveParameter = parseNativeCurveParameter(curveInput);
  const model = nativeModel(surfaceParameter.modelId);
  check(
    model && curveParameter.modelId === surfaceParameter.modelId,
    'Both points must belong to the accepted native model',
  );
  const surface = model.objects.find(object => object.kind === 'surface' && object.id === surfaceParameter.surfaceId);
  check(surface && surface.kind === 'surface', 'Native Surface reference is unknown');
  const surfaceBounds = surfaceDomain(surface);
  check(
    surfaceParameter.u >= surfaceBounds.u[0] && surfaceParameter.u <= surfaceBounds.u[1]
      && surfaceParameter.v >= surfaceBounds.v[0] && surfaceParameter.v <= surfaceBounds.v[1],
    'Native U/V parameters must be inside the original Surface domain',
  );
  const curve = model.objects.find(object => object.kind === 'curve' && object.id === curveParameter.curveId);
  check(curve && curve.kind === 'curve', 'Native Curve reference is unknown');
  const curveBounds = curveDomain(curve);
  check(
    curveParameter.t >= curveBounds[0] && curveParameter.t <= curveBounds[1],
    'Native Curve parameter must be inside the original domain',
  );
  const surfacePoint: ViewerNativeSurfacePoint = {
    ref: { modelId: surfaceParameter.modelId, surfaceId: surfaceParameter.surfaceId },
    u: surfaceParameter.u,
    v: surfaceParameter.v,
    pointMM: [...evaluateSurface(surface, surfaceParameter.u, surfaceParameter.v)] as Vec3,
  };
  const curvePoint: ViewerNativeCurvePoint = {
    ref: { modelId: curveParameter.modelId, curveId: curveParameter.curveId },
    t: curveParameter.t,
    pointMM: [...evaluateCurve(curve, curveParameter.t)] as Vec3,
  };
  const distanceMM = Math.hypot(...subtract(surfacePoint.pointMM, curvePoint.pointMM));
  check(Number.isFinite(distanceMM), 'Native Surface-to-Curve distance is not finite');
  const result: ViewerNativeSurfaceCurveMeasurement = {
    surface: surfacePoint,
    curve: curvePoint,
    distanceMM,
    metric: 'straight-line',
    space: 'native-authored',
    certification: 'not-certified',
  };
  const latest = nativeDistance(tagSurfacePoint(surfacePoint), tagCurvePoint(curvePoint));
  return { result, latest };
}

export function measureNativePointPair(
  firstInput: ViewerNativePointInput,
  secondInput: ViewerNativePointInput,
  nativeModel: NativeModelLookup,
): ViewerNativePointDistance {
  const first = parseNativePointInput(firstInput);
  const second = parseNativePointInput(secondInput);
  const model = nativeModel(first.modelId);
  check(model && second.modelId === first.modelId, 'Both points must belong to the accepted native model');
  return nativeDistance(evaluateNativePointInModel(first, model), evaluateNativePointInModel(second, model));
}

export function projectNativePointToScreen(
  point: ViewerNativePoint,
  pose: Parameters<typeof displayVertex>[1],
  mmToSceneUnit: number,
  camera: MeshCamera,
  canvas: Pick<HTMLCanvasElement, 'width' | 'height' | 'getBoundingClientRect'>,
  documentBody: ViewerDocumentBody['binding'] | null,
  sectionClip?: SceneClipPlane | null,
): ViewerNativePointProjection | null {
  check(Number.isFinite(mmToSceneUnit) && mmToSceneUnit > 0, 'mmToSceneUnit must be finite and positive');
  const displayPositionScene = displayVertex(point.pointMM, pose, mmToSceneUnit);
  check(displayPositionScene.every(Number.isFinite), 'Projected native point is not finite');
  if (!isScenePointKeptBySectionPlane(displayPositionScene, sectionClip)) return null;
  const rect = canvas.getBoundingClientRect();
  check(
    Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width > 0 && rect.height > 0,
    'Canvas must have a visible CSS size for projection',
  );
  check(
    Number.isFinite(canvas.width) && Number.isFinite(canvas.height) && canvas.width > 0 && canvas.height > 0,
    'Canvas must have positive finite backing dimensions for projection',
  );
  check(
    Number.isFinite(camera.near) && Number.isFinite(camera.far)
      && camera.near > 0 && camera.far > camera.near
      && Number.isFinite(camera.fovY) && camera.fovY > 0 && camera.fovY < 180,
    'Projection requires valid finite camera clipping and FOV parameters',
  );
  const backward = unit(subtract(camera.eye, camera.target));
  const forward = multiply(backward, -1);
  const right = unit(cross(camera.up, backward));
  const up = cross(backward, right);
  const offset = subtract(displayPositionScene, camera.eye);
  const depthScene = dot(offset, forward);
  if (!Number.isFinite(depthScene) || depthScene < camera.near || depthScene > camera.far) return null;
  const tangent = Math.tan(camera.fovY * Math.PI / 360);
  const aspect = canvas.width / canvas.height;
  check(
    Number.isFinite(tangent) && tangent > 0 && Number.isFinite(aspect) && aspect > 0,
    'Projection frustum scale must be finite and positive',
  );
  const x = dot(offset, right) / (depthScene * tangent * aspect);
  const y = dot(offset, up) / (depthScene * tangent);
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1 || Math.abs(y) > 1) return null;
  const xCss = rect.width * (1 + x) / 2;
  const yCss = rect.height * (1 - y) / 2;
  if (!Number.isFinite(xCss) || !Number.isFinite(yCss)) return null;
  return structuredClone({
    point,
    displayPositionScene,
    xCss,
    yCss,
    depthScene,
    approximate: true,
    occlusion: 'not-tested',
    documentBody,
  });
}
