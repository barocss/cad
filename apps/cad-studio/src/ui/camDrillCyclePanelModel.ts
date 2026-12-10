import {
  emitGCode,
  generateDrillToolpath,
  type CamToolpath,
  type CamXY2D,
} from '@barocss/cad-cae/cam';

export type DrillPatternPresetId =
  | 'flange-bcd-6'
  | 'plate-grid-2x3'
  | 'manifold-8';

export interface DrillPatternPresetSpec {
  readonly id: DrillPatternPresetId;
  readonly label: string;
  readonly holes: readonly CamXY2D[];
  readonly defaultDiaMM: number;
  readonly defaultDepthMM: number;
}

function makeBoltCircle(
  order: readonly number[],
  radiusMM: number,
): readonly CamXY2D[] {
  const count = order.length;
  return order.map((idx) => {
    const ang = (2 * Math.PI * idx) / count;
    return [
      +(radiusMM * Math.cos(ang)).toFixed(2),
      +(radiusMM * Math.sin(ang)).toFixed(2),
    ] as const;
  });
}

export const DRILL_PATTERN_PRESETS: readonly DrillPatternPresetSpec[] = [
  {
    id: 'flange-bcd-6',
    label: '6-Bolt Flange PCD Ø48 mm',
    holes: makeBoltCircle([0, 3, 1, 4, 2, 5], 24),
    defaultDiaMM: 6.5,
    defaultDepthMM: 18,
  },
  {
    id: 'plate-grid-2x3',
    label: '2×3 Mounting Plate Grid (60×30)',
    holes: [
      [-25, -12],
      [25, 12],
      [0, -12],
      [-25, 12],
      [25, -12],
      [0, 12],
    ],
    defaultDiaMM: 5.0,
    defaultDepthMM: 12,
  },
  {
    id: 'manifold-8',
    label: '8-Hole Valve Manifold PCD Ø64',
    holes: makeBoltCircle([0, 4, 2, 6, 1, 5, 3, 7], 32),
    defaultDiaMM: 8.5,
    defaultDepthMM: 28,
  },
];

export interface CamDrillInput {
  readonly presetId: DrillPatternPresetId;
  readonly drillDiaMM: number;
  readonly holeDepthMM: number;
  readonly peckDepthMM: number;
  readonly optimizeOrder: boolean;
  readonly spindleRpm: number;
  readonly plungeFeedMMPerMin: number;
}

export const CAM_DRILL_DEFAULTS: CamDrillInput = {
  presetId: 'flange-bcd-6',
  drillDiaMM: 6.5,
  holeDepthMM: 18,
  peckDepthMM: 4.5,
  optimizeOrder: true,
  spindleRpm: 3200,
  plungeFeedMMPerMin: 240,
};

export interface CamDrillEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly holeCount: number;
  readonly pecksPerHole: number;
  readonly cycleLabel: string;
  readonly rapidSavedPct: number;
  readonly toolpath: CamToolpath | null;
  readonly pathSvg: string;
  readonly gcodeLines: number;
  readonly gcodePreview: string;
  readonly gcodeFull: string;
}

