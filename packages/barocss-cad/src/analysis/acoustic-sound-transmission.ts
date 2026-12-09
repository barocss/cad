/**
 * Acoustic Wall Sound Transmission Loss (TL) — Mass Law, Coincidence Dip & Double-Leaf Cavities
 *
 * Benchmarks commercial building & enclosure acoustic CAE suites (INSUL, ODEON, COMSOL Acoustics,
 * Beranek & Ver Noise and Vibration Control Engineering) with analytical wall TL formulations:
 *  - Single-leaf homogeneous panel random-incidence Mass Law TL = 20*log10(f*m) - 47.3 dB
 *  - Bending-wave coincidence critical frequency f_c = (c^2 / (2*pi)) * sqrt(m / B)
 *    and Sharp / Cremer above-coincidence plateau & damping-governed dip
 *  - Double-leaf decoupled partition Mass-Air-Mass resonance frequency f_0 = (1/(2*pi)) * sqrt(rho*c^2*(m1+m2)/(d*m1*m2))
 *    and cavity isolation gain (Sharp double-wall model, 18 dB/octave above f_0, limited by cavity modes)
 *  - Composite multi-element partition (wall + door + glazing) area-weighted transmission loss
 */

export interface AcousticPanelSpec {
  readonly name?: string;
  /** Panel thickness h (mm). */
  readonly thicknessMM: number;
  /** Material bulk density rho (kg/m^3; e.g. 700 gypsum, 2400 concrete, 2500 glass, 7850 steel). */
  readonly densityKgPerM3: number;
  /** Young's modulus E (MPa; e.g. 2500 gypsum, 30000 concrete, 70000 glass, 200000 steel). */
  readonly modulusMPa: number;
  /** Poisson's ratio nu (defaults to 0.25). */
  readonly poissonRatio?: number;
  /** Internal structural loss factor eta (typically 0.01 - 0.04; governs coincidence dip depth). */
  readonly lossFactorEta?: number;
}

export interface SingleLeafTlResult {
  readonly surfaceDensityKgPerM2: number;
  readonly bendingStiffnessNM: number;
  readonly criticalFrequencyHz: number;
  readonly frequencyHz: number;
  readonly massLawTlDB: number;
  readonly predictedTlDB: number;
  readonly regime: 'mass-controlled' | 'coincidence-dip' | 'stiffness-damping-controlled';
}

export interface DoubleLeafPartitionInput {
  readonly leaf1: AcousticPanelSpec;
  readonly leaf2: AcousticPanelSpec;
  /** Air cavity separation depth d (mm). */
  readonly cavityDepthMM: number;
  /** Whether cavity is filled with porous sound-absorbing mineral wool/fiberglass. */
  readonly cavityAbsorption?: boolean;
  /** Evaluation frequency f (Hz). */
  readonly frequencyHz: number;
  readonly speedOfSoundMPerS?: number;
  readonly airDensityKgPerM3?: number;
}

export interface DoubleLeafPartitionResult {
  readonly leaf1SurfaceDensityKgPerM2: number;
  readonly leaf2SurfaceDensityKgPerM2: number;
  readonly totalSurfaceDensityKgPerM2: number;
  /** Mass-air-mass fundamental resonance frequency f_0 (Hz). */
  readonly massAirMassFreqHz: number;
  /** Cavity half-wavelength standing-wave frequency f_l = c / (2 * pi * d) (Hz). */
  readonly cavityCrossFreqHz: number;
  readonly leaf1CriticalFreqHz: number;
  readonly leaf2CriticalFreqHz: number;
  readonly equivalentSingleMassTlDB: number;
  readonly doubleLeafTlDB: number;
  readonly cavityDecouplingGainDB: number;
}

export interface CompositeWallSegment {
  readonly label?: string;
  /** Segment surface area S_i (m^2). */
  readonly areaM2: number;
  /** Segment sound transmission loss TL_i at the frequency of interest (dB). */
  readonly transmissionLossDB: number;
}

