import {
  applyCornerReliefsToLoop,
  contourFlangeSection,
  generateCornerRelief,
  recommendedCornerReliefSize,
  type ContourSection,
  type CornerReliefGeometry,
  type CornerReliefStyle,
} from '@barocss/cad-sheet';

export type ContourProfilePresetId = 'z-channel' | 'hat-section' | 'c-bracket';

export const CORNER_RELIEF_STYLE_OPTIONS: readonly {
  readonly id: CornerReliefStyle;
  readonly label: string;
}[] = [
  { id: 'round', label: 'Round Relief' },
  { id: 'obround', label: 'Obround Slot' },
  { id: 'square', label: 'Square Cutout' },
  { id: 'v-notch', label: 'V-Notch' },
  { id: 'tear', label: 'Minimal Tear' },
] as const;

export const CONTOUR_PROFILE_PRESETS: readonly {
  readonly id: ContourProfilePresetId;
  readonly label: string;
  readonly path: readonly (readonly [number, number])[];
}[] = [
  {
    id: 'z-channel',
    label: 'Z-Channel (2 Bends)',
    path: [
      [0, 0],
      [28, 0],
      [28, 30],
      [62, 30],
    ],
  },
  {
    id: 'hat-section',
    label: 'Hat Section (4 Bends)',
    path: [
      [0, 0],
      [18, 0],
      [18, 26],
      [52, 26],
      [52, 0],
      [70, 0],
    ],
  },
  {
    id: 'c-bracket',
    label: 'C-Bracket (2 Bends)',
    path: [
      [0, 26],
      [0, 0],
      [48, 0],
      [48, 26],
    ],
  },
] as const;

export interface SheetReliefFlangeInput {
  readonly reliefStyle: CornerReliefStyle;
  readonly profileId: ContourProfilePresetId;
  readonly thicknessMM: number;
  readonly bendRadiusMM: number;
}

export const SHEET_RELIEF_FLANGE_DEFAULTS: Readonly<SheetReliefFlangeInput> = {
  reliefStyle: 'round',
  profileId: 'hat-section',
  thicknessMM: 2.0,
  bendRadiusMM: 2.5,
};

export interface SheetReliefFlangeEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly recommendedSizeMM: number;
  readonly singleRelief: CornerReliefGeometry | null;
  readonly reliefLoopPointCount: number;
  readonly totalCutoutAreaMM2: number;
  readonly contourSection: ContourSection | null;
  readonly previewSvg: string;
}

const BASE_FLAT_LOOP: readonly (readonly [number, number])[] = [
  [0, 0],
  [54, 0],
  [54, 42],
  [0, 42],
];
const ALL_FOUR_CORNERS: readonly number[] = [0, 1, 2, 3];

function renderReliefAndContourSvg(
  loop: readonly (readonly [number, number])[],
  profilePath: readonly (readonly [number, number])[],
  style: CornerReliefStyle,
  bendCount: number,
  recSize: number,
): string {
  const W = 330;
  const H = 148;

  // Left half: Flat blank with 4 corner reliefs
  let lMinX = Infinity, lMaxX = -Infinity, lMinY = Infinity, lMaxY = -Infinity;
  for (const [x, y] of loop) {
    if (x < lMinX) lMinX = x;
    if (x > lMaxX) lMaxX = x;
    if (y < lMinY) lMinY = y;
    if (y > lMaxY) lMaxY = y;
  }
  const lSpan = Math.max(10, lMaxX - lMinX, lMaxY - lMinY);
  const lScale = 86 / lSpan;
  const lPts = loop
    .map(
      ([x, y]) =>
        `${(24 + (x - lMinX) * lScale).toFixed(1)},${(116 - (y - lMinY) * lScale).toFixed(1)}`,
    )
    .join(' ');

  // Right half: Contour flange profile centerline
  let rMinX = Infinity, rMaxX = -Infinity, rMinY = Infinity, rMaxY = -Infinity;
  for (const [x, y] of profilePath) {
    if (x < rMinX) rMinX = x;
    if (x > rMaxX) rMaxX = x;
    if (y < rMinY) rMinY = y;
    if (y > rMaxY) rMaxY = y;
  }
  const rSpan = Math.max(10, rMaxX - rMinX, rMaxY - rMinY);
  const rScale = 110 / rSpan;
  const rPts = profilePath
    .map(
      ([x, y]) =>
        `${(190 + (x - rMinX) * rScale).toFixed(1)},${(106 - (y - rMinY) * rScale).toFixed(1)}`,
    )
    .join(' ');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="15" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">CORNER RELIEF (${style.toUpperCase()}) &amp; CONTOUR FLANGE</text>`,
    `<line x1="168" y1="24" x2="168" y2="128" stroke="#334155" stroke-width="1" stroke-dasharray="3,2"/>`,
    `<polygon points="${lPts}" fill="#1e3a5f" stroke="#38bdf8" stroke-width="1.5"/>`,
    `<text x="84" y="130" text-anchor="middle" fill="#94a3b8" font-family="monospace" font-size="8">4× Relief Blank (r≥${recSize.toFixed(1)}mm)</text>`,
    `<polyline points="${rPts}" fill="none" stroke="#f59e0b" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>`,
    `<text x="248" y="130" text-anchor="middle" fill="#94a3b8" font-family="monospace" font-size="8">Contour (${bendCount} bends)</text>`,
    `<text x="12" y="${H - 5}" fill="#cbd5e1" font-family="monospace" font-size="8">Blue: Relieved Flat Loop · Amber: Multi-Bend Contour Section</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateSheetReliefAndFlange(
  input: SheetReliefFlangeInput,
): SheetReliefFlangeEvaluation {
  const t = Math.max(0.4, Math.min(8, input.thicknessMM));
  const r = Math.max(0.5, Math.min(12, input.bendRadiusMM));
  const preset =
    CONTOUR_PROFILE_PRESETS.find((p) => p.id === input.profileId) ??
    CONTOUR_PROFILE_PRESETS[0];

  try {
    const recommendedSizeMM = recommendedCornerReliefSize(t, r);
    const singleRelief = generateCornerRelief({
      style: input.reliefStyle,
      corner: [0, 0],
      dirIn: [1, 0],
      dirOut: [0, 1],
      thicknessMM: t,
      bendRadiusMM: r,
    });
    const spliced = applyCornerReliefsToLoop(BASE_FLAT_LOOP, ALL_FOUR_CORNERS, {
      style: input.reliefStyle,
      thicknessMM: t,
      bendRadiusMM: r,
    });
    const contourSection = contourFlangeSection(
      preset.path.map(([x, y]): [number, number] => [x, y]),
      'left',
      t,
      r,
      preset.id,
    );
    const totalCutoutAreaMM2 = spliced.reliefs.reduce(
      (s, g) => s + g.cutoutAreaMM2,
      0,
    );
    const previewSvg = renderReliefAndContourSvg(
      spliced.loop,
      preset.path,
      input.reliefStyle,
      contourSection.bends.length,
      recommendedSizeMM,
    );

    return {
      valid: true,
      error: null,
      recommendedSizeMM,
      singleRelief,
      reliefLoopPointCount: spliced.loop.length,
      totalCutoutAreaMM2,
      contourSection,
      previewSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      recommendedSizeMM: recommendedCornerReliefSize(t, r),
      singleRelief: null,
      reliefLoopPointCount: 0,
      totalCutoutAreaMM2: 0,
      contourSection: null,
      previewSvg: '',
    };
  }
}
