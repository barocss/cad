// Issue #1065: basic parameter expressions (d/2, -w/2, x+w) in Dim fields and parameter binding
// across box (non-zero x/y), cylinder (r, h, union tool callback), and hole (d, depth).
import test from 'node:test';
import assert from 'node:assert/strict';
import { part, param, sketch } from '../src/api';
import {
  dimParameterNames, dimUsesParameter, formatDim, isValidDimExpr, makeLinearDim,
  renameDimParameter, resolveDim, type StudioDoc,
} from '../src/doc/types';
import { featureLabel } from '../src/doc/labels';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { evaluatePart } from '../src/engine/evaluate';
import { flattenAssembly } from '../src/engine/flatten';
import { addParameters, bindParameter, parameterUses, removeParameter, renameDrivenDimension, renameParameter, setDrivenDimension, withParameters } from '../src/engine/parameters';
import { isRefusal } from '../src/engine/refusal';
import { runTool, type ChatState, type Evaluate } from '../src/chat/tools';
import { editFields, type BindableField } from '../src/app/editFields';
import { DimSchema, dimWithParametersSchema } from '../src/schema/primitives';

const near = (actual: number, expected: number, label: string, rel = 1e-6) => {
  const tol = Math.max(1e-6, Math.abs(expected) * rel);
  assert.ok(Math.abs(actual - expected) <= tol, `${label}: got ${actual}, expected ${expected} (±${tol})`);
};

test('#1065 case 1: box with non-zero x/y binds w and d linearly and regenerates accurately', () => {
  const p = part('a').parameter('W', 84).box({ w: param('W'), d: 84, h: 12, x: -42, y: -42 });
  assert.deepEqual((p.doc.nodes[0] as { max: unknown }).max, [{ parameter: 'W', offset: -42 }, 42]);
  near(p.mass({ density: 1 }).volume, 84 * 84 * 12, 'initial box volume');

  const wide = p.withParameters({ W: 100 });
  const m = wide.mass({ density: 1 });
  near(m.volume, 100 * 84 * 12, 'updated box volume');
  near(m.centroid[0], (-42 + 58) / 2, 'updated box centroid X');
  near(m.centroid[1], 0, 'updated box centroid Y');

  // Also test binding w, d, and h simultaneously at non-zero x, y.
  const all = part('a2').parameter('W', 40).parameter('D', 30).parameter('H', 10)
    .box({ w: param('W'), d: param('D'), h: param('H'), x: -15, y: -25 });
  const grown = all.withParameters({ W: 60, D: 50, H: 20 });
  near(grown.mass({ density: 1 }).volume, 60 * 50 * 20, 'all-bound box volume');
  near(grown.mass({ density: 1 }).centroid[0], -15 + 30, 'all-bound box centroid X');
  near(grown.mass({ density: 1 }).centroid[1], -25 + 25, 'all-bound box centroid Y');
});

test('#1065 case 2: cylinder binds r directly as radius (not halved) and regenerates accurately', () => {
  const p = part('b').parameter('R', 28).cylinder({ r: param('R'), h: 50 });
  assert.deepEqual((p.doc.nodes[0] as { radius: unknown }).radius, { parameter: 'R' });
  near(p.mass({ density: 1 }).volume, Math.PI * 28 * 28 * 50, 'initial cylinder volume', 1e-4);

  const bigger = p.withParameters({ R: 35 });
  near(bigger.mass({ density: 1 }).volume, Math.PI * 35 * 35 * 50, 'updated cylinder volume', 1e-4);

  // Cylinder with r, h, x, y all bound simultaneously.
  const full = part('b2').parameter('R', 10).parameter('H', 20).parameter('CX', 5).parameter('CY', -8)
    .cylinder({ r: param('R'), h: param('H'), x: param('CX'), y: param('CY') });
  const moved = full.withParameters({ R: 12, H: 30, CX: 15, CY: 4 });
  const mm = moved.mass({ density: 1 });
  near(mm.volume, Math.PI * 12 * 12 * 30, 'full-bound cylinder volume', 1e-4);
  near(mm.centroid[0], 15, 'full-bound cylinder centroid X', 1e-4);
  near(mm.centroid[1], 4, 'full-bound cylinder centroid Y', 1e-4);
});

