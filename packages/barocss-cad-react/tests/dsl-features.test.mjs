/**
 * Pure Node tests for the modeling features exposed by `@barocss/cad-react/dsl`:
 * Draft, Mirror, Split, Loft (+ LoftSection), Sweep (stepped + NURBS curve), and Rib.
 *
 * Verifies:
 *  - headless compilation & evaluation (`compileCadElement` / `evaluateCadElement`)
 *  - strict B-rep validity (`checkBrep(..., { strict: true })`) & analytical mass properties
 *  - display mesh (`snapshotToDisplayMeshes`) & 2D drawing projection (`renderCadDrawingSvg`)
 *  - explicit `CadDslError` diagnostics on invalid inputs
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

function assertStrictValid(cad, snapshot, label, expectedOutputs = 1) {
  assert.equal(snapshot.outputs.length, expectedOutputs, `${label}: output count`);
  for (const output of snapshot.outputs) {
    assert.equal(cad.checkOutput(output).valid, true, `${label} (${output.id}): checkOutput`);
    const report = cad.checkBrep(output.brep, { strict: true });
    assert.equal(
      report.valid,
      true,
      `${label} (${output.id}): strict checkBrep failed: ${(report.issues ?? []).join('; ')}`,
    );
  }
}

function assertMeshAndProjection(sdk, snapshot, label, expectedMeshes = snapshot.outputs.length) {
  const display = sdk.snapshotToDisplayMeshes(snapshot);
  assert.ok(display && Array.isArray(display.bodies), `${label}: expected ViewerDisplayMeshInputV0`);
  assert.equal(display.bodies.length, expectedMeshes, `${label}: display mesh body count`);
  for (const body of display.bodies) {
    assert.ok(body.positions.length >= 9, `${label} (${body.bodyId}): expected mesh vertices`);
    assert.ok(body.normals.length === body.positions.length, `${label} (${body.bodyId}): expected matching normals`);
    assert.ok(body.indices.length >= 3, `${label} (${body.bodyId}): expected mesh triangles`);
  }
  const drawing = sdk.renderCadDrawingSvg({ snapshot, view: 'iso', hiddenLines: true });
  assert.ok(drawing.svg.startsWith('<svg') && drawing.svg.includes('</svg>'), `${label}: valid SVG`);
  assert.ok(drawing.svg.includes('<path') || drawing.svg.includes('<line'), `${label}: SVG contains geometry`);
}

test('Draft tapers planar and curved walls via selector, select, explicit faces, pull, and neutral', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const sdk = await loadSource(t, 'src/sdk.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  // 1. Planar box draft on +x and -x walls using semantic selector with array of directions
  const angleDeg = 10;
  const tanA = Math.tan((angleDeg * Math.PI) / 180);
  const draftedBox = dsl.evaluateCadElement(
    h(dsl.Part, { parameters: { W: 40, D: 30, H: 20, N: 0 } },
      h(dsl.Draft, {
        id: 'taper',
        angle: angleDeg,
        pull: '+z',
        neutral: dsl.param('N'),
        selector: { facing: ['+x', '-x'] },
      },
        h(dsl.Box, { id: 'stock', width: dsl.param('W'), depth: dsl.param('D'), height: dsl.param('H') }),
      ),
    ),
  );
  assertStrictValid(cad, draftedBox, 'Draft box +x/-x');
  // Each drafted side removes a wedge: 0.5 * (H * tan(10°)) * H * D
  const expectedBoxVol = 40 * 30 * 20 - 2 * (0.5 * 20 * tanA * 20 * 30);
  assertApprox(cad.massPropertiesOf(draftedBox.outputs[0]).volume, expectedBoxVol, 1e-1, 'Draft box volume');
  const draftFeat = draftedBox.document.features.find(f => f.kind === 'draft');
  assert.equal(draftFeat.pull, 'z', 'Draft normalizes "+z" pull to "z"');
  assert.equal(draftFeat.faces.length, 2);
  assertMeshAndProjection(sdk, draftedBox, 'Draft box');

  // 2. Negative draft angle (leans outward) using custom select callback
  const flaredBox = dsl.evaluateCadElement(
    h(dsl.Draft, {
      angle: -5,
      select: q => q.faces().facing('+x').names(),
    },
      h(dsl.Box, { width: 30, depth: 20, height: 10 }),
    ),
  );
  assertStrictValid(cad, flaredBox, 'Draft negative angle');
  const expectedFlaredVol = 30 * 20 * 10 + 0.5 * (10 * Math.tan((5 * Math.PI) / 180)) * 10 * 20;
  assertApprox(cad.massPropertiesOf(flaredBox.outputs[0]).volume, expectedFlaredVol, 1e-1, 'Flared box volume');

  // 3. Explicit persistent face names require zero intermediate evaluation
  const explicitDoc = dsl.compileCadElement(
    h(dsl.Draft, { angle: 8, faces: [draftFeat.faces[0]], pull: 'z' },
      h(dsl.Box, { id: 'stock', width: 40, depth: 30, height: 20 }),
    ),
  );
  const explicitSnap = cad.evaluateCadPart(explicitDoc);
  assertStrictValid(cad, explicitSnap, 'Draft explicit face');

  // 4. Curved circular wall draft via selector={{ curved: true }}
  const draftedCyl = dsl.evaluateCadElement(
    h(dsl.Draft, { angle: 5, selector: { curved: true } },
      h(dsl.Cylinder, { id: 'boss', radius: 12, height: 15 }),
    ),
  );
  assertStrictValid(cad, draftedCyl, 'Draft cylinder wall');
  const r0 = 12;
  const r1 = 12 - 15 * Math.tan((5 * Math.PI) / 180);
  const expectedFrustumVol = (Math.PI * 15 * (r0 * r0 + r0 * r1 + r1 * r1)) / 3;
  assertApprox(cad.massPropertiesOf(draftedCyl.outputs[0]).volume, expectedFrustumVol, 1e-1, 'Draft cylinder volume');
  assertMeshAndProjection(sdk, draftedCyl, 'Draft cylinder');
});

test('Mirror creates symmetric unions, pure reflections, and offset-plane mirrors', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const sdk = await loadSource(t, 'src/sdk.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  // 1. Mirror with default keep=true across YZ (x = 0) merges touching halves
  const mirroredUnion = dsl.evaluateCadElement(
    h(dsl.Part, null,
      h(dsl.Mirror, { id: 'sym', plane: 'yz' },
        h(dsl.Box, { width: 15, depth: 20, height: 10 }),
      ),
    ),
  );
  assertStrictValid(cad, mirroredUnion, 'Mirror keep=true');
  const unionMass = cad.massPropertiesOf(mirroredUnion.outputs[0]);
  assertApprox(unionMass.volume, 2 * 15 * 20 * 10, 1e-2, 'Mirror union volume');
  assertPointApprox(unionMass.centroid, [0, 10, 5], 1e-4, 'Mirror union centroid');
  assertMeshAndProjection(sdk, mirroredUnion, 'Mirror union');

  // 2. Mirror with keep=false across XZ (y = 0) reflects without keeping original
  const reflected = dsl.evaluateCadElement(
    h(dsl.Mirror, { plane: 'xz', keep: false },
      h(dsl.Box, { origin: [0, 5, 0], width: 10, depth: 12, height: 8 }),
    ),
  );
  assertStrictValid(cad, reflected, 'Mirror keep=false');
  const reflMass = cad.massPropertiesOf(reflected.outputs[0]);
  assertApprox(reflMass.volume, 10 * 12 * 8, 1e-2, 'Mirror reflection volume');
  assertPointApprox(reflMass.centroid, [5, -11, 4], 1e-4, 'Mirror reflection centroid');

  // 3. Mirror across offset plane x = 20 (yz plane at=20)
  const offsetMirror = dsl.evaluateCadElement(
    h(dsl.Mirror, { id: 'offsetSym', plane: 'yz', at: 20, keep: true },
      h(dsl.Box, { origin: [10, 0, 0], width: 10, depth: 10, height: 10 }),
    ),
  );
  assertStrictValid(cad, offsetMirror, 'Mirror offset plane');
  const offsetMass = cad.massPropertiesOf(offsetMirror.outputs[0]);
  assertApprox(offsetMass.volume, 2000, 1e-2, 'Offset mirror volume');
  assertPointApprox(offsetMass.centroid, [20, 5, 5], 1e-4, 'Offset mirror centroid');
  assert.equal(offsetMirror.outputs[0].id, 'offsetSym');
  assertMeshAndProjection(sdk, offsetMirror, 'Mirror offset plane');
});

test('Split divides solids along cardinal axes and oblique normal planes into two valid B-reps', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const sdk = await loadSource(t, 'src/sdk.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  // 1. Cardinal axis split with parameterized cut plane
  const axisSplit = dsl.evaluateCadElement(
    h(dsl.Part, { parameters: { cutX: 15 } },
      h(dsl.Split, { id: 'halves', axis: 'x', at: dsl.param('cutX') },
        h(dsl.Box, { width: 40, depth: 20, height: 10 }),
      ),
    ),
  );
  assertStrictValid(cad, axisSplit, 'Split axis x', 2);
  assert.deepEqual(axisSplit.outputs.map(o => o.id), ['halves/0', 'halves/1']);
  const loMass = cad.massPropertiesOf(axisSplit.outputs[0]);
  const hiMass = cad.massPropertiesOf(axisSplit.outputs[1]);
  assertApprox(loMass.volume, 15 * 20 * 10, 1e-2, 'Split lower half volume');
  assertApprox(hiMass.volume, 25 * 20 * 10, 1e-2, 'Split upper half volume');
  assertPointApprox(loMass.centroid, [7.5, 10, 5], 1e-4, 'Split lower centroid');
  assertPointApprox(hiMass.centroid, [27.5, 10, 5], 1e-4, 'Split upper centroid');
  assertMeshAndProjection(sdk, axisSplit, 'Split axis x', 2);

  // 2. Oblique 45° mitre split: x + y = 20 on 20×20×10 box => two equal triangular prisms
  const obliqueSplit = dsl.evaluateCadElement(
    h(dsl.Split, { id: 'mitre', normal: [1, 1, 0], at: 20 },
      h(dsl.Box, { width: 20, depth: 20, height: 10 }),
    ),
  );
  assertStrictValid(cad, obliqueSplit, 'Split oblique mitre', 2);
  assertApprox(cad.massPropertiesOf(obliqueSplit.outputs[0]).volume, 2000, 1e-1, 'Mitre half 0 volume');
  assertApprox(cad.massPropertiesOf(obliqueSplit.outputs[1]).volume, 2000, 1e-1, 'Mitre half 1 volume');
  assertMeshAndProjection(sdk, obliqueSplit, 'Split oblique mitre', 2);

  // 3. Downstream multi-part transform composes cleanly over Split
  const shiftedSplit = dsl.evaluateCadElement(
    h(dsl.Translate, { offset: [0, 0, 5] },
      h(dsl.Split, { axis: 'x', at: 10 },
        h(dsl.Box, { width: 20, depth: 10, height: 10 }),
      ),
    ),
  );
  assertStrictValid(cad, shiftedSplit, 'Translate over Split', 2);
  assertApprox(cad.massPropertiesOf(shiftedSplit.outputs[0]).centroid[2], 10, 1e-4, 'Shifted split z');
});

test('Loft creates valid ruled, smooth multi-section, and framed B-rep solids', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const sdk = await loadSource(t, 'src/sdk.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  // 1. Two-section ruled square frustum with parameterized top height
  const frustum = dsl.evaluateCadElement(
    h(dsl.Part, { parameters: { H: 24 } },
      h(dsl.Loft, { id: 'frustum' },
        h(dsl.LoftSection, { z: 0 }, h(dsl.Rectangle, { min: [-15, -15], max: [15, 15] })),
        h(dsl.LoftSection, { z: dsl.param('H') }, h(dsl.Rectangle, { min: [-8, -8], max: [8, 8] })),
      ),
    ),
  );
  assertStrictValid(cad, frustum, 'Loft ruled frustum');
  const a1 = 30 * 30;
  const a2 = 16 * 16;
  const expectedFrustumVol = (24 / 3) * (a1 + a2 + Math.sqrt(a1 * a2));
  assertApprox(cad.massPropertiesOf(frustum.outputs[0]).volume, expectedFrustumVol, 1e-1, 'Loft frustum volume');
  assertMeshAndProjection(sdk, frustum, 'Loft ruled frustum');

  // 2. Three-section smooth loft (C1 transition across 3 profiles)
  const smoothLoft = dsl.evaluateCadElement(
    h(dsl.Loft, { id: 'nozzle', smooth: true },
      h(dsl.LoftSection, { z: 0 }, h(dsl.Circle, { center: [0, 0], radius: 14 })),
      h(dsl.LoftSection, { z: 10 }, h(dsl.Circle, { center: [0, 0], radius: 9 })),
      h(dsl.LoftSection, { z: 22 }, h(dsl.Circle, { center: [0, 0], radius: 11 })),
    ),
  );
  assertStrictValid(cad, smoothLoft, 'Loft smooth 3-section');
  const smoothVol = cad.massPropertiesOf(smoothLoft.outputs[0]).volume;
  assert.ok(smoothVol > 4000 && smoothVol < 15000, `expected smooth loft volume in range, got ${smoothVol}`);
  assertMeshAndProjection(sdk, smoothLoft, 'Loft smooth 3-section');

  // 3. Framed loft with explicit world section frames
  const framedLoft = dsl.evaluateCadElement(
    h(dsl.Loft, { id: 'framed' },
      h(dsl.LoftSection, {
        frame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] },
      }, h(dsl.Rectangle, { min: [-10, -10], max: [10, 10] })),
      h(dsl.LoftSection, {
        frame: { origin: [0, 0, 20], xAxis: [1, 0, 0], yAxis: [0, 1, 0] },
      }, h(dsl.Rectangle, { min: [-5, -5], max: [5, 5] })),
    ),
  );
  assertStrictValid(cad, framedLoft, 'Loft framed');
  assertApprox(cad.massPropertiesOf(framedLoft.outputs[0]).volume, (20 / 3) * (400 + 100 + 200), 1e-1, 'Framed loft volume');
});

test('Sweep creates valid stepped pipe sweeps and 3D NURBS curve sweeps', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const sdk = await loadSource(t, 'src/sdk.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  // 1. Stepped pipe sweep (straight -> 90° bend -> straight) with parameters
  const pipe = dsl.evaluateCadElement(
    h(dsl.Part, { parameters: { run: 20, bendR: 12, r: 3 } },
      h(dsl.Sweep, {
        id: 'pipe',
        path: [
          { kind: 'straight', length: dsl.param('run') },
          { kind: 'bend', radius: dsl.param('bendR'), angle: 90, toward: 'x' },
          { kind: 'straight', length: dsl.param('run') },
        ],
      },
        h(dsl.Circle, { center: [0, 0], radius: dsl.param('r') }),
      ),
    ),
  );
  assertStrictValid(cad, pipe, 'Sweep stepped pipe');
  // Pappus's centroid theorem: volume = A * (L1 + (pi/2)*R + L2)
  const expectedPipeVol = Math.PI * 9 * (20 + (Math.PI / 2) * 12 + 20);
  assertApprox(cad.massPropertiesOf(pipe.outputs[0]).volume, expectedPipeVol, 1e-1, 'Stepped pipe volume');
  assertMeshAndProjection(sdk, pipe, 'Sweep stepped pipe');

  // 2. NURBS curve sweep in exact-straight mode with a holed profile (hollow duct)
  const straightCurve = {
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[0, 0, 0], [0, 0, 30]],
    weights: [1, 1],
  };
  const hollowDuct = dsl.evaluateCadElement(
    h(dsl.Sweep, { id: 'duct', curve: straightCurve, mode: 'exact-straight' },
      h(dsl.Profile, null,
        h(dsl.Outer, null, h(dsl.Rectangle, { min: [-10, -10], max: [10, 10] })),
        h(dsl.Voids, null, h(dsl.Circle, { center: [0, 0], radius: 4 })),
      ),
    ),
  );
  assertStrictValid(cad, hollowDuct, 'Sweep exact-straight hollow duct');
  assertApprox(cad.massPropertiesOf(hollowDuct.outputs[0]).volume, (400 - Math.PI * 16) * 30, 1e-1, 'Hollow duct volume');
  assertMeshAndProjection(sdk, hollowDuct, 'Sweep hollow duct');

  // 3. Smooth 3D quadratic NURBS curve sweep
  const curvedRail = {
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0, 0, 0], [0, 0, 20], [18, 0, 35]],
    weights: [1, 1, 1],
  };
  const curvedSweep = dsl.evaluateCadElement(
    h(dsl.Sweep, { id: 'tube', curve: curvedRail },
      h(dsl.Circle, { center: [0, 0], radius: 3 }),
    ),
  );
  assertStrictValid(cad, curvedSweep, 'Sweep 3D NURBS curve');
  assert.ok(cad.massPropertiesOf(curvedSweep.outputs[0]).volume > 500, 'Curved sweep volume positive');
  assertMeshAndProjection(sdk, curvedSweep, 'Sweep 3D NURBS curve');
});

test('Rib reinforces prismatic solids with parameterized bounds and chains cleanly', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const sdk = await loadSource(t, 'src/sdk.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  // Base plate 40×30×6 (z in [0, 6]), two ribs embedded 3 mm into plate and rising to z=18 and z=14
  const ribbedPlate = dsl.evaluateCadElement(
    h(dsl.Part, { parameters: { ribTop: 18 } },
      h(dsl.Rib, { id: 'rib2', min: [5, 20, 3], max: [35, 24, 14] },
        h(dsl.Rib, { id: 'rib1', min: [5, 6, 3], max: [35, 10, dsl.param('ribTop')] },
          h(dsl.Box, { id: 'plate', width: 40, depth: 30, height: 6 }),
        ),
      ),
    ),
  );
  assertStrictValid(cad, ribbedPlate, 'Rib chained');
  // Base: 40*30*6 = 7200; rib1 external above z=6: 30*4*12 = 1440; rib2 external above z=6: 30*4*8 = 960
  assertApprox(cad.massPropertiesOf(ribbedPlate.outputs[0]).volume, 7200 + 1440 + 960, 1e-2, 'Chained rib volume');
  assertMeshAndProjection(sdk, ribbedPlate, 'Rib chained');
});

test('multi-feature composition (Rib -> Mirror -> Draft) produces valid B-rep, mesh, and 2D drawing', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const sdk = await loadSource(t, 'src/sdk.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  const bracket = dsl.evaluateCadElement(
    h(dsl.Part, { parameters: { ribH: 18 } },
      h(dsl.Draft, { angle: 4, selector: { facing: ['+x', '-x'] } },
        h(dsl.Mirror, { plane: 'yz', keep: true },
          h(dsl.Rib, { min: [0, 12, 3], max: [20, 18, dsl.param('ribH')] },
            h(dsl.Box, { width: 25, depth: 30, height: 6 }),
          ),
        ),
      ),
    ),
  );
  assertStrictValid(cad, bracket, 'Composed Rib -> Mirror -> Draft');
  const vol = cad.massPropertiesOf(bracket.outputs[0]).volume;
  assert.ok(vol > 0, `expected positive composed volume, got ${vol}`);
  assertMeshAndProjection(sdk, bracket, 'Composed Rib -> Mirror -> Draft');
});

test('explicit CadDslError diagnostics reject invalid inputs across all six new components', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const box = () => h(dsl.Box, { width: 20, depth: 20, height: 10 });

  const expectError = (fn, code, label) => {
    assert.throws(
      fn,
      err => err instanceof dsl.CadDslError && err.code === code,
      `${label}: expected CadDslError(${code})`,
    );
  };

  // Draft rejections
  expectError(() => dsl.compileCadElement(h(dsl.Draft, { angle: 0, faces: ['a'] }, box())), 'INVALID_PARAMETER', 'Draft angle=0');
  expectError(() => dsl.compileCadElement(h(dsl.Draft, { angle: 45, faces: ['a'] }, box())), 'INVALID_PARAMETER', 'Draft angle=45');
  expectError(() => dsl.compileCadElement(h(dsl.Draft, { angle: 5 }, box())), 'INVALID_PARAMETER', 'Draft missing face selection');
  expectError(() => dsl.compileCadElement(h(dsl.Draft, { angle: 5, faces: ['a'], selector: { facing: '+x' } }, box())), 'EXCLUSIVE_INPUT', 'Draft faces+selector');
  expectError(() => dsl.compileCadElement(h(dsl.Draft, { angle: 5, faces: ['a', 'a'] }, box())), 'INVALID_PARAMETER', 'Draft duplicate faces');
  expectError(() => dsl.compileCadElement(h(dsl.Draft, { angle: 5, faces: ['a'], neutral: 0, hingeEdge: 'e1' }, box())), 'EXCLUSIVE_INPUT', 'Draft neutral+hingeEdge');
  expectError(() => dsl.compileCadElement(h(dsl.Draft, { angle: 5, faces: ['a'], pull: [0, 0, 1], hingeEdge: 'e1' }, box())), 'INVALID_PARAMETER', 'Draft vector pull+hingeEdge');
  expectError(() => dsl.compileCadElement(h(dsl.Draft, { angle: 5, faces: ['a', 'b'], hingeEdge: 'e1' }, box())), 'CARDINALITY', 'Draft multi-face hingeEdge');
  expectError(() => dsl.compileCadElement(h(dsl.Draft, { angle: 5, faces: ['a'], pull: [0, 0, 0] }, box())), 'INVALID_PARAMETER', 'Draft zero pull vector');
  expectError(() => dsl.compileCadElement(h(dsl.Draft, { angle: 5, selector: { planar: true, curved: true } }, box())), 'EXCLUSIVE_INPUT', 'Draft planar+curved');
  expectError(() => dsl.compileCadElement(h(dsl.Draft, { angle: 5, selector: { curved: true } }, box())), 'EMPTY_SELECTION', 'Draft curved on box');
  expectError(
    () => dsl.compileCadElement(
      h(dsl.Draft, { angle: 5, selector: { facing: '+x' } }, h(dsl.Split, { axis: 'x', at: 10 }, box())),
    ),
    'CARDINALITY',
    'Draft selector over multi-body Split',
  );

  // Mirror rejections
  expectError(() => dsl.compileCadElement(h(dsl.Mirror, { plane: 'zz' }, box())), 'INVALID_PARAMETER', 'Mirror invalid plane');
  expectError(() => dsl.compileCadElement(h(dsl.Mirror, { plane: 'yz', keep: 'yes' }, box())), 'INVALID_PARAMETER', 'Mirror non-boolean keep');
  expectError(() => dsl.compileCadElement(h(dsl.Mirror, { plane: 'yz', at: Number.NaN }, box())), 'INVALID_PARAMETER', 'Mirror NaN at');
  expectError(() => dsl.compileCadElement(h(dsl.Mirror, { plane: 'yz' })), 'CARDINALITY', 'Mirror missing child');

  // Split rejections
  expectError(() => dsl.compileCadElement(h(dsl.Split, { at: 5 }, box())), 'INVALID_PARAMETER', 'Split missing axis and normal');
  expectError(() => dsl.compileCadElement(h(dsl.Split, { axis: 'x', normal: [1, 0, 0], at: 5 }, box())), 'EXCLUSIVE_INPUT', 'Split axis+normal');
  expectError(() => dsl.compileCadElement(h(dsl.Split, { normal: [0, 0, 0], at: 5 }, box())), 'INVALID_PARAMETER', 'Split zero normal');
  expectError(() => dsl.compileCadElement(h(dsl.Split, { axis: 'w', at: 5 }, box())), 'INVALID_PARAMETER', 'Split bad axis');
  expectError(() => dsl.compileCadElement(h(dsl.Split, { axis: 'x', at: Number.POSITIVE_INFINITY }, box())), 'INVALID_PARAMETER', 'Split non-finite at');

  // Loft & LoftSection rejections
  const rect = () => h(dsl.Rectangle, { min: [0, 0], max: [10, 10] });
  expectError(
    () => dsl.compileCadElement(h(dsl.Loft, null, h(dsl.LoftSection, { z: 0 }, rect()))),
    'CARDINALITY',
    'Loft fewer than 2 sections',
  );
  expectError(
    () => dsl.compileCadElement(h(dsl.Loft, null, rect(), rect())),
    'TYPE',
    'Loft non-LoftSection child',
  );
  expectError(
    () => dsl.compileCadElement(h(dsl.LoftSection, { z: 0 }, rect())),
    'TYPE',
    'LoftSection outside Loft',
  );
  expectError(
    () => dsl.compileCadElement(
      h(dsl.Loft, null,
        h(dsl.LoftSection, { z: 10 }, rect()),
        h(dsl.LoftSection, { z: 5 }, rect()),
      ),
    ),
    'INVALID_PARAMETER',
    'Loft non-increasing z',
  );
  expectError(
    () => dsl.compileCadElement(
      h(dsl.Loft, null,
        h(dsl.LoftSection, { z: 0, frame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] } }, rect()),
        h(dsl.LoftSection, { z: 10 }, rect()),
      ),
    ),
    'EXCLUSIVE_INPUT',
    'LoftSection z+frame',
  );
  expectError(
    () => dsl.compileCadElement(
      h(dsl.Loft, null,
        h(dsl.LoftSection, { z: 0 }, rect()),
        h(dsl.LoftSection, { frame: { origin: [0, 0, 10], xAxis: [1, 0, 0], yAxis: [0, 1, 0] } }, rect()),
      ),
    ),
    'EXCLUSIVE_INPUT',
    'Loft mixing z and frame',
  );
  expectError(
    () => dsl.compileCadElement(
      h(dsl.Loft, null,
        h(dsl.LoftSection, { z: 0 },
          h(dsl.Profile, null,
            h(dsl.Outer, null, rect()),
            h(dsl.Voids, null, h(dsl.Circle, { center: [5, 5], radius: 2 })),
          ),
        ),
        h(dsl.LoftSection, { z: 10 }, rect()),
      ),
    ),
    'INVALID_PARAMETER',
    'LoftSection with void profile',
  );
  const quadGuide = { kind: 'quadratic-bezier', controlPoints: [[0, 0, 0], [0, 0, 5], [0, 0, 10]] };
  expectError(
    () => dsl.compileCadElement(
      h(dsl.Loft, { guide: quadGuide, guides: [quadGuide, quadGuide] },
        h(dsl.LoftSection, { z: 0 }, rect()),
        h(dsl.LoftSection, { z: 10 }, rect()),
      ),
    ),
    'EXCLUSIVE_INPUT',
    'Loft guide+guides',
  );
  expectError(
    () => dsl.compileCadElement(
      h(dsl.Loft, { smooth: true, guides: [quadGuide, quadGuide] },
        h(dsl.LoftSection, { z: 0 }, rect()),
        h(dsl.LoftSection, { z: 10 }, rect()),
      ),
    ),
    'INVALID_PARAMETER',
    'Loft smooth with guides',
  );

  // Sweep rejections
  const circ = () => h(dsl.Circle, { center: [0, 0], radius: 3 });
  const simpleCurve = { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 10]], weights: [1, 1] };
  expectError(() => dsl.compileCadElement(h(dsl.Sweep, {}, circ())), 'INVALID_PARAMETER', 'Sweep missing path and curve');
  expectError(() => dsl.compileCadElement(h(dsl.Sweep, { path: [{ kind: 'straight', length: 10 }], curve: simpleCurve }, circ())), 'EXCLUSIVE_INPUT', 'Sweep path+curve');
  expectError(() => dsl.compileCadElement(h(dsl.Sweep, { path: [] }, circ())), 'INVALID_PARAMETER', 'Sweep empty path');
  expectError(() => dsl.compileCadElement(h(dsl.Sweep, { path: [{ kind: 'straight', length: -5 }] }, circ())), 'INVALID_PARAMETER', 'Sweep negative length');
  expectError(() => dsl.compileCadElement(h(dsl.Sweep, { path: [{ kind: 'bend', radius: 10, angle: 0, toward: 'x' }] }, circ())), 'INVALID_PARAMETER', 'Sweep zero bend angle');
  expectError(() => dsl.compileCadElement(h(dsl.Sweep, { path: [{ kind: 'bend', radius: 10, angle: 90, toward: 'z' }] }, circ())), 'INVALID_PARAMETER', 'Sweep invalid bend toward');
  expectError(() => dsl.compileCadElement(h(dsl.Sweep, { path: [{ kind: 'straight', length: 10 }], mode: 'exact' }, circ())), 'EXCLUSIVE_INPUT', 'Sweep mode with stepped path');
  expectError(
    () => dsl.compileCadElement(
      h(dsl.Sweep, { path: [{ kind: 'straight', length: 10 }] },
        h(dsl.Profile, null,
          h(dsl.Outer, null, rect()),
          h(dsl.Voids, null, h(dsl.Circle, { center: [5, 5], radius: 2 })),
        ),
      ),
    ),
    'INVALID_PARAMETER',
    'Stepped sweep with void profile',
  );
  expectError(() => dsl.compileCadElement(h(dsl.Sweep, { curve: simpleCurve, guide: simpleCurve }, circ())), 'INVALID_PARAMETER', 'Sweep guide without mode=exact');
  expectError(() => dsl.compileCadElement(h(dsl.Sweep, { curve: simpleCurve, frameLaw: 'frenet' }, circ())), 'INVALID_PARAMETER', 'Sweep frameLaw without mode=exact');
  expectError(() => dsl.compileCadElement(h(dsl.Sweep, { curve: { degree: 0, knots: [0, 1], controlPoints: [[0, 0, 0]], weights: [1] } }, circ())), 'INVALID_PARAMETER', 'Sweep invalid NURBS degree');

  // Rib rejections
  expectError(() => dsl.compileCadElement(h(dsl.Rib, { min: [10, 5, 0], max: [10, 15, 10] }, box())), 'INVALID_PARAMETER', 'Rib min.x == max.x');
  expectError(() => dsl.compileCadElement(h(dsl.Rib, { min: [0, 10, 0], max: [10, 5, 10] }, box())), 'INVALID_PARAMETER', 'Rib min.y > max.y');
  expectError(() => dsl.compileCadElement(h(dsl.Rib, { min: [0, 0, 12], max: [10, 10, 10] }, box())), 'INVALID_PARAMETER', 'Rib min.z > max.z');
  expectError(() => dsl.compileCadElement(h(dsl.Rib, { min: [0, 0], max: [10, 10, 10] }, box())), 'INVALID_PARAMETER', 'Rib invalid min tuple');
  expectError(() => dsl.compileCadElement(h(dsl.Rib, { min: [0, 0, 0], max: [10, 10, 15] })), 'CARDINALITY', 'Rib missing child');

  // Rib geometric kernel refusal (disjoint from target)
  assert.throws(
    () => dsl.evaluateCadElement(h(dsl.Rib, { min: [100, 100, 0], max: [110, 110, 10] }, box())),
    /overlap/i,
    'Rib disjoint from target refused by kernel',
  );
});
