import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import * as cad from '../dist/index.js';
import { runCase } from '../scripts/rb/stages.mjs';
import { degenerateBooleanCaseOf, documentOf } from '../scripts/rb/fuzz-gen.mjs';

const { evaluateCadPart, checkBrep, brepMassProperties } = cad;
const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const evalLast = features => evaluateCadPart(D(features)).outputs.at(-1);
const close = (a, b, rel = 1e-5) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(b));

test('#3225: coincident sub-patch hyperbolic-paraboloid NURBS loft satisfies V(A\\B) + V(A∩B) = V(A)', () => {
  const rotPts = (deg, r = 10) => {
    const rad = (deg * Math.PI) / 180, c = Math.cos(rad), s = Math.sin(rad);
    return [[-r, -r], [r, -r], [r, r], [-r, r]].map(([x, y]) => [x * c - y * s, x * s + y * c]);
  };
  const p0 = rotPts(0), p1 = rotPts(30);
  const lerpPts = t => p0.map((a, i) => [a[0] + (p1[i][0] - a[0]) * t, a[1] + (p1[i][1] - a[1]) * t]);
  // Sub-loft on z in [11, 13] sits strictly between A's 5x5 sample grid stations (z = 3, 9, 15, 21, 27).
  const base = [
    { id: 'a0', kind: 'sketch', profile: 'polygon', points: p0 },
    { id: 'a1', kind: 'sketch', profile: 'polygon', points: p1 },
    { id: 'A', kind: 'loft', sections: [{ sketch: 'a0', z: 0 }, { sketch: 'a1', z: 30 }] },
    { id: 'b0', kind: 'sketch', profile: 'polygon', points: lerpPts(11 / 30) },
    { id: 'b1', kind: 'sketch', profile: 'polygon', points: lerpPts(13 / 30) },
    { id: 'B', kind: 'loft', sections: [{ sketch: 'b0', z: 11 }, { sketch: 'b1', z: 13 }] },
  ];
  const outU = evalLast([...base, { id: 'u', kind: 'union', target: 'A', tool: 'B' }]).brep;
  const outD = evalLast([...base, { id: 'u', kind: 'difference', target: 'A', tool: 'B' }]).brep;
  const outI = evalLast([...base, { id: 'u', kind: 'intersect', target: 'A', tool: 'B' }]).brep;
  for (const [label, b] of [['union', outU], ['difference', outD], ['intersect', outI]]) {
    const chk = checkBrep(b, { strict: true });
    assert.equal(chk.valid, true, `${label}: ${chk.issues.join('; ')}`);
  }
  const vU = brepMassProperties(outU, 1).volume;
  const vD = brepMassProperties(outD, 1).volume;
  const vI = brepMassProperties(outI, 1).volume;
  assert.ok(close(vD + vI, vU, 1e-6), `volume conservation failed: ${vD} + ${vI} vs ${vU}`);
});