test('#1065 case 3: cylinder inside union tool callback binds h despite made metadata and regenerates', () => {
  const p = part('c')
    .parameter('H', 90)
    .box({ w: 80, d: 80, h: 10 })
    .union(q => q.cylinder({ r: 30, h: param('H') }));
  assert.deepEqual((p.doc.nodes[3] as { height: unknown }).height, { parameter: 'H' });
  // Cylinder at origin (0,0) overlaps box [0..80, 0..80, 0..10] in its first quadrant (+X,+Y) for z in [0..10].
  const expectedVol = (H: number) => 80 * 80 * 10 + Math.PI * 30 * 30 * H - (Math.PI * 30 * 30 / 4) * 10;
  near(p.mass({ density: 1 }).volume, expectedVol(90), 'initial union volume', 1e-4);

  const taller = p.withParameters({ H: 120 });
  near(taller.mass({ density: 1 }).volume, expectedVol(120), 'updated union volume', 1e-4);
});

test('#1065 case 4: hole binds d as diameter (radius = D/2) and blind hole binds depth', () => {
  const p = part('d')
    .parameter('D', 20)
    .box({ w: 60, d: 60, h: 12 })
    .hole(b => b.faces().facing('+z').first(), { d: param('D'), x: 30, y: 30 });
  assert.deepEqual((p.doc.nodes[2] as { radius: unknown }).radius, { parameter: 'D', scale: 0.5 });
  assert.equal(featureLabel(p.doc.nodes[2], 2, p.doc.nodes), 'Hole ØD');
  near(p.mass({ density: 1 }).volume, 60 * 60 * 12 - Math.PI * 10 * 10 * 12, 'initial hole volume', 1e-4);

  const wider = p.withParameters({ D: 30 });
  near(wider.mass({ density: 1 }).volume, 60 * 60 * 12 - Math.PI * 15 * 15 * 12, 'updated hole volume', 1e-4);

  // Blind hole binding both d and depth.
  const blind = part('d2')
    .parameter('D', 10)
    .parameter('DEPTH', 6)
    .box({ w: 60, d: 60, h: 20 })
    .hole(b => b.faces().facing('+z').first(), { type: 'blind', d: param('D'), depth: param('DEPTH'), x: 30, y: 30 });
  const deeper = blind.withParameters({ D: 16, DEPTH: 10 });
  near(deeper.mass({ density: 1 }).volume, 60 * 60 * 20 - Math.PI * 8 * 8 * 10, 'updated blind hole volume', 1e-4);
});

