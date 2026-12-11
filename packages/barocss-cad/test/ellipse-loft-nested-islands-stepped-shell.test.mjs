import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrepError,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStep,
  importStep,
  loftSolid,
  massPropertiesOf,
  outputOf,
} from '../dist/index.js';
import { buildProfileLoop } from '../dist/features/extruded-profile-solid.js';
import { classifyNestedProfileLoops } from '../dist/features/holed-profile.js';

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

const roundedRectLoop = (hw, hh, r) => [
  { kind: 'line', start: [-hw + r, -hh] },
  { kind: 'arc', start: [hw - r, -hh], center: [hw - r, -hh + r], direction: 'ccw' },
  { kind: 'line', start: [hw, -hh + r] },
  { kind: 'arc', start: [hw, hh - r], center: [hw - r, hh - r], direction: 'ccw' },
  { kind: 'line', start: [hw - r, hh] },
  { kind: 'arc', start: [-hw + r, hh], center: [-hw + r, hh - r], direction: 'ccw' },
  { kind: 'line', start: [-hw, hh - r] },
  { kind: 'arc', start: [-hw, -hh + r], center: [-hw + r, -hh + r], direction: 'ccw' },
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

test('inline ellipse framed NURBS loft: ellipse->ellipse, ellipse->circle, ellipse->roundedRect, smooth transition, and STEP round-trip', () => {
  const frame = { u: [0, 1, 0], v: [0, 0, 1], n: [1, 0, 0], o: [5, -3, 2] };
  const world = p => [0, 1, 2].map(c => frame.u[c] * p[0] + frame.v[c] * p[1] + frame.n[c] * p[2] + frame.o[c]);
  const makeFrame = z => ({ origin: world([0, 0, z]), xAxis: [...frame.u], yAxis: [...frame.v] });

  // 1. Framed NURBS-guided ellipse -> ellipse (Cavalieri exact frustum volume under bowed guide)
  const rx0 = 20, ry0 = 12, rx1 = 14, ry1 = 9, H = 40;
  const eeGuide = {
    kind: 'nurbs',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [[rx0, 0, 0], [rx0 + 5, 4, 13], [rx1 - 4, -3, 27], [rx1, 0, H]].map(world),
  };
  const eeLoft = loftSolid({
    id: 'ell_ell',
    name: 'ell_ell',
    sections: [
      { profile: { kind: 'ellipse', center: [0, 0], radii: [rx0, ry0] }, frame: makeFrame(0) },
      { profile: { kind: 'ellipse', center: [0, 0], radii: [rx1, ry1], direction: 'cw' }, frame: makeFrame(H) },
    ],
    guide: eeGuide,
  });
  // Exact integral: ∫_0^H π ((rx0 + t(rx1-rx0)) (ry0 + t(ry1-ry0))) dz
  const expectedEE = Math.PI * H * (rx0 * ry0 + 0.5 * (rx0 * (ry1 - ry0) + ry0 * (rx1 - rx0)) + ((rx1 - rx0) * (ry1 - ry0)) / 3);
  assert.ok(Math.abs(eeLoft.mass(1).volume - expectedEE) < 1e-8 * expectedEE);
  assertStrictAndStep('framed-nurbs-ellipse-to-ellipse', eeLoft.brep, expectedEE, 1e-6);

  // 2. Framed NURBS-guided 3-section ellipse -> circle -> ellipse
  // With knots [0,0,0,0, 0.5, 1,1,1,1], C(0.5) = 0.25*P1 + 0.5*P2 + 0.25*P3 = [13.5, 0, 20].
  const ecGuide = {
    kind: 'nurbs',
    degree: 3,
    knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
    controlPoints: [[18, 0, 0], [20, 3, 10], [12, 0, 20], [10, -3, 30], [15, 0, 40]].map(world),
  };
  const ecLoft = loftSolid({
    id: 'ell_circ_ell',
    name: 'ell_circ_ell',
    sections: [
      { profile: { kind: 'ellipse', center: [0, 0], radii: [18, 10] }, frame: makeFrame(0) },
      { profile: [{ kind: 'arc', start: [13.5, 0], center: [0, 0], direction: 'ccw' }], frame: makeFrame(20) },
      { profile: { kind: 'ellipse', center: [0, 0], radii: [15, 11] }, frame: makeFrame(40) },
    ],
    guide: ecGuide,
  });
  assertStrictAndStep('framed-nurbs-ellipse-circle-ellipse', ecLoft.brep, ecLoft.mass(1).volume, 1e-6);

  // 3. Framed NURBS-guided ellipse -> rounded-rectangle (varying rational weights cos(22.5°) <-> cos(45°))
  const rr = roundedRectLoop(20, 12, 4);
  const erGuide = {
    kind: 'nurbs',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [[22, 0, 0], [27, 4, 13], [16, 6, 27], [20, 8, 40]].map(world),
  };
  const erLoft = loftSolid({
    id: 'air_duct',
    name: 'air_duct',
    sections: [
      { profile: { kind: 'ellipse', center: [0, 0], radii: [22, 14] }, frame: makeFrame(0) },
      { profile: rr, frame: makeFrame(40) },
    ],
    guide: erGuide,
  });
  const areaEll = Math.PI * 22 * 14;
  const areaRR = 40 * 24 - (4 - Math.PI) * 16;
  const erVol = erLoft.mass(1).volume;
  assert.ok(erVol > Math.min(areaEll, areaRR) * 40 * 0.95 && erVol < Math.max(areaEll, areaRR) * 40 * 1.05);
  assertStrictAndStep('framed-nurbs-ellipse-to-rounded-rect', erLoft.brep, erVol, 1e-6);

  // 4. Smooth 3-section z-loft: ellipse -> circle -> rounded-rectangle (ergonomic handle)
  const smoothHandle = loftSolid({
    id: 'handle',
    name: 'handle',
    smooth: true,
    sections: [
      { profile: { kind: 'ellipse', center: [0, 0], radii: [18, 10] }, z: 0 },
      { profile: [{ kind: 'arc', start: [14, 0], center: [0, 0], direction: 'ccw' }], z: 25 },
      { profile: roundedRectLoop(16, 11, 4), z: 50 },
    ],
  });
  assertStrictAndStep('smooth-ellipse-circle-rounded-rect', smoothHandle.brep, smoothHandle.mass(1).volume, 1e-6);

  // 5. Malformed inline ellipse still refused cleanly with BrepError('INPUT') without input mutation
  const bad = {
    id: 'bad',
    name: 'bad',
    sections: [
      { profile: { kind: 'ellipse', center: [0, 0], radii: [-5, 10] }, frame: makeFrame(0) },
      { profile: { kind: 'ellipse', center: [0, 0], radii: [10, 10] }, frame: makeFrame(20) },
    ],
    guide: { kind: 'nurbs', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[10, 0, 0], [10, 0, 20]].map(world) },
  };
  const snapshot = structuredClone(bad);
  assert.throws(() => loftSolid(bad), e => e instanceof BrepError && e.code === 'INPUT');
  assert.deepEqual(bad, snapshot);
});

