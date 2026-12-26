// Wave 15 Item 3 (#2343): ASME BPVC Sec. VIII Div. 1 Appendix 2 Bolted Flange
// & Gasket Seating Load, Bolt Area, Flange Moment & Assembly Torque Calculator.
//
// Benchmarks Siemens NX / SolidWorks / PV Elite / ASME BPVC Sec. VIII Div. 1 App. 2 & ASME PCC-1.

import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

export type AsmeGasketMaterialId =
  | 'epdm-elastomer'
  | 'ptfe-solid'
  | 'compressed-fiber'
  | 'spiral-wound-graphite'
  | 'spiral-wound-ss'
  | 'ring-joint-metallic';

export interface AsmeGasketMaterial {
  readonly id: AsmeGasketMaterialId;
  readonly name: string;
  /** ASME Table 2-5.1 gasket maintenance factor m (dimensionless). */
  readonly gasketFactorM: number;
  /** ASME Table 2-5.1 minimum design seating stress y in MPa. */
  readonly minSeatingStressMPa: number;
  /** Maximum allowable gasket compressive crush stress in MPa (ASME PCC-1). */
  readonly maxCrushStressMPa: number;
}

export const ASME_GASKET_MATERIALS: Readonly<Record<AsmeGasketMaterialId, AsmeGasketMaterial>> = {
  'epdm-elastomer': {
    id: 'epdm-elastomer',
    name: 'EPDM Elastomer (75 Shore A)',
    gasketFactorM: 1.0,
    minSeatingStressMPa: 1.4,
    maxCrushStressMPa: 15,
  },
  'ptfe-solid': {
    id: 'ptfe-solid',
    name: 'Solid PTFE Flat Gasket (3.2 mm)',
    gasketFactorM: 2.0,
    minSeatingStressMPa: 11.0,
    maxCrushStressMPa: 65,
  },
  'compressed-fiber': {
    id: 'compressed-fiber',
    name: 'Compressed Non-Asbestos Fiber (1.6 mm)',
    gasketFactorM: 2.75,
    minSeatingStressMPa: 25.5,
    maxCrushStressMPa: 120,
  },
  'spiral-wound-graphite': {
    id: 'spiral-wound-graphite',
    name: 'Spiral-Wound Flexible Graphite Filled (SS316)',
    gasketFactorM: 3.0,
    minSeatingStressMPa: 69.0,
    maxCrushStressMPa: 240,
  },
  'spiral-wound-ss': {
    id: 'spiral-wound-ss',
    name: 'Spiral-Wound Metallic (SS316/PTFE)',
    gasketFactorM: 3.0,
    minSeatingStressMPa: 69.0,
    maxCrushStressMPa: 310,
  },
  'ring-joint-metallic': {
    id: 'ring-joint-metallic',
    name: 'Metallic Octagonal Ring-Type Joint (RTJ Soft Iron/SS)',
    gasketFactorM: 5.5,
    minSeatingStressMPa: 124.1,
    maxCrushStressMPa: 450,
  },
};

export interface AsmeBoltedFlangeSpec {
  readonly gasket: AsmeGasketMaterialId | AsmeGasketMaterial;
  /** Gasket contact inner diameter d_gi in mm. */
  readonly gasketInnerDiameterMM: number;
  /** Gasket contact outer diameter d_go in mm (> d_gi). */
  readonly gasketOuterDiameterMM: number;
  /** Flange bolt circle diameter C in mm (> d_go). */
  readonly boltCircleDiameterMM: number;
  /** Optional flange inside bore diameter B in mm (default: gasketInnerDiameterMM). */
  readonly flangeBoreDiameterMM?: number;
  /** Number of flange bolts/studs (>= 4). */
  readonly boltCount: number;
  /** Nominal bolt diameter d_b in mm (e.g. 16, 20, 24). */
  readonly boltNominalDiameterMM: number;
  /** Single-bolt tensile root/stress area in mm^2 (if omitted, uses ISO coarse approximation ~0.58 * d^2). */
  readonly singleBoltRootAreaMM2?: number;
  /** Internal design pressure P in MPa (1 bar = 0.1 MPa). */
  readonly designPressureMPa: number;
  /** Allowable bolt stress at ambient seating temperature Sa in MPa (e.g. 172 MPa for SA-193 B7). */
  readonly boltAllowableAmbientMPa: number;
  /** Allowable bolt stress at operating temperature Sb in MPa (defaults to boltAllowableAmbientMPa). */
  readonly boltAllowableOperatingMPa?: number;
  /** Assembly nut friction factor K for torque estimation (default: 0.17 lubricated stud). */
  readonly nutFactorK?: number;
}

