// Wave 8 Item 3 (#2289): VDI 2230 / ISO 898-1 / Shigley Bolted Joint Preload, Stiffness,
// Separation, Goodman Fatigue & Eccentric Bolt-Group Shear Calculator.
//
// Provides closed-form engineering calculations for:
//   1. ISO 261 / ISO 898-1 metric coarse thread stress areas & fastener property classes (4.6..12.9, A2-70, A4-80)
//   2. Preloaded bolted joint stiffness (bolt shank/thread + multi-layer Shigley/VDI 2230 conical frustum members)
//   3. Proof-load, load-factor, joint-separation, under-head bearing, friction slip, and Modified Goodman fatigue safety factors
//   4. Arbitrary 2D eccentric bolt-group primary + torsional secondary shear & plate bearing analysis

import { assertAllFiniteFields, assertFinite, assertOwnKey } from '../internal/validation.js';

export type IsoMetricThreadSize =
  | 'M3'
  | 'M4'
  | 'M5'
  | 'M6'
  | 'M8'
  | 'M10'
  | 'M12'
  | 'M14'
  | 'M16'
  | 'M20'
  | 'M24'
  | 'M30';

export type IsoBoltPropertyClass =
  | '4.6'
  | '5.8'
  | '8.8'
  | '9.8'
  | '10.9'
  | '12.9'
  | 'A2-70'
  | 'A4-80';

export interface IsoMetricThreadSpec {
  readonly size: IsoMetricThreadSize;
  /** Nominal major diameter d in mm. */
  readonly nominalDiameterMM: number;
  /** Coarse thread pitch p in mm. */
  readonly pitchMM: number;
  /** Minor root diameter d3 in mm. */
  readonly minorDiameterMM: number;
  /** Standard hex head washer-face bearing diameter dw in mm (~1.5 d). */
  readonly washerFaceDiameterMM: number;
  /** Standard medium clearance hole diameter dh (ISO 273) in mm. */
  readonly clearanceHoleDiameterMM: number;
  /** Nominal unthreaded shank cross-sectional area Ad = pi/4 * d^2 (mm^2). */
  readonly shankAreaMM2: number;
  /** ISO 898-1 tensile stress area At = pi/4 * (d - 0.9382*p)^2 (mm^2). */
  readonly tensileStressAreaMM2: number;
}

export interface IsoBoltPropertyClassSpec {
  readonly propertyClass: IsoBoltPropertyClass;
  /** Proof strength Sp in MPa. */
  readonly proofStrengthMPa: number;
  /** Minimum yield strength Sy in MPa. */
  readonly yieldStrengthMPa: number;
  /** Minimum ultimate tensile strength Sut in MPa. */
  readonly ultimateStrengthMPa: number;
  /** Fully corrected rolled-thread endurance limit Se in MPa (Shigley Table 8-17). */
  readonly enduranceLimitMPa: number;
  /** Elastic modulus Eb in MPa. */
  readonly elasticModulusMPa: number;
}

function makeMetricThread(
  size: IsoMetricThreadSize,
  d: number,
  p: number,
  dw: number,
  dh: number,
): IsoMetricThreadSpec {
  const d3 = d - 1.22687 * p;
  const shankAreaMM2 = (Math.PI / 4) * d * d;
  const dEff = d - 0.9382 * p;
  const tensileStressAreaMM2 = (Math.PI / 4) * dEff * dEff;
  return {
    size,
    nominalDiameterMM: d,
    pitchMM: p,
    minorDiameterMM: d3,
    washerFaceDiameterMM: dw,
    clearanceHoleDiameterMM: dh,
    shankAreaMM2,
    tensileStressAreaMM2,
  };
}

/**
 * ISO 261 / ISO 898-1 / ISO 273 standard metric coarse fastener dimensions and stress areas.
 */
