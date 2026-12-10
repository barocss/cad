import {
  analyzeMultiCellBredtTorsion,
  analyzeOpenSectionShearCenter,
  type MultiCellBredtResult,
  type MultiCellDefinition,
  type MultiCellWallDefinition,
  type OpenThinSectionResult,
} from '@barocss/cad-cae/structural';

export type ThinWallPresetId =
  | 'wingbox-2cell'
  | 'chassis-rail-2cell'
  | 'slit-tube-compare';

export interface ThinWallPreset {
  readonly id: ThinWallPresetId;
  readonly label: string;
  readonly openKind: 'c-channel' | 'slit-circle';
  readonly webHeightMM: number;
  readonly flangeWidthMM: number;
  readonly wallThicknessMM: number;
  readonly cells: readonly MultiCellDefinition[];
  readonly walls: readonly MultiCellWallDefinition[];
  readonly torqueKNm: number;
  readonly shearModulusGPa: number;
  readonly lengthMM: number;
  readonly shearYieldMPa: number;
}

export const THIN_WALL_PRESETS: readonly ThinWallPreset[] = [
  {
    id: 'wingbox-2cell',
    label: '2-Cell Wingbox + C-Channel',
    openKind: 'c-channel',
    webHeightMM: 160,
    flangeWidthMM: 65,
    wallThicknessMM: 3.5,
    cells: [
      { id: 'D-Nose', enclosedAreaMM2: 24500 },
      { id: 'MainBox', enclosedAreaMM2: 42000 },
    ],
    walls: [
      { id: 'NoseSkin', lengthMM: 320, thicknessMM: 2.2, leftCellIndex: 0 },
      { id: 'FrontSpar', lengthMM: 160, thicknessMM: 4.0, leftCellIndex: 0, rightCellIndex: 1 },
      { id: 'TopSkin', lengthMM: 260, thicknessMM: 2.5, leftCellIndex: 1 },
      { id: 'BotSkin', lengthMM: 260, thicknessMM: 2.5, leftCellIndex: 1 },
      { id: 'RearSpar', lengthMM: 160, thicknessMM: 3.2, leftCellIndex: 1 },
    ],
    torqueKNm: 18,
    shearModulusGPa: 27,
    lengthMM: 2400,
    shearYieldMPa: 180,
  },
  {
    id: 'chassis-rail-2cell',
    label: 'EV Rocker 2-Cell + C-Beam',
    openKind: 'c-channel',
    webHeightMM: 120,
    flangeWidthMM: 55,
    wallThicknessMM: 2.8,
    cells: [
      { id: 'Outer', enclosedAreaMM2: 11200 },
      { id: 'Inner', enclosedAreaMM2: 14800 },
    ],
    walls: [
      { id: 'OutWall', lengthMM: 220, thicknessMM: 2.6, leftCellIndex: 0 },
      { id: 'MidWeb', lengthMM: 120, thicknessMM: 3.0, leftCellIndex: 0, rightCellIndex: 1 },
      { id: 'InWall', lengthMM: 260, thicknessMM: 2.4, leftCellIndex: 1 },
    ],
    torqueKNm: 8.5,
    shearModulusGPa: 26,
    lengthMM: 1600,
    shearYieldMPa: 160,
  },
  {
    id: 'slit-tube-compare',
    label: 'Slit Tube vs Closed 2-Cell',
    openKind: 'slit-circle',
    webHeightMM: 100,
    flangeWidthMM: 50,
    wallThicknessMM: 3.0,
    cells: [
      { id: 'Cell-L', enclosedAreaMM2: 15700 },
      { id: 'Cell-R', enclosedAreaMM2: 15700 },
    ],
    walls: [
      { id: 'Arc-L', lengthMM: 314, thicknessMM: 3.0, leftCellIndex: 0 },
      { id: 'CenterWeb', lengthMM: 200, thicknessMM: 3.0, leftCellIndex: 0, rightCellIndex: 1 },
      { id: 'Arc-R', lengthMM: 314, thicknessMM: 3.0, leftCellIndex: 1 },
    ],
    torqueKNm: 22,
    shearModulusGPa: 79,
    lengthMM: 2000,
    shearYieldMPa: 210,
  },
];

export interface ThinWallTorsionInput {
  readonly presetId: ThinWallPresetId;
  readonly torqueKNm: number;
  readonly wallThicknessMM: number;
  readonly webHeightMM: number;
  readonly lengthMM: number;
}

export const THIN_WALL_DEFAULTS: ThinWallTorsionInput = {
  presetId: THIN_WALL_PRESETS[0].id,
  torqueKNm: THIN_WALL_PRESETS[0].torqueKNm,
  wallThicknessMM: THIN_WALL_PRESETS[0].wallThicknessMM,
  webHeightMM: THIN_WALL_PRESETS[0].webHeightMM,
  lengthMM: THIN_WALL_PRESETS[0].lengthMM,
};

