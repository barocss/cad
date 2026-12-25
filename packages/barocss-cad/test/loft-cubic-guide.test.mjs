import test from 'node:test';
import assert from 'node:assert/strict';
import { loftSolid, BrepError, checkBrep, evaluateCurve, evaluateSurface, evaluateCadPart, reevaluate, outputOf, massPropertiesOf, saveCadPart, loadCadPart, CadPartError } from '../dist/index.js';

// Independent oracle fixed before this file: work/CG1cubic-oracle.json. No runtime values define expectations.
const EPS = 1e-9;
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) <= EPS, `${actual} != ${expected}`);
const vector = (actual, expected) => { assert.equal(actual.length, expected.length); expected.forEach((v, i) => close(actual[i], v)); };
const flat = z => ({ origin: [0, 0, z], xAxis: [1, 0, 0], yAxis: [0, 1, 0] });
const circle = radius => [{ kind: 'arc', start: [radius, 0], center: [0, 0], direction: 'ccw' }];
const guide = () => ({ kind: 'cubic-bezier', controlPoints: [[1, 0, 0], [4, 0, 1], [2, 0, 2], [4, 0, 3]] });
const conicInput = (g = guide()) => ({ id: 'L', name: 'L', sections: [{ frame: flat(0), profile: circle(1) }, { frame: flat(3), profile: circle(4) }], guide: g });
const offset = t => 3 * t * (1 - t) ** 2 * 2 - 3 * t ** 2 * (1 - t);
const found = (items, predicate) => { const result = items.find(predicate); assert.ok(result); return result; };
function valid(brep, sideCount = 4) {
  const report = checkBrep(brep);
  assert.equal(report.valid, true, JSON.stringify(report.issues));
  assert.equal(brep.bodies.length, 1); assert.equal(brep.bodies[0].kind, 'solid');
  assert.equal(brep.shells.length, 1); assert.equal(brep.shells[0].closed, true);
  assert.deepEqual(brep.faces.map(f => f.name).sort(), ['L.bottom', ...Array.from({ length: sideCount }, (_, i) => `L.side${i}`), 'L.top'].sort());
}
function massOracle(m, density) {
  // A=pi*(1+3t)^2, c=(6t-15t^2+9t^3,0,3t). Hand-integrated raw moments and centralisation.
  const mass = 21 * Math.PI * density / 1000;
  close(m.volume, 21 * Math.PI); close(m.mass, mass); vector(m.centroid, [11 / 140, 0, 57 / 28]);
  const expected = [[2323 / 784, 0, 759 / 3920], [0, 29937 / 9800, 0], [759 / 3920, 0, 97279 / 19600]];
  assert.equal(m.inertia.length, 3);
  expected.forEach((row, i) => vector(m.inertia[i], row.map(v => v * mass)));
  assert.equal(m.method, 'quadrature');
}

test('cubic guide: tapered circle has authored seam, exact section surfaces and independent full mass tensor', () => {
  const input = conicInput(), before = structuredClone(input), { brep, mass } = loftSolid(input);
  valid(brep); massOracle(mass(1), 1); massOracle(mass(2.7), 2.7);
  const seam = found(brep.edges, e => e.id === 'l0_0').curve;
  assert.equal(seam.degree, 3); assert.deepEqual(seam.knots, [0, 0, 0, 0, 1, 1, 1, 1]);
  assert.deepEqual(seam.controlPoints, input.guide.controlPoints); assert.deepEqual(seam.weights, [1, 1, 1, 1]);
  const side = found(brep.faces, f => f.name === 'L.side0').surface; assert.equal(side.degreeV, 3);
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    const r = 1 + 3 * t, x = offset(t);
    vector(evaluateCurve(seam, t), [r + x, 0, 3 * t]);
    vector(evaluateSurface(side, 0, t), [r + x, 0, 3 * t]);
    vector(evaluateSurface(side, 0.5, t), [r / Math.SQRT2 + x, r / Math.SQRT2, 3 * t]);
  }
  for (const [name, z] of [['L.bottom', 0], ['L.top', 3]]) {
    const cap = found(brep.faces, f => f.name === name);
    for (const p of cap.surface.controlPoints.flat()) close(p[2], z);
  }
  assert.deepEqual(input, before);
});

const stadium = () => [
  { kind: 'line', start: [-2, -1] }, { kind: 'arc', start: [2, -1], center: [2, 0], direction: 'ccw' },
  { kind: 'line', start: [2, 1] }, { kind: 'arc', start: [-2, 1], center: [-2, 0], direction: 'ccw' },
];
test('cubic guide: mixed profile retains its first authored seam and the same transverse Bernstein displacement', () => {
  const p = stadium(), g = { kind: 'cubic-bezier', controlPoints: [[-2, -1, 0], [0, -1, 1], [-3, -1, 2], [-2, -1, 3]] };
  const input = { id: 'L', name: 'L', sections: [{ frame: flat(0), profile: p }, { frame: flat(3), profile: p }], guide: g };
  const before = structuredClone(input), { brep, mass } = loftSolid(input); valid(brep, 6);
  const seam = found(brep.edges, e => e.id === 'l0_0').curve;
  assert.equal(seam.degree, 3); assert.deepEqual(seam.controlPoints, g.controlPoints);
  const side = found(brep.faces, f => f.name === 'L.side0').surface;
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    vector(evaluateCurve(seam, t), [-2 + offset(t), -1, 3 * t]);
    vector(evaluateSurface(side, 0.25, t), [-1 + offset(t), -1, 3 * t]);
  }
  const m = mass(1); close(m.volume, 3 * (8 + Math.PI)); vector(m.centroid, [1 / 4, 0, 1.5]);
  assert.deepEqual(input, before);
});

