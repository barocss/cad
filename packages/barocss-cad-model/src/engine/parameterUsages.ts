import { dimParameterNames, isDimExpr, isDimObject, isValidDimExpr, renameDimParameter, resolveDim } from '../doc/dim';
import { usesOf } from '../doc/graph';
import { bodyKeyFor, featureId } from '../doc/ids';
import { featureLabel } from '../doc/labels';
import type { Mate, RobotSettings } from '../doc/domainTypes';
import type { AssemblyCut, InstancePattern, ModelNode, PartInstance, StudioDoc } from '../doc/types';
import { refusal } from './refusal';

export type ParameterReaderKind =
  | 'parameter'
  | 'sketch'
  | 'feature'
  | 'driven-dimension'
  | 'frame-section'
  | 'assembly'
  | 'joint';

export interface ParameterReader {
  readonly id: string;
  readonly kind: ParameterReaderKind;
  /** True when the reader directly references the parameter; false when routed through intermediate parameter(s). */
  readonly direct: boolean;
  /** Intermediate reading parameters between the queried parameter and this reader (empty for direct readers). */
  readonly via: readonly string[];
  readonly name: string;
  readonly label: string;
  readonly fields: readonly string[];
  readonly expression?: string;
  readonly nodeIndex?: number;
  readonly nodeId?: string;
  readonly bodyKey?: string;
  readonly affectedBodyKeys?: readonly string[];
  readonly instanceId?: string;
  readonly affectedInstanceIds?: readonly string[];
  readonly mateId?: string;
  readonly cutId?: string;
  readonly patternId?: string;
}

export interface ParameterUsageReport {
  readonly parameter: string;
  readonly direct: readonly ParameterReader[];
  readonly transitive: readonly ParameterReader[];
  /** All direct and transitive readers (`direct` followed by `transitive`). */
  readonly all: readonly ParameterReader[];
  /** Unique reading parameter names in breadth-first dependency order. */
  readonly readingParameters: readonly string[];
  /** Unique `doc.nodes` indices referenced directly or transitively. */
  readonly affectedNodeIndices: readonly number[];
  /** Unique affected body keys across all readers (including bodies built from reading sketches). */
  readonly affectedBodyKeys: readonly string[];
  /** Unique reading sketch node indices (`kind === 'sketch' | 'driven-sketch'`). */
  readonly affectedSketchIndices: readonly number[];
  /** Unique placed instance IDs affected across assembly/joint readers. */
  readonly affectedInstanceIds: readonly string[];
  /** True when a parameter-to-parameter dependency cycle reaches this parameter. */
  readonly hasCycle: boolean;
}

export type ParameterUsedByIndex = Readonly<Record<string, ParameterUsageReport>>;

export interface ParameterFilterMatch {
  readonly name: string;
  readonly matchedByName: boolean;
  readonly matchedByExpression: boolean;
  readonly matchedVia: readonly string[];
}

const SOLID_EXCLUSIONS = new Set<string>(['sketch', 'driven-sketch', 'skeleton', 'plane']);
const MATH_BUILTINS = new Set([
  'min', 'max', 'abs', 'sqrt', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2',
  'floor', 'ceil', 'round', 'pow', 'log', 'exp', 'pi', 'e', 'sign', 'hypot',
]);

/** Extract referenced parameter/identifier names from a formula expression string. */
export function expressionParameterNames(expr: string): string[] {
  if (typeof expr !== 'string' || !expr.trim()) return [];
  if (isValidDimExpr(expr)) return [...new Set(dimParameterNames({ expr }))];
  const found = new Set<string>();
  const re = /\b([A-Za-z_][A-Za-z0-9_]*)\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(expr)) !== null) {
    const token = m[1];
    if (!MATH_BUILTINS.has(token.toLowerCase())) found.add(token);
  }
  return [...found];
}

/** Rename or substitute a parameter inside a symbolic expression string cleanly. */
export function rewriteExpressionParameter(
  expr: string,
  from: string,
  to: string | number,
): { next: string | number; changed: boolean } {
  if (typeof expr !== 'string' || !expr.trim()) return { next: expr, changed: false };
  if (!expressionParameterNames(expr).includes(from)) return { next: expr, changed: false };
  const renamed = renameDimParameter({ expr }, from, to);
  if (typeof renamed === 'number') return { next: renamed, changed: true };
  if (isDimExpr(renamed)) return { next: renamed.expr, changed: renamed.expr !== expr };
  return { next: String(renamed), changed: true };
}

function resolveExpression(
  expr: string,
  scope: Readonly<Record<string, number>>,
  where: string,
): number {
  const trimmed = expr.trim();
  if (!trimmed || !isValidDimExpr(trimmed)) {
    throw refusal('VALUE', `${where} has invalid expression ${JSON.stringify(expr)}`);
  }
  for (const dep of dimParameterNames({ expr: trimmed })) {
    if (!Object.hasOwn(scope, dep)) {
      throw refusal('PARAMETER_UNKNOWN', `${where} references unknown parameter ${dep}`);
    }
  }
  const value = resolveDim({ expr: trimmed }, scope);
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw refusal('VALUE', `${where} expression ${JSON.stringify(expr)} did not evaluate to a finite number`);
  }
  return value;
}

