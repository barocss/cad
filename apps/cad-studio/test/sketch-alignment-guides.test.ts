import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc } from '@barocss/cad-model/doc';
import {
  settleShape,
  xyPlane,
  type P2,
  type Polygon,
  type SketchShape,
  type SketchState,
} from '@barocss/cad-model/sketch';
import {
  collectSketchAlignmentAnchors,
  createAlignmentReferenceRegistry,
  inferSketchAlignment,
  type AlignmentAnchor,
} from '../src/sketch/sketchAlignmentGuides';
import { defaultObjectSnapKinds, toggleObjectSnapKind } from '../src/sketch/objectSnapKinds';
import {
  parseSketchAlignmentGuides,
  readSketchAlignmentGuides,
  SKETCH_ALIGNMENT_GUIDES_KEY,
  writeSketchAlignmentGuides,
} from '../src/sketch/useSketchAlignmentGuides';
import { SketchSnapControls } from '../src/sketch/SketchSnapControls';
import { createValueStore } from '../src/state/valueStore';
import { UI_COPY_LIMITS } from '../src/ui/cadContract';
import { ViewDisplayControls } from '../src/ui/ViewDisplayControls';
import { AlignmentGuideMarks } from '../src/viewport/AlignmentGuideMarks';
import { OrbitCamera } from '../src/viewport/camera';
import { type SketchLengthLabelLayout } from '../src/viewport/sketchLengthLabelLayout';
import { drawSketchOverlay } from '../src/viewport/sketchOverlay';
import { advanceSketchPointPress, type SketchPointPress } from '../src/viewport/sketchPointDrag';

const near = (a: number, b: number, tol = 1e-6) =>
  assert.ok(Number.isFinite(a) && Math.abs(a - b) <= tol, `${a} != ${b}`);

const closePoly = (pts: P2[], bulges?: number[]): Polygon => {
  const open = {
    kind: 'polygon',
    closed: false,
    points: pts,
    bulges: bulges ?? pts.map(() => 0),
  } as unknown as Polygon;
  return settleShape({ ...open, closed: true }, open).shape as Polygon;
};

test('sketchAlignmentGuides preference defaults true, persists only its own key, and degrades gracefully on storage failures', () => {
  assert.equal(parseSketchAlignmentGuides('off'), false);
  for (const raw of [null, '', 'on', 'true', '1', 'OFF', 'invalid']) {
    assert.equal(parseSketchAlignmentGuides(raw), true);
  }
  const calls: unknown[] = [];
  assert.deepEqual(
    readSketchAlignmentGuides(() => ({ getItem(k) { calls.push(k); return 'off'; } })),
    { enabled: false, persistent: true },
  );
  assert.equal(
    writeSketchAlignmentGuides(() => ({ setItem(k, v) { calls.push([k, v]); } }), true),
    true,
  );
  assert.deepEqual(calls, [SKETCH_ALIGNMENT_GUIDES_KEY, [SKETCH_ALIGNMENT_GUIDES_KEY, 'on']]);

  const denied = () => { throw new Error('storage blocked'); };
  assert.deepEqual(readSketchAlignmentGuides(denied), { enabled: true, persistent: false });
  assert.deepEqual(readSketchAlignmentGuides(() => ({ getItem: denied })), { enabled: true, persistent: false });
  assert.equal(writeSketchAlignmentGuides(denied, false), false);
  assert.equal(writeSketchAlignmentGuides(() => ({ setItem: denied }), false), false);
});