export interface ThinWallTorsionSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly openSection: OpenThinSectionResult | null;
  readonly multiCell: MultiCellBredtResult | null;
  readonly sectionSvg: string;
}

export function getThinWallPreset(id: ThinWallPresetId): ThinWallPreset {
  return THIN_WALL_PRESETS.find((p) => p.id === id) ?? THIN_WALL_PRESETS[0];
}

function buildThinWallSvg(
  open: OpenThinSectionResult,
  multi: MultiCellBredtResult,
): string {
  const W = 280;
  const H = 124;
  const q1 = multi.cellShearFlowsNPerMM[0]?.shearFlowNPerMM ?? 0;
  const q2 = multi.cellShearFlowsNPerMM[1]?.shearFlowNPerMM ?? 0;
  const ratio =
    multi.effectiveTorsionalConstantJMM4 /
    Math.max(1, open.openTorsionalConstantJMM4);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">MULTI-CELL BREDT · OPEN SHEAR CTR</text>`,
    // Left: 2-cell closed box diagram
    `<rect x="18" y="30" width="52" height="58" rx="4" fill="#1e293b" stroke="#38bdf8" stroke-width="2"/>`,
    `<rect x="70" y="30" width="66" height="58" rx="2" fill="#1e293b" stroke="#22c55e" stroke-width="2"/>`,
    `<line x1="70" y1="30" x2="70" y2="88" stroke="#f59e0b" stroke-width="2.4"/>`,
    `<text x="44" y="61" text-anchor="middle" fill="#38bdf8" font-family="monospace" font-size="7.5">q1=${q1.toFixed(0)}</text>`,
    `<text x="103" y="61" text-anchor="middle" fill="#22c55e" font-family="monospace" font-size="7.5">q2=${q2.toFixed(0)}</text>`,
    // Right: Open C-channel & shear center offset
    `<path d="M 224 32 L 188 32 L 188 86 L 224 86" fill="none" stroke="#94a3b8" stroke-width="2.4"/>`,
    `<circle cx="170" cy="59" r="3.5" fill="#f59e0b"/>`,
    `<line x1="170" y1="59" x2="188" y2="59" stroke="#f59e0b" stroke-width="1" stroke-dasharray="2 2"/>`,
    `<text x="170" y="49" text-anchor="middle" fill="#f59e0b" font-family="monospace" font-size="7">SC</text>`,
    `<text x="206" y="102" text-anchor="middle" fill="#cbd5e1" font-family="monospace" font-size="7.5">e=${open.shearCenterOffsetMM.toFixed(1)}mm</text>`,
    `<text x="10" y="114" fill="#cbd5e1" font-family="monospace" font-size="7.5">Closed/Open J: ${ratio.toFixed(0)}x · Gov ${multi.governingWallId}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateThinWallTorsionPanel(
  input: ThinWallTorsionInput,
): ThinWallTorsionSummary {
  try {
    const preset = getThinWallPreset(input.presetId);
    const torqueNmm = Math.max(0.5, input.torqueKNm) * 1e6;
    const t = Math.max(0.8, input.wallThicknessMM);
    const h = Math.max(40, input.webHeightMM);
    const len = Math.max(200, input.lengthMM);
    const gMpa = preset.shearModulusGPa * 1000;

    const openSection =
      preset.openKind === 'c-channel'
        ? analyzeOpenSectionShearCenter({
            kind: 'c-channel',
            webHeightMM: h,
            flangeWidthMM: preset.flangeWidthMM,
            webThicknessMM: t,
            flangeThicknessMM: t,
            torqueNmm,
            shearModulusMPa: gMpa,
          })
        : analyzeOpenSectionShearCenter({
            kind: 'slit-circle',
            meanRadiusMM: h * 0.5,
            wallThicknessMM: t,
            torqueNmm,
            shearModulusMPa: gMpa,
          });

    const tScale = t / Math.max(0.5, preset.wallThicknessMM);
    const scaledWalls = preset.walls.map((w) => ({
      ...w,
      thicknessMM: Math.max(0.8, w.thicknessMM * tScale),
    }));

    const multiCell = analyzeMultiCellBredtTorsion({
      cells: preset.cells,
      walls: scaledWalls,
      torqueNmm,
      shearModulusMPa: gMpa,
      lengthMM: len,
      shearYieldMPa: preset.shearYieldMPa,
    });

    const sectionSvg = buildThinWallSvg(openSection, multiCell);
    return { valid: true, openSection, multiCell, sectionSvg };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      openSection: null,
      multiCell: null,
      sectionSvg: '',
    };
  }
}
