// Concentric Synchronous Magnetic Coupling & Containment-Can Eddy-Current Loss
import {
  assertAllFiniteFields,
  assertFiniteRange,
  assertNonNegative,
  assertOwnKey,
  assertPositive,
} from '../internal/validation.js';

const ALLOW_INF_RESISTIVITY = new Set(['shroudResistivityOhmM']);

const MU_0 = 4 * Math.PI * 1e-7;

export type ContainmentShroudMaterial = 'hastelloy-c276' | 'ss316l' | 'titanium-gr5' | 'ceramic-peek';

const SHROUD_RESISTIVITY_OHM_M: Record<ContainmentShroudMaterial, number> = {
  'hastelloy-c276': 1.25e-6,
  ss316l: 7.4e-7,
  'titanium-gr5': 1.7e-6,
  'ceramic-peek': Infinity,
};

export interface MagneticCouplingInput {
  /** Number of magnetic pole pairs p (>= 2; total poles per rotor = 2*p). */
  readonly polePairs: number;
  /** Mean cylindrical air-gap radius R_g in meters. */
  readonly airGapMeanRadiusM: number;
  /** Active axial magnet stack length L_m in meters. */
  readonly magnetAxialLengthM: number;
  /** Radial thickness of each permanent-magnet rotor ring h_m in meters. */
  readonly magnetThicknessM: number;
  /** Total non-magnetic radial air gap g between inner and outer magnet faces in meters. */
  readonly radialAirGapM: number;
  /** Magnet remanence B_r in Tesla (e.g. 1.22 T NdFeB N38SH, 1.05 T SmCo). */
  readonly magnetRemanenceT: number;
  /** Magnet recoil relative permeability mu_r (default 1.05). */
  readonly magnetRecoilPermeability?: number;
  /** Pole-arc to pole-pitch coverage fraction alpha_p in (0, 1] (default 0.85). */
  readonly poleArcFraction?: number;
  /** Shaft operating speed in RPM. */
  readonly speedRpm: number;
  /** Applied continuous load torque in N*m (optional; defaults to 50% of pull-out torque). */
  readonly loadTorqueNm?: number;
  /** Containment shroud material preset (default 'hastelloy-c276'). */
  readonly shroudMaterial?: ContainmentShroudMaterial;
  /** Override shroud electrical resistivity in Ohm*m (Infinity for insulating ceramic/PEEK). */
  readonly shroudResistivityOhmM?: number;
  /** Containment shroud wall thickness t_s in meters (default 0.0015 m). */
  readonly shroudThicknessM?: number;
}

export interface MagneticCouplingResult {
  readonly totalPolesPerRotor: number;
  readonly effectiveMagneticGapM: number;
  readonly alignedPeakGapFluxDensityT: number;
  readonly pullOutTorqueNm: number;
  readonly torsionalStiffnessZeroLoadNmPerRad: number;
  readonly operatingLoadTorqueNm: number;
  readonly requiredDriverInputTorqueNm: number;
  readonly torqueSafetyFactor: number;
  readonly synchronousSlipFree: boolean;
  readonly mechanicalLagAngleDeg: number;
  readonly electricalLoadAngleDeg: number;
  readonly eddyCurrentPowerLossW: number;
  readonly eddyDragTorqueNm: number;
  readonly transmittedShaftPowerKw: number;
  readonly couplingEfficiency: number;
}

/**
 * Evaluates a concentric radial-flux synchronous permanent-magnet coupling:
 * air-gap fundamental flux density, pull-out torque T_max, angular lag & torsional
 * magnetic stiffness, synchronous pole-slip cutoff, and containment-shroud eddy loss.
 */