test('ViewDisplayControls and SketchSnapControls expose sketchAlignmentGuides toggle with concise copy and session-only notice', () => {
  const renderDisplay = (enabled: boolean, persistent: boolean) =>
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
          autoScaleSketchOnFirstDimension: { enabled: true, persistent: true, set: () => {} },
          sketchAlignmentGuides: { enabled, persistent, set: () => {} },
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

  const displayOn = renderDisplay(true, true);
  assert.match(displayOn, /aria-pressed="true"[^>]*aria-label="Sketch alignment guides"|aria-label="Sketch alignment guides"[^>]*aria-pressed="true"/);
  assert.doesNotMatch(displayOn, /sketch-alignment-guides-session-only/);

  const displaySessionOnly = renderDisplay(false, false);
  assert.match(displaySessionOnly, /aria-pressed="false"[^>]*aria-label="Sketch alignment guides"|aria-label="Sketch alignment guides"[^>]*aria-pressed="false"/);
  assert.match(displaySessionOnly, /sketch-alignment-guides-session-only/);

  const snapControlsHtml = renderToStaticMarkup(
    createElement(SketchSnapControls, {
      twoPoint: { available: false, visible: null, preview: null, begin() {}, cancel() {}, apply() {}, setMode() {}, setValue() {}, input: { read: () => null, pick() {} } } as unknown as Parameters<typeof SketchSnapControls>[0]['twoPoint'],
      extension: { available: false, stage: null, toggle() {}, cancel() {}, input: { read: () => null, arm() {}, consume() {} } } as unknown as Parameters<typeof SketchSnapControls>[0]['extension'],
      objectKinds: defaultObjectSnapKinds(),
      alignmentGuides: { enabled: true, persistent: true, set() {} },
      crossingToolSupported: true,
      onToggleObjectKind() {},
    }),
  );
  assert.match(snapControlsHtml, /data-sketch-preference="sketchAlignmentGuides"/);
  assert.match(snapControlsHtml, /aria-pressed="true"[^>]*aria-label="Alignment guides"|aria-label="Alignment guides"[^>]*aria-pressed="true"/);

  for (const html of [displaySessionOnly, snapControlsHtml]) {
    for (const attr of ['data-tip-desc', 'title'] as const) {
      for (const m of html.matchAll(new RegExp(`${attr}="([^"]*)"`, 'g'))) {
        assert.ok(m[1].length <= UI_COPY_LIMITS.tooltipDescMaxChars, `${attr} too long: ${m[1]}`);
      }
    }
  }
});

test('collectSketchAlignmentAnchors extracts endpoints, midpoints, circle/arc centers, and origin while filtering quadrants and moving rectangle corner', () => {
  const rect: SketchShape = { kind: 'rectangle', a: [10, 10], b: [30, 20] };
  const circle: SketchShape = { kind: 'circle', c: [45, 18.5], r: 5 };
  // Quarter-circle arc from [60, 0] to [70, 10] with bulge = sqrt(2)-1 -> center at [60, 10]
  const arcPoly: SketchShape = { kind: 'polygon', points: [[60, 0], [70, 10]], closed: false, bulges: [Math.SQRT2 - 1, 0], pending: false };
  const hiddenConstruction: SketchShape = { kind: 'circle', c: [99, 99], r: 4, construction: true };

  const sketch: SketchState = {
    plane: xyPlane(),
    tool: 'polygon',
    shape: { kind: 'polygon', points: [[5, 5], [15, 5]], closed: false, bulges: [0, 0] },
    done: [rect, circle, arcPoly, hiddenConstruction],
    hideConstruction: true,
  };

  const anchors = collectSketchAlignmentAnchors({ sketch });
  const has = (x: number, y: number, kind?: AlignmentAnchor['kind']) =>
    anchors.some(a => Math.abs(a.at[0] - x) < 1e-4 && Math.abs(a.at[1] - y) < 1e-4 && (!kind || a.kind === kind));

  assert.ok(has(0, 0, 'origin'));
  // Rectangle corners, midpoints, center
  assert.ok(has(10, 10, 'end'));
  assert.ok(has(30, 20, 'end'));
  assert.ok(has(20, 10, 'mid'));
  assert.ok(has(20, 15, 'centre'));
  // Circle center yes, circle quadrant (50, 18.5) NO
  assert.ok(has(45, 18.5, 'centre'));
  assert.equal(has(50, 18.5), false);
  // Arc center [60, 10], endpoints, midpoint
  assert.ok(has(60, 10, 'centre'));
  assert.ok(has(60, 0, 'end'));
  assert.ok(has(70, 10, 'end'));
  // Hidden construction ignored
  assert.equal(has(99, 99), false);

  // Respects objectSnapKinds filtering
  const noCentre = toggleObjectSnapKind(defaultObjectSnapKinds(), 'centre');
  const filteredAnchors = collectSketchAlignmentAnchors({ sketch, objectKinds: noCentre });
  assert.equal(filteredAnchors.some(a => Math.abs(a.at[0] - 45) < 1e-4 && Math.abs(a.at[1] - 18.5) < 1e-4), false);

  // Active rectangle drafting excludes its own starting corner so zero-area rectangles are never snapped
  const rectDraftAnchors = collectSketchAlignmentAnchors({
    sketch: { plane: xyPlane(), tool: 'rectangle', shape: { kind: 'rectangle', a: [12.3, 45.6], b: [12.3, 45.6] } },
    liveShape: { kind: 'rectangle', a: [12.3, 45.6], b: [12.3, 45.6] },
    drafting: true,
  });
  assert.equal(rectDraftAnchors.some(a => a.at[0] === 12.3 && a.at[1] === 45.6), false);
});

