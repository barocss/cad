import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  hazenWilliamsResistanceK,
  solveHardyCrossPipeNetwork,
} from '../dist/index.js';

describe('Wave 36 Item 1 (#2475) — Multi-Loop Pipe Network Hardy-Cross Solver', () => {
  it('converges a coupled two-loop municipal water network with zero head-loss residual', () => {
    // Classic two-loop network sharing central pipe P3:
    // Node A inflow = 0.10 m^3/s, Node D outflow = 0.04 m^3/s, Node F outflow = 0.06 m^3/s
    // Initial mass-conserving guess:
    //   Loop 1: P1 (A->B, +0.06), P3 (B->C, +0.02), P4 (D->C, -0.02), P2 (A->D, -0.04)
    //   Loop 2: P5 (B->E, +0.04), P6 (E->F, +0.04), P7 (C->F, -0.02), P3 (B->C, -0.02)
    //Wait: check continuity at each node:
    //  A: +0.10 in -> P1(0.06) + P2(0.04) = 0.10
    //  B: P1(0.06) -> P3(0.02) + P5(0.04) = 0.06
    //  D: P2(0.04) -> 0.04 out? Let's make Node D outflow 0.02 and P4 (D->C) = 0.02 -> C gets P3(0.02)+P4(0.02)=0.04 -> P7(C->F)=0.04 -> F gets P6(0.04)+P7(0.04)=0.08!
    const res = solveHardyCrossPipeNetwork({
      pipes: [
        { id: 'P1', lengthM: 300, diameterMM: 250, hazenWilliamsC: 120, initialFlowM3PerS: 0.06 },
        { id: 'P2', lengthM: 400, diameterMM: 200, hazenWilliamsC: 120, initialFlowM3PerS: 0.04 },
        { id: 'P3', lengthM: 250, diameterMM: 150, hazenWilliamsC: 120, initialFlowM3PerS: 0.02 },
        { id: 'P4', lengthM: 300, diameterMM: 200, hazenWilliamsC: 120, initialFlowM3PerS: 0.02 },
        { id: 'P5', lengthM: 350, diameterMM: 200, hazenWilliamsC: 120, initialFlowM3PerS: 0.04 },
        { id: 'P6', lengthM: 250, diameterMM: 200, hazenWilliamsC: 120, initialFlowM3PerS: 0.04 },
        { id: 'P7', lengthM: 350, diameterMM: 200, hazenWilliamsC: 120, initialFlowM3PerS: 0.04 },
      ],
      loops: [
        {
          id: 'L1',
          members: [
            { pipeId: 'P1', sign: 1 },
            { pipeId: 'P3', sign: 1 },
            { pipeId: 'P4', sign: -1 },
            { pipeId: 'P2', sign: -1 },
          ],
        },
        {
          id: 'L2',
          members: [
            { pipeId: 'P5', sign: 1 },
            { pipeId: 'P6', sign: 1 },
            { pipeId: 'P7', sign: -1 },
            { pipeId: 'P3', sign: -1 },
          ],
        },
      ],
    });

    assert.equal(res.converged, true);
    assert.ok(res.maxLoopResidualM < 1e-6, `res=${res.maxLoopResidualM}`);
    assert.ok(res.iterations < 40);

    const byId = Object.fromEntries(res.pipes.map((p) => [p.id, p]));
    // Nodal continuity preserved identically at A (P1 + P2 = 0.10) and B (P1 = P3 + P5)
    assert.ok(Math.abs(byId.P1.flowM3PerS + byId.P2.flowM3PerS - 0.10) < 1e-12);
    assert.ok(Math.abs(byId.P1.flowM3PerS - (byId.P3.flowM3PerS + byId.P5.flowM3PerS)) < 1e-12);
    assert.ok(Math.abs(byId.P6.flowM3PerS + byId.P7.flowM3PerS - 0.08) < 1e-12);
  });

  it('splits flow equally in a symmetric 2-branch parallel loop (exact analytical check)', () => {
    // Two identical parallel pipes with total Q = 0.10 m^3/s, bad initial guess 0.09 / 0.01 -> must converge to 0.05 / 0.05!
    const res = solveHardyCrossPipeNetwork({
      pipes: [
        { id: 'top', lengthM: 200, diameterMM: 200, resistanceK: 500, initialFlowM3PerS: 0.09 },
        { id: 'bot', lengthM: 200, diameterMM: 200, resistanceK: 500, initialFlowM3PerS: 0.01 },
      ],
      loops: [
        {
          id: 'parallel',
          members: [
            { pipeId: 'top', sign: 1 },
            { pipeId: 'bot', sign: -1 },
          ],
        },
      ],
      flowExponent: 2.0,
    });

    assert.equal(res.converged, true);
    assert.ok(Math.abs(res.pipes[0].flowM3PerS - 0.05) < 1e-7);
    assert.ok(Math.abs(res.pipes[1].flowM3PerS - 0.05) < 1e-7);
  });

  it('computes Hazen-Williams K accurately and rejects unknown loop pipe references', () => {
    const k = hazenWilliamsResistanceK(100, 200, 120);
    assert.ok(k > 300 && k < 420, `K=${k}`);
    assert.throws(
      () =>
        solveHardyCrossPipeNetwork({
          pipes: [{ id: 'A', lengthM: 100, diameterMM: 100, initialFlowM3PerS: 0.01 }],
          loops: [
            {
              id: 'L1',
              members: [
                { pipeId: 'A', sign: 1 },
                { pipeId: 'MISSING', sign: -1 },
              ],
            },
          ],
        }),
      /unknown pipeId/,
    );
  });
});
