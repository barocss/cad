import {
  autoRepairGraphDfm,
  brepMassProperties,
  checkCopilotGraphDfm,
  computeParameterImpact,
  renderCopilotFeatureDagSvg,
  synthesizeParametricGraph,
  type Brep,
  type CopilotDfmViolation,
  type CopilotFeatureGraph,
  type CopilotRepairReport,
} from '@barocss/cad';
import { EXTENSION_KEYS, getExtension } from '../util/extensions';
import { emptyDoc, prefixDoc } from '../engine/doc';
import { evaluateDoc } from '../engine/evaluate';
import type { ModelNode, StudioDoc } from '../doc/types';


export interface CopilotBrepCompilationResult {
  readonly brep: Brep;
  readonly check: unknown;
  readonly recoveredGeometry: boolean;
  readonly recoveryNotes: readonly string[];
  readonly faceCount: number;
  readonly holeCountBuilt: number;
}

export interface Copilot30PromptBenchmarkReport {
  readonly totalPrompts: number;
  readonly firstPassBrepValidCount: number;
  readonly firstPassBrepValidRatePct: number;
  readonly dfmViolationsDetectedTotal: number;
  readonly dfmViolationsResolvedTotal: number;
  readonly dfmResolutionRatePct: number;
  readonly standardLibraryMappedCount: number;
  readonly qualified: boolean;
}

export interface AiDiffCopilotExtension {
  readonly compileCopilotGraphToBrep?: (graph: CopilotFeatureGraph) => CopilotBrepCompilationResult;
  readonly runCopilot30PromptBenchmark?: (prompts?: readonly string[]) => Copilot30PromptBenchmarkReport;
}

function requireAiDiffCopilotExtension(): Required<AiDiffCopilotExtension> {
  const ext = getExtension<AiDiffCopilotExtension>(EXTENSION_KEYS.aiDiff);
  if (!ext?.compileCopilotGraphToBrep || !ext?.runCopilot30PromptBenchmark) {
    throw new Error(
      `Extension "${EXTENSION_KEYS.aiDiff}" is not registered with AI Copilot B-Rep compiler methods. Call registerExtension("${EXTENSION_KEYS.aiDiff}", impl) first.`,
    );
  }
  return ext as Required<AiDiffCopilotExtension>;
}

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
  {
    id: 'l-bracket-90',
    label: '90° L-Bracket',
    prompt: '70x50x40 mm CNC aluminum 90° L-bracket with 6 mm wall and 4x M5 mounting holes',
  },
  {
    id: 'finned-heatsink',
    label: 'Finned Heatsink',
    prompt: '80x60x28 mm extruded aluminum finned thermal heatsink with 6 cooling fins',
  },
  {
    id: 'gear-blank',
    label: 'Gear Blank Hub',
    prompt: 'Ø84x20 mm CNC steel gear blank with Ø20 mm shaft bore and 4x M5 lightening holes',
  },
];

export interface CopilotFollowUpChange {
  readonly name: string;
  readonly from: number;
  readonly to: number;
}

export type CopilotFollowUpResult =
  | { readonly matched: false }
  | {
      readonly matched: true;
      readonly nextGraph: CopilotFeatureGraph;
      readonly changes: readonly CopilotFollowUpChange[];
    };

const METRIC_BOLT_CLEARANCE_MM: Readonly<Record<string, number>> = {
  m2: 2.4,
  m3: 3.4,
  m4: 4.5,
  m5: 5.5,
  m6: 6.6,
  m8: 9.0,
  m10: 11.0,
  m12: 13.5,
};

const NEW_PART_FAMILY_RE = /\b(l-?bracket|heatsink|heat\s*sink|gear\s*blank|enclosure|housing|gland|flange|bracket|plate)\b|(브래킷|방열판|히트싱크|기어|엔클로저|하우징|플랜지|플레이트)/i;
const FOLLOW_UP_ACTION_RE = /(수정|변경|바꿔|바꾸|키워|줄여|늘려|올려|내려|조절|조정|만들|해줘|change|set|update|adjust|make|increase|decrease|scale|grow|shrink|bigger|smaller|thicker|thinner|taller|shorter|wider|narrower)/i;

function roundParam(value: number): number {
  return Math.max(0.5, Math.round(value * 100) / 100);
}

interface ParamRule {
  readonly param: string;
  readonly keywords: RegExp;
}

const FOLLOW_UP_PARAM_RULES: readonly ParamRule[] = [
  { param: 'BORE_DIA', keywords: /(내경|보어|베어링|중앙\s*구멍|bore\s*(?:dia(?:meter)?)?|inner\s*dia(?:meter)?|\bid\b|bearing\s*(?:dia|bore)|BORE_DIA)/i },
  { param: 'HOLE_DIA', keywords: /(볼트\s*(?:구멍|홀|직경|지름)?|구멍|홀|bolt\s*(?:hole|dia(?:meter)?)?|mounting\s*hole|hole\s*(?:dia(?:meter)?)?|HOLE_DIA)/i },
  { param: 'WALL', keywords: /(벽\s*두께|벽|wall(?:\s*thick(?:ness)?)?|shell(?:\s*thick(?:ness)?)?|WALL)/i },
  { param: 'H', keywords: /(높이|두께|height|thick(?:ness)?|tall|\bH\b)/i },
  { param: 'W', keywords: /(외경|지름|직경|가로|너비|폭|outer\s*dia(?:meter)?|diameter|\bod\b|width|\bW\b)/i },
  { param: 'D', keywords: /(깊이|세로|길이|depth|length|\bD\b)/i },
];

