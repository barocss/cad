// Wave 13 Item 1 (#2327): Planetary (Epicyclic) Gear Train Kinematics, Assembly Phasing,
// Planet Tip-Clearance Verification, Torque Split & Circulating-Power Efficiency Solver.
//
// Benchmarks KISSsoft, Autodesk Inventor & H.W. Mueller "Epicyclic Drive Trains".

import { assertAllFiniteFields, assertIntegerRange } from '../internal/validation.js';

const MAX_PLANETARY_TEETH = 2_000;
const MAX_PLANET_COUNT = 64;

export type PlanetaryInversionMode =
  | 'ring-fixed-sun-in'
  | 'ring-fixed-carrier-in'
  | 'sun-fixed-ring-in'
  | 'sun-fixed-carrier-in'
  | 'carrier-fixed-sun-in'
  | 'carrier-fixed-ring-in';

export interface PlanetaryGearStageSpec {
  /** Gear module m in mm. */
  readonly moduleMM: number;
  /** Number of teeth on Sun gear Zs. */
  readonly sunTeeth: number;
  /** Number of teeth on each Planet gear Zp. */
  readonly planetTeeth: number;
  /** Number of teeth on internal Ring gear Zr (must equal Zs + 2*Zp for standard concentricity). */
  readonly ringTeeth: number;
  /** Number of equally spaced planet gears Np (>= 1, typically 3..6). */
  readonly planetCount: number;
  readonly mode: PlanetaryInversionMode;
  /** Input shaft rotational speed in RPM. */
  readonly inputRpm: number;
  /** Input shaft torque in N*m (default: 100 N*m). */
  readonly inputTorqueNm?: number;
  /** Carrier-fixed base two-mesh efficiency eta_0 (external sun-planet * internal planet-ring; default: 0.97). */
  readonly baseEfficiencyEta0?: number;
  /** Optional planet load-sharing factor K_gamma (default: 1.0 for <=3 planets, 1.10 for 4, 1.15 for 5+). */
  readonly loadSharingFactorKGamma?: number;
}

export interface PlanetaryGearStageResult {
  readonly mode: PlanetaryInversionMode;
  /** Exact transmission ratio i = inputRpm / outputRpm (negative indicates direction reversal). */
  readonly transmissionRatio: number;
  /** Stationary ratio u = Zr / Zs. */
  readonly ringToSunRatioU: number;
  /** Geometric & assembly validity checks. */
  readonly geometryChecks: {
    readonly concentricitySatisfied: boolean;
    readonly assemblyPhasingSatisfied: boolean;
    readonly planetClearanceSatisfied: boolean;
    readonly planetTipClearanceMM: number;
    readonly allValid: boolean;
  };
  /** Pitch diameters & carrier orbit radius (mm). */
  readonly sunPitchDiameterMM: number;
  readonly planetPitchDiameterMM: number;
  readonly ringPitchDiameterMM: number;
  readonly carrierOrbitRadiusMM: number;
  /** Angular speeds (RPM) of Sun, Ring, Carrier, and Planet relative to its carrier pin (for bearing life). */
  readonly speedsRpm: {
    readonly sunRpm: number;
    readonly ringRpm: number;
    readonly carrierRpm: number;
    readonly planetRelativeSpinRpm: number;
    readonly outputRpm: number;
  };
  /** Ideal static-equilibrium torques (N*m) on Sun, Ring, and Carrier (Ts + Tr + Tc == 0). */
  readonly idealTorquesNm: {
    readonly sunNm: number;
    readonly ringNm: number;
    readonly carrierNm: number;
    readonly outputNm: number;
    readonly equilibriumResidualNm: number;
  };
  /** Exact epicyclic meshing efficiency (accounts for virtual/circulating power) and actual output torque (N*m). */
  readonly epicyclicEfficiency: number;
  readonly actualOutputTorqueNm: number;
  readonly inputPowerW: number;
  readonly outputPowerW: number;
  readonly powerLossW: number;
  /** Peak tangential tooth force per planet mesh including K_gamma (N). */
  readonly tangentialForcePerPlanetN: number;
  readonly loadSharingFactorKGamma: number;
}

export interface PlanetaryToothSearchOptions {
  readonly targetRatio: number;
  readonly mode?: 'ring-fixed-sun-in' | 'sun-fixed-ring-in' | 'carrier-fixed-sun-in';
  readonly planetCount?: number;
  readonly minSunTeeth?: number;
  readonly maxSunTeeth?: number;
  readonly minPlanetTeeth?: number;
  readonly maxRingTeeth?: number;
  readonly moduleMM?: number;
  readonly maxResults?: number;
}

export interface PlanetaryToothCandidate {
  readonly sunTeeth: number;
  readonly planetTeeth: number;
  readonly ringTeeth: number;
  readonly planetCount: number;
  readonly actualRatio: number;
  readonly relativeErrorPercent: number;
  readonly planetTipClearanceMM: number;
}

/**
 * Analyzes a single-stage planetary (epicyclic) gear train for kinematics, assembly phasing,
 * adjacent planet tip clearance, torque balance, and exact circulating-power efficiency.
 */
