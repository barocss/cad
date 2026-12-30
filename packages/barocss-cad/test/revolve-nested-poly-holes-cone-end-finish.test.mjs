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
  massPropertiesOf,
  outputOf,
  revolveMassProperties,
  revolveProfile,
} from '../dist/index.js';

const D = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

const rect = (r0, h0, r1, h1) => [
  { kind: 'line', start: [r0, h0] },
  { kind: 'line', start: [r1, h0] },
  { kind: 'line', start: [r1, h1] },
  { kind: 'line', start: [r0, h1] },
];

const circle = (rc, hc, rad) => [
  { kind: 'arc', start: [rc + rad, hc], center: [rc, hc], direction: 'ccw' },
  { kind: 'arc', start: [rc - rad, hc], center: [rc, hc], direction: 'ccw' },
];

const assertStrictAndStep = (label, brep, expectedVol, relTol = 1e-6) => {
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `${label}: strict B-rep failed: ${chk.issues.join('; ')}`);
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(
    Math.abs(vol - expectedVol) <= relTol * Math.max(1, Math.abs(expectedVol)),
    `${label}: volume ${vol} != expected ${expectedVol}`,
  );
  const stepText = exportStep(brep, { name: label });
  assert.match(stepText, /MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS/);
  const back = importStep(stepText);
  const backChk = checkBrep(back, { strict: true });
  assert.equal(backChk.valid, true, `${label}: STEP roundtrip failed: ${backChk.issues.join('; ')}`);
  const backVol = brepMassProperties(back, 1).volume;
  assert.ok(
    Math.abs(backVol - vol) <= 1e-5 * Math.max(1, Math.abs(vol)),
    `${label}: STEP roundtrip volume ${backVol} != ${vol}`,
  );
};

test('nested concentric bores/islands in revolve: 360° & 270° 4-ring labyrinth seal, bearing rings, Pappus mass, and STEP round-trip', () => {
  // 1. 4-ring coaxial labyrinth seal (outer -> hole -> nested island -> circular island bore) at 360° and 270° cutaway
  for (const angle of [360, 270]) {
    const input = {
      id: `labyrinth_${angle}`,
      profile: rect(10, 0, 34, 24),
      holes: [rect(13, 3, 31, 21), rect(16, 6, 28, 18), circle(22, 12, 3)],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle,
    };
    const brep = revolveProfile(input);
    assert.equal(brep.bodies.length, 2, `${angle}°: expected 2 nested hollow ring bodies`);
    assert.equal(brep.shells.length, angle === 360 ? 4 : 2);
    const alpha = (angle * Math.PI) / 180;
    const pappusRect = (r0, r1, h) => alpha * 0.5 * (r1 * r1 - r0 * r0) * h;
    const expectedVol = pappusRect(10, 34, 24) - pappusRect(13, 31, 18) + pappusRect(16, 28, 12) - alpha * 22 * Math.PI * 9;
    const closedForm = revolveMassProperties(input, 1).volume;
    assert.ok(Math.abs(closedForm - expectedVol) < 1e-11 * expectedVol, `${angle}° closed-form ${closedForm} vs ${expectedVol}`);
    assertStrictAndStep(`revolve-labyrinth-${angle}`, brep, expectedVol, 1e-9);
  }

  // 2. 3-ring nested bearing ring via evaluateCadPart with persistent sideTags & holeTags
  const bearingDoc = D([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      segments: rect(12, 0, 32, 16),
      holes: [rect(16, 3, 28, 13), circle(22, 8, 2.5)],
      sideTags: {
        outer: ['ob', 'or', 'ot', 'ol'],
        holes: [['hb', 'hr', 'ht', 'hl'], ['ib1', 'ib2']],
      },
    },
    { id: 'rev', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ]);
  const bearing = outputOf(evaluateCadPart(bearingDoc), 'rev');
  assert.equal(bearing.brep.bodies.length, 2);
  const expectedBearing = Math.PI * ((32 ** 2 - 12 ** 2) * 16 - (28 ** 2 - 16 ** 2) * 10 + 2 * 22 * Math.PI * 2.5 ** 2);
  assert.ok(Math.abs(massPropertiesOf(bearing).volume - expectedBearing) < 1e-9 * expectedBearing);
  assertStrictAndStep('revolve-bearing-3ring', bearing.brep, expectedBearing, 1e-7);

  // 3. Invalid crossing/outside bores still strictly refused
  assert.throws(
    () => revolveProfile({
      id: 'bad',
      profile: rect(10, 0, 30, 20),
      holes: [rect(25, 5, 35, 15)],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 180,
    }),
    e => e instanceof BrepError && e.code === 'GEOMETRY',
  );
});

