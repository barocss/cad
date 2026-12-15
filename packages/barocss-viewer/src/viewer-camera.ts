import { createCadGeometryReference, queryCadDocumentBounds, validateCadDocumentBounds } from '@barocss/cad';
import type { CadDocumentResult } from '@barocss/cad-interop/native';
import type { ProjectionMeshCamera } from './camera-projection.js';
import {
  add,
  check,
  cross,
  curvePose,
  displayVertex,
  multiply,
  sameGeometryRef,
  subtract,
  surfacePose,
  unit,
} from './viewer-math.js';
import { finite } from './viewer-parse.js';
import type {
  Vec3,
  ViewerDocumentBody,
  ViewerGeometryMotionState,
  ViewerGeometryRef,
  ViewerMotionState,
} from './viewer-types.js';

const MIN_ZOOM_DISTANCE = 1e-4;
const MAX_ZOOM_DISTANCE = 1e6;
const MAX_FAR_CLIP = MAX_ZOOM_DISTANCE * 10;
const MIN_ORTHO_HEIGHT = 1e-4;
const MAX_ORTHO_HEIGHT = MAX_ZOOM_DISTANCE * 2;

export function computeOrbitCamera<T extends ProjectionMeshCamera>(
  camera: T,
  deltaAzimuthRadians: number,
  deltaElevationRadians: number,
): T {
  const az = finite(deltaAzimuthRadians, 'Orbit azimuth', -Math.PI * 2, Math.PI * 2);
  const el = finite(deltaElevationRadians, 'Orbit elevation', -Math.PI, Math.PI);
  check(
    camera.eye.every(Number.isFinite) && camera.target.every(Number.isFinite),
    'Orbit requires finite camera eye and target coordinates',
  );
  const offset = subtract(camera.eye, camera.target);
  const distance = Math.hypot(...offset);
  check(
    Number.isFinite(distance) && distance > 0,
    'Orbit requires distinct camera eye and target points',
  );
  const azimuth = Math.atan2(offset[0], offset[2]) + az;
  const sinElevation = Math.max(-1, Math.min(1, offset[1] / distance));
  const elevation = Math.max(
    -Math.PI / 2 + 0.001,
    Math.min(Math.PI / 2 - 0.001, Math.asin(sinElevation) + el),
  );
  const eye = add(camera.target, [
    distance * Math.sin(azimuth) * Math.cos(elevation),
    distance * Math.sin(elevation),
    distance * Math.cos(azimuth) * Math.cos(elevation),
  ]);
  check(eye.every(Number.isFinite), 'Orbit produced non-finite camera eye coordinates');
  return {
    ...camera,
    eye,
  };
}

export function computePanCamera<T extends ProjectionMeshCamera>(
  camera: T,
  deltaXScene: number,
  deltaYScene: number,
): T {
  const x = finite(deltaXScene, 'Pan X', -1000, 1000);
  const y = finite(deltaYScene, 'Pan Y', -1000, 1000);
  check(
    camera.eye.every(Number.isFinite)
      && camera.target.every(Number.isFinite)
      && camera.up.every(Number.isFinite),
    'Pan requires finite camera vectors',
  );
  const backward = unit(subtract(camera.eye, camera.target));
  const right = unit(cross(camera.up, backward));
  const vertical = cross(backward, right);
  const shift = add(multiply(right, x), multiply(vertical, y));
  const eye = add(camera.eye, shift);
  const target = add(camera.target, shift);
  check(eye.every(Number.isFinite) && target.every(Number.isFinite), 'Pan produced non-finite camera coordinates');
  return {
    ...camera,
    eye,
    target,
  };
}

