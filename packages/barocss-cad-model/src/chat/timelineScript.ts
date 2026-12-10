// Deterministic export and replay of a StudioDoc's parameters, sketches, features, materials, and assembly hierarchy.
import { commandById, type Values } from '../app/commands';
import { featureId } from '../doc/ids';
import { featureLabel } from '../doc/labels';
import { lookKey } from '../doc/lookKey';
import type { Mate } from '../doc/domainTypes';
import { emptyDoc, isSketchNode, type BodyLook, type ModelNode, type StudioDoc } from '../doc/types';
import { renameNode } from './features';
import { CHAT_COMMANDS } from './part/features';
import { parse, SCRIPT_VERSION } from './script';
import { dispatchTool, type ChatState, type Evaluate } from './tools';
import { canonical, revisionOf } from '../util/revision';
import { sha256Hex } from '../util/sha256';
import { refusal } from '../engine/refusal';

export const TIMELINE_SCRIPT_SCHEMA = 'barocss-cad-timeline-script' as const;

export type TimelineScriptFormat = 'json' | 'js' | 'cli';

export type TimelineStepPhase =
  | 'brief'
  | 'requirements'
  | 'parameters'
  | 'feature'
  | 'material'
  | 'appearance'
  | 'assembly';

export interface TimelineScriptStep {
  step: number;
  scope: string;
  phase: TimelineStepPhase;
  tool: string;
  args: Record<string, unknown>;
  label: string;
  command?: string;
  expectedFeatureId?: string;
  expectedPartId?: string;
}

export interface TimelineScriptMetadata {
  parameterCount: number;
  featureCount: number;
  sketchCount: number;
  instanceCount: number;
  mateCount: number;
  patternCount: number;
  assemblyCutCount: number;
  assemblyStepCount: number;
  stepCount: number;
}

export interface TimelineScriptDocument {
  schema: typeof TIMELINE_SCRIPT_SCHEMA;
  version: 1;
  format: 'barocss-cad-model';
  units: 'mm';
  sourceRevision: string;
  metadata: TimelineScriptMetadata;
  steps: TimelineScriptStep[];
}

export interface ExportTimelineScriptOptions {
  /** Output format (`json` structured timeline, `js` replayable script, or `cli` shell script). Default: `json`. */
  format?: TimelineScriptFormat;
  /** Prefer collapsing clean untouched command macros (such as `box` / `cylinder`) when AST equivalence holds. Default: `true`. */
  preferCommands?: boolean;
  /** Optional label or source file path shown in generated comments. */
  sourceFile?: string;
  /** Optional output `.bcad` path used in generated `cli` scripts (default: `rebuilt.bcad`). */
  outDocPath?: string;
  /** Include descriptive comments in `js`/`cli` output. Default: `true`. */
  includeComments?: boolean;
}

export interface ExportTimelineScriptResult {
  format: TimelineScriptFormat;
  script: TimelineScriptDocument;
  text: string;
  sha256: string;
  metadata: TimelineScriptMetadata;
}

export interface ReplayTimelineScriptOptions {
  /** Base document to start from (default: `emptyDoc()`). */
  baseDoc?: StudioDoc;
  /** Optional input format override; otherwise auto-detected (`json` vs `js`). */
  format?: 'json' | 'js';
}

export interface ReplayTimelineScriptResult {
  doc: StudioDoc;
  state: ChatState;
  stepsExecuted: number;
  partIdMap: Record<string, string>;
  featureIdMaps: Record<string, Record<string, string>>;
  revision: string;
}

const CHAT_COMMAND_SET = new Set<string>(CHAT_COMMANDS);

const round6 = (n: number): number => {
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
};

const roundTuple = (v: readonly number[]): number[] => v.map(x => round6(x));

/** Strips `id` and `made` so AST comparison reflects only geometry/parameter/extra state. */
function stripIdAndMade(node: ModelNode): Record<string, unknown> {
  const clone = structuredClone(node) as Record<string, unknown>;
  delete clone.id;
  delete clone.made;
  return clone;
}

