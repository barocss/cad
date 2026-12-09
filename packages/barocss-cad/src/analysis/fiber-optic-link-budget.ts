/**
 * Optical Fiber Communication Link Power & Dispersion Budget
 *
 * Benchmarks commercial photonics & telecom engineering CAE suites (OptiSystem,
 * VPIphotonics, RSoft OptSim, ITU-T G.652 / IEEE 802.3 optical link models):
 *  - Single-mode (SMF-28 at 1310 nm / 1550 nm) and Multi-mode (OM3 / OM4 at 850 nm) presets
 *  - Optical power link budget: fiber attenuation, connector pairs, fusion splices,
 *    chromatic/modal dispersion power penalty, and safety/repair margin
 *  - End-to-end rise-time budget: Tx + Rx + chromatic dispersion + modal dispersion
 *    checked against NRZ (0.7 / B) or RZ (0.35 / B) bit-period threshold
 *  - Attenuation-limited reach vs Dispersion-limited reach determination
 */

export type OpticalFiberKind = 'smf-1310' | 'smf-1550' | 'om3-850' | 'om4-850';

export interface OpticalFiberSpec {
  id: OpticalFiberKind;
  name: string;
  wavelengthNm: number;
  /** Fiber attenuation alpha (dB/km) */
  attenuationDbPerKm: number;
  /** Chromatic dispersion coefficient |D| (ps/(nm*km)) */
  chromaticDispersionPsPerNmKm: number;
  /** Modal bandwidth-distance product (MHz*km; Infinity for single-mode) */
  modalBandwidthMhzKm: number;
}

export interface FiberOpticLinkInput {
  /** Standard fiber preset */
  fiberType: OpticalFiberKind;
  /** Total link distance L (km) */
  linkLengthKm: number;
  /** Data bit rate B (Gbps) */
  bitRateGbps: number;
  /** Modulation coding format (defaults to 'nrz') */
  modulation?: 'nrz' | 'rz';
  /** Transmitter average launched optical power P_tx (dBm; e.g. 0 dBm for 10GBASE-LR) */
  txLaunchPowerDbm: number;
  /** Receiver minimum sensitivity P_rx,sens (dBm; e.g. -14.4 dBm) */
  rxSensitivityDbm: number;
  /** Receiver overload maximum power (dBm; defaults to +0.5 dBm) */
  rxOverloadDbm?: number;
  /** Transmitter spectral linewidth delta_lambda (nm; e.g. 0.1 nm DFB, 2.0 nm FP/VCSEL) */
  txSpectralWidthNm: number;
  /** Transmitter 10–90% electrical/optical rise time t_tx (ps; defaults to 30 ps) */
  txRiseTimePs?: number;
  /** Receiver 10–90% rise time t_rx (ps; defaults to 35 ps) */
  rxRiseTimePs?: number;
  /** Number of mated connector pairs (defaults to 2) */
  connectorPairs?: number;
  /** Loss per connector pair (dB; defaults to 0.5 dB) */
  lossPerConnectorDb?: number;
  /** Number of fusion splices (defaults to Math.floor(L / 2)) */
  spliceCount?: number;
  /** Loss per fusion splice (dB; defaults to 0.1 dB) */
  lossPerSpliceDb?: number;
  /** Dispersion & system power penalty (dB; defaults to 1.0 dB) */
  systemPenaltyDb?: number;
  /** Required engineering safety & aging margin (dB; defaults to 3.0 dB) */
  requiredSafetyMarginDb?: number;
}

export interface FiberOpticLinkResult {
  fiberType: OpticalFiberKind;
  linkLengthKm: number;
  bitRateGbps: number;
  fiberAttenuationLossDb: number;
  connectorLossDb: number;
  spliceLossDb: number;
  totalLinkLossDb: number;
  receivedPowerDbm: number;
  availablePowerBudgetDb: number;
  powerMarginDb: number;
  isReceiverOverloaded: boolean;
  chromaticDispersionSpreadPs: number;
  modalDispersionSpreadPs: number;
  totalSystemRiseTimePs: number;
  maxAllowedRiseTimePs: number;
  attenuationLimitedReachKm: number;
  dispersionLimitedReachKm: number;
  governingLimit: 'attenuation' | 'dispersion';
  passesPowerBudget: boolean;
  passesRiseTimeBudget: boolean;
  passesLinkDesign: boolean;
}

export const OPTICAL_FIBER_PRESETS: Record<OpticalFiberKind, OpticalFiberSpec> = {
  'smf-1310': {
    id: 'smf-1310',
    name: 'ITU-T G.652 SMF-28 @ 1310 nm',
    wavelengthNm: 1310,
    attenuationDbPerKm: 0.35,
    chromaticDispersionPsPerNmKm: 1.5, // near zero-dispersion wavelength
    modalBandwidthMhzKm: Number.POSITIVE_INFINITY,
  },
  'smf-1550': {
    id: 'smf-1550',
    name: 'ITU-T G.652 SMF-28 @ 1550 nm',
    wavelengthNm: 1550,
    attenuationDbPerKm: 0.2,
    chromaticDispersionPsPerNmKm: 17.0,
    modalBandwidthMhzKm: Number.POSITIVE_INFINITY,
  },
  'om3-850': {
    id: 'om3-850',
    name: 'OM3 Laser-Optimized 50 um MMF @ 850 nm',
    wavelengthNm: 850,
    attenuationDbPerKm: 3.0,
    chromaticDispersionPsPerNmKm: 95.0,
    modalBandwidthMhzKm: 2000,
  },
  'om4-850': {
    id: 'om4-850',
    name: 'OM4 Laser-Optimized 50 um MMF @ 850 nm',
    wavelengthNm: 850,
    attenuationDbPerKm: 3.0,
    chromaticDispersionPsPerNmKm: 95.0,
    modalBandwidthMhzKm: 4700,
  },
};