/**
 * Evaluate `parameterExpressions` in topological order into finite numeric parameter values.
 * Throws `PARAMETER_CYCLE` on cycles, `PARAMETER_UNKNOWN` on missing references, and `VALUE` on non-finite/invalid math.
 */
export function evaluateParameterExpressions(
  baseParameters: Readonly<Record<string, number>>,
  parameterExpressions?: Readonly<Record<string, string>>,
  externalScope?: Readonly<Record<string, number>>,
): Record<string, number> {
  if (!parameterExpressions || !Object.keys(parameterExpressions).length) {
    return { ...baseParameters };
  }
  const exprEntries = Object.entries(parameterExpressions);
  const exprMap = new Map(exprEntries);
  const depsOf = new Map<string, string[]>();
  for (const [name, expr] of exprEntries) {
    if (typeof expr !== 'string' || !expr.trim() || !isValidDimExpr(expr.trim())) {
      throw refusal('VALUE', `Parameter ${name} has invalid expression ${JSON.stringify(expr)}`);
    }
    depsOf.set(name, dimParameterNames({ expr: expr.trim() }));
  }

  // Detect cycles and determine topological order across derived parameters.
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const order: string[] = [];
  const visit = (name: string): void => {
    const cur = state.get(name) ?? 0;
    if (cur === 2) return;
    if (cur === 1) {
      const idx = stack.indexOf(name);
      const cycle = [...stack.slice(idx >= 0 ? idx : 0), name];
      throw refusal('PARAMETER_CYCLE', `Circular parameter dependency detected: ${cycle.join(' -> ')}`);
    }
    state.set(name, 1);
    stack.push(name);
    for (const dep of depsOf.get(name) ?? []) {
      if (exprMap.has(dep)) visit(dep);
    }
    stack.pop();
    state.set(name, 2);
    order.push(name);
  };
  for (const [name] of exprEntries) visit(name);

  const out: Record<string, number> = { ...baseParameters };
  const scope: Record<string, number> = { ...(externalScope ?? {}), ...baseParameters };
  for (const name of order) {
    const val = resolveExpression(exprMap.get(name)!, scope, `parameter ${name}`);
    out[name] = val;
    scope[name] = val;
  }
  return out;
}

function applyExpressionMapToTarget<T extends Record<string, unknown>>(
  target: T,
  expressions: Readonly<Record<string, string>> | undefined,
  scope: Readonly<Record<string, number>>,
  label: string,
): T {
  if (!expressions || !Object.keys(expressions).length) return target;
  let next: Record<string, unknown> | null = null;
  for (const [field, expr] of Object.entries(expressions)) {
    const value = resolveExpression(expr, scope, `${label}.${field}`);
    const dotMatch = /^(position|rotation)(?:\[(\d)\]|(?:\.(\d)))$/.exec(field);
    if (dotMatch) {
      const vecKey = dotMatch[1];
      const idx = Number(dotMatch[2] ?? dotMatch[3]);
      const baseVec = (next?.[vecKey] ?? target[vecKey]) as number[] | undefined;
      if (Array.isArray(baseVec) && idx >= 0 && idx < baseVec.length && baseVec[idx] !== value) {
        const vecCopy = baseVec.slice();
        vecCopy[idx] = value;
        (next ??= { ...target })[vecKey] = vecCopy;
      }
      continue;
    }
    if (field.startsWith('profile.')) {
      const sub = field.slice('profile.'.length);
      const profile = (next?.profile ?? target.profile) as Record<string, unknown> | undefined;
      if (profile && typeof profile === 'object' && profile[sub] !== value) {
        (next ??= { ...target }).profile = { ...profile, [sub]: value };
      }
      continue;
    }
    if ((next ?? target)[field] !== value) {
      (next ??= { ...target })[field] = value;
    }
  }
  return (next ?? target) as T;
}

/**
 * Recompute all derived parameter expressions and downstream assembly/joint/mate/cut/pattern expressions.
 */
