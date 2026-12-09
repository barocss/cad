/**
 * Wave 36 Item 1 (#2475): Multi-Loop Pipe Network Hardy-Cross Flow & Head-Loss Solver.
 *
 * Implements Hardy Cross (1936) / Streeter & Wylie / EPANET looped-network hydraulics:
 *   - Hazen-Williams SI head-loss resistance K = 10.67 * L / (C^1.852 * D^4.8704) or custom K
 *   - Coupled multi-loop iterative flow relaxation preserving nodal mass conservation identically
 *   - Pipe velocities, head losses, loop head-loss closure residuals & convergence diagnostics
 */

export interface HardyCrossPipeInput {
  readonly id: string;
  /** Pipe length L (m, > 0). */
  readonly lengthM: number;
  /** Pipe inner diameter D (mm, > 0). */
  readonly diameterMM: number;
  /** Hazen-Williams roughness coefficient C (default 120 for cast iron/steel; ignored if resistanceK set). */
  readonly hazenWilliamsC?: number;
  /** Optional explicit resistance coefficient K in h_f = K * |Q|^(n-1) * Q (overrides Hazen-Williams). */
  readonly resistanceK?: number;
  /** Initial mass-conserving flow rate guess Q_0 (m^3/s; signed per pipe orientation). */
  readonly initialFlowM3PerS: number;
}

export interface HardyCrossLoopMember {
  readonly pipeId: string;
  /** +1 if pipe orientation matches loop clockwise traversal, -1 if opposite. */
  readonly sign: 1 | -1;
}

export interface HardyCrossLoopInput {
  readonly id: string;
  readonly members: readonly HardyCrossLoopMember[];
}

export interface HardyCrossNetworkInput {
  readonly pipes: readonly HardyCrossPipeInput[];
  readonly loops: readonly HardyCrossLoopInput[];
  /** Flow head-loss exponent n (default 1.852 Hazen-Williams; use 2.0 for quadratic Darcy). */
  readonly flowExponent?: number;
  /** Head-loss loop closure tolerance (m, default 1e-6). */
  readonly headToleranceM?: number;
  /** Maximum relaxation iterations (default 200). */
  readonly maxIterations?: number;
}

export interface HardyCrossPipeResult {
  readonly id: string;
  readonly resistanceK: number;
  readonly flowM3PerS: number;
  readonly flowLPerS: number;
  readonly velocityMPerS: number;
  readonly headLossM: number;
}

export interface HardyCrossLoopResult {
  readonly id: string;
  readonly headLossResidualM: number;
}

export interface HardyCrossNetworkResult {
  readonly converged: boolean;
  readonly iterations: number;
  readonly maxLoopResidualM: number;
  readonly pipes: readonly HardyCrossPipeResult[];
  readonly loops: readonly HardyCrossLoopResult[];
}

export function hazenWilliamsResistanceK(
  lengthM: number,
  diameterMM: number,
  cCoeff = 120,
): number {
  if (lengthM <= 0 || diameterMM <= 0 || cCoeff <= 0) {
    throw new Error('lengthM, diameterMM, and hazenWilliamsC must be positive');
  }
  const dM = diameterMM * 1e-3;
  return (10.67 * lengthM) / (Math.pow(cCoeff, 1.852) * Math.pow(dM, 4.8704));
}

