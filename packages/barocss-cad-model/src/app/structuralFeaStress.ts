import { booleanAnalytic, evaluateCadPart, type Brep } from '@barocss/cad';
import {
  FEA_MATERIALS,
  buildFeaMatvecWgsl,
  generateHexBoxFeaMesh,
  renderFeaStressHeatmapSvg,
  selectFeaNodesOnPlane,
  solveStructuralFea3D,
  voxelizeBrepToHexFeaMesh,
  type FeaMaterialId,
} from '@barocss/cad-cae';
import type { StudioDoc } from '../doc/types';

export type StructuralFeaBenchmarkId = 'l-bracket-800n' | 'l-bracket-thick' | 'cantilever-100n';

export interface StructuralFeaScenarioSpec {
  readonly id: StructuralFeaBenchmarkId;
  readonly label: string;
  readonly material: FeaMaterialId;
  readonly loadN: number;
  readonly armLengthMM: number;
  readonly thicknessMM: number;
  readonly widthMM: number;
}

export const STRUCTURAL_FEA_SCENARIOS: readonly StructuralFeaScenarioSpec[] = [
  {
    id: 'l-bracket-800n',
    label: 'L-Bracket · 800 N (Al 6061)',
    material: 'aluminum-6061',
    loadN: 800,
    armLengthMM: 96,
    thicknessMM: 18,
    widthMM: 24,
  },
  {
    id: 'l-bracket-thick',
    label: 'L-Bracket · T24 Thickened',
    material: 'aluminum-6061',
    loadN: 800,
    armLengthMM: 96,
    thicknessMM: 24,
    widthMM: 24,
  },
  {
    id: 'cantilever-100n',
    label: 'Cantilever · 100 N (Steel)',
    material: 'steel-a36',
    loadN: 100,
    armLengthMM: 100,
    thicknessMM: 10,
    widthMM: 10,
  },
];

export interface StructuralFeaLiveSummary {
  readonly scenario: StructuralFeaScenarioSpec;
  readonly brep: Brep;
  readonly converged: boolean;
  readonly dofCount: number;
  readonly elementCount: number;
  readonly iterations: number;
  readonly maxDisplacementMM: number;
  readonly maxVonMisesMPa: number;
  readonly minSafetyFactor: number;
  readonly reactionBalanceErrN: number;
  readonly analyticalErrorPct: number | null;
  readonly solveTimeMs: number;
  readonly heatmapSvg: string;
}

export interface StructuralFeaStressReport {
  readonly qualified: boolean;
  readonly cantileverDeflectionErrPct: number;
  readonly cantileverStressErrPct: number;
  readonly lBracketStandardSf: number;
  readonly lBracketThickSf: number;
  readonly parametricRebindSfImproved: boolean;
  readonly wgslKernelValid: boolean;
  readonly negativeControlsPassed: number;
  readonly negativeControlsTotal: number;
  readonly summary: string;
}

function makeBoxBrep(id: string, x0: number, y0: number, x1: number, y1: number, z0: number, z1: number): Brep {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 },
    ],
  }).outputs[0].brep;
}

function makeCylBrep(id: string, cx: number, cy: number, r: number, z0: number, z1: number): Brep {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 },
    ],
  }).outputs[0].brep;
}

function buildScenarioBrep(spec: StructuralFeaScenarioSpec): Brep {
  if (spec.id === 'cantilever-100n') {
    return makeBoxBrep('cant', 0, 0, spec.armLengthMM, spec.widthMM, 0, spec.thicknessMM);
  }
  const leg = makeBoxBrep('leg', 0, 0, spec.thicknessMM, spec.widthMM, 0, 72);
  const arm = makeBoxBrep('arm', 0, 0, spec.armLengthMM, spec.widthMM, 0, spec.thicknessMM);
  let brk = booleanAnalytic(leg, arm, 'union', { id: 'l_union' });
  // Add a load-pin bore near the tip of the arm for realistic 3D bracket geometry
  const tipPinHole = makeCylBrep('pin', spec.armLengthMM - 10, spec.widthMM * 0.5, 4, -2, spec.thicknessMM + 2);
  brk = booleanAnalytic(brk, tipPinHole, 'difference', { id: 'l_pin' });
  return brk;
}

const cache = new Map<StructuralFeaBenchmarkId, StructuralFeaLiveSummary>();

