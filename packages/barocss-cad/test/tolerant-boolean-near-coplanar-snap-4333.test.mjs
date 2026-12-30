import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  checkBrep,
  brepMassProperties,
  coTessellateBrepWatertight,
  booleanAnalytic,
  booleanTolerant,
  transformBrep,
} from '../dist/index.js';
import { makeHalfCellShift } from './helpers/adversarial-fixtures.mjs';

const doc = (features) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features,
});

const makeBox = (x0, y0, z0, x1, y1, z1) =>
  evaluateCadPart(
    doc([
      {
        id: 'sk',
        kind: 'sketch',
        plane: { origin: [0, 0, z0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [x0, y0],
        max: [x1, y1],
      },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: z1 - z0 },
    ]),
  ).outputs[0].brep;

test('#4333: booleanTolerant proactively snaps near-coplanar drift within nearCoplanarSnapMM to eliminate slivers & T-junctions', () => {
  const bA = makeBox(0, 0, 0, 20, 20, 20);
  const bB = makeBox(10, 0, 1e-5, 30, 20, 20 + 1e-5);

  const res = booleanTolerant(bA, bB, 'difference', { nearCoplanarSnapMM: 1e-3 });
  assert.equal(res.strategy, 'coplanar-snapped');
  assert.ok(res.degeneraciesDetected.includes('near-coplanar-drift'));
  assert.equal(res.brep.faces.length, 6, `expected clean 6-face box without slivers, got ${res.brep.faces.length}`);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(res.brep, 1).volume - 4000) < 1e-6);

  const wt = coTessellateBrepWatertight(res.brep).verification;
  assert.equal(wt.isWatertight, true, `expected watertight mesh (tj=${wt.tJunctionCount})`);
  assert.equal(wt.tJunctionCount, 0);
  assert.equal(wt.openBoundaryEdgeCount, 0);
  assert.equal(wt.nonManifoldEdgeCount, 0);

  // Explicit nearCoplanarSnapMM: 0 disables snapping cleanly
  const unsnapped = booleanTolerant(bA, bB, 'difference', { nearCoplanarSnapMM: 0 });
  assert.equal(unsnapped.strategy, 'direct');
  assert.ok(!unsnapped.degeneraciesDetected.includes('near-coplanar-drift'));
});

