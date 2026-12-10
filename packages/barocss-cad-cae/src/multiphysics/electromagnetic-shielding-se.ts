/**
 * Schelkunoff EMI/EMC Enclosure Shielding Effectiveness & Aperture / Waveguide Attenuation
 *
 * Benchmarks commercial electromagnetic & EMC CAD suites (CST Studio Suite, ANSYS HFSS,
 * Altair Feko, Ott EMC Engineering) with analytical shielding models:
 *  - Conductive metal presets (copper, aluminum, mild steel, stainless 304, mu-metal)
 *  - Skin depth delta = 1 / sqrt(pi * f * mu * sigma) and absorption loss A (dB)
 *  - Plane-wave, near-field electric (E-field), and near-field magnetic (H-field) reflection loss R (dB)
 *  - Multiple-reflection correction factor B (dB) for electrically thin shields
 *  - Slot/seam aperture leakage SE_slot = 20 * log10(lambda / (2 * L_max)) with multi-slot derating
 *  - Circular and honeycomb hexagonal waveguide-below-cutoff vent attenuation & cutoff frequency
 *  - Combined enclosure shielding effectiveness (solid wall vs. aperture/vent leakage floor)
 */

export type EmiFieldMode = 'plane-wave' | 'near-electric' | 'near-magnetic';
export type ShieldMetalPresetId = 'copper' | 'aluminum' | 'mild-steel' | 'stainless-304' | 'mu-metal';

export interface ShieldMaterialSpec {
  readonly name?: string;
  /** Relative conductivity sigma_r normalized to annealed copper (5.8e7 S/m). */
  readonly relativeConductivity: number;
  /** Relative magnetic permeability mu_r (1.0 for Cu/Al, ~300-1000 steel, ~20000 mu-metal). */
  readonly relativePermeability: number;
}

export interface SolidShieldInput {
  readonly material: ShieldMaterialSpec;
  /** Frequency f (Hz). */
  readonly frequencyHz: number;
  /** Shield wall thickness t (mm). */
  readonly thicknessMM: number;
  /** Wave field regime at shield surface. */
  readonly fieldMode: EmiFieldMode;
  /** Distance r from EMI source to shield (m, required for near-electric / near-magnetic modes). */
  readonly sourceDistanceM?: number;
}

export interface SolidShieldResult {
  readonly frequencyHz: number;
  readonly wavelengthM: number;
  readonly skinDepthMM: number;
  readonly thicknessToSkinDepthRatio: number;
  readonly absorptionLossDB: number;
  readonly reflectionLossDB: number;
  readonly multipleReflectionDB: number;
  readonly totalSolidShieldingDB: number;
  readonly waveImpedanceOhm: number;
  readonly shieldIntrinsicImpedanceOhm: number;
}

export interface ApertureSlotSpec {
  /** Longest linear dimension of slot/seam L (mm). */
  readonly maxLengthMM: number;
  /** Number of identical closely spaced slots/seams (defaults to 1). */
  readonly count?: number;
}

export interface WaveguideVentSpec {
  readonly cellShape: 'circular' | 'hexagonal' | 'rectangular';
  /** Cell inner diameter / flat-to-flat opening d (mm). */
  readonly cellApertureMM: number;
  /** Vent honeycomb depth / wall thickness t (mm). */
  readonly cellDepthMM: number;
  /** Number of vent cells in array (defaults to 1). */
  readonly cellCount?: number;
}

export interface EnclosureShieldingInput {
  readonly solidWall: SolidShieldInput;
  readonly slots?: readonly ApertureSlotSpec[];
  readonly waveguideVents?: readonly WaveguideVentSpec[];
  /** Target shielding requirement (dB, optional compliance check). */
  readonly targetShieldingDB?: number;
}

export interface EnclosureShieldingResult {
  readonly solidWall: SolidShieldResult;
  readonly worstSlotSeDB: number | null;
  readonly worstVentSeDB: number | null;
  readonly worstVentCutoffFreqHz: number | null;
  readonly governingMechanism: 'solid-wall' | 'slot-aperture' | 'waveguide-vent';
  readonly overallShieldingDB: number;
  readonly meetsTarget: boolean;
}

const C0 = 299792458; // m/s
const MU0 = 4 * Math.PI * 1e-7; // H/m
const EPS0 = 8.8541878128e-12; // F/m
const ETA0 = Math.sqrt(MU0 / EPS0); // ~376.7303 Ohm
const SIGMA_COPPER = 5.8e7; // S/m

export const SHIELD_METAL_PRESETS: Record<ShieldMetalPresetId, ShieldMaterialSpec> = {
  copper: { name: 'Copper', relativeConductivity: 1.0, relativePermeability: 1.0 },
  aluminum: { name: 'Aluminum 6061', relativeConductivity: 0.61, relativePermeability: 1.0 },
  'mild-steel': { name: 'Mild Carbon Steel', relativeConductivity: 0.10, relativePermeability: 300 },
  'stainless-304': { name: 'Stainless Steel 304', relativeConductivity: 0.024, relativePermeability: 1.02 },
  'mu-metal': { name: 'Mu-Metal (Low Freq)', relativeConductivity: 0.03, relativePermeability: 20000 },
};

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Evaluates Schelkunoff solid conductive shield effectiveness SE = A + R + B (dB).
 */
