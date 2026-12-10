/**
 * Voussoir Masonry Arch Bridge Stability Solver (Heyman Thrust Line & Safe Theorem)
 *
 * Benchmarks LimitState:RING & Jacques Heyman "The Masonry Arch" (1982):
 * - Discretized circular segmental voussoir arch under self-weight, spandrel fill & live axle load
 * - Statically admissible thrust-line feasibility search for minimum collapse thickness t_min
 * - Heyman Geometric Safety Factor SF_geom = t / t_min & middle-third kern verification
 * - Minimum/maximum equilibrium horizontal thrust [H_min, H_max], ring stress & abutment sliding
 */

export interface MasonryArchHeymanInput {
  /** Arch intrados clear span L (m) */
  clearSpanLM: number;
  /** Arch centerline rise f from springing to crown (m, <= L/2 for semicircular) */
  archRiseM: number;
  /** Uniform radial masonry voussoir arch ring thickness t (m) */
  ringThicknessM: number;
  /** Barrel arch width into page b (m, default 1.0 unit strip) */
  archWidthM?: number;
  /** Masonry unit weight gamma_m (kN/m^3, default 22) */
  masonryUnitWeightKnPerM3?: number;
  /** Spandrel backfill unit weight gamma_f (kN/m^3, default 19) */
  spandrelFillUnitWeightKnPerM3?: number;
  /** Depth of road/spandrel fill above crown extrados h_c (m, default 0.5) */
  fillDepthAtCrownM?: number;
  /** Optional concentrated live axle load P placed at worst-case quarter-span x = L/4 (kN, default 0) */
  quarterSpanLiveLoadKn?: number;
  /** Masonry uniaxial compressive strength f_m (MPa, default 10) */
  masonryCompressiveStrengthMpa?: number;
  /** Mortar/abutment base sliding friction coefficient mu (default 0.60) */
  abutmentFrictionCoeffMu?: number;
}

export interface MasonryArchHeymanResult {
  /** Circular arch centerline radius R_c (m) & rise-to-span ratio f/L */
  centerlineRadiusM: number;
  riseToSpanRatio: number;
  /** Total vertical dead + live load carried by arch (kN) */
  totalVerticalLoadKn: number;
  /** Left & right abutment vertical reactions (kN) */
  leftAbutmentVerticalReactionKn: number;
  rightAbutmentVerticalReactionKn: number;
  /** Minimum & maximum statically admissible horizontal thrust inside full ring [H_min, H_max] (kN) */
  minHorizontalThrustKn: number;
  maxHorizontalThrustKn: number;
  /** Optimal centered thrust H_opt at minimum feasible ring thickness (kN) */
  optimalHorizontalThrustKn: number;
  /** Heyman minimum collapse arch ring thickness t_min (m) */
  minCollapseThicknessM: number;
  /** Heyman Geometric Safety Factor SF_geom = t / t_min */
  heymanGeometricSafetyFactor: number;
  /** True when a thrust line lies entirely inside the middle-third kern (SF_geom >= 3.0) */
  withinMiddleThirdKern: boolean;
  /** True when arch is statically stable against 4-hinge collapse (SF_geom >= 1.0) */
  staticallyStable: boolean;
  /** Mean voussoir axial compressive stress at abutment under H_opt (MPa) */
  meanAbutmentCompressiveStressMpa: number;
  /** Abutment base sliding safety factor mu * V_min / H_opt */
  abutmentSlidingSafetyFactor: number;
}

/**
 * Evaluates masonry arch stability, thrust-line bounds [H_min, H_max], and Heyman Geometric
 * Safety Factor using discretized equilibrium and the Safe Theorem of Limit Analysis.
 */
