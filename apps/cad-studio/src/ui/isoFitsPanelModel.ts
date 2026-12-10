import {
  fitLimits,
  fitTableProblem,
  type FitLimits,
  type FitRow,
  type FitTable,
} from '@barocss/cad-parts';

export type IsoHoleClass = 'H7' | 'H8';
export type IsoShaftClass = 'f7' | 'g6' | 'h6' | 'js6' | 'k6' | 'm6' | 'p6' | 's6';

export interface IsoFitPreset {
  readonly id: string;
  readonly label: string;
  readonly holeClass: IsoHoleClass;
  readonly shaftClass: IsoShaftClass;
  readonly nominalMM: number;
  readonly application: string;
}

export const ISO_HOLE_CLASS_OPTIONS: readonly { readonly value: IsoHoleClass; readonly label: string }[] = [
  { value: 'H7', label: 'H7 (Precision Bore)' },
  { value: 'H8', label: 'H8 (General Machined Bore)' },
];

export const ISO_SHAFT_CLASS_OPTIONS: readonly { readonly value: IsoShaftClass; readonly label: string }[] = [
  { value: 'f7', label: 'f7 (Normal Running Clearance)' },
  { value: 'g6', label: 'g6 (Precision Sliding Clearance)' },
  { value: 'h6', label: 'h6 (Locational Clearance)' },
  { value: 'js6', label: 'js6 (Symmetric Locational Transition)' },
  { value: 'k6', label: 'k6 (Locational Transition)' },
  { value: 'm6', label: 'm6 (Tight Transition / Gear Hub)' },
  { value: 'p6', label: 'p6 (Locational Press / Interference)' },
  { value: 's6', label: 's6 (Heavy Shrink / Force Fit)' },
];

export const ISO_FIT_PRESETS: readonly IsoFitPreset[] = [
  {
    id: 'h7-g6-sliding',
    label: 'Ø25 H7/g6 — Precision Sliding Bearing Fit',
    holeClass: 'H7',
    shaftClass: 'g6',
    nominalMM: 25,
    application: 'Guide bushings, precision hydraulic spools & sliding shafts',
  },
  {
    id: 'h7-f7-running',
    label: 'Ø40 H7/f7 — Normal Running Journal Fit',
    holeClass: 'H7',
    shaftClass: 'f7',
    nominalMM: 40,
    application: 'Grease-lubricated rotating journals & gearbox shafts',
  },
  {
    id: 'h7-k6-transition',
    label: 'Ø30 H7/k6 — Bearing Inner Ring Transition',
    holeClass: 'H7',
    shaftClass: 'k6',
    nominalMM: 30,
    application: 'Ball bearing seats, couplings & accurate keyed hubs',
  },
  {
    id: 'h7-p6-press',
    label: 'Ø50 H7/p6 — Locational Press Interference',
    holeClass: 'H7',
    shaftClass: 'p6',
    nominalMM: 50,
    application: 'Pressed bushings, dowel pins & steel hubs on shafts',
  },
  {
    id: 'h7-s6-shrink',
    label: 'Ø60 H7/s6 — Heavy Torque Shrink Fit',
    holeClass: 'H7',
    shaftClass: 's6',
    nominalMM: 60,
    application: 'Permanent high-torque shrink-fit pinions & sleeves',
  },
];

const ISO_RANGES: readonly (readonly [number, number])[] = [
  [3, 6],
  [6, 10],
  [10, 18],
  [18, 30],
  [30, 50],
  [50, 80],
  [80, 120],
  [120, 180],
  [180, 250],
];

const ISO_DEVIATIONS_UM: Readonly<
  Record<IsoHoleClass | IsoShaftClass, readonly (readonly [number, number])[]>
> = {
  H7: [[12, 0], [15, 0], [18, 0], [21, 0], [25, 0], [30, 0], [35, 0], [40, 0], [46, 0]],
  H8: [[18, 0], [22, 0], [27, 0], [33, 0], [39, 0], [46, 0], [54, 0], [63, 0], [72, 0]],
  f7: [[-10, -22], [-13, -28], [-16, -34], [-20, -41], [-25, -50], [-30, -60], [-36, -71], [-43, -83], [-50, -96]],
  g6: [[-4, -12], [-5, -14], [-6, -17], [-7, -20], [-9, -25], [-10, -29], [-12, -34], [-14, -39], [-15, -44]],
  h6: [[0, -8], [0, -9], [0, -11], [0, -13], [0, -16], [0, -19], [0, -22], [0, -25], [0, -29]],
  js6: [[4, -4], [4.5, -4.5], [5.5, -5.5], [6.5, -6.5], [8, -8], [9.5, -9.5], [11, -11], [12.5, -12.5], [14.5, -14.5]],
  k6: [[9, 1], [10, 1], [12, 1], [15, 2], [18, 2], [21, 2], [25, 3], [28, 3], [33, 4]],
  m6: [[12, 4], [15, 6], [18, 7], [21, 8], [25, 9], [30, 11], [35, 13], [40, 15], [46, 17]],
  p6: [[20, 12], [24, 15], [29, 18], [35, 22], [42, 26], [51, 32], [59, 37], [68, 43], [79, 50]],
  s6: [[27, 19], [32, 23], [39, 28], [48, 35], [59, 43], [72, 53], [93, 71], [117, 92], [151, 122]],
};

