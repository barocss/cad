/**
 * Monostatic Pulsed Radar Range Equation, Pulse Integration & Unambiguous Kinematics
 *
 * Benchmarks commercial RF & radar engineering CAE suites (MATLAB Radar Toolbox,
 * AGI STK Radar, Skolnik Introduction to Radar Systems, Richards Fundamentals):
 *  - Monostatic radar range equation received echo power P_r (W and dBm)
 *  - Receiver thermal noise floor N_0 = k_B * T_0 * B * F and single-pulse SNR (dB)
 *  - Coherent (N) and non-coherent (~N^0.75) pulse integration SNR gain
 *  - Two-way atmospheric propagation loss & system losses
 *  - Maximum detection range R_max (km) for target minimum detectable SNR_min
 *  - Pulse Repetition Frequency (PRF) unambiguous range R_u and blind Doppler speed v_u
 *  - Range resolution DeltaR = c / (2 * B)
 */

export interface RadarRangeEquationInput {
  /** Peak transmitted RF power P_t (W; e.g. 50000 W = 50 kW) */
  peakTransmitPowerW: number;
  /** Operating carrier frequency f_c (GHz; e.g. 3.0 S-band, 9.5 X-band, 77 automotive) */
  carrierFrequencyGhz: number;
  /** Monostatic antenna transmit/receive gain G (dBi; e.g. 34 dBi) */
  antennaGainDbi: number;
  /** Target Radar Cross Section (RCS) sigma (m^2; e.g. 1 m^2 fighter, 10 m^2 car, 100 m^2 ship) */
  targetRcsM2: number;
  /** Slant range to target R (km) */
  targetRangeKm: number;
  /** Receiver matched-filter noise bandwidth B (MHz; defaults to 1.0 MHz) */
  receiverBandwidthMhz?: number;
  /** Receiver noise figure NF (dB; typically 2–6 dB; defaults to 4.0 dB) */
  noiseFigureDb?: number;
  /** Reference system noise temperature T_0 (K; defaults to 290 K) */
  noiseTempK?: number;
  /** Total RF transmit/receive/feed/processing system loss L_sys (dB; defaults to 6.0 dB) */
  systemLossDb?: number;
  /** One-way atmospheric attenuation alpha_atm (dB/km; defaults to 0.01 dB/km) */
  atmosphericLossDbPerKm?: number;
  /** Number of integrated radar pulses N_p (defaults to 1) */
  integratedPulses?: number;
  /** Pulse integration mode ('coherent' = N_p, 'non-coherent' = N_p^0.75; defaults to 'coherent') */
  integrationMode?: 'coherent' | 'non-coherent';
  /** Minimum required integrated SNR for target detection (dB; e.g. 13 dB for Pd=0.9, Pfa=1e-6) */
  minDetectableSnrDb?: number;
  /** Pulse Repetition Frequency PRF (Hz; e.g. 1000 Hz) */
  prfHz?: number;
}

export interface RadarRangeEquationResult {
  wavelengthM: number;
  receivedPowerW: number;
  receivedPowerDbm: number;
  thermalNoiseFloorW: number;
  thermalNoiseFloorDbm: number;
  twoWayAtmosphericLossDb: number;
  singlePulseSnrDb: number;
  integrationGainDb: number;
  integratedSnrDb: number;
  snrMarginDb: number;
  isTargetDetected: boolean;
  /** Maximum detection range R_max (km) where integrated SNR equals minDetectableSnrDb */
  maxDetectionRangeKm: number;
  /** Range resolution DeltaR = c / (2 * B) (m) */
  rangeResolutionM: number;
  /** Unambiguous range R_u = c / (2 * PRF) (km) */
  unambiguousRangeKm: number;
  /** Maximum unambiguous radial Doppler velocity v_u = lambda * PRF / 4 (m/s) */
  unambiguousVelocityMPerS: number;
}

const C_LIGHT = 299792458; // m/s
const K_BOLTZMANN = 1.380649e-23; // J/K

/**
 * Evaluates the monostatic pulsed radar range equation, thermal noise floor,
 * pulse integration gain, maximum detection range, range resolution, and
 * PRF range/Doppler ambiguity limits.
 */
