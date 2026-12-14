// Wave 9 Item 2 (#2295): AGMA 2001-D04 Spur & Helical Gear Bending/Pitting Rating
// & ISO 281 Rolling-Element Bearing L10 / L10h / Modified Life & Miner Duty-Cycle Calculator.
//
// Benchmarks KISSsoft and Autodesk Inventor Design Accelerator Drivetrain Calculators.

import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

export type AgmaGearMaterialId =
  | 'through-hardened-steel-250hb'
  | 'through-hardened-steel-350hb'
  | 'carburized-steel-grade1'
  | 'carburized-steel-grade2'
  | 'nitrided-alloy-steel'
  | 'ductile-iron-100-70-03'
  | 'phosphor-bronze'
  | 'acetal-pom';

export interface AgmaGearMaterialSpec {
  readonly id: string;
  readonly name: string;
  /** Elastic modulus E in MPa. */
  readonly elasticModulusMPa: number;
  /** Poisson's ratio nu. */
  readonly poissonsRatio: number;
  /** AGMA allowable bending stress St (MPa) at 10^7 cycles, 99% reliability. */
  readonly allowableBendingMPa: number;
  /** AGMA allowable contact (pitting) stress Sc (MPa) at 10^7 cycles, 99% reliability. */
  readonly allowableContactMPa: number;
}

/**
 * AGMA 2001-D04 / ANSI/AGMA 2101-D04 gear material strength database (SI metric).
 */
export const AGMA_GEAR_MATERIALS: Readonly<Record<AgmaGearMaterialId, AgmaGearMaterialSpec>> = {
  'through-hardened-steel-250hb': {
    id: 'through-hardened-steel-250hb',
    name: 'Through-Hardened Steel (250 HB, Grade 1)',
    elasticModulusMPa: 207_000,
    poissonsRatio: 0.30,
    allowableBendingMPa: 221,
    allowableContactMPa: 760,
  },
  'through-hardened-steel-350hb': {
    id: 'through-hardened-steel-350hb',
    name: 'Through-Hardened Steel (350 HB, Grade 1)',
    elasticModulusMPa: 207_000,
    poissonsRatio: 0.30,
    allowableBendingMPa: 274,
    allowableContactMPa: 960,
  },
  'carburized-steel-grade1': {
    id: 'carburized-steel-grade1',
    name: 'Carburized & Case-Hardened Alloy Steel (58-62 HRC, Grade 1)',
    elasticModulusMPa: 207_000,
    poissonsRatio: 0.30,
    allowableBendingMPa: 380,
    allowableContactMPa: 1240,
  },
  'carburized-steel-grade2': {
    id: 'carburized-steel-grade2',
    name: 'Carburized & Case-Hardened Alloy Steel (58-62 HRC, Grade 2)',
    elasticModulusMPa: 207_000,
    poissonsRatio: 0.30,
    allowableBendingMPa: 450,
    allowableContactMPa: 1550,
  },
  'nitrided-alloy-steel': {
    id: 'nitrided-alloy-steel',
    name: 'Nitrided Alloy Steel (Grade 2)',
    elasticModulusMPa: 207_000,
    poissonsRatio: 0.30,
    allowableBendingMPa: 340,
    allowableContactMPa: 1180,
  },
  'ductile-iron-100-70-03': {
    id: 'ductile-iron-100-70-03',
    name: 'Ductile Cast Iron (100-70-03)',
    elasticModulusMPa: 169_000,
    poissonsRatio: 0.28,
    allowableBendingMPa: 215,
    allowableContactMPa: 670,
  },
  'phosphor-bronze': {
    id: 'phosphor-bronze',
    name: 'Phosphor Bronze (C90700)',
    elasticModulusMPa: 110_000,
    poissonsRatio: 0.34,
    allowableBendingMPa: 110,
    allowableContactMPa: 450,
  },
  'acetal-pom': {
    id: 'acetal-pom',
    name: 'Acetal Copolymer (POM)',
    elasticModulusMPa: 2_900,
    poissonsRatio: 0.35,
    allowableBendingMPa: 32,
    allowableContactMPa: 75,
  },
};

export type AgmaEnclosureClass =
  | 'open'
  | 'commercial'
  | 'precision'
  | 'extra-precision';