export const ISO_METRIC_COARSE_THREADS: Readonly<Record<IsoMetricThreadSize, IsoMetricThreadSpec>> = {
  M3: makeMetricThread('M3', 3, 0.5, 5.5, 3.4),
  M4: makeMetricThread('M4', 4, 0.7, 7.0, 4.5),
  M5: makeMetricThread('M5', 5, 0.8, 8.0, 5.5),
  M6: makeMetricThread('M6', 6, 1.0, 10.0, 6.6),
  M8: makeMetricThread('M8', 8, 1.25, 13.0, 9.0),
  M10: makeMetricThread('M10', 10, 1.5, 16.0, 11.0),
  M12: makeMetricThread('M12', 12, 1.75, 18.0, 13.5),
  M14: makeMetricThread('M14', 14, 2.0, 21.0, 15.5),
  M16: makeMetricThread('M16', 16, 2.0, 24.0, 17.5),
  M20: makeMetricThread('M20', 20, 2.5, 30.0, 22.0),
  M24: makeMetricThread('M24', 24, 3.0, 36.0, 26.0),
  M30: makeMetricThread('M30', 30, 3.5, 46.0, 33.0),
};

/**
 * ISO 898-1 (carbon/alloy steel) and ISO 3506 (stainless steel) bolt property classes.
 */
export const ISO_BOLT_PROPERTY_CLASSES: Readonly<Record<IsoBoltPropertyClass, IsoBoltPropertyClassSpec>> = {
  '4.6': {
    propertyClass: '4.6',
    proofStrengthMPa: 225,
    yieldStrengthMPa: 240,
    ultimateStrengthMPa: 400,
    enduranceLimitMPa: 112,
    elasticModulusMPa: 207_000,
  },
  '5.8': {
    propertyClass: '5.8',
    proofStrengthMPa: 380,
    yieldStrengthMPa: 420,
    ultimateStrengthMPa: 520,
    enduranceLimitMPa: 130,
    elasticModulusMPa: 207_000,
  },
  '8.8': {
    propertyClass: '8.8',
    proofStrengthMPa: 600,
    yieldStrengthMPa: 660,
    ultimateStrengthMPa: 830,
    enduranceLimitMPa: 129,
    elasticModulusMPa: 207_000,
  },
  '9.8': {
    propertyClass: '9.8',
    proofStrengthMPa: 650,
    yieldStrengthMPa: 720,
    ultimateStrengthMPa: 900,
    enduranceLimitMPa: 140,
    elasticModulusMPa: 207_000,
  },
  '10.9': {
    propertyClass: '10.9',
    proofStrengthMPa: 830,
    yieldStrengthMPa: 940,
    ultimateStrengthMPa: 1040,
    enduranceLimitMPa: 162,
    elasticModulusMPa: 207_000,
  },
  '12.9': {
    propertyClass: '12.9',
    proofStrengthMPa: 970,
    yieldStrengthMPa: 1100,
    ultimateStrengthMPa: 1220,
    enduranceLimitMPa: 190,
    elasticModulusMPa: 207_000,
  },
  'A2-70': {
    propertyClass: 'A2-70',
    proofStrengthMPa: 410,
    yieldStrengthMPa: 450,
    ultimateStrengthMPa: 700,
    enduranceLimitMPa: 115,
    elasticModulusMPa: 193_000,
  },
  'A4-80': {
    propertyClass: 'A4-80',
    proofStrengthMPa: 540,
    yieldStrengthMPa: 600,
    ultimateStrengthMPa: 800,
    enduranceLimitMPa: 130,
    elasticModulusMPa: 193_000,
  },
};

export interface ClampedMemberLayer {
  readonly name?: string;
  /** Layer thickness in mm. */
  readonly thicknessMM: number;
  /** Layer elastic modulus E in MPa (e.g. 207000 steel, 69000 Al6061, 110000 cast iron). */
  readonly elasticModulusMPa: number;
  /** Optional compressive yield/crushing limit in MPa for under-head bearing check. */
  readonly bearingLimitMPa?: number;
}

