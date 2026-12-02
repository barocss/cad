import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  checkOutput,
  evaluateCadPart,
  exportStep,
  importStep,
  loadCadPart,
  massPropertiesOf,
  outputOf,
  saveCadPart,
} from '../dist/index.js';

function normalize(v) {
  const m = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / m, v[1] / m, v[2] / m];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function rotatedPlane(deg, origin = [0, 0, 0]) {
  const rad = (deg * Math.PI) / 180;
  return {
    origin,
    normal: [0, 0, 1],
    xAxis: [Math.cos(rad), Math.sin(rad), 0],
  };
}

function tiltedPlane(origin, normalDir, refAxis) {
  const normal = normalize(normalDir);
  const proj = [
    refAxis[0] - normal[0] * (refAxis[0] * normal[0] + refAxis[1] * normal[1] + refAxis[2] * normal[2]),
    refAxis[1] - normal[1] * (refAxis[0] * normal[0] + refAxis[1] * normal[1] + refAxis[2] * normal[2]),
    refAxis[2] - normal[2] * (refAxis[0] * normal[0] + refAxis[1] * normal[1] + refAxis[2] * normal[2]),
  ];
  // Ensure cross(normal, xAxis) matches right-handed basis cleanly.
  const xAxis = normalize(proj);
  void cross(normal, xAxis);
  return { origin, normal, xAxis };
}

function boxFilletDoc(plane, edges, filletExtra = {}, radius = 5) {
  return {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', plane, profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
      { id: 'f', kind: 'fillet', target: 'b', edges, radius, ...filletExtra },
    ],
  };
}

const TOP_4_EDGES = ['b.side0|b.top', 'b.side1|b.top', 'b.side2|b.top', 'b.side3|b.top'];
// Invariant volume of the 60x40x20 box with R=5, conic rho=0.5 4-edge top fillet.
const EXPECTED_CONIC_05_VOL = 47200;

function assertStrictRoundTrip(doc, label, expectedVol, options = {}) {
  const { checkRoundTrip = false, expectedFaces, volTol = 1e-2, maxGapCap = 1e-5 } = options;
  const snap = evaluateCadPart(doc);
  const out = outputOf(snap, 'f');
  const outCheck = checkOutput(out);
  assert.equal(outCheck.valid, true, `${label}: checkOutput failed: ${outCheck.issues?.join('; ')}`);

  const strict = checkBrep(out.brep, { strict: true });
  assert.equal(strict.valid, true, `${label}: strict checkBrep failed: ${strict.issues.join('; ')}`);
  assert.equal(strict.counts.bodies, 1, `${label}: expected single body`);
  assert.equal(strict.topology[0].genus, 0, `${label}: expected genus 0`);
  if (expectedFaces !== undefined) {
    assert.equal(strict.counts.faces, expectedFaces, `${label}: unexpected face count`);
  }
  assert.ok(
    strict.maximumEdgeSurfaceGap < maxGapCap,
    `${label}: edge-to-surface gap ${strict.maximumEdgeSurfaceGap} exceeded ${maxGapCap}`,
  );

  const vol = massPropertiesOf(out).volume;
  assert.ok(Math.abs(vol - expectedVol) <= volTol, `${label}: volume ${vol} !== ${expectedVol}`);

  if (checkRoundTrip) {
    const reopened = loadCadPart(saveCadPart(snap));
    const reOut = outputOf(reopened, 'f');
    const reCheck = checkOutput(reOut);
    assert.equal(reCheck.valid, true, `${label}: reopened checkOutput failed: ${reCheck.issues?.join('; ')}`);
    const reVol = massPropertiesOf(reOut).volume;
    assert.ok(Math.abs(reVol - expectedVol) <= volTol, `${label}: reopened volume ${reVol} !== ${expectedVol}`);

    const stepBrep = importStep(exportStep([out.brep], { name: 'fillet_part' }));
    const stepStrict = checkBrep(stepBrep, { strict: true });
    assert.equal(stepStrict.valid, true, `${label}: STEP strict checkBrep failed: ${stepStrict.issues.join('; ')}`);
    const stepVol = brepMassProperties(stepBrep, 1).volume;
    assert.ok(Math.abs(stepVol - expectedVol) <= volTol, `${label}: STEP volume ${stepVol} !== ${expectedVol}`);
  }
  return { out, vol };
}