export interface AgmaGearPairSpec {
  /** Normal module mn in mm. */
  readonly normalModuleMM: number;
  /** Number of teeth on pinion (driving gear). */
  readonly pinionTeeth: number;
  /** Number of teeth on driven gear. */
  readonly gearTeeth: number;
  /** Active face width b in mm. */
  readonly faceWidthMM: number;
  /** Normal pressure angle in degrees (default: 20). */
  readonly pressureAngleDeg?: number;
  /** Helix angle in degrees (default: 0 = spur gear). */
  readonly helixAngleDeg?: number;
  /** Pinion rotational speed in RPM. */
  readonly pinionRpm: number;
  /** Transmitted power in Watts (provide either transmittedPowerW or pinionTorqueNm). */
  readonly transmittedPowerW?: number;
  /** Input torque on pinion in N*m (used if transmittedPowerW is omitted). */
  readonly pinionTorqueNm?: number;
  /** Pinion material ID or custom spec (default: 'through-hardened-steel-350hb'). */
  readonly pinionMaterial?: AgmaGearMaterialId | AgmaGearMaterialSpec;
  /** Gear material ID or custom spec (defaults to pinionMaterial). */
  readonly gearMaterial?: AgmaGearMaterialId | AgmaGearMaterialSpec;
  /** AGMA quality number Qv in [5..12] (default: 8). */
  readonly qualityNumberQv?: number;
  /** Application overload factor Ko (default: 1.0 uniform; 1.25 light, 1.5 moderate, 1.75 heavy shock). */
  readonly overloadFactorKo?: number;
  /** Mounting enclosure class for load distribution factor Km/KH (default: 'commercial'). */
  readonly enclosure?: AgmaEnclosureClass;
  /** Required operating life in hours for stress-cycle factors YN, ZN (default: 10,000 hrs). */
  readonly designLifeHours?: number;
  /** Target reliability in (0.5, 0.9999] (default: 0.99 -> KR = 1.0). */
  readonly reliability?: number;
  /** Operating oil/gear temperature in deg C (default: 70 C -> KT = 1.0). */
  readonly operatingTempC?: number;
  /** Optional explicit AGMA bending geometry factors YJ (auto-estimated if omitted). */
  readonly pinionGeometryFactorJ?: number;
  readonly gearGeometryFactorJ?: number;
  /** Target minimum safety factor for rated power output (default: 1.25). */
  readonly targetSafetyFactor?: number;
}

export interface AgmaGearPairResult {
  readonly isHelical: boolean;
  readonly transverseModuleMM: number;
  readonly transversePressureAngleDeg: number;
  readonly pinionPitchDiameterMM: number;
  readonly gearPitchDiameterMM: number;
  readonly centerDistanceMM: number;
  readonly gearRatio: number;
  readonly gearRpm: number;
  /** Pitch-line velocity V in m/s. */
  readonly pitchLineVelocityMPerS: number;
  readonly transmittedPowerW: number;
  readonly pinionTorqueNm: number;
  readonly gearTorqueNm: number;
  /** Tangential transmitted tooth load Wt in N. */
  readonly tangentialForceN: number;
  /** Radial separating force Wr in N. */
  readonly radialForceN: number;
  /** Axial thrust force Wa in N (0 for spur gears). */
  readonly axialThrustForceN: number;
  /** AGMA 2001-D04 rating factors. */
  readonly factors: {
    readonly Ko: number;
    readonly Kv: number;
    readonly Ks: number;
    readonly Km: number;
    readonly Cp: number;
    readonly I: number;
    readonly JPinion: number;
    readonly JGear: number;
    readonly KR: number;
    readonly KT: number;
    readonly YNPinion: number;
    readonly YNGear: number;
    readonly ZNPinion: number;
    readonly ZNGear: number;
  };
  /** Pinion & gear actual bending stresses (MPa). */
  readonly pinionBendingStressMPa: number;
  readonly gearBendingStressMPa: number;
  /** Hertzian contact (pitting) stress (MPa). */
  readonly contactStressMPa: number;
  /** Life & reliability-adjusted allowable stresses (MPa). */
  readonly pinionAllowableBendingMPa: number;
  readonly gearAllowableBendingMPa: number;
  readonly pinionAllowableContactMPa: number;
  readonly gearAllowableContactMPa: number;
  /** AGMA bending safety factors SF = sigma_allow / sigma_b. */
  readonly pinionBendingSafetyFactor: number;
  readonly gearBendingSafetyFactor: number;
  /** AGMA pitting contact safety factors SH = sigma_c_allow / sigma_c (note: load-linear SF is SH^2). */
  readonly pinionContactSafetyFactor: number;
  readonly gearContactSafetyFactor: number;
  /** Minimum safety factor across bending and pitting. */
  readonly minSafetyFactor: number;
  readonly governingMode: 'pinion-bending' | 'gear-bending' | 'pinion-pitting' | 'gear-pitting';
  /** Maximum transmitted power (W) achievable at targetSafetyFactor. */
  readonly ratedPowerW: number;
  readonly passesTargetSafetyFactor: boolean;
}

