import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultRender, offsetsAt, type RenderCamera } from '@barocss/cad-model/doc';
import { OrbitCamera } from '../src/viewport/camera';
import {
  cloneRenderCamera,
  sameRenderCamera,
  syncTurntableCamera,
  turntableBaseFromCamera,
  turntableCameraAt,
  turntableDuration,
  turntableYawOffset,
  type TurntableCameraPort,
  type TurntableSyncState,
} from '../src/viewport/turntableCamera';

function makeViewport(initial?: Partial<RenderCamera>) {
  const orbit = new OrbitCamera();
  if (initial?.target) orbit.target = [...initial.target];
  if (initial?.distance !== undefined) orbit.distance = initial.distance;
  if (initial?.yaw !== undefined) orbit.yaw = initial.yaw;
  if (initial?.pitch !== undefined) orbit.pitch = initial.pitch;
  if (initial?.fovY !== undefined) orbit.fovY = initial.fovY;
  if (initial?.ortho !== undefined) orbit.ortho = initial.ortho;

  let setCalls = 0;
  const port: TurntableCameraPort = {
    getCamera() {
      return {
        target: [...orbit.target] as [number, number, number],
        distance: orbit.distance,
        yaw: orbit.yaw,
        pitch: orbit.pitch,
        fovY: orbit.fovY,
        ortho: orbit.ortho,
      };
    },
    setCamera(next: RenderCamera) {
      setCalls += 1;
      orbit.target = [...next.target];
      orbit.distance = next.distance;
      orbit.yaw = next.yaw;
      orbit.pitch = next.pitch;
      orbit.fovY = next.fovY;
      orbit.ortho = next.ortho;
    },
  };

  return {
    orbit,
    port,
    get setCalls() { return setCalls; },
    snapshot() {
      const basis = orbit.basis();
      return {
        camera: port.getCamera(),
        eye: basis.eye,
        target: [...orbit.target] as [number, number, number],
        forward: basis.forward,
        right: basis.right,
        up: basis.up,
      };
    },
  };
}

function assertVec3Close(actual: readonly number[], expected: readonly number[], label: string, eps = 1e-9) {
  for (let i = 0; i < 3; i++) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) <= eps,
      `${label}[${i}]: expected ${expected[i]}, got ${actual[i]}`,
    );
  }
}

function assertPoseIdentical(
  actual: ReturnType<ReturnType<typeof makeViewport>['snapshot']>,
  expected: ReturnType<ReturnType<typeof makeViewport>['snapshot']>,
  label: string,
) {
  assert.ok(sameRenderCamera(actual.camera, expected.camera), `${label}: RenderCamera mismatch`);
  assertVec3Close(actual.eye, expected.eye, `${label}.eye`);
  assertVec3Close(actual.target, expected.target, `${label}.target`);
  assertVec3Close(actual.up, expected.up, `${label}.up`);
  assertVec3Close(actual.forward, expected.forward, `${label}.forward`);
}

test('#608: pre-Play seeks (0s, 1s, 2s) deterministically rotate camera without requiring Play first', () => {
  const vp = makeViewport();
  const initial = vp.snapshot();
  const state: TurntableSyncState = { base: null, lastApplied: null };

  // Enable turntable at t = 0s in Render workspace: anchors base without moving camera.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0, duration: 4, viewport: vp.port });
  assert.equal(vp.setCalls, 0);
  assertPoseIdentical(vp.snapshot(), initial, 't=0 anchor');

  // Seek to 1.00s via 100 x 0.01s steps (Home -> ArrowRight x 100) before ever pressing Play.
  for (let i = 1; i <= 100; i++) {
    const t = Math.round(i) / 100;
    syncTurntableCamera(state, { rendering: true, turntable: true, time: t, duration: 4, viewport: vp.port });
  }
  const at1s = vp.snapshot();
  assert.ok(Math.abs(at1s.camera.yaw - (initial.camera.yaw + Math.PI / 2)) <= 1e-12, 't=1s rotates by +90°');
  assert.ok(sameRenderCamera(state.base, initial.camera), '100 incremental seeks must not drift base camera');

  // Seek to 2.00s -> +180°.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 2, duration: 4, viewport: vp.port });
  const at2s = vp.snapshot();
  assert.ok(Math.abs(at2s.camera.yaw - (initial.camera.yaw + Math.PI)) <= 1e-12, 't=2s rotates by +180°');

  // Home (0s) returns to exact initial camera.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0, duration: 4, viewport: vp.port });
  assertPoseIdentical(vp.snapshot(), initial, 'Home after pre-Play seek');
});

