/**
 * Single-Pass Evaluation, Topology Diagnostics, Semantic Hints, Failure Signature & Exports
 * (`barocss-cad eval <script|doc|-> --json` & MCP `eval_script` — `barocss/cad#4927`).
 *
 * Guarantees a SINGLE final `evaluateDoc` pass: B-Rep topology checks, mass/bbox metrics,
 * step-delta semantic hints, assembly interference/clearance, requirement checks, and optional
 * `--out`/`--step`/`--stl`/`--glb`/`--drawing-svg` exports all reuse the exact same evaluated state.
 */
import {
  booleanAnalytic,
  brepEnclosingBounds,
  brepMassProperties,
  checkOutput,
  transformBrep,
  type Brep,
} from '@barocss/cad';
import { dispatchTool, type ChatState } from '@barocss/cad-agent/tools';
import { checkSpec } from '@barocss/cad-agent/spec';
import {
  detectPostEvalBodyHints,
  executeModelScript,
  replayTimelineScript,
  TIMELINE_SCRIPT_SCHEMA,
  type ScriptSemanticHint,
} from '@barocss/cad-model/chat';
import { solveDoc } from '@barocss/cad-model/assembly/edit';
import { emptyDoc, type PartInstance, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, snapshotOf, type BodyResult, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import { matMul, rotationMatrix } from '@barocss/cad-model/engine/placement';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { exportDocument, type ExportPreEvaluated } from './export.ts';
import {
  CliRefusalError,
  roundNum,
  roundVec3,
  saveBcadDocumentSafe,
  toCliRefusal,
  type CliRefusal,
} from './refusal.ts';
import { validateRunScriptRequest } from './runScriptContract.ts';

export const EVAL_LOOP_SCHEMA = 'barocss-cad-eval' as const;
export const EVAL_LOOP_VERSION = 1 as const;

export interface EvalBodyLine {
  readonly kind: 'body';
  readonly key: string;
  readonly name?: string;
  readonly scope: string;
  readonly family: string;
  readonly valid: boolean;
  readonly watertight: boolean;
  readonly manifold: boolean;
  readonly pieces: number;
  readonly shells: number;
  readonly openShells: number;
  readonly boundaryEdges: number;
  readonly genus: number | null;
  readonly eulerGenus: readonly (number | null)[];
  readonly faces: number;
  readonly edges: number;
  readonly vertices: number;
  readonly maxGapMm: number;
  readonly volumeMm3: number | null;
  readonly areaMm2: number | null;
  readonly bboxMm: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
  };
  readonly issues: readonly string[];
}

export interface EvalHintLine {
  readonly kind: 'hint';
  readonly code: ScriptSemanticHint['code'];
  readonly severity: ScriptSemanticHint['severity'];
  readonly line: number | null;
  readonly tool?: string;
  readonly message: string;
  readonly repairHint: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface EvalInterferingPair {
  readonly a: string;
  readonly b: string;
  readonly overlapMm3: number;
}

export interface EvalVerdictLine {
  readonly kind: 'verdict';
  readonly schema: typeof EVAL_LOOP_SCHEMA;
  readonly version: typeof EVAL_LOOP_VERSION;
  readonly ok: boolean;
  readonly exitCode: 0 | 1 | 3;
  readonly revision: string;
  readonly digest: string;
  readonly elapsedMs: number;
  readonly evalPassCount: number;
  readonly routedVia: 'in-process' | 'warm-session';
  readonly bodyCount: number;
  readonly hintCount: number;
  readonly interferingPairs: readonly EvalInterferingPair[];
  readonly minClearanceMm: number | null;
  readonly requirements: {
    readonly present: boolean;
    readonly ok: boolean;
    readonly hardFail: boolean;
    readonly passCount: number;
    readonly failCount: number;
    readonly unknownCount: number;
  };
  /** Deterministic normalized signature compatible 1:1 with `RepairLoopBudgetController.recordAttempt`. */
  readonly failureSignature: string | null;
  readonly refusals: readonly CliRefusal[];
  readonly wrote: readonly string[];
}

export interface EvalExportTargets {
  readonly out?: string;
  readonly step?: string;
  readonly stl?: string;
  readonly glb?: string;
  readonly drawingSvg?: string;
}

export interface EvaluateSinglePassOptions {
  /** Inline script source (`barocss-cad-script-v1` or `barocss-timeline-script` JSON). */
  readonly source?: string;
  /** Pre-loaded `StudioDoc` to evaluate directly (or base document when `source` is provided). */
  readonly doc?: StudioDoc;
  /** Optional opt-in to permit assembly-scope script calls (default `true` for CLI eval, `false` for part-scoped MCP). */
  readonly allowAssembly?: boolean;
  /** Allow non-zero assembly interference without failing verdict (default `false`). */
  readonly allowInterference?: boolean;
  /** Optional export paths executed from the SAME single evaluation pass (zero redundant `evaluateDoc`). */
  readonly exports?: EvalExportTargets;
  /** Routing source label (`'in-process'` or `'warm-session'`). */
  readonly routedVia?: 'in-process' | 'warm-session';
  /** Optional custom `evaluateDoc` hook (primarily for instrumentation / single-pass verification in tests). */
  readonly evaluateDocFn?: typeof evaluateDoc;
}

export interface EvaluateSinglePassResult {
  readonly bodies: readonly EvalBodyLine[];
  readonly hints: readonly EvalHintLine[];
  readonly verdict: EvalVerdictLine;
  /** Resulting `StudioDoc` (unchanged base doc if script failed). */
  readonly doc: StudioDoc;
  /** Ready-to-stream NDJSON string (`body` lines -> `hint` lines -> `verdict` line, trailing newline). */
  readonly ndjson: string;
}

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function assertNoForbiddenKeys(value: unknown, path = 'options'): void {
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoForbiddenKeys(value[i], `${path}[${i}]`);
    }
    return;
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new CliRefusalError({
        code: 'INVALID_INPUT',
        message: `Forbidden prototype-polluting key "${key}" at ${path}.`,
      });
    }
    assertNoForbiddenKeys((value as Record<string, unknown>)[key], `${path}.${key}`);
  }
}

