import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  coTessellateBrepWatertight,
  evaluateCadPart,
  evaluateSurface,
  prismaticFromProfile,
  revolveProfile,
} from '@barocss/cad';
import { applyConvergentMeshFeature, meshToBrep } from '../src/index.ts';

function makeTorusMesh(R, r, uSegs, vSegs) {
  const positions = [];
  const indices = [];
  for (let i = 0; i < uSegs; i++) {
    const u = (2 * Math.PI * i) / uSegs;
    const cu = Math.cos(u);
    const su = Math.sin(u);
    for (let j = 0; j < vSegs; j++) {
      const v = (2 * Math.PI * j) / vSegs;
      const rho = R + r * Math.cos(v);
      positions.push([rho * cu, rho * su, r * Math.sin(v)]);
    }
  }
  for (let i = 0; i < uSegs; i++) {
    const ni = (i + 1) % uSegs;
    for (let j = 0; j < vSegs; j++) {
      const nj = (j + 1) % vSegs;
      const a = i * vSegs + j;
      const b = ni * vSegs + j;
      const c = ni * vSegs + nj;
      const d = i * vSegs + nj;
      indices.push(a, b, c, a, c, d);
    }
  }
  return { id: 'torus_scan', positions, indices };
}

test('#4401: meshToBrep reconstructs datum-plane-cut half torus (with and without cylindrical hole) as exact closed analytic solid with trimmed vRange', () => {
  const R = 20;
  const r = 6;
  const exactHalfVol = Math.PI * Math.PI * R * r * r; // ~7106.115 mm^3
  const torusScan = makeTorusMesh(R, r, 36, 20);

  const cut = applyConvergentMeshFeature(torusScan, {
    kind: 'datum-plane-cut',
    origin: [0, 0, 0],
    normal: [0, 0, 1],
  });
  assert.equal(cut.watertight, true);

  const res = meshToBrep(cut.mesh);
  assert.equal(res.strictCheck.valid, true, JSON.stringify(res.strictCheck.issues));
  assert.equal(res.brep.shells.length, 1);
  assert.equal(res.brep.shells[0].closed, true);

  const vol = brepMassProperties(res.brep, 1).volume;
  assert.ok(
    Math.abs(vol - exactHalfVol) / exactHalfVol < 0.01,
    `expected analytic half-torus volume ~${exactHalfVol.toFixed(2)}, got ${vol.toFixed(2)}`,
  );

  const torusReg = res.regions.find((reg) => reg.primitive.kind === 'torus');
  assert.ok(torusReg && torusReg.primitive.kind === 'torus');
  assert.ok(torusReg.primitive.vRange, 'expected partial vRange on half-torus primitive');
  const [v0, v1] = torusReg.primitive.vRange;
  assert.ok(Math.abs(v1 - v0 - Math.PI) < 0.05, `expected ~pi sweep, got ${v1 - v0}`);
  // Trimmed NURBS surface samples must all lie in z <= 1e-3 (lower half only, never upper half!)
  for (const u of [0.1, 0.5, 0.9]) {
    for (const v of [0.1, 0.5, 0.9]) {
      const pt = evaluateSurface(torusReg.surface, u, v);
      assert.ok(pt[2] <= 1e-3, `trimmed half-torus NURBS leaked into z > 0: z=${pt[2]}`);
    }
  }

  // With through cylindrical hole on the half-torus
  const cutHole = applyConvergentMeshFeature(cut.mesh, {
    kind: 'cylindrical-hole',
    origin: [20, 0, -10],
    axis: [0, 0, 1],
    radius: 3,
    height: 20,
  });
  assert.equal(cutHole.watertight, true);
  const resHole = meshToBrep(cutHole.mesh);
  assert.equal(resHole.strictCheck.valid, true, JSON.stringify(resHole.strictCheck.issues));
  assert.equal(resHole.brep.shells.length, 1);
  assert.equal(resHole.brep.shells[0].closed, true);
  const holeVol = brepMassProperties(resHole.brep, 1).volume;
  assert.ok(holeVol > 6200 && holeVol < vol - 200, `expected holed half-torus volume < ${vol.toFixed(1)}, got ${holeVol.toFixed(1)}`);
});

