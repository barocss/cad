/**
 * Wind Farm Wake Velocity Deficit, Multi-Turbine Superposition & Array AEP
 *
 * Benchmarks commercial wind-energy engineering CAE suites (WindPRO, WAsP,
 * OpenWind, NREL FLORIS, IEC 61400-15) for utility-scale wind farm arrays:
 *  - Jensen-Park (1983/Katic 1986) linear top-hat wake expansion model
 *  - Bastankhah-Porté-Agel (2014) Gaussian wake velocity-deficit profile
 *  - Exact partial-rotor circular overlap area between upstream wake & downstream rotor
 *  - Root-sum-square (Katic quadratic) multi-wake superposition across 2D farm layouts
 *  - Turbine power curve integration, array wake efficiency, and Annual Energy Production (GWh/yr)
 */

export type WindWakeModelKind = 'jensen-park' | 'bastankhah-gaussian';

export interface WindTurbineCoord {
  id?: string;
  /** Easting x coordinate (m) */
  xM: number;
  /** Northing y coordinate (m) */
  yM: number;
}

export interface WindFarmWakeInput {
  /** Wake expansion model ('jensen-park' or 'bastankhah-gaussian'; defaults to 'jensen-park') */
  wakeModel?: WindWakeModelKind;
  /** Rotor diameter D (m; e.g. 126 m, 150 m) */
  rotorDiameterM: number;
  /** Rated electrical power per turbine P_rated (MW; e.g. 5.0 MW) */
  ratedPowerMw: number;
  /** Cut-in wind speed V_in (m/s; defaults to 3.0 m/s) */
  cutInSpeedMPerS?: number;
  /** Rated wind speed V_rated (m/s; defaults to 11.5 m/s) */
  ratedSpeedMPerS?: number;
  /** Cut-out wind speed V_out (m/s; defaults to 25.0 m/s) */
  cutOutSpeedMPerS?: number;
  /** Thrust coefficient C_T at operating wind speed (typical 0.70–0.85; defaults to 0.80) */
  thrustCoeffCT?: number;
  /** Wake expansion decay constant k_w (0.04 offshore, 0.075 onshore; defaults to 0.05) */
  wakeDecayCoeffK?: number;
  /** Free-stream ambient hub-height wind speed U_inf (m/s) */
  freestreamWindSpeedMPerS: number;
  /** Wind direction blowing FROM in meteorological degrees (270 = west wind blowing +x; defaults to 270) */
  windDirectionFromDeg?: number;
  /** Array of turbine (x, y) coordinates */
  turbines: readonly WindTurbineCoord[];
  /** Capacity/availability factor for annual GWh scaling at this mean wind (defaults to 0.95 availability) */
  availabilityFactor?: number;
}

export interface WindTurbineWakeResult {
  index: number;
  id: string;
  effectiveWindSpeedMPerS: number;
  velocityDeficitFraction: number;
  powerOutputMw: number;
  wakeLossFraction: number;
}

export interface WindFarmWakeResult {
  wakeModel: WindWakeModelKind;
  turbineCount: number;
  freestreamWindSpeedMPerS: number;
  grossUnwakedPowerMw: number;
  netFarmPowerMw: number;
  arrayEfficiency: number;
  wakeLossPercent: number;
  meanEffectiveWindSpeedMPerS: number;
  estimatedAnnualEnergyGwh: number;
  turbines: WindTurbineWakeResult[];
}

/**
 * Exact intersection area of two circles with radii r1 and r2 separated by center distance d.
 */
export function computeCircleOverlapArea(r1: number, r2: number, d: number): number {
  if (d >= r1 + r2) return 0;
  if (d <= Math.abs(r1 - r2)) {
    const rMin = Math.min(r1, r2);
    return Math.PI * rMin * rMin;
  }
  const d1 = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const d2 = d - d1;
  const a1 = r1 * r1 * Math.acos(Math.max(-1, Math.min(1, d1 / r1)));
  const a2 = r2 * r2 * Math.acos(Math.max(-1, Math.min(1, d2 / r2)));
  const tri = 0.5 * Math.sqrt(Math.max(0, (-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2)));
  return a1 + a2 - tri;
}

/**
 * Single-turbine cubic-ramp power curve (MW) between V_in, V_rated, and V_out.
 */
export function evaluateWindTurbinePowerMw(
  windSpeedMPerS: number,
  ratedPowerMw: number,
  cutInMPerS = 3.0,
  ratedMPerS = 11.5,
  cutOutMPerS = 25.0,
): number {
  if (windSpeedMPerS < cutInMPerS || windSpeedMPerS > cutOutMPerS) return 0;
  if (windSpeedMPerS >= ratedMPerS) return ratedPowerMw;
  const frac =
    (Math.pow(windSpeedMPerS, 3) - Math.pow(cutInMPerS, 3)) /
    (Math.pow(ratedMPerS, 3) - Math.pow(cutInMPerS, 3));
  return ratedPowerMw * Math.max(0, Math.min(1, frac));
}

/**
 * Evaluates multi-turbine wake deficits across a 2D wind farm layout using
 * Jensen-Park or Bastankhah-Porté-Agel Gaussian wake expansion with Katic
 * root-sum-square superposition.
 */