test('inferSketchAlignment snaps H, V, and dual H+V intersections with zoom-adaptive tolerance and hover-registration priority', () => {
  const circleCenter: AlignmentAnchor = { at: [10, 25.25], kind: 'centre' };
  const lineMid: AlignmentAnchor = { at: [38.75, 5], kind: 'mid' };
  const sameYCorner: AlignmentAnchor = { at: [80, 25.25], kind: 'end' };
  const anchors: AlignmentAnchor[] = [sameYCorner, circleCenter, lineMid];

  // Zoomed at 10 px/mm: 7 px tolerance = 0.7 mm
  const project10 = ([u, v]: P2): [number, number] => [u * 10, -v * 10];
  const grid1 = (v: number) => Math.round(v);

  // Horizontal alignment only -> Y snaps to 25.25, X snaps to grid 50
  const hOnly = inferSketchAlignment({
    cursorPlane: [50.3, 25.6],
    pointerScreen: project10([50.3, 25.6]),
    anchors,
    project: project10,
    snapCoord: grid1,
  });
  assert.ok(hOnly);
  assert.equal(hOnly.snappedAxes, 'h');
  assert.deepEqual(hOnly.point, [50, 25.25]);
  assert.equal(hOnly.horizontal?.anchor.kind, 'end'); // closer along X (50 vs 10 vs 80? wait: 80 is closer to 50 than 10 -> 30 vs 40!)

  // Explicit hover registration overrides tie-breaking along the same line
  const registry = createAlignmentReferenceRegistry();
  const registered = registry.registerNear(anchors, project10, project10([10.2, 25.3]), 8);
  assert.deepEqual(registered?.at, [10, 25.25]);

  const hRegistered = inferSketchAlignment({
    cursorPlane: [50.3, 25.6],
    pointerScreen: project10([50.3, 25.6]),
    anchors,
    registeredRanks: registry.registeredRanks(),
    project: project10,
    snapCoord: grid1,
  });
  assert.ok(hRegistered);
  assert.deepEqual(hRegistered.horizontal?.anchor.at, [10, 25.25]);
  assert.equal(hRegistered.horizontal?.anchor.registered, true);

  // Vertical alignment only -> X snaps to 38.75, Y snaps to grid 60
  const vOnly = inferSketchAlignment({
    cursorPlane: [39.1, 60.4],
    pointerScreen: project10([39.1, 60.4]),
    anchors,
    project: project10,
    snapCoord: grid1,
  });
  assert.ok(vOnly);
  assert.equal(vOnly.snappedAxes, 'v');
  assert.deepEqual(vOnly.point, [38.75, 60]);
  assert.equal(vOnly.vertical?.anchor.kind, 'mid');

  // Dual H+V intersection -> snaps simultaneously to [38.75, 25.25]
  const hv = inferSketchAlignment({
    cursorPlane: [39.1, 25.5],
    pointerScreen: project10([39.1, 25.5]),
    anchors,
    registeredRanks: registry.registeredRanks(),
    project: project10,
    snapCoord: grid1,
  });
  assert.ok(hv);
  assert.equal(hv.snappedAxes, 'hv');
  assert.deepEqual(hv.point, [38.75, 25.25]);
  assert.deepEqual(hv.horizontal?.anchor.at, [10, 25.25]);
  assert.deepEqual(hv.vertical?.anchor.at, [38.75, 5]);

  // Zoom-adaptive check: 2 mm offset is outside 7 px at 10 px/mm (20 px), but inside 7 px at 2 px/mm (4 px)
  const offsetFarAt10 = inferSketchAlignment({
    cursorPlane: [50, 27.25],
    pointerScreen: project10([50, 27.25]),
    anchors,
    project: project10,
  });
  assert.equal(offsetFarAt10, null);

  const project2 = ([u, v]: P2): [number, number] => [u * 2, -v * 2];
  const offsetNearAt2 = inferSketchAlignment({
    cursorPlane: [50, 27.25],
    pointerScreen: project2([50, 27.25]),
    anchors,
    project: project2,
  });
  assert.ok(offsetNearAt2);
  assert.equal(offsetNearAt2.point[1], 25.25);

  // Single-point diagonal outside direct snap never emits dual H+V onto the exact same point
  const singleOnly: AlignmentAnchor[] = [{ at: [20, 20], kind: 'end' }];
  const diag = inferSketchAlignment({
    cursorPlane: [20.6, 20.5],
    pointerScreen: project10([20.6, 20.5]),
    anchors: singleOnly,
    project: project10,
  });
  assert.ok(diag);
  assert.notEqual(diag.snappedAxes, 'hv');
  assert.equal(diag.snappedAxes, 'h');

  // Unhovered background corner 1 mm away at zoomed-out 6 px/mm (6 px < 7 px) must not steal an exact grid click unless registered
  const project6 = ([u, v]: P2): [number, number] => [u * 6, -v * 6];
  const arcReg = createAlignmentReferenceRegistry();
  const distantCorner: AlignmentAnchor[] = [{ at: [28, 35], kind: 'end' }];
  assert.equal(
    inferSketchAlignment({
      cursorPlane: [17, 34],
      pointerScreen: project6([17, 34]),
      anchors: distantCorner,
      registeredRanks: arcReg.registeredRanks(),
      project: project6,
      snapCoord: grid1,
    }),
    null,
  );
  arcReg.register(distantCorner[0]);
  const registeredZoomed = inferSketchAlignment({
    cursorPlane: [17, 34],
    pointerScreen: project6([17, 34]),
    anchors: distantCorner,
    registeredRanks: arcReg.registeredRanks(),
    project: project6,
    snapCoord: grid1,
  });
  assert.ok(registeredZoomed);
  assert.deepEqual(registeredZoomed.point, [17, 35]);
});

