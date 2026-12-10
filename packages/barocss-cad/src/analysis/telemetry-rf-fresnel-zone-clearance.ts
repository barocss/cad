/**
 * Point-to-Point Microwave / RF Link Fresnel Zone Clearance & ITU-R P.526 Diffraction Solver
 *
 * Benchmarks Pathloss, Radio Mobile & ITU-R P.526-15:
 * - First Fresnel zone radius F_1 at terrain obstacle and atmospheric k-factor earth bulge h_e
 * - Line-of-sight beam elevation, net obstacle clearance & 60% Fresnel zone adequacy check
 * - Fresnel-Kirchhoff diffraction parameter v & ITU-R P.526 single knife-edge diffraction loss J(v)
 * - Free-space path loss (FSPL), total path loss, and additional symmetrical tower height sizing
 */

export interface RfFresnelClearanceInput {
  /** Carrier radio frequency f (GHz, e.g. 6.0 or 11.0 GHz) */
  frequencyGhz: number;
  /** Total horizontal link distance D (km) */
  totalDistanceKm: number;
  /** Distance from transmitter to dominant terrain/building obstacle d_1 (km, 0 < d_1 < D) */
  obstacleDistanceFromTxKm: number;
  /** Transmitter antenna center elevation above sea level h_tx (m) */
  txAntennaElevationM: number;
  /** Receiver antenna center elevation above sea level h_rx (m) */
  rxAntennaElevationM: number;
  /** Obstacle peak elevation above sea level h_obs (m) */
  obstacleElevationM: number;
  /** Effective Earth radius factor k (default 4/3 = 1.333 standard; 2/3 severe sub-refraction) */
  earthRadiusFactorK?: number;
  /** Minimum target Fresnel clearance fraction (default 0.60 = 60% of 1st Fresnel zone) */
  minClearanceFraction?: number;
}

export interface RfFresnelClearanceResult {
  /** Carrier wavelength lambda (m) */
  wavelengthM: number;
  /** First Fresnel zone radius F_1 at obstacle location (m) */
  firstFresnelRadiusM: number;
  /** Atmospheric k-factor Earth curvature bulge at obstacle h_bulge (m) */
  earthBulgeM: number;
  /** Geometric straight-line LOS elevation at obstacle h_los (m ASL) */
  losElevationAtObstacleM: number;
  /** Net beam clearance above obstacle + earth bulge (m, negative = obstructed) */
  netClearanceM: number;
  /** Normalized Fresnel clearance ratio c_net / F_1 */
  fresnelClearanceRatio: number;
  /** True when fresnelClearanceRatio >= minClearanceFraction (default 0.60) */
  meetsFresnelClearance: boolean;
  /** Fresnel-Kirchhoff diffraction parameter v (v > 0 obstructed, v = 0 grazing, v < 0 clear) */
  diffractionParameterV: number;
  /** ITU-R P.526 single knife-edge excess diffraction loss J(v) (dB) */
  knifeEdgeDiffractionLossDb: number;
  /** Free-space path loss FSPL (dB) & total path loss FSPL + J(v) (dB) */
  freeSpacePathLossDb: number;
  totalPathLossDb: number;
  /** Additional symmetrical TX & RX tower height needed to satisfy minClearanceFraction (m) */
  additionalSymmetricalTowerHeightM: number;
}

const SPEED_OF_LIGHT_M_PER_S = 299792458;
const EARTH_DIAMETER_M = 12742000;

/**
 * Computes ITU-R P.526-15 single knife-edge diffraction attenuation J(v) (dB).
 */
export function computeKnifeEdgeDiffractionLossDb(v: number): number {
  if (v <= -0.78) return 0;
  const term = Math.sqrt((v - 0.1) * (v - 0.1) + 1) + v - 0.1;
  return Math.max(0, 6.9 + 20 * Math.log10(term));
}

/**
 * Evaluates microwave point-to-point link Fresnel zone clearance, Earth curvature bulge,
 * ITU-R P.526 knife-edge diffraction loss, FSPL, and tower height sizing.
 */
export function analyzeRfFresnelClearance(
  input: RfFresnelClearanceInput
): RfFresnelClearanceResult {
  const {
    frequencyGhz: fGhz,
    totalDistanceKm: D,
    obstacleDistanceFromTxKm: d1,
    txAntennaElevationM: hTx,
    rxAntennaElevationM: hRx,
    obstacleElevationM: hObs,
    earthRadiusFactorK: k = 4 / 3,
    minClearanceFraction: minFrac = 0.6,
  } = input;

  if (fGhz <= 0 || D <= 0 || d1 <= 0 || d1 >= D || k <= 0 || minFrac < 0) {
    throw new Error('Frequency, distances (0 < d1 < D), earth radius factor k, and clearance fraction must be valid');
  }

  const d2 = D - d1;
  const wavelengthM = SPEED_OF_LIGHT_M_PER_S / (fGhz * 1e9);
  const firstFresnelRadiusM = Math.sqrt((wavelengthM * (d1 * 1000) * (d2 * 1000)) / (D * 1000));

  const earthBulgeM = ((d1 * 1000) * (d2 * 1000)) / (EARTH_DIAMETER_M * k);
  const losElevationAtObstacleM = hTx + (hRx - hTx) * (d1 / D);
  const netClearanceM = losElevationAtObstacleM - (hObs + earthBulgeM);
  const fresnelClearanceRatio = netClearanceM / firstFresnelRadiusM;
  const meetsFresnelClearance = fresnelClearanceRatio + 1e-9 >= minFrac;

  // Fresnel-Kirchhoff parameter v = -c_net * sqrt(2) / F_1
  const diffractionParameterV = (-netClearanceM * Math.SQRT2) / firstFresnelRadiusM;
  const knifeEdgeDiffractionLossDb = computeKnifeEdgeDiffractionLossDb(diffractionParameterV);

  const freeSpacePathLossDb = 92.45 + 20 * Math.log10(D) + 20 * Math.log10(fGhz);
  const totalPathLossDb = freeSpacePathLossDb + knifeEdgeDiffractionLossDb;

  const targetClearanceM = minFrac * firstFresnelRadiusM;
  const additionalSymmetricalTowerHeightM = Math.max(0, targetClearanceM - netClearanceM);

  return {
    wavelengthM,
    firstFresnelRadiusM,
    earthBulgeM,
    losElevationAtObstacleM,
    netClearanceM,
    fresnelClearanceRatio,
    meetsFresnelClearance,
    diffractionParameterV,
    knifeEdgeDiffractionLossDb,
    freeSpacePathLossDb,
    totalPathLossDb,
    additionalSymmetricalTowerHeightM,
  };
}
