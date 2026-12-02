import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  brepSurfaceArea,
  checkBrep,
  evaluateCadPart,
  massPropertiesOf,
  outputOf,
  transformBrep,
} from '../dist/index.js';

// A cone (r 3, h 4, apex up) less what lies past the plane x = −1: the plane trims its apex face along a hyperbola.
const R1 = 3, H = 4, d = 1;
const coneDoc = cutD => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
  { id: 'cs', kind: 'sketch', profile: 'loop', segments: [[0, 0], [R1, 0], [0, H]].map(start => ({ kind: 'line', start })), plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] } },
  { id: 'cone', kind: 'revolve', sketch: 'cs', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [-cutD, -5], max: [6, 5] }, { id: 'box', kind: 'extrude', sketch: 'bs', height: 6 },
  { id: 'i', kind: 'intersect', target: 'cone', tool: 'box' }] });
const doc = coneDoc(d);
/** The cone's volume less its part past x = −d: ∫ of the circle segment's area over z (Gauss–Legendre, 4000 panels). */
function exact() {
  const seg = r => r <= d ? 0 : r * r * Math.acos(d / r) - d * Math.sqrt(r * r - d * d), zEnd = H * (1 - d / R1);
  const g = [[-0.906179845938664, 0.236926885056189], [-0.538469310105683, 0.478628670499366], [0, 0.568888888888889], [0.538469310105683, 0.478628670499366], [0.906179845938664, 0.236926885056189]];
  let past = 0; const N = 4000;
  for (let k = 0; k < N; k++) { const a = zEnd * k / N, b = zEnd * (k + 1) / N; for (const [x, w] of g) past += w * (b - a) / 2 * seg(R1 * (1 - ((a + b) / 2 + x * (b - a) / 2) / H)); }
  return Math.PI * R1 * R1 * H / 3 - past;
}
/** Closed-form clipped cone volume and surface area for x >= -cutD (0 < cutD < R). */
function closedFormClippedCone(R, h, cutD) {
  const s = Math.sqrt(R * R - cutD * cutD), slant = Math.hypot(R, h);
  const volume = Math.PI * R * R * h / 3 - (h / R) * ((R ** 3 / 3) * Math.acos(cutD / R) - (2 * cutD * R / 3) * s + (cutD ** 3 / 3) * Math.log((R + s) / cutD));
  const area = Math.PI * R * R - (R * R * Math.acos(cutD / R) - cutD * s)
    + (h / R) * (R * s - cutD * cutD * Math.log((R + s) / cutD))
    + Math.PI * R * slant - (slant / R) * (R * R * Math.acos(cutD / R) - cutD * s);
  return { volume, area };
}
/** First moments and centroidal moments of a clipped cone (x >= -cutD, 2000 5-point Gauss-Legendre slices). */
function clippedConeMoments(R, h, cutD) {
  const g = [[-0.906179845938664, 0.236926885056189], [-0.538469310105683, 0.478628670499366], [0, 0.568888888888889], [0.538469310105683, 0.478628670499366], [0.906179845938664, 0.236926885056189]];
  let V = 0, Mx = 0, Mz = 0, Ix = 0, Iy = 0, Iz = 0;
  const N = 2000;
  for (let k = 0; k < N; k++) {
    const za = h * k / N, zb = h * (k + 1) / N, mid = (za + zb) / 2, half = (zb - za) / 2;
    for (const [xi, w] of g) {
      const z = mid + xi * half, r = R * (1 - z / h), dz = w * half;
      let A, mx, IxxS, IyyS;
      if (r <= cutD) {
        A = Math.PI * r * r; mx = 0; IxxS = Math.PI * r ** 4 / 4; IyyS = IxxS;
      } else {
        const phi0 = Math.PI - Math.acos(cutD / r), s = Math.sqrt(r * r - cutD * cutD);
        A = r * r * phi0 + cutD * s;
        mx = (2 / 3) * s ** 3;
        IyyS = (r ** 4 / 4) * (phi0 + Math.sin(2 * phi0) / 2) + (cutD ** 3 * s) / 2;
        IxxS = (r ** 4 / 4) * (phi0 - Math.sin(2 * phi0) / 2) + (cutD * s ** 3) / 6;
      }
      V += A * dz; Mx += mx * dz; Mz += A * z * dz;
      Ix += (IxxS + A * z * z) * dz; Iy += (IyyS + A * z * z) * dz; Iz += (IxxS + IyyS) * dz;
    }
  }
  const cx = Mx / V, cz = Mz / V;
  return { volume: V, centroid: [cx, 0, cz], variance: [Ix - V * cz * cz, Iy - V * (cx * cx + cz * cz), Iz - V * cx * cx] };
}

