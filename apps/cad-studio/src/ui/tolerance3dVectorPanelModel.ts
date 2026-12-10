import {
  analyzeKinematicChainStackUp3D,
  analyzeToleranceStackUp3D,
  type ChainLink3D,
  type ToleranceStackUpResult,
  type ToleranceVariable3D,
} from '@barocss/cad-cae';

export type Vector3dPresetId = 'robot-end-effector' | 'optical-mount' | 'gearbox-housing';

export interface Vector3dStackPreset {
  readonly id: Vector3dPresetId;
  readonly label: string;
  readonly description: string;
  readonly targetSpanMM: number;
  readonly specHalfBandMM: number;
  readonly linearTolMM: number;
  readonly angularTolDeg: number;
  readonly processCp: number;
}

export const VECTOR_3D_STACK_PRESETS: readonly Vector3dStackPreset[] = [
  {
    id: 'robot-end-effector',
    label: '3-Link Robot Wrist Chain',
    description: 'Base → Shoulder → Forearm → Tool TCP 3D kinematic chain',
    targetSpanMM: 185,
    specHalfBandMM: 0.45,
    linearTolMM: 0.06,
    angularTolDeg: 0.08,
    processCp: 1.33,
  },
  {
    id: 'optical-mount',
    label: 'Optical Mirror Gimbal Mount',
    description: 'Pedestal → Pitch Yoke → Mirror Cell focal-plane Z-error',
    targetSpanMM: 120,
    specHalfBandMM: 0.25,
    linearTolMM: 0.03,
    angularTolDeg: 0.04,
    processCp: 1.67,
  },
  {
    id: 'gearbox-housing',
    label: 'Gearbox Bearing Bore Center',
    description: 'Nonlinear 3D Pythagorean center-distance across X/Y/Z bores',
    targetSpanMM: 92,
    specHalfBandMM: 0.20,
    linearTolMM: 0.04,
    angularTolDeg: 0.05,
    processCp: 1.33,
  },
] as const;

export const VECTOR_3D_DEFAULTS: Readonly<Vector3dStackInput> = {
  presetId: 'robot-end-effector',
  linearTolMM: 0.06,
  angularTolDeg: 0.08,
  specHalfBandMM: 0.45,
  processCp: 1.33,
  samples: 2000,
};

export interface Vector3dStackInput {
  readonly presetId: Vector3dPresetId;
  readonly linearTolMM: number;
  readonly angularTolDeg: number;
  readonly specHalfBandMM: number;
  readonly processCp: number;
  readonly samples: number;
}

export interface Vector3dStackEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly result: ToleranceStackUpResult | null;
  readonly lsl: number;
  readonly usl: number;
  readonly yieldPct: number;
  readonly cpk: number;
  readonly chartSvg: string;
}

export function getVector3dPreset(id: Vector3dPresetId): Vector3dStackPreset {
  return (
    VECTOR_3D_STACK_PRESETS.find((p) => p.id === id) ??
    VECTOR_3D_STACK_PRESETS[0]
  );
}

function buildKinematicLinks(
  presetId: Vector3dPresetId,
  linTol: number,
  angRad: number,
  cp: number,
): readonly ChainLink3D[] {
  if (presetId === 'optical-mount') {
    return [
      {
        id: 'Pedestal',
        translation: [0, 0, 55],
        translationTol: { x: [linTol, linTol], z: [linTol, linTol] },
        rotationTolRad: { y: [angRad, angRad] },
        processCp: cp,
      },
      {
        id: 'PitchYoke',
        translation: [45, 0, 20],
        translationTol: { x: [linTol, linTol], z: [linTol, linTol] },
        rotationTolRad: { y: [angRad, angRad], z: [angRad, angRad] },
        processCp: cp,
      },
      {
        id: 'MirrorCell',
        translation: [55, 10, 0],
        translationTol: { x: [linTol, linTol], y: [linTol, linTol] },
        processCp: cp,
      },
    ];
  }
  return [
    {
      id: 'BaseFlange',
      translation: [40, 0, 25],
      translationTol: { x: [linTol, linTol], z: [linTol, linTol] },
      rotationTolRad: { y: [angRad, angRad], z: [angRad, angRad] },
      processCp: cp,
    },
    {
      id: 'Forearm',
      translation: [95, 15, 10],
      translationTol: { x: [linTol, linTol], y: [linTol, linTol] },
      rotationTolRad: { z: [angRad, angRad] },
      processCp: cp,
    },
    {
      id: 'WristTCP',
      translation: [50, -10, 0],
      translationTol: { x: [linTol, linTol], y: [linTol, linTol] },
      processCp: cp,
    },
  ];
}

