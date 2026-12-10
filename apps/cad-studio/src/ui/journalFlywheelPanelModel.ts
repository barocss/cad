import {
  analyzeJournalBearingHydrodynamic,
  analyzeRotatingAnnularDisk,
  type IsoVgOilGrade,
  type JournalBearingHydrodynamicResult,
  type JournalBearingHydrodynamicSpec,
  type RotatingDiskResult,
  type RotatingDiskSpec,
} from '@barocss/cad-cae/mechanical';

export type JournalBearingPresetId = 'turbine-vg32' | 'compressor-vg46' | 'spindle-vg10';
export type FlywheelPresetId = 'steel-energy-flywheel' | 'ti-turbine-disk' | 'al-centrifuge-rotor';

export interface JournalBearingPreset {
  readonly id: JournalBearingPresetId;
  readonly label: string;
  readonly spec: JournalBearingHydrodynamicSpec;
}

export interface FlywheelPreset {
  readonly id: FlywheelPresetId;
  readonly label: string;
  readonly spec: RotatingDiskSpec;
}

export interface FlywheelEvalSummary {
  readonly result: RotatingDiskResult;
  readonly stressProfileSvg: string;
}

export const ISO_VG_OIL_OPTIONS: readonly { readonly value: IsoVgOilGrade; readonly label: string }[] = [
  { value: 'ISO-VG-10', label: 'ISO VG 10 Spindle Oil' },
  { value: 'ISO-VG-22', label: 'ISO VG 22 Light Turbine' },
  { value: 'ISO-VG-32', label: 'ISO VG 32 Turbine/Hydr.' },
  { value: 'ISO-VG-46', label: 'ISO VG 46 Machinery Oil' },
  { value: 'ISO-VG-68', label: 'ISO VG 68 Heavy Bearing' },
  { value: 'ISO-VG-100', label: 'ISO VG 100 Gear/Bearing' },
] as const;

export const JOURNAL_BEARING_PRESETS: readonly JournalBearingPreset[] = [
  {
    id: 'turbine-vg32',
    label: 'Steam Turbine Ø80×60 (3600 RPM, VG32)',
    spec: {
      oil: 'ISO-VG-32',
      journalDiameterMM: 80,
      bearingLengthMM: 60,
      radialClearanceMM: 0.06,
      radialLoadN: 9500,
      shaftSpeedRPM: 3600,
      meanFilmTempC: 65,
      compositeRoughnessRaUM: 0.6,
    },
  },
  {
    id: 'compressor-vg46',
    label: 'Recip Compressor Ø60×50 (1800 RPM, VG46)',
    spec: {
      oil: 'ISO-VG-46',
      journalDiameterMM: 60,
      bearingLengthMM: 50,
      radialClearanceMM: 0.045,
      radialLoadN: 6800,
      shaftSpeedRPM: 1800,
      meanFilmTempC: 60,
      compositeRoughnessRaUM: 0.8,
    },
  },
  {
    id: 'spindle-vg10',
    label: 'Precision Grinder Ø40×30 (9000 RPM, VG10)',
    spec: {
      oil: 'ISO-VG-10',
      journalDiameterMM: 40,
      bearingLengthMM: 30,
      radialClearanceMM: 0.025,
      radialLoadN: 1600,
      shaftSpeedRPM: 9000,
      meanFilmTempC: 50,
      compositeRoughnessRaUM: 0.35,
    },
  },
] as const;

