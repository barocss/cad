import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../../../', import.meta.url);
const built = await build({
  stdin: {
    contents: `
export {
  SIX_DOF_RAW_AXIS_CLAMP,
  computePivotOrbitCamera,
  computeSixDofCameraStep,
  computeSurfaceStoppedZoomCamera,
  createDefaultSixDofConfig,
  mapSixDofMotion,
  mergeSixDofConfig,
  recenterOrthographicCameraDepth,
  resetSixDofAxes,
  resolveTracedPivot,
  restoreDefaultSixDofConfig,
} from './packages/barocss-viewer/src/viewer-navigation.ts';
export {
  HID_USAGE_MULTI_AXIS_CONTROLLER,
  HID_USAGE_PAGE_GENERIC_DESKTOP,
  OPEN_AXIS_DEFAULT_URL,
  createOpenAxisBridgeAdapter,
  createSixDofNavigationController,
  createWebHidSixDofAdapter,
  parseOpenAxisMessage,
  parseSixDofHidReport,
  validateOpenAxisUrl,
} from './packages/barocss-viewer/src/six-dof-input.ts';
export {
  projectScenePointToNdc,
  resolveCameraProjectionBasis,
} from './packages/barocss-viewer/src/camera-projection.ts';
export { attachViewerPointerControls } from './packages/barocss-viewer/src/viewer-controls.ts';
`,
    resolveDir: root.pathname,
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  plugins: [{
    name: 'own-source',
    setup(builder) {
      builder.onResolve({ filter: /^@barocss\// }, async ({ path }) => {
        const parts = path.split('/');
        const directory = new URL('packages/barocss-' + parts[1] + '/', root);
        const manifest = JSON.parse(await readFile(new URL('package.json', directory), 'utf8'));
        const entry = manifest.exports[parts.length === 2 ? '.' : './' + parts.slice(2).join('/')];
        return { path: new URL(typeof entry === 'string' ? entry : entry.import, directory).pathname };
      });
    },
  }],
});

const tempDir = await mkdtemp(tmpdir() + '/barocss-six-dof-3876-');
const modFile = `${tempDir}/mod.mjs`;
await writeFile(modFile, built.outputFiles[0].text, 'utf8');
const mod = await import(pathToFileURL(modFile).href);
test.after(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

const {
  SIX_DOF_RAW_AXIS_CLAMP,
  computePivotOrbitCamera,
  computeSixDofCameraStep,
  computeSurfaceStoppedZoomCamera,
  createDefaultSixDofConfig,
  mapSixDofMotion,
  mergeSixDofConfig,
  recenterOrthographicCameraDepth,
  resetSixDofAxes,
  resolveTracedPivot,
  restoreDefaultSixDofConfig,
  HID_USAGE_MULTI_AXIS_CONTROLLER,
  HID_USAGE_PAGE_GENERIC_DESKTOP,
  OPEN_AXIS_DEFAULT_URL,
  createOpenAxisBridgeAdapter,
  createSixDofNavigationController,
  createWebHidSixDofAdapter,
  parseOpenAxisMessage,
  parseSixDofHidReport,
  validateOpenAxisUrl,
  projectScenePointToNdc,
  resolveCameraProjectionBasis,
  attachViewerPointerControls,
} = mod;

function createMockHidDevice({ vendorId, productId, productName, usagePage = HID_USAGE_PAGE_GENERIC_DESKTOP, usage = HID_USAGE_MULTI_AXIS_CONTROLLER, failOpen = false }) {
  const listeners = new Set();
  const device = {
    vendorId,
    productId,
    productName,
    opened: false,
    collections: [{ usagePage, usage, inputReports: [{ reportId: 1 }, { reportId: 2 }] }],
    async open() {
      if (failOpen) throw new Error('Simulated busy HID receiver');
      device.opened = true;
    },
    async close() {
      device.opened = false;
    },
    addEventListener(type, fn) {
      if (type === 'inputreport') listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'inputreport') listeners.delete(fn);
    },
    emitReport(reportId, int16Values) {
      const buf = new ArrayBuffer(int16Values.length * 2);
      const dv = new DataView(buf);
      for (let i = 0; i < int16Values.length; i++) {
        dv.setInt16(i * 2, int16Values[i], true);
      }
      for (const fn of listeners) {
        fn({ device, reportId, data: dv });
      }
    },
  };
  return device;
}

function createMockWebSocketFactory() {
  const created = [];
  const factory = (url) => {
    const listeners = { open: new Set(), message: new Set(), error: new Set(), close: new Set() };
    const ws = {
      url,
      closed: false,
      addEventListener(type, fn) { listeners[type]?.add(fn); },
      removeEventListener(type, fn) { listeners[type]?.delete(fn); },
      close() {
        if (ws.closed) return;
        ws.closed = true;
        for (const fn of listeners.close) fn({});
      },
      listenerCounts() {
        return {
          open: listeners.open.size,
          message: listeners.message.size,
          error: listeners.error.size,
          close: listeners.close.size,
        };
      },
      triggerOpen() { for (const fn of listeners.open) fn({}); },
      triggerMessage(data) { for (const fn of listeners.message) fn({ data }); },
      triggerClose() { ws.closed = true; for (const fn of listeners.close) fn({}); },
      triggerError(err = new Error('socket error')) { for (const fn of listeners.error) fn(err); },
    };
    created.push(ws);
    return ws;
  };
  return { factory, created };
}

function makeCamera(overrides = {}) {
  return {
    eye: [0, 0, 10],
    target: [0, 0, 0],
    up: [0, 1, 0],
    fovY: 45,
    near: 0.01,
    far: 1000,
    ...overrides,
  };
}

test('#3876 AC1: Multi-device WebHID active listener monitors all eligible interfaces so idle wireless receivers never block active 6-DoF devices', async () => {
  // 3 simultaneous HID interfaces:
  // (1) busy/failing dongle, (2) idle wireless receiver emitting keep-alive zeros, (3) active wired 6-DoF mouse
  const busyReceiver = createMockHidDevice({ vendorId: 0x256f, productId: 0xc652, productName: 'Busy Receiver', failOpen: true });
  const idleReceiver = createMockHidDevice({ vendorId: 0x256f, productId: 0xc652, productName: 'Idle Wireless Receiver' });
  const activeMouse = createMockHidDevice({ vendorId: 0x256f, productId: 0xc635, productName: 'Active 6-DoF Controller' });

  const mockHid = {
    async getDevices() {
      return [busyReceiver, idleReceiver, activeMouse];
    },
    addEventListener() {},
    removeEventListener() {},
  };

  let camera = makeCamera({ eye: [0, 0, 10], target: [0, 0, 0] });
  const errors = [];
  const ctrl = createSixDofNavigationController({
    host: {
      getCamera: () => camera,
      setCamera: next => { camera = next; },
      pickCenterSurface: () => ({ pointScene: [0, 0, 0], distanceScene: Math.hypot(...camera.eye) }),
      isWindowFocused: () => true,
    },
    hid: mockHid,
    onError: e => errors.push(e),
  });

  const connected = await ctrl.connectWebHid();
  // Both non-failing eligible interfaces are opened simultaneously (idle receiver did NOT monopolize)
  assert.equal(connected.length, 2);
  assert.equal(idleReceiver.opened, true);
  assert.equal(activeMouse.opened, true);
  assert.equal(errors.length, 1);

  // Idle receiver sends zero keep-alive reports -> must NOT claim active device or move camera
  idleReceiver.emitReport(1, [0, 0, 0]);
  idleReceiver.emitReport(2, [0, 0, 0]);
  assert.equal(ctrl.getActiveDeviceId(), null);
  assert.deepEqual(camera.eye, [0, 0, 10]);

  // Active 6-DoF controller sends real 6-axis motion -> automatically becomes active device and moves camera!
  activeMouse.emitReport(1, [175, -70, -140, 35, 105, 70]);
  const activeId = ctrl.getActiveDeviceId();
  assert.ok(activeId !== null && activeId.startsWith('hid-256f-c635-'));
  const devicesAfter = ctrl.getConnectedDevices();
  assert.equal(devicesAfter.filter(d => d.active).length, 1);
  assert.equal(devicesAfter.find(d => d.active)?.name, 'Active 6-DoF Controller');
  assert.ok(Math.hypot(camera.eye[0], camera.eye[1], camera.eye[2] - 10) > 0.05, 'Camera must respond to active 6-DoF device');

  // Verify idle receiver zero keep-alive still cannot steal active state or halt motion
  idleReceiver.emitReport(1, [0, 0, 0]);
  assert.equal(ctrl.getActiveDeviceId(), activeId);

  await ctrl.dispose();
  assert.equal(idleReceiver.opened, false);
  assert.equal(activeMouse.opened, false);
});

test('#3876 AC2: keepHorizonLevel=true maps cap roll/twist strictly to world-up turntable spin without tilting camera up', () => {
  const cam0 = makeCamera({ eye: [6, 4, 8], target: [1, 1, 0], up: [0, 1, 0] });
  const pivot = [1, 1, 0];

  // Apply strong pure roll/twist (rz = +0.5 rad) AND combined pitch/yaw/roll with keepHorizonLevel: true
  const afterRoll = computePivotOrbitCamera(cam0, pivot, 0, 0, 0.5, {
    keepHorizonLevel: true,
    worldUp: [0, 1, 0],
  });
  // Camera up must stay strictly aligned with worldUp [0, 1, 0]
  assert.deepEqual(afterRoll.up, [0, 1, 0]);
  // Camera eye must have spun around Y axis by 0.5 rad (so XZ changed, Y stayed identical at 4!)
  assert.ok(Math.abs(afterRoll.eye[1] - 4) < 1e-12, `Expected Y unchanged under pure roll-to-spin, got ${afterRoll.eye[1]}`);
  const distBefore = Math.hypot(cam0.eye[0] - pivot[0], cam0.eye[1] - pivot[1], cam0.eye[2] - pivot[2]);
  const distAfter = Math.hypot(afterRoll.eye[0] - pivot[0], afterRoll.eye[1] - pivot[1], afterRoll.eye[2] - pivot[2]);
  assert.ok(Math.abs(distAfter - distBefore) < 1e-10, 'Orbit distance around pivot must be conserved');
  assert.ok(Math.hypot(afterRoll.eye[0] - cam0.eye[0], afterRoll.eye[2] - cam0.eye[2]) > 1.0, 'Roll input must drive world-up spin');

  // Basis right vector must remain strictly horizontal (dot(right, worldUp) === 0)
  const basisLevel = resolveCameraProjectionBasis(afterRoll, 16 / 9);
  assert.ok(Math.abs(basisLevel.right[1]) < 1e-12, `Horizon tilted! right.y = ${basisLevel.right[1]}`);

  // Contrast: keepHorizonLevel: false allows genuine roll tilt of camera.up
  const afterFreeRoll = computePivotOrbitCamera(cam0, pivot, 0, 0, 0.5, {
    keepHorizonLevel: false,
    worldUp: [0, 1, 0],
  });
  assert.ok(Math.abs(afterFreeRoll.up[0]) > 0.1 || Math.abs(afterFreeRoll.up[2]) > 0.1, 'Free 3-axis roll must tilt camera.up');

  // Custom Z-up worldUp also stays strictly level
  const zUpCam = makeCamera({ eye: [8, 6, 4], target: [0, 0, 0], up: [0, 0, 1] });
  const zUpStep = computeSixDofCameraStep(zUpCam, { tx: 0, ty: 0, tz: 0, rx: 0.2, ry: 0.3, rz: 0.8 }, {
    config: mergeSixDofConfig(createDefaultSixDofConfig(), { keepHorizonLevel: true, worldUp: [0, 0, 1] }),
    isWindowFocused: true,
    surfaceHitScene: [0, 0, 0],
  });
  assert.equal(zUpStep.changed, true);
  assert.deepEqual(zUpStep.camera.up, [0, 0, 1]);
  assert.equal(zUpStep.pivotIndicator.visible, true);
  assert.equal(zUpStep.pivotSource, 'surface');
});

test('#3876 AC3: stopZoomAtModel stops wheel, drag-zoom, and 6-DoF forward push at model surface; unfocused window & sketch mode are strictly isolated', () => {
  const surfaceZ = 2.0; // Model front face lies at z = 2.0
  const clearance = 0.25;
  let camera = makeCamera({ eye: [0, 0, 5.0], target: [0, 0, 0] });
  let focused = true;
  let sketchMode = false;

  const currentSurfaceDist = () => Math.max(0, camera.eye[2] - surfaceZ);

  const ctrl = createSixDofNavigationController({
    host: {
      getCamera: () => camera,
      setCamera: next => { camera = next; },
      pickCenterSurface: () => ({ pointScene: [0, 0, surfaceZ], distanceScene: currentSurfaceDist() }),
      isWindowFocused: () => focused,
      isSketchMode: () => sketchMode,
    },
    initialConfig: {
      stopZoomAtModel: true,
      minSurfaceClearanceScene: clearance,
      translationSpeed: 5,
    },
  });

  // 1. Huge wheel zoom burst toward model -> stops cleanly at surfaceZ + clearance (never penetrates!)
  for (let i = 0; i < 10; i++) {
    ctrl.applyWheelZoom(-2000);
  }
  assert.ok(camera.eye[2] >= surfaceZ + clearance - 1e-9, `Wheel zoom penetrated surface! eye.z=${camera.eye[2]}`);

  // 2. Reset eye & hammer with drag-zoom -> stops cleanly at exact same boundary!
  camera = makeCamera({ eye: [0, 0, 5.0], target: [0, 0, 0] });
  let dragStopped = false;
  for (let i = 0; i < 10; i++) {
    const r = ctrl.applyDragZoom(-500);
    if (r.stoppedAtModel) dragStopped = true;
  }
  assert.equal(dragStopped, true);
  assert.ok(camera.eye[2] >= surfaceZ + clearance - 1e-9, `Drag zoom penetrated surface! eye.z=${camera.eye[2]}`);

  // 3. Reset eye & hammer with 6-DoF forward cap push (+tz) -> stops cleanly at exact same boundary!
  camera = makeCamera({ eye: [0, 0, 5.0], target: [0, 0, 0] });
  let sixDofStopped = false;
  for (let i = 0; i < 30; i++) {
    const step = ctrl.applyRawMotion({ tz: 1.0 }, { deltaTimeSec: 0.05 });
    if (step.stoppedAtModel) sixDofStopped = true;
  }
  assert.equal(sixDofStopped, true);
  assert.ok(camera.eye[2] >= surfaceZ + clearance - 1e-9, `6-DoF forward push penetrated surface! eye.z=${camera.eye[2]}`);

  // Zooming OUT must still work smoothly even when parked at surface clearance
  const eyeAtStop = camera.eye[2];
  ctrl.applyWheelZoom(+400);
  assert.ok(camera.eye[2] > eyeAtStop + 0.1, 'Zooming out from surface stop must remain unrestricted');

  // 4. Unfocused window MUST ignore all 6-DoF & zoom inputs
  focused = false;
  const snapCam = { ...camera, eye: [...camera.eye], target: [...camera.target], up: [...camera.up] };
  const unfocusedStep = ctrl.applyRawMotion({ tx: 1, ty: 1, tz: 1, rx: 1, ry: 1, rz: 1 });
  assert.equal(unfocusedStep.changed, false);
  assert.equal(unfocusedStep.ignoredReason, 'window-unfocused');
  assert.deepEqual(camera.eye, snapCam.eye);

  // 5. Sketch edit mode allows pan/zoom ONLY and strictly preserves initial view direction (no rotation!)
  focused = true;
  sketchMode = true;
  camera = makeCamera({ eye: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0] });
  const sketchStep = ctrl.applyRawMotion({ tx: 0.5, ty: -0.25, tz: 0.3, rx: 1.0, ry: 1.0, rz: 1.0 });
  assert.equal(sketchStep.changed, true);
  assert.equal(sketchStep.sketchModeRestricted, true);
  assert.equal(sketchStep.pivotIndicator.visible, false);
  // View direction (eye - target) must stay strictly parallel to +Z (zero pitch/yaw/roll!)
  const viewDir = [
    camera.eye[0] - camera.target[0],
    camera.eye[1] - camera.target[1],
    camera.eye[2] - camera.target[2],
  ];
  assert.ok(Math.abs(viewDir[0]) < 1e-12 && Math.abs(viewDir[1]) < 1e-12 && viewDir[2] > 0,
    `Sketch mode rotated view direction: ${JSON.stringify(viewDir)}`);
  assert.deepEqual(camera.up, [0, 1, 0]);
  // Pan & zoom DID apply cleanly
  assert.ok(Math.abs(camera.target[0]) > 0.01 && Math.abs(camera.target[1]) > 0.01);
});

