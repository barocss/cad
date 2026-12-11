import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrepError,
  CadPartError,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStep,
  importStep,
  loftSolid,
  massPropertiesOf,
  projectBrepHiddenLines,
} from '../dist/index.js';

const D = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

const circleLoop = (cx, cy, r) => [
  { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
  { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: 'ccw' },
];

const rectLoop = (x0, y0, x1, y1) => [
  { kind: 'line', start: [x0, y0] },
  { kind: 'line', start: [x1, y0] },
  { kind: 'line', start: [x1, y1] },
  { kind: 'line', start: [x0, y1] },
];

const refused = (doc, category, pattern) => {
  assert.throws(
    () => evaluateCadPart(doc),
    err => {
      assert.ok(err instanceof CadPartError, `expected CadPartError, got ${err}`);
      assert.equal(err.details.category, category, `unexpected error category: ${err.message}`);
      if (pattern) assert.match(err.message, pattern);
      return true;
    },
  );
};

const assertRoundtripAndHlr = (label, output, { expectHiddenPattern, expectedVolume, relTol = 1e-4 }) => {
  const report = checkBrep(output.brep, { strict: true });
  assert.equal(report.valid, true, `${label}: strict B-rep issues: ${report.issues.join('; ')}`);

  const volClosed = massPropertiesOf(output, 1).volume;
  const volQuad = brepMassProperties(output.brep, 1, { segmentsPerQuarter: 24 }).volume;
  assert.ok(
    Math.abs(volClosed - expectedVolume) <= relTol * expectedVolume,
    `${label}: closed-form/loft volume ${volClosed} != expected ${expectedVolume}`,
  );
  assert.ok(
    Math.abs(volQuad - expectedVolume) <= Math.max(relTol, 2e-3) * expectedVolume,
    `${label}: B-rep quadrature volume ${volQuad} != expected ${expectedVolume}`,
  );

  // STEP export + import round-trip
  const stepText = exportStep(output, { name: label });
  assert.match(stepText, /MANIFOLD_SOLID_BREP/);
  const back = importStep(stepText);
  const backReport = checkBrep(back, { strict: true });
  assert.equal(backReport.valid, true, `${label}: STEP roundtrip issues: ${backReport.issues.join('; ')}`);
  assert.equal(back.faces.length, output.brep.faces.length, `${label}: STEP face count mismatch`);
  assert.deepEqual(
    back.faces.map(f => f.name).sort(),
    output.brep.faces.map(f => f.name).sort(),
    `${label}: STEP face names mismatch`,
  );
  const backVol = brepMassProperties(back, 1, { segmentsPerQuarter: 24 }).volume;
  assert.ok(
    Math.abs(backVol - volQuad) <= 1e-6 * volQuad,
    `${label}: STEP roundtrip volume ${backVol} != ${volQuad}`,
  );

  // 2D HLR projection must include hidden bore lines from side view
  const hlr = projectBrepHiddenLines([output.brep], { toward: [0, -1, 0], up: [0, 0, 1] }, { segmentsPerQuarter: 16 });
  const hiddenBoreEdges = hlr.edges.filter(e => expectHiddenPattern.test(e.name) && e.pieces.some(p => !p.visible));
  assert.ok(hiddenBoreEdges.length > 0, `${label}: expected hidden 2D HLR lines matching ${expectHiddenPattern}`);
};

test('sweep: hollow circular pipe elbow (straight + bend + straight) has exact topology, volume, STEP roundtrip, and HLR hidden bore lines', () => {
  const R = 12, r = 8;
  const s0 = 25, bendR = 30, bendA = 90, s1 = 25;
  const out = evaluateCadPart(D([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R, holes: [circleLoop(0, 0, r)] },
    {
      id: 'pipe',
      kind: 'sweep',
      sketch: 'sk',
      path: [
        { kind: 'straight', length: s0 },
        { kind: 'bend', radius: bendR, angle: bendA, toward: 'x' },
        { kind: 'straight', length: s1 },
      ],
    },
  ])).outputs[0];

  // Glued 3-piece hollow pipe: no internal seam caps left; 2 caps with 1 inner loop each + 3*2 outer + 3*2 bore faces = 14 faces.
  assert.ok(out.brep.faces.some(f => f.name === 'pipe.s0.bottom'));
  assert.ok(out.brep.faces.some(f => f.name === 'pipe.s2.top'));
  assert.ok(!out.brep.faces.some(f => f.name === 'pipe.s0.top' || f.name === 'pipe.s1.start' || f.name === 'pipe.s1.end'));
  const boreFaces = out.brep.faces.filter(f => f.name?.includes('.hole0.'));
  assert.ok(boreFaces.length >= 3, 'expected glued straight + bend bore faces named pipe.s*.hole0.*');
  const capsWithHoles = out.brep.faces.filter(f => f.loops.length === 2);
  assert.equal(capsWithHoles.length, 2, 'start and end annular caps must each carry outer + inner loops');

  const expectedVolume = Math.PI * (R * R - r * r) * (s0 + bendR * (bendA * Math.PI / 180) + s1);
  assertRoundtripAndHlr('hollow-pipe-elbow', out, {
    expectHiddenPattern: /hole0|s0\.bottom\|pipe\.s0\.hole0|s1\.hole0/,
    expectedVolume,
  });
});

