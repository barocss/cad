import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  evaluateCadPart,
  exportStep,
  faceGeometry,
  importStep,
  loadCadPart,
  massPropertiesOf,
  reevaluate,
  saveCadPart,
} from '../dist/index.js';
import { Location, part } from '../dist/api/index.js';

const D = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit3 = v => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};

function verifyHoleOutput(doc, baseVolume, expectedDelta, opts = {}) {
  const snap = evaluateCadPart(doc);
  const out = snap.outputs.at(-1);
  assert.ok(out, 'expected solid output');
  const rep = checkBrep(out.brep, { strict: true });
  assert.equal(rep.valid, true, `strict B-rep invalid: ${rep.issues.join('; ')}`);

  const vol = massPropertiesOf(out).volume;
  const delta = baseVolume - vol;
  const tol = (opts.tol ?? 1e-6) * Math.max(1, baseVolume);
  assert.ok(
    Math.abs(delta - expectedDelta) <= tol,
    `volume delta ${delta} vs expected ${expectedDelta} (err ${Math.abs(delta - expectedDelta)})`,
  );

  if (opts.expectedAxis) {
    const want = unit3(opts.expectedAxis);
    const cylFaces = out.brep.faces
      .filter(f => f.name?.startsWith(`${opts.holeId ?? 'h'}.`))
      .map(f => faceGeometry(f))
      .filter(g => g.kind === 'cylinder');
    assert.ok(cylFaces.length > 0, 'expected cylindrical bore face(s)');
    for (const cyl of cylFaces) {
      assert.ok(
        Math.abs(Math.abs(dot3(unit3(cyl.a), want)) - 1) <= 1e-9,
        `bore axis ${cyl.a} not parallel to expected normal ${want}`,
      );
    }
  }

  if (opts.checkStep !== false) {
    const step = exportStep(out.brep);
    const imported = importStep(step);
    const stepRep = checkBrep(imported, { strict: true });
    assert.equal(stepRep.valid, true, `STEP round-trip invalid: ${stepRep.issues.join('; ')}`);
  }

  return { snap, out, vol };
}

function expectRefusal(doc, expectedCategory, messagePattern) {
  let caught = null;
  try {
    evaluateCadPart(doc);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `expected refusal (${expectedCategory}), but succeeded`);
  const cat = caught.details?.category ?? caught.code;
  assert.equal(cat, expectedCategory, `expected ${expectedCategory}, got ${cat}: ${caught.message}`);
  if (messagePattern) assert.match(caught.message, messagePattern);
}

test('XY control group and explicit axis remain 100% backwards-compatible', () => {
  const baseFeatures = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 15 },
  ];
  const baseVol = 50 * 30 * 15;

  // Default XY without face or axis stays upright and exact.
  const uprightSnap = evaluateCadPart(
    D([...baseFeatures, { id: 'h', kind: 'hole', target: 'e', center: [25, 15], radius: 4 }]),
  );
  assert.equal(uprightSnap.outputs[0].representation, 'upright');
  verifyHoleOutput(
    D([...baseFeatures, { id: 'h', kind: 'hole', target: 'e', center: [25, 15], radius: 4 }]),
    baseVol,
    Math.PI * 16 * 15,
    { expectedAxis: [0, 0, 1] },
  );

  // XY top face with omitted axis stays upright for through hole and exact for blind/csk/cbore.
  const topSnap = evaluateCadPart(
    D([...baseFeatures, { id: 'h', kind: 'hole', target: 'e', center: [25, 15], radius: 4, face: 'e.top' }]),
  );
  assert.equal(topSnap.outputs[0].representation, 'upright');
  verifyHoleOutput(
    D([...baseFeatures, { id: 'h', kind: 'hole', target: 'e', center: [25, 15], radius: 4, depth: 7, face: 'e.top' }]),
    baseVol,
    Math.PI * 16 * 7,
    { expectedAxis: [0, 0, 1] },
  );

  // Explicit axis on side face still works.
  verifyHoleOutput(
    D([...baseFeatures, { id: 'h', kind: 'hole', target: 'e', axis: 'y', center: [25, 7.5], radius: 3, depth: 8, face: 'e.side0' }]),
    baseVol,
    Math.PI * 9 * 8,
    { expectedAxis: [0, 1, 0] },
  );

  // Explicit axis contradicting a named face still refuses with SELECTION.
  expectRefusal(
    D([...baseFeatures, { id: 'h', kind: 'hole', target: 'e', axis: 'z', center: [25, 7.5], radius: 3, depth: 8, face: 'e.side0' }]),
    'SELECTION',
    /not a flat face square to the hole's axis/,
  );
});