test('vertex drag alignment snaps dragged polygon vertex to stationary anchor and renders guides in Select mode', () => {
  const poly = closePoly([[0, 0], [40, 0], [40, 30], [0, 30]]);
  const circleDone: SketchShape = { kind: 'circle', c: [65, 36.25], r: 5 };
  const sketch: SketchState = {
    plane: xyPlane(),
    tool: 'select',
    shape: poly,
    done: [circleDone],
  };

  const project = ([u, v]: P2): [number, number] => [u * 10, -v * 10];
  const anchors = collectSketchAlignmentAnchors({
    sketch,
    draggingVertex: { outline: poly, pointIndex: 2 },
  });
  // Dragged vertex [40, 30] and its adjacent midpoints must be excluded, while [65, 36.25] & [40, 0] stay.
  assert.equal(anchors.some(a => a.at[0] === 40 && a.at[1] === 30), false);
  assert.ok(anchors.some(a => a.at[0] === 65 && a.at[1] === 36.25 && a.kind === 'centre'));

  const alignment = inferSketchAlignment({
    cursorPlane: [40.2, 36.5],
    pointerScreen: project([40.2, 36.5]),
    anchors,
    project,
  });
  assert.ok(alignment);
  assert.equal(alignment.snappedAxes, 'hv');
  assert.deepEqual(alignment.point, [40, 36.25]);

  const press: SketchPointPress = {
    owner: sketch,
    outline: poly,
    point: 2,
    pointer: 1,
    frame: 'test',
    pixel: project([40, 30]),
    at: [40, 30],
    active: false,
  };
  advanceSketchPointPress(press, project([40.2, 36.5]), [40.2, 36.5], 1, false, alignment);
  assert.equal(press.active, true);
  assert.ok(press.last);
  near(press.last.points[2][0], 40);
  near(press.last.points[2][1], 36.25);

  // Verify drawSketchOverlay renders AlignmentGuideMarks during vertex drag even though tool === 'select' (picking: true)
  const cam = new OrbitCamera();
  cam.setView('top');
  cam.ortho = true;
  cam.target = [30, 20, 0];
  cam.distance = 120;
  const items: ReactNode[] = [];
  drawSketchOverlay({
    sk: sketch,
    shape: press.last,
    cam,
    w: 1000,
    h: 800,
    draft: { cursor: null, alignment },
    bezierPoles: [],
    ellipse: null,
    centreArc: null,
    bandCache: { current: null },
    picking: true,
    cutting: false,
    banding: false,
    pointDragging: true,
    dimensions: {},
    lengthLabelLayout: { position: () => undefined, reset: () => {}, cancel: () => false, handlers: () => ({} as never) } as unknown as SketchLengthLabelLayout,
    items,
  });
  const svgHtml = renderToStaticMarkup(createElement('svg', null, ...items));
  assert.match(svgHtml, /class="sk-alignment-guides"/);
  assert.match(svgHtml, /data-alignment-axes="hv"/);
  assert.match(svgHtml, /data-alignment-anchor-kind="centre"/);
  assert.match(svgHtml, /data-alignment-anchor-kind="end"/);
  assert.doesNotMatch(svgHtml, /class="sk-osnap"/);

  // Direct AlignmentGuideMarks sanity check for H+V text badge
  const marksHtml = renderToStaticMarkup(
    createElement(AlignmentGuideMarks, { alignment, project: (u, v) => project([u, v]) }),
  );
  assert.match(marksHtml, />H\+V</);
});