function extractDirectiveValue(segment: string, currentValue: number): number | null {
  // 1) Relative percentage: +10%, -20%, 10% 키워/increase, 20% 줄여/decrease
  const pctSigned = segment.match(/([+-])\s*(\d+(?:\.\d+)?)\s*%/);
  if (pctSigned) {
    const sign = pctSigned[1] === '-' ? -1 : 1;
    const pct = Number(pctSigned[2]);
    if (Number.isFinite(pct)) return roundParam(currentValue * (1 + (sign * pct) / 100));
  }
  const pctWord = segment.match(/(\d+(?:\.\d+)?)\s*%/);
  if (pctWord) {
    const pct = Number(pctWord[1]);
    if (Number.isFinite(pct)) {
      const shrink = /(줄여|줄이|감소|작게|낮춰|내려|decrease|shrink|reduce|smaller|shorter|thinner|narrower|-)/i.test(segment);
      return roundParam(currentValue * (1 + (shrink ? -pct : pct) / 100));
    }
  }

  // 2) Relative mm delta: +5mm, -3mm
  const deltaSigned = segment.match(/([+-])\s*(\d+(?:\.\d+)?)\s*(?:mm)?\b/i);
  if (deltaSigned) {
    const sign = deltaSigned[1] === '-' ? -1 : 1;
    const delta = Number(deltaSigned[2]);
    if (Number.isFinite(delta)) return roundParam(currentValue + sign * delta);
  }

  // 3) ISO metric bolt size (M3..M12) when editing bolt/hole
  const metricMatch = segment.match(/\b(m(?:2|3|4|5|6|8|10|12))\b/i);
  if (metricMatch) {
    const mapped = METRIC_BOLT_CLEARANCE_MM[metricMatch[1].toLowerCase()];
    if (mapped) return mapped;
  }

  // 4) Absolute numeric target (optionally prefixed with Ø or followed by mm)
  const absMatch = segment.match(/(?:Ø|ø)?\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i);
  if (absMatch) {
    const num = Number(absMatch[1]);
    if (Number.isFinite(num) && num > 0) return roundParam(num);
  }
  return null;
}

/**
 * Parses natural-language Korean & English follow-up edits against an active CopilotFeatureGraph
 * without discarding untouched parameters or resetting the part family.
 */