function buildIsoRows(): readonly FitRow[] {
  const rows: FitRow[] = [];
  for (const [cls, pairs] of Object.entries(ISO_DEVIATIONS_UM)) {
    pairs.forEach(([upUm, loUm], idx) => {
      const [over, upTo] = ISO_RANGES[idx];
      rows.push({
        class: cls,
        over,
        upTo,
        upper: upUm / 1000,
        lower: loUm / 1000,
        source: 'iso-286-2',
      });
    });
  }
  return rows;
}

export const ISO_286_REFERENCE_TABLE: FitTable = {
  id: 'iso-286-2-standard',
  sources: [
    {
      id: 'iso-286-2',
      label: 'ISO 286-2:2010 Tables of standard tolerance classes and limit deviations for holes and shafts',
    },
  ],
  rows: buildIsoRows(),
};

const ISO_TABLES_LIST: readonly FitTable[] = [ISO_286_REFERENCE_TABLE];

export interface IsoFitEval {
  readonly limits: FitLimits;
  readonly holeItUm: number;
  readonly shaftItUm: number;
  readonly minClearanceUm: number;
  readonly maxClearanceUm: number;
  readonly zoneDiagramSvg: string;
}

export function getIsoFitPreset(id: string): IsoFitPreset {
  return ISO_FIT_PRESETS.find(p => p.id === id) ?? ISO_FIT_PRESETS[0];
}

export function validateIsoReferenceTable(): string | null {
  return fitTableProblem(ISO_286_REFERENCE_TABLE);
}

export function buildIsoToleranceZoneSvg(limits: FitLimits): string {
  const esH = limits.hole.upper * 1000;
  const eiH = limits.hole.lower * 1000;
  const esS = limits.shaft.upper * 1000;
  const eiS = limits.shaft.lower * 1000;

  const maxAbs = Math.max(20, Math.abs(esH), Math.abs(eiH), Math.abs(esS), Math.abs(eiS)) * 1.25;
  const zeroY = 58;
  const halfH = 34;
  const toY = (um: number) => zeroY - (um / maxAbs) * halfH;

  const holeTop = toY(esH);
  const holeBot = toY(eiH);
  const shaftTop = toY(esS);
  const shaftBot = toY(eiS);

  const shaftFill =
    limits.kind === 'clearance'
      ? '#22c55e'
      : limits.kind === 'transition'
        ? '#f59e0b'
        : '#ef4444';

  const fmtUm = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(0)}µm`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 108" width="300" height="108">
  <rect x="0" y="0" width="300" height="108" rx="4" fill="#14171c" />
  <text x="12" y="14" fill="#cbd5e1" font-family="ui-monospace, monospace" font-size="9">ISO 286 Zone · Ø${limits.hole.nominal} ${limits.hole.class}/${limits.shaft.class} (${limits.kind.toUpperCase()})</text>
  <line x1="16" y1="${zeroY}" x2="284" y2="${zeroY}" stroke="#64748b" stroke-dasharray="3,2" stroke-width="1" />
  <text x="284" y="${zeroY - 3}" text-anchor="end" fill="#64748b" font-family="ui-monospace, monospace" font-size="7.8">0 µm</text>
  <rect x="46" y="${holeTop.toFixed(1)}" width="74" height="${Math.max(4, holeBot - holeTop).toFixed(1)}" rx="2" fill="#3b82f6" fill-opacity="0.32" stroke="#3b82f6" stroke-width="1.3" />
  <text x="83" y="${Math.max(24, holeTop - 3).toFixed(1)}" text-anchor="middle" fill="#93c5fd" font-family="ui-monospace, monospace" font-size="8">${limits.hole.class} ${fmtUm(esH)}/${fmtUm(eiH)}</text>
  <rect x="166" y="${shaftTop.toFixed(1)}" width="74" height="${Math.max(4, shaftBot - shaftTop).toFixed(1)}" rx="2" fill="${shaftFill}" fill-opacity="0.32" stroke="${shaftFill}" stroke-width="1.3" />
  <text x="203" y="${Math.min(102, Math.max(24, shaftBot + 10)).toFixed(1)}" text-anchor="middle" fill="${shaftFill}" font-family="ui-monospace, monospace" font-size="8">${limits.shaft.class} ${fmtUm(esS)}/${fmtUm(eiS)}</text>
</svg>`;
}

export function evaluateIso286Fit(
  holeClass: IsoHoleClass,
  shaftClass: IsoShaftClass,
  nominalMM: number,
): IsoFitEval {
  const clamped = Math.max(3.1, Math.min(250, nominalMM));
  const limits = fitLimits(ISO_TABLES_LIST, holeClass, shaftClass, clamped);
  return {
    limits,
    holeItUm: (limits.hole.upper - limits.hole.lower) * 1000,
    shaftItUm: (limits.shaft.upper - limits.shaft.lower) * 1000,
    minClearanceUm: limits.clearanceMin * 1000,
    maxClearanceUm: limits.clearanceMax * 1000,
    zoneDiagramSvg: buildIsoToleranceZoneSvg(limits),
  };
}