function resolveGearMaterial(m?: AgmaGearMaterialId | AgmaGearMaterialSpec): AgmaGearMaterialSpec {
  if (!m) return AGMA_GEAR_MATERIALS['through-hardened-steel-350hb'];
  return typeof m === 'string' ? assertOwnKey(AGMA_GEAR_MATERIALS, m, 'material') : m;
}

/**
 * Estimates AGMA 20-deg full-depth bending geometry factor J (YJ) for tooth count z
 * (interpolated from AGMA 908-B89 / Shigley Fig. 14-6 with helical contact-ratio boost).
 */
function estimateAgmaJ(teeth: number, helixRad: number): number {
  const table: ReadonlyArray<readonly [number, number]> = [
    [12, 0.210],
    [14, 0.240],
    [16, 0.270],
    [17, 0.285],
    [20, 0.325],
    [24, 0.355],
    [30, 0.382],
    [40, 0.408],
    [60, 0.432],
    [100, 0.452],
    [170, 0.468],
  ];
  let jSpur: number;
  if (teeth <= table[0][0]) {
    jSpur = table[0][1];
  } else if (teeth >= table[table.length - 1][0]) {
    jSpur = table[table.length - 1][1];
  } else {
    jSpur = 0.35;
    for (let i = 0; i + 1 < table.length; i++) {
      const [z0, j0] = table[i];
      const [z1, j1] = table[i + 1];
      if (teeth >= z0 && teeth <= z1) {
        const u = (teeth - z0) / (z1 - z0);
        jSpur = j0 + u * (j1 - j0);
        break;
      }
    }
  }
  // Helical gears gain ~15-30% higher J due to oblique contact lines across the tooth face
  const helixBoost = 1 + 0.55 * Math.sin(helixRad);
  return Math.min(0.62, jSpur * helixBoost);
}

/**
 * AGMA 2001-D04 reliability factor KR (Shigley Table 14-10 / Eq. 14-38).
 */
function computeAgmaKR(reliability: number): number {
  const R = Math.min(0.9999, Math.max(0.5, reliability));
  if (R <= 0.99) {
    return 0.658 - 0.0759 * Math.log(1 - R);
  }
  return 0.50 - 0.109 * Math.log(1 - R);
}

/**
 * AGMA stress-cycle life factors YN (bending) & ZN (pitting) (Shigley Figs. 14-14, 14-15).
 */
function computeAgmaYN(cycles: number): number {
  const N = Math.max(1e4, cycles);
  if (N <= 1e7) return Math.min(2.0, 1.3558 * Math.pow(N, -0.0178));
  // Conservative lower-branch long-life curve beyond 10^7 cycles
  return Math.max(0.70, 1.3558 * Math.pow(N, -0.0178));
}

function computeAgmaZN(cycles: number): number {
  const N = Math.max(1e4, cycles);
  return Math.max(0.65, Math.min(1.6, 1.4488 * Math.pow(N, -0.023)));
}

/**
 * Performs an AGMA 2001-D04 / ANSI/AGMA 2101-D04 SI-metric bending and pitting strength rating
 * on a spur or helical external gear pair.
 */