test('#608: Play/Pause x0 vs x1 vs x2 produces identical camera at t=1.00s and keeps paused camera on Pause', () => {
  const vp = makeViewport();
  const initial = vp.snapshot();
  const state: TurntableSyncState = { base: null, lastApplied: null };
  const duration = 4;

  // Enter Render + Turntable ON at t = 0s.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0, duration, viewport: vp.port });

  // Cycle 0 (before any Play): seek Home -> 100 x 0.01s -> t = 1.00s.
  for (let i = 1; i <= 100; i++) {
    syncTurntableCamera(state, { rendering: true, turntable: true, time: i / 100, duration, viewport: vp.port });
  }
  const seek1sBeforePlay = vp.snapshot();
  assert.ok(Math.abs(seek1sBeforePlay.camera.yaw - (initial.camera.yaw + Math.PI / 2)) <= 1e-12);

  // Cycle 1: Play from 1.00s -> advance frames to 1.43s -> Pause.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 1.0, duration, viewport: vp.port });
  for (const t of [1.05, 1.15, 1.28, 1.43]) {
    syncTurntableCamera(state, { rendering: true, turntable: true, time: t, duration, viewport: vp.port });
  }
  const pausedAt143 = vp.snapshot();
  // Pause does NOT snap camera back to t=0; it stays at t=1.43s.
  assert.ok(
    Math.abs(pausedAt143.camera.yaw - (initial.camera.yaw + turntableYawOffset(1.43, duration))) <= 1e-12,
    'Pause keeps camera at paused timeline time (1.43s)',
  );

  // Home (0s) -> ArrowRight x 100 -> 1.00s after 1 Play/Pause cycle.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0, duration, viewport: vp.port });
  assertPoseIdentical(vp.snapshot(), initial, 'Home after 1st Play/Pause');
  for (let i = 1; i <= 100; i++) {
    syncTurntableCamera(state, { rendering: true, turntable: true, time: i / 100, duration, viewport: vp.port });
  }
  const seek1sAfterPlay1 = vp.snapshot();
  assertPoseIdentical(seek1sAfterPlay1, seek1sBeforePlay, 't=1.00s after 1 Play/Pause vs before Play');

  // Cycle 2: Play from 1.00s -> wrap across 4.00s -> pause at 0.37s.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 1.0, duration, viewport: vp.port });
  for (const t of [1.6, 2.5, 3.8, 0.37]) {
    syncTurntableCamera(state, { rendering: true, turntable: true, time: t, duration, viewport: vp.port });
  }
  const pausedAt037 = vp.snapshot();
  assert.ok(Math.abs(pausedAt037.camera.yaw - (initial.camera.yaw + turntableYawOffset(0.37, duration))) <= 1e-12);

  // Home (0s) -> exact initial pose, then 1.00s -> exact same pose as Cycle 0 and Cycle 1!
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0, duration, viewport: vp.port });
  assertPoseIdentical(vp.snapshot(), initial, 'Home after 2nd Play/Pause');
  for (let i = 1; i <= 100; i++) {
    syncTurntableCamera(state, { rendering: true, turntable: true, time: i / 100, duration, viewport: vp.port });
  }
  const seek1sAfterPlay2 = vp.snapshot();
  assertPoseIdentical(seek1sAfterPlay2, seek1sBeforePlay, 't=1.00s after 2 Play/Pauses vs before Play');
});