export function computeZoomCamera<T extends ProjectionMeshCamera>(camera: T, factor: number): T {
  finite(factor, 'Zoom factor', 0.1, 10);
  check(
    camera.eye.every(Number.isFinite) && camera.target.every(Number.isFinite),
    'Zoom requires finite camera eye and target coordinates',
  );
  const rawOffset = subtract(camera.eye, camera.target);
  const baseDistance = Math.hypot(...rawOffset);
  check(
    Number.isFinite(baseDistance) && baseDistance > 0,
    'Zoom requires distinct camera eye and target points',
  );
  const distance = Math.max(MIN_ZOOM_DISTANCE, Math.min(MAX_ZOOM_DISTANCE, baseDistance / factor));
  const offset = multiply(unit(rawOffset), distance);
  const near = Math.max(0.0001, distance / 1000);
  const far = distance <= 10
    ? Math.min(10000, distance * 1000)
    : Math.min(MAX_FAR_CLIP, Math.max(10000, distance * 100));
  check(
    Number.isFinite(near) && Number.isFinite(far) && near < far,
    'Zoom produced invalid camera clipping planes',
  );
  const eye = add(camera.target, offset);
  check(eye.every(Number.isFinite), 'Zoom produced non-finite camera eye coordinates');
  const nextOrthoHeight =
    camera.projection === 'orthographic'
    && camera.orthoHeight !== undefined
    && Number.isFinite(camera.orthoHeight)
    && camera.orthoHeight > 0
      ? Math.max(
          MIN_ORTHO_HEIGHT,
          Math.min(MAX_ORTHO_HEIGHT, camera.orthoHeight * (distance / baseDistance)),
        )
      : undefined;
  return {
    ...camera,
    eye,
    near,
    far,
    ...(nextOrthoHeight !== undefined ? { orthoHeight: nextOrthoHeight } : {}),
  };
}

export function computeNativeDocumentBodyBounds(
  document: CadDocumentResult | null,
  documentBodies: readonly ViewerDocumentBody[],
  ref: ViewerGeometryRef,
  documentRevision: number,
  isVisible: (ref: ViewerGeometryRef) => boolean,
  motion: ViewerMotionState | null,
  geometryMotion: ViewerGeometryMotionState | null,
  mmToSceneUnit: number,
): { low: Vec3; high: Vec3 } {
  check(document !== null, 'Native document fit requires an accepted CAD document');
  const body = documentBodies.find(value => sameGeometryRef(value.ref, ref));
  check(body && isVisible(ref), 'Native document fit requires one visible selected body');
  check(body.binding.documentRevision === documentRevision, 'Native document fit reference is stale');
  const { reference } = createCadGeometryReference(document, { bodyId: body.binding.bodyId });
  const result = queryCadDocumentBounds(document, reference);
  validateCadDocumentBounds(document, result);
  check(
    reference.documentId === body.binding.documentId
      && reference.documentRevision === body.binding.documentRevision
      && reference.bodyId === body.binding.bodyId
      && reference.assetId === body.binding.assetId
      && reference.assetRevision === body.binding.assetRevision
      && reference.geometryId === body.binding.geometryId
      && reference.geometryKind === body.binding.geometryKind
      && reference.sourceFrame === body.binding.sourceFrame,
    'Native document bounds differ from the accepted Viewer body',
  );
  const pose = ref.kind === 'surface'
    ? surfacePose(ref, motion, geometryMotion)
    : curvePose(ref, geometryMotion);
  const low: Vec3 = [Infinity, Infinity, Infinity];
  const high: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const x of [result.boundsMM.min[0], result.boundsMM.max[0]]) {
    for (const y of [result.boundsMM.min[1], result.boundsMM.max[1]]) {
      for (const z of [result.boundsMM.min[2], result.boundsMM.max[2]]) {
        const point = displayVertex([x, y, z], pose, mmToSceneUnit);
        for (let axis = 0; axis < 3; axis++) {
          low[axis] = Math.min(low[axis], point[axis]);
          high[axis] = Math.max(high[axis], point[axis]);
        }
      }
    }
  }
  check(
    low.every((value, axis) => Number.isFinite(value) && Number.isFinite(high[axis])
      && value <= high[axis] && Math.abs(value) <= 1000 && Math.abs(high[axis]) <= 1000),
    'Native document bounds exceed finite GPU coordinates',
  );
  return { low, high };
}
