import {
  analyzeAnnularSnapFit,
  analyzeRubberBushingStiffness,
  shoreAToElastomerModuli,
  type AnnularSnapFitResult,
  type ElastomerModuliResult,
  type PolymerSnapMaterialId,
  type RubberBushingResult,
} from '@barocss/cad-cae/mechanical';

export type BushingAnnularPresetId =
  | 'control-arm-pom'
  | 'ev-subframe-pa66'
  | 'acoustic-abs';

export interface BushingAnnularPreset {
  readonly id: BushingAnnularPresetId;
  readonly label: string;
  readonly innerRadiusMm: number;
  readonly outerRadiusMm: number;
  readonly lengthMm: number;
  readonly shoreA: number;
  readonly matingDiameterMM: number;
  readonly radialUndercutMM: number;
  readonly hubOuterDiameterMM: number;
  readonly engagementLengthMM: number;
  readonly leadInAngleDeg: number;
  readonly returnAngleDeg: number;
  readonly material: PolymerSnapMaterialId;
}

export const BUSHING_ANNULAR_PRESETS: readonly BushingAnnularPreset[] = [
  {
    id: 'control-arm-pom',
    label: 'Control-Arm Bushing + POM Cap',
    innerRadiusMm: 12,
    outerRadiusMm: 22,
    lengthMm: 44,
    shoreA: 65,
    matingDiameterMM: 36,
    radialUndercutMM: 0.45,
    hubOuterDiameterMM: 42,
    engagementLengthMM: 6,
    leadInAngleDeg: 30,
    returnAngleDeg: 45,
    material: 'pom-acetal',
  },
  {
    id: 'ev-subframe-pa66',
    label: 'EV Subframe Bushing + PA66 Ring',
    innerRadiusMm: 16,
    outerRadiusMm: 30,
    lengthMm: 56,
    shoreA: 70,
    matingDiameterMM: 48,
    radialUndercutMM: 0.55,
    hubOuterDiameterMM: 56,
    engagementLengthMM: 8,
    leadInAngleDeg: 30,
    returnAngleDeg: 50,
    material: 'pa66-conditioned',
  },
  {
    id: 'acoustic-abs',
    label: 'Soft Acoustic Sleeve + ABS Cap',
    innerRadiusMm: 8,
    outerRadiusMm: 16,
    lengthMm: 28,
    shoreA: 45,
    matingDiameterMM: 24,
    radialUndercutMM: 0.25,
    hubOuterDiameterMM: 29,
    engagementLengthMM: 5,
    leadInAngleDeg: 25,
    returnAngleDeg: 40,
    material: 'abs',
  },
];

export interface BushingAnnularInput {
  readonly presetId: BushingAnnularPresetId;
  readonly shoreA: number;
  readonly outerRadiusMm: number;
  readonly radialUndercutMM: number;
  readonly leadInAngleDeg: number;
}

export const BUSHING_ANNULAR_DEFAULTS: BushingAnnularInput = {
  presetId: BUSHING_ANNULAR_PRESETS[0].id,
  shoreA: BUSHING_ANNULAR_PRESETS[0].shoreA,
  outerRadiusMm: BUSHING_ANNULAR_PRESETS[0].outerRadiusMm,
  radialUndercutMM: BUSHING_ANNULAR_PRESETS[0].radialUndercutMM,
  leadInAngleDeg: BUSHING_ANNULAR_PRESETS[0].leadInAngleDeg,
};

export interface BushingAnnularSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly moduli: ElastomerModuliResult | null;
  readonly bushing: RubberBushingResult | null;
  readonly annularSnap: AnnularSnapFitResult | null;
  readonly schematicSvg: string;
}

export function getBushingAnnularPreset(
  id: BushingAnnularPresetId,
): BushingAnnularPreset {
  return (
    BUSHING_ANNULAR_PRESETS.find((p) => p.id === id) ??
    BUSHING_ANNULAR_PRESETS[0]
  );
}