test('sweep: hollow rectangular duct elbow and multi-hole duct with sideTags', () => {
  // Single hollow rectangular duct elbow
  const out = evaluateCadPart(D([
    {
      id: 'duct_sk',
      kind: 'sketch',
      profile: 'loop',
      segments: rectLoop(-20, -10, 20, 10),
      holes: [rectLoop(-16, -6, 16, 6)],
    },
    {
      id: 'duct',
      kind: 'sweep',
      sketch: 'duct_sk',
      path: [
        { kind: 'straight', length: 30 },
        { kind: 'bend', radius: 35, angle: 90, toward: 'x' },
        { kind: 'straight', length: 30 },
      ],
    },
  ])).outputs[0];

  const area = 40 * 20 - 32 * 12;
  const pathLen = 30 + 35 * (Math.PI / 2) + 30;
  assertRoundtripAndHlr('hollow-duct-elbow', out, {
    expectHiddenPattern: /hole0/,
    expectedVolume: area * pathLen,
    relTol: 1e-6,
  });

  // Multi-hole + explicit sideTags preserved on straight and bend faces
  const tagged = evaluateCadPart(D([
    {
      id: 'sk2',
      kind: 'sketch',
      profile: 'loop',
      segments: rectLoop(-25, -10, 25, 10),
      holes: [rectLoop(-19, -5, -5, 5), rectLoop(5, -5, 19, 5)],
      sideTags: {
        outer: ['bot', 'right', 'top', 'left'],
        holes: [
          ['b0_0', 'b0_1', 'b0_2', 'b0_3'],
          ['b1_0', 'b1_1', 'b1_2', 'b1_3'],
        ],
      },
    },
    {
      id: 'w2',
      kind: 'sweep',
      sketch: 'sk2',
      path: [
        { kind: 'straight', length: 20 },
        { kind: 'bend', radius: 40, angle: 60, toward: 'y' },
      ],
    },
  ])).outputs[0];

  assert.equal(checkBrep(tagged.brep, { strict: true }).valid, true);
  assert.ok(tagged.brep.faces.some(f => f.name === 'w2.s0.side[b0_0]'));
  assert.ok(tagged.brep.faces.some(f => f.name === 'w2.s1.side[b1_2]'));
  const expectedMultiVol = (50 * 20 - 2 * (14 * 10)) * (20 + 40 * (Math.PI / 3));
  assert.ok(Math.abs(massPropertiesOf(tagged, 1).volume - expectedMultiVol) < 1e-4);
});

test('loft: ruled hollow rectangular duct reducer has exact frustum volume, strict B-rep, STEP roundtrip, and HLR hidden bore lines', () => {
  const out = evaluateCadPart(D([
    { id: 'base', kind: 'sketch', profile: 'loop', segments: rectLoop(-20, -15, 20, 15), holes: [rectLoop(-14, -9, 14, 9)] },
    { id: 'top', kind: 'sketch', profile: 'loop', segments: rectLoop(-12, -8, 12, 8), holes: [rectLoop(-7, -4, 7, 4)] },
    {
      id: 'reducer',
      kind: 'loft',
      sections: [{ sketch: 'base', z: 0 }, { sketch: 'top', z: 50 }],
    },
  ])).outputs[0];

  // Exact rectangular frustum: (H/6)*(2*a0*b0 + a0*b1 + a1*b0 + 2*a1*b1)
  const vOuter = (50 / 6) * (2 * 40 * 30 + 40 * 16 + 24 * 30 + 2 * 24 * 16);
  const vInner = (50 / 6) * (2 * 28 * 18 + 28 * 8 + 14 * 18 + 2 * 14 * 8);
  const expectedVolume = vOuter - vInner; // 23500 mm^3 exactly

  assert.equal(out.brep.faces.filter(f => f.loops.length === 2).length, 2);
  assertRoundtripAndHlr('hollow-rect-reducer', out, {
    expectHiddenPattern: /hole0/,
    expectedVolume,
    relTol: 1e-6,
  });
});

