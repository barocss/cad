import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, type SetStateAction } from 'react';
import { renderToString } from 'react-dom/server.edge';
import { emptyDoc, type SketchNode, type StudioDoc } from '@barocss/cad-model/doc';
import type { DirectGeometry } from '@barocss/cad-model/engine';
import { sketchShapes, xyPlane, type SketchShape } from '@barocss/cad-model/sketch';
import type { EngineClient } from '../src/engine/client';
import { useSketchActions } from '../src/sketch/useSketchActions';
import { equationCurveEdit, switchTool, TOOLS } from '../src/app/sketchControls';
import { evaluateNumericExpression, evaluateNumericExpressionDetailed } from '../src/app/mathExpression';
import { CadIcon } from '../src/ui/cadIcons';
import { SketchPanel } from '../src/ui/SketchPanel';
import { createConstraintInspection } from '../src/sketch/constraintInspection';
import type { SketchLengthLabelLayout } from '../src/viewport/sketchLengthLabelLayout';
import { OrbitCamera } from '../src/viewport/camera';
import { drawSketchOverlay } from '../src/viewport/sketchOverlay';
import type { SketchState } from '../src/viewport/Viewport';

function actions(sketch0: SketchState | null, params: Record<string, number> = {}) {
  let sketch = sketch0, api!: ReturnType<typeof useSketchActions>;
  const accepted: StudioDoc[] = [], direct: DirectGeometry[] = [], notices: { title: string; hint?: string }[] = [];
  const doc = { ...emptyDoc(), parameters: params };
  const docNow = { current: doc };
  const setSketch = (v: SetStateAction<SketchState | null>) => { sketch = typeof v === 'function' ? v(sketch) : v; };
  function Probe() {
    api = useSketchActions({
      model: { doc, evaluated: doc, fresh: true, busy: false, bodies: [], selection: { faces: [], edges: [], bodies: [] }, marker: null },
      editor: { sketch, setSketch, sketchGeneration: { current: 0 } },
      owner: { docNow, acceptanceScope: {} },
      worker: { engine: {} as unknown as EngineClient, nextRevision: () => 1 },
      viewport: { current: null },
      changes: {
        canChangeDocument: () => true,
        commit: next => { accepted.push(next); docNow.current = next; return true; },
        commitDirect: next => { direct.push(next); return true; },
        setSelection: () => {}, setEditNode: () => {}, setActive: () => {}, setPreviewBodies: () => {},
      },
      onNotice: n => notices.push(n),
    });
    return null;
  }
  renderToString(createElement(Probe));
  return { accepted, direct, notices, get api() { return api; }, get sketch() { return sketch; } };
}

test('Equation curve toolbar registration, unique shortcut/icon, and mathExpression trig/hyperbolic evaluation', () => {
  const tool = TOOLS.find(t => t.tool === 'equation-curve');
  assert.ok(tool, 'equation-curve tool registered in TOOLS');
  assert.equal(tool.key, 'U');
  assert.equal(TOOLS.filter(t => t.key === 'U').length, 1);
  assert.equal(tool.icon, 'cad-sk-equation');
  assert.equal(TOOLS.filter(t => t.icon === 'cad-sk-equation').length, 1);
  assert.match(renderToString(createElement(CadIcon, { name: 'cad-sk-equation' })), /<svg[\s\S]*<path/);

  // Upgraded mathExpression supports trig, hyperbolic, constants, and powers
  assert.equal(evaluateNumericExpression('2 * pi'), Math.round(2 * Math.PI * 1e9) / 1e9);
  assert.equal(evaluateNumericExpression('10 * sin(pi / 6) + cosh(0) + 2^3'), 14);
  assert.deepEqual(evaluateNumericExpressionDetailed('A * tanh(0) + B', { A: 5, B: 12 }), { ok: true, value: 12 });
});

