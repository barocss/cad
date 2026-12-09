/**
 * Wave 37 Item 2 (#2481): Vehicle Braking Weight Transfer, Ideal Brake Balance & Stopping Distance.
 *
 * Implements Gillespie (Fundamentals of Vehicle Dynamics Ch. 3) & Limpert (Brake Design and Safety):
 *   - Static & dynamic axle normal loads with longitudinal weight transfer deltaW = W*(h/L)*(a_x/g)
 *   - Front-vs-rear wheel lockup threshold deceleration & directional stability check
 *   - Ideal brake force bias Phi_f_ideal(mu) and braking efficiency eta_b
 *   - Exact closed-form stopping distance & stopping time including aerodynamic drag + rolling resistance
 *   - Single-stop front brake rotor adiabatic temperature rise
 */

const G0 = 9.80665;

export interface VehicleBrakingInput {
  /** Total vehicle curb + payload mass m (kg, > 0). */
  readonly vehicleMassKg: number;
  /** Wheelbase L between front and rear axles (m, > 0). */
  readonly wheelbaseM: number;
  /** Longitudinal distance from front axle to CG, a (m, 0 < a < L). */
  readonly cgToFrontAxleM: number;
  /** CG height above road surface h (m, > 0). */
  readonly cgHeightM: number;
  /** Fraction of total braking force applied to front axle Phi_f in (0, 1). */
  readonly frontBrakeBias: number;
  /** Peak tire-road friction coefficient mu (0.1..1.8). */
  readonly tireRoadFrictionMu: number;
  /** Initial vehicle speed V_0 (km/h, > 0). */
  readonly initialSpeedKmh: number;
  /** Rolling resistance coefficient C_rr (default 0.012). */
  readonly rollingResistanceCoeff?: number;
  /** Aerodynamic drag area C_d * A (m^2, default 0.65). */
  readonly dragAreaCdAM2?: number;
  /** Air density (kg/m^3, default 1.225). */
  readonly airDensityKgM3?: number;
  /** Optional single front brake rotor mass (kg) for adiabatic single-stop temperature rise. */
  readonly frontRotorMassKg?: number;
  /** Brake rotor specific heat c_p (J/(kg·K), default 460 cast iron). */
  readonly rotorSpecificHeatJPerKgK?: number;
}

export interface VehicleBrakingResult {
  readonly staticFrontWeightN: number;
  readonly staticRearWeightN: number;
  readonly staticFrontWeightPct: number;
  readonly idealFrontBiasAtMu: number;
  readonly frontLockDecelG: number;
  readonly rearLockDecelG: number;
  readonly maxNoLockDecelG: number;
  readonly lockupSequence: 'front-first-stable' | 'rear-first-unstable' | 'simultaneous';
  readonly brakingEfficiencyPct: number;
  readonly dynamicWeightTransferN: number;
  readonly dynamicFrontNormalLoadN: number;
  readonly dynamicRearNormalLoadN: number;
  readonly stoppingDistanceM: number;
  readonly stoppingTimeSec: number;
  readonly totalKineticEnergyKJ: number;
  readonly frontRotorTempRiseC: number | null;
}

