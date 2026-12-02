import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CadPartError,
  blindDrillPointHeight,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStep,
  faceGeometry,
  subdBrep,
  tessellateBrep,
} from '../dist/index.js';
import { brepSelection } from '../dist/api/index.js';

const near = (actual, expected, tol = 1e-6, label = '') => {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}${actual} vs ${expected} (tol ${tol})`,
  );
};

function allCreasedCubeCage(size = 20, offset = [0, 0, 0]) {
  const h = size / 2;
  const [ox, oy, oz] = offset;
  const positions = [
    ox - h, oy - h, oz,
    ox + h, oy - h, oz,
    ox + h, oy + h, oz,
    ox - h, oy + h, oz,
    ox - h, oy - h, oz + size,
    ox + h, oy - h, oz + size,
    ox + h, oy + h, oz + size,
    ox - h, oy + h, oz + size,
  ];
  // Outward CCW faces: patch0 = bottom (-Z), patch1 = top (+Z), patch2..5 = -Y, +X, +Y, -X
  const faces = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
  ];
  const creases = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  return { positions, faces, creases };
}

function partDoc(features) {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

function evalStrict(features, outputId) {
  const snapshot = evaluateCadPart(partDoc(features));
  const out = outputId
    ? snapshot.outputs.find(o => o.id === outputId)
    : snapshot.outputs[snapshot.outputs.length - 1];
  assert.ok(out, `missing output ${outputId ?? '(last)'}`);
  const chk = checkBrep(out.brep, { strict: true });
  assert.equal(chk.valid, true, `strict checkBrep failed: ${chk.issues.join('; ')}`);
  return { snapshot, out, brep: out.brep, volume: brepMassProperties(out.brep, 1).volume };
}

function replaceTopPlaneWithDegree2SplineStep(boxStep) {
  const match = boxStep.match(/^#(\d+)=ADVANCED_FACE\('e\.top',\([^)]*\),#(\d+),\.T\.\);$/m);
  assert.ok(match, 'expected e.top ADVANCED_FACE in box STEP');
  const surfaceId = Number(match[2]);
  const ptLines = [
    [-1, '#9001=CARTESIAN_POINT(\'\',(0.,0.,5.));'],
    [-2, '#9002=CARTESIAN_POINT(\'\',(5.,0.,5.));'],
    [-3, '#9003=CARTESIAN_POINT(\'\',(10.,0.,5.));'],
    [-4, '#9004=CARTESIAN_POINT(\'\',(0.,4.,5.));'],
    [-5, '#9005=CARTESIAN_POINT(\'\',(5.,4.,5.));'],
    [-6, '#9006=CARTESIAN_POINT(\'\',(10.,4.,5.));'],
    [-7, '#9007=CARTESIAN_POINT(\'\',(0.,8.,5.));'],
    [-8, '#9008=CARTESIAN_POINT(\'\',(5.,8.,5.));'],
    [-9, '#9009=CARTESIAN_POINT(\'\',(10.,8.,5.));'],
  ];
  const grid = '((#9001,#9004,#9007),(#9002,#9005,#9008),(#9003,#9006,#9009))';
  const spline = `#${surfaceId}=B_SPLINE_SURFACE_WITH_KNOTS('',2,2,${grid},.UNSPECIFIED.,.F.,.F.,.F.,(3,3),(3,3),(0.,1.),(0.,1.),.UNSPECIFIED.);`;
  let out = boxStep.replace(new RegExp(`^#${surfaceId}=.*;$`, 'm'), spline);
  out = out.replace(/ENDSEC;\s*END-ISO-10303-21;/, `${ptLines.map(([, l]) => l).join('\n')}\nENDSEC;\nEND-ISO-10303-21;`);
  return out;
}