test('#1065 expr dims: safe arithmetic expressions (-w/2, w/2, x+w, nested parens) evaluate and reject unsafe/invalid inputs', () => {
  const params = { w: 84, d: 20, x: -42, wall: 4 };
  assert.equal(resolveDim({ expr: 'd / 2' }, params), 10);
  assert.equal(resolveDim({ expr: '-w / 2' }, params), -42);
  assert.equal(resolveDim({ expr: 'x + w' }, params), 42);
  assert.equal(resolveDim({ expr: '(w - 2 * wall) / 2' }, params), 38);
  assert.equal(resolveDim({ expr: '+w - -d' }, params), 104);
  assert.deepEqual(dimParameterNames({ expr: '(w - 2 * wall) / 2 + w' }), ['w', 'wall']);
  assert.equal(dimUsesParameter({ expr: 'x + w' }, 'w'), true);
  assert.equal(dimUsesParameter({ expr: 'x + w' }, 'y'), false);

  // Invalid syntax, unknown params, division by zero, and code-injection attempts are safely rejected.
  assert.equal(resolveDim({ expr: 'w / 0' }, params), null);
  assert.equal(resolveDim({ expr: 'w / (d - 20)' }, params), null);
  assert.equal(resolveDim({ expr: 'unknown + 1' }, params), null);
  assert.equal(isValidDimExpr(''), false);
  assert.equal(isValidDimExpr('w +'), false);
  assert.equal(isValidDimExpr('(w + 1'), false);
  assert.equal(isValidDimExpr('process.exit(1)'), false);
  assert.equal(isValidDimExpr('Math.max(1, 2)'), false);
  assert.equal(isValidDimExpr('w = 5'), false);

  // Centered parametric box using `-W / 2` and `W / 2` directly in StudioDoc evaluates cleanly.
  const centered: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: { W: 80, D: 40, H: 10 },
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [{ expr: '-W / 2' }, { expr: '-D / 2' }], max: [{ expr: 'W / 2' }, { expr: 'D / 2' }] },
      { kind: 'extrude', id: 'n1', sketch: 0, height: { parameter: 'H' } },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
  };
  const r1 = evaluatePart(centered, 1);
  assert.ok(r1.ok, r1.ok ? '' : r1.error.hint);
  near(r1.bodies[0].volume!, 80 * 40 * 10, 'centered expr box initial volume');
  assert.deepEqual(r1.bodies[0].mesh.bounds.min.map(Math.round), [-40, -20, 0]);
  assert.deepEqual(r1.bodies[0].mesh.bounds.max.map(Math.round), [40, 20, 10]);

  const r2 = evaluatePart(withParameters(centered, { W: 120, D: 60, H: 15 }), 2);
  assert.ok(r2.ok, r2.ok ? '' : r2.error.hint);
  near(r2.bodies[0].volume!, 120 * 60 * 15, 'centered expr box updated volume');
  assert.deepEqual(r2.bodies[0].mesh.bounds.min.map(Math.round), [-60, -30, 0]);
  assert.deepEqual(r2.bodies[0].mesh.bounds.max.map(Math.round), [60, 30, 15]);
});

test('#1065 composition: binding rectangle width when min[0] is already parameterized creates symbolic X + W', () => {
  let doc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: { X: -20, W: 60 },
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [{ parameter: 'X' }, 0], max: [40, 30] },
      { kind: 'extrude', id: 'n1', sketch: 0, height: 10 },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
  };
  doc = bindParameter(doc, { feature: 1, value: 'w', parameter: 'W' });
  assert.deepEqual((doc.nodes[0] as { max: unknown }).max, [{ expr: 'X + W' }, 30]);
  assert.equal(parameterUses(doc.nodes, 'X'), 1);
  assert.equal(parameterUses(doc.nodes, 'W'), 1);

  const moved = evaluatePart(withParameters(doc, { X: 10, W: 50 }), 1);
  assert.ok(moved.ok, moved.ok ? '' : moved.error.hint);
  assert.deepEqual(moved.bodies[0].mesh.bounds.min.map(Math.round), [10, 0, 0]);
  assert.deepEqual(moved.bodies[0].mesh.bounds.max.map(Math.round), [60, 30, 10]);
});