export interface AsmeBoltedFlangeResult {
  readonly gasketName: string;
  /** Full gasket contact width N = (d_go - d_gi)/2 in mm. */
  readonly gasketWidthNMM: number;
  /** ASME basic seating width b0 = N/2 and effective seating width b (mm). */
  readonly basicSeatingWidthB0MM: number;
  readonly effectiveSeatingWidthBMM: number;
  /** Effective gasket reaction diameter G in mm. */
  readonly gasketReactionDiameterGMM: number;
  /** Hydrostatic end force H = (pi/4)*G^2*P (N) and gasket operating compression Hp = 2*pi*b*G*m*P (N). */
  readonly hydrostaticEndForceN: number;
  readonly gasketOperatingForceHpN: number;
  /** Minimum required bolt load in operating condition Wm1 = H + Hp (N). */
  readonly operatingBoltLoadWm1N: number;
  /** Minimum required bolt load in gasket seating condition Wm2 = pi*b*G*y (N). */
  readonly seatingBoltLoadWm2N: number;
  readonly governingBoltLoadCase: 'operating-Wm1' | 'seating-Wm2';
  /** Total required bolt root area Am and total provided bolt root area Ab (mm^2). */
  readonly requiredBoltAreaAmMM2: number;
  readonly providedBoltAreaAbMM2: number;
  readonly boltAreaUtilization: number;
  readonly passesBoltAreaCheck: boolean;
  /** ASME App. 2 flange design seating bolt load W = 0.5*(Am + Ab)*Sa (N). */
  readonly designSeatingBoltLoadWN: number;
  /** Full-face gasket seating compressive stress (MPa) and crush safety factor. */
  readonly gasketSeatingStressMPa: number;
  readonly gasketCrushSafetyFactor: number;
  readonly passesGasketCrushCheck: boolean;
  /** ASME App. 2 total flange bending moments in operating and gasket seating conditions (N*mm). */
  readonly operatingFlangeMomentNmm: number;
  readonly seatingFlangeMomentNmm: number;
  /** Target assembly bolt preload per stud (N) and tightening torque per stud (N*m). */
  readonly targetPreloadPerBoltN: number;
  readonly targetTorquePerBoltNm: number;
}

/**
 * Evaluates a bolted pressure-vessel / piping flange joint per ASME BPVC Sec. VIII Div. 1
 * Appendix 2 and ASME PCC-1 (effective gasket width, Wm1/Wm2 bolt loads, bolt area adequacy,
 * gasket crush safety, flange moments, and target assembly torque).
 */
