import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc } from '@barocss/cad-model/doc';
import {
  autoScalePendingFirstDimension,
  commitDimension,
  dimensionValue,
  settleShape,
  xyPlane,
  type Polygon,
  type SketchShape,
  type SketchState,
} from '@barocss/cad-model/sketch';
import { createDraftHistory, draftHistoryState, outlineHistoryState, restoreDraftHistory } from '../src/sketch/draftHistory';
import {
  parseSketchFirstDimAutoScale,
  readSketchFirstDimAutoScale,
  SKETCH_FIRST_DIM_AUTOSCALE_KEY,
  writeSketchFirstDimAutoScale,
} from '../src/sketch/useSketchFirstDimAutoScale';
import { createValueStore } from '../src/state/valueStore';
import { UI_COPY_LIMITS } from '../src/ui/cadContract';
import { ViewDisplayControls } from '../src/ui/ViewDisplayControls';
import { studioSketchViewportActions } from '../src/viewport/studioSketchViewportActions';

const near = (a: number, b: number, tol = 1e-6) =>
  assert.ok(Number.isFinite(a) && Math.abs(a - b) <= tol, `${a} != ${b}`);

function closePoly(pts: [number, number][], bulges?: number[]): Polygon {
  const open = {
    kind: 'polygon',
    closed: false,
    points: pts,
    bulges: bulges ?? pts.map(() => 0),
  } as unknown as Polygon;
  return settleShape({ ...open, closed: true }, open).shape as Polygon;
}

function viewportActionsHarness(source: Polygon, autoScaleOnFirstDimension = true) {
  const doc = emptyDoc();
  const history = createDraftHistory();
  let sketch: SketchState = { plane: xyPlane(), tool: 'dimension', shape: source };
  const liveShape = { current: source as SketchShape | null };
  const errors: string[] = [];

  const actions = studioSketchViewportActions({
    liveShape,
    sketch,
    currentSketchSource: () => undefined,
    setSketch: next => {
      sketch = (typeof next === 'function' ? next(sketch) : next) ?? sketch;
    },
    setSketchError: reason => {
      errors.push(reason);
    },
    clearOutlinePickIssue: () => undefined,
    updateCircleDiameter: () => undefined,
    setConstraintConflict: reason => {
      errors.push(reason);
    },
    updateShape: next => {
      assert.equal(next?.kind, 'polygon');
      const prev = liveShape.current;
      const settled = settleShape(next, prev);
      assert.equal(settled.error, null);
      if (prev && settled.shape) {
        history.push(outlineHistoryState(prev), outlineHistoryState(settled.shape));
      }
      liveShape.current = settled.shape;
      sketch = { ...sketch, shape: settled.shape, editDim: null };
    },
    trimSketch: () => undefined,
    autoScaleOnFirstDimension,
  });

  return {
    actions,
    history,
    errors,
    doc,
    get sketch() {
      return sketch;
    },
    get live() {
      return liveShape.current as Polygon;
    },
    undo() {
      const step = history.undo(draftHistoryState(doc, sketch));
      assert.ok(step, 'expected undo step');
      sketch = restoreDraftHistory(sketch, step);
      liveShape.current = sketch.shape ?? null;
      return sketch;
    },
    redo() {
      const step = history.redo(draftHistoryState(doc, sketch));
      assert.ok(step, 'expected redo step');
      sketch = restoreDraftHistory(sketch, step);
      liveShape.current = sketch.shape ?? null;
      return sketch;
    },
  };
}

