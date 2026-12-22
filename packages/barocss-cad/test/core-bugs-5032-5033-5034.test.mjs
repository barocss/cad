import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  filletEdgesResilient,
  revolveProfile,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import {
  createBoxBrep,
  createCylinderBrep,
} from '../dist/api/index.js';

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

test('#5034: pure box with two circular hole patterns minus axis-aligned box avoids 1-use StitchIncidenceError on top face (seed 4289)', () => {
  const w = 30.644191643223166, d = 43.219679083675146, h = 21.297784789465368;
  let body = createBoxBrep(w, d, h, { id: 'b0', origin: [-w / 2, -d / 2, 0] });

  for (let p = 0; p < 5; p++) {
    const a = (p * 2 * Math.PI) / 5;
    body = booleanAnalytic(
      body,
      createCylinderBrep(2.3232508823275566, 40, {
        id: `cp0_${p}`,
        center: [8.08248484088108 * Math.cos(a), 8.08248484088108 * Math.sin(a), -4],
      }),
      'difference',
      { id: `cpc0_${p}` },
    );
  }
  for (let p = 0; p < 4; p++) {
    const a = (p * 2 * Math.PI) / 4;
    body = booleanAnalytic(
      body,
      createCylinderBrep(2.3753843719605356, 40, {
        id: `cp1_${p}`,
        center: [10.896032638149336 * Math.cos(a), 10.896032638149336 * Math.sin(a), -4],
      }),
      'difference',
      { id: `cpc1_${p}` },
    );
  }
  assert.equal(checkBrep(body, { strict: true }).valid, true, 'pre-cut holed box must be strict-valid');
  const preVol = brepMassProperties(body, 1).volume;

  const rr = 6.2699966467916965, hh = 35.69843500480056, ox = 4.477425683289766, oy = -1.2980900555849075;
  const tool = createBoxBrep(rr * 2, rr * 1.8, hh, { id: 'tb2', origin: [ox - rr, oy - rr * 0.9, -3] });
  const out = booleanAnalytic(body, tool, 'difference', { id: 'bo2' });

  const chk = checkBrep(out, { strict: true });
  assert.equal(chk.valid, true, `post-cut body must be strict-valid: ${chk.issues.join('; ')}`);
  assertAllEdgesManifold(out);

  const postVol = brepMassProperties(out, 1).volume;
  const fineMeshVol = meshVolume(out, 32);
  assert.ok(postVol > 0 && postVol < preVol, `post-cut volume should decrease (${preVol} -> ${postVol})`);
  const relErr = Math.abs(postVol - fineMeshVol) / postVol;
  assert.ok(relErr < 1e-2, `analytic (${postVol}) vs fine mesh (${fineMeshVol}) relErr=${relErr} must be < 1e-2`);
});

test('#5033: circular cylinder pattern cut through filleted partial-revolve ring keeps edges strictly on surface (seed 3869)', () => {
  let body = revolveProfile({
    id: 'rv',
    profile: [
      { kind: 'line', start: [8.846458132378757, 0], end: [24.312062649987638, 0] },
      { kind: 'line', start: [24.312062649987638, 0], end: [22.312062649987638, 26.76372366398573] },
      { kind: 'line', start: [22.312062649987638, 26.76372366398573], end: [8.846458132378757, 26.76372366398573] },
      { kind: 'line', start: [8.846458132378757, 26.76372366398573], end: [8.846458132378757, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 310,
  });
  body = filletEdgesResilient(body, ['rv.side0#1|rv.start'], 0.8336782980244606, { id: 'f0' }).brep;
  assert.equal(checkBrep(body, { strict: true }).valid, true, 'post-fillet partial revolve must be strict-valid');
  const preVol = brepMassProperties(body, 1).volume;

  for (let p = 0; p < 3; p++) {
    const a = (p * 2 * Math.PI) / 3;
    body = booleanAnalytic(
      body,
      createCylinderBrep(2.7031893669627607, 40, {
        id: `cp1_${p}`,
        center: [7.951265302719548 * Math.cos(a), 7.951265302719548 * Math.sin(a), -4],
      }),
      'difference',
      { id: `cpc1_${p}` },
    );
    const stepChk = checkBrep(body, { strict: true });
    assert.equal(stepChk.valid, true, `pattern step ${p} must be strict-valid: ${stepChk.issues.join('; ')}`);
  }

  assertAllEdgesManifold(body);
  const postVol = brepMassProperties(body, 1).volume;
  const fineMeshVol = meshVolume(body, 32);
  assert.ok(postVol > 0 && postVol < preVol, `post-pattern volume should decrease (${preVol} -> ${postVol})`);
  const relErr = Math.abs(postVol - fineMeshVol) / postVol;
  assert.ok(relErr < 1e-2, `analytic (${postVol}) vs fine mesh (${fineMeshVol}) relErr=${relErr} must be < 1e-2`);
});

test('#5032: mirrored partial-revolve ring difference avoids 1-use StitchIncidenceError on coplanar cylinder seam (seed 3323)', () => {
  const runCase = (withMirror) => {
    let body = revolveProfile({
      id: 'rv',
      profile: [
        { kind: 'line', start: [7.579510057345033, 0], end: [22.79274428077042, 0] },
        { kind: 'line', start: [22.79274428077042, 0], end: [22.79274428077042, 27.523059602826834] },
        { kind: 'line', start: [22.79274428077042, 27.523059602826834], end: [7.579510057345033, 27.523059602826834] },
        { kind: 'line', start: [7.579510057345033, 27.523059602826834], end: [7.579510057345033, 0] },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 212,
    });
    body = booleanAnalytic(body, createCylinderBrep(3.122452633571811, 40, { id: 'lp0_0', center: [-4.527465146733448, 0, -4] }), 'difference', { id: 'lpc0_0' });
    body = booleanAnalytic(body, createCylinderBrep(3.122452633571811, 40, { id: 'lp0_1', center: [4.527465146733448, 0, -4] }), 'difference', { id: 'lpc0_1' });
    if (withMirror) {
      body = transformBrep(body, { matrix: [-1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] }, '_m1');
    }
    assert.equal(checkBrep(body, { strict: true }).valid, true);
    return booleanAnalytic(body, createCylinderBrep(2.773727749590762, 40, { id: 'lp2_0', center: [-5.057283658301458, 0, -4] }), 'difference', { id: 'lpc2_0' });
  };

  const unmirrored = runCase(false);
  const mirrored = runCase(true);

  const chk = checkBrep(mirrored, { strict: true });
  assert.equal(chk.valid, true, `mirrored cut must be strict-valid: ${chk.issues.join('; ')}`);
  assertAllEdgesManifold(mirrored);

  const volMir = brepMassProperties(mirrored, 1).volume;
  const volUnmir = brepMassProperties(unmirrored, 1).volume;
  const fineMeshVol = meshVolume(mirrored, 32);
  assert.ok(volMir > 0, `mirrored volume must be positive (${volMir})`);
  const meshRelErr = Math.abs(volMir - fineMeshVol) / volMir;
  assert.ok(meshRelErr < 1e-2, `analytic (${volMir}) vs fine mesh (${fineMeshVol}) relErr=${meshRelErr} must be < 1e-2`);
  // Note: the 212° partial revolve starts at z=0 (+X) and sweeps 212°, so mirroring across X=0 is a distinct valid solid,
  // while both must be strict-valid closed manifold solids with positive volume.
  assert.ok(volUnmir > 0);
});