function renameBodyKey(key: string, idMap: ReadonlyMap<string, string>): string {
  const renamed = key.replace(/\bn\d+\b/g, token => idMap.get(token) ?? token);
  if (renamed.startsWith('b')) {
    const rest = renamed.slice(1);
    const oldId = `n${rest}`;
    const mapped = idMap.get(oldId);
    if (mapped && mapped.startsWith('n')) return `b${mapped.slice(1)}`;
  }
  return renamed;
}

function sortedRecord<T>(rec: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(rec).sort()) {
    out[key] = structuredClone(rec[key]);
  }
  return out;
}

function buildFeatureIdMap(nodes: readonly ModelNode[]): Map<string, string> {
  const map = new Map<string, string>();
  for (let i = 0; i < nodes.length; i++) {
    map.set(featureId(nodes, i), `n${i}`);
  }
  return map;
}

/** Checks if a slice `[start .. start + span - 1]` is deterministically recreated by `run_command`. */
function tryCollapseCommandSlice(
  prefixNodes: readonly ModelNode[],
  parameters: Record<string, number>,
  slice: readonly ModelNode[],
  idMap: ReadonlyMap<string, string>,
): { command: string; values: Values } | null {
  if (!slice.length || slice.some(n => n.suppressed || n.held !== undefined || n.bought !== undefined || n.rematched || n.sigs)) {
    return null;
  }
  const tail = slice[slice.length - 1] as ModelNode & { made?: { command: string; values: Values; nodes?: number } };
  const made = tail.made;
  if (!made || typeof made.command !== 'string' || !CHAT_COMMAND_SET.has(made.command)) return null;
  const expectedSpan = made.nodes ?? 2;
  if (expectedSpan !== slice.length) return null;

  const cmd = commandById(made.command);
  if (!cmd?.build || cmd.onPick) return null;

  const baseDoc: StudioDoc = {
    ...emptyDoc(),
    parameters,
    nodes: prefixNodes.map(n => renameNode(structuredClone(n), id => idMap.get(id) ?? id)),
  };
  const ctx = { doc: baseDoc, bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  if (!cmd.available(ctx).ok) return null;

  const filteredValues: Values = {};
  for (const key of Object.keys(made.values ?? {}).sort()) {
    const val = (made.values as Record<string, unknown>)[key];
    if (val !== undefined && (typeof val === 'number' || typeof val === 'string')) {
      filteredValues[key] = val;
    }
  }

  let builtDoc: StudioDoc;
  try {
    builtDoc = cmd.build(ctx, filteredValues);
  } catch {
    return null;
  }

  const added = builtDoc.nodes.slice(prefixNodes.length);
  if (added.length !== slice.length) return null;

  const expectedSlice = slice.map(n => stripIdAndMade(renameNode(structuredClone(n), id => idMap.get(id) ?? id)));
  const actualSlice = added.map(n => stripIdAndMade(n));
  if (canonical(actualSlice) !== canonical(expectedSlice)) return null;

  return {
    command: made.command,
    values: filteredValues,
  };
}

function collectPartSteps(
  doc: StudioDoc,
  scope: string,
  preferCommands: boolean,
  steps: TimelineScriptStep[],
  nextStep: () => number,
): { featureCount: number; sketchCount: number; parameterCount: number } {
  const params = doc.parameters ?? {};
  const paramKeys = Object.keys(params).sort();
  if (paramKeys.length > 0) {
    const add: Record<string, number> = {};
    for (const k of paramKeys) add[k] = params[k];
    steps.push({
      step: nextStep(),
      scope,
      phase: 'parameters',
      tool: 'set_parameters',
      args: scope === 'base' ? { add } : { part: scope, add },
      label: `${scope}: set ${paramKeys.length} parameter${paramKeys.length === 1 ? '' : 's'}`,
    });
  }

  const nodes = doc.nodes ?? [];
  const idMap = buildFeatureIdMap(nodes);
  let sketchCount = 0;
  for (let i = 0; i < nodes.length; ) {
    if (isSketchNode(nodes[i])) sketchCount++;

    let collapsed: { span: number; command: string; values: Values; expectedId: string } | null = null;
    if (preferCommands) {
      const maxSpan = Math.min(12, nodes.length - i);
      for (let span = maxSpan; span >= 1; span--) {
        const slice = nodes.slice(i, i + span);
        const match = tryCollapseCommandSlice(nodes.slice(0, i), params, slice, idMap);
        if (match) {
          collapsed = {
            span,
            command: match.command,
            values: match.values,
            expectedId: featureId(nodes, i + span - 1),
          };
          break;
        }
      }
    }

    if (collapsed) {
      for (let s = 1; s < collapsed.span; s++) {
        if (isSketchNode(nodes[i + s])) sketchCount++;
      }
      steps.push({
        step: nextStep(),
        scope,
        phase: 'feature',
        tool: 'run_command',
        command: collapsed.command,
        args: {
          ...(scope === 'base' ? {} : { part: scope }),
          command: collapsed.command,
          values: collapsed.values,
        },
        label: `${scope}: ${collapsed.command}`,
        expectedFeatureId: collapsed.expectedId,
      });
      i += collapsed.span;
      continue;
    }

    const remapped = renameNode(structuredClone(nodes[i]), id => idMap.get(id) ?? id);
    const clean = stripIdAndMade(remapped);
    steps.push({
      step: nextStep(),
      scope,
      phase: 'feature',
      tool: 'add_features',
      args: {
        ...(scope === 'base' ? {} : { part: scope }),
        features: [clean],
      },
      label: `${scope}: ${featureLabel(nodes[i], i, nodes)}`,
      expectedFeatureId: featureId(nodes, i),
    });
    i += 1;
  }

  // Reapply body materials cleanly using active leaf output body keys mapped from look keys.
  if (doc.bodies) {
    const lookToOutputKeys = new Map<string, string[]>();
    for (const [outKey, outRef] of Object.entries(doc.outputs ?? {})) {
      const lk = renameBodyKey(lookKey(nodes, { key: outKey, ref: outRef }), idMap);
      const mappedOut = renameBodyKey(outKey, idMap);
      const list = lookToOutputKeys.get(lk) ?? [];
      list.push(mappedOut);
      lookToOutputKeys.set(lk, list);
    }
    for (const rawKey of Object.keys(doc.bodies).sort()) {
      const look = doc.bodies[rawKey] as BodyLook | undefined;
      if (!look?.material && !look?.color && look?.opacity === undefined && !look?.name) continue;
      const mappedLk = renameBodyKey(rawKey, idMap);
      const targets = lookToOutputKeys.get(mappedLk) ?? [mappedLk];
      const lookParts = [
        look.material,
        look.color,
        look.opacity !== undefined ? `opacity ${look.opacity}` : undefined,
        look.name ? `"${look.name}"` : undefined,
      ].filter(Boolean);
      steps.push({
        step: nextStep(),
        scope,
        phase: 'material',
        tool: 'set_material',
        args: {
          ...(scope === 'base' ? {} : { part: scope }),
          bodies: targets,
          ...(look.material ? { material: look.material } : {}),
          ...(look.color ? { color: look.color } : {}),
          ...(look.opacity !== undefined ? { opacity: look.opacity } : {}),
          ...(look.name ? { name: look.name } : {}),
        },
        label: `${scope}: set ${lookParts.join(' / ')} on ${targets.join(', ')}`,
      });
    }
  }

  return {
    featureCount: nodes.length,
    sketchCount,
    parameterCount: paramKeys.length,
  };
}

function mateArgsFromDoc(
  mate: Mate,
  baseIdMap: ReadonlyMap<string, string>,
  partFeatureMaps: ReadonlyMap<string, ReadonlyMap<string, string>>,
): { tool: 'lock_part' | 'add_mate'; args: Record<string, unknown> } {
  if (mate.kind === 'lock') {
    return {
      tool: 'lock_part',
      args: { part: mate.b.part, to: mate.a.part },
    };
  }
  const remapFace = (part: string, face: string): string => {
    const map = part === 'base' ? baseIdMap : partFeatureMaps.get(part);
    if (!map) return face;
    return face.replace(/\bn\d+\b/g, token => map.get(token) ?? token);
  };
  const aRef = {
    part: mate.a.part,
    face: remapFace(mate.a.part, mate.a.face),
    ...(mate.a.at ? { at: structuredClone(mate.a.at) } : {}),
  };
  const bRef = {
    part: mate.b.part,
    face: remapFace(mate.b.part, mate.b.face),
    ...(mate.b.at ? { at: structuredClone(mate.b.at) } : {}),
  };
  const extras: Record<string, unknown> = {};
  for (const k of MATE_OPTIONAL_KEYS) {
    const val = mate[k];
    if (val !== undefined) extras[k] = structuredClone(val);
  }
  return {
    tool: 'add_mate',
    args: { kind: mate.kind, a: aRef, b: bRef, ...extras },
  };
}

const MATE_OPTIONAL_KEYS = [
  'distance', 'angle', 'pathDistance', 'pathRatio', 'orientation', 'upVector',
  'ratio', 'teethA', 'teethB', 'reverse', 'pitchRadius', 'pitchMmPerRev',
  'hand', 'driveAngle', 'driveDistance', 'flip',
] as const;

/** Builds a deterministic `TimelineScriptDocument` describing how to recreate `doc` from scratch. */
export function buildTimelineScript(doc: StudioDoc, options: ExportTimelineScriptOptions = {}): TimelineScriptDocument {
  const preferCommands = options.preferCommands !== false;
  const steps: TimelineScriptStep[] = [];
  let seq = 1;
  const nextStep = () => seq++;

  const partFeatureMaps = new Map<string, Map<string, string>>();
  const baseIdMap = buildFeatureIdMap(doc.nodes ?? []);

  const baseStats = collectPartSteps(doc, 'base', preferCommands, steps, nextStep);
  let featureCount = baseStats.featureCount;
  let sketchCount = baseStats.sketchCount;
  let parameterCount = baseStats.parameterCount;

  // Requirements & Brief when authored on base part
  if (doc.requirements?.length) {
    steps.push({
      step: nextStep(),
      scope: 'base',
      phase: 'requirements',
      tool: 'set_requirements',
      args: { requirements: structuredClone(doc.requirements) },
      label: `base: set ${doc.requirements.length} requirement(s)`,
    });
  }

  // Assembly instances (excluding pattern-generated copies, which are regenerated by `pattern_part`)
  const authoredInstances = (doc.instances ?? []).filter(inst => !inst.pattern);
  for (const inst of authoredInstances) {
    partFeatureMaps.set(inst.id, buildFeatureIdMap(inst.doc.nodes ?? []));
    steps.push({
      step: nextStep(),
      scope: inst.id,
      phase: 'assembly',
      tool: 'add_part',
      args: {
        name: inst.name,
        position: roundTuple(inst.position),
        rotation: roundTuple(inst.rotation),
        ...(inst.grounded ? { grounded: true } : {}),
      },
      label: `assembly: add part "${inst.name}" (${inst.id})`,
      expectedPartId: inst.id,
    });

    const instStats = collectPartSteps(inst.doc, inst.id, preferCommands, steps, nextStep);
    featureCount += instStats.featureCount;
    sketchCount += instStats.sketchCount;
    parameterCount += instStats.parameterCount;

    const placeExtras: Record<string, unknown> = {};
    if (inst.hidden) placeExtras.hidden = true;
    if (inst.ghost) placeExtras.ghost = true;
    if (inst.opacity !== undefined) placeExtras.opacity = inst.opacity;
    if (inst.joints && Object.keys(inst.joints).length) placeExtras.joints = sortedRecord(inst.joints);
    if (inst.looks && Object.keys(inst.looks).length) {
      const fMap = partFeatureMaps.get(inst.id)!;
      const mappedLooks: Record<string, unknown> = {};
      for (const k of Object.keys(inst.looks).sort()) {
        mappedLooks[renameBodyKey(k, fMap)] = structuredClone(inst.looks[k]);
      }
      placeExtras.looks = mappedLooks;
    }
    if (Object.keys(placeExtras).length > 0) {
      steps.push({
        step: nextStep(),
        scope: inst.id,
        phase: 'appearance',
        tool: 'place_part',
        args: { part: inst.id, ...placeExtras },
        label: `assembly: configure part ${inst.id}`,
      });
    }
  }

  // Mates
  for (const mate of doc.mates ?? []) {
    const call = mateArgsFromDoc(mate, baseIdMap, partFeatureMaps);
    steps.push({
      step: nextStep(),
      scope: 'base',
      phase: 'assembly',
      tool: call.tool,
      args: call.args,
      label: `assembly: ${call.tool === 'lock_part' ? `lock ${mate.b.part} to ${mate.a.part}` : `${mate.kind} mate ${mate.b.part} -> ${mate.a.part}`}`,
    });
  }

  // Instance patterns
  for (const pat of doc.instancePatterns ?? []) {
    const patArgs: Record<string, unknown> = {
      seed: pat.seed,
      count: pat.count,
      ...(pat.skip?.length ? { skip: [...pat.skip] } : {}),
    };
    if (pat.kind === 'linear') {
      patArgs.kind = 'linear';
      patArgs.direction = roundTuple(pat.dir);
      patArgs.spacing = pat.spacing;
    } else {
      patArgs.kind = 'circular';
      patArgs.origin = roundTuple(pat.origin);
      patArgs.axis = roundTuple(pat.axis);
      patArgs.angle = pat.angle;
      if (pat.kind === 'circular-fixed') patArgs.orientation = 'keep';
    }
    steps.push({
      step: nextStep(),
      scope: 'base',
      phase: 'assembly',
      tool: 'pattern_part',
      args: patArgs,
      label: `assembly: pattern ${pat.seed} (${pat.kind}, count ${pat.count})`,
    });
  }

  // Assembly cuts
  for (const cut of doc.assemblyCuts ?? []) {
    steps.push({
      step: nextStep(),
      scope: 'base',
      phase: 'assembly',
      tool: 'cut_parts',
      args: {
        profile: structuredClone(cut.profile),
        at: roundTuple(cut.at),
        dir: roundTuple(cut.dir),
        depth: cut.depth,
        parts: [...cut.targets],
        ...(cut.name ? { name: cut.name } : {}),
      },
      label: `assembly: cut_parts${cut.name ? ` "${cut.name}"` : ''}`,
    });
  }

  // Assembly steps
  for (const astep of doc.assemblySteps ?? []) {
    steps.push({
      step: nextStep(),
      scope: 'base',
      phase: 'assembly',
      tool: 'add_assembly_step',
      args: {
        name: astep.name,
        parts: [...astep.add],
      },
      label: `assembly: step "${astep.name}"`,
    });
  }

  return {
    schema: TIMELINE_SCRIPT_SCHEMA,
    version: 1,
    format: 'barocss-cad-model',
    units: 'mm',
    sourceRevision: revisionOf(doc),
    metadata: {
      parameterCount,
      featureCount,
      sketchCount,
      instanceCount: authoredInstances.length,
      mateCount: (doc.mates ?? []).length,
      patternCount: (doc.instancePatterns ?? []).length,
      assemblyCutCount: (doc.assemblyCuts ?? []).length,
      assemblyStepCount: (doc.assemblySteps ?? []).length,
      stepCount: steps.length,
    },
    steps,
  };
}

function formatJsValue(value: unknown): string {
  return JSON.stringify(value);
}

function formatJsScript(script: TimelineScriptDocument, options: ExportTimelineScriptOptions): string {
  const lines: string[] = [];
  const includeComments = options.includeComments !== false;
  if (includeComments) {
    lines.push(`// ${SCRIPT_VERSION} — deterministic timeline export`);
    if (options.sourceFile) lines.push(`// source: ${options.sourceFile}`);
    lines.push(
      `// sourceRevision: ${script.sourceRevision} | parameters: ${script.metadata.parameterCount} | features: ${script.metadata.featureCount} | parts: ${script.metadata.instanceCount} | mates: ${script.metadata.mateCount}`,
    );
  }

  const partVars = new Map<string, string>();
  const featureVars = new Map<string, string>();
  const usedNames = new Set<string>();
  const claimVar = (preferred: string): string => {
    const clean = preferred.replace(/[^A-Za-z0-9_$]/g, '_');
    const base = /^[A-Za-z_$]/.test(clean) ? clean : `_${clean}`;
    let candidate = base;
    let suffix = 2;
    while (usedNames.has(candidate)) candidate = `${base}_${suffix++}`;
    usedNames.add(candidate);
    return candidate;
  };

  const formatPartExpr = (id: unknown): string => (
    typeof id === 'string' && partVars.has(id) ? partVars.get(id)! : formatJsValue(id)
  );

  const formatJsObjectWithPartRefs = (args: Record<string, unknown>, fieldsWithPartRefs: ReadonlySet<string>): string => {
    const entries = Object.entries(args).map(([k, v]) => {
      const safeKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
      if (fieldsWithPartRefs.has(k)) {
        if (Array.isArray(v)) return `${safeKey}: [${v.map(formatPartExpr).join(', ')}]`;
        return `${safeKey}: ${formatPartExpr(v)}`;
      }
      if ((k === 'a' || k === 'b') && v && typeof v === 'object' && !Array.isArray(v)) {
        const refObj = v as Record<string, unknown>;
        return `${safeKey}: ${formatJsObjectWithPartRefs(refObj, new Set(['part']))}`;
      }
      return `${safeKey}: ${formatJsValue(v)}`;
    });
    return `{ ${entries.join(', ')} }`;
  };

  const partRefFields = new Set(['part', 'to', 'seed', 'parts']);

  for (const step of script.steps) {
    if (step.tool === 'set_parameters') {
      lines.push(`set_parameters(${formatJsObjectWithPartRefs(step.args, partRefFields)});`);
      continue;
    }
    if (step.tool === 'run_command') {
      const fnName = String(step.args.command).replace(/-/g, '_');
      const values = step.args.values ?? {};
      const partRef = step.scope !== 'base' ? `, { part: ${formatPartExpr(step.scope)} }` : '';
      const callExpr = `${fnName}(${formatJsValue(values)}${partRef})`;
      if (step.expectedFeatureId && step.scope === 'base') {
        const varName = claimVar(`feat_${step.expectedFeatureId}`);
        featureVars.set(`${step.scope}:${step.expectedFeatureId}`, varName);
        lines.push(`const ${varName} = ${callExpr};`);
      } else {
        lines.push(`${callExpr};`);
      }
      continue;
    }
    if (step.tool === 'add_features') {
      const features = Array.isArray(step.args.features) ? step.args.features : [];
      for (const feat of features) {
        const partOpt = step.scope !== 'base' ? `, { part: ${formatPartExpr(step.scope)} }` : '';
        const callExpr = `feature(${formatJsValue(feat)}${partOpt})`;
        if (step.expectedFeatureId && step.scope === 'base') {
          const varName = claimVar(`feat_${step.expectedFeatureId}`);
          featureVars.set(`${step.scope}:${step.expectedFeatureId}`, varName);
          lines.push(`const ${varName} = ${callExpr};`);
        } else {
          lines.push(`${callExpr};`);
        }
      }
      continue;
    }
    if (step.tool === 'add_part') {
      const oldId = step.expectedPartId ?? step.scope;
      const varName = claimVar(`part_${oldId}`);
      partVars.set(oldId, varName);
      lines.push(`const ${varName} = add_part(${formatJsValue(step.args)});`);
      continue;
    }
    if (step.tool === 'set_requirements') {
      lines.push(`requirements(${formatJsValue(step.args.requirements)});`);
      continue;
    }
    if (
      step.tool === 'place_part' ||
      step.tool === 'add_mate' ||
      step.tool === 'lock_part' ||
      step.tool === 'pattern_part' ||
      step.tool === 'cut_parts' ||
      step.tool === 'add_assembly_step' ||
      step.tool === 'set_material'
    ) {
      lines.push(`${step.tool}(${formatJsObjectWithPartRefs(step.args, partRefFields)});`);
      continue;
    }
  }

  return `${lines.join('\n')}\n`;
}

function formatCliScript(script: TimelineScriptDocument, options: ExportTimelineScriptOptions): string {
  const outPath = options.outDocPath ?? 'rebuilt.bcad';
  const jsonPayload = JSON.stringify(script, null, 2);
  const lines = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    ...(options.includeComments !== false && options.sourceFile ? [`# Source: ${options.sourceFile}`] : []),
    `# Source revision: ${script.sourceRevision}`,
    `OUT_DOC="\${1:-${outPath}}"`,
    `barocss-cad run - -o "$OUT_DOC" <<'__BAROCSS_TIMELINE__'`,
    jsonPayload,
    '__BAROCSS_TIMELINE__',
  ];
  return `${lines.join('\n')}\n`;
}