export function solveHardyCrossPipeNetwork(
  input: HardyCrossNetworkInput,
): HardyCrossNetworkResult {
  if (input.pipes.length === 0 || input.loops.length === 0) {
    throw new Error('pipes and loops must not be empty');
  }
  const n = input.flowExponent ?? 1.852;
  const headTol = input.headToleranceM ?? 1e-6;
  const maxIter = input.maxIterations ?? 200;
  if (n <= 1) throw new Error('flowExponent must be > 1');
  if (headTol <= 0 || maxIter < 1) throw new Error('headToleranceM and maxIterations must be positive');

  const pipeMap = new Map<
    string,
    {
      readonly id: string;
      readonly dM: number;
      readonly K: number;
      flow: number;
    }
  >();

  for (const p of input.pipes) {
    if (pipeMap.has(p.id)) throw new Error(`Duplicate pipe id: ${p.id}`);
    if (p.lengthM <= 0 || p.diameterMM <= 0) {
      throw new Error(`Pipe ${p.id}: lengthM and diameterMM must be positive`);
    }
    const K =
      p.resistanceK !== undefined
        ? p.resistanceK
        : hazenWilliamsResistanceK(p.lengthM, p.diameterMM, p.hazenWilliamsC ?? 120);
    if (K <= 0) throw new Error(`Pipe ${p.id}: resistanceK must be positive`);
    pipeMap.set(p.id, {
      id: p.id,
      dM: p.diameterMM * 1e-3,
      K,
      flow: p.initialFlowM3PerS,
    });
  }

  for (const loop of input.loops) {
    if (loop.members.length < 2) {
      throw new Error(`Loop ${loop.id}: must contain at least 2 pipe members`);
    }
    for (const m of loop.members) {
      if (!pipeMap.has(m.pipeId)) {
        throw new Error(`Loop ${loop.id} references unknown pipeId: ${m.pipeId}`);
      }
    }
  }

  let converged = false;
  let iterations = 0;
  let maxResidual = Infinity;

  for (let iter = 1; iter <= maxIter; iter++) {
    iterations = iter;
    let maxDeltaQ = 0;

    for (const loop of input.loops) {
      let sumH = 0;
      let sumDeriv = 0;
      for (const m of loop.members) {
        const pipe = pipeMap.get(m.pipeId)!;
        const q = m.sign * pipe.flow;
        const absQ = Math.abs(q);
        sumH += pipe.K * Math.pow(absQ, n - 1) * q;
        sumDeriv += n * pipe.K * Math.pow(Math.max(absQ, 1e-12), n - 1);
      }
      if (sumDeriv > 1e-18) {
        const deltaQ = -sumH / sumDeriv;
        if (Math.abs(deltaQ) > maxDeltaQ) maxDeltaQ = Math.abs(deltaQ);
        for (const m of loop.members) {
          const pipe = pipeMap.get(m.pipeId)!;
          pipe.flow += m.sign * deltaQ;
        }
      }
    }

    // Recompute closure residuals after full sweep of all loops
    maxResidual = 0;
    for (const loop of input.loops) {
      let res = 0;
      for (const m of loop.members) {
        const pipe = pipeMap.get(m.pipeId)!;
        const q = m.sign * pipe.flow;
        res += pipe.K * Math.pow(Math.abs(q), n - 1) * q;
      }
      if (Math.abs(res) > maxResidual) maxResidual = Math.abs(res);
    }

    if (maxResidual <= headTol && maxDeltaQ <= 1e-9) {
      converged = true;
      break;
    }
  }

  const pipeResults: HardyCrossPipeResult[] = input.pipes.map((p) => {
    const state = pipeMap.get(p.id)!;
    const area = (Math.PI * state.dM * state.dM) / 4;
    const absQ = Math.abs(state.flow);
    return {
      id: state.id,
      resistanceK: state.K,
      flowM3PerS: state.flow,
      flowLPerS: state.flow * 1000,
      velocityMPerS: absQ / area,
      headLossM: state.K * Math.pow(absQ, n),
    };
  });

  const loopResults: HardyCrossLoopResult[] = input.loops.map((loop) => {
    let res = 0;
    for (const m of loop.members) {
      const pipe = pipeMap.get(m.pipeId)!;
      const q = m.sign * pipe.flow;
      res += pipe.K * Math.pow(Math.abs(q), n - 1) * q;
    }
    return { id: loop.id, headLossResidualM: res };
  });

  return {
    converged,
    iterations,
    maxLoopResidualM: maxResidual,
    pipes: pipeResults,
    loops: loopResults,
  };
}