test('XZ and YZ planar faces derive drilling direction automatically when axis is omitted', () => {
  const vBox = 50 * 30 * 15;
  const r = 3, R = 6, t = R - r;
  const cskCone = (Math.PI / 3) * t * (R * R + R * r + r * r);

  // XZ plane extrusion (normal = -Y)
  const pXZ = { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
  const baseXZ = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30], plane: pXZ },
    { id: 'e', kind: 'extrude', sketch: 's', height: 15 },
  ];
  verifyHoleOutput(
    D([...baseXZ, { id: 'h', kind: 'hole', target: 'e', center: [25, 15], radius: 4, face: 'e.top' }]),
    vBox,
    Math.PI * 16 * 15,
    { expectedAxis: [0, -1, 0] },
  );
  verifyHoleOutput(
    D([...baseXZ, { id: 'h', kind: 'hole', target: 'e', center: [25, 15], radius: 4, depth: 6, face: 'e.top' }]),
    vBox,
    Math.PI * 16 * 6,
    { expectedAxis: [0, -1, 0] },
  );
  verifyHoleOutput(
    D([
      ...baseXZ,
      { id: 'h1', kind: 'hole', target: 'e', center: [25, 15], radius: 3, face: 'e.top' },
      { id: 'h2', kind: 'hole', target: 'h1', center: [25, 15], radius: 6, depth: 5, face: 'e.top' },
    ]),
    vBox,
    Math.PI * 9 * 10 + Math.PI * 36 * 5,
    { holeId: 'h2', expectedAxis: [0, -1, 0] },
  );
  verifyHoleOutput(
    D([...baseXZ, { id: 'h', kind: 'hole', target: 'e', center: [25, 15], radius: r, depth: 10, countersink: 2 * R, face: 'e.top' }]),
    vBox,
    Math.PI * r * r * (10 - t) + cskCone,
    { expectedAxis: [0, -1, 0] },
  );

  // YZ plane extrusion (normal = +X)
  const pYZ = { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] };
  const baseYZ = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30], plane: pYZ },
    { id: 'e', kind: 'extrude', sketch: 's', height: 15 },
  ];
  verifyHoleOutput(
    D([...baseYZ, { id: 'h', kind: 'hole', target: 'e', center: [25, 15], radius: 4, face: 'e.top' }]),
    vBox,
    Math.PI * 16 * 15,
    { expectedAxis: [1, 0, 0] },
  );
  verifyHoleOutput(
    D([...baseYZ, { id: 'h', kind: 'hole', target: 'e', center: [25, 15], radius: r, countersink: 2 * R, face: 'e.top' }]),
    vBox,
    Math.PI * r * r * (15 - t) + cskCone,
    { expectedAxis: [1, 0, 0] },
  );

  // XY block side faces (side0 facing -Y, side1 facing +X) with axis omitted.
  const baseXY = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
  ];
  verifyHoleOutput(
    D([...baseXY, { id: 'h', kind: 'hole', target: 'b', center: [20, 10], radius: 3, depth: 8, face: 'b.side0' }]),
    40 * 30 * 20,
    Math.PI * 9 * 8,
    { expectedAxis: [0, -1, 0] },
  );
  verifyHoleOutput(
    D([...baseXY, { id: 'h', kind: 'hole', target: 'b', center: [15, 10], radius: 3, depth: 8, face: 'b.side1' }]),
    40 * 30 * 20,
    Math.PI * 9 * 8,
    { expectedAxis: [1, 0, 0] },
  );
});