test('autoScaleSketchOnFirstDimension preference defaults true, persists only its own key, and degrades gracefully on storage failures', () => {
  assert.equal(parseSketchFirstDimAutoScale('off'), false);
  for (const raw of [null, '', 'on', 'true', '1', 'OFF', 'invalid']) {
    assert.equal(parseSketchFirstDimAutoScale(raw), true);
  }
  const calls: unknown[] = [];
  assert.deepEqual(
    readSketchFirstDimAutoScale(() => ({ getItem(k) { calls.push(k); return 'off'; } })),
    { enabled: false, persistent: true },
  );
  assert.equal(
    writeSketchFirstDimAutoScale(() => ({ setItem(k, v) { calls.push([k, v]); } }), true),
    true,
  );
  assert.deepEqual(calls, [SKETCH_FIRST_DIM_AUTOSCALE_KEY, [SKETCH_FIRST_DIM_AUTOSCALE_KEY, 'on']]);

  const denied = () => { throw new Error('storage blocked'); };
  assert.deepEqual(readSketchFirstDimAutoScale(denied), { enabled: true, persistent: false });
  assert.deepEqual(readSketchFirstDimAutoScale(() => ({ getItem: denied })), { enabled: true, persistent: false });
  assert.equal(writeSketchFirstDimAutoScale(denied, false), false);
  assert.equal(writeSketchFirstDimAutoScale(() => ({ setItem: denied }), false), false);
});

test('ViewDisplayControls renders Sketch preference toggle for autoScaleSketchOnFirstDimension with concise tooltip and Session only notice', () => {
  const render = (enabled: boolean, persistent: boolean) =>
    renderToStaticMarkup(
      createElement(ViewDisplayControls, {
        doc: emptyDoc(),
        viewport: { current: null },
        cornerRight: { current: null },
        display: {
          displayOpen: true,
          setDisplayOpen: () => {},
          displayMode: 'shaded-with-edges',
          setDisplayMode: () => {},
          effectiveDisplayMode: 'shaded-with-edges',
          clearDisplayModeFailure: () => {},
          isolatedInstances: undefined,
          setIsolatedInstances: () => {},
          isolationSelection: undefined,
        },
        view: {
          ortho: false,
          sketching: true,
          sketchReopenCamera: { enabled: true, persistent: true, set: () => {} },
          autoScaleSketchOnFirstDimension: { enabled, persistent, set: () => {} },
          ao: false,
          setAo: () => {},
          theme: 'dark',
          setTheme: () => {},
          rendering: false,
          printing: false,
          viewBackend: 'webgpu',
        },
        section: {
          section: null,
          documentSession: 0,
          setSection: () => {},
          sectionHatchOn: false,
          setSectionHatchOn: () => {},
          sectionBox: { min: [0, 0, 0], max: [10, 10, 10] },
          sectionFacePick: null,
          setSectionFacePick: () => {},
          sketchSection: () => {},
          cameraEye: () => [0, 0, 100] as [number, number, number],
        },
        analysis: {
          analysis: null,
          setAnalysis: () => {},
          mapKind: null,
          setMapKind: () => {},
          mapLegend: null,
          mapScope: { kind: 'whole' } as unknown as Parameters<typeof ViewDisplayControls>[0]['analysis']['mapScope'],
          mapHover: null,
          setMapHover: () => {},
          mouldResult: null,
          mouldSpread: 0,
          setMouldSpread: () => {},
        },
        picking: { pickFilter: 'all', cyclePickFilter: () => {}, snapStep: 1, cycleSnapStep: () => {}, setSelection: () => {} },
        explodeStore: createValueStore(0),
      }),
    );

  const onHtml = render(true, true);
  assert.match(onHtml, /aria-label="Sketch"/);
  assert.match(onHtml, /aria-label="Auto-scale sketch on first dimension" aria-pressed="true"/);
  assert.doesNotMatch(onHtml, /sketch-first-dim-autoscale-session-only/);

  const sessionOnlyHtml = render(false, false);
  assert.match(sessionOnlyHtml, /aria-label="Auto-scale sketch on first dimension" aria-pressed="false"/);
  assert.match(sessionOnlyHtml, /sketch-first-dim-autoscale-session-only/);
  for (const attr of ['data-tip-desc', 'title'] as const) {
    for (const m of sessionOnlyHtml.matchAll(new RegExp(`${attr}="([^"]*)"`, 'g'))) {
      assert.ok(m[1].length <= UI_COPY_LIMITS.tooltipDescMaxChars, `${attr} too long: ${m[1]}`);
    }
  }
});

