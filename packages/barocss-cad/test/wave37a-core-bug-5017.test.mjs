import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  filletEdgesResilient,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import {
  createBoxBrep,
  createCylinderBrep,
} from '../dist/api/index.js';

function rotMat(rx, ry, rz) {
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  return [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
}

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

test('#5017: clipTool cylinder-end subtraction avoids StitchIncidenceError and yields strict-valid manifold fillet with fine-mesh volume parity', () => {
  const box = createBoxBrep(57.283, 42.173, 25.739, { origin: [-28.6415, -21.0865, 0], id: 'box' });
  const cyl1 = transformBrep(createCylinderBrep(5.034, 39.675, { id: 'c1' }), {
    matrix: rotMat(-0.04427771707996726, -0.02820292552933097, -0.11787479859776795),
    offset: [-0.194, -6.233, -3],
  });
  const cyl2 = createCylinderBrep(7.118, 33.714, { center: [-1.544, -1.979, -3], id: 'c2' });

  const b1 = booleanAnalytic(box, cyl1, 'difference', { id: 'bo0' });
  const body = booleanAnalytic(b1, cyl2, 'union', { id: 'bo1' });
  assert.equal(checkBrep(body, { strict: true }).valid, true, 'pre-fillet body must be strict-valid');
  const preVol = brepMassProperties(body, 1).volume;

  const res = filletEdgesResilient(body, ['bo0.face#2|bo0.face#5#2'], 1.396, { id: 'f2' });
  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `post-fillet body must be strict-valid: ${chk.issues.join('; ')}`);
  assert.equal(res.strategy, 'direct', 'should succeed via direct strategy');
  assertAllEdgesManifold(res.brep);

  const postVol = brepMassProperties(res.brep, 1).volume;
  const fineMeshVol = meshVolume(res.brep, 32);
  assert.ok(postVol > 0 && postVol < preVol, `post-fillet volume should decrease cleanly (${preVol} -> ${postVol})`);
  const relErr = Math.abs(postVol - fineMeshVol) / postVol;
  assert.ok(relErr < 1e-2, `analytic (${postVol}) vs fine mesh (${fineMeshVol}) relErr=${relErr} must be < 1e-2`);
});