function renderVector3dSvg(
  res: ToleranceStackUpResult,
  lsl: number,
  usl: number,
): string {
  const W = 330;
  const H = 158;
  const topH = 82;
  const x0 = 16;
  const x1 = W - 16;
  const plotW = x1 - x0;

  const bins = res.monteCarlo?.histogram ?? [];
  const maxFreq = bins.reduce((m, b) => Math.max(m, b.frequency), 1e-6);
  const vMin = Math.min(lsl, res.monteCarlo?.min ?? lsl);
  const vMax = Math.max(usl, res.monteCarlo?.max ?? usl);
  const span = Math.max(1e-6, vMax - vMin);
  const mapX = (v: number) => x0 + ((v - vMin) / span) * plotW;

  const bars = bins
    .map((b) => {
      const bx0 = mapX(b.min);
      const bx1 = mapX(b.max);
      const bw = Math.max(1.5, bx1 - bx0 - 1);
      const bh = (b.frequency / maxFreq) * 50;
      const mid = 0.5 * (b.min + b.max);
      const inSpec = mid >= lsl && mid <= usl;
      return `<rect x="${bx0.toFixed(1)}" y="${(topH - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="${inSpec ? '#38bdf8' : '#ef4444'}" opacity="0.85"/>`;
    })
    .join('');

  const topDrivers = res.contributors.slice(0, 3);
  const pareto = topDrivers
    .map((c, idx) => {
      const y = 104 + idx * 16;
      const pct = Math.min(100, Math.max(0, c.percentContribution));
      const barW = (pct / 100) * 145;
      return [
        `<text x="12" y="${y + 8}" fill="#cbd5e1" font-family="monospace" font-size="8">${c.id.slice(0, 14)}</text>`,
        `<rect x="116" y="${y + 1}" width="145" height="7" rx="2" fill="#1e293b"/>`,
        `<rect x="116" y="${y + 1}" width="${barW.toFixed(1)}" height="7" rx="2" fill="#60a5fa"/>`,
        `<text x="${W - 12}" y="${y + 8}" text-anchor="end" fill="#f8fafc" font-family="monospace" font-size="8">${pct.toFixed(1)}%</text>`,
      ].join('');
    })
    .join('');

  const lslX = mapX(lsl);
  const uslX = mapX(usl);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="15" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">3D JACOBIAN + MONTE CARLO (${res.monteCarlo?.sampleCount ?? 0} RUNS)</text>`,
    bars,
    `<line x1="${x0}" y1="${topH}" x2="${x1}" y2="${topH}" stroke="#475569" stroke-width="1"/>`,
    `<line x1="${lslX.toFixed(1)}" y1="24" x2="${lslX.toFixed(1)}" y2="${topH}" stroke="#f59e0b" stroke-width="1.2" stroke-dasharray="3,2"/>`,
    `<line x1="${uslX.toFixed(1)}" y1="24" x2="${uslX.toFixed(1)}" y2="${topH}" stroke="#f59e0b" stroke-width="1.2" stroke-dasharray="3,2"/>`,
    `<text x="${lslX.toFixed(1)}" y="92" text-anchor="middle" fill="#fbbf24" font-family="monospace" font-size="7.5">LSL</text>`,
    `<text x="${uslX.toFixed(1)}" y="92" text-anchor="middle" fill="#fbbf24" font-family="monospace" font-size="7.5">USL</text>`,
    pareto,
    `</svg>`,
  ].join('');
}

export function evaluateVector3dStack(
  input: Vector3dStackInput,
): Vector3dStackEvaluation {
  const linTol = Math.max(0.005, input.linearTolMM);
  const angRad = (Math.max(0.005, input.angularTolDeg) * Math.PI) / 180;
  const halfBand = Math.max(0.02, input.specHalfBandMM);
  const cp = Math.max(0.5, input.processCp);
  const samples = Math.min(5000, Math.max(200, Math.round(input.samples)));

  try {
    let result: ToleranceStackUpResult;
    let nominalVal = 0;

    if (input.presetId === 'gearbox-housing') {
      const vars: readonly ToleranceVariable3D[] = [
        { id: 'BoreX', name: 'Housing Bore X', nominal: 68.0, plusTol: linTol, minusTol: linTol, processCp: cp, gdtKind: 'position' },
        { id: 'BoreY', name: 'Housing Bore Y', nominal: 54.0, plusTol: linTol, minusTol: linTol, processCp: cp, gdtKind: 'position' },
        { id: 'ShimZ', name: 'Axial Shim Z', nominal: 29.0, plusTol: linTol * 1.4, minusTol: linTol * 1.4, processCp: cp, gdtKind: 'linear' },
        { id: 'TiltDeg', name: 'Cover Skew', nominal: 0, plusTol: angRad, minusTol: angRad, processCp: cp, gdtKind: 'angular' },
      ];
      const measure = (v: Readonly<Record<string, number>>) => {
        const x = v.BoreX + 18 * Math.sin(v.TiltDeg);
        const y = v.BoreY;
        const z = v.ShimZ * Math.cos(v.TiltDeg);
        return Math.hypot(x, y, z);
      };
      nominalVal = measure({ BoreX: 68, BoreY: 54, ShimZ: 29, TiltDeg: 0 });
      result = analyzeToleranceStackUp3D(vars, measure, {
        spec: { lsl: nominalVal - halfBand, usl: nominalVal + halfBand },
        samples,
        seed: 0x3239c0de,
        histogramBins: 18,
      });
    } else {
      const links = buildKinematicLinks(input.presetId, linTol, angRad, cp);
      const nomCheck = analyzeKinematicChainStackUp3D({ links }, { samples: 0 });
      nominalVal = nomCheck.nominal;
      result = analyzeKinematicChainStackUp3D(
        { links },
        {
          spec: { lsl: nominalVal - halfBand, usl: nominalVal + halfBand },
          samples,
          seed: 0x3239c0de,
          histogramBins: 18,
        },
      );
    }

    const lsl = nominalVal - halfBand;
    const usl = nominalVal + halfBand;
    const yieldPct = (result.monteCarlo?.empiricalYieldRate ?? 1) * 100;
    const cpk = result.rss.capability.cpk ?? 0;
    const chartSvg = renderVector3dSvg(result, lsl, usl);

    return {
      valid: true,
      error: null,
      result,
      lsl,
      usl,
      yieldPct,
      cpk,
      chartSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      result: null,
      lsl: 0,
      usl: 0,
      yieldPct: 0,
      cpk: 0,
      chartSvg: '',
    };
  }
}
