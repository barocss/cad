import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  CadPartError,
  checkBrep,
  evaluateCadPart,
  exportStep,
  finishBrepEdges,
  importStep,
  massPropertiesOf,
  prismaticFromProfile,
  revolveProfile,
  tessellateBrep,
} from '../dist/index.js';

const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const W = Math.SQRT1_2;

function makeCirclePath(R) {
  return {
    degree: 2,
    knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
    controlPoints: [
      [R, 0, 0], [R, R, 0], [0, R, 0],
      [-R, R, 0], [-R, 0, 0], [-R, -R, 0],
      [0, -R, 0], [R, -R, 0], [R, 0, 0],
    ],
    weights: [1, W, 1, W, 1, W, 1, W, 1],
  };
}

function makeRoundedRectPath(halfL, halfW, R) {
  return {
    degree: 2,
    knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 8],
    controlPoints: [
      [-halfL, -halfW - R, 0], [0, -halfW - R, 0], [halfL, -halfW - R, 0],
      [halfL + R, -halfW - R, 0], [halfL + R, -halfW, 0],
      [halfL + R, 0, 0], [halfL + R, halfW, 0],
      [halfL + R, halfW + R, 0], [halfL, halfW + R, 0],
      [0, halfW + R, 0], [-halfL, halfW + R, 0],
      [-halfL - R, halfW + R, 0], [-halfL - R, halfW, 0],
      [-halfL - R, 0, 0], [-halfL - R, -halfW, 0],
      [-halfL - R, -halfW - R, 0], [-halfL, -halfW - R, 0],
    ],
    weights: [1, 1, 1, W, 1, 1, 1, W, 1, 1, 1, W, 1, 1, 1, W, 1],
  };
}

function makeStadiumPath(halfL, R) {
  return {
    degree: 2,
    knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 6],
    controlPoints: [
      [-halfL, -R, 0], [0, -R, 0], [halfL, -R, 0],
      [halfL + R, -R, 0], [halfL + R, 0, 0],
      [halfL + R, R, 0], [halfL, R, 0],
      [0, R, 0], [-halfL, R, 0],
      [-halfL - R, R, 0], [-halfL - R, 0, 0],
      [-halfL - R, -R, 0], [-halfL, -R, 0],
    ],
    weights: [1, 1, 1, W, 1, W, 1, 1, 1, W, 1, W, 1],
  };
}

function makeTwistedClosed3DPath(R = 30, amp2 = 8, amp3 = 4, spans = 16) {
  const pos = t => [R * Math.cos(t), R * Math.sin(t), amp2 * Math.sin(2 * t) + amp3 * Math.cos(3 * t)];
  const vel = t => [-R * Math.sin(t), R * Math.cos(t), 2 * amp2 * Math.cos(2 * t) - 3 * amp3 * Math.sin(3 * t)];
  const cp = [pos(0)];
  const knots = [0, 0, 0, 0];
  for (let i = 0; i < spans; i++) {
    const t0 = (2 * Math.PI * i) / spans;
    const t1 = (2 * Math.PI * (i + 1)) / spans;
    const dt = (t1 - t0) / 3;
    const p0 = pos(t0);
    const p1 = pos(t1);
    const d0 = vel(t0);
    const d1 = vel(t1);
    cp.push(
      [p0[0] + d0[0] * dt, p0[1] + d0[1] * dt, p0[2] + d0[2] * dt],
      [p1[0] - d1[0] * dt, p1[1] - d1[1] * dt, p1[2] - d1[2] * dt],
      p1,
    );
    if (i < spans - 1) knots.push((i + 1) / spans, (i + 1) / spans, (i + 1) / spans);
  }
  knots.push(1, 1, 1, 1);
  return { degree: 3, knots, controlPoints: cp, weights: cp.map(() => 1) };
}

function assertStrictValid(brep, label) {
  const report = checkBrep(brep, { strict: true });
  assert.equal(report.valid, true, `${label}: ${report.issues.join('; ')}`);
  return report;
}