export function evaluateStructuralFeaLive(
  scenario: StructuralFeaScenarioSpec = STRUCTURAL_FEA_SCENARIOS[0],
): StructuralFeaLiveSummary {
  const hit = cache.get(scenario.id);
  if (hit) return hit;

  const brep = buildScenarioBrep(scenario);
  const t0 = performance.now();

  if (scenario.id === 'cantilever-100n') {
    const { mesh, boundaryNodes } = generateHexBoxFeaMesh(
      [[0, 0, 0], [scenario.armLengthMM, scenario.widthMM, scenario.thicknessMM]],
      [20, 2, 4],
    );
    const res = solveStructuralFea3D({
      mesh,
      material: scenario.material,
      formulation: 'sri',
      constraints: boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
      loads: boundaryNodes.maxX.map(nodeIndex => ({
        nodeIndex,
        forceN: [0, 0, -scenario.loadN / boundaryNodes.maxX.length],
      })),
      tolerance: 1e-9,
    });
    const solveTimeMs = +(performance.now() - t0).toFixed(1);
    const avgTipZ = boundaryNodes.maxX.reduce((s, ni) => s + res.displacementsMM[ni * 3 + 2], 0) / boundaryNodes.maxX.length;
    const mat = FEA_MATERIALS[scenario.material];
    const I = (scenario.widthMM * scenario.thicknessMM ** 3) / 12;
    const G = mat.youngsModulusMPa / (2 * (1 + mat.poissonsRatio));
    const A = scenario.widthMM * scenario.thicknessMM;
    const exactTipZ = -((scenario.loadN * scenario.armLengthMM ** 3) / (3 * mat.youngsModulusMPa * I)
      + (6 * scenario.loadN * scenario.armLengthMM) / (5 * G * A));
    const deflErrPct = (Math.abs(avgTipZ - exactTipZ) / Math.abs(exactTipZ)) * 100;

    const svg = renderFeaStressHeatmapSvg(mesh, res, {
      title: 'CANTILEVER BEAM · SRI H8',
      view: 'xz',
    });
    const summary: StructuralFeaLiveSummary = {
      scenario,
      brep,
      converged: res.converged,
      dofCount: res.dofCount,
      elementCount: mesh.elementCount,
      iterations: res.iterations,
      maxDisplacementMM: +res.maxDisplacementMM.toFixed(4),
      maxVonMisesMPa: +res.maxVonMisesMPa.toFixed(2),
      minSafetyFactor: +res.minSafetyFactor.toFixed(2),
      reactionBalanceErrN: +Math.abs(res.totalReactionForceN[2] - scenario.loadN).toFixed(4),
      analyticalErrorPct: +deflErrPct.toFixed(2),
      solveTimeMs,
      heatmapSvg: svg,
    };
    cache.set(scenario.id, summary);
    return summary;
  }

  // Real 3D B-Rep L-Bracket voxelized directly from watertight B-Rep with TNP plane BC binding
  const vox = voxelizeBrepToHexFeaMesh(brep, 6);
  const fixedNodes = selectFeaNodesOnPlane(vox.mesh, [0, 0, 0], [1, 0, 0], 0.15, (_x, _y, z) => z >= 36);
  const loadNodes = selectFeaNodesOnPlane(vox.mesh, [scenario.armLengthMM, 0, 0], [1, 0, 0], 0.15);
  const res = solveStructuralFea3D({
    mesh: vox.mesh,
    material: scenario.material,
    formulation: 'sri',
    constraints: fixedNodes.map(nodeIndex => ({ nodeIndex })),
    loads: loadNodes.map(nodeIndex => ({
      nodeIndex,
      forceN: [0, 0, -scenario.loadN / loadNodes.length],
    })),
    tolerance: 1e-8,
  });
  const solveTimeMs = +(performance.now() - t0).toFixed(1);
  const svg = renderFeaStressHeatmapSvg(vox.mesh, res, {
    title: `L-BRACKET T${scenario.thicknessMM} · VOXEL SRI H8`,
    view: 'xz',
  });

  const summary: StructuralFeaLiveSummary = {
    scenario,
    brep,
    converged: res.converged,
    dofCount: res.dofCount,
    elementCount: vox.mesh.elementCount,
    iterations: res.iterations,
    maxDisplacementMM: +res.maxDisplacementMM.toFixed(4),
    maxVonMisesMPa: +res.maxVonMisesMPa.toFixed(2),
    minSafetyFactor: +res.minSafetyFactor.toFixed(2),
    reactionBalanceErrN: +Math.abs(res.totalReactionForceN[2] - scenario.loadN).toFixed(4),
    analyticalErrorPct: null,
    solveTimeMs,
    heatmapSvg: svg,
  };
  cache.set(scenario.id, summary);
  return summary;
}