test('#3876 AC4: resetAxes restores ONLY axis source mappings while preserving user gain/invert/flags; restoreDefaults restores full factory defaults', () => {
  const custom = mergeSixDofConfig(createDefaultSixDofConfig(), {
    axes: {
      tx: { source: 'ty', gain: 2.5, invert: true },
      ty: { source: 'tx', gain: 0.4, invert: false },
      rz: { source: 'ry', gain: 1.8, invert: true },
    },
    deadzone: 0.12,
    keepHorizonLevel: false,
    stopZoomAtModel: false,
    translationSpeed: 3.2,
  });

  const axesReset = resetSixDofAxes(custom);
  // Source mappings restored to identity
  assert.equal(axesReset.axes.tx.source, 'tx');
  assert.equal(axesReset.axes.ty.source, 'ty');
  assert.equal(axesReset.axes.rz.source, 'rz');
  // User sensitivity (gain), invert, and global preferences strictly preserved!
  assert.equal(axesReset.axes.tx.gain, 2.5);
  assert.equal(axesReset.axes.tx.invert, true);
  assert.equal(axesReset.axes.ty.gain, 0.4);
  assert.equal(axesReset.axes.rz.gain, 1.8);
  assert.equal(axesReset.axes.rz.invert, true);
  assert.equal(axesReset.deadzone, 0.12);
  assert.equal(axesReset.keepHorizonLevel, false);
  assert.equal(axesReset.stopZoomAtModel, false);
  assert.equal(axesReset.translationSpeed, 3.2);

  // restoreDefaults restores ALL fields to factory defaults
  const restored = restoreDefaultSixDofConfig();
  assert.deepEqual(restored, createDefaultSixDofConfig());
  assert.equal(restored.axes.tx.gain, 1);
  assert.equal(restored.axes.tx.invert, false);
  assert.equal(restored.deadzone, 0.03);
  assert.equal(restored.keepHorizonLevel, true);
  assert.equal(restored.stopZoomAtModel, true);
  assert.equal(restored.translationSpeed, 1);
});