export function syncParameterDrivenExpressions(
  doc: StudioDoc,
  externalScope?: Readonly<Record<string, number>>,
): StudioDoc {
  const nextParameters = doc.parameterExpressions && Object.keys(doc.parameterExpressions).length
    ? evaluateParameterExpressions(doc.parameters, doc.parameterExpressions, externalScope)
    : doc.parameters;
  const scope: Record<string, number> = { ...(externalScope ?? {}), ...nextParameters };

  let nextInstances = doc.instances;
  if (doc.instances?.length) {
    let changed = false;
    const mapped = doc.instances.map(inst => {
      let updated = inst;
      if (inst.jointExpressions && Object.keys(inst.jointExpressions).length) {
        const joints: Record<string, number> = { ...(inst.joints ?? {}) };
        let jChanged = false;
        for (const [jName, expr] of Object.entries(inst.jointExpressions)) {
          const val = resolveExpression(expr, scope, `instance ${inst.id} joint ${jName}`);
          if (joints[jName] !== val) {
            joints[jName] = val;
            jChanged = true;
          }
        }
        if (jChanged) updated = { ...updated, joints };
      }
      if (inst.expressions) {
        updated = applyExpressionMapToTarget(updated as unknown as Record<string, unknown>, inst.expressions, scope, `instance ${inst.id}`) as unknown as PartInstance;
      }
      if (updated !== inst) changed = true;
      return updated;
    });
    if (changed) nextInstances = mapped;
  }

  let nextMates = doc.mates;
  if (doc.mates?.length) {
    let changed = false;
    const mapped = doc.mates.map(mate => {
      const updated = applyExpressionMapToTarget(mate as unknown as Record<string, unknown>, mate.expressions, scope, `mate ${mate.id}`) as unknown as Mate;
      if (updated !== mate) changed = true;
      return updated;
    });
    if (changed) nextMates = mapped;
  }

  let nextCuts = doc.assemblyCuts;
  if (doc.assemblyCuts?.length) {
    let changed = false;
    const mapped = doc.assemblyCuts.map(cut => {
      const updated = applyExpressionMapToTarget(cut as unknown as Record<string, unknown>, cut.expressions, scope, `assemblyCut ${cut.id}`) as unknown as AssemblyCut;
      if (updated !== cut) changed = true;
      return updated;
    });
    if (changed) nextCuts = mapped;
  }

  let nextPatterns = doc.instancePatterns;
  if (doc.instancePatterns?.length) {
    let changed = false;
    const mapped = doc.instancePatterns.map(pat => {
      const updated = applyExpressionMapToTarget(pat as unknown as Record<string, unknown>, pat.expressions, scope, `instancePattern ${pat.id}`) as unknown as InstancePattern;
      if (updated !== pat) changed = true;
      return updated;
    });
    if (changed) nextPatterns = mapped;
  }

  let nextRobot = doc.robot;
  if (doc.robot?.joints) {
    let rChanged = false;
    const joints = { ...doc.robot.joints };
    for (const [jName, cfg] of Object.entries(doc.robot.joints)) {
      if (!cfg.expressions) continue;
      const updated = applyExpressionMapToTarget(cfg as unknown as Record<string, unknown>, cfg.expressions, scope, `robot.joints.${jName}`);
      if (updated !== (cfg as unknown)) {
        joints[jName] = updated as unknown as NonNullable<RobotSettings['joints']>[string];
        rChanged = true;
      }
    }
    if (rChanged) nextRobot = { ...doc.robot, joints };
  }

  if (
    nextParameters === doc.parameters &&
    nextInstances === doc.instances &&
    nextMates === doc.mates &&
    nextCuts === doc.assemblyCuts &&
    nextPatterns === doc.instancePatterns &&
    nextRobot === doc.robot
  ) {
    return doc;
  }
  return {
    ...doc,
    parameters: nextParameters,
    ...(nextInstances !== undefined ? { instances: nextInstances } : {}),
    ...(nextMates !== undefined ? { mates: nextMates } : {}),
    ...(nextCuts !== undefined ? { assemblyCuts: nextCuts } : {}),
    ...(nextPatterns !== undefined ? { instancePatterns: nextPatterns } : {}),
    ...(nextRobot !== undefined ? { robot: nextRobot } : {}),
  };
}

interface DirectEdge {
  targetKey: string;
  kind: ParameterReaderKind;
  name: string;
  label: string;
  field: string;
  expression?: string;
  nodeIndex?: number;
  nodeId?: string;
  bodyKey?: string;
  affectedBodyKeys?: readonly string[];
  instanceId?: string;
  affectedInstanceIds?: readonly string[];
  mateId?: string;
  cutId?: string;
  patternId?: string;
}

function collectDimRefsFromObject(
  value: unknown,
  prefix: string,
  out: { dep: string; field: string; expression?: string }[],
): void {
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return;
  if (isDimObject(value)) {
    const field = prefix || 'value';
    const expression = isDimExpr(value) ? value.expr : undefined;
    for (const dep of dimParameterNames(value)) {
      out.push({ dep, field, ...(expression ? { expression } : {}) });
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const child = value[i];
      if (child && typeof child === 'object') {
        collectDimRefsFromObject(child, prefix ? `${prefix}[${i}]` : `[${i}]`, out);
      }
    }
    return;
  }
  if ((value as { kind?: unknown }).kind === 'mesh' || (value as { kind?: unknown }).kind === 'point-cloud') return;
  for (const [k, child] of Object.entries(value)) {
    if (k === 'id' || k === 'kind' || k === 'sigs' || k === 'rematched') continue;
    if (k === 'expressions' && child && typeof child === 'object' && !Array.isArray(child)) {
      for (const [dimKey, expr] of Object.entries(child as Record<string, unknown>)) {
        if (typeof expr !== 'string') continue;
        const field = prefix ? `${prefix}.${dimKey}` : dimKey;
        for (const dep of expressionParameterNames(expr)) {
          out.push({ dep, field, expression: expr });
        }
      }
      continue;
    }
    if (child && typeof child === 'object') {
      collectDimRefsFromObject(child, prefix ? `${prefix}.${k}` : k, out);
    }
  }
}