test('viewport onDimCommit proportionally scales hand-drawn sketch on first dimension and reverts both in a single undo step', () => {
  const freeSketch = closePoly([[20, 10], [60, 10], [65, 30], [40, 45], [15, 30]]);
  const beforePoints = freeSketch.points.map(p => [...p]);
  const harness = viewportActionsHarness(freeSketch, true);

  harness.actions.onDimCommit?.('len0', 80, freeSketch);
  assert.deepEqual(harness.errors, []);
  const afterFirst = harness.live;
  near(dimensionValue(afterFirst, 'len0')!, 80);
  // Segment 2 length originally sqrt(25^2 + 15^2); 2x uniform scale doubles all edges cleanly.
  near(dimensionValue(afterFirst, 'len2')!, 2 * dimensionValue(freeSketch, 'len2')!);
  assert.deepEqual(afterFirst.points, [
    [0, -5],
    [80, -5],
    [90, 35],
    [40, 65],
    [-10, 35],
  ]);

  // Second driving dimension does NOT proportionally rescale edge 0 again.
  harness.actions.onDimCommit?.('len1', 50, afterFirst);
  assert.deepEqual(harness.errors, []);
  near(dimensionValue(harness.live, 'len0')!, 80);
  near(dimensionValue(harness.live, 'len1')!, 50);

  // Two undos revert step 2, then step 1 (both scaling and first dimension together in ONE undo step).
  harness.undo();
  assert.equal(harness.live, afterFirst);
  harness.undo();
  assert.equal(harness.live, freeSketch);
  assert.deepEqual(harness.live.points, beforePoints);
  assert.deepEqual(harness.live.lengths ?? {}, {});

  // Redo restores the proportionally scaled sketch + driving dimension in ONE step.
  harness.redo();
  assert.equal(harness.live, afterFirst);
  near(dimensionValue(harness.live, 'len0')!, 80);
  near(dimensionValue(harness.live, 'len2')!, 2 * dimensionValue(freeSketch, 'len2')!);
});

test('opt-out preference disables proportional auto-scaling in both viewport commit and panel pending lock route', () => {
  const rect = closePoly([[20, 10], [60, 10], [60, 30], [20, 30]]);
  const optOut = viewportActionsHarness(rect, false);
  optOut.actions.onDimCommit?.('len0', 80, rect);
  assert.deepEqual(optOut.errors, []);
  near(dimensionValue(optOut.live, 'len0')!, 80);
  near(dimensionValue(optOut.live, 'len1')!, 20);

  // Panel pending lock route (`autoScalePendingFirstDimension` before `settleShape`)
  const panelLockedCandidate: Polygon = { ...rect, lengths: { 0: 80 } };
  const preScaled = autoScalePendingFirstDimension(rect, panelLockedCandidate) as Polygon;
  const settledOn = settleShape(preScaled, rect);
  assert.equal(settledOn.error, null);
  near(dimensionValue(settledOn.shape as Polygon, 'len1')!, 40);

  const settledOff = settleShape(panelLockedCandidate, rect);
  assert.equal(settledOff.error, null);
  near(dimensionValue(settledOff.shape as Polygon, 'len1')!, 20);

  // Already-dimensioned sketch is never re-scaled by `autoScalePendingFirstDimension`
  const second = { ...settledOn.shape as Polygon, lengths: { 0: 80, 1: 60 } };
  assert.equal(autoScalePendingFirstDimension(settledOn.shape as Polygon, second), second);
  // Direct commitDimension matches the opt-out contract consistently
  const directOptOut = commitDimension(rect, 'len0', 80, { autoScale: false });
  assert.ok(directOptOut.ok);
  near(dimensionValue(directOptOut.shape, 'len1')!, 20);
});