export function analyzeWindFarmWakes(input: WindFarmWakeInput): WindFarmWakeResult {
  const {
    wakeModel = 'jensen-park',
    rotorDiameterM: D,
    ratedPowerMw,
    cutInSpeedMPerS: vIn = 3.0,
    ratedSpeedMPerS: vRated = 11.5,
    cutOutSpeedMPerS: vOut = 25.0,
    thrustCoeffCT: ct = 0.8,
    wakeDecayCoeffK: kw = 0.05,
    freestreamWindSpeedMPerS: uInf,
    windDirectionFromDeg = 270,
    turbines,
    availabilityFactor = 0.95,
  } = input;

  if (D <= 0 || ratedPowerMw <= 0 || uInf <= 0 || ct <= 0 || ct >= 1.0 || kw <= 0) {
    throw new Error('Rotor diameter, rated power, wind speed, CT in (0,1), and kw > 0 required');
  }
  if (!turbines || turbines.length === 0) {
    throw new Error('At least one wind turbine coordinate is required');
  }

  // Unit vector pointing DOWNWIND from meteorological "blowing from" azimuth:
  // 270 deg (from West) => blows East (+x, 0)
  // 180 deg (from South) => blows North (0, +y)
  const fromRad = (windDirectionFromDeg * Math.PI) / 180;
  const wx = -Math.sin(fromRad);
  const wy = -Math.cos(fromRad);
  // Crosswind unit vector
  const cx = -wy;
  const cy = wx;

  const rRotor = 0.5 * D;
  const aRotor = Math.PI * rRotor * rRotor;
  const inductionTerm = 1 - Math.sqrt(Math.max(0, 1 - ct));
  const betaGauss = 0.5 * ((1 + Math.sqrt(1 - ct)) / Math.sqrt(Math.max(1e-6, 1 - ct)));

  const singleGrossPower = evaluateWindTurbinePowerMw(uInf, ratedPowerMw, vIn, vRated, vOut);
  const results: WindTurbineWakeResult[] = [];

  for (let i = 0; i < turbines.length; i++) {
    const ti = turbines[i]!;
    let sumDeficitSq = 0;

    for (let j = 0; j < turbines.length; j++) {
      if (i === j) continue;
      const tj = turbines[j]!;
      const dx = ti.xM - tj.xM;
      const dy = ti.yM - tj.yM;
      const xDownwind = dx * wx + dy * wy;
      if (xDownwind <= 0.1 * D) continue; // j is not upstream of i

      const rCross = Math.abs(dx * cx + dy * cy);
      let deficit = 0;

      if (wakeModel === 'jensen-park') {
        const rWake = rRotor + kw * xDownwind;
        const overlapArea = computeCircleOverlapArea(rRotor, rWake, rCross);
        if (overlapArea > 0) {
          const areaRatio = overlapArea / aRotor;
          const topHatDeficit = inductionTerm / Math.pow(1 + (2 * kw * xDownwind) / D, 2);
          deficit = topHatDeficit * areaRatio;
        }
      } else {
        // Bastankhah & Porté-Agel (2014) Gaussian wake model:
        // sigma / D = k* * (x / D) + 0.2 * sqrt(beta)
        const kStar = 0.75 * kw;
        const sigma = D * (kStar * (xDownwind / D) + 0.2 * Math.sqrt(betaGauss));
        const radTerm = ct / (8 * Math.pow(sigma / D, 2));
        if (radTerm < 0.99) {
          const centerDeficit = 1 - Math.sqrt(1 - radTerm);
          deficit = centerDeficit * Math.exp(-(rCross * rCross) / (2 * sigma * sigma));
        } else {
          deficit = inductionTerm * Math.exp(-(rCross * rCross) / (2 * sigma * sigma));
        }
      }

      sumDeficitSq += deficit * deficit;
    }

    const totalDeficit = Math.min(0.85, Math.sqrt(sumDeficitSq));
    const uEff = uInf * (1 - totalDeficit);
    const pOut = evaluateWindTurbinePowerMw(uEff, ratedPowerMw, vIn, vRated, vOut);
    const lossFrac = singleGrossPower > 1e-9 ? Math.max(0, 1 - pOut / singleGrossPower) : 0;

    results.push({
      index: i,
      id: ti.id ?? `T${i + 1}`,
      effectiveWindSpeedMPerS: uEff,
      velocityDeficitFraction: totalDeficit,
      powerOutputMw: pOut,
      wakeLossFraction: lossFrac,
    });
  }

  const grossPowerMw = singleGrossPower * turbines.length;
  const netPowerMw = results.reduce((s, r) => s + r.powerOutputMw, 0);
  const arrayEff = grossPowerMw > 1e-9 ? netPowerMw / grossPowerMw : 1.0;
  const meanU = results.reduce((s, r) => s + r.effectiveWindSpeedMPerS, 0) / turbines.length;
  const annualGwh = (netPowerMw * 8760 * availabilityFactor) / 1000;

  return {
    wakeModel,
    turbineCount: turbines.length,
    freestreamWindSpeedMPerS: uInf,
    grossUnwakedPowerMw: grossPowerMw,
    netFarmPowerMw: netPowerMw,
    arrayEfficiency: arrayEff,
    wakeLossPercent: (1 - arrayEff) * 100,
    meanEffectiveWindSpeedMPerS: meanU,
    estimatedAnnualEnergyGwh: annualGwh,
    turbines: results,
  };
}