export const FLYWHEEL_PRESETS: readonly FlywheelPreset[] = [
  {
    id: 'steel-energy-flywheel',
    label: '4340 Steel Energy Flywheel (Ø400/80, 12k RPM)',
    spec: {
      innerRadiusMM: 40,
      outerRadiusMM: 200,
      thicknessMM: 45,
      speedRPM: 12_000,
      densityKgPerM3: 7850,
      elasticModulusMPa: 207_000,
      poissonsRatio: 0.3,
      yieldStrengthMPa: 860,
      profileSampleCount: 18,
    },
  },
  {
    id: 'ti-turbine-disk',
    label: 'Ti-6Al-4V Turbine Disk (Ø320/60, 18k RPM)',
    spec: {
      innerRadiusMM: 30,
      outerRadiusMM: 160,
      thicknessMM: 28,
      speedRPM: 18_000,
      densityKgPerM3: 4430,
      elasticModulusMPa: 113_800,
      poissonsRatio: 0.34,
      yieldStrengthMPa: 880,
      outerRimRadialStressMPa: 65,
      profileSampleCount: 18,
    },
  },
  {
    id: 'al-centrifuge-rotor',
    label: 'Al 7075-T6 Centrifuge Rotor (Ø240/30, 16k RPM)',
    spec: {
      innerRadiusMM: 15,
      outerRadiusMM: 120,
      thicknessMM: 35,
      speedRPM: 16_000,
      densityKgPerM3: 2810,
      elasticModulusMPa: 71_700,
      poissonsRatio: 0.33,
      yieldStrengthMPa: 503,
      profileSampleCount: 18,
    },
  },
] as const;

export function getJournalBearingPreset(id: JournalBearingPresetId): JournalBearingPreset {
  return JOURNAL_BEARING_PRESETS.find(p => p.id === id) ?? JOURNAL_BEARING_PRESETS[0];
}

export function getFlywheelPreset(id: FlywheelPresetId): FlywheelPreset {
  return FLYWHEEL_PRESETS.find(p => p.id === id) ?? FLYWHEEL_PRESETS[0];
}

export function renderRotatingDiskStressSvg(result: RotatingDiskResult): string {
  const width = 240;
  const height = 98;
  const padL = 28;
  const padR = 10;
  const padT = 12;
  const padB = 18;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const pts = result.radialProfile;
  const rMin = pts[0]?.radiusMM ?? 0;
  const rMax = pts[pts.length - 1]?.radiusMM ?? 100;
  const maxS = Math.max(10, result.maxVonMisesStressMPa * 1.12, result.maxHoopStressMPa * 1.12);

  const sx = (r: number) => padL + ((r - rMin) / Math.max(1, rMax - rMin)) * plotW;
  const sy = (s: number) => padT + plotH - (Math.min(maxS, Math.max(0, s)) / maxS) * plotH;

  const hoopPoly = pts.map(p => `${sx(p.radiusMM).toFixed(1)},${sy(p.hoopStressMPa).toFixed(1)}`).join(' ');
  const radPoly = pts.map(p => `${sx(p.radiusMM).toFixed(1)},${sy(p.radialStressMPa).toFixed(1)}`).join(' ');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#14171c" rx="4"/>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<polyline fill="none" stroke="#60a5fa" stroke-width="1.8" points="${hoopPoly}"/>`,
    `<polyline fill="none" stroke="#34d399" stroke-width="1.3" stroke-dasharray="3,2" points="${radPoly}"/>`,
    `<text x="${padL + 3}" y="${padT + 8}" fill="#94a3b8" font-size="8" font-family="monospace">Hoop σ_θ (Blue) / Radial σ_r (Green)</text>`,
    `<text x="${padL}" y="${height - 4}" fill="#94a3b8" font-size="8" font-family="monospace">r_i ${rMin.toFixed(0)} mm</text>`,
    `<text x="${width - padR}" y="${height - 4}" fill="#94a3b8" font-size="8" font-family="monospace" text-anchor="end">r_o ${rMax.toFixed(0)} mm</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateJournalBearingPanel(
  spec: JournalBearingHydrodynamicSpec,
): JournalBearingHydrodynamicResult {
  return analyzeJournalBearingHydrodynamic(spec);
}

export function evaluateFlywheelPanel(spec: RotatingDiskSpec): FlywheelEvalSummary {
  const result = analyzeRotatingAnnularDisk(spec);
  return {
    result,
    stressProfileSvg: renderRotatingDiskStressSvg(result),
  };
}