test('#3876 Orthographic depth recentering, visible-bounds fallback pivot, OpenAxis bridge clamping & pointer drag-zoom/pivot integration', async () => {
  // 1. Orthographic depth recentering pulls drifted target depth onto visible model with ZERO lateral screen shift!
  const driftedOrtho = {
    eye: [2, 3, 500],
    target: [2, 3, 490], // drifted 490 units in front of model at z = 0!
    up: [0, 1, 0],
    fovY: 45,
    near: 0.01,
    far: 1000,
    projection: 'orthographic',
    orthoHeight: 20,
  };
  const testPoint = [4.5, -1.2, 0.8];
  const ndcBefore = projectScenePointToNdc(resolveCameraProjectionBasis(driftedOrtho, 1.5), testPoint);
  const recentered = recenterOrthographicCameraDepth(driftedOrtho, [0, 0, 0], 1);
  const ndcAfter = projectScenePointToNdc(resolveCameraProjectionBasis(recentered, 1.5), testPoint);

  assert.ok(Math.abs(recentered.target[2] - 0) < 1e-9, `Expected target depth pulled to z=0, got ${recentered.target[2]}`);
  assert.ok(Math.abs(ndcBefore.ndcX - ndcAfter.ndcX) < 1e-12, 'Orthographic recenter must cause ZERO horizontal screen shift');
  assert.ok(Math.abs(ndcBefore.ndcY - ndcAfter.ndcY) < 1e-12, 'Orthographic recenter must cause ZERO vertical screen shift');

  // 2. Empty-space fallback pivot uses visible scene bounds center
  const emptySpacePivot = resolveTracedPivot(makeCamera(), null, { min: [10, 20, 30], max: [20, 40, 50] });
  assert.equal(emptySpacePivot.source, 'visible-bounds-center');
  assert.deepEqual(emptySpacePivot.pivot, [15, 30, 40]);

  // 3. OpenAxis bridge parser & WebSocket lifecycle: finite check, ±10,000 clamp, prototype & URL safety
  assert.equal(validateOpenAxisUrl(OPEN_AXIS_DEFAULT_URL), 'ws://localhost:6607/');
  assert.throws(() => validateOpenAxisUrl('http://localhost:6607'));
  assert.throws(() => validateOpenAxisUrl('ws://evil.example.com:6607'));

  const clampedMsg = parseOpenAxisMessage(JSON.stringify({ tx: 999_999, ty: -500_000, tz: 50, rx: 0, ry: 0, rz: 0 }));
  assert.equal(clampedMsg.ok, true);
  if (clampedMsg.ok) {
    assert.equal(clampedMsg.motion.tx, SIX_DOF_RAW_AXIS_CLAMP);
    assert.equal(clampedMsg.motion.ty, -SIX_DOF_RAW_AXIS_CLAMP);
    assert.equal(clampedMsg.motion.tz, 50);
  }
  assert.equal(parseOpenAxisMessage({ tx: Number.NaN, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 }).ok, false);
  assert.equal(parseOpenAxisMessage('{"__proto__":{"polluted":1},"tx":1}').ok, false);

  const { factory, created } = createMockWebSocketFactory();
  const receivedFrames = [];
  const oa = createOpenAxisBridgeAdapter({
    url: OPEN_AXIS_DEFAULT_URL,
    createWebSocket: factory,
    onMotion: f => receivedFrames.push(f),
  });
  oa.connect();
  assert.equal(created.length, 1);
  created[0].triggerOpen();
  assert.equal(oa.getStatus(), 'connected');
  created[0].triggerMessage(JSON.stringify({ axes: [20000, -20000, 10, 0, 5, -5] }));
  assert.equal(receivedFrames.length, 1);
  assert.equal(receivedFrames[0].raw.tx, SIX_DOF_RAW_AXIS_CLAMP);
  assert.equal(receivedFrames[0].raw.ty, -SIX_DOF_RAW_AXIS_CLAMP);
  oa.dispose();
  assert.equal(created[0].closed, true);

  // 4. HID report bounds & mapping sanity
  const badBuf = new DataView(new ArrayBuffer(2));
  assert.equal(parseSixDofHidReport(1, badBuf).kind, 'ignored');
  const mapped = mapSixDofMotion({ tx: 0.01, ty: 0.5 }, createDefaultSixDofConfig());
  assert.equal(mapped.tx, 0); // inside 0.03 deadzone
  assert.ok(mapped.ty > 0.4 && mapped.ty < 0.5);

  // 5. attachViewerPointerControls tracedPivot + stopZoomAtModel + drag-zoom integration
  let cam = makeCamera({ eye: [0, 0, 5], target: [0, 0, 0] });
  const pivotEvents = [];
  const listeners = new Map();
  let capturedId = null;
  const mockCanvas = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
    setPointerCapture: id => { capturedId = id; },
    hasPointerCapture: id => capturedId === id,
    releasePointerCapture: id => { if (capturedId === id) capturedId = null; },
    addEventListener: (type, fn) => { listeners.set(type, fn); },
    removeEventListener: type => { listeners.delete(type); },
  };
  const ptr = attachViewerPointerControls(mockCanvas, {
    getCamera: () => cam,
    setCamera: next => { cam = next; },
    orbit: () => {},
    pan: () => {},
    zoom: () => {},
    pickSurface: () => ({ pointScene: [0, 0, 2], distanceScene: Math.max(0, cam.eye[2] - 2) }),
  }, {
    tracedPivot: true,
    stopZoomAtModel: true,
    minSurfaceClearanceScene: 0.25,
    enableDragZoom: true,
    onPivotIndicatorChange: st => pivotEvents.push(st),
  });

  // Traced pivot orbit stays silent on plain pointerdown and activates on first orbit move
  listeners.get('pointerdown')({ isPrimary: true, button: 0, pointerId: 1, clientX: 200, clientY: 150, shiftKey: false, ctrlKey: false, altKey: false, preventDefault() {} });
  assert.equal(pivotEvents.length, 0, 'pointerdown alone must not flash pivot indicator');
  listeners.get('pointermove')({ pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 240, clientY: 150, preventDefault() {} });
  assert.equal(pivotEvents[pivotEvents.length - 1]?.visible, true);
  assert.deepEqual(pivotEvents[pivotEvents.length - 1]?.positionScene, [0, 0, 2]);
  listeners.get('pointerup')({ pointerId: 1 });
  assert.equal(pivotEvents[pivotEvents.length - 1]?.visible, false);

  // Ctrl+drag zoom respects stopZoomAtModel
  cam = makeCamera({ eye: [0, 0, 5], target: [0, 0, 0] });
  listeners.get('pointerdown')({ isPrimary: true, button: 0, pointerId: 2, clientX: 200, clientY: 250, shiftKey: false, ctrlKey: true, altKey: false, preventDefault() {} });
  listeners.get('pointermove')({ pointerId: 2, pointerType: 'mouse', buttons: 1, clientX: 200, clientY: -2000, preventDefault() {} });
  listeners.get('pointerup')({ pointerId: 2 });
  assert.ok(cam.eye[2] >= 2.25 - 1e-9, `Pointer drag-zoom penetrated surface: eye.z=${cam.eye[2]}`);

  // ComputeSurfaceStoppedZoomCamera direct check on orthographic projection
  const orthoStop = computeSurfaceStoppedZoomCamera(
    { ...makeCamera({ eye: [0, 0, 3], target: [0, 0, 0] }), projection: 'orthographic', orthoHeight: 10 },
    10,
    { stopZoomAtModel: true, minSurfaceClearanceScene: 0.5, surfaceDistanceScene: 0.8 },
  );
  assert.equal(orthoStop.stoppedAtModel, true);
  assert.ok(orthoStop.remainingClearanceScene >= 0.5 - 1e-9);
  assert.ok(Math.abs(orthoStop.camera.orthoHeight - 9) < 1e-9, `Expected proportional orthoHeight 9, got ${orthoStop.camera.orthoHeight}`);

  ptr.dispose();
});