export function analyzeGearPairAgma(spec: AgmaGearPairSpec): AgmaGearPairResult {
  assertAllFiniteFields(spec, 'analyzeGearPairAgma');
  if (!(spec.normalModuleMM > 0) || !(spec.pinionTeeth >= 6) || !(spec.gearTeeth >= 6) || !(spec.faceWidthMM > 0)) {
    throw new Error('Gear pair requires positive normalModuleMM, faceWidthMM, and tooth counts >= 6.');
  }
  if (!(spec.pinionRpm > 0)) {
    throw new Error('pinionRpm must be positive.');
  }

  const alphaNDeg = spec.pressureAngleDeg ?? 20;
  const helixDeg = Math.max(0, Math.min(45, spec.helixAngleDeg ?? 0));
  const alphaN = (alphaNDeg * Math.PI) / 180;
  const psi = (helixDeg * Math.PI) / 180;
  const isHelical = helixDeg > 1e-6;

  const mt = spec.normalModuleMM / Math.cos(psi);
  const alphaT = Math.atan(Math.tan(alphaN) / Math.cos(psi));
  const alphaTDeg = (alphaT * 180) / Math.PI;

  const dp = mt * spec.pinionTeeth;
  const dg = mt * spec.gearTeeth;
  const centerDistanceMM = 0.5 * (dp + dg);
  const mG = spec.gearTeeth / spec.pinionTeeth;
  const gearRpm = spec.pinionRpm / mG;

  const omegaPinion = (2 * Math.PI * spec.pinionRpm) / 60;
  let transmittedPowerW: number;
  let pinionTorqueNm: number;
  if (spec.transmittedPowerW !== undefined) {
    transmittedPowerW = Math.max(0, spec.transmittedPowerW);
    pinionTorqueNm = transmittedPowerW / omegaPinion;
  } else if (spec.pinionTorqueNm !== undefined) {
    pinionTorqueNm = Math.max(0, spec.pinionTorqueNm);
    transmittedPowerW = pinionTorqueNm * omegaPinion;
  } else {
    throw new Error('Specify either transmittedPowerW or pinionTorqueNm.');
  }
  const gearTorqueNm = pinionTorqueNm * mG;

  // Pitch-line velocity V (m/s) and transmitted tooth forces (N)
  const V = (Math.PI * dp * spec.pinionRpm) / 60_000;
  const Wt = (2000 * pinionTorqueNm) / dp;
  const Wr = Wt * Math.tan(alphaT);
  const Wa = isHelical ? Wt * Math.tan(psi) : 0;

  // Materials & Elastic Coefficient Cp (sqrt(MPa))
  const matP = resolveGearMaterial(spec.pinionMaterial);
  const matG = resolveGearMaterial(spec.gearMaterial ?? spec.pinionMaterial);
  const Cp = Math.sqrt(
    1 /
      (Math.PI *
        ((1 - matP.poissonsRatio * matP.poissonsRatio) / matP.elasticModulusMPa +
          (1 - matG.poissonsRatio * matG.poissonsRatio) / matG.elasticModulusMPa)),
  );

  // AGMA Dynamic factor Kv (SI: sqrt(200 * V))
  const Qv = Math.min(12, Math.max(5, spec.qualityNumberQv ?? 8));
  const B = 0.25 * Math.pow(12 - Qv, 2 / 3);
  const A = 50 + 56 * (1 - B);
  const Kv = Math.pow((A + Math.sqrt(200 * V)) / A, B);

  const Ko = Math.max(1.0, spec.overloadFactorKo ?? 1.0);
  const Ks = 1.0;

  // Load distribution factor Km (KH) per AGMA 2001-D04 Eq. 14-30 (convert face width b to inches for empirical Cpf/Cma)
  const bIn = spec.faceWidthMM / 25.4;
  const ratioBD = spec.faceWidthMM / dp;
  let Cpf: number;
  if (bIn <= 1.0) {
    Cpf = ratioBD / 10 - 0.025;
  } else if (bIn <= 17.0) {
    Cpf = ratioBD / 10 - 0.0375 + 0.0125 * bIn;
  } else {
    Cpf = ratioBD / 10 - 0.1109 + 0.0207 * bIn - 0.000228 * bIn * bIn;
  }
  Cpf = Math.max(0, Cpf);

  const enc: AgmaEnclosureClass = spec.enclosure ?? 'commercial';
  const cmaCoeff: Record<AgmaEnclosureClass, readonly [number, number, number]> = {
    open: [0.247, 0.0167, -0.765e-4],
    commercial: [0.127, 0.0158, -0.93e-4],
    precision: [0.0675, 0.0128, -0.926e-4],
    'extra-precision': [0.0036, 0.0102, -0.822e-4],
  };
  const [ca, cb, cc] = cmaCoeff[enc];
  const Cma = Math.max(0, ca + cb * bIn + cc * bIn * bIn);
  const Km = 1 + Cpf + Cma;

  // Geometry factors I (pitting) & J (bending)
  // Load-sharing ratio mN: 1.0 for spur; ~cos(psi)/0.95 for helical with overlap >= 1
  const mN = isHelical ? Math.max(0.55, Math.cos(psi) * 0.85) : 1.0;
  const I = ((Math.cos(alphaT) * Math.sin(alphaT)) / (2 * mN)) * (mG / (mG + 1));
  const JPinion = spec.pinionGeometryFactorJ ?? estimateAgmaJ(spec.pinionTeeth, psi);
  const JGear = spec.gearGeometryFactorJ ?? estimateAgmaJ(spec.gearTeeth, psi);

  // Reliability, Temperature, and Stress-Cycle Life Factors
  const KR = computeAgmaKR(spec.reliability ?? 0.99);
  const tempC = spec.operatingTempC ?? 70;
  const KT = tempC > 120 ? 1 + (tempC - 120) * 0.003 : 1.0;
  const lifeHours = Math.max(1, spec.designLifeHours ?? 10_000);
  const cyclesPinion = 60 * spec.pinionRpm * lifeHours;
  const cyclesGear = cyclesPinion / mG;

  const YNPinion = computeAgmaYN(cyclesPinion);
  const YNGear = computeAgmaYN(cyclesGear);
  const ZNPinion = computeAgmaZN(cyclesPinion);
  const ZNGear = computeAgmaZN(cyclesGear);

  // Actual stresses (MPa)
  const commonBend = (Wt * Ko * Kv * Ks * Km) / (spec.faceWidthMM * mt);
  const pinionBendingStressMPa = commonBend / JPinion;
  const gearBendingStressMPa = commonBend / JGear;

  const contactStressMPa =
    Wt > 0 ? Cp * Math.sqrt((Wt * Ko * Kv * Ks * Km) / (dp * spec.faceWidthMM * I)) : 0;

  // Adjusted allowable stresses (MPa)
  const pinionAllowableBendingMPa = (matP.allowableBendingMPa * YNPinion) / (KT * KR);
  const gearAllowableBendingMPa = (matG.allowableBendingMPa * YNGear) / (KT * KR);
  const pinionAllowableContactMPa = (matP.allowableContactMPa * ZNPinion) / (KT * KR);
  const gearAllowableContactMPa = (matG.allowableContactMPa * ZNGear) / (KT * KR);

  const pinionBendingSafetyFactor =
    pinionBendingStressMPa > 1e-12 ? pinionAllowableBendingMPa / pinionBendingStressMPa : Infinity;
  const gearBendingSafetyFactor =
    gearBendingStressMPa > 1e-12 ? gearAllowableBendingMPa / gearBendingStressMPa : Infinity;
  const pinionContactSafetyFactor =
    contactStressMPa > 1e-12 ? pinionAllowableContactMPa / contactStressMPa : Infinity;
  const gearContactSafetyFactor =
    contactStressMPa > 1e-12 ? gearAllowableContactMPa / contactStressMPa : Infinity;

  const modes: Array<{
    readonly mode: AgmaGearPairResult['governingMode'];
    readonly sf: number;
    readonly powerScaleToTarget: (targetSf: number) => number;
  }> = [
    {
      mode: 'pinion-bending',
      sf: pinionBendingSafetyFactor,
      powerScaleToTarget: t => pinionBendingSafetyFactor / t,
    },
    {
      mode: 'gear-bending',
      sf: gearBendingSafetyFactor,
      powerScaleToTarget: t => gearBendingSafetyFactor / t,
    },
    {
      mode: 'pinion-pitting',
      sf: pinionContactSafetyFactor,
      // Contact stress scales with sqrt(Power), so Power scales with SH^2!
      powerScaleToTarget: t => Math.pow(pinionContactSafetyFactor / t, 2),
    },
    {
      mode: 'gear-pitting',
      sf: gearContactSafetyFactor,
      powerScaleToTarget: t => Math.pow(gearContactSafetyFactor / t, 2),
    },
  ];
  modes.sort((a, b) => a.sf - b.sf);
  const governing = modes[0];
  const targetSF = Math.max(1.0, spec.targetSafetyFactor ?? 1.25);
  const minPowerScale = Math.min(...modes.map(m => m.powerScaleToTarget(targetSF)));
  const ratedPowerW = transmittedPowerW > 0 ? transmittedPowerW * minPowerScale : 0;

  return {
    isHelical,
    transverseModuleMM: mt,
    transversePressureAngleDeg: alphaTDeg,
    pinionPitchDiameterMM: dp,
    gearPitchDiameterMM: dg,
    centerDistanceMM,
    gearRatio: mG,
    gearRpm,
    pitchLineVelocityMPerS: V,
    transmittedPowerW,
    pinionTorqueNm,
    gearTorqueNm,
    tangentialForceN: Wt,
    radialForceN: Wr,
    axialThrustForceN: Wa,
    factors: {
      Ko,
      Kv,
      Ks,
      Km,
      Cp,
      I,
      JPinion,
      JGear,
      KR,
      KT,
      YNPinion,
      YNGear,
      ZNPinion,
      ZNGear,
    },
    pinionBendingStressMPa,
    gearBendingStressMPa,
    contactStressMPa,
    pinionAllowableBendingMPa,
    gearAllowableBendingMPa,
    pinionAllowableContactMPa,
    gearAllowableContactMPa,
    pinionBendingSafetyFactor,
    gearBendingSafetyFactor,
    pinionContactSafetyFactor,
    gearContactSafetyFactor,
    minSafetyFactor: governing.sf,
    governingMode: governing.mode,
    ratedPowerW,
    passesTargetSafetyFactor: governing.sf >= targetSF,
  };
}

