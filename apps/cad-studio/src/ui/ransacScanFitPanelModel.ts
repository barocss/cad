import {
  computeScanDeviationHeatmap,
  fitCylinderRansac,
  fitPlaneFromPointCloud,
  fitSphereFromPointCloud,
  type FittedCylinderPrimitive,
  type FittedPlanePrimitive,
  type FittedSpherePrimitive,
  type ScanDeviationHeatmap,
  type ScanPoint3,
} from '@barocss/cad-cae';

export type RansacPrimitiveKind = 'plane' | 'sphere' | 'cylinder';

export const RANSAC_PRIMITIVE_OPTIONS: readonly {
  readonly id: RansacPrimitiveKind;
  readonly label: string;
}[] = [
  { id: 'cylinder', label: 'Cylinder (RANSAC)' },
  { id: 'sphere', label: 'Sphere (Kasa LLS)' },
  { id: 'plane', label: 'Plane (Jacobi PCA)' },
] as const;

export interface RansacFitInput {
  readonly primitiveKind: RansacPrimitiveKind;
  readonly noiseMM: number;
  readonly outlierPct: number;
  readonly toleranceMM: number;
  readonly sampleCount: number;
}

export const RANSAC_FIT_DEFAULTS: Readonly<RansacFitInput> = {
  primitiveKind: 'cylinder',
  noiseMM: 0.04,
  outlierPct: 12,
  toleranceMM: 0.12,
  sampleCount: 160,
};

export interface RansacFitEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly primitiveKind: RansacPrimitiveKind;
  readonly plane: FittedPlanePrimitive | null;
  readonly sphere: FittedSpherePrimitive | null;
  readonly cylinder: FittedCylinderPrimitive | null;
  readonly heatmap: ScanDeviationHeatmap | null;
  readonly rmsErrorMM: number;
  readonly inTolerancePct: number;
  readonly summaryMetric: string;
  readonly heatmapSvg: string;
}

function deterministicRand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function synthesizeCloud(input: RansacFitInput): ScanPoint3[] {
  const rng = deterministicRand(0x3244a5a5);
  const n = Math.max(24, Math.min(400, Math.round(input.sampleCount)));
  const noise = Math.max(0.001, input.noiseMM);
  const outFrac = Math.max(0, Math.min(0.4, input.outlierPct / 100));
  const pts: ScanPoint3[] = [];

  for (let i = 0; i < n; i++) {
    const g = (rng() + rng() + rng() - 1.5) * 1.15 * noise;
    const isOutlier =
      input.primitiveKind === 'cylinder' && rng() < outFrac;
    const spike = isOutlier ? (rng() > 0.5 ? 1 : -1) * (1.8 + rng() * 2.5) : 0;

    if (input.primitiveKind === 'plane') {
      const x = (rng() - 0.5) * 80;
      const y = (rng() - 0.5) * 60;
      const z = 12 + 0.12 * x - 0.08 * y + g;
      pts.push([x, y, z]);
    } else if (input.primitiveKind === 'sphere') {
      const u = rng() * 2 * Math.PI;
      const cosPhi = 2 * rng() - 1;
      const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
      const r = 24.0 + g;
      pts.push([
        4 + r * sinPhi * Math.cos(u),
        -2 + r * sinPhi * Math.sin(u),
        10 + r * cosPhi,
      ]);
    } else {
      const th = (i / n) * 2 * Math.PI + (rng() - 0.5) * 0.05;
      const r = 18.0 + g + spike;
      const z = rng() * 45;
      pts.push([3 + r * Math.cos(th), -1.5 + r * Math.sin(th), z]);
    }
  }
  return pts;
}

