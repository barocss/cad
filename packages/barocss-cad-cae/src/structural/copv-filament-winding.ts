// Composite Overwrapped Pressure Vessel (COPV) Netting Analysis & Filament Winding

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const GRAVITY = 9.80665;

export interface CopvFilamentWindingInput {
  /** Cylindrical tank inner radius R in mm. */
  readonly innerRadiusMm: number;
  /** Straight cylindrical section length L_cyl in mm. */
  readonly cylinderLengthMm: number;
  /** Polar boss outer radius r_0 at dome ends in mm (< innerRadiusMm). */
  readonly polarBossRadiusMm: number;
  /** Nominal operating internal pressure P_op in MPa (e.g. 70 MPa for 700 bar H2 tank). */
  readonly operatingPressureMpa: number;
  /** Design burst safety factor SF_b (default 2.25 per ISO 11439 / UN GTR-13). */
  readonly burstSafetyFactor?: number;
  /** Override helical winding angle alpha in degrees (defaults to exact geodesic Clairaut angle asin(r0/R)). */
  readonly helicalAngleDeg?: number;
  /** Translated composite lamina ultimate fiber tensile strength in MPa (default 2400 MPa T700/epoxy @ 60% Vf). */
  readonly compositeFiberStrengthMpa?: number;
  /** Composite cured laminate density in kg/m^3 (default 1580 kg/m^3 CFRP). */
  readonly compositeDensityKgM3?: number;
  /** Optional non-structural polymer/aluminum liner mass in kg (default 0 for pure composite PV/W). */
  readonly linerAndBossMassKg?: number;
}

export interface CopvFilamentWindingResult {
  readonly designBurstPressureMpa: number;
  /** Exact pure-helical balanced netting angle atan(sqrt(2)) = 54.7356 deg. */
  readonly balancedNettingAngleDeg: number;
  /** Geodesic dome turnaround angle asin(r_0 / R) in degrees. */
  readonly geodesicDomeAngleDeg: number;
  readonly usedHelicalAngleDeg: number;
  /** Clairaut geodesic minimum turnaround radius r_min = R * sin(alpha) in mm. */
  readonly geodesicTurnaroundRadiusMm: number;
  /** True when geodesic turnaround radius clears the polar boss opening (R * sin(alpha) >= r_0). */
  readonly clairautBossClearanceValid: boolean;
  readonly helicalLayerThicknessMm: number;
  readonly hoopLayerThicknessMm: number;
  readonly totalWallThicknessMm: number;
  readonly hoopToHelicalRatio: number;
  /** Inward hoop compressive membrane load (N/mm) induced on liner when alpha > 54.7356 deg without axial plies. */
  readonly unbalancedHoopCompressionNPerMm: number;
  /** True when alpha <= 54.7356 deg so helical + 90-deg hoop plies achieve tensile netting equilibrium without liner hoop crush. */
  readonly nettingBalancedOrHoopReinforced: boolean;
  readonly internalVolumeLiters: number;
  readonly compositeShellMassKg: number;
  readonly totalVesselMassKg: number;
  /** Classical COPV structural performance factor P_burst * V / (m * g) in km (composite-only). */
  readonly compositePerformanceFactorKm: number;
  /** Overall tank performance factor P_burst * V / (m_total * g) in km. */
  readonly overallPerformanceFactorKm: number;
  /** Operating fiber stress utilization (1 / burstSafetyFactor). */
  readonly operatingStressUtilization: number;
}

/**
 * Performs classical Vasiliev / NASA SP-8049 filament-wound Composite Overwrapped Pressure
 * Vessel (COPV) netting analysis: Clairaut geodesic polar-boss angle, balanced 54.74 deg
 * netting reference, combined helical + hoop layer thickness sizing, polar-boss-truncated
 * isotensoid dome geometry/mass, high-angle hoop crush check, and PV/W efficiency.
 */