export function analyzePlanetaryGearStage(
  spec: PlanetaryGearStageSpec,
): PlanetaryGearStageResult {
  assertAllFiniteFields(spec, 'analyzePlanetaryGearStage');
  const { moduleMM: m, sunTeeth: Zs, planetTeeth: Zp, ringTeeth: Zr } = spec;
  const Np = Math.max(1, Math.round(spec.planetCount));
  if (!(m > 0) || !(Zs >= 6) || !(Zp >= 6) || !(Zr > Zs)) {
    throw new Error('PlanetaryGearStageSpec requires positive moduleMM, Zs >= 6, Zp >= 6, and Zr > Zs.');
  }

  const u = Zr / Zs;
  const eta0 = Math.min(0.9999, Math.max(0.5, spec.baseEfficiencyEta0 ?? 0.97));
  const KGamma = spec.loadSharingFactorKGamma ?? (Np <= 3 ? 1.0 : Np === 4 ? 1.10 : 1.15);

  // 1. Concentricity, equal-spacing assembly phasing, and adjacent planet tip clearance
  const concentricitySatisfied = Zr === Zs + 2 * Zp;
  const assemblyPhasingSatisfied = (Zs + Zr) % Np === 0;
  const sunPitchDiameterMM = m * Zs;
  const planetPitchDiameterMM = m * Zp;
  const ringPitchDiameterMM = m * Zr;
  const carrierOrbitRadiusMM = 0.5 * m * (Zs + Zp);

  let planetTipClearanceMM = Infinity;
  if (Np >= 2) {
    const chord = 2 * carrierOrbitRadiusMM * Math.sin(Math.PI / Np);
    const planetTipDiameter = m * (Zp + 2);
    planetTipClearanceMM = chord - planetTipDiameter;
  }
  const planetClearanceSatisfied = planetTipClearanceMM > 0;

  // 2. Willis kinematics: wS + u * wR = (1 + u) * wC
  let sunRpm = 0;
  let ringRpm = 0;
  let carrierRpm = 0;
  let outputRpm = 0;
  let ratio = 1;
  let epicyclicEfficiency = eta0;

  const wIn = spec.inputRpm;
  const tIn = spec.inputTorqueNm ?? 100;
  let sunNm = 0;
  let ringNm = 0;
  let carrierNm = 0;
  let idealOutNm = 0;

  switch (spec.mode) {
    case 'ring-fixed-sun-in': {
      ringRpm = 0;
      sunRpm = wIn;
      ratio = 1 + u;
      carrierRpm = wIn / ratio;
      outputRpm = carrierRpm;
      epicyclicEfficiency = (1 + u * eta0) / (1 + u);
      sunNm = tIn;
      ringNm = u * tIn;
      carrierNm = -(1 + u) * tIn;
      idealOutNm = -carrierNm;
      break;
    }
    case 'ring-fixed-carrier-in': {
      ringRpm = 0;
      carrierRpm = wIn;
      ratio = 1 / (1 + u);
      sunRpm = wIn * (1 + u);
      outputRpm = sunRpm;
      epicyclicEfficiency = (1 + u) / (1 + u / eta0);
      carrierNm = tIn;
      sunNm = -tIn / (1 + u);
      ringNm = (-u * tIn) / (1 + u);
      idealOutNm = -sunNm;
      break;
    }
    case 'sun-fixed-ring-in': {
      sunRpm = 0;
      ringRpm = wIn;
      ratio = (1 + u) / u;
      carrierRpm = wIn / ratio;
      outputRpm = carrierRpm;
      epicyclicEfficiency = (u + eta0) / (1 + u);
      ringNm = tIn;
      sunNm = tIn / u;
      carrierNm = -((1 + u) / u) * tIn;
      idealOutNm = -carrierNm;
      break;
    }
    case 'sun-fixed-carrier-in': {
      sunRpm = 0;
      carrierRpm = wIn;
      ratio = u / (1 + u);
      ringRpm = wIn / ratio;
      outputRpm = ringRpm;
      epicyclicEfficiency = (1 + u) / (u + 1 / eta0);
      carrierNm = tIn;
      ringNm = -(u / (1 + u)) * tIn;
      sunNm = -tIn / (1 + u);
      idealOutNm = -ringNm;
      break;
    }
    case 'carrier-fixed-sun-in': {
      carrierRpm = 0;
      sunRpm = wIn;
      ratio = -u;
      ringRpm = wIn / ratio;
      outputRpm = ringRpm;
      epicyclicEfficiency = eta0;
      sunNm = tIn;
      ringNm = u * tIn;
      carrierNm = -(1 + u) * tIn;
      idealOutNm = -ringNm;
      break;
    }
    case 'carrier-fixed-ring-in': {
      carrierRpm = 0;
      ringRpm = wIn;
      ratio = -1 / u;
      sunRpm = wIn / ratio;
      outputRpm = sunRpm;
      epicyclicEfficiency = eta0;
      ringNm = tIn;
      sunNm = tIn / u;
      carrierNm = -((1 + u) / u) * tIn;
      idealOutNm = -sunNm;
      break;
    }
  }

  // Planet relative spin speed about its carrier pin
  const planetRelativeSpinRpm = -((sunRpm - carrierRpm) * Zs) / Zp;

  const omegaIn = (2 * Math.PI * Math.abs(wIn)) / 60;
  const inputPowerW = Math.abs(tIn) * omegaIn;
  // Non-concentric tooth counts (Zr !== Zs + 2*Zp) cannot physically mesh; zero transmitted torque & efficiency.
  if (!concentricitySatisfied) {
    epicyclicEfficiency = 0;
    sunNm = 0;
    ringNm = 0;
    carrierNm = 0;
    idealOutNm = 0;
  }
  const outputPowerW = inputPowerW * epicyclicEfficiency;
  const powerLossW = concentricitySatisfied ? inputPowerW - outputPowerW : 0;
  const actualOutputTorqueNm = idealOutNm * epicyclicEfficiency;

  const tangentialForcePerPlanetN = concentricitySatisfied
    ? ((2000 * Math.abs(sunNm)) / (sunPitchDiameterMM * Np)) * KGamma
    : 0;

  return {
    mode: spec.mode,
    transmissionRatio: ratio,
    ringToSunRatioU: u,
    geometryChecks: {
      concentricitySatisfied,
      assemblyPhasingSatisfied,
      planetClearanceSatisfied,
      planetTipClearanceMM,
      allValid: concentricitySatisfied && assemblyPhasingSatisfied && planetClearanceSatisfied,
    },
    sunPitchDiameterMM,
    planetPitchDiameterMM,
    ringPitchDiameterMM,
    carrierOrbitRadiusMM,
    speedsRpm: {
      sunRpm,
      ringRpm,
      carrierRpm,
      planetRelativeSpinRpm,
      outputRpm,
    },
    idealTorquesNm: {
      sunNm,
      ringNm,
      carrierNm,
      outputNm: idealOutNm,
      equilibriumResidualNm: Math.abs(sunNm + ringNm + carrierNm),
    },
    epicyclicEfficiency,
    actualOutputTorqueNm,
    inputPowerW,
    outputPowerW,
    powerLossW,
    tangentialForcePerPlanetN,
    loadSharingFactorKGamma: KGamma,
  };
}

