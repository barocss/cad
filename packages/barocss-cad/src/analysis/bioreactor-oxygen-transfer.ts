/**
 * Wave 37 Item 4 (#2481): Stirred-Tank Bioreactor Mixing, Rushton Power & Oxygen Transfer kLa.
 *
 * Implements Doran (Bioprocess Engineering Principles), Michel & Miller (1962), and Van't Riet (1979):
 *   - Impeller Reynolds number, tip speed & turbulent power number N_p (Rushton, pitched-blade, marine)
 *   - Ungassed P_0 vs sparged gassed shaft power P_g (Michel-Miller correlation)
 *   - Volumetric aeration (vvm), superficial gas velocity v_s & specific power input P_g / V_L
 *   - Van't Riet volumetric oxygen mass transfer coefficient k_L*a (s^-1 and h^-1)
 *   - Oxygen Transfer Rate (OTR) vs Oxygen Uptake Rate (OUR) adequacy & Kolmogorov shear microscale
 */

export type BioreactorImpellerType = 'rushton-turbine' | 'pitched-blade' | 'marine-propeller';

export interface BioreactorOxygenInput {
  /** Cylindrical vessel inner diameter T (m, > 0). */
  readonly tankDiameterM: number;
  /** Working liquid height H (m, > 0). */
  readonly liquidHeightM: number;
  /** Impeller diameter D_i (m, 0 < D_i < T). */
  readonly impellerDiameterM: number;
  readonly impellerType: BioreactorImpellerType;
  /** Number of impellers mounted on shaft (default 1). */
  readonly impellerCount?: number;
  /** Impeller rotational speed (rpm, > 0). */
  readonly agitationRpm: number;
  /** Sparged air volumetric flow rate Q_g (L/min, >= 0). */
  readonly spargeAirFlowLpm: number;
  /** Culture broth density rho (kg/m^3, default 1000). */
  readonly brothDensityKgM3?: number;
  /** Culture broth dynamic viscosity mu (Pa·s, default 0.001). */
  readonly brothViscosityPaS?: number;
  /** Dissolved oxygen saturation concentration C* (mg/L, default 7.5). */
  readonly saturationDoMgPerL?: number;
  /** Target operating dissolved oxygen C_L (mg/L, default 2.0). */
  readonly operatingDoMgPerL?: number;
  /** Optional biological Oxygen Uptake Rate OUR (mg O2 / (L·h)) for oxygen supply check. */
  readonly cellOxygenDemandMgPerLh?: number;
  /** True for pure/coalescing water; false for ionic/non-coalescing fermentation broth (default false). */
  readonly coalescingBroth?: boolean;
}

export interface BioreactorOxygenResult {
  readonly liquidVolumeLiters: number;
  readonly impellerTipSpeedMPerS: number;
  readonly impellerReynolds: number;
  readonly powerNumberNp: number;
  readonly ungassedPowerW: number;
  readonly gassedPowerW: number;
  readonly powerPerVolumeWPerM3: number;
  readonly aerationRateVvm: number;
  readonly superficialGasVelocityMPerS: number;
  readonly klaPerSec: number;
  readonly klaPerHour: number;
  readonly oxygenTransferRateMgPerLh: number;
  readonly oxygenTransferRateMmolPerLh: number;
  readonly kolmogorovScaleUm: number;
  readonly meetsOxygenDemand: boolean | null;
  readonly lowShearSafeForMammalianCells: boolean;
}

const TURBULENT_NP: Readonly<Record<BioreactorImpellerType, number>> = {
  'rushton-turbine': 5.0,
  'pitched-blade': 1.3,
  'marine-propeller': 0.35,
};

