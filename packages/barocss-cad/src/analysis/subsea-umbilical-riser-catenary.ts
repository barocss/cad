/**
 * Offshore Steel Catenary Riser (SCR) Geometry & Touchdown Stress Analyzer.
 *
 * Benchmarks OrcaFlex / Shear7 / Sparks (Fundamentals of Marine Riser Mechanics)
 * & API RP 2RD:
 *  - Submerged buoyant unit weight accounting for steel wall, internal fluid & seawater
 *  - Exact inelastic catenary parameter a, suspended arc length, TDP horizontal offset
 *  - Top hang-off tension T_top, horizontal bottom tension H_0 & minimum TDP bend radius
 *  - Touchdown bending stress, external hydrostatic hoop stress & API RP 2RD von Mises check
 */

export interface SteelCatenaryRiserInput {
  /** Vertical water depth from hang-off porch to seabed touchdown H (m). */
  waterDepthM: number;
  /** Top hang-off departure angle measured from vertical theta_top (deg, typically 8 - 25). */
  topAngleFromVerticalDeg: number;
  /** Steel pipe outer diameter D_o (mm, e.g., 273.1 for 10-in SCR). */
  pipeOuterDiameterMm: number;
  /** Steel pipe wall thickness t (mm, e.g., 19.05). */
  wallThicknessMm: number;
  /** Steel density rho_s (kg/m^3, default 7850). */
  steelDensityKgM3?: number;
  /** Internal produced fluid density rho_f (kg/m^3, default 800 crude oil). */
  internalFluidDensityKgM3?: number;
  /** Seawater density rho_w (kg/m^3, default 1025). */
  seawaterDensityKgM3?: number;
  /** External anti-corrosion/insulation coating additional submerged weight (N/m, default 0). */
  extraSubmergedWeightNPerM?: number;
  /** Steel Young's modulus E (GPa, default 207). */
  steelModulusGPa?: number;
  /** Pipe Specified Minimum Yield Strength SMYS (MPa, default 450 API 5L X65). */
  steelSmysMPa?: number;
  /** Internal bore pressure at seabed touchdown (MPa, default 0 worst-case empty/depressurized collapse). */
  internalPressureMPa?: number;
}

export interface CatenaryRiserGeometry {
  /** Catenary characteristic parameter a = H_0 / w_s = min bend radius at TDP (m). */
  catenaryParameterM: number;
  /** Suspended riser arc length from seabed touchdown to hang-off S (m). */
  suspendedArcLengthM: number;
  /** Horizontal distance from hang-off point to seabed touchdown point X_TDP (m). */
  touchdownHorizontalOffsetM: number;
}

export interface SteelCatenaryRiserResult {
  geometry: CatenaryRiserGeometry;
  /** Steel cross-sectional area A_s (mm^2). */
  steelAreaMm2: number;
  /** Effective submerged weight per unit length w_s (N/m). */
  submergedWeightNPerM: number;
  /** Horizontal bottom tension at seabed touchdown H_0 (kN). */
  bottomTensionKN: number;
  /** Vertical component of hang-off tension V_top (kN). */
  verticalTopTensionKN: number;
  /** Total resultant hang-off tension T_top (kN). */
  topTensionKN: number;
  /** Minimum bend radius at Touchdown Point R_min = a (m). */
  minBendRadiusTdpM: number;
  /** Touchdown bending moment M_TDP = E * I / R_min (kN*m). */
  touchdownBendingMomentKNm: number;
  /** Outer-fiber bending stress at touchdown point sigma_b (MPa). */
  touchdownBendingStressMPa: number;
  /** Axial tension stress at touchdown point sigma_a_TDP (MPa). */
  touchdownAxialStressMPa: number;
  /** Axial tension stress at top hang-off porch sigma_a_top (MPa). */
  topAxialStressMPa: number;
  /** External hydrostatic net hoop stress at seabed touchdown sigma_h (MPa, negative = compression). */
  touchdownHoopStressMPa: number;
  /** Peak combined von Mises equivalent stress at Touchdown Point (MPa). */
  touchdownVonMisesStressMPa: number;
  /** Peak combined von Mises stress utilization ratio vs API RP 2RD 0.80*SMYS limit. */
  api2RdUtilization: number;
  /** True when touchdown & top stresses satisfy API RP 2RD 0.80*SMYS allowable. */
  passesApi2RdCheck: boolean;
}

const GRAVITY_M_PER_S2 = 9.80665;

/**
 * Computes exact inelastic catenary riser geometry (characteristic parameter a,
 * suspended arc length S, and horizontal TDP offset X_TDP) from depth H and top angle.
 */
export function computeCatenaryRiserGeometry(
  waterDepthM: number,
  topAngleFromVerticalDeg: number,
): CatenaryRiserGeometry {
  if (waterDepthM <= 0 || topAngleFromVerticalDeg <= 1 || topAngleFromVerticalDeg >= 85) {
    throw new Error('waterDepthM must be positive and topAngleFromVerticalDeg must be in (1, 85) deg.');
  }
  const thetaRad = (topAngleFromVerticalDeg * Math.PI) / 180;
  const sinTheta = Math.sin(thetaRad);
  const cotTheta = Math.cos(thetaRad) / sinTheta;

  const catenaryParameterM = (waterDepthM * sinTheta) / (1 - sinTheta);
  const suspendedArcLengthM = catenaryParameterM * cotTheta;
  const touchdownHorizontalOffsetM = catenaryParameterM * Math.asinh(cotTheta);

  return {
    catenaryParameterM,
    suspendedArcLengthM,
    touchdownHorizontalOffsetM,
  };
}