export type Iso281BearingType =
  | 'deep-groove-ball'
  | 'angular-contact-ball'
  | 'cylindrical-roller'
  | 'tapered-roller'
  | 'spherical-roller';

export interface BearingDutyStage {
  /** Fraction of operating time in this stage (weights normalized automatically). */
  readonly timeFraction: number;
  /** Rotational speed in RPM. */
  readonly rpm: number;
  /** Radial load Fr in N. */
  readonly radialLoadN: number;
  /** Axial thrust load Fa in N (default: 0). */
  readonly axialLoadN?: number;
}

export interface Iso281BearingLifeSpec {
  readonly bearingType: Iso281BearingType;
  /** Basic dynamic radial load rating C in N (from bearing catalog). */
  readonly dynamicLoadRatingC_N: number;
  /** Basic static radial load rating C0 in N (from bearing catalog). */
  readonly staticLoadRatingC0_N: number;
  /** Single-point operating speed in RPM (ignored if dutyCycle is provided). */
  readonly rpm?: number;
  /** Single-point radial load Fr in N (ignored if dutyCycle is provided). */
  readonly radialLoadN?: number;
  /** Single-point axial thrust load Fa in N (default: 0). */
  readonly axialLoadN?: number;
  /** Optional multi-stage variable-duty spectrum (evaluated with Palmgren-Miner cumulative damage). */
  readonly dutyCycle?: readonly BearingDutyStage[];
  /** Target survival reliability in [0.90, 0.999] (default: 0.90 -> a1 = 1.0). */
  readonly reliability?: number;
  /** ISO 281 life modification factor a_ISO for lubrication/cleanliness/fatigue limit (default: 1.0). */
  readonly lifeModificationFactorAiso?: number;
  /** Optional raceway rotation factor V (1.0 inner ring rotating, 1.2 outer ring rotating; default: 1.0). */
  readonly rotationFactorV?: number;
  /** Optional catalog thrust threshold e, X2, Y2 overrides (auto-derived per ISO 281 Table 11-1 if omitted). */
  readonly thrustThresholdE?: number;
  readonly X2?: number;
  readonly Y2?: number;
}