test('Issue #1203: all-creased SubD cube accepts named flat SubD faces in hole (blind, through, side, countersink, counterbore, blind-drill)', () => {
  const base = { id: 's', kind: 'subd', cage: allCreasedCubeCage(20) };

  // 1. Exact #1203 reproducer: blind Z-axis hole on top planar SubD face s.patch1
  const blindTop = evalStrict([
    base,
    { id: 'h', kind: 'hole', target: 's', face: 's.patch1', axis: 'z', center: [0, 0], radius: 3, depth: 5 },
  ], 'h');
  near(blindTop.volume, 8000 - Math.PI * 9 * 5, 1e-6, 'blind top volume');

  // 2. Through-hole on top face s.patch1 (explicit axis and omitted axis)
  for (const extra of [{ axis: 'z' }, {}]) {
    const throughTop = evalStrict([
      base,
      { id: 'h', kind: 'hole', target: 's', face: 's.patch1', center: [0, 0], radius: 3, ...extra },
    ], 'h');
    near(throughTop.volume, 8000 - Math.PI * 9 * 20, 1e-6, `through top (${extra.axis ?? 'auto'})`);
  }

  // 3. Opposite -Z bottom planar SubD face s.patch0
  const blindBottom = evalStrict([
    base,
    { id: 'h', kind: 'hole', target: 's', face: 's.patch0', axis: 'z', center: [0, 0], radius: 2.5, depth: 6 },
  ], 'h');
  near(blindBottom.volume, 8000 - Math.PI * 6.25 * 6, 1e-6, 'blind bottom s.patch0');

  // 4. Side faces: Y-axis blind hole on s.patch2 (-Y) and X-axis through hole on s.patch3 (+X)
  const sideY = evalStrict([
    base,
    { id: 'h', kind: 'hole', target: 's', face: 's.patch2', axis: 'y', center: [0, 10], radius: 2.5, depth: 5 },
  ], 'h');
  near(sideY.volume, 8000 - Math.PI * 6.25 * 5, 1e-6, 'side Y blind s.patch2');

  const sideXThrough = evalStrict([
    base,
    { id: 'h', kind: 'hole', target: 's', face: 's.patch3', axis: 'x', center: [0, 10], radius: 2 },
  ], 'h');
  near(sideXThrough.volume, 8000 - Math.PI * 4 * 20, 1e-6, 'side X through s.patch3');

  // 5. Combined multi-face holes (top + side) on the same all-creased SubD solid
  const combined = evalStrict([
    base,
    { id: 'h1', kind: 'hole', target: 's', face: 's.patch1', axis: 'z', center: [4, 0], radius: 2, depth: 5 },
    { id: 'h2', kind: 'hole', target: 'h1', face: 's.patch2', center: [-5, 6], radius: 2, depth: 4 },
  ], 'h2');
  near(combined.volume, 8000 - Math.PI * 4 * 5 - Math.PI * 4 * 4, 1e-6, 'combined top + side');

  // 6. Countersink, stacked counterbore, and 118° blind drill hole on s.patch1
  const csk = evalStrict([
    base,
    { id: 'h', kind: 'hole', target: 's', face: 's.patch1', axis: 'z', center: [0, 0], radius: 2.5, depth: 10, countersink: 8 },
  ], 'h');
  const coneVol = (Math.PI * 1.5 / 3) * (16 + 10 + 6.25) - Math.PI * 6.25 * 1.5;
  near(csk.volume, 8000 - Math.PI * 6.25 * 10 - coneVol, 1e-5, 'countersink top');

  const counterbore = evalStrict([
    base,
    { id: 'h_pilot', kind: 'hole', target: 's', face: 's.patch1', axis: 'z', center: [0, 0], radius: 2, depth: 12 },
    { id: 'h_cb', kind: 'hole', target: 'h_pilot', face: 's.patch1', axis: 'z', center: [0, 0], radius: 4, depth: 3 },
  ], 'h_cb');
  near(counterbore.volume, 8000 - (Math.PI * 16 * 3 + Math.PI * 4 * 9), 1e-6, 'stacked counterbore top');

  const drillR = 3;
  const drillD = 8;
  const drillConeH = blindDrillPointHeight(drillR);
  const blindDrill = evalStrict([
    base,
    { id: 'd', kind: 'blind-drill-hole', target: 's', face: 's.patch1', center: [0, 0], radius: drillR, depth: drillD },
  ], 'd');
  near(blindDrill.volume, 8000 - Math.PI * drillR * drillR * (drillD + drillConeH / 3), 1e-6, 'blind-drill-hole');
});

test('Issue #1203: imported STEP planar NURBS faces (exported SubD B-spline & degree-2 B_SPLINE_SURFACE_WITH_KNOTS) work in hole', () => {
  const cubeBrep = subdBrep(allCreasedCubeCage(20), { id: 's' });
  const subdStep = exportStep(cubeBrep);
  assert.match(subdStep, /B_SPLINE_SURFACE_WITH_KNOTS/);
  assert.doesNotMatch(subdStep, /\bPLANE\s*\(/);

  // STEP round-tripped all-creased SubD cube (prefix from import feature id `imp`)
  const stepBlind = evalStrict([
    { id: 'imp', kind: 'import', step: subdStep },
    { id: 'h_top', kind: 'hole', target: 'imp', face: 'imp.s.patch1', axis: 'z', center: [0, 0], radius: 3, depth: 5 },
    { id: 'h_side', kind: 'hole', target: 'h_top', face: 'imp.s.patch2', axis: 'y', center: [-5, 6], radius: 2, depth: 4 },
  ], 'h_side');
  near(stepBlind.volume, 8000 - Math.PI * 9 * 5 - Math.PI * 4 * 4, 1e-5, 'STEP SubD top+side');

  // Degree 2x2 multi-pole planar B_SPLINE_SURFACE_WITH_KNOTS replacing a box top plane in STEP
  const box = evalStrict([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 8] },
    { id: 'e', kind: 'extrude', sketch: 'sk', height: 5 },
  ], 'e');
  const splineTopStep = replaceTopPlaneWithDegree2SplineStep(exportStep(box.brep));
  const stepNurbsBlind = evalStrict([
    { id: 'imp', kind: 'import', step: splineTopStep },
    { id: 'h', kind: 'hole', target: 'imp', face: 'imp.e.top', axis: 'z', center: [5, 4], radius: 2, depth: 3 },
  ], 'h');
  near(stepNurbsBlind.volume, 400 - Math.PI * 4 * 3, 1e-6, 'degree-2x2 STEP planar NURBS');
});

