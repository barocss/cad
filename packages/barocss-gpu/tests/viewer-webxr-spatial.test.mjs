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

test('#3938 [1]: evaluateTwoHandSectionPlane builds an orthonormal basis & 2D gizmo quad when avgPalm is parallel to handAxis', () => {
  const cases = [
    { leftTip: [0, 0, 0], rightTip: [0, 0, 200], palm: [0, 0, 1], axis: [0, 0, 1] },
    { leftTip: [0, 0, 0], rightTip: [0, 0, 200], palm: [0, 0, -1], axis: [0, 0, 1] },
    { leftTip: [0, 0, 0], rightTip: [0, 200, 0], palm: [0, 1, 0], axis: [0, 1, 0] },
  ];
  for (const c of cases) {
    const left = {
      handedness: 'left',
      pinchStrength: 0.9,
      indexTipMM: c.leftTip,
      thumbTipMM: c.leftTip,
      palmNormal: c.palm,
      tracked: true,
    };
    const right = {
      handedness: 'right',
      pinchStrength: 0.9,
      indexTipMM: c.rightTip,
      thumbTipMM: c.rightTip,
      palmNormal: c.palm,
      tracked: true,
    };
    const plane = evaluateTwoHandSectionPlane(left, right);
    assert.equal(plane.active, true);
    const nLen = Math.hypot(...plane.normal);
    assert.ok(Math.abs(nLen - 1) < 1e-6, `normal must be unit length, got ${nLen}`);
    const dotAxis =
      plane.normal[0] * c.axis[0] +
      plane.normal[1] * c.axis[1] +
      plane.normal[2] * c.axis[2];
    assert.ok(Math.abs(dotAxis) < 1e-6, `normal must be orthogonal to handAxis, got dot=${dotAxis}`);

    // Gizmo quad must be a non-degenerate 2D rectangle (edge01 perpendicular to edge03, area > 0)
    const [c0, c1, , c3] = plane.gizmoCornersMM;
    const e1 = [c1[0] - c0[0], c1[1] - c0[1], c1[2] - c0[2]];
    const e2 = [c3[0] - c0[0], c3[1] - c0[1], c3[2] - c0[2]];
    const l1 = Math.hypot(...e1);
    const l2 = Math.hypot(...e2);
    assert.ok(l1 > 100 && l2 > 100, `gizmo quad sides must be non-degenerate (${l1}, ${l2})`);
    const edgeDot = (e1[0] * e2[0] + e1[1] * e2[1] + e1[2] * e2[2]) / (l1 * l2);
    assert.ok(Math.abs(edgeDot) < 1e-6, `gizmo quad edges must be orthogonal, got cos=${edgeDot}`);
  }

  assert.throws(
    () =>
      evaluateTwoHandSectionPlane(
        { handedness: 'left', pinchStrength: 0.9, indexTipMM: [Number.NaN, 0, 0], thumbTipMM: [0, 0, 0], palmNormal: [0, 0, 1], tracked: true },
        { handedness: 'right', pinchStrength: 0.9, indexTipMM: [100, 0, 0], thumbTipMM: [100, 0, 0], palmNormal: [0, 0, 1], tracked: true },
      ),
    RangeError,
  );
});

test('#3938 [2]: evaluatePinchManipulation wraps yawDeltaRad cleanly across ±π and guards non-finite active poses', () => {
  const mkHand = (handedness, tip) => ({
    handedness,
    pinchStrength: 0.9,
    indexTipMM: tip,
    thumbTipMM: tip,
    palmNormal: [0, 0, 1],
    tracked: true,
  });

  // +179° -> -179° should produce +2° (+0.0349 rad), NOT -358° (-6.248 rad)
  const rad179 = (179 * Math.PI) / 180;
  const r = 100;
  const prevL = mkHand('left', [0, 0, 0]);
  const prevR = mkHand('right', [r * Math.cos(rad179), r * Math.sin(rad179), 0]);
  const currL = mkHand('left', [0, 0, 0]);
  const currR = mkHand('right', [r * Math.cos(-rad179), r * Math.sin(-rad179), 0]);

  const fwd = evaluatePinchManipulation(prevL, prevR, currL, currR);
  assert.equal(fwd.mode, 'two-hand-manipulate');
  const expectedTwoDeg = (2 * Math.PI) / 180;
  assert.ok(Math.abs(fwd.yawDeltaRad - expectedTwoDeg) < 1e-6, `expected +2deg (+0.0349), got ${fwd.yawDeltaRad}`);

  // Reverse -179° -> +179° should produce -2° (-0.0349 rad)
  const rev = evaluatePinchManipulation(currL, currR, prevL, prevR);
  assert.ok(Math.abs(rev.yawDeltaRad + expectedTwoDeg) < 1e-6, `expected -2deg (-0.0349), got ${rev.yawDeltaRad}`);

  // Non-finite active hand tip throws RangeError
  assert.throws(
    () => evaluatePinchManipulation(prevL, prevR, mkHand('left', [Number.POSITIVE_INFINITY, 0, 0]), currR),
    RangeError,
  );
});