export interface BoltedJointSpec {
  readonly thread: IsoMetricThreadSize | IsoMetricThreadSpec;
  readonly propertyClass: IsoBoltPropertyClass | IsoBoltPropertyClassSpec;
  /**
   * Clamped member stack from bolt head side to nut/tapped-hole side.
   * Total grip length L = sum(layer.thicknessMM).
   */
  readonly layers: readonly ClampedMemberLayer[];
  /**
   * Unthreaded bolt shank length inside the grip (mm).
   * If omitted, defaults to standard ISO bolt thread length: LT = 2*d + 6 (for L <= 125mm),
   * and unthreaded grip length ld = max(0, boltLength - LT) clamped to [0, gripLength].
   */
  readonly unthreadedGripLengthMM?: number;
  /** Optional total bolt length (mm) used to auto-compute unthreadedGripLengthMM if omitted. */
  readonly boltLengthMM?: number;
  /** Joint connection type (default: 'reusable' -> Fi = 0.75 * Fp; 'permanent' -> Fi = 0.90 * Fp). */
  readonly jointType?: 'reusable' | 'permanent';
  /** Optional explicit initial preload Fi in N (overrides default 0.75/0.90 * Fp). */
  readonly preloadN?: number;
  /** Torque nut factor K for T = K * Fi * d (default: 0.20 dry black/unplated steel). */
  readonly torqueCoefficientK?: number;
  /** Conical pressure frustum half-apex angle alpha in degrees (default: 30 deg per Shigley/VDI). */
  readonly frustumHalfAngleDeg?: number;
  /** Optional custom washer-face diameter dw in mm (defaults to 1.5*d / ISO hex head). */
  readonly washerFaceDiameterMM?: number;
  /** Optional custom clearance hole diameter dh in mm (defaults to ISO 273 medium). */
  readonly holeDiameterMM?: number;
  /** Maximum external tensile axial load P_max per bolt in N (default: 0). */
  readonly externalAxialLoadMaxN: number;
  /** Minimum external tensile axial load P_min per bolt in N for fatigue (default: 0). */
  readonly externalAxialLoadMinN?: number;
  /** Optional transverse shear load per bolt for friction-grip slip check (N). */
  readonly transverseShearLoadN?: number;
  /** Friction coefficient between clamped interface plates (default: 0.15). */
  readonly interfaceFrictionMu?: number;
}

export interface BoltedJointResult {
  readonly threadSize: string;
  readonly propertyClass: string;
  readonly gripLengthMM: number;
  readonly unthreadedGripLengthMM: number;
  readonly threadedGripLengthMM: number;
  /** Bolt axial stiffness kb in N/mm. */
  readonly boltStiffnessNPerMM: number;
  /** Clamped member frustum stiffness km in N/mm. */
  readonly memberStiffnessNPerMM: number;
  /** Joint stiffness constant C = kb / (kb + km). */
  readonly jointStiffnessConstantC: number;
  /** Proof load Fp = At * Sp in N. */
  readonly proofLoadN: number;
  /** Applied preload Fi in N. */
  readonly preloadN: number;
  /** Preload as fraction of proof load (Fi / Fp). */
  readonly preloadRatio: number;
  /** Required tightening torque T = K * Fi * d in N*m. */
  readonly tighteningTorqueNm: number;
  /** Peak bolt tensile force Fb_max = Fi + C * P_max in N. */
  readonly maxBoltLoadN: number;
  /** Minimum residual clamping force Fm_min = Fi - (1 - C) * P_max in N. */
  readonly minMemberClampLoadN: number;
  /** True if the joint remains closed under P_max (Fm_min > 0). */
  readonly jointRemainsClosed: boolean;
  /** Peak bolt tensile stress sigma_max = Fb_max / At in MPa. */
  readonly maxBoltStressMPa: number;
  /** Preload tensile stress sigma_i = Fi / At in MPa. */
  readonly preloadStressMPa: number;
  /** Alternating fatigue stress sigma_a = C*(P_max - P_min)/(2*At) in MPa. */
  readonly alternatingStressMPa: number;
  /** Mean fatigue stress sigma_m = sigma_i + C*(P_max + P_min)/(2*At) in MPa. */
  readonly meanStressMPa: number;
  /** Static proof-strength safety factor np = Sp / sigma_max. */
  readonly proofSafetyFactor: number;
  /** Shigley static load factor nL = (Sp*At - Fi) / (C * P_max) (Infinity if P_max <= 0). */
  readonly loadSafetyFactor: number;
  /** Joint decompression / separation safety factor n0 = Fi / (P_max * (1 - C)). */
  readonly separationSafetyFactor: number;
  /** Modified Goodman fatigue safety factor nf starting from preload state (Infinity if alternatingStress == 0). */
  readonly fatigueSafetyFactorGoodman: number;
  /** Under-head bearing pressure on top clamped layer in MPa. */
  readonly underHeadBearingStressMPa: number;
  /** Friction-grip slip resistance F_slip = mu * max(0, Fm_min) in N. */
  readonly frictionSlipCapacityN: number;
  /** Slip safety factor F_slip / transverseShearLoadN (Infinity if no transverse shear). */
  readonly slipSafetyFactor: number;
  /** Summary pass flag: closed joint, proof SF >= 1.0, separation SF >= 1.0, fatigue SF >= 1.0, slip SF >= 1.0. */
  readonly passesAllChecks: boolean;
}

