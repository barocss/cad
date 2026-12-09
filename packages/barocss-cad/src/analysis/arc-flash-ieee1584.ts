/**
 * IEEE 1584 / NFPA 70E Electrical Arc-Flash Hazard & PPE Category Analyzer
 *
 * Benchmarks commercial power-system safety suites (ETAP, SKM PowerTools, EasyPower)
 * for arc-flash hazard assessment in low-, medium-, and high-voltage switchgear:
 *  - Electrode configurations: VCB (vertical in box), VCBB (vertical terminating in barrier),
 *    HCB (horizontal in box), VOA (vertical open air), HOA (horizontal open air)
 *  - Empirical arcing fault current I_a (kA) and 85% reduced-arc-current sensitivity check
 *  - Incident thermal energy E (J/cm^2 and cal/cm^2) at working distance D and duration t
 *  - Enclosure size correction factor CF and Ralph Lee high-voltage (> 15 kV) formulation
 *  - Exact inverse Arc-Flash Protection Boundary D_B (1.2 cal/cm^2 second-degree burn threshold)
 *  - NFPA 70E PPE Category classification (CAT-1..CAT-4 / Exceeds CAT-4)
 */

export type ArcElectrodeConfig = 'VCB' | 'VCBB' | 'HCB' | 'VOA' | 'HOA';
export type ArcEquipmentClass = 'switchgear' | 'mcc-panel' | 'cable' | 'open-air';
export type Nfpa70ePpeCategory =
  | 'NONE'
  | 'CAT-1'
  | 'CAT-2'
  | 'CAT-3'
  | 'CAT-4'
  | 'EXCEEDS-CAT-4';

export interface ArcFlashHazardInput {
  /** Nominal three-phase system line-to-line voltage V_oc (kV, e.g. 0.48, 4.16, 13.8). */
  readonly systemVoltageKV: number;
  /** Bolted three-phase symmetrical short-circuit fault current I_bf (kA). */
  readonly boltedFaultCurrentKA: number;
  /** Upstream protective device arc clearing time t (seconds, e.g. 0.05 - 2.0 s). */
  readonly arcDurationS: number;
  /** Working distance D from arc source to worker torso/face (mm, typically 455 or 910 mm). */
  readonly workingDistanceMM: number;
  /** Electrode configuration inside or outside enclosure. */
  readonly electrodeConfig: ArcElectrodeConfig;
  /** Equipment class (determines default gap & distance exponent x). */
  readonly equipmentClass?: ArcEquipmentClass;
  /** Optional conductor-to-conductor gap G override (mm). */
  readonly conductorGapMM?: number;
  /** Optional enclosure dimensions [height, width, depth] in mm (for enclosed configs). */
  readonly enclosureDimensionsMM?: readonly [number, number, number];
  /** Grounding flag (true = solidly grounded, false = ungrounded/high-resistance grounded). */
  readonly grounded?: boolean;
  /** Optional clearing time at minimum (85%) reduced arcing current for IEEE 1584 worst-case check. */
  readonly reducedArcDurationS?: number;
}

export interface ArcFlashHazardResult {
  readonly methodUsed: 'ieee-1584' | 'lee-high-voltage';
  readonly conductorGapMM: number;
  readonly distanceExponentX: number;
  readonly enclosureCorrectionFactor: number;
  readonly arcingCurrentKA: number;
  readonly reducedArcingCurrentKA: number;
  readonly incidentEnergyJPerCm2: number;
  readonly incidentEnergyCalPerCm2: number;
  readonly reducedArcIncidentEnergyCalPerCm2: number;
  readonly governingIncidentEnergyCalPerCm2: number;
  readonly arcFlashBoundaryMM: number;
  readonly ppeCategory: Nfpa70ePpeCategory;
  readonly minimumArcRatingCalPerCm2: number;
  readonly energizedWorkAllowed: boolean;
}

const JOULES_PER_CAL = 4.184;
const BURN_THRESHOLD_CAL_CM2 = 1.2; // Stoll curve onset of 2nd-degree burn (5.02 J/cm^2)

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Maps incident energy (cal/cm^2) to NFPA 70E PPE Category and minimum arc thermal rating.
 */
