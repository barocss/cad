/**
 * Spacecraft RF Satellite Link Budget Solver (Friis Transmission & Wertz SMAD)
 *
 * Benchmarks AGI STK, SatMaster & Wertz Space Mission Engineering:
 * - Parabolic reflector antenna gain (dBi) & 3-dB half-power beamwidth
 * - Transmit EIRP, Free-Space Path Loss (FSPL), atmospheric/rain & pointing losses
 * - Receiver figure-of-merit G/T, carrier-to-noise-density C/N0, and Eb/N0 link margin
 * - Channel SNR and Shannon theoretical spectral capacity (Mbps)
 */

export interface SatelliteLinkBudgetInput {
  /** Carrier RF frequency f (GHz, e.g. 8.4 X-band, 12.0 Ku-band, 20.0 Ka-band) */
  carrierFrequencyGhz: number;
  /** Slant range distance from transmitter to receiver d (km) */
  slantRangeKm: number;
  /** RF transmitter amplifier output power P_t (W) */
  transmitPowerWatts: number;
  /** Transmit parabolic dish diameter D_t (m) */
  txAntennaDiameterM: number;
  /** Transmit antenna aperture efficiency eta_t (default 0.60) */
  txAntennaEfficiency?: number;
  /** Transmit waveguide/feedline insertion loss L_tx (dB, default 1.0) */
  txLineLossDb?: number;
  /** Receive parabolic dish diameter D_r (m) */
  rxAntennaDiameterM: number;
  /** Receive antenna aperture efficiency eta_r (default 0.65) */
  rxAntennaEfficiency?: number;
  /** Receiver equivalent system noise temperature T_sys (K) */
  rxSystemNoiseTempK: number;
  /** Atmospheric gaseous absorption + rain fade loss L_atm (dB, default 1.5) */
  atmosphericLossDb?: number;
  /** Combined pointing, polarization & implementation losses (dB, default 0.8) */
  pointingAndMiscLossDb?: number;
  /** Information bit rate R_b (Mbps) */
  dataRateMbps: number;
  /** Required demodulator Eb/N0 threshold for target BER (dB, e.g. 4.5 for QPSK+LDPC) */
  requiredEbNoDb: number;
  /** Occupied RF channel noise bandwidth B (MHz, defaults to dataRateMbps) */
  channelBandwidthMhz?: number;
}

export interface SatelliteLinkBudgetResult {
  /** Carrier free-space wavelength lambda (m) */
  wavelengthM: number;
  /** Transmit power (dBW) */
  transmitPowerDbw: number;
  /** Transmit antenna gain G_t (dBi) & 3-dB beamwidth (deg) */
  txAntennaGainDbi: number;
  txHalfPowerBeamwidthDeg: number;
  /** Equivalent Isotropically Radiated Power EIRP (dBW) */
  eirpDbw: number;
  /** Free-Space Path Loss FSPL (dB) */
  freeSpacePathLossDb: number;
  /** Total path + atmospheric + pointing propagation losses (dB) */
  totalPropagationLossDb: number;
  /** Receive antenna gain G_r (dBi) & 3-dB beamwidth (deg) */
  rxAntennaGainDbi: number;
  rxHalfPowerBeamwidthDeg: number;
  /** Received signal power at LNA input P_r (dBW) */
  receivedPowerDbw: number;
  /** Receiver figure-of-merit G/T (dB/K) */
  receiverGOverTDbPerK: number;
  /** Carrier-to-noise spectral density ratio C/N0 (dB-Hz) */
  cOverN0DbHz: number;
  /** Achieved energy-per-bit to noise spectral density Eb/N0 (dB) */
  achievedEbNoDb: number;
  /** Link margin = Eb/N0 - Eb/N0_req (dB) */
  linkMarginDb: number;
  /** True when link closes with non-negative margin */
  linkClosed: boolean;
  /** Channel carrier-to-noise ratio C/N (SNR) in occupied bandwidth (dB) */
  channelSnrDb: number;
  /** Shannon theoretical channel capacity C = B * log2(1 + SNR) (Mbps) */
  shannonCapacityMbps: number;
}

const SPEED_OF_LIGHT_M_PER_S = 299792458;
const BOLTZMANN_DBW_PER_HZ_K = 10 * Math.log10(1.380649e-23); // -228.5991 dBW/(Hz*K)

/**
 * Computes parabolic dish antenna boresight gain (dBi) and approximate 3-dB beamwidth (deg).
 */
