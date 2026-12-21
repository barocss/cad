import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrepError,
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  filletEdgesResilient,
  mesh,
} from '../dist/index.js';
import {
  createBoxBrep,
  createCylinderBrep,
} from '../dist/api/index.js';
import { stlToStep } from '../dist/io/index.js';
import { selfIntersections } from '../dist/mesh/mesh-repair.js';

/** Build a watertight subdivided box [0..sx, 0..sy, 0..sz] with n x n grid per face. */
function buildSubdividedBoxMesh(sx, sy, sz, n = 4) {
  const pos = [];
  const idx = [];
  const keyMap = new Map();
  const addVert = (x, y, z) => {
    const key = `${Math.round(x * 1e6)}:${Math.round(y * 1e6)}:${Math.round(z * 1e6)}`;
    let id = keyMap.get(key);
    if (id === undefined) {
      id = pos.length / 3;
      pos.push(x, y, z);
      keyMap.set(key, id);
    }
    return id;
  };
  const addFace = (origin, uVec, vVec) => {
    const grid = [];
    for (let j = 0; j <= n; j++) {
      const row = [];
      for (let i = 0; i <= n; i++) {
        const u = i / n;
        const v = j / n;
        row.push(addVert(
          origin[0] + u * uVec[0] + v * vVec[0],
          origin[1] + u * uVec[1] + v * vVec[1],
          origin[2] + u * uVec[2] + v * vVec[2],
        ));
      }
      grid.push(row);
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = grid[j][i];
        const b = grid[j][i + 1];
        const c = grid[j + 1][i + 1];
        const d = grid[j + 1][i];
        idx.push(a, b, c, a, c, d);
      }
    }
  };
  // Outward-facing 6 faces of [0..sx] x [0..sy] x [0..sz]
  addFace([0, 0, sz], [sx, 0, 0], [0, sy, 0]);       // +Z
  addFace([0, sy, 0], [sx, 0, 0], [0, -sy, 0]);      // -Z
  addFace([0, 0, 0], [sx, 0, 0], [0, 0, sz]);        // -Y
  addFace([sx, sy, 0], [-sx, 0, 0], [0, 0, sz]);     // +Y
  addFace([sx, 0, 0], [0, sy, 0], [0, 0, sz]);       // +X
  addFace([0, sy, 0], [0, -sy, 0], [0, 0, sz]);      // -X
  return { positions: Float64Array.from(pos), indices: Uint32Array.from(idx) };
}

test('1. #5010: planar face with holes runs multi-ring crossing-chord repair during filletEdgesResilient', () => {
  // Exact 5-step cylinder/box/fillet/union/difference/fillet sequence from #5010
  let body = createCylinderBrep(16, 24, { id: 'c0', center: [0, 0, 0] });
  body = booleanAnalytic(
    body,
    createBoxBrep(10, 10, 8, {
      id: 't0',
      origin: [-14.106952224485577, -18.832816817378625, 8.276355036534369],
    }),
    'difference',
    { id: 'bo0' },
  );
  body = filletEdgesResilient(body, ['bo0.face#3|bo0.face#4'], 1.1, { id: 'f1' }).brep;
  body = booleanAnalytic(
    body,
    createBoxBrep(7, 10, 21, {
      id: 't2',
      origin: [-10.38959052786231, 3.585656857071443, 6.14773367755115],
    }),
    'union',
    { id: 'bo2' },
  );
  body = booleanAnalytic(
    body,
    createCylinderBrep(7, 30, {
      id: 'tc3',
      center: [6.596160489320755, 6.094112408906221, -3],
    }),
    'difference',
    { id: 'bo3' },
  );

  const preChk = checkBrep(body, { strict: true });
  assert.equal(preChk.valid, true, preChk.issues.join('; '));
  assert.equal(body.faces.length, 17);

  const res = filletEdgesResilient(body, ['bo0.face#4|bo0.face#5'], 1.1, { id: 'f4' });
  const postChk = checkBrep(res.brep, { strict: true });
  assert.equal(postChk.valid, true, postChk.issues.join('; '));
  const mass = brepMassProperties(res.brep, 1);
  assert.ok(mass.volume > 0, `expected positive volume, got ${mass.volume}`);
});

test('2. #5007: disjoint intersection empty B-rep contract across booleanAnalytic, checkBrep, and brepMassProperties', () => {
  const a = createBoxBrep(20, 20, 10, { origin: [0, 0, 0], id: 'boxA' });
  const b = createBoxBrep(20, 20, 10, { origin: [0, 0, 12], id: 'boxB' });

  // Default allowEmpty: true preserves backward-compatible empty B-rep return
  const inter = booleanAnalytic(a, b, 'intersection');
  assert.equal(inter.bodies.length, 0);
  assert.equal(inter.faces.length, 0);

  // Strict checkBrep rejects empty by default, accepts with allowEmpty: true
  const strictDefault = checkBrep(inter, { strict: true });
  assert.equal(strictDefault.valid, false);
  const strictAllowEmpty = checkBrep(inter, { strict: true, allowEmpty: true });
  assert.equal(strictAllowEmpty.valid, true, strictAllowEmpty.issues.join('; '));

  // brepMassProperties with allowEmpty: true returns clean zero mass properties
  const emptyMass = brepMassProperties(inter, 1, { allowEmpty: true });
  assert.equal(emptyMass.volume, 0);
  assert.equal(emptyMass.mass, 0);

  // Explicit allowEmpty: false raises structured BrepError with reason EMPTY_RESULT
  assert.throws(
    () => booleanAnalytic(a, b, 'intersection', { allowEmpty: false }),
    (err) => err instanceof BrepError && err.code === 'GEOMETRY' && err.reason === 'EMPTY_RESULT',
  );

  // Overlapping boxes still pass strict checkBrep and exact volume parity
  const c = createBoxBrep(20, 20, 10, { origin: [10, 0, 5], id: 'boxC' });
  const overlap = booleanAnalytic(a, c, 'intersection', { allowEmpty: false });
  const overlapChk = checkBrep(overlap, { strict: true });
  assert.equal(overlapChk.valid, true, overlapChk.issues.join('; '));
  const overlapVol = brepMassProperties(overlap, 1).volume;
  // Overlap is [10..20] x [0..20] x [5..10] = 10 * 20 * 5 = 1000 mm^3
  assert.ok(Math.abs(overlapVol - 1000) < 1e-6, `expected 1000 mm^3, got ${overlapVol}`);
});

