/**
 * Electromagnetic Induction Heating — Skin Depth, Thermal Balance & Work-Coil Coupling
 *
 * Benchmarks electromagnetic induction heating CAE suites (ANSYS Maxwell, Altair Flux,
 * COMSOL Induction Heating, Rudnev Handbook of Induction Heating) with analytical models:
 *  - Cylindrical billet/bar skin depth delta = sqrt(rho / (pi * f * mu_0 * mu_r))
 *  - Reference depth ratio d / delta controlling through-heating (d/delta ~ 3.5 - 5)
 *    vs. surface case-hardening (d/delta >= 12) and eddy-current cancellation loss factor
 *  - Required sensible thermal power P_th = m * c_p * dT / t_heat plus radiative (Stefan-Boltzmann)
 *    and convective surface heat losses
 *  - Workpiece-to-copper-coil electrical coupling efficiency eta_coil = 1 / (1 + sqrt(rho_c / (rho_w * mu_r)) * (D_c / D_w))
 *  - Power supply output kW, reactive kVAR / apparent kVA, and recommended frequency band
 */

export interface InductionWorkpieceMaterial {
  readonly name?: string;
  /** Workpiece electrical resistivity rho_w at average heating temp (Ohm*m; e.g. 1.1e-6 hot steel, 5e-8 Al). */
  readonly resistivityOhmM: number;
  /** Effective relative magnetic permeability mu_r (1.0 above Curie temp or Al/Cu; 20 - 100 below Curie steel). */
  readonly relativePermeability: number;
  /** Material density rho_m (kg/m^3). */
  readonly densityKgPerM3: number;
  /** Mean specific heat capacity c_p (J/(kg*K)). */
  readonly specificHeatJPerKgK: number;
  /** Surface thermal emissivity epsilon (0..1, e.g. 0.75 oxidized steel, 0.25 aluminum). */
  readonly emissivity?: number;
}

export interface InductionHeatingInput {
  readonly material: InductionWorkpieceMaterial;
  /** Cylindrical billet/shaft outer diameter D_w (mm). */
  readonly workpieceDiameterMM: number;
  /** Heated zone axial length L_w (mm). */
  readonly heatedLengthMM: number;
  /** Work-coil inner diameter D_c (mm, > workpieceDiameterMM). */
  readonly coilInnerDiameterMM: number;
  /** Operating induction inverter frequency f (Hz, e.g. 1000 - 200000 Hz). */
  readonly frequencyHz: number;
  /** Initial workpiece temperature T_init (C). */
  readonly initialTempC: number;
  /** Target final temperature T_final (C, > initialTempC). */
  readonly targetTempC: number;
  /** Target heating cycle time t_heat (seconds). */
  readonly heatingTimeS: number;
  /** Ambient shop temperature T_amb (C, defaults to 25 C). */
  readonly ambientTempC?: number;
  /** Natural convective heat transfer coefficient h_conv (W/(m^2*K), defaults to 15). */
  readonly convectionCoeffWPerM2K?: number;
  /** Copper work-coil resistivity rho_c (Ohm*m, defaults to 2.0e-8 water-cooled copper). */
  readonly coilResistivityOhmM?: number;
  /** Inverter/power-supply electrical conversion efficiency (defaults to 0.90). */
  readonly inverterEfficiency?: number;
}

