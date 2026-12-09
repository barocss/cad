/**
 * Non-Newtonian Polymer Melt Extrusion Die Rheology (Ostwald-de Waele Power-Law)
 *
 * Benchmarks polymer processing CAE packages (Autodesk Moldflow, ANSYS Polyflow, Compuplast)
 * for capillary, slit (sheet/film), and annular (pipe/tubing) extrusion dies:
 *  - Ostwald-de Waele power-law viscosity eta = K(T) * gamma_dot^(n - 1) with Arrhenius shift
 *  - Apparent wall shear rate and Rabinowitsch-Mooney non-Newtonian wall shear rate correction
 *  - Closed-form power-law pressure drop deltaP across capillary, slit, and thin-annulus dies
 *  - Bagley entrance/exit pressure loss correction
 *  - Adiabatic viscous dissipation shear heating temperature rise deltaT = deltaP / (rho * Cp)
 *  - Melt fracture / sharkskin critical wall shear stress check & hydraulic pumping power
 */

export type ExtrusionDieGeometry =
  | {
      readonly kind: 'capillary';
      /** Circular die land diameter D (mm). */
      readonly diameterMM: number;
      /** Die land length L (mm). */
      readonly landLengthMM: number;
    }
  | {
      readonly kind: 'slit';
      /** Slit channel width W (mm, W >> H). */
      readonly widthMM: number;
      /** Slit gap height H (mm). */
      readonly gapHeightMM: number;
      /** Die land length L (mm). */
      readonly landLengthMM: number;
    }
  | {
      readonly kind: 'annular';
      /** Outer die land diameter D_o (mm). */
      readonly outerDiameterMM: number;
      /** Inner mandrel diameter D_i (mm). */
      readonly innerDiameterMM: number;
      /** Die land length L (mm). */
      readonly landLengthMM: number;
    };

export interface PolymerMeltMaterialSpec {
  readonly name?: string;
  /** Power-law consistency index K at referenceTempC (Pa * s^n). */
  readonly consistencyIndexKPaSn: number;
  /** Power-law flow behavior index n (0 < n <= 1; n = 1 is Newtonian, typical 0.25 - 0.65). */
  readonly powerLawIndexN: number;
  /** Reference temperature T_ref for K (C). */
  readonly referenceTempC: number;
  /** Arrhenius flow activation energy E_a (J/mol, typically 25,000 - 70,000 J/mol). */
  readonly activationEnergyJPerMol?: number;
  /** Melt density rho (kg/m^3, typically 750 - 1200 kg/m^3). */
  readonly meltDensityKgPerM3: number;
  /** Melt specific heat capacity Cp (J/(kg*K), typically 1800 - 2600 J/(kg*K)). */
  readonly specificHeatJPerKgK: number;
  /** Critical wall shear stress for sharkskin / melt fracture onset (Pa, typically 1e5 - 3e5 Pa). */
  readonly criticalShearStressPa?: number;
}

export interface ExtrusionDieInput {
  readonly geometry: ExtrusionDieGeometry;
  readonly material: PolymerMeltMaterialSpec;
  /** Melt processing temperature T_melt (C). */
  readonly meltTempC: number;
  /** Volumetric throughput Q (cm^3/s). */
  readonly volumetricFlowCm3PerS: number;
  /** Optional Bagley entrance correction equivalent L/D ratio e_B (defaults to 0). */
  readonly bagleyEntranceCorrection?: number;
}

export interface ExtrusionDieResult {
  readonly shiftedConsistencyKPaSn: number;
  readonly massFlowRateKgPerHr: number;
  readonly meanVelocityMPerS: number;
  readonly residenceTimeS: number;
  readonly apparentWallShearRatePerS: number;
  readonly rabinowitschFactor: number;
  readonly trueWallShearRatePerS: number;
  readonly wallViscosityPaS: number;
  readonly wallShearStressPa: number;
  readonly landPressureDropMPa: number;
  readonly entrancePressureDropMPa: number;
  readonly totalPressureDropMPa: number;
  readonly adiabaticTempRiseC: number;
  readonly hydraulicPowerW: number;
  readonly shearStressRatioToCritical: number | null;
  readonly sharkskinRisk: boolean;
}