test('#4211: meshToBrep reconstructs multi-face watertight solid meshes as a single closed solid preserving volume within 1%', () => {
  const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        plane: XY,
        profile: 'polygon',
        points: [
          [0, 0], [30, 0], [30, 10], [20, 10], [20, 20], [30, 20], [30, 30], [0, 30],
        ],
      },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 12 },
      { id: 'skh', kind: 'sketch', plane: XY, profile: 'circle', center: [10, 15], radius: 4 },
      { id: 'hole', kind: 'extrude', sketch: 'skh', height: 12 },
      { id: 'cut', kind: 'difference', target: 'ex', tool: 'hole' },
    ],
  });
  const solid = snap.outputs.find((o) => o.id === 'cut').brep;
  const inputVol = brepMassProperties(solid, 1).volume;
  const tess = coTessellateBrepWatertight(solid);
  const positions = [];
  for (let i = 0; i < tess.mesh.positions.length; i += 3) {
    positions.push([tess.mesh.positions[i], tess.mesh.positions[i + 1], tess.mesh.positions[i + 2]]);
  }

  const res = meshToBrep({ id: 'slotted_bracket', positions, indices: Array.from(tess.mesh.indices) });
  assert.equal(res.strictCheck.valid, true, JSON.stringify(res.strictCheck.issues));
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.brep.shells.length, 1, 'watertight solid mesh must reconstruct into 1 closed shell');
  assert.equal(res.brep.shells[0].closed, true, 'reconstructed shell must be closed: true');

  const outVol = brepMassProperties(res.brep, 1).volume;
  const relErr = Math.abs(outVol - inputVol) / inputVol;
  assert.ok(relErr < 0.01, `expected < 1% volume error, got ${(relErr * 100).toFixed(3)}% (${outVol} vs ${inputVol})`);
});

function makeSphereMesh(R, latSegs, lonSegs, center = [0, 0, 0]) {
  const positions = [
    [center[0], center[1], center[2] - R],
    [center[0], center[1], center[2] + R],
  ];
  for (let i = 1; i < latSegs; i++) {
    const phi = -Math.PI / 2 + (Math.PI * i) / latSegs;
    const cp = Math.cos(phi);
    const sp = Math.sin(phi);
    for (let j = 0; j < lonSegs; j++) {
      const th = (2 * Math.PI * j) / lonSegs;
      positions.push([
        center[0] + R * cp * Math.cos(th),
        center[1] + R * cp * Math.sin(th),
        center[2] + R * sp,
      ]);
    }
  }
  const indices = [];
  const ringIdx = (i, j) => 2 + (i - 1) * lonSegs + (j % lonSegs);
  for (let j = 0; j < lonSegs; j++) {
    indices.push(0, ringIdx(1, j + 1), ringIdx(1, j));
    indices.push(1, ringIdx(latSegs - 1, j), ringIdx(latSegs - 1, j + 1));
  }
  for (let i = 1; i < latSegs - 1; i++) {
    for (let j = 0; j < lonSegs; j++) {
      const a = ringIdx(i, j);
      const b = ringIdx(i, j + 1);
      const c = ringIdx(i + 1, j + 1);
      const d = ringIdx(i + 1, j);
      indices.push(a, b, c, a, c, d);
    }
  }
  return { id: 'sphere_scan', positions, indices };
}

function makeBoxSolid(x0, y0, z0, w, d, h, id) {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [x0, y0] },
        { kind: 'line', start: [x0 + w, y0] },
        { kind: 'line', start: [x0 + w, y0 + d] },
        { kind: 'line', start: [x0, y0 + d] },
      ],
      from: z0,
      height: h,
      tag: id,
    }),
    { id },
  );
}

