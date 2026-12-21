import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrepError,
  booleanAnalytic,
  brepMassProperties,
  captureEntitySignature,
  captureSemanticEntitySignature,
  checkBrep,
  filletEdgesResilient,
  resolveEntityV3,
  revolveProfile,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import {
  createBoxBrep,
  createCylinderBrep,
} from '../dist/api/index.js';
import {
  clampU,
  clampV,
  invertOn,
  normalOn,
  pointOn,
  sheetOf,
} from '../dist/blend/rolling-ball-sheet.js';

function meshVolume(brep, segmentsPerQuarter = 32) {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter });
  const p = mesh.positions;
  const ix = mesh.indices;
  let vol6 = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const bx = p[b], by = p[b + 1], bz = p[b + 2];
    const cx = p[c], cy = p[c + 1], cz = p[c + 2];
    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return Math.abs(vol6) / 6;
}

function assertAllEdgesManifold(brep) {
  const uses = new Map();
  for (const c of brep.coedges) {
    const rec = uses.get(c.edge) ?? { fwd: 0, rev: 0 };
    if (c.sense === 'forward') rec.fwd++;
    else rec.rev++;
    uses.set(c.edge, rec);
  }
  for (const e of brep.edges) {
    const rec = uses.get(e.id) ?? { fwd: 0, rev: 0 };
    assert.equal(rec.fwd, 1, `edge ${e.name ?? e.id} expected 1 forward use, got ${rec.fwd}`);
    assert.equal(rec.rev, 1, `edge ${e.name ?? e.id} expected 1 reversed use, got ${rec.rev}`);
  }
}

test('#5015: filletEdgesResilient on partial-revolve conical frustum cap edge produces strict-valid manifold solid across angles', () => {
  for (const angle of [213, 243, 262, 337, 339]) {
    const body = revolveProfile({
      id: 'rv',
      profile: [
        { kind: 'line', start: [8, 0], end: [22, 0] },
        { kind: 'line', start: [22, 0], end: [20, 26] },
        { kind: 'line', start: [20, 26], end: [8, 26] },
        { kind: 'line', start: [8, 26], end: [8, 0] },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle,
    });
    assert.equal(checkBrep(body, { strict: true }).valid, true, `pre-fillet angle=${angle} must be valid`);
    const preVol = brepMassProperties(body, 1).volume;

    const res = filletEdgesResilient(body, ['rv.side1#1|rv.start'], 1.5, { id: 'f0' });
    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `post-fillet angle=${angle} must be strict-valid: ${chk.issues.join('; ')}`);
    assert.equal(res.strategy, 'direct', `angle=${angle} should succeed via direct strategy`);
    assertAllEdgesManifold(res.brep);

    const postVol = brepMassProperties(res.brep, 1).volume;
    const fineMeshVol = meshVolume(res.brep, 32);
    assert.ok(postVol > 0 && postVol < preVol, `angle=${angle} volume should decrease cleanly (${preVol} -> ${postVol})`);
    const relErr = Math.abs(postVol - fineMeshVol) / postVol;
    assert.ok(relErr < 1e-2, `angle=${angle} analytic (${postVol}) vs fine mesh (${fineMeshVol}) relErr=${relErr} must be < 1e-2`);
  }
});