test('mass: a face reaching its pole takes the strips of its trims away from the pole (D192)', () => {
  // (Before D192 the apex face kept its whole hyperbola's chord error, extrapolated as the square of the step: 5.3e-4
  // of the volume off. Now 5e-10, the closed form's own panels.)
  const m = massPropertiesOf(outputOf(evaluateCadPart(doc), 'i')), V = exact();
  assert.equal(m.method, 'quadrature');
  assert.ok(Math.abs(m.volume - V) <= 1e-8 * V, `${m.volume} vs ${V}`);
});

test('mass: clipped cone matches exact closed-form volume, centroid, inertia, and surface area across cuts (#1310)', () => {
  for (const cutD of [0.05, 1, 2.8]) {
    const out = outputOf(evaluateCadPart(coneDoc(cutD)), 'i');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    const m = massPropertiesOf(out);
    const area = brepSurfaceArea(out.brep);
    const closed = closedFormClippedCone(R1, H, cutD);
    assert.equal(m.method, 'quadrature');
    assert.ok(Math.abs(m.volume - closed.volume) <= 1e-8 * closed.volume, `cutD=${cutD}: V ${m.volume} vs ${closed.volume}`);
    assert.ok(Math.abs(area - closed.area) <= 1e-8 * closed.area, `cutD=${cutD}: A ${area} vs ${closed.area}`);
    const ref = clippedConeMoments(R1, H, cutD);
    assert.ok(Math.hypot(m.centroid[0] - ref.centroid[0], m.centroid[1] - ref.centroid[1], m.centroid[2] - ref.centroid[2]) <= 1e-8, `cutD=${cutD}: centroid`);
    const scale = m.mass / m.volume;
    assert.ok(Math.abs(m.inertia[0][0] - ref.variance[0] * scale) <= 1e-8 * ref.variance[0] * scale, `cutD=${cutD}: Ixx`);
    assert.ok(Math.abs(m.inertia[1][1] - ref.variance[1] * scale) <= 1e-8 * ref.variance[1] * scale, `cutD=${cutD}: Iyy`);
    assert.ok(Math.abs(m.inertia[2][2] - ref.variance[2] * scale) <= 1e-8 * ref.variance[2] * scale, `cutD=${cutD}: Izz`);
  }
});

test('mass: rotated/translated and scaled clipped cones preserve quadrature accuracy and B-Rep validity (#1310)', () => {
  const baseOut = outputOf(evaluateCadPart(doc), 'i');
  const closed = closedFormClippedCone(R1, H, d);
  const baseMass = brepMassProperties(baseOut.brep, 1);
  const c = Math.cos(0.73), s = Math.sin(0.73), oc = 1 - c;
  const inv = 1 / Math.sqrt(6), ux = inv, uy = 2 * inv, uz = -inv;
  const rotM = [
    c + ux * ux * oc, ux * uy * oc - uz * s, ux * uz * oc + uy * s,
    uy * ux * oc + uz * s, c + uy * uy * oc, uy * uz * oc - ux * s,
    uz * ux * oc - uy * s, uz * uy * oc + ux * s, c + uz * uz * oc,
  ];
  const rotBrep = transformBrep(baseOut.brep, { matrix: rotM, offset: [12.5, -7.3, 4.1] });
  assert.equal(checkBrep(rotBrep, { strict: true }).valid, true);
  const rotMass = brepMassProperties(rotBrep, 1);
  assert.equal(rotMass.method, 'quadrature');
  assert.ok(Math.abs(rotMass.volume - closed.volume) <= 1e-8 * closed.volume, `${rotMass.volume} vs ${closed.volume}`);
  assert.ok(Math.abs(brepSurfaceArea(rotBrep) - closed.area) <= 1e-8 * closed.area);
  const trace = I => I[0][0] + I[1][1] + I[2][2];
  assert.ok(Math.abs(trace(rotMass.inertia) - trace(baseMass.inertia)) <= 1e-8 * trace(baseMass.inertia));

  const scaleBrep = transformBrep(baseOut.brep, { matrix: [10, 0, 0, 0, 10, 0, 0, 0, 10], offset: [-5, 3, 2] });
  assert.equal(checkBrep(scaleBrep, { strict: true }).valid, true);
  const scaleMass = brepMassProperties(scaleBrep, 1);
  assert.equal(scaleMass.method, 'quadrature');
  assert.ok(Math.abs(scaleMass.volume - 1000 * closed.volume) <= 1e-8 * 1000 * closed.volume);
  assert.ok(Math.abs(brepSurfaceArea(scaleBrep) - 100 * closed.area) <= 1e-8 * 100 * closed.area);
});
