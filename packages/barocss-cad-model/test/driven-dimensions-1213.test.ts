import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import {
  addParameters,
  parameterUses,
  parameterUsages,
  removeDrivenDimension,
  renameDrivenDimension,
  renameParameter,
  setDrivenDimension,
} from '../src/engine/parameters';
import { evaluateDrivenDimensionsFromBodies, planDrivenDimensions } from '../src/engine/drivenDimensions';
import { toPartDocument } from '../src/engine/part';
import { readStudioDoc } from '../src/engine/migrate';
import { resolveSketchDims } from '../src/sketch/reopen';

const near = (a: number, b: number, eps = 1e-5) => assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b}`);

test('#1213 named driven dimensions: face-to-face distance drives downstream extrusion expression and regenerates cleanly', () => {
  let doc: StudioDoc = { ...emptyDoc(), parameters: { z2: 35 } };
  // Body A: 20x20x10 at Z=0..10 (node 1)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  // Body B: 20x20x10 starting at z2 (node 3)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10], plane: { origin: [0, 0, 35], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 10 });

  doc = setDrivenDimension(doc, 'gap', {
    kind: 'face-distance',
    a: { body: { node: 1, side: 'solid' }, face: 'n1.top' },
    b: { body: { node: 3, side: 'solid' }, face: 'n3.bottom' },
    mode: 'normal',
  });

  // Downstream cylinder centered at (30, 0) whose height uses expression `gap / 2` and radius uses `gap - 15`
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [30, 0], radius: { expr: 'gap - 20' } });
  doc = withNode(doc, { kind: 'extrude', sketch: 4, height: { expr: 'gap / 2' } });

  const part = toPartDocument(doc);
  near(part.parameters.gap, 25); // 35 - 10 = 25

  const ev1 = evaluateDoc(doc, 1);
  assert.ok(ev1.ok && ev1.bodies.length === 3);
  const cyl1 = ev1.bodies[2];
  // Radius = 25 - 20 = 5, Height = 25 / 2 = 12.5 => Volume = pi * 25 * 12.5
  near(cyl1.volume!, Math.PI * 25 * 12.5, 1e-1);

  // Move Body B up to Z=50 -> gap becomes 40 => radius = 20, height = 20
  const moved: StudioDoc = {
    ...doc,
    nodes: doc.nodes.map((n, i) => i === 2 && n.kind === 'sketch'
      ? { ...n, plane: { origin: [0, 0, 50], normal: [0, 0, 1], xAxis: [1, 0, 0] } }
      : n),
  };
  near(toPartDocument(moved).parameters.gap, 40);
  const ev2 = evaluateDoc(moved, 2);
  assert.ok(ev2.ok);
  near(ev2.bodies[2].volume!, Math.PI * 400 * 20, 1);

  // Studio UI body evaluation helper matches exact same gap value
  const uiEval = evaluateDrivenDimensionsFromBodies(moved, ev2.bodies, resolveSketchDims);
  near(uiEval.values.gap, 40);
  assert.equal(uiEval.entries[0].kind, 'face-distance');
});

test('#1213 named driven dimensions: edge length drives downstream feature parameter expression', () => {
  let doc: StudioDoc = { ...emptyDoc(), parameters: { W: 30 } };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });

  const evBase = evaluateDoc(doc, 1);
  assert.ok(evBase.ok);
  // Pick a top edge whose length along X is W=30
  const xEdge = evBase.bodies[0].mesh.edges.find(e => e.axis === 'x');
  assert.ok(xEdge && xEdge.names[0]);

  doc = setDrivenDimension(doc, 'edge_len', {
    kind: 'edge-length',
    target: { body: { node: 1, side: 'solid' }, edge: xEdge.names[0] },
  });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [50, 0], max: [60, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: { expr: 'edge_len * 0.5 + 5' } });

  const ev1 = evaluateDoc(doc, 2);
  assert.ok(ev1.ok && ev1.bodies.length === 2);
  near(ev1.bodies[1].volume!, 10 * 10 * 20, 1e-2);

  // Change W from 30 -> 50 => edge_len = 50 => height = 30
  const ev2 = evaluateDoc({ ...doc, parameters: { W: 50 } }, 3);
  assert.ok(ev2.ok);
  near(ev2.bodies[1].volume!, 10 * 10 * 30, 1e-2);
});

test('#1213 named driven dimensions: sketch reference dimension (distance/dx/dy) feeds downstream feature expression', () => {
  let doc: StudioDoc = { ...emptyDoc(), parameters: { W: 30 } };
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    points: [[0, 0], [{ parameter: 'W' }, 0], [{ parameter: 'W' }, 40], [0, 40]],
    sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] },
    references: [
      { id: 'ref1', kind: 'distance', aId: 'e1', bId: 'e3', name: 'diag' },
      { id: 'ref2', kind: 'dx', aId: 'e1', bId: 'e2', name: 'span_x' },
    ],
  });
  // Extrusion 1 uses sketch 0 and extrudes by diag / 2 (= 50 / 2 = 25 for 30-40-50 triangle)
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: { expr: 'diag / 2' } });
  // Downstream extrusion uses span_x
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [60, 0], max: [70, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: { parameter: 'span_x' } });

  const part = toPartDocument(doc);
  near(part.parameters.diag, 50);
  near(part.parameters.span_x, 30);

  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 2);
  near(ev.bodies[0].volume!, 30 * 40 * 25, 1);
  near(ev.bodies[1].volume!, 10 * 10 * 30, 1);
});

test('#1213 cyclic references involving named driven dimensions are blocked with typed PARAMETER_CYCLE refusal', () => {
  // 1. Self-cycle inside the same sketch referencing its own reference dimension
  let selfSketch: StudioDoc = emptyDoc();
  selfSketch = withNode(selfSketch, {
    kind: 'sketch',
    profile: 'polygon',
    points: [[0, 0], [{ expr: 'diag / 2' }, 0], [30, 40], [0, 40]],
    sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] },
    references: [{ id: 'ref1', kind: 'distance', aId: 'e1', bId: 'e3', name: 'diag' }],
  });
  assert.throws(() => toPartDocument(selfSketch), (err: unknown) => (err as { code?: string }).code === 'PARAMETER_CYCLE');

  // 2. Self/upstream cycle on 3D solid face distance / edge length
  let cycle3d: StudioDoc = emptyDoc();
  cycle3d = withNode(cycle3d, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  cycle3d = withNode(cycle3d, { kind: 'extrude', sketch: 0, height: { expr: 'gap + 5' } });
  cycle3d = withNode(cycle3d, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20], plane: { origin: [0, 0, 40], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  cycle3d = withNode(cycle3d, { kind: 'extrude', sketch: 2, height: 10 });
  cycle3d = setDrivenDimension(cycle3d, 'gap', {
    kind: 'face-distance',
    a: { body: { node: 1, side: 'solid' }, face: 'n1.top' },
    b: { body: { node: 3, side: 'solid' }, face: 'n3.bottom' },
  });
  assert.throws(() => planDrivenDimensions(cycle3d), (err: unknown) => (err as { code?: string }).code === 'PARAMETER_CYCLE');
  const evalCycle = evaluateDoc(cycle3d, 1);
  assert.equal(evalCycle.ok, false);
  if (!evalCycle.ok) assert.equal(evalCycle.error.code, 'PARAMETER_CYCLE');

  // 3. Multi-hop upstream dependency: Sketch 0 uses edge_len from Extrude 1 (which depends on Sketch 0)
  let indirect: StudioDoc = emptyDoc();
  indirect = withNode(indirect, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'edge_len' }, 10] });
  indirect = withNode(indirect, { kind: 'extrude', sketch: 0, height: 10 });
  indirect = setDrivenDimension(indirect, 'edge_len', {
    kind: 'edge-length',
    target: { body: { node: 1, side: 'solid' }, edge: 'n1.top|n1.side0' },
  });
  assert.throws(() => toPartDocument(indirect), (err: unknown) => (err as { code?: string }).code === 'PARAMETER_CYCLE');
});

test('#1213 driven dimension lifecycle: Used by usages, rename, remove, collision checks, and Save/Open', () => {
  let doc: StudioDoc = { ...emptyDoc(), parameters: { base_h: 10 } };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: { parameter: 'base_h' } });
  doc = setDrivenDimension(doc, 'top_span', {
    kind: 'edge-length',
    target: { body: { node: 1, side: 'solid' }, edge: 'n1.top|n1.side0' },
  });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [40, 0], radius: { expr: 'top_span / 4' } });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: { expr: 'top_span + base_h' } });

  // Used by list reflects both normal parameters and driven dimensions accurately
  assert.equal(parameterUses(doc.nodes, 'top_span'), 2);
  const usages = parameterUsages(doc, 'top_span');
  assert.equal(usages.length, 2);
  assert.deepEqual(usages.map(u => u.nodeIndex), [2, 3]);
  assert.deepEqual(usages[0].fields, ['radius']);
  assert.deepEqual(usages[1].fields, ['height']);
  assert.equal(usages[1].bodyKey, 'b3');

  // Collision check against existing driven dimension name
  assert.throws(() => addParameters(doc, { top_span: 5 }), (e: unknown) => (e as { code?: string }).code === 'PARAMETER_EXISTS');
  assert.throws(() => renameParameter(doc, 'base_h', 'top_span'), (e: unknown) => (e as { code?: string }).code === 'PARAMETER_EXISTS');

  // Rename driven dimension updates downstream expressions cleanly
  const renamed = renameDrivenDimension(doc, 'top_span', 'edge_w');
  assert.equal(parameterUses(renamed.nodes, 'top_span'), 0);
  assert.equal(parameterUses(renamed.nodes, 'edge_w'), 2);

  // Save/Open preserves drivenDimensions
  const opened = readStudioDoc(JSON.stringify(renamed));
  assert.ok('doc' in opened, JSON.stringify(opened));
  assert.deepEqual(opened.doc.drivenDimensions, renamed.drivenDimensions);

  // Remove driven dimension with fallback bake replaces expressions with numeric value 20
  const removed = removeDrivenDimension(renamed, 'edge_w', 20);
  assert.equal(removed.drivenDimensions, undefined);
  assert.equal(parameterUses(removed.nodes, 'edge_w'), 0);
  const evRemoved = evaluateDoc(removed, 2);
  assert.ok(evRemoved.ok && evRemoved.bodies.length === 2);
  near(evRemoved.bodies[1].volume!, Math.PI * 25 * 30, 1);
});
