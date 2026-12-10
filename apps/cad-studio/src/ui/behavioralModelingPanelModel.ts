import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import {
  measureBehavioralMetric,
  runSensitivityStudy,
  solveParametricGoalSeek,
  type BehavioralMetricKind,
  type GoalSeekResult,
  type SensitivityStudyReport,
} from '@barocss/cad-model/engine';

export type BmxStandardMetricKind = Exclude<BehavioralMetricKind, 'custom'>;

export interface BmxMetricOption {
  readonly kind: BmxStandardMetricKind;
  readonly label: string;
  readonly unit: string;
}

export const BMX_METRIC_OPTIONS: readonly BmxMetricOption[] = [
  { kind: 'mass', label: 'Part Mass', unit: 'g' },
  { kind: 'volume', label: 'Volume', unit: 'mm³' },
  { kind: 'surfaceArea', label: 'Surface Area', unit: 'mm²' },
  { kind: 'bboxX', label: 'Length (X)', unit: 'mm' },
  { kind: 'bboxY', label: 'Width (Y)', unit: 'mm' },
  { kind: 'bboxZ', label: 'Height (Z)', unit: 'mm' },
  { kind: 'cgX', label: 'Center of Mass X', unit: 'mm' },
  { kind: 'cgY', label: 'Center of Mass Y', unit: 'mm' },
  { kind: 'cgZ', label: 'Center of Mass Z', unit: 'mm' },
  { kind: 'inertiaXX', label: 'Inertia Ixx', unit: 'g·mm²' },
  { kind: 'inertiaYY', label: 'Inertia Iyy', unit: 'g·mm²' },
  { kind: 'inertiaZZ', label: 'Inertia Izz', unit: 'g·mm²' },
] as const;

export const BMX_SWEEP_STEP_OPTIONS: readonly number[] = [5, 9, 15] as const;

const BMX_UNIT_BY_KIND: Readonly<Record<BmxStandardMetricKind, string>> = {
  mass: 'g',
  volume: 'mm³',
  surfaceArea: 'mm²',
  bboxX: 'mm',
  bboxY: 'mm',
  bboxZ: 'mm',
  cgX: 'mm',
  cgY: 'mm',
  cgZ: 'mm',
  inertiaXX: 'g·mm²',
  inertiaYY: 'g·mm²',
  inertiaZZ: 'g·mm²',
};

export function bmxMetricUnit(kind: BmxStandardMetricKind): string {
  return BMX_UNIT_BY_KIND[kind];
}

export function defaultParameterBounds(nominal: number): { readonly min: number; readonly max: number } {
  const abs = Math.max(Math.abs(nominal), 2);
  const min = Number(Math.max(1, nominal * 0.5).toFixed(2));
  const max = Number(Math.max(min + 2, nominal + abs * 0.75).toFixed(2));
  return { min, max };
}

/** Build a ready-to-solve parametric mounting plate when the current part has zero named parameters. */
export function buildBmxDemoDoc(): StudioDoc {
  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: {
      L: 80,
      W: 48,
      T: 10,
      R: 6,
    },
  };
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [{ parameter: 'L' }, { parameter: 'W' }],
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 0,
    height: { parameter: 'T' },
  });
  doc = withNode(doc, {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [40, 24],
    radius: { parameter: 'R' },
  });
  return doc;
}

/** Measure current value of a 3D behavioral metric on a StudioDoc. */
export function readCurrentBehavioralMetric(doc: StudioDoc, metricKind: BmxStandardMetricKind): number | null {
  const m = measureBehavioralMetric(doc, { kind: metricKind }, 6);
  return m.ok && Number.isFinite(m.value) ? m.value : null;
}

/** Solve for the exact parameter value that achieves a target 3D metric via live B-rep Brent solver. */
export function executeBmxGoalSeek(
  doc: StudioDoc,
  input: {
    readonly parameter: string;
    readonly min: number;
    readonly max: number;
    readonly metricKind: BmxStandardMetricKind;
    readonly target: number;
  },
): GoalSeekResult {
  if (!input.parameter) throw new Error('Select a parameter to solve.');
  if (!Number.isFinite(input.min) || !Number.isFinite(input.max) || input.max <= input.min) {
    throw new Error('Parameter search range must satisfy Min < Max.');
  }
  if (!Number.isFinite(input.target)) {
    throw new Error('Enter a finite target value.');
  }
  return solveParametricGoalSeek(doc, {
    parameter: input.parameter,
    min: input.min,
    max: input.max,
    metric: { kind: input.metricKind },
    target: input.target,
    tolerance: 1e-3,
    maxIterations: 32,
    quality: 6,
  });
}