/**
 * Deterministically exports a `StudioDoc`'s full parametric, feature, sketch, material, and assembly timeline
 * into `json`, `js`, or `cli` format so it can be replayed cleanly from scratch.
 */
export function exportTimelineScript(doc: StudioDoc, options: ExportTimelineScriptOptions = {}): ExportTimelineScriptResult {
  const format: TimelineScriptFormat = options.format ?? 'json';
  const script = buildTimelineScript(doc, options);
  let text: string;
  if (format === 'json') {
    text = `${JSON.stringify(script, null, 2)}\n`;
  } else if (format === 'js') {
    text = formatJsScript(script, options);
  } else if (format === 'cli') {
    text = formatCliScript(script, options);
  } else {
    throw refusal('VALUE', `Unsupported script export format "${String(format)}". Expected json, js, or cli.`);
  }
  return {
    format,
    script,
    text,
    sha256: sha256Hex(new TextEncoder().encode(text)),
    metadata: script.metadata,
  };
}

/** Replaces mapped old instance IDs recursively inside mate/pattern/cut/step/part tool arguments. */
function remapStepArgs(args: Record<string, unknown>, partIdMap: ReadonlyMap<string, string>): Record<string, unknown> {
  if (!partIdMap.size) return structuredClone(args);
  const remapPartId = (id: unknown): unknown => (typeof id === 'string' && partIdMap.has(id) ? partIdMap.get(id)! : id);
  const copy = structuredClone(args);
  if ('part' in copy) copy.part = remapPartId(copy.part);
  if ('to' in copy) copy.to = remapPartId(copy.to);
  if ('seed' in copy) copy.seed = remapPartId(copy.seed);
  if (Array.isArray(copy.parts)) copy.parts = copy.parts.map(remapPartId);
  for (const endKey of ['a', 'b'] as const) {
    const ref = copy[endKey];
    if (ref && typeof ref === 'object' && !Array.isArray(ref) && 'part' in ref) {
      (ref as Record<string, unknown>).part = remapPartId((ref as Record<string, unknown>).part);
    }
  }
  return copy;
}