export function analyzeCopvFilamentWinding(
  input: CopvFilamentWindingInput,
): CopvFilamentWindingResult {
  const R = input.innerRadiusMm;
  const Lcyl = input.cylinderLengthMm;
  const r0 = input.polarBossRadiusMm;
  const pOp = input.operatingPressureMpa;
  if (
    !Number.isFinite(R) || R <= 0
    || !Number.isFinite(Lcyl) || Lcyl < 0
    || !Number.isFinite(r0) || r0 <= 0 || r0 >= R
    || !Number.isFinite(pOp) || pOp <= 0
  ) {
    throw new RangeError('Require finite innerRadiusMm > polarBossRadiusMm > 0, cylinderLengthMm >= 0, and operatingPressureMpa > 0.');
  }

  const sf = input.burstSafetyFactor ?? 2.25;
  const sigmaU = input.compositeFiberStrengthMpa ?? 2400;
  const rhoC = input.compositeDensityKgM3 ?? 1580;
  const linerMass = input.linerAndBossMassKg ?? 0;
  if (
    !Number.isFinite(sf) || sf < 1
    || !Number.isFinite(sigmaU) || sigmaU <= 0
    || !Number.isFinite(rhoC) || rhoC <= 0
    || !Number.isFinite(linerMass) || linerMass < 0
  ) {
    throw new RangeError('Invalid safety factor, composite strength, density, or liner mass.');
  }

  const pBurst = pOp * sf; // MPa = N/mm^2
  const balancedNettingAngleDeg = Math.atan(Math.SQRT2) * RAD_TO_DEG; // 54.73561 deg
  const geodesicDomeAngleDeg = Math.asin(r0 / R) * RAD_TO_DEG;

  const alphaDeg = input.helicalAngleDeg ?? geodesicDomeAngleDeg;
  if (!Number.isFinite(alphaDeg) || alphaDeg <= 0 || alphaDeg >= 85) {
    throw new RangeError('helicalAngleDeg must be finite and lie in (0, 85) degrees.');
  }
  const alphaRad = alphaDeg * DEG_TO_RAD;
  const sinA = Math.sin(alphaRad);
  const cosA = Math.cos(alphaRad);
  const tanA = Math.tan(alphaRad);
  const geodesicTurnaroundRadiusMm = R * sinA;
  const clairautBossClearanceValid = geodesicTurnaroundRadiusMm >= r0 - 1e-6;

  // Netting analysis (membrane equilibrium at burst pressure P_b):
  // Axial load N_phi = P_b * R / 2 carried exclusively by +-alpha helical plies:
  //   t_hel = P_b * R / (2 * sigma_u * cos^2(alpha))
  const helicalLayerThicknessMm = (pBurst * R) / (2 * sigmaU * cosA * cosA);

  // Hoop load N_theta = P_b * R; helical plies contribute N_phi * tan^2(alpha):
  // When alpha > atan(sqrt(2)) = 54.7356 deg, 1 - 0.5*tan^2(alpha) < 0 induces inward hoop compression on the liner!
  const rawHoopLoadNPerMm = pBurst * R * (1 - 0.5 * tanA * tanA);
  const remainingHoopLoadNPerMm = Math.max(0, rawHoopLoadNPerMm);
  const unbalancedHoopCompressionNPerMm = Math.max(0, -rawHoopLoadNPerMm);
  const nettingBalancedOrHoopReinforced = rawHoopLoadNPerMm >= -1e-6;
  const hoopLayerThicknessMm = remainingHoopLoadNPerMm / sigmaU;
  const totalWallThicknessMm = helicalLayerThicknessMm + hoopLayerThicknessMm;
  const hoopToHelicalRatio =
    helicalLayerThicknessMm > 0 ? hoopLayerThicknessMm / helicalLayerThicknessMm : 0;

  // Geometry & mass estimate: cylinder + two polar-boss-truncated isotensoid oblate domes (r in [r0, R])
  const rM = R * 1e-3;
  const lM = Lcyl * 1e-3;
  const beta = r0 / R;
  const beta2 = beta * beta;
  const domeApexHeightM = 0.65 * rM;
  // Exact truncated oblate dome height z_boss = h_0 * sqrt(1 - (r0/R)^2) and volume int_0^{z_boss} pi*r(z)^2 dz
  const truncatedDomeHeightM = domeApexHeightM * Math.sqrt(1 - beta2);
  const cylVolM3 = Math.PI * rM * rM * lM;
  const twoDomesVolM3 = 2 * Math.PI * rM * rM * truncatedDomeHeightM * ((2 + beta2) / 3);
  const internalVolumeM3 = cylVolM3 + twoDomesVolM3;
  const internalVolumeLiters = internalVolumeM3 * 1000;

  // Cylindrical shell composite volume (helical + hoop) + two dome helical overwrap shells over annular span [r0, R]
  const rMeanM = rM + 0.5 * totalWallThicknessMm * 1e-3;
  const cylShellVolM3 = 2 * Math.PI * rMeanM * lM * (totalWallThicknessMm * 1e-3);
  const annularDomeAreaFactor = 1 - beta2;
  const twoDomesShellVolM3 =
    2 * (1.12 * 2 * Math.PI * rM * rM * annularDomeAreaFactor) * (helicalLayerThicknessMm * 1e-3);
  const compositeShellMassKg = (cylShellVolM3 + twoDomesShellVolM3) * rhoC;
  const totalVesselMassKg = compositeShellMassKg + linerMass;

  // COPV performance factor: P_b [Pa] * V [m^3] / (m [kg] * g) [m -> km]
  const pbVJoules = pBurst * 1e6 * internalVolumeM3;
  const compositePerformanceFactorKm = pbVJoules / (compositeShellMassKg * GRAVITY) / 1000;
  const overallPerformanceFactorKm = pbVJoules / (totalVesselMassKg * GRAVITY) / 1000;

  return {
    designBurstPressureMpa: pBurst,
    balancedNettingAngleDeg,
    geodesicDomeAngleDeg,
    usedHelicalAngleDeg: alphaDeg,
    geodesicTurnaroundRadiusMm,
    clairautBossClearanceValid,
    helicalLayerThicknessMm,
    hoopLayerThicknessMm,
    totalWallThicknessMm,
    hoopToHelicalRatio,
    unbalancedHoopCompressionNPerMm,
    nettingBalancedOrHoopReinforced,
    internalVolumeLiters,
    compositeShellMassKg,
    totalVesselMassKg,
    compositePerformanceFactorKm,
    overallPerformanceFactorKm,
    operatingStressUtilization: 1 / sf,
  };
}