test('#1065 lifecycle: renameParameter, removeParameter, parameterUses, flattenAssembly, formatDim, and schema validation', () => {
  let doc = part('life')
    .parameter('W', 84)
    .parameter('W2', 12)
    .parameter('D', 20)
    .box({ w: param('W'), d: 84, h: param('W2'), x: -42, y: -42 })
    .hole(b => b.faces().facing('+z').first(), { d: param('D'), x: 0, y: 0 })
    .doc;

  assert.equal(parameterUses(doc.nodes, 'W'), 1);
  assert.equal(parameterUses(doc.nodes, 'D'), 1);

  // Rename W -> Width and D -> HoleDia; W2 must not be touched.
  doc = renameParameter(doc, 'W', 'Width');
  doc = renameParameter(doc, 'D', 'HoleDia');
  assert.deepEqual((doc.nodes[0] as { max: unknown }).max, [{ parameter: 'Width', offset: -42 }, 42]);
  assert.deepEqual((doc.nodes[1] as { height: unknown }).height, { parameter: 'W2' });
  assert.deepEqual((doc.nodes[2] as { radius: unknown }).radius, { parameter: 'HoleDia', scale: 0.5 });

  // Token-aware rename on `{ expr }` never corrupts longer identifier sharing prefix.
  assert.deepEqual(renameDimParameter({ expr: 'W + W2' }, 'W', 'Width'), { expr: 'Width + W2' });
  assert.deepEqual(renameDimParameter({ expr: 'X + W' }, 'X', -42), { expr: '(-42) + W' });
  assert.equal(renameDimParameter({ expr: '(-42) + W' }, 'W', 84), 42);

  // Remove parameters: resolved numeric values stay in place (42 for max[0], 10 for radius).
  const dropped = removeParameter(removeParameter(doc, 'Width'), 'HoleDia');
  assert.deepEqual((dropped.nodes[0] as { max: unknown }).max, [42, 42]);
  assert.equal((dropped.nodes[2] as { radius: unknown }).radius, 10);

  // flattenAssembly inlines scaled and expression dims across instances.
  const asm: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [],
    outputs: {},
    instances: [{ id: 'i1', name: 'part', doc, position: [0, 0, 0], rotation: [0, 0, 0] }],
  };
  const flat = flattenAssembly(asm);
  assert.deepEqual((flat.nodes[0] as { max: unknown }).max, [42, 42]);
  assert.equal((flat.nodes[2] as { radius: unknown }).radius, 10);

  // Formatting & canonicalization helpers.
  assert.deepEqual(makeLinearDim('W', 1, 0), { parameter: 'W' });
  assert.deepEqual(makeLinearDim('D', 0.5, 0), { parameter: 'D', scale: 0.5 });
  assert.deepEqual(makeLinearDim('W', 1, -42), { parameter: 'W', offset: -42 });
  assert.equal(formatDim({ parameter: 'D', scale: 0.5 }), 'D/2');
  assert.equal(formatDim({ parameter: 'W', scale: -0.5 }), '-W/2');
  assert.equal(formatDim({ parameter: 'W', offset: -42 }), 'W - 42');
  assert.equal(formatDim({ expr: 'X + W' }), 'X + W');

  // Zod schemas accept linear/expr dims and reject invalid ones.
  const withParams = dimWithParametersSchema({ W: 84, D: 20 });
  assert.equal(DimSchema.safeParse({ parameter: 'D', scale: 0.5 }).success, true);
  assert.equal(DimSchema.safeParse({ parameter: 'W', offset: -42 }).success, true);
  assert.equal(DimSchema.safeParse({ expr: 'D / 2' }).success, true);
  assert.equal(DimSchema.safeParse({ parameter: 'D', scale: 0 }).success, false);
  assert.equal(DimSchema.safeParse({ expr: 'bad(' }).success, false);
  assert.equal(withParams.safeParse({ parameter: 'D', scale: 0.5 }).success, true);
  assert.equal(withParams.safeParse({ expr: 'W - D / 2' }).success, true);
  assert.equal(withParams.safeParse({ expr: 'W / 0' }).success, false);
  assert.equal(withParams.safeParse({ expr: 'MISSING + 1' }).success, false);

  // EditField param() / get() work cleanly on linear-bound hole diameter.
  const diaField = editFields(doc.nodes, 2, doc.parameters).find(f => f.key === 'dia') as BindableField;
  assert.equal(diaField.get(doc.nodes), 20);
  assert.equal(diaField.param(doc.nodes), 'HoleDia');
});

