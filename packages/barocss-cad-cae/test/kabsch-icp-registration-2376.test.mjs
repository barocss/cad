import test from 'node:test';
import assert from 'node:assert/strict';

import { applyRigidTransform3D, solveKabschAlignment, runIcpRegistration } from '../src/index.ts';
import {
  solveKabschAlignment as solveKabschFromMesh,
} from '../src/geometry-cam/kabsch-icp-registration.ts';

test('Wave 20 Item 4 (#2376) — 3D Kabsch/Horn SO(3) Rigid Alignment & ICP Metrology Registration', async (t) => {
  await t.test('recovers exact 3D rotation, translation, det(R)=+1, and similarity scale on paired & coplanar sets', () => {
    assert.equal(solveKabschFromMesh, solveKabschAlignment);

    const source = [
      [0, 0, 0],
      [10, 0, 0],
      [0, 6, 0],
      [0, 0, 4],
      [5, 3, 2],
      [-3, 7, 1],
    ];

    // Known rotation: 35 deg around normalized axis (1, 2, -1)
    const angle = (35 * Math.PI) / 180;
    const ax = 1 / Math.sqrt(6);
    const ay = 2 / Math.sqrt(6);
    const az = -1 / Math.sqrt(6);
    const w = Math.cos(angle / 2);
    const s = Math.sin(angle / 2);
    const qTrue = [w, ax * s, ay * s, az * s];
    const [qw, qx, qy, qz] = qTrue;
    const rTrue = [
      [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qw * qz), 2 * (qx * qz + qw * qy)],
      [2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx)],
      [2 * (qx * qz - qw * qy), 2 * (qy * qz + qw * qx), 1 - 2 * (qx * qx + qy * qy)],
    ];
    const tTrue = [12.5, -7.25, 4.75];

    const target = applyRigidTransform3D(source, {
      rotation: rTrue,
      quaternion: qTrue,
      scale: 1,
      translation: tTrue,
    });

    const fit = solveKabschAlignment(source, target);
    assert.ok(fit.rmsError < 1e-12);
    assert.ok(Math.abs(fit.determinant - 1) < 1e-12);
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(fit.translation[i] - tTrue[i]) < 1e-12);
      for (let j = 0; j < 3; j++) {
        assert.ok(Math.abs(fit.rotation[i][j] - rTrue[i][j]) < 1e-12);
      }
    }

    // Reflection-safety test: mirrored target must still produce proper rotation det(R) = +1
    const mirrored = source.map(([x, y, z]) => [x, y, -z]);
    const reflFit = solveKabschAlignment(source, mirrored);
    assert.ok(Math.abs(reflFit.determinant - 1) < 1e-12);

    // Similarity scale test (scale = 2.5)
    const scaledTarget = applyRigidTransform3D(source, {
      rotation: rTrue,
      quaternion: qTrue,
      scale: 2.5,
      translation: tTrue,
    });
    const simFit = solveKabschAlignment(source, scaledTarget, { allowScale: true });
    assert.ok(Math.abs(simFit.scale - 2.5) < 1e-12);
    assert.ok(simFit.rmsError < 1e-12);
  });

  await t.test('converges unordered 3D metrology cloud via ICP and rejects gross outliers with trimRatio', () => {
    // Asymmetric 3D bracket feature cloud (27 points)
    const target = [];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        for (let k = 0; k < 3; k++) {
          target.push([i * 12, j * 8 + i * 1.5, k * 5 + j * 0.7]);
        }
      }
    }

    // Apply modest rigid misalignment (12 deg about Z, 6 deg about X, translate [2, -1.5, 1])
    const cz = Math.cos((12 * Math.PI) / 180);
    const sz = Math.sin((12 * Math.PI) / 180);
    const cx = Math.cos((6 * Math.PI) / 180);
    const sx = Math.sin((6 * Math.PI) / 180);
    const rot = [
      [cz, -sz * cx, sz * sx],
      [sz, cz * cx, -cz * sx],
      [0, sx, cx],
    ];
    const shifted = applyRigidTransform3D(target, {
      rotation: rot,
      quaternion: [1, 0, 0, 0],
      scale: 1,
      translation: [2.0, -1.5, 1.0],
    });
    // Shuffle order to ensure unordered correspondence discovery
    const shuffled = shifted.slice().reverse();

    const icp = runIcpRegistration(shuffled, target, {
      maxIterations: 60,
      tolerance: 1e-9,
    });
    assert.equal(icp.converged, true);
    assert.ok(icp.rmsError < 1e-6);
    assert.ok(icp.maxError < 1e-5);

    // Add 2 gross metrology outliers and verify trimmed ICP recovers exact alignment
    const withOutliers = [...shuffled, [500, -400, 300], [-300, 600, -250]];
    const trimmed = runIcpRegistration(withOutliers, target, {
      maxIterations: 60,
      tolerance: 1e-9,
      trimRatio: 0.9,
    });
    assert.equal(trimmed.converged, true);
    assert.ok(trimmed.rmsError < 1e-6);
  });
});