/**
 * Exact Shigley Eq. 8-20 analytical stiffness of one conical frustum slice
 * spanning axial thickness `t`, inner hole diameter `d`, small-end outer diameter `D`,
 * elastic modulus `E`, and half-apex cone angle `alphaRad`.
 */
export function computeConicalFrustumStiffness(
  elasticModulusMPa: number,
  holeDiameterMM: number,
  smallEndOuterDiameterMM: number,
  thicknessMM: number,
  alphaRad: number,
): number {
  assertFinite(elasticModulusMPa, 'elasticModulusMPa');
  assertFinite(holeDiameterMM, 'holeDiameterMM');
  assertFinite(smallEndOuterDiameterMM, 'smallEndOuterDiameterMM');
  assertFinite(thicknessMM, 'thicknessMM');
  assertFinite(alphaRad, 'alphaRad');
  if (!(thicknessMM > 0)) return Infinity;
  const tanA = Math.tan(alphaRad);
  const d = holeDiameterMM;
  const D = Math.max(smallEndOuterDiameterMM, d + 1e-3);
  const t = thicknessMM;
  const num = (2 * t * tanA + D - d) * (D + d);
  const den = (2 * t * tanA + D + d) * (D - d);
  const lnTerm = Math.log(num / den);
  if (!(lnTerm > 1e-15)) return Infinity;
  return (Math.PI * elasticModulusMPa * d * tanA) / lnTerm;
}

/**
 * Analyzes a preloaded ISO metric bolted joint per VDI 2230 / ISO 898-1 / Shigley.
 */