function validateExportPath(raw: unknown, flagName: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new CliRefusalError({
      code: 'INVALID_INPUT',
      message: `${flagName} must be a non-empty file path string.`,
    });
  }
  if (raw.includes('\0')) {
    throw new CliRefusalError({
      code: 'INVALID_PATH',
      message: `${flagName} contains forbidden null byte.`,
    });
  }
  return raw.trim();
}

function validateOptions(raw: unknown): EvaluateSinglePassOptions {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CliRefusalError({
      code: 'INVALID_INPUT',
      message: 'evaluateSinglePass options must be a plain object.',
    });
  }
  assertNoForbiddenKeys(raw, 'evalOptions');
  const opts = raw as EvaluateSinglePassOptions;
  if (opts.source === undefined && opts.doc === undefined) {
    throw new CliRefusalError({
      code: 'INVALID_INPUT',
      message: 'evaluateSinglePass requires either `source` (script) or `doc` (StudioDoc).',
    });
  }
  if (opts.source !== undefined && typeof opts.source !== 'string') {
    throw new CliRefusalError({
      code: 'INVALID_INPUT',
      message: '`source` must be a string.',
    });
  }
  if (opts.doc !== undefined && (opts.doc === null || typeof opts.doc !== 'object' || Array.isArray(opts.doc) || !Array.isArray(opts.doc.nodes))) {
    throw new CliRefusalError({
      code: 'INVALID_INPUT',
      message: '`doc` must be a valid StudioDoc object with a `nodes` array.',
    });
  }
  if (opts.allowAssembly !== undefined && typeof opts.allowAssembly !== 'boolean') {
    throw new CliRefusalError({
      code: 'INVALID_INPUT',
      message: '`allowAssembly` must be a boolean.',
    });
  }
  if (opts.allowInterference !== undefined && typeof opts.allowInterference !== 'boolean') {
    throw new CliRefusalError({
      code: 'INVALID_INPUT',
      message: '`allowInterference` must be a boolean.',
    });
  }
  if (opts.exports !== undefined) {
    if (opts.exports === null || typeof opts.exports !== 'object' || Array.isArray(opts.exports)) {
      throw new CliRefusalError({
        code: 'INVALID_INPUT',
        message: '`exports` must be a plain object.',
      });
    }
    const allowedExportKeys = new Set(['out', 'step', 'stl', 'glb', 'drawingSvg']);
    for (const k of Object.keys(opts.exports)) {
      if (!allowedExportKeys.has(k)) {
        throw new CliRefusalError({
          code: 'INVALID_INPUT',
          message: `Unknown export target key "${k}". Expected one of: out, step, stl, glb, drawingSvg.`,
        });
      }
    }
    validateExportPath(opts.exports.out, 'exports.out');
    validateExportPath(opts.exports.step, 'exports.step');
    validateExportPath(opts.exports.stl, 'exports.stl');
    validateExportPath(opts.exports.glb, 'exports.glb');
    validateExportPath(opts.exports.drawingSvg, 'exports.drawingSvg');
  }
  return opts;
}

/**
 * Formats an `EvaluateSinglePassResult` into canonical NDJSON (one JSON object per line:
 * `body` lines, then `hint` lines, then the final `verdict` line).
 */
export function formatEvalNdjson(
  bodies: readonly EvalBodyLine[],
  hints: readonly EvalHintLine[],
  verdict: EvalVerdictLine,
): string {
  const lines: string[] = [];
  for (const b of bodies) lines.push(JSON.stringify(b));
  for (const h of hints) lines.push(JSON.stringify(h));
  lines.push(JSON.stringify(verdict));
  return `${lines.join('\n')}\n`;
}

/**
 * Computes a deterministic, normalized `failureSignature` compatible 1:1 with
 * `RepairLoopBudgetController.recordAttempt({ failureSignature })` (`repairLoopBudget.ts`).
 */
