/**
 * Spacecraft ADCS Reaction Wheel & Magnetorquer Momentum Management Solver
 *
 * Benchmarks AGI STK, Wertz SMAD (Chapter 11) & MATLAB Aerospace Toolbox:
 * - Orbital gravity-gradient, solar radiation pressure (SRP) & residual magnetic dipole torques
 * - Secular angular momentum accumulation over desaturation cadence
 * - Bang-bang agile eigenaxis slew torque & momentum storage sizing
 * - Reaction wheel rotor inertia, kinetic energy, peak power & magnetorquer dipole moment
 */

export interface SpacecraftReactionWheelInput {
  /** Circular Earth orbit altitude h above equatorial radius (km, e.g. 550 LEO) */
  orbitAltitudeKm: number;
  /** Minimum spacecraft principal moment of inertia I_min (kg*m^2) */
  principalInertiaMinKgM2: number;
  /** Maximum spacecraft principal moment of inertia I_max (kg*m^2) */
  principalInertiaMaxKgM2: number;
  /** Maximum off-nadir attitude deviation angle theta_lv for gravity-gradient torque (deg, default 30) */
  maxOffNadirAngleDeg?: number;
  /** Sunlit projected spacecraft surface area A_s (m^2) */
  sunlitSurfaceAreaM2: number;
  /** Average solar surface reflectance factor q (0 black .. 1 specular mirror, default 0.6) */
  surfaceReflectanceQ?: number;
  /** Center-of-solar-pressure to center-of-mass offset lever arm l_cp (m) */
  cpCgOffsetM: number;
  /** Spacecraft stray residual magnetic dipole moment D_res (A*m^2) */
  residualMagneticDipoleAm2: number;
  /** Required agile eigenaxis slew maneuver angle Delta_phi (deg) */
  slewAngleDeg: number;
  /** Required slew completion time t_slew (s) */
  slewTimeS: number;
  /** Reaction wheel maximum speed saturation limit N_max (rpm, default 6000) */
  wheelMaxRpm?: number;
  /** Engineering sizing margin factor for wheel torque & momentum (default 1.5) */
  marginFactor?: number;
  /** Number of orbits between momentum-dump desaturation cycles (default 1) */
  orbitsBetweenDesaturation?: number;
  /** Target magnetorquer momentum-dump duration t_desat (s, default 600) */
  desaturationDurationS?: number;
}

export interface SpacecraftReactionWheelResult {
  /** Circular orbital period P_orb (minutes) */
  orbitalPeriodMin: number;
  /** Equatorial minimum Earth geomagnetic flux density at orbit altitude B_eq (uT) */
  equatorialMagneticFieldUT: number;
  /** Worst-case environmental disturbance torques (mN*m) */
  gravityGradientTorqueMNm: number;
  solarRadiationTorqueMNm: number;
  magneticDisturbanceTorqueMNm: number;
  totalDisturbanceTorqueMNm: number;
  /** Secular accumulated angular momentum over desaturation cadence H_sec (N*m*s) */
  secularMomentumPerCadenceNms: number;
  /** Bang-bang agile eigenaxis slew required torque (mN*m) & peak momentum (N*m*s) */
  slewRequiredTorqueMNm: number;
  slewPeakMomentumNms: number;
  /** Governing sized reaction wheel torque (mN*m) & momentum capacity (N*m*s) including margin */
  sizedWheelTorqueMNm: number;
  sizedWheelMomentumCapacityNms: number;
  /** Required reaction wheel rotor moment of inertia J_w (kg*m^2) */
  requiredWheelInertiaKgM2: number;
  /** Peak mechanical wheel power at max torque & max speed (W) */
  peakWheelMechanicalPowerW: number;
  /** Stored rotational kinetic energy at saturation speed (J) */
  storedKineticEnergyAtMaxRpmJ: number;
  /** Required magnetorquer dipole moment to dump secular momentum in t_desat (A*m^2) */
  requiredMagnetorquerDipoleAm2: number;
}

const EARTH_MU_M3_PER_S2 = 3.986004418e14;
const EARTH_RADIUS_KM = 6378.137;
const EARTH_MAGNETIC_MOMENT_T_M3 = 7.96e15;
const SOLAR_RADIATION_PRESSURE_N_PER_M2 = 4.56e-6;

/**
 * Sizes spacecraft ADCS reaction wheels and magnetorquers for orbital disturbance rejection,
 * agile bang-bang slewing, and magnetic momentum desaturation.
 */