function buildBushingAnnularSvg(
  ri: number,
  ro: number,
  bushing: RubberBushingResult,
  snap: AnnularSnapFitResult,
): string {
  const W = 280;
  const H = 124;
  const cx = 64;
  const cy = 68;
  const rOutPx = 38;
  const rInPx = Math.max(10, Math.min(30, (ri / ro) * rOutPx));
  const maxK = Math.max(bushing.radialStiffnessNPerMm, bushing.axialStiffnessNPerMm, 1);
  const radBar = (bushing.radialStiffnessNPerMm / maxK) * 116;
  const axBar = (bushing.axialStiffnessNPerMm / maxK) * 116;
  const snapColor = snap.passesStrainCheck ? '#22c55e' : '#ef4444';

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">COAXIAL BUSHING · ANNULAR SNAP</text>`,
    `<circle cx="${cx}" cy="${cy}" r="${rOutPx}" fill="#1e293b" stroke="#64748b" stroke-width="2.2"/>`,
    `<circle cx="${cx}" cy="${cy}" r="${(rOutPx - 3).toFixed(1)}" fill="#3b82f6" fill-opacity="0.28"/>`,
    `<circle cx="${cx}" cy="${cy}" r="${rInPx.toFixed(1)}" fill="#0f172a" stroke="#94a3b8" stroke-width="2"/>`,
    `<text x="${cx}" y="${cy + 3}" text-anchor="middle" fill="#cbd5e1" font-family="monospace" font-size="7.5">r=${ri}/${ro}</text>`,
    `<text x="120" y="40" fill="#cbd5e1" font-family="monospace" font-size="7.5">Radial k_r ${bushing.radialStiffnessNPerMm.toFixed(0)} N/mm</text>`,
    `<rect x="120" y="44" width="${Math.max(8, radBar).toFixed(1)}" height="7" rx="2" fill="#38bdf8"/>`,
    `<text x="120" y="66" fill="#cbd5e1" font-family="monospace" font-size="7.5">Axial k_a ${bushing.axialStiffnessNPerMm.toFixed(0)} N/mm</text>`,
    `<rect x="120" y="70" width="${Math.max(8, axBar).toFixed(1)}" height="7" rx="2" fill="#22c55e"/>`,
    `<text x="120" y="94" fill="${snapColor}" font-family="monospace" font-size="8" font-weight="700">Snap Hoop ${(snap.hoopStrain * 100).toFixed(2)}% (SF ${snap.strainSafetyFactor.toFixed(2)}x)</text>`,
    `<text x="120" y="108" fill="#94a3b8" font-family="monospace" font-size="7.5">Insert ${snap.matingInsertionForceN.toFixed(0)} N · Pull ${Number.isFinite(snap.retentionPullOffForceN) ? `${snap.retentionPullOffForceN.toFixed(0)} N` : 'LOCK'}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateBushingAnnularPanel(
  input: BushingAnnularInput,
): BushingAnnularSummary {
  try {
    const preset = getBushingAnnularPreset(input.presetId);
    const shoreA = Math.max(30, Math.min(85, input.shoreA));
    const ro = Math.max(preset.innerRadiusMm + 2, input.outerRadiusMm);

    const moduli = shoreAToElastomerModuli(shoreA);
    const bushing = analyzeRubberBushingStiffness({
      innerRadiusMm: preset.innerRadiusMm,
      outerRadiusMm: ro,
      lengthMm: preset.lengthMm,
      shoreA,
    });

    const annularSnap = analyzeAnnularSnapFit({
      matingDiameterMM: preset.matingDiameterMM,
      radialUndercutMM: Math.max(0.05, input.radialUndercutMM),
      hubOuterDiameterMM: preset.hubOuterDiameterMM,
      engagementLengthMM: preset.engagementLengthMM,
      leadInAngleDeg: Math.max(15, Math.min(60, input.leadInAngleDeg)),
      returnAngleDeg: preset.returnAngleDeg,
      material: preset.material,
    });

    const schematicSvg = buildBushingAnnularSvg(
      preset.innerRadiusMm,
      ro,
      bushing,
      annularSnap,
    );
    return { valid: true, moduli, bushing, annularSnap, schematicSvg };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      moduli: null,
      bushing: null,
      annularSnap: null,
      schematicSvg: '',
    };
  }
}
