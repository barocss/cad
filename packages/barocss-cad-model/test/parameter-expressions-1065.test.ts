// Issue #1065: basic parameter expressions (d/2, -w/2, x+w) in Dim fields and parameter binding
// across box (non-zero x/y), cylinder (r, h, union tool callback), and hole (d, depth).
import test from 'node:test';
import assert from 'node:assert/strict';
import { part, param } from '../src/api';
import {
  dimParameterNames, dimUsesParameter, formatDim, isValidDimExpr, makeLinearDim,
  renameDimParameter, resolveDim, type StudioDoc,
} from '../src/doc/types';
import { featureLabel } from '../src/doc/labels';
import { evaluatePart } from '../src/engine/evaluate';
import { flattenAssembly } from '../src/engine/flatten';
import { bindParameter, parameterUses, removeParameter, renameParameter, withParameters } from '../src/engine/parameters';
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