export function computeParabolicAntennaGainDbi(
  diameterM: number,
  frequencyGhz: number,
  apertureEfficiency = 0.6
): { gainDbi: number; halfPowerBeamwidthDeg: number } {
  if (diameterM <= 0 || frequencyGhz <= 0 || apertureEfficiency <= 0 || apertureEfficiency > 1) {
    throw new Error('Diameter and frequency must be > 0, and aperture efficiency in (0, 1]');
  }
  const wavelengthM = SPEED_OF_LIGHT_M_PER_S / (frequencyGhz * 1e9);
  const gainLinear = apertureEfficiency * Math.pow((Math.PI * diameterM) / wavelengthM, 2);
  const gainDbi = 10 * Math.log10(gainLinear);
  const halfPowerBeamwidthDeg = (70 * wavelengthM) / diameterM;
  return { gainDbi, halfPowerBeamwidthDeg };
}

/**
 * Evaluates a spacecraft-to-ground or inter-satellite RF communications link budget.
 */
export function analyzeSatelliteLinkBudget(
  input: SatelliteLinkBudgetInput
): SatelliteLinkBudgetResult {
  const {
    carrierFrequencyGhz: fGhz,
    slantRangeKm,
    transmitPowerWatts: ptW,
    txAntennaDiameterM: dtM,
    txAntennaEfficiency: etaT = 0.6,
    txLineLossDb: lTx = 1.0,
    rxAntennaDiameterM: drM,
    rxAntennaEfficiency: etaR = 0.65,
    rxSystemNoiseTempK: tSys,
    atmosphericLossDb: lAtm = 1.5,
    pointingAndMiscLossDb: lMisc = 0.8,
    dataRateMbps: rbMbps,
    requiredEbNoDb,
    channelBandwidthMhz: bwMhz = input.dataRateMbps,
  } = input;

  if (
    fGhz <= 0 ||
    slantRangeKm <= 0 ||
    ptW <= 0 ||
    tSys <= 0 ||
    rbMbps <= 0 ||
    bwMhz <= 0 ||
    lTx < 0 ||
    lAtm < 0 ||
    lMisc < 0
  ) {
    throw new Error('RF link frequency, range, power, noise temperature, rate, and losses must be valid');
  }

  const wavelengthM = SPEED_OF_LIGHT_M_PER_S / (fGhz * 1e9);
  const txAnt = computeParabolicAntennaGainDbi(dtM, fGhz, etaT);
  const rxAnt = computeParabolicAntennaGainDbi(drM, fGhz, etaR);

  const transmitPowerDbw = 10 * Math.log10(ptW);
  const eirpDbw = transmitPowerDbw + txAnt.gainDbi - lTx;

  const slantRangeM = slantRangeKm * 1000;
  const freeSpacePathLossDb = 20 * Math.log10((4 * Math.PI * slantRangeM) / wavelengthM);
  const totalPropagationLossDb = freeSpacePathLossDb + lAtm + lMisc;

  const receivedPowerDbw = eirpDbw - totalPropagationLossDb + rxAnt.gainDbi;
  const receiverGOverTDbPerK = rxAnt.gainDbi - 10 * Math.log10(tSys);

  const cOverN0DbHz =
    eirpDbw - totalPropagationLossDb + receiverGOverTDbPerK - BOLTZMANN_DBW_PER_HZ_K;
  const achievedEbNoDb = cOverN0DbHz - 10 * Math.log10(rbMbps * 1e6);
  const linkMarginDb = achievedEbNoDb - requiredEbNoDb;
  const linkClosed = linkMarginDb >= 0;

  const channelSnrDb = cOverN0DbHz - 10 * Math.log10(bwMhz * 1e6);
  const snrLinear = Math.pow(10, channelSnrDb / 10);
  const shannonCapacityMbps = bwMhz * Math.log2(1 + snrLinear);

  return {
    wavelengthM,
    transmitPowerDbw,
    txAntennaGainDbi: txAnt.gainDbi,
    txHalfPowerBeamwidthDeg: txAnt.halfPowerBeamwidthDeg,
    eirpDbw,
    freeSpacePathLossDb,
    totalPropagationLossDb,
    rxAntennaGainDbi: rxAnt.gainDbi,
    rxHalfPowerBeamwidthDeg: rxAnt.halfPowerBeamwidthDeg,
    receivedPowerDbw,
    receiverGOverTDbPerK,
    cOverN0DbHz,
    achievedEbNoDb,
    linkMarginDb,
    linkClosed,
    channelSnrDb,
    shannonCapacityMbps,
  };
}