export function applyCopilotFollowUpPrompt(
  graph: CopilotFeatureGraph,
  rawPrompt: string,
): CopilotFollowUpResult {
  const prompt = rawPrompt.trim();
  if (!prompt) return { matched: false };

  // Full dimension triplets like `80x50x25 mm` or explicit new part family keywords without follow-up verbs
  // signal a fresh part synthesis rather than an incremental edit.
  if (/\d+\s*[x×]\s*\d+\s*[x×]\s*\d+/i.test(prompt)) return { matched: false };
  if (NEW_PART_FAMILY_RE.test(prompt) && !FOLLOW_UP_ACTION_RE.test(prompt)) return { matched: false };

  const currentByName = new Map(graph.parameters.map(p => [p.name, p.valueMM]));
  const updates = new Map<string, number>();

  // Split multi-clause follow-up instructions on commas, "and", "그리고", or semicolons.
  const clauses = prompt
    .split(/[,;]+|\band\b|그리고|하고/i)
    .map(s => s.trim())
    .filter(Boolean);

  for (const clause of clauses) {
    // Check explicit `NAME = VALUE` or `NAME VALUE` assignments first (e.g. `H=25`, `W 90`)
    for (const p of graph.parameters) {
      const direct = clause.match(new RegExp(`\\b${p.name}\\s*(?:=|to|:)?\\s*([+-]?\\d+(?:\\.\\d+)?%?)`, 'i'));
      if (direct) {
        const val = extractDirectiveValue(direct[1], p.valueMM);
        if (val !== null) updates.set(p.name, val);
      }
    }

    for (const rule of FOLLOW_UP_PARAM_RULES) {
      if (!currentByName.has(rule.param)) continue;
      const kwMatch = clause.match(rule.keywords);
      if (!kwMatch || kwMatch.index === undefined) continue;
      // Extract the slice around/after the keyword so multiple clauses don't cross-contaminate numbers.
      const tail = clause.slice(kwMatch.index + kwMatch[0].length);
      const val = extractDirectiveValue(tail, currentByName.get(rule.param)!)
        ?? extractDirectiveValue(clause, currentByName.get(rule.param)!);
      if (val !== null) {
        updates.set(rule.param, val);
        break;
      }
    }
  }

  // Fallback: standalone global percentage scaling (e.g. "+10%", "-20%", "전체 15% 키워줘")
  if (updates.size === 0 && /%/.test(prompt)) {
    const scaleTargets = ['W', 'D', 'H'].filter(k => currentByName.has(k));
    for (const target of scaleTargets) {
      const cur = currentByName.get(target)!;
      const val = extractDirectiveValue(prompt, cur);
      if (val !== null && val !== cur) updates.set(target, val);
    }
  }

  if (updates.size === 0) return { matched: false };

  const changes: CopilotFollowUpChange[] = [];
  const nextParameters = graph.parameters.map(p => {
    const nextVal = updates.get(p.name);
    if (nextVal !== undefined && Math.abs(nextVal - p.valueMM) > 1e-6) {
      changes.push({ name: p.name, from: p.valueMM, to: nextVal });
      return { ...p, valueMM: nextVal };
    }
    return p;
  });

  if (changes.length === 0) return { matched: false };

  return {
    matched: true,
    nextGraph: {
      ...graph,
      parameters: nextParameters,
    },
    changes,
  };
}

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
  const { compileCopilotGraphToBrep } = requireAiDiffCopilotExtension();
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
  const promptLower = (graph.intent ?? '').toLowerCase();
  const isLBracket = /\bl-?bracket\b|90°\s*l-?bracket|l-?브래킷|ㄱ자/i.test(promptLower);
  const isHeatsink = /\bheatsink\b|heat\s*sink|방열판|히트싱크|cooling\s*fin/i.test(promptLower);
  const isCircular = !isLBracket && !isHeatsink && sketchNode?.params.profile === 'circle';
  const hasBore = typeof parameters.BORE_DIA === 'number' && parameters.BORE_DIA > 0;
  const hasHole = typeof parameters.HOLE_DIA === 'number' && parameters.HOLE_DIA > 0;
  const hasWall = typeof parameters.WALL === 'number' && parameters.WALL > 0;
  const hasShell = !isLBracket && !isHeatsink && graph.features.some(f => f.kind === 'shell') && hasWall;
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

  if (isLBracket) {
    // 90° CNC L-Bracket: base plate + vertical upright web united parametrically
    const wallVal = hasWall ? parameters.WALL : Math.max(4, Math.round(Math.min(parameters.W, parameters.H) * 0.14));
    if (!hasWall) doc.parameters = { ...doc.parameters, WALL: wallVal };
    const dimD = hasD ? { parameter: 'D' } : { parameter: 'W' };
    nodes.push({
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [{ parameter: 'W' }, dimD],
    });
    nodes.push({ kind: 'extrude', sketch: 0, height: { parameter: 'WALL' } });
    nodes.push({
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [{ parameter: 'WALL' }, dimD],
    });
    nodes.push({ kind: 'extrude', sketch: 2, height: { parameter: 'H' } });
    nodes.push({
      kind: 'union',
      left: { node: 1, side: 'solid' },
      right: { node: 3, side: 'solid' },
    });
    let parentIdx = 4;
    if (hasHole) {
      const y1 = hasD ? { expr: 'D * 0.25' } : { expr: 'W * 0.25' };
      const y2 = hasD ? { expr: 'D * 0.75' } : { expr: 'W * 0.75' };
      for (const cy of [y1, y2] as const) {
        nodes.push({
          kind: 'hole',
          parent: { node: parentIdx, side: 'solid' },
          center: [{ expr: 'W * 0.65' }, cy],
          radius: { expr: 'HOLE_DIA / 2' },
        });
        parentIdx = nodes.length - 1;
      }
    }
  } else if (isHeatsink) {
    // Finned thermal heatsink: spreader base plate + 6 cooling fins united parametrically
    const dimD = hasD ? { parameter: 'D' } : { parameter: 'W' };
    nodes.push({
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [{ parameter: 'W' }, dimD],
    });
    nodes.push({ kind: 'extrude', sketch: 0, height: { expr: 'H * 0.25' } });
    let parentIdx = 1;
    const finCount = 6;
    for (let i = 0; i < finCount; i++) {
      const frac0 = Number(((i + 0.15) / finCount).toFixed(4));
      const frac1 = Number(((i + 0.55) / finCount).toFixed(4));
      const skIdx = nodes.length;
      nodes.push({
        kind: 'sketch',
        profile: 'rectangle',
        min: [{ expr: `W * ${frac0}` }, 0],
        max: [{ expr: `W * ${frac1}` }, dimD],
      });
      const extIdx = nodes.length;
      nodes.push({ kind: 'extrude', sketch: skIdx, height: { parameter: 'H' } });
      nodes.push({
        kind: 'union',
        left: { node: parentIdx, side: 'solid' },
        right: { node: extIdx, side: 'solid' },
      });
      parentIdx = nodes.length - 1;
    }
  } else if (isCircular) {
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
  const { compileCopilotGraphToBrep } = requireAiDiffCopilotExtension();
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
  const { compileCopilotGraphToBrep, runCopilot30PromptBenchmark } = requireAiDiffCopilotExtension();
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