test('3. #5003: bounded localized self-intersection pre-repair rescues 0.05 mm scan noise while still refusing deep pokes', () => {
  // Build a subdivided 20x20x20 box with a fine 0.04 mm bevel/fillet-like strip along x=20 & z=20
  // and perturb two non-adjacent vertices by +/-0.05 mm scan noise to create a shallow local crossing.
  const thinBox = buildSubdividedBoxMesh(20, 20, 20, 20);
  const thinNoisy = Float64Array.from(thinBox.positions);
  for (let v = 0; v < thinNoisy.length / 3; v++) {
    const x = thinNoisy[3 * v];
    const z = thinNoisy[3 * v + 2];
    if (Math.abs(x - 19) < 1e-6) thinNoisy[3 * v] = 19.99;
    if (Math.abs(x - 18) < 1e-6) thinNoisy[3 * v] = 19.97;
    if (Math.abs(z - 19) < 1e-6) thinNoisy[3 * v + 2] = 19.99;
    if (Math.abs(z - 18) < 1e-6) thinNoisy[3 * v + 2] = 19.97;
  }
  // Apply +/-0.05 mm scan noise at (19.97, 10, 20) so its incident top-face triangles poke shallowly
  // through the fixed x=20 wall (non-adjacent triangles sharing no vertex).
  for (let v = 0; v < thinNoisy.length / 3; v++) {
    const x = thinNoisy[3 * v];
    const y = thinNoisy[3 * v + 1];
    const z = thinNoisy[3 * v + 2];
    if (Math.abs(x - 19.97) < 1e-6 && Math.abs(y - 10) < 1e-6 && Math.abs(z - 20) < 1e-6) {
      thinNoisy[3 * v] += 0.05;
      thinNoisy[3 * v + 1] += 0.02;
      thinNoisy[3 * v + 2] -= 0.05;
    }
  }

  const preSi = selfIntersections(thinNoisy, thinBox.indices);
  assert.ok(preSi.count > 0, `expected shallow local self-intersection before repair, got ${preSi.count}`);

  // 3a. With repairSelfIntersections: false, must still throw SELF_INTERSECTING_MESH
  const strictRefuse = mesh.convert(
    { positions: thinNoisy, indices: thinBox.indices },
    { repairSelfIntersections: false },
  );
  assert.equal(strictRefuse.ok, false);
  assert.equal(strictRefuse.diagnostic?.diagnosticCode, 'SELF_INTERSECTING_MESH');

  // 3b. Default bounded repair rescues the 0.05 mm noisy mesh and produces valid STEP + B-Rep
  let reconstructed = null;
  let report = null;
  const step = stlToStep(
    { positions: thinNoisy, indices: thinBox.indices },
    {
      name: 'noisy_part',
      residualToleranceMM: 0.1,
      onResult: (res) => {
        reconstructed = res.brep;
        report = res.report;
      },
    },
  );
  assert.ok(step.includes('ISO-10303-21;') && step.includes('END-ISO-10303-21;'), 'expected valid STEP AP214/AP242 text');
  assert.ok(reconstructed, 'expected reconstructed B-Rep');
  const chk = checkBrep(reconstructed, { strict: true });
  assert.equal(chk.valid, true, chk.issues.join('; '));
  const vol = brepMassProperties(reconstructed, 1).volume;
  const cleanVol = 20 * 20 * 20;
  assert.ok(Math.abs(vol - cleanVol) / cleanVol < 0.02, `volume drift too high: ${vol} vs ${cleanVol}`);
  assert.ok(
    report.warnings.some(w => w.includes('Repaired') && w.includes('self-intersecting')),
    `expected repair warning, got: ${JSON.stringify(report.warnings)}`,
  );

  // 3c. Grossly corrupted / deep self-intersection (5 mm poke through bottom face) must STILL refuse cleanly
  const pokePos = Float64Array.from([
    0, 0, 0,   20, 0, 0,   20, 20, 0,   0, 20, 0,
    0, 0, 10,  20, 0, 10,  20, 20, 10,  0, 20, 10,
    10, 10, -5,
  ]);
  const pokeIdx = Uint32Array.from([
    0, 2, 1, 0, 3, 2,
    4, 5, 8, 5, 6, 8, 6, 7, 8, 7, 4, 8,
    0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ]);
  const deepRes = mesh.convert({ positions: pokePos, indices: pokeIdx });
  assert.equal(deepRes.ok, false);
  assert.equal(deepRes.diagnostic?.diagnosticCode, 'SELF_INTERSECTING_MESH');
  assert.ok((deepRes.diagnostic?.measured ?? 0) >= 4);
});
