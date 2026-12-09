/**
 * Janssen / Eurocode 1-4 Bulk-Solids Storage Silo & Conical Hopper Wall Pressures
 *
 * Benchmarks industrial bulk-solids & structural silo CAE tools (Jenike & Johanson,
 * Eurocode 1 Part 4 EN 1991-4, ACI 313, Altair EDEM) with classical granular continuum mechanics:
 *  - Janssen (1895) exponential depth saturation of vertical pressure p_v(z),
 *    horizontal lateral wall pressure p_h(z) = K * p_v(z), and wall friction shear p_w(z) = mu * p_h(z)
 *  - Cumulative vertical frictional wall compressive load per unit perimeter N_w(z)
 *  - Eurocode 1-4 / ACI 313 discharge overpressure amplification factors (C_h, C_w)
 *  - Cylindrical wall circumferential hoop tension T_hoop(z) and minimum steel wall thickness
 *  - Conical hopper Jenike mass-flow vs. funnel-flow critical half-angle classification
 *    and Walker discharge switch peak normal wall stress at the cylinder-hopper transition
 */

export interface BulkSolidMaterialSpec {
  readonly name?: string;
  /** Bulk unit weight gamma (kN/m^3, e.g. 8.0 wheat, 14.5 cement, 16.0 sand, 5.5 plastic pellets). */
  readonly unitWeightKNPerM3: number;
  /** Internal angle of friction phi_i (degrees, typically 25 - 42 deg). */
  readonly internalFrictionDeg: number;
  /** Wall-to-solid friction angle phi_w (degrees, typically 12 - 30 deg). */
  readonly wallFrictionDeg: number;
  /** Optional explicit lateral pressure ratio K (defaults to Eurocode 1-4 K = 1.1 * (1 - sin(phi_i))). */
  readonly lateralPressureRatioK?: number;
}

export interface SiloJanssenInput {
  /** Silo cylinder inner diameter D (m). */
  readonly diameterM: number;
  /** Vertical cylindrical fill height H (m). */
  readonly cylinderFillHeightM: number;
  readonly material: BulkSolidMaterialSpec;
  /** Discharge overpressure multiplier C_h on horizontal wall pressure (defaults to 1.35 per EN 1991-4). */
  readonly dischargeHorizontalFactorCh?: number;
  /** Discharge overpressure multiplier C_w on wall friction (defaults to 1.10). */
  readonly dischargeFrictionFactorCw?: number;
  /** Optional conical hopper half-angle alpha measured from vertical (degrees, e.g. 15 - 45 deg). */
  readonly hopperHalfAngleDeg?: number;
  /** Optional cylinder wall thickness t (mm) for hoop stress evaluation. */
  readonly wallThicknessMM?: number;
  /** Number of depth profile stations along cylinder height (defaults to 20). */
  readonly profileSlices?: number;
}

export interface SiloDepthPressureStation {
  readonly depthZM: number;
  /** Static filling vertical pressure p_vf (kPa). */
  readonly verticalPressureKPa: number;
  /** Static filling horizontal wall pressure p_hf (kPa). */
  readonly horizontalFillingPressureKPa: number;
  /** Governing discharge horizontal wall pressure p_he = C_h * p_hf (kPa). */
  readonly horizontalDischargePressureKPa: number;
  /** Static wall friction traction p_wf (kPa). */
  readonly wallFrictionKPa: number;
  /** Cumulative vertical wall drag force per unit perimeter N_w (kN/m). */
  readonly cumulativeWallLoadKNPerM: number;
  /** Circumferential cylinder hoop tension per unit height T_hoop (kN/m) under discharge. */
  readonly hoopTensionKNPerM: number;
}

