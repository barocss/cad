/**
 * Automotive & EV Longitudinal Vehicle Dynamics, Gradeability & Cruise Energy Solver
 *
 * Benchmarks AVL CRUISE, GT-SUITE & Gillespie (Fundamentals of Vehicle Dynamics):
 * - Aerodynamic drag, rolling resistance, and road grade forces
 * - Drivetrain wheel tractive envelope vs tire-road adhesion limit (FWD / RWD / AWD with weight transfer)
 * - Maximum climbable grade (%), aerodynamic top speed, and time-integrated 0-100 km/h acceleration
 * - Steady-cruise road-load power, battery/shaft energy consumption (Wh/km) & range estimate
 */

export type VehicleDriveLayout = 'FWD' | 'RWD' | 'AWD';

export interface VehicleLongitudinalInput {
  /** Vehicle total test mass m (kg, curb + payload) */
  vehicleMassKg: number;
  /** Frontal aerodynamic cross-section area A_f (m^2) */
  frontalAreaM2: number;
  /** Aerodynamic drag coefficient C_d */
  dragCoefficientCd: number;
  /** Tire rolling resistance coefficient C_rr (default 0.010) */
  rollingResistanceCrr?: number;
  /** Peak powertrain output power P_max (kW) */
  peakPowerKw: number;
  /** Peak motor/engine shaft torque T_max (N*m) */
  peakShaftTorqueNm: number;
  /** Overall first/single gear ratio i_total (shaft to wheel) */
  overallGearRatio: number;
  /** Loaded rolling tire radius r_w (m, e.g. 0.34) */
  tireRadiusM: number;
  /** Driveline mechanical/inverter efficiency eta_drive (default 0.90) */
  drivelineEfficiency?: number;
  /** Driven axle configuration ('FWD', 'RWD', or 'AWD'; default 'AWD') */
  driveLayout?: VehicleDriveLayout;
  /** Static weight fraction on the front axle (default 0.52) */
  frontStaticWeightFraction?: number;
  /** Wheelbase L (m, default 2.8) and CG height h_cg (m, default 0.52) for load transfer */
  wheelbaseM?: number;
  cgHeightM?: number;
  /** Peak tire-road longitudinal friction coefficient mu (default 0.95 dry asphalt) */
  tireFrictionMu?: number;
  /** Equivalent rotational inertia mass factor delta >= 1.0 (default 1.05) */
  rotationalInertiaFactor?: number;
  /** Ambient air density rho (kg/m^3, default 1.225) */
  airDensityKgPerM3?: number;
  /** Steady cruise reference speed (km/h, default 100) */
  cruiseSpeedKph?: number;
  /** Continuous auxiliary / HVAC electrical load P_aux (kW, default 0.8) */
  auxiliaryPowerKw?: number;
  /** Optional usable battery pack energy (kWh, default 75) for EV cruise range estimate */
  usableBatteryEnergyKwh?: number;
}

export interface VehicleLongitudinalResult {
  /** Peak gear-limited wheel tractive force F_wheel,max (N) */
  peakDrivetrainTractiveForceN: number;
  /** Tire adhesion-limited launch tractive force on level ground (N) */
  levelAdhesionLimitForceN: number;
  /** True when launch acceleration is limited by tire grip rather than powertrain torque */
  isTractionLimitedAtLaunch: boolean;
  /** Maximum sustainable climbable road grade (%) & angle (deg) at low speed */
  maxClimbableGradePercent: number;
  maxClimbableGradeDeg: number;
  /** Aerodynamic/power-limited level top speed (km/h) */
  topSpeedKph: number;
  /** Simulated 0 to 100 km/h sprint time (s, null if topSpeed < 100 km/h) */
  zeroTo100KphTimeS: number | null;
  /** Peak level-ground launch acceleration (m/s^2 and g) */
  peakLaunchAccelerationMPerS2: number;
  peakLaunchAccelerationG: number;
  /** Steady-cruise breakdown at cruiseSpeedKph */
  cruiseAerodynamicDragN: number;
  cruiseRollingResistanceN: number;
  cruiseWheelPowerKw: number;
  cruiseTotalBatteryPowerKw: number;
  cruiseEnergyConsumptionWhPerKm: number;
  estimatedCruiseRangeKm: number;
}

