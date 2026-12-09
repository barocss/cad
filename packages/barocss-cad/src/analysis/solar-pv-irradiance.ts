/**
 * Wave 29 Item 2 (#2431): Solar Geometry, Tilted POA Irradiance & PV Array Sizing.
 *
 * Implements Duffie & Beckman / NREL SAM / PVsyst analytical solar engineering equations:
 *   - Cooper solar declination & Spencer equation of time
 *   - Solar altitude, zenith, compass azimuth, Kasten-Young air mass & day length
 *   - Liu-Jordan isotropic-sky tilted plane-of-array (POA) beam, diffuse & ground-reflected irradiance
 *   - Ross NOCT cell temperature & PV module thermal derating
 *   - Array DC/AC output, inverter clipping, efficiency & daily energy yield
 */

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export interface SolarPositionInput {
  /** Site latitude in degrees (+North, -South; -90..90). */
  readonly latitudeDeg: number;
  /** Day of year (1..365). */
  readonly dayOfYear: number;
  /** Local solar time in hours (0..24; 12 = solar noon). */
  readonly solarTimeHours: number;
}

export interface SolarPositionResult {
  readonly declinationDeg: number;
  readonly equationOfTimeMin: number;
  readonly hourAngleDeg: number;
  readonly altitudeDeg: number;
  readonly zenithDeg: number;
  /** Compass azimuth in degrees (0=North, 90=East, 180=South, 270=West). */
  readonly azimuthDeg: number;
  /** Kasten-Young optical air mass (Infinity when sun is at or below horizon). */
  readonly airMass: number;
  readonly dayLengthHours: number;
  readonly isDaylight: boolean;
}

export interface TiltedPoaInput {
  readonly solarAltitudeDeg: number;
  /** Solar compass azimuth (deg: 0=N, 90=E, 180=S, 270=W). */
  readonly solarAzimuthDeg: number;
  /** Panel tilt from horizontal (deg: 0..90). */
  readonly panelTiltDeg: number;
  /** Panel facing compass azimuth (deg: 180=South, 0=North, 90=East, 270=West). */
  readonly panelAzimuthDeg: number;
  /** Direct Normal Irradiance (W/m^2). */
  readonly dniWm2: number;
  /** Diffuse Horizontal Irradiance (W/m^2). */
  readonly dhiWm2: number;
  /** Ground reflectance albedo (0..1, default 0.2). */
  readonly groundAlbedo?: number;
}

export interface TiltedPoaResult {
  readonly angleOfIncidenceDeg: number;
  readonly ghiWm2: number;
  readonly beamPoaWm2: number;
  readonly diffusePoaWm2: number;
  readonly groundReflectedPoaWm2: number;
  readonly totalPoaWm2: number;
}

export interface SolarPvArrayInput {
  /** Rated STC power per module at 1000 W/m^2 and 25 C (W). */
  readonly moduleStcPowerW: number;
  /** Active aperture area per module (m^2). */
  readonly moduleAreaM2: number;
  /** Number of modules in array. */
  readonly moduleCount: number;
  /** Plane-of-array irradiance incident on modules (W/m^2). */
  readonly poaIrradianceWm2: number;
  /** Ambient air temperature (C). */
  readonly ambientTempC: number;
  /** Nominal Operating Cell Temperature (C, default 45). */
  readonly noctC?: number;
  /** Power temperature coefficient (%/C, negative for c-Si, default -0.35). */
  readonly tempCoeffPctPerC?: number;
  /** Balance-of-system DC derate (soiling/wiring/mismatch, 0..1, default 0.92). */
  readonly dcDerateFactor?: number;
  /** Inverter conversion efficiency (0..1, default 0.96). */
  readonly inverterEfficiency?: number;
  /** Optional inverter AC power limit for clipping (W). */
  readonly inverterRatedAcPowerW?: number;
  /** Optional daily peak sun hours (h/day) for daily energy yield estimation. */
  readonly peakSunHoursPerDay?: number;
}