function assertWatertightMesh(brep, label) {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 });
  const P = mesh.positions;
  const uses = new Map();
  for (let t = 0; t < mesh.indices.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = mesh.indices[t + k];
      const b = mesh.indices[t + ((k + 1) % 3)];
      const ka = `${P[3 * a]},${P[3 * a + 1]},${P[3 * a + 2]}`;
      const kb = `${P[3 * b]},${P[3 * b + 1]},${P[3 * b + 2]}`;
      const e = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      uses.set(e, (uses.get(e) ?? 0) + 1);
    }
  }
  assert.ok(uses.size > 0, `${label}: non-empty mesh`);
  assert.ok([...uses.values()].every(n => n === 2), `${label}: watertight triangle mesh`);
}

/** Pappus volume of a 2D triangle (p0, p1, p2) in the meridian (rho, z) plane revolved 360 deg about rho=0. */
function pappusTriangleVolume(p0, p1, p2) {
  const area = Math.abs((p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1])) / 2;
  const rhoBar = (p0[0] + p1[0] + p2[0]) / 3;
  return 2 * Math.PI * rhoBar * area;
}

test('closed-path smooth sweep: O-ring and hollow O-ring produce compact genus-1 B-reps with exact Pappus volume and STEP round-trip', () => {
  const R = 20;
  const path = makeCirclePath(R);

  // Solid O-ring (r = 3)
  const solidOut = evaluateCadPart(D([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3 },
    { id: 'oring', kind: 'sweep-curve', sketch: 's', path },
  ])).outputs[0];
  assert.equal(solidOut.representation, 'curved');
  assert.ok(solidOut.brep.faces.length <= 24, `compact O-ring faces: ${solidOut.brep.faces.length}`);
  const solidReport = assertStrictValid(solidOut.brep, 'solid O-ring');
  assert.equal(solidReport.topology[0].genus, 1);
  assert.equal(solidReport.counts.shells, 1);
  assert.ok(!solidOut.brep.faces.some(f => f.name.endsWith('.start') || f.name.endsWith('.end')), 'no end caps on closed sweep');
  const wantSolid = 2 * Math.PI * Math.PI * R * 9;
  const gotSolid = massPropertiesOf(solidOut).volume;
  assert.ok(Math.abs(gotSolid - wantSolid) / wantSolid < 1e-4, `O-ring volume ${gotSolid} vs ${wantSolid}`);
  assertWatertightMesh(solidOut.brep, 'solid O-ring');

  // STEP export + import round-trip
  const step = exportStep(solidOut.brep);
  const rt = importStep(step);
  assert.equal(checkBrep(rt).valid, true, 'O-ring STEP round-trip valid');
  assert.equal(rt.faces.length, solidOut.brep.faces.length);

  // Hollow O-ring (outer r = 4, inner hole r = 2 -> outer shell + internal toroidal cavity shell)
  const hollowOut = evaluateCadPart(D([
    {
      id: 'ring',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 4,
      holes: [[{ kind: 'arc', start: [2, 0], center: [0, 0], direction: 'ccw' }]],
    },
    { id: 'tube', kind: 'sweep-curve', sketch: 'ring', path },
  ])).outputs[0];
  assert.equal(hollowOut.representation, 'curved');
  const hollowReport = assertStrictValid(hollowOut.brep, 'hollow O-ring');
  assert.equal(hollowReport.counts.shells, 2, 'outer torus shell + inner toroidal cavity');
  const wantHollow = 2 * Math.PI * Math.PI * R * (16 - 4);
  const gotHollow = massPropertiesOf(hollowOut).volume;
  assert.ok(Math.abs(gotHollow - wantHollow) / wantHollow < 1e-4, `hollow O-ring volume ${gotHollow} vs ${wantHollow}`);
});