function rectExtrudeWithHeightExpr(height: number, expr: string): StudioDoc {
  const base = part('rect-1143')
    .parameter('H', height)
    .extrude(sketch().rectangle({ w: 40, d: 30 }), { h: height })
    .doc;
  const extrudeNode = base.nodes[1];
  if (extrudeNode?.kind !== 'extrude') throw new Error('expected extrude node at index 1');
  return {
    ...base,
    nodes: [base.nodes[0], { ...extrudeNode, height: { expr } }],
  };
}

function assertSingleBodyBoxMetrics(doc: StudioDoc, revision: number, expectedHeight: number, expectedVolume: number): void {
  const ev = evaluatePart(doc, revision);
  assert.equal(ev.ok, true, ev.ok ? '' : ev.error.title);
  assert.equal(ev.bodies.length, 1);
  const body = ev.bodies[0];
  assert.ok(Math.abs(body.mesh.bounds.max[2] - expectedHeight) < 1e-6, `height ${body.mesh.bounds.max[2]} !== ${expectedHeight}`);
  assert.ok(body.volume !== null && Math.abs(body.volume - expectedVolume) < 1e-3, `volume ${body.volume} !== ${expectedVolume}`);
}

test('Issue #1143: 7-term rename (235 chars <= 256) succeeds and survives .bcad roundtrip', async () => {
  const expr7 = Array(7).fill('H').join(' + ');
  const targetName = 'HeightIncrementForExtrusionInMM';
  const expectedExpr = Array(7).fill(targetName).join(' + ');
  assert.equal(expectedExpr.length, 235);

  const doc = rectExtrudeWithHeightExpr(1.5, expr7);
  assertSingleBodyBoxMetrics(doc, 1, 10.5, 12_600);

  const renamed = renameParameter(doc, 'H', targetName);
  assert.deepEqual(renamed.parameters, { [targetName]: 1.5 });
  const extrudeNode = renamed.nodes[1];
  assert.equal(extrudeNode.kind, 'extrude');
  if (extrudeNode.kind === 'extrude') {
    assert.deepEqual(extrudeNode.height, { expr: expectedExpr });
  }
  assertSingleBodyBoxMetrics(renamed, 2, 10.5, 12_600);

  const bytes = encodeStudioFile(renamed);
  const reopened = await readStudioFile(bytes);
  assert.equal('error' in reopened, false, 'error' in reopened ? reopened.error : '');
  if (!('error' in reopened)) {
    assertSingleBodyBoxMetrics(reopened.doc, 3, 10.5, 12_600);
  }
});

test('Issue #1143: 8-term rename (269 chars > 256) is refused cleanly and leaves original doc intact', () => {
  const expr8 = Array(8).fill('H').join(' + ');
  const targetName = 'HeightIncrementForExtrusionInMM';
  assert.equal(Array(8).fill(targetName).join(' + ').length, 269);

  const doc = rectExtrudeWithHeightExpr(1.5, expr8);
  assertSingleBodyBoxMetrics(doc, 1, 12, 14_400);

  assert.throws(
    () => renameParameter(doc, 'H', targetName),
    err => isRefusal(err, 'VALUE')
      && err.message.includes('269 characters')
      && err.message.includes('256-character'),
  );

  // Original document remains completely unchanged and still evaluates cleanly.
  assert.deepEqual(doc.parameters, { H: 1.5 });
  const extrudeNode = doc.nodes[1];
  assert.equal(extrudeNode.kind, 'extrude');
  if (extrudeNode.kind === 'extrude') {
    assert.deepEqual(extrudeNode.height, { expr: expr8 });
  }
  assertSingleBodyBoxMetrics(doc, 2, 12, 14_400);
});

