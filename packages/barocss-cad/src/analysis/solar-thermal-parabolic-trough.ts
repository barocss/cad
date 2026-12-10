/**
 * Concentrated Solar Power (CSP) Parabolic Trough Collector Optical & Thermal Analyzer.
 *
 * Benchmarks NREL SAM / SolTrace / Duffie & Beckman & Schott PTR70 / EuroTrough:
 *  - Parabolic trough geometry: rim angle, focal length & geometric concentration ratio
 *  - Incidence Angle Modifier (IAM) & optical efficiency (mirror, intercept, glass, absorber)
 *  - Evacuated-tube receiver radiative + bracket conduction heat loss (W/m)
 *  - Useful thermal output, net collector efficiency & HTF solar-field loop temperature rise
 */

export interface ParabolicTroughInput {
  /** Parabolic mirror aperture width W_a (m, e.g., 5.77 for EuroTrough ET-150). */
  apertureWidthM: number;
  /** Parabolic focal length f (m, e.g., 1.71 for EuroTrough ET-150). */
  focalLengthM: number;
  /** Absorber receiver steel tube outer diameter D_o (m, e.g., 0.070 for PTR70). */
  receiverOuterDiameterM: number;
  /** Total active solar collector loop aperture length L (m, e.g., 600 m). */
  loopLengthM: number;
  /** Direct Normal Irradiance DNI (W/m^2, e.g., 850). */
  directNormalIrradianceWPerM2: number;
  /** Solar incidence angle theta relative to aperture normal (deg, 0-75, default 0). */
  incidenceAngleDeg?: number;
  /** HTF loop inlet temperature T_in (deg C, e.g., 293 for Therminol VP-1). */
  htfInletTempC: number;
  /** HTF mass flow rate through loop m_dot (kg/s, e.g., 7.5). */
  htfMassFlowKgPerS: number;
  /** HTF specific heat capacity Cp (kJ/(kg*K), default 2.45 for synthetic oil at 340 C). */
  htfCpKJPerKgK?: number;
  /** Ambient dry-bulb temperature T_amb (deg C, default 25). */
  ambientTempC?: number;
  /** Clean mirror reflectance rho_m (default 0.935). */
  mirrorReflectance?: number;
  /** Optical geometric intercept factor gamma_int (default 0.96). */
  interceptFactor?: number;
  /** Glass envelope transmittance tau_g (default 0.965). */
  glassTransmittance?: number;
  /** Selective coating solar absorptance alpha_abs (default 0.955). */
  absorberAbsorptance?: number;
  /** Selective coating IR emittance at operating temperature epsilon_abs (default 0.10). */
  absorberEmittance?: number;
  /** Linear bracket/bellows conductive heat-loss coefficient U_br (W/(m*K), default 0.11). */
  bracketLossCoeffWPerMK?: number;
}

export interface ParabolicTroughGeometry {
  /** Parabolic trough rim angle phi_r (deg). */
  rimAngleDeg: number;
  /** Geometric concentration ratio C_g = W_a / (pi * D_o). */
  concentrationRatio: number;
  /** Total collector aperture area A_a = W_a * L (m^2). */
  apertureAreaM2: number;
  /** Total receiver absorber outer surface area A_r = pi * D_o * L (m^2). */
  receiverSurfaceAreaM2: number;
}

export interface ParabolicTroughResult {
  geometry: ParabolicTroughGeometry;
  /** Incidence Angle Modifier IAM(theta) (dimensionless, 1.0 at normal incidence). */
  incidenceAngleModifier: number;
  /** Effective optical efficiency eta_opt = rho*gamma*tau*alpha*IAM. */
  opticalEfficiency: number;
  /** Solar thermal power absorbed by receiver tubes Q_abs (kW). */
  absorbedSolarPowerKW: number;
  /** Linear evacuated-tube receiver thermal loss rate q_loss (W/m). */
  receiverLinearHeatLossWPerM: number;
  /** Total receiver thermal heat loss across loop Q_loss (kW). */
  totalHeatLossKW: number;
  /** Net useful thermal power delivered to HTF Q_useful (kW). */
  usefulThermalPowerKW: number;
  /** Net collector thermal efficiency Q_useful / (DNI * A_a). */
  netThermalEfficiency: number;
  /** HTF loop outlet temperature T_out (deg C). */
  htfOutletTempC: number;
  /** HTF temperature rise across solar loop DeltaT_htf (K). */
  htfTempRiseK: number;
}

const STEFAN_BOLTZMANN = 5.670374419e-8;

/**
 * Computes parabolic trough rim angle, concentration ratio, and aperture/receiver areas.
 */