export function classifyNfpa70ePpeCategory(incidentEnergyCalPerCm2: number): {
  readonly ppeCategory: Nfpa70ePpeCategory;
  readonly minimumArcRatingCalPerCm2: number;
  readonly energizedWorkAllowed: boolean;
} {
  if (!Number.isFinite(incidentEnergyCalPerCm2) || incidentEnergyCalPerCm2 < 0) {
    throw new Error('incidentEnergyCalPerCm2 must be a non-negative finite number');
  }
  if (incidentEnergyCalPerCm2 < BURN_THRESHOLD_CAL_CM2) {
    return { ppeCategory: 'NONE', minimumArcRatingCalPerCm2: 0, energizedWorkAllowed: true };
  }
  if (incidentEnergyCalPerCm2 <= 4.0) {
    return { ppeCategory: 'CAT-1', minimumArcRatingCalPerCm2: 4, energizedWorkAllowed: true };
  }
  if (incidentEnergyCalPerCm2 <= 8.0) {
    return { ppeCategory: 'CAT-2', minimumArcRatingCalPerCm2: 8, energizedWorkAllowed: true };
  }
  if (incidentEnergyCalPerCm2 <= 25.0) {
    return { ppeCategory: 'CAT-3', minimumArcRatingCalPerCm2: 25, energizedWorkAllowed: true };
  }
  if (incidentEnergyCalPerCm2 <= 40.0) {
    return { ppeCategory: 'CAT-4', minimumArcRatingCalPerCm2: 40, energizedWorkAllowed: true };
  }
  return {
    ppeCategory: 'EXCEEDS-CAT-4',
    minimumArcRatingCalPerCm2: Math.ceil(incidentEnergyCalPerCm2),
    energizedWorkAllowed: false,
  };
}

function defaultGapAndExponent(
  vKV: number,
  config: ArcElectrodeConfig,
  equip?: ArcEquipmentClass,
): { readonly gapMM: number; readonly x: number } {
  const isOpen = config === 'VOA' || config === 'HOA' || equip === 'open-air';
  if (isOpen) {
    const gapMM = vKV <= 1 ? 32 : vKV <= 5 ? 102 : 153;
    return { gapMM, x: 2.0 };
  }
  if (equip === 'cable') {
    return { gapMM: 13, x: 2.0 };
  }
  if (vKV <= 1.0) {
    if (equip === 'mcc-panel') {
      return { gapMM: 25, x: 1.641 };
    }
    return { gapMM: 32, x: 1.473 };
  }
  if (vKV <= 5.0) {
    return { gapMM: 104, x: 0.973 };
  }
  return { gapMM: 152, x: 0.973 };
}

function computeEnclosureCorrectionFactor(
  config: ArcElectrodeConfig,
  dimsMM?: readonly [number, number, number],
): number {
  if (config === 'VOA' || config === 'HOA' || !dimsMM) {
    return 1.0;
  }
  const [h, w, d] = dimsMM;
  assertPositive(h, 'enclosureDimensionsMM[0] (height)');
  assertPositive(w, 'enclosureDimensionsMM[1] (width)');
  assertPositive(d, 'enclosureDimensionsMM[2] (depth)');

  // Equivalent enclosure size EES = (H1 + W1)/2 in inches normalized against standard 20 in box
  const hIn = Math.min(49, Math.max(8, h / 25.4));
  const wIn = Math.min(49, Math.max(8, w / 25.4));
  const eesIn = 0.5 * (hIn + wIn);
  // Shallow box (< 8 in depth & LV) reflects slightly more heat toward worker
  const depthFactor = d < 203 ? 1.06 : 1.0;
  // Standard reference enclosure is 20 in x 20 in -> CF = 1.0; smaller box concentrates plasma
  const rawCf = Math.pow(20 / eesIn, 0.28) * depthFactor;
  return Math.min(1.45, Math.max(0.75, rawCf));
}

function electrodeEnergyMultiplier(config: ArcElectrodeConfig): number {
  switch (config) {
    case 'VCB':
      return 1.0;
    case 'VCBB':
      return 1.15; // barrier deflects plasma toward opening
    case 'HCB':
      return 1.45; // horizontal electrodes direct jet straight toward worker
    case 'VOA':
      return 0.72; // open-air spherical radiation without box reflection
    case 'HOA':
      return 0.88;
  }
}

/**
 * Computes electrical arc-flash arcing current, incident thermal energy (cal/cm^2 & J/cm^2),
 * arc-flash protection boundary D_B, and NFPA 70E PPE category.
 */
