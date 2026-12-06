import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WEBXR_STEREO_FOVEATED_WGSL,
  planWebXrStereoFrame,
  evaluateTwoHandSectionPlane,
  evaluatePinchManipulation,
  measureSpatialSnapDistance,
  WebXrCollabSession,
  benchmarkWebXrChassisStereo90Fps,
} from '../dist/viewer/index.js';

test('WEBXR_STEREO_FOVEATED_WGSL defines multiview stereo vertex/fragment shader with live section cut rim', () => {
  assert.match(WEBXR_STEREO_FOVEATED_WGSL, /@vertex\s+fn vs_webxr_stereo/);
  assert.match(WEBXR_STEREO_FOVEATED_WGSL, /@fragment\s+fn fs_webxr_stereo/);
  assert.match(WEBXR_STEREO_FOVEATED_WGSL, /xr\.sectionPlane\.xyz/);
  assert.match(WEBXR_STEREO_FOVEATED_WGSL, /inFovea/);
});

test('Two-hand hand tracking synthesizes live section-cut clipping plane and 1:1 manipulation deltas', () => {
  const left = {
    handedness: 'left',
    pinchStrength: 0.92,
    indexTipMM: [-180, 620, 480],
    thumbTipMM: [-176, 618, 476],
    palmNormal: [0, -1, 0],
    tracked: true,
  };
  const right = {
    handedness: 'right',
    pinchStrength: 0.95,
    indexTipMM: [180, 620, 480],
    thumbTipMM: [176, 618, 476],
    palmNormal: [0, -1, 0],
    tracked: true,
  };

  const plane = evaluateTwoHandSectionPlane(left, right);
  assert.equal(plane.active, true);
  assert.equal(plane.spanWidthMM, 360);
  assert.equal(plane.gizmoCornersMM.length, 4);
  // Center lies exactly on plane: dot(n, center) + offset == 0
  const dotC =
    plane.normal[0] * plane.centerMM[0] +
    plane.normal[1] * plane.centerMM[1] +
    plane.normal[2] * plane.centerMM[2] +
    plane.offsetMM;
  assert.ok(Math.abs(dotC) < 1e-3);

  // Two-hand zoom-in & yaw gesture
  const nextLeft = { ...left, indexTipMM: [-220, 600, 480] };
  const nextRight = { ...right, indexTipMM: [220, 640, 480] };
  const manip = evaluatePinchManipulation(left, right, nextLeft, nextRight);
  assert.equal(manip.mode, 'two-hand-manipulate');
  assert.ok(manip.scaleRatio > 1.2, `expected scale up > 1.2, got ${manip.scaleRatio}`);
  assert.ok(Math.abs(manip.yawDeltaRad) > 0.05);
});

test('measureSpatialSnapDistance snaps bolt-hole centers with < 0.5 mm accuracy', () => {
  const targets = [
    { id: 'hole_A', kind: 'bolt-hole-center', partId: 'frame_rail', positionMM: [-150, 700, 350], diameterMM: 10 },
    { id: 'hole_B', kind: 'bolt-hole-center', partId: 'frame_rail', positionMM: [150, 700, 350], diameterMM: 10 },
  ];

  // Probe points perturbed by ~7 mm hand jitter still snap to exact 300.000 mm hole center distance
  const res = measureSpatialSnapDistance([-144.2, 704.1, 352.5], [155.3, 696.4, 347.9], targets, 15);
  assert.equal(res.startSnap, 'bolt-hole-center');
  assert.equal(res.endSnap, 'bolt-hole-center');
  assert.equal(res.distanceMM, 300);
  assert.equal(res.meetsSubHalfMmAccuracy, true);
});

test('WebXrCollabSession merges XR headset and desktop avatars + CRDT face-pinned review pins', () => {
  const xrSession = new WebXrCollabSession();
  const desktopSession = new WebXrCollabSession();

  xrSession.upsertParticipant(
    {
      userId: 'u_xr',
      displayName: 'Lead Designer (Vision Pro)',
      deviceMode: 'xr-headset',
      colorHex: '#38bdf8',
      headPositionMM: [0, -300, 950],
      gazeDir: [0, 1, -0.2],
    },
    1000,
  );
  xrSession.addReviewPin({
    pinId: 'pin-battery-clearance',
    partId: 'battery_pack',
    positionMM: [45, 720, 310],
    normal: [0, -1, 0],
    author: 'Lead Designer',
    comment: 'Increase cooling duct clearance by 4 mm',
    timestampMs: 1050,
  });

  desktopSession.upsertParticipant(
    {
      userId: 'u_desk',
      displayName: 'Chassis Engineer (Desktop)',
      deviceMode: 'desktop',
      colorHex: '#34d399',
      headPositionMM: [420, -450, 1100],
      gazeDir: [-0.3, 0.9, -0.25],
    },
    1100,
  );

  desktopSession.mergeRemoteState({
    participants: xrSession.getParticipants(),
    pins: xrSession.getReviewPins(),
  });

  assert.equal(desktopSession.getParticipants().length, 2);
  assert.equal(desktopSession.getReviewPins().length, 1);
  assert.equal(desktopSession.getReviewPins()[0].pinId, 'pin-battery-clearance');
});

test('benchmarkWebXrChassisStereo90Fps sustains 90fps stereo on 1.2M-triangle electric scooter chassis with < 0.5 mm snap', () => {
  const bench = benchmarkWebXrChassisStereo90Fps();
  assert.equal(bench.totalTriangles, 1_200_000);
  assert.equal(bench.meetsStereo90Fps, true, `estimatedFrameMs ${bench.estimatedFrameMs}ms exceeded 11.11ms`);
  assert.ok(bench.foveationSavingsPct > 35, `expected foveation pixel savings > 35%, got ${bench.foveationSavingsPct}%`);
  assert.equal(bench.meetsSnapAccuracy05mm, true);
  assert.ok(bench.boltHoleSnapErrorMM < 0.5);

  // Also verify stereo IPD eye separation
  const plan = planWebXrStereoFrame(
    { positionMM: [0, 0, 900], orientation: [0, 0, 0, 1] },
    [{ partId: 'p1', centerMM: [0, 700, 900], radiusMM: 120, lod0Triangles: 5000, lod1Triangles: 2000, lod2Triangles: 500 }],
    { ipdMM: 64, realScaleFactor: 1.0 },
  );
  const eyeDist = Math.hypot(
    plan.rightEye.positionMM[0] - plan.leftEye.positionMM[0],
    plan.rightEye.positionMM[1] - plan.leftEye.positionMM[1],
    plan.rightEye.positionMM[2] - plan.leftEye.positionMM[2],
  );
  assert.ok(Math.abs(eyeDist - 64) < 1e-6);
});
