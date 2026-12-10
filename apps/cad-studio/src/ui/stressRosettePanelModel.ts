import {
  analyzeStressTensor3D,
  decodeStrainGaugeRosette,
  type FailureMaterialLimits,
  type StrainRosetteKind,
  type StrainRosetteResult,
  type StressTensor3D,
  type StressTensor3DResult,
} from '@barocss/cad-cae/structural';

export interface StressMaterialPreset {
  readonly id: string;
  readonly label: string;
  readonly kind: 'ductile' | 'brittle';
  readonly elasticModulusMPa: number;
  readonly poissonsRatio: number;
  readonly limits: FailureMaterialLimits;
}

export interface StressTensorPreset {
  readonly id: string;
  readonly label: string;
  readonly materialId: string;
  readonly tensor: StressTensor3D;
}

export interface RosettePreset {
  readonly id: string;
  readonly label: string;
  readonly rosetteType: StrainRosetteKind;
  readonly materialId: string;
  readonly epsA_uE: number;
  readonly epsB_uE: number;
  readonly epsC_uE: number;
}

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export const STRESS_MATERIAL_PRESETS: readonly StressMaterialPreset[] = [
  {
    id: 'al-6061-t6',
    label: 'Al 6061-T6 (Ductile · Sy 276 MPa)',
    kind: 'ductile',
    elasticModulusMPa: 68900,
    poissonsRatio: 0.33,
    limits: { yieldStrengthMPa: 276, ultimateTensileMPa: 310, ultimateCompressiveMPa: 310 },
  },
  {
    id: 'steel-4140-qt',
    label: '4140 Q&T Steel (Ductile · Sy 655 MPa)',
    kind: 'ductile',
    elasticModulusMPa: 205000,
    poissonsRatio: 0.29,
    limits: { yieldStrengthMPa: 655, ultimateTensileMPa: 850, ultimateCompressiveMPa: 850 },
  },
  {
    id: 'ti-6al-4v',
    label: 'Ti-6Al-4V (Ductile · Sy 880 MPa)',
    kind: 'ductile',
    elasticModulusMPa: 113800,
    poissonsRatio: 0.34,
    limits: { yieldStrengthMPa: 880, ultimateTensileMPa: 950, ultimateCompressiveMPa: 970 },
  },
  {
    id: 'cast-iron-g40',
    label: 'ASTM Class 40 Gray Iron (Brittle · Sut 276 / Suc 965)',
    kind: 'brittle',
    elasticModulusMPa: 110000,
    poissonsRatio: 0.26,
    limits: { ultimateTensileMPa: 276, ultimateCompressiveMPa: 965 },
  },
];

export const STRESS_TENSOR_PRESETS: readonly StressTensorPreset[] = [
  {
    id: 'bending-torsion',
    label: 'Combined Bending + Torsion Shaft',
    materialId: 'steel-4140-qt',
    tensor: { sx: 210, sy: -35, sz: 15, txy: 115, tyz: 20, tzx: -15 },
  },
  {
    id: 'pressure-shell',
    label: 'Biaxial Pressure Vessel Wall',
    materialId: 'al-6061-t6',
    tensor: { sx: 145, sy: 72, sz: -12, txy: 18, tyz: 0, tzx: 0 },
  },
  {
    id: 'pure-shear-pin',
    label: 'Pure Shear Clevis Pin',
    materialId: 'ti-6al-4v',
    tensor: { sx: 0, sy: 0, sz: 0, txy: 260, tyz: 0, tzx: 0 },
  },
  {
    id: 'brittle-housing',
    label: 'Cast Iron Housing (Tension + Compression)',
    materialId: 'cast-iron-g40',
    tensor: { sx: 95, sy: -260, sz: -40, txy: 55, tyz: 10, tzx: 0 },
  },
];

export const ROSETTE_TYPE_OPTIONS: readonly SelectOption<StrainRosetteKind>[] = [
  { value: 'rectangular-45', label: '45° Rectangular (0° / 45° / 90°)' },
  { value: 'delta-60', label: '60° Delta (0° / 60° / 120°)' },
];

