import {
  emitGCode,
  generateSurfaceLaceToolpath3D,
  simulateCutZMap,
  validateCamToolpathClearance,
  type CamClearanceValidationResult,
  type CamCutSimulationResult,
  type CamToolKind,
  type CamToolpath,
} from '@barocss/cad-cae/cam';

export type SurfaceLacePresetId =
  | 'mold-dome-cavity'
  | 'freeform-saddle'
  | 'ribbed-lens-mold';

export interface SurfaceLacePresetSpec {
  readonly id: SurfaceLacePresetId;
  readonly label: string;
  readonly bounds: readonly [number, number, number, number];
  readonly stockTopZMM: number;
  readonly stockBottomZMM: number;
}

export const SURFACE_LACE_PRESETS: readonly SurfaceLacePresetSpec[] = [
  {
    id: 'mold-dome-cavity',
    label: 'Mold Dome Cavity (60×40 mm)',
    bounds: [0, 0, 60, 40],
    stockTopZMM: 12,
    stockBottomZMM: 0,
  },
  {
    id: 'freeform-saddle',
    label: 'Freeform Saddle Die (60×40 mm)',
    bounds: [0, 0, 60, 40],
    stockTopZMM: 12,
    stockBottomZMM: 0,
  },
  {
    id: 'ribbed-lens-mold',
    label: 'Dual-Ridge Optical Die (60×40 mm)',
    bounds: [0, 0, 60, 40],
    stockTopZMM: 12,
    stockBottomZMM: 0,
  },
];

export const SURFACE_LACE_TOOL_OPTIONS: readonly {
  readonly value: CamToolKind;
  readonly label: string;
}[] = [
  { value: 'ball-nose', label: 'Ball-Nose Endmill' },
  { value: 'bull-nose', label: 'Bull-Nose Corner-R' },
  { value: 'flat-endmill', label: 'Flat Endmill' },
];

export interface SurfaceLaceInput {
  readonly presetId: SurfaceLacePresetId;
  readonly toolKind: CamToolKind;
  readonly toolDiaMM: number;
  readonly stepoverPct: number;
  readonly direction: 'x' | 'y';
  readonly feedMMPerMin: number;
}

export const SURFACE_LACE_DEFAULTS: SurfaceLaceInput = {
  presetId: 'mold-dome-cavity',
  toolKind: 'ball-nose',
  toolDiaMM: 6,
  stepoverPct: 35,
  direction: 'x',
  feedMMPerMin: 1200,
};

export interface SurfaceLaceEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly toolpath: CamToolpath | null;
  readonly sim: CamCutSimulationResult | null;
  readonly clearance: CamClearanceValidationResult | null;
  readonly zMapSvg: string;
  readonly gcodeLines: number;
  readonly gcodePreview: string;
  readonly gcodeFull: string;
}

function surfaceHeight(presetId: SurfaceLacePresetId, x: number, y: number): number {
  const u = (x - 30) / 30;
  const v = (y - 20) / 20;
  if (presetId === 'mold-dome-cavity') {
    const r2 = u * u + v * v;
    return 3.0 + 7.2 * Math.exp(-1.6 * r2);
  }
  if (presetId === 'freeform-saddle') {
    return 6.5 + 3.2 * (u * u - v * v) * Math.exp(-0.4 * (u * u + v * v));
  }
  const r1 = (u + 0.42) * (u + 0.42) + 0.6 * v * v;
  const r2 = (u - 0.42) * (u - 0.42) + 0.6 * v * v;
  return 2.8 + 6.8 * Math.exp(-4.5 * r1) + 5.6 * Math.exp(-4.5 * r2);
}

function zHeightColor(tNorm: number): string {
  const t = Math.max(0, Math.min(1, tNorm));
  const r = Math.round(18 + t * 185);
  const g = Math.round(48 + Math.sin(t * Math.PI * 0.85) * 165);
  const b = Math.round(118 + (1 - t) * 125);
  return `rgb(${Math.min(255, r)},${Math.min(255, g)},${Math.min(255, b)})`;
}