export function analyzeRadarRangeEquation(
  input: RadarRangeEquationInput,
): RadarRangeEquationResult {
  const {
    peakTransmitPowerW: pt,
    carrierFrequencyGhz: fGhz,
    antennaGainDbi: gDbi,
    targetRcsM2: sigma,
    targetRangeKm: rKm,
    receiverBandwidthMhz: bwMhz = 1.0,
    noiseFigureDb: nfDb = 4.0,
    noiseTempK: t0 = 290,
    systemLossDb: lSysDb = 6.0,
    atmosphericLossDbPerKm: alphaAtm = 0.01,
    integratedPulses: nPulses = 1,
    integrationMode = 'coherent',
    minDetectableSnrDb: snrMinDb = 13.0,
    prfHz = 1000,
  } = input;

  if (pt <= 0 || fGhz <= 0 || sigma <= 0 || rKm <= 0 || bwMhz <= 0 || nPulses < 1 || prfHz <= 0) {
    throw new Error('Radar power, frequency, RCS, range, bandwidth, pulses, and PRF must be > 0');
  }

  const fHz = fGhz * 1e9;
  const lambda = C_LIGHT / fHz;
  const gLin = Math.pow(10, gDbi / 10);
  const lSysLin = Math.pow(10, lSysDb / 10);
  const nfLin = Math.pow(10, nfDb / 10);
  const bwHz = bwMhz * 1e6;

  const noiseFloorW = K_BOLTZMANN * t0 * bwHz * nfLin;
  const noiseFloorDbm = 10 * Math.log10(noiseFloorW * 1000);

  const intGainLin =
    integrationMode === 'coherent' ? nPulses : Math.pow(nPulses, 0.75);
  const intGainDb = 10 * Math.log10(intGainLin);

  const evalPrAtRangeM = (rM: number): { prW: number; atmLossDb: number } => {
    const atmDb = 2 * alphaAtm * (rM / 1000);
    const atmLin = Math.pow(10, atmDb / 10);
    const pr =
      (pt * gLin * gLin * lambda * lambda * sigma) /
      (Math.pow(4 * Math.PI, 3) * Math.pow(rM, 4) * lSysLin * atmLin);
    return { prW: pr, atmLossDb: atmDb };
  };

  const rM = rKm * 1000;
  const { prW, atmLossDb } = evalPrAtRangeM(rM);
  const prDbm = 10 * Math.log10(Math.max(1e-30, prW) * 1000);

  const singleSnrDb = 10 * Math.log10(Math.max(1e-30, prW / noiseFloorW));
  const integratedSnrDb = singleSnrDb + intGainDb;
  const snrMarginDb = integratedSnrDb - snrMinDb;

  // Invert radar equation (including two-way atmospheric attenuation) for R_max via bisection
  const snrMinLin = Math.pow(10, snrMinDb / 10);
  const freeSpaceRMaxM = Math.pow(
    (pt * gLin * gLin * lambda * lambda * sigma * intGainLin) /
      (Math.pow(4 * Math.PI, 3) * noiseFloorW * lSysLin * snrMinLin),
    0.25,
  );

  let maxRangeM = freeSpaceRMaxM;
  if (alphaAtm > 0) {
    let lo = 1.0;
    let hi = freeSpaceRMaxM;
    for (let iter = 0; iter < 50; iter++) {
      const mid = 0.5 * (lo + hi);
      const { prW: pMid } = evalPrAtRangeM(mid);
      if ((pMid * intGainLin) / noiseFloorW >= snrMinLin) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    maxRangeM = 0.5 * (lo + hi);
  }

  const rangeResM = C_LIGHT / (2 * bwHz);
  const unambigRangeKm = C_LIGHT / (2 * prfHz) / 1000;
  const unambigVelMPerS = (lambda * prfHz) / 4;

  return {
    wavelengthM: lambda,
    receivedPowerW: prW,
    receivedPowerDbm: prDbm,
    thermalNoiseFloorW: noiseFloorW,
    thermalNoiseFloorDbm: noiseFloorDbm,
    twoWayAtmosphericLossDb: atmLossDb,
    singlePulseSnrDb: singleSnrDb,
    integrationGainDb: intGainDb,
    integratedSnrDb,
    snrMarginDb,
    isTargetDetected: integratedSnrDb >= snrMinDb,
    maxDetectionRangeKm: maxRangeM / 1000,
    rangeResolutionM: rangeResM,
    unambiguousRangeKm: unambigRangeKm,
    unambiguousVelocityMPerS: unambigVelMPerS,
  };
}