export function buildEvalFailureSignature(params: {
  readonly refusals: readonly CliRefusal[];
  readonly hints: readonly EvalHintLine[];
  readonly bodies: readonly EvalBodyLine[];
  readonly interferingPairs: readonly EvalInterferingPair[];
  readonly hardRequirementFailed: boolean;
}): string | null {
  const parts: string[] = [];
  const primaryRefusal = params.refusals[0];
  if (primaryRefusal) {
    const line =
      typeof primaryRefusal.details?.line === 'number' && Number.isInteger(primaryRefusal.details.line)
        ? `@L${primaryRefusal.details.line}`
        : '';
    parts.push(`${primaryRefusal.code}${line}`);
  }
  for (const h of params.hints) {
    if (h.severity === 'error' || h.code === 'FILLET_OVERFLOW_SUGGEST' || h.code === 'ASSEMBLY_CLASH_AT_MATE') {
      const line = typeof h.line === 'number' ? `@L${h.line}` : '';
      const tag = `${h.code}${line}`;
      if (!parts.includes(tag)) parts.push(tag);
    }
  }
  for (const b of params.bodies) {
    if (!b.valid || !b.watertight || !b.manifold) {
      const reason = !b.watertight
        ? 'NOT_WATERTIGHT'
        : !b.manifold
          ? 'NON_MANIFOLD'
          : 'BREP_INVALID';
      const tag = `BODY:${b.key}:${reason}`;
      if (!parts.includes(tag)) parts.push(tag);
    }
  }
  for (const pair of params.interferingPairs) {
    const sorted = pair.a < pair.b ? `${pair.a}<->${pair.b}` : `${pair.b}<->${pair.a}`;
    const tag = `CLASH:${sorted}`;
    if (!parts.includes(tag)) parts.push(tag);
  }
  if (params.hardRequirementFailed && !parts.some(p => p.startsWith('REQUIREMENT_FAILED'))) {
    parts.push('REQUIREMENT_FAILED');
  }
  if (parts.length === 0) return null;
  return parts.join('|');
}

function toEvalHintLine(hint: ScriptSemanticHint): EvalHintLine {
  return {
    kind: 'hint',
    code: hint.code,
    severity: hint.severity,
    line: hint.line,
    ...(hint.tool ? { tool: hint.tool } : {}),
    message: hint.message,
    repairHint: hint.repairHint,
    ...(hint.details ? { details: hint.details } : {}),
  };
}

function aabbMinDistanceMm(
  aMin: readonly [number, number, number],
  aMax: readonly [number, number, number],
  bMin: readonly [number, number, number],
  bMax: readonly [number, number, number],
): number {
  const dx = Math.max(0, aMin[0] - bMax[0], bMin[0] - aMax[0]);
  const dy = Math.max(0, aMin[1] - bMax[1], bMin[1] - aMax[1]);
  const dz = Math.max(0, aMin[2] - bMax[2], bMin[2] - aMax[2]);
  return Math.hypot(dx, dy, dz);
}

type MutMat3 = [number, number, number, number, number, number, number, number, number];
type MutVec3 = [number, number, number];
const IDENTITY_MAT3: MutMat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function applyMat3(m: MutMat3, v: readonly [number, number, number]): MutVec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function worldBoundsOfBrep(brep: Brep, R: MutMat3, t: MutVec3): { min: MutVec3; max: MutVec3 } {
  const min: MutVec3 = [Infinity, Infinity, Infinity];
  const max: MutVec3 = [-Infinity, -Infinity, -Infinity];
  for (const v of brep.vertices) {
    const p = v.point;
    const wx = R[0] * p[0] + R[1] * p[1] + R[2] * p[2] + t[0];
    const wy = R[3] * p[0] + R[4] * p[1] + R[5] * p[2] + t[1];
    const wz = R[6] * p[0] + R[7] * p[1] + R[8] * p[2] + t[2];
    if (wx < min[0]) min[0] = wx;
    if (wy < min[1]) min[1] = wy;
    if (wz < min[2]) min[2] = wz;
    if (wx > max[0]) max[0] = wx;
    if (wy > max[1]) max[1] = wy;
    if (wz > max[2]) max[2] = wz;
  }
  return { min, max };
}

function findMateForPair(doc: StudioDoc, partA: string, partB: string): { id?: string; kind?: string } | null {
  for (const mate of doc.mates ?? []) {
    const raw = mate as unknown as Record<string, unknown>;
    const serialized = JSON.stringify(raw);
    if (serialized.includes(partA) && serialized.includes(partB)) {
      return {
        ...(typeof raw.id === 'string' ? { id: raw.id } : {}),
        ...(typeof raw.kind === 'string' ? { kind: raw.kind } : {}),
      };
    }
  }
  return null;
}

/**
 * Executes a single-pass evaluation of a script (`barocss-cad-script-v1` or timeline JSON)
 * or a `StudioDoc`, producing per-body B-Rep topology metrics, step-delta semantic hints,
 * assembly interference & clearance, requirement verdict, normalized `failureSignature`,
 * optional single-pass exports, and streaming-ready NDJSON.
 */
