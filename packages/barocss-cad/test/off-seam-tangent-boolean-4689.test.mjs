import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
  tessellateBrep,
} from '../dist/index.js';
import { createCylinderBrep, part, sketch } from '../dist/api/index.js';
import { transformBrep } from '../dist/brep/index.js';
import { clearBrepCheckCache } from '../dist/brep/brep-check-cache.js';

const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function makeSphere(r) {
  return evaluateCadPart({
    ...emptyCadPart(),
    features: [
      {
        id: 's1',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'arc', start: [0, -r], end: [0, r], center: [0, 0], direction: 'ccw' },
          { kind: 'line', start: [0, r], end: [0, -r] },
        ],
      },
      { id: 'rev', kind: 'revolve', sketch: 's1', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    ],
  }).outputs.at(-1).brep;
}

function isWatertightMesh(mesh) {
  const { positions, indices } = mesh;
  const counts = new Map();
  for (let i = 0; i < indices.length; i += 3) {
    const tri = [indices[i], indices[i + 1], indices[i + 2]].map(
      vi =>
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

test('off-seam internally tangent parallel cylinder subtract is refused at every angle (#4689)', () => {
  const angles = [0, 15, 30, 45, 60, 90, 120, 135, 180, 210, 225, 270, 315];
  const outerBrep = createCylinderBrep(10, 20);

  for (const deg of angles) {
    const rad = (deg * Math.PI) / 180;
    const x = 5 * Math.cos(rad);
    const y = 5 * Math.sin(rad);

    assert.throws(
      () =>
        part()
          .extrude(sketch().circle({ r: 10, x: 0, y: 0 }), { h: 20 })
          .subtract(q => q.extrude(sketch().circle({ r: 5, x, y }), { h: 20 })),
      err =>
        err?.code === 'GEOMETRY' &&
        /not a manifold solid/.test(err.message),
      `part().subtract() should refuse internally tangent cylinder at ${deg} deg`,
    );

    const innerBrep = transformBrep(createCylinderBrep(5, 20), { matrix: I3, offset: [x, y, 0] });
    assert.throws(
      () => booleanAnalytic(outerBrep, innerBrep, 'difference'),
      err =>
        (err?.code === 'GEOMETRY' || err?.code === 'TOPOLOGY') &&
        /not a manifold solid/.test(err.message),
      `booleanAnalytic should refuse internally tangent cylinder at ${deg} deg`,
    );
  }
});

test('taller, blind-pocket, cavity, and 3D-tilted off-seam internally tangent cylinder differences are refused (#4689)', () => {
  const outer = createCylinderBrep(10, 20);

  // Taller tool (z in [-5, 25]) at 90 deg
  const taller = transformBrep(createCylinderBrep(5, 30), { matrix: I3, offset: [0, 5, -5] });
  assert.throws(
    () => booleanAnalytic(outer, taller, 'difference'),
    err => (err?.code === 'GEOMETRY' || err?.code === 'TOPOLOGY') && /not a manifold solid/.test(err.message),
  );

  // Blind pocket from top (z in [10, 20]) at 90 deg
  const blind = transformBrep(createCylinderBrep(5, 10), { matrix: I3, offset: [0, 5, 10] });
  assert.throws(
    () => booleanAnalytic(outer, blind, 'difference'),
    err => (err?.code === 'GEOMETRY' || err?.code === 'TOPOLOGY') && /not a manifold solid/.test(err.message),
  );

  // Internal tangent cavity (z in [5, 15]) at 90 deg
  const cavity = transformBrep(createCylinderBrep(5, 10), { matrix: I3, offset: [0, 5, 5] });
  assert.throws(
    () => booleanAnalytic(outer, cavity, 'difference'),
    err => (err?.code === 'GEOMETRY' || err?.code === 'TOPOLOGY') && /not a manifold solid/.test(err.message),
  );

  // 3D tilted cylinder pair (rotated 37 deg around X after 60 deg XY offset)
  const a = (37 * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  const rotX = [1, 0, 0, 0, c, -s, 0, s, c];
  const rad60 = Math.PI / 3;
  const inner60 = transformBrep(createCylinderBrep(5, 20), {
    matrix: I3,
    offset: [5 * Math.cos(rad60), 5 * Math.sin(rad60), 0],
  });
  const tiltedOuter = transformBrep(outer, { matrix: rotX, offset: [2, -3, 4] });
  const tiltedInner = transformBrep(inner60, { matrix: rotX, offset: [2, -3, 4] });
  assert.throws(
    () => booleanAnalytic(tiltedOuter, tiltedInner, 'difference'),
    err => (err?.code === 'GEOMETRY' || err?.code === 'TOPOLOGY') && /not a manifold solid/.test(err.message),
  );
});

test('internally tangent sphere difference is refused across all 3D offset directions (#4689)', () => {
  const sp10 = makeSphere(10);
  const sp5 = makeSphere(5);
  const s3 = 5 / Math.sqrt(3);
  const offsets = [
    ['dx=5', [5, 0, 0]],
    ['dy=5', [0, 5, 0]],
    ['dz=5', [0, 0, 5]],
    ['nx=-5', [-5, 0, 0]],
    ['ny=-5', [0, -5, 0]],
    ['nz=-5', [0, 0, -5]],
    ['diag-xy', [3, 4, 0]],
    ['diag-yz', [0, -3, 4]],
    ['diag-3d', [s3, s3, s3]],
  ];

  for (const [label, offset] of offsets) {
    const tool = transformBrep(sp5, { matrix: I3, offset });
    assert.throws(
      () => booleanAnalytic(sp10, tool, 'difference'),
      err =>
        (err?.code === 'GEOMETRY' || err?.code === 'TOPOLOGY') &&
        /not a manifold solid/.test(err.message),
      `expected sphere tangent difference refusal for ${label}`,
    );
  }
});

test('checkBrep({ strict: true }) rejects closed-solid pinch loops and non-adjacent curved surface self-contacts (#4689)', () => {
  const outer = createCylinderBrep(10, 20);
  const inner90 = transformBrep(createCylinderBrep(5, 20), { matrix: I3, offset: [0, 5, 0] });

  // 1. 90 deg pinched solid B-rep (4 coedge incidences at single vertex in top/bottom cap loops + tangent walls)
  const rawPinched = booleanAnalytic(outer, inner90, 'difference', { nonManifold: 'keep' });
  const pinchedSolid = { ...rawPinched, bodies: rawPinched.bodies.map(b => ({ ...b, kind: 'solid' })) };
  clearBrepCheckCache();
  const pinchedReport = checkBrep(pinchedSolid, { strict: true });
  assert.equal(pinchedReport.valid, false, 'expected strict check to reject pinched closed solid');
  assert.ok(
    pinchedReport.issues.some(i => /pinches non-manifold solid|self-touches/.test(i)),
    `unexpected issues: ${JSON.stringify(pinchedReport.issues)}`,
  );

  // 2. Internal cylindrical cavity shell (no pinch loop, interior tangent generator self-contact)
  const innerCavity = transformBrep(createCylinderBrep(5, 10), { matrix: I3, offset: [0, 5, 5] });
  const rawCylCav = booleanAnalytic(outer, innerCavity, 'difference', { nonManifold: 'keep' });
  const cylCavSolid = { ...rawCylCav, bodies: rawCylCav.bodies.map(b => ({ ...b, kind: 'solid' })) };
  clearBrepCheckCache();
  const cylCavReport = checkBrep(cylCavSolid, { strict: true });
  assert.equal(cylCavReport.valid, false, 'expected strict check to reject tangent cylindrical cavity self-contact');
  assert.ok(
    cylCavReport.issues.some(i => /self-touches along tangent generator/.test(i)),
    `unexpected issues: ${JSON.stringify(cylCavReport.issues)}`,
  );

  // 3. Internal spherical cavity shell (dx=5 and diag=[3, 4, 0], with and without face.analytic metadata)
  const sp10 = makeSphere(10);
  const sp5 = makeSphere(5);
  for (const offset of [[5, 0, 0], [3, 4, 0]]) {
    const rawSp = booleanAnalytic(sp10, transformBrep(sp5, { matrix: I3, offset }), 'difference', { nonManifold: 'keep' });
    const spSolid = { ...rawSp, bodies: rawSp.bodies.map(b => ({ ...b, kind: 'solid' })) };
    clearBrepCheckCache();
    const spReport = checkBrep(spSolid, { strict: true });
    assert.equal(spReport.valid, false, `expected strict check to reject tangent sphere cavity at ${offset}`);
    assert.ok(spReport.issues.some(i => /self-touches at/.test(i)));

    const stripped = { ...spSolid, faces: spSolid.faces.map(({ analytic, ...rest }) => rest) };
    clearBrepCheckCache();
    const strippedReport = checkBrep(stripped, { strict: true });
    assert.equal(strippedReport.valid, false, `expected strict check to reject stripped NURBS tangent sphere at ${offset}`);
    assert.ok(strippedReport.issues.some(i => /self-touches at/.test(i)));
  }
});

test('near-tangent off-seam controls, D204 external tangent two-body unions, and stepped bosses remain valid (#4689)', () => {
  // 1. Off-seam near-tangent cylinder subtract (dy = 4.999)
  const nearCylDoc = part()
    .extrude(sketch().circle({ r: 10, x: 0, y: 0 }), { h: 20 })
    .subtract(q => q.extrude(sketch().circle({ r: 5, x: 0, y: 4.999 }), { h: 20 }))
    .doc;
  const nearCylBrep = evaluateCadPart(nearCylDoc).outputs[0].brep;
  assert.equal(checkBrep(nearCylBrep, { strict: true }).valid, true);
  assert.equal(isWatertightMesh(tessellateBrep(nearCylBrep)), true);
  const expectedCylVol = Math.PI * (100 - 25) * 20;
  assert.ok(Math.abs(brepMassProperties(nearCylBrep, 1).volume - expectedCylVol) / expectedCylVol < 1e-4);

  // 2. Off-seam near-tangent sphere cavity subtract (dx = 4.99)
  const sp10 = makeSphere(10);
  const sp5 = makeSphere(5);
  const nearSpBrep = booleanAnalytic(sp10, transformBrep(sp5, { matrix: I3, offset: [4.99, 0, 0] }), 'difference');
  assert.equal(nearSpBrep.shells.length, 2);
  assert.equal(checkBrep(nearSpBrep, { strict: true }).valid, true);
  const expectedSpVol = (4 / 3) * Math.PI * (1000 - 125);
  assert.ok(Math.abs(brepMassProperties(nearSpBrep, 1).volume - expectedSpVol) / expectedSpVol < 1e-4);

  // 3. External tangent two-body unions (D204)
  const extCyl = booleanAnalytic(
    createCylinderBrep(10, 20),
    transformBrep(createCylinderBrep(5, 20), { matrix: I3, offset: [0, 15, 0] }),
    'union',
  );
  assert.equal(extCyl.bodies.length, 2);
  assert.equal(checkBrep(extCyl, { strict: true }).valid, true);

  const extSp = booleanAnalytic(sp10, transformBrep(sp5, { matrix: I3, offset: [15, 0, 0] }), 'union');
  assert.equal(extSp.bodies.length, 2);
  assert.equal(checkBrep(extSp, { strict: true }).valid, true);

  // 4. Stepped tangent boss (z in [0, 10] union z in [10, 15], genus 0)
  const steppedBoss = booleanAnalytic(
    createCylinderBrep(10, 10),
    transformBrep(createCylinderBrep(5, 5), { matrix: I3, offset: [0, 5, 10] }),
    'union',
  );
  const bossRep = checkBrep(steppedBoss, { strict: true });
  assert.equal(bossRep.valid, true, JSON.stringify(bossRep.issues));
  assert.equal(bossRep.topology[0].genus, 0);
});