function computeNodeBodyMappings(doc: Pick<StudioDoc, 'nodes' | 'outputs'>): {
  outputsByNode: Map<number, string>;
  affectedBodiesByNode: Map<number, string[]>;
} {
  const nodes = doc.nodes ?? [];
  const outputsByNode = new Map<number, string>();
  const affectedBodiesByNode = new Map<number, string[]>();
  const bodySets = new Map<number, Set<string>>();

  const addBody = (nodeIdx: number, bodyKey: string) => {
    let set = bodySets.get(nodeIdx);
    if (!set) {
      set = new Set();
      bodySets.set(nodeIdx, set);
    }
    set.add(bodyKey);
  };

  const propagateUp = (startNode: number, bodyKey: string) => {
    const seen = new Set<number>();
    const stack = [startNode];
    while (stack.length) {
      const idx = stack.pop()!;
      if (seen.has(idx) || idx < 0 || idx >= nodes.length) continue;
      seen.add(idx);
      addBody(idx, bodyKey);
      for (const depIdx of usesOf(nodes[idx])) {
        if (!seen.has(depIdx)) stack.push(depIdx);
      }
    }
  };

  const outputEntries = Object.entries(doc.outputs ?? {});
  for (const [key, ref] of outputEntries) {
    if (!ref || !Number.isInteger(ref.node) || ref.node < 0 || ref.node >= nodes.length) continue;
    if (!outputsByNode.has(ref.node)) outputsByNode.set(ref.node, key);
    propagateUp(ref.node, key);
  }

  // Fallback for unevaluated unit-test documents without populated `doc.outputs`.
  if (!outputEntries.length && nodes.length) {
    const consumedBySolid = new Set<number>();
    for (let i = 0; i < nodes.length; i++) {
      if (SOLID_EXCLUSIONS.has(nodes[i].kind)) continue;
      for (const dep of usesOf(nodes[i])) {
        if (dep >= 0 && dep < nodes.length && !SOLID_EXCLUSIONS.has(nodes[dep].kind)) {
          consumedBySolid.add(dep);
        }
      }
    }
    for (let i = 0; i < nodes.length; i++) {
      if (SOLID_EXCLUSIONS.has(nodes[i].kind) || consumedBySolid.has(i)) continue;
      const bodyKey = bodyKeyFor(nodes, i);
      if (bodyKey) propagateUp(i, bodyKey);
    }
  }

  for (const [idx, set] of bodySets.entries()) {
    affectedBodiesByNode.set(idx, [...set]);
  }
  return { outputsByNode, affectedBodiesByNode };
}

