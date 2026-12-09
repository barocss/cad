/**
 * Fixed-Wing Aircraft Performance — Drag Polar, Breguet Range/Endurance, Climb & Takeoff Roll
 *
 * Benchmarks aerospace conceptual sizing CAE suites (OpenVSP, Pacelab APD, Raymer Aircraft
 * Design, Anderson Aircraft Performance) with classical flight-mechanics analytical equations:
 *  - Parabolic drag polar C_D = C_D0 + C_L^2 / (pi * AR * e) and max aerodynamic L/D_max
 *  - Best-endurance (min power) and best-range (Carson / min drag) true airspeeds
 *  - Jet Breguet Range & Endurance (TSFC) and Propeller Breguet Range & Endurance (BSFC + eta_p)
 *  - Excess-thrust / excess-power Rate of Climb (RC) and climb angle gamma
 *  - Ground takeoff roll distance S_G including aerodynamic lift/drag & rolling friction mu_r
 */

export type PropulsionKind = 'turbofan-jet' | 'propeller';

export interface AircraftPerformanceInput {
  readonly propulsion: PropulsionKind;
  /** Wing reference area S (m^2). */
  readonly wingAreaM2: number;
  /** Wing aspect ratio AR = b^2 / S. */
  readonly aspectRatio: number;
  /** Oswald span efficiency factor e (typically 0.75 - 0.88). */
  readonly oswaldEfficiency: number;
  /** Zero-lift parasite drag coefficient C_D0 (typically 0.018 - 0.032). */
  readonly zeroLiftDragCD0: number;
  /** Maximum takeoff weight MTOW (kg). */
  readonly takeoffMassKg: number;
  /** Usable cruise fuel mass (kg, < takeoffMassKg). */
  readonly cruiseFuelMassKg: number;
  /** Cruise true airspeed V_cruise (m/s). */
  readonly cruiseSpeedMPerS: number;
  /** Cruise air density rho_cruise (kg/m^3; e.g. 0.38 at 10.7 km, 0.90 at 3 km). */
  readonly cruiseAirDensityKgPerM3: number;
  /**
   * Propulsion fuel consumption:
   *  - turbofan-jet: TSFC c_t in (kg fuel / s) / N thrust (typical 1.4e-5 - 2.2e-5 kg/(N*s))
   *  - propeller: BSFC c_p in (kg fuel / s) / W shaft power (typical 6.5e-8 - 8.5e-8 kg/(W*s))
   */
  readonly specificFuelConsumptionSI: number;
  /** Propeller aerodynamic efficiency eta_p (used for 'propeller', defaults to 0.82). */
  readonly propellerEfficiency?: number;
  /** Available takeoff / climb static thrust (N, for jet) OR shaft power (W, for propeller). */
  readonly maxTakeoffThrustOrPowerSI: number;
  /** Maximum takeoff flap lift coefficient C_Lmax (for stall & takeoff roll, defaults to 1.8). */
  readonly maxLiftCoeffCLMax?: number;
  /** Runway rolling friction coefficient mu_r (defaults to 0.025 dry asphalt). */
  readonly runwayRollingFriction?: number;
  /** Sea-level air density rho_0 (kg/m^3, defaults to 1.225). */
  readonly seaLevelDensityKgPerM3?: number;
}

export interface AircraftPerformanceResult {
  readonly inducedDragFactorK: number;
  readonly maxLiftToDragRatio: number;
  readonly clAtMaxLD: number;
  readonly wingLoadingNPerM2: number;
  readonly cruiseCL: number;
  readonly cruiseCD: number;
  readonly cruiseLiftToDrag: number;
  readonly cruiseDragN: number;
  readonly minDragSpeedAtCruiseMPerS: number;
  readonly minPowerSpeedAtCruiseMPerS: number;
  /** Breguet cruise range (km). */
  readonly breguetRangeKm: number;
  /** Breguet maximum loiter endurance (hours). */
  readonly breguetEnduranceHr: number;
  /** Sea-level stall speed at MTOW (m/s). */
  readonly seaLevelStallSpeedMPerS: number;
  /** Sea-level rate of climb at MTOW & best-climb speed (m/s). */
  readonly seaLevelRateOfClimbMPerS: number;
  /** Estimated ground takeoff roll distance S_G (m) at sea level. */
  readonly takeoffGroundRollM: number;
}