export function analyzeAsmeBoltedFlange(
  spec: AsmeBoltedFlangeSpec,
): AsmeBoltedFlangeResult {
  assertAllFiniteFields(spec, 'analyzeAsmeBoltedFlange');
  const gasket =
    typeof spec.gasket === 'string'
      ? assertOwnKey(ASME_GASKET_MATERIALS, spec.gasket, 'gasket')
      : spec.gasket;
  const dgi = spec.gasketInnerDiameterMM;
  const dgo = spec.gasketOuterDiameterMM;
  const C = spec.boltCircleDiameterMM;
  const B = spec.flangeBoreDiameterMM ?? dgi;
  const nb = Math.floor(spec.boltCount);
  const db = spec.boltNominalDiameterMM;
  const P = spec.designPressureMPa;
  const Sa = spec.boltAllowableAmbientMPa;
  const Sb = spec.boltAllowableOperatingMPa ?? Sa;
  const K = spec.nutFactorK ?? 0.17;

  if (!(dgi > 0) || !(dgo > dgi) || !(C > dgo) || !(B > 0 && B <= dgi) || nb < 4 || !(db > 0)) {
    throw new Error('AsmeBoltedFlangeSpec requires 0 < B <= d_gi < d_go < boltCircleDiameter, boltCount >= 4, and positive boltNominalDiameterMM.');
  }
  if (P < 0 || !(Sa > 0) || !(Sb > 0) || !(K > 0)) {
    throw new Error('AsmeBoltedFlangeSpec requires non-negative designPressureMPa and positive allowable stresses & nutFactorK.');
  }

  // ASME Appendix 2 Table 2-5.2 gasket seating width rules:
  // Octagonal / oval metallic ring-joint (RTJ) uses b0 = w / 8 (where w = N); raised-face flat gaskets use b0 = N / 2.
  const N = 0.5 * (dgo - dgi);
  const isRingJoint = gasket.id === 'ring-joint-metallic';
  const b0 = isRingJoint ? N / 8 : 0.5 * N;
  const b = b0 <= 6.35 ? b0 : 2.52 * Math.sqrt(b0);
  const G = b0 <= 6.35 ? 0.5 * (dgi + dgo) : dgo - 2 * b;

  // Bolt loads Wm1 (operating) & Wm2 (gasket seating)
  const H = 0.25 * Math.PI * G * G * P;
  const Hp = 2 * Math.PI * b * G * gasket.gasketFactorM * P;
  const Wm1 = H + Hp;
  const Wm2 = Math.PI * b * G * gasket.minSeatingStressMPa;

  const am1 = Wm1 / Sb;
  const am2 = Wm2 / Sa;
  const Am = Math.max(am1, am2);
  const governingBoltLoadCase: 'operating-Wm1' | 'seating-Wm2' = am1 >= am2 ? 'operating-Wm1' : 'seating-Wm2';

  const singleBoltArea = spec.singleBoltRootAreaMM2 ?? 0.58 * db * db;
  if (!(singleBoltArea > 0)) throw new Error('singleBoltRootAreaMM2 must be positive.');
  const Ab = nb * singleBoltArea;
  const boltAreaUtilization = Am / Ab;
  const passesBoltAreaCheck = Ab >= Am - 1e-9;

  // ASME Appendix 2 flange design seating bolt load W = 0.5 * (Am + Ab) * Sa
  const Wdesign = 0.5 * (Am + Ab) * Sa;

  // Full gasket contact area for crush verification
  // At elevated operating temperature (Sb < Sa), ambient assembly preload must be scaled by Sa / Sb
  // (i.e. Am * Sa >= Wm1 * Sa / Sb) so hot creep/relaxation retains the required operating load Wm1.
  const fullGasketAreaMM2 = 0.25 * Math.PI * (dgo * dgo - dgi * dgi);
  const targetTotalBoltLoad = Math.max(Wm1, Wm2, Wm1 * (Sa / Sb));
  const gasketSeatingStressMPa = Math.max(Wdesign, targetTotalBoltLoad) / fullGasketAreaMM2;
  const gasketCrushSafetyFactor = gasketSeatingStressMPa > 1e-12
    ? gasket.maxCrushStressMPa / gasketSeatingStressMPa
    : Infinity;

  // ASME Appendix 2 flange moments (HD, HT, HG decomposition)
  const HD = 0.25 * Math.PI * B * B * P;
  const HT = H - HD;
  const HG = Wm1 - H;
  const hG = 0.5 * (C - G);
  const hD = 0.5 * (C - B);
  const hT = 0.5 * (hD + hG);

  const operatingFlangeMomentNmm = HD * hD + HT * hT + HG * hG;
  const seatingFlangeMomentNmm = Wdesign * hG;

  const targetPreloadPerBoltN = targetTotalBoltLoad / nb;
  const targetTorquePerBoltNm = (K * targetPreloadPerBoltN * db) / 1000;

  return {
    gasketName: gasket.name,
    gasketWidthNMM: N,
    basicSeatingWidthB0MM: b0,
    effectiveSeatingWidthBMM: b,
    gasketReactionDiameterGMM: G,
    hydrostaticEndForceN: H,
    gasketOperatingForceHpN: Hp,
    operatingBoltLoadWm1N: Wm1,
    seatingBoltLoadWm2N: Wm2,
    governingBoltLoadCase,
    requiredBoltAreaAmMM2: Am,
    providedBoltAreaAbMM2: Ab,
    boltAreaUtilization,
    passesBoltAreaCheck,
    designSeatingBoltLoadWN: Wdesign,
    gasketSeatingStressMPa,
    gasketCrushSafetyFactor,
    passesGasketCrushCheck: gasketCrushSafetyFactor >= 1.0,
    operatingFlangeMomentNmm,
    seatingFlangeMomentNmm,
    targetPreloadPerBoltN,
    targetTorquePerBoltNm,
  };
}