export function analyzeSolidEmiShield(input: SolidShieldInput): SolidShieldResult {
  assertPositive(input.material.relativeConductivity, 'relativeConductivity');
  assertPositive(input.material.relativePermeability, 'relativePermeability');
  assertPositive(input.frequencyHz, 'frequencyHz');
  assertPositive(input.thicknessMM, 'thicknessMM');

  const f = input.frequencyHz;
  const omega = 2 * Math.PI * f;
  const sigma = input.material.relativeConductivity * SIGMA_COPPER;
  const mu = input.material.relativePermeability * MU0;
  const tM = input.thicknessMM * 1e-3;
  const wavelengthM = C0 / f;

  // Skin depth delta = 1 / sqrt(pi * f * mu * sigma)
  const skinDepthM = 1 / Math.sqrt(Math.PI * f * mu * sigma);
  const skinDepthMM = skinDepthM * 1e3;
  const thicknessToSkinDepthRatio = tM / skinDepthM;

  // Absorption loss A = 20 * log10(exp(t / delta)) = 8.68589 * (t / delta)
  const absorptionLossDB = 20 * Math.LOG10E * thicknessToSkinDepthRatio;

  // Shield intrinsic surface impedance |Z_s| = sqrt(omega * mu / sigma)
  const zsMag = Math.sqrt((omega * mu) / sigma);

  // Incident wave impedance |Z_w| depends on field mode & source distance r
  let zwMag = ETA0;
  if (input.fieldMode !== 'plane-wave') {
    const r = input.sourceDistanceM ?? 0;
    assertPositive(r, 'sourceDistanceM');
    const betaR = (2 * Math.PI * r) / wavelengthM;
    if (input.fieldMode === 'near-electric') {
      // High-impedance electric dipole near field transitions smoothly to ETA0 at beta*r >= 1
      zwMag = ETA0 * Math.sqrt(1 + 1 / Math.max(1e-12, betaR * betaR));
    } else {
      // Low-impedance magnetic loop near field: |Z_w| = ETA0 * beta*r / sqrt(1 + (beta*r)^2)
      zwMag = (ETA0 * betaR) / Math.sqrt(1 + betaR * betaR);
    }
  }

  // Exact Schelkunoff reflection loss R = 20 * log10(|Z_w + Z_s|^2 / (4 * |Z_w| * |Z_s|))
  const ratio = zwMag / zsMag;
  const reflectionLossDB = 20 * Math.log10(((ratio + 1) * (ratio + 1)) / (4 * ratio));

  // Multiple-reflection correction B (significant when A < 15 dB and R > 0)
  // B = 20 * log10(|1 - ((Z_s - Z_w)/(Z_s + Z_w))^2 * exp(-2*t/delta)|)
  // Using worst-case phase (destructive minus sign) for conservative EMI engineering:
  const gammaSq = Math.pow((zwMag - zsMag) / (zwMag + zsMag), 2);
  const atten2 = Math.exp(-2 * thicknessToSkinDepthRatio);
  const multipleReflectionDB =
    thicknessToSkinDepthRatio >= 5
      ? 0
      : 20 * Math.log10(Math.max(1e-6, 1 - gammaSq * atten2));

  const totalSolidShieldingDB = Math.max(0, absorptionLossDB + reflectionLossDB + multipleReflectionDB);

  return {
    frequencyHz: f,
    wavelengthM,
    skinDepthMM,
    thicknessToSkinDepthRatio,
    absorptionLossDB,
    reflectionLossDB,
    multipleReflectionDB,
    totalSolidShieldingDB,
    waveImpedanceOhm: zwMag,
    shieldIntrinsicImpedanceOhm: zsMag,
  };
}

/**
 * Evaluates worst-case slot/seam aperture shielding effectiveness SE_slot (dB):
 * SE_slot = 20 * log10(lambda / (2 * L)) - 10 * log10(N_slots) (clamped >= 0 dB).
 */
export function computeSlotApertureSeDB(frequencyHz: number, slot: ApertureSlotSpec): number {
  assertPositive(frequencyHz, 'frequencyHz');
  assertPositive(slot.maxLengthMM, 'slot.maxLengthMM');
  const count = slot.count ?? 1;
  if (!Number.isInteger(count) || count < 1) {
    throw new Error('slot.count must be a positive integer');
  }
  const lambdaMM = (C0 / frequencyHz) * 1e3;
  const singleSlotDB = 20 * Math.log10(lambdaMM / (2 * slot.maxLengthMM));
  const multiSlotPenaltyDB = 10 * Math.log10(count);
  return Math.max(0, singleSlotDB - multiSlotPenaltyDB);
}