const G0 = 9.80665;

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Evaluates fixed-wing aircraft parabolic drag polar, Breguet range & endurance,
 * sea-level rate of climb, stall speed, and takeoff ground roll distance.
 */
export function analyzeAircraftPerformance(
  input: AircraftPerformanceInput,
): AircraftPerformanceResult {
  assertPositive(input.wingAreaM2, 'wingAreaM2');
  assertPositive(input.aspectRatio, 'aspectRatio');
  assertPositive(input.oswaldEfficiency, 'oswaldEfficiency');
  assertPositive(input.zeroLiftDragCD0, 'zeroLiftDragCD0');
  assertPositive(input.takeoffMassKg, 'takeoffMassKg');
  assertPositive(input.cruiseFuelMassKg, 'cruiseFuelMassKg');
  if (input.cruiseFuelMassKg >= input.takeoffMassKg * 0.75) {
    throw new Error('cruiseFuelMassKg must be less than 75% of takeoffMassKg');
  }
  assertPositive(input.cruiseSpeedMPerS, 'cruiseSpeedMPerS');
  assertPositive(input.cruiseAirDensityKgPerM3, 'cruiseAirDensityKgPerM3');
  assertPositive(input.specificFuelConsumptionSI, 'specificFuelConsumptionSI');
  assertPositive(input.maxTakeoffThrustOrPowerSI, 'maxTakeoffThrustOrPowerSI');

  const etaP = input.propellerEfficiency ?? 0.82;
  const clMax = input.maxLiftCoeffCLMax ?? 1.8;
  const muR = input.runwayRollingFriction ?? 0.025;
  const rho0 = input.seaLevelDensityKgPerM3 ?? 1.225;
  if (etaP <= 0 || etaP > 1) throw new Error('propellerEfficiency must be in (0, 1]');
  assertPositive(clMax, 'maxLiftCoeffCLMax');

  const S = input.wingAreaM2;
  const k = 1 / (Math.PI * input.aspectRatio * input.oswaldEfficiency);
  const clAtMaxLD = Math.sqrt(input.zeroLiftDragCD0 / k);
  const maxLiftToDragRatio = 1 / (2 * Math.sqrt(input.zeroLiftDragCD0 * k));

  const wInitialN = input.takeoffMassKg * G0;
  const wFinalN = (input.takeoffMassKg - input.cruiseFuelMassKg) * G0;
  const wMidCruiseN = 0.5 * (wInitialN + wFinalN);
  const wingLoadingNPerM2 = wInitialN / S;

  // Cruise aerodynamic state at mid-cruise weight
  const qCruise = 0.5 * input.cruiseAirDensityKgPerM3 * input.cruiseSpeedMPerS * input.cruiseSpeedMPerS;
  const cruiseCL = wMidCruiseN / (qCruise * S);
  const cruiseCD = input.zeroLiftDragCD0 + k * cruiseCL * cruiseCL;
  const cruiseLiftToDrag = cruiseCL / cruiseCD;
  const cruiseDragN = qCruise * S * cruiseCD;

  // Characteristic speeds at mid-cruise altitude:
  // V_md (min drag, CL = clAtMaxLD) and V_mp (min power, CL = sqrt(3) * clAtMaxLD)
  const minDragSpeedAtCruiseMPerS = Math.sqrt(
    (2 * wMidCruiseN) / (input.cruiseAirDensityKgPerM3 * S * clAtMaxLD),
  );
  const minPowerSpeedAtCruiseMPerS = minDragSpeedAtCruiseMPerS / Math.pow(3, 0.25);

  const lnWeightRatio = Math.log(wInitialN / wFinalN);
  let breguetRangeM: number;
  let breguetEnduranceS: number;

  if (input.propulsion === 'turbofan-jet') {
    // Jet Breguet Range: R = (V / (g * c_t)) * (L/D) * ln(W0 / W1)
    // Jet Breguet Endurance: E = (1 / (g * c_t)) * (L/D)_max * ln(W0 / W1)
    breguetRangeM =
      (input.cruiseSpeedMPerS / (G0 * input.specificFuelConsumptionSI)) *
      cruiseLiftToDrag *
      lnWeightRatio;
    breguetEnduranceS =
      (1 / (G0 * input.specificFuelConsumptionSI)) * maxLiftToDragRatio * lnWeightRatio;
  } else {
    // Propeller Breguet Range: R = (eta_p / (g * c_p)) * (L/D) * ln(W0 / W1)
    // Propeller Breguet Endurance (at V_mp, CL^(3/2)/CD max):
    const clMp = Math.sqrt(3) * clAtMaxLD;
    const cdMp = input.zeroLiftDragCD0 + k * clMp * clMp;
    const cl32OverCd = Math.pow(clMp, 1.5) / cdMp;
    breguetRangeM =
      (etaP / (G0 * input.specificFuelConsumptionSI)) * cruiseLiftToDrag * lnWeightRatio;
    // Exact closed-form propeller Breguet endurance:
    // E = (eta_p / (g * c_p)) * (CL^1.5 / CD) * sqrt(2*rho*S) * (1/sqrt(W1) - 1/sqrt(W0))
    breguetEnduranceS =
      (etaP / (G0 * input.specificFuelConsumptionSI)) *
      cl32OverCd *
      Math.sqrt(2 * input.cruiseAirDensityKgPerM3 * S) *
      (1 / Math.sqrt(wFinalN) - 1 / Math.sqrt(wInitialN));
  }

  // Sea-level stall speed V_s = sqrt(2 * W0 / (rho0 * S * CL_max))
  const seaLevelStallSpeedMPerS = Math.sqrt((2 * wInitialN) / (rho0 * S * clMax));

  // Sea-level Rate of Climb RC = (P_avail - P_req) / W0 evaluated at V_climb = 1.3 * V_s (or V_md_sl)
  const vClimbSL = Math.max(
    1.3 * seaLevelStallSpeedMPerS,
    Math.sqrt((2 * wInitialN) / (rho0 * S * clAtMaxLD)),
  );
  const qClimb = 0.5 * rho0 * vClimbSL * vClimbSL;
  const clClimb = wInitialN / (qClimb * S);
  const dragClimb = qClimb * S * (input.zeroLiftDragCD0 + k * clClimb * clClimb);
  const pAvailClimbW =
    input.propulsion === 'turbofan-jet'
      ? input.maxTakeoffThrustOrPowerSI * vClimbSL
      : etaP * input.maxTakeoffThrustOrPowerSI;
  const seaLevelRateOfClimbMPerS = Math.max(0, (pAvailClimbW - dragClimb * vClimbSL) / wInitialN);

  // Ground takeoff roll S_G = V_LO^2 / (2 * a_avg) evaluated at 0.7 * V_LO (Raymer / Anderson)
  const vLiftOff = 1.15 * seaLevelStallSpeedMPerS;
  const vAvgRoll = 0.7 * vLiftOff;
  const qAvg = 0.5 * rho0 * vAvgRoll * vAvgRoll;
  const clGround = 0.4; // typical ground roll attitude C_L
  const cdGround = input.zeroLiftDragCD0 + 0.015 + k * clGround * clGround;
  const liftAvg = qAvg * S * clGround;
  const dragAvg = qAvg * S * cdGround;
  // During low-speed ground roll, propeller efficiency is ~55% of cruise eta_p (Raymer)
  const thrustAvgN =
    input.propulsion === 'turbofan-jet'
      ? 0.92 * input.maxTakeoffThrustOrPowerSI
      : (0.55 * etaP * input.maxTakeoffThrustOrPowerSI) / Math.max(15, vAvgRoll);
  const netForceAvgN = Math.max(0.05 * wInitialN, thrustAvgN - dragAvg - muR * Math.max(0, wInitialN - liftAvg));
  const accelAvg = netForceAvgN / input.takeoffMassKg;
  const takeoffGroundRollM = (vLiftOff * vLiftOff) / (2 * accelAvg);

  return {
    inducedDragFactorK: k,
    maxLiftToDragRatio,
    clAtMaxLD,
    wingLoadingNPerM2,
    cruiseCL,
    cruiseCD,
    cruiseLiftToDrag,
    cruiseDragN,
    minDragSpeedAtCruiseMPerS,
    minPowerSpeedAtCruiseMPerS,
    breguetRangeKm: breguetRangeM / 1000,
    breguetEnduranceHr: breguetEnduranceS / 3600,
    seaLevelStallSpeedMPerS,
    seaLevelRateOfClimbMPerS,
    takeoffGroundRollM,
  };
}