export interface Iso281BearingLifeResult {
  readonly bearingType: Iso281BearingType;
  /** ISO 281 life exponent p (3.0 for ball bearings, 10/3 for roller bearings). */
  readonly lifeExponentP: number;
  /** Effective mean rotational speed (RPM). */
  readonly equivalentRpm: number;
  /** Dynamic equivalent radial load P in N. */
  readonly equivalentDynamicLoadP_N: number;
  /** Peak static equivalent radial load P0 in N across all load stages. */
  readonly maxStaticEquivalentLoadP0_N: number;
  /** Static safety factor S0 = C0 / P0. */
  readonly staticSafetyFactorS0: number;
  /** Basic rating life L10 (90% survival) in millions of revolutions. */
  readonly L10MillionRevs: number;
  /** Basic rating life L10h (90% survival) in operating hours. */
  readonly L10hHours: number;
  /** ISO 281 reliability factor a1. */
  readonly reliabilityFactorA1: number;
  /** Modified rating life Lna in millions of revolutions. */
  readonly LnaMillionRevs: number;
  /** Modified rating life Lnah in operating hours. */
  readonly LnahHours: number;
}

/**
 * ISO 281:2007 reliability factor a1 (Weibull 3-parameter survival table).
 */
function computeIso281A1(reliability: number): number {
  const R = Math.min(0.9995, Math.max(0.90, reliability));
  // ISO 281:2007 exact formula: a1 = 4.48 * (ln(1/R))^(2/3) + 0.05 (clamped to 1.0 at R=0.90)
  if (Math.abs(R - 0.90) < 1e-9) return 1.0;
  return Math.min(1.0, 4.48 * Math.pow(Math.log(1 / R), 2 / 3) + 0.05);
}