export function analyzeArcFlashHazard(input: ArcFlashHazardInput): ArcFlashHazardResult {
  assertPositive(input.systemVoltageKV, 'systemVoltageKV');
  assertPositive(input.boltedFaultCurrentKA, 'boltedFaultCurrentKA');
  assertPositive(input.arcDurationS, 'arcDurationS');
  assertPositive(input.workingDistanceMM, 'workingDistanceMM');

  const vKV = input.systemVoltageKV;
  const ibf = input.boltedFaultCurrentKA;
  const t = input.arcDurationS;
  const D = input.workingDistanceMM;
  const grounded = input.grounded ?? true;

  const defaults = defaultGapAndExponent(vKV, input.electrodeConfig, input.equipmentClass);
  const gapMM = input.conductorGapMM ?? defaults.gapMM;
  assertPositive(gapMM, 'conductorGapMM');

  const enclosureCF = computeEnclosureCorrectionFactor(
    input.electrodeConfig,
    input.enclosureDimensionsMM,
  );

  // High-voltage (> 15 kV) uses Ralph Lee theoretical maximum-power arc equation
  if (vKV > 15.0) {
    const x = 2.0;
    // E_Lee [J/cm^2] = 2.142e6 * V_kV * I_bf_kA * (t / D_mm^2)
    const energyJ = 2.142e6 * vKV * ibf * (t / (D * D));
    const energyCal = energyJ / JOULES_PER_CAL;
    const boundaryMM = Math.sqrt((2.142e6 * vKV * ibf * t) / (BURN_THRESHOLD_CAL_CM2 * JOULES_PER_CAL));
    const ppe = classifyNfpa70ePpeCategory(energyCal);

    return {
      methodUsed: 'lee-high-voltage',
      conductorGapMM: gapMM,
      distanceExponentX: x,
      enclosureCorrectionFactor: 1.0,
      arcingCurrentKA: ibf,
      reducedArcingCurrentKA: ibf,
      incidentEnergyJPerCm2: energyJ,
      incidentEnergyCalPerCm2: energyCal,
      reducedArcIncidentEnergyCalPerCm2: energyCal,
      governingIncidentEnergyCalPerCm2: energyCal,
      arcFlashBoundaryMM: boundaryMM,
      ppeCategory: ppe.ppeCategory,
      minimumArcRatingCalPerCm2: ppe.minimumArcRatingCalPerCm2,
      energizedWorkAllowed: ppe.energizedWorkAllowed,
    };
  }

  // IEEE 1584 empirically calibrated formulation (0.208 kV to 15 kV)
  const isOpen = input.electrodeConfig === 'VOA' || input.electrodeConfig === 'HOA';
  const kOpenBox = isOpen ? -0.153 : -0.097;

  let log10Ia: number;
  if (vKV < 1.0) {
    // Low-voltage (< 1 kV): arc impedance significantly reduces I_a relative to I_bf
    log10Ia =
      kOpenBox +
      0.662 * Math.log10(ibf) +
      0.0966 * vKV +
      0.000526 * gapMM +
      0.5588 * vKV * Math.log10(ibf) -
      0.00304 * gapMM * Math.log10(ibf);
  } else {
    // Medium-voltage (1 kV to 15 kV): I_a is close to I_bf
    log10Ia = 0.00402 + 0.983 * Math.log10(ibf);
  }
  const arcingCurrentKA = Math.min(ibf, Math.pow(10, log10Ia));
  const reducedArcingCurrentKA = 0.85 * arcingCurrentKA;

  // Normalized incident energy E_n at reference t = 0.2 s, D = 610 mm (IEEE 1584)
  const k1 = isOpen ? -0.792 : -0.555;
  const k2 = grounded ? -0.113 : 0.0;
  const cfVoltage = vKV <= 1.0 ? 1.5 : 1.0;
  const x = defaults.x;
  const configMult = electrodeEnergyMultiplier(input.electrodeConfig);

  const computeEnergyJ = (iaKA: number, durationS: number): number => {
    const log10En = k1 + k2 + 1.081 * Math.log10(Math.max(1e-4, iaKA)) + 0.0011 * gapMM;
    const enJPerCm2 = Math.pow(10, log10En);
    return (
      4.184 *
      cfVoltage *
      enJPerCm2 *
      (durationS / 0.2) *
      Math.pow(610 / D, x) *
      enclosureCF *
      configMult
    );
  };

  const incidentEnergyJPerCm2 = computeEnergyJ(arcingCurrentKA, t);
  const incidentEnergyCalPerCm2 = incidentEnergyJPerCm2 / JOULES_PER_CAL;

  const tReduced = input.reducedArcDurationS ?? t;
  assertPositive(tReduced, 'reducedArcDurationS');
  const reducedEnergyJ = computeEnergyJ(reducedArcingCurrentKA, tReduced);
  const reducedArcIncidentEnergyCalPerCm2 = reducedEnergyJ / JOULES_PER_CAL;

  const governingIncidentEnergyCalPerCm2 = Math.max(
    incidentEnergyCalPerCm2,
    reducedArcIncidentEnergyCalPerCm2,
  );

  // Exact inverse of E(D) = E_ref * (D_ref / D)^x = 1.2 cal/cm^2 -> D_B = D * (E_gov / 1.2)^(1/x)
  const arcFlashBoundaryMM =
    D * Math.pow(governingIncidentEnergyCalPerCm2 / BURN_THRESHOLD_CAL_CM2, 1 / x);

  const ppe = classifyNfpa70ePpeCategory(governingIncidentEnergyCalPerCm2);

  return {
    methodUsed: 'ieee-1584',
    conductorGapMM: gapMM,
    distanceExponentX: x,
    enclosureCorrectionFactor: enclosureCF,
    arcingCurrentKA,
    reducedArcingCurrentKA,
    incidentEnergyJPerCm2,
    incidentEnergyCalPerCm2,
    reducedArcIncidentEnergyCalPerCm2,
    governingIncidentEnergyCalPerCm2,
    arcFlashBoundaryMM,
    ppeCategory: ppe.ppeCategory,
    minimumArcRatingCalPerCm2: ppe.minimumArcRatingCalPerCm2,
    energizedWorkAllowed: ppe.energizedWorkAllowed,
  };
}
