/**
 * Packed-Bed Gas Scrubber & Absorption Column Sizing
 *
 * Benchmarks commercial process design suites (Aspen Plus RadFrac/RateSep,
 * Koch-Glitsch KG-TOWER, Sulzer Sulcol, Perry's Chemical Engineers' Handbook)
 * for counter-current dilute gas absorption columns:
 *  - Absorption factor A = L / (m * G) and minimum solvent-to-gas ratio (L/G)_min
 *  - Kremser-Souders-Brown analytical equilibrium stage count N_eq
 *  - Colburn dilute-gas NTU-HTU packing height Z = N_OG * H_OG
 *  - Eckert / Sherwood Generalized Pressure-Drop Correlation (GPDC) flooding
 *    gas flux G_flood, operating approach to flooding, and column diameter D
 */

export interface GasScrubberInput {
  /** Inlet gas molar flow rate G (kmol/s) */
  gasMolarFlowKmolPerS: number;
  /** Liquid solvent molar flow rate L (kmol/s); if omitted, sized from liquidToMinRatio */
  liquidMolarFlowKmolPerS?: number;
  /** Ratio L / L_min when liquidMolarFlowKmolPerS is omitted (typically 1.3–1.8; defaults to 1.5) */
  liquidToMinRatio?: number;
  /** Inlet solute mole fraction in gas y_in (0 < y_in < 0.25 dilute) */
  inletGasMoleFrac: number;
  /** Target outlet solute mole fraction in gas y_out (0 < y_out < y_in) */
  targetOutletGasMoleFrac: number;
  /** Inlet solute mole fraction in fresh solvent x_in (defaults to 0) */
  inletLiquidMoleFrac?: number;
  /** Equilibrium Henry's law slope m = y* / x = H / P */
  equilibriumSlopeM: number;
  /** Overall gas-phase Height of a Transfer Unit H_OG (m); defaults to 0.65 m */
  heightOfTransferUnitM?: number;
  /** Gas molecular weight M_G (kg/kmol; defaults to 29.0 air/flue gas) */
  gasMolecularWeightKgPerKmol?: number;
  /** Liquid solvent molecular weight M_L (kg/kmol; defaults to 18.015 water) */
  liquidMolecularWeightKgPerKmol?: number;
  /** Gas density rho_G (kg/m^3; defaults to 1.20 kg/m^3) */
  gasDensityKgPerM3?: number;
  /** Liquid density rho_L (kg/m^3; defaults to 1000 kg/m^3) */
  liquidDensityKgPerM3?: number;
  /** Liquid dynamic viscosity mu_L (cP / mPa*s; defaults to 1.0 cP) */
  liquidViscosityCp?: number;
  /** Packing factor F_p (1/m; e.g. 80–160 for 2" Pall rings / Intalox saddles; defaults to 110) */
  packingFactorPerM?: number;
  /** Design fraction of flooding velocity (typically 0.60–0.75; defaults to 0.70) */
  floodingFraction?: number;
  /** Pressure drop per unit packing height at design load (Pa/m; defaults to 350 Pa/m) */
  designPressureDropPaPerM?: number;
}

export interface GasScrubberResult {
  removalEfficiency: number;
  gasMolarFlowKmolPerS: number;
  minLiquidMolarFlowKmolPerS: number;
  liquidMolarFlowKmolPerS: number;
  outletLiquidMoleFrac: number;
  absorptionFactorA: number;
  kremserEquilibriumStages: number;
  numberOfTransferUnitsNOG: number;
  heightOfTransferUnitHOGM: number;
  packedBedHeightM: number;
  eckertFlowParameterFLV: number;
  eckertFloodingCapacityParam: number;
  floodingGasMassFluxKgPerM2S: number;
  designGasMassFluxKgPerM2S: number;
  superficialGasVelocityMPerS: number;
  columnAreaM2: number;
  columnDiameterM: number;
  estimatedPressureDropPa: number;
  isFeasible: boolean;
}

const G0 = 9.80665;

