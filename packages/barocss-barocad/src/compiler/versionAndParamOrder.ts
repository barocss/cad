import { parseAssignmentDecl, parseCommandHead, parseFnDecl } from './astDispatch.js';
import type { Side, StudioDoc } from '@barocss/cad-model/doc';
import { getOrAttachEnvSymbols, isReservedExprIdentifier, UNIT_SPECS } from '../expr.js';
import type { BarocadParam } from '../types.js';
import { splitParamRhsSpec, tryEmitParamLetOrFnDeclaration } from './paramAndFormulaDeclarations.js';
import { evalAngleExpr, evalLengthExpr, parseVec2, parseVec3, splitTopLevelCommas } from './parseHelpers.js';
import type { SliceEvaluatorContext, SourceLine } from './types.js';

export const CURRENT_BAROCAD_SPEC_VERSION = '1.1';
export const MIN_SUPPORTED_BAROCAD_MAJOR = 1;
export const MAX_SUPPORTED_BAROCAD_MAJOR = 1;
export const MAX_SUPPORTED_BAROCAD_MINOR = 1;

const VERSION_SEMVER_RE = /^(\d+)\.(\d+)$/;

const specVersionByDoc = new WeakMap<StudioDoc, string>();

/**
 * Parses and validates a top-level `version <major>.<minor>` directive (#6080).
 * Rejects duplicate headers, malformed syntax, and unsupported major/minor versions.
 */
export function parseVersionHeaderLine(
  text: string,
  existingVersion: string | undefined,
): string {
  const head = parseCommandHead(text);
  const raw = head.verb === 'version' ? head.rest : '';
  if (!raw) {
    throw new Error(`Invalid version header "${text}" (expected version <major>.<minor>, e.g. version ${CURRENT_BAROCAD_SPEC_VERSION})`);
  }
  if (existingVersion !== undefined) {
    throw new Error(`Duplicate version header "${raw}" (already declared as "${existingVersion}")`);
  }
  const sem = raw.match(VERSION_SEMVER_RE);
  if (!sem) {
    throw new Error(`Invalid version header "${text}" (expected version <major>.<minor>, e.g. version ${CURRENT_BAROCAD_SPEC_VERSION})`);
  }
  const major = Number(sem[1]);
  const minor = Number(sem[2]);
  if (
    !Number.isInteger(major) ||
    !Number.isInteger(minor) ||
    major < MIN_SUPPORTED_BAROCAD_MAJOR ||
    major > MAX_SUPPORTED_BAROCAD_MAJOR ||
    minor < 0 ||
    minor > MAX_SUPPORTED_BAROCAD_MINOR
  ) {
    throw new Error(
      `Unsupported BaroCAD spec version "${major}.${minor}" (supported: 1.0..${MAX_SUPPORTED_BAROCAD_MAJOR}.${MAX_SUPPORTED_BAROCAD_MINOR}; upgrade BaroCAD compiler or lower version header)`,
    );
  }
  return `${major}.${minor}`;
}

export function registerCompiledSpecVersion(doc: StudioDoc, specVersion: string | undefined): void {
  if (!specVersion) return;
  specVersionByDoc.set(doc, specVersion);
  const render = doc.render ?? (doc.render = {
    version: 1,
    appearances: {},
    defaultAppearance: { color: '#94a3b8', metallic: 0.15, roughness: 0.45, opacity: 1 },
    environment: {
      top: '#1e293b',
      bottom: '#0f172a',
      ambient: 0.4,
      exposure: 1,
      toneMapping: 'aces',
      occlusion: true,
      ground: true,
      grid: false,
      edges: false,
    },
    lights: [],
    camera: null,
    materials: { 'barocad:syntheticRender': 'true' },
    scene: 'studio',
    sceneScale: 1,
    animation: { duration: 1, tracks: {}, turntable: false },
  });
  render.materials = {
    ...(render.materials ?? {}),
    'barocad:specVersion': specVersion,
  };
}

export function getCompiledSpecVersion(doc: StudioDoc): string | undefined {
  const fromWeak = specVersionByDoc.get(doc);
  if (fromWeak) return fromWeak;
  const fromMat = doc.render?.materials?.['barocad:specVersion'];
  return typeof fromMat === 'string' && VERSION_SEMVER_RE.test(fromMat) ? fromMat : undefined;
}

interface TopParamCandidate {
  readonly lineNo: number;
  readonly text: string;
  readonly name: string;
  readonly exprStr: string;
  readonly deps: readonly string[];
  readonly sourceOrder: number;
}

