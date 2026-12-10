/**
 * AC Multi-Bus Newton-Raphson Power Flow Solver.
 *
 * Benchmarks PowerWorld Simulator / PSS/E / ETAP Load Flow (Saadat; Grainger & Stevenson):
 *  - Complex nodal admittance matrix Y_bus = G + jB with line charging & off-nominal taps
 *  - Exact polar Newton-Raphson Jacobian iteration for Slack, PV, and PQ buses
 *  - Converged bus voltage magnitudes (pu), phase angles (deg), Slack/PV reactive injections
 *  - Branch active/reactive power flows (MW / MVAr) and total network I^2R / I^2X losses
 */

export type PowerFlowBusType = 'slack' | 'PV' | 'PQ';

export interface PowerFlowBusInput {
  /** Unique bus identifier string or number label. */
  id: string;
  /** Bus type: exactly one 'slack' bus required. */
  type: PowerFlowBusType;
  /** Specified net active power injection P_gen - P_load (pu on baseMva; ignored for slack). */
  pSpecPu?: number;
  /** Specified net reactive power injection Q_gen - Q_load (pu on baseMva; used for PQ). */
  qSpecPu?: number;
  /** Specified or initial voltage magnitude |V| (pu, default 1.0). */
  vMagPu?: number;
  /** Specified or initial voltage phase angle (deg, default 0.0). */
  vAngleDeg?: number;
}

export interface PowerFlowBranchInput {
  /** Sending-end bus id. */
  from: string;
  /** Receiving-end bus id. */
  to: string;
  /** Series resistance R (pu). */
  rPu: number;
  /** Series reactance X (pu). */
  xPu: number;
  /** Half total line charging susceptance B/2 (pu, default 0). */
  bHalfPu?: number;
  /** Off-nominal transformer tap ratio a on 'from' side (default 1.0). */
  tapRatio?: number;
}

export interface PowerFlowInput {
  buses: PowerFlowBusInput[];
  branches: PowerFlowBranchInput[];
  /** System base apparent power S_base (MVA, default 100). */
  baseMva?: number;
  /** Convergence mismatch tolerance (pu, default 1e-8). */
  tolerancePu?: number;
  /** Maximum Newton-Raphson iterations (default 50). */
  maxIterations?: number;
}

export interface YBusMatrix {
  size: number;
  g: number[][];
  b: number[][];
}

export interface PowerFlowBusResult {
  id: string;
  type: PowerFlowBusType;
  vMagPu: number;
  vAngleDeg: number;
  pNetPu: number;
  qNetPu: number;
  pNetMw: number;
  qNetMvar: number;
}

export interface PowerFlowBranchResult {
  from: string;
  to: string;
  pFromToMw: number;
  qFromToMvar: number;
  pToFromMw: number;
  qToFromMvar: number;
  pLossMw: number;
  qLossMvar: number;
}

export interface PowerFlowResult {
  converged: boolean;
  iterations: number;
  maxMismatchPu: number;
  baseMva: number;
  buses: PowerFlowBusResult[];
  branches: PowerFlowBranchResult[];
  totalRealLossMw: number;
  totalReactiveLossMvar: number;
  minVoltagePu: number;
  maxVoltagePu: number;
}

/**
 * Assembles the nodal admittance matrix Y_bus = G + jB for an AC power network.
 */