export function analyzeMagneticCoupling(
  input: MagneticCouplingInput,
): MagneticCouplingResult {
  assertAllFiniteFields(input, 'analyzeMagneticCoupling', ALLOW_INF_RESISTIVITY);
  const p = Math.round(input.polePairs);
  if (!Number.isInteger(input.polePairs) || p < 2) {
    throw new RangeError('polePairs must be an integer >= 2.');
  }
  assertPositive(input.airGapMeanRadiusM, 'airGapMeanRadiusM');
  assertPositive(input.magnetAxialLengthM, 'magnetAxialLengthM');
  assertPositive(input.magnetThicknessM, 'magnetThicknessM');
  assertPositive(input.radialAirGapM, 'radialAirGapM');
  assertPositive(input.magnetRemanenceT, 'magnetRemanenceT');
  assertNonNegative(input.speedRpm, 'speedRpm');

  const muR = input.magnetRecoilPermeability ?? 1.05;
  const alphaP = input.poleArcFraction ?? 0.85;
  assertPositive(muR, 'magnetRecoilPermeability');
  assertFiniteRange(alphaP, 'poleArcFraction', 0, 1, { minExclusive: true });
  if (input.loadTorqueNm !== undefined) {
    assertNonNegative(input.loadTorqueNm, 'loadTorqueNm');
  }
  const defaultShroudRhoS = assertOwnKey(
    SHROUD_RESISTIVITY_OHM_M,
    input.shroudMaterial ?? 'hastelloy-c276',
    'shroudMaterial',
  );
  if (input.shroudResistivityOhmM !== undefined) {
    if (
      typeof input.shroudResistivityOhmM !== 'number' ||
      Number.isNaN(input.shroudResistivityOhmM) ||
      input.shroudResistivityOhmM <= 0
    ) {
      throw new RangeError('shroudResistivityOhmM must be positive (or Infinity for insulator).');
    }
  }
  const ts = assertNonNegative(input.shroudThicknessM ?? 0.0015, 'shroudThicknessM');

  const rg = input.airGapMeanRadiusM;
  const lm = input.magnetAxialLengthM;
  const hm = input.magnetThicknessM;
  const g = input.radialAirGapM;

  const effectiveMagneticGapM = g + (2 * hm) / muR;
  // Single-rotor fundamental harmonic air-gap flux density with 2D pole-pitch attenuation sech(p*g/(2*Rg))
  const bSingleSquare = (input.magnetRemanenceT * hm) / (muR * effectiveMagneticGapM);
  const poleAtten = 1 / Math.cosh((p * g) / (2 * rg));
  const b1Single = (4 / Math.PI) * Math.sin((Math.PI * alphaP) / 2) * bSingleSquare * poleAtten;
  const alignedPeakGapFluxDensityT = 2 * b1Single;

  // Synchronous pull-out torque from co-energy derivative dW/d(theta)
  const pullOutTorqueNm =
    (p * Math.PI * rg * lm * effectiveMagneticGapM * b1Single * b1Single) / MU_0;

  // Small-angle magnetic torsional stiffness K = dT/d(theta)|_0 = p * T_max
  const torsionalStiffnessZeroLoadNmPerRad = p * pullOutTorqueNm;

  const loadTorqueNm = input.loadTorqueNm ?? 0.5 * pullOutTorqueNm;
  const torqueSafetyFactor = loadTorqueNm > 0 ? pullOutTorqueNm / loadTorqueNm : Infinity;
  const synchronousSlipFree = loadTorqueNm <= pullOutTorqueNm;

  const sinDelta = Math.min(1, Math.max(0, loadTorqueNm / Math.max(1e-12, pullOutTorqueNm)));
  const electricalLoadAngleRad = Math.asin(sinDelta);
  const mechanicalLagAngleDeg = ((electricalLoadAngleRad / p) * 180) / Math.PI;
  const electricalLoadAngleDeg = (electricalLoadAngleRad * 180) / Math.PI;

  // Metallic containment shroud eddy-current loss (thin-shell Russell-Norsworthy axial end factor)
  const rhoS = input.shroudResistivityOhmM ?? defaultShroudRhoS;
  const omega = (2 * Math.PI * input.speedRpm) / 60;

  let eddyCurrentPowerLossW = 0;
  if (Number.isFinite(rhoS) && rhoS > 0 && ts > 0 && omega > 0) {
    // Under pole-slip breakaway, RMS relative air-gap field average is 1/sqrt(2) = cos(45 deg)
    const bGapOperating = alignedPeakGapFluxDensityT * Math.cos(0.5 * electricalLoadAngleRad);
    const arg = (p * lm) / (2 * rg);
    const kEnd = arg > 1e-6 ? 1 - Math.tanh(arg) / arg : 0;
    // Cylindrical thin-shell Joule integral: <E_z^2> = 0.5*(omega*Rg*B_gap)^2 over V_s = 2*pi*Rg*Lm*ts
    // => P_eddy = (pi * Rg^3 * Lm * ts * omega^2 * B_gap^2 / rhoS) * kEnd (#5282).
    eddyCurrentPowerLossW =
      ((Math.PI * Math.pow(rg, 3) * lm * ts * omega * omega * bGapOperating * bGapOperating) /
        rhoS) *
      kEnd;
  }

  const eddyDragTorqueNm = omega > 1e-9 ? eddyCurrentPowerLossW / omega : 0;
  const requiredDriverInputTorqueNm = synchronousSlipFree
    ? loadTorqueNm + eddyDragTorqueNm
    : eddyDragTorqueNm;

  // Once loadTorqueNm exceeds pullOutTorqueNm, synchronism breaks and net synchronous shaft power drops to zero.
  const transmittedPowerW = synchronousSlipFree ? loadTorqueNm * omega : 0;
  const totalInputPowerW = transmittedPowerW + eddyCurrentPowerLossW;
  const couplingEfficiency = !synchronousSlipFree
    ? 0
    : totalInputPowerW > 1e-9
      ? transmittedPowerW / totalInputPowerW
      : 1;

  return {
    totalPolesPerRotor: 2 * p,
    effectiveMagneticGapM,
    alignedPeakGapFluxDensityT,
    pullOutTorqueNm,
    torsionalStiffnessZeroLoadNmPerRad,
    operatingLoadTorqueNm: loadTorqueNm,
    requiredDriverInputTorqueNm,
    torqueSafetyFactor,
    synchronousSlipFree,
    mechanicalLagAngleDeg,
    electricalLoadAngleDeg,
    eddyCurrentPowerLossW,
    eddyDragTorqueNm,
    transmittedShaftPowerKw: transmittedPowerW / 1000,
    couplingEfficiency,
  };
}
