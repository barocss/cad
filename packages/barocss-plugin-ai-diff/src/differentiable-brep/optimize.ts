/**
 * #3505 — Gradient-guided parametric CAD optimizer (`optimizeParametricCadWithGradients`).
 */
import type {
  DifferentiableBrepEvaluation,
  DifferentiableCadModel,
  DifferentiableOptimizationObjective,
  DifferentiableOptimizationOptions,
  DifferentiableOptimizationResult,
  DifferentiableOptimizationStep,
} from './types.js';
import { diffBrepFail } from './dual-math.js';
import { evaluateWithGradients } from './evaluate.js';

interface ObjectiveEval {
  readonly loss: number;
  readonly grad: Float64Array;
  readonly evalResult: DifferentiableBrepEvaluation;
}

function diffBrepEvalObjective(
  model: DifferentiableCadModel,
  params: Readonly<Record<string, number>>,
  activeNames: readonly string[],
  objective: DifferentiableOptimizationObjective,
): ObjectiveEval {
  const ev = evaluateWithGradients(model, params);
  const m = activeNames.length;
  const grad = new Float64Array(m);
  let loss = 0;

  if (objective.targetVolumeMM3 !== undefined) {
    const scale = Math.max(1, Math.abs(objective.targetVolumeMM3));
    const r = (ev.volumeMM3 - objective.targetVolumeMM3) / scale;
    loss += 0.5 * r * r;
    const coeff = r / scale;
    for (let i = 0; i < m; i++) {
      grad[i] += coeff * (ev.dVolumeDp[activeNames[i]] ?? 0);
    }
  }

  if (objective.targetMassKg !== undefined) {
    const scale = Math.max(1e-6, Math.abs(objective.targetMassKg));
    const r = (ev.massKg - objective.targetMassKg) / scale;
    loss += 0.5 * r * r;
    const coeff = r / scale;
    for (let i = 0; i < m; i++) {
      grad[i] += coeff * (ev.dMassDp[activeNames[i]] ?? 0);
    }
  }

  if (objective.minimizeVolumeWeight !== undefined && objective.minimizeVolumeWeight > 0) {
    const w = objective.minimizeVolumeWeight;
    loss += w * ev.volumeMM3;
    for (let i = 0; i < m; i++) {
      grad[i] += w * (ev.dVolumeDp[activeNames[i]] ?? 0);
    }
  }

  if (objective.targetCenterOfMassMM) {
    const tCom = objective.targetCenterOfMassMM;
    const w = tCom.weight ?? 1;
    const axes: readonly [number, number | undefined][] = [
      [0, tCom.x],
      [1, tCom.y],
      [2, tCom.z],
    ];
    for (let a = 0; a < axes.length; a++) {
      const idx = axes[a][0];
      const targetVal = axes[a][1];
      if (targetVal === undefined) continue;
      const diff = ev.centerOfMassMM[idx] - targetVal;
      loss += 0.5 * w * diff * diff;
      for (let i = 0; i < m; i++) {
        const dCom = ev.dCenterOfMassDp[activeNames[i]];
        grad[i] += w * diff * (dCom ? dCom[idx] : 0);
      }
    }
  }

  const clrWeight = objective.clearancePenaltyWeight ?? 10;
  if (objective.minClearanceMM !== undefined || objective.probeMinClearances) {
    for (let c = 0; c < ev.clearances.length; c++) {
      const clr = ev.clearances[c];
      const req = objective.probeMinClearances?.[clr.probeId] ?? objective.minClearanceMM;
      if (req === undefined) continue;
      const deficit = req - clr.clearanceMM;
      if (deficit > 0) {
        loss += 0.5 * clrWeight * deficit * deficit;
        for (let i = 0; i < m; i++) {
          grad[i] += -clrWeight * deficit * (clr.dClearanceDp[activeNames[i]] ?? 0);
        }
      }
    }
  }

  if (objective.customLoss) {
    const custom = objective.customLoss(ev);
    loss += custom.loss;
    for (let i = 0; i < m; i++) {
      grad[i] += custom.dLossDp[activeNames[i]] ?? 0;
    }
  }

  return { loss, grad, evalResult: ev };
}

function diffBrepClampParams(
  vec: Float64Array,
  mins: Float64Array,
  maxs: Float64Array,
): Float64Array {
  const out = new Float64Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    let v = vec[i];
    if (v < mins[i]) v = mins[i];
    if (v > maxs[i]) v = maxs[i];
    out[i] = v;
  }
  return out;
}

function diffBrepBuildParamMap(
  base: Readonly<Record<string, number>>,
  activeNames: readonly string[],
  vec: Float64Array,
): Record<string, number> {
  const out: Record<string, number> = { ...base };
  for (let i = 0; i < activeNames.length; i++) {
    out[activeNames[i]] = vec[i];
  }
  return out;
}

function diffBrepVecNorm(v: Float64Array): number {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  return Math.sqrt(s);
}

/**
 * Optimizes parametric CAD dimensions using exact analytic dual-number gradients via
 * projected Barzilai-Borwein / Newton-scaled gradient descent with Armijo backtracking.
 * Typically converges in < 10 gradient steps.
 */
