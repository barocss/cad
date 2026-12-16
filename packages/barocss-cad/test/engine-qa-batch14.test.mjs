import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanCutWithClearance,
  brepFromPrismatic,
  checkBrep,
  coTessellateBrepWatertight,
  dxfToSketchCurves,
  evaluateCadPart,
  parseDxf,
  prismaticFromProfile,
  readObj,
  solveGcs2D,
  solveGcs3D,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

test('#4368 [P1]: booleanCutWithClearance overlapping tools with offsetEdges=round drops 0-volume 2-coedge spur body and tessellates cleanly', () => {
  const makeBox = (dx, dy, dz, tag) => brepFromPrismatic(prismaticFromProfile({
    outer: [{ kind: 'line', start: [0, 0] }, { kind: 'line', start: [dx, 0] }, { kind: 'line', start: [dx, dy] }, { kind: 'line', start: [0, dy] }],
    from: 0, height: dz, tag,
  }), { id: tag });
  const makeCyl = (r, h, tag) => brepFromPrismatic(prismaticFromProfile({
    outer: [
      { kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [-r, 0], center: [0, 0], direction: 'ccw' },
    ],
    from: 0, height: h, tag,
  }), { id: tag });
  const tx = (b, x, y, z) => transformBrep(b, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [x, y, z] });
  const stock = makeBox(40, 40, 20, 'st');
  const tool1 = tx(makeBox(10, 10, 15, 'm1'), 12, 15, 10);
  const tool2 = tx(makeCyl(5, 15, 'm2'), 22, 20, 10);

  const res = booleanCutWithClearance(stock, [tool1, tool2], {
    offset: 0.5,
    offsetFaces: 'all',
    offsetEdges: 'round',
  });
  assert.equal(res.bodies.length, 1, `expected 1 clean solid body, got ${res.bodies.length}`);
  assert.equal(checkBrep(res, { strict: true }).valid, true);
  const mesh = tessellateBrep(res);
  assert.ok(mesh.indices.length > 0);
  const wt = coTessellateBrepWatertight(res);
  assert.ok(wt.mesh.indices.length > 0);
  assert.equal(wt.verification.isWatertight, true);
  assert.equal(wt.verification.isManifold, true);
});

