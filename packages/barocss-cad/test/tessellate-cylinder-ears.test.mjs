import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, tessellateBrep, outputOf, revolveProfile, booleanAnalytic, checkBrep, brepMassProperties } from '../dist/index.js';
import { createCylinderBrep } from '../dist/api/index.js';
import { cylinderTriangles } from '../dist/brep/tessellate-cylinder.js';

const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const circle = (id, r) => ({ id, kind: 'sketch', profile: 'circle', center: [0, 0], radius: r });
/** Mesh edges (by position) not used exactly twice, body by body. */
function openEdges(brep, mesh) {
  const bodyOf = new Map(brep.faces.map(f => [f.id, brep.shells.find(s => s.id === f.shell).body])), uses = new Map(), P = mesh.positions;
  const key = i => `${P[3 * i]},${P[3 * i + 1]},${P[3 * i + 2]}`;
  for (const f of mesh.faces) for (let t = f.indexOffset; t < f.indexOffset + f.indexCount; t += 3) for (let e = 0; e < 3; e++) {
    const k = `${bodyOf.get(f.faceId)} ${[key(mesh.indices[t + e]), key(mesh.indices[t + (e + 1) % 3])].sort().join(' ')}`;
    uses.set(k, (uses.get(k) ?? 0) + 1);
  }
  return [...uses.values()].filter(n => n !== 2).length;
}

test('tessellation: a cylinder face keeps no triangle whose corners all lie on one smooth run of its boundary (D193)', () => {
  // (Such a triangle lies in the run's plane where the run is planar, and the planar neighbour has it too: the mesh had
  // it twice and its chords four times. L4 fuzz 5: a cylinder less a closed shell tilted 182.8° about Y; 118: two crossed
  // cylinders. Frame notch-tee cases moved to @barocss/cad-frames/test/tessellate-notch-ears.test.mjs.)
  const five = D([circle('cs', 2.5), { id: 'cb', kind: 'extrude', sketch: 'cs', height: 6 }, { id: 'c', kind: 'translate', target: 'cb', offset: [1.5, 0, 0] },
    { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [7.741, 7.004] }, { id: 'bb', kind: 'extrude', sketch: 'bs', height: 3.445 },
    { id: 'bh', kind: 'shell', target: 'bb', thickness: 0.256, open: [] }, { id: 'br0', kind: 'rotate', target: 'bh', axis: 'y', angle: 278.779, pivot: [0, 0, 0] },
    { id: 'br1', kind: 'rotate', target: 'br0', axis: 'y', angle: 264.014, pivot: [0, 0, 0] }, { id: 'b', kind: 'translate', target: 'br1', offset: [0.105, 0.819, 2.315] },
    { id: 'r', kind: 'difference', target: 'c', tool: 'b' }]);
  const crossed = D([circle('as', 1.894), { id: 'ab', kind: 'extrude', sketch: 'as', height: 5.281 }, { id: 'ar0', kind: 'rotate', target: 'ab', axis: 'y', angle: 230.699, pivot: [0, 0, 0] },
    { id: 'ar1', kind: 'rotate', target: 'ar0', axis: 'x', angle: 196.211, pivot: [0, 0, 0] }, { id: 'a', kind: 'translate', target: 'ar1', offset: [0.027, 2.038, 2.441] },
    circle('cs', 1.465), { id: 'cb', kind: 'extrude', sketch: 'cs', height: 2.223 }, { id: 'c', kind: 'translate', target: 'cb', offset: [1.418, -0.382, 1.519] },
    { id: 'r', kind: 'intersect', target: 'a', tool: 'c' }]);
  for (const [name, doc] of [['fuzz 5', five], ['fuzz 118', crossed]]) {
    const brep = outputOf(evaluateCadPart(doc), 'r').brep;
    assert.equal(openEdges(brep, tessellateBrep(brep, { segmentsPerQuarter: 8 })), 0, name);
  }
});