test('35° oblique extrusion: through, blind, counterbore, countersink, parameter edit, and save/load round-trip', () => {
  const rad35 = (35 * Math.PI) / 180;
  const normal35 = [0, -Math.sin(rad35), Math.cos(rad35)];
  const obliquePlane = { origin: [0, 0, 0], normal: normal35, xAxis: [1, 0, 0] };
  const base35 = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30], plane: obliquePlane },
    { id: 'e', kind: 'extrude', sketch: 's', height: 15 },
  ];
  const baseVol = 50 * 30 * 15;
  const r = 3, R = 6, t = R - r;
  const cskCone = (Math.PI / 3) * t * (R * R + R * r + r * r);

  // Through
  verifyHoleOutput(
    D([...base35, { id: 'h', kind: 'hole', target: 'e', center: [25, 15], radius: 4, face: 'e.top' }]),
    baseVol,
    Math.PI * 16 * 15,
    { expectedAxis: normal35 },
  );

  // Blind
  verifyHoleOutput(
    D([...base35, { id: 'h', kind: 'hole', target: 'e', center: [25, 15], radius: 4, depth: 8, face: 'e.top' }]),
    baseVol,
    Math.PI * 16 * 8,
    { expectedAxis: normal35 },
  );

  // Counterbore (through pilot + blind counterbore)
  verifyHoleOutput(
    D([
      ...base35,
      { id: 'h1', kind: 'hole', target: 'e', center: [25, 15], radius: 3, face: 'e.top' },
      { id: 'h2', kind: 'hole', target: 'h1', center: [25, 15], radius: 6, depth: 5, face: 'e.top' },
    ]),
    baseVol,
    Math.PI * 9 * 10 + Math.PI * 36 * 5,
    { holeId: 'h2', expectedAxis: normal35 },
  );

  // Countersink (through + blind)
  verifyHoleOutput(
    D([...base35, { id: 'h', kind: 'hole', target: 'e', center: [25, 15], radius: r, countersink: 2 * R, face: 'e.top' }]),
    baseVol,
    Math.PI * r * r * (15 - t) + cskCone,
    { expectedAxis: normal35 },
  );
  const { snap } = verifyHoleOutput(
    D([
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30], plane: obliquePlane },
      { id: 'e', kind: 'extrude', sketch: 's', height: { parameter: 'H' } },
      { id: 'h', kind: 'hole', target: 'e', center: [25, 15], radius: r, depth: { parameter: 'D' }, countersink: 2 * R, face: 'e.top' },
    ], { H: 15, D: 10 }),
    baseVol,
    Math.PI * r * r * (10 - t) + cskCone,
    { expectedAxis: normal35 },
  );

  // Parameter re-evaluation updates oblique hole depth cleanly.
  const updated = reevaluate(snap, { parameters: { H: 20, D: 12 } });
  const updatedOut = updated.outputs.at(-1);
  assert.equal(checkBrep(updatedOut.brep, { strict: true }).valid, true);
  const updatedDelta = 50 * 30 * 20 - massPropertiesOf(updatedOut).volume;
  assert.ok(Math.abs(updatedDelta - (Math.PI * r * r * (12 - t) + cskCone)) <= 1e-4);

  // saveCadPart / loadCadPart round-trip preserves oblique hole geometry.
  const reloaded = loadCadPart(saveCadPart(updated));
  const reloadedOut = reloaded.outputs.at(-1);
  assert.equal(checkBrep(reloadedOut.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(massPropertiesOf(reloadedOut).volume - massPropertiesOf(updatedOut).volume) <= 1e-9);
});