export const ROSETTE_PRESETS: readonly RosettePreset[] = [
  {
    id: 'wing-spar-45',
    label: 'Wing Spar Gauge (45° Rect)',
    rosetteType: 'rectangular-45',
    materialId: 'al-6061-t6',
    epsA_uE: 840,
    epsB_uE: 520,
    epsC_uE: -190,
  },
  {
    id: 'pressure-dome-60',
    label: 'Pressure Dome (60° Delta)',
    rosetteType: 'delta-60',
    materialId: 'steel-4140-qt',
    epsA_uE: 620,
    epsB_uE: 410,
    epsC_uE: 140,
  },
  {
    id: 'drive-shaft-45',
    label: 'Pure Torsion Shaft (45° Rect)',
    rosetteType: 'rectangular-45',
    materialId: 'steel-4140-qt',
    epsA_uE: 15,
    epsB_uE: 780,
    epsC_uE: -15,
  },
];

export interface StressTensorReport {
  readonly material: StressMaterialPreset;
  readonly result: StressTensor3DResult;
  readonly governingLabel: string;
  readonly governingSafetyFactor: number;
}

export interface StrainRosetteReport {
  readonly material: StressMaterialPreset;
  readonly result: StrainRosetteResult;
  readonly yieldSafetyFactor: number | null;
}

export function findStressMaterial(id: string): StressMaterialPreset {
  return STRESS_MATERIAL_PRESETS.find((m) => m.id === id) ?? STRESS_MATERIAL_PRESETS[0];
}

export function runStressTensorAnalysis(
  tensor: StressTensor3D,
  materialId: string,
): StressTensorReport {
  const material = findStressMaterial(materialId);
  const result = analyzeStressTensor3D(tensor, material.limits);

  if (material.kind === 'ductile') {
    const sfVm = result.vonMisesSafetyFactor ?? Infinity;
    const sfTr = result.trescaSafetyFactor ?? Infinity;
    if (sfTr < sfVm) {
      return { material, result, governingLabel: 'Tresca', governingSafetyFactor: sfTr };
    }
    return { material, result, governingLabel: 'von Mises', governingSafetyFactor: sfVm };
  }

  const sfMm = result.modifiedMohrSafetyFactor ?? Infinity;
  const sfBcm = result.brittleMohrCoulombSafetyFactor ?? Infinity;
  if (sfBcm < sfMm) {
    return { material, result, governingLabel: 'Mohr-Coulomb', governingSafetyFactor: sfBcm };
  }
  return { material, result, governingLabel: 'Modified Mohr', governingSafetyFactor: sfMm };
}

export function runStrainRosetteDecode(input: {
  readonly rosetteType: StrainRosetteKind;
  readonly materialId: string;
  readonly epsA_uE: number;
  readonly epsB_uE: number;
  readonly epsC_uE: number;
}): StrainRosetteReport {
  const material = findStressMaterial(input.materialId);
  const result = decodeStrainGaugeRosette({
    rosetteType: input.rosetteType,
    epsA: input.epsA_uE,
    epsB: input.epsB_uE,
    epsC: input.epsC_uE,
    unit: 'microstrain',
    elasticModulusMPa: material.elasticModulusMPa,
    poissonsRatio: material.poissonsRatio,
  });
  const sy = material.limits.yieldStrengthMPa ?? material.limits.ultimateTensileMPa ?? null;
  const yieldSafetyFactor =
    sy !== null && result.vonMisesStressMPa > 1e-9 ? sy / result.vonMisesStressMPa : null;
  return { material, result, yieldSafetyFactor };
}

export function formatStressSafetyFactor(sf: number | undefined | null): string {
  if (sf === undefined || sf === null || !Number.isFinite(sf)) return '∞';
  if (sf >= 99.9) return '>99×';
  return `${sf.toFixed(2)}×`;
}