/** Run a parametric sensitivity sweep across [min, max] and return trend + derivative statistics. */
export function executeBmxSensitivitySweep(
  doc: StudioDoc,
  input: {
    readonly parameter: string;
    readonly min: number;
    readonly max: number;
    readonly steps: number;
    readonly metricKind: BmxStandardMetricKind;
  },
): SensitivityStudyReport {
  if (!input.parameter) throw new Error('Select a parameter to sweep.');
  if (!Number.isFinite(input.min) || !Number.isFinite(input.max) || input.max <= input.min) {
    throw new Error('Sweep range must satisfy Min < Max.');
  }
  return runSensitivityStudy(doc, {
    parameter: input.parameter,
    min: input.min,
    max: input.max,
    steps: Math.max(3, Math.min(25, Math.round(input.steps))),
    metric: { kind: input.metricKind },
    quality: 6,
  });
}

/** Render a compact Cobalt-themed SVG polyline chart for sensitivity sweep samples. */
export function buildSensitivityChartSvg(
  report: SensitivityStudyReport,
  unit: string,
  targetValue?: number,
): string {
  const valid = report.samples.filter((s) => s.ok && s.metricValue !== null);
  const w = 260;
  const h = 112;
  const padL = 36;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  if (valid.length < 2) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><text x="${w / 2}" y="${h / 2}" text-anchor="middle" fill="#8fa3c0" font-size="11" font-family="ui-monospace,monospace">Insufficient valid samples</text></svg>`;
  }

  const xs = valid.map((s) => s.parameterValue);
  const ys = valid.map((s) => s.metricValue as number);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minYRaw = Math.min(...ys, ...(targetValue !== undefined && Number.isFinite(targetValue) ? [targetValue] : []));
  const maxYRaw = Math.max(...ys, ...(targetValue !== undefined && Number.isFinite(targetValue) ? [targetValue] : []));
  const spanX = Math.max(1e-9, maxX - minX);
  const spanY = Math.max(1e-6, maxYRaw - minYRaw);

  const px = (x: number) => padL + ((x - minX) / spanX) * plotW;
  const py = (y: number) => padT + (1 - (y - minYRaw) / spanY) * plotH;

  const polyline = valid.map((s) => `${px(s.parameterValue).toFixed(1)},${py(s.metricValue as number).toFixed(1)}`).join(' ');
  const dots = valid
    .map(
      (s) =>
        `<circle cx="${px(s.parameterValue).toFixed(1)}" cy="${py(s.metricValue as number).toFixed(1)}" r="2.4" fill="#3b82f6" />`,
    )
    .join('');

  const targetLine =
    targetValue !== undefined && Number.isFinite(targetValue)
      ? `<line x1="${padL}" y1="${py(targetValue).toFixed(1)}" x2="${w - padR}" y2="${py(targetValue).toFixed(1)}" stroke="#34d399" stroke-width="1" stroke-dasharray="3 2" />`
      : '';

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" rx="4" fill="#141820" />`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${h - padB}" stroke="#2d3646" stroke-width="1" />`,
    `<line x1="${padL}" y1="${h - padB}" x2="${w - padR}" y2="${h - padB}" stroke="#2d3646" stroke-width="1" />`,
    targetLine,
    `<polyline fill="none" stroke="#60a5fa" stroke-width="1.8" points="${polyline}" />`,
    dots,
    `<text x="${padL - 4}" y="${padT + 4}" text-anchor="end" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">${maxYRaw.toFixed(1)}</text>`,
    `<text x="${padL - 4}" y="${h - padB}" text-anchor="end" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">${minYRaw.toFixed(1)}</text>`,
    `<text x="${padL}" y="${h - 6}" text-anchor="start" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">${report.parameter}=${minX.toFixed(1)}</text>`,
    `<text x="${w - padR}" y="${h - 6}" text-anchor="end" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">${maxX.toFixed(1)} (${unit})</text>`,
    `</svg>`,
  ].join('');
}
