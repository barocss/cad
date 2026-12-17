import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  coTessellateBrepWatertight,
  evaluateCadPart,
  evaluateSurface,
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