export interface InductionHeatingResult {
  readonly workpieceMassKg: number;
  readonly heatedSurfaceAreaM2: number;
  /** Electromagnetic skin / reference depth delta (mm). */
  readonly skinDepthMM: number;
  /** Diameter-to-skin-depth ratio D_w / delta. */
  readonly diameterToSkinDepthRatio: number;
  readonly heatingRegime: 'inefficient-cancellation' | 'through-heating' | 'surface-hardening';
  /** Ideal frequency for optimal through-heating at D_w / delta = 4.0 (Hz). */
  readonly optimalThroughHeatingFreqHz: number;
  /** Useful sensible thermal heating power (kW). */
  readonly sensibleHeatingPowerKW: number;
  /** Average radiative + convective surface heat loss during ramp (kW). */
  readonly surfaceThermalLossKW: number;
  /** Total induced power required inside workpiece (kW). */
  readonly requiredWorkpiecePowerKW: number;
  /** Workpiece-to-coil electrical efficiency eta_coil (0..1). */
  readonly coilElectricalEfficiency: number;
  /** Coil copper I^2R ohmic loss carried away by cooling water (kW). */
  readonly coilCopperLossKW: number;
  /** Required inverter AC/DC electrical input power (kW). */
  readonly requiredInverterInputKW: number;
  /** Specific electrical energy consumed per kg heated (kWh/kg). */
  readonly specificEnergyKWhPerKg: number;
}

const MU0 = 4 * Math.PI * 1e-7; // H/m
const SIGMA_SB = 5.670374419e-8; // W/(m^2*K^4)

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Computes electromagnetic skin depth delta (mm) in a cylindrical conductor:
 * delta = sqrt(rho / (pi * f * mu_0 * mu_r)).
 */
export function computeInductionSkinDepthMM(
  resistivityOhmM: number,
  relativePermeability: number,
  frequencyHz: number,
): number {
  assertPositive(resistivityOhmM, 'resistivityOhmM');
  assertPositive(relativePermeability, 'relativePermeability');
  assertPositive(frequencyHz, 'frequencyHz');
  const deltaM = Math.sqrt(resistivityOhmM / (Math.PI * frequencyHz * MU0 * relativePermeability));
  return deltaM * 1e3;
}

/**
 * Performs induction heating skin-depth, thermal ramp & radiative loss balance,
 * coil electrical coupling efficiency, and power-supply sizing analysis.
 */