/**
 * Analyzes an offshore Steel Catenary Riser (SCR) for hang-off tension, TDP
 * geometry, seabed bending curvature, and API RP 2RD von Mises stress utilization.
 */
export function analyzeSteelCatenaryRiser(
  input: SteelCatenaryRiserInput,
): SteelCatenaryRiserResult {
  const rhoS = input.steelDensityKgM3 ?? 7850;
  const rhoF = input.internalFluidDensityKgM3 ?? 800;
  const rhoW = input.seawaterDensityKgM3 ?? 1025;
  const extraW = input.extraSubmergedWeightNPerM ?? 0;
  const eGPa = input.steelModulusGPa ?? 207;
  const smys = input.steelSmysMPa ?? 450;
  const pIntMPa = input.internalPressureMPa ?? 0;

  const dO = input.pipeOuterDiameterMm;
  const t = input.wallThicknessMm;
  if (dO <= 0 || t <= 0 || 2 * t >= dO || eGPa <= 0 || smys <= 0) {
    throw new Error('Pipe outer diameter, wall thickness (< Do/2), modulus, and SMYS must be positive.');
  }

  const dI = dO - 2 * t;
  const aSteelMm2 = (Math.PI / 4) * (dO * dO - dI * dI);
  const aInnerMm2 = (Math.PI / 4) * dI * dI;
  const aOuterMm2 = (Math.PI / 4) * dO * dO;

  const submergedWeightNPerM =
    (rhoS * aSteelMm2 + rhoF * aInnerMm2 - rhoW * aOuterMm2) *
      1e-6 *
      GRAVITY_M_PER_S2 +
    extraW;
  if (submergedWeightNPerM <= 0) {
    throw new Error('Riser net submerged weight must be positive (non-buoyant SCR).');
  }

  const geometry = computeCatenaryRiserGeometry(
    input.waterDepthM,
    input.topAngleFromVerticalDeg,
  );
  const a = geometry.catenaryParameterM;

  const bottomTensionN = submergedWeightNPerM * a;
  const verticalTopTensionN = submergedWeightNPerM * geometry.suspendedArcLengthM;
  const topTensionN = bottomTensionN + submergedWeightNPerM * input.waterDepthM;

  // Pipe bending moment of inertia I (m^4)
  const dOM = dO * 1e-3;
  const dIM = dI * 1e-3;
  const ixM4 = (Math.PI / 64) * (dOM ** 4 - dIM ** 4);
  const touchdownBendingMomentNm = (eGPa * 1e9 * ixM4) / a;

  // Outer-fiber bending stress sigma_b = E * (Do / 2) / R_min (MPa)
  const touchdownBendingStressMPa = ((eGPa * 1000) * (dOM / 2)) / a;
  const touchdownAxialStressMPa = bottomTensionN / aSteelMm2;
  const topAxialStressMPa = topTensionN / aSteelMm2;

  // Seabed external hydrostatic pressure P_ext = rho_w * g * H (MPa)
  const pExtMPa = (rhoW * GRAVITY_M_PER_S2 * input.waterDepthM) / 1e6;
  const touchdownHoopStressMPa = ((pIntMPa - pExtMPa) * dO) / (2 * t);

  // Peak von Mises at TDP (check both extrados tension+bending and intrados tension-bending)
  const sigmaLongMax = touchdownAxialStressMPa + touchdownBendingStressMPa;
  const sigmaLongMin = touchdownAxialStressMPa - touchdownBendingStressMPa;
  const vmExtrados = Math.sqrt(
    sigmaLongMax * sigmaLongMax -
      sigmaLongMax * touchdownHoopStressMPa +
      touchdownHoopStressMPa * touchdownHoopStressMPa,
  );
  const vmIntrados = Math.sqrt(
    sigmaLongMin * sigmaLongMin -
      sigmaLongMin * touchdownHoopStressMPa +
      touchdownHoopStressMPa * touchdownHoopStressMPa,
  );
  const touchdownVonMisesStressMPa = Math.max(vmExtrados, vmIntrados);

  const allowableMPa = 0.8 * smys;
  const peakStressMPa = Math.max(touchdownVonMisesStressMPa, topAxialStressMPa);
  const api2RdUtilization = peakStressMPa / allowableMPa;

  return {
    geometry,
    steelAreaMm2: aSteelMm2,
    submergedWeightNPerM,
    bottomTensionKN: bottomTensionN / 1000,
    verticalTopTensionKN: verticalTopTensionN / 1000,
    topTensionKN: topTensionN / 1000,
    minBendRadiusTdpM: a,
    touchdownBendingMomentKNm: touchdownBendingMomentNm / 1000,
    touchdownBendingStressMPa,
    touchdownAxialStressMPa,
    topAxialStressMPa,
    touchdownHoopStressMPa,
    touchdownVonMisesStressMPa,
    api2RdUtilization,
    passesApi2RdCheck: api2RdUtilization <= 1.0 + 1e-9,
  };
}