test('closed-path smooth sweep: stadium gasket and rounded-rectangle closed frame preserve sideTags and exact Pappus volume', () => {
  // Stadium path with rounded-slot cross section
  const halfL = 18;
  const R = 8;
  const stadiumOut = evaluateCadPart(D([
    {
      id: 'slot',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [-2, -1] },
        { kind: 'arc', start: [2, -1], center: [2, 0], direction: 'ccw' },
        { kind: 'line', start: [2, 1] },
        { kind: 'arc', start: [-2, 1], center: [-2, 0], direction: 'ccw' },
      ],
    },
    { id: 'gasket', kind: 'sweep-curve', sketch: 'slot', path: makeStadiumPath(halfL, R) },
  ])).outputs[0];
  assert.equal(stadiumOut.representation, 'curved');
  const stReport = assertStrictValid(stadiumOut.brep, 'stadium gasket');
  assert.equal(stReport.topology[0].genus, 1);
  const slotArea = 4 * 2 + Math.PI * 1;
  const stadiumLen = 4 * halfL + 2 * Math.PI * R;
  const gotStadium = massPropertiesOf(stadiumOut).volume;
  assert.ok(Math.abs(gotStadium - slotArea * stadiumLen) / (slotArea * stadiumLen) < 5e-4);

  // Rounded-rectangle closed frame with rectangular 4x6 cross-section + sideTags
  const rrL = 15;
  const rrW = 10;
  const rrR = 6;
  const frameOut = evaluateCadPart(D([
    {
      id: 'sec',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-2, -3],
      max: [2, 3],
      sideTags: { outer: ['bot', 'right', 'top', 'left'] },
    },
    { id: 'frame', kind: 'sweep-curve', sketch: 'sec', path: makeRoundedRectPath(rrL, rrW, rrR) },
  ])).outputs[0];
  assert.equal(frameOut.representation, 'curved');
  const frReport = assertStrictValid(frameOut.brep, 'rounded-rectangle frame');
  assert.equal(frReport.topology[0].genus, 1);
  const names = frameOut.brep.faces.map(f => f.name);
  assert.ok(names.some(n => n.startsWith('frame.side[top]') || n.includes('.side[top]')), 'preserves sideTags on closed sweep');
  const rrLen = 4 * rrL + 4 * rrW + 2 * Math.PI * rrR;
  const gotFrame = massPropertiesOf(frameOut).volume;
  assert.ok(Math.abs(gotFrame - 24 * rrLen) / (24 * rrLen) < 5e-4);
});

test('closed-path smooth sweep: 3D non-planar twisted closed spline distributes RMF closure twist smoothly and stays strictly valid', () => {
  const path3d = makeTwistedClosed3DPath(30, 8, 4, 16);
  const out = evaluateCadPart(D([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [-2, -1.5], max: [2, 1.5] },
    { id: 'loop3d', kind: 'sweep-curve', sketch: 's', path: path3d },
  ])).outputs[0];
  assert.equal(out.representation, 'curved');
  const report = assertStrictValid(out.brep, '3D twisted closed loop');
  assert.equal(report.topology[0].genus, 1);
  assertWatertightMesh(out.brep, '3D twisted closed loop');
  const step = exportStep(out.brep);
  assert.equal(checkBrep(importStep(step)).valid, true, '3D twisted closed loop STEP round-trip');
});