const GAS_CONSTANT_R = 8.314462618; // J/(mol*K)

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Applies Arrhenius temperature shift to the polymer melt consistency index K(T).
 */
export function computeTemperatureShiftedK(
  material: PolymerMeltMaterialSpec,
  meltTempC: number,
): number {
  assertPositive(material.consistencyIndexKPaSn, 'consistencyIndexKPaSn');
  const ea = material.activationEnergyJPerMol ?? 0;
  if (ea === 0) return material.consistencyIndexKPaSn;

  const tK = meltTempC + 273.15;
  const tRefK = material.referenceTempC + 273.15;
  assertPositive(tK, 'meltTempK');
  assertPositive(tRefK, 'referenceTempK');

  const shift = Math.exp((ea / GAS_CONSTANT_R) * (1 / tK - 1 / tRefK));
  return material.consistencyIndexKPaSn * shift;
}

/**
 * Evaluates power-law non-Newtonian polymer melt flow through a capillary, slit, or
 * annular extrusion die with Rabinowitsch wall shear correction and adiabatic shear heating.
 */
export function analyzePolymerExtrusionDie(input: ExtrusionDieInput): ExtrusionDieResult {
  const { geometry, material } = input;
  assertPositive(material.consistencyIndexKPaSn, 'consistencyIndexKPaSn');
  if (!Number.isFinite(material.powerLawIndexN) || material.powerLawIndexN <= 0 || material.powerLawIndexN > 1.5) {
    throw new Error('powerLawIndexN must be in (0, 1.5]');
  }
  assertPositive(material.meltDensityKgPerM3, 'meltDensityKgPerM3');
  assertPositive(material.specificHeatJPerKgK, 'specificHeatJPerKgK');
  assertPositive(input.volumetricFlowCm3PerS, 'volumetricFlowCm3PerS');

  const bagley = input.bagleyEntranceCorrection ?? 0;
  if (!Number.isFinite(bagley) || bagley < 0) {
    throw new Error('bagleyEntranceCorrection must be non-negative');
  }

  const n = material.powerLawIndexN;
  const K = computeTemperatureShiftedK(material, input.meltTempC);
  const qM3PerS = input.volumetricFlowCm3PerS * 1e-6;
  const massFlowRateKgPerHr = qM3PerS * material.meltDensityKgPerM3 * 3600;

  let crossSectionAreaM2: number;
  let landLengthM: number;
  let apparentWallShearRatePerS: number;
  let rabinowitschFactor: number;
  let hydraulicRatioLengthToChar: number; // factor multiplying tau_w to obtain deltaP_land

  if (geometry.kind === 'capillary') {
    assertPositive(geometry.diameterMM, 'diameterMM');
    assertPositive(geometry.landLengthMM, 'landLengthMM');
    const D = geometry.diameterMM * 1e-3;
    const R = D / 2;
    landLengthM = geometry.landLengthMM * 1e-3;
    crossSectionAreaM2 = Math.PI * R * R;

    // Circular tube: gamma_app = 4*Q / (pi * R^3), Rabinowitsch factor = (3n + 1) / (4n)
    apparentWallShearRatePerS = (4 * qM3PerS) / (Math.PI * R * R * R);
    rabinowitschFactor = (3 * n + 1) / (4 * n);
    // Force balance on cylinder: deltaP * pi*R^2 = tau_w * 2*pi*R*L => deltaP = 4 * tau_w * (L / D)
    hydraulicRatioLengthToChar = (4 * landLengthM) / D;
  } else if (geometry.kind === 'slit') {
    assertPositive(geometry.widthMM, 'widthMM');
    assertPositive(geometry.gapHeightMM, 'gapHeightMM');
    assertPositive(geometry.landLengthMM, 'landLengthMM');
    const W = geometry.widthMM * 1e-3;
    const H = geometry.gapHeightMM * 1e-3;
    landLengthM = geometry.landLengthMM * 1e-3;
    crossSectionAreaM2 = W * H;

    // Parallel plate slit: gamma_app = 6*Q / (W * H^2), Rabinowitsch factor = (2n + 1) / (3n)
    apparentWallShearRatePerS = (6 * qM3PerS) / (W * H * H);
    rabinowitschFactor = (2 * n + 1) / (3 * n);
    // Force balance on slit: deltaP * W*H = tau_w * 2*W*L => deltaP = 2 * tau_w * (L / H)
    hydraulicRatioLengthToChar = (2 * landLengthM) / H;
  } else {
    assertPositive(geometry.outerDiameterMM, 'outerDiameterMM');
    assertPositive(geometry.innerDiameterMM, 'innerDiameterMM');
    assertPositive(geometry.landLengthMM, 'landLengthMM');
    if (geometry.innerDiameterMM >= geometry.outerDiameterMM) {
      throw new Error('innerDiameterMM must be strictly less than outerDiameterMM');
    }
    const Do = geometry.outerDiameterMM * 1e-3;
    const Di = geometry.innerDiameterMM * 1e-3;
    const H = 0.5 * (Do - Di); // radial gap thickness
    const Wmean = Math.PI * 0.5 * (Do + Di); // mean circumference
    landLengthM = geometry.landLengthMM * 1e-3;
    crossSectionAreaM2 = (Math.PI / 4) * (Do * Do - Di * Di);

    // Narrow-annulus unwrapped slit approximation (accurate within ~1% for Di/Do >= 0.6)
    apparentWallShearRatePerS = (6 * qM3PerS) / (Wmean * H * H);
    rabinowitschFactor = (2 * n + 1) / (3 * n);
    hydraulicRatioLengthToChar = (2 * landLengthM) / H;
  }

  const trueWallShearRatePerS = apparentWallShearRatePerS * rabinowitschFactor;
  const wallViscosityPaS = K * Math.pow(trueWallShearRatePerS, n - 1);
  const wallShearStressPa = K * Math.pow(trueWallShearRatePerS, n);

  const landPressureDropPa = wallShearStressPa * hydraulicRatioLengthToChar;
  // Bagley entrance pressure loss deltaP_ent = 2 * tau_w * e_B (capillary convention)
  const entrancePressureDropPa = 2 * wallShearStressPa * bagley;
  const totalPressureDropPa = landPressureDropPa + entrancePressureDropPa;

  const meanVelocityMPerS = qM3PerS / crossSectionAreaM2;
  const residenceTimeS = landLengthM / meanVelocityMPerS;

  // Adiabatic viscous shear heating upper bound: deltaT = deltaP / (rho * Cp)
  const adiabaticTempRiseC =
    totalPressureDropPa / (material.meltDensityKgPerM3 * material.specificHeatJPerKgK);
  const hydraulicPowerW = totalPressureDropPa * qM3PerS;

  const criticalStress = material.criticalShearStressPa;
  const shearStressRatioToCritical =
    criticalStress !== undefined && criticalStress > 0 ? wallShearStressPa / criticalStress : null;
  const sharkskinRisk = shearStressRatioToCritical !== null && shearStressRatioToCritical >= 1.0;

  return {
    shiftedConsistencyKPaSn: K,
    massFlowRateKgPerHr,
    meanVelocityMPerS,
    residenceTimeS,
    apparentWallShearRatePerS,
    rabinowitschFactor,
    trueWallShearRatePerS,
    wallViscosityPaS,
    wallShearStressPa,
    landPressureDropMPa: landPressureDropPa * 1e-6,
    entrancePressureDropMPa: entrancePressureDropPa * 1e-6,
    totalPressureDropMPa: totalPressureDropPa * 1e-6,
    adiabaticTempRiseC,
    hydraulicPowerW,
    shearStressRatioToCritical,
    sharkskinRisk,
  };
}