test('cubic guide: exact endpoint, normal-fraction and explicit control encoding refusals preserve inputs', () => {
  const refused = (g, detail) => {
    const input = conicInput(g), before = structuredClone(input);
    assert.throws(() => loftSolid(input), e => e instanceof BrepError && e.code === 'INPUT' && e.message === `B-rep: loft: cubic guide ${detail}`);
    assert.deepEqual(input, before);
  };
  for (const i of [1, 2]) {
    const g = guide(); g.controlPoints[i][2] += 0.25;
    refused(g, `control ${i} must lie exactly on the cap fraction ${i}/3 plane`);
  }
  for (const i of [0, 3]) { const g = guide(); g.controlPoints[i][0] += 0.25; refused(g, 'endpoints must exactly match the two cap +X seams'); }
  const short = guide(); short.controlPoints.pop(); refused(short, 'needs exactly four world control points');
  const nonfinite = guide(); nonfinite.controlPoints[1][0] = NaN; refused(nonfinite, 'needs finite three-component points within the existing coordinate range');
  const sparse = guide(); delete sparse.controlPoints[1]; refused(sparse, 'needs finite three-component points within the existing coordinate range');
  refused({ ...guide(), weights: [1, 1, 1, 1] }, 'needs exactly kind cubic-bezier and controlPoints');
});

test('cubic guide: original JSON survives save/read and a refused reevaluation preserves the accepted snapshot', () => {
  const doc = { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 'a', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 1 },
    { id: 'b', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4 },
    { id: 'L', kind: 'loft', sections: [{ sketch: 'a', frame: flat(0) }, { sketch: 'b', frame: flat(3) }], guide: guide() },
  ] };
  const before = structuredClone(doc), snapshot = evaluateCadPart(doc), output = outputOf(snapshot, 'L'); valid(output.brep);
  massOracle(massPropertiesOf(output, 1), 1);
  const direct = loftSolid(conicInput()); assert.deepEqual(output.brep, direct.brep);
  const text = saveCadPart(snapshot); assert.deepEqual(JSON.parse(text), doc);
  const loaded = outputOf(loadCadPart(text), 'L'); assert.deepEqual(loaded.brep, output.brep); massOracle(massPropertiesOf(loaded, 1), 1);
  const oldBrep = structuredClone(output.brep), bad = structuredClone(doc); bad.features[2].guide.controlPoints[1][2] = 1.25;
  const badBefore = structuredClone(bad);
  assert.throws(() => reevaluate(snapshot, { document: bad }), e => e instanceof CadPartError && e.code === 'GEOMETRY' && e.details.category === 'GEOMETRY' && e.feature === 'L');
  assert.deepEqual(bad, badBefore); assert.deepEqual(doc, before); assert.equal(saveCadPart(snapshot), text);
  assert.deepEqual(outputOf(snapshot, 'L').brep, oldBrep); massOracle(massPropertiesOf(outputOf(snapshot, 'L'), 1), 1);
  // No smooth, multiple rails, unrestricted normal displacement or general surface accuracy claim.
});