export interface SolarPvArrayResult {
  readonly nameplateDcKw: number;
  readonly totalArrayAreaM2: number;
  readonly cellTempC: number;
  readonly thermalDerateFactor: number;
  readonly dcPowerW: number;
  readonly acPowerW: number;
  readonly clippedPowerW: number;
  readonly inverterClipped: boolean;
  readonly dcToAcRatio: number | null;
  readonly arrayEfficiencyPct: number;
  readonly estimatedDailyEnergyKwh: number | null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function computeSolarPosition(input: SolarPositionInput): SolarPositionResult {
  if (input.latitudeDeg < -90 || input.latitudeDeg > 90) {
    throw new Error('latitudeDeg must be in [-90, 90]');
  }
  if (input.dayOfYear < 1 || input.dayOfYear > 366) {
    throw new Error('dayOfYear must be in [1, 366]');
  }
  if (input.solarTimeHours < 0 || input.solarTimeHours > 24) {
    throw new Error('solarTimeHours must be in [0, 24]');
  }

  const n = input.dayOfYear;
  const declDeg = 23.45 * Math.sin(((360 * (284 + n)) / 365) * DEG2RAD);
  const bRad = ((360 * (n - 81)) / 364) * DEG2RAD;
  const eotMin = 9.87 * Math.sin(2 * bRad) - 7.53 * Math.cos(bRad) - 1.5 * Math.sin(bRad);

  const hourAngleDeg = 15 * (input.solarTimeHours - 12);
  const phi = input.latitudeDeg * DEG2RAD;
  const delta = declDeg * DEG2RAD;
  const omega = hourAngleDeg * DEG2RAD;

  const sinAlpha = clamp(
    Math.sin(phi) * Math.sin(delta) + Math.cos(phi) * Math.cos(delta) * Math.cos(omega),
    -1,
    1,
  );
  const alphaRad = Math.asin(sinAlpha);
  const altitudeDeg = alphaRad * RAD2DEG;
  const zenithDeg = 90 - altitudeDeg;

  const cosAlpha = Math.cos(alphaRad);
  let azimuthDeg = 180;
  if (Math.abs(cosAlpha) > 1e-9 && Math.abs(Math.cos(phi)) > 1e-9) {
    const cosAzFromNorth = clamp(
      (Math.sin(delta) - sinAlpha * Math.sin(phi)) / (cosAlpha * Math.cos(phi)),
      -1,
      1,
    );
    const azFromNorth = Math.acos(cosAzFromNorth) * RAD2DEG;
    azimuthDeg = hourAngleDeg <= 0 ? azFromNorth : 360 - azFromNorth;
  }

  const isDaylight = altitudeDeg > 0;
  const airMass = isDaylight
    ? 1 / (Math.cos(zenithDeg * DEG2RAD) + 0.50572 * Math.pow(96.07995 - zenithDeg, -1.6364))
    : Infinity;

  const tanProd = -Math.tan(phi) * Math.tan(delta);
  let dayLengthHours: number;
  if (tanProd <= -1) {
    dayLengthHours = 24;
  } else if (tanProd >= 1) {
    dayLengthHours = 0;
  } else {
    dayLengthHours = (2 * Math.acos(tanProd) * RAD2DEG) / 15;
  }

  return {
    declinationDeg: declDeg,
    equationOfTimeMin: eotMin,
    hourAngleDeg,
    altitudeDeg,
    zenithDeg,
    azimuthDeg,
    airMass,
    dayLengthHours,
    isDaylight,
  };
}

export function computeTiltedPoaIrradiance(input: TiltedPoaInput): TiltedPoaResult {
  if (input.panelTiltDeg < 0 || input.panelTiltDeg > 90) {
    throw new Error('panelTiltDeg must be in [0, 90]');
  }
  if (input.dniWm2 < 0 || input.dhiWm2 < 0) {
    throw new Error('dniWm2 and dhiWm2 must be >= 0');
  }
  const albedo = input.groundAlbedo ?? 0.2;
  if (albedo < 0 || albedo > 1) {
    throw new Error('groundAlbedo must be in [0, 1]');
  }

  const alpha = input.solarAltitudeDeg * DEG2RAD;
  const beta = input.panelTiltDeg * DEG2RAD;
  const dAz = (input.solarAzimuthDeg - input.panelAzimuthDeg) * DEG2RAD;

  const cosThetaI = clamp(
    Math.sin(alpha) * Math.cos(beta) + Math.cos(alpha) * Math.sin(beta) * Math.cos(dAz),
    -1,
    1,
  );
  const angleOfIncidenceDeg = Math.acos(cosThetaI) * RAD2DEG;

  const daylight = input.solarAltitudeDeg > 0;
  const ghiWm2 = (daylight ? input.dniWm2 * Math.sin(alpha) : 0) + input.dhiWm2;
  const beamPoaWm2 = daylight && cosThetaI > 0 ? input.dniWm2 * cosThetaI : 0;
  const diffusePoaWm2 = input.dhiWm2 * (1 + Math.cos(beta)) * 0.5;
  const groundReflectedPoaWm2 = ghiWm2 * albedo * (1 - Math.cos(beta)) * 0.5;
  const totalPoaWm2 = beamPoaWm2 + diffusePoaWm2 + groundReflectedPoaWm2;

  return {
    angleOfIncidenceDeg,
    ghiWm2,
    beamPoaWm2,
    diffusePoaWm2,
    groundReflectedPoaWm2,
    totalPoaWm2,
  };
}

export function evaluateSolarPvArray(input: SolarPvArrayInput): SolarPvArrayResult {
  if (input.moduleStcPowerW <= 0 || input.moduleAreaM2 <= 0 || input.moduleCount < 1) {
    throw new Error('moduleStcPowerW, moduleAreaM2, and moduleCount must be positive');
  }
  if (input.poaIrradianceWm2 < 0) {
    throw new Error('poaIrradianceWm2 must be >= 0');
  }

  const noctC = input.noctC ?? 45;
  const tempCoeff = input.tempCoeffPctPerC ?? -0.35;
  const dcDerate = input.dcDerateFactor ?? 0.92;
  const invEff = input.inverterEfficiency ?? 0.96;

  if (dcDerate <= 0 || dcDerate > 1 || invEff <= 0 || invEff > 1) {
    throw new Error('dcDerateFactor and inverterEfficiency must be in (0, 1]');
  }

  const nameplateDcW = input.moduleStcPowerW * input.moduleCount;
  const totalArrayAreaM2 = input.moduleAreaM2 * input.moduleCount;
  const cellTempC = input.ambientTempC + ((noctC - 20) / 800) * input.poaIrradianceWm2;
  const thermalDerateFactor = Math.max(0, 1 + (tempCoeff / 100) * (cellTempC - 25));

  const dcPowerW =
    nameplateDcW * (input.poaIrradianceWm2 / 1000) * thermalDerateFactor * dcDerate;
  const unclippedAcPowerW = dcPowerW * invEff;

  let acPowerW = unclippedAcPowerW;
  let clippedPowerW = 0;
  let inverterClipped = false;
  let dcToAcRatio: number | null = null;

  if (input.inverterRatedAcPowerW !== undefined) {
    if (input.inverterRatedAcPowerW <= 0) {
      throw new Error('inverterRatedAcPowerW must be positive');
    }
    dcToAcRatio = nameplateDcW / input.inverterRatedAcPowerW;
    if (unclippedAcPowerW > input.inverterRatedAcPowerW) {
      acPowerW = input.inverterRatedAcPowerW;
      clippedPowerW = unclippedAcPowerW - input.inverterRatedAcPowerW;
      inverterClipped = true;
    }
  }

  const incidentSolarW = input.poaIrradianceWm2 * totalArrayAreaM2;
  const arrayEfficiencyPct = incidentSolarW > 0 ? (acPowerW / incidentSolarW) * 100 : 0;

  const estimatedDailyEnergyKwh =
    input.peakSunHoursPerDay !== undefined
      ? (nameplateDcW / 1000) * input.peakSunHoursPerDay * thermalDerateFactor * dcDerate * invEff
      : null;

  return {
    nameplateDcKw: nameplateDcW / 1000,
    totalArrayAreaM2,
    cellTempC,
    thermalDerateFactor,
    dcPowerW,
    acPowerW,
    clippedPowerW,
    inverterClipped,
    dcToAcRatio,
    arrayEfficiencyPct,
    estimatedDailyEnergyKwh,
  };
}