function collectDirectEdges(doc: StudioDoc): {
  edgesByDep: Map<string, DirectEdge[]>;
  paramEdges: Map<string, string[]>;
  allKnownRoots: string[];
} {
  const edgesByDep = new Map<string, DirectEdge[]>();
  const paramEdges = new Map<string, string[]>();
  const pushEdge = (dep: string, edge: DirectEdge) => {
    let list = edgesByDep.get(dep);
    if (!list) {
      list = [];
      edgesByDep.set(dep, list);
    }
    list.push(edge);
    if (edge.kind === 'parameter') {
      let pList = paramEdges.get(dep);
      if (!pList) {
        pList = [];
        paramEdges.set(dep, pList);
      }
      if (!pList.includes(edge.name)) pList.push(edge.name);
    }
  };

  // 1. Reading parameters (`parameterExpressions` + any runtime DimObject in `parameters`).
  const seenParamPairs = new Set<string>();
  for (const [paramName, expr] of Object.entries(doc.parameterExpressions ?? {})) {
    if (typeof expr !== 'string' || !expr.trim()) continue;
    for (const dep of expressionParameterNames(expr)) {
      const key = `${dep}->${paramName}`;
      if (seenParamPairs.has(key)) continue;
      seenParamPairs.add(key);
      pushEdge(dep, {
        targetKey: `param:${paramName}`,
        kind: 'parameter',
        name: paramName,
        label: paramName,
        field: `parameterExpressions.${paramName}`,
        expression: expr,
      });
    }
  }
  for (const [paramName, value] of Object.entries(doc.parameters ?? {})) {
    if (!isDimObject(value)) continue;
    const expr = isDimExpr(value) ? value.expr : undefined;
    for (const dep of dimParameterNames(value)) {
      const key = `${dep}->${paramName}`;
      if (seenParamPairs.has(key)) continue;
      seenParamPairs.add(key);
      pushEdge(dep, {
        targetKey: `param:${paramName}`,
        kind: 'parameter',
        name: paramName,
        label: paramName,
        field: `parameters.${paramName}`,
        ...(expr ? { expression: expr } : {}),
      });
    }
  }

  // 2. Sketches & Feature nodes (`doc.nodes`).
  const { outputsByNode, affectedBodiesByNode } = computeNodeBodyMappings(doc);
  const nodes = doc.nodes ?? [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const refs: { dep: string; field: string; expression?: string }[] = [];
    collectDimRefsFromObject(node, '', refs);
    const exprMap = (node as { expressions?: Record<string, string> }).expressions;
    if (exprMap && typeof exprMap === 'object') {
      for (const [field, expr] of Object.entries(exprMap)) {
        if (typeof expr !== 'string') continue;
        for (const dep of expressionParameterNames(expr)) {
          refs.push({ dep, field, expression: expr });
        }
      }
    }
    if (!refs.length) continue;
    const isSketch = node.kind === 'sketch' || node.kind === 'driven-sketch';
    const kind: ParameterReaderKind = isSketch ? 'sketch' : 'feature';
    const nodeId = featureId(nodes, i);
    const label = featureLabel(node, i, nodes);
    const bodyKey = outputsByNode.get(i) ?? (!SOLID_EXCLUSIONS.has(node.kind) ? bodyKeyFor(nodes, i) : undefined);
    const affectedBodyKeys = affectedBodiesByNode.get(i);
    for (const r of refs) {
      pushEdge(r.dep, {
        targetKey: `node:${i}`,
        kind,
        name: label,
        label,
        field: r.field,
        ...(r.expression ? { expression: r.expression } : {}),
        nodeIndex: i,
        nodeId,
        ...(bodyKey ? { bodyKey } : {}),
        ...(affectedBodyKeys?.length ? { affectedBodyKeys } : {}),
      });
    }
  }

  // 3. Frame sections library.
  for (const row of doc.frames?.sections ?? []) {
    const refs: { dep: string; field: string; expression?: string }[] = [];
    collectDimRefsFromObject(row, '', refs);
    if (!refs.length) continue;
    const label = (row.section as { name?: string })?.name || row.section?.kind || row.id;
    for (const r of refs) {
      pushEdge(r.dep, {
        targetKey: `frame-section:${row.id}`,
        kind: 'frame-section',
        name: row.id,
        label: `Section ${label}`,
        field: r.field,
        ...(r.expression ? { expression: r.expression } : {}),
      });
    }
  }

  // 4. Placed instances & joints.
  for (const inst of doc.instances ?? []) {
    const jointRefs: { joint: string; dep: string; expression?: string }[] = [];
    for (const [jName, expr] of Object.entries(inst.jointExpressions ?? {})) {
      if (typeof expr !== 'string') continue;
      for (const dep of expressionParameterNames(expr)) {
        jointRefs.push({ joint: jName, dep, expression: expr });
      }
    }
    for (const [jName, val] of Object.entries(inst.joints ?? {})) {
      if (!isDimObject(val)) continue;
      const expression = isDimExpr(val) ? val.expr : undefined;
      for (const dep of dimParameterNames(val)) {
        jointRefs.push({ joint: jName, dep, ...(expression ? { expression } : {}) });
      }
    }
    for (const r of jointRefs) {
      pushEdge(r.dep, {
        targetKey: `joint:${inst.id}:${r.joint}`,
        kind: 'joint',
        name: `${inst.name}.${r.joint}`,
        label: `${inst.name} · ${r.joint}`,
        field: `joints.${r.joint}`,
        ...(r.expression ? { expression: r.expression } : {}),
        instanceId: inst.id,
        affectedInstanceIds: [inst.id],
      });
    }

    const instRefs: { dep: string; field: string; expression?: string }[] = [];
    for (const [field, expr] of Object.entries(inst.expressions ?? {})) {
      if (typeof expr !== 'string') continue;
      for (const dep of expressionParameterNames(expr)) {
        instRefs.push({ dep, field, expression: expr });
      }
    }
    collectDimRefsFromObject({ position: inst.position, rotation: inst.rotation }, '', instRefs);
    for (const r of instRefs) {
      pushEdge(r.dep, {
        targetKey: `instance:${inst.id}`,
        kind: 'assembly',
        name: inst.name,
        label: `Instance ${inst.name}`,
        field: r.field,
        ...(r.expression ? { expression: r.expression } : {}),
        instanceId: inst.id,
        affectedInstanceIds: [inst.id],
      });
    }
  }

  // 5. Mates (`doc.mates`).
  for (const mate of doc.mates ?? []) {
    const refs: { dep: string; field: string; expression?: string }[] = [];
    for (const [field, expr] of Object.entries(mate.expressions ?? {})) {
      if (typeof expr !== 'string') continue;
      for (const dep of expressionParameterNames(expr)) {
        refs.push({ dep, field, expression: expr });
      }
    }
    collectDimRefsFromObject(mate, '', refs);
    if (!refs.length) continue;
    const instances = [mate.a?.part, mate.b?.part].filter((p): p is string => typeof p === 'string' && p.length > 0 && p !== 'ground');
    const uniqueInstances = [...new Set(instances)];
    for (const r of refs) {
      pushEdge(r.dep, {
        targetKey: `mate:${mate.id}`,
        kind: 'assembly',
        name: mate.id,
        label: `Mate ${mate.kind} (${mate.id})`,
        field: r.field,
        ...(r.expression ? { expression: r.expression } : {}),
        mateId: mate.id,
        ...(uniqueInstances.length === 1 ? { instanceId: uniqueInstances[0] } : {}),
        ...(uniqueInstances.length ? { affectedInstanceIds: uniqueInstances } : {}),
      });
    }
  }

  // 6. Assembly cuts & patterns (`doc.assemblyCuts`, `doc.instancePatterns`).
  for (const cut of doc.assemblyCuts ?? []) {
    const refs: { dep: string; field: string; expression?: string }[] = [];
    for (const [field, expr] of Object.entries(cut.expressions ?? {})) {
      if (typeof expr !== 'string') continue;
      for (const dep of expressionParameterNames(expr)) {
        refs.push({ dep, field, expression: expr });
      }
    }
    collectDimRefsFromObject(cut, '', refs);
    for (const r of refs) {
      pushEdge(r.dep, {
        targetKey: `cut:${cut.id}`,
        kind: 'assembly',
        name: cut.name || cut.id,
        label: cut.name || `Assembly Cut (${cut.id})`,
        field: r.field,
        ...(r.expression ? { expression: r.expression } : {}),
        cutId: cut.id,
        ...(cut.targets.length ? { affectedInstanceIds: [...cut.targets] } : {}),
      });
    }
  }
  for (const pat of doc.instancePatterns ?? []) {
    const refs: { dep: string; field: string; expression?: string }[] = [];
    for (const [field, expr] of Object.entries(pat.expressions ?? {})) {
      if (typeof expr !== 'string') continue;
      for (const dep of expressionParameterNames(expr)) {
        refs.push({ dep, field, expression: expr });
      }
    }
    collectDimRefsFromObject(pat, '', refs);
    for (const r of refs) {
      pushEdge(r.dep, {
        targetKey: `pattern:${pat.id}`,
        kind: 'assembly',
        name: pat.id,
        label: `Pattern ${pat.kind} (${pat.id})`,
        field: r.field,
        ...(r.expression ? { expression: r.expression } : {}),
        patternId: pat.id,
        instanceId: pat.seed,
        affectedInstanceIds: [pat.seed],
      });
    }
  }

  // 7. Robot settings (`doc.robot`).
  for (const [jName, cfg] of Object.entries(doc.robot?.joints ?? {})) {
    const refs: { dep: string; field: string; expression?: string }[] = [];
    for (const [field, expr] of Object.entries(cfg.expressions ?? {})) {
      if (typeof expr !== 'string') continue;
      for (const dep of expressionParameterNames(expr)) {
        refs.push({ dep, field, expression: expr });
      }
    }
    collectDimRefsFromObject(cfg, '', refs);
    for (const r of refs) {
      pushEdge(r.dep, {
        targetKey: `robot-joint:${jName}`,
        kind: 'joint',
        name: `robot.${jName}`,
        label: `Robot joint ${jName}`,
        field: `robot.joints.${jName}.${r.field}`,
        ...(r.expression ? { expression: r.expression } : {}),
      });
    }
  }
  for (const [fName, cfg] of Object.entries(doc.robot?.frames ?? {})) {
    const refs: { dep: string; field: string; expression?: string }[] = [];
    for (const [field, expr] of Object.entries(cfg.expressions ?? {})) {
      if (typeof expr !== 'string') continue;
      for (const dep of expressionParameterNames(expr)) {
        refs.push({ dep, field, expression: expr });
      }
    }
    collectDimRefsFromObject(cfg, '', refs);
    for (const r of refs) {
      pushEdge(r.dep, {
        targetKey: `robot-frame:${fName}`,
        kind: 'assembly',
        name: `robot.frame.${fName}`,
        label: `Robot frame ${fName}`,
        field: `robot.frames.${fName}.${r.field}`,
        ...(r.expression ? { expression: r.expression } : {}),
      });
    }
  }
  for (const motion of doc.robot?.motions ?? []) {
    const refs: { dep: string; field: string; expression?: string }[] = [];
    for (const [field, expr] of Object.entries(motion.expressions ?? {})) {
      if (typeof expr !== 'string') continue;
      for (const dep of expressionParameterNames(expr)) {
        refs.push({ dep, field, expression: expr });
      }
    }
    collectDimRefsFromObject(motion.path, 'path', refs);
    for (const r of refs) {
      pushEdge(r.dep, {
        targetKey: `robot-motion:${motion.name}`,
        kind: 'assembly',
        name: `robot.motion.${motion.name}`,
        label: `Robot motion ${motion.name}`,
        field: `robot.motions.${motion.name}.${r.field}`,
        ...(r.expression ? { expression: r.expression } : {}),
      });
    }
  }

  // Known parameter & driven-dimension roots for full indexing.
  const rootSet = new Set<string>([
    ...Object.keys(doc.parameters ?? {}),
    ...Object.keys(doc.parameterExpressions ?? {}),
    ...Object.keys(doc.drivenDimensions ?? {}),
  ]);
  for (const node of nodes) {
    if (node.kind !== 'sketch') continue;
    for (const ref of node.references ?? []) if (ref.name) rootSet.add(ref.name);
    for (const ref of node.outline?.references ?? []) if (ref.name) rootSet.add(ref.name);
  }

  return { edgesByDep, paramEdges, allKnownRoots: [...rootSet] };
}