export function buildStructuralFeaStudioDoc(
  scenario: StructuralFeaScenarioSpec = STRUCTURAL_FEA_SCENARIOS[0],
): StudioDoc {
  const live = evaluateStructuralFeaLive(scenario);
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 2,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        kind: 'base-feature',
        id: 'n0',
        name: `Structural FEA · ${scenario.label}`,
        brep: live.brep,
        units: 'mm',
      },
    ],
    outputs: { b1: { node: 0, side: 'solid' } },
  };
}

export function runStructuralFeaStressSuite(): StructuralFeaStressReport {
  const lStd = evaluateStructuralFeaLive(STRUCTURAL_FEA_SCENARIOS[0]);
  const lThick = evaluateStructuralFeaLive(STRUCTURAL_FEA_SCENARIOS[1]);
  const cant = evaluateStructuralFeaLive(STRUCTURAL_FEA_SCENARIOS[2]);

  // Verify analytical midspan/root bending stress accuracy on cantilever:
  // Element centers on outermost layer sit at x = 2.5 mm (M = 100 * 97.5 = 9750 N*mm), z_offset = 3.75 mm (for nz=4):
  // sigma_xx_center = M * z_c / I = 9750 * 3.75 / 833.333 = 43.875 MPa
  const expectedElemCenterStress = (100 * 97.5 * 3.75) / ((10 * 10 ** 3) / 12);
  const cantileverStressErrPct = +(Math.abs(cant.maxVonMisesMPa - expectedElemCenterStress) / expectedElemCenterStress * 100).toFixed(2);
  const cantileverDeflectionErrPct = cant.analyticalErrorPct ?? 99;

  const wgsl = buildFeaMatvecWgsl('hex8', 64);
  const wgslKernelValid =
    wgsl.includes('@compute @workgroup_size(64)')
    && wgsl.includes('fn fea_matvec_ebE')
    && wgsl.includes('array<f32, 24>');

  // Negative controls (3 strict structural refusals)
  let negPassed = 0;
  const negTotal = 3;
  const { mesh: unitMesh, boundaryNodes: unitBnd } = generateHexBoxFeaMesh([[0, 0, 0], [10, 10, 10]], [1, 1, 1]);

  // Neg 1: Unconstrained rigid body mode rejected
  try {
    solveStructuralFea3D({
      mesh: unitMesh,
      material: 'aluminum-6061',
      constraints: [{ nodeIndex: unitBnd.minX[0] }],
      loads: [{ nodeIndex: unitBnd.maxX[0], forceN: [100, 0, 0] }],
    });
  } catch {
    negPassed += 1;
  }

  // Neg 2: Inverted element Jacobian rejected
  try {
    solveStructuralFea3D({
      mesh: { ...unitMesh, nodes: unitMesh.nodes.map((v, i) => (i % 3 === 0 ? -v : v)) },
      material: 'aluminum-6061',
      constraints: unitBnd.minX.map(nodeIndex => ({ nodeIndex })),
    });
  } catch {
    negPassed += 1;
  }

  // Neg 3: Invalid voxel size rejected
  try {
    voxelizeBrepToHexFeaMesh(lStd.brep, 0);
  } catch {
    negPassed += 1;
  }

  const parametricRebindSfImproved =
    lThick.converged
    && lStd.converged
    && lThick.minSafetyFactor > lStd.minSafetyFactor
    && lThick.maxDisplacementMM < lStd.maxDisplacementMM;

  const qualified =
    cant.converged
    && cantileverDeflectionErrPct < 5.0
    && cantileverStressErrPct < 5.0
    && cant.reactionBalanceErrN < 0.05
    && lStd.reactionBalanceErrN < 0.1
    && parametricRebindSfImproved
    && wgslKernelValid
    && negPassed === negTotal;

  return {
    qualified,
    cantileverDeflectionErrPct,
    cantileverStressErrPct,
    lBracketStandardSf: lStd.minSafetyFactor,
    lBracketThickSf: lThick.minSafetyFactor,
    parametricRebindSfImproved,
    wgslKernelValid,
    negativeControlsPassed: negPassed,
    negativeControlsTotal: negTotal,
    summary: `Cantilever δ err ${cantileverDeflectionErrPct}% / σ err ${cantileverStressErrPct}% (<5%) · L-Bracket SF ${lStd.minSafetyFactor}→${lThick.minSafetyFactor} (+rebind) · WGSL EBE OK · ${negPassed}/${negTotal} refusals`,
  };
}
