import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBrep,
  CadPartError,
  checkBrep,
  evaluateCadPart,
  lineCurve,
  loadCadPart,
  massPropertiesOf,
  outputOf,
  saveCadPart,
  transformBrep,
  transformFaceBrep,
} from '../dist/index.js';

const doc = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

const rect = (x0, y0, x1, y1) => [
  { kind: 'line', start: [x0, y0] },
  { kind: 'line', start: [x1, y0] },
  { kind: 'line', start: [x1, y1] },
  { kind: 'line', start: [x0, y1] },
];

const strictValid = (brep, label = 'brep') => {
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `${label} strict check failed: ${JSON.stringify(chk.issues)}`);
  return chk;
};

const near = (a, b, what, tol = 1e-6) =>
  assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${what}: ${a} vs ${b}`);

function roundTripEval(features, id) {
  const initial = evaluateCadPart(doc(features));
  const reopened = loadCadPart(saveCadPart(initial));
  return outputOf(reopened, id);
}

function translatedDocFeatures(w, h, xTarget, makeEdit) {
  const features = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: rect(0, 0, w, w) },
    { id: 'b', kind: 'extrude', sketch: 's', height: h },
  ];
  let prev = 'b';
  let remaining = xTarget;
  let stepIndex = 0;
  while (remaining !== 0) {
    const step = Math.abs(remaining) > 10000 ? Math.sign(remaining) * 10000 : remaining;
    const id = `t${++stepIndex}`;
    features.push({ id, kind: 'translate', target: prev, offset: [step, 0, 0] });
    prev = id;
    remaining -= step;
  }
  features.push(makeEdit(prev));
  return features;
}

function makeTranslatedBoxBrep(w, h, xTarget) {
  const res = evaluateCadPart(doc([
    { id: 's', kind: 'sketch', profile: 'loop', segments: rect(0, 0, w, w) },
    { id: 'b', kind: 'extrude', sketch: 's', height: h },
  ]));
  const base = outputOf(res, 'b').brep;
  return xTarget === 0
    ? base
    : transformBrep(base, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [xTarget, 0, 0] });
}

function makeSlantedPrismBrep(xOffset, topHeight) {
  // Triangular prism with base [0,0,0]-[2,0,0]-[1,2,0] and apex ridge [0,0,topHeight]-[2,0,topHeight]
  // Actually a 4-vertex tetrahedron whose side face [0,0,0]-[2,0,0]-[1,0,topHeight] has all edges >= 1 mm
  // while its area collapses linearly with topHeight.
  const pts = [
    [xOffset, 0, 0],
    [xOffset + 2, 0, 0],
    [xOffset + 1, 2, 0],
    [xOffset + 1, 0, topHeight],
  ];
  const vertices = pts.map((point, i) => ({ id: `v${i}`, point }));
  const edges = [
    { id: 'e01', curve: lineCurve('c01', pts[0], pts[1]), vertices: ['v0', 'v1'] },
    { id: 'e12', curve: lineCurve('c12', pts[1], pts[2]), vertices: ['v1', 'v2'] },
    { id: 'e20', curve: lineCurve('c20', pts[2], pts[0]), vertices: ['v2', 'v0'] },
    { id: 'e03', curve: lineCurve('c03', pts[0], pts[3]), vertices: ['v0', 'v3'] },
    { id: 'e13', curve: lineCurve('c13', pts[1], pts[3]), vertices: ['v1', 'v3'] },
    { id: 'e23', curve: lineCurve('c23', pts[2], pts[3]), vertices: ['v2', 'v3'] },
  ];
  const triSurf = (id, p0, p1, p2) => ({
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[p0, p2], [p1, [p1[0] + p2[0] - p0[0], p1[1] + p2[1] - p0[1], p1[2] + p2[2] - p0[2]]]],
    weights: [[1, 1], [1, 1]],
  });
  const faces = [
    {
      id: 'base',
      name: 'p.base',
      surface: triSurf('s_base', pts[0], pts[2], pts[1]),
      sense: 'forward',
      loops: [{ kind: 'outer', uses: [
        { edge: 'e20', sense: 'reversed' },
        { edge: 'e12', sense: 'reversed' },
        { edge: 'e01', sense: 'reversed' },
      ] }],
    },
    {
      id: 'front',
      name: 'p.front',
      surface: triSurf('s_front', pts[0], pts[1], pts[3]),
      sense: 'forward',
      loops: [{ kind: 'outer', uses: [
        { edge: 'e01', sense: 'forward' },
        { edge: 'e13', sense: 'forward' },
        { edge: 'e03', sense: 'reversed' },
      ] }],
    },
    {
      id: 'right',
      name: 'p.right',
      surface: triSurf('s_right', pts[1], pts[2], pts[3]),
      sense: 'forward',
      loops: [{ kind: 'outer', uses: [
        { edge: 'e12', sense: 'forward' },
        { edge: 'e23', sense: 'forward' },
        { edge: 'e13', sense: 'reversed' },
      ] }],
    },
    {
      id: 'left',
      name: 'p.left',
      surface: triSurf('s_left', pts[2], pts[0], pts[3]),
      sense: 'forward',
      loops: [{ kind: 'outer', uses: [
        { edge: 'e20', sense: 'forward' },
        { edge: 'e03', sense: 'forward' },
        { edge: 'e23', sense: 'reversed' },
      ] }],
    },
  ];
  return buildBrep({
    source: { family: 'test', id: 'tet' },
    vertices,
    edges,
    bodies: [{ id: 'tet', kind: 'solid', shells: [{ id: 'sh', faces, closed: true }] }],
  });
}

test('issue #1280: 2x2x5 solid transform-face translate stays strict-valid and 24 mm^3 far from origin', () => {
  for (const x of [0, 6000, 6500, 9000, -9000]) {
    const baseOut = roundTripEval([
      { id: 's', kind: 'sketch', profile: 'loop', segments: rect(x, 0, x + 2, 2) },
      { id: 'b', kind: 'extrude', sketch: 's', height: 5 },
    ], 'b');
    strictValid(baseOut.brep, `2x2x5 base at x=${x}`);
    near(massPropertiesOf(baseOut).volume, 20, `2x2x5 base volume at x=${x}`, 1e-9);

    const out = roundTripEval([
      { id: 's', kind: 'sketch', profile: 'loop', segments: rect(x, 0, x + 2, 2) },
      { id: 'b', kind: 'extrude', sketch: 's', height: 5 },
      { id: 'm', kind: 'transform-face', target: 'b', faces: ['b.top'], mode: 'translate', offset: [0, 0, 1] },
    ], 'm');
    strictValid(out.brep, `2x2x5 transform-face at x=${x}`);
    near(massPropertiesOf(out).volume, 24, `2x2x5 volume at x=${x}`, 1e-9);
  }

  // +100000 mm via chained translate + save/load round-trip
  const outFarDoc = roundTripEval(
    translatedDocFeatures(2, 5, 100000, target => ({
      id: 'm',
      kind: 'transform-face',
      target,
      faces: ['b.top'],
      mode: 'translate',
      offset: [0, 0, 1],
    })),
    'm',
  );
  strictValid(outFarDoc.brep, '2x2x5 transform-face doc at x=+100000');
  near(massPropertiesOf(outFarDoc).volume, 24, '2x2x5 volume at x=+100000', 1e-9);

  // +100000 mm via direct kernel API
  const shifted = makeTranslatedBoxBrep(2, 5, 100000);
  const direct = transformFaceBrep(shifted, { faces: ['b.top'], mode: 'translate', offset: [0, 0, 1] }, 'm');
  strictValid(direct, '2x2x5 direct transformFaceBrep at x=+100000');
  near(massPropertiesOf({ kind: 'brep', brep: direct }).volume, 24, '2x2x5 direct volume at x=+100000', 1e-9);
});

test('issue #1280: 0.5x0.5x5 solid transform-face translate stays strict-valid and 1.5 mm^3 far from origin', () => {
  for (const x of [1500, 2000, -10000]) {
    const out = roundTripEval([
      { id: 's', kind: 'sketch', profile: 'loop', segments: rect(x, 0, x + 0.5, 0.5) },
      { id: 'b', kind: 'extrude', sketch: 's', height: 5 },
      { id: 'm', kind: 'transform-face', target: 'b', faces: ['b.top'], mode: 'translate', offset: [0, 0, 1] },
    ], 'm');
    strictValid(out.brep, `0.5x0.5x5 transform-face at x=${x}`);
    near(massPropertiesOf(out).volume, 1.5, `0.5x0.5x5 volume at x=${x}`, 1e-9);
  }

  const out100k = roundTripEval(
    translatedDocFeatures(0.5, 5, 100000, target => ({
      id: 'm',
      kind: 'transform-face',
      target,
      faces: ['b.top'],
      mode: 'translate',
      offset: [0, 0, 1],
    })),
    'm',
  );
  strictValid(out100k.brep, '0.5x0.5x5 transform-face at x=+100000');
  near(massPropertiesOf(out100k).volume, 1.5, '0.5x0.5x5 volume at x=+100000', 1e-9);
});

test('issue #1280: rotate, scale, offset modes, common-offset pivots, translation invariance, and tiny valid loops far from origin', () => {
  const refRotated = roundTripEval([
    { id: 's', kind: 'sketch', profile: 'loop', segments: rect(0, 0, 2, 2) },
    { id: 'b', kind: 'extrude', sketch: 's', height: 5 },
    { id: 'm', kind: 'transform-face', target: 'b', faces: ['b.top'], mode: 'rotate', pivot: [1, 1, 5], axis: 'y', angle: 15 },
  ], 'm');
  strictValid(refRotated.brep, 'reference rotate at x=0');
  const refLocalPts = refRotated.brep.vertices.map(v => v.point).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);

  for (const x of [9000, -9000]) {
    // Rotate single face with common-offset pivot
    const rot = roundTripEval([
      { id: 's', kind: 'sketch', profile: 'loop', segments: rect(x, 0, x + 2, 2) },
      { id: 'b', kind: 'extrude', sketch: 's', height: 5 },
      { id: 'm', kind: 'transform-face', target: 'b', faces: ['b.top'], mode: 'rotate', pivot: [x + 1, 1, 5], axis: 'y', angle: 15 },
    ], 'm');
    strictValid(rot.brep, `rotate at x=${x}`);
    near(massPropertiesOf(rot).volume, 20, `rotate volume at x=${x}`, 1e-6);

    // Translation invariance check against x = 0 reference
    const shiftedPts = rot.brep.vertices
      .map(v => [v.point[0] - x, v.point[1], v.point[2]])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    assert.equal(shiftedPts.length, refLocalPts.length);
    for (let i = 0; i < refLocalPts.length; i++) {
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(shiftedPts[i][k] - refLocalPts[i][k]) < 1e-9, `translation invariance mismatch at x=${x}, v=${i}, axis=${k}`);
      }
    }

    // Rotate multiple adjacent faces together far from origin
    const multi = roundTripEval([
      { id: 's', kind: 'sketch', profile: 'loop', segments: rect(x, 0, x + 2, 2) },
      { id: 'b', kind: 'extrude', sketch: 's', height: 5 },
      { id: 'm', kind: 'transform-face', target: 'b', faces: ['b.top', 'b.side1'], mode: 'rotate', pivot: [x, 1, 5], axis: [1, 0, 0], angle: 10 },
    ], 'm');
    strictValid(multi.brep, `multi-face rotate at x=${x}`);

    // Holed plate tilted top far from origin (plane-cylinder re-intersection)
    const holed = roundTripEval([
      { id: 's', kind: 'sketch', profile: 'loop', segments: rect(x, 0, x + 24, 24) },
      { id: 'b', kind: 'extrude', sketch: 's', height: 8 },
      { id: 'h', kind: 'hole', target: 'b', center: [x + 12, 12], radius: 3 },
      { id: 'm', kind: 'transform-face', target: 'h', faces: ['b.top'], mode: 'rotate', pivot: [x + 12, 12, 8], axis: 'y', angle: 12 },
    ], 'm');
    strictValid(holed.brep, `holed rotate at x=${x}`);
    near(massPropertiesOf(holed).volume, 24 * 24 * 8 - Math.PI * 9 * 8, `holed rotate volume at x=${x}`, 1e-4);

    // Offset-face & scale modes far from origin
    const offsetOut = roundTripEval([
      { id: 's', kind: 'sketch', profile: 'loop', segments: rect(x, 0, x + 2, 2) },
      { id: 'b', kind: 'extrude', sketch: 's', height: 5 },
      { id: 'm', kind: 'offset-face', target: 'b', face: 'b.top', distance: 1 },
    ], 'm');
    strictValid(offsetOut.brep, `offset-face at x=${x}`);
    near(massPropertiesOf(offsetOut).volume, 24, `offset-face volume at x=${x}`, 1e-9);

    const scaleOut = roundTripEval([
      { id: 's', kind: 'sketch', profile: 'loop', segments: rect(x, 0, x + 2, 2) },
      { id: 'b', kind: 'extrude', sketch: 's', height: 5 },
      { id: 'm', kind: 'scale', target: 'b', factor: 0.5, pivot: [x + 1, 1, 2.5] },
    ], 'm');
    strictValid(scaleOut.brep, `scale at x=${x}`);
    near(massPropertiesOf(scaleOut).volume, 2.5, `scale volume at x=${x}`, 1e-9);
  }

  // Rotate & all-faces rigid rotate at x = +100000 mm
  const box100k = makeTranslatedBoxBrep(2, 5, 100000);
  const rot100k = transformFaceBrep(
    box100k,
    { faces: ['b.top'], mode: 'rotate', pivot: [100001, 1, 5], axis: [0, 1, 0], angle: 15 },
    'm',
  );
  strictValid(rot100k, 'rotate at x=+100000');
  near(massPropertiesOf({ kind: 'brep', brep: rot100k }).volume, 20, 'rotate volume at x=+100000', 1e-6);

  const rigid100k = transformFaceBrep(
    box100k,
    { faces: box100k.faces.map(f => f.name), mode: 'rotate', pivot: [100001, 1, 2.5], axis: [0, 1, 0], angle: 30 },
    'm',
  );
  strictValid(rigid100k, 'all-faces rigid rotate at x=+100000');
  near(massPropertiesOf({ kind: 'brep', brep: rigid100k }).volume, 20, 'rigid rotate volume at x=+100000', 1e-6);

  // Tiny valid loop sizes far from origin (0.01x0.01x5 and 0.001x0.001x0.001)
  const tinyDoc = roundTripEval(
    translatedDocFeatures(0.01, 5, 9000, target => ({
      id: 'm',
      kind: 'transform-face',
      target,
      faces: ['b.top'],
      mode: 'translate',
      offset: [0, 0, 1],
    })),
    'm',
  );
  strictValid(tinyDoc.brep, '0.01x0.01x5 at x=9000');
  near(massPropertiesOf(tinyDoc).volume, 0.01 * 0.01 * 6, '0.01x0.01x5 volume at x=9000', 1e-9);

  const tinyRotate = roundTripEval(
    translatedDocFeatures(0.01, 5, 9000, target => ({
      id: 'm',
      kind: 'transform-face',
      target,
      faces: ['b.top'],
      mode: 'rotate',
      pivot: [9000.005, 0.005, 5],
      axis: 'y',
      angle: 15,
    })),
    'm',
  );
  strictValid(tinyRotate.brep, '0.01x0.01x5 rotate at x=9000');
  near(massPropertiesOf(tinyRotate).volume, 0.01 * 0.01 * 5, '0.01x0.01x5 rotate volume at x=9000', 1e-6);

  const micro100k = makeTranslatedBoxBrep(0.001, 0.001, 100000);
  const microEdited = transformFaceBrep(
    micro100k,
    { faces: ['b.top'], mode: 'translate', offset: [0, 0, 0.001] },
    'm',
  );
  strictValid(microEdited, '0.001x0.001x0.001 at x=+100000');
  near(massPropertiesOf({ kind: 'brep', brep: microEdited }).volume, 2e-9, '0.001x0.001x0.001 volume at x=+100000', 1e-6);
});

test('issue #1280: genuinely degenerate and inverted faces are still refused with TRANSFORM_FACE_DEGENERATE near and far from origin', () => {
  const expectDegenerate = (fn, label) => {
    assert.throws(
      fn,
      e => (e instanceof CadPartError || e instanceof Error) && /\[TRANSFORM_FACE_DEGENERATE\]/.test(e.message),
      `${label} should refuse with TRANSFORM_FACE_DEGENERATE`,
    );
  };

  for (const x of [0, 9000, -9000]) {
    const box = [
      { id: 's', kind: 'sketch', profile: 'loop', segments: rect(x, 0, x + 2, 2) },
      { id: 'b', kind: 'extrude', sketch: 's', height: 5 },
    ];
    expectDegenerate(
      () => evaluateCadPart(doc([...box, { id: 'm', kind: 'transform-face', target: 'b', faces: ['b.top'], mode: 'translate', offset: [0, 0, -6] }])),
      `inverted -6 at x=${x}`,
    );
    expectDegenerate(
      () => evaluateCadPart(doc([...box, { id: 'm', kind: 'transform-face', target: 'b', faces: ['b.top'], mode: 'translate', offset: [0, 0, -5] }])),
      `zero-height -5 at x=${x}`,
    );
    expectDegenerate(
      () => evaluateCadPart(doc([...box, { id: 'm', kind: 'transform-face', target: 'b', faces: ['b.top'], mode: 'translate', offset: [0, 0, -4.99999999] }])),
      `sub-tolerance sliver at x=${x}`,
    );
    expectDegenerate(
      () => evaluateCadPart(doc([...box, { id: 'm', kind: 'transform-face', target: 'b', faces: ['b.top'], mode: 'rotate', pivot: [x + 1, 1, 5], axis: 'y', angle: 85 }])),
      `rotated inversion at x=${x}`,
    );

    // Parallel face refusal still preserved
    assert.throws(
      () => evaluateCadPart(doc([...box, { id: 'm', kind: 'transform-face', target: 'b', faces: ['b.top'], mode: 'rotate', pivot: [x + 1, 1, 5], axis: 'y', angle: 90 }])),
      e => e instanceof CadPartError && /\[TRANSFORM_FACE_PARALLEL\]/.test(e.message),
      `90 deg parallel rotation at x=${x}`,
    );

    // Diamond face inversion without edge collapse & collapsed diamond
    const diamond = [
      {
        id: 's',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [x, 0] },
          { kind: 'line', start: [x + 2, -0.5] },
          { kind: 'line', start: [x + 4, 0] },
          { kind: 'line', start: [x + 2, 0.5] },
        ],
      },
      { id: 'b', kind: 'extrude', sketch: 's', height: 5 },
    ];
    expectDegenerate(
      () => evaluateCadPart(doc([...diamond, { id: 'm', kind: 'transform-face', target: 'b', faces: ['b.side0', 'b.side1'], mode: 'translate', offset: [0, 1.0, 0] }])),
      `diamond collapsed at x=${x}`,
    );
    expectDegenerate(
      () => evaluateCadPart(doc([...diamond, { id: 'm', kind: 'transform-face', target: 'b', faces: ['b.side0', 'b.side1'], mode: 'translate', offset: [0, 1.5, 0] }])),
      `diamond inverted loop at x=${x}`,
    );
  }

  // Far-origin (+100000 mm) degenerate and collapsed loop controls (including collinear-edge face with no collapsed edges)
  const box100k = makeTranslatedBoxBrep(2, 5, 100000);
  expectDegenerate(
    () => transformFaceBrep(box100k, { faces: ['b.top'], mode: 'translate', offset: [0, 0, -6] }, 'm'),
    'direct inverted -6 at x=+100000',
  );
  expectDegenerate(
    () => transformFaceBrep(box100k, { faces: ['b.top'], mode: 'translate', offset: [0, 0, -5] }, 'm'),
    'direct zero-height -5 at x=+100000',
  );

  for (const x of [0, 100000]) {
    const tet = makeSlantedPrismBrep(x, 1);
    strictValid(tet, `tet at x=${x}`);
    expectDegenerate(
      () => transformFaceBrep(tet, { faces: ['p.base'], mode: 'translate', offset: [0, 0, 1 - 1e-8] }, 'm'),
      `tet collapsed face (all edges >= 1 mm) at x=${x}`,
    );
    expectDegenerate(
      () => transformFaceBrep(tet, { faces: ['p.base'], mode: 'translate', offset: [0, 0, 1.5] }, 'm'),
      `tet inverted face at x=${x}`,
    );
  }
});