test('cubic guide: IEEE-754 non-dyadic cap fractions h/3 and 2h/3 pass strict checkBrep while off-plane controls still refuse (#5469)', () => {
  // 1. h = 20 with exact 20/3 and 40/3 on tapered circle (curved-loft)
  const h20Circle = loftSolid({
    id: 'L20',
    name: 'L20',
    sections: [
      { frame: flat(0), profile: circle(2) },
      { frame: flat(20), profile: circle(5) },
    ],
    guide: {
      kind: 'cubic-bezier',
      controlPoints: [[2, 0, 0], [6, 1, 20 / 3], [3, -1, 40 / 3], [5, 0, 20]],
    },
  });
  const chk20 = checkBrep(h20Circle.brep, { strict: true });
  assert.equal(chk20.valid, true, JSON.stringify(chk20.issues));
  const expectedVol20 = (Math.PI * 20 / 3) * (4 + 10 + 25);
  assert.ok(Math.abs(h20Circle.mass(1).volume - expectedVol20) <= 1e-6);

  // 2. h = 10 with exact 10/3 and 20/3 on tapered circle (curved-loft)
  const h10Circle = loftSolid({
    id: 'L10',
    name: 'L10',
    sections: [
      { frame: flat(0), profile: circle(1.5) },
      { frame: flat(10), profile: circle(3.5) },
    ],
    guide: {
      kind: 'cubic-bezier',
      controlPoints: [[1.5, 0, 0], [4, 0.5, 10 / 3], [2.5, -0.5, 20 / 3], [3.5, 0, 10]],
    },
  });
  const chk10 = checkBrep(h10Circle.brep, { strict: true });
  assert.equal(chk10.valid, true, JSON.stringify(chk10.issues));
  const expectedVol10 = (Math.PI * 10 / 3) * (2.25 + 5.25 + 12.25);
  assert.ok(Math.abs(h10Circle.mass(1).volume - expectedVol10) <= 1e-6);

  // 3. h = 20 with exact 20/3 and 40/3 on mixed line+arc profile (framed-mixed-loft)
  const p = stadium();
  const h20Mixed = loftSolid({
    id: 'LM20',
    name: 'LM20',
    sections: [
      { frame: flat(0), profile: p },
      { frame: flat(20), profile: p },
    ],
    guide: {
      kind: 'cubic-bezier',
      controlPoints: [[-2, -1, 0], [0, -1, 20 / 3], [-3, -1, 40 / 3], [-2, -1, 20]],
    },
  });
  const chkM20 = checkBrep(h20Mixed.brep, { strict: true });
  assert.equal(chkM20.valid, true, JSON.stringify(chkM20.issues));
  assert.ok(Math.abs(h20Mixed.mass(1).volume - 20 * (8 + Math.PI)) <= 1e-6);

  // 4. Tilted off-origin frame (normal = [-0.8, 0, 0.6], height = 20) with h/3 and 2h/3
  const xAxis = [0.6, 0, 0.8];
  const yAxis = [0, 1, 0];
  const nAxis = [-0.8, 0, 0.6];
  const o0 = [5, -3, 2];
  const o1 = [o0[0] + 20 * nAxis[0], o0[1] + 20 * nAxis[1], o0[2] + 20 * nAxis[2]];
  const ptOn = (origin, u, v) => [
    origin[0] + u * xAxis[0] + v * yAxis[0],
    origin[1] + u * xAxis[1] + v * yAxis[1],
    origin[2] + u * xAxis[2] + v * yAxis[2],
  ];
  const s0 = ptOn(o0, 2, 0);
  const s1 = ptOn(o1, 4, 0);
  const c1 = [
    s0[0] + (s1[0] - s0[0]) * (1 / 3) + 1.5 * xAxis[0],
    s0[1] + (s1[1] - s0[1]) * (1 / 3) + 1.5 * xAxis[1],
    s0[2] + (s1[2] - s0[2]) * (1 / 3) + 1.5 * xAxis[2],
  ];
  const c2 = [
    s0[0] + (s1[0] - s0[0]) * (2 / 3) - 1.0 * yAxis[0],
    s0[1] + (s1[1] - s0[1]) * (2 / 3) - 1.0 * yAxis[1],
    s0[2] + (s1[2] - s0[2]) * (2 / 3) - 1.0 * yAxis[2],
  ];
  const tilted = loftSolid({
    id: 'LT20',
    name: 'LT20',
    sections: [
      { frame: { origin: o0, xAxis, yAxis }, profile: circle(2) },
      { frame: { origin: o1, xAxis, yAxis }, profile: circle(4) },
    ],
    guide: { kind: 'cubic-bezier', controlPoints: [s0, c1, c2, s1] },
  });
  const chkTilted = checkBrep(tilted.brep, { strict: true });
  assert.equal(chkTilted.valid, true, JSON.stringify(chkTilted.issues));
  const expectedVolTilted = (Math.PI * 20 / 3) * (4 + 8 + 16);
  assert.ok(Math.abs(tilted.mass(1).volume - expectedVolTilted) <= 1e-6);

  // 5. Genuinely off-plane control point (+0.1 mm) must still be refused
  assert.throws(
    () =>
      loftSolid({
        id: 'L20_bad1',
        name: 'L20_bad1',
        sections: [
          { frame: flat(0), profile: circle(2) },
          { frame: flat(20), profile: circle(5) },
        ],
        guide: {
          kind: 'cubic-bezier',
          controlPoints: [[2, 0, 0], [6, 0, 20 / 3 + 0.1], [3, 0, 40 / 3], [5, 0, 20]],
        },
      }),
    (e) =>
      e instanceof BrepError &&
      e.code === 'INPUT' &&
      e.message === 'B-rep: loft: cubic guide control 1 must lie exactly on the cap fraction 1/3 plane',
  );
  assert.throws(
    () =>
      loftSolid({
        id: 'L20_bad2',
        name: 'L20_bad2',
        sections: [
          { frame: flat(0), profile: circle(2) },
          { frame: flat(20), profile: circle(5) },
        ],
        guide: {
          kind: 'cubic-bezier',
          controlPoints: [[2, 0, 0], [6, 0, 20 / 3], [3, 0, 40 / 3 - 0.1], [5, 0, 20]],
        },
      }),
    (e) =>
      e instanceof BrepError &&
      e.code === 'INPUT' &&
      e.message === 'B-rep: loft: cubic guide control 2 must lie exactly on the cap fraction 2/3 plane',
  );
});
