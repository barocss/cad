import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { APPEARANCES, defaultRender, type RenderCamera } from '@barocss/cad-model/doc';
import {
  MAX_RENDER_SHOTS,
  appendRenderShot,
  buildRenderShotMetadata,
  clampCompareSplit,
  copyShotBlobToClipboard,
  createInitialRenderShotsState,
  createShotImageResources,
  deleteRenderShot,
  enterCompareMode,
  exitCompareMode,
  exportShotFilename,
  resetRenderShots,
  revokeShotResources,
  selectRenderShot,
  setCompareShotA,
  setCompareSplit,
  setCompareTargetB,
  stepCompareSplit,
  swapCompareSides,
  toggleCompareMode,
  type RenderShotsState,
  type UrlLifecycle,
} from '../src/state/renderShots';
import { RenderCompareOverlay, compareSliderSplitForKey } from '../src/ui/RenderCompareOverlay';
import { RenderShotsStrip } from '../src/ui/RenderShotsStrip';

function makeCamera(overrides: Partial<RenderCamera> = {}): RenderCamera {
  return {
    target: [10, 20, 30],
    distance: 180,
    yaw: 0.75,
    pitch: 0.4,
    fovY: Math.PI / 4,
    ortho: false,
    ...overrides,
  };
}

function makeUrlTracker(): {
  urls: UrlLifecycle;
  created: string[];
  revoked: string[];
  active(): string[];
} {
  let seq = 0;
  const activeSet = new Set<string>();
  const created: string[] = [];
  const revoked: string[] = [];
  return {
    urls: {
      createObjectURL: () => {
        const url = `blob:test-shot-${++seq}`;
        created.push(url);
        activeSet.add(url);
        return url;
      },
      revokeObjectURL: url => {
        revoked.push(url);
        activeSet.delete(url);
      },
    },
    created,
    revoked,
    active: () => [...activeSet],
  };
}

function pushMockShot(
  state: RenderShotsState,
  tracker: ReturnType<typeof makeUrlTracker>,
  opts: { presetIdx?: number; method?: 'raster' | 'path-tracing'; samples?: number; timestamp?: number } = {},
) {
  const render = defaultRender();
  if (opts.presetIdx !== undefined && APPEARANCES[opts.presetIdx]) {
    render.defaultAppearance = { ...APPEARANCES[opts.presetIdx].appearance };
  }
  const blob = new Blob([new Uint8Array([137, 80, 78, 71, state.nextIndex])], { type: 'image/png' });
  const imageUrl = tracker.urls.createObjectURL(blob);
  const thumbnailUrl = tracker.urls.createObjectURL(blob);
  const camera = makeCamera({ yaw: 0.2 * state.nextIndex });
  const metadata = buildRenderShotMetadata(render, camera, {
    method: opts.method ?? 'raster',
    width: 1280,
    height: 720,
    samples: opts.samples,
  });
  const res = appendRenderShot(state, {
    timestamp: opts.timestamp ?? 1_700_000_000_000 + state.nextIndex * 1000,
    blob,
    imageUrl,
    thumbnailUrl,
    metadata,
  }, MAX_RENDER_SHOTS);
  for (const evicted of res.evicted) revokeShotResources(evicted, tracker.urls);
  return res;
}