test('#4608: meshToBrep closed full sphere and full torus solids survive booleanAnalytic union, difference, and intersection without geometry loss', () => {
  // 1. Closed full sphere (R = 15) vs intersecting through-box ([-5..5] x [-5..5] x [-20..20] and [0..10] x [0..10] x [-20..20])
  const sphRes = meshToBrep(makeSphereMesh(15, 32, 48));
  assert.equal(sphRes.strictCheck.valid, true, JSON.stringify(sphRes.strictCheck.issues));
  assert.equal(sphRes.brep.bodies.length, 1);
  assert.equal(sphRes.brep.bodies[0].kind, 'solid');
  assert.equal(sphRes.brep.shells[0].closed, true);

  const refSphere = revolveProfile({
    id: 'ref_sph',
    profile: [
      { kind: 'line', start: [0, -15] },
      { kind: 'arc', start: [0, 15], center: [0, 0], direction: 'cw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  for (const [boxLabel, toolBox] of [
    ['centered_box', makeBoxSolid(-5, -5, -20, 10, 10, 40, 'tb_center')],
    ['offset_box', makeBoxSolid(0, 0, -20, 10, 10, 40, 'tb_offset')],
  ]) {
    for (const op of ['union', 'difference', 'intersection']) {
      const actual = booleanAnalytic(sphRes.brep, toolBox, op, { id: `sph_${boxLabel}_${op}` });
      const check = checkBrep(actual, { strict: true });
      assert.equal(check.valid, true, `sphere ${boxLabel} ${op}: ${JSON.stringify(check.issues)}`);
      const actualVol = brepMassProperties(actual, 1).volume;
      const expectedVol = brepMassProperties(booleanAnalytic(refSphere, toolBox, op), 1).volume;
      const relErr = Math.abs(actualVol - expectedVol) / expectedVol;
      assert.ok(
        relErr < 0.005,
        `sphere ${boxLabel} ${op}: volume=${actualVol.toFixed(2)} vs expected=${expectedVol.toFixed(2)} (relErr=${relErr})`,
      );
    }
  }

  // 2. Closed full torus (R = 20, r = 6) vs intersecting box ([15..25] x [-5..5] x [-10..10])
  const torRes = meshToBrep(makeTorusMesh(20, 6, 48, 28));
  assert.equal(torRes.strictCheck.valid, true, JSON.stringify(torRes.strictCheck.issues));
  assert.equal(torRes.brep.bodies[0].kind, 'solid');
  const torTool = makeBoxSolid(15, -5, -10, 10, 10, 20, 'tor_box');
  const exactTorusVol = 2 * Math.PI * Math.PI * 20 * 6 * 6; // ~14212.23 mm^3
  const torUnion = booleanAnalytic(torRes.brep, torTool, 'union', { id: 'tor_u' });
  const torDiff = booleanAnalytic(torRes.brep, torTool, 'difference', { id: 'tor_d' });
  const torInt = booleanAnalytic(torRes.brep, torTool, 'intersection', { id: 'tor_i' });
  for (const [opName, b] of [['union', torUnion], ['difference', torDiff], ['intersection', torInt]]) {
    const chk = checkBrep(b, { strict: true });
    assert.equal(chk.valid, true, `torus ${opName}: ${JSON.stringify(chk.issues)}`);
  }
  const vU = brepMassProperties(torUnion, 1).volume;
  const vD = brepMassProperties(torDiff, 1).volume;
  const vI = brepMassProperties(torInt, 1).volume;
  assert.ok(vU > exactTorusVol + 400, `torus union must include box protrusion: ${vU}`);
  assert.ok(vD < exactTorusVol - 500 && vD > 8000, `torus difference must subtract box overlap: ${vD}`);
  assert.ok(vI > 500 && vI < 2000, `torus intersection must be positive tube slice: ${vI}`);
  // Inclusion-exclusion identity: V(A U B) + V(A ^ B) == V(A) + V(B)
  const vA = brepMassProperties(torRes.brep, 1).volume;
  const vB = 10 * 10 * 20;
  assert.ok(Math.abs(vU + vI - (vA + vB)) / (vA + vB) < 0.005, `inclusion-exclusion mismatch: ${vU + vI} vs ${vA + vB}`);
});

test('#4608 (Pillars 1, 2, 4): meshToBrep handles multi-shell disjoint closed spheres, tilted off-origin torus, and keeps open hemisphere as sheet', () => {
  // Pillar 1: Two disjoint closed spheres in one watertight scan mesh
  const s1 = makeSphereMesh(10, 24, 36, [-25, 0, 0]);
  const s2 = makeSphereMesh(8, 24, 36, [25, 10, -5]);
  const base = s1.positions.length;
  const twoSpheres = {
    id: 'two_spheres',
    positions: [...s1.positions, ...s2.positions],
    indices: [...s1.indices, ...s2.indices.map((idx) => idx + base)],
  };
  const multiRes = meshToBrep(twoSpheres);
  assert.equal(multiRes.strictCheck.valid, true, JSON.stringify(multiRes.strictCheck.issues));
  assert.equal(multiRes.brep.bodies.length, 2);
  assert.ok(multiRes.brep.bodies.every((b) => b.kind === 'solid'));
  const expectedMultiVol = (4 / 3) * Math.PI * (10 ** 3 + 8 ** 3);
  const actualMultiVol = brepMassProperties(multiRes.brep, 1).volume;
  assert.ok(Math.abs(actualMultiVol - expectedMultiVol) / expectedMultiVol < 0.005);

  // Pillar 2: Arbitrary 3D tilted & translated full torus (axis = unit([1, 1, 1]), center = [35, -20, 15])
  const rawTilted = makeTorusMesh(18, 5, 44, 24);
  const w = [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)];
  const u = [1 / Math.sqrt(2), -1 / Math.sqrt(2), 0];
  const v = [1 / Math.sqrt(6), 1 / Math.sqrt(6), -2 / Math.sqrt(6)];
  const center = [35, -20, 15];
  const tiltedMesh = {
    id: 'tilted_torus',
    positions: rawTilted.positions.map(([x, y, z]) => [
      center[0] + x * u[0] + y * v[0] + z * w[0],
      center[1] + x * u[1] + y * v[1] + z * w[1],
      center[2] + x * u[2] + y * v[2] + z * w[2],
    ]),
    indices: rawTilted.indices,
  };
  const tiltedRes = meshToBrep(tiltedMesh);
  assert.equal(tiltedRes.strictCheck.valid, true, JSON.stringify(tiltedRes.strictCheck.issues));
  assert.equal(tiltedRes.brep.bodies[0].kind, 'solid');
  const tiltedTool = makeBoxSolid(35, -25, 10, 25, 25, 25, 'tilted_box');
  const tiltedDiff = booleanAnalytic(tiltedRes.brep, tiltedTool, 'difference', { id: 'tilted_diff' });
  assert.equal(checkBrep(tiltedDiff, { strict: true }).valid, true);

  // Pillar 4: Open non-watertight hemisphere (drop south-pole triangles) must remain an open sheet, NOT closed solid
  const openHemi = {
    id: 'open_hemi',
    positions: s1.positions,
    indices: s1.indices.slice(36 * 3),
  };
  const openRes = meshToBrep(openHemi);
  assert.equal(openRes.brep.bodies[0].kind, 'sheet');
});
