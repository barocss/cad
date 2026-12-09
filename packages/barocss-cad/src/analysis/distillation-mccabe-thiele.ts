/**
 * Wave 32 Item 3 (#2449): Binary Distillation Column McCabe-Thiele Stage Solver.
 *
 * Implements Seader & Henley / McCabe-Smith-Harriott binary column equilibrium design:
 *   - Constant relative volatility alpha VLE y*(x) = alpha*x / (1 + (alpha - 1)*x)
 *   - Overall & component mass balances (D, B, L, V)
 *   - Fenske minimum theoretical stages N_min at total reflux
 *   - Exact q-line pinch intersection & minimum reflux ratio R_min
 *   - Exact tray-by-tray McCabe-Thiele stepping with optimal feed stage detection
 *   - Gilliland (Molokanov 1972) shortcut estimate & Murphree overall tray efficiency
 */

export interface McCabeThieleInput {
  /** Constant relative volatility alpha (light / heavy key, strictly > 1). */
  readonly relativeVolatility: number;
  /** Feed light-key mole fraction z_F (0 < z_F < 1). */
  readonly feedMoleFraction: number;
  /** Overhead distillate light-key mole fraction x_D (z_F < x_D < 1). */
  readonly distillateMoleFraction: number;
  /** Bottoms light-key mole fraction x_B (0 < x_B < z_F). */
  readonly bottomsMoleFraction: number;
  /**
   * Feed thermal condition q (default 1.0 = saturated liquid at bubble point;
   * 0 = saturated vapor; > 1 subcooled liquid; < 0 superheated vapor).
   */
  readonly feedQualityQ?: number;
  /** Explicit external reflux ratio R = L/D (must exceed R_min). */
  readonly refluxRatio?: number;
  /** Reflux ratio multiplier R / R_min (used when refluxRatio is omitted, default 1.3). */
  readonly refluxMultiplier?: number;
  /** Feed molar flow rate F (kmol/h, default 100). */
  readonly feedFlowKmolPerH?: number;
  /** Overall Murphree column tray efficiency E_o in (0, 1] (default 1.0). */
  readonly overallTrayEfficiency?: number;
}

export interface McCabeThieleStagePoint {
  readonly stageIndex: number;
  readonly liquidX: number;
  readonly vaporY: number;
  readonly section: 'rectifying' | 'stripping';
}

export interface McCabeThieleResult {
  readonly distillateFlowKmolPerH: number;
  readonly bottomsFlowKmolPerH: number;
  readonly pinchLiquidX: number;
  readonly pinchVaporY: number;
  readonly fenskeMinStages: number;
  readonly minRefluxRatio: number;
  readonly operatingRefluxRatio: number;
  readonly vaporBoilupFlowKmolPerH: number;
  readonly condenserVaporFlowKmolPerH: number;
  readonly intersectionX: number;
  readonly intersectionY: number;
  readonly theoreticalStagesExact: number;
  readonly theoreticalStagesRounded: number;
  readonly gillilandEstimatedStages: number;
  readonly optimalFeedStage: number;
  readonly actualTraysExcludingReboiler: number;
  readonly stages: readonly McCabeThieleStagePoint[];
}

export function vleVaporFromLiquid(x: number, alpha: number): number {
  return (alpha * x) / (1 + (alpha - 1) * x);
}

export function vleLiquidFromVapor(y: number, alpha: number): number {
  return y / (alpha - (alpha - 1) * y);
}