/**
 * Evaluates a single-mode or multi-mode optical fiber communication link for
 * optical power budget, receiver overload, chromatic/modal rise-time dispersion,
 * and attenuation- vs dispersion-limited reach.
 */
export function analyzeFiberOpticLink(
  input: FiberOpticLinkInput,
): FiberOpticLinkResult {
  const spec = OPTICAL_FIBER_PRESETS[input.fiberType];
  const {
    linkLengthKm: L,
    bitRateGbps: B,
    modulation = 'nrz',
    txLaunchPowerDbm: pTx,
    rxSensitivityDbm: pRxSens,
    rxOverloadDbm = 0.5,
    txSpectralWidthNm: dLambda,
    txRiseTimePs = 30,
    rxRiseTimePs = 35,
    connectorPairs = 2,
    lossPerConnectorDb = 0.5,
    spliceCount = Math.floor(L / 2),
    lossPerSpliceDb = 0.1,
    systemPenaltyDb = 1.0,
    requiredSafetyMarginDb = 3.0,
  } = input;

  if (L <= 0 || B <= 0 || dLambda < 0) {
    throw new Error('Link length L > 0, bitRateGbps > 0, and spectral width >= 0 required');
  }
  if (pTx <= pRxSens) {
    throw new Error('Transmitter launch power must exceed receiver sensitivity');
  }

  // Optical Power Budget
  const fiberLoss = spec.attenuationDbPerKm * L;
  const connLoss = connectorPairs * lossPerConnectorDb;
  const spliceLoss = spliceCount * lossPerSpliceDb;
  const totalLinkLoss = fiberLoss + connLoss + spliceLoss;
  const pRx = pTx - totalLinkLoss;
  const availBudget = pTx - pRxSens;
  const powerMargin = pRx - pRxSens - systemPenaltyDb;
  const isOverloaded = pRx > rxOverloadDbm;

  // Rise-Time & Dispersion Budget (ps)
  const tChromatic = spec.chromaticDispersionPsPerNmKm * dLambda * L;
  // Modal dispersion rise time: t_mod (ps) = 440,000 * L_km / BW_(MHz*km)
  const tModal = Number.isFinite(spec.modalBandwidthMhzKm)
    ? (440000 * L) / spec.modalBandwidthMhzKm
    : 0;

  const tSys = Math.sqrt(
    txRiseTimePs * txRiseTimePs +
      rxRiseTimePs * rxRiseTimePs +
      tChromatic * tChromatic +
      tModal * tModal,
  );
  // Bit period T_b (ps) = 1000 / B_Gbps; NRZ limit = 0.70 * T_b, RZ limit = 0.35 * T_b
  const bitPeriodPs = 1000 / B;
  const maxAllowedRiseTimePs = (modulation === 'nrz' ? 0.7 : 0.35) * bitPeriodPs;

  // Attenuation-limited maximum reach (accounting for fixed connector/penalty/safety margin)
  const fixedLosses = connLoss + systemPenaltyDb + requiredSafetyMarginDb;
  const effAttenPerKm = spec.attenuationDbPerKm + lossPerSpliceDb / 2;
  const attenLimitedReachKm = Math.max(0, (availBudget - fixedLosses) / effAttenPerKm);

  // Dispersion-limited maximum reach (where fiber dispersion fills remaining rise-time budget)
  const remRiseSq =
    maxAllowedRiseTimePs * maxAllowedRiseTimePs -
    txRiseTimePs * txRiseTimePs -
    rxRiseTimePs * rxRiseTimePs;
  const dispPerKm = Math.sqrt(
    Math.pow(spec.chromaticDispersionPsPerNmKm * dLambda, 2) +
      (Number.isFinite(spec.modalBandwidthMhzKm)
        ? Math.pow(440000 / spec.modalBandwidthMhzKm, 2)
        : 0),
  );
  const dispLimitedReachKm =
    remRiseSq <= 0
      ? 0
      : dispPerKm > 1e-9
        ? Math.sqrt(remRiseSq) / dispPerKm
        : Number.POSITIVE_INFINITY;

  const passesPowerBudget = powerMargin >= requiredSafetyMarginDb && !isOverloaded;
  const passesRiseTimeBudget = tSys <= maxAllowedRiseTimePs;

  return {
    fiberType: input.fiberType,
    linkLengthKm: L,
    bitRateGbps: B,
    fiberAttenuationLossDb: fiberLoss,
    connectorLossDb: connLoss,
    spliceLossDb: spliceLoss,
    totalLinkLossDb: totalLinkLoss,
    receivedPowerDbm: pRx,
    availablePowerBudgetDb: availBudget,
    powerMarginDb: powerMargin,
    isReceiverOverloaded: isOverloaded,
    chromaticDispersionSpreadPs: tChromatic,
    modalDispersionSpreadPs: tModal,
    totalSystemRiseTimePs: tSys,
    maxAllowedRiseTimePs,
    attenuationLimitedReachKm: attenLimitedReachKm,
    dispersionLimitedReachKm: dispLimitedReachKm,
    governingLimit:
      dispLimitedReachKm < attenLimitedReachKm ? 'dispersion' : 'attenuation',
    passesPowerBudget,
    passesRiseTimeBudget,
    passesLinkDesign: passesPowerBudget && passesRiseTimeBudget,
  };
}