test('polynomial corner face-fillet: end caps, planar side, and curved polynomial side with holes + STEP round-trip', () => {
  const base = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
    {
      id: 'L',
      kind: 'loft',
      sections: [{ sketch: 's', z: 0 }, { sketch: 's', z: 20 }],
      guide: {
        kind: 'nurbs',
        degree: 5,
        knots: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1],
        controlPoints: [[0, 0, 0], [0, 0, 4], [2, 0, 8], [-2, 0, 12], [0, 0, 16], [0, 0, 20]],
      },
    },
    { id: 'small', kind: 'face-fillet', target: 'L', faces: ['L.side0', 'L.side3'], radius: 0.25 },
  ];
  const baseExpected = 8000 - 0.5 ** 2 * (1 - Math.PI / 4) * 20.06333624702397;

  // 1. Two mounting holes through both end caps (L.top & L.bottom)
  const capHoles = outputOf(evaluateCadPart(D([
    ...base,
    { id: 'h1', kind: 'hole', target: 'small', center: [10, 8], radius: 1.5 },
    { id: 'h2', kind: 'hole', target: 'h1', center: [14, 14], radius: 1.2 },
    { id: 'large', kind: 'face-fillet', target: 'h2', faces: ['L.side0', 'L.side3'], radius: 0.5 },
  ])), 'large');
  assert.equal(capHoles.brep.faces.find(f => f.name === 'L.top').loops.length, 3);
  assert.equal(capHoles.brep.faces.find(f => f.name === 'L.bottom').loops.length, 3);
  assertStrictAndStep('poly-corner-cap-holes', capHoles.brep, baseExpected - Math.PI * (1.5 ** 2 + 1.2 ** 2) * 20, 1e-7);

  // 2. Transverse mounting bore piercing planar side L.side0 (y=0) and opposite side L.side2 (y=20)
  const planarSideHole = outputOf(evaluateCadPart(D([
    ...base,
    { id: 'sh', kind: 'sketch', profile: 'circle', center: [10, -10], radius: 2, plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] } },
    { id: 'bore', kind: 'extrude', sketch: 'sh', from: -2, height: 24 },
    { id: 'cut', kind: 'difference', target: 'small', tool: 'bore' },
    { id: 'large', kind: 'face-fillet', target: 'cut', faces: ['L.side0', 'L.side3'], radius: 0.5 },
  ])), 'large');
  assert.equal(planarSideHole.brep.faces.find(f => f.name === 'L.side0').loops.length, 2);
  assert.equal(planarSideHole.brep.faces.find(f => f.name === 'L.side2').loops.length, 2);
  assertStrictAndStep('poly-corner-planar-side-hole', planarSideHole.brep, baseExpected - Math.PI * 4 * 20, 1e-7);

  // 3. Transverse bore piercing curved polynomial side L.side3 and opposite side L.side1
  const curvedSideHole = outputOf(evaluateCadPart(D([
    ...base,
    { id: 'ch', kind: 'sketch', profile: 'circle', center: [10, 10], radius: 2, plane: { origin: [-5, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] } },
    { id: 'cbore', kind: 'extrude', sketch: 'ch', height: 30 },
    { id: 'ccut', kind: 'difference', target: 'small', tool: 'cbore' },
    { id: 'large', kind: 'face-fillet', target: 'ccut', faces: ['L.side0', 'L.side3'], radius: 0.5 },
  ])), 'large');
  assert.equal(curvedSideHole.brep.faces.find(f => f.name === 'L.side3').loops.length, 2);
  assertStrictAndStep('poly-corner-curved-side-hole', curvedSideHole.brep, baseExpected - Math.PI * 4 * 20, 1e-7);

  // 4. Encroaching hole overlapping the corner blend contact strip is refused cleanly
  assert.throws(
    () => evaluateCadPart(D([
      ...base,
      { id: 'hbad', kind: 'hole', target: 'small', center: [0.6, 0.6], radius: 0.4 },
      { id: 'large', kind: 'face-fillet', target: 'hbad', faces: ['L.side0', 'L.side3'], radius: 0.5 },
    ])),
    err => err instanceof CadPartError && /FACE_FILLET|CONTACT_LEAVES_FACE|RADIUS_EXCEEDS_FACE/.test(err.message),
  );
});