export function computeParabolicTroughGeometry(params: {
  apertureWidthM: number;
  focalLengthM: number;
  receiverOuterDiameterM: number;
  loopLengthM: number;
}): ParabolicTroughGeometry {
  const {
    apertureWidthM: wa,
    focalLengthM: f,
    receiverOuterDiameterM: dO,
    loopLengthM: len,
  } = params;
  if (wa <= 0 || f <= 0 || dO <= 0 || len <= 0) {
    throw new Error('Aperture width, focal length, receiver diameter, and loop length must be positive.');
  }
  const rimAngleDeg = (2 * Math.atan(wa / (4 * f)) * 180) / Math.PI;
  const concentrationRatio = wa / (Math.PI * dO);
  const apertureAreaM2 = wa * len;
  const receiverSurfaceAreaM2 = Math.PI * dO * len;
  return {
    rimAngleDeg,
    concentrationRatio,
    apertureAreaM2,
    receiverSurfaceAreaM2,
  };
}

/**
 * Analyzes a CSP parabolic trough solar collector loop using EuroTrough IAM
 * optics, evacuated-tube receiver heat losses, and iterative mean HTF balance.
 */
export function analyzeParabolicTroughCollector(
  input: ParabolicTroughInput,
): ParabolicTroughResult {
  const thetaDeg = Math.abs(input.incidenceAngleDeg ?? 0);
  const cp = input.htfCpKJPerKgK ?? 2.45;
  const tAmbC = input.ambientTempC ?? 25;
  const rhoM = input.mirrorReflectance ?? 0.935;
  const gammaInt = input.interceptFactor ?? 0.96;
  const tauG = input.glassTransmittance ?? 0.965;
  const alphaAbs = input.absorberAbsorptance ?? 0.955;
  const epsAbs = input.absorberEmittance ?? 0.1;
  const uBracket = input.bracketLossCoeffWPerMK ?? 0.11;

  if (
    input.directNormalIrradianceWPerM2 < 0 ||
    thetaDeg >= 85 ||
    input.htfMassFlowKgPerS <= 0 ||
    cp <= 0 ||
    rhoM <= 0 ||
    rhoM > 1 ||
    epsAbs <= 0 ||
    epsAbs > 1
  ) {
    throw new Error('Invalid DNI, incidence angle, HTF flow/Cp, or optical properties.');
  }

  const geometry = computeParabolicTroughGeometry({
    apertureWidthM: input.apertureWidthM,
    focalLengthM: input.focalLengthM,
    receiverOuterDiameterM: input.receiverOuterDiameterM,
    loopLengthM: input.loopLengthM,
  });

  // EuroTrough Incidence Angle Modifier IAM(theta)
  const thetaRad = (thetaDeg * Math.PI) / 180;
  const incidenceAngleModifier = Math.max(
    0,
    Math.cos(thetaRad) - 5.25097e-4 * thetaDeg - 2.85962e-5 * thetaDeg * thetaDeg,
  );
  const opticalEfficiency =
    rhoM * gammaInt * tauG * alphaAbs * incidenceAngleModifier;

  const incidentSolarKW =
    (input.directNormalIrradianceWPerM2 * geometry.apertureAreaM2) / 1000;
  const absorbedSolarPowerKW = incidentSolarKW * opticalEfficiency;

  // Iterate mean HTF temperature T_mean to self-consistency with radiative heat loss
  const tAmbK = tAmbC + 273.15;
  const receiverPerimM = Math.PI * input.receiverOuterDiameterM;
  let tOutC = input.htfInletTempC + 60;
  let receiverLinearHeatLossWPerM = 0;
  let totalHeatLossKW = 0;
  let usefulThermalPowerKW = 0;

  for (let iter = 0; iter < 25; iter++) {
    const tMeanC = 0.5 * (input.htfInletTempC + tOutC);
    const tMeanK = tMeanC + 273.15;
    const qRadWPerM =
      epsAbs * STEFAN_BOLTZMANN * receiverPerimM * (tMeanK ** 4 - tAmbK ** 4);
    const qCondWPerM = uBracket * Math.max(0, tMeanC - tAmbC);
    receiverLinearHeatLossWPerM = Math.max(0, qRadWPerM + qCondWPerM);
    totalHeatLossKW = (receiverLinearHeatLossWPerM * input.loopLengthM) / 1000;
    usefulThermalPowerKW = Math.max(0, absorbedSolarPowerKW - totalHeatLossKW);
    const nextTOutC =
      input.htfInletTempC + usefulThermalPowerKW / (input.htfMassFlowKgPerS * cp);
    if (Math.abs(nextTOutC - tOutC) < 1e-6) {
      tOutC = nextTOutC;
      break;
    }
    tOutC = nextTOutC;
  }

  const htfTempRiseK = tOutC - input.htfInletTempC;
  const netThermalEfficiency =
    incidentSolarKW > 0 ? usefulThermalPowerKW / incidentSolarKW : 0;

  return {
    geometry,
    incidenceAngleModifier,
    opticalEfficiency,
    absorbedSolarPowerKW,
    receiverLinearHeatLossWPerM,
    totalHeatLossKW,
    usefulThermalPowerKW,
    netThermalEfficiency,
    htfOutletTempC: tOutC,
    htfTempRiseK,
  };
}