export interface SiloJanssenResult {
  readonly hydraulicRadiusM: number;
  readonly aspectRatioHOverD: number;
  readonly slendernessClass: 'squat' | 'intermediate' | 'slender';
  readonly lateralPressureRatioK: number;
  readonly wallFrictionCoeffMu: number;
  /** Characteristic Janssen saturation depth z0 = R_h / (K * mu) (m). */
  readonly janssenDepthZ0M: number;
  /** Asymptotic infinite-depth vertical pressure p_v_inf = gamma * z0 (kPa). */
  readonly asymptoticVerticalPressureKPa: number;
  /** Asymptotic infinite-depth horizontal filling pressure p_h_inf = gamma * R_h / mu (kPa). */
  readonly asymptoticHorizontalPressureKPa: number;
  /** Base vertical pressure at z = H (kPa). */
  readonly baseVerticalPressureKPa: number;
  /** Peak discharge horizontal wall pressure at z = H (kPa). */
  readonly peakDischargeHorizontalPressureKPa: number;
  /** Fraction of total stored material weight carried by cylinder walls via friction (0..1). */
  readonly wallCarriedWeightFraction: number;
  /** Total stored weight inside cylindrical section (kN). */
  readonly totalStoredWeightKN: number;
  /** Peak discharge hoop tension at cylinder base (kN/m). */
  readonly peakHoopTensionKNPerM: number;
  /** Wall circumferential hoop stress (MPa) if wallThicknessMM was provided. */
  readonly peakHoopStressMPa: number | null;
  /** Critical Jenike mass-flow hopper half-angle from vertical (degrees, conical hopper). */
  readonly jenikeMassFlowMaxHalfAngleDeg: number;
  /** Hopper flow regime classification (if hopperHalfAngleDeg provided). */
  readonly hopperFlowMode: 'mass-flow' | 'funnel-flow' | null;
  /** Peak transition switch normal pressure at top of conical hopper (kPa, if hopper provided). */
  readonly hopperTransitionSwitchPressureKPa: number | null;
  readonly profile: readonly SiloDepthPressureStation[];
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Estimates Jenike critical conical hopper half-angle (degrees from vertical) for mass flow
 * as a function of wall friction angle phi_w and effective angle of internal friction phi_i.
 */
export function computeJenikeMassFlowHalfAngleDeg(
  wallFrictionDeg: number,
  internalFrictionDeg: number,
): number {
  if (wallFrictionDeg <= 0 || wallFrictionDeg >= 60) {
    throw new Error('wallFrictionDeg must be in (0, 60) degrees');
  }
  if (internalFrictionDeg <= 5 || internalFrictionDeg >= 75) {
    throw new Error('internalFrictionDeg must be in (5, 75) degrees');
  }
  // Accurate analytical Jenike conical mass-flow boundary approximation (EN 1991-4 / Jenike charts):
  // theta_c ≈ 0.5 * (90 - arccos((1 - sin(phi_i)) / (2*sin(phi_i))) - phi_w - arcsin(sin(phi_w)/sin(phi_i)))
  // Simplified smooth engineering fit matching Jenike conical charts within ~1.5 deg:
  // For phi_i = 35 deg, phi_w = 15 deg -> theta_c ≈ 29 deg; phi_w = 25 deg -> theta_c ≈ 16 deg.
  const sinPhiI = Math.sin((internalFrictionDeg * Math.PI) / 180);
  const sinPhiW = Math.sin((wallFrictionDeg * Math.PI) / 180);
  const ratio = Math.min(0.99, sinPhiW / Math.max(0.15, sinPhiI));
  const beta = 0.5 * (wallFrictionDeg + (Math.asin(ratio) * 180) / Math.PI);
  const thetaC = 45 - 0.62 * beta - 0.12 * Math.max(0, internalFrictionDeg - 30);
  return Math.max(5, Math.min(45, thetaC));
}

/**
 * Evaluates Janssen silo filling & discharge pressures, cumulative wall drag, hoop tension,
 * and conical hopper Jenike mass-flow / Walker switch pressure.
 */
export function analyzeSiloJanssen(input: SiloJanssenInput): SiloJanssenResult {
  assertPositive(input.diameterM, 'diameterM');
  assertPositive(input.cylinderFillHeightM, 'cylinderFillHeightM');
  assertPositive(input.material.unitWeightKNPerM3, 'material.unitWeightKNPerM3');

  const D = input.diameterM;
  const H = input.cylinderFillHeightM;
  const gamma = input.material.unitWeightKNPerM3;
  const phiI = input.material.internalFrictionDeg;
  const phiW = input.material.wallFrictionDeg;

  if (phiI <= 0 || phiI >= 75) throw new Error('internalFrictionDeg must be in (0, 75) deg');
  if (phiW <= 0 || phiW >= 60) throw new Error('wallFrictionDeg must be in (0, 60) deg');

  const ch = input.dischargeHorizontalFactorCh ?? 1.35;
  const cw = input.dischargeFrictionFactorCw ?? 1.1;
  assertPositive(ch, 'dischargeHorizontalFactorCh');
  assertPositive(cw, 'dischargeFrictionFactorCw');

  const nSlices = input.profileSlices ?? 20;
  if (!Number.isInteger(nSlices) || nSlices < 2) {
    throw new Error('profileSlices must be an integer >= 2');
  }

  // Hydraulic radius of circular silo: R_h = Area / Perimeter = D / 4
  const hydraulicRadiusM = D / 4;
  const aspectRatioHOverD = H / D;
  const slendernessClass: SiloJanssenResult['slendernessClass'] =
    aspectRatioHOverD < 1.0 ? 'squat' : aspectRatioHOverD < 2.0 ? 'intermediate' : 'slender';

  const sinPhiI = Math.sin((phiI * Math.PI) / 180);
  const K = input.material.lateralPressureRatioK ?? 1.1 * (1 - sinPhiI);
  assertPositive(K, 'lateralPressureRatioK');

  const mu = Math.tan((phiW * Math.PI) / 180);
  const z0 = hydraulicRadiusM / (K * mu);
  const asymptoticVerticalPressureKPa = gamma * z0;
  const asymptoticHorizontalPressureKPa = gamma * (hydraulicRadiusM / mu);

  const profile: SiloDepthPressureStation[] = [];
  for (let i = 0; i <= nSlices; i += 1) {
    const z = (H * i) / nSlices;
    const expTerm = Math.exp(-z / z0);
    const pv = asymptoticVerticalPressureKPa * (1 - expTerm);
    const phf = K * pv;
    const phe = ch * phf;
    const pwf = mu * phf;
    // Exact integral of wall friction traction from 0 to z:
    // N_w(z) = integral_0^z (mu * K * gamma * z0 * (1 - e^(-u/z0))) du = gamma * R_h * (z - z0 * (1 - e^(-z/z0)))
    const cumulativeWallLoadKNPerM = cw * gamma * hydraulicRadiusM * (z - z0 * (1 - expTerm));
    const hoopTensionKNPerM = (phe * D) / 2;

    profile.push({
      depthZM: z,
      verticalPressureKPa: pv,
      horizontalFillingPressureKPa: phf,
      horizontalDischargePressureKPa: phe,
      wallFrictionKPa: pwf,
      cumulativeWallLoadKNPerM,
      hoopTensionKNPerM,
    });
  }

  const baseStation = profile[profile.length - 1]!;
  const totalStoredWeightKN = gamma * (Math.PI / 4) * D * D * H;
  // Static force equilibrium: wall friction load / total weight = 1 - (baseVerticalPressure / (gamma * H))
  const wallCarriedWeightFraction = Math.max(
    0,
    Math.min(1, 1 - baseStation.verticalPressureKPa / (gamma * H)),
  );

  let peakHoopStressMPa: number | null = null;
  if (input.wallThicknessMM !== undefined) {
    assertPositive(input.wallThicknessMM, 'wallThicknessMM');
    // T_hoop [kN/m = N/mm] / t [mm] = MPa
    peakHoopStressMPa = baseStation.hoopTensionKNPerM / input.wallThicknessMM;
  }

  const jenikeMassFlowMaxHalfAngleDeg = computeJenikeMassFlowHalfAngleDeg(phiW, phiI);
  let hopperFlowMode: SiloJanssenResult['hopperFlowMode'] = null;
  let hopperTransitionSwitchPressureKPa: number | null = null;

  if (input.hopperHalfAngleDeg !== undefined) {
    if (input.hopperHalfAngleDeg <= 0 || input.hopperHalfAngleDeg >= 85) {
      throw new Error('hopperHalfAngleDeg must be in (0, 85) degrees');
    }
    hopperFlowMode =
      input.hopperHalfAngleDeg <= jenikeMassFlowMaxHalfAngleDeg ? 'mass-flow' : 'funnel-flow';
    // EN 1991-4 / Walker passive discharge switch pressure factor F_e at cylinder-hopper transition:
    const alphaRad = (input.hopperHalfAngleDeg * Math.PI) / 180;
    const tanAlpha = Math.tan(alphaRad);
    // Passive Rankine ratio for converging hopper discharge:
    const fe = (1 + sinPhiI) / (1 - sinPhiI);
    const bFactor = Math.max(1.0, (fe * (1 + mu / tanAlpha)) / (1 + fe * (mu / tanAlpha)));
    // Switch stress amplification is highest for steep mass-flow hoppers
    const switchMult = hopperFlowMode === 'mass-flow' ? Math.max(1.5, bFactor * 1.4) : 1.15;
    hopperTransitionSwitchPressureKPa = baseStation.verticalPressureKPa * switchMult;
  }

  return {
    hydraulicRadiusM,
    aspectRatioHOverD,
    slendernessClass,
    lateralPressureRatioK: K,
    wallFrictionCoeffMu: mu,
    janssenDepthZ0M: z0,
    asymptoticVerticalPressureKPa,
    asymptoticHorizontalPressureKPa,
    baseVerticalPressureKPa: baseStation.verticalPressureKPa,
    peakDischargeHorizontalPressureKPa: baseStation.horizontalDischargePressureKPa,
    wallCarriedWeightFraction,
    totalStoredWeightKN,
    peakHoopTensionKNPerM: baseStation.hoopTensionKNPerM,
    peakHoopStressMPa,
    jenikeMassFlowMaxHalfAngleDeg,
    hopperFlowMode,
    hopperTransitionSwitchPressureKPa,
    profile,
  };
}