export function evaluateCamDrillCycle(input: CamDrillInput): CamDrillEvalResult {
  const preset =
    DRILL_PATTERN_PRESETS.find((p) => p.id === input.presetId) ??
    DRILL_PATTERN_PRESETS[0];
  const dia = Math.max(1.5, Math.min(25, input.drillDiaMM));
  const depth = Math.max(2, Math.min(80, input.holeDepthMM));
  const peck = Math.max(0, Math.min(depth, input.peckDepthMM));
  const rpm = Math.max(400, Math.min(18_000, Math.round(input.spindleRpm)));
  const plunge = Math.max(30, Math.min(2000, input.plungeFeedMMPerMin));

  try {
    const tool = {
      number: 5,
      kind: 'drill' as const,
      diameterMM: dia,
      flutes: 2,
      fluteLengthMM: Math.max(24, depth + 10),
    };
    const cutParams = {
      spindleRpm: rpm,
      feedRateMMPerMin: plunge * 2,
      plungeRateMMPerMin: plunge,
      safeZMM: 12,
      retractZMM: 2,
      stepdownMM: peck > 0 ? peck : depth,
    };

    const rawPath = generateDrillToolpath(tool, cutParams, {
      holes: preset.holes,
      topZMM: 0,
      bottomZMM: -depth,
      peckDepthMM: peck > 0 ? peck : undefined,
      optimizeOrder: false,
    });
    const activePath = input.optimizeOrder
      ? generateDrillToolpath(tool, cutParams, {
          holes: preset.holes,
          topZMM: 0,
          bottomZMM: -depth,
          peckDepthMM: peck > 0 ? peck : undefined,
          optimizeOrder: true,
        })
      : rawPath;

    const rapidSavedPct =
      rawPath.stats.rapidLengthMM > 1e-6
        ? Math.max(
            0,
            ((rawPath.stats.rapidLengthMM - activePath.stats.rapidLengthMM) /
              rawPath.stats.rapidLengthMM) *
              100,
          )
        : 0;

    // Extract ordered hole visit coordinates from first rapid at each hole
    const visited: CamXY2D[] = [];
    for (const m of activePath.moves) {
      if (m.kind === 'plunge') {
        const last = visited[visited.length - 1];
        if (!last || Math.hypot(last[0] - m.x, last[1] - m.y) > 1e-4) {
          visited.push([m.x, m.y]);
        }
      }
    }

    const W = 320;
    const H = 152;
    let minX = -30;
    let maxX = 30;
    let minY = -30;
    let maxY = 30;
    for (const [x, y] of visited) {
      if (x - dia < minX) minX = x - dia;
      if (x + dia > maxX) maxX = x + dia;
      if (y - dia < minY) minY = y - dia;
      if (y + dia > maxY) maxY = y + dia;
    }
    const spanX = Math.max(10, maxX - minX);
    const spanY = Math.max(10, maxY - minY);
    const scale = Math.min(264 / spanX, 92 / spanY);
    const ox = (W - spanX * scale) * 0.5;
    const oy = 25 + (96 - spanY * scale) * 0.5;
    const mx = (x: number) => ox + (x - minX) * scale;
    const my = (y: number) => oy + (maxY - y) * scale;

    const rapidPoly = visited
      .map(([x, y]) => `${mx(x).toFixed(1)},${my(y).toFixed(1)}`)
      .join(' ');
    const holeDots = visited
      .map(
        ([x, y], i) =>
          `<circle cx="${mx(x).toFixed(1)}" cy="${my(y).toFixed(1)}" r="${Math.max(4, Math.min(10, dia * scale * 0.45)).toFixed(1)}" fill="#1e293b" stroke="#38bdf8" stroke-width="1.5"/>` +
          `<text x="${mx(x).toFixed(1)}" y="${(my(y) + 3).toFixed(1)}" fill="#f8fafc" font-family="monospace" font-size="7.5" text-anchor="middle">${i + 1}</text>`,
      )
      .join('');

    const pecksPerHole = peck > 0 ? Math.ceil(depth / peck) : 1;
    const cycleLabel = peck > 0 && pecksPerHole > 1 ? 'G83 PECK' : 'G81 DRILL';

    const pathSvg = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
      `<rect width="100%" height="100%" fill="#0f172a"/>`,
      `<text x="12" y="16" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">${cycleLabel} · ${visited.length} HOLES · Ø${dia.toFixed(1)} × ${depth.toFixed(0)} mm</text>`,
      `<polyline points="${rapidPoly}" fill="none" stroke="#f59e0b" stroke-width="1.3" stroke-dasharray="4,2"/>`,
      holeDots,
      `<text x="12" y="${H - 7}" fill="#94a3b8" font-family="monospace" font-size="8.5">Pecks ${pecksPerHole}/hole · Rapid ${activePath.stats.rapidLengthMM.toFixed(0)} mm (−${rapidSavedPct.toFixed(0)}%) · ${activePath.stats.estimatedTimeSec.toFixed(0)} s</text>`,
      `</svg>`,
    ].join('');

    const gcodeFull = emitGCode([activePath], {
      dialect: 'fanuc',
      programName: 'O3218',
    });
    const lines = gcodeFull.split('\n');

    return {
      valid: true,
      error: null,
      holeCount: visited.length,
      pecksPerHole,
      cycleLabel,
      rapidSavedPct,
      toolpath: activePath,
      pathSvg,
      gcodeLines: lines.length,
      gcodePreview: lines.slice(0, 12).join('\n'),
      gcodeFull,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      holeCount: 0,
      pecksPerHole: 0,
      cycleLabel: 'G81 DRILL',
      rapidSavedPct: 0,
      toolpath: null,
      pathSvg: '',
      gcodeLines: 0,
      gcodePreview: '',
      gcodeFull: '',
    };
  }
}