/**
 * Extracts identifier references from a BaroCAD expression string while skipping
 * quoted strings, numeric literals, reserved built-ins, and postfix unit suffixes.
 */
function collectExprIdentRefs(expr: string): string[] {
  const out = new Set<string>();
  let quote: '"' | "'" | null = null;
  let i = 0;
  let prevWasValue = false;
  while (i < expr.length) {
    const ch = expr[i];
    if (quote !== null) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      prevWasValue = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < expr.length && /[0-9]/.test(expr[i + 1]))) {
      while (i < expr.length && /[0-9.]/.test(expr[i])) i++;
      if (i < expr.length && (expr[i] === 'e' || expr[i] === 'E')) {
        i++;
        if (i < expr.length && (expr[i] === '+' || expr[i] === '-')) i++;
        while (i < expr.length && /[0-9]/.test(expr[i])) i++;
      }
      prevWasValue = true;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < expr.length && /[A-Za-z0-9_]/.test(expr[i])) i++;
      const ident = expr.slice(start, i);
      let j = i;
      while (j < expr.length && /\s/.test(expr[j])) j++;
      const isCall = j < expr.length && expr[j] === '(';
      const isPostfixUnit = prevWasValue && UNIT_SPECS.has(ident) && !isCall;
      if (!isPostfixUnit && !isReservedExprIdentifier(ident)) {
        out.add(ident);
      }
      prevWasValue = true;
      continue;
    }
    prevWasValue = ch === ')' || ch === ']';
    i++;
  }
  return [...out];
}

export interface HoistTopLevelParamsState {
  readonly topEnv: Record<string, number>;
  readonly paramEnv: Record<string, number>;
  readonly declaredTopVars: Set<string>;
  readonly params: BarocadParam[];
  readonly errors: string[];
}

/**
 * Hoists and topologically evaluates top-level `param` declarations so parameters may appear
 * anywhere at top-level (even after `sketch` / `material` / `part` or referencing later `param`s).
 * Detects circular param dependencies with exact cycle path and declaration line/default pointer.
 * Preserves sequential evaluation for any `param` that depends on an earlier top-level `let` or `fn`.
 */