test('nested island-inside-hole even-odd classification: extrude, coaxial sweep, and tapered loft', () => {
  // 1. Direct classifyNestedProfileLoops on 4-level concentric rings (depth 0 -> 1 -> 2 -> 3)
  const outer = buildProfileLoop(circleLoop(0, 0, 24));
  const innerLoops = [
    buildProfileLoop(circleLoop(0, 0, 18)), // depth 1 (hole of outer)
    buildProfileLoop(circleLoop(0, 0, 12)), // depth 2 (nested island)
    buildProfileLoop(circleLoop(0, 0, 6)),  // depth 3 (hole of island)
  ];
  const classified = classifyNestedProfileLoops(outer, innerLoops, 'test');
  assert.equal(classified.regions.length, 2);
  assert.equal(classified.regions[0].outerIndex, 0);
  assert.deepEqual(classified.regions[0].holeIndices, [1]);
  assert.equal(classified.regions[1].outerIndex, 2);
  assert.deepEqual(classified.regions[1].holeIndices, [3]);

  // 2. Extrude with 4 concentric circular loops passed purely via `holes` (outer -> hole -> island -> island-hole)
  const h = 12;
  const ext4 = outputOf(evaluateCadPart(D([
    {
      id: 'sk4',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 24,
      holes: [circleLoop(0, 0, 18), circleLoop(0, 0, 12), circleLoop(0, 0, 6)],
    },
    { id: 'ext4', kind: 'extrude', sketch: 'sk4', height: h },
  ])), 'ext4');
  assert.equal(ext4.brep.bodies.length, 2, '4 concentric rings extrude into 2 hollow ring solids');
  const expectedExt4 = Math.PI * (24 ** 2 - 18 ** 2 + 12 ** 2 - 6 ** 2) * h;
  assert.ok(Math.abs(massPropertiesOf(ext4).volume - expectedExt4) < 1e-5 * expectedExt4);
  assertStrictAndStep('nested-4-ring-extrude', ext4.brep, expectedExt4, 1e-5);

  // 3. Extrude with rectangular outer + pocket hole + nested rectangular island + circular bore inside island
  const extRect = outputOf(evaluateCadPart(D([
    {
      id: 'skr',
      kind: 'sketch',
      profile: 'loop',
      segments: rectLoop(-25, -20, 25, 20),
      holes: [rectLoop(-19, -14, 19, 14), rectLoop(-12, -8, 12, 8), circleLoop(0, 0, 4)],
    },
    { id: 'extr', kind: 'extrude', sketch: 'skr', height: 10 },
  ])), 'extr');
  const expectedRect = (50 * 40 - 38 * 28 + 24 * 16 - Math.PI * 16) * 10;
  assert.equal(extRect.brep.bodies.length, 2);
  assertStrictAndStep('nested-rect-island-bore-extrude', extRect.brep, expectedRect, 1e-5);

  // 4. Coaxial 4-ring pipe-in-pipe elbow sweep
  const sw = outputOf(evaluateCadPart(D([
    {
      id: 'sksw',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 20,
      holes: [circleLoop(0, 0, 14), circleLoop(0, 0, 9), circleLoop(0, 0, 4)],
    },
    {
      id: 'sw',
      kind: 'sweep',
      sketch: 'sksw',
      path: [{ kind: 'straight', length: 20 }, { kind: 'bend', radius: 35, angle: 90, toward: 'x' }],
    },
  ])), 'sw');
  assert.equal(sw.brep.bodies.length, 2);
  const pathLen = 20 + 35 * (Math.PI / 2);
  const expectedSw = Math.PI * (20 ** 2 - 14 ** 2 + 9 ** 2 - 4 ** 2) * pathLen;
  assert.ok(Math.abs(massPropertiesOf(sw).volume - expectedSw) < 1e-5 * expectedSw);
  assertStrictAndStep('nested-coaxial-pipe-sweep', sw.brep, expectedSw, 1e-5);

  // 5. Tapered coaxial island-in-hole loft
  const tapered = loftSolid({
    id: 'coax_loft',
    name: 'coax_loft',
    sections: [
      { profile: circleLoop(0, 0, 20), holes: [circleLoop(0, 0, 13), circleLoop(0, 0, 7)], z: 0 },
      { profile: circleLoop(0, 0, 15), holes: [circleLoop(0, 0, 9), circleLoop(0, 0, 4)], z: 30 },
    ],
  });
  const frustum = (r0, r1, L) => (Math.PI * L / 3) * (r0 * r0 + r0 * r1 + r1 * r1);
  const expectedLoft = frustum(20, 15, 30) - frustum(13, 9, 30) + frustum(7, 4, 30);
  assert.equal(tapered.brep.bodies.length, 2);
  assert.ok(Math.abs(tapered.mass(1).volume - expectedLoft) < 1e-6 * expectedLoft);
  assertStrictAndStep('nested-coaxial-tapered-loft', tapered.brep, expectedLoft, 1e-5);
});