test('loft: ruled & smooth hollow circular pipe reducers, mixed square-to-round reducer, and multi-hole tagged loft', () => {
  // Ruled circular pipe reducer
  const ruledPipe = evaluateCadPart(D([
    { id: 's0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20, holes: [circleLoop(0, 0, 12)] },
    { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12, holes: [circleLoop(0, 0, 6)] },
    { id: 'pipe_red', kind: 'loft', sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 40 }] },
  ])).outputs[0];

  const ruledExpected = Math.PI * (40 / 3) * ((20 ** 2 + 20 * 12 + 12 ** 2) - (12 ** 2 + 12 * 6 + 6 ** 2));
  assertRoundtripAndHlr('ruled-circular-pipe-reducer', ruledPipe, {
    expectHiddenPattern: /hole0/,
    expectedVolume: ruledExpected,
    relTol: 5e-4,
  });

  // Smooth multi-section hollow circular trumpet/reducer (4 stations)
  const smoothPipe = evaluateCadPart(D([
    { id: 's0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 24, holes: [circleLoop(0, 0, 16)] },
    { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 19, holes: [circleLoop(0, 0, 12)] },
    { id: 's2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 14, holes: [circleLoop(0, 0, 8)] },
    { id: 's3', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 11, holes: [circleLoop(0, 0, 6)] },
    {
      id: 'smooth_red',
      kind: 'loft',
      smooth: true,
      sections: [
        { sketch: 's0', z: 0 },
        { sketch: 's1', z: 20 },
        { sketch: 's2', z: 45 },
        { sketch: 's3', z: 70 },
      ],
    },
  ])).outputs[0];

  const smoothReport = checkBrep(smoothPipe.brep, { strict: true });
  assert.equal(smoothReport.valid, true, smoothReport.issues.join('; '));
  const smoothVolClosed = massPropertiesOf(smoothPipe, 1).volume;
  const smoothVolBrep = brepMassProperties(smoothPipe.brep, 1, { segmentsPerQuarter: 24 }).volume;
  assert.ok(Math.abs(smoothVolClosed - smoothVolBrep) <= 2e-3 * smoothVolClosed, `smooth vol ${smoothVolClosed} vs ${smoothVolBrep}`);
  const smoothBack = importStep(exportStep(smoothPipe, { name: 'smooth-hollow-pipe' }));
  assert.equal(checkBrep(smoothBack, { strict: true }).valid, true);
  assert.equal(smoothBack.faces.length, smoothPipe.brep.faces.length);

  // Mixed square-to-circle reducer with circular bore + sideTags
  const sqToRound = evaluateCadPart(D([
    {
      id: 'sq',
      kind: 'sketch',
      profile: 'loop',
      segments: rectLoop(-20, -20, 20, 20),
      holes: [circleLoop(0, 0, 8)],
      sideTags: { outer: ['s0', 's1', 's2', 's3'], holes: [['h0', 'h1']] },
    },
    {
      id: 'circ',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 14,
      holes: [circleLoop(0, 0, 5)],
    },
    { id: 'mixed', kind: 'loft', sections: [{ sketch: 'sq', z: 0 }, { sketch: 'circ', z: 35 }] },
  ])).outputs[0];

  assert.equal(checkBrep(sqToRound.brep, { strict: true }).valid, true);
  assert.ok(sqToRound.brep.faces.some(f => f.name?.includes('mixed.side[h0]')));
  const sqVolClosed = massPropertiesOf(sqToRound, 1).volume;
  const sqVolBrep = brepMassProperties(sqToRound.brep, 1, { segmentsPerQuarter: 24 }).volume;
  assert.ok(Math.abs(sqVolClosed - sqVolBrep) <= 2e-3 * sqVolClosed, `mixed vol ${sqVolClosed} vs ${sqVolBrep}`);

  // Single-segment full circles (n=1 authored segment) for outer & inner
  const oneSegRing = (cx, cy, r) => [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }];
  const eccentricSweep = evaluateCadPart(D([
    {
      id: 'ecc',
      kind: 'sketch',
      profile: 'loop',
      segments: oneSegRing(0, 0, 18),
      holes: [oneSegRing(-5, 0, 4)],
    },
    {
      id: 'pipe_ecc',
      kind: 'sweep',
      sketch: 'ecc',
      path: [
        { kind: 'straight', length: 20 },
        { kind: 'bend', radius: 40, angle: 90, toward: 'x' },
        { kind: 'straight', length: 20 },
      ],
    },
  ])).outputs[0];
  // Centroid of outer is (0,0), hole center is at (-5,0) -> distance to bend axis at x=+40 is 40 - (-5) = 45.
  const aOuter = Math.PI * 18 * 18, aHole = Math.PI * 4 * 4, halfPi = Math.PI / 2;
  const expectedEccVol = aOuter * (40 + 40 * halfPi) - aHole * (40 + 45 * halfPi);
  assertRoundtripAndHlr('eccentric-bore-pipe-elbow', eccentricSweep, {
    expectHiddenPattern: /hole0/,
    expectedVolume: expectedEccVol,
  });
});