export function hoistAndEvaluateTopLevelParams(
  topLevelLines: readonly SourceLine[],
  state: HoistTopLevelParamsState,
): ReadonlySet<number> {
  const hoistedLines = new Set<number>();
  const candidates: TopParamCandidate[] = [];
  const byName = new Map<string, TopParamCandidate>();
  const topLetOrFnFirstLine = new Map<string, number>();

  let activeBlockIndent: number | null = null;
  let orderCounter = 0;

  for (const line of topLevelLines) {
    if (activeBlockIndent !== null && line.indent > activeBlockIndent) {
      continue;
    }
    activeBlockIndent = null;
    if (line.text.trimEnd().endsWith(':')) {
      activeBlockIndent = line.indent;
      continue;
    }
    if (line.indent !== 0) continue;

    const letDecl = parseAssignmentDecl(line.text, 'let', true);
    if (letDecl) {
      if (!topLetOrFnFirstLine.has(letDecl.name)) topLetOrFnFirstLine.set(letDecl.name, line.lineNo);
      continue;
    }
    const fnDecl = parseFnDecl(line.text, false);
    if (fnDecl) {
      if (!topLetOrFnFirstLine.has(fnDecl.name)) topLetOrFnFirstLine.set(fnDecl.name, line.lineNo);
      continue;
    }

    if (!/^param\b/i.test(line.text)) continue;
    const paramDecl = parseAssignmentDecl(line.text, 'param');
    if (!paramDecl) continue;
    const { name, rhs: rhsRaw } = paramDecl;
    if (byName.has(name)) {
      // Leave duplicate declaration for sequential pass so exact existing line-order diagnostic fires.
      continue;
    }
    const { exprStr, rangeRaw } = splitParamRhsSpec(rhsRaw);
    const deps = new Set<string>(collectExprIdentRefs(exprStr));
    if (rangeRaw) {
      for (const r of rangeRaw) {
        for (const d of collectExprIdentRefs(r)) deps.add(d);
      }
    }
    const cand: TopParamCandidate = {
      lineNo: line.lineNo,
      text: line.text,
      name,
      exprStr,
      deps: [...deps],
      sourceOrder: orderCounter++,
    };
    candidates.push(cand);
    byName.set(name, cand);
  }

  if (candidates.length === 0) return hoistedLines;

  // Defer any param that depends (directly or transitively) on an earlier top-level `let`/`fn`,
  // preserving 100% compatibility with `let k = 2; param w = k * 10`.
  const deferredToSequential = new Set<string>();
  const checkDependsOnLetOrFn = (name: string, visiting: Set<string>): boolean => {
    if (deferredToSequential.has(name)) return true;
    if (visiting.has(name)) return false;
    const cand = byName.get(name);
    if (!cand) return false;
    visiting.add(name);
    for (const dep of cand.deps) {
      const letLine = topLetOrFnFirstLine.get(dep);
      if (letLine !== undefined && letLine < cand.lineNo && !byName.has(dep)) {
        deferredToSequential.add(name);
        visiting.delete(name);
        return true;
      }
      if (byName.has(dep) && checkDependsOnLetOrFn(dep, visiting)) {
        deferredToSequential.add(name);
        visiting.delete(name);
        return true;
      }
    }
    visiting.delete(name);
    return false;
  };
  for (const c of candidates) checkDependsOnLetOrFn(c.name, new Set());

  const hoistable = candidates.filter((c) => !deferredToSequential.has(c.name));
  if (hoistable.length === 0) return hoistedLines;

  // 3-color DFS topological sort & cycle detection among hoistable params.
  const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];
  const evalOrder: TopParamCandidate[] = [];
  const cyclicNames = new Set<string>();

  const dfs = (cand: TopParamCandidate): void => {
    color.set(cand.name, 1);
    stack.push(cand.name);
    for (const depName of cand.deps) {
      const dep = byName.get(depName);
      if (!dep || deferredToSequential.has(depName)) continue;
      const depColor = color.get(depName) ?? 0;
      if (depColor === 1) {
        const cycleStart = stack.indexOf(depName);
        const cycleChain = [...stack.slice(cycleStart), depName];
        const firstInCycle = byName.get(cycleChain[0]) ?? cand;
        const msg = `Line ${firstInCycle.lineNo}: Circular param dependency: ${cycleChain.join(' -> ')} (default "${firstInCycle.exprStr}")`;
        if (!state.errors.includes(msg)) state.errors.push(msg);
        for (const n of cycleChain) cyclicNames.add(n);
      } else if (depColor === 0) {
        dfs(dep);
      }
    }
    stack.pop();
    color.set(cand.name, 2);
    if (!cyclicNames.has(cand.name)) {
      evalOrder.push(cand);
    }
  };

  for (const cand of hoistable) {
    if ((color.get(cand.name) ?? 0) === 0) {
      dfs(cand);
    }
  }

  // Register sentinels for cyclic params so downstream statements don't cascade into false Unknown errors.
  if (cyclicNames.size > 0) {
    const sym = getOrAttachEnvSymbols(state.topEnv);
    for (const name of cyclicNames) {
      const cand = byName.get(name);
      if (cand) hoistedLines.add(cand.lineNo);
      state.declaredTopVars.add(name);
      state.topEnv[name] = 1;
      state.paramEnv[name] = 1;
      sym.sentinels.add(name);
    }
  }

  // Evaluate acyclic hoistable params in topological order.
  for (const cand of evalOrder) {
    hoistedLines.add(cand.lineNo);
    try {
      tryEmitParamLetOrFnDeclaration(
        cand.text,
        false,
        state.topEnv,
        state.paramEnv,
        state.declaredTopVars,
        state.params,
      );
    } catch (err) {
      const msg = `Line ${cand.lineNo}: ${err instanceof Error ? err.message : String(err)}`;
      if (!state.errors.includes(msg)) state.errors.push(msg);
    }
  }

  // Preserve original source declaration order in `state.params`.
  const orderByName = new Map(candidates.map((c) => [c.name, c.sourceOrder]));
  state.params.sort((a, b) => (orderByName.get(a.name) ?? 0) - (orderByName.get(b.name) ?? 0));

  return hoistedLines;
}