/**
 * Replays either a structured `TimelineScriptDocument` (object or JSON string) or a `barocss-cad-script-v1`
 * JS replay script from `emptyDoc()` (or `options.baseDoc`) through `@barocss/cad-model` tools.
 */
export async function replayTimelineScript(
  input: TimelineScriptDocument | string,
  evaluate: Evaluate,
  options: ReplayTimelineScriptOptions = {},
): Promise<ReplayTimelineScriptResult> {
  const startDoc = options.baseDoc ? structuredClone(options.baseDoc) : emptyDoc();
  const initialEval = await evaluate(startDoc);
  let state: ChatState = {
    doc: startDoc,
    bodies: initialEval?.ok ? initialEval.bodies : [],
  };

  let parsedJsonScript: TimelineScriptDocument | null = null;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (options.format === 'json' || (!options.format && trimmed.startsWith('{'))) {
      let raw: unknown;
      try {
        raw = JSON.parse(trimmed);
      } catch (error) {
        if (options.format === 'json') {
          throw refusal('VALUE', `Invalid timeline JSON script: ${error instanceof Error ? error.message : String(error)}.`);
        }
        raw = null;
      }
      if (raw && typeof raw === 'object' && (raw as { schema?: unknown }).schema === TIMELINE_SCRIPT_SCHEMA) {
        parsedJsonScript = raw as TimelineScriptDocument;
      } else if (options.format === 'json') {
        throw refusal('VALUE', `Invalid timeline JSON script: expected schema "${TIMELINE_SCRIPT_SCHEMA}".`);
      }
    }
  } else if (input && typeof input === 'object' && input.schema === TIMELINE_SCRIPT_SCHEMA) {
    parsedJsonScript = input;
  } else {
    throw refusal('VALUE', `Invalid timeline script input.`);
  }

  if (parsedJsonScript) {
    if (parsedJsonScript.version !== 1 || !Array.isArray(parsedJsonScript.steps)) {
      throw refusal('VALUE', 'Unsupported timeline script version or malformed steps array.');
    }
    const partIdMap = new Map<string, string>();
    const featureIdMaps = new Map<string, Record<string, string>>();
    for (let i = 0; i < parsedJsonScript.steps.length; i++) {
      const step = parsedJsonScript.steps[i];
      if (!step || typeof step.tool !== 'string' || !step.args || typeof step.args !== 'object') {
        throw refusal('VALUE', `Timeline step ${i + 1} is missing tool or args.`);
      }
      const mappedArgs = remapStepArgs(step.args, partIdMap);
      const outcome = await dispatchTool(state, step.tool, mappedArgs, evaluate);
      if (outcome.isError) {
        let errText = outcome.content;
        try {
          const parsed = JSON.parse(outcome.content) as { error?: unknown };
          if (typeof parsed.error === 'string') errText = parsed.error;
        } catch {
          /* plain text */
        }
        throw refusal('VALUE', `Timeline step ${step.step ?? i + 1} (${step.tool}${step.label ? `: ${step.label}` : ''}) failed: ${errText}`, {
          step: step.step ?? i + 1,
          tool: step.tool,
        });
      }
      state = outcome.state;
      if (step.tool === 'add_part') {
        try {
          const payload = JSON.parse(outcome.content) as { part?: unknown };
          if (typeof payload.part === 'string' && step.expectedPartId) {
            partIdMap.set(step.expectedPartId, payload.part);
          }
        } catch {
          /* ignore */
        }
      }
      if (step.expectedFeatureId) {
        const targetScope = step.scope === 'base' ? 'base' : (partIdMap.get(step.scope) ?? step.scope);
        const nodes = targetScope === 'base'
          ? state.doc.nodes
          : (state.doc.instances?.find(inst => inst.id === targetScope)?.doc.nodes ?? []);
        if (nodes.length > 0) {
          const actualId = featureId(nodes, nodes.length - 1);
          const rec = featureIdMaps.get(targetScope) ?? {};
          rec[step.expectedFeatureId] = actualId;
          featureIdMaps.set(targetScope, rec);
        }
      }
    }
    return {
      doc: state.doc,
      state,
      stepsExecuted: parsedJsonScript.steps.length,
      partIdMap: Object.fromEntries(partIdMap),
      featureIdMaps: Object.fromEntries(featureIdMaps),
      revision: revisionOf(state.doc),
    };
  }

  // JS (`barocss-cad-script-v1`) replay path via `run_script` dispatcher
  const source = input as string;
  parse(source);
  const outcome = await dispatchTool(state, 'run_script', { source }, evaluate);
  if (outcome.isError) {
    let errText = outcome.content;
    try {
      const parsed = JSON.parse(outcome.content) as { error?: unknown };
      if (typeof parsed.error === 'string') errText = parsed.error;
    } catch {
      /* plain text */
    }
    throw refusal('VALUE', `Timeline JS script replay failed: ${errText}`);
  }
  const parsedReply = JSON.parse(outcome.content) as { calls?: unknown[] };
  return {
    doc: outcome.state.doc,
    state: outcome.state,
    stepsExecuted: Array.isArray(parsedReply.calls) ? parsedReply.calls.length : 0,
    partIdMap: {},
    featureIdMaps: {},
    revision: revisionOf(outcome.state.doc),
  };
}