export function evaluateMcCabeThiele(input: McCabeThieleInput): McCabeThieleResult {
  const alpha = input.relativeVolatility;
  const zf = input.feedMoleFraction;
  const xd = input.distillateMoleFraction;
  const xb = input.bottomsMoleFraction;
  const q = input.feedQualityQ ?? 1.0;
  const F = input.feedFlowKmolPerH ?? 100;
  const eo = input.overallTrayEfficiency ?? 1.0;

  if (alpha <= 1.01) throw new Error('relativeVolatility must be > 1.01');
  if (xb <= 0 || xb >= zf || zf >= xd || xd >= 1) {
    throw new Error('Mole fractions must satisfy 0 < x_B < z_F < x_D < 1');
  }
  if (F <= 0) throw new Error('feedFlowKmolPerH must be positive');
  if (eo <= 0 || eo > 1) throw new Error('overallTrayEfficiency must be in (0, 1]');

  // Overall mass balances
  const D = (F * (zf - xb)) / (xd - xb);
  const B = F - D;

  // Fenske equation (total reflux minimum theoretical stages including partial reboiler)
  const fenskeMinStages =
    Math.log((xd / (1 - xd)) * ((1 - xb) / xb)) / Math.log(alpha);

  // Exact q-line intersection with VLE curve (pinch point):
  //   (alpha - 1)*q*x^2 + (q - (alpha - 1)*z_F - alpha*(q - 1))*x - z_F = 0
  let xPinch: number;
  let yPinch: number;
  if (Math.abs(q - 1) < 1e-9) {
    xPinch = zf;
    yPinch = vleVaporFromLiquid(xPinch, alpha);
  } else if (Math.abs(q) < 1e-9) {
    yPinch = zf;
    xPinch = vleLiquidFromVapor(yPinch, alpha);
  } else {
    const qa = (alpha - 1) * q;
    const qb = q - (alpha - 1) * zf - alpha * (q - 1);
    const qc = -zf;
    const disc = qb * qb - 4 * qa * qc;
    if (disc < 0) throw new Error('Failed to solve q-line VLE pinch intersection');
    const r1 = (-qb + Math.sqrt(disc)) / (2 * qa);
    const r2 = (-qb - Math.sqrt(disc)) / (2 * qa);
    xPinch = r1 > 0 && r1 < 1 ? r1 : r2;
    yPinch = vleVaporFromLiquid(xPinch, alpha);
  }

  const minRefluxRatio = (xd - yPinch) / (yPinch - xPinch);
  const operatingRefluxRatio =
    input.refluxRatio !== undefined
      ? input.refluxRatio
      : minRefluxRatio * (input.refluxMultiplier ?? 1.3);

  if (operatingRefluxRatio <= minRefluxRatio * 1.001) {
    throw new Error(
      `operatingRefluxRatio (${operatingRefluxRatio.toFixed(3)}) must strictly exceed minRefluxRatio (${minRefluxRatio.toFixed(3)})`,
    );
  }

  // Intersection of rectifying operating line and q-line:
  //   y = R/(R+1)*x + xD/(R+1) and q-line
  let xInt: number;
  let yInt: number;
  if (Math.abs(q - 1) < 1e-9) {
    xInt = zf;
    yInt = (operatingRefluxRatio * xInt + xd) / (operatingRefluxRatio + 1);
  } else {
    // q/(q-1)*x - zf/(q-1) = R/(R+1)*x + xD/(R+1)
    const mRect = operatingRefluxRatio / (operatingRefluxRatio + 1);
    const bRect = xd / (operatingRefluxRatio + 1);
    const mQ = q / (q - 1);
    const bQ = -zf / (q - 1);
    xInt = (bRect - bQ) / (mQ - mRect);
    yInt = mRect * xInt + bRect;
  }

  const mRect = operatingRefluxRatio / (operatingRefluxRatio + 1);
  const bRect = xd / (operatingRefluxRatio + 1);
  const mStrip = (yInt - xb) / (xInt - xb);

  const stages: McCabeThieleStagePoint[] = [];
  let yCurr = xd;
  let xPrev = xd;
  let optimalFeedStage = 1;
  let crossedFeed = false;
  let theoreticalStagesExact = 0;

  const maxStages = 500;
  for (let n = 1; n <= maxStages; n++) {
    const xEq = vleLiquidFromVapor(yCurr, alpha);
    const section: 'rectifying' | 'stripping' = xEq >= xInt ? 'rectifying' : 'stripping';
    if (!crossedFeed && xEq < xInt) {
      crossedFeed = true;
      optimalFeedStage = n;
    }

    stages.push({
      stageIndex: n,
      liquidX: xEq,
      vaporY: yCurr,
      section,
    });

    if (xEq <= xb) {
      // Exact fractional stage interpolation
      const frac = xPrev > xEq ? (xPrev - xb) / (xPrev - xEq) : 1;
      theoreticalStagesExact = n - 1 + Math.max(0, Math.min(1, frac));
      break;
    }

    xPrev = xEq;
    yCurr = xEq >= xInt ? mRect * xEq + bRect : mStrip * (xEq - xb) + xb;
    if (n === maxStages) {
      throw new Error('McCabe-Thiele stepping exceeded 500 stages; increase refluxRatio');
    }
  }

  const theoreticalStagesRounded = Math.ceil(theoreticalStagesExact);
  // Molokanov (1972) fit to Gilliland correlation
  const X = (operatingRefluxRatio - minRefluxRatio) / (operatingRefluxRatio + 1);
  const Y = 1 - Math.exp(((1 + 54.4 * X) / (11 + 117.2 * X)) * ((X - 1) / Math.sqrt(X)));
  const gillilandEstimatedStages = (fenskeMinStages + Y) / (1 - Y);

  const condenserVaporFlowKmolPerH = (operatingRefluxRatio + 1) * D;
  const vaporBoilupFlowKmolPerH = condenserVaporFlowKmolPerH - (1 - q) * F;
  // Partial reboiler is 1 equilibrium stage; remaining stages are trays adjusted by E_o
  const actualTraysExcludingReboiler = Math.max(
    1,
    Math.ceil(Math.max(0, theoreticalStagesExact - 1) / eo),
  );

  return {
    distillateFlowKmolPerH: D,
    bottomsFlowKmolPerH: B,
    pinchLiquidX: xPinch,
    pinchVaporY: yPinch,
    fenskeMinStages,
    minRefluxRatio,
    operatingRefluxRatio,
    vaporBoilupFlowKmolPerH,
    condenserVaporFlowKmolPerH,
    intersectionX: xInt,
    intersectionY: yInt,
    theoreticalStagesExact,
    theoreticalStagesRounded,
    gillilandEstimatedStages,
    optimalFeedStage,
    actualTraysExcludingReboiler,
    stages,
  };
}