export function analyzeBoltedJoint(spec: BoltedJointSpec): BoltedJointResult {
  assertAllFiniteFields(spec, 'analyzeBoltedJoint');
  if (spec.layers.length === 0) {
    throw new Error('BoltedJointSpec requires at least one clamped member layer.');
  }
  const thread = typeof spec.thread === 'string'
    ? assertOwnKey(ISO_METRIC_COARSE_THREADS, spec.thread, 'thread')
    : spec.thread;
  const cls = typeof spec.propertyClass === 'string'
    ? assertOwnKey(ISO_BOLT_PROPERTY_CLASSES, spec.propertyClass, 'propertyClass')
    : spec.propertyClass;

  const gripLengthMM = spec.layers.reduce((acc, l) => {
    if (!(l.thicknessMM > 0) || !(l.elasticModulusMPa > 0)) {
      throw new Error('Every clamped layer must have positive thicknessMM and elasticModulusMPa.');
    }
    return acc + l.thicknessMM;
  }, 0);

  // Determine unthreaded vs threaded length inside grip
  let ld: number;
  if (spec.unthreadedGripLengthMM !== undefined) {
    ld = Math.min(gripLengthMM, Math.max(0, spec.unthreadedGripLengthMM));
  } else if (spec.boltLengthMM !== undefined) {
    const d = thread.nominalDiameterMM;
    const threadLen = spec.boltLengthMM <= 125 ? 2 * d + 6 : spec.boltLengthMM <= 200 ? 2 * d + 12 : 2 * d + 25;
    ld = Math.min(gripLengthMM, Math.max(0, spec.boltLengthMM - threadLen));
  } else {
    // Fully threaded grip conservative default when bolt length is unspecified
    ld = 0;
  }
  const lt = Math.max(0, gripLengthMM - ld);

  // Bolt stiffness kb (N/mm)
  const boltCompliance =
    ld / (thread.shankAreaMM2 * cls.elasticModulusMPa) +
    lt / (thread.tensileStressAreaMM2 * cls.elasticModulusMPa);
  const boltStiffnessNPerMM = 1 / boltCompliance;

  // Multi-layer clamped member frustum stiffness km (N/mm)
  // Symmetric double-cone pressure distribution expanding from z = 0 (head) and z = L (nut)
  // to the midplane z = L / 2.
  const alphaDeg = spec.frustumHalfAngleDeg ?? 30;
  const alphaRad = (alphaDeg * Math.PI) / 180;
  const tanA = Math.tan(alphaRad);
  const dw = spec.washerFaceDiameterMM ?? thread.washerFaceDiameterMM;
  const dh = spec.holeDiameterMM ?? thread.nominalDiameterMM;
  const midZ = gripLengthMM * 0.5;

  let memberCompliance = 0;
  let zCursor = 0;
  for (const layer of spec.layers) {
    const z0 = zCursor;
    const z1 = zCursor + layer.thicknessMM;
    zCursor = z1;

    // Split layer at midZ if it straddles the midplane
    const subSlices: Array<[number, number]> =
      z0 < midZ && z1 > midZ ? [[z0, midZ], [midZ, z1]] : [[z0, z1]];

    for (const [a, b] of subSlices) {
      const tSlice = b - a;
      if (tSlice <= 1e-12) continue;
      const isUpperHalf = (a + b) * 0.5 <= midZ;
      // Distance from nearest bearing face (z = 0 for upper half, z = L for lower half)
      const distFromFace = isUpperHalf ? a : gripLengthMM - b;
      const smallEndD = dw + 2 * distFromFace * tanA;
      const kSlice = computeConicalFrustumStiffness(
        layer.elasticModulusMPa,
        dh,
        smallEndD,
        tSlice,
        alphaRad,
      );
      memberCompliance += 1 / kSlice;
    }
  }
  const memberStiffnessNPerMM = 1 / memberCompliance;

  // Joint stiffness constant C
  const jointStiffnessConstantC = boltStiffnessNPerMM / (boltStiffnessNPerMM + memberStiffnessNPerMM);

  // Proof load & preload
  const proofLoadN = thread.tensileStressAreaMM2 * cls.proofStrengthMPa;
  const defaultPreloadFactor = spec.jointType === 'permanent' ? 0.90 : 0.75;
  const preloadN = spec.preloadN ?? defaultPreloadFactor * proofLoadN;
  const preloadRatio = preloadN / proofLoadN;

  // Tightening torque T = K * Fi * d (d in meters -> divide by 1000)
  const K = spec.torqueCoefficientK ?? 0.20;
  const tighteningTorqueNm = (K * preloadN * thread.nominalDiameterMM) / 1000;

  // External axial loading
  const pMax = Math.max(0, spec.externalAxialLoadMaxN);
  const pMin = Math.min(pMax, Math.max(0, spec.externalAxialLoadMinN ?? 0));

  const rawMinClampN = preloadN - (1 - jointStiffnessConstantC) * pMax;
  const jointRemainsClosed = rawMinClampN > 0;
  // Once external tension exceeds separation load (Fext > Fsep), members carry zero clamping load
  // and the bolt carries 100% of the external tensile load (#4392).
  const minMemberClampLoadN = Math.max(0, rawMinClampN);
  const maxBoltLoadN = jointRemainsClosed
    ? preloadN + jointStiffnessConstantC * pMax
    : Math.max(preloadN, pMax);
  const minBoltLoadN = preloadN - (1 - jointStiffnessConstantC) * pMin > 0
    ? preloadN + jointStiffnessConstantC * pMin
    : Math.max(preloadN, pMin);

  // Stresses in MPa (N / mm^2)
  const At = thread.tensileStressAreaMM2;
  const preloadStressMPa = preloadN / At;
  const maxBoltStressMPa = maxBoltLoadN / At;
  const minBoltStressMPa = minBoltLoadN / At;
  const alternatingStressMPa = (maxBoltStressMPa - minBoltStressMPa) / 2;
  const meanStressMPa = (maxBoltStressMPa + minBoltStressMPa) / 2;

  // Safety factors
  const proofSafetyFactor = maxBoltStressMPa > 0 ? cls.proofStrengthMPa / maxBoltStressMPa : Infinity;
  const loadSafetyFactor =
    pMax > 0 && jointStiffnessConstantC > 0
      ? (proofLoadN - preloadN) / (jointStiffnessConstantC * pMax)
      : Infinity;
  const separationSafetyFactor =
    pMax > 0 && 1 - jointStiffnessConstantC > 1e-12
      ? preloadN / (pMax * (1 - jointStiffnessConstantC))
      : Infinity;

  // Shigley Eq. 8-38 Modified Goodman fatigue safety factor along the preload load line
  let fatigueSafetyFactorGoodman: number;
  if (alternatingStressMPa <= 1e-12) {
    fatigueSafetyFactorGoodman = Infinity;
  } else {
    const denom = cls.ultimateStrengthMPa * alternatingStressMPa +
      cls.enduranceLimitMPa * (meanStressMPa - preloadStressMPa);
    fatigueSafetyFactorGoodman =
      denom > 1e-12
        ? (cls.enduranceLimitMPa * (cls.ultimateStrengthMPa - preloadStressMPa)) / denom
        : Infinity;
  }

  // Under-head bearing stress on top clamped layer
  const bearingHoleD = spec.holeDiameterMM ?? thread.clearanceHoleDiameterMM;
  const bearingAreaMM2 = Math.max(1e-6, (Math.PI / 4) * (dw * dw - bearingHoleD * bearingHoleD));
  const underHeadBearingStressMPa = maxBoltLoadN / bearingAreaMM2;

  // Friction-grip transverse slip check
  const mu = spec.interfaceFrictionMu ?? 0.15;
  const frictionSlipCapacityN = mu * Math.max(0, minMemberClampLoadN);
  const shearN = Math.max(0, spec.transverseShearLoadN ?? 0);
  const slipSafetyFactor = shearN > 0 ? frictionSlipCapacityN / shearN : Infinity;

  const topLayerBearingLimit = spec.layers[0].bearingLimitMPa;
  const bearingOk = topLayerBearingLimit === undefined || underHeadBearingStressMPa <= topLayerBearingLimit;

  const passesAllChecks =
    jointRemainsClosed &&
    proofSafetyFactor >= 1.0 &&
    separationSafetyFactor >= 1.0 &&
    fatigueSafetyFactorGoodman >= 1.0 &&
    slipSafetyFactor >= 1.0 &&
    bearingOk;

  return {
    threadSize: thread.size,
    propertyClass: cls.propertyClass,
    gripLengthMM,
    unthreadedGripLengthMM: ld,
    threadedGripLengthMM: lt,
    boltStiffnessNPerMM,
    memberStiffnessNPerMM,
    jointStiffnessConstantC,
    proofLoadN,
    preloadN,
    preloadRatio,
    tighteningTorqueNm,
    maxBoltLoadN,
    minMemberClampLoadN,
    jointRemainsClosed,
    maxBoltStressMPa,
    preloadStressMPa,
    alternatingStressMPa,
    meanStressMPa,
    proofSafetyFactor,
    loadSafetyFactor,
    separationSafetyFactor,
    fatigueSafetyFactorGoodman,
    underHeadBearingStressMPa,
    frictionSlipCapacityN,
    slipSafetyFactor,
    passesAllChecks,
  };
}