test('closed-path sweep: curvature fold-over refuses cleanly, faceted closed polyline falls back cleanly, and O-ring cuts a valid Boolean groove', () => {
  // Fold-over on tight closed circle (profile r=12 > path R=10)
  assert.throws(
    () => evaluateCadPart(D([
      { id: 'big', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
      { id: 'w', kind: 'sweep-curve', sketch: 'big', path: makeCirclePath(10) },
    ])),
    e => e instanceof CadPartError && e.code === 'GEOMETRY' && /bends too tightly/i.test(e.message),
  );

  // C0-kinked closed 32-gon polyline falls back cleanly to faceted closed sweepSolid
  const polyN = 32;
  const polyPts = Array.from({ length: polyN + 1 }, (_, i) => {
    const a = (2 * Math.PI * (i % polyN)) / polyN;
    return [30 * Math.cos(a), 30 * Math.sin(a), 0];
  });
  const polyKnots = [0, 0, ...Array.from({ length: polyN - 1 }, (_, i) => (i + 1) / polyN), 1, 1];
  const closedPoly = {
    degree: 1,
    knots: polyKnots,
    controlPoints: polyPts,
    weights: polyPts.map(() => 1),
  };
  const polyOut = evaluateCadPart(D([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 1 },
    { id: 'w', kind: 'sweep-curve', sketch: 's', path: closedPoly },
  ])).outputs[0];
  assert.equal(polyOut.representation, 'planar');
  assert.equal(checkBrep(polyOut.brep).valid, true);

  // Downstream Boolean: subtract O-ring from a plate to form a circular O-ring seal groove!
  const plate = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [-30, -30] },
        { kind: 'line', start: [30, -30] },
        { kind: 'line', start: [30, 30] },
        { kind: 'line', start: [-30, 30] },
      ],
      height: 10,
      from: -10,
      tag: 'plate',
    }),
    { id: 'plate' },
  );
  const oring = evaluateCadPart(D([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3 },
    { id: 'oring', kind: 'sweep-curve', sketch: 's', path: makeCirclePath(20) },
  ])).outputs[0].brep;
  const grooved = booleanAnalytic(plate, oring, 'difference');
  assertStrictValid(grooved, 'O-ring groove Boolean difference');
  const vPlate = brepMassProperties(plate, 1).volume;
  const vGrooved = brepMassProperties(grooved, 1).volume;
  const halfOringVol = Math.PI * Math.PI * 20 * 9;
  assert.ok(Math.abs((vPlate - vGrooved) - halfOringVol) / halfOringVol < 5e-4, `groove removed volume ${vPlate - vGrooved} vs ${halfOringVol}`);
});

