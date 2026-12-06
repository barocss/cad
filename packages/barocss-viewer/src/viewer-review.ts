import type { BaroCadNativeResult } from '@barocss/cad-interop/native';
import { validateMeshCamera } from '@barocss/gpu';
import type { MeshLighting } from '@barocss/gpu';
import { reviewRecord, validateReviewScene } from './review-state.js';
import type { ViewerReviewSceneV1 } from './review-state.js';
import { check, sameGeometryRef, sameRef } from './viewer-math.js';
import { evaluateNativePointInModel } from './viewer-native-measurement.js';
import {
  denseArray,
  finite,
  nativeDistance,
  parseGeometryRef,
  parseLighting,
  parseNativePointInput,
  vector,
} from './viewer-parse.js';
import type {
  PreparedReviewCandidate,
  ViewerGeometryRef,
  ViewerLightingCapabilities,
  ViewerNativePointDistance,
  ViewerSurfaceMaterial,
} from './viewer-types.js';

export interface ReviewValidationContext {
  readonly scene: ViewerReviewSceneV1;
  readonly inventory: readonly ViewerGeometryRef[];
  readonly hasClothFrame: boolean;
  readonly hasFluidFrame: boolean;
  readonly surfaceMaterials: readonly ViewerSurfaceMaterial[];
  readonly acceptedLighting: MeshLighting | null;
  getLightingCapabilities(): ViewerLightingCapabilities;
  nativeModel(modelId: string): BaroCadNativeResult['model'] | null;
}

export function prepareViewerReviewCandidate(
  input: unknown,
  ctx: Pick<ReviewValidationContext, 'scene' | 'inventory' | 'hasClothFrame' | 'hasFluidFrame' | 'surfaceMaterials'>,
): PreparedReviewCandidate {
  const data = reviewRecord(
    input,
    ['schema', 'version', 'scene', 'camera', 'visibleGeometry', 'selectedGeometry'],
    'Review',
  );
  check(data.schema === 'barocss-viewer-review' && data.version === 1, 'Unsupported Viewer review format');
  validateReviewScene(data.scene, ctx.scene);
  const cameraData = reviewRecord(data.camera, ['eye', 'target', 'up', 'fovY', 'near', 'far'], 'Review camera');
  const camera = validateMeshCamera({
    eye: vector(cameraData.eye, 'Review eye', -1000, 1000),
    target: vector(cameraData.target, 'Review target', -1000, 1000),
    up: vector(cameraData.up, 'Review up', -Number.MAX_VALUE, Number.MAX_VALUE),
    fovY: finite(cameraData.fovY, 'Review fovY', 10, 100),
    near: finite(cameraData.near, 'Review near', 0.0001, 10000),
    far: finite(cameraData.far, 'Review far', 0.0001, 10000),
  });
  check(
    Array.isArray(data.visibleGeometry) && data.visibleGeometry.length <= 4,
    'Review visible geometry requires 0..4 references',
  );
  const visible = denseArray(data.visibleGeometry, data.visibleGeometry.length, 'Review visible geometry').map(parseGeometryRef);
  const { inventory } = ctx;
  check(visible.every(ref => inventory.some(value => sameGeometryRef(value, ref))), 'Review contains unknown geometry');
  check(
    visible.every((ref, i) => visible.findIndex(value => sameGeometryRef(value, ref)) === i),
    'Review contains duplicate geometry',
  );
  const selection = data.selectedGeometry === null ? null : parseGeometryRef(data.selectedGeometry);
  check(
    selection === null || visible.some(ref => sameGeometryRef(ref, selection)),
    'Review selection must be visible',
  );
  check(!ctx.hasClothFrame || visible.some(ref => ref.kind === 'surface'), 'Clear cloth layer before hiding the native Surface');
  check(!ctx.hasFluidFrame || visible.some(ref => ref.kind === 'surface'), 'Clear fluid layer before hiding the native Surface');
  check(
    ctx.surfaceMaterials.every(material => visible.some(ref => ref.kind === 'surface' && sameRef(ref, material.ref))),
    'Clear Surface material before hiding its native Surface',
  );
  check(
    selection?.kind !== 'surface' || !ctx.surfaceMaterials.some(material => sameRef(selection, material.ref)),
    'Clear Surface material before selecting the bound Surface',
  );
  const hidden = inventory.filter(ref => !visible.some(value => sameGeometryRef(value, ref)));
  const surface = selection?.kind === 'surface'
    ? { modelId: selection.modelId, surfaceId: selection.surfaceId }
    : null;
  return { camera, visible, hidden, surface, selection };
}

export function prepareViewerMeasuredReviewCandidate(
  input: unknown,
  ctx: ReviewValidationContext,
): {
  review: PreparedReviewCandidate;
  lighting: MeshLighting | null;
  result: ViewerNativePointDistance | null;
  detached: ViewerNativePointDistance | null;
} {
  const hasLighting = input !== null && typeof input === 'object' && Object.hasOwn(input, 'lighting');
  const data = reviewRecord(
    input,
    hasLighting
      ? ['schema', 'version', 'review', 'measurement', 'lighting']
      : ['schema', 'version', 'review', 'measurement'],
    'Measured review',
  );
  check(
    data.schema === 'barocss-viewer-measured-review' && data.version === 1,
    'Unsupported Viewer measured review format',
  );
  const review = prepareViewerReviewCandidate(data.review, ctx);
  const lighting = hasLighting
    ? (data.lighting === null ? null : parseLighting(data.lighting))
    : ctx.acceptedLighting;
  if (hasLighting) {
    const capabilities = ctx.getLightingCapabilities();
    check(capabilities.supported, capabilities.reason!);
  }
  let result: ViewerNativePointDistance | null = null;
  if (data.measurement !== null) {
    check(ctx.scene.kind === 'document', 'Measured review requires a native CAD document');
    const measurement = reviewRecord(
      data.measurement,
      ['first', 'second', 'distanceMM', 'metric', 'space', 'certification'],
      'Review measurement',
    );
    check(
      measurement.metric === 'straight-line'
        && measurement.space === 'native-authored'
        && measurement.certification === 'not-certified',
      'Unsupported review measurement units or metric',
    );
    const distanceMM = finite(measurement.distanceMM, 'Review distanceMM', 0, Number.MAX_VALUE);
    const first = parseNativePointInput(measurement.first);
    const second = parseNativePointInput(measurement.second);
    const model = ctx.nativeModel(first.modelId);
    check(model && second.modelId === first.modelId, 'Both review points must belong to the accepted native model');
    for (const point of [first, second]) {
      const ref: ViewerGeometryRef = point.kind === 'surface'
        ? { kind: 'surface', modelId: point.modelId, surfaceId: point.surfaceId }
        : { kind: 'curve', modelId: point.modelId, curveId: point.curveId };
      check(
        ctx.inventory.some(value => sameGeometryRef(value, ref))
          && review.visible.some(value => sameGeometryRef(value, ref)),
        'Review points must reference admitted and candidate-visible geometry',
      );
    }
    result = nativeDistance(evaluateNativePointInModel(first, model), evaluateNativePointInModel(second, model));
    check(distanceMM === result.distanceMM, 'Review distanceMM differs from the original native points');
  }
  const detached = result === null ? null : structuredClone(result);
  return { review, lighting, result, detached };
}