export interface BoltGroupMemberSpec {
  readonly id: string;
  /** Bolt center X coordinate in mm. */
  readonly xMM: number;
  /** Bolt center Y coordinate in mm. */
  readonly yMM: number;
  /** Nominal shear shank diameter in mm (or ISO size). */
  readonly diameterMM: number;
  /** Optional ISO property class for shear yield SF calculation (default: '8.8'). */
  readonly propertyClass?: IsoBoltPropertyClass;
  /** True if shear plane passes through threaded section (uses At instead of Ad, default: false). */
  readonly threadsInShearPlane?: boolean;
  /** Number of active shear planes (1 = single shear, 2 = double shear, default: 1). */
  readonly shearPlanes?: number;
}

export interface EccentricBoltGroupSpec {
  readonly bolts: readonly BoltGroupMemberSpec[];
  /** Applied in-plane force [Fx, Fy] in N. */
  readonly appliedForceN: readonly [number, number];
  /** Line-of-action application point [Px, Py] in mm. */
  readonly applicationPointMM: readonly [number, number];
  /** Optional pure in-plane applied torque Mz in N*m (CCW positive). */
  readonly appliedMomentNm?: number;
  /** Optional clamped plate thickness in mm for bearing stress calculation. */
  readonly plateThicknessMM?: number;
}

