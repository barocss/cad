/**
 * NFPA 13 Automatic Fire Sprinkler Hydraulic Calculations
 *
 * Benchmarks commercial fire-protection hydraulic CAE suites (AutoSPRINK,
 * HydraCAD, SprinkCAD, Elite Fire) for automatic wet-pipe sprinkler systems:
 *  - Sprinkler orifice discharge equation Q = K * sqrt(P) (metric L/min & bar)
 *  - Hazen-Williams friction loss along branch lines, cross-mains, and risers
 *  - NFPA 13 density-area remote zone sizing (Light, Ordinary I/II, Extra Hazard)
 *  - Progressive node-by-node branch hydraulic balancing from end head to riser
 *  - Water supply / fire pump pressure & flow safety margin check
 */

export type NfpaHazardClass =
  | 'light'
  | 'ordinary-1'
  | 'ordinary-2'
  | 'extra-1'
  | 'extra-2';

export interface FireSprinklerBranchInput {
  /** NFPA 13 occupancy hazard class (sets default design density & area if omitted) */
  hazardClass?: NfpaHazardClass;
  /** Design application density (mm/min); overrides hazard class default */
  designDensityMmPerMin?: number;
  /** Coverage area per sprinkler head A_s (m^2; typically 9.3–18.6 m^2) */
  coverageAreaPerHeadM2: number;
  /** Sprinkler metric K-factor (L/min / sqrt(bar); e.g. 80.6 for K5.6 US, 115.2 for K8.0) */
  sprinklerKFactorMetric: number;
  /** Minimum operating head pressure P_min (bar; NFPA 13 minimum is 0.483 bar / 7 psi) */
  minOperatingPressureBar?: number;
  /** Number of flowing heads along the most remote branch line */
  headsPerBranch: number;
  /** Number of active branch lines in the remote design area */
  activeBranchLines: number;
  /** Pipe spacing between sprinkler heads along branch line (m) */
  headSpacingM: number;
  /** Spacing between adjacent branch lines along cross-main (m) */
  branchSpacingM: number;
  /** Branch line internal diameter (mm; e.g. 35.1 mm for 1-1/4" Sch 40) */
  branchPipeIdMm: number;
  /** Cross-main internal diameter (mm; e.g. 62.7 mm for 2-1/2" Sch 40) */
  crossMainPipeIdMm: number;
  /** Feed main + riser equivalent length from cross-main start to supply (m) */
  feedMainEquivLengthM: number;
  /** Feed main / riser internal diameter (mm; e.g. 102.3 mm for 4" Sch 40) */
  feedMainPipeIdMm: number;
  /** Elevation height of sprinklers above water supply gauge (m) */
  elevationHeightM: number;
  /** Hazen-Williams C-factor (120 black steel wet, 100 dry, 150 CPVC/copper; defaults to 120) */
  hazenWilliamsC?: number;
  /** Hose stream allowance added at supply (L/min; defaults by hazard class) */
  hoseStreamAllowanceLpm?: number;
  /** Available water supply / fire pump static pressure at riser base (bar) */
  supplyStaticPressureBar?: number;
  /** Available supply residual pressure at design flow (bar); if omitted uses static */
  supplyAvailablePressureBar?: number;
}

export interface SprinklerHeadNodeResult {
  headIndex: number;
  pressureBar: number;
  flowLpm: number;
  cumulativeBranchFlowLpm: number;
  segmentFrictionBar: number;
}

export interface FireSprinklerHydraulicResult {
  hazardClass: NfpaHazardClass;
  designDensityMmPerMin: number;
  minFlowPerHeadLpm: number;
  endHeadPressureBar: number;
  branchNodes: SprinklerHeadNodeResult[];
  remoteBranchFlowLpm: number;
  remoteBranchInletPressureBar: number;
  totalSprinklerFlowLpm: number;
  hoseStreamAllowanceLpm: number;
  totalSystemDemandFlowLpm: number;
  crossMainFrictionBar: number;
  feedMainFrictionBar: number;
  elevationLossBar: number;
  requiredSupplyPressureBar: number;
  supplyAvailablePressureBar: number;
  pressureSafetyMarginBar: number;
  passesSupplyCheck: boolean;
}

const HAZARD_DEFAULTS: Record<
  NfpaHazardClass,
  { densityMmPerMin: number; hoseLpm: number }
> = {
  light: { densityMmPerMin: 4.1, hoseLpm: 379 }, // 0.10 gpm/ft^2, 100 gpm
  'ordinary-1': { densityMmPerMin: 6.1, hoseLpm: 946 }, // 0.15 gpm/ft^2, 250 gpm
  'ordinary-2': { densityMmPerMin: 8.1, hoseLpm: 946 }, // 0.20 gpm/ft^2, 250 gpm
  'extra-1': { densityMmPerMin: 12.2, hoseLpm: 1893 }, // 0.30 gpm/ft^2, 500 gpm
  'extra-2': { densityMmPerMin: 16.3, hoseLpm: 1893 }, // 0.40 gpm/ft^2, 500 gpm
};

/**
 * NFPA 13 SI Hazen-Williams pipe friction pressure drop (bar/m):
 *   p_m = 6.05e5 * (Q_Lpm^1.85) / (C^1.85 * d_mm^4.87)
 */
export function computeHazenWilliamsFrictionBarPerM(
  flowLpm: number,
  pipeIdMm: number,
  cFactor = 120,
): number {
  if (flowLpm < 0 || pipeIdMm <= 0 || cFactor <= 0) {
    throw new Error('Flow >= 0, pipe ID > 0, and Hazen-Williams C > 0 required');
  }
  if (flowLpm === 0) return 0;
  return (
    (6.05e5 * Math.pow(flowLpm, 1.85)) /
    (Math.pow(cFactor, 1.85) * Math.pow(pipeIdMm, 4.87))
  );
}