test('FIFO ring buffer retains up to 8 shots and immediately revokes oldest object URLs on eviction', () => {
  const tracker = makeUrlTracker();
  let state = createInitialRenderShotsState();

  for (let i = 1; i <= 8; i++) {
    const res = pushMockShot(state, tracker, { presetIdx: i % APPEARANCES.length });
    state = res.state;
    assert.equal(res.evicted.length, 0);
    assert.equal(state.shots.length, i);
  }
  assert.equal(tracker.revoked.length, 0);
  assert.equal(tracker.active().length, 16);
  assert.deepEqual(state.shots.map(s => s.index), [1, 2, 3, 4, 5, 6, 7, 8]);

  const firstUrls = [state.shots[0].imageUrl, state.shots[0].thumbnailUrl];

  // Adding Shot 9 evicts Shot 1 and revokes both its full image and thumbnail URLs.
  const ninth = pushMockShot(state, tracker);
  state = ninth.state;
  assert.equal(ninth.evicted.length, 1);
  assert.equal(ninth.evicted[0].index, 1);
  assert.equal(state.shots.length, 8);
  assert.deepEqual(state.shots.map(s => s.index), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(state.selectedShotId, ninth.shot.id);
  assert.deepEqual(tracker.revoked, firstUrls);
  assert.equal(tracker.active().length, 16);

  // Adding Shots 10..12 continues FIFO eviction without leaks.
  for (let i = 10; i <= 12; i++) {
    const res = pushMockShot(state, tracker);
    state = res.state;
    assert.equal(res.evicted.length, 1);
    assert.equal(res.evicted[0].index, i - 8);
  }
  assert.deepEqual(state.shots.map(s => s.index), [5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(tracker.active().length, 16);
  assert.equal(tracker.revoked.length, 8);
});

test('design-switch reset disposes all retained object URLs and resets nextIndex & compare state', () => {
  const tracker = makeUrlTracker();
  let state = createInitialRenderShotsState();
  for (let i = 0; i < 4; i++) {
    state = pushMockShot(state, tracker).state;
  }
  state = enterCompareMode(state, {
    shotAId: state.shots[0].id,
    targetB: { kind: 'shot', shotId: state.shots[2].id },
    split: 0.35,
  });
  assert.equal(state.compare.active, true);
  assert.equal(tracker.active().length, 8);

  const { state: resetState, cleared } = resetRenderShots(state);
  for (const shot of cleared) revokeShotResources(shot, tracker.urls);

  assert.equal(cleared.length, 4);
  assert.equal(resetState.shots.length, 0);
  assert.equal(resetState.nextIndex, 1);
  assert.equal(resetState.selectedShotId, null);
  assert.equal(resetState.compare.active, false);
  assert.equal(resetState.compare.shotAId, null);
  assert.deepEqual(resetState.compare.targetB, { kind: 'live' });
  assert.equal(resetState.compare.split, 0.5);
  assert.equal(tracker.active().length, 0, 'all object URLs must be revoked on design switch');
});

test('createShotImageResources revokes allocated imageUrl if thumbnail generation fails', async () => {
  const tracker = makeUrlTracker();
  const prevCreateBitmap = globalThis.createImageBitmap;
  (globalThis as Record<string, unknown>).createImageBitmap = async () => {
    throw new Error('corrupt PNG');
  };
  try {
    await assert.rejects(
      () => createShotImageResources(new Blob(['bad'], { type: 'image/png' }), tracker.urls),
      /corrupt PNG/,
    );
    assert.equal(tracker.created.length, 1);
    assert.equal(tracker.revoked.length, 1);
    assert.equal(tracker.active().length, 0);
  } finally {
    if (prevCreateBitmap === undefined) delete (globalThis as Record<string, unknown>).createImageBitmap;
    else globalThis.createImageBitmap = prevCreateBitmap;
  }
});

test('A/B compare state transitions handle Shot vs Live, Shot vs Shot, swap, eviction, and deletion', () => {
  const tracker = makeUrlTracker();
  let state = createInitialRenderShotsState();

  // Cannot enter compare with 0 shots.
  assert.equal(enterCompareMode(state).compare.active, false);
  assert.equal(toggleCompareMode(state).compare.active, false);

  const s1 = pushMockShot(state, tracker); state = s1.state;
  const s2 = pushMockShot(state, tracker); state = s2.state;
  const s3 = pushMockShot(state, tracker); state = s3.state;

  // Enter compare defaults to selected shot (Shot 3) vs Live at 0.5 split.
  state = enterCompareMode(state);
  assert.equal(state.compare.active, true);
  assert.equal(state.compare.shotAId, s3.shot.id);
  assert.deepEqual(state.compare.targetB, { kind: 'live' });
  assert.equal(state.compare.split, 0.5);

  // Switch to Shot 1 vs Shot 2.
  state = setCompareShotA(state, s1.shot.id);
  state = setCompareTargetB(state, { kind: 'shot', shotId: s2.shot.id });
  assert.equal(state.compare.shotAId, s1.shot.id);
  assert.deepEqual(state.compare.targetB, { kind: 'shot', shotId: s2.shot.id });

  // Setting A to current B swaps cleanly instead of leaving A === B.
  state = setCompareShotA(state, s2.shot.id);
  assert.equal(state.compare.shotAId, s2.shot.id);
  assert.deepEqual(state.compare.targetB, { kind: 'shot', shotId: s1.shot.id });

  // Setting B to current A swaps back cleanly.
  state = setCompareTargetB(state, { kind: 'shot', shotId: s2.shot.id });
  assert.equal(state.compare.shotAId, s1.shot.id);
  assert.deepEqual(state.compare.targetB, { kind: 'shot', shotId: s2.shot.id });

  // Explicit swapCompareSides flips Shot A and Shot B.
  state = swapCompareSides(state);
  assert.equal(state.compare.shotAId, s2.shot.id);
  assert.deepEqual(state.compare.targetB, { kind: 'shot', shotId: s1.shot.id });

  // Evicting Shot 1 while Shot 1 is targetB reconciles targetB back to Live.
  for (let i = 4; i <= 9; i++) {
    state = pushMockShot(state, tracker).state;
  }
  assert.equal(state.shots.some(s => s.id === s1.shot.id), false);
  assert.equal(state.compare.active, true);
  assert.equal(state.compare.shotAId, s2.shot.id);
  assert.deepEqual(state.compare.targetB, { kind: 'live' });

  // Deleting Shot 2 while Shot 2 is shotAId reassigns shotAId to a remaining shot.
  const del2 = deleteRenderShot(state, s2.shot.id);
  state = del2.state;
  assert.ok(del2.removed);
  revokeShotResources(del2.removed, tracker.urls);
  assert.equal(state.compare.active, true);
  assert.ok(state.compare.shotAId && state.compare.shotAId !== s2.shot.id);

  // Exiting compare preserves shots.
  state = exitCompareMode(state);
  assert.equal(state.compare.active, false);
  assert.equal(state.shots.length, 7);

  // Re-enter compare, then delete all remaining shots -> compare deactivates cleanly.
  state = enterCompareMode(state);
  while (state.shots.length > 0) {
    const id = state.shots[0].id;
    const del = deleteRenderShot(state, id);
    state = del.state;
    if (del.removed) revokeShotResources(del.removed, tracker.urls);
  }
  assert.equal(state.compare.active, false);
  assert.equal(state.compare.shotAId, null);
  assert.equal(tracker.active().length, 0);
});

test('wipe split clamping and keyboard accessibility step cleanly within [0, 1]', () => {
  assert.equal(clampCompareSplit(-0.4), 0);
  assert.equal(clampCompareSplit(0), 0);
  assert.equal(clampCompareSplit(0.42), 0.42);
  assert.equal(clampCompareSplit(1), 1);
  assert.equal(clampCompareSplit(1.75), 1);
  assert.equal(clampCompareSplit(Number.NaN), 0.5);
  assert.equal(clampCompareSplit(Number.POSITIVE_INFINITY, 0.3), 0.3);

  assert.equal(stepCompareSplit(0.1, 0.05), 0.15);
  assert.equal(stepCompareSplit(0.3, -0.05), 0.25);
  assert.equal(stepCompareSplit(0.02, -0.05), 0);
  assert.equal(stepCompareSplit(0.98, 0.05), 1);

  const tracker = makeUrlTracker();
  let state = createInitialRenderShotsState();
  state = pushMockShot(state, tracker).state;
  state = enterCompareMode(state);
  state = setCompareSplit(state, -5);
  assert.equal(state.compare.split, 0);
  state = setCompareSplit(state, 5);
  assert.equal(state.compare.split, 1);

  assert.deepEqual(compareSliderSplitForKey(0.5, 'ArrowLeft', false), { handled: true, nextSplit: 0.45 });
  assert.deepEqual(compareSliderSplitForKey(0.5, 'ArrowLeft', true), { handled: true, nextSplit: 0.49 });
  assert.deepEqual(compareSliderSplitForKey(0.5, 'ArrowRight', false), { handled: true, nextSplit: 0.55 });
  assert.deepEqual(compareSliderSplitForKey(0.5, 'ArrowUp', true), { handled: true, nextSplit: 0.51 });
  assert.deepEqual(compareSliderSplitForKey(0.5, 'PageDown', false), { handled: true, nextSplit: 0.4 });
  assert.deepEqual(compareSliderSplitForKey(0.5, 'PageUp', false), { handled: true, nextSplit: 0.6 });
  assert.deepEqual(compareSliderSplitForKey(0.5, 'Home', false), { handled: true, nextSplit: 0 });
  assert.deepEqual(compareSliderSplitForKey(0.5, 'End', false), { handled: true, nextSplit: 1 });
  assert.deepEqual(compareSliderSplitForKey(0.5, 'Escape', false), { handled: true, exit: true });
  assert.deepEqual(compareSliderSplitForKey(0.5, 'Tab', false), { handled: false });
});

test('shot metadata clones camera and summarizes preset/lighting; export & clipboard handle edge cases', async () => {
  const render = defaultRender();
  render.defaultAppearance = { ...APPEARANCES[1].appearance };
  render.appearances = { body_1: { ...APPEARANCES[0].appearance } };
  render.environment.studio = { kind: 'softbox', intensity: 1.5 };
  render.environment.toneMapping = 'agx';

  const camera = makeCamera();
  const meta = buildRenderShotMetadata(render, camera, {
    method: 'path-tracing',
    width: 640,
    height: 360,
    samples: 32,
    denoised: true,
  });

  // Mutating caller camera later must not mutate stored shot metadata.
  camera.target[0] = 999;
  camera.yaw = 3.14;
  assert.deepEqual(meta.camera.target, [10, 20, 30]);
  assert.equal(meta.camera.yaw, 0.75);
  assert.equal(meta.method, 'path-tracing');
  assert.equal(meta.samples, 32);
  assert.equal(meta.denoised, true);
  assert.equal(meta.environmentKind, 'Softboxes');
  assert.equal(meta.appearanceOverrideCount, 1);
  assert.match(meta.materialPreset, /\(\+1\)$/);
  assert.match(meta.lightingSummary, /Softboxes · \d+ lights · AgX/);

  assert.equal(exportShotFilename('NEMA-17 Bracket.bcad', { index: 3 }), 'NEMA-17_Bracket-shot-3.png');
  assert.equal(exportShotFilename('   ', { index: 1 }), 'render-shot-1.png');

  const sampleBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
  const unsupported = await copyShotBlobToClipboard(sampleBlob, undefined);
  assert.equal(unsupported.ok, false);

  const prevClipboardItem = (globalThis as Record<string, unknown>).ClipboardItem;
  let wroteItems: unknown[] = [];
  (globalThis as Record<string, unknown>).ClipboardItem = class MockClipboardItem {
    constructor(public readonly items: Record<string, Blob>) {}
  };
  try {
    const okRes = await copyShotBlobToClipboard(sampleBlob, {
      async write(items) {
        wroteItems = items;
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal(wroteItems.length, 1);
  } finally {
    if (prevClipboardItem === undefined) delete (globalThis as Record<string, unknown>).ClipboardItem;
    else (globalThis as Record<string, unknown>).ClipboardItem = prevClipboardItem;
  }
});

test('RenderShotsStrip and RenderCompareOverlay render expected ARIA controls, A/B badges, and wipe clip-path', () => {
  const tracker = makeUrlTracker();
  let state = createInitialRenderShotsState();
  const s1 = pushMockShot(state, tracker, { presetIdx: 0 }); state = s1.state;
  const s2 = pushMockShot(state, tracker, { presetIdx: 2, method: 'path-tracing', samples: 16 }); state = s2.state;
  state = selectRenderShot(state, s1.shot.id);
  state = enterCompareMode(state, {
    shotAId: s1.shot.id,
    targetB: { kind: 'shot', shotId: s2.shot.id },
    split: 0.3,
  });

  const noop = () => {};
  const stripHtml = renderToStaticMarkup(
    createElement(RenderShotsStrip, {
      available: true,
      geometryReady: true,
      controller: {
        shots: state.shots,
        maxShots: MAX_RENDER_SHOTS,
        selectedShotId: state.selectedShotId,
        selectedShot: s1.shot,
        compare: state.compare,
        capturing: false,
        copiedShotId: null,
        captureLiveShot: async () => null,
        selectShot: noop,
        deleteShot: noop,
        exportShot: async () => {},
        copyShot: async () => true,
        applyShotCamera: noop,
        toggleCompare: noop,
        compareShotVsLive: noop,
        setCompareShotA: noop,
        setCompareTargetB: noop,
        swapCompareSides: noop,
        resetCompareSplit: noop,
      },
    }),
  );

  assert.match(stripHtml, /aria-label="Render shots history"/);
  assert.match(stripHtml, /aria-label="Capture shot"/);
  assert.match(stripHtml, /aria-label="Compare renders"/);
  assert.match(stripHtml, /2\/8/);
  assert.match(stripHtml, /aria-label="Compare source A"/);
  assert.match(stripHtml, /aria-label="Compare target B"/);
  assert.match(stripHtml, /aria-label="Swap A and B"/);
  assert.match(stripHtml, /30%/);
  assert.match(stripHtml, /16spp/);
  assert.match(stripHtml, /aria-label="Delete Shot 1"/);
  assert.match(stripHtml, /aria-label="Delete Shot 2"/);

  const overlayShotVsShotHtml = renderToStaticMarkup(
    createElement(RenderCompareOverlay, {
      compare: state.compare,
      shots: state.shots,
      onSplitChange: noop,
      onExit: noop,
    }),
  );

  assert.match(overlayShotVsShotHtml, /data-compare-mode="shot-vs-shot"/);
  assert.match(overlayShotVsShotHtml, /inset\(0 70\.0000% 0 0\)/);
  assert.match(overlayShotVsShotHtml, /role="slider"/);
  assert.match(overlayShotVsShotHtml, /aria-valuenow="30"/);
  assert.match(overlayShotVsShotHtml, /30% Shot 1 vs 70% Shot 2/);
  assert.match(overlayShotVsShotHtml, /Compare A: Shot 1/);
  assert.match(overlayShotVsShotHtml, /Compare B: Shot 2/);

  const liveState = setCompareTargetB(setCompareSplit(state, 0.65), { kind: 'live' });
  const overlayLiveHtml = renderToStaticMarkup(
    createElement(RenderCompareOverlay, {
      compare: liveState.compare,
      shots: liveState.shots,
      onSplitChange: noop,
      onExit: noop,
    }),
  );

  assert.match(overlayLiveHtml, /data-compare-mode="shot-vs-live"/);
  assert.match(overlayLiveHtml, /inset\(0 35\.0000% 0 0\)/);
  assert.match(overlayLiveHtml, /aria-valuenow="65"/);
  assert.match(overlayLiveHtml, /65% Shot 1 vs 35% Live Viewport/);
  assert.match(overlayLiveHtml, /Live Viewport/);
});