export function analyzeMasonryArchHeyman(
  input: MasonryArchHeymanInput
): MasonryArchHeymanResult {
  const {
    clearSpanLM: L,
    archRiseM: f,
    ringThicknessM: t,
    archWidthM: b = 1.0,
    masonryUnitWeightKnPerM3: gammaM = 22,
    spandrelFillUnitWeightKnPerM3: gammaF = 19,
    fillDepthAtCrownM: hc = 0.5,
    quarterSpanLiveLoadKn: pLive = 0,
    masonryCompressiveStrengthMpa: fm = 10,
    abutmentFrictionCoeffMu: mu = 0.6,
  } = input;

  if (L <= 0 || f <= 0 || t <= 0 || b <= 0 || gammaM <= 0 || gammaF < 0 || hc < 0 || pLive < 0 || fm <= 0 || mu <= 0) {
    throw new Error('Arch span, rise, thickness, width, unit weights, and strengths must be valid');
  }
  if (f > 0.5 * L) {
    throw new Error('Arch rise f must not exceed L/2 for a circular segmental arch');
  }

  const Rc = f / 2 + (L * L) / (8 * f);
  const yCenter = f - Rc; // vertical coordinate of circle center (springings at y = 0)
  const riseToSpanRatio = f / L;

  const N = 60;
  const dx = L / N;
  const xNodes: number[] = [];
  const yNodes: number[] = [];
  const halfVertThick: number[] = [];
  const yRoad = f + t / 2 + hc;

  for (let i = 0; i <= N; i++) {
    const x = i * dx;
    const xRel = x - L / 2;
    const rad = Math.max(1e-6, Rc * Rc - xRel * xRel);
    const y = yCenter + Math.sqrt(rad);
    const cosTheta = Math.max(0.25, Math.sqrt(rad) / Rc);
    xNodes.push(x);
    yNodes.push(y);
    halfVertThick.push((0.5 * t) / cosTheta);
  }

  // Segment dead loads (arch ring + vertical spandrel fill) + quarter-span point live load
  const segX: number[] = [];
  const segW: number[] = [];
  let totalDeadKn = 0;
  for (let i = 0; i < N; i++) {
    const xm = (i + 0.5) * dx;
    const ym = 0.5 * (yNodes[i] + yNodes[i + 1]);
    const dy = yNodes[i + 1] - yNodes[i];
    const ds = Math.hypot(dx, dy);
    const wRing = gammaM * t * ds * b;
    const fillHeight = Math.max(0, yRoad - (ym + 0.5 * (halfVertThick[i] + halfVertThick[i + 1])));
    const wFill = gammaF * fillHeight * dx * b;
    const wSeg = wRing + wFill;
    segX.push(xm);
    segW.push(wSeg);
    totalDeadKn += wSeg;
  }

  const liveX = 0.25 * L;
  const totalVerticalLoadKn = totalDeadKn + pLive;

  // Compute reactions V_A (left, x=0) and V_B (right, x=L) by moment equilibrium
  let momentAboutLeft = pLive * liveX;
  for (let i = 0; i < N; i++) momentAboutLeft += segW[i] * segX[i];
  const rightAbutmentVerticalReactionKn = momentAboutLeft / L;
  const leftAbutmentVerticalReactionKn = totalVerticalLoadKn - rightAbutmentVerticalReactionKn;

  // Simply-supported beam bending moment M_0(x) at each node
  const m0: number[] = [];
  for (let i = 0; i <= N; i++) {
    const x = xNodes[i];
    let m = leftAbutmentVerticalReactionKn * x;
    if (x > liveX) m -= pLive * (x - liveX);
    for (let j = 0; j < i; j++) {
      m -= segW[j] * (x - segX[j]);
    }
    m0.push(m);
  }

  const maxM0 = Math.max(...m0);
  const hScale = maxM0 / Math.max(0.1, f);

  // Check if a thrust line fits inside scaled ring thickness lambda * t for given thrust H
  // Using y_T(x) = m + s(x)*d + M_0(x)/H where s(x) = 2*x/L - 1 in [-1, 1].
  // Feasibility for fixed (H, d) is exact: max_i(lo_i - s_i*d - M_0i/H) <= min_i(hi_i - s_i*d - M_0i/H).
  const checkGapForHD = (H: number, d: number, lambda: number): number => {
    let maxLo = -Infinity;
    let minHi = Infinity;
    for (let i = 0; i <= N; i++) {
      const s = (2 * xNodes[i]) / L - 1;
      const offset = s * d + m0[i] / H;
      const lo = yNodes[i] - lambda * halfVertThick[i] - offset;
      const hi = yNodes[i] + lambda * halfVertThick[i] - offset;
      if (lo > maxLo) maxLo = lo;
      if (hi < minHi) minHi = hi;
    }
    return maxLo - minHi; // <= 0 means strictly feasible!
  };

  // Minimize convex gap over d in [-lambda*t_spring, +lambda*t_spring] via golden section
  const minGapForH = (H: number, lambda: number): number => {
    const dBound = lambda * halfVertThick[0];
    let a = -dBound;
    let c = dBound;
    const gr = (Math.sqrt(5) - 1) / 2;
    for (let iter = 0; iter < 24; iter++) {
      const x1 = c - gr * (c - a);
      const x2 = a + gr * (c - a);
      if (checkGapForHD(H, x1, lambda) < checkGapForHD(H, x2, lambda)) {
        c = x2;
      } else {
        a = x1;
      }
    }
    return checkGapForHD(H, 0.5 * (a + c), lambda);
  };

  // Find feasible thrust interval [H_min, H_max] and optimal H for a given thickness scale lambda
  const solveThrustForLambda = (
    lambda: number
  ): { feasible: boolean; hMin: number; hMax: number; hOpt: number } => {
    // Coarse log scan around hScale * [0.25 .. 6.0]
    let bestH = hScale;
    let bestGap = Infinity;
    const hLowScan = hScale * 0.25;
    const hHighScan = hScale * 6.0;
    const nScan = 70;
    for (let i = 0; i <= nScan; i++) {
      const h = hLowScan * Math.pow(hHighScan / hLowScan, i / nScan);
      const g = minGapForH(h, lambda);
      if (g < bestGap) {
        bestGap = g;
        bestH = h;
      }
    }
    // Refine bestH with golden section
    let a = bestH * 0.8;
    let c = bestH * 1.25;
    const gr = (Math.sqrt(5) - 1) / 2;
    for (let i = 0; i < 24; i++) {
      const x1 = c - gr * (c - a);
      const x2 = a + gr * (c - a);
      if (minGapForH(x1, lambda) < minGapForH(x2, lambda)) {
        c = x2;
      } else {
        a = x1;
      }
    }
    const hOpt = 0.5 * (a + c);
    const optGap = minGapForH(hOpt, lambda);
    if (optGap > 0) {
      return { feasible: false, hMin: hOpt, hMax: hOpt, hOpt };
    }

    // Bisect lower bound H_min in [hLowScan*0.2, hOpt]
    let lo = hLowScan * 0.2;
    let hi = hOpt;
    for (let i = 0; i < 28; i++) {
      const mid = 0.5 * (lo + hi);
      if (minGapForH(mid, lambda) <= 0) hi = mid;
      else lo = mid;
    }
    const hMin = hi;

    // Bisect upper bound H_max in [hOpt, hHighScan*4]
    lo = hOpt;
    hi = hHighScan * 4;
    for (let i = 0; i < 28; i++) {
      const mid = 0.5 * (lo + hi);
      if (minGapForH(mid, lambda) <= 0) lo = mid;
      else hi = mid;
    }
    const hMax = lo;
    return { feasible: true, hMin, hMax, hOpt };
  };

  const fullRing = solveThrustForLambda(1.0);

  // Bisect minimum feasible thickness scale lambda_min in (0, 2.5]
  let lLo = 0.01;
  let lHi = 1.0;
  if (!fullRing.feasible) {
    lLo = 1.0;
    lHi = 3.0;
    while (!solveThrustForLambda(lHi).feasible && lHi < 15) {
      lHi *= 1.5;
    }
  }
  for (let i = 0; i < 24; i++) {
    const mid = 0.5 * (lLo + lHi);
    if (solveThrustForLambda(mid).feasible) {
      lHi = mid;
    } else {
      lLo = mid;
    }
  }

  const lambdaMin = lHi;
  const minCollapseThicknessM = lambdaMin * t;
  const heymanGeometricSafetyFactor = t / minCollapseThicknessM;
  const withinMiddleThirdKern = heymanGeometricSafetyFactor >= 3.0 - 1e-3;
  const staticallyStable = fullRing.feasible;

  const optimalHorizontalThrustKn = fullRing.hOpt;
  const maxVertAbut = Math.max(leftAbutmentVerticalReactionKn, rightAbutmentVerticalReactionKn);
  const minVertAbut = Math.min(leftAbutmentVerticalReactionKn, rightAbutmentVerticalReactionKn);
  const resultantAbutThrustKn = Math.hypot(optimalHorizontalThrustKn, maxVertAbut);
  const meanAbutmentCompressiveStressMpa = resultantAbutThrustKn / (b * t * 1000);
  const abutmentSlidingSafetyFactor = (mu * minVertAbut) / optimalHorizontalThrustKn;

  return {
    centerlineRadiusM: Rc,
    riseToSpanRatio,
    totalVerticalLoadKn,
    leftAbutmentVerticalReactionKn,
    rightAbutmentVerticalReactionKn,
    minHorizontalThrustKn: fullRing.hMin,
    maxHorizontalThrustKn: fullRing.hMax,
    optimalHorizontalThrustKn,
    minCollapseThicknessM,
    heymanGeometricSafetyFactor,
    withinMiddleThirdKern,
    staticallyStable,
    meanAbutmentCompressiveStressMpa,
    abutmentSlidingSafetyFactor,
  };
}
