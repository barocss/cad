// #2386 Wave 22 Item 4: Hydrostatic Externally Pressurized Thrust Pad Bearing Sizing (Rowe / Raimondi-Boyd)
import {
  assertAllFiniteFields,
  assertEnumValue,
  assertFiniteRange,
  assertNonNegative,
  assertPositive,
} from '../internal/validation.js';

export type HydrostaticCompensatorType = 'capillary' | 'orifice' | 'constant-flow';

export interface HydrostaticThrustBearingInput {
  /** Outer circular pad radius R_o in meters. */
  readonly outerRadiusM: number;
  /** Inner recessed pocket radius R_i in meters (< outerRadiusM). */
  readonly recessRadiusM: number;
  /** Design oil film thickness h in meters (typically 15e-6 to 80e-6 m). */
  readonly filmThicknessM: number;
  /** Pump supply pressure P_s in Pa. */
  readonly supplyPressurePa: number;
  /** Design recess-to-supply pressure ratio beta = P_r / P_s in (0, 1) (default 0.5 capillary, 0.67 orifice). */
  readonly pressureRatioBeta?: number;
  /** Oil dynamic viscosity mu in Pa*s (e.g. 0.03 Pa*s ISO VG 32 at 45 C). */
  readonly viscosityPaS: number;
  /** Shaft rotational speed in RPM (default 0 for stationary ways). */
  readonly speedRpm?: number;
  /** Flow restrictor / compensator type (default 'capillary'). */
  readonly compensator?: HydrostaticCompensatorType;
  /** Oil density in kg/m^3 for orifice sizing & thermal rise (default 870 kg/m^3). */
  readonly oilDensityKgM3?: number;
  /** Oil specific heat capacity in J/(kg*K) (default 1950 J/(kg*K)). */
  readonly oilSpecificHeatJKgK?: number;
  /** Orifice discharge coefficient C_d (default 0.62). */
  readonly orificeDischargeCoeff?: number;
  /** Capillary length-to-diameter ratio L_c / d_c for laminar tube sizing (default 50). */
  readonly capillaryLoverD?: number;
}

export interface HydrostaticThrustBearingResult {
  readonly compensator: HydrostaticCompensatorType;
  readonly pressureRatioBeta: number;
  readonly recessPressurePa: number;
  readonly effectiveAreaM2: number;
  readonly loadCapacityN: number;
  readonly oilFlowRateM3s: number;
  readonly oilFlowRateLpm: number;
  readonly filmStiffnessNPerM: number;
  readonly filmStiffnessNPerUm: number;
  readonly pumpingPowerW: number;
  readonly viscousFrictionPowerW: number;
  readonly totalPowerLossW: number;
  readonly powerRatioHfOverHp: number;
  readonly optimalThermalBand: boolean;
  readonly oilTempRiseC: number;
  readonly requiredCapillaryDiameterMm: number | null;
  readonly requiredOrificeDiameterMm: number | null;
}

/**
 * Sizes a circular recessed hydrostatic thrust pad bearing (Rowe / Raimondi-Boyd):
 * effective load area, load capacity, laminar radial oil flow, capillary/orifice/constant-flow
 * film stiffness, pumping vs viscous shear power optimization, oil temperature rise, and
 * restrictor geometry sizing.
 */