export function analyzeSpacecraftReactionWheel(
  input: SpacecraftReactionWheelInput
): SpacecraftReactionWheelResult {
  const {
    orbitAltitudeKm: hKm,
    principalInertiaMinKgM2: iMin,
    principalInertiaMaxKgM2: iMax,
    maxOffNadirAngleDeg = 30,
    sunlitSurfaceAreaM2: aSun,
    surfaceReflectanceQ: q = 0.6,
    cpCgOffsetM: lCp,
    residualMagneticDipoleAm2: dRes,
    slewAngleDeg,
    slewTimeS,
    wheelMaxRpm = 6000,
    marginFactor = 1.5,
    orbitsBetweenDesaturation = 1,
    desaturationDurationS = 600,
  } = input;

  if (
    hKm <= 100 ||
    iMin <= 0 ||
    iMax < iMin ||
    aSun < 0 ||
    lCp < 0 ||
    dRes < 0 ||
    slewAngleDeg <= 0 ||
    slewTimeS <= 0 ||
    wheelMaxRpm <= 0 ||
    marginFactor < 1 ||
    orbitsBetweenDesaturation <= 0 ||
    desaturationDurationS <= 0
  ) {
    throw new Error('Orbital, inertia, geometry, slew, and wheel sizing parameters must be valid');
  }
  if (q < 0 || q > 1) {
    throw new Error('Solar surface reflectance factor q must lie in [0, 1]');
  }

  const rM = (EARTH_RADIUS_KM + hKm) * 1000;
  const r3 = rM * rM * rM;
  const orbitalPeriodS = 2 * Math.PI * Math.sqrt(r3 / EARTH_MU_M3_PER_S2);
  const orbitalPeriodMin = orbitalPeriodS / 60;

  const bEqT = EARTH_MAGNETIC_MOMENT_T_M3 / r3;
  const equatorialMagneticFieldUT = bEqT * 1e6;

  // Environmental disturbance torques (N*m)
  const thetaLvRad = (maxOffNadirAngleDeg * Math.PI) / 180;
  const tGgNm =
    ((3 * EARTH_MU_M3_PER_S2) / (2 * r3)) *
    (iMax - iMin) *
    Math.abs(Math.sin(2 * thetaLvRad));
  const tSrpNm = SOLAR_RADIATION_PRESSURE_N_PER_M2 * aSun * (1 + q) * lCp;
  const tMagNm = dRes * (2 * bEqT); // polar worst-case 2*B_eq
  const tDistNm = tGgNm + tSrpNm + tMagNm;

  // Secular momentum accumulation (Wertz SMAD worst-case cyclic+secular 0.707*P_orb per orbit)
  const secularMomentumPerCadenceNms = tDistNm * orbitalPeriodS * 0.707 * orbitsBetweenDesaturation;

  // Bang-bang eigenaxis slew maneuver
  const slewRad = (slewAngleDeg * Math.PI) / 180;
  const alphaSlew = (4 * slewRad) / (slewTimeS * slewTimeS);
  const slewRequiredTorqueNm = iMax * alphaSlew;
  const slewPeakMomentumNms = iMax * ((2 * slewRad) / slewTimeS);

  const sizedWheelTorqueNm = Math.max(slewRequiredTorqueNm, tDistNm) * marginFactor;
  const sizedWheelMomentumCapacityNms =
    Math.max(secularMomentumPerCadenceNms, slewPeakMomentumNms) * marginFactor;

  const omegaMaxRadPerS = (2 * Math.PI * wheelMaxRpm) / 60;
  const requiredWheelInertiaKgM2 = sizedWheelMomentumCapacityNms / omegaMaxRadPerS;
  const peakWheelMechanicalPowerW = sizedWheelTorqueNm * omegaMaxRadPerS;
  const storedKineticEnergyAtMaxRpmJ = 0.5 * sizedWheelMomentumCapacityNms * omegaMaxRadPerS;

  // Magnetorquer sizing against conservative equatorial minimum B_eq
  const desatTorqueNm = secularMomentumPerCadenceNms / desaturationDurationS;
  const requiredMagnetorquerDipoleAm2 = desatTorqueNm / bEqT;

  return {
    orbitalPeriodMin,
    equatorialMagneticFieldUT,
    gravityGradientTorqueMNm: tGgNm * 1000,
    solarRadiationTorqueMNm: tSrpNm * 1000,
    magneticDisturbanceTorqueMNm: tMagNm * 1000,
    totalDisturbanceTorqueMNm: tDistNm * 1000,
    secularMomentumPerCadenceNms,
    slewRequiredTorqueMNm: slewRequiredTorqueNm * 1000,
    slewPeakMomentumNms,
    sizedWheelTorqueMNm: sizedWheelTorqueNm * 1000,
    sizedWheelMomentumCapacityNms,
    requiredWheelInertiaKgM2,
    peakWheelMechanicalPowerW,
    storedKineticEnergyAtMaxRpmJ,
    requiredMagnetorquerDipoleAm2,
  };
}