/**
 * Computes ISO 281 dynamic equivalent load P = X*V*Fr + Y*Fa for one load state.
 */
function computeEquivalentBearingLoad(
  spec: Iso281BearingLifeSpec,
  Fr: number,
  Fa: number,
): { readonly P: number; readonly P0: number } {
  const V = spec.rotationFactorV ?? 1.0;
  const frAbs = Math.abs(Fr);
  const faAbs = Math.abs(Fa);

  if (spec.bearingType === 'cylindrical-roller') {
    // Pure radial cylindrical roller bearing
    return { P: V * frAbs, P0: frAbs };
  }

  let e: number;
  let X2: number;
  let Y2: number;

  if (spec.thrustThresholdE !== undefined && spec.X2 !== undefined && spec.Y2 !== undefined) {
    e = spec.thrustThresholdE;
    X2 = spec.X2;
    Y2 = spec.Y2;
  } else if (spec.bearingType === 'deep-groove-ball') {
    // ISO 281 / Shigley Table 11-1 interpolation vs Fa / C0
    const ratioC0 = Math.min(0.56, Math.max(0.014, faAbs / Math.max(1, spec.staticLoadRatingC0_N)));
    const tbl: ReadonlyArray<readonly [number, number, number]> = [
      [0.014, 0.19, 2.30],
      [0.028, 0.22, 1.99],
      [0.056, 0.26, 1.71],
      [0.084, 0.28, 1.55],
      [0.110, 0.30, 1.45],
      [0.170, 0.34, 1.31],
      [0.280, 0.38, 1.15],
      [0.420, 0.42, 1.04],
      [0.560, 0.44, 1.00],
    ];
    e = 0.26;
    Y2 = 1.71;
    for (let i = 0; i + 1 < tbl.length; i++) {
      if (ratioC0 >= tbl[i][0] && ratioC0 <= tbl[i + 1][0]) {
        const u = (ratioC0 - tbl[i][0]) / (tbl[i + 1][0] - tbl[i][0]);
        e = tbl[i][1] + u * (tbl[i + 1][1] - tbl[i][1]);
        Y2 = tbl[i][2] + u * (tbl[i + 1][2] - tbl[i][2]);
        break;
      }
    }
    X2 = 0.56;
  } else if (spec.bearingType === 'angular-contact-ball') {
    // Standard 40-deg single-row angular contact ball bearing
    e = 1.14;
    X2 = 0.35;
    Y2 = 0.57;
  } else if (spec.bearingType === 'tapered-roller') {
    // Standard single-row tapered roller bearing
    e = 0.40;
    X2 = 0.40;
    Y2 = 1.50;
  } else {
    // Spherical roller bearing
    e = 0.30;
    X2 = 0.67;
    Y2 = 3.00;
  }

  const ratio = frAbs > 1e-9 ? faAbs / (V * frAbs) : Infinity;
  const P = ratio <= e ? V * frAbs : X2 * V * frAbs + Y2 * faAbs;
  // ISO 76 static equivalent load P0 = max(Fr, 0.6*Fr + 0.5*Fa)
  const P0 = Math.max(frAbs, 0.6 * frAbs + 0.5 * faAbs);
  return { P, P0 };
}

