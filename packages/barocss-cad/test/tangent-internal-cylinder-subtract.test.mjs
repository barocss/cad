import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  tessellateBrep,
} from '../dist/index.js';
import { part, sketch } from '../dist/api/index.js';

function isWatertightMesh(mesh) {
  const { positions, indices } = mesh;
  const counts = new Map();
  for (let i = 0; i < indices.length; i += 3) {
    const tri = [indices[i], indices[i + 1], indices[i + 2]].map(vi =>
      `${Math.round(positions[vi * 3] * 1e6)},${Math.round(positions[vi * 3 + 1] * 1e6)},${Math.round(positions[vi * 3 + 2] * 1e6)}`,
    );
    for (let e = 0; e < 3; e++) {
      const a = tri[e];
      const b = tri[(e + 1) % 3];
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  for (const c of counts.values()) {
    if (c !== 2) return false;
  }
  return counts.size > 0;
}

test('internally tangent parallel cylinder subtract (dx = R - r = 5) is refused (#4636)', () => {
  assert.throws(
    () =>
      part()
        .extrude(sketch().circle({ r: 10, x: 0, y: 0 }), { h: 20 })
        .subtract(q => q.extrude(sketch().circle({ r: 5, x: 5, y: 0 }), { h: 20 })),
    err =>
      err?.code === 'GEOMETRY' &&
      /the result is not a manifold solid/.test(err.message) &&
      /touch along an edge or at a vertex/.test(err.message),
    'expected non-manifold tangency refusal for internally tangent cylinder subtract',
  );

  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sketch1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
      { id: 'extrude1', kind: 'extrude', sketch: 'sketch1', height: 20 },
      { id: 'sketch2', kind: 'sketch', profile: 'circle', center: [5, 0], radius: 5 },
      { id: 'extrude2', kind: 'extrude', sketch: 'sketch2', height: 20 },
      { id: 'difference1', kind: 'difference', target: 'extrude1', tool: 'extrude2' },
    ],
  };

  assert.throws(
    () => evaluateCadPart(doc),
    err =>
      err?.name === 'CadPartError' &&
      err?.code === 'GEOMETRY' &&
      /the result is not a manifold solid/.test(err.message) &&
      /touch along an edge or at a vertex/.test(err.message),
    'expected CadPartError (GEOMETRY) from evaluateCadPart for internally tangent cylinder subtract',
  );
});

test('near-tangent parallel cylinder subtract (dx = 4.999) succeeds as strict-valid watertight solid (#4636)', () => {
  const R = 10;
  const r = 5;
  const h = 20;
  const doc = part()
    .extrude(sketch().circle({ r: R, x: 0, y: 0 }), { h })
    .subtract(q => q.extrude(sketch().circle({ r, x: 4.999, y: 0 }), { h }))
    .doc;

  const res = evaluateCadPart(doc);
  assert.equal(res.outputs.length, 1);
  const brep = res.outputs[0].brep;
  const report = checkBrep(brep, { strict: true });
  assert.equal(report.valid, true, `strict B-rep invalid: ${JSON.stringify(report.issues)}`);

  const mesh = tessellateBrep(brep);
  assert.equal(isWatertightMesh(mesh), true, 'expected watertight mesh for dx=4.999 control');

  const expectedVol = Math.PI * (R * R - r * r) * h;
  const actualVol = brepMassProperties(brep, 1).volume;
  assert.ok(
    Math.abs(actualVol - expectedVol) / expectedVol < 1e-3,
    `expected volume ~${expectedVol.toFixed(2)}, got ${actualVol.toFixed(2)}`,
  );
});
