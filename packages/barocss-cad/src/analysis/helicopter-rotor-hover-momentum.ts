/**
 * Rotorcraft & eVTOL Hover Momentum-Blade-Element & Ground Effect Analyzer.
 *
 * Benchmarks CAMRAD II / NDARC / Leishman (Principles of Helicopter Aerodynamics):
 *  - ISA atmospheric air density vs density altitude
 *  - Rotor disk loading DL, solidity sigma, thrust coefficient CT & ideal induced velocity vh
 *  - Induced + blade-profile Out-of-Ground-Effect (OGE) hover power & Figure of Merit FM
 *  - Cheeseman-Bennett (1955) In-Ground-Effect (IGE) power reduction & power loading
 */

export interface RotorHoverInput {
  /** Total aircraft gross mass M (kg). */
  grossMassKg: number;
  /** Number of lifting main rotors N_r (default 1 for helicopter; e.g., 4-8 for eVTOL). */
  rotorCount?: number;
  /** Single rotor diameter D (m). */
  rotorDiameterM: number;
  /** Number of blades per rotor N_b (default 4). */
  bladesPerRotor?: number;
  /** Mean blade chord c (m). */
  bladeChordM: number;
  /** Blade tip speed V_tip = Omega * R (m/s, typically 160 - 220). */
  tipSpeedMPerS: number;
  /** Hover density altitude h_alt (m ISA, default 0 sea level). */
  altitudeM?: number;
  /** Induced power correction factor kappa for non-uniform inflow & tip loss (default 1.15). */
  inducedPowerFactorKappa?: number;
  /** Mean blade section profile drag coefficient Cd0 (default 0.011). */
  profileDragCd0?: number;
  /** Rotor height above ground z_AGL (m; omit or Infinity for OGE). */
  heightAboveGroundM?: number;
}

export interface RotorHoverResult {
  /** ISA air density rho at altitudeM (kg/m^3). */
  airDensityKgM3: number;
  /** Total hover thrust T = M * g (N). */
  totalThrustN: number;
  /** Single rotor swept disk area A (m^2). */
  singleRotorAreaM2: number;
  /** Rotor disk loading DL = T / (N_r * A) (N/m^2). */
  diskLoadingNPerM2: number;
  /** Rotor solidity sigma = N_b * c / (pi * R). */
  rotorSolidity: number;
  /** Rotor thrust coefficient C_T = T_1 / (rho * A * V_tip^2). */
  thrustCoefficientCt: number;
  /** Ideal momentum-theory hover induced velocity v_h (m/s). */
  idealInducedVelocityMPerS: number;
  /** Rotor rotational speed (rpm). */
  rotorSpeedRpm: number;
  /** Ideal actuator-disk minimum hover power P_ideal (kW). */
  idealHoverPowerKW: number;
  /** Actual OGE induced power P_i = kappa * P_ideal (kW). */
  inducedPowerOgeKW: number;
  /** Total blade profile drag power P_0 (kW). */
  profilePowerKW: number;
  /** Total Out-of-Ground-Effect (OGE) rotor shaft power (kW). */
  totalPowerOgeKW: number;
  /** Hover Figure of Merit FM = P_ideal / P_OGE (dimensionless, < 1). */
  figureOfMerit: number;
  /** Hover power loading T / P_OGE (N/kW). */
  powerLoadingNPerKW: number;
  /** Cheeseman-Bennett IGE induced power factor (1.0 in OGE; < 1.0 near ground). */
  igeInducedFactor: number;
  /** Total In-Ground-Effect (IGE) rotor shaft power (kW). */
  totalPowerIgeKW: number;
}

const GRAVITY_M_PER_S2 = 9.80665;
const ISA_SEA_LEVEL_DENSITY = 1.225; // kg/m^3

/**
 * Computes International Standard Atmosphere (ISA) troposphere air density
 * rho(h) (kg/m^3) for geometric altitude h in [0, 11000] m.
 */
export function computeIsaAirDensityKgM3(altitudeM: number): number {
  if (altitudeM < -500 || altitudeM > 11000) {
    throw new Error('altitudeM must be within troposphere range [-500, 11000] m.');
  }
  return ISA_SEA_LEVEL_DENSITY * Math.pow(1 - 2.25577e-5 * altitudeM, 4.25588);
}