interface MutableReaderBuilder {
  edge: DirectEdge;
  direct: boolean;
  via: string[];
  fields: string[];
  fieldSet: Set<string>;
}

function finalizeReader(entry: MutableReaderBuilder): ParameterReader {
  const { edge, direct, via, fields } = entry;
  return {
    id: `${direct ? 'direct' : 'transitive'}:${edge.targetKey}`,
    kind: edge.kind,
    direct,
    via,
    name: edge.name,
    label: edge.label,
    fields,
    ...(edge.expression ? { expression: edge.expression } : {}),
    ...(edge.nodeIndex !== undefined ? { nodeIndex: edge.nodeIndex } : {}),
    ...(edge.nodeId ? { nodeId: edge.nodeId } : {}),
    ...(edge.bodyKey ? { bodyKey: edge.bodyKey } : {}),
    ...(edge.affectedBodyKeys?.length ? { affectedBodyKeys: edge.affectedBodyKeys } : {}),
    ...(edge.instanceId ? { instanceId: edge.instanceId } : {}),
    ...(edge.affectedInstanceIds?.length ? { affectedInstanceIds: edge.affectedInstanceIds } : {}),
    ...(edge.mateId ? { mateId: edge.mateId } : {}),
    ...(edge.cutId ? { cutId: edge.cutId } : {}),
    ...(edge.patternId ? { patternId: edge.patternId } : {}),
  };
}