test('#3938 [3]: planWebXrStereoFrame guards NaN/Infinity config, normalizes non-unit/zero quats, and rejects non-finite headPose', () => {
  const part = {
    partId: 'p1',
    centerMM: [0, 600, 900],
    radiusMM: 100,
    lod0Triangles: 4000,
    lod1Triangles: 1500,
    lod2Triangles: 500,
  };
  for (const quat of [
    [0, 0, 2, 2], // non-unit quaternion
    [0, 0, 0, 0], // zero quaternion -> identity fallback
    [Number.NaN, 0, 0, 1], // NaN quaternion -> identity fallback
  ]) {
    const plan = planWebXrStereoFrame(
      { positionMM: [0, 0, 900], orientation: quat },
      [part],
      {
        ipdMM: Number.NaN,
        realScaleFactor: Number.POSITIVE_INFINITY,
        innerRadius: Number.NaN,
        peripheralRate: Number.NaN,
        targetRefreshHz: Number.NaN,
      },
    );
    assert.ok(Number.isFinite(plan.ipdMM) && plan.ipdMM === 63);
    assert.ok(Number.isFinite(plan.realScaleFactor) && plan.realScaleFactor === 1);
    assert.ok(Number.isFinite(plan.foveationPixelSavingsRatio));
    assert.ok(Number.isFinite(plan.estimatedFrameMs));
    assert.ok(Number.isFinite(plan.targetFrameBudgetMs));
    assert.ok(plan.leftEye.positionMM.every(Number.isFinite));
    assert.ok(plan.rightEye.positionMM.every(Number.isFinite));

    // Eye camera basis must remain strictly orthonormal
    const { forward: f, right: r, up: u } = plan.leftEye;
    assert.ok(Math.abs(Math.hypot(...f) - 1) < 1e-6);
    assert.ok(Math.abs(Math.hypot(...r) - 1) < 1e-6);
    assert.ok(Math.abs(Math.hypot(...u) - 1) < 1e-6);
    assert.ok(Math.abs(f[0] * r[0] + f[1] * r[1] + f[2] * r[2]) < 1e-6);
    assert.ok(Math.abs(r[0] * u[0] + r[1] * u[1] + r[2] * u[2]) < 1e-6);
    assert.ok(Math.abs(f[0] * u[0] + f[1] * u[1] + f[2] * u[2]) < 1e-6);
  }

  assert.throws(
    () => planWebXrStereoFrame({ positionMM: [Number.NaN, 0, 0], orientation: [0, 0, 0, 1] }, [part]),
    RangeError,
  );
});

test('#3938 [4]: measureSpatialSnapDistance requires both endpoints snapped for meetsSubHalfMmAccuracy and validates snapRadiusMM', () => {
  // Unsnapped ('free') endpoints with snapRadiusMM < 0.5 MUST report meetsSubHalfMmAccuracy = false
  const freeSmall = measureSpatialSnapDistance([0, 0, 0], [100, 0, 0], [], 0.2);
  assert.equal(freeSmall.startSnap, 'free');
  assert.equal(freeSmall.endSnap, 'free');
  assert.equal(freeSmall.meetsSubHalfMmAccuracy, false);

  // Only one endpoint snapped -> still false!
  const oneTarget = [{ id: 'v0', kind: 'vertex', partId: 'p1', positionMM: [0, 0, 0] }];
  const halfFree = measureSpatialSnapDistance([0.05, 0, 0], [100, 0, 0], oneTarget, 0.2);
  assert.equal(halfFree.startSnap, 'vertex');
  assert.equal(halfFree.endSnap, 'free');
  assert.equal(halfFree.meetsSubHalfMmAccuracy, false);

  // Negative, NaN, Infinity snapRadiusMM & non-finite probe coords -> RangeError
  for (const badRadius of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => measureSpatialSnapDistance([0, 0, 0], [10, 0, 0], [], badRadius),
      RangeError,
    );
  }
  assert.throws(() => measureSpatialSnapDistance([Number.NaN, 0, 0], [10, 0, 0], [], 5), RangeError);
});

test('#3938 [5]: WebXrCollabSession.mergeRemoteState ignores poisoned lamportClock/updatedAtMs without corrupting local clock', () => {
  const session = new WebXrCollabSession();
  const basePin = {
    pinId: 'pin-valid',
    partId: 'frame',
    positionMM: [10, 20, 30],
    normal: [0, 0, 1],
    author: 'Peer',
    comment: 'Valid remote note',
    resolved: false,
    lamportClock: 5,
    updatedAtMs: 2000,
  };

  session.mergeRemoteState({
    pins: [
      basePin,
      { ...basePin, pinId: 'pin-inf', lamportClock: Number.POSITIVE_INFINITY },
      { ...basePin, pinId: 'pin-nan', lamportClock: Number.NaN },
      { ...basePin, pinId: 'pin-neg', lamportClock: -3 },
      { ...basePin, pinId: 'pin-frac', lamportClock: 7.5 },
      { ...basePin, pinId: 'pin-maxsafe', lamportClock: Number.MAX_SAFE_INTEGER },
      { ...basePin, pinId: 'pin-bad-ts', lamportClock: 8, updatedAtMs: Number.NaN },
    ],
  });

  // Only the valid pin merged
  assert.equal(session.getReviewPins().length, 1);
  assert.equal(session.getReviewPins()[0].pinId, 'pin-valid');

  // Local clock advanced cleanly to 5, so next local pin gets lamportClock === 6 (never Infinity/NaN)
  const localPin = session.addReviewPin({
    pinId: 'pin-local',
    partId: 'frame',
    positionMM: [1, 2, 3],
    normal: [0, 1, 0],
    author: 'Local',
    comment: 'Follow-up',
    timestampMs: 3000,
  });
  assert.equal(localPin.lamportClock, 6);
  assert.ok(Number.isSafeInteger(localPin.lamportClock));
});