test('6. Peer review regressions: ortho zoom-stop freeze, post-recenter surfaceDistance, plain-click silence, prototype-safe OpenAxis', () => {
  // 6a. Orthographic zoom-in when already at clearance must NOT shrink orthoHeight
  const orthoAtStop = computeSurfaceStoppedZoomCamera(
    { ...makeCamera({ eye: [0, 0, 10], target: [0, 0, 0] }), projection: 'orthographic', orthoHeight: 8 },
    2,
    { stopZoomAtModel: true, minSurfaceClearanceScene: 0.5, surfaceDistanceScene: 0.5 },
  );
  assert.equal(orthoAtStop.stoppedAtModel, true);
  assert.equal(orthoAtStop.camera.orthoHeight, 8, 'orthoHeight must stay unchanged when appliedAdvance === 0');
  assert.deepEqual(orthoAtStop.camera.eye, [0, 0, 10]);

  // 6b. Simultaneous orthographic 6-DoF rotation + forward dolly adjusts surfaceDistanceScene after depth recentering
  const cfg = createDefaultSixDofConfig();
  const orthoCam = {
    ...makeCamera({ eye: [0, 0, 50], target: [0, 0, 0] }),
    projection: 'orthographic',
    orthoHeight: 20,
  };
  // Surface at [0, 0, 2] -> initial distance from eye z=50 is 48.
  // Recentering ortho eye around pivot [0, 0, 2] pulls eye forward to z ≈ 2 + halfDepth.
  // With huge forward dolly tz=10 + rotation ry=0.05, surfaceDistanceScene MUST be adjusted for the recenter shift.
  const simStep = computeSixDofCameraStep(
    orthoCam,
    { tx: 0, ty: 0, tz: 10, rx: 0, ry: 0.05, rz: 0 },
    {
      config: { ...cfg, minSurfaceClearanceScene: 1.0, stopZoomAtModel: true, translationSpeed: 5 },
      isWindowFocused: true,
      isSketchMode: false,
      surfaceHitScene: [0, 0, 2],
      surfaceDistanceScene: 48,
      deltaTimeSec: 1 / 60,
    },
  );
  // Distance from resulting eye to surface pivot [0, 0, 2] must remain >= clearance (1.0)
  const distToPivot = Math.hypot(
    simStep.camera.eye[0] - 0,
    simStep.camera.eye[1] - 0,
    simStep.camera.eye[2] - 2,
  );
  assert.ok(distToPivot >= 1.0 - 1e-6, `Ortho simultaneous rotate+dolly penetrated surface: dist=${distToPivot}`);

  // Also verify case where recentering puts eye close to surface (distance = 1.0) and tz > 0 triggers stoppedAtModel
  const closeOrthoCam = {
    ...makeCamera({ eye: [0, 0, 50], target: [0, 0, 49] }),
    projection: 'orthographic',
    orthoHeight: 1.5,
  };
  // Pivot [0, 0, 10] has surfaceDistanceScene = 40; target is at z=49, eye at z=50 (base dist = 1.0).
  // Recentering shifts eye forward by 39 units to z=11 -> post-recenter surfaceDistanceScene = 40 - 39 = 1.0!
  // With clearance = 1.0 and tz = 5, stoppedAtModel MUST be true and eye must not advance past z=11 before rotation!
  const closeStep = computeSixDofCameraStep(
    closeOrthoCam,
    { tx: 0, ty: 0, tz: 5, rx: 0, ry: 0.01, rz: 0 },
    {
      config: { ...cfg, minSurfaceClearanceScene: 1.0, stopZoomAtModel: true },
      isWindowFocused: true,
      isSketchMode: false,
      surfaceHitScene: [0, 0, 10],
      surfaceDistanceScene: 40,
      deltaTimeSec: 1 / 60,
    },
  );
  assert.equal(closeStep.stoppedAtModel, true, 'Post-recenter adjusted surfaceDistanceScene must trigger stopZoomAtModel');

  // 6c. Plain click (pointerdown -> pointerup without move) causes ZERO camera mutations & ZERO pivot indicator flashes
  let orthoState = {
    ...makeCamera({ eye: [0, 0, 50], target: [0, 0, 49] }),
    projection: 'orthographic',
    orthoHeight: 10,
  };
  let setCameraCalls = 0;
  let pickCalls = 0;
  const clickPivotEvents = [];
  const clickListeners = new Map();
  let clickCapturedId = null;
  const clickCanvas = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
    setPointerCapture: id => { clickCapturedId = id; },
    hasPointerCapture: id => clickCapturedId === id,
    releasePointerCapture: id => { if (clickCapturedId === id) clickCapturedId = null; },
    addEventListener: (type, fn) => { clickListeners.set(type, fn); },
    removeEventListener: type => { clickListeners.delete(type); },
  };
  const clickPtr = attachViewerPointerControls(clickCanvas, {
    getCamera: () => orthoState,
    setCamera: next => { setCameraCalls++; orthoState = next; },
    orbit: () => {},
    pan: () => {},
    zoom: () => {},
    pickSurface: () => { pickCalls++; return { pointScene: [0, 0, 2], distanceScene: 48 }; },
  }, {
    tracedPivot: true,
    onPivotIndicatorChange: st => clickPivotEvents.push(st),
  });
  clickListeners.get('pointerdown')({ isPrimary: true, button: 0, pointerId: 9, clientX: 200, clientY: 150, shiftKey: false, ctrlKey: false, altKey: false, preventDefault() {} });
  clickListeners.get('pointerup')({ pointerId: 9 });
  assert.equal(setCameraCalls, 0, 'Plain click must not mutate orthographic camera');
  assert.equal(pickCalls, 0, 'Plain click must not trigger eager surface pick');
  assert.equal(clickPivotEvents.length, 0, 'Plain click must not emit pivot indicator events');
  clickPtr.dispose();

  // 6d. parseOpenAxisMessage ignores inherited Object.prototype properties
  Object.defineProperty(Object.prototype, 'tx', { value: 1, configurable: true, writable: true });
  try {
    const res = parseOpenAxisMessage(JSON.stringify({}));
    assert.equal(res.ok, false, 'Prototype-inherited tx must not be accepted as an OpenAxis motion field');
  } finally {
    delete Object.prototype.tx;
  }
});