test('#3225: oblique equal-radius Steinmetz (30/60/90 deg) and Viviani figure-8 match exact analytical volumes', () => {
  const cylZ = (id, cx, cy, cz, r, len) => [
    { id: `${id}s`, kind: 'sketch', profile: 'circle', plane: { origin: [cx, cy, cz], normal: [0, 0, 1], xAxis: [1, 0, 0] }, center: [0, 0], radius: r },
    { id, kind: 'extrude', sketch: `${id}s`, height: len },
  ];
  for (const deg of [30, 60, 90]) {
    const rad = (deg * Math.PI) / 180;
    const b = evalLast([
      ...cylZ('a', 0, 0, -30, 8, 60),
      { id: 'bs', kind: 'sketch', profile: 'circle', plane: { origin: [0, 0, 0], normal: [Math.sin(rad), 0, Math.cos(rad)], xAxis: [0, 1, 0] }, center: [0, 0], radius: 8 },
      { id: 'b', kind: 'extrude', sketch: 'bs', height: 60, from: -30 },
      { id: 'u', kind: 'intersect', target: 'a', tool: 'b' },
    ]).brep;
    assert.equal(checkBrep(b, { strict: true }).valid, true);
    const exact = (16 * 8 ** 3) / (3 * Math.sin(rad));
    assert.ok(close(brepMassProperties(b, 1).volume, exact, 1e-5), `Steinmetz ${deg} deg`);
  }

  // Viviani's curve: sphere R=10 intersected with cylinder r=5 centered at (5,0)
  const viviani = evalLast([
    { id: 'as', kind: 'sketch', profile: 'loop', segments: [{ kind: 'arc', start: [0, -10], center: [0, 0], direction: 'ccw' }, { kind: 'line', start: [0, 10] }] },
    { id: 'a', kind: 'revolve', sketch: 'as', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    ...cylZ('b', 5, 0, -15, 5, 30),
    { id: 'u', kind: 'intersect', target: 'a', tool: 'b' },
  ]).brep;
  assert.equal(checkBrep(viviani, { strict: true }).valid, true);
  const exactViviani = (4 / 3) * 10 ** 3 * (Math.PI / 2 - 2 / 3);
  assert.ok(close(brepMassProperties(viviani, 1).volume, exactViviani, 1e-4));
});

test('#3225: genuinely non-manifold tangent subtractions fail cleanly with typed errors (never crash)', () => {
  const cylZ = (id, cx, cy, cz, r, len) => [
    { id: `${id}s`, kind: 'sketch', profile: 'circle', plane: { origin: [cx, cy, cz], normal: [0, 0, 1], xAxis: [1, 0, 0] }, center: [0, 0], radius: r },
    { id, kind: 'extrude', sketch: `${id}s`, height: len },
  ];
  const cylX = (id, cx, cy, cz, r, len) => [
    { id: `${id}s`, kind: 'sketch', profile: 'circle', plane: { origin: [cx, cy, cz], normal: [1, 0, 0], xAxis: [0, 1, 0] }, center: [0, 0], radius: r },
    { id, kind: 'extrude', sketch: `${id}s`, height: len },
  ];
  // Internally tangent crossing cylinders difference creates a non-manifold pinch point at (0, 10, 0)
  assert.throws(
    () => evaluateCadPart(D([...cylZ('a', 0, 0, -20, 10, 40), ...cylX('b', -20, 4, 0, 6, 40), { id: 'u', kind: 'difference', target: 'a', tool: 'b' }])),
    e => e instanceof cad.CadPartError && e.code === 'GEOMETRY' && /not a manifold solid/.test(e.message),
  );
  // Non-upright internally tangent cylinder subtracted from box creates a non-manifold vertical edge
  assert.throws(
    () => evaluateCadPart(D([
      { id: 'as', kind: 'sketch', profile: 'rectangle', min: [0, -15], max: [30, 15] },
      { id: 'a0', kind: 'extrude', sketch: 'as', height: 20 },
      { id: 'a', kind: 'rotate', target: 'a0', axis: 'x', angle: 90 },
      { id: 'bs', kind: 'sketch', profile: 'circle', center: [10, 0], radius: 10 },
      { id: 'b0', kind: 'extrude', sketch: 'bs', height: 20 },
      { id: 'b', kind: 'rotate', target: 'b0', axis: 'x', angle: 90 },
      { id: 'u', kind: 'difference', target: 'a', tool: 'b' },
    ])),
    e => e instanceof cad.CadPartError && e.code === 'GEOMETRY' && /not a manifold solid/.test(e.message),
  );
});

test('#3225: all 6 RB fuzz-3225 corpus cases pass every RB pipeline stage (evaluate/validate/mass/tessellate/roundtrip)', () => {
  const fuzzDir = resolve(import.meta.dirname, '../robustness/corpus/fuzz');
  const ids = [
    'fuzz-3225-coplanar-tilted-union',
    'fuzz-3225-grazing-cylinders-0_01mm',
    'fuzz-3225-internal-tangent-cylinders-union',
    'fuzz-3225-viviani-sphere-cylinder-union',
    'fuzz-3225-coincident-subpatch-loft-union',
    'fuzz-3225-partial-torus-coincident-diff',
  ];
  for (const id of ids) {
    const rows = runCase(cad, join(fuzzDir, `${id}.json`), () => {});
    for (const r of rows) {
      assert.ok(r.status === 'OK' || r.status === 'KNOWN', `${id} stage ${r.stage}: ${r.status} ${r.detail ?? ''}`);
    }
  }
});

test('#3225: degenerateBooleanCaseOf generates deterministic coplanar/tangent/branching CSG trees that evaluate cleanly or refuse typed', () => {
  let seed = 3225;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
  let evaluated = 0;
  for (let i = 0; i < 12; i++) {
    const { tree } = degenerateBooleanCaseOf(rnd);
    const { document } = documentOf(tree);
    try {
      const res = evaluateCadPart(document);
      for (const o of res.outputs) {
        const chk = checkBrep(o.brep, { strict: true });
        assert.equal(chk.valid, true, `fuzz case ${i}: ${chk.issues.join('; ')}`);
      }
      evaluated++;
    } catch (e) {
      assert.ok(e instanceof cad.CadPartError || e instanceof cad.BrepError, `fuzz case ${i} crashed: ${e}`);
    }
  }
  assert.ok(evaluated >= 10, `expected >=10/12 degenerate cases to succeed strictly, got ${evaluated}`);
});