export interface BoltGroupMemberResult {
  readonly id: string;
  readonly positionMM: readonly [number, number];
  readonly radiusFromCentroidMM: number;
  readonly shearAreaMM2: number;
  /** Direct (primary) shear force vector [Fx', Fy'] in N. */
  readonly primaryShearN: readonly [number, number];
  /** Torsional (secondary) shear force vector [Fx'', Fy''] in N. */
  readonly secondaryShearN: readonly [number, number];
  /** Resultant shear force vector [Fx, Fy] in N. */
  readonly totalShearN: readonly [number, number];
  /** Resultant shear force magnitude in N. */
  readonly resultantForceN: number;
  /** Average shear stress tau = F / (shearPlanes * shearArea) in MPa. */
  readonly shearStressMPa: number;
  /** von Mises shear yield safety factor (0.577 * Sy / tau). */
  readonly shearYieldSafetyFactor: number;
  /** Plate bearing stress F / (d * t) in MPa (0 if plateThicknessMM omitted). */
  readonly plateBearingStressMPa: number;
}

export interface EccentricBoltGroupResult {
  /** Area-weighted centroid [xc, yc] of the bolt pattern in mm. */
  readonly centroidMM: readonly [number, number];
  /** Total eccentric moment M_c about the bolt group centroid in N*mm (CCW positive). */
  readonly eccentricMomentNmm: number;
  /** Area-weighted polar second moment sum(A_i * r_i^2) in mm^4. */
  readonly polarMomentMM4: number;
  /** Per-bolt load & stress breakdown. */
  readonly bolts: readonly BoltGroupMemberResult[];
  /** ID of the most heavily stressed bolt (minimum shear yield SF / highest shear stress). */
  readonly criticalBoltId: string;
  readonly maxResultantForceN: number;
  readonly maxShearStressMPa: number;
  readonly minShearYieldSafetyFactor: number;
  /** Static force and moment equilibrium residuals (should be ~0). */
  readonly equilibriumResidual: {
    readonly forceN: number;
    readonly momentNmm: number;
  };
}

/**
 * Solves primary direct shear + secondary torsional moment shear on an arbitrary 2D
 * eccentrically loaded bolt pattern (Shigley Ch. 8 / AISC Elastic Method).
 */