test('#4337 [P1]: solveGcs2D and solveGcs3D escape d=0 coincident initial singularities on Euclidean distance constraints', () => {
  // 1) 2D distance
  const rDist = solveGcs2D({
    points: [{ id: 'p0', x: 0, y: 0, fixed: true }, { id: 'p1', x: 0, y: 0 }],
    constraints: [{ id: 'd1', kind: 'distance', pointA: 'p0', pointB: 'p1', value: 10 }],
  });
  assert.equal(rDist.converged, true);
  assert.notEqual(rDist.status, 'conflicting');
  assert.ok(rDist.maxResidual < 1e-6, `maxResidual=${rDist.maxResidual}`);

  // 2) 2D length
  const rLen = solveGcs2D({
    points: [{ id: 'p0', x: 0, y: 0, fixed: true }, { id: 'p1', x: 0, y: 0 }],
    lines: [{ id: 'l1', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [{ id: 'c1', kind: 'length', lineId: 'l1', value: 10 }],
  });
  assert.equal(rLen.converged, true);
  assert.ok(rLen.maxResidual < 1e-6);

  // 3) 2D point-on-circle
  const rPoc = solveGcs2D({
    points: [{ id: 'c', x: 0, y: 0, fixed: true }, { id: 'p', x: 0, y: 0 }],
    circles: [{ id: 'cir', centerPointId: 'c', radius: 10, fixedRadius: true }],
    constraints: [{ id: 'c1', kind: 'point-on-circle', pointId: 'p', circleId: 'cir' }],
  });
  assert.equal(rPoc.converged, true);
  assert.ok(rPoc.maxResidual < 1e-6);

  // 4) 2D tangent-circle-circle (internal & external)
  for (const mode of ['internal', 'external']) {
    const rTan = solveGcs2D({
      points: [{ id: 'c1', x: 0, y: 0, fixed: true }, { id: 'c2', x: 0, y: 0 }],
      circles: [
        { id: 'cir1', centerPointId: 'c1', radius: 10, fixedRadius: true },
        { id: 'cir2', centerPointId: 'c2', radius: 4, fixedRadius: true },
      ],
      constraints: [{ id: 't1', kind: 'tangent-circle-circle', circleA: 'cir1', circleB: 'cir2', mode }],
    });
    assert.equal(rTan.converged, true, `mode=${mode} failed`);
    assert.ok(rTan.maxResidual < 1e-6, `mode=${mode} maxResidual=${rTan.maxResidual}`);
  }

  // 5) 3D distance3d
  const r3d = solveGcs3D({
    points: [{ id: 'p0', x: 0, y: 0, z: 0, fixed: true }, { id: 'p1', x: 0, y: 0, z: 0 }],
    constraints: [{ id: 'd1', kind: 'distance3d', pointA: 'p0', pointB: 'p1', value: 10 }],
  });
  assert.equal(r3d.converged, true);
  assert.notEqual(r3d.status, 'conflicting');
  assert.ok(r3d.maxResidual < 1e-6, `r3d maxResidual=${r3d.maxResidual}`);
});

test('#4372 [P2]: readObj ear-clips concave n-gons with strictly positive signed areas and exact total area', () => {
  const obj = [
    'v 0 0 0',
    'v 10 0 0',
    'v 10 10 0',
    'v 5 2 0',
    'v 0 10 0',
    'f 1 2 3 4 5',
  ].join('\n');
  const mesh = readObj(obj);
  assert.equal(mesh.indices.length, 9);
  let totalArea = 0;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = [mesh.indices[i], mesh.indices[i + 1], mesh.indices[i + 2]];
    const ax = mesh.positions[3 * a], ay = mesh.positions[3 * a + 1];
    const bx = mesh.positions[3 * b], by = mesh.positions[3 * b + 1];
    const cx = mesh.positions[3 * c], cy = mesh.positions[3 * c + 1];
    const area = 0.5 * ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
    assert.ok(area > 0, `expected positive area, got ${area}`);
    totalArea += area;
  }
  assert.ok(Math.abs(totalArea - 60) < 1e-9, `expected exact area 60, got ${totalArea}`);
});

test('#4312 [P2]: dxfToSketchCurves never emits NaN/Infinity arcs on extreme LWPOLYLINE bulge >= 1e155', () => {
  for (const bulge of ['1e155', '1e160', '1e300', '-1e300']) {
    const dxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LWPOLYLINE', '90', '2', '70', '1',
      '10', '0', '20', '0', '42', bulge,
      '10', '10', '20', '0', '42', '0',
      '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\n');
    const parsed = parseDxf(dxf);
    const res = dxfToSketchCurves(parsed.document);
    assert.ok(res.warnings.length > 0, `expected warning for extreme bulge=${bulge}`);
    for (const c of res.curves) {
      if (c.kind === 'arc') {
        assert.ok(Number.isFinite(c.radius) && Number.isFinite(c.center[0]) && Number.isFinite(c.center[1]));
        assert.ok(Number.isFinite(c.startAngle) && Number.isFinite(c.endAngle));
      }
    }
  }
});

test('#4311 [P2]: hole refuses micro-depth (< 1e-3 mm) with PARAMETER instead of misdiagnosing SELECTION misses the target', () => {
  for (const depth of [1e-7, 1e-5, 1e-4]) {
    assert.throws(
      () => {
        const p = part('t').box({ w: 20, d: 20, h: 10 }).hole(b => b.faces().facing('+z'), { d: 5, x: 10, y: 10, depth });
        evaluateCadPart(p.doc);
      },
      err => err && err.code === 'PARAMETER' && /depth/i.test(err.message),
    );
  }
});
