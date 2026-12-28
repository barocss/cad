import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  booleanTolerant,
  brepMassProperties,
  checkBrep,
  coTessellateBrepWatertight,
  evaluateCadPart,
  tessellateBrep,
  transformBrep,
  validateExportMesh,
  verifyWatertightCoTessellation,
} from '../dist/index.js';
import { createCylinderBrep } from '../dist/api/index.js';
import { loopVectorArea } from '../dist/brep/brep-types-internal.js';
import { surfaceEvaluator } from '../dist/core/math.js';

describe('#4594 & #4595: 45-deg tilted near-tangent equal-radius cylinders', () => {
  it('passes strict booleanAnalytic/booleanTolerant and watertight STL tessellation across dy in [0..1e-3]', () => {
    const s = Math.SQRT1_2;
    const c1 = createCylinderBrep(10, 40);

    for (const dy of [0, 1e-6, 1e-5, 1e-4, 1e-3]) {
      const c3 = transformBrep(createCylinderBrep(10, 50), {
        matrix: [s, 0, s, 0, 1, 0, -s, 0, s],
        offset: [-17.5, dy, 2],
      });

      for (const op of ['union', 'difference', 'intersection']) {
        const brep = booleanAnalytic(c1, c3, op);
        const strict = checkBrep(brep, { strict: true });
        assert.equal(strict.valid, true, `analytic dy=${dy} ${op} strict failed: ${strict.issues.join('; ')}`);

        const tolRes = booleanTolerant(c1, c3, op);
        const tolStrict = checkBrep(tolRes.brep, { strict: true });
        assert.equal(tolStrict.valid, true, `tolerant dy=${dy} ${op} strict failed: ${tolStrict.issues.join('; ')}`);

        const m = tessellateBrep(brep);
        const stl1 = validateExportMesh(m.positions, m.indices, { format: 'stl' });
        assert.equal(stl1.ok, true, `tessellateBrep dy=${dy} ${op} STL failed: open=${stl1.metrics.openBoundaryEdgeCount}, deg=${stl1.metrics.degenerateTriangleCount}`);
        assert.equal(stl1.metrics.openBoundaryEdgeCount, 0);
        assert.equal(stl1.metrics.degenerateTriangleCount, 0);

        if (dy === 1e-6) {
          const ct = coTessellateBrepWatertight(brep);
          assert.equal(ct.verification.isWatertight, true, `cotess dy=${dy} ${op} verification failed`);
          assert.equal(ct.verification.openBoundaryEdgeCount, 0);
          assert.equal(ct.verification.degenerateTriangleCount, 0);

          const stl2 = validateExportMesh(ct.mesh.positions, ct.mesh.indices, { format: 'stl' });
          assert.equal(stl2.ok, true, `cotess dy=${dy} ${op} STL failed: open=${stl2.metrics.openBoundaryEdgeCount}, deg=${stl2.metrics.degenerateTriangleCount}`);
          assert.equal(stl2.metrics.openBoundaryEdgeCount, 0);
          assert.equal(stl2.metrics.degenerateTriangleCount, 0);
        }
      }
    }
  });

  it('verifyWatertightCoTessellation reports sub-1e-12 area degenerate triangles as non-watertight', () => {
    // Closed tetrahedron with one face replaced by a collinear sub-1e-12 degenerate triangle
    // plus its adjacent non-degenerate triangles, verifying degenerate detection and open edges.
    const positions = new Float64Array([
      0, 0, 0,
      10, 0, 0,
      0, 10, 0,
      0, 0, 10,
      5, 1e-15, 0, // nearly collinear on edge (0, 1)
    ]);
    const indices = new Uint32Array([
      0, 2, 1,
      0, 1, 3,
      1, 2, 3,
      2, 0, 3,
      0, 4, 1, // area = 0.5 * 10 * 1e-15 = 5e-15 <= 1e-12
    ]);
    const report = verifyWatertightCoTessellation({ positions, indices });
    assert.equal(report.degenerateTriangleCount, 1);
    assert.equal(report.isWatertight, false);
  });
});

function evalPartSingleBrep(rawFeatures) {
  const features = [];
  for (const f of rawFeatures) {
    if (f.sketch && typeof f.sketch === 'object') {
      const skId = `${f.id}_sk`;
      features.push({ id: skId, kind: 'sketch', ...f.sketch });
      features.push({ ...f, sketch: skId });
    } else features.push(f);
  }
  const r = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  return Object.values(r.outputs)[0].brep;
}