test('Issue #1143: validates sketch dims, multi-node atomicity, 256/257 boundary, and param-to-param expressions', () => {
  const targetName = 'HeightIncrementForExtrusionInMM';
  const expr8 = Array(8).fill('H').join(' + ');

  // 1. Sketch dimension overflow leaves original sketch + extrude untouched and evaluable.
  const baseSketch = part('sketch-1143')
    .parameter('H', 5)
    .extrude(sketch().rectangle({ w: 40, d: 30 }), { h: 10 })
    .doc;
  const s0 = baseSketch.nodes[0];
  assert.equal(s0.kind, 'sketch');
  if (s0.kind !== 'sketch' || s0.profile !== 'rectangle') throw new Error('expected rectangle sketch');
  const docWithSketchExpr: StudioDoc = {
    ...baseSketch,
    nodes: [{ ...s0, max: [{ expr: expr8 }, 30] }, baseSketch.nodes[1]],
  };
  assertSingleBodyBoxMetrics(docWithSketchExpr, 1, 10, 12_000);
  assert.throws(
    () => renameParameter(docWithSketchExpr, 'H', targetName),
    err => isRefusal(err, 'VALUE') && err.message.includes('256'),
  );
  assert.deepEqual(docWithSketchExpr.parameters, { H: 5 });
  assertSingleBodyBoxMetrics(docWithSketchExpr, 2, 10, 12_000);

  // 2. Earlier safe node (7-term = 235 chars) must not be mutated if a later node overflows (8-term = 269 chars).
  const expr7 = Array(7).fill('H').join(' + ');
  const twoBody = part('two-node-1143')
    .parameter('H', 1.5)
    .extrude(sketch().rectangle({ w: 40, d: 30 }), { h: 10.5 })
    .extrude(sketch().rectangle({ w: 40, d: 30 }), { h: 12 })
    .doc;
  const e1 = twoBody.nodes[1], e3 = twoBody.nodes[3];
  if (e1?.kind !== 'extrude' || e3?.kind !== 'extrude') throw new Error('expected two extrude nodes');
  const multiDoc: StudioDoc = {
    ...twoBody,
    nodes: [twoBody.nodes[0], { ...e1, height: { expr: expr7 } }, twoBody.nodes[2], { ...e3, height: { expr: expr8 } }],
  };
  assert.throws(
    () => renameParameter(multiDoc, 'H', targetName),
    err => isRefusal(err, 'VALUE') && err.message.includes('269'),
  );
  const firstExtrudeAfter = multiDoc.nodes[1];
  assert.equal(firstExtrudeAfter.kind, 'extrude');
  if (firstExtrudeAfter.kind === 'extrude') {
    assert.deepEqual(firstExtrudeAfter.height, { expr: expr7 });
  }
  assert.deepEqual(multiDoc.parameters, { H: 1.5 });

  // 3. Exact 256 vs 257 character boundary:
  // ' + '.length === 3, 7 * 31 + 6 * 3 = 235; ' + 1.' + '0'.repeat(16) adds 21 chars => 256, 17 zeros => 257.
  const pad21 = ' + 1.' + '0'.repeat(16);
  const doc256 = rectExtrudeWithHeightExpr(1.5, expr7 + pad21);
  const renamed256 = renameParameter(doc256, 'H', targetName);
  const extrude256 = renamed256.nodes[1];
  assert.equal(extrude256.kind, 'extrude');
  if (extrude256.kind === 'extrude' && typeof extrude256.height === 'object' && 'expr' in extrude256.height) {
    assert.equal(extrude256.height.expr.length, 256);
  } else {
    assert.fail('expected renamed extrude height expr at 256 chars');
  }
  assertSingleBodyBoxMetrics(renamed256, 3, 11.5, 40 * 30 * 11.5);

  const pad22 = ' + 1.' + '0'.repeat(17);
  const doc257 = rectExtrudeWithHeightExpr(1.5, expr7 + pad22);
  assert.throws(
    () => renameParameter(doc257, 'H', targetName),
    err => isRefusal(err, 'VALUE') && err.message.includes('257 characters'),
  );

  // 4. Multi-parameter expression (W + H + ...) and parameter-referencing-parameter expression overflow.
  const multiParamBase = addParameters(doc256, { W: 2 });
  const multiParamExtrude = multiParamBase.nodes[1];
  assert.equal(multiParamExtrude.kind, 'extrude');
  const multiParamDoc: StudioDoc = {
    ...multiParamBase,
    nodes: [
      multiParamBase.nodes[0],
      { ...(multiParamExtrude as Extract<StudioDoc['nodes'][number], { kind: 'extrude' }>), height: { expr: `W + ${expr8}` } },
    ],
  };
  assert.throws(
    () => renameParameter(multiParamDoc, 'H', targetName),
    err => isRefusal(err, 'VALUE') && err.message.includes('273 characters'),
  );
  assert.deepEqual(multiParamDoc.parameters, { H: 1.5, W: 2 });

  // Runtime parameter-expression object inside doc.parameters (defensive check before kernel/schema sees it).
  const baseParamRef = rectExtrudeWithHeightExpr(1.5, 'H');
  const runtimeParamExprDoc = {
    ...baseParamRef,
    parameters: { H: 1.5, Derived: { expr: expr8 } },
  } as unknown as StudioDoc;
  assert.throws(
    () => renameParameter(runtimeParamExprDoc, 'H', targetName),
    err => isRefusal(err, 'VALUE') && err.message.includes('parameter Derived') && err.message.includes('269'),
  );
});