function buildReportFor(
  rootName: string,
  edgesByDep: Map<string, DirectEdge[]>,
  paramEdges: Map<string, string[]>,
): ParameterUsageReport {
  const directMap = new Map<string, MutableReaderBuilder>();
  const transitiveMap = new Map<string, MutableReaderBuilder>();

  const recordEdge = (map: Map<string, MutableReaderBuilder>, edge: DirectEdge, direct: boolean, via: string[]) => {
    let builder = map.get(edge.targetKey);
    if (!builder) {
      builder = { edge, direct, via, fields: [edge.field], fieldSet: new Set([edge.field]) };
      map.set(edge.targetKey, builder);
      return;
    }
    if (!builder.fieldSet.has(edge.field)) {
      builder.fieldSet.add(edge.field);
      builder.fields.push(edge.field);
    }
    if (!direct && via.length < builder.via.length) {
      builder.via = via;
    }
  };

  for (const edge of edgesByDep.get(rootName) ?? []) {
    if (edge.kind === 'parameter' && edge.name === rootName) continue;
    recordEdge(directMap, edge, true, []);
  }

  // BFS through reading parameters to collect transitive readers and detect cycles reachable from `rootName`.
  const visitedParams = new Map<string, string[]>([[rootName, []]]);
  const queue: { param: string; via: string[] }[] = [];
  for (const nextParam of paramEdges.get(rootName) ?? []) {
    if (nextParam === rootName) continue;
    if (!visitedParams.has(nextParam)) {
      const via = [nextParam];
      visitedParams.set(nextParam, via);
      queue.push({ param: nextParam, via });
    }
  }

  while (queue.length) {
    const current = queue.shift()!;
    for (const edge of edgesByDep.get(current.param) ?? []) {
      if (edge.kind === 'parameter') {
        if (edge.name === rootName || directMap.has(edge.targetKey)) continue;
      }
      recordEdge(transitiveMap, edge, false, current.via);
    }
    for (const nextParam of paramEdges.get(current.param) ?? []) {
      if (!visitedParams.has(nextParam)) {
        const nextVia = [...current.via, nextParam];
        visitedParams.set(nextParam, nextVia);
        queue.push({ param: nextParam, via: nextVia });
      }
    }
  }

  // Detect any cycle along reachable parameter edges from `rootName`.
  let hasCycle = false;
  const dfsState = new Map<string, 1 | 2>();
  const detectCycle = (node: string): void => {
    if (hasCycle) return;
    dfsState.set(node, 1);
    for (const next of paramEdges.get(node) ?? []) {
      const s = dfsState.get(next);
      if (s === 1) {
        hasCycle = true;
        return;
      }
      if (!s) detectCycle(next);
    }
    dfsState.set(node, 2);
  };
  detectCycle(rootName);

  const direct = [...directMap.values()].map(finalizeReader);
  const transitive = [...transitiveMap.values()].map(finalizeReader);
  const all = [...direct, ...transitive];

  const readingParameters = [...new Set(
    all.filter(r => r.kind === 'parameter').map(r => r.name),
  )];
  const nodeIndexSet = new Set<number>();
  const sketchIndexSet = new Set<number>();
  const bodyKeySet = new Set<string>();
  const instanceIdSet = new Set<string>();

  for (const r of all) {
    if (r.nodeIndex !== undefined) {
      nodeIndexSet.add(r.nodeIndex);
      if (r.kind === 'sketch') sketchIndexSet.add(r.nodeIndex);
    }
    for (const b of r.affectedBodyKeys ?? []) bodyKeySet.add(b);
    if (r.bodyKey) bodyKeySet.add(r.bodyKey);
    for (const instId of r.affectedInstanceIds ?? []) instanceIdSet.add(instId);
    if (r.instanceId) instanceIdSet.add(r.instanceId);
  }

  return {
    parameter: rootName,
    direct,
    transitive,
    all,
    readingParameters,
    affectedNodeIndices: [...nodeIndexSet].sort((a, b) => a - b),
    affectedBodyKeys: [...bodyKeySet],
    affectedSketchIndices: [...sketchIndexSet].sort((a, b) => a - b),
    affectedInstanceIds: [...instanceIdSet],
    hasCycle,
  };
}