function renderZMapSvg(
  sim: CamCutSimulationResult,
  stockTopZMM: number,
  stockBottomZMM: number,
  title: string,
): string {
  const W = 320;
  const H = 166;
  const padL = 12;
  const padT = 26;
  const gridW = W - 24;
  const gridH = 112;
  const cw = gridW / sim.nx;
  const ch = gridH / sim.ny;
  const zSpan = Math.max(1e-3, stockTopZMM - stockBottomZMM);

  const rects: string[] = [];
  for (let iy = 0; iy < sim.ny; iy++) {
    for (let ix = 0; ix < sim.nx; ix++) {
      const z = sim.zGrid[iy * sim.nx + ix];
      const tNorm = (z - stockBottomZMM) / zSpan;
      const x = padL + ix * cw;
      const y = padT + (sim.ny - 1 - iy) * ch;
      rects.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(cw + 0.35).toFixed(1)}" height="${(ch + 0.35).toFixed(1)}" fill="${zHeightColor(tNorm)}"/>`,
      );
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="17" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">${title}</text>`,
    rects.join(''),
    `<rect x="${padL}" y="${padT}" width="${gridW}" height="${gridH}" fill="none" stroke="#334155" stroke-width="1"/>`,
    `<text x="12" y="${H - 8}" fill="#94a3b8" font-family="monospace" font-size="8.5">Removed ${(sim.removedVolumeMM3 / 1000).toFixed(2)} cm³ · MaxCut ${sim.maxCutDepthMM.toFixed(2)} mm · Gouges ${sim.gougeCount} · Rapid ${sim.rapidCollisionCount}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateSurfaceLaceZMap(
  input: SurfaceLaceInput,
): SurfaceLaceEvalResult {
  const preset =
    SURFACE_LACE_PRESETS.find((p) => p.id === input.presetId) ??
    SURFACE_LACE_PRESETS[0];
  const toolDiaMM = Math.max(2, Math.min(20, input.toolDiaMM));
  const stepoverRatio = Math.max(0.1, Math.min(0.8, input.stepoverPct / 100));
  const feed = Math.max(100, Math.min(10_000, input.feedMMPerMin));

  try {
    const heightFn = (x: number, y: number) => surfaceHeight(preset.id, x, y);
    const tool = {
      number: 3,
      kind: input.toolKind,
      diameterMM: toolDiaMM,
      cornerRadiusMM: input.toolKind === 'bull-nose' ? toolDiaMM * 0.25 : undefined,
      fluteLengthMM: 22,
      flutes: 2,
    } as const;

    const toolpath = generateSurfaceLaceToolpath3D(
      tool,
      {
        spindleRpm: 12_000,
        feedRateMMPerMin: feed,
        plungeRateMMPerMin: Math.round(feed * 0.35),
        stepdownMM: 1.5,
        stepoverRatio,
        safeZMM: preset.stockTopZMM + 6,
        stockToLeaveMM: 0.05,
      },
      {
        bounds: preset.bounds,
        heightFn,
        direction: input.direction,
        sampleStepMM: Math.max(1.5, toolDiaMM * 0.35),
        toolSampleRings: 3,
      },
    );

    const sim = simulateCutZMap(toolpath, {
      minX: preset.bounds[0],
      minY: preset.bounds[1],
      maxX: preset.bounds[2],
      maxY: preset.bounds[3],
      stockTopZMM: preset.stockTopZMM,
      stockBottomZMM: preset.stockBottomZMM,
      nx: 42,
      ny: 28,
      referenceHeightFn: heightFn,
      gougeToleranceMM: 0.12,
    });

    const clearance = validateCamToolpathClearance(toolpath, {
      clearanceMarginMM: 0.5,
      flagDiagonalRapidDescent: true,
    });

    const gcodeFull = emitGCode([toolpath], {
      dialect: 'fanuc',
      programName: 'O3209',
    });
    const lines = gcodeFull.split('\n');
    const zMapSvg = renderZMapSvg(
      sim,
      preset.stockTopZMM,
      preset.stockBottomZMM,
      `3-AXIS Z-MAP · Ø${toolDiaMM} ${input.toolKind.replace('-endmill', '').toUpperCase()} · ${input.direction.toUpperCase()}-LACE`,
    );

    return {
      valid: true,
      error: null,
      toolpath,
      sim,
      clearance,
      zMapSvg,
      gcodeLines: lines.length,
      gcodePreview: lines.slice(0, 12).join('\n'),
      gcodeFull,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      toolpath: null,
      sim: null,
      clearance: null,
      zMapSvg: '',
      gcodeLines: 0,
      gcodePreview: '',
      gcodeFull: '',
    };
  }
}