const GRAVITY = 9.80665;

function computeAdhesionLimitForceN(
  massKg: number,
  gradeRad: number,
  driveLayout: VehicleDriveLayout,
  frontFrac: number,
  wheelbaseM: number,
  cgHeightM: number,
  mu: number
): number {
  const wN = massKg * GRAVITY;
  const wNormal = wN * Math.cos(gradeRad);
  const wGrade = wN * Math.sin(gradeRad);

  if (driveLayout === 'AWD') {
    return mu * wNormal;
  }

  // Static normal load shifted by grade + dynamic longitudinal load transfer during traction
  const hOverL = cgHeightM / wheelbaseM;
  if (driveLayout === 'RWD') {
    const rearStatic = (1 - frontFrac) * wNormal + hOverL * wGrade;
    const denom = Math.max(0.15, 1 - mu * hOverL);
    return Math.min(mu * wNormal, (mu * rearStatic) / denom);
  }

  // FWD unloads front axle under uphill grade & forward acceleration
  const frontStatic = Math.max(0, frontFrac * wNormal - hOverL * wGrade);
  const denom = 1 + mu * hOverL;
  return (mu * frontStatic) / denom;
}

/**
 * Computes longitudinal vehicle tractive envelope, maximum gradeability, top speed,
 * 0-100 km/h acceleration time, and steady-cruise energy consumption (Wh/km).
 */