test('deterministic refusals for invalid holed sweep and loft inputs', () => {
  // 1. Mismatched hole counts across loft sections
  refused(D([
    { id: 'a', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15, holes: [circleLoop(0, 0, 5)] },
    { id: 'b', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
    { id: 'l', kind: 'loft', sections: [{ sketch: 'a', z: 0 }, { sketch: 'b', z: 20 }] },
  ]), 'INPUT', /hole/);

  refused(D([
    { id: 'a', kind: 'sketch', profile: 'loop', segments: rectLoop(-20, -10, 20, 10), holes: [rectLoop(-15, -5, -5, 5)] },
    { id: 'b', kind: 'sketch', profile: 'loop', segments: rectLoop(-20, -10, 20, 10), holes: [rectLoop(-15, -5, -5, 5), rectLoop(5, -5, 15, 5)] },
    { id: 'l', kind: 'loft', sections: [{ sketch: 'a', z: 0 }, { sketch: 'b', z: 20 }] },
  ]), 'INPUT', /hole/);

  // 2. Hole crossing or touching outer boundary (sweep and loft)
  refused(D([
    { id: 's', kind: 'sketch', profile: 'loop', segments: rectLoop(-10, -10, 10, 10), holes: [rectLoop(0, -4, 14, 4)] },
    { id: 'w', kind: 'sweep', sketch: 's', path: [{ kind: 'straight', length: 20 }] },
  ]), 'GEOMETRY', /cross|touch|inside/i);

  refused(D([
    { id: 's', kind: 'sketch', profile: 'loop', segments: rectLoop(-10, -10, 10, 10), holes: [circleLoop(0, 0, 10)] },
    { id: 'w', kind: 'sweep', sketch: 's', path: [{ kind: 'straight', length: 20 }] },
  ]), 'GEOMETRY', /touch|cross|inside/i);

  // 3. Nested holes (outer -> hole -> nested island) now sweep cleanly into coaxial manifold solids
  {
    const nested = evaluateCadPart(D([
      { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20, holes: [circleLoop(0, 0, 12), circleLoop(0, 0, 5)] },
      { id: 'w', kind: 'sweep', sketch: 's', path: [{ kind: 'straight', length: 15 }, { kind: 'bend', radius: 30, angle: 90, toward: 'x' }] },
    ])).outputs[0];
    const chk = checkBrep(nested.brep, { strict: true });
    assert.equal(chk.valid, true, chk.issues.join('; '));
    assert.equal(nested.brep.bodies.length, 2, 'expected outer pipe + inner coaxial island solid');
    const pathLen = 15 + 30 * (Math.PI / 2);
    const expectedVol = Math.PI * (20 * 20 - 12 * 12 + 5 * 5) * pathLen;
    const gotVol = massPropertiesOf(nested).volume;
    assert.ok(Math.abs(gotVol - expectedVol) / expectedVol < 1e-6, `expected ${expectedVol}, got ${gotVol}`);
  }

  // 4. Holes colliding / swapping between loft sections (each endpoint valid, crosses at z = 10)
  refused(D([
    { id: 's0', kind: 'sketch', profile: 'loop', segments: rectLoop(-20, -10, 20, 10), holes: [rectLoop(-14, -4, -4, 4), rectLoop(4, -4, 14, 4)] },
    { id: 's1', kind: 'sketch', profile: 'loop', segments: rectLoop(-20, -10, 20, 10), holes: [rectLoop(4, -4, 14, 4), rectLoop(-14, -4, -4, 4)] },
    { id: 'l', kind: 'loft', sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 20 }] },
  ]), 'GEOMETRY', /intersect|between sections/i);

  // 5. Self-intersecting hole loop (bowtie)
  refused(D([
    {
      id: 's0',
      kind: 'sketch',
      profile: 'loop',
      segments: rectLoop(-20, -20, 20, 20),
      holes: [[
        { kind: 'line', start: [-5, -5] },
        { kind: 'line', start: [5, 5] },
        { kind: 'line', start: [5, -5] },
        { kind: 'line', start: [-5, 5] },
      ]],
    },
    { id: 's1', kind: 'sketch', profile: 'loop', segments: rectLoop(-15, -15, 15, 15), holes: [rectLoop(-4, -4, 4, 4)] },
    { id: 'l', kind: 'loft', sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 20 }] },
  ]), 'GEOMETRY', /self-intersect|crosses itself|area/i);

  // 5b. Smooth multi-section loft where holes collide between sections
  refused(D([
    { id: 's0', kind: 'sketch', profile: 'loop', segments: rectLoop(-25, -12, 25, 12), holes: [circleLoop(-14, 0, 4), circleLoop(14, 0, 4)] },
    { id: 's1', kind: 'sketch', profile: 'loop', segments: rectLoop(-25, -12, 25, 12), holes: [circleLoop(-12, 0, 4), circleLoop(12, 0, 4)] },
    { id: 's2', kind: 'sketch', profile: 'loop', segments: rectLoop(-25, -12, 25, 12), holes: [circleLoop(14, 0, 4), circleLoop(-14, 0, 4)] },
    { id: 'l', kind: 'loft', smooth: true, sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 15 }, { sketch: 's2', z: 30 }] },
  ]), 'GEOMETRY', /intersect|between sections/i);

  // 6. Sweep bend crossing axis
  refused(D([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15, holes: [circleLoop(0, 0, 5)] },
    { id: 'w', kind: 'sweep', sketch: 's', path: [{ kind: 'bend', radius: 10, angle: 90, toward: 'x' }] },
  ]), 'PARAMETER', /axis/);

  // 7. Shell of holed circular sweep now succeeds cleanly with exact volume
  {
    const shelled = evaluateCadPart(D([
      { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12, holes: [circleLoop(0, 0, 6)] },
      { id: 'w', kind: 'sweep', sketch: 's', path: [{ kind: 'straight', length: 20 }] },
      { id: 'sh', kind: 'shell', target: 'w', thickness: 1 },
    ])).outputs.at(-1);
    const chk = checkBrep(shelled.brep, { strict: true });
    assert.equal(chk.valid, true, chk.issues.join('; '));
    const expectedVol = Math.PI * (12 ** 2 - 6 ** 2) * 20 - Math.PI * (11 ** 2 - 7 ** 2) * 18;
    const gotVol = massPropertiesOf(shelled).volume;
    assert.ok(Math.abs(gotVol - expectedVol) / expectedVol < 1e-12, `expected ${expectedVol}, got ${gotVol}`);
  }

  // 8. Disjoint regions still refused with CAPABILITY
  refused(D([
    { id: 's', kind: 'sketch', profile: 'loop', segments: rectLoop(0, 0, 10, 10), regions: [rectLoop(20, 0, 30, 10)] },
    { id: 'l', kind: 'loft', sections: [{ sketch: 's', z: 0 }, { sketch: 's', z: 20 }] },
  ]), 'CAPABILITY', /regions/);

  // 9. Direct loftSolid refuses guides / non-parallel frames with holes
  assert.throws(
    () => loftSolid({
      id: 'g',
      name: 'g',
      sections: [
        { profile: rectLoop(-10, -10, 10, 10), holes: [circleLoop(0, 0, 3)], z: 0 },
        { profile: rectLoop(-8, -8, 8, 8), holes: [circleLoop(0, 0, 2)], z: 20 },
      ],
      guide: { kind: 'nurbs', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[-10, -10, 0], [-8, -8, 20]] },
    }),
    err => err instanceof BrepError,
  );
});