test('7. #4093 WebHID async lifecycle: dispose during pending open() closes leaked device & concurrent attach deduplicates open()', async () => {
  // 7a. dispose() while device.open() is pending MUST close the device once open() resolves
  let resolveOpen;
  let openCalls = 0;
  let closeCalls = 0;
  const slowDevice = {
    vendorId: 0x256f,
    productId: 0xc635,
    productName: 'Slow 6-DoF Controller',
    opened: false,
    collections: [{ usagePage: 0x01, usage: 0x08 }],
    open() {
      openCalls++;
      return new Promise(resolve => {
        resolveOpen = () => {
          slowDevice.opened = true;
          resolve();
        };
      });
    },
    async close() {
      closeCalls++;
      slowDevice.opened = false;
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const hidListeners = new Map();
  const mockHid = {
    async getDevices() { return [slowDevice]; },
    addEventListener(type, fn) { hidListeners.set(type, fn); },
    removeEventListener(type) { hidListeners.delete(type); },
  };

  const adapter = createWebHidSixDofAdapter({
    hid: mockHid,
    onMotion: () => {},
  });

  const connectPromise = adapter.connectExisting();
  // Wait a microtask so getDevices() resolves and slowDevice.open() is in-flight
  await Promise.resolve();
  assert.equal(openCalls, 1, 'slowDevice.open() should have started');

  // Dispose BEFORE open() resolves
  const disposePromise = adapter.dispose();
  resolveOpen();
  await Promise.all([connectPromise, disposePromise]);

  assert.equal(slowDevice.opened, false, 'device opened after dispose() MUST be closed immediately');
  assert.equal(closeCalls, 1, 'device.close() must be invoked exactly once to prevent handle leak');
  assert.equal(adapter.getDevices().length, 0);

  // 7b. Concurrent connectExisting() + connect event on the SAME device MUST NOT call open() twice
  let resolveConcurrentOpen;
  let concurrentOpenCalls = 0;
  const sharedDevice = {
    vendorId: 0x256f,
    productId: 0xc636,
    productName: 'Shared 6-DoF Controller',
    opened: false,
    collections: [{ usagePage: 0x01, usage: 0x08 }],
    open() {
      concurrentOpenCalls++;
      if (concurrentOpenCalls > 1) {
        return Promise.reject(new Error('InvalidStateError: open() already in progress'));
      }
      return new Promise(resolve => {
        resolveConcurrentOpen = () => {
          sharedDevice.opened = true;
          resolve();
        };
      });
    },
    async close() {
      sharedDevice.opened = false;
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const hid2Listeners = new Map();
  const mockHid2 = {
    async getDevices() { return [sharedDevice]; },
    addEventListener(type, fn) { hid2Listeners.set(type, fn); },
    removeEventListener(type) { hid2Listeners.delete(type); },
  };

  const errors = [];
  const adapter2 = createWebHidSixDofAdapter({
    hid: mockHid2,
    onMotion: () => {},
    onError: err => errors.push(err),
  });

  const p1 = adapter2.connectExisting();
  await Promise.resolve();
  // Fire overlapping connect event + second connectExisting() while open() is still pending
  hid2Listeners.get('connect')?.({ device: sharedDevice });
  const p2 = adapter2.connectExisting();
  resolveConcurrentOpen();
  const [list1, list2] = await Promise.all([p1, p2]);

  assert.equal(concurrentOpenCalls, 1, 'concurrent attach must deduplicate device.open()');
  assert.equal(errors.length, 0, `unexpected errors during concurrent attach: ${errors.map(String).join(', ')}`);
  assert.equal(list1.length, 1);
  assert.equal(list2.length, 1);
  await adapter2.dispose();
  assert.equal(sharedDevice.opened, false);
});

test('8. #4131 createSixDofNavigationController syncs & clears activeDeviceId across OpenAxis motion, HID switching, disconnect/close/error, and dispose()', async () => {
  const oaId = `openaxis:${validateOpenAxisUrl(OPEN_AXIS_DEFAULT_URL)}`;
  const { factory, created } = createMockWebSocketFactory();
  const hidDevice = createMockHidDevice({ vendorId: 0x256f, productId: 0xc635, productName: 'Wired 6-DoF Controller' });
  const mockHid = {
    async getDevices() { return [hidDevice]; },
    addEventListener() {},
    removeEventListener() {},
  };

  let camera = makeCamera({ eye: [0, 0, 10], target: [0, 0, 0] });
  let focused = true;
  const snapshots = [];
  const errors = [];

  const ctrl = createSixDofNavigationController({
    host: {
      getCamera: () => camera,
      setCamera: next => { camera = next; },
      isWindowFocused: () => focused,
    },
    hid: mockHid,
    createWebSocket: factory,
    onDevicesChange: (devices, activeDeviceId) => {
      snapshots.push({
        activeDeviceId,
        devices: devices.map(d => ({ id: d.id, transport: d.transport, active: d.active })),
      });
    },
    onError: err => errors.push(err),
  });

  // (A) OpenAxis connects and receives valid motion -> notifies onDevicesChange with activeDeviceId + active: true
  ctrl.connectOpenAxis();
  created[0].triggerOpen();
  assert.equal(ctrl.getActiveDeviceId(), null);

  // Unfocused window MUST ignore OpenAxis motion without hijacking activeDeviceId
  focused = false;
  const beforeUnfocusedCount = snapshots.length;
  created[0].triggerMessage(JSON.stringify({ tx: 0.4, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 }));
  assert.equal(ctrl.getActiveDeviceId(), null, 'unfocused OpenAxis frame must not set activeDeviceId');
  assert.equal(snapshots.length, beforeUnfocusedCount, 'unfocused frame must not fire onDevicesChange');

  // Focused valid OpenAxis motion activates OpenAxis and notifies onDevicesChange
  focused = true;
  created[0].triggerMessage(JSON.stringify({ tx: 0.4, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 }));
  assert.equal(ctrl.getActiveDeviceId(), oaId);
  const lastA = snapshots[snapshots.length - 1];
  assert.equal(lastA.activeDeviceId, oaId);
  assert.equal(lastA.devices.find(d => d.id === oaId)?.active, true);

  // Subsequent frames from the same active device do NOT spam onDevicesChange
  const countAfterActivate = snapshots.length;
  created[0].triggerMessage(JSON.stringify({ tx: 0.2, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 }));
  assert.equal(snapshots.length, countAfterActivate);

  // (B1) disconnectOpenAxis() with NO WebHID connected clears activeDeviceId to null
  ctrl.disconnectOpenAxis();
  assert.equal(ctrl.getActiveDeviceId(), null);
  assert.deepEqual(snapshots[snapshots.length - 1], { activeDeviceId: null, devices: [] });

  // (D) Alternating OpenAxis <-> already-active WebHID device notifies onDevicesChange on every active switch
  await ctrl.connectWebHid();
  hidDevice.emitReport(1, [200, 0, 0]);
  const hidId = ctrl.getActiveDeviceId();
  assert.ok(hidId && hidId.startsWith('hid-'), `expected active HID id, got ${String(hidId)}`);

  ctrl.connectOpenAxis();
  created[1].triggerOpen();
  created[1].triggerMessage(JSON.stringify({ tx: 0.5, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 }));
  assert.equal(ctrl.getActiveDeviceId(), oaId);
  const afterSwitchToOa = snapshots[snapshots.length - 1];
  assert.equal(afterSwitchToOa.activeDeviceId, oaId);
  assert.equal(afterSwitchToOa.devices.find(d => d.id === oaId)?.active, true);
  assert.equal(afterSwitchToOa.devices.find(d => d.id === hidId)?.active, false);

  // Move the SAME already-active WebHID device -> controller must switch back & emit onDevicesChange!
  const beforeBackToHid = snapshots.length;
  hidDevice.emitReport(1, [250, 0, 0]);
  assert.equal(ctrl.getActiveDeviceId(), hidId);
  assert.equal(snapshots.length, beforeBackToHid + 1, 'returning from OpenAxis to already-active HID must notify onDevicesChange');
  const afterBackToHid = snapshots[snapshots.length - 1];
  assert.equal(afterBackToHid.activeDeviceId, hidId);
  assert.equal(afterBackToHid.devices.find(d => d.id === hidId)?.active, true);
  assert.equal(afterBackToHid.devices.find(d => d.id === oaId)?.active, false);

  // (B2) OpenAxis active -> socket close falls back to connected WebHID active device
  created[1].triggerMessage(JSON.stringify({ tx: 0.3, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 }));
  assert.equal(ctrl.getActiveDeviceId(), oaId);
  created[1].triggerClose();
  assert.equal(ctrl.getActiveDeviceId(), hidId, 'OpenAxis socket close must fall back to active WebHID device');
  const afterClose = snapshots[snapshots.length - 1];
  assert.equal(afterClose.activeDeviceId, hidId);
  assert.equal(afterClose.devices.some(d => d.id === oaId), false);
  assert.equal(afterClose.devices.find(d => d.id === hidId)?.active, true);

  // (B3) OpenAxis active -> socket error falls back to connected WebHID active device
  ctrl.connectOpenAxis();
  created[2].triggerOpen();
  created[2].triggerMessage(JSON.stringify({ tx: 0.3, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 }));
  assert.equal(ctrl.getActiveDeviceId(), oaId);
  created[2].triggerError(new Error('bridge lost'));
  assert.equal(ctrl.getActiveDeviceId(), hidId, 'OpenAxis socket error must fall back to active WebHID device');
  assert.equal(snapshots[snapshots.length - 1].activeDeviceId, hidId);
  assert.equal(errors.length, 1);

  // (C) dispose() when OpenAxis is the last active device MUST clear activeDeviceId to null and emit no orphan ID
  ctrl.connectOpenAxis();
  created[3].triggerOpen();
  created[3].triggerMessage(JSON.stringify({ tx: 0.3, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 }));
  assert.equal(ctrl.getActiveDeviceId(), oaId);

  const countBeforeDispose = snapshots.length;
  await ctrl.dispose();
  assert.equal(ctrl.getActiveDeviceId(), null, 'getActiveDeviceId() must be null after dispose()');
  assert.deepEqual(ctrl.getConnectedDevices(), []);
  const postDisposeEvents = snapshots.slice(countBeforeDispose);
  assert.ok(postDisposeEvents.length >= 1, 'dispose() must emit final cleared device snapshot');
  for (const ev of postDisposeEvents) {
    assert.equal(ev.activeDeviceId, null, `dispose() must never emit orphan activeDeviceId (got ${String(ev.activeDeviceId)})`);
    assert.deepEqual(ev.devices, []);
  }
});

test('9. #4137 createOpenAxisBridgeAdapter preserves error status across subsequent close event and detaches closed socket listeners', () => {
  const { factory, created } = createMockWebSocketFactory();
  const statuses = [];
  const errors = [];

  const adapter = createOpenAxisBridgeAdapter({
    url: OPEN_AXIS_DEFAULT_URL,
    createWebSocket: factory,
    onMotion: () => {},
    onStatusChange: st => statuses.push(st),
    onError: err => errors.push(err),
  });

  // 1. Standard browser WebSocket failure sequence: connect() -> error -> close
  adapter.connect();
  assert.equal(adapter.getStatus(), 'connecting');
  created[0].triggerError(new Error('ECONNREFUSED'));
  created[0].triggerClose();
  assert.equal(adapter.getStatus(), 'error', 'close immediately after error must preserve error status');
  assert.deepEqual(statuses, ['connecting', 'error'], 'onStatusChange must not overwrite error with disconnected');
  assert.equal(errors.length, 1);
  assert.deepEqual(
    created[0].listenerCounts(),
    { open: 0, message: 0, error: 0, close: 0 },
    'onClose must detach all 4 listeners from the closed socket',
  );

  // 2. Subsequent connect() clears hadError and succeeds cleanly; clean close transitions to disconnected
  adapter.connect();
  created[1].triggerOpen();
  assert.equal(adapter.getStatus(), 'connected');
  created[1].triggerClose();
  assert.equal(adapter.getStatus(), 'disconnected');
  assert.deepEqual(statuses, ['connecting', 'error', 'connecting', 'connected', 'disconnected']);
  assert.deepEqual(created[1].listenerCounts(), { open: 0, message: 0, error: 0, close: 0 });

  // 3. Explicit dispose() while in error state resets cleanly to disconnected
  adapter.connect();
  created[2].triggerError(new Error('bridge down'));
  created[2].triggerClose();
  assert.equal(adapter.getStatus(), 'error');
  adapter.dispose();
  assert.equal(adapter.getStatus(), 'disconnected');
});