test('45° split face, rotated bodies, and drafted walls drill cleanly normal to the face with STEP round-trip', () => {
  // 1. 45° sloped split face (x + z = 40)
  const baseSplit = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 40 },
    { id: 'sp', kind: 'split', target: 'b', normal: [1, 0, 1], at: 40 },
  ];
  const sp0 = evaluateCadPart(D(baseSplit)).outputs[0];
  const vSp0 = massPropertiesOf(sp0).volume;
  const cutFace = sp0.brep.faces.find(f => f.name?.startsWith('sp.'))?.name;
  assert.ok(cutFace);
  const n45 = [Math.SQRT1_2, 0, Math.SQRT1_2];

  // Through hole exiting bottom face as a 45° ellipse (exact Cavalieri volume).
  const L_center = 20 * Math.SQRT2 - 10;
  verifyHoleOutput(
    D([...baseSplit, { id: 'h', kind: 'hole', target: 'sp/0', center: [20, -10], radius: 4, face: cutFace }]),
    vSp0,
    Math.PI * 16 * L_center,
    { expectedAxis: n45 },
  );
  // Blind, counterbore, countersink on 45° split face.
  verifyHoleOutput(
    D([...baseSplit, { id: 'h', kind: 'hole', target: 'sp/0', center: [20, 0], radius: 4, depth: 8, face: cutFace }]),
    vSp0,
    Math.PI * 16 * 8,
    { expectedAxis: n45 },
  );
  verifyHoleOutput(
    D([
      ...baseSplit,
      { id: 'h1', kind: 'hole', target: 'sp/0', center: [20, 0], radius: 3, depth: 12, face: cutFace },
      { id: 'h2', kind: 'hole', target: 'h1', center: [20, 0], radius: 6, depth: 4, face: cutFace },
    ]),
    vSp0,
    Math.PI * 9 * 8 + Math.PI * 36 * 4,
    { holeId: 'h2', expectedAxis: n45 },
  );
  const r = 3, R = 6, t = R - r;
  const cskCone = (Math.PI / 3) * t * (R * R + R * r + r * r);
  verifyHoleOutput(
    D([...baseSplit, { id: 'h', kind: 'hole', target: 'sp/0', center: [20, 0], radius: r, depth: 10, countersink: 2 * R, face: cutFace }]),
    vSp0,
    Math.PI * r * r * (10 - t) + cskCone,
    { expectedAxis: n45 },
  );

  // 2. Vertical 45° XY mitre split (n = [1/√2, 1/√2, 0], n[2] === 0)
  const baseMitre = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 25 },
    { id: 'sp', kind: 'split', target: 'b', normal: [1, 1, 0], at: 40 },
  ];
  const m0 = evaluateCadPart(D(baseMitre)).outputs[0];
  verifyHoleOutput(
    D([...baseMitre, { id: 'h', kind: 'hole', target: 'sp/0', center: [0, 12.5], radius: 3, depth: 8, face: 'sp.cut.top' }]),
    massPropertiesOf(m0).volume,
    Math.PI * 9 * 8,
    { expectedAxis: [Math.SQRT1_2, Math.SQRT1_2, 0] },
  );

  // 3. Compound rotated body (30° about X, then 25° about Y — tri-axial normal)
  const baseRot = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 15 },
    { id: 'r1', kind: 'rotate', target: 'b', axis: 'x', angle: 30 },
    { id: 'r2', kind: 'rotate', target: 'r1', axis: 'y', angle: 25 },
  ];
  const rotOut = evaluateCadPart(D(baseRot)).outputs[0];
  const rotTop = rotOut.brep.faces.find(f => f.name === 'b.top');
  const rotGeo = faceGeometry(rotTop);
  assert.equal(rotGeo.kind, 'plane');
  const nRot = unit3(rotGeo.n);
  const hRot = Math.hypot(nRot[0], nRot[1]);
  const uRot = [-nRot[1] / hRot, nRot[0] / hRot, 0];
  const vRot = [
    nRot[1] * uRot[2] - nRot[2] * uRot[1],
    nRot[2] * uRot[0] - nRot[0] * uRot[2],
    nRot[0] * uRot[1] - nRot[1] * uRot[0],
  ];
  // Compute center of b.top from its loop vertices.
  const topLoops = new Set(rotTop.loops);
  const topCoedges = new Set(rotOut.brep.loops.filter(l => topLoops.has(l.id)).flatMap(l => l.coedges));
  const topEdges = new Set(rotOut.brep.coedges.filter(c => topCoedges.has(c.id)).map(c => c.edge));
  const pts = rotOut.brep.edges.filter(e => topEdges.has(e.id)).map(e => e.curve.controlPoints[0]);
  const mid = [0, 1, 2].map(i => pts.reduce((s, p) => s + p[i], 0) / pts.length);
  const dRot = dot3(mid, nRot);
  const origRot = nRot.map(x => x * dRot);
  const cRot = [dot3(mid.map((x, i) => x - origRot[i]), uRot), dot3(mid.map((x, i) => x - origRot[i]), vRot)];
  verifyHoleOutput(
    D([...baseRot, { id: 'h', kind: 'hole', target: 'r2', center: cRot, radius: 4, face: 'b.top' }]),
    40 * 30 * 15,
    Math.PI * 16 * 15,
    { expectedAxis: nRot },
  );

  // 4. Drafted wall (10° draft on b.side0)
  const baseDraft = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 24 },
    { id: 'dr', kind: 'draft', target: 'b', faces: ['b.side0'], angle: 10 },
  ];
  const drOut = evaluateCadPart(D(baseDraft)).outputs[0];
  const drFace = drOut.brep.faces.find(f => f.name?.startsWith('dr.'))?.name;
  assert.ok(drFace);
  const drGeo = faceGeometry(drOut.brep.faces.find(f => f.name === drFace));
  verifyHoleOutput(
    D([...baseDraft, { id: 'h', kind: 'hole', target: 'dr', center: [20, 12], radius: 3, depth: 8, face: drFace }]),
    massPropertiesOf(drOut).volume,
    Math.PI * 9 * 8,
    { expectedAxis: drGeo.n },
  );
});