export interface CompositeWallTlResult {
  readonly totalAreaM2: number;
  readonly compositeTransmissionCoeff: number;
  readonly compositeTlDB: number;
  readonly dominantWeakSegmentIndex: number;
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Evaluates single-leaf homogeneous panel random-incidence Sound Transmission Loss (dB),
 * critical coincidence frequency f_c, and Cremer/Sharp coincidence dip.
 */
export function evaluateSingleLeafTransmissionLoss(
  panel: AcousticPanelSpec,
  frequencyHz: number,
  speedOfSoundMPerS = 343.2,
  airDensityKgPerM3 = 1.204,
): SingleLeafTlResult {
  assertPositive(panel.thicknessMM, 'panel.thicknessMM');
  assertPositive(panel.densityKgPerM3, 'panel.densityKgPerM3');
  assertPositive(panel.modulusMPa, 'panel.modulusMPa');
  assertPositive(frequencyHz, 'frequencyHz');

  const h = panel.thicknessMM * 1e-3;
  const nu = panel.poissonRatio ?? 0.25;
  const eta = panel.lossFactorEta ?? 0.02;
  assertPositive(eta, 'lossFactorEta');

  const m = panel.densityKgPerM3 * h; // surface density kg/m^2
  const EPa = panel.modulusMPa * 1e6;
  const B = (EPa * Math.pow(h, 3)) / (12 * (1 - nu * nu)); // flexural rigidity N*m

  // Bending-wave critical coincidence frequency f_c = (c^2 / (2*pi)) * sqrt(m / B)
  const fc = ((speedOfSoundMPerS * speedOfSoundMPerS) / (2 * Math.PI)) * Math.sqrt(m / B);

  // Field-incidence Mass Law: TL_field = 20*log10(pi * f * m / (rho * c)) - 5 dB
  // At rho*c = 413 Pa*s/m, 20*log10(pi/413) - 5 ≈ -47.37 dB
  const normalMassLaw = 10 * Math.log10(1 + Math.pow((Math.PI * frequencyHz * m) / (airDensityKgPerM3 * speedOfSoundMPerS), 2));
  const massLawTlDB = Math.max(0, normalMassLaw - 5.0);

  let predictedTlDB: number;
  let regime: SingleLeafTlResult['regime'];

  if (frequencyHz < 0.7 * fc) {
    predictedTlDB = massLawTlDB;
    regime = 'mass-controlled';
  } else if (frequencyHz >= fc) {
    // Cremer above-coincidence formula: TL = 20*log10(pi*f*m/(rho*c)) + 10*log10(2*eta*f/(pi*fc)) - ...
    // Standard Sharp/Cremer diffuse-field above f_c (rises ~9 dB/octave):
    const cremer =
      normalMassLaw + 10 * Math.log10((2 * eta * frequencyHz) / (Math.PI * fc)) - 3.0;
    predictedTlDB = Math.max(0, Math.min(massLawTlDB + 15, cremer));
    regime = frequencyHz < 1.25 * fc ? 'coincidence-dip' : 'stiffness-damping-controlled';
  } else {
    // Smooth interpolation into coincidence dip from 0.7*fc to fc
    const tlAtFc = Math.max(
      0,
      10 * Math.log10(1 + Math.pow((Math.PI * fc * m) / (airDensityKgPerM3 * speedOfSoundMPerS), 2)) +
        10 * Math.log10((2 * eta) / Math.PI) -
        3.0,
    );
    const tlAt07Fc = Math.max(
      0,
      10 * Math.log10(1 + Math.pow((Math.PI * 0.7 * fc * m) / (airDensityKgPerM3 * speedOfSoundMPerS), 2)) - 5.0,
    );
    const frac = (frequencyHz - 0.7 * fc) / (0.3 * fc);
    predictedTlDB = tlAt07Fc + frac * (tlAtFc - tlAt07Fc);
    regime = 'coincidence-dip';
  }

  return {
    surfaceDensityKgPerM2: m,
    bendingStiffnessNM: B,
    criticalFrequencyHz: fc,
    frequencyHz,
    massLawTlDB,
    predictedTlDB,
    regime,
  };
}

/**
 * Evaluates Sharp double-leaf cavity partition Transmission Loss, mass-air-mass
 * resonance frequency f_0, and cavity decoupling gain over an equivalent single leaf.
 */
export function evaluateDoubleLeafPartition(
  input: DoubleLeafPartitionInput,
): DoubleLeafPartitionResult {
  assertPositive(input.cavityDepthMM, 'cavityDepthMM');
  assertPositive(input.frequencyHz, 'frequencyHz');

  const c = input.speedOfSoundMPerS ?? 343.2;
  const rho = input.airDensityKgPerM3 ?? 1.204;
  const d = input.cavityDepthMM * 1e-3;
  const absorbed = input.cavityAbsorption ?? true;

  const l1 = evaluateSingleLeafTransmissionLoss(input.leaf1, input.frequencyHz, c, rho);
  const l2 = evaluateSingleLeafTransmissionLoss(input.leaf2, input.frequencyHz, c, rho);

  const m1 = l1.surfaceDensityKgPerM2;
  const m2 = l2.surfaceDensityKgPerM2;
  const mTot = m1 + m2;

  // Mass-air-mass resonance frequency f_0 (isothermal cavity with mineral wool uses ~0.85 * c)
  const cCav = absorbed ? 0.85 * c : c;
  const f0 = (1 / (2 * Math.PI)) * Math.sqrt((rho * cCav * cCav * mTot) / (d * m1 * m2));
  const fL = c / (2 * Math.PI * d);

  const combinedNormal = 10 * Math.log10(1 + Math.pow((Math.PI * input.frequencyHz * mTot) / (rho * c), 2));
  const equivSingleTlDB = Math.max(0, combinedNormal - 5.0);

  let doubleLeafTlDB: number;
  if (input.frequencyHz <= 0.8 * f0) {
    // Below f_0 both leaves move together as a single mass m1 + m2
    doubleLeafTlDB = equivSingleTlDB;
  } else if (input.frequencyHz < 1.2 * f0) {
    // Mass-air-mass resonance dip (~4-6 dB below combined mass law)
    doubleLeafTlDB = Math.max(0, equivSingleTlDB - (absorbed ? 3.0 : 6.0));
  } else if (input.frequencyHz < fL) {
    // Sharp cavity decoupling zone: TL = TL1 + TL2 + 20*log10(4*pi*f*d/c) (rises 18 dB/octave)
    const cavityTerm = 20 * Math.log10((4 * Math.PI * input.frequencyHz * d) / c);
    const absBonus = absorbed ? 3.0 : -3.0;
    doubleLeafTlDB = Math.max(equivSingleTlDB, l1.predictedTlDB + l2.predictedTlDB + cavityTerm + absBonus);
  } else {
    // Above cavity cross-mode frequency f_l: Sharp upper limit TL1 + TL2 + 6 dB (with wool)
    doubleLeafTlDB = l1.predictedTlDB + l2.predictedTlDB + (absorbed ? 6.0 : 0.0);
  }

  return {
    leaf1SurfaceDensityKgPerM2: m1,
    leaf2SurfaceDensityKgPerM2: m2,
    totalSurfaceDensityKgPerM2: mTot,
    massAirMassFreqHz: f0,
    cavityCrossFreqHz: fL,
    leaf1CriticalFreqHz: l1.criticalFrequencyHz,
    leaf2CriticalFreqHz: l2.criticalFrequencyHz,
    equivalentSingleMassTlDB: equivSingleTlDB,
    doubleLeafTlDB,
    cavityDecouplingGainDB: doubleLeafTlDB - equivSingleTlDB,
  };
}

/**
 * Evaluates composite multi-element partition (e.g. concrete wall + glass window + door)
 * area-weighted Sound Transmission Loss TL_comp = -10 * log10(sum(S_i * 10^(-TL_i/10)) / S_total).
 */
export function evaluateCompositeWallTl(
  segments: readonly CompositeWallSegment[],
): CompositeWallTlResult {
  if (!segments || segments.length === 0) {
    throw new Error('segments must contain at least one wall segment');
  }

  let totalArea = 0;
  let totalTauArea = 0;
  let maxLeakContribution = -1;
  let dominantWeakSegmentIndex = 0;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    assertPositive(seg.areaM2, `segments[${i}].areaM2`);
    if (!Number.isFinite(seg.transmissionLossDB) || seg.transmissionLossDB < 0) {
      throw new Error(`segments[${i}].transmissionLossDB must be non-negative`);
    }
    const tau = Math.pow(10, -seg.transmissionLossDB / 10);
    const contrib = seg.areaM2 * tau;
    totalArea += seg.areaM2;
    totalTauArea += contrib;
    if (contrib > maxLeakContribution) {
      maxLeakContribution = contrib;
      dominantWeakSegmentIndex = i;
    }
  }

  const compositeTau = totalTauArea / totalArea;
  const compositeTlDB = -10 * Math.log10(Math.max(1e-12, compositeTau));

  return {
    totalAreaM2: totalArea,
    compositeTransmissionCoeff: compositeTau,
    compositeTlDB,
    dominantWeakSegmentIndex,
  };
}