test('general rolling-ball fillet terminating on conical frustum wall (variable-radius & conic-section) + STEP round-trip', () => {
  const coneBase = [
    { id: 'cp', kind: 'sketch', profile: 'polygon', points: [[0, 0], [24, 0], [16, 24], [0, 24]] },
    { id: 'c', kind: 'revolve', sketch: 'cp', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    { id: 'cr', kind: 'rotate', target: 'c', axis: 'x', angle: 90 },
    { id: 'rs', kind: 'sketch', profile: 'rectangle', min: [10, -5], max: [32, 5] },
    { id: 're', kind: 'extrude', sketch: 'rs', from: 6, height: 12 },
    { id: 'u', kind: 'union', target: 'cr', tool: 're' },
  ];
  const uVol = massPropertiesOf(outputOf(evaluateCadPart(D(coneBase)), 'u')).volume;

  // 1. Variable-radius rolling-ball fillet terminating directly on the conical wall
  const varFillet = outputOf(evaluateCadPart(D([
    ...coneBase,
    { id: 'f', kind: 'fillet', target: 'u', edges: ['re.side0|re.top'], radii: [{ at: [22, -5, 18], radius: 1.5 }, { at: [30, -5, 18], radius: 1.0 }] },
  ])), 'f');
  const varVol = massPropertiesOf(varFillet).volume;
  assert.ok(uVol - varVol > 3 && uVol - varVol < 10, `expected realistic variable-fillet removal, got ${uVol - varVol}`);
  assertStrictAndStep('cone-end-variable-fillet', varFillet.brep, varVol, 1e-6);

  // 2. Conic-section (rho = 0.5) general fillet terminating on the conical wall
  const conicFillet = outputOf(evaluateCadPart(D([
    ...coneBase,
    { id: 'cf', kind: 'fillet', target: 'u', edges: ['re.side0|re.top'], radius: 1.2, section: { kind: 'conic', rho: 0.5 } },
  ])), 'cf');
  const conicVol = massPropertiesOf(conicFillet).volume;
  assert.ok(uVol - conicVol > 2 && uVol - conicVol < 6, `expected realistic conic-fillet removal, got ${uVol - conicVol}`);
  assertStrictAndStep('cone-end-conic-fillet', conicFillet.brep, conicVol, 1e-6);
});

test('hollow axis-touching revolve partitions disjoint wall chains into outer + cavity shells with exact signed volume and STEP round-trip (#6290)', () => {
  const bulbPts = [
    [0, 0], [26, 0], [31, 26], [4, 73], [31, 120], [26, 146], [0, 146],
    [0, 144.5], [24, 144.5], [29, 120], [2.4, 73], [29, 26], [24, 1.5], [0, 1.5],
  ];
  const frustumSum = (chain) => {
    let v = 0;
    for (let i = 0; i + 1 < chain.length; i++) {
      const [r0, y0] = chain[i], [r1, y1] = chain[i + 1];
      v += (Math.PI / 3) * (y1 - y0) * (r0 * r0 + r0 * r1 + r1 * r1);
    }
    return v;
  };
  const outerVol = frustumSum(bulbPts.slice(0, 7));
  const innerVol = -frustumSum(bulbPts.slice(7));
  const exactVol = outerVol - innerVol;

  const lineLoop = (pts) => pts.map((start) => ({ kind: 'line', start }));

  // 1. Exact #6290 repro (CCW): 2 closed shells (outer `s` + cavity `hole0`), genus 0, strict valid, STEP BREP_WITH_VOIDS round-trip
  const input360 = {
    id: 'gb_body',
    profile: lineLoop(bulbPts),
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  };
  const brep360 = revolveProfile(input360);
  const chk360 = checkBrep(brep360, { strict: true });
  assert.equal(chk360.valid, true, chk360.issues.join('; '));
  assert.equal(brep360.bodies.length, 1);
  assert.equal(brep360.shells.length, 2);
  assert.deepEqual(brep360.shells.map((s) => [s.id, s.faces.length, s.closed]), [
    ['gb_body_body/s', 12, true],
    ['gb_body_body/hole0', 12, true],
  ]);
  assert.deepEqual(chk360.topology[0], {
    body: 'gb_body_body',
    vertices: 24,
    edges: 44,
    faces: 24,
    loops: 24,
    shells: 2,
    genus: 0,
  });
  const closedForm = revolveMassProperties(input360, 1).volume;
  assert.ok(Math.abs(closedForm - exactVol) <= 1e-10 * exactVol, `closedForm ${closedForm} vs ${exactVol}`);
  assertStrictAndStep('hollow-bulb-360', brep360, exactVol, 1e-10);

  // Verify signed analytic normal orientation: outer shell outward (+1 on bottom/top caps), cavity shell inward (-1 into cavity)
  const outerShellFaces = new Set(brep360.shells[0].faces);
  const innerShellFaces = new Set(brep360.shells[1].faces);
  for (const f of brep360.faces) {
    if (f.analytic?.kind === 'cone') {
      // On the outer wall the radial component points away from the axis (+1); on the inner cavity wall it points toward the axis (-1)
      assert.equal(f.analytic.outward, outerShellFaces.has(f.id) ? 1 : -1, `face ${f.id} analytic outward sign`);
      assert.equal(innerShellFaces.has(f.id), !outerShellFaces.has(f.id));
    }
  }

  // 2. CW-authored identical profile produces the exact same 2-shell solid and positive volume
  const cwBrep = revolveProfile({
    id: 'gb_cw',
    profile: lineLoop([...bulbPts].reverse()),
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  assert.equal(cwBrep.shells.length, 2);
  assert.deepEqual(cwBrep.shells.map((s) => s.id), ['gb_cw_body/s', 'gb_cw_body/hole0']);
  assertStrictAndStep('hollow-bulb-cw', cwBrep, exactVol, 1e-10);

  // 3. Off-origin tilted axis (non-axis-aligned frame)
  const d = [0.6, 0.8], s = [-d[1], d[0]], origin = [10, -5];
  const mapHR = ([r, h]) => [origin[0] + h * d[0] + r * s[0], origin[1] + h * d[1] + r * s[1]];
  const tiltedBrep = revolveProfile({
    id: 'gb_tilted',
    profile: lineLoop(bulbPts.map(mapHR)),
    axis: { origin, direction: d },
    angle: 360,
  });
  assert.equal(tiltedBrep.shells.length, 2);
  assert.deepEqual(tiltedBrep.shells.map((s) => s.id), ['gb_tilted_body/s', 'gb_tilted_body/hole0']);
  assertStrictAndStep('hollow-bulb-tilted', tiltedBrep, exactVol, 1e-9);

  // 4. 3-shell double-cavity sealed bulb (solid septum in the middle, 3 disjoint axial spans)
  const doubleCavPts = [
    [0, 0], [20, 0], [20, 60], [0, 60],
    [0, 56], [16, 56], [16, 34], [0, 34],
    [0, 26], [16, 26], [16, 4], [0, 4],
  ];
  const doubleVol = Math.PI * (20 * 20 * 60 - 16 * 16 * 22 - 16 * 16 * 22);
  const doubleBrep = revolveProfile({
    id: 'double_cav',
    profile: lineLoop(doubleCavPts),
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const doubleChk = checkBrep(doubleBrep, { strict: true });
  assert.equal(doubleChk.valid, true, doubleChk.issues.join('; '));
  assert.equal(doubleBrep.shells.length, 3);
  assert.deepEqual(doubleBrep.shells.map((sh) => sh.id), ['double_cav_body/s', 'double_cav_body/hole0', 'double_cav_body/hole1']);
  assert.equal(doubleChk.topology[0].genus, 0);
  assertStrictAndStep('hollow-bulb-double-cavity', doubleBrep, doubleVol, 1e-10);

  // 5. Curved arc hollow sphere (outer + inner cavity hemispheres -> 2 spherical shells with opposite outward signs)
  const R = 20, r = 16;
  const hollowSphere = revolveProfile({
    id: 'hollow_sphere',
    profile: [
      { kind: 'arc', start: [0, -R], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, R] },
      { kind: 'arc', start: [0, r], center: [0, 0], direction: 'cw' },
      { kind: 'line', start: [0, -r] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const sphereChk = checkBrep(hollowSphere, { strict: true });
  assert.equal(sphereChk.valid, true, sphereChk.issues.join('; '));
  assert.equal(hollowSphere.shells.length, 2);
  const outerSphereFace = hollowSphere.faces.find((f) => f.shell === 'hollow_sphere_body/s');
  const innerSphereFace = hollowSphere.faces.find((f) => f.shell === 'hollow_sphere_body/hole0');
  assert.equal(outerSphereFace?.analytic?.kind, 'sphere');
  assert.equal(outerSphereFace?.analytic?.outward, 1);
  assert.equal(innerSphereFace?.analytic?.kind, 'sphere');
  assert.equal(innerSphereFace?.analytic?.outward, -1);
  assertStrictAndStep('hollow-sphere-360', hollowSphere, (4 / 3) * Math.PI * (R ** 3 - r ** 3), 1e-9);

  // 6. Partial revolves (180° & 90°) connect outer & inner walls through the axial end-cap edges (S = 1, genus = 0)
  for (const angle of [180, 90]) {
    const partial = revolveProfile({ ...input360, angle });
    const pChk = checkBrep(partial, { strict: true });
    assert.equal(pChk.valid, true, `${angle}°: ${pChk.issues.join('; ')}`);
    assert.equal(partial.shells.length, 1);
    assert.equal(pChk.topology[0].genus, 0);
    assertStrictAndStep(`hollow-bulb-${angle}`, partial, (exactVol * angle) / 360, 1e-10);
  }

  // 7. Combined axis-touching hollow outer profile + explicit interior bore loop (`revolveSingleHollow` branch)
  const combinedOuter = [
    [0, 0], [30, 0], [30, 40], [0, 40],
    [0, 35], [10, 35], [10, 5], [0, 5],
  ];
  const bore = circle(20, 20, 3);
  const combinedVol = Math.PI * (30 * 30 * 40 - 10 * 10 * 30) - 2 * Math.PI * 20 * Math.PI * 9;
  const combined = revolveProfile({
    id: 'combined_hollow',
    profile: lineLoop(combinedOuter),
    holes: [bore],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const cChk = checkBrep(combined, { strict: true });
  assert.equal(cChk.valid, true, cChk.issues.join('; '));
  assert.equal(combined.shells.length, 3);
  // Two sphere-like shells (genus 0) plus one toroidal bore shell (genus 1) -> total genus 1.
  assert.equal(cChk.topology[0].genus, 1);
  assertStrictAndStep('combined-axis-hollow-with-bore', combined, combinedVol, 1e-9);
});