test('Issue #1203: faceGeometry and brepSelection recognize planar SubD faces while rejecting smooth curved SubD faces', () => {
  const creased = subdBrep(allCreasedCubeCage(20), { id: 's' });
  assert.equal(creased.faces.length, 6);
  for (const face of creased.faces) {
    assert.equal(faceGeometry(face).kind, 'plane', `${face.name} should be classified as plane`);
  }
  const selCreased = brepSelection(creased, tessellateBrep(creased));
  assert.equal(selCreased.faces().planar().count, 6);
  assert.deepEqual(selCreased.faces().facing('+z').names(), ['s.patch1']);
  assert.deepEqual(selCreased.faces().facing('-z').names(), ['s.patch0']);
  assert.deepEqual(selCreased.faces().where(f => f.name === 's.patch1').list()[0].normal, [0, 0, 1]);
  assert.deepEqual(selCreased.faces().where(f => f.name === 's.patch0').list()[0].normal, [0, 0, -1]);

  const smoothCage = { ...allCreasedCubeCage(20), creases: [] };
  const smooth = subdBrep(smoothCage, { id: 's' });
  for (const face of smooth.faces) {
    assert.equal(faceGeometry(face).kind, 'other', `smooth ${face.name} must remain non-planar`);
  }
  assert.equal(brepSelection(smooth, tessellateBrep(smooth)).faces().planar().count, 0);
});

test('Issue #1203: curved SubD face and off-axis flat SubD face with contradicting axis are cleanly refused with SELECTION; omitted axis drills oblique hole', () => {
  const smoothCage = { ...allCreasedCubeCage(20), creases: [] };
  const smoothSnap = evaluateCadPart(partDoc([{ id: 's', kind: 'subd', cage: smoothCage }]));
  const smoothFace = smoothSnap.outputs[0].brep.faces[0].name;
  assert.ok(smoothFace, 'expected at least one smooth SubD face name');
  for (const extra of [{ axis: 'z' }, {}]) {
    const escapedFace = smoothFace.replace('.', '\\.');
    const expectedPattern = extra.axis
      ? new RegExp(`${escapedFace} is not a flat face square to the hole's axis`)
      : new RegExp(`${escapedFace} is not a flat face$`);
    assert.throws(
      () => evaluateCadPart(partDoc([
        { id: 's', kind: 'subd', cage: smoothCage },
        { id: 'h', kind: 'hole', target: 's', face: smoothFace, center: [0, 0], radius: 3, depth: 5, ...extra },
      ])),
      error => {
        assert.ok(error instanceof CadPartError);
        assert.equal(error.code, 'SELECTION');
        assert.match(error.message, expectedPattern);
        return true;
      },
    );
  }

  const rotatedFeatures = [
    { id: 's', kind: 'subd', cage: allCreasedCubeCage(20) },
    { id: 'rot', kind: 'rotate', target: 's', axis: 'y', angle: 30 },
  ];

  // Explicit Z axis does not align with 30-deg rotated s.patch1 -> clean SELECTION refusal
  assert.throws(
    () => evaluateCadPart(partDoc([
      ...rotatedFeatures,
      { id: 'h', kind: 'hole', target: 'rot', face: 's.patch1', axis: 'z', center: [0, 0], radius: 3, depth: 5 },
    ])),
    error => {
      assert.ok(error instanceof CadPartError);
      assert.equal(error.code, 'SELECTION');
      assert.match(error.message, /s\.patch1 is not a flat face square to the hole's axis/);
      return true;
    },
  );

  // Omitted axis derives seating plane & drill normal directly from planar NURBS s.patch1
  const oblique = evalStrict([
    ...rotatedFeatures,
    { id: 'h', kind: 'hole', target: 'rot', face: 's.patch1', center: [0, 0], radius: 3, depth: 5 },
  ], 'h');
  near(oblique.volume, 8000 - Math.PI * 9 * 5, 1e-6, 'oblique hole on rotated planar SubD face');
});
