/**
 * FAO-56 Penman-Monteith Evapotranspiration (ET_0) & Irrigation Pumping Sizing Solver
 *
 * Benchmarks FAO CROPWAT, AquaCrop & Allen et al. (FAO Irrigation & Drainage Paper 56):
 * - Saturation vapor pressure e_s, actual vapor pressure e_a, VPD & curve slope Delta
 * - Elevation-adjusted barometric pressure & psychrometric constant gamma
 * - Daily reference evapotranspiration ET_0 (radiation + aerodynamic terms) and crop ET_c
 * - Net/gross irrigation depth, daily field water demand (m^3/day), and pump flow rate (L/s)
 */

export interface IrrigationPenmanMonteithInput {
  /** Daily mean air temperature T_mean (deg C) */
  meanTempC: number;
  /** Daily mean relative humidity RH (%, 5 .. 100) */
  relativeHumidityPercent: number;
  /** Wind speed measured at 2 m height u_2 (m/s, >= 0) */
  windSpeed2mMPerS: number;
  /** Net radiation at crop surface R_n (MJ / (m^2 * day)) */
  netRadiationMjPerM2Day: number;
  /** Soil heat flux density G (MJ / (m^2 * day), default 0 for daily step) */
  soilHeatFluxMjPerM2Day?: number;
  /** Site elevation above sea level z (m, default 0) */
  elevationM?: number;
  /** FAO-56 crop coefficient K_c (default 1.0 for reference grass, e.g. 1.15 mid-season maize) */
  cropCoefficientKc?: number;
  /** Effective daily rainfall P_eff (mm/day, default 0) */
  effectiveRainfallMmPerDay?: number;
  /** Irrigated field area A (hectares, default 50 ha) */
  irrigatedAreaHa?: number;
  /** Irrigation application efficiency eta_irr (0 < eta <= 1, default 0.85 center-pivot) */
  applicationEfficiency?: number;
  /** Daily pump operating schedule (hours/day, default 16) */
  pumpingHoursPerDay?: number;
}

export interface IrrigationPenmanMonteithResult {
  /** Atmospheric pressure P (kPa) and psychrometric constant gamma (kPa/deg C) */
  atmosphericPressureKpa: number;
  psychrometricConstantKpaPerC: number;
  /** Saturation vapor pressure e_s, actual e_a, and vapor pressure deficit VPD (kPa) */
  saturationVaporPressureKpa: number;
  actualVaporPressureKpa: number;
  vaporPressureDeficitKpa: number;
  /** Slope of saturation vapor pressure curve Delta (kPa/deg C) */
  vaporPressureSlopeDeltaKpaPerC: number;
  /** Radiation and aerodynamic components of ET_0 (mm/day) */
  radiationTermMmPerDay: number;
  aerodynamicTermMmPerDay: number;
  /** FAO-56 daily reference evapotranspiration ET_0 (mm/day) */
  referenceEt0MmPerDay: number;
  /** Crop evapotranspiration ET_c = K_c * ET_0 (mm/day) */
  cropEtcMmPerDay: number;
  /** Net & gross daily irrigation depths (mm/day) */
  netIrrigationDepthMmPerDay: number;
  grossIrrigationDepthMmPerDay: number;
  /** Daily gross irrigation water volume (m^3/day) and required pump flow (L/s & m^3/h) */
  dailyWaterVolumeM3PerDay: number;
  requiredPumpFlowLPerS: number;
  requiredPumpFlowM3PerHr: number;
}

/**
 * Evaluates daily FAO-56 Penman-Monteith reference evapotranspiration (ET_0), crop ET_c,
 * net/gross irrigation depth, and required irrigation pumping capacity.
 */
export function analyzeIrrigationPenmanMonteith(
  input: IrrigationPenmanMonteithInput
): IrrigationPenmanMonteithResult {
  const {
    meanTempC: T,
    relativeHumidityPercent: rh,
    windSpeed2mMPerS: u2,
    netRadiationMjPerM2Day: rn,
    soilHeatFluxMjPerM2Day: G = 0,
    elevationM: z = 0,
    cropCoefficientKc: kc = 1.0,
    effectiveRainfallMmPerDay: pEff = 0,
    irrigatedAreaHa: areaHa = 50,
    applicationEfficiency: eta = 0.85,
    pumpingHoursPerDay: hPump = 16,
  } = input;

  if (
    T < -30 ||
    T > 60 ||
    rh <= 0 ||
    rh > 100 ||
    u2 < 0 ||
    z < -500 ||
    z > 6000 ||
    kc <= 0 ||
    pEff < 0 ||
    areaHa <= 0 ||
    eta <= 0 ||
    eta > 1 ||
    hPump <= 0 ||
    hPump > 24
  ) {
    throw new Error('Meteorological, elevation, crop coefficient, area, efficiency, and pumping hours must be valid');
  }

  const atmosphericPressureKpa = 101.3 * Math.pow((293 - 0.0065 * z) / 293, 5.26);
  const psychrometricConstantKpaPerC = 0.000665 * atmosphericPressureKpa;

  const saturationVaporPressureKpa = 0.6108 * Math.exp((17.27 * T) / (T + 237.3));
  const actualVaporPressureKpa = saturationVaporPressureKpa * (rh / 100);
  const vaporPressureDeficitKpa = Math.max(0, saturationVaporPressureKpa - actualVaporPressureKpa);

  const vaporPressureSlopeDeltaKpaPerC =
    (4098 * saturationVaporPressureKpa) / Math.pow(T + 237.3, 2);

  const denom =
    vaporPressureSlopeDeltaKpaPerC + psychrometricConstantKpaPerC * (1 + 0.34 * u2);
  const radiationTermMmPerDay = (0.408 * vaporPressureSlopeDeltaKpaPerC * (rn - G)) / denom;
  const aerodynamicTermMmPerDay =
    (psychrometricConstantKpaPerC * (900 / (T + 273)) * u2 * vaporPressureDeficitKpa) / denom;

  const referenceEt0MmPerDay = Math.max(0, radiationTermMmPerDay + aerodynamicTermMmPerDay);
  const cropEtcMmPerDay = kc * referenceEt0MmPerDay;

  const netIrrigationDepthMmPerDay = Math.max(0, cropEtcMmPerDay - pEff);
  const grossIrrigationDepthMmPerDay = netIrrigationDepthMmPerDay / eta;

  // 1 mm depth over 1 hectare (10,000 m^2) = 10 m^3
  const dailyWaterVolumeM3PerDay = grossIrrigationDepthMmPerDay * 10 * areaHa;
  const requiredPumpFlowM3PerHr = dailyWaterVolumeM3PerDay / hPump;
  const requiredPumpFlowLPerS = (requiredPumpFlowM3PerHr * 1000) / 3600;

  return {
    atmosphericPressureKpa,
    psychrometricConstantKpaPerC,
    saturationVaporPressureKpa,
    actualVaporPressureKpa,
    vaporPressureDeficitKpa,
    vaporPressureSlopeDeltaKpaPerC,
    radiationTermMmPerDay,
    aerodynamicTermMmPerDay,
    referenceEt0MmPerDay,
    cropEtcMmPerDay,
    netIrrigationDepthMmPerDay,
    grossIrrigationDepthMmPerDay,
    dailyWaterVolumeM3PerDay,
    requiredPumpFlowLPerS,
    requiredPumpFlowM3PerHr,
  };
}