/** Find all direct and transitive readers (parameters, sketches, features, assembly/joint expressions) of `name`. */
export function findParameterUsages(doc: StudioDoc, name: string): ParameterUsageReport {
  const { edgesByDep, paramEdges } = collectDirectEdges(doc);
  return buildReportFor(name, edgesByDep, paramEdges);
}

/** Build the complete reverse dependency index (`usedBy`) keyed by every parameter and driven dimension name. */
export function buildParameterUsedByIndex(doc: StudioDoc): ParameterUsedByIndex {
  const { edgesByDep, paramEdges, allKnownRoots } = collectDirectEdges(doc);
  const out: Record<string, ParameterUsageReport> = {};
  for (const name of allKnownRoots) {
    out[name] = buildReportFor(name, edgesByDep, paramEdges);
  }
  return out;
}

/** Alias for `buildParameterUsedByIndex`. */
export const usedByIndex = buildParameterUsedByIndex;

/**
 * Filter parameters by query: returns parameters whose name matches OR whose expression (directly or transitively)
 * references a matching parameter or contains the query text.
 */
export function filterParametersByQuery(
  doc: StudioDoc,
  query: string,
  extraNames: readonly string[] = [],
): ParameterFilterMatch[] {
  const names = [...new Set([...Object.keys(doc.parameters ?? {}), ...extraNames])];
  const trimmed = query.trim();
  if (!trimmed) {
    return names.map(name => ({ name, matchedByName: true, matchedByExpression: false, matchedVia: [] }));
  }
  const needle = trimmed.toLowerCase();
  const byName = new Set(names.filter(n => n.toLowerCase().includes(needle)));
  const index = buildParameterUsedByIndex(doc);
  const exprMatchedVia = new Map<string, Set<string>>();

  for (const matchedRoot of byName) {
    const report = index[matchedRoot];
    if (!report) continue;
    for (const readerParam of report.readingParameters) {
      let set = exprMatchedVia.get(readerParam);
      if (!set) {
        set = new Set();
        exprMatchedVia.set(readerParam, set);
      }
      set.add(matchedRoot);
    }
  }

  // Also match raw expression strings (e.g. searching "0.5" or an unresolved token).
  for (const [paramName, expr] of Object.entries(doc.parameterExpressions ?? {})) {
    if (typeof expr === 'string' && expr.toLowerCase().includes(needle)) {
      if (!exprMatchedVia.has(paramName)) exprMatchedVia.set(paramName, new Set());
    }
  }

  const out: ParameterFilterMatch[] = [];
  for (const name of names) {
    const matchedByName = byName.has(name);
    const viaSet = exprMatchedVia.get(name);
    const matchedByExpression = viaSet !== undefined;
    if (!matchedByName && !matchedByExpression) continue;
    out.push({
      name,
      matchedByName,
      matchedByExpression,
      matchedVia: viaSet ? [...viaSet] : [],
    });
  }
  return out;
}