function renderRansacSvg(
  kind: RansacPrimitiveKind,
  signedDists: readonly number[],
  tolMM: number,
  rmsMM: number,
  inTolPct: number,
): string {
  const W = 330;
  const H = 148;
  const x0 = 16;
  const x1 = W - 16;
  const yMid = 76;
  const plotW = x1 - x0;
  const maxD = Math.max(tolMM * 2.4, 0.25);

  const tolHalfPx = Math.min(36, (tolMM / maxD) * 44);
  const dots = signedDists
    .slice(0, 140)
    .map((d, idx) => {
      const cx = x0 + (idx / Math.max(1, Math.min(140, signedDists.length) - 1)) * plotW;
      const clamped = Math.max(-maxD, Math.min(maxD, d));
      const cy = yMid - (clamped / maxD) * 44;
      const absD = Math.abs(d);
      const col =
        absD <= tolMM
          ? '#22c55e'
          : absD <= tolMM * 2.2
            ? '#f59e0b'
            : '#ef4444';
      return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2" fill="${col}" opacity="0.88"/>`;
    })
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="${x0}" y="15" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">SCAN DEVIATION HEATMAP · ${kind.toUpperCase()}</text>`,
    // Tolerance band
    `<rect x="${x0}" y="${(yMid - tolHalfPx).toFixed(1)}" width="${plotW}" height="${(tolHalfPx * 2).toFixed(1)}" fill="#22c55e" opacity="0.12"/>`,
    `<line x1="${x0}" y1="${(yMid - tolHalfPx).toFixed(1)}" x2="${x1}" y2="${(yMid - tolHalfPx).toFixed(1)}" stroke="#22c55e" stroke-width="0.9" stroke-dasharray="3,2"/>`,
    `<line x1="${x0}" y1="${(yMid + tolHalfPx).toFixed(1)}" x2="${x1}" y2="${(yMid + tolHalfPx).toFixed(1)}" stroke="#22c55e" stroke-width="0.9" stroke-dasharray="3,2"/>`,
    `<line x1="${x0}" y1="${yMid}" x2="${x1}" y2="${yMid}" stroke="#475569" stroke-width="1"/>`,
    dots,
    `<text x="${x1}" y="${(yMid - tolHalfPx - 3).toFixed(1)}" text-anchor="end" fill="#4ade80" font-family="monospace" font-size="7.5">+${tolMM.toFixed(2)} mm</text>`,
    `<text x="${x1}" y="${(yMid + tolHalfPx + 9).toFixed(1)}" text-anchor="end" fill="#4ade80" font-family="monospace" font-size="7.5">-${tolMM.toFixed(2)} mm</text>`,
    `<text x="${x0}" y="${H - 6}" fill="#cbd5e1" font-family="monospace" font-size="8">RMS ${rmsMM.toFixed(4)} mm · In-Tol ${inTolPct.toFixed(1)}% · Green: Pass · Red: Outlier</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateRansacPrimitiveFit(
  input: RansacFitInput,
): RansacFitEvaluation {
  const tol = Math.max(0.01, input.toleranceMM);
  try {
    const pts = synthesizeCloud(input);
    if (input.primitiveKind === 'plane') {
      const plane = fitPlaneFromPointCloud(pts);
      const heatmap = computeScanDeviationHeatmap(pts, plane, tol);
      const inTolPct = heatmap.inToleranceRatio * 100;
      return {
        valid: true,
        error: null,
        primitiveKind: 'plane',
        plane,
        sphere: null,
        cylinder: null,
        heatmap,
        rmsErrorMM: plane.rmsErrorMM,
        inTolerancePct: inTolPct,
        summaryMetric: `n=(${plane.normal[0].toFixed(2)}, ${plane.normal[1].toFixed(2)}, ${plane.normal[2].toFixed(2)})`,
        heatmapSvg: renderRansacSvg(
          'plane',
          heatmap.signedDistancesMM,
          tol,
          plane.rmsErrorMM,
          inTolPct,
        ),
      };
    }

    if (input.primitiveKind === 'sphere') {
      const sphere = fitSphereFromPointCloud(pts);
      const heatmap = computeScanDeviationHeatmap(pts, sphere, tol);
      const inTolPct = heatmap.inToleranceRatio * 100;
      return {
        valid: true,
        error: null,
        primitiveKind: 'sphere',
        plane: null,
        sphere,
        cylinder: null,
        heatmap,
        rmsErrorMM: sphere.rmsErrorMM,
        inTolerancePct: inTolPct,
        summaryMetric: `R=${sphere.radiusMM.toFixed(3)} mm`,
        heatmapSvg: renderRansacSvg(
          'sphere',
          heatmap.signedDistancesMM,
          tol,
          sphere.rmsErrorMM,
          inTolPct,
        ),
      };
    }

    const cylinder = fitCylinderRansac(pts, tol);
    const signedDists = pts.map(
      (p) =>
        Math.hypot(p[0] - cylinder.centerXY[0], p[1] - cylinder.centerXY[1]) -
        cylinder.radiusMM,
    );
    const inTolCount = signedDists.filter((d) => Math.abs(d) <= tol).length;
    const inTolPct = (inTolCount / Math.max(1, pts.length)) * 100;
    return {
      valid: true,
      error: null,
      primitiveKind: 'cylinder',
      plane: null,
      sphere: null,
      cylinder,
      heatmap: null,
      rmsErrorMM: cylinder.rmsErrorMM,
      inTolerancePct: inTolPct,
      summaryMetric: `R=${cylinder.radiusMM.toFixed(3)} mm`,
      heatmapSvg: renderRansacSvg(
        'cylinder',
        signedDists,
        tol,
        cylinder.rmsErrorMM,
        inTolPct,
      ),
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      primitiveKind: input.primitiveKind,
      plane: null,
      sphere: null,
      cylinder: null,
      heatmap: null,
      rmsErrorMM: 0,
      inTolerancePct: 0,
      summaryMetric: '—',
      heatmapSvg: '',
    };
  }
}