test('#5012: filletEdgesResilient on seed 1402 never throws "Parameter is outside the knot domain"', () => {
  let body = revolveProfile({
    id: 'rv',
    profile: [
      { kind: 'line', start: [7, 0], end: [22, 0] },
      { kind: 'line', start: [22, 0], end: [20, 28] },
      { kind: 'line', start: [20, 28], end: [7, 28] },
      { kind: 'line', start: [7, 28], end: [7, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 279,
  });
  for (let p = 0; p < 2; p++) {
    body = booleanAnalytic(body, createCylinderBrep(4, 34, { id: `lp0_${p}`, center: [-4 + p * 8, 0, -3] }), 'difference', { id: `lpc0_${p}` });
  }
  const rx = -11.798900794237852 * Math.PI / 180;
  const ry = 7.247544853016734 * Math.PI / 180;
  const rz = 46.26967386575416 * Math.PI / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  const M = [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
  const cut = transformBrep(
    createCylinderBrep(4, 34, { id: 'tc1', center: [2.2872614923864605, 1.2021945366170257, -3] }),
    { matrix: M, offset: [0, 0, 0] },
    '_rt1',
  );
  body = booleanAnalytic(body, cut, 'difference', { id: 'bo1' });
  for (let p = 0; p < 2; p++) {
    body = booleanAnalytic(body, createCylinderBrep(3.5, 34, { id: `lp2_${p}`, center: [-5.5 + p * 11, 0, -3] }), 'difference', { id: `lpc2_${p}` });
  }
  assert.equal(checkBrep(body, { strict: true }).valid, true);

  let succeeded = false;
  let refusedCleanly = false;
  try {
    const res = filletEdgesResilient(body, ['lpc0_0.face#2|lpc0_1.face'], 1.5, { id: 'f3' });
    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `seed 1402 fillet result must be strict-valid: ${chk.issues.join('; ')}`);
    const vol = brepMassProperties(res.brep, 1).volume;
    const mVol = meshVolume(res.brep, 32);
    assert.ok(Math.abs(vol - mVol) / vol < 1e-2, `seed 1402 volume parity error too high`);
    succeeded = true;
  } catch (err) {
    assert.ok(err instanceof BrepError, `expected BrepError refusal, got ${err?.constructor?.name}: ${err?.message}`);
    assert.ok(!/outside the knot domain/i.test(err.message), `must never throw knot-domain error: ${err.message}`);
    refusedCleanly = true;
  }
  assert.ok(succeeded || refusedCleanly, 'seed 1402 must either succeed validly or refuse cleanly');
});

test('#5012: rolling-ball sheet guards non-finite parameters and boundary wrap without throwing knot-domain error', () => {
  const cyl = createCylinderBrep(10, 20, { id: 'sh_cyl', center: [0, 0, 0] });
  const side = cyl.faces.find(f => {
    const pts = f.surface.controlPoints.flat();
    return pts.some(p => Math.abs(p[2]) < 0.1) && pts.some(p => Math.abs(p[2] - 20) < 0.1);
  });
  const s = sheetOf(side.surface, side.sense);

  assert.ok(Number.isFinite(clampU(s, Number.NaN)));
  assert.ok(Number.isFinite(clampV(s, Number.POSITIVE_INFINITY)));
  assert.doesNotThrow(() => pointOn(s, Number.NaN, Number.NaN));
  assert.doesNotThrow(() => pointOn(s, s.u0 - 1e-16, s.v1 + 1e-16));
  assert.doesNotThrow(() => normalOn(s, Number.NaN, s.v0));
  assert.doesNotThrow(() => normalOn(s, s.u0, s.v0));
  assert.doesNotThrow(() => normalOn(s, s.u1, s.v1));
  const uv = invertOn(s, [Number.NaN, 0, 10], [Number.NaN, Number.POSITIVE_INFINITY]);
  assert.ok(Number.isFinite(uv[0]) && Number.isFinite(uv[1]));
});

test('#5016: fingerprintBrep & captureEntitySignature compute area-weighted planar centroid and resolveEntityV3 ranks true face #1', () => {
  let model = booleanAnalytic(
    createBoxBrep(100, 24, 6, { id: 'rb', origin: [0, 0, 0] }),
    createBoxBrep(100, 10, 10, { id: 'r1', origin: [0, 0, 6] }),
    'union',
    { id: 'u1' },
  );
  model = booleanAnalytic(
    model,
    createBoxBrep(100, 10, 10, { id: 'r2', origin: [0, 14, 6] }),
    'union',
    { id: 'u2' },
  );

  const rib1Top = model.faces.find(f =>
    f.surface.controlPoints.flat().every(p => Math.abs(p[2] - 16) < 1e-4 && p[1] <= 10.1),
  );
  assert.ok(rib1Top, 'rib1Top face must exist');
  const sigBefore = captureEntitySignature(model, rib1Top.id, 'face');
  assert.ok(sigBefore, 'sigBefore must exist');

  // Drill 8 tiny holes (R=0.6mm, <0.9% area total) clustered at x=5..19 on rib1
  let mutated = model;
  for (let i = 0; i < 8; i++) {
    mutated = booleanAnalytic(
      mutated,
      createCylinderBrep(0.6, 20, { id: `mh${i}`, center: [5 + i * 2, 5, -2] }),
      'difference',
      { id: `mu_h${i}` },
    );
  }
  assert.equal(checkBrep(mutated, { strict: true }).valid, true);

  const rib1After = mutated.faces.find(f =>
    f.surface.controlPoints.flat().every(p => Math.abs(p[2] - 16) < 1e-4 && p[1] <= 10.1),
  );
  assert.ok(rib1After, 'rib1After face must exist');

  const sigAfter = captureEntitySignature(mutated, rib1After.id, 'face');
  const semAfter = captureSemanticEntitySignature(mutated, 'face', rib1After.id);
  assert.ok(sigAfter && semAfter);

  assert.ok(
    Math.abs(sigAfter.centroid[0] - 50.34) < 2.0,
    `lineage centroid x=${sigAfter.centroid[0].toFixed(2)} must stay within 2.0 mm of 50.34 mm`,
  );
  assert.ok(
    Math.abs(sigAfter.centroid[0] - semAfter.centroid[0]) < 0.1,
    `lineage centroid (${sigAfter.centroid[0].toFixed(3)}) must match semantic centroid (${semAfter.centroid[0].toFixed(3)})`,
  );

  const noLineage = { ...mutated, lineage: undefined };
  const v3 = resolveEntityV3(model, noLineage, rib1Top.id, { kind: 'face', signature: sigBefore });
  assert.ok(v3.candidates.length > 0, 'resolveEntityV3 must return candidates');
  const trueRank = v3.candidates.findIndex(c => c.entityId === rib1After.name) + 1;
  assert.equal(trueRank, 1, `true face ${rib1After.name} must rank #1, got #${trueRank}`);
  assert.ok(v3.candidates[0].distanceMM < 2.0, `rank-1 candidate distanceMM=${v3.candidates[0].distanceMM} must be < 2.0 mm`);
});

test('#5011: captureSemanticEntitySignature computes accurate curved, holed, and facet face areas (< 1e-2 relative error)', () => {
  // 1. Half-cylinder lateral face (R = 20 mm, H = 30 mm) -> exact area = pi * 20 * 30 = 1884.96 mm^2
  const cyl = createCylinderBrep(20, 30, { id: 'tcyl', center: [0, 0, 0] });
  assert.equal(checkBrep(cyl, { strict: true }).valid, true);
  const side = cyl.faces.find(f => {
    const pts = f.surface.controlPoints.flat();
    return pts.some(p => Math.abs(p[2]) < 0.1) && pts.some(p => Math.abs(p[2] - 30) < 0.1);
  });
  const cSig = captureSemanticEntitySignature(cyl, 'face', side.id);
  const exactHalf = Math.PI * 20 * 30;
  const cylRelErr = Math.abs(cSig.areaOrLengthMM - exactHalf) / exactHalf;
  assert.ok(cylRelErr < 1e-2, `half-cylinder area=${cSig.areaOrLengthMM.toFixed(2)} vs exact=${exactHalf.toFixed(2)} (relErr=${cylRelErr})`);

  // 2. Quarter-torus face (R = 20 mm, r = 6 mm, 4 faces) -> exact area = pi^2 * 20 * 6 = 1184.35 mm^2
  const torus = revolveProfile({
    id: 'tor',
    profile: [
      { kind: 'arc', start: [26, 0], center: [20, 0], direction: 'ccw' },
      { kind: 'arc', start: [14, 0], center: [20, 0], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  assert.equal(checkBrep(torus, { strict: true }).valid, true);
  const tSig = captureSemanticEntitySignature(torus, 'face', torus.faces[0].id);
  const exactTorusQ = (4 * Math.PI * Math.PI * 20 * 6) / torus.faces.length;
  const torusRelErr = Math.abs(tSig.areaOrLengthMM - exactTorusQ) / exactTorusQ;
  assert.ok(torusRelErr < 1e-2, `quarter-torus area=${tSig.areaOrLengthMM.toFixed(2)} vs exact=${exactTorusQ.toFixed(2)} (relErr=${torusRelErr})`);

  // 3. Planar face with inner hole loop (40x40 plate minus R=5 hole -> 1600 - 25*pi = 1521.46 mm^2)
  const plateWithHole = booleanAnalytic(
    createBoxBrep(40, 40, 10, { id: 'pl', origin: [0, 0, 0] }),
    createCylinderBrep(5, 20, { id: 'hl', center: [20, 20, -5] }),
    'difference',
    { id: 'pl_h' },
  );
  assert.equal(checkBrep(plateWithHole, { strict: true }).valid, true);
  const topFace = plateWithHole.faces.find(f =>
    f.surface.controlPoints.flat().every(p => Math.abs(p[2] - 10) < 1e-4),
  );
  const pSig = captureSemanticEntitySignature(plateWithHole, 'face', topFace.id);
  const exactPlateArea = 40 * 40 - Math.PI * 25;
  const plateRelErr = Math.abs(pSig.areaOrLengthMM - exactPlateArea) / exactPlateArea;
  assert.ok(plateRelErr < 1e-2, `holed planar face area=${pSig.areaOrLengthMM.toFixed(2)} vs exact=${exactPlateArea.toFixed(2)} (relErr=${plateRelErr})`);

  // 4. Curved cylinder face with an inner hole (cross-bore R=4 along Y through R=20 cylinder wall)
  const crossBore = transformBrep(
    createCylinderBrep(4, 60, { id: 'xb', center: [0, 0, -30] }),
    { matrix: [1, 0, 0, 0, 0, 1, 0, -1, 0], offset: [0, 0, 15] },
    '_xbt',
  );
  const cylWithHole = booleanAnalytic(cyl, crossBore, 'difference', { id: 'cyl_h' });
  assert.equal(checkBrep(cylWithHole, { strict: true }).valid, true);
  const holedSide = cylWithHole.faces.find(f => f.loops.length >= 2);
  assert.ok(holedSide, 'cylWithHole must have a curved face with an inner hole loop');
  const chSig = captureSemanticEntitySignature(cylWithHole, 'face', holedSide.id);
  // Exact hole patch area on R=20 cylinder cut by R=4 orthogonal bore is slightly larger than pi*16 (~50.5 mm^2)
  const expectedApprox = exactHalf - Math.PI * 16;
  const chRelErr = Math.abs(chSig.areaOrLengthMM - expectedApprox) / expectedApprox;
  assert.ok(chRelErr < 1e-2, `holed curved face area=${chSig.areaOrLengthMM.toFixed(2)} vs ~${expectedApprox.toFixed(2)} (relErr=${chRelErr})`);
});
