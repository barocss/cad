import {
  computeCantileverAnalyticSummary,
  FEM_CANTILEVER_BENCHMARK_SPEC,
  runFemPatchTests,
  solveCantileverFem,
  type FemCantileverAnalyticSummary,
  type FemCantileverSolveResult,
  type FemGridKey,
  type FemPatchTestSummary,
} from '@barocss/cad-cae';

export const FEM_PATCH_GRID_OPTIONS: readonly {
  readonly value: FemGridKey;
  readonly label: string;
}[] = [
  { value: '8x1x2', label: 'Coarse 8×1×2' },
  { value: '16x2x4', label: 'Medium 16×2×4' },
];

export interface FemPatchTheoryInput {
  readonly gridKey: FemGridKey;
  readonly youngsModulusMPa: number;
  readonly poissonsRatio: number;
}

export const FEM_PATCH_THEORY_DEFAULTS: FemPatchTheoryInput = {
  gridKey: '8x1x2',
  youngsModulusMPa: 1.0,
  poissonsRatio: 0.3,
};

export interface FemPatchTheorySummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly analytic: FemCantileverAnalyticSummary | null;
  readonly patchTests: FemPatchTestSummary | null;
  readonly tet4: FemCantileverSolveResult | null;
  readonly hex8Q1: FemCantileverSolveResult | null;
  readonly hex8Qm6: FemCantileverSolveResult | null;
  readonly chartSvg: string;
}

function buildConvergenceSvg(
  tet4: FemCantileverSolveResult,
  hex8Q1: FemCantileverSolveResult,
  hex8Qm6: FemCantileverSolveResult,
  analytic: FemCantileverAnalyticSummary,
  patch: FemPatchTestSummary,
): string {
  const W = 280;
  const H = 124;
  const ebMM = Math.abs(analytic.tipDisplacementEB_M) * 1000;
  const bars: readonly { readonly label: string; readonly valMM: number; readonly errPct: number; readonly color: string }[] = [
    { label: 'EB Exact', valMM: ebMM, errPct: 0, color: '#94a3b8' },
    { label: 'H8-QM6', valMM: Math.abs(hex8Qm6.tipDisplacementY_MM), errPct: hex8Qm6.tipErrorVsEBRatio * 100, color: '#22c55e' },
    { label: 'H8-Q1', valMM: Math.abs(hex8Q1.tipDisplacementY_MM), errPct: hex8Q1.tipErrorVsEBRatio * 100, color: '#38bdf8' },
    { label: 'Tet4 CST', valMM: Math.abs(tet4.tipDisplacementY_MM), errPct: tet4.tipErrorVsEBRatio * 100, color: '#f59e0b' },
  ];
  const maxMM = Math.max(0.01, ...bars.map((b) => b.valMM));

  const barEls = bars
    .map((b, idx) => {
      const y = 24 + idx * 19;
      const bw = Math.max(8, (b.valMM / maxMM) * 140);
      const suffix = idx === 0 ? `${b.valMM.toFixed(2)}mm` : `${b.errPct.toFixed(1)}% err`;
      return [
        `<text x="10" y="${y + 9}" fill="#cbd5e1" font-family="monospace" font-size="7.5">${b.label}</text>`,
        `<rect x="64" y="${y}" width="${bw.toFixed(1)}" height="11" rx="2" fill="${b.color}" fill-opacity="0.82"/>`,
        `<text x="${(68 + bw).toFixed(1)}" y="${y + 9}" fill="#e2e8f0" font-family="monospace" font-size="7.2">${suffix}</text>`,
      ].join('');
    })
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.2" font-weight="700">3D SOLID FEM LOCKING &amp; PATCH TEST</text>`,
    barEls,
    `<text x="10" y="114" fill="${patch.allPassed ? '#22c55e' : '#ef4444'}" font-family="monospace" font-size="7.5">3D Patch: RB ${patch.rigidBodyPassed ? 'OK' : 'FAIL'} · Strain ${patch.constantStrainPassed ? 'OK' : 'FAIL'} · Bend ${patch.pureBendingPassed ? 'OK' : 'FAIL'}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateFemPatchTheoryPanel(
  input: FemPatchTheoryInput,
): FemPatchTheorySummary {
  try {
    const youngsModulusMPa = Math.max(0.1, Math.min(300000, input.youngsModulusMPa));
    const poissonsRatio = Math.max(0.05, Math.min(0.45, input.poissonsRatio));
    const spec = {
      ...FEM_CANTILEVER_BENCHMARK_SPEC,
      youngsModulusPa: youngsModulusMPa * 1e6,
      poissonsRatio,
    };

    const analytic = computeCantileverAnalyticSummary(spec);
    const patchTests = runFemPatchTests(spec);
    const customMaterial = { youngsModulusMPa, poissonsRatio };
    const tet4 = solveCantileverFem('tet4', input.gridKey, { spec, customMaterial });
    const hex8Q1 = solveCantileverFem('hex8-q1', input.gridKey, { spec, customMaterial });
    const hex8Qm6 = solveCantileverFem('hex8-qm6', input.gridKey, { spec, customMaterial });

    const chartSvg = buildConvergenceSvg(tet4, hex8Q1, hex8Qm6, analytic, patchTests);
    return {
      valid: true,
      analytic,
      patchTests,
      tet4,
      hex8Q1,
      hex8Qm6,
      chartSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      analytic: null,
      patchTests: null,
      tet4: null,
      hex8Q1: null,
      hex8Qm6: null,
      chartSvg: '',
    };
  }
}