export function analyzeHydrostaticThrustBearing(
  input: HydrostaticThrustBearingInput,
): HydrostaticThrustBearingResult {
  assertAllFiniteFields(input, 'analyzeHydrostaticThrustBearing');
  const ro = input.outerRadiusM;
  const ri = input.recessRadiusM;
  const h = input.filmThicknessM;
  const ps = input.supplyPressurePa;
  const mu = input.viscosityPaS;

  assertPositive(ri, 'recessRadiusM');
  assertPositive(ro, 'outerRadiusM');
  if (ro <= ri) {
    throw new RangeError('Require outerRadiusM > recessRadiusM > 0.');
  }
  assertPositive(h, 'filmThicknessM');
  assertPositive(ps, 'supplyPressurePa');
  assertPositive(mu, 'viscosityPaS');

  const compensator = assertEnumValue<HydrostaticCompensatorType>(
    input.compensator ?? 'capillary',
    ['capillary', 'orifice', 'constant-flow'],
    'compensator',
  );
  const defaultBeta = compensator === 'orifice' ? 2 / 3 : 0.5;
  const beta = assertFiniteRange(input.pressureRatioBeta ?? defaultBeta, 'pressureRatioBeta', 0, 1, {
    minExclusive: true,
    maxExclusive: true,
  });

  const speedRpm = assertNonNegative(input.speedRpm ?? 0, 'speedRpm');
  const rho = input.oilDensityKgM3 ?? 870;
  const cp = input.oilSpecificHeatJKgK ?? 1950;
  const cd = input.orificeDischargeCoeff ?? 0.62;
  const capLoverD = input.capillaryLoverD ?? 50;
  assertPositive(rho, 'oilDensityKgM3');
  assertPositive(cp, 'oilSpecificHeatJKgK');
  assertPositive(cd, 'orificeDischargeCoeff');
  assertPositive(capLoverD, 'capillaryLoverD');

  const lnRatio = Math.log(ro / ri);
  const recessPressurePa = beta * ps;

  // Exact circular step-pad effective area: A_eff = pi * (R_o^2 - R_i^2) / (2 * ln(R_o / R_i))
  const effectiveAreaM2 = (Math.PI * (ro * ro - ri * ri)) / (2 * lnRatio);
  const loadCapacityN = recessPressurePa * effectiveAreaM2;

  // Exact radial Poiseuille flow: Q = pi * h^3 * P_r / (6 * mu * ln(R_o / R_i))
  const oilFlowRateM3s = (Math.PI * h * h * h * recessPressurePa) / (6 * mu * lnRatio);
  const oilFlowRateLpm = oilFlowRateM3s * 60_000;

  // Exact analytical static film stiffness k_h = -dW/dh
  let filmStiffnessNPerM: number;
  if (compensator === 'capillary') {
    filmStiffnessNPerM = ((3 * loadCapacityN) / h) * (1 - beta);
  } else if (compensator === 'orifice') {
    filmStiffnessNPerM = ((3 * loadCapacityN) / h) * ((2 * (1 - beta)) / (2 - beta));
  } else {
    filmStiffnessNPerM = (3 * loadCapacityN) / h;
  }

  const pumpingPowerW = ps * oilFlowRateM3s;
  const omega = (2 * Math.PI * speedRpm) / 60;
  // Viscous friction power over annular land: H_f = pi * mu * omega^2 * (R_o^4 - R_i^4) / (2 * h)
  const viscousFrictionPowerW =
    (Math.PI * mu * omega * omega * (Math.pow(ro, 4) - Math.pow(ri, 4))) / (2 * h);
  const totalPowerLossW = pumpingPowerW + viscousFrictionPowerW;
  const powerRatioHfOverHp = pumpingPowerW > 0 ? viscousFrictionPowerW / pumpingPowerW : 0;
  // Rowe thermal optimization criterion: 1 <= H_f / H_p <= 3 (minimizes total power)
  const optimalThermalBand = powerRatioHfOverHp >= 1.0 && powerRatioHfOverHp <= 3.0;

  const oilTempRiseC = oilFlowRateM3s > 0 ? totalPowerLossW / (rho * cp * oilFlowRateM3s) : 0;

  // Restrictor sizing for deltaP = P_s * (1 - beta)
  const deltaP = ps * (1 - beta);
  let requiredCapillaryDiameterMm: number | null = null;
  let requiredOrificeDiameterMm: number | null = null;

  if (compensator === 'capillary') {
    // Hagen-Poiseuille: Q = pi * d_c^4 * deltaP / (128 * mu * L_c) with L_c = capLoverD * d_c
    // => d_c^3 = 128 * mu * capLoverD * Q / (pi * deltaP)
    const dcM = Math.cbrt((128 * mu * capLoverD * oilFlowRateM3s) / (Math.PI * deltaP));
    requiredCapillaryDiameterMm = dcM * 1000;
  } else if (compensator === 'orifice') {
    // Q = C_d * (pi * d_o^2 / 4) * sqrt(2 * deltaP / rho)
    const areaOrifice = oilFlowRateM3s / (cd * Math.sqrt((2 * deltaP) / rho));
    requiredOrificeDiameterMm = Math.sqrt((4 * areaOrifice) / Math.PI) * 1000;
  }

  return {
    compensator,
    pressureRatioBeta: beta,
    recessPressurePa,
    effectiveAreaM2,
    loadCapacityN,
    oilFlowRateM3s,
    oilFlowRateLpm,
    filmStiffnessNPerM,
    filmStiffnessNPerUm: filmStiffnessNPerM * 1e-6,
    pumpingPowerW,
    viscousFrictionPowerW,
    totalPowerLossW,
    powerRatioHfOverHp,
    optimalThermalBand,
    oilTempRiseC,
    requiredCapillaryDiameterMm,
    requiredOrificeDiameterMm,
  };
}
