import {
  autoRepairGraphDfm,
  brepMassProperties,
  checkCopilotGraphDfm,
  compileCopilotGraphToBrep,
  computeParameterImpact,
  renderCopilotFeatureDagSvg,
  runCopilot30PromptBenchmark,
  synthesizeParametricGraph,
  type Copilot30PromptBenchmarkReport,
  type CopilotBrepCompilationResult,
  type CopilotDfmViolation,
  type CopilotFeatureGraph,
  type CopilotRepairReport,
} from '@barocss/cad';
import type { StudioDoc } from '../doc/types';

export interface CopilotPromptPreset {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
}

export const COPILOT_PROMPT_PRESETS: readonly CopilotPromptPreset[] = [
  {
    id: 'flange-608',
    label: 'Flange + 608 Bearing',
    prompt: 'M6 볼트 4개 플랜지, 608 베어링 시트 Ø22 mm CNC 알루미늄',
  },
  {
    id: 'dfm-enclosure',
    label: 'Injection Enclosure (DFM Fix)',
    prompt: '80x50x25 mm ABS injection enclosure with 0.6 mm wall and 4 M1 holes',
  },
  {
    id: 'cnc-plate',
    label: '6-Bolt CNC Plate',
    prompt: '90x60x18 mm Al-6061 CNC mounting plate with 6x M5 holes and R2 mm fillet',
  },
  {
    id: 'oring-gland',
    label: 'O-Ring Seal Gland',
    prompt: 'Ø72x24 mm O-ring gland housing with Ø32 mm bore and 4x M4 bolts',
  },
];

export interface CopilotLiveEvaluation {
  readonly prompt: string;
  readonly autoFixed: boolean;
  readonly graph: CopilotFeatureGraph;
  readonly violations: readonly CopilotDfmViolation[];
  readonly repair: CopilotRepairReport;
  readonly compilation: CopilotBrepCompilationResult;
  readonly dagSvg: string;
  readonly impactedByWidth: readonly string[];
}

export function evaluateCopilotPromptLive(
  prompt: string,
  applyAutoDfmFix = true,
): CopilotLiveEvaluation {
  const rawGraph = synthesizeParametricGraph(prompt);
  const repair = autoRepairGraphDfm(rawGraph);
  const activeGraph = applyAutoDfmFix ? repair.repairedGraph : rawGraph;
  const activeViolations = checkCopilotGraphDfm(activeGraph);
  const repairedFeatureIds = applyAutoDfmFix
    ? repair.violationsBefore.map(v => v.featureId)
    : [];
  const compilation = compileCopilotGraphToBrep(activeGraph);
  const dagSvg = renderCopilotFeatureDagSvg(activeGraph, {
    violations: activeViolations,
    repairedFeatureIds,
    highlightedParam: 'W',
  });
  const impactedByWidth = computeParameterImpact(activeGraph, 'W');

  return {
    prompt,
    autoFixed: applyAutoDfmFix,
    graph: activeGraph,
    violations: activeViolations,
    repair,
    compilation,
    dagSvg,
    impactedByWidth,
  };
}

export function compileCopilotGraphToStudioDoc(
  graph: CopilotFeatureGraph,
  options: { readonly highlightedParam?: string; readonly repairedFeatureIds?: readonly string[] } = {},
): {
  readonly doc: StudioDoc;
  readonly compilation: CopilotBrepCompilationResult;
  readonly volumeMM3: number;
  readonly violations: readonly CopilotDfmViolation[];
  readonly dagSvg: string;
} {
  const violations = checkCopilotGraphDfm(graph);
  const compilation = compileCopilotGraphToBrep(graph);
  const volumeMM3 = Math.round(brepMassProperties(compilation.brep, 2.7).volume * 10) / 10;
  const dagSvg = renderCopilotFeatureDagSvg(graph, {
    violations,
    repairedFeatureIds: options.repairedFeatureIds ?? [],
    highlightedParam: options.highlightedParam ?? 'W',
  });
  const parameters: Record<string, number> = {};
  for (const p of graph.parameters) {
    if (Number.isFinite(p.valueMM)) parameters[p.name] = p.valueMM;
  }
  const doc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 1,
    units: 'mm',
    parameters,
    nodes: [
      {
        kind: 'base-feature',
        id: 'n0',
        name: `Copilot ${graph.family} (${graph.material.toUpperCase()})`,
        brep: compilation.brep,
        units: 'mm',
      },
    ],
    outputs: {
      copilotPart: { node: 0, side: 'solid' },
    },
  };
  return { doc, compilation, volumeMM3, violations, dagSvg };
}

export function buildCopilotStudioDoc(
  prompt: string,
  applyAutoDfmFix = true,
): StudioDoc {
  const live = evaluateCopilotPromptLive(prompt, applyAutoDfmFix);
  return compileCopilotGraphToStudioDoc(live.graph).doc;
}

export interface CopilotStressSuiteReport {
  readonly qualified: boolean;
  readonly benchmark: Copilot30PromptBenchmarkReport;
  readonly negativeControlsPassed: number;
  readonly negativeControlsTotal: number;
  readonly summary: string;
}

export function runAiCopilotStressSuite(): CopilotStressSuiteReport {
  const benchmark = runCopilot30PromptBenchmark();

  let negPassed = 0;
  const negTotal = 2;

  // Neg 1: Empty prompt refused
  try {
    synthesizeParametricGraph('   ');
  } catch {
    negPassed += 1;
  }

  // Neg 2: Non-positive dimension graph refused by B-Rep compiler
  try {
    const bad = synthesizeParametricGraph('60x40x20 mm plate');
    compileCopilotGraphToBrep({
      ...bad,
      parameters: bad.parameters.map(p => (p.name === 'W' ? { ...p, valueMM: -10 } : p)),
    });
  } catch {
    negPassed += 1;
  }

  const qualified = benchmark.qualified && negPassed === negTotal;
  return {
    qualified,
    benchmark,
    negativeControlsPassed: negPassed,
    negativeControlsTotal: negTotal,
    summary: `30-Prompt Benchmark: ${benchmark.firstPassBrepValidCount}/${benchmark.totalPrompts} valid B-Rep (${benchmark.firstPassBrepValidRatePct}% >=90%) · DFM auto-fix ${benchmark.dfmViolationsResolvedTotal}/${benchmark.dfmViolationsDetectedTotal} (${benchmark.dfmResolutionRatePct}% >=95%) · ${benchmark.standardLibraryMappedCount} std-lib parts · ${negPassed}/${negTotal} refusals`,
  };
}