export function evaluateVehicleBrakingDynamics(
  input: VehicleBrakingInput,
): VehicleBrakingResult {
  const m = input.vehicleMassKg;
  const L = input.wheelbaseM;
  const a = input.cgToFrontAxleM;
  const h = input.cgHeightM;
  const phiF = input.frontBrakeBias;
  const mu = input.tireRoadFrictionMu;
  const v0Kmh = input.initialSpeedKmh;

  if (m <= 0 || L <= 0 || a <= 0 || a >= L || h <= 0) {
    throw new Error('vehicleMassKg, wheelbaseM, cgHeightM > 0 and 0 < cgToFrontAxleM < wheelbaseM required');
  }
  if (phiF <= 0 || phiF >= 1) throw new Error('frontBrakeBias must be strictly in (0, 1)');
  if (mu <= 0 || mu > 2.5) throw new Error('tireRoadFrictionMu must be in (0, 2.5]');
  if (v0Kmh <= 0) throw new Error('initialSpeedKmh must be positive');

  const crr = input.rollingResistanceCoeff ?? 0.012;
  const cda = input.dragAreaCdAM2 ?? 0.65;
  const rho = input.airDensityKgM3 ?? 1.225;
  if (crr < 0 || cda < 0 || rho <= 0) throw new Error('Invalid aero or rolling resistance parameters');

  const b = L - a;
  const W = m * G0;
  const staticFrontWeightN = W * (b / L);
  const staticRearWeightN = W * (a / L);
  const staticFrontWeightPct = (b / L) * 100;

  // Ideal front brake bias for simultaneous 4-wheel lockup at deceleration z = mu
  const idealFrontBiasAtMu = Math.min(0.99, (b + mu * h) / L);

  // Max deceleration before front lockup: Phi_f * z = mu * (b/L + (h/L)*z)
  const frontDen = phiF - mu * (h / L);
  const frontLockDecelG = frontDen > 1e-6 ? (mu * (b / L)) / frontDen : Infinity;
  // Max deceleration before rear lockup: (1 - Phi_f) * z = mu * (a/L - (h/L)*z)
  const rearLockDecelG = (mu * (a / L)) / (1 - phiF + mu * (h / L));

  const maxNoLockDecelG = Math.min(frontLockDecelG, rearLockDecelG);
  let lockupSequence: 'front-first-stable' | 'rear-first-unstable' | 'simultaneous';
  if (Math.abs(frontLockDecelG - rearLockDecelG) < 1e-4) {
    lockupSequence = 'simultaneous';
  } else if (frontLockDecelG < rearLockDecelG) {
    lockupSequence = 'front-first-stable';
  } else {
    lockupSequence = 'rear-first-unstable';
  }

  const brakingEfficiencyPct = Math.min(100, (maxNoLockDecelG / mu) * 100);
  const dynamicWeightTransferN = W * (h / L) * maxNoLockDecelG;
  const dynamicFrontNormalLoadN = staticFrontWeightN + dynamicWeightTransferN;
  const dynamicRearNormalLoadN = Math.max(0, staticRearWeightN - dynamicWeightTransferN);

  // Exact analytical stopping distance & time for dv/dt = -(A + B*v^2)
  const v0 = v0Kmh / 3.6; // m/s
  const A = maxNoLockDecelG * G0 + crr * G0;
  const B = (rho * cda) / (2 * m);

  let stoppingDistanceM: number;
  let stoppingTimeSec: number;
  if (B > 1e-12) {
    stoppingDistanceM = (1 / (2 * B)) * Math.log(1 + (B * v0 * v0) / A);
    stoppingTimeSec = (1 / Math.sqrt(A * B)) * Math.atan(v0 * Math.sqrt(B / A));
  } else {
    stoppingDistanceM = (v0 * v0) / (2 * A);
    stoppingTimeSec = v0 / A;
  }

  const totalKineticEnergyJ = 0.5 * m * v0 * v0;
  let frontRotorTempRiseC: number | null = null;
  if (input.frontRotorMassKg !== undefined) {
    if (input.frontRotorMassKg <= 0) throw new Error('frontRotorMassKg must be positive');
    const cp = input.rotorSpecificHeatJPerKgK ?? 460;
    // Each of the 2 front rotors absorbs half of the front axle's braking share
    const energyPerFrontRotorJ = 0.5 * phiF * totalKineticEnergyJ;
    frontRotorTempRiseC = energyPerFrontRotorJ / (input.frontRotorMassKg * cp);
  }

  return {
    staticFrontWeightN,
    staticRearWeightN,
    staticFrontWeightPct,
    idealFrontBiasAtMu,
    frontLockDecelG,
    rearLockDecelG,
    maxNoLockDecelG,
    lockupSequence,
    brakingEfficiencyPct,
    dynamicWeightTransferN,
    dynamicFrontNormalLoadN,
    dynamicRearNormalLoadN,
    stoppingDistanceM,
    stoppingTimeSec,
    totalKineticEnergyKJ: totalKineticEnergyJ / 1000,
    frontRotorTempRiseC,
  };
}
