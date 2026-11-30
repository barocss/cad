/**
 * Pure Node tests for `@barocss/cad-react/dsl`.
 * Explicitly verifies headless execution with ZERO DOM / jsdom / browser globals.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { loadSource } from './compile.mjs';

const h = React.createElement;

function assertApprox(actual, expected, tolerance, label) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} ± ${tolerance}, got ${actual}`,
  );
}

test('DSL runs in pure Node with no DOM or window globals', async t => {
  assert.equal(typeof globalThis.document, 'undefined');
  assert.equal(typeof globalThis.window, 'undefined');

  const dsl = await loadSource(t, 'src/dsl.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  const doc = dsl.compileCadElement(
    h(dsl.Part, { units: 'mm', parameters: { w: 40, d: 30, h: 10 } },
      h(dsl.Box, { id: 'base', width: dsl.param('w'), depth: dsl.param('d'), height: dsl.param('h') }),
    ),
  );
  assert.equal(doc.format, 'barocss-cad-part');
  assert.equal(doc.version, 1);
  assert.equal(doc.units, 'mm');
  assert.deepEqual(doc.parameters, { w: 40, d: 30, h: 10 });
  assert.equal(doc.features.length, 2);

  const snapshot = dsl.evaluateCadElement(
    h(dsl.Part, { parameters: { w: 40, d: 30, h: 10 } },
      h(dsl.Box, { id: 'base', width: dsl.param('w'), depth: dsl.param('d'), height: dsl.param('h') }),
    ),
  );
  assert.equal(snapshot.outputs.length, 1);
  assert.equal(cad.checkOutput(snapshot.outputs[0]).valid, true);
  assertApprox(cad.massPropertiesOf(snapshot.outputs[0]).volume, 12000, 1e-3, 'box volume');
});

test('supports custom React function components, Fragments, Booleans, Hole, Extrude, Revolve, and Transforms', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  function Boss({ x, y, radius, height }) {
    return h(dsl.Cylinder, { center: [x, y], radius, height });
  }

  function MountingPlate({ width, depth, thickness, withHole }) {
    const body = h(
      dsl.Union,
      null,
      h(dsl.Box, { width, depth, height: thickness }),
      h(Boss, { x: width / 2, y: depth / 2, radius: 8, height: thickness + 6 }),
    );
    return withHole
      ? h(dsl.Hole, { center: [width / 2, depth / 2], radius: 3 }, body)
      : body;
  }

  const plateSnap = dsl.evaluateCadElement(
    h(dsl.Part, null,
      h(dsl.Translate, { offset: [10, 5, 0] },
        h(dsl.Rotate, { axis: 'z', angle: 90, pivot: [0, 0, 0] },
          h(MountingPlate, { width: 50, depth: 30, thickness: 6, withHole: true }),
        ),
      ),
    ),
  );
  assert.equal(plateSnap.outputs.length, 1);
  assert.equal(cad.checkOutput(plateSnap.outputs[0]).valid, true);
  const expectedPlateVol = 50 * 30 * 6 + Math.PI * 64 * 6 - Math.PI * 9 * 12;
  assertApprox(cad.massPropertiesOf(plateSnap.outputs[0]).volume, expectedPlateVol, 1e-1, 'plate volume');

  // Difference with direct children vs explicit Target/Tools slots
  const diffDirect = dsl.evaluateCadElement(
    h(dsl.Difference, null,
      h(dsl.Box, { width: 40, depth: 40, height: 10 }),
      h(dsl.Cylinder, { center: [20, 20], radius: 5, height: 14, from: -2 }),
    ),
  );
  const diffSlots = dsl.evaluateCadElement(
    h(dsl.Difference, null,
      h(dsl.Target, null, h(dsl.Box, { width: 40, depth: 40, height: 10 })),
      h(dsl.Tools, null, h(dsl.Cylinder, { center: [20, 20], radius: 5, height: 14, from: -2 })),
    ),
  );
  assert.equal(cad.checkOutput(diffDirect.outputs[0]).valid, true);
  assert.equal(cad.checkOutput(diffSlots.outputs[0]).valid, true);
  const expectedDiffVol = 40 * 40 * 10 - Math.PI * 25 * 10;
  assertApprox(cad.massPropertiesOf(diffDirect.outputs[0]).volume, expectedDiffVol, 1e-1, 'diff direct volume');
  assertApprox(cad.massPropertiesOf(diffSlots.outputs[0]).volume, expectedDiffVol, 1e-1, 'diff slots volume');

  // Revolve a rectangular cross-section into an annular ring (toroidal washer)
  const revolved = dsl.evaluateCadElement(
    h(dsl.Revolve, { axis: 'y', angle: 360 },
      h(dsl.Rectangle, { min: [10, 0], max: [20, 8] }),
    ),
  );
  assert.equal(revolved.outputs.length, 1);
  assert.equal(cad.checkOutput(revolved.outputs[0]).valid, true);
  // Annulus: pi * (20^2 - 10^2) * 8 = 2400 * pi
  assertApprox(cad.massPropertiesOf(revolved.outputs[0]).volume, Math.PI * (400 - 100) * 8, 1e-1, 'revolve volume');

  // Profile with Outer + Voids and Loop with LineSegment
  const profiled = dsl.evaluateCadElement(
    h(dsl.Extrude, { height: 5 },
      h(dsl.Profile, null,
        h(dsl.Outer, null, h(dsl.Rectangle, { min: [0, 0], max: [30, 20] })),
        h(dsl.Voids, null, h(dsl.Circle, { center: [15, 10], radius: 4 })),
      ),
    ),
  );
  assert.equal(cad.checkOutput(profiled.outputs[0]).valid, true);
  assertApprox(cad.massPropertiesOf(profiled.outputs[0]).volume, (600 - Math.PI * 16) * 5, 1e-1, 'profiled void volume');
});

test('Fillet and Chamfer produce valid B-rep solids with semantic and explicit edge selectors', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  const filleted = dsl.evaluateCadElement(
    h(dsl.Part, null,
      h(dsl.Fillet, { radius: 3, selector: { along: 'z' } },
        h(dsl.Box, { id: 'stock', width: 40, depth: 30, height: 12 }),
      ),
    ),
  );
  assert.equal(filleted.outputs.length, 1);
  assert.equal(cad.checkOutput(filleted.outputs[0]).valid, true);
  // 4 vertical edges filleted with r=3 removes 4 * (r^2 - pi*r^2/4) * h
  const filletExpected = 40 * 30 * 12 - 4 * (9 - (Math.PI * 9) / 4) * 12;
  assertApprox(cad.massPropertiesOf(filleted.outputs[0]).volume, filletExpected, 1e-1, 'fillet volume');
  const filletFeature = filleted.document.features.find(f => f.kind === 'fillet');
  assert.equal(filletFeature.edges.length, 4);

  // Chamfer vertical edges via custom select callback
  const chamfered = dsl.evaluateCadElement(
    h(dsl.Part, null,
      h(dsl.Chamfer, { distance: 2, select: q => q.edges().along('z').names() },
        h(dsl.Box, { id: 'block', width: 30, depth: 20, height: 10 }),
      ),
    ),
  );
  assert.equal(chamfered.outputs.length, 1);
  assert.equal(cad.checkOutput(chamfered.outputs[0]).valid, true);
  // 4 vertical chamfers of d=2 remove 4 * (0.5 * 2 * 2) * 10 = 80 mm^3
  assertApprox(cad.massPropertiesOf(chamfered.outputs[0]).volume, 30 * 20 * 10 - 80, 1e-1, 'chamfer volume');

  // Explicit persistent edge names require zero intermediate evaluation
  const explicitChamferDoc = dsl.compileCadElement(
    h(dsl.Chamfer, { distance: 1.5, edges: [filletFeature.edges[0]] },
      h(dsl.Box, { id: 'stock', width: 40, depth: 30, height: 12 }),
    ),
  );
  const explicitSnap = cad.evaluateCadPart(explicitChamferDoc);
  assert.equal(cad.checkOutput(explicitSnap.outputs[0]).valid, true);
});

test('Shell creates open-top and closed hollow B-rep enclosures', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  const openBox = dsl.evaluateCadElement(
    h(dsl.Part, null,
      h(dsl.Shell, { thickness: 2, openFaces: ['+z'] },
        h(dsl.Box, { id: 'enclosure', width: 40, depth: 30, height: 20 }),
      ),
    ),
  );
  assert.equal(openBox.outputs.length, 1);
  assert.equal(cad.checkOutput(openBox.outputs[0]).valid, true);
  // Outer 40*30*20 = 24000, cavity (40-4)*(30-4)*(20-2) = 36*26*18 = 16848 => 7152
  assertApprox(cad.massPropertiesOf(openBox.outputs[0]).volume, 24000 - 36 * 26 * 18, 1e-1, 'open shell volume');

  const closedBox = dsl.evaluateCadElement(
    h(dsl.Shell, { thickness: 2 },
      h(dsl.Box, { width: 40, depth: 30, height: 20 }),
    ),
  );
  assert.equal(cad.checkOutput(closedBox.outputs[0]).valid, true);
  // Outer 24000, closed cavity 36*26*16 = 14976 => 9024
  assertApprox(cad.massPropertiesOf(closedBox.outputs[0]).volume, 24000 - 36 * 26 * 16, 1e-1, 'closed shell volume');
});

test('LinearPattern and CircularPattern create valid multi-instance B-rep solids', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  // LinearPattern of 3 spaced ribs
  const linearSnap = dsl.evaluateCadElement(
    h(dsl.Part, null,
      h(dsl.LinearPattern, { axis: 'x', spacing: 15, count: 3 },
        h(dsl.Box, { width: 10, depth: 20, height: 8 }),
      ),
    ),
  );
  assert.equal(linearSnap.outputs.length, 1);
  assert.equal(cad.checkOutput(linearSnap.outputs[0]).valid, true);
  assertApprox(cad.massPropertiesOf(linearSnap.outputs[0]).volume, 3 * (10 * 20 * 8), 1e-1, 'linear pattern volume');

  // CircularPattern of 4 radial lugs around origin
  const circularSnap = dsl.evaluateCadElement(
    h(dsl.Part, null,
      h(dsl.CircularPattern, { axis: 'z', count: 4, span: 360, pivot: [0, 0, 0] },
        h(dsl.Box, { origin: [15, -3, 0], width: 10, depth: 6, height: 5 }),
      ),
    ),
  );
  assert.equal(circularSnap.outputs.length, 1);
  assert.equal(cad.checkOutput(circularSnap.outputs[0]).valid, true);
  assertApprox(cad.massPropertiesOf(circularSnap.outputs[0]).volume, 4 * (10 * 6 * 5), 1e-1, 'circular pattern volume');
});

test('combined engineering part (Box -> Fillet -> Shell -> Hole) evaluates cleanly in pure Node', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  const enclosure = dsl.evaluateCadElement(
    h(dsl.Part, { parameters: { W: 60, D: 40, H: 20, T: 2, R: 4 } },
      h(dsl.Hole, { center: [30, 20], radius: 5 },
        h(dsl.Shell, { thickness: dsl.param('T'), openFaces: ['+z'] },
          h(dsl.Fillet, { radius: dsl.param('R'), selector: { along: 'z' } },
            h(dsl.Box, { id: 'housing', width: dsl.param('W'), depth: dsl.param('D'), height: dsl.param('H') }),
          ),
        ),
      ),
    ),
  );

  assert.equal(enclosure.outputs.length, 1);
  assert.equal(cad.checkOutput(enclosure.outputs[0]).valid, true);
  const vol = cad.massPropertiesOf(enclosure.outputs[0]).volume;
  assert.ok(vol > 0 && vol < 60 * 40 * 20, `expected hollowed enclosure volume, got ${vol}`);
});

test('reports clear CadDslError codes for invalid trees and parameters', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');

  assert.throws(
    () => dsl.compileCadElement(h('div', null)),
    err => err instanceof dsl.CadDslError && err.code === 'UNSUPPORTED_ELEMENT',
  );
  assert.throws(
    () => dsl.compileCadElement(h(dsl.Box, { width: -5, depth: 10, height: 10 })),
    err => err instanceof dsl.CadDslError && err.code === 'INVALID_PARAMETER',
  );
  assert.throws(
    () => dsl.compileCadElement(h(dsl.Union, null, h(dsl.Box, { width: 10, depth: 10, height: 10 }))),
    err => err instanceof dsl.CadDslError && err.code === 'CARDINALITY',
  );
  assert.throws(
    () => dsl.compileCadElement(
      h(dsl.Union, null,
        h(dsl.Box, { id: 'dup', width: 10, depth: 10, height: 10 }),
        h(dsl.Box, { id: 'dup', width: 10, depth: 10, height: 10 }),
      ),
    ),
    err => err instanceof dsl.CadDslError && err.code === 'DUPLICATE_ID',
  );
  assert.throws(
    () => dsl.compileCadElement(
      h(dsl.Fillet, { radius: 2, edges: ['a'], selector: { along: 'z' } },
        h(dsl.Box, { width: 20, depth: 20, height: 10 }),
      ),
    ),
    err => err instanceof dsl.CadDslError && err.code === 'EXCLUSIVE_INPUT',
  );
});