/**
 * Computes ISO 281 rolling-element bearing rating life L10, L10h, reliability-adjusted Lna/Lnah,
 * static safety factor S0, and Palmgren-Miner variable-duty equivalent load & life.
 */
export function analyzeBearingLifeIso281(spec: Iso281BearingLifeSpec): Iso281BearingLifeResult {
  assertAllFiniteFields(spec, 'analyzeBearingLifeIso281');
  if (!(spec.dynamicLoadRatingC_N > 0) || !(spec.staticLoadRatingC0_N > 0)) {
    throw new Error('Bearing requires positive dynamicLoadRatingC_N and staticLoadRatingC0_N.');
  }

  const isBall = spec.bearingType === 'deep-groove-ball' || spec.bearingType === 'angular-contact-ball';
  const p = isBall ? 3.0 : 10 / 3;

  const stages: readonly BearingDutyStage[] =
    spec.dutyCycle && spec.dutyCycle.length > 0
      ? spec.dutyCycle
      : [
          {
            timeFraction: 1,
            rpm: spec.rpm ?? 0,
            radialLoadN: spec.radialLoadN ?? 0,
            axialLoadN: spec.axialLoadN ?? 0,
          },
        ];

  let totalTimeWeight = 0;
  let totalWeightedRevs = 0;
  let totalWeightedDamage = 0;
  let maxP0 = 0;

  for (const st of stages) {
    if (st.timeFraction <= 0) continue;
    const { P, P0 } = computeEquivalentBearingLoad(spec, st.radialLoadN, st.axialLoadN ?? 0);
    if (P0 > maxP0) maxP0 = P0;
    totalTimeWeight += st.timeFraction;
    const revWeight = st.timeFraction * Math.max(0, st.rpm);
    totalWeightedRevs += revWeight;
    totalWeightedDamage += revWeight * Math.pow(P, p);
  }

  if (!(totalTimeWeight > 0) || !(totalWeightedRevs > 0)) {
    throw new Error('Bearing duty cycle must have positive timeFraction and positive rpm.');
  }

  const equivalentRpm = totalWeightedRevs / totalTimeWeight;
  const equivalentDynamicLoadP_N = Math.pow(totalWeightedDamage / totalWeightedRevs, 1 / p);
  const staticSafetyFactorS0 = maxP0 > 1e-12 ? spec.staticLoadRatingC0_N / maxP0 : Infinity;

  const L10MillionRevs =
    equivalentDynamicLoadP_N > 1e-12
      ? Math.pow(spec.dynamicLoadRatingC_N / equivalentDynamicLoadP_N, p)
      : Infinity;
  const L10hHours = (1e6 / (60 * equivalentRpm)) * L10MillionRevs;

  const a1 = computeIso281A1(spec.reliability ?? 0.90);
  const aIso = Math.max(0.05, spec.lifeModificationFactorAiso ?? 1.0);
  const LnaMillionRevs = a1 * aIso * L10MillionRevs;
  const LnahHours = a1 * aIso * L10hHours;

  return {
    bearingType: spec.bearingType,
    lifeExponentP: p,
    equivalentRpm,
    equivalentDynamicLoadP_N,
    maxStaticEquivalentLoadP0_N: maxP0,
    staticSafetyFactorS0,
    L10MillionRevs,
    L10hHours,
    reliabilityFactorA1: a1,
    LnaMillionRevs,
    LnahHours,
  };
}
