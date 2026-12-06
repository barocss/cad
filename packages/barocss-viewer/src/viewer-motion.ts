import {
  check,
  curvePose,
  displayVertex,
  sameRef,
  surfacePose,
  viewerCurveId,
} from './viewer-math.js';
import {
  ownRecord,
  parseGeometryMotionBindings,
  parseMotionBindings,
  parseMotionFrame,
} from './viewer-parse.js';
import type {
  Quat,
  Vec3,
  ViewerCurveEntry,
  ViewerGeometryDisplayPose,
  ViewerGeometryMotionBinding,
  ViewerGeometryMotionState,
  ViewerMotionBinding,
  ViewerMotionState,
  ViewerPacket,
  ViewerPoseFrame,
} from './viewer-types.js';

export function prepareSurfaceMotionState(
  input: ViewerPoseFrame,
  inputBindings: ViewerMotionBinding[],
  inputOptions: { basis: 'part-xyz-matches-rhyup' },
  packets: readonly ViewerPacket[],
  mmToSceneUnit: number,
): ViewerMotionState {
  const basis = ownRecord(inputOptions, ['basis'], 'Motion basis');
  check(basis.basis === 'part-xyz-matches-rhyup', 'Motion part XYZ/mm basis must explicitly match Viewer Y-up/mm');
  const frame = parseMotionFrame(input);
  const bindings = parseMotionBindings(inputBindings, frame, [...packets]);
  const poses = new Map(frame.poses.map(pose => [pose.targetId, pose]));
  const displayPoses = bindings.map(binding => {
    const pose = poses.get(binding.targetId)!;
    return {
      ref: binding.ref,
      translation: pose.translation ?? [0, 0, 0] as Vec3,
      rotationXYZW: pose.rotation ?? [0, 0, 0, 1] as Quat,
      scale: pose.scale ?? [1, 1, 1] as Vec3,
    };
  });
  const motion: ViewerMotionState = { basis: 'part-xyz-matches-rhyup', frame, bindings, displayPoses };
  for (const entry of packets) {
    const pose = displayPoses.find(value => sameRef(value.ref, { modelId: entry.modelId, surfaceId: entry.packet.surfaceId }))!;
    for (let offset = 0; offset < entry.packet.positions.length; offset += 3) {
      const point = displayVertex(entry.packet.positions.slice(offset, offset + 3) as Vec3, pose, mmToSceneUnit);
      check(
        point.every(value => Number.isFinite(value) && Math.abs(value) <= 1000),
        'Transformed Viewer position exceeds GPU scene bounds',
      );
    }
  }
  return motion;
}

export function prepareGeometryMotionState(
  input: ViewerPoseFrame,
  inputBindings: ViewerGeometryMotionBinding[],
  inputOptions: { basis: 'part-xyz-matches-rhyup' },
  packets: readonly ViewerPacket[],
  curves: readonly ViewerCurveEntry[],
  mmToSceneUnit: number,
): ViewerGeometryMotionState {
  const basis = ownRecord(inputOptions, ['basis'], 'Motion basis');
  check(basis.basis === 'part-xyz-matches-rhyup', 'Motion part XYZ/mm basis must explicitly match Viewer Y-up/mm');
  const frame = parseMotionFrame(input);
  const bindings = parseGeometryMotionBindings(inputBindings, frame, [...packets], [...curves]);
  const poses = new Map(frame.poses.map(pose => [pose.targetId, pose]));
  const displayPoses: ViewerGeometryDisplayPose[] = bindings.map(binding => {
    const pose = poses.get(binding.targetId)!;
    return {
      ref: binding.ref,
      translation: pose.translation ?? [0, 0, 0] as Vec3,
      rotationXYZW: pose.rotation ?? [0, 0, 0, 1] as Quat,
      scale: pose.scale ?? [1, 1, 1] as Vec3,
    };
  });
  const geometryMotion: ViewerGeometryMotionState = {
    basis: 'part-xyz-matches-rhyup',
    frame,
    bindings,
    displayPoses,
  };
  const withinBounds = (point: Vec3): void => check(
    point.every(value => Number.isFinite(value) && Math.abs(value) <= 1000),
    'Transformed Viewer position exceeds GPU scene bounds',
  );
  for (const entry of packets) {
    const pose = surfacePose({ modelId: entry.modelId, surfaceId: entry.packet.surfaceId }, null, geometryMotion);
    for (let offset = 0; offset < entry.packet.positions.length; offset += 3) {
      withinBounds(displayVertex(entry.packet.positions.slice(offset, offset + 3) as Vec3, pose, mmToSceneUnit));
    }
  }
  for (const entry of curves) {
    const pose = curvePose({ modelId: entry.modelId, curveId: viewerCurveId(entry) }, geometryMotion);
    for (const point of entry.sample.pointsMM) {
      withinBounds(displayVertex(point as Vec3, pose, mmToSceneUnit));
    }
  }
  return geometryMotion;
}