test('Studio Finish sketch, Make curves, switchTool, SketchPanel UI, and overlay render Equation Curves end-to-end', async () => {
  const closedCam: SketchShape = {
    kind: 'equation-curve',
    mode: 'parametric',
    xExpr: 'R * cos(t) + 3 * cos(3 * t)',
    yExpr: 'R * sin(t) + 3 * sin(3 * t)',
    tMin: 0,
    tMax: 2 * Math.PI,
    rangeUnit: 'rad',
    samples: 64,
    close: 'none',
  };
  assert.ok('shape' in equationCurveEdit(closedCam, { R: 20 }));
  assert.ok('error' in equationCurveEdit({ ...closedCam, xExpr: 'sin(' }, { R: 20 }));

  // Finish sketch stores native equation-curve node and reopens cleanly
  const f = actions({ plane: xyPlane(), tool: 'equation-curve', shape: closedCam, done: [] }, { R: 20 });
  f.api.finishSketch();
  assert.equal(f.notices.length, 0, JSON.stringify(f.notices));
  assert.equal(f.accepted.length, 1);
  const node = f.accepted[0].nodes.at(-1) as SketchNode;
  assert.equal(node.kind, 'sketch');
  assert.equal(node.profile, 'equation-curve');

  const reopened = sketchShapes(node, { R: 20 });
  assert.equal(reopened.shape?.kind, 'equation-curve');

  // Open guide equation curve can be converted directly to 3D Direct NURBS curves via Make curves
  const openSine: SketchShape = {
    kind: 'equation-curve',
    mode: 'explicit',
    yExpr: '10 * sin(x / 10)',
    xMin: 0,
    xMax: 40,
    rangeUnit: 'mm',
    close: 'none',
  };
  const mc = actions({ plane: xyPlane(), tool: 'equation-curve', shape: openSine, done: [] });
  await mc.api.sketchToCurves();
  assert.equal(mc.notices.length, 0, JSON.stringify(mc.notices));
  assert.equal(mc.direct.length, 1);
  assert.equal(mc.direct[0].objects.length, 1);
  assert.equal(mc.sketch, null);

  // switchTool keeps an open equation curve in done beside the next shape
  const switched = switchTool({ plane: xyPlane(), tool: 'equation-curve', shape: openSine, done: [] }, 'rectangle');
  assert.equal(switched.tool, 'rectangle');
  assert.equal(switched.shape, null);
  assert.equal(switched.done?.length, 1);
  assert.equal(switched.done?.[0].kind, 'equation-curve');

  // SketchPanel & drawSketchOverlay render EquationCurveSection and live SVG curve cleanly
  const sk: SketchState = { plane: xyPlane(), tool: 'equation-curve', shape: closedCam, done: [openSine] };
  const panelHtml = renderToString(createElement(SketchPanel, {
    sketch: sk,
    constraintInspection: createConstraintInspection(),
    constraintDocument: { ...emptyDoc(), parameters: { R: 20 } },
    toolLabel: 'Equation curve',
    error: null,
    onShape: () => {},
  }));
  assert.match(panelHtml, /EQUATION CURVE/);
  assert.match(panelHtml, /Harmonic cam/);
  assert.match(panelHtml, /Sine plate/);
  assert.match(panelHtml, /aria-label="x\(t\) formula"/);
  assert.match(panelHtml, /aria-label="Apply equation curve"/);

  const items: ReturnType<typeof createElement>[] = [];
  const cam = new OrbitCamera();
  drawSketchOverlay({
    sk,
    shape: closedCam,
    cam,
    w: 800,
    h: 600,
    draft: { cursor: null },
    bezierPoles: [],
    ellipse: null,
    centreArc: null,
    bandCache: { current: null },
    picking: false,
    cutting: false,
    banding: false,
    parameters: { R: 20 },
    dimensions: {},
    lengthLabelLayout: {} as SketchLengthLabelLayout,
    items,
  });
  const svgHtml = renderToString(createElement('svg', null, ...items));
  assert.match(svgHtml, /<polygon[^>]*class="sk-shape"/);
  assert.match(svgHtml, /<polyline[^>]*class="sk-shape done open"/);
});