test('stepped boss & recessed pocket non-bounding planes beside smooth region shell (closed, open, and STEP round-trip)', () => {
  const BOX = [
    { id: 'q', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'e', kind: 'extrude', sketch: 'q', height: 20 },
    { id: 'f', kind: 'fillet', target: 'e', edges: ['e.side0|e.top'], radius: 3, section: { kind: 'conic', rho: 0.5 } },
  ];
  const boxClosed1 = massPropertiesOf(outputOf(evaluateCadPart(D([...BOX, { id: 'sh', kind: 'shell', target: 'f', thickness: 1 }])), 'sh')).volume;
  const boxClosed15 = massPropertiesOf(outputOf(evaluateCadPart(D([...BOX, { id: 'sh', kind: 'shell', target: 'f', thickness: 1.5 }])), 'sh')).volume;
  const boxOpen15 = massPropertiesOf(outputOf(evaluateCadPart(D([...BOX, { id: 'sh', kind: 'shell', target: 'f', thickness: 1.5, open: ['e.bottom'] }])), 'sh')).volume;

  // 1. Stepped rectangular boss on conic-filleted box top (closed & open at bottom)
  const boss = [
    ...BOX,
    { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [10, 8], max: [30, 24] },
    { id: 'be', kind: 'extrude', sketch: 'bs', from: 20, height: 8 },
    { id: 'u', kind: 'union', target: 'f', tool: 'be' },
  ];
  const bossClosed = outputOf(evaluateCadPart(D([...boss, { id: 'sh', kind: 'shell', target: 'u', thickness: 1.5 }])), 'sh');
  assert.equal(bossClosed.brep.shells.length, 2);
  assertStrictAndStep('stepped-boss-conic-shell-closed', bossClosed.brep, boxClosed15 + 792, 1e-6);

  const bossOpen = outputOf(evaluateCadPart(D([...boss, { id: 'sh', kind: 'shell', target: 'u', thickness: 1.5, open: ['e.bottom'] }])), 'sh');
  assert.equal(bossOpen.brep.shells.length, 1);
  assertStrictAndStep('stepped-boss-conic-shell-open', bossOpen.brep, boxOpen15 + 792, 1e-6);

  // 2. Recessed rectangular pocket in conic-filleted box floor (closed & open at side2)
  const pocket = [
    ...BOX,
    { id: 'p', kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [30, 20] },
    { id: 'pe', kind: 'extrude', sketch: 'p', height: 5 },
    { id: 'd', kind: 'difference', target: 'f', tool: 'pe' },
  ];
  const pocketClosed = outputOf(evaluateCadPart(D([...pocket, { id: 'sh', kind: 'shell', target: 'd', thickness: 1 }])), 'sh');
  assert.equal(pocketClosed.brep.shells.length, 2);
  assertStrictAndStep('pocketed-conic-shell-closed', pocketClosed.brep, boxClosed1 + 320, 1e-6);

  const pocketOpen = outputOf(evaluateCadPart(D([...pocket, { id: 'sh', kind: 'shell', target: 'd', thickness: 1, open: ['e.side2'] }])), 'sh');
  assert.equal(pocketOpen.brep.shells.length, 1);
  assertStrictAndStep('pocketed-conic-shell-open', pocketOpen.brep, massPropertiesOf(pocketOpen).volume, 1e-6);
});