test('tessellation (#5037): cylinderTriangles aligns hole loop UV periods on >180° seam-free faces and handles seed 4696', () => {
  // Direct test: 348° seam-free cylindrical face with dense vertex clustering near 10..40°
  // and a hole loop at 320..330° (which previously wrapped to -40..-30° outside [0°, 348°]).
  const r = 10;
  const pt = (deg, z) => [r * Math.cos(deg * Math.PI / 180), r * Math.sin(deg * Math.PI / 180), z];
  const frame0 = {
    c: [0, 0, 0], a: [0, 0, 1], e1: [1, 0, 0], e2: [0, 1, 0], r,
    outwardRadial: true, ref: 0,
    uv: p => [r * Math.atan2(p[1], p[0]), p[2]],
    at: (u, v) => [r * Math.cos(u / r), r * Math.sin(u / r), v],
  };
  const outerPts = [];
  for (let d = 0; d <= 348; d += 12) outerPts.push(pt(d, 0));
  for (let d = 348; d >= 0; d -= 12) {
    outerPts.push(pt(d, 20));
    if (d >= 10 && d <= 40) {
      for (let k = 1; k <= 10; k++) outerPts.push(pt(d - k * 0.5, 19.5));
    }
  }
  const holePts = [pt(320, 8), pt(320, 12), pt(330, 12), pt(330, 8)];
  const cylRes = cylinderTriangles(
    { id: 'f_5037', sense: 'forward' },
    frame0,
    [[{ points: outerPts, seam: false }], [{ points: holePts, seam: false }]],
    Math.PI / 16,
  );
  assert.ok(!('crossingRings' in cylRes), 'hole loop must be shifted into the outer loop UV period');
  assert.ok(cylRes.tris.length > 0, 'must produce triangles');

  // Direct test of the crossing-chord fallback branch: a hole genuinely outside the outer loop
  // returns { crossingRings } rather than throwing unhandled "A hole is not inside its face boundary".
  const outsideHole = [pt(352, 8), pt(352, 12), pt(356, 12), pt(356, 8)];
  const fallbackRes = cylinderTriangles(
    { id: 'f_5037_out', sense: 'forward' },
    frame0,
    [[{ points: outerPts, seam: false }], [{ points: outsideHole, seam: false }]],
    Math.PI / 16,
  );
  assert.ok('crossingRings' in fallbackRes, 'uncontained hole must return crossingRings for chord refinement');

  // Seed 4696 end-to-end repro: 348° partial-revolve ring + union cylinder + circular hole patterns.
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const rng = mulberry32(4696);
  Math.floor(rng() * 3);
  const rIn = 6 + rng() * 6, rOut = rIn + 10 + rng() * 8, h = 16 + rng() * 16;
  const ang = 180 + Math.floor(rng() * 181);
  const t1 = rng() > 0.5 ? 2 : 0, t2 = rng() > 0.5 ? 2 : 0;
  let body = revolveProfile({
    id: 'rv',
    profile: [
      { kind: 'line', start: [rIn, 0], end: [rOut, 0] },
      { kind: 'line', start: [rOut, 0], end: [rOut - t1, h] },
      { kind: 'line', start: [rOut - t2, h], end: [rIn, h] },
      { kind: 'line', start: [rIn, h], end: [rIn, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: ang,
  });
  Math.floor(rng() * 3);
  rng(); rng();
  const rr = 3 + rng() * 6, hh = 24 + rng() * 18, ox = (rng() - 0.5) * 20, oy = (rng() - 0.5) * 16;
  rng(); rng(); rng(); rng(); rng();
  body = booleanAnalytic(body, createCylinderBrep(rr, hh, { id: 'tc0', center: [ox, oy, -3] }), 'union', { id: 'bo0' });
  for (let s = 1; s < 3; s++) {
    rng();
    const n = 3 + Math.floor(rng() * 3), rad = 7 + rng() * 5, hr = 1.5 + rng() * 1.5;
    for (let p = 0; p < n; p++) {
      const a = (p * 2 * Math.PI) / n;
      body = booleanAnalytic(body, createCylinderBrep(hr, 40, { id: `cp${s}_${p}`, center: [rad * Math.cos(a), rad * Math.sin(a), -4] }), 'difference', { id: `cpc${s}_${p}` });
    }
  }
  assert.equal(checkBrep(body, { strict: true }).valid, true);
  const fineMesh = tessellateBrep(body, { segmentsPerQuarter: 16 });
  assert.equal(openEdges(body, fineMesh), 0, 'seed 4696 mesh must have 0 open/non-manifold edges');
  let volFine = 0;
  const P = fineMesh.positions, I = fineMesh.indices;
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3;
    volFine += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  const volMp = brepMassProperties(body, 1).volume;
  assert.ok(Math.abs(volMp - volFine) / volFine < 1e-2, `volume mismatch: ${volMp} vs ${volFine}`);
});
