import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../../../', import.meta.url);
const built = await build({
  stdin: {
    contents: `
export {
  DEFAULT_GHOST_DIFF_STATE,
  computeRevisionDiffSummary,
  createReviewOverlayController,
  formatReviewDistance,
  projectWorldPointToScreen,
} from './packages/barocss-viewer/src/review-plugin.ts';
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

const tempDir = await mkdtemp(`${tmpdir()}/barocss-viewer-review-plugin-`);
const modulePath = `${tempDir}/review-plugin.mjs`;
await writeFile(modulePath, built.outputFiles[0].contents);
const mod = await import(pathToFileURL(modulePath).href);
test.after(async () => { await rm(tempDir, { recursive: true, force: true }); });

const {
  DEFAULT_GHOST_DIFF_STATE,
  computeRevisionDiffSummary,
  createReviewOverlayController,
  formatReviewDistance,
  projectWorldPointToScreen,
} = mod;

const PERSPECTIVE_CAM = {
  eye: [0, 0, 2],
  target: [0, 0, 0],
  up: [0, 1, 0],
  fovY: 60,
  near: 0.01,
  far: 100,
};

test('formatReviewDistance formats mm and inch values cleanly without trailing zeros or -0', () => {
  assert.equal(formatReviewDistance(undefined), '—');
  assert.equal(formatReviewDistance(Number.NaN), '—');
  assert.equal(formatReviewDistance(-0), '0');
  assert.equal(formatReviewDistance(12.5), '12.5');
  assert.equal(formatReviewDistance(25.4, 'in'), '1');
  assert.equal(formatReviewDistance(12.7, 'in', 3), '0.5');
});

test('projectWorldPointToScreen projects perspective & orthographic points and culls behind-camera points', () => {
  const center = projectWorldPointToScreen([0, 0, 0], PERSPECTIVE_CAM, 800, 600, 0.001);
  assert.equal(center.inFront, true);
  assert.equal(center.inFrustum, true);
  assert.ok(Math.abs(center.xCss - 400) < 1e-6);
  assert.ok(Math.abs(center.yCss - 300) < 1e-6);
  assert.ok(Math.abs(center.depth - 2) < 1e-6);

  const behind = projectWorldPointToScreen([0, 0, 5000], PERSPECTIVE_CAM, 800, 600, 0.001);
  assert.equal(behind.inFront, false);
  assert.equal(behind.inFrustum, false);

  const orthoCam = { ...PERSPECTIVE_CAM, projection: 'orthographic', orthoHeight: 2 };
  const topRight = projectWorldPointToScreen([1000, 500, 0], orthoCam, 800, 400, 0.001);
  assert.equal(topRight.inFront, true);
  assert.equal(topRight.inFrustum, true);
  assert.ok(Math.abs(topRight.xCss - 600) < 1e-6);
  assert.ok(Math.abs(topRight.yCss - 100) < 1e-6);
});

test('ReviewOverlayController manages 3D spatial pins, selection, occlusion projection, and referential stability', () => {
  const ctrl = createReviewOverlayController();
  let notifications = 0;
  const unsub = ctrl.subscribe(() => { notifications++; });

  const s0 = ctrl.getSnapshot();
  assert.equal(s0.pins.length, 0);
  assert.equal(s0.selectedPinId, null);

  const pin = ctrl.addPin({
    id: 'pin-fillet',
    anchorMM: [100, 0, 0],
    title: 'Check R2 fillet clearance',
    body: 'Verify clearance against housing rib.',
    severity: 'issue',
    author: 'alex',
  });
  assert.equal(notifications, 1);
  assert.equal(ctrl.getSnapshot().selectedPinId, pin.id);

  // Duplicate pin IDs are rejected without mutating state.
  assert.throws(() => ctrl.addPin({ id: 'pin-fillet', anchorMM: [0, 0, 0], title: 'Dup' }), RangeError);
  assert.equal(notifications, 1);

  // No-op update does not allocate a new snapshot or notify subscribers.
  const snapBefore = ctrl.getSnapshot();
  ctrl.updatePin('pin-fillet', { title: 'Check R2 fillet clearance', resolved: false });
  assert.equal(ctrl.getSnapshot(), snapBefore);
  assert.equal(notifications, 1);

  ctrl.resolvePin('pin-fillet', true);
  assert.equal(notifications, 2);
  assert.equal(ctrl.getSnapshot().pins[0].resolved, true);

  const projected = ctrl.projectPins(PERSPECTIVE_CAM, 800, 600, {
    mmToSceneUnit: 0.001,
    isOccluded: () => true,
  });
  assert.equal(projected.length, 1);
  assert.equal(projected[0].inFrustum, true);
  assert.equal(projected[0].occluded, true);
  assert.equal(projected[0].selected, true);
  assert.ok(projected[0].xCss > 400);

  assert.equal(ctrl.removePin('pin-fillet'), true);
  assert.equal(ctrl.getSnapshot().selectedPinId, null);
  unsub();
});

test('ReviewOverlayController projects multi-measurement overlays with midpoint labels and occlusion state', () => {
  const ctrl = createReviewOverlayController();
  const m = ctrl.addMeasurement({
    id: 'm-bore',
    firstMM: [-50, 0, 0],
    secondMM: [50, 0, 0],
    firstLabel: 'Left Rim',
    secondLabel: 'Right Rim',
    unit: 'mm',
  });
  assert.equal(m.distanceMM, 100);

  const projected = ctrl.projectMeasurements(PERSPECTIVE_CAM, 800, 600, {
    mmToSceneUnit: 0.001,
    isOccluded: pt => pt[0] > 0,
  });
  assert.equal(projected.length, 1);
  assert.equal(projected[0].formattedDistance, '100 mm');
  assert.equal(projected[0].first.occluded, false);
  assert.equal(projected[0].second.occluded, true);
  assert.equal(projected[0].lineOccluded, true);
  assert.ok(Math.abs(projected[0].midXCss - 400) < 1e-6);
  assert.ok(projected[0].screenLengthPx > 20);
});

test('Before/After ghost diff clamps opacity/splitRatio and computeRevisionDiffSummary classifies part changes', () => {
  const ctrl = createReviewOverlayController();
  const next = ctrl.setGhostDiff({
    active: true,
    mode: 'split',
    opacity: 1.8,
    splitRatio: -0.25,
    beforeRevision: 'rev-1',
    afterRevision: 'rev-2',
  });
  assert.equal(next.opacity, 1);
  assert.equal(next.splitRatio, 0);
  assert.equal(next.mode, 'split');

  ctrl.toggleGhostDiff();
  assert.equal(ctrl.getSnapshot().ghostDiff.active, false);
  ctrl.resetGhostDiff();
  assert.deepEqual(ctrl.getSnapshot().ghostDiff, DEFAULT_GHOST_DIFF_STATE);

  const diff = computeRevisionDiffSummary(
    [
      { id: 'plate', name: 'Base Plate', volumeMM3: 10000, boundsMM: { min: [0, 0, 0], max: [100, 50, 10] } },
      { id: 'bolt-old', name: 'Old Bolt', volumeMM3: 500, boundsMM: { min: [0, 0, 0], max: [10, 10, 20] } },
      { id: 'bracket', name: 'Bracket', volumeMM3: 4000, boundsMM: { min: [0, 0, 0], max: [40, 40, 20] } },
    ],
    [
      { id: 'plate', name: 'Base Plate', volumeMM3: 10000, boundsMM: { min: [0, 0, 0], max: [100, 50, 10] } },
      { id: 'bracket', name: 'Bracket', volumeMM3: 4800, boundsMM: { min: [0, 0, 0], max: [45, 40, 20] } },
      { id: 'rib-new', name: 'Stiffener Rib', volumeMM3: 1200, boundsMM: { min: [10, 10, 10], max: [30, 14, 25] } },
    ],
  );
  assert.equal(diff.unchangedCount, 1);
  assert.equal(diff.modifiedCount, 1);
  assert.equal(diff.removedCount, 1);
  assert.equal(diff.addedCount, 1);
  assert.equal(diff.totalBeforeVolumeMM3, 14500);
  assert.equal(diff.totalAfterVolumeMM3, 16000);
  assert.equal(diff.totalVolumeDeltaMM3, 1500);
  assert.deepEqual(diff.parts.map(p => `${p.id}:${p.kind}`), [
    'bolt-old:removed',
    'bracket:modified',
    'plate:unchanged',
    'rib-new:added',
  ]);
});

test('exportBundle / importBundle round-trips safely and rejects scene mismatch or getter-injected payloads', () => {
  const source = createReviewOverlayController();
  source.addPin({ id: 'p1', anchorMM: [10, 20, 30], title: 'Pin 1', severity: 'warning' });
  source.addMeasurement({ id: 'm1', firstMM: [0, 0, 0], secondMM: [0, 25.4, 0], unit: 'in' });
  source.setGhostDiff({ active: true, mode: 'overlay', opacity: 0.4, beforeRevision: 'v1', afterRevision: 'v2' });

  const bundle = source.exportBundle('doc-42');
  const dest = createReviewOverlayController();
  const imported = dest.importBundle(JSON.parse(JSON.stringify(bundle)), 'doc-42');
  assert.equal(imported.pins.length, 1);
  assert.equal(imported.pins[0].title, 'Pin 1');
  assert.equal(imported.measurements.length, 1);
  assert.equal(imported.measurements[0].unit, 'in');
  assert.equal(imported.ghostDiff.active, true);

  // Scene ID mismatch fails closed.
  assert.throws(() => dest.importBundle(bundle, 'doc-99'), RangeError);

  // Getter injection is rejected without executing the getter.
  let invoked = false;
  const malicious = {
    schema: 'barocss-viewer-review-overlay',
    version: 1,
    sceneId: 'doc-42',
    pins: [],
    measurements: [],
    get ghostDiff() { invoked = true; return DEFAULT_GHOST_DIFF_STATE; },
  };
  assert.throws(() => dest.importBundle(malicious, 'doc-42'), RangeError);
  assert.equal(invoked, false);
});