/**
 * Analyzes helicopter or multi-rotor eVTOL hover performance using momentum +
 * blade-element profile power theory and Cheeseman-Bennett ground effect.
 */
export function analyzeRotorHoverMomentum(
  input: RotorHoverInput,
): RotorHoverResult {
  const rotorCount = input.rotorCount ?? 1;
  const bladesPerRotor = input.bladesPerRotor ?? 4;
  const altitudeM = input.altitudeM ?? 0;
  const kappa = input.inducedPowerFactorKappa ?? 1.15;
  const cd0 = input.profileDragCd0 ?? 0.011;

  if (
    input.grossMassKg <= 0 ||
    !Number.isInteger(rotorCount) ||
    rotorCount < 1 ||
    input.rotorDiameterM <= 0 ||
    !Number.isInteger(bladesPerRotor) ||
    bladesPerRotor < 2 ||
    input.bladeChordM <= 0 ||
    input.tipSpeedMPerS <= 0 ||
    kappa < 1.0 ||
    cd0 <= 0
  ) {
    throw new Error('All mass, rotor geometry, tip speed, and aerodynamic parameters must be valid positive values.');
  }

  const airDensityKgM3 = computeIsaAirDensityKgM3(altitudeM);
  const radiusM = input.rotorDiameterM / 2;
  const singleRotorAreaM2 = Math.PI * radiusM * radiusM;
  const totalThrustN = input.grossMassKg * GRAVITY_M_PER_S2;
  const thrustPerRotorN = totalThrustN / rotorCount;

  const diskLoadingNPerM2 = thrustPerRotorN / singleRotorAreaM2;
  const rotorSolidity = (bladesPerRotor * input.bladeChordM) / (Math.PI * radiusM);
  const thrustCoefficientCt =
    thrustPerRotorN /
    (airDensityKgM3 * singleRotorAreaM2 * input.tipSpeedMPerS * input.tipSpeedMPerS);

  const idealInducedVelocityMPerS = Math.sqrt(
    thrustPerRotorN / (2 * airDensityKgM3 * singleRotorAreaM2),
  );
  const rotorSpeedRpm = (input.tipSpeedMPerS / (2 * Math.PI * radiusM)) * 60;

  const idealHoverPowerKW = (rotorCount * thrustPerRotorN * idealInducedVelocityMPerS) / 1000;
  const inducedPowerOgeKW = kappa * idealHoverPowerKW;
  const profilePowerKW =
    (rotorCount *
      0.125 *
      airDensityKgM3 *
      singleRotorAreaM2 *
      rotorSolidity *
      cd0 *
      input.tipSpeedMPerS ** 3) /
    1000;

  const totalPowerOgeKW = inducedPowerOgeKW + profilePowerKW;
  const figureOfMerit = idealHoverPowerKW / totalPowerOgeKW;
  const powerLoadingNPerKW = totalThrustN / totalPowerOgeKW;

  // Cheeseman & Bennett (1955) IGE induced power reduction
  let igeInducedFactor = 1.0;
  if (
    input.heightAboveGroundM !== undefined &&
    Number.isFinite(input.heightAboveGroundM)
  ) {
    if (input.heightAboveGroundM <= 0) {
      throw new Error('heightAboveGroundM must be positive.');
    }
    const zOverR = Math.max(0.5, input.heightAboveGroundM / radiusM);
    igeInducedFactor = Math.max(0.55, 1 - 1 / (16 * zOverR * zOverR));
  }
  const totalPowerIgeKW = inducedPowerOgeKW * igeInducedFactor + profilePowerKW;

  return {
    airDensityKgM3,
    totalThrustN,
    singleRotorAreaM2,
    diskLoadingNPerM2,
    rotorSolidity,
    thrustCoefficientCt,
    idealInducedVelocityMPerS,
    rotorSpeedRpm,
    idealHoverPowerKW,
    inducedPowerOgeKW,
    profilePowerKW,
    totalPowerOgeKW,
    figureOfMerit,
    powerLoadingNPerKW,
    igeInducedFactor,
    totalPowerIgeKW,
  };
}