test('D148b overhang clearance and explicit refusals are preserved on oblique and non-planar faces', () => {
  // Oblique plate with overhanging lip above b.top along oblique normal (exact D148b geometry rotated 35° about X).
  const rad35 = (35 * Math.PI) / 180;
  const p35 = { origin: [0, 0, 0], normal: [0, -Math.sin(rad35), Math.cos(rad35)], xAxis: [1, 0, 0] };
  const overhungOblique = gap => [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 60 },
    { id: 'ps', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [4, 4] },
    { id: 'post', kind: 'extrude', sketch: 'ps', height: gap, from: 60 },
    { id: 'qs', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
    { id: 'lip', kind: 'extrude', sketch: 'qs', height: 1.5, from: 60 + gap },
    { id: 'u1', kind: 'union', target: 'b', tool: 'post' },
    { id: 'u', kind: 'union', target: 'u1', tool: 'lip' },
    { id: 'rot', kind: 'rotate', target: 'u', axis: 'x', angle: 35 },
  ];
  const baseSafe = massPropertiesOf(evaluateCadPart(D(overhungOblique(0.5))).outputs.at(-1)).volume;
  verifyHoleOutput(
    D([...overhungOblique(0.5), { id: 'h', kind: 'hole', target: 'rot', center: [12, 12], radius: 3, depth: 55, face: 'b.top' }]),
    baseSafe,
    Math.PI * 9 * 55,
    { checkStep: false },
  );
  expectRefusal(
    D([...overhungOblique(0.0005), { id: 'h', kind: 'hole', target: 'rot', center: [12, 12], radius: 3, depth: 55, face: 'b.top' }]),
    'GEOMETRY',
    /\[OBSTRUCTED_ABOVE\]/,
  );

  // Curved (non-planar) face refused whether axis is omitted or explicit.
  const cyl = [
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
    { id: 'c', kind: 'extrude', sketch: 's', height: 20 },
  ];
  expectRefusal(
    D([...cyl, { id: 'h', kind: 'hole', target: 'c', center: [0, 10], radius: 2, face: 'c.side0' }]),
    'SELECTION',
    /not a flat face/,
  );
  expectRefusal(
    D([...cyl, { id: 'h', kind: 'hole', target: 'c', axis: 'x', center: [0, 10], radius: 2, face: 'c.side0' }]),
    'SELECTION',
    /not a flat face square to the hole's axis/,
  );

  // Explicit axis on oblique face refused.
  const base35 = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30], plane: p35 },
    { id: 'e', kind: 'extrude', sketch: 's', height: 15 },
  ];
  expectRefusal(
    D([...base35, { id: 'h', kind: 'hole', target: 'e', axis: 'z', center: [25, 15], radius: 4, face: 'e.top' }]),
    'SELECTION',
    /not a flat face square to the hole's axis/,
  );

  // `side` on oblique face refused.
  expectRefusal(
    D([...base35, { id: 'h', kind: 'hole', target: 'e', side: 'max', center: [25, 15], radius: 4, face: 'e.top' }]),
    'INPUT',
    /cannot be used with oblique face/,
  );

  // Conflicting `side` on derived cardinal XZ face refused.
  const pXZ = { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
  expectRefusal(
    D([
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30], plane: pXZ },
      { id: 'e', kind: 'extrude', sketch: 's', height: 15 },
      { id: 'h', kind: 'hole', target: 'e', side: 'max', center: [25, 15], radius: 4, face: 'e.top' },
    ]),
    'INPUT',
    /does not match e\.top/,
  );

  // Missing face refused.
  expectRefusal(
    D([...base35, { id: 'h', kind: 'hole', target: 'e', center: [25, 15], radius: 4, face: 'e.missing' }]),
    'REFERENCE',
    /no face e\.missing/,
  );

  // Hole missing the oblique target refused.
  expectRefusal(
    D([...base35, { id: 'h', kind: 'hole', target: 'e', center: [200, 200], radius: 4, face: 'e.top' }]),
    'SELECTION',
    /misses the target/,
  );
});

test('fluent Part API hole() supports oblique planar faces and still refuses curved faces', () => {
  const drilled = part('oblique')
    .box({ w: 50, d: 30, h: 15 })
    .moved(Location.of({ rotation: [35, 0, 0] }))
    .hole(b => b.faces().where(f => f.name === 'extrude1.top'), { d: 8, x: 25, y: 15, depth: 8 });
  const vol = drilled.mass({ density: 1 }).volume;
  assert.ok(Math.abs(50 * 30 * 15 - vol - Math.PI * 16 * 8) <= 1e-4);

  assert.throws(
    () => part('cyl').cylinder({ r: 10, h: 20 }).hole(b => b.faces().curved().first(), { d: 4, x: 0, y: 10 }),
    /flat face/,
  );
});