/**
 * Evaluates waveguide-below-cutoff ventilation/honeycomb shielding effectiveness (dB)
 * and dominant-mode cutoff frequency f_c (Hz).
 */
export function computeWaveguideVentSeDB(
  frequencyHz: number,
  vent: WaveguideVentSpec,
): { readonly cutoffFreqHz: number; readonly shieldingDB: number } {
  assertPositive(frequencyHz, 'frequencyHz');
  assertPositive(vent.cellApertureMM, 'vent.cellApertureMM');
  assertPositive(vent.cellDepthMM, 'vent.cellDepthMM');
  const count = vent.cellCount ?? 1;
  if (!Number.isInteger(count) || count < 1) {
    throw new Error('vent.cellCount must be a positive integer');
  }

  const dM = vent.cellApertureMM * 1e-3;
  const tM = vent.cellDepthMM * 1e-3;

  // TE11 circular cutoff: f_c = 1.8412 * c / (pi * d) ≈ 0.5861 * c / d
  // TE10 rectangular cutoff: f_c = c / (2 * d)
  // Hexagonal honeycomb: f_c ≈ 0.56 * c / d (between circular and square)
  let cutoffFreqHz: number;
  if (vent.cellShape === 'circular') {
    cutoffFreqHz = (1.84118 * C0) / (Math.PI * dM);
  } else if (vent.cellShape === 'rectangular') {
    cutoffFreqHz = C0 / (2 * dM);
  } else {
    cutoffFreqHz = (0.56 * C0) / dM;
  }

  if (frequencyHz >= cutoffFreqHz) {
    return { cutoffFreqHz, shieldingDB: 0 };
  }

  // Exact evanescent waveguide attenuation: A = 20*log10(e) * (2*pi*f_c/c) * t * sqrt(1 - (f/f_c)^2)
  const kCutoff = (2 * Math.PI * cutoffFreqHz) / C0;
  const evanescentFactor = Math.sqrt(1 - Math.pow(frequencyHz / cutoffFreqHz, 2));
  const singleCellDB = 20 * Math.LOG10E * kCutoff * tM * evanescentFactor;
  const arrayPenaltyDB = 10 * Math.log10(count);
  return {
    cutoffFreqHz,
    shieldingDB: Math.max(0, singleCellDB - arrayPenaltyDB),
  };
}

/**
 * Evaluates full EMC enclosure shielding effectiveness combining solid wall attenuation,
 * slot/seam leakage, and waveguide-below-cutoff ventilation arrays.
 */
export function analyzeEnclosureShielding(
  input: EnclosureShieldingInput,
): EnclosureShieldingResult {
  const solidWall = analyzeSolidEmiShield(input.solidWall);
  const f = input.solidWall.frequencyHz;

  let worstSlotSeDB: number | null = null;
  if (input.slots && input.slots.length > 0) {
    for (const slot of input.slots) {
      const se = computeSlotApertureSeDB(f, slot);
      if (worstSlotSeDB === null || se < worstSlotSeDB) {
        worstSlotSeDB = se;
      }
    }
  }

  let worstVentSeDB: number | null = null;
  let worstVentCutoffFreqHz: number | null = null;
  if (input.waveguideVents && input.waveguideVents.length > 0) {
    for (const vent of input.waveguideVents) {
      const res = computeWaveguideVentSeDB(f, vent);
      if (worstVentSeDB === null || res.shieldingDB < worstVentSeDB) {
        worstVentSeDB = res.shieldingDB;
        worstVentCutoffFreqHz = res.cutoffFreqHz;
      }
    }
  }

  // Overall enclosure SE is bounded by power-sum leakage across parallel leakage paths
  const invLinear =
    Math.pow(10, -solidWall.totalSolidShieldingDB / 10) +
    (worstSlotSeDB !== null ? Math.pow(10, -worstSlotSeDB / 10) : 0) +
    (worstVentSeDB !== null ? Math.pow(10, -worstVentSeDB / 10) : 0);
  const overallShieldingDB = Math.max(0, -10 * Math.log10(invLinear));

  let governingMechanism: EnclosureShieldingResult['governingMechanism'] = 'solid-wall';
  let minVal = solidWall.totalSolidShieldingDB;
  if (worstSlotSeDB !== null && worstSlotSeDB < minVal) {
    minVal = worstSlotSeDB;
    governingMechanism = 'slot-aperture';
  }
  if (worstVentSeDB !== null && worstVentSeDB < minVal) {
    governingMechanism = 'waveguide-vent';
  }

  const meetsTarget =
    input.targetShieldingDB === undefined
      ? true
      : overallShieldingDB >= input.targetShieldingDB - 1e-9;

  return {
    solidWall,
    worstSlotSeDB,
    worstVentSeDB,
    worstVentCutoffFreqHz,
    governingMechanism,
    overallShieldingDB,
    meetsTarget,
  };
}