/** Builds a dark Precision Graphite & Cobalt 3D Mohr's Circle SVG for principal stresses [s1, s2, s3]. */
export function buildMohrCircle3DSvg(result: StressTensor3DResult): string {
  const [s1, s2, s3] = result.principalStresses;
  const W = 320;
  const H = 148;
  const padX = 24;
  const padY = 18;
  const cy = H / 2 + 4;

  const spanRaw = Math.max(Math.abs(s1 - s3), 10);
  const minS = Math.min(s3, 0) - spanRaw * 0.15;
  const maxS = Math.max(s1, 0) + spanRaw * 0.15;
  const rangeX = Math.max(maxS - minS, 1);
  const maxTau = Math.max(result.maxShearStressMPa, spanRaw * 0.5, 5);

  const scaleX = (W - 2 * padX) / rangeX;
  const scaleY = (H / 2 - padY) / (maxTau * 1.15);
  const pxPerMPa = Math.min(scaleX, scaleY);
  const midMPa = 0.5 * (minS + maxS);
  const cxOrigin = W / 2;

  const xOf = (s: number) => cxOrigin + (s - midMPa) * pxPerMPa;
  const rOf = (a: number, b: number) => Math.max(1.2, 0.5 * Math.abs(a - b) * pxPerMPa);

  const c13 = xOf(0.5 * (s1 + s3));
  const r13 = rOf(s1, s3);
  const c12 = xOf(0.5 * (s1 + s2));
  const r12 = rOf(s1, s2);
  const c23 = xOf(0.5 * (s2 + s3));
  const r23 = rOf(s2, s3);
  const xZero = xOf(0);
  const x1 = xOf(s1);
  const x2 = xOf(s2);
  const x3 = xOf(s3);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#141820" rx="4"/>`,
    `<line x1="${padX - 8}" y1="${cy.toFixed(1)}" x2="${W - padX + 8}" y2="${cy.toFixed(1)}" stroke="#394354" stroke-width="1"/>`,
    xZero >= padX - 4 && xZero <= W - padX + 4
      ? `<line x1="${xZero.toFixed(1)}" y1="12" x2="${xZero.toFixed(1)}" y2="${H - 14}" stroke="#394354" stroke-dasharray="3 3" stroke-width="1"/>`
      : '',
    `<circle cx="${c13.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r13.toFixed(1)}" fill="rgba(59,130,246,0.14)" stroke="#60a5fa" stroke-width="1.6"/>`,
    `<circle cx="${c12.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r12.toFixed(1)}" fill="#141820" stroke="#93c5fd" stroke-width="1.2" stroke-dasharray="3 2"/>`,
    `<circle cx="${c23.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r23.toFixed(1)}" fill="#141820" stroke="#93c5fd" stroke-width="1.2" stroke-dasharray="3 2"/>`,
    `<circle cx="${x1.toFixed(1)}" cy="${cy.toFixed(1)}" r="3" fill="#60a5fa"/>`,
    `<circle cx="${x2.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.6" fill="#cbd5e1"/>`,
    `<circle cx="${x3.toFixed(1)}" cy="${cy.toFixed(1)}" r="3" fill="#f87171"/>`,
    `<text x="10" y="13" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="9">3D Mohr&apos;s Circles (MPa)</text>`,
    `<text x="${W - 10}" y="13" text-anchor="end" fill="#60a5fa" font-family="ui-monospace,monospace" font-size="9">τmax ${result.maxShearStressMPa.toFixed(1)} MPa</text>`,
    `<text x="10" y="${H - 5}" fill="#cbd5e1" font-family="ui-monospace,monospace" font-size="9">σ1 ${s1.toFixed(0)} · σ2 ${s2.toFixed(0)} · σ3 ${s3.toFixed(0)}</text>`,
    `<text x="${W - 10}" y="${H - 5}" text-anchor="end" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="9">Lode ${result.lodeAngleDeg.toFixed(1)}°</text>`,
    `</svg>`,
  ].join('');
}