export function optimizeParametricCadWithGradients(
  model: DifferentiableCadModel,
  objective: DifferentiableOptimizationObjective,
  options: DifferentiableOptimizationOptions = {},
): DifferentiableOptimizationResult {
  const maxIterations = options.maxIterations ?? 9;
  const tolerance = options.tolerance ?? 1e-6;
  if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > 1000) {
    diffBrepFail(`maxIterations must be an integer in [1, 1000] (got ${maxIterations})`);
  }
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    diffBrepFail(`tolerance must be a non-negative finite number (got ${tolerance})`);
  }

  const activeSet = options.activeParameters ? new Set(options.activeParameters) : null;
  const activeNames: string[] = [];
  const baseParams: Record<string, number> = {};
  const initList: number[] = [];
  const minList: number[] = [];
  const maxList: number[] = [];

  for (let i = 0; i < model.parameters.length; i++) {
    const p = model.parameters[i];
    if (!Number.isFinite(p.value)) {
      diffBrepFail(`Parameter "${p.name}" initial value must be finite (got ${p.value})`);
    }
    const lo = p.min ?? -Infinity;
    const hi = p.max ?? Infinity;
    if (Number.isNaN(lo) || Number.isNaN(hi) || lo > hi) {
      diffBrepFail(`Parameter "${p.name}" bounds [${lo}, ${hi}] are invalid`);
    }
    baseParams[p.name] = p.value;
    if (!activeSet || activeSet.has(p.name)) {
      activeNames.push(p.name);
      initList.push(p.value);
      minList.push(lo);
      maxList.push(hi);
    }
  }
  if (activeNames.length === 0) {
    diffBrepFail('No active parameters selected for optimization');
  }

  const m = activeNames.length;
  let x: Float64Array = new Float64Array(initList);
  const mins = new Float64Array(minList);
  const maxs = new Float64Array(maxList);

  let curr = diffBrepEvalObjective(model, diffBrepBuildParamMap(baseParams, activeNames, x), activeNames, objective);
  const initialLoss = curr.loss;
  const history: DifferentiableOptimizationStep[] = [
    {
      iteration: 0,
      loss: curr.loss,
      gradNorm: diffBrepVecNorm(curr.grad),
      params: diffBrepBuildParamMap(baseParams, activeNames, x),
    },
  ];

  let prevX: Float64Array | null = null;
  let prevG: Float64Array | null = null;
  let converged = curr.loss <= tolerance || diffBrepVecNorm(curr.grad) <= tolerance;
  let iters = 0;

  for (let iter = 1; iter <= maxIterations && !converged; iter++) {
    iters = iter;
    const gNormSq = diffBrepVecNorm(curr.grad) ** 2;
    if (gNormSq <= tolerance * tolerance) {
      converged = true;
      break;
    }

    // Compute step size: Barzilai-Borwein when prior step exists, else exact Gauss-Newton/Polyak step (2*loss / ||g||^2)
    let alpha = curr.loss > 0 ? (2 * curr.loss) / gNormSq : 1 / Math.sqrt(gNormSq);
    if (prevX && prevG) {
      let sDotS = 0;
      let sDotY = 0;
      for (let i = 0; i < m; i++) {
        const s = x[i] - prevX[i];
        const y = curr.grad[i] - prevG[i];
        sDotS += s * s;
        sDotY += s * y;
      }
      if (sDotY > 1e-14 && sDotS > 1e-18) {
        alpha = sDotS / sDotY;
      }
    }

    // Backtracking line search with box projection
    let accepted: ObjectiveEval | null = null;
    let nextX = x;
    let stepScale = alpha;
    for (let ls = 0; ls < 18; ls++) {
      const cand = new Float64Array(m);
      for (let i = 0; i < m; i++) {
        cand[i] = x[i] - stepScale * curr.grad[i];
      }
      const proj = diffBrepClampParams(cand, mins, maxs);
      try {
        const trial = diffBrepEvalObjective(
          model,
          diffBrepBuildParamMap(baseParams, activeNames, proj),
          activeNames,
          objective,
        );
        if (trial.loss < curr.loss - 1e-12 || trial.loss <= tolerance) {
          accepted = trial;
          nextX = proj;
          break;
        }
      } catch {
        // Infeasible step (e.g. negative wall thickness) -> shrink step
      }
      stepScale *= 0.5;
    }

    if (!accepted) {
      converged = curr.loss <= tolerance;
      break;
    }

    prevX = x;
    prevG = curr.grad;
    x = nextX;
    curr = accepted;

    const gNorm = diffBrepVecNorm(curr.grad);
    history.push({
      iteration: iter,
      loss: curr.loss,
      gradNorm: gNorm,
      params: diffBrepBuildParamMap(baseParams, activeNames, x),
    });

    if (curr.loss <= tolerance || gNorm <= tolerance) {
      converged = true;
    }
  }

  return {
    converged,
    iterations: iters,
    initialLoss,
    finalLoss: curr.loss,
    optimalParams: diffBrepBuildParamMap(baseParams, activeNames, x),
    evaluation: curr.evalResult,
    history,
  };
}