/**
 * Enumerates valid integer (Zs, Zp, Zr) planetary gear tooth combinations satisfying concentricity,
 * equal-spacing assembly phasing, and positive planet tip clearance, ranked by closeness to targetRatio.
 */
export function enumeratePlanetaryToothSolutions(
  options: PlanetaryToothSearchOptions,
): readonly PlanetaryToothCandidate[] {
  assertAllFiniteFields(options, 'enumeratePlanetaryToothSolutions');
  const mode = options.mode ?? 'ring-fixed-sun-in';
  const Np = Math.max(2, Math.round(options.planetCount ?? 3));
  const minZs = Math.max(10, Math.round(options.minSunTeeth ?? 14));
  const maxZs = Math.max(minZs, Math.round(options.maxSunTeeth ?? 45));
  const minZp = Math.max(10, Math.round(options.minPlanetTeeth ?? 12));
  const maxZr = Math.max(minZs + 2 * minZp, Math.round(options.maxRingTeeth ?? 160));
  assertIntegerRange(Np, 'planetCount', 2, MAX_PLANET_COUNT);
  assertIntegerRange(maxZs, 'maxSunTeeth', 10, MAX_PLANETARY_TEETH);
  assertIntegerRange(maxZr, 'maxRingTeeth', 30, MAX_PLANETARY_TEETH);
  const m = options.moduleMM ?? 2.0;
  const target = Math.abs(options.targetRatio);

  const candidates: PlanetaryToothCandidate[] = [];
  const sinPiOverN = Math.sin(Math.PI / Np);

  for (let Zs = minZs; Zs <= maxZs; Zs++) {
    for (let Zp = minZp; Zs + 2 * Zp <= maxZr; Zp++) {
      const Zr = Zs + 2 * Zp;
      if ((Zs + Zr) % Np !== 0) continue;
      const tipClearance = m * ((Zs + Zp) * sinPiOverN - (Zp + 2));
      if (tipClearance <= 0.2 * m) continue;

      const u = Zr / Zs;
      const actualRatio =
        mode === 'ring-fixed-sun-in'
          ? 1 + u
          : mode === 'sun-fixed-ring-in'
            ? (1 + u) / u
            : -u;
      const relErr = target > 1e-9 ? (Math.abs(Math.abs(actualRatio) - target) / target) * 100 : 0;
      candidates.push({
        sunTeeth: Zs,
        planetTeeth: Zp,
        ringTeeth: Zr,
        planetCount: Np,
        actualRatio,
        relativeErrorPercent: relErr,
        planetTipClearanceMM: tipClearance,
      });
    }
  }

  candidates.sort((a, b) => a.relativeErrorPercent - b.relativeErrorPercent || a.ringTeeth - b.ringTeeth);
  return candidates.slice(0, Math.max(1, options.maxResults ?? 10));
}
