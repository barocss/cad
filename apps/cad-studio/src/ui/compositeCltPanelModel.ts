import {
  analyzeCompositeLaminateClt,
  type LaminateCltResult,
  type LaminatePlySpec,
  type OrthotropicLaminaMaterial,
} from '@barocss/cad-cae/structural';

export type CompositeLaminaMaterialId = 't300-5208' | 'as4-3501-6' | 'e-glass-epoxy' | 'kevlar49-epoxy';
export type CompositeLayupPresetId = 'quasi-iso' | 'cross-ply' | 'angle-ply' | 'aero-wing-skin' | 'asymmetric';

export interface CompositeLaminaOption {
  readonly id: CompositeLaminaMaterialId;
  readonly label: string;
  readonly spec: OrthotropicLaminaMaterial;
}

export interface CompositeLayupOption {
  readonly id: CompositeLayupPresetId;
  readonly label: string;
  readonly notation: string;
  readonly anglesDeg: readonly number[];
}

export const COMPOSITE_LAMINA_OPTIONS: readonly CompositeLaminaOption[] = [
  {
    id: 't300-5208',
    label: 'T300/5208 Carbon-Epoxy (181 GPa)',
    spec: {
      name: 'T300/5208 Carbon-Epoxy',
      e1MPa: 181_000,
      e2MPa: 10_300,
      g12MPa: 7_170,
      nu12: 0.28,
      xtMPa: 1_500,
      xcMPa: 1_500,
      ytMPa: 40,
      ycMPa: 246,
      s12MPa: 68,
    },
  },
  {
    id: 'as4-3501-6',
    label: 'AS4/3501-6 Aerospace Carbon (147 GPa)',
    spec: {
      name: 'AS4/3501-6 Carbon-Epoxy',
      e1MPa: 147_000,
      e2MPa: 10_300,
      g12MPa: 7_000,
      nu12: 0.27,
      xtMPa: 2_280,
      xcMPa: 1_725,
      ytMPa: 57,
      ycMPa: 228,
      s12MPa: 76,
    },
  },
  {
    id: 'e-glass-epoxy',
    label: 'E-Glass / Epoxy UD (39 GPa)',
    spec: {
      name: 'E-Glass/Epoxy',
      e1MPa: 38_600,
      e2MPa: 8_270,
      g12MPa: 4_140,
      nu12: 0.26,
      xtMPa: 1_062,
      xcMPa: 610,
      ytMPa: 31,
      ycMPa: 118,
      s12MPa: 72,
    },
  },
  {
    id: 'kevlar49-epoxy',
    label: 'Kevlar 49 / Epoxy Aramid (76 GPa)',
    spec: {
      name: 'Kevlar 49/Epoxy',
      e1MPa: 76_000,
      e2MPa: 5_500,
      g12MPa: 2_300,
      nu12: 0.34,
      xtMPa: 1_400,
      xcMPa: 235,
      ytMPa: 12,
      ycMPa: 53,
      s12MPa: 34,
    },
  },
] as const;

export const COMPOSITE_LAYUP_OPTIONS: readonly CompositeLayupOption[] = [
  {
    id: 'quasi-iso',
    label: 'Quasi-Isotropic [0/+45/-45/90]s (8-ply)',
    notation: '[0/±45/90]s',
    anglesDeg: [0, 45, -45, 90, 90, -45, 45, 0],
  },
  {
    id: 'aero-wing-skin',
    label: 'Aero Wing Skin [0/0/+45/-45/90]s (10-ply)',
    notation: '[0₂/±45/90]s',
    anglesDeg: [0, 0, 45, -45, 90, 90, -45, 45, 0, 0],
  },
  {
    id: 'cross-ply',
    label: 'Cross-Ply [0/90/0/90]s (8-ply)',
    notation: '[0/90]₂s',
    anglesDeg: [0, 90, 0, 90, 90, 0, 90, 0],
  },
  {
    id: 'angle-ply',
    label: 'Torque Tube [+45/-45/+45/-45]s (8-ply)',
    notation: '[±45]₂s',
    anglesDeg: [45, -45, 45, -45, -45, 45, -45, 45],
  },
  {
    id: 'asymmetric',
    label: 'Asymmetric Coupled [0/0/90/90] (4-ply)',
    notation: '[0₂/90₂]',
    anglesDeg: [0, 0, 90, 90],
  },
] as const;

export interface CompositeCltCalcInput {
  readonly materialId: CompositeLaminaMaterialId;
  readonly layupId: CompositeLayupPresetId;
  readonly plyThicknessMM: number;
  readonly nxNPerMM: number;
  readonly nyNPerMM: number;
  readonly nxyNPerMM: number;
  readonly mxNMMPerMM: number;
}

export function getCompositeLamina(id: CompositeLaminaMaterialId): OrthotropicLaminaMaterial {
  return (COMPOSITE_LAMINA_OPTIONS.find(m => m.id === id) ?? COMPOSITE_LAMINA_OPTIONS[0]).spec;
}

export function getCompositeLayup(id: CompositeLayupPresetId): CompositeLayupOption {
  return COMPOSITE_LAYUP_OPTIONS.find(l => l.id === id) ?? COMPOSITE_LAYUP_OPTIONS[0];
}

export function runCompositeCltCalculation(input: CompositeCltCalcInput): LaminateCltResult {
  const material = getCompositeLamina(input.materialId);
  const layup = getCompositeLayup(input.layupId);
  const t = Math.max(0.05, input.plyThicknessMM);
  const plies: LaminatePlySpec[] = layup.anglesDeg.map(angleDeg => ({
    material,
    angleDeg,
    thicknessMM: t,
  }));
  return analyzeCompositeLaminateClt(plies, {
    nNPerMM: [input.nxNPerMM, input.nyNPerMM, input.nxyNPerMM],
    mNMMPerMM: [input.mxNMMPerMM, 0, 0],
  });
}

export function formatReserveFactor(rf: number): string {
  if (!Number.isFinite(rf)) return '∞';
  if (rf > 99) return '>99×';
  return `${rf.toFixed(2)}×`;
}