test('#608: manual orbit, pan, zoom, and FOV changes rebase base camera continuously without jump', () => {
  const vp = makeViewport();
  const initial = vp.snapshot();
  const state: TurntableSyncState = { base: null, lastApplied: null };
  const duration = 4;

  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0, duration, viewport: vp.port });
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 1, duration, viewport: vp.port });

  // User manually orbits, pans, zooms, and adjusts FOV at t = 1.00s.
  vp.orbit.orbit(50, -20);
  vp.orbit.pan(12, -8, 900);
  vp.orbit.zoom(0.85, 0, 0);
  vp.orbit.fovY = (45 * Math.PI) / 180;
  const afterManualEdit = vp.snapshot();

  // Clicking Play at t = 1.00s rebases cleanly with zero camera jump.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 1, duration, viewport: vp.port });
  assertPoseIdentical(vp.snapshot(), afterManualEdit, 'Play rebase at t=1s has zero jump');

  const expectedBase = turntableBaseFromCamera(afterManualEdit.camera, 1, duration);
  assert.ok(sameRenderCamera(state.base, expectedBase), 'base camera equals inverse turntable pose');

  // Seeking to t = 2.00s rotates +90° from the manually edited view while preserving target/distance/pitch/fovY.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 2, duration, viewport: vp.port });
  const at2s = vp.snapshot();
  assert.ok(sameRenderCamera(at2s.camera, turntableCameraAt(expectedBase, 2, duration)));
  assert.ok(Math.abs(at2s.camera.yaw - (afterManualEdit.camera.yaw + Math.PI / 2)) <= 1e-9);
  assert.ok(Math.abs(at2s.camera.fovY - afterManualEdit.camera.fovY) <= 1e-12);
  assertVec3Close(at2s.target, afterManualEdit.target, 'manual pan preserved at t=2s');

  // Seeking back to t = 1.00s restores the exact manually edited pose, and t = 0s returns to expectedBase.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 1, duration, viewport: vp.port });
  assertPoseIdentical(vp.snapshot(), afterManualEdit, 't=1s matches manual edit');
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0, duration, viewport: vp.port });
  assert.ok(sameRenderCamera(vp.snapshot().camera, expectedBase), 't=0s matches rebased camera');
  assert.notEqual(vp.snapshot().camera.yaw, initial.camera.yaw);
});

test('#608: manual orbit during active playback stays continuous with no snap-back', () => {
  const vp = makeViewport();
  const state: TurntableSyncState = { base: null, lastApplied: null };
  const duration = 4;

  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0, duration, viewport: vp.port });
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0.5, duration, viewport: vp.port });

  // User drags orbit right between frame t=0.50 and frame t=0.52.
  const yawBeforeDrag = vp.orbit.yaw;
  vp.orbit.orbit(-40, 10);
  const deltaYaw = vp.orbit.yaw - yawBeforeDrag;
  const draggedPitch = vp.orbit.pitch;

  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0.52, duration, viewport: vp.port });
  const expectedYaw = yawBeforeDrag + deltaYaw + turntableYawOffset(0.02, duration);
  assert.ok(Math.abs(vp.orbit.yaw - expectedYaw) <= 1e-9, 'playback continues smoothly from dragged yaw');
  assert.ok(Math.abs(vp.orbit.pitch - draggedPitch) <= 1e-12, 'playback preserves dragged pitch');
});

test('#608: Turntable off/on and Render workspace exit/re-entry behave deterministically', () => {
  const vp = makeViewport();
  const initial = vp.snapshot();
  const state: TurntableSyncState = { base: null, lastApplied: null };
  const duration = 4;

  // Enable turntable and seek to t = 1.00s.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0, duration, viewport: vp.port });
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 1, duration, viewport: vp.port });
  const at1s = vp.snapshot();

  // Turn Turntable OFF: preserves current camera (no jump), clears anchor, ignores seeks.
  syncTurntableCamera(state, { rendering: true, turntable: false, time: 1, duration, viewport: vp.port });
  assert.equal(state.base, null);
  assertPoseIdentical(vp.snapshot(), at1s, 'Turntable OFF preserves camera');

  syncTurntableCamera(state, { rendering: true, turntable: false, time: 2.5, duration, viewport: vp.port });
  assertPoseIdentical(vp.snapshot(), at1s, 'Seeks while Turntable OFF do not move camera');

  // Turn Turntable back ON at t = 1.00s without moving camera: recovers exact original base!
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 1, duration, viewport: vp.port });
  assertPoseIdentical(vp.snapshot(), at1s, 'Turntable ON at t=1s does not jump');
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0, duration, viewport: vp.port });
  assertPoseIdentical(vp.snapshot(), initial, 'Home recovers exact initial camera after OFF/ON at t=1s');

  // Leave Render workspace, orbit in Design workspace, then re-enter Render at t = 0s.
  syncTurntableCamera(state, { rendering: false, turntable: true, time: 0, duration, viewport: vp.port });
  assert.equal(state.base, null);
  vp.orbit.orbit(75, 15);
  const designCamera = vp.snapshot();

  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0, duration, viewport: vp.port });
  assertPoseIdentical(vp.snapshot(), designCamera, 'Re-entering Render anchors to new Design camera');
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 1, duration, viewport: vp.port });
  assert.ok(Math.abs(vp.orbit.yaw - (designCamera.camera.yaw + Math.PI / 2)) <= 1e-9);
});