export async function evaluateSinglePass(rawOptions: EvaluateSinglePassOptions): Promise<EvaluateSinglePassResult> {
  const startMs = performance.now();
  const options = validateOptions(rawOptions);
  const evalFnImpl = options.evaluateDocFn ?? evaluateDoc;
  const routedVia = options.routedVia ?? 'in-process';
  const baseDoc: StudioDoc = options.doc ?? emptyDoc();

  let evalPassCount = 0;
  const evalMemo = new Map<string, EvalResult>();
  const runMemoizedEval = (d: StudioDoc): EvalResult => {
    const rev = revisionOf(d);
    const cached = evalMemo.get(rev);
    if (cached) return cached;
    evalPassCount += 1;
    const res = evalFnImpl(d, 0, 8, false);
    evalMemo.set(rev, res);
    return res;
  };
  const asyncEvalFn = async (d: StudioDoc): Promise<EvalResult | null> => runMemoizedEval(d);

  const refusals: CliRefusal[] = [];
  const rawHints: ScriptSemanticHint[] = [];
  let targetDoc: StudioDoc = baseDoc;
  let finalBodies: readonly BodyResult[] = [];
  let scriptEvaluatedAlready = false;

  // 1. Optional script execution (atomic; captures step-delta & refusal semantic hints)
  if (options.source !== undefined) {
    const source = options.source;
    const allowAssembly = options.allowAssembly ?? true;
    const trimmed = source.trimStart();
    let isTimelineJson = false;
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(source) as { schema?: unknown };
        isTimelineJson = parsed?.schema === TIMELINE_SCRIPT_SCHEMA;
      } catch {
        isTimelineJson = false;
      }
    }

    if (isTimelineJson) {
      try {
        const replayed = await replayTimelineScript(source, asyncEvalFn, { baseDoc, format: 'json' });
        targetDoc = replayed.doc;
      } catch (err) {
        const ref = toCliRefusal(err, 'SCRIPT_REFUSED');
        refusals.push(ref);
        const hintLines = rawHints.map(toEvalHintLine);
        const elapsedMs = roundNum(performance.now() - startMs, 3);
        const failureSignature = buildEvalFailureSignature({
          refusals,
          hints: hintLines,
          bodies: [],
          interferingPairs: [],
          hardRequirementFailed: false,
        });
        const verdict: EvalVerdictLine = {
          kind: 'verdict',
          schema: EVAL_LOOP_SCHEMA,
          version: EVAL_LOOP_VERSION,
          ok: false,
          exitCode: 1,
          revision: revisionOf(baseDoc),
          digest: digestOf(baseDoc),
          elapsedMs,
          evalPassCount,
          routedVia,
          bodyCount: 0,
          hintCount: hintLines.length,
          interferingPairs: [],
          minClearanceMm: null,
          requirements: { present: false, ok: true, hardFail: false, passCount: 0, failCount: 0, unknownCount: 0 },
          failureSignature,
          refusals,
          wrote: [],
        };
        return {
          bodies: [],
          hints: hintLines,
          verdict,
          doc: baseDoc,
          ndjson: formatEvalNdjson([], hintLines, verdict),
        };
      }
    } else {
      const validation = validateRunScriptRequest(
        { source, profile: 'full', allowAssembly },
        revisionOf(baseDoc),
      );
      if (!validation.ok && validation.rejection) {
        refusals.push({
          code: validation.rejection.code.toUpperCase(),
          message: validation.rejection.message,
          details: {
            line: validation.rejection.line,
            atomic: true,
            applied: false,
          },
        });
        const hintLines: EvalHintLine[] = [];
        const elapsedMs = roundNum(performance.now() - startMs, 3);
        const failureSignature = buildEvalFailureSignature({
          refusals,
          hints: hintLines,
          bodies: [],
          interferingPairs: [],
          hardRequirementFailed: false,
        });
        const verdict: EvalVerdictLine = {
          kind: 'verdict',
          schema: EVAL_LOOP_SCHEMA,
          version: EVAL_LOOP_VERSION,
          ok: false,
          exitCode: 1,
          revision: revisionOf(baseDoc),
          digest: digestOf(baseDoc),
          elapsedMs,
          evalPassCount,
          routedVia,
          bodyCount: 0,
          hintCount: 0,
          interferingPairs: [],
          minClearanceMm: null,
          requirements: { present: false, ok: true, hardFail: false, passCount: 0, failCount: 0, unknownCount: 0 },
          failureSignature,
          refusals,
          wrote: [],
        };
        return {
          bodies: [],
          hints: hintLines,
          verdict,
          doc: baseDoc,
          ndjson: formatEvalNdjson([], hintLines, verdict),
        };
      }

      const initBodies = baseDoc.nodes.length > 0
        ? (() => {
            const ev = runMemoizedEval(baseDoc);
            return ev.ok ? ev.bodies : [];
          })()
        : [];
      const chatState: ChatState = { doc: baseDoc, bodies: initBodies };
      const scriptRes = await executeModelScript(dispatchTool, chatState, source, asyncEvalFn, {
        dryRun: false,
        allowAssembly,
      });
      if (scriptRes.semanticHints.length > 0) {
        rawHints.push(...scriptRes.semanticHints);
      }
      if (!scriptRes.ok) {
        refusals.push({
          code: scriptRes.code.toUpperCase(),
          message: scriptRes.message,
          details: {
            line: scriptRes.line,
            col: scriptRes.col,
            atomic: true,
            applied: false,
          },
        });
        const hintLines = rawHints.map(toEvalHintLine);
        const elapsedMs = roundNum(performance.now() - startMs, 3);
        const failureSignature = buildEvalFailureSignature({
          refusals,
          hints: hintLines,
          bodies: [],
          interferingPairs: [],
          hardRequirementFailed: false,
        });
        const verdict: EvalVerdictLine = {
          kind: 'verdict',
          schema: EVAL_LOOP_SCHEMA,
          version: EVAL_LOOP_VERSION,
          ok: false,
          exitCode: 1,
          revision: revisionOf(baseDoc),
          digest: digestOf(baseDoc),
          elapsedMs,
          evalPassCount,
          routedVia,
          bodyCount: 0,
          hintCount: hintLines.length,
          interferingPairs: [],
          minClearanceMm: null,
          requirements: { present: false, ok: true, hardFail: false, passCount: 0, failCount: 0, unknownCount: 0 },
          failureSignature,
          refusals,
          wrote: [],
        };
        return {
          bodies: [],
          hints: hintLines,
          verdict,
          doc: baseDoc,
          ndjson: formatEvalNdjson([], hintLines, verdict),
        };
      }
      targetDoc = scriptRes.evaluatedState.doc;
      finalBodies = scriptRes.evaluatedState.bodies;
      scriptEvaluatedAlready = true;
      // Seed evalMemo for the final evaluated document so downstream checks never re-evaluate
      const finalRev = revisionOf(targetDoc);
      if (!evalMemo.has(finalRev)) {
        evalMemo.set(finalRev, { ok: true, revision: 0, bodies: [...finalBodies], wallTime: 0 });
      }
    }
  }

  // 2. Single final evaluation pass (skipped if script execution already produced final bodies)
  if (!scriptEvaluatedAlready) {
    const evaluated = runMemoizedEval(targetDoc);
    if (!evaluated.ok) {
      refusals.push(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
      const hintLines = rawHints.map(toEvalHintLine);
      const elapsedMs = roundNum(performance.now() - startMs, 3);
      const failureSignature = buildEvalFailureSignature({
        refusals,
        hints: hintLines,
        bodies: [],
        interferingPairs: [],
        hardRequirementFailed: false,
      });
      const verdict: EvalVerdictLine = {
        kind: 'verdict',
        schema: EVAL_LOOP_SCHEMA,
        version: EVAL_LOOP_VERSION,
        ok: false,
        exitCode: 1,
        revision: revisionOf(targetDoc),
        digest: digestOf(targetDoc),
        elapsedMs,
        evalPassCount,
        routedVia,
        bodyCount: 0,
        hintCount: hintLines.length,
        interferingPairs: [],
        minClearanceMm: null,
        requirements: { present: false, ok: true, hardFail: false, passCount: 0, failCount: 0, unknownCount: 0 },
        failureSignature,
        refusals,
        wrote: [],
      };
      return {
        bodies: [],
        hints: hintLines,
        verdict,
        doc: targetDoc,
        ndjson: formatEvalNdjson([], hintLines, verdict),
      };
    }
    finalBodies = evaluated.bodies;
  }

  // Post-eval static hints for standalone document eval (avoid duplicating script step hints)
  if (options.source === undefined) {
    const staticHints = detectPostEvalBodyHints(finalBodies);
    if (staticHints.length > 0) rawHints.push(...staticHints);
  }

  // 3. Per-body strict B-Rep topology & mass/bbox metrics (snapshot cached once per unique revision)
  const snapByRev = new Map<string, ReturnType<typeof snapshotOf>>();
  const getSnap = (d: StudioDoc): ReturnType<typeof snapshotOf> => {
    const rev = revisionOf(d);
    let snap = snapByRev.get(rev);
    if (!snap) {
      snap = snapshotOf(d);
      snapByRev.set(rev, snap);
    }
    return snap;
  };

  const bodyLines: EvalBodyLine[] = [];
  const rootBrepEntries: Array<{ key: string; brep: Brep }> = [];
  let allBrepsValid = true;

  if (targetDoc.nodes.length > 0) {
    try {
      const rootSnap = getSnap(targetDoc);
      const sortedFinal = [...finalBodies].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const snapCheckByKey = new Map<string, { check: ReturnType<typeof checkOutput>; brep?: Brep }>();
      rootSnap.outputs.forEach((output, idx) => {
        const matchedBody = finalBodies[idx];
        const check = checkOutput(output);
        const key = matchedBody?.key ?? output.id;
        snapCheckByKey.set(key, { check, brep: output.brep });
        if (output.brep) rootBrepEntries.push({ key, brep: output.brep });
      });

      for (const body of sortedFinal) {
        const entry = snapCheckByKey.get(body.key);
        const check = entry?.check;
        const brep = entry?.brep;
        const openShells = body.topology?.openShells ?? 0;
        const boundaryEdges = body.topology?.boundaryEdges ?? 0;
        const valid = check ? check.valid : true;
        const issues = check ? [...check.issues] : [];
        const watertight = valid && openShells === 0 && boundaryEdges === 0;
        const manifold = watertight && !issues.some(i => /non-manifold|open shell/i.test(i));
        if (!valid) {
          allBrepsValid = false;
          refusals.push({
            code: 'BREP_INVALID',
            message: `Body "${body.key}" failed strict B-Rep validation (${issues.length} issue(s)).`,
            details: { body: body.key, issues },
          });
        }
        const maxGapMm = check
          ? roundNum(Math.max(check.maximumVertexGap, check.maximumPcurveGap, check.maximumEdgeSurfaceGap), 9)
          : 0;
        const eulerGenus = check ? check.topology.map(t => t.genus) : [];
        let bboxMin: [number, number, number] = [...body.mesh.bounds.min];
        let bboxMax: [number, number, number] = [...body.mesh.bounds.max];
        if (brep) {
          const bb = brepEnclosingBounds(brep);
          if (bb.min.every(Number.isFinite) && bb.max.every(Number.isFinite)) {
            const meshOk = bboxMin.every(Number.isFinite) && bboxMax.every(Number.isFinite);
            bboxMin = meshOk
              ? [Math.min(bboxMin[0], bb.min[0]), Math.min(bboxMin[1], bb.min[1]), Math.min(bboxMin[2], bb.min[2])]
              : [...bb.min];
            bboxMax = meshOk
              ? [Math.max(bboxMax[0], bb.max[0]), Math.max(bboxMax[1], bb.max[1]), Math.max(bboxMax[2], bb.max[2])]
              : [...bb.max];
          }
        }
        const name = targetDoc.bodies?.[body.key]?.name;
        bodyLines.push({
          kind: 'body',
          key: body.key,
          ...(name ? { name } : {}),
          scope: 'base',
          family: body.family,
          valid,
          watertight,
          manifold,
          pieces: body.pieces ?? 1,
          shells: check ? check.counts.shells : 1,
          openShells,
          boundaryEdges,
          genus: eulerGenus.length === 1 ? eulerGenus[0] : (eulerGenus[0] ?? null),
          eulerGenus,
          faces: check ? check.counts.faces : body.mesh.faces.length,
          edges: check ? check.counts.edges : body.mesh.edges.length,
          vertices: check ? check.counts.vertices : Math.floor(body.mesh.positions.length / 3),
          maxGapMm,
          volumeMm3: typeof body.volume === 'number' && Number.isFinite(body.volume) ? roundNum(body.volume, 6) : null,
          areaMm2: typeof body.area === 'number' && Number.isFinite(body.area) ? roundNum(body.area, 6) : null,
          bboxMm: { min: roundVec3(bboxMin, 6), max: roundVec3(bboxMax, 6) },
          issues,
        });
      }
    } catch (err) {
      allBrepsValid = false;
      refusals.push(toCliRefusal(err, 'BREP_INVALID'));
    }
  }

  // 4. Assembly mate solve, solid interference & clearance (using cached snapshots; zero redundant evaluateDoc!)
  const hasAssembly = (targetDoc.instances?.length ?? 0) > 0 || (targetDoc.mates?.length ?? 0) > 0;
  const interferingPairs: EvalInterferingPair[] = [];
  let minClearanceMm: number | null = null;
  let assemblyOk = true;

  if (hasAssembly) {
    const solved = solveDoc(targetDoc);
    if (solved.problems.length > 0) {
      assemblyOk = false;
      refusals.push({
        code: 'ASSEMBLY_SOLVE_FAILED',
        message: solved.problems[0]?.reason ?? 'Assembly mate solve failed.',
        details: { problemCount: solved.problems.length, problems: solved.problems },
      });
    }

    type PlacedSolid = {
      partId: string;
      brep: Brep;
      R: MutMat3;
      t: MutVec3;
      min: MutVec3;
      max: MutVec3;
      worldBrep?: Brep;
    };
    const placedSolids: PlacedSolid[] = [];
    const seenInstCheckRevs = new Set<string>();

    const collectPlaced = (
      partDoc: StudioDoc,
      partId: string,
      scope: string,
      parentR: MutMat3,
      parentT: MutVec3,
    ): void => {
      if (partDoc.nodes.length > 0) {
        const snap = getSnap(partDoc);
        const rev = revisionOf(partDoc);
        const shouldRecordInstanceBody = scope !== 'base' && !seenInstCheckRevs.has(`${scope}:${rev}`);
        if (shouldRecordInstanceBody) seenInstCheckRevs.add(`${scope}:${rev}`);

        for (const out of snap.outputs) {
          if (shouldRecordInstanceBody) {
            const chk = checkOutput(out);
            const edgeUses = new Map<string, number>();
            for (const ce of out.brep.coedges) {
              edgeUses.set(ce.edge, (edgeUses.get(ce.edge) ?? 0) + 1);
            }
            let boundaryEdges = 0;
            for (const count of edgeUses.values()) {
              if (count === 1) boundaryEdges += 1;
            }
            const openShells = out.brep.shells.filter(s => s.closed === false).length;
            const watertight = chk.valid && openShells === 0 && boundaryEdges === 0;
            const manifold = watertight && !chk.issues.some(i => /non-manifold|open shell/i.test(i));
            if (!chk.valid) {
              allBrepsValid = false;
              refusals.push({
                code: 'BREP_INVALID',
                message: `Instance "${scope}" output "${out.id}" failed strict B-Rep validation.`,
                details: { scope, outputId: out.id, issues: chk.issues },
              });
            }
            const bb = worldBoundsOfBrep(out.brep, parentR, parentT);
            const mp = out.brep.bodies.some(b => b.kind === 'solid') ? brepMassProperties(out.brep, 1) : null;
            const eulerGenus = chk.topology.map(t => t.genus);
            bodyLines.push({
              kind: 'body',
              key: `${scope}/${out.id}`,
              scope,
              family: 'solid',
              valid: chk.valid,
              watertight,
              manifold,
              pieces: Math.max(1, chk.counts.bodies),
              shells: chk.counts.shells,
              openShells,
              boundaryEdges,
              genus: eulerGenus.length === 1 ? eulerGenus[0] : (eulerGenus[0] ?? null),
              eulerGenus,
              faces: chk.counts.faces,
              edges: chk.counts.edges,
              vertices: chk.counts.vertices,
              maxGapMm: roundNum(Math.max(chk.maximumVertexGap, chk.maximumPcurveGap, chk.maximumEdgeSurfaceGap), 9),
              volumeMm3: mp && Number.isFinite(mp.volume) ? roundNum(mp.volume, 6) : null,
              areaMm2: null,
              bboxMm: { min: roundVec3(bb.min, 6), max: roundVec3(bb.max, 6) },
              issues: [...chk.issues],
            });
          }

          if (out.brep.bodies.some(b => b.kind === 'solid') && out.brep.vertices.length > 0) {
            const { min, max } = worldBoundsOfBrep(out.brep, parentR, parentT);
            placedSolids.push({ partId, brep: out.brep, R: [...parentR], t: [...parentT], min, max });
          }
        }
      }
      for (const inst of partDoc.instances ?? []) {
        if (inst.hidden) continue;
        const localR = rotationMatrix(inst.rotation);
        const worldR = matMul(parentR, localR);
        const rOff = applyMat3(parentR, inst.position);
        const worldT: MutVec3 = [parentT[0] + rOff[0], parentT[1] + rOff[1], parentT[2] + rOff[2]];
        const childScope = scope === 'base' ? inst.id : `${scope}/${inst.id}`;
        collectPlaced((inst as PartInstance).doc, partId === 'base' ? inst.id : partId, childScope, worldR, worldT);
      }
    };

    collectPlaced(solved.doc, 'base', 'base', IDENTITY_MAT3, [0, 0, 0]);

    const getWorldBrep = (s: PlacedSolid): Brep => {
      if (!s.worldBrep) {
        const isId =
          s.t[0] === 0 && s.t[1] === 0 && s.t[2] === 0
          && s.R[0] === 1 && s.R[4] === 1 && s.R[8] === 1
          && s.R[1] === 0 && s.R[2] === 0 && s.R[3] === 0 && s.R[5] === 0 && s.R[6] === 0 && s.R[7] === 0;
        s.worldBrep = isId ? s.brep : transformBrep(s.brep, { matrix: [...s.R], offset: [...s.t] });
      }
      return s.worldBrep;
    };

    const pairOverlap = new Map<string, { a: string; b: string; overlap: number }>();
    for (let i = 0; i < placedSolids.length; i++) {
      const A = placedSolids[i];
      for (let j = i + 1; j < placedSolids.length; j++) {
        const B = placedSolids[j];
        if (A.partId === B.partId) continue;
        const dist = aabbMinDistanceMm(A.min, A.max, B.min, B.max);
        if (minClearanceMm === null || dist < minClearanceMm) {
          minClearanceMm = roundNum(dist, 6);
        }
        const aabbOverlaps =
          A.max[0] > B.min[0] + 1e-6 && B.max[0] > A.min[0] + 1e-6
          && A.max[1] > B.min[1] + 1e-6 && B.max[1] > A.min[1] + 1e-6
          && A.max[2] > B.min[2] + 1e-6 && B.max[2] > A.min[2] + 1e-6;
        if (!aabbOverlaps) continue;
        let vol = 0;
        try {
          const inter = booleanAnalytic(getWorldBrep(A), getWorldBrep(B), 'intersection', { id: 'eval_inter' });
          if (inter && inter.faces.length > 0) {
            const mp = brepMassProperties(inter, 1);
            if (Number.isFinite(mp.volume) && mp.volume > 0) vol = mp.volume;
          }
        } catch {
          vol = 0;
        }
        if (vol > 1e-6) {
          minClearanceMm = 0;
          const a = A.partId < B.partId ? A.partId : B.partId;
          const b = A.partId < B.partId ? B.partId : A.partId;
          const key = `${a}\0${b}`;
          const prev = pairOverlap.get(key);
          if (prev) prev.overlap += vol;
          else pairOverlap.set(key, { a, b, overlap: vol });
        }
      }
    }

    for (const rec of pairOverlap.values()) {
      const overlapMm3 = roundNum(rec.overlap, 6);
      interferingPairs.push({ a: rec.a, b: rec.b, overlapMm3 });
      const mate = findMateForPair(targetDoc, rec.a, rec.b);
      rawHints.push({
        code: 'ASSEMBLY_CLASH_AT_MATE',
        severity: 'error',
        line: null,
        message: `Assembly solid interference between "${rec.a}" and "${rec.b}" (${overlapMm3} mm³)${mate?.id ? ` at mate "${mate.id}"` : ''}.`,
        repairHint: mate?.id
          ? `Adjust mate "${mate.id}" offset/flip or resize mating clearance between "${rec.a}" and "${rec.b}" to eliminate ${overlapMm3} mm³ penetration.`
          : `Adjust placement position/rotation or add a clearance mate between "${rec.a}" and "${rec.b}" to eliminate ${overlapMm3} mm³ penetration.`,
        details: {
          a: rec.a,
          b: rec.b,
          overlapMm3,
          ...(mate?.id ? { mateId: mate.id } : {}),
          ...(mate?.kind ? { mateKind: mate.kind } : {}),
        },
      });
    }

    if (interferingPairs.length > 0 && options.allowInterference !== true) {
      assemblyOk = false;
      const totalOverlapMm3 = roundNum(interferingPairs.reduce((s, p) => s + p.overlapMm3, 0), 6);
      refusals.push({
        code: 'ASSEMBLY_INTERFERENCE',
        message: `Assembly has ${interferingPairs.length} solid interference(s) (total ${totalOverlapMm3} mm³).`,
        details: { interferenceCount: interferingPairs.length, totalOverlapMm3, pairs: interferingPairs },
      });
    }
  } else if (bodyLines.length > 1) {
    // Multi-body single-part clearance estimate between body AABBs
    for (let i = 0; i < bodyLines.length; i++) {
      for (let j = i + 1; j < bodyLines.length; j++) {
        const d = aabbMinDistanceMm(
          bodyLines[i].bboxMm.min,
          bodyLines[i].bboxMm.max,
          bodyLines[j].bboxMm.min,
          bodyLines[j].bboxMm.max,
        );
        if (minClearanceMm === null || d < minClearanceMm) {
          minClearanceMm = roundNum(d, 6);
        }
      }
    }
  }

  // 5. Specification requirements check (reuses memoized asyncEvalFn; zero redundant evaluateDoc!)
  let requirements: EvalVerdictLine['requirements'] = {
    present: false,
    ok: true,
    hardFail: false,
    passCount: 0,
    failCount: 0,
    unknownCount: 0,
  };
  if ((targetDoc.requirements?.length ?? 0) > 0) {
    const spec = await checkSpec(targetDoc, [...finalBodies], asyncEvalFn);
    const hardFail = spec.summary.hard_failing > 0;
    requirements = {
      present: true,
      ok: !hardFail && spec.summary.fail === 0,
      hardFail,
      passCount: spec.summary.pass,
      failCount: spec.summary.fail,
      unknownCount: spec.summary.unknown,
    };
    if (hardFail) {
      refusals.push({
        code: 'REQUIREMENT_FAILED',
        message: `${spec.summary.hard_failing} hard requirement(s) failed.`,
        details: { hardFailing: spec.summary.hard_failing, fail: spec.summary.fail },
      });
    }
  }

  // 6. Optional single-pass exports (--out, --step, --stl, --glb, --drawing-svg)
  const wrote: string[] = [];
  const coreOkBeforeExport = allBrepsValid && assemblyOk;
  if (options.exports && coreOkBeforeExport) {
    const preEvaluated: ExportPreEvaluated = {
      bodies: finalBodies,
      ...(rootBrepEntries.length > 0 ? { breps: rootBrepEntries } : {}),
    };
    try {
      if (options.exports.out) {
        wrote.push((await saveBcadDocumentSafe(options.exports.out, targetDoc)).path);
      }
      if (options.exports.step) {
        wrote.push(exportDocument(targetDoc, { format: 'step', out: options.exports.step, preEvaluated }).out);
      }
      if (options.exports.stl) {
        wrote.push(exportDocument(targetDoc, { format: 'stl', out: options.exports.stl, preEvaluated }).out);
      }
      if (options.exports.glb) {
        wrote.push(exportDocument(targetDoc, { format: 'glb', out: options.exports.glb, preEvaluated }).out);
      }
      if (options.exports.drawingSvg) {
        wrote.push(
          exportDocument(targetDoc, {
            format: 'svg',
            out: options.exports.drawingSvg,
            fourViews: !targetDoc.drawing,
            preEvaluated,
          }).out,
        );
      }
    } catch (err) {
      refusals.push(toCliRefusal(err, 'EXPORT_ERROR'));
    }
  }

  const hintLines = rawHints.map(toEvalHintLine);
  const exportOk = !refusals.some(r => r.code === 'EXPORT_ERROR');
  const coreOk = allBrepsValid && assemblyOk && exportOk;
  const ok = coreOk && !requirements.hardFail;
  const exitCode: 0 | 1 | 3 = !coreOk ? 1 : requirements.hardFail ? 3 : 0;
  const failureSignature = ok
    ? null
    : buildEvalFailureSignature({
        refusals,
        hints: hintLines,
        bodies: bodyLines,
        interferingPairs,
        hardRequirementFailed: requirements.hardFail,
      });

  const verdict: EvalVerdictLine = {
    kind: 'verdict',
    schema: EVAL_LOOP_SCHEMA,
    version: EVAL_LOOP_VERSION,
    ok,
    exitCode,
    revision: revisionOf(targetDoc),
    digest: digestOf(targetDoc),
    elapsedMs: roundNum(performance.now() - startMs, 3),
    evalPassCount,
    routedVia,
    bodyCount: bodyLines.length,
    hintCount: hintLines.length,
    interferingPairs,
    minClearanceMm,
    requirements,
    failureSignature,
    refusals,
    wrote,
  };

  return {
    bodies: bodyLines,
    hints: hintLines,
    verdict,
    doc: targetDoc,
    ndjson: formatEvalNdjson(bodyLines, hintLines, verdict),
  };
}