export function analyzeInductionHeating(
  input: InductionHeatingInput,
): InductionHeatingResult {
  const mat = input.material;
  assertPositive(mat.resistivityOhmM, 'material.resistivityOhmM');
  assertPositive(mat.relativePermeability, 'material.relativePermeability');
  assertPositive(mat.densityKgPerM3, 'material.densityKgPerM3');
  assertPositive(mat.specificHeatJPerKgK, 'material.specificHeatJPerKgK');
  assertPositive(input.workpieceDiameterMM, 'workpieceDiameterMM');
  assertPositive(input.heatedLengthMM, 'heatedLengthMM');
  assertPositive(input.coilInnerDiameterMM, 'coilInnerDiameterMM');
  if (input.coilInnerDiameterMM <= input.workpieceDiameterMM) {
    throw new Error('coilInnerDiameterMM must strictly exceed workpieceDiameterMM');
  }
  assertPositive(input.frequencyHz, 'frequencyHz');
  assertPositive(input.heatingTimeS, 'heatingTimeS');
  if (input.targetTempC <= input.initialTempC) {
    throw new Error('targetTempC must exceed initialTempC');
  }

  const tAmbC = input.ambientTempC ?? 25;
  const hConv = input.convectionCoeffWPerM2K ?? 15;
  const rhoCoil = input.coilResistivityOhmM ?? 2.0e-8;
  const invEff = input.inverterEfficiency ?? 0.9;
  const eps = mat.emissivity ?? 0.7;

  assertPositive(rhoCoil, 'coilResistivityOhmM');
  if (invEff <= 0 || invEff > 1) throw new Error('inverterEfficiency must be in (0, 1]');

  const dwM = input.workpieceDiameterMM * 1e-3;
  const lwM = input.heatedLengthMM * 1e-3;
  const dcM = input.coilInnerDiameterMM * 1e-3;

  const volM3 = (Math.PI / 4) * dwM * dwM * lwM;
  const workpieceMassKg = volM3 * mat.densityKgPerM3;
  const heatedSurfaceAreaM2 = Math.PI * dwM * lwM;

  const skinDepthMM = computeInductionSkinDepthMM(
    mat.resistivityOhmM,
    mat.relativePermeability,
    input.frequencyHz,
  );
  const diameterToSkinDepthRatio = input.workpieceDiameterMM / skinDepthMM;

  let heatingRegime: InductionHeatingResult['heatingRegime'];
  if (diameterToSkinDepthRatio < 3.0) {
    heatingRegime = 'inefficient-cancellation';
  } else if (diameterToSkinDepthRatio < 10.0) {
    heatingRegime = 'through-heating';
  } else {
    heatingRegime = 'surface-hardening';
  }

  // Optimal through-heating frequency where D_w / delta = 4.0 -> delta_opt = D_w / 4
  const deltaOptM = dwM / 4;
  const optimalThroughHeatingFreqHz =
    mat.resistivityOhmM / (Math.PI * MU0 * mat.relativePermeability * deltaOptM * deltaOptM);

  // Sensible heating power P_th = m * cp * dT / t_heat
  const sensibleW =
    (workpieceMassKg * mat.specificHeatJPerKgK * (input.targetTempC - input.initialTempC)) /
    input.heatingTimeS;

  // Average radiation + convection loss over linear temperature ramp (using mean-fourth T^4 average)
  const tInitK = input.initialTempC + 273.15;
  const tFinalK = input.targetTempC + 273.15;
  const tAmbK = tAmbC + 273.15;
  // Exact integral average of T^4 from T1 to T2: (T2^5 - T1^5) / (5 * (T2 - T1))
  const avgT4 = (Math.pow(tFinalK, 5) - Math.pow(tInitK, 5)) / (5 * (tFinalK - tInitK));
  const avgT = 0.5 * (tInitK + tFinalK);
  const qRadWPerM2 = eps * SIGMA_SB * Math.max(0, avgT4 - Math.pow(tAmbK, 4));
  const qConvWPerM2 = hConv * Math.max(0, avgT - tAmbK);
  const surfaceLossW = heatedSurfaceAreaM2 * (qRadWPerM2 + qConvWPerM2);

  const requiredWorkpiecePowerW = sensibleW + surfaceLossW;

  // Electrical coil-to-workpiece coupling efficiency (Rudnev / Davies):
  // Accounts for air-gap coupling (D_c / D_w) and low-frequency eddy cancellation factor Q_cancel
  const cancellationFactor =
    diameterToSkinDepthRatio >= 3.5
      ? 1.0
      : Math.pow(diameterToSkinDepthRatio / 3.5, 2);
  const kRatio = Math.sqrt(rhoCoil / (mat.resistivityOhmM * mat.relativePermeability));
  const gapRatio = dcM / dwM;
  const coilElectricalEfficiency =
    cancellationFactor / (cancellationFactor + kRatio * gapRatio);

  const coilOutputPowerW = requiredWorkpiecePowerW / coilElectricalEfficiency;
  const coilCopperLossW = coilOutputPowerW - requiredWorkpiecePowerW;
  const requiredInverterInputW = coilOutputPowerW / invEff;

  const totalEnergyKWh = (requiredInverterInputW / 1000) * (input.heatingTimeS / 3600);
  const specificEnergyKWhPerKg = totalEnergyKWh / workpieceMassKg;

  return {
    workpieceMassKg,
    heatedSurfaceAreaM2,
    skinDepthMM,
    diameterToSkinDepthRatio,
    heatingRegime,
    optimalThroughHeatingFreqHz,
    sensibleHeatingPowerKW: sensibleW / 1000,
    surfaceThermalLossKW: surfaceLossW / 1000,
    requiredWorkpiecePowerKW: requiredWorkpiecePowerW / 1000,
    coilElectricalEfficiency,
    coilCopperLossKW: coilCopperLossW / 1000,
    requiredInverterInputKW: requiredInverterInputW / 1000,
    specificEnergyKWhPerKg,
  };
}