export function analyzeBoltGroupEccentricShear(
  spec: EccentricBoltGroupSpec,
): EccentricBoltGroupResult {
  assertAllFiniteFields(spec, 'analyzeBoltGroupEccentricShear');
  if (spec.bolts.length === 0) {
    throw new Error('EccentricBoltGroupSpec requires at least one bolt.');
  }

  const areas = spec.bolts.map(b => {
    if (!(b.diameterMM > 0)) {
      throw new Error(`Bolt '${b.id}' must have positive diameterMM.`);
    }
    const planes = Math.max(1, b.shearPlanes ?? 1);
    // Approximate tensile stress area ratio (~0.78) when threads intersect shear plane
    const baseArea = (Math.PI / 4) * b.diameterMM * b.diameterMM;
    const effArea = b.threadsInShearPlane ? baseArea * 0.78 : baseArea;
    return { effArea, stiffnessWeight: effArea * planes, planes };
  });

  let sumW = 0;
  let sumWx = 0;
  let sumWy = 0;
  for (let i = 0; i < spec.bolts.length; i++) {
    const w = areas[i].stiffnessWeight;
    sumW += w;
    sumWx += w * spec.bolts[i].xMM;
    sumWy += w * spec.bolts[i].yMM;
  }
  const xc = sumWx / sumW;
  const yc = sumWy / sumW;

  let polarJ = 0;
  for (let i = 0; i < spec.bolts.length; i++) {
    const dx = spec.bolts[i].xMM - xc;
    const dy = spec.bolts[i].yMM - yc;
    polarJ += areas[i].stiffnessWeight * (dx * dx + dy * dy);
  }

  const [fx, fy] = spec.appliedForceN;
  const [px, py] = spec.applicationPointMM;
  const mzNmm = (spec.appliedMomentNm ?? 0) * 1000;
  const eccentricMomentNmm = (px - xc) * fy - (py - yc) * fx + mzNmm;

  const boltResults: BoltGroupMemberResult[] = [];
  let sumRx = 0;
  let sumRy = 0;
  let sumRm = 0;

  for (let i = 0; i < spec.bolts.length; i++) {
    const b = spec.bolts[i];
    const { effArea, stiffnessWeight, planes } = areas[i];
    const dx = b.xMM - xc;
    const dy = b.yMM - yc;
    const r = Math.hypot(dx, dy);

    // Primary direct shear proportional to effective shear stiffness weight
    const pFx = (stiffnessWeight / sumW) * fx;
    const pFy = (stiffnessWeight / sumW) * fy;

    // Secondary torsional moment shear: F'' = (M * w / J) * [-dy, dx]
    const secScale = polarJ > 1e-12 ? (eccentricMomentNmm * stiffnessWeight) / polarJ : 0;
    const sFx = -secScale * dy;
    const sFy = secScale * dx;

    const tFx = pFx + sFx;
    const tFy = pFy + sFy;
    const resultant = Math.hypot(tFx, tFy);

    sumRx += tFx;
    sumRy += tFy;
    sumRm += dx * tFy - dy * tFx;

    const shearStressMPa = resultant / (effArea * planes);
    const propClass = assertOwnKey(ISO_BOLT_PROPERTY_CLASSES, b.propertyClass ?? '8.8', 'propertyClass');
    const shearYieldMPa = 0.5773502691896257 * propClass.yieldStrengthMPa;
    const shearYieldSafetyFactor = shearStressMPa > 1e-12 ? shearYieldMPa / shearStressMPa : Infinity;
    const plateBearingStressMPa =
      spec.plateThicknessMM && spec.plateThicknessMM > 0
        ? resultant / (b.diameterMM * spec.plateThicknessMM)
        : 0;

    boltResults.push({
      id: b.id,
      positionMM: [b.xMM, b.yMM],
      radiusFromCentroidMM: r,
      shearAreaMM2: effArea,
      primaryShearN: [pFx, pFy],
      secondaryShearN: [sFx, sFy],
      totalShearN: [tFx, tFy],
      resultantForceN: resultant,
      shearStressMPa,
      shearYieldSafetyFactor,
      plateBearingStressMPa,
    });
  }

  let critical = boltResults[0];
  let maxForce = boltResults[0].resultantForceN;
  let maxStress = boltResults[0].shearStressMPa;
  for (const r of boltResults) {
    if (r.resultantForceN > maxForce) maxForce = r.resultantForceN;
    if (r.shearStressMPa > maxStress) maxStress = r.shearStressMPa;
    if (r.shearYieldSafetyFactor < critical.shearYieldSafetyFactor) critical = r;
  }

  return {
    centroidMM: [xc, yc],
    eccentricMomentNmm,
    polarMomentMM4: polarJ,
    bolts: boltResults,
    criticalBoltId: critical.id,
    maxResultantForceN: maxForce,
    maxShearStressMPa: maxStress,
    minShearYieldSafetyFactor: critical.shearYieldSafetyFactor,
    equilibriumResidual: {
      forceN: Math.hypot(sumRx - fx, sumRy - fy),
      momentNmm: Math.abs(sumRm - eccentricMomentNmm),
    },
  };
}