test('#4942: dual-ended & multi-axis near-coplanar overlap snap eliminates residual skins across tilted SE(3) & half-cell regimes', () => {
  const makeCyl = (cx, cy, z0, r, h) =>
    evaluateCadPart(
      doc([
        {
          id: 'sk',
          kind: 'sketch',
          plane: { origin: [0, 0, z0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          profile: 'circle',
          center: [cx, cy],
          radius: r,
        },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: h },
      ]),
    ).outputs[0].brep;

  const makePoly = (points, z0, h) =>
    evaluateCadPart(
      doc([
        {
          id: 'sk',
          kind: 'sketch',
          plane: { origin: [0, 0, z0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          profile: 'polygon',
          points,
          closed: true,
        },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: h },
      ]),
    ).outputs[0].brep;

  const rotMat = (ax, ay, az) => {
    const cx = Math.cos(ax), sx = Math.sin(ax);
    const cy = Math.cos(ay), sy = Math.sin(ay);
    const cz = Math.cos(az), sz = Math.sin(az);
    return [
      cy * cz, sx * sy * cz - cx * sz, cx * sy * cz + sx * sz,
      cy * sz, sx * sy * sz + cx * cz, cx * sy * sz - sx * cz,
      -sy, sx * cy, cx * cy,
    ];
  };

  // 1. Dual-ended micro-skin subtract (both z=eps and z=10-eps drifted inside [0, 10]) -> clean 10-face through-pocket, zero membrane!
  for (const eps of [5e-6, 5e-5]) {
    const plate = makeBox(0, 0, 0, 40, 30, 10);
    const pocket = makeBox(10, 8, eps, 30, 23, 10 - eps);
    const r = booleanTolerant(plate, pocket, 'difference');
    assert.equal(r.strategy, 'coplanar-snapped');
    assert.equal(r.checkReport.valid, true);
    assert.equal(r.brep.shells.length, 1);
    assert.equal(r.brep.faces.length, 10, `eps=${eps}: expected 10-face through-pocket (zero residual skin), got ${r.brep.faces.length}`);
    assert.ok(Math.abs(r.volumeMM3 - 9000) < 1e-6, `eps=${eps}: volume ${r.volumeMM3} != 9000`);
  }

  // 2. Exact flush bottom (z=0) + drifted top (z=10-2e-5) cylindrical bore -> clean 8-face through-hole, exact cylinder preserved!
  {
    const plate = makeBox(0, 0, 0, 40, 30, 10);
    const bore = makeCyl(20, 15, 0, 6, 10 - 2e-5);
    const r = booleanTolerant(plate, bore, 'difference');
    assert.equal(r.strategy, 'coplanar-snapped');
    assert.equal(r.checkReport.valid, true);
    assert.equal(r.brep.shells.length, 1);
    assert.equal(r.brep.faces.length, 8);
    const expectedVol = (40 * 30 - Math.PI * 36) * 10;
    assert.ok(Math.abs(r.volumeMM3 - expectedVol) < 1e-6, `cyl bore volume ${r.volumeMM3} != ${expectedVol}`);
    assert.ok(r.brep.faces.some(f => f.analytic?.kind === 'cylinder'), 'cylindrical bore analytic descriptor must stay exact');
  }

  // 3. Tilted off-origin SE(3) multi-axis drifted L-notch (drifted in BOTH X and Z simultaneously!)
  {
    const M = rotMat(0.41, -0.33, 0.27);
    const offset = [11.3, -7.8, 4.2];
    const plate = transformBrep(makeBox(0, 0, 0, 40, 30, 10), { matrix: M, offset });
    const notch = transformBrep(makeBox(20, 15, 2e-5, 40 - 2e-5, 30, 10 - 2e-5), { matrix: M, offset });
    const r = booleanTolerant(plate, notch, 'difference');
    assert.equal(r.strategy, 'coplanar-snapped');
    assert.equal(r.checkReport.valid, true);
    assert.equal(r.brep.shells.length, 1);
    assert.equal(r.brep.faces.length, 8, `tilted multi-axis L-notch must have 8 faces (zero X/Z sliver skin), got ${r.brep.faces.length}`);
    const expectedVol = 40 * 30 * 10 - (20 - 2e-5) * 15 * 10;
    assert.ok(Math.abs(r.volumeMM3 - expectedVol) < 1e-6, `tilted notch volume ${r.volumeMM3} != ${expectedVol}`);
  }

  // 4. Exact coplanar overlap matrix: stacked union, coplanar cylinder intersect, non-convex L+U union, half-cell shift
  {
    const s = makeHalfCellShift(1e-3).pointPlus[0];
    const a = makeBox(s, s, s, 40 + s, 30 + s, 10 + s);
    const b = makeBox(25 + s, 10 + s, s, 45 + s, 30 + s, 10 + s);
    const u = booleanAnalytic(a, b, 'union');
    assert.equal(checkBrep(u, { strict: true }).valid, true);
    assert.equal(u.shells.length, 1);
    assert.ok(Math.abs(brepMassProperties(u, 1).volume - (40 * 30 + 20 * 20 - 15 * 20) * 10) < 1e-6);

    const cylA = makeCyl(0, 0, 0, 15, 10);
    const cylB = makeCyl(15, 0, 0, 15, 10);
    const inter = booleanAnalytic(cylA, cylB, 'intersection');
    assert.equal(checkBrep(inter, { strict: true }).valid, true);
    assert.equal(inter.shells.length, 1);
    const lensArea = 2 * 225 * Math.acos(0.5) - 0.5 * 15 * Math.sqrt(4 * 225 - 225);
    assert.ok(Math.abs(brepMassProperties(inter, 1).volume - lensArea * 10) < 1e-6);

    const L = makePoly([[0, 0], [30, 0], [30, 10], [10, 10], [10, 30], [0, 30]], 0, 10);
    const U = makePoly([[10, 0], [40, 0], [40, 30], [30, 30], [30, 10], [20, 10], [20, 30], [10, 30]], 0, 10);
    const lu = booleanAnalytic(L, U, 'union');
    assert.equal(checkBrep(lu, { strict: true }).valid, true);
    assert.equal(lu.shells.length, 1);
    assert.ok(Math.abs(brepMassProperties(lu, 1).volume - 10000) < 1e-6);
  }

  // 5. Stepped-shaft global displacement bound (#6280 R2): thin 1mm plate unioned with flange(1 + 4e-5) U shaft(100 mm)
  // MUST NOT scale the distant 100 mm shaft down by 0.004 mm (must keep shaft height === 100.000000 mm!).
  {
    const plate = makeBox(0, 0, 0, 40, 40, 1);
    const flange = makeBox(5, 5, 0, 35, 35, 1 + 4e-5);
    const shaft = makeBox(15, 15, 1 + 4e-5, 25, 25, 100);
    const stepped = booleanAnalytic(flange, shaft, 'union');
    const r = booleanTolerant(plate, stepped, 'union');
    assert.equal(r.checkReport.valid, true);
    const maxZ = Math.max(...r.brep.vertices.map(v => v.point[2]));
    assert.ok(
      Math.abs(maxZ - 100) <= 1e-4,
      `100 mm shaft top must stay at 100 mm (no distant axial scale distortion), got maxZ=${maxZ}`,
    );
  }
});