/**
 * Evaluates a remote NFPA 13 fire sprinkler design zone from the hydraulically
 * most remote end head back through the branch line, cross-main, feed main,
 * and elevation head to the water supply / fire pump connection.
 */
export function analyzeFireSprinklerHydraulics(
  input: FireSprinklerBranchInput,
): FireSprinklerHydraulicResult {
  const hazardClass: NfpaHazardClass = input.hazardClass ?? 'ordinary-1';
  const defaults = HAZARD_DEFAULTS[hazardClass];
  const density = input.designDensityMmPerMin ?? defaults.densityMmPerMin;
  const hoseLpm = input.hoseStreamAllowanceLpm ?? defaults.hoseLpm;
  const cFactor = input.hazenWilliamsC ?? 120;
  const pMinFloor = input.minOperatingPressureBar ?? 0.483; // 7 psi NFPA 13 floor

  const {
    coverageAreaPerHeadM2: As,
    sprinklerKFactorMetric: K,
    headsPerBranch,
    activeBranchLines,
    headSpacingM,
    branchSpacingM,
    branchPipeIdMm,
    crossMainPipeIdMm,
    feedMainEquivLengthM,
    feedMainPipeIdMm,
    elevationHeightM,
  } = input;

  if (
    As <= 0 ||
    K <= 0 ||
    headsPerBranch < 1 ||
    activeBranchLines < 1 ||
    headSpacingM <= 0 ||
    branchSpacingM <= 0 ||
    branchPipeIdMm <= 0 ||
    crossMainPipeIdMm <= 0 ||
    feedMainPipeIdMm <= 0
  ) {
    throw new Error('All fire sprinkler hydraulic dimensions and counts must be > 0');
  }

  // Minimum required flow at most remote head: Q_min = density (mm/min = L/(min*m^2)) * A_s
  const minFlowPerHeadLpm = density * As;
  const requiredPForDensity = Math.pow(minFlowPerHeadLpm / K, 2);
  const endHeadPressureBar = Math.max(pMinFloor, requiredPForDensity);

  // March along the remote branch line from end head (index 1) to cross-main junction
  const branchNodes: SprinklerHeadNodeResult[] = [];
  let pCurr = endHeadPressureBar;
  let qCumBranch = 0;

  for (let i = 1; i <= headsPerBranch; i++) {
    const qHead = K * Math.sqrt(pCurr);
    qCumBranch += qHead;
    // Pipe run from this head to next head (or to cross-main for last head: half spacing)
    const segLen = i < headsPerBranch ? headSpacingM : headSpacingM * 0.5;
    const dpSeg = computeHazenWilliamsFrictionBarPerM(qCumBranch, branchPipeIdMm, cFactor) * segLen;
    branchNodes.push({
      headIndex: i,
      pressureBar: pCurr,
      flowLpm: qHead,
      cumulativeBranchFlowLpm: qCumBranch,
      segmentFrictionBar: dpSeg,
    });
    pCurr += dpSeg;
  }

  const remoteBranchFlowLpm = qCumBranch;
  const remoteBranchInletPressureBar = pCurr;
  // Equivalent K-factor of the entire branch line at the cross-main tee
  const kBranch = remoteBranchFlowLpm / Math.sqrt(remoteBranchInletPressureBar);

  // March along the cross-main through all active branch lines toward feed main
  let pCross = remoteBranchInletPressureBar;
  let qTotalSprinklers = remoteBranchFlowLpm;
  let crossMainFrictionBar = 0;

  for (let b = 2; b <= activeBranchLines; b++) {
    const dpCrossSeg =
      computeHazenWilliamsFrictionBarPerM(qTotalSprinklers, crossMainPipeIdMm, cFactor) *
      branchSpacingM;
    crossMainFrictionBar += dpCrossSeg;
    pCross += dpCrossSeg;
    const qBranchB = kBranch * Math.sqrt(pCross);
    qTotalSprinklers += qBranchB;
  }

  // Feed main & riser friction loss carrying total sprinkler flow
  const feedMainFrictionBar =
    computeHazenWilliamsFrictionBarPerM(qTotalSprinklers, feedMainPipeIdMm, cFactor) *
    Math.max(0, feedMainEquivLengthM);

  // Static elevation pressure head (0.0980665 bar per meter of water column)
  const elevationLossBar = elevationHeightM * 0.0980665;

  const requiredSupplyPressureBar = pCross + feedMainFrictionBar + elevationLossBar;
  const totalSystemDemandFlowLpm = qTotalSprinklers + hoseLpm;

  const supplyAvail =
    input.supplyAvailablePressureBar ??
    input.supplyStaticPressureBar ??
    requiredSupplyPressureBar;
  const margin = supplyAvail - requiredSupplyPressureBar;

  return {
    hazardClass,
    designDensityMmPerMin: density,
    minFlowPerHeadLpm,
    endHeadPressureBar,
    branchNodes,
    remoteBranchFlowLpm,
    remoteBranchInletPressureBar,
    totalSprinklerFlowLpm: qTotalSprinklers,
    hoseStreamAllowanceLpm: hoseLpm,
    totalSystemDemandFlowLpm,
    crossMainFrictionBar,
    feedMainFrictionBar,
    elevationLossBar,
    requiredSupplyPressureBar,
    supplyAvailablePressureBar: supplyAvail,
    pressureSafetyMarginBar: margin,
    passesSupplyCheck: margin >= 0,
  };
}