export function analyzeVehicleLongitudinal(
  input: VehicleLongitudinalInput
): VehicleLongitudinalResult {
  const {
    vehicleMassKg: m,
    frontalAreaM2: af,
    dragCoefficientCd: cd,
    rollingResistanceCrr: crr = 0.01,
    peakPowerKw: pMaxKw,
    peakShaftTorqueNm: tMaxNm,
    overallGearRatio: gear,
    tireRadiusM: rw,
    drivelineEfficiency: eta = 0.9,
    driveLayout = 'AWD',
    frontStaticWeightFraction: frontFrac = 0.52,
    wheelbaseM: L = 2.8,
    cgHeightM: hCg = 0.52,
    tireFrictionMu: mu = 0.95,
    rotationalInertiaFactor: delta = 1.05,
    airDensityKgPerM3: rho = 1.225,
    cruiseSpeedKph = 100,
    auxiliaryPowerKw: pAuxKw = 0.8,
    usableBatteryEnergyKwh: eBatKwh = 75,
  } = input;

  if (
    m <= 0 ||
    af <= 0 ||
    cd <= 0 ||
    crr < 0 ||
    pMaxKw <= 0 ||
    tMaxNm <= 0 ||
    gear <= 0 ||
    rw <= 0 ||
    eta <= 0 ||
    eta > 1 ||
    frontFrac <= 0 ||
    frontFrac >= 1 ||
    L <= 0 ||
    hCg < 0 ||
    mu <= 0 ||
    delta < 1 ||
    rho <= 0 ||
    cruiseSpeedKph <= 0 ||
    pAuxKw < 0 ||
    eBatKwh <= 0
  ) {
    throw new Error('Vehicle mass, aerodynamics, powertrain, tire, and battery parameters must be valid');
  }

  const pWheelMaxW = pMaxKw * 1000 * eta;
  const peakDrivetrainTractiveForceN = (tMaxNm * gear * eta) / rw;
  const levelAdhesionLimitForceN = computeAdhesionLimitForceN(
    m,
    0,
    driveLayout,
    frontFrac,
    L,
    hCg,
    mu
  );
  const isTractionLimitedAtLaunch = peakDrivetrainTractiveForceN > levelAdhesionLimitForceN;

  // Low-speed launch net force & peak acceleration on level road
  const fLaunchLevel = Math.min(peakDrivetrainTractiveForceN, levelAdhesionLimitForceN);
  const fRollLevel = crr * m * GRAVITY;
  const peakLaunchAccelerationMPerS2 = Math.max(0, (fLaunchLevel - fRollLevel) / (m * delta));
  const peakLaunchAccelerationG = peakLaunchAccelerationMPerS2 / GRAVITY;

  // Maximum climbable grade angle via bisection on [0, 80 deg]
  let loTheta = 0;
  let hiTheta = (80 * Math.PI) / 180;
  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (loTheta + hiTheta);
    const fAdh = computeAdhesionLimitForceN(m, mid, driveLayout, frontFrac, L, hCg, mu);
    const fAvail = Math.min(peakDrivetrainTractiveForceN, fAdh);
    const fReq = m * GRAVITY * (Math.sin(mid) + crr * Math.cos(mid));
    if (fAvail >= fReq) {
      loTheta = mid;
    } else {
      hiTheta = mid;
    }
  }
  const maxClimbableGradeDeg = (loTheta * 180) / Math.PI;
  const maxClimbableGradePercent = Math.tan(loTheta) * 100;

  // Top speed on level ground: solve F_trac(v) = F_aero(v) + F_roll via bisection
  const tractiveForceAtSpeed = (vMps: number): number => {
    const fPower = vMps > 0.1 ? pWheelMaxW / vMps : peakDrivetrainTractiveForceN;
    return Math.min(peakDrivetrainTractiveForceN, fPower, levelAdhesionLimitForceN);
  };
  let loV = 0.1;
  let hiV = 180; // 648 km/h upper bound
  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (loV + hiV);
    const fRes = 0.5 * rho * cd * af * mid * mid + fRollLevel;
    if (tractiveForceAtSpeed(mid) >= fRes) {
      loV = mid;
    } else {
      hiV = mid;
    }
  }
  const topSpeedMps = 0.5 * (loV + hiV);
  const topSpeedKph = topSpeedMps * 3.6;

  // 0-100 km/h sprint time via RK4 integration (dt = 0.02 s)
  const vTarget100 = 100 / 3.6;
  let zeroTo100KphTimeS: number | null = null;
  if (topSpeedMps > vTarget100 + 0.05) {
    const accel = (v: number): number => {
      const fRes = 0.5 * rho * cd * af * v * v + fRollLevel;
      return Math.max(0, (tractiveForceAtSpeed(v) - fRes) / (m * delta));
    };
    let v = 0;
    let t = 0;
    const dt = 0.02;
    while (v < vTarget100 && t < 120) {
      const k1 = accel(v);
      const k2 = accel(v + 0.5 * dt * k1);
      const k3 = accel(v + 0.5 * dt * k2);
      const k4 = accel(v + dt * k3);
      const dv = (dt / 6) * (k1 + 2 * k2 + 2 * k3 + k4);
      if (dv <= 1e-9) break;
      if (v + dv >= vTarget100) {
        t += dt * ((vTarget100 - v) / dv);
        v = vTarget100;
        break;
      }
      v += dv;
      t += dt;
    }
    if (v >= vTarget100 - 1e-6) zeroTo100KphTimeS = t;
  }

  // Steady-cruise energy & range at cruiseSpeedKph
  const vCruise = cruiseSpeedKph / 3.6;
  const cruiseAerodynamicDragN = 0.5 * rho * cd * af * vCruise * vCruise;
  const cruiseRollingResistanceN = fRollLevel;
  const cruiseWheelPowerKw = ((cruiseAerodynamicDragN + cruiseRollingResistanceN) * vCruise) / 1000;
  const cruiseTotalBatteryPowerKw = cruiseWheelPowerKw / eta + pAuxKw;
  const cruiseEnergyConsumptionWhPerKm = (cruiseTotalBatteryPowerKw * 1000) / cruiseSpeedKph;
  const estimatedCruiseRangeKm = (eBatKwh * 1000) / cruiseEnergyConsumptionWhPerKm;

  return {
    peakDrivetrainTractiveForceN,
    levelAdhesionLimitForceN,
    isTractionLimitedAtLaunch,
    maxClimbableGradePercent,
    maxClimbableGradeDeg,
    topSpeedKph,
    zeroTo100KphTimeS,
    peakLaunchAccelerationMPerS2,
    peakLaunchAccelerationG,
    cruiseAerodynamicDragN,
    cruiseRollingResistanceN,
    cruiseWheelPowerKw,
    cruiseTotalBatteryPowerKw,
    cruiseEnergyConsumptionWhPerKm,
    estimatedCruiseRangeKm,
  };
}