test('Issue #1143: renameDrivenDimension and set_parameters refuse overflow cleanly without mutating state', async () => {
  const expr8 = Array(8).fill('H').join(' + ');
  const targetName = 'HeightIncrementForExtrusionInMM';

  // Driven dimension rename uses the same checked substitution path.
  const baseDriven = part('driven-1143')
    .extrude(sketch().rectangle({ w: 40, d: 30 }), { h: 10 })
    .extrude(sketch().rectangle({ w: 10, d: 10 }), { h: 5 })
    .doc;
  const baseDrivenEv = evaluatePart(baseDriven, 1);
  assert.equal(baseDrivenEv.ok, true);
  const edgeName = baseDrivenEv.ok ? baseDrivenEv.bodies[0].mesh.edges[0].names[0] : '';
  assert.ok(edgeName.length > 0);
  const drivenDoc = setDrivenDimension(
    baseDriven,
    'DrivenH',
    { kind: 'edge-length', target: { body: { node: 1, side: 'solid' }, edge: edgeName } },
  );
  const downstream = drivenDoc.nodes[3];
  assert.equal(downstream.kind, 'extrude');
  const docWithDrivenExpr: StudioDoc = {
    ...drivenDoc,
    nodes: [
      drivenDoc.nodes[0],
      drivenDoc.nodes[1],
      drivenDoc.nodes[2],
      { ...(downstream as Extract<StudioDoc['nodes'][number], { kind: 'extrude' }>), height: { expr: Array(8).fill('DrivenH').join(' + ') } },
    ],
  };
  assert.throws(
    () => renameDrivenDimension(docWithDrivenExpr, 'DrivenH', targetName),
    err => isRefusal(err, 'VALUE') && err.message.includes('269 characters') && err.message.includes('256-character'),
  );

  // Chat tool `set_parameters` catches refusal cleanly and preserves state/geometry.
  const doc = rectExtrudeWithHeightExpr(1.5, expr8);
  const ev = evaluatePart(doc, 1);
  assert.equal(ev.ok, true);
  const evaluate: Evaluate = async candidate => evaluatePart(candidate, 99);
  const state: ChatState = { doc, bodies: ev.ok ? ev.bodies : [] };
  const outcome = await runTool(state, 'set_parameters', { rename: { H: targetName } }, evaluate);
  assert.equal(outcome.isError, true);
  assert.equal(outcome.changed, false);
  assert.equal(outcome.state.doc, doc);
  const parsed = JSON.parse(outcome.content) as { error?: string; kept?: string };
  assert.match(parsed.error ?? '', /269 characters/);
  assert.match(parsed.error ?? '', /256-character/);
  assert.equal(parsed.kept, 'the part is unchanged');
  assertSingleBodyBoxMetrics(outcome.state.doc, 2, 12, 14_400);
});
