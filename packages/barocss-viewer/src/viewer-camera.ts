import { createCadGeometryReference, queryCadDocumentBounds, validateCadDocumentBounds } from '@barocss/cad';
import type { CadDocumentResult } from '@barocss/cad-interop/document';
import type { MeshCamera } from '@barocss/gpu';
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

export function computeOrbitCamera(
  camera: MeshCamera,
  deltaAzimuthRadians: number,
  deltaElevationRadians: number,
): MeshCamera {
  const az = finite(deltaAzimuthRadians, 'Orbit azimuth', -Math.PI * 2, Math.PI * 2);
  const el = finite(deltaElevationRadians, 'Orbit elevation', -Math.PI, Math.PI);
  const offset = subtract(camera.eye, camera.target);
  const distance = Math.hypot(...offset);
  const azimuth = Math.atan2(offset[0], offset[2]) + az;
  const elevation = Math.max(
    -Math.PI / 2 + 0.001,
    Math.min(Math.PI / 2 - 0.001, Math.asin(offset[1] / distance) + el),
  );
  return {
    ...camera,
    eye: add(camera.target, [
      distance * Math.sin(azimuth) * Math.cos(elevation),
      distance * Math.sin(elevation),
      distance * Math.cos(azimuth) * Math.cos(elevation),
    ]),
  };
}

export function computePanCamera(
  camera: MeshCamera,
  deltaXScene: number,
  deltaYScene: number,
): MeshCamera {
  const x = finite(deltaXScene, 'Pan X', -1000, 1000);
  const y = finite(deltaYScene, 'Pan Y', -1000, 1000);
  const backward = unit(subtract(camera.eye, camera.target));
  const right = unit(cross(camera.up, backward));
  const vertical = cross(backward, right);
  const shift = add(multiply(right, x), multiply(vertical, y));
  return {
    ...camera,
    eye: add(camera.eye, shift),
    target: add(camera.target, shift),
  };
}

export function computeZoomCamera(camera: MeshCamera, factor: number): MeshCamera {
  finite(factor, 'Zoom factor', 0.1, 10);
  const offset = multiply(subtract(camera.eye, camera.target), 1 / factor);
  const distance = Math.hypot(...offset);
  const near = Math.max(0.0001, distance / 1000);
  const far = Math.min(10000, distance * 1000);
  return {
    ...camera,
    eye: add(camera.target, offset),
    near,
    far,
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
