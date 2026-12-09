import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeCurveCurvatureComb,
  fairCurveEnergyMin,
  approximateCurveWithBiarcs2D,
} from '../dist/index.js';

describe('Wave 14 Item 3 (#2336) — Class-A Curve Fairing, Curvature Comb & G1 Biarc CNC Splines', () => {
  it('computes exact Menger curvature comb, inflection points, and reduces jerk energy via deviation-bounded biharmonic fairing', () => {
    // 1. Exact circle of radius R = 50 -> constant curvature kappa = 1/50 = 0.02, 0 inflections, ~0 jerk energy
    const R = 50;
    const circlePts = [];
    for (let i = 0; i <= 40; i++) {
      const th = (i / 40) * Math.PI;
      circlePts.push([R * Math.cos(th), R * Math.sin(th)]);
    }
    const circComb = computeCurveCurvatureComb(circlePts);
    assert.ok(Math.abs(circComb.maxCurvature - 1 / R) < 1e-4);
    assert.ok(Math.abs(circComb.minRadiusOfCurvature - R) < 0.2);
    assert.equal(circComb.inflectionCount, 0);
    assert.ok(circComb.jerkEnergy < 1e-6);

    // 2. S-curve y = 10 * sin(x * pi / 50) over [0, 100] has 1 clear inflection point at x = 50
    const sPts = [];
    for (let i = 0; i <= 40; i++) {
      const x = (i / 40) * 100;
      const y = 10 * Math.sin((x * Math.PI) / 50);
      sPts.push([x, y]);
    }
    const sComb = computeCurveCurvatureComb(sPts);
    assert.equal(sComb.inflectionCount, 1);

    // 3. Noisy 3D styling curve -> energy-minimizing biharmonic fairing dramatically reduces jerk energy
    // while strictly obeying maxDeviationMM and G1 endpoint tangent pinning!
    const noisy = [];
    for (let i = 0; i <= 32; i++) {
      const u = i / 32;
      const x = u * 100;
      const noise = i >= 4 && i <= 28 ? (i % 2 === 0 ? 0.35 : -0.35) : 0;
      const y = 25 * Math.sin(u * Math.PI) + noise;
      const z = 10 * u * u + noise * 0.5;
      noisy.push([x, y, z]);
    }
    const faired = fairCurveEnergyMin(noisy, {
      iterations: 60,
      stepSize: 0.22,
      maxDeviationMM: 0.5,
      pinEndpoints: true,
      pinEndTangents: true,
    });
    assert.ok(faired.maxDeviationMM <= 0.5 + 1e-12);
    assert.ok(faired.finalJerkEnergy < faired.initialJerkEnergy * 0.15, `jerk energy dropped from ${faired.initialJerkEnergy} to ${faired.finalJerkEnergy}`);
    assert.ok(faired.jerkEnergyReductionPercent > 85);
    // Endpoints and tangent-defining neighbors remain strictly pinned
    assert.deepEqual(faired.points[0], noisy[0]);
    assert.deepEqual(faired.points[1], noisy[1]);
    assert.deepEqual(faired.points[noisy.length - 1], noisy[noisy.length - 1]);
  });

  it('approximates cubic Bezier and elliptical contours with exact G1 tangent-continuous CNC G02/G03 biarc splines', () => {
    // 1. Cubic Bezier S-curve (with inflection): P0=(0,0), P1=(30,40), P2=(70,-40), P3=(100,0)
    const p0 = [0, 0], p1 = [30, 40], p2 = [70, -40], p3 = [100, 0];
    const evalCubic = (t) => {
      const mt = 1 - t;
      const x = mt ** 3 * p0[0] + 3 * mt ** 2 * t * p1[0] + 3 * mt * t ** 2 * p2[0] + t ** 3 * p3[0];
      const y = mt ** 3 * p0[1] + 3 * mt ** 2 * t * p1[1] + 3 * mt * t ** 2 * p2[1] + t ** 3 * p3[1];
      const dx = 3 * mt ** 2 * (p1[0] - p0[0]) + 6 * mt * t * (p2[0] - p1[0]) + 3 * t ** 2 * (p3[0] - p2[0]);
      const dy = 3 * mt ** 2 * (p1[1] - p0[1]) + 6 * mt * t * (p2[1] - p1[1]) + 3 * t ** 2 * (p3[1] - p2[1]);
      return { point: [x, y], tangent: [dx, dy] };
    };

    const res = approximateCurveWithBiarcs2D(evalCubic, {
      toleranceMM: 0.02,
      initialSpans: 2,
      maxDepth: 8,
    });
    assert.ok(res.segmentCount >= 4 && res.arcCount >= 4);
    assert.ok(res.maxDeviationMM <= 0.02, `maxDeviationMM=${res.maxDeviationMM}`);
    assert.ok(res.maxTangentJumpDeg < 1e-6, `G1 tangent jump=${res.maxTangentJumpDeg} deg`);
    // Must contain both G02 (CW) and G03 (CCW) arcs because of the S-curve inflection
    const hasG02 = res.segments.some((s) => s.gcode === 'G02');
    const hasG03 = res.segments.some((s) => s.gcode === 'G03');
    assert.equal(hasG02, true);
    assert.equal(hasG03, true);

    // 2. Exact quarter ellipse a=60, b=30 -> tight tolerance 0.01 mm, accurate perimeter & G0 continuity
    const a = 60, b = 30;
    const ellipseRes = approximateCurveWithBiarcs2D(
      (t) => ({
        point: [a * Math.cos(t), b * Math.sin(t)],
        tangent: [-a * Math.sin(t), b * Math.cos(t)],
      }),
      { tStart: 0, tEnd: Math.PI / 2, toleranceMM: 0.01, initialSpans: 2 },
    );
    assert.ok(ellipseRes.maxDeviationMM <= 0.01);
    assert.ok(ellipseRes.maxTangentJumpDeg < 1e-6);
    // Ramanujan quarter-ellipse perimeter approximation ~= 72.66 mm
    const h = ((a - b) / (a + b)) ** 2;
    const ramanujanQuarter = 0.25 * Math.PI * (a + b) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
    assert.ok(
      Math.abs(ellipseRes.totalArcLength - ramanujanQuarter) / ramanujanQuarter < 0.002,
      `arcLen=${ellipseRes.totalArcLength} vs ${ramanujanQuarter}`,
    );
  });
});