export function buildYBusMatrix(
  busIds: string[],
  branches: PowerFlowBranchInput[],
): YBusMatrix {
  const n = busIds.length;
  const idxMap = new Map<string, number>();
  busIds.forEach((id, i) => idxMap.set(id, i));

  const g: number[][] = Array.from({ length: n }, () => Array<number>(n).fill(0));
  const b: number[][] = Array.from({ length: n }, () => Array<number>(n).fill(0));

  for (const br of branches) {
    const i = idxMap.get(br.from);
    const j = idxMap.get(br.to);
    if (i === undefined || j === undefined) {
      throw new Error(`Branch references unknown bus: ${br.from} -> ${br.to}`);
    }
    const z2 = br.rPu * br.rPu + br.xPu * br.xPu;
    if (z2 <= 0) {
      throw new Error(`Branch ${br.from}-${br.to} has zero impedance.`);
    }
    const gSeries = br.rPu / z2;
    const bSeries = -br.xPu / z2;
    const bHalf = br.bHalfPu ?? 0;
    const tap = br.tapRatio ?? 1.0;
    if (tap <= 0) {
      throw new Error(`Branch ${br.from}-${br.to} tapRatio must be positive.`);
    }

    const invTap2 = 1 / (tap * tap);
    const invTap = 1 / tap;

    g[i][i] += gSeries * invTap2;
    b[i][i] += bSeries * invTap2 + bHalf;

    g[j][j] += gSeries;
    b[j][j] += bSeries + bHalf;

    g[i][j] -= gSeries * invTap;
    b[i][j] -= bSeries * invTap;

    g[j][i] -= gSeries * invTap;
    b[j][i] -= bSeries * invTap;
  }

  return { size: n, g, b };
}

function solveLinearSystem(aIn: number[][], bIn: number[]): number[] {
  const n = bIn.length;
  const a = aIn.map((row) => row.slice());
  const x = bIn.slice();

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(a[col][col]);
    for (let row = col + 1; row < n; row++) {
      const v = Math.abs(a[row][col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = row;
      }
    }
    if (maxVal < 1e-14) {
      throw new Error('Power flow Jacobian matrix is singular.');
    }
    if (pivotRow !== col) {
      const tmpRow = a[col];
      a[col] = a[pivotRow];
      a[pivotRow] = tmpRow;
      const tmpVal = x[col];
      x[col] = x[pivotRow];
      x[pivotRow] = tmpVal;
    }

    const pivot = a[col][col];
    for (let row = col + 1; row < n; row++) {
      const factor = a[row][col] / pivot;
      for (let k = col; k < n; k++) {
        a[row][k] -= factor * a[col][k];
      }
      x[row] -= factor * x[col];
    }
  }

  const sol = Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = x[i];
    for (let j = i + 1; j < n; j++) {
      sum -= a[i][j] * sol[j];
    }
    sol[i] = sum / a[i][i];
  }
  return sol;
}

/**
 * Solves steady-state AC power flow via polar Newton-Raphson iteration.
 */