test('#608: duration changes and invalid durations remain deterministic and finite', () => {
  const vp = makeViewport();
  const initial = vp.snapshot();
  const state: TurntableSyncState = { base: null, lastApplied: null };

  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0, duration: 4, viewport: vp.port });
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 1, duration: 4, viewport: vp.port });
  const at1sDur4 = vp.snapshot();

  // Double duration from 4s -> 8s at t = 1s: yaw halves from +90° to +45° around the same base.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 1, duration: 8, viewport: vp.port });
  assert.ok(Math.abs(vp.orbit.yaw - (initial.camera.yaw + Math.PI / 4)) <= 1e-12);

  // Restore duration to 4s -> exact same pose as before.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 1, duration: 4, viewport: vp.port });
  assertPoseIdentical(vp.snapshot(), at1sDur4, 'Restoring duration restores exact pose');

  // Edge durations clamp safely to >= 0.1s.
  assert.equal(turntableDuration(0), 0.1);
  assert.equal(turntableDuration(-5), 0.1);
  assert.equal(turntableDuration(Number.NaN), 4);
  assert.ok(Number.isFinite(turntableYawOffset(1, 0)));
});

test('#608: body animation tracks and video export sweep stay intact without clobbering base camera', () => {
  const render = defaultRender();
  render.animation = {
    duration: 4,
    turntable: true,
    tracks: {
      'body-0': [
        { t: 0, offset: [0, 0, 0] },
        { t: 2, offset: [20, 0, 0] },
        { t: 4, offset: [20, 10, 0] },
      ],
    },
  };

  const vp = makeViewport();
  const initial = vp.snapshot();
  const state: TurntableSyncState = { base: null, lastApplied: null };

  // Seek to t = 1.00s before clicking Export video.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0, duration: 4, viewport: vp.port });
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 1, duration: 4, viewport: vp.port });
  const preExport1s = vp.snapshot();

  // Simulate exportRenderVideo(): sync at current time (1.00s), then sweep 0..4s at 30fps.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 1, duration: 4, viewport: vp.port });
  const fps = 30;
  const frames = Math.ceil(render.animation.duration * fps) + 1;
  const recorded: { t: number; camera: RenderCamera; offset: [number, number, number] }[] = [];
  for (let i = 0; i < frames; i++) {
    const t = Math.min(render.animation.duration, i / fps);
    syncTurntableCamera(state, { rendering: true, turntable: true, time: t, duration: render.animation.duration, viewport: vp.port });
    recorded.push({
      t,
      camera: cloneRenderCamera(vp.port.getCamera()),
      offset: offsetsAt(render.animation, t).get('body-0')!,
    });
  }

  // Frame 0 starts at exact t = 0 base camera (NOT the 90°-rotated pre-export camera!).
  assert.ok(sameRenderCamera(recorded[0].camera, initial.camera), 'video frame 0 starts at t=0 base camera');
  assertVec3Close(recorded[0].offset, [0, 0, 0], 'frame 0 body offset');

  // Frame 30 (t = 1.00s) matches pre-export t = 1.00s camera and interpolated body offset [10, 0, 0].
  assert.ok(sameRenderCamera(recorded[30].camera, preExport1s.camera), 'video frame 30 matches t=1s camera');
  assertVec3Close(recorded[30].offset, [10, 0, 0], 'frame 30 body offset');

  // Frame 60 (t = 2.00s) has +180° yaw and offset [20, 0, 0].
  assert.ok(Math.abs(recorded[60].camera.yaw - (initial.camera.yaw + Math.PI)) <= 1e-12);
  assertVec3Close(recorded[60].offset, [20, 0, 0], 'frame 60 body offset');

  // Frame 120 (t = 4.00s) completes 360° rotation and reaches final body offset [20, 10, 0].
  assert.ok(Math.abs(recorded[120].camera.yaw - (initial.camera.yaw + 2 * Math.PI)) <= 1e-12);
  assertVec3Close(recorded[120].offset, [20, 10, 0], 'frame 120 body offset');

  // Post-export seeks to Home (0s) and 1.00s remain bit-for-bit deterministic.
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 0, duration: 4, viewport: vp.port });
  assertPoseIdentical(vp.snapshot(), initial, 'Home after video export');
  syncTurntableCamera(state, { rendering: true, turntable: true, time: 1, duration: 4, viewport: vp.port });
  assertPoseIdentical(vp.snapshot(), preExport1s, 't=1s after video export');
});