test('coaxial curved-face chamfers: cylinder×cone (equal & asymmetric) and concave cone×cone match exact analytical Pappus volumes', () => {
  // 1. Convex cylinder (r=10, y=0..10) x cone ((10,10)->(5,20)):
  // Slope unit vector into cone from (10, 10): w1 = (-5, 10) / sqrt(125) = (-1/sqrt(5), 2/sqrt(5))
  // Unit vector into cylinder from (10, 10): w0 = (0, -1)
  const coneBody = revolveProfile({
    id: 'cc',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [10, 0] },
      { kind: 'line', start: [10, 10] },
      { kind: 'line', start: [5, 20] },
      { kind: 'line', start: [0, 20] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const vBefore = brepMassProperties(coneBody, 1).volume;
  const edge = coneBody.edges.find(e => e.name.includes('side1') && e.name.includes('side2'));
  assert.ok(edge);

  // Equal chamfer d = 1
  const s5 = Math.sqrt(5);
  const pX = [10, 10];
  const pCyl = [10, 9];
  const pCone = [10 - 1 / s5, 10 + 2 / s5];
  const expectedRemoved = pappusTriangleVolume(pX, pCyl, pCone);
  const chEqual = finishBrepEdges(coneBody, [edge.name], 1, 'chamfer', 'ch_eq');
  assertStrictValid(chEqual, 'cylinder x cone equal chamfer');
  const gotRemoved = vBefore - brepMassProperties(chEqual, 1).volume;
  assert.ok(Math.abs(gotRemoved - expectedRemoved) < 1e-6, `cyl×cone equal removed ${gotRemoved} vs ${expectedRemoved}`);

  // Asymmetric two-distances chamfer (d1 = 1.5, d2 = 0.75)
  const chAsym = finishBrepEdges(coneBody, [edge.name], 1.5, 'chamfer', 'ch_as', {
    chamfer: { distance2: 0.75 },
  });
  assertStrictValid(chAsym, 'cylinder x cone asymmetric chamfer');
  const gotAsymRemoved = vBefore - brepMassProperties(chAsym, 1).volume;
  const candA = pappusTriangleVolume(pX, [10, 10 - 1.5], [10 - 0.75 / s5, 10 + 1.5 / s5]);
  const candB = pappusTriangleVolume(pX, [10, 10 - 0.75], [10 - 1.5 / s5, 10 + 3.0 / s5]);
  assert.ok(
    Math.min(Math.abs(gotAsymRemoved - candA), Math.abs(gotAsymRemoved - candB)) < 1e-6,
    `cyl×cone asymmetric removed ${gotAsymRemoved} vs (${candA}, ${candB})`,
  );

  // 2. Concave cone x cone hourglass waist at (7, 10), slopes to (12, 0) and (12, 20):
  const hourglass = revolveProfile({
    id: 'hg',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [12, 0] },
      { kind: 'line', start: [7, 10] },
      { kind: 'line', start: [12, 20] },
      { kind: 'line', start: [0, 20] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const vHgBefore = brepMassProperties(hourglass, 1).volume;
  const eWaist = hourglass.edges.find(e => e.name.includes('side1') && e.name.includes('side2'));
  assert.ok(eWaist);
  const d = 1.5;
  const hgAdded = pappusTriangleVolume(
    [7, 10],
    [7 + d / s5, 10 - (2 * d) / s5],
    [7 + d / s5, 10 + (2 * d) / s5],
  );
  const chWaist = finishBrepEdges(hourglass, [eWaist.name], d, 'chamfer', 'ch_w');
  assertStrictValid(chWaist, 'concave cone x cone chamfer');
  const gotAdded = brepMassProperties(chWaist, 1).volume - vHgBefore;
  assert.ok(Math.abs(gotAdded - hgAdded) < 1e-6, `concave cone×cone added ${gotAdded} vs ${hgAdded}`);
});

test('coaxial curved-face chamfers: cylinder×sphere, plane×sphere, and cylinder×torus pass strict B-rep validity and watertightness', () => {
  // 1. Cylinder x sphere domed top
  const domed = revolveProfile({
    id: 'dm',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [6, 0] },
      { kind: 'arc', start: [6, 10], center: [0, 2], direction: 'ccw' },
      { kind: 'line', start: [0, 12] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const eCylSph = domed.edges.find(e => e.name.includes('side1') && e.name.includes('side2'));
  assert.ok(eCylSph);
  const chDomed = finishBrepEdges(domed, [eCylSph.name], 1, 'chamfer', 'ch_dm');
  assertStrictValid(chDomed, 'cylinder x sphere chamfer');
  assertWatertightMesh(chDomed, 'cylinder x sphere chamfer');
  assert.ok(brepMassProperties(chDomed, 1).volume < brepMassProperties(domed, 1).volume);

  // 2. Plane x sphere hemisphere rim
  const hemi = revolveProfile({
    id: 'hm',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'arc', start: [8, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, 8] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const ePlSph = hemi.edges.find(e => e.name.includes('side0') && e.name.includes('side1'));
  assert.ok(ePlSph);
  const chHemi = finishBrepEdges(hemi, [ePlSph.name], 1, 'chamfer', 'ch_hm');
  assertStrictValid(chHemi, 'plane x sphere chamfer');
  assertWatertightMesh(chHemi, 'plane x sphere chamfer');
  assert.ok(brepMassProperties(chHemi, 1).volume < brepMassProperties(hemi, 1).volume);

  // 3. Cylinder x torus groove rim
  const grooved = revolveProfile({
    id: 'gr',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [10, 0] },
      { kind: 'arc', start: [10, 6], center: [12, 10], direction: 'cw' },
      { kind: 'line', start: [10, 14] },
      { kind: 'line', start: [10, 20] },
      { kind: 'line', start: [0, 20] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const eCylTor = grooved.edges.find(e => e.name.includes('side1') && e.name.includes('side2'));
  assert.ok(eCylTor);
  const chTor = finishBrepEdges(grooved, [eCylTor.name], 0.8, 'chamfer', 'ch_tor');
  assertStrictValid(chTor, 'cylinder x torus chamfer');
  assertWatertightMesh(chTor, 'cylinder x torus chamfer');
  assert.ok(brepMassProperties(chTor, 1).volume < brepMassProperties(grooved, 1).volume);

  // 4. Oversized chamfer exceeding face reach or curvature is refused cleanly
  assert.throws(
    () => finishBrepEdges(hemi, [ePlSph.name], 20, 'chamfer', 'ch_big'),
    e => e.code === 'INPUT' || e.code === 'GEOMETRY',
  );
});