/**
 * Colburn dilute-gas Number of Overall Gas-Phase Transfer Units (N_OG):
 *   When A != 1:
 *     N_OG = (1 / (1 - 1/A)) * ln((1 - 1/A) * ((y_in - m*x_in)/(y_out - m*x_in)) + 1/A)
 *   When A == 1:
 *     N_OG = (y_in - y_out) / (y_out - m*x_in)
 */
export function computeColburnNOG(
  yIn: number,
  yOut: number,
  xIn: number,
  slopeM: number,
  absorptionFactorA: number,
): number {
  if (yIn <= yOut || yOut <= 0 || slopeM <= 0 || absorptionFactorA <= 0) {
    throw new Error('Invalid gas absorption parameters for Colburn N_OG');
  }
  const drivingRatio = (yIn - slopeM * xIn) / Math.max(1e-12, yOut - slopeM * xIn);
  if (Math.abs(absorptionFactorA - 1.0) < 1e-6) {
    return (yIn - yOut) / Math.max(1e-12, yOut - slopeM * xIn);
  }
  const invA = 1 / absorptionFactorA;
  const arg = (1 - invA) * drivingRatio + invA;
  if (arg <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.log(arg) / (1 - invA);
}

/**
 * Kremser-Souders-Brown theoretical equilibrium stages N_eq for absorption:
 *   When A != 1:
 *     N_eq = ln(((y_in - m*x_in)/(y_out - m*x_in)) * (1 - 1/A) + 1/A) / ln(A)
 *   When A == 1:
 *     N_eq = (y_in - y_out) / (y_out - m*x_in)
 */
export function computeKremserStages(
  yIn: number,
  yOut: number,
  xIn: number,
  slopeM: number,
  absorptionFactorA: number,
): number {
  if (yIn <= yOut || yOut <= 0 || slopeM <= 0 || absorptionFactorA <= 0) {
    throw new Error('Invalid gas absorption parameters for Kremser stages');
  }
  if (Math.abs(absorptionFactorA - 1.0) < 1e-6) {
    return (yIn - yOut) / Math.max(1e-12, yOut - slopeM * xIn);
  }
  const drivingRatio = (yIn - slopeM * xIn) / Math.max(1e-12, yOut - slopeM * xIn);
  const invA = 1 / absorptionFactorA;
  const arg = drivingRatio * (1 - invA) + invA;
  if (arg <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.log(arg) / Math.log(absorptionFactorA);
}

/**
 * Eckert / Sherwood Generalized Pressure-Drop Correlation (GPDC) flooding line
 * (Seader & Henley / Perry's Chemical Engineers' Handbook):
 *   Y_flood = exp(-3.7121 - 1.0371*ln(F_LV) - 0.1501*(ln(F_LV))^2 - 0.007544*(ln(F_LV))^3)
 * where F_LV = (L_mass / G_mass) * sqrt(rho_G / rho_L)
 * and Y_flood = (G_flood^2 * F_p * (mu_L_cP)^0.1) / (rho_G * (rho_L - rho_G) * g)
 */
export function computeEckertFloodingCapacity(flowParameterFLV: number): number {
  const flv = Math.max(0.01, Math.min(5.0, flowParameterFLV));
  const lnF = Math.log(flv);
  return Math.exp(
    -3.7121 - 1.0371 * lnF - 0.1501 * lnF * lnF - 0.007544 * lnF * lnF * lnF,
  );
}

/**
 * Designs a counter-current packed-bed gas scrubber / absorption tower:
 * computes minimum & operating liquid rate, Kremser stages, Colburn N_OG,
 * packing height Z, Eckert flooding flux, column diameter, and pressure drop.
 */
export function analyzePackedGasScrubber(input: GasScrubberInput): GasScrubberResult {
  const {
    gasMolarFlowKmolPerS: G,
    liquidToMinRatio = 1.5,
    inletGasMoleFrac: yIn,
    targetOutletGasMoleFrac: yOut,
    inletLiquidMoleFrac: xIn = 0,
    equilibriumSlopeM: m,
    heightOfTransferUnitM: hog = 0.65,
    gasMolecularWeightKgPerKmol: mwG = 29.0,
    liquidMolecularWeightKgPerKmol: mwL = 18.015,
    gasDensityKgPerM3: rhoG = 1.2,
    liquidDensityKgPerM3: rhoL = 1000,
    liquidViscosityCp: muL = 1.0,
    packingFactorPerM: fp = 110,
    floodingFraction = 0.7,
    designPressureDropPaPerM = 350,
  } = input;

  if (G <= 0 || yIn <= 0 || yOut <= 0 || yOut >= yIn || m <= 0 || hog <= 0) {
    throw new Error('Scrubber gas flow, mole fractions (0 < yOut < yIn), slope m, and H_OG must be valid');
  }
  if (yOut <= m * xIn) {
    throw new Error('Target outlet gas mole fraction must exceed equilibrium with inlet liquid (m * x_in)');
  }
  if (floodingFraction <= 0 || floodingFraction >= 1) {
    throw new Error('floodingFraction must be in (0, 1)');
  }

  // Minimum liquid flow rate L_min (pinch at bottom where x_out_max = y_in / m)
  const xOutMax = yIn / m;
  const lMin = (G * (yIn - yOut)) / Math.max(1e-12, xOutMax - xIn);
  const L = input.liquidMolarFlowKmolPerS ?? lMin * liquidToMinRatio;
  if (L <= 0) {
    throw new Error('Liquid molar flow rate L must be > 0');
  }

  const xOut = xIn + (G * (yIn - yOut)) / L;
  const A = L / (m * G);
  const removalEff = (yIn - yOut) / yIn;

  const isFeasible = L > lMin;
  const nEq = isFeasible ? computeKremserStages(yIn, yOut, xIn, m, A) : Number.POSITIVE_INFINITY;
  const nOG = isFeasible ? computeColburnNOG(yIn, yOut, xIn, m, A) : Number.POSITIVE_INFINITY;
  const packedHeightM = isFeasible ? nOG * hog : Number.POSITIVE_INFINITY;

  // Mass flow rates for Eckert hydraulic flooding correlation
  const gMass = G * mwG; // kg/s
  const lMass = L * mwL; // kg/s
  const flv = (lMass / gMass) * Math.sqrt(rhoG / rhoL);
  const yFlood = computeEckertFloodingCapacity(flv);

  // G_flood^2 = Y_flood * rho_G * (rho_L - rho_G) * g / (F_p * mu_L^0.1)
  const gFluxFlood = Math.sqrt(
    (yFlood * rhoG * Math.max(1, rhoL - rhoG) * G0) / (fp * Math.pow(Math.max(0.1, muL), 0.1)),
  );
  const gFluxDesign = gFluxFlood * floodingFraction;
  const superficialVel = gFluxDesign / rhoG;
  const columnAreaM2 = gMass / gFluxDesign;
  const columnDiameterM = Math.sqrt((4 * columnAreaM2) / Math.PI);
  const estimatedPressureDropPa = isFeasible ? packedHeightM * designPressureDropPaPerM : Number.POSITIVE_INFINITY;

  return {
    removalEfficiency: removalEff,
    gasMolarFlowKmolPerS: G,
    minLiquidMolarFlowKmolPerS: lMin,
    liquidMolarFlowKmolPerS: L,
    outletLiquidMoleFrac: xOut,
    absorptionFactorA: A,
    kremserEquilibriumStages: nEq,
    numberOfTransferUnitsNOG: nOG,
    heightOfTransferUnitHOGM: hog,
    packedBedHeightM: packedHeightM,
    eckertFlowParameterFLV: flv,
    eckertFloodingCapacityParam: yFlood,
    floodingGasMassFluxKgPerM2S: gFluxFlood,
    designGasMassFluxKgPerM2S: gFluxDesign,
    superficialGasVelocityMPerS: superficialVel,
    columnAreaM2,
    columnDiameterM,
    estimatedPressureDropPa,
    isFeasible,
  };
}
