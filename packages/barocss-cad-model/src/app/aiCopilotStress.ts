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
import { emptyDoc, prefixDoc } from '../engine/doc';
import { evaluateDoc } from '../engine/evaluate';
import type { ModelNode, StudioDoc } from '../doc/types';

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

function buildNativeParametricCopilotDoc(graph: CopilotFeatureGraph): StudioDoc | null {
  const parameters: Record<string, number> = {};
  for (const p of graph.parameters) {
    if (Number.isFinite(p.valueMM)) parameters[p.name] = p.valueMM;
  }
  const hasW = typeof parameters.W === 'number' && parameters.W > 0;
  const hasH = typeof parameters.H === 'number' && parameters.H > 0;
  if (!hasW || !hasH) return null;

  const sketchNode = graph.features.find(f => f.kind === 'sketch');
  const isCircular = sketchNode?.params.profile === 'circle';
  const hasBore = typeof parameters.BORE_DIA === 'number' && parameters.BORE_DIA > 0;
  const hasHole = typeof parameters.HOLE_DIA === 'number' && parameters.HOLE_DIA > 0;
  const hasWall = typeof parameters.WALL === 'number' && parameters.WALL > 0;
  const hasShell = graph.features.some(f => f.kind === 'shell') && hasWall;
  const hasD = typeof parameters.D === 'number' && parameters.D > 0;

  const doc = emptyDoc();
  if (isCircular) {
    // Circular parts derive diameter directly from W; omit unused D so every exposed slider drives geometry.
    const activeParams = { ...parameters };
    delete activeParams.D;
    doc.parameters = activeParams;
  } else {
    doc.parameters = parameters;
  }
  const nodes: ModelNode[] = [];

  if (isCircular) {
    // Circular flange / bearing seat / gear blank / O-ring gland
    nodes.push({
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: { expr: 'W / 2' },
    });
    nodes.push({
      kind: 'extrude',
      sketch: 0,
      height: { parameter: 'H' },
    });
    let parentIdx = 1;
    if (hasBore) {
      nodes.push({
        kind: 'hole',
        parent: { node: parentIdx, side: 'solid' },
        center: [0, 0],
        radius: { expr: 'BORE_DIA / 2' },
      });
      parentIdx = nodes.length - 1;
    }
    if (hasHole) {
      const boltCoords: readonly [DimPair, DimPair][] = [
        [{ expr: 'W * 0.34' }, 0],
        [{ expr: '-W * 0.34' }, 0],
        [0, { expr: 'W * 0.34' }],
        [0, { expr: '-W * 0.34' }],
      ];
      for (const [cx, cy] of boltCoords) {
        nodes.push({
          kind: 'hole',
          parent: { node: parentIdx, side: 'solid' },
          center: [cx, cy],
          radius: { expr: 'HOLE_DIA / 2' },
        });
        parentIdx = nodes.length - 1;
      }
    }
  } else {
    // Rectangular CNC plate / bracket / shelled injection enclosure
    const dimD = hasD ? { parameter: 'D' } : { parameter: 'W' };
    nodes.push({
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [{ parameter: 'W' }, dimD],
    });
    nodes.push({
      kind: 'extrude',
      sketch: 0,
      height: { parameter: 'H' },
    });
    let parentIdx = 1;
    if (hasShell) {
      nodes.push({
        kind: 'shell',
        parent: { node: parentIdx, side: 'solid' },
        open: ['n1.top'],
        thickness: { parameter: 'WALL' },
      });
      parentIdx = nodes.length - 1;
    }
    if (hasBore && !hasShell) {
      nodes.push({
        kind: 'hole',
        parent: { node: parentIdx, side: 'solid' },
        center: [{ expr: 'W / 2' }, hasD ? { expr: 'D / 2' } : { expr: 'W / 2' }],
        radius: { expr: 'BORE_DIA / 2' },
      });
      parentIdx = nodes.length - 1;
    }
    if (hasHole && !hasShell) {
      const insetX = { expr: 'W * 0.14' };
      const farX = { expr: 'W * 0.86' };
      const insetY = hasD ? { expr: 'D * 0.16' } : { expr: 'W * 0.16' };
      const farY = hasD ? { expr: 'D * 0.84' } : { expr: 'W * 0.84' };
      for (const [cx, cy] of [
        [insetX, insetY],
        [farX, insetY],
        [insetX, farY],
        [farX, farY],
      ] as const) {
        nodes.push({
          kind: 'hole',
          parent: { node: parentIdx, side: 'solid' },
          center: [cx, cy],
          radius: { expr: 'HOLE_DIA / 2' },
        });
        parentIdx = nodes.length - 1;
      }
    }
  }

  doc.nodes = nodes;
  const finalized = prefixDoc(doc, nodes.length);
  const check = evaluateDoc(finalized, 1);
  return check.ok && check.bodies.length > 0 ? finalized : null;
}

type DimPair = number | { expr: string };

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
  const dagSvg = renderCopilotFeatureDagSvg(graph, {
    violations,
    repairedFeatureIds: options.repairedFeatureIds ?? [],
    highlightedParam: options.highlightedParam ?? 'W',
  });

  // Prefer native live-editable parametric feature tree so QuickParameterSliders & Specs
  // dynamically rebuild the real B-Rep on every parameter adjustment!
  const nativeDoc = buildNativeParametricCopilotDoc(graph);
  if (nativeDoc) {
    const evalRes = evaluateDoc(nativeDoc, 1);
    const nativeVol = evalRes.ok
      ? Math.round(evalRes.bodies.reduce((s, b) => s + (b.volume ?? 0), 0) * 10) / 10
      : Math.round(brepMassProperties(compilation.brep, 2.7).volume * 10) / 10;
    return { doc: nativeDoc, compilation, volumeMM3: nativeVol, violations, dagSvg };
  }

  const volumeMM3 = Math.round(brepMassProperties(compilation.brep, 2.7).volume * 10) / 10;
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
