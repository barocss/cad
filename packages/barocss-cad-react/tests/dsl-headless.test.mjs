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

function assertPointApprox(actual, expected, tolerance, label) {
  assert.equal(actual.length, 3, `${label}: expected 3D point`);
  for (let i = 0; i < 3; i++) {
    assertApprox(actual[i], expected[i], tolerance, `${label}[${i}]`);
  }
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

test('CircularPattern lowers partial span, full-turn default, and explicit angle accurately across X/Y/Z', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  const offsetBox = () => h(dsl.Box, { origin: [15, 15, 15], width: 4, depth: 3, height: 2 });
  const patternFeature = doc => {
    const feature = doc.features.find(f => f.kind === 'circular-pattern');
    assert.ok(feature, 'expected a circular-pattern feature');
    return feature;
  };

  // 1. Emitted step intervals for admitted partial spans and full-turn defaults across X/Y/Z
  for (const axis of ['x', 'y', 'z']) {
    const partialCases = [
      { count: 2, span: 90, expectedAngle: 90 },
      { count: 2, span: 180, expectedAngle: 180 },
      { count: 2, span: 270, expectedAngle: 270 },
      { count: 3, span: 180, expectedAngle: 90 },
      { count: 4, span: 270, expectedAngle: 90 },
    ];
    for (const { count, span, expectedAngle } of partialCases) {
      const doc = dsl.compileCadElement(
        h(dsl.CircularPattern, { axis, count, span }, offsetBox()),
      );
      const feat = patternFeature(doc);
      assert.equal(feat.axis, axis);
      assert.equal(feat.count, count);
      assert.equal(feat.angle, expectedAngle, `${axis} count=${count} span=${span}`);
    }

    // Full-turn default (omitted span) and explicit span={360} divide 360 by count
    for (const { count, expectedAngle } of [
      { count: 2, expectedAngle: 180 },
      { count: 4, expectedAngle: 90 },
    ]) {
      for (const props of [{ axis, count }, { axis, count, span: 360 }]) {
        const doc = dsl.compileCadElement(h(dsl.CircularPattern, props, offsetBox()));
        const feat = patternFeature(doc);
        assert.equal(feat.angle, expectedAngle, `${axis} full-turn count=${count}`);
      }
    }
  }

  // Z axis also admits arbitrary partial and full-turn intervals (and defaults to axis='z')
  assert.equal(
    patternFeature(dsl.compileCadElement(h(dsl.CircularPattern, { count: 3 }, offsetBox()))).angle,
    120,
  );
  assert.equal(
    patternFeature(dsl.compileCadElement(h(dsl.CircularPattern, { axis: 'z', count: 3, span: 120 }, offsetBox()))).angle,
    60,
  );
  assert.equal(
    patternFeature(dsl.compileCadElement(h(dsl.CircularPattern, { axis: 'z', count: 5, span: 180 }, offsetBox()))).angle,
    45,
  );

  // 2. Offset-box evaluateCadElement centroid equivalence between span={180} and angle={180} across X/Y/Z
  const expected180 = {
    x: [17, 0, 0],
    y: [0, 16.5, 0],
    z: [0, 0, 16],
  };
  for (const axis of ['x', 'y', 'z']) {
    const bySpan = dsl.evaluateCadElement(
      h(dsl.CircularPattern, { axis, count: 2, span: 180 }, offsetBox()),
    );
    const byAngle = dsl.evaluateCadElement(
      h(dsl.CircularPattern, { axis, count: 2, angle: 180 }, offsetBox()),
    );
    assert.equal(bySpan.outputs.length, 1);
    assert.equal(byAngle.outputs.length, 1);
    assert.equal(cad.checkOutput(bySpan.outputs[0]).valid, true, `${axis} span=180 valid`);
    assert.equal(cad.checkOutput(byAngle.outputs[0]).valid, true, `${axis} angle=180 valid`);

    const spanMass = cad.massPropertiesOf(bySpan.outputs[0]);
    const angleMass = cad.massPropertiesOf(byAngle.outputs[0]);
    assertPointApprox(spanMass.centroid, expected180[axis], 1e-6, `${axis} span=180 centroid`);
    assertPointApprox(angleMass.centroid, expected180[axis], 1e-6, `${axis} angle=180 centroid`);
    assertPointApprox(spanMass.centroid, angleMass.centroid, 1e-6, `${axis} span vs angle centroid`);
    assertApprox(spanMass.volume, 48, 1e-3, `${axis} span=180 volume`);
    assertApprox(angleMass.volume, 48, 1e-3, `${axis} angle=180 volume`);
  }

  // Control: span={90} matches angle={90} on all three axes
  const expected90 = {
    x: [17, 0.25, 16.25],
    y: [16.5, 16.5, -0.5],
    z: [0.25, 16.75, 16],
  };
  for (const axis of ['x', 'y', 'z']) {
    const bySpan = dsl.evaluateCadElement(
      h(dsl.CircularPattern, { axis, count: 2, span: 90 }, offsetBox()),
    );
    const byAngle = dsl.evaluateCadElement(
      h(dsl.CircularPattern, { axis, count: 2, angle: 90 }, offsetBox()),
    );
    const spanMass = cad.massPropertiesOf(bySpan.outputs[0]);
    const angleMass = cad.massPropertiesOf(byAngle.outputs[0]);
    assert.equal(cad.checkOutput(bySpan.outputs[0]).valid, true, `${axis} span=90 valid`);
    assertPointApprox(spanMass.centroid, expected90[axis], 1e-6, `${axis} span=90 centroid`);
    assertPointApprox(spanMass.centroid, angleMass.centroid, 1e-6, `${axis} span=90 vs angle=90 centroid`);
    assertApprox(spanMass.volume, 48, 1e-3, `${axis} span=90 volume`);
  }

  // 3. Full-turn default and span={360} do not double the seed copy
  for (const axis of ['x', 'y', 'z']) {
    const full2 = dsl.evaluateCadElement(
      h(dsl.CircularPattern, { axis, count: 2 }, offsetBox()),
    );
    assert.equal(cad.checkOutput(full2.outputs[0]).valid, true, `${axis} full-turn count=2 valid`);
    const full2Mass = cad.massPropertiesOf(full2.outputs[0]);
    assertApprox(full2Mass.volume, 2 * 24, 1e-3, `${axis} full-turn count=2 volume`);
    assertPointApprox(full2Mass.centroid, expected180[axis], 1e-6, `${axis} full-turn count=2 centroid`);

    const full4 = dsl.evaluateCadElement(
      h(dsl.CircularPattern, { axis, count: 4, span: 360 }, offsetBox()),
    );
    assert.equal(cad.checkOutput(full4.outputs[0]).valid, true, `${axis} full-turn count=4 valid`);
    const full4Mass = cad.massPropertiesOf(full4.outputs[0]);
    assertApprox(full4Mass.volume, 4 * 24, 1e-3, `${axis} full-turn count=4 volume`);
    assertPointApprox(full4Mass.centroid, expected180[axis], 1e-6, `${axis} full-turn count=4 centroid`);
  }

  const fullZ3 = dsl.evaluateCadElement(
    h(dsl.CircularPattern, { axis: 'z', count: 3 }, offsetBox()),
  );
  assert.equal(cad.checkOutput(fullZ3.outputs[0]).valid, true, 'z full-turn count=3 valid');
  const fullZ3Mass = cad.massPropertiesOf(fullZ3.outputs[0]);
  assertApprox(fullZ3Mass.volume, 3 * 24, 1e-3, 'z full-turn count=3 volume (no doubled seed)');
  assertPointApprox(fullZ3Mass.centroid, [0, 0, 16], 1e-6, 'z full-turn count=3 centroid');

  // 4. Explicit-angle behavior preserved (including negative and arbitrary Z angles)
  assert.equal(
    patternFeature(dsl.compileCadElement(h(dsl.CircularPattern, { axis: 'x', count: 2, angle: -90 }, offsetBox()))).angle,
    -90,
  );
  assert.equal(
    patternFeature(dsl.compileCadElement(h(dsl.CircularPattern, { axis: 'z', count: 3, angle: 45 }, offsetBox()))).angle,
    45,
  );
  const explicitNegX = dsl.evaluateCadElement(
    h(dsl.CircularPattern, { axis: 'x', count: 2, angle: -90 }, offsetBox()),
  );
  assert.equal(cad.checkOutput(explicitNegX.outputs[0]).valid, true);
  assertApprox(cad.massPropertiesOf(explicitNegX.outputs[0]).volume, 48, 1e-3, 'x angle=-90 volume');

  const explicitZ45 = dsl.evaluateCadElement(
    h(dsl.CircularPattern, { axis: 'z', count: 3, angle: 45 }, offsetBox()),
  );
  assert.equal(cad.checkOutput(explicitZ45.outputs[0]).valid, true);
  assertApprox(cad.massPropertiesOf(explicitZ45.outputs[0]).volume, 72, 1e-3, 'z angle=45 volume');

  // 5. Angle-vs-span exclusivity preserved
  for (const axis of ['x', 'y', 'z']) {
    assert.throws(
      () => dsl.compileCadElement(h(dsl.CircularPattern, { axis, count: 2, angle: 180, span: 180 }, offsetBox())),
      err => err instanceof dsl.CadDslError && err.code === 'EXCLUSIVE_INPUT',
      `${axis} angle+span exclusivity`,
    );
  }

  // 6. Unsupported X/Y step combinations refuse clearly instead of silently substituting 90°
  for (const axis of ['x', 'y']) {
    const unsupportedCases = [
      { axis, count: 3 },                  // full-turn default => 120°
      { axis, count: 3, span: 360 },       // full-turn => 120°
      { axis, count: 5 },                  // full-turn default => 72°
      { axis, count: 2, span: 60 },        // partial => 60°
      { axis, count: 4, span: 180 },       // partial => 60°
      { axis, count: 3, span: 270 },       // partial => 135°
      { axis, count: 2, angle: 45 },       // explicit non-90° multiple
    ];
    for (const props of unsupportedCases) {
      assert.throws(
        () => dsl.compileCadElement(h(dsl.CircularPattern, props, offsetBox())),
        err => err instanceof dsl.CadDslError && err.code === 'INVALID_PARAMETER' && /90°/.test(err.message),
        `compile refusal for ${JSON.stringify(props)}`,
      );
      assert.throws(
        () => dsl.evaluateCadElement(h(dsl.CircularPattern, props, offsetBox())),
        err => err instanceof dsl.CadDslError && err.code === 'INVALID_PARAMETER' && /90°/.test(err.message),
        `evaluate refusal for ${JSON.stringify(props)}`,
      );
    }
  }

  // Invalid angle/span bounds still refuse clearly
  for (const props of [
    { axis: 'z', count: 2, angle: 0 },
    { axis: 'z', count: 2, angle: 400 },
    { axis: 'z', count: 2, span: 0 },
    { axis: 'z', count: 2, span: 361 },
    { axis: 'z', count: 2, span: 1e-7 },
  ]) {
    assert.throws(
      () => dsl.compileCadElement(h(dsl.CircularPattern, props, offsetBox())),
      err => err instanceof dsl.CadDslError && err.code === 'INVALID_PARAMETER',
      `bound refusal for ${JSON.stringify(props)}`,
    );
  }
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