function makeEulerRot(rxDeg, ryDeg, rzDeg) {
  const [rx, ry, rz] = [rxDeg, ryDeg, rzDeg].map(d => (d * Math.PI) / 180);
  const [cx, sx] = [Math.cos(rx), Math.sin(rx)];
  const [cy, sy] = [Math.cos(ry), Math.sin(ry)];
  const [cz, sz] = [Math.cos(rz), Math.sin(rz)];
  return [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
}

function signedPlaneNormal(face) {
  const s = face.surface;
  const u0 = s.knotsU[s.degreeU], u1 = s.knotsU[s.controlPoints.length];
  const v0 = s.knotsV[s.degreeV], v1 = s.knotsV[s.controlPoints[0].length];
  const um = 0.5 * (u0 + u1), vm = 0.5 * (v0 + v1);
  const hu = (u1 - u0) * 1e-4, hv = (v1 - v0) * 1e-4;
  const ev = surfaceEvaluator(s);
  const pU0 = ev(um - hu, vm), pU1 = ev(um + hu, vm);
  const pV0 = ev(um, vm - hv), pV1 = ev(um, vm + hv);
  const ux = pU1[0] - pU0[0], uy = pU1[1] - pU0[1], uz = pU1[2] - pU0[2];
  const vx = pV1[0] - pV0[0], vy = pV1[1] - pV0[1], vz = pV1[2] - pV0[2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const ln = Math.hypot(nx, ny, nz);
  const sg = face.sense === 'forward' ? 1 : -1;
  return [sg * nx / ln, sg * ny / ln, sg * nz / ln];
}

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe('Phase 3-A (#4942): tiny-tilt coaxial cylinders and crossing equal cones', () => {
  const makeCyl = (id, r, h, from) => ({
    id, kind: 'extrude', height: h,
    sketch: { profile: 'circle', center: [0, 0], radius: r, plane: { origin: [0, 0, from], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
  });
  const makeCone = (id, r1, r2, h, cz) => ({
    id, kind: 'revolve', axis: { origin: [0, 0], direction: 'y' }, angle: 360,
    sketch: { profile: 'polygon', points: [[0, 0], [r1, 0], [r2, h], [0, h]], plane: { origin: [0, 0, cz], normal: [0, -1, 0], xAxis: [1, 0, 0] } },
  });
  const M = makeEulerRot(35, -50, 72);
  const OFF = [1200, -800, 500];
  const se3 = (b) => transformBrep(b, { matrix: M, offset: OFF });

  it('loopVectorArea preserves exact sign on razor-thin rational arc crescent at origin and off-origin', () => {
    const r = 15, dx = 0.00349;
    const w = Math.SQRT1_2;
    const outerArc = {
      kind: 'curve',
      id: 'outer_arc',
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[0, r, 0], [r, r, 0], [r, 0, 0]],
      weights: [1, w, 1],
    };
    const innerArc = {
      kind: 'curve',
      id: 'inner_arc',
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[r - dx, 0, 0], [r - dx, r, 0], [0, r, 0]],
      weights: [1, w, 1],
    };
    const capBottom = {
      kind: 'curve',
      id: 'cap_bottom',
      degree: 1,
      knots: [0, 0, 1, 1],
      controlPoints: [[r, 0, 0], [r - dx, 0, 0]],
      weights: [1, 1],
    };
    const uses = [
      { curve: outerArc, sense: 'forward' },
      { curve: capBottom, sense: 'forward' },
      { curve: innerArc, sense: 'forward' },
    ];
    const areaOrigin = loopVectorArea(uses);
    // Exact quarter-circle minus quarter-ellipse: -(π/4) * r * dx ≈ -0.04111559 mm².
    const expected = -(Math.PI / 4) * r * dx;
    assert.ok(Math.abs(areaOrigin[2] - expected) < 1e-7, `unexpected origin crescent area ${areaOrigin[2]} vs ${expected}`);
    const shift = c => ({ ...c, controlPoints: c.controlPoints.map(([x, y, z]) => [x + OFF[0], y + OFF[1], z + OFF[2]]) });
    const areaOff = loopVectorArea(uses.map(u => ({ ...u, curve: shift(u.curve) })));
    assert.ok(Math.abs(areaOff[2] - expected) < 1e-7, `off-origin drift ${areaOff[2]} vs ${expected}`);
  });

  it('passes tiny-tilt coaxial cylinders across 0.0005..1 deg, radial perturbations, and SE(3) with closed-form volume and signed normals', () => {
    const a = evalPartSingleBrep([makeCyl('a', 15, 40, -20)]);
    const vCyl = Math.PI * 15 * 15 * 40;
    for (const ang of [0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 1]) {
      const b = evalPartSingleBrep([makeCyl('b', 15, 40, -20), { id: 'rb', kind: 'rotate', target: 'b', axis: 'y', angle: ang, pivot: [0, 0, 0] }]);
      for (const op of ['union', 'difference', 'intersection']) {
        const res = booleanAnalytic(a, b, op, { id: 'r' });
        const strict = checkBrep(res, { strict: true });
        assert.equal(strict.valid, true, `cyl tilt=${ang} ${op} strict failed: ${strict.issues.join('; ')}`);
        if (op === 'difference') {
          assert.equal(res.bodies.length, 4);
          const vExp = (2 * 15 * 20 * 20 + (4 / 3) * 15 ** 3) * Math.sin((ang * Math.PI) / 180);
          const vGot = brepMassProperties(res, 1, { quadratureSegments: 16 }).volume;
          assert.ok(Math.abs(vGot - vExp) / vExp < 0.02, `cyl tilt=${ang} diff vol=${vGot} exp=${vExp}`);
          for (const f of res.faces) {
            if (f.name?.startsWith('a.top')) assert.ok(dot3(signedPlaneNormal(f), [0, 0, 1]) >= 1 - 1e-6);
            if (f.name?.startsWith('a.bottom')) assert.ok(dot3(signedPlaneNormal(f), [0, 0, -1]) >= 1 - 1e-6);
          }
        }
      }
      if (ang === 0.001 || ang === 0.1) {
        const u = booleanAnalytic(a, b, 'union', { id: 'r' });
        const n = booleanAnalytic(a, b, 'intersection', { id: 'r' });
        const vU = brepMassProperties(u, 1).volume;
        const vI = brepMassProperties(n, 1).volume;
        assert.ok(Math.abs(vU + vI - 2 * vCyl) < 1e-2, `cyl tilt=${ang} inclusion-exclusion: ${vU + vI} vs ${2 * vCyl}`);
      }
    }
    for (const dr of [-0.001, -0.0001, 0.0001, 0.001]) {
      const b = evalPartSingleBrep([makeCyl('b', 15 + dr, 40, -20), { id: 'rb', kind: 'rotate', target: 'b', axis: 'y', angle: 0.01, pivot: [0, 0, 0] }]);
      for (const op of ['union', 'difference']) {
        const res = booleanAnalytic(a, b, op, { id: 'r' });
        assert.equal(checkBrep(res, { strict: true }).valid, true, `cyl dr=${dr} ${op}`);
      }
    }
    // Off-origin + rotated SE(3) frame
    const aSE3 = se3(a);
    const b01SE3 = se3(evalPartSingleBrep([makeCyl('b', 15, 40, -20), { id: 'rb', kind: 'rotate', target: 'b', axis: 'y', angle: 0.01, pivot: [0, 0, 0] }]));
    const uSE3 = booleanAnalytic(aSE3, b01SE3, 'union', { id: 'r' });
    assert.equal(checkBrep(uSE3, { strict: true }).valid, true);
    const vUSE3 = brepMassProperties(uSE3, 1).volume;
    assert.ok(Math.abs(vUSE3 - vCyl) < 5, `cyl SE3 union vol=${vUSE3}`);
    const b001SE3 = se3(evalPartSingleBrep([makeCyl('b', 15, 40, -20), { id: 'rb', kind: 'rotate', target: 'b', axis: 'y', angle: 0.001, pivot: [0, 0, 0] }]));
    const dSE3 = booleanAnalytic(aSE3, b001SE3, 'difference', { id: 'r' });
    assert.equal(checkBrep(dSE3, { strict: true }).valid, true);
  });

  it('passes crossing equal cones across 0.0005..90 deg, unequal-slope fallback, and SE(3) with inclusion-exclusion volume checks', () => {
    const a = evalPartSingleBrep([makeCone('a', 15, 5, 30, -15)]);
    const vCone = (Math.PI * 30 / 3) * (225 + 75 + 25);
    for (const ang of [0.0005, 0.001, 0.01, 0.1, 1, 5, 15, 45, 90]) {
      const b = evalPartSingleBrep([makeCone('b', 15, 5, 30, -15), { id: 'rb', kind: 'rotate', target: 'b', axis: 'y', angle: ang, pivot: [0, 0, 0] }]);
      const u = booleanAnalytic(a, b, 'union', { id: 'r' });
      const d = booleanAnalytic(a, b, 'difference', { id: 'r' });
      const n = booleanAnalytic(a, b, 'intersection', { id: 'r' });
      for (const [op, r] of [['union', u], ['difference', d], ['intersection', n]]) {
        const strict = checkBrep(r, { strict: true });
        assert.equal(strict.valid, true, `cone tilt=${ang} ${op}: ${strict.issues.join('; ')}`);
      }
      if (ang === 0.01 || ang === 0.1 || ang === 1 || ang === 5 || ang === 15) {
        const vU = brepMassProperties(u, 1, { quadratureSegments: 16 }).volume;
        const vI = brepMassProperties(n, 1, { quadratureSegments: 16 }).volume;
        const vD = brepMassProperties(d, 1, { quadratureSegments: 16 }).volume;
        assert.ok(Math.abs(vU + vI - 2 * vCone) < 1e-2, `cone tilt=${ang} U+I=${vU + vI} vs ${2 * vCone}`);
        assert.ok(Math.abs(vU - vI - 2 * vD) < 1e-2, `cone tilt=${ang} U-I=${vU - vI} vs ${2 * vD}`);
      }
    }
    // Unequal cone slope falls back to general marcher cleanly
    const bUnequal = evalPartSingleBrep([makeCone('b', 14, 6, 30, -15), { id: 'rb', kind: 'rotate', target: 'b', axis: 'y', angle: 5, pivot: [0, 0, 0] }]);
    const dUnequal = booleanAnalytic(a, bUnequal, 'difference', { id: 'r' });
    assert.equal(checkBrep(dUnequal, { strict: true }).valid, true);
    assert.ok(brepMassProperties(dUnequal, 1).volume > 0);
    // Off-origin + rotated SE(3) frame
    const aSE3 = se3(a);
    const b01SE3 = se3(evalPartSingleBrep([makeCone('b', 15, 5, 30, -15), { id: 'rb', kind: 'rotate', target: 'b', axis: 'y', angle: 0.01, pivot: [0, 0, 0] }]));
    const uSE3 = booleanAnalytic(aSE3, b01SE3, 'union', { id: 'r' });
    assert.equal(checkBrep(uSE3, { strict: true }).valid, true);
    assert.ok(Math.abs(brepMassProperties(uSE3, 1, { quadratureSegments: 16 }).volume - vCone) < 3);
    const b001SE3 = se3(evalPartSingleBrep([makeCone('b', 15, 5, 30, -15), { id: 'rb', kind: 'rotate', target: 'b', axis: 'y', angle: 0.001, pivot: [0, 0, 0] }]));
    const dSE3 = booleanAnalytic(aSE3, b001SE3, 'difference', { id: 'r' });
    assert.equal(checkBrep(dSE3, { strict: true }).valid, true);
    // Critic R1 regressions: near-antiparallel 179.9 deg + SE(3) 0.002 deg cone union/difference/intersection mass
    const bAnti = evalPartSingleBrep([makeCone('b', 15, 5, 30, -15), { id: 'rb', kind: 'rotate', target: 'b', axis: 'x', angle: 179.9, pivot: [0, 0, 0] }]);
    for (const op of ['union', 'difference', 'intersection']) {
      const rAnti = booleanAnalytic(a, bAnti, op, { id: 'r' });
      assert.equal(checkBrep(rAnti, { strict: true }).valid, true, `cone 179.9 ${op}`);
      assert.ok(brepMassProperties(rAnti, 1, { quadratureSegments: 16 }).volume > 0);
    }
    const axLen = Math.hypot(1, 1, 0), [ax, ay, az] = [1 / axLen, 1 / axLen, 0];
    const ca = Math.cos(0.7), sa = Math.sin(0.7), ta = 1 - ca;
    const mR1 = [
      ta * ax * ax + ca, ta * ax * ay - sa * az, ta * ax * az + sa * ay,
      ta * ax * ay + sa * az, ta * ay * ay + ca, ta * ay * az - sa * ax,
      ta * ax * az - sa * ay, ta * ay * az + sa * ax, ta * az * az + ca,
    ];
    const offR1 = [120, -80, 45];
    const aR1 = transformBrep(a, { matrix: mR1, offset: offR1 });
    const bR1 = transformBrep(evalPartSingleBrep([makeCone('b', 15, 5, 30, -15), { id: 'rb', kind: 'rotate', target: 'b', axis: 'y', angle: 0.002, pivot: [0, 0, 0] }]), { matrix: mR1, offset: offR1 });
    for (const op of ['union', 'difference', 'intersection']) {
      const rR1 = booleanAnalytic(aR1, bR1, op, { id: 'r' });
      assert.equal(checkBrep(rR1, { strict: true }).valid, true, `cone SE3 0.002 ${op}`);
      assert.ok(brepMassProperties(rR1, 1, { quadratureSegments: 16 }).volume > 0);
    }
  });

  it('passes almost-antiparallel equal cones across 179.5..180 deg and SE(3) with exact inclusion-exclusion volume', () => {
    const a = evalPartSingleBrep([makeCone('a', 15, 5, 30, -15)]);
    const vCone = (Math.PI * 30 / 3) * (225 + 75 + 25);
    for (const ang of [179.5, 179.9, 179.95, 179.98, 179.99, 179.995, 179.999, 180]) {
      const b = evalPartSingleBrep([makeCone('b', 15, 5, 30, -15), { id: 'rb', kind: 'rotate', target: 'b', axis: 'x', angle: ang, pivot: [0, 0, 0] }]);
      const u = booleanAnalytic(a, b, 'union', { id: 'r' });
      const d = booleanAnalytic(a, b, 'difference', { id: 'r' });
      const n = booleanAnalytic(a, b, 'intersection', { id: 'r' });
      for (const [op, r] of [['union', u], ['difference', d], ['intersection', n]]) {
        const strict = checkBrep(r, { strict: true });
        assert.equal(strict.valid, true, `cone ${ang} ${op}: ${strict.issues.join('; ')}`);
      }
      const qOpts = { quadratureSegments: ang >= 179.995 && ang < 180 ? 64 : 16 };
      const mU = brepMassProperties(u, 1, qOpts);
      const mI = brepMassProperties(n, 1, qOpts);
      const mD = brepMassProperties(d, 1, qOpts);
      assert.equal(mU.method, 'quadrature', `cone ${ang} union method`);
      assert.equal(mI.method, 'quadrature', `cone ${ang} intersection method`);
      assert.equal(mD.method, 'quadrature', `cone ${ang} difference method`);
      assert.ok(Math.abs(mU.volume + mI.volume - 2 * vCone) < 1e-3, `cone ${ang} U+I=${mU.volume + mI.volume} vs ${2 * vCone}`);
      assert.ok(Math.abs(mU.volume - mI.volume - 2 * mD.volume) < 1e-3, `cone ${ang} U-I=${mU.volume - mI.volume} vs ${2 * mD.volume}`);
      for (const f of u.faces) {
        if (f.name?.startsWith('a.side0')) assert.ok(dot3(signedPlaneNormal(f), [0, 0, -1]) >= 1 - 1e-6);
        if (f.name?.startsWith('a.side2')) assert.ok(dot3(signedPlaneNormal(f), [0, 0, 1]) >= 1 - 1e-6);
      }
    }
    const aSE3 = se3(a);
    const b17995SE3 = se3(evalPartSingleBrep([makeCone('b', 15, 5, 30, -15), { id: 'rb', kind: 'rotate', target: 'b', axis: 'x', angle: 179.95, pivot: [0, 0, 0] }]));
    const uSE3 = booleanAnalytic(aSE3, b17995SE3, 'union', { id: 'r' });
    const dSE3 = booleanAnalytic(aSE3, b17995SE3, 'difference', { id: 'r' });
    const iSE3 = booleanAnalytic(aSE3, b17995SE3, 'intersection', { id: 'r' });
    for (const [op, r] of [['union', uSE3], ['difference', dSE3], ['intersection', iSE3]]) {
      assert.equal(checkBrep(r, { strict: true }).valid, true, `cone SE3 179.95 ${op}`);
    }
    const qOpts = { quadratureSegments: 16 };
    const vU = brepMassProperties(uSE3, 1, qOpts).volume;
    const vI = brepMassProperties(iSE3, 1, qOpts).volume;
    const vD = brepMassProperties(dSE3, 1, qOpts).volume;
    assert.ok(Math.abs(vU + vI - 2 * vCone) < 1e-2, `cone SE3 179.95 U+I=${vU + vI} vs ${2 * vCone}`);
    assert.ok(Math.abs(vU - vI - 2 * vD) < 1e-2, `cone SE3 179.95 U-I=${vU - vI} vs ${2 * vD}`);
  });
});