test('Issue #1357: four-edge conic fillet on rotated box passes strict B-rep across arbitrary planar angles', () => {
  const roundTripAngles = new Set([0, 17, 37, 45, 73, 217]);
  for (const deg of [0, 15, 17, 23, 37, 45, 53, 63, 73, 127, 217, 313]) {
    assertStrictRoundTrip(
      boxFilletDoc(rotatedPlane(deg), TOP_4_EDGES, { section: { kind: 'conic', rho: 0.5 } }),
      `conic rho=0.5 deg=${deg}`,
      EXPECTED_CONIC_05_VOL,
      { checkRoundTrip: roundTripAngles.has(deg), expectedFaces: 18 },
    );
  }
});

test('Issue #1357: four-edge conic fillet is invariant under translation and arbitrary 3D plane tilt', () => {
  assertStrictRoundTrip(
    boxFilletDoc(rotatedPlane(37, [100, -100, 4]), TOP_4_EDGES, { section: { kind: 'conic', rho: 0.5 } }),
    'conic rho=0.5 deg=37 translated [100,-100,4]',
    EXPECTED_CONIC_05_VOL,
    { checkRoundTrip: true, expectedFaces: 18 },
  );

  assertStrictRoundTrip(
    boxFilletDoc(tiltedPlane([12, -8, 5], [0.35, -0.25, 0.9], [0.8, 0.6, 0.1]), TOP_4_EDGES, {
      section: { kind: 'conic', rho: 0.5 },
    }),
    'conic rho=0.5 3D-tilted',
    EXPECTED_CONIC_05_VOL,
    { checkRoundTrip: true, expectedFaces: 18 },
  );
});

test('Issue #1357: conic rho sweep, 2-edge conic miter, G2, and circular fillets pass strictly at 37° and 45°', () => {
  let prevVol = -Infinity;
  for (const rho of [0.25, 0.5, 0.75]) {
    const base = assertStrictRoundTrip(
      boxFilletDoc(rotatedPlane(0), TOP_4_EDGES, { section: { kind: 'conic', rho } }),
      `conic rho=${rho} deg=0`,
      evaluateAndVolume(0, { section: { kind: 'conic', rho } }),
    );
    const { vol } = assertStrictRoundTrip(
      boxFilletDoc(rotatedPlane(37), TOP_4_EDGES, { section: { kind: 'conic', rho } }),
      `conic rho=${rho} deg=37`,
      base.vol,
      { expectedFaces: 18 },
    );
    assert.ok(vol > prevVol, `expected monotonic volume increase across conic rho (${vol} > ${prevVol})`);
    prevVol = vol;
  }

  // 2-edge adjacent conic miter at 37°
  const twoEdgeBase = evaluateAndVolume(0, { section: { kind: 'conic', rho: 0.5 } }, ['b.side0|b.top', 'b.side1|b.top']);
  assertStrictRoundTrip(
    boxFilletDoc(rotatedPlane(37), ['b.side0|b.top', 'b.side1|b.top'], { section: { kind: 'conic', rho: 0.5 } }),
    '2-edge conic rho=0.5 deg=37',
    twoEdgeBase,
    { checkRoundTrip: true },
  );

  // G2 and circular multi-edge fillet rotation controls
  const g2BaseVol = evaluateAndVolume(0, { section: { kind: 'g2', tension: 0.5 } });
  const circBaseVol = evaluateAndVolume(0, {});
  for (const deg of [37, 45]) {
    assertStrictRoundTrip(
      boxFilletDoc(rotatedPlane(deg), TOP_4_EDGES, { section: { kind: 'g2', tension: 0.5 } }),
      `g2 tension=0.5 deg=${deg}`,
      g2BaseVol,
      { checkRoundTrip: deg === 37, expectedFaces: 18 },
    );
    assertStrictRoundTrip(
      boxFilletDoc(rotatedPlane(deg), TOP_4_EDGES, {}),
      `circular deg=${deg}`,
      circBaseVol,
      { checkRoundTrip: deg === 37, expectedFaces: 10 },
    );
  }
});

function evaluateAndVolume(deg, filletExtra, edges = TOP_4_EDGES) {
  const snap = evaluateCadPart(boxFilletDoc(rotatedPlane(deg), edges, filletExtra));
  const out = outputOf(snap, 'f');
  assert.equal(checkOutput(out).valid, true);
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  return massPropertiesOf(out).volume;
}