export interface CutMissBbox3 {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

function fmt2(v: number): string {
  const clean = Math.abs(v) < 1e-9 ? 0 : v;
  return clean.toFixed(2);
}

function fmtSigned2(v: number): string {
  const clean = Math.abs(v) < 1e-9 ? 0 : v;
  return `${clean >= 0 ? '+' : ''}${clean.toFixed(2)}`;
}

function fmtBbox(b: CutMissBbox3): string {
  return `[${fmt2(b.min[0])}..${fmt2(b.max[0])}, ${fmt2(b.min[1])}..${fmt2(b.max[1])}, ${fmt2(b.min[2])}..${fmt2(b.max[2])}]`;
}

/**
 * Computes signed per-axis gap from stock BBox to tool BBox.
 * Positive delta means tool lies beyond stock max; negative means tool lies below stock min;
 * 0 means overlapping along that axis.
 */
export function computeBboxAxisOffset(
  stock: CutMissBbox3,
  tool: CutMissBbox3,
  tol = 1e-6,
): { readonly disjoint: boolean; readonly delta: readonly [number, number, number] } {
  const delta: [number, number, number] = [0, 0, 0];
  let disjoint = false;
  for (let k = 0; k < 3; k++) {
    if (tool.min[k] > stock.max[k] + tol) {
      delta[k] = tool.min[k] - stock.max[k];
      disjoint = true;
    } else if (tool.max[k] < stock.min[k] - tol) {
      delta[k] = tool.max[k] - stock.min[k];
      disjoint = true;
    }
  }
  if (!disjoint) {
    // Non-convex miss (AABBs overlap, e.g. tool inside L-shape notch): report center-to-center delta.
    for (let k = 0; k < 3; k++) {
      const sMid = 0.5 * (stock.min[k] + stock.max[k]);
      const tMid = 0.5 * (tool.min[k] + tool.max[k]);
      delta[k] = tMid - sMid;
    }
  }
  return { disjoint, delta };
}

/**
 * Formats a quantitative non-fatal cut-miss warning with `Line <lineNo>, Col <colNo>`,
 * stock BBox vs tool BBox, `deltaX/Y/Z`, and move-vector remediation hint (#6080).
 */
export function formatCutMissWarning(
  lineNo: number,
  colNo: number,
  opDesc: string,
  stockId: string,
  stockBounds: CutMissBbox3,
  toolBounds: CutMissBbox3,
): string {
  const { delta } = computeBboxAxisOffset(stockBounds, toolBounds);
  const [dx, dy, dz] = delta;
  return (
    `Line ${lineNo}, Col ${colNo}: Cut miss warning: ${opDesc} does not intersect stock "${stockId}" ` +
    `(stock bbox ${fmtBbox(stockBounds)}, tool bbox ${fmtBbox(toolBounds)}, ` +
    `deltaX=${fmtSigned2(dx)} mm, deltaY=${fmtSigned2(dy)} mm, deltaZ=${fmtSigned2(dz)} mm; ` +
    `move tool by [${fmt2(-dx)}, ${fmt2(-dy)}, ${fmt2(-dz)}] mm to intersect stock).`
  );
}

export const ISO_METRIC_TAP_DRILL_MM: Readonly<Record<string, number>> = {
  M2: 1.6,
  'M2.5': 2.05,
  M3: 2.5,
  M4: 3.3,
  M5: 4.2,
  M6: 5.0,
  M8: 6.8,
  M10: 8.5,
  M12: 10.2,
  M16: 14.0,
  M20: 17.5,
};

const ISO_METRIC_THREAD_LIST = Object.keys(ISO_METRIC_TAP_DRILL_MM).join(', ');

/**
 * Resolves `hole` diameter from `d`/`diameter`/`r`/`radius` and/or ISO coarse metric `thread="M<n>"`.
 * Auto-resolves standard tap-drill diameter when `d=` is omitted; rejects unknown threads or `d=` mismatches.
 */
export function resolveHoleDiameter(
  kv: Readonly<Record<string, string>>,
  env: Readonly<Record<string, number>>,
): number {
  const explicitRaw = kv.d ?? kv.diameter;
  const radiusRaw = kv.r ?? kv.radius;
  const hasExplicit = explicitRaw !== undefined || radiusRaw !== undefined;
  const explicitD = explicitRaw !== undefined
    ? evalLengthExpr(explicitRaw, env, 'hole d')
    : radiusRaw !== undefined
      ? evalLengthExpr(radiusRaw, env, 'hole r') * 2
      : NaN;

  if (kv.thread === undefined) {
    if (!Number.isFinite(explicitD) || explicitD <= 0) throw new Error('hole requires positive d');
    return explicitD;
  }

  const normalized = kv.thread.replace(/^(["'])(.*)\1$/, '$2').trim().toUpperCase();
  const tapDrill = Object.prototype.hasOwnProperty.call(ISO_METRIC_TAP_DRILL_MM, normalized)
    ? ISO_METRIC_TAP_DRILL_MM[normalized]
    : undefined;
  if (tapDrill === undefined) {
    throw new Error(
      `Unknown hole thread "${kv.thread}" (supported ISO coarse metric threads: ${ISO_METRIC_THREAD_LIST})`,
    );
  }
  if (!hasExplicit) return tapDrill;
  if (!Number.isFinite(explicitD) || explicitD <= 0) {
    throw new Error('hole requires positive d');
  }
  if (Math.abs(explicitD - tapDrill) > 0.05) {
    throw new Error(
      `hole thread="${normalized}" expects tap-drill diameter d=${tapDrill} mm, but got d=${explicitD} mm`,
    );
  }
  return explicitD;
}

/**
 * Parses `hole at=` accepting either 2D `[u, v]` (in the plane perpendicular to `axis`)
 * or 3D `[x, y, z]`, returning both the 3D `at` and 2D `center` coordinates (#6080).
 */
export function parseHoleAtAndCenter(
  atRaw: string | undefined,
  axis: 'x' | 'y' | 'z',
  env: Readonly<Record<string, number>>,
): { readonly at: [number, number, number]; readonly center: [number, number] } {
  if (atRaw !== undefined) {
    const trimmed = atRaw.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']') && splitTopLevelCommas(trimmed.slice(1, -1)).length === 2) {
      const [u, v] = parseVec2(trimmed, env, 'length', 'hole at');
      const at: [number, number, number] = axis === 'x' ? [0, u, v] : axis === 'y' ? [u, 0, v] : [u, v, 0];
      return { at, center: [u, v] };
    }
  }
  const at = parseVec3(atRaw, env, [0, 0, 0], 'length', 'hole at');
  const center: [number, number] = axis === 'x' ? [at[1], at[2]] : axis === 'y' ? [at[0], at[2]] : [at[0], at[1]];
  return { at, center };
}

/**
 * Parses `hole at=` accepting either a single coordinate (`[u, v]` / `[x, y, z]`)
 * or a non-empty list of coordinates (`[[x1, y1, z1], [x2, y2, z2], ...]`).
 */
export function parseHoleAtList(
  atRaw: string | undefined,
  axis: 'x' | 'y' | 'z',
  env: Readonly<Record<string, number>>,
): ReadonlyArray<{ readonly at: [number, number, number]; readonly center: [number, number] }> {
  if (atRaw === undefined) return [parseHoleAtAndCenter(undefined, axis, env)];
  const trimmed = atRaw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    return [parseHoleAtAndCenter(trimmed, axis, env)];
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) {
    throw new Error('hole at=[] must not be empty');
  }
  const parts = splitTopLevelCommas(inner);
  if (!parts.some((p) => p.trim().startsWith('['))) {
    return [parseHoleAtAndCenter(trimmed, axis, env)];
  }
  if (/,\s*$/.test(inner)) {
    throw new Error(`Invalid trailing comma in hole at=${trimmed}`);
  }
  return parts.map((part, idx) => {
    const ptTrim = part.trim();
    if (!ptTrim || !ptTrim.startsWith('[') || !ptTrim.endsWith(']')) {
      throw new Error(`Invalid hole at[${idx}] coordinate "${ptTrim}" (expected [x,y,z] or [u,v])`);
    }
    return parseHoleAtAndCenter(ptTrim, axis, env);
  });
}

export interface ParsedHoleCountersink {
  readonly countersink?: number;
  readonly countersinkAngle?: number;
  readonly cskDepth?: number;
}

/**
 * Parses and validates optional `countersink_d` / `cs_d` and `countersink_angle` / `cs_angle`
 * (`(0, 180)` deg, default `90` deg) on `hole` statements (#6080).
 */
export function parseHoleCountersinkOptions(
  kv: Readonly<Record<string, string>>,
  holeDiameter: number,
  through: boolean,
  depth: number | undefined,
  hasCounterbore: boolean,
  env: Readonly<Record<string, number>>,
): ParsedHoleCountersink {
  const csDRaw = kv.countersink_d ?? kv.cs_d;
  const csAngleRaw = kv.countersink_angle ?? kv.cs_angle;
  const csD = csDRaw !== undefined ? evalLengthExpr(csDRaw, env, 'hole countersink_d') : undefined;
  const csAngle = csAngleRaw !== undefined ? evalAngleExpr(csAngleRaw, env, 'hole countersink_angle') : undefined;

  if (csAngle !== undefined && (!Number.isFinite(csAngle) || csAngle <= 0 || csAngle >= 180)) {
    throw new Error(`hole countersink_angle must be between 0 and 180 degrees (got ${csAngle})`);
  }
  if (csAngle !== undefined && csD === undefined) {
    throw new Error('hole countersink_angle requires positive countersink_d=<mm>');
  }
  if (csD === undefined) return {};
  if (hasCounterbore) {
    throw new Error('hole counterbore (cb_d) and countersink (countersink_d) cannot be combined');
  }
  if (!Number.isFinite(csD) || csD <= holeDiameter) {
    throw new Error(`hole countersink_d (${csD} mm) must be greater than hole d (${holeDiameter} mm)`);
  }
  const effAngle = csAngle ?? 90;
  const cskDepth = (csD / 2 - holeDiameter / 2) / Math.tan((effAngle * Math.PI) / 360);
  if (!through && depth !== undefined && !(depth > cskDepth + 1e-6)) {
    throw new Error(
      `hole depth (${depth} mm) must be greater than ${effAngle} deg countersink depth (${cskDepth.toFixed(4)} mm)`,
    );
  }
  return {
    countersink: csD,
    ...(csAngle !== undefined ? { countersinkAngle: csAngle } : {}),
    cskDepth,
  };
}

/**
 * Checks whether a `subtract` operation missed its stock body completely and emits a
 * quantitative non-fatal `Cut miss warning` with `Line <lineNo>, Col <colNo>` and bbox deltas (#6080).
 */
export function warnIfSubtractMissedStock(
  ctx: SliceEvaluatorContext,
  lineNo: number,
  colNo: number,
  stockNodeIdx: number,
  stockSide: Side | undefined,
  stockId: string,
  toolNodeIdx: number,
  toolSide: Side | undefined,
  toolId: string,
  resultNodeIdx: number,
): void {
  const stockSlice = ctx.evaluateTargetSlice(stockNodeIdx, stockSide ?? 'solid');
  const toolSlice = ctx.evaluateTargetSlice(toolNodeIdx, toolSide ?? 'solid');
  if (!stockSlice.ok || !toolSlice.ok) return;
  const stockBounds = stockSlice.body.mesh?.bounds;
  const toolBounds = toolSlice.body.mesh?.bounds;
  if (!stockBounds || !toolBounds) return;
  const { disjoint } = computeBboxAxisOffset(stockBounds, toolBounds);
  if (disjoint) {
    ctx.warnings.push(
      formatCutMissWarning(lineNo, colNo, `subtract tool "${toolId}"`, stockId, stockBounds, toolBounds),
    );
    return;
  }
  const stockVol = stockSlice.body.volume;
  const toolVol = toolSlice.body.volume;
  if (typeof stockVol === 'number' && Number.isFinite(stockVol) && stockVol > 1e-6) {
    const resSlice = ctx.evaluateTargetSlice(resultNodeIdx, 'solid');
    if (resSlice.ok && typeof resSlice.body.volume === 'number' && Number.isFinite(resSlice.body.volume)) {
      const removedVol = stockVol - resSlice.body.volume;
      const refVol =
        typeof toolVol === 'number' && Number.isFinite(toolVol) && toolVol > 1e-6
          ? Math.min(stockVol, toolVol)
          : null;
      const missTol = refVol !== null ? Math.max(1e-4, 1e-5 * refVol) : 1e-4;
      if (removedVol <= missTol) {
        ctx.warnings.push(
          formatCutMissWarning(lineNo, colNo, `subtract tool "${toolId}"`, stockId, stockBounds, toolBounds),
        );
      }
    }
  }
}

/**
 * Checks whether a `hole` fallback cylinder missed its stock body completely and emits a
 * quantitative non-fatal `Cut miss warning` (#6080).
 */
export function warnIfHoleMissedStock(
  ctx: SliceEvaluatorContext,
  lineNo: number,
  colNo: number,
  stockNodeIdx: number,
  stockSide: Side | undefined,
  stockId: string,
  holeToolNodeIdx: number,
  resultNodeIdx: number,
): void {
  warnIfSubtractMissedStock(ctx, lineNo, colNo, stockNodeIdx, stockSide, stockId, holeToolNodeIdx, 'solid', `hole on "${stockId}"`, resultNodeIdx);
}