export function solvePowerFlowNewtonRaphson(
  input: PowerFlowInput,
): PowerFlowResult {
  const baseMva = input.baseMva ?? 100;
  const tolerance = input.tolerancePu ?? 1e-8;
  const maxIterations = input.maxIterations ?? 50;

  if (input.buses.length < 2) {
    throw new Error('Power flow network requires at least 2 buses.');
  }
  const slackCount = input.buses.filter((b) => b.type === 'slack').length;
  if (slackCount !== 1) {
    throw new Error('Power flow network must have exactly one slack bus.');
  }

  const busIds = input.buses.map((b) => b.id);
  const idxMap = new Map<string, number>();
  busIds.forEach((id, i) => idxMap.set(id, i));
  const { g, b } = buildYBusMatrix(busIds, input.branches);
  const n = input.buses.length;

  const vMag = input.buses.map((bus) => bus.vMagPu ?? 1.0);
  const delta = input.buses.map((bus) => ((bus.vAngleDeg ?? 0) * Math.PI) / 180);

  const nonSlackIndices: number[] = [];
  const pqIndices: number[] = [];
  for (let i = 0; i < n; i++) {
    if (input.buses[i].type !== 'slack') nonSlackIndices.push(i);
    if (input.buses[i].type === 'PQ') pqIndices.push(i);
  }

  const computePQ = (): { pCalc: number[]; qCalc: number[] } => {
    const pCalc = Array<number>(n).fill(0);
    const qCalc = Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < n; k++) {
        const ang = delta[i] - delta[k];
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        pCalc[i] += vMag[i] * vMag[k] * (g[i][k] * c + b[i][k] * s);
        qCalc[i] += vMag[i] * vMag[k] * (g[i][k] * s - b[i][k] * c);
      }
    }
    return { pCalc, qCalc };
  };

  let converged = false;
  let iterations = 0;
  let maxMismatchPu = Infinity;

  const nAngle = nonSlackIndices.length;
  const nMag = pqIndices.length;
  const dim = nAngle + nMag;

  for (let iter = 1; iter <= maxIterations; iter++) {
    const { pCalc, qCalc } = computePQ();
    const mismatch = Array<number>(dim).fill(0);
    maxMismatchPu = 0;

    for (let r = 0; r < nAngle; r++) {
      const i = nonSlackIndices[r];
      const dP = (input.buses[i].pSpecPu ?? 0) - pCalc[i];
      mismatch[r] = dP;
      if (Math.abs(dP) > maxMismatchPu) maxMismatchPu = Math.abs(dP);
    }
    for (let r = 0; r < nMag; r++) {
      const i = pqIndices[r];
      const dQ = (input.buses[i].qSpecPu ?? 0) - qCalc[i];
      mismatch[nAngle + r] = dQ;
      if (Math.abs(dQ) > maxMismatchPu) maxMismatchPu = Math.abs(dQ);
    }

    if (maxMismatchPu < tolerance) {
      converged = true;
      iterations = iter - 1;
      break;
    }

    // Build polar Jacobian J = [[J1, J2], [J3, J4]]
    const jac: number[][] = Array.from({ length: dim }, () => Array<number>(dim).fill(0));

    // J1: dP_i / ddelta_k
    for (let r = 0; r < nAngle; r++) {
      const i = nonSlackIndices[r];
      for (let c = 0; c < nAngle; c++) {
        const k = nonSlackIndices[c];
        if (i === k) {
          jac[r][c] = -qCalc[i] - b[i][i] * vMag[i] * vMag[i];
        } else {
          const ang = delta[i] - delta[k];
          jac[r][c] =
            vMag[i] * vMag[k] * (g[i][k] * Math.sin(ang) - b[i][k] * Math.cos(ang));
        }
      }
      // J2: dP_i / d|V|_k
      for (let c = 0; c < nMag; c++) {
        const k = pqIndices[c];
        if (i === k) {
          jac[r][nAngle + c] = pCalc[i] / vMag[i] + g[i][i] * vMag[i];
        } else {
          const ang = delta[i] - delta[k];
          jac[r][nAngle + c] =
            vMag[i] * (g[i][k] * Math.cos(ang) + b[i][k] * Math.sin(ang));
        }
      }
    }

    // J3 & J4
    for (let r = 0; r < nMag; r++) {
      const i = pqIndices[r];
      // J3: dQ_i / ddelta_k
      for (let c = 0; c < nAngle; c++) {
        const k = nonSlackIndices[c];
        if (i === k) {
          jac[nAngle + r][c] = pCalc[i] - g[i][i] * vMag[i] * vMag[i];
        } else {
          const ang = delta[i] - delta[k];
          jac[nAngle + r][c] =
            -vMag[i] * vMag[k] * (g[i][k] * Math.cos(ang) + b[i][k] * Math.sin(ang));
        }
      }
      // J4: dQ_i / d|V|_k
      for (let c = 0; c < nMag; c++) {
        const k = pqIndices[c];
        if (i === k) {
          jac[nAngle + r][nAngle + c] = qCalc[i] / vMag[i] - b[i][i] * vMag[i];
        } else {
          const ang = delta[i] - delta[k];
          jac[nAngle + r][nAngle + c] =
            vMag[i] * (g[i][k] * Math.sin(ang) - b[i][k] * Math.cos(ang));
        }
      }
    }

    const dx = solveLinearSystem(jac, mismatch);
    for (let r = 0; r < nAngle; r++) {
      delta[nonSlackIndices[r]] += dx[r];
    }
    for (let r = 0; r < nMag; r++) {
      vMag[pqIndices[r]] += dx[nAngle + r];
    }
    iterations = iter;
  }

  // Final recompute to verify exact convergence on last iteration
  const { pCalc: pFinal, qCalc: qFinal } = computePQ();
  if (!converged) {
    let checkMax = 0;
    for (const i of nonSlackIndices) {
      checkMax = Math.max(checkMax, Math.abs((input.buses[i].pSpecPu ?? 0) - pFinal[i]));
    }
    for (const i of pqIndices) {
      checkMax = Math.max(checkMax, Math.abs((input.buses[i].qSpecPu ?? 0) - qFinal[i]));
    }
    maxMismatchPu = checkMax;
    converged = maxMismatchPu < tolerance;
  }

  const busResults: PowerFlowBusResult[] = input.buses.map((bus, i) => ({
    id: bus.id,
    type: bus.type,
    vMagPu: vMag[i],
    vAngleDeg: (delta[i] * 180) / Math.PI,
    pNetPu: pFinal[i],
    qNetPu: qFinal[i],
    pNetMw: pFinal[i] * baseMva,
    qNetMvar: qFinal[i] * baseMva,
  }));

  // Compute branch flows & losses
  let totalRealLossMw = 0;
  let totalReactiveLossMvar = 0;
  const branchResults: PowerFlowBranchResult[] = input.branches.map((br) => {
    const i = idxMap.get(br.from)!;
    const j = idxMap.get(br.to)!;
    const z2 = br.rPu * br.rPu + br.xPu * br.xPu;
    const gS = br.rPu / z2;
    const bS = -br.xPu / z2;
    const bHalf = br.bHalfPu ?? 0;
    const tap = br.tapRatio ?? 1.0;

    // Complex phasors Vi, Vj
    const viRe = vMag[i] * Math.cos(delta[i]);
    const viIm = vMag[i] * Math.sin(delta[i]);
    const vjRe = vMag[j] * Math.cos(delta[j]);
    const vjIm = vMag[j] * Math.sin(delta[j]);

    // Pi-equivalent with tap on i side:
    // I_ij = (Vi / tap^2 - Vj / tap) * (gS + j bS) + j * bHalf * Vi
    const d1Re = viRe / (tap * tap) - vjRe / tap;
    const d1Im = viIm / (tap * tap) - vjIm / tap;
    const iijRe = d1Re * gS - d1Im * bS - bHalf * viIm;
    const iijIm = d1Re * bS + d1Im * gS + bHalf * viRe;

    // I_ji = (Vj - Vi / tap) * (gS + j bS) + j * bHalf * Vj
    const d2Re = vjRe - viRe / tap;
    const d2Im = vjIm - viIm / tap;
    const ijiRe = d2Re * gS - d2Im * bS - bHalf * vjIm;
    const ijiIm = d2Re * bS + d2Im * gS + bHalf * vjRe;

    // S_ij = Vi * conj(I_ij)
    const pFromToMw = (viRe * iijRe + viIm * iijIm) * baseMva;
    const qFromToMvar = (viIm * iijRe - viRe * iijIm) * baseMva;
    const pToFromMw = (vjRe * ijiRe + vjIm * ijiIm) * baseMva;
    const qToFromMvar = (vjIm * ijiRe - vjRe * ijiIm) * baseMva;

    const pLossMw = pFromToMw + pToFromMw;
    const qLossMvar = qFromToMvar + qToFromMvar;
    totalRealLossMw += pLossMw;
    totalReactiveLossMvar += qLossMvar;

    return {
      from: br.from,
      to: br.to,
      pFromToMw,
      qFromToMvar,
      pToFromMw,
      qToFromMvar,
      pLossMw,
      qLossMvar,
    };
  });

  const minVoltagePu = Math.min(...vMag);
  const maxVoltagePu = Math.max(...vMag);

  return {
    converged,
    iterations,
    maxMismatchPu,
    baseMva,
    buses: busResults,
    branches: branchResults,
    totalRealLossMw,
    totalReactiveLossMvar,
    minVoltagePu,
    maxVoltagePu,
  };
}