export function evaluateBioreactorOxygenTransfer(
  input: BioreactorOxygenInput,
): BioreactorOxygenResult {
  const T = input.tankDiameterM;
  const H = input.liquidHeightM;
  const Di = input.impellerDiameterM;
  const nImp = input.impellerCount ?? 1;

  if (T <= 0 || H <= 0 || Di <= 0 || Di >= T) {
    throw new Error('tankDiameterM > impellerDiameterM > 0 and liquidHeightM > 0 required');
  }
  if (nImp < 1 || input.agitationRpm <= 0 || input.spargeAirFlowLpm < 0) {
    throw new Error('impellerCount >= 1, agitationRpm > 0, and spargeAirFlowLpm >= 0 required');
  }

  const rho = input.brothDensityKgM3 ?? 1000;
  const mu = input.brothViscosityPaS ?? 0.001;
  const cStar = input.saturationDoMgPerL ?? 7.5;
  const cL = input.operatingDoMgPerL ?? 2.0;
  const coalescing = input.coalescingBroth ?? false;

  if (rho <= 0 || mu <= 0) throw new Error('brothDensityKgM3 and brothViscosityPaS must be positive');
  if (cStar <= cL || cL < 0) throw new Error('saturationDoMgPerL must exceed operatingDoMgPerL >= 0');

  const nRevPerS = input.agitationRpm / 60;
  const tankAreaM2 = (Math.PI * T * T) / 4;
  const liquidVolumeM3 = tankAreaM2 * H;
  const liquidVolumeLiters = liquidVolumeM3 * 1000;
  const impellerTipSpeedMPerS = Math.PI * Di * nRevPerS;

  const impellerReynolds = (rho * nRevPerS * Di * Di) / mu;
  const npTurb = TURBULENT_NP[input.impellerType];
  // Smooth laminar-to-turbulent power number transition
  const powerNumberNp = impellerReynolds < 10 ? 70 / impellerReynolds : npTurb * (1 + 25 / impellerReynolds);

  const p0Single = powerNumberNp * rho * Math.pow(nRevPerS, 3) * Math.pow(Di, 5);
  const ungassedPowerW = nImp * p0Single;

  const qgM3PerS = input.spargeAirFlowLpm / 60000;
  const aerationRateVvm = input.spargeAirFlowLpm / liquidVolumeLiters;
  const superficialGasVelocityMPerS = qgM3PerS / tankAreaM2;

  // Michel & Miller (1962) gassed power correlation for sparged vessels
  let gassedPowerW = ungassedPowerW;
  if (qgM3PerS > 0) {
    const pgSingle =
      0.72 * Math.pow((p0Single * p0Single * nRevPerS * Math.pow(Di, 3)) / Math.pow(qgM3PerS, 0.56), 0.45);
    gassedPowerW = Math.min(ungassedPowerW, nImp * pgSingle);
  }

  const powerPerVolumeWPerM3 = gassedPowerW / liquidVolumeM3;

  // Van't Riet (1979) volumetric mass transfer coefficient k_L*a (s^-1)
  let klaPerSec = 0;
  if (superficialGasVelocityMPerS > 0 && powerPerVolumeWPerM3 > 0) {
    klaPerSec = coalescing
      ? 0.026 * Math.pow(powerPerVolumeWPerM3, 0.4) * Math.pow(superficialGasVelocityMPerS, 0.5)
      : 0.002 * Math.pow(powerPerVolumeWPerM3, 0.7) * Math.pow(superficialGasVelocityMPerS, 0.2);
  }
  const klaPerHour = klaPerSec * 3600;

  const oxygenTransferRateMgPerLh = klaPerHour * (cStar - cL);
  const oxygenTransferRateMmolPerLh = oxygenTransferRateMgPerLh / 32;

  // Kolmogorov microscale lambda_K = (nu^3 / eps)^(1/4)
  const nu = mu / rho;
  const epsDissipation = gassedPowerW / (rho * liquidVolumeM3);
  const kolmogorovScaleUm = Math.pow((nu * nu * nu) / Math.max(epsDissipation, 1e-12), 0.25) * 1e6;

  const meetsOxygenDemand =
    input.cellOxygenDemandMgPerLh !== undefined
      ? oxygenTransferRateMgPerLh >= input.cellOxygenDemandMgPerLh
      : null;

  return {
    liquidVolumeLiters,
    impellerTipSpeedMPerS,
    impellerReynolds,
    powerNumberNp,
    ungassedPowerW,
    gassedPowerW,
    powerPerVolumeWPerM3,
    aerationRateVvm,
    superficialGasVelocityMPerS,
    klaPerSec,
    klaPerHour,
    oxygenTransferRateMgPerLh,
    oxygenTransferRateMmolPerLh,
    kolmogorovScaleUm,
    meetsOxygenDemand,
    lowShearSafeForMammalianCells: kolmogorovScaleUm >= 20,
  };
}
