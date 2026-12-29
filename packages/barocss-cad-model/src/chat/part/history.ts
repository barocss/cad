// The v2 `model` and `history` groups' handlers and the ops runner they share (R3, moved from chat/tools.ts): a
// batch of ops or a script run on a copy, all or nothing, and the session's checkpoints. The tools' runner comes in as
// `run` (no module imports chat/tools); otherwise verbatim.
import { dimNumber } from '../../doc/dim';
import type { Dim, ModelNode } from '../../doc/types';
import { bodyKeyFor, featureId, nodeIndexOf } from '../../doc/ids';
import { massProperties } from '../../analysis/analysis';
import { measureBetween, type MeasurePick } from '../../app/measure';
import { boundsOf } from '../../engine/bounds';
import { v1Call } from '../groups';
import { resolveEdge, resolveFace, resolveNames } from '../names';
import { parse, runScript, SCRIPT_CODES, SCRIPT_VERSION, type ScriptHost, type ScriptQueryName, type ScriptRun, type Value } from '../script';
import { changeOf, factsOf } from '../observe';
import { newTransactions, OP_IDS, treeDiff, type TreeDiff } from '../transactions';
import { canonical } from '../../util/revision';
import { r6 } from '../../util/round';
import { moveOp } from '../remap';
import type { Op } from '../../engine/schema/proposals';
import { checkSpec, modelHash, sameRecoveryInputs, sameRequirementSuite } from '../spec';
import { verifyReferences } from '../../engine/references';
import { rememberedEvaluate } from '../../engine/evalMemo';
import { BATCHABLE, takesArgument } from '../toolDefinitions';
import { CHAT_COMMANDS } from './features';
import { type ChatState, type Evaluate, type ToolOutcome, type PartRun, type PartHandler, type CallOptions, json, CHECKPOINTS, accept, fail } from '../toolKit';
import { isObj } from '../../util/guards';
import { isRefusal } from '../../engine/refusal';
import {
  detectRefusalSemanticHints,
  detectStepSemanticHints,
  type ScriptSemanticHint,
} from './semanticHints';

/** Ops run in order on a copy, each on what the one before left: the result, or the first refusal (nothing applied). */
export interface OpsRun { cur: ChatState; results: Record<string, unknown>[]; ops: Op[]; /** The feature ids in order before each op kept (O133: what its indices name). */ orders: string[][]; diff: TreeDiff; change: Record<string, unknown>; broken: Record<string, unknown>[] }
export async function runOps(dispatch: PartRun, state: ChatState, input: unknown, evaluate: Evaluate): Promise<{ fail: ToolOutcome } | OpsRun> {
  // (The same ops on the same part again — a proposal accepted or rebased — are the evaluations already made, PERF3 A3.)
  evaluate = rememberedEvaluate(evaluate);
  const ops = Array.isArray(input) ? input : null;
  if (!ops?.length) return { fail: fail(state, 'Pass "ops": a list of {tool, args, opId?}.') };
  const tx = state.tx ?? newTransactions(), results: Record<string, unknown>[] = [], kept: Op[] = [], orders: string[][] = [];
  let cur: ChatState = state;
  for (let k = 0; k < ops.length; k++) {
    let op = ops[k] as Record<string, unknown>;
    if (isObj(op) && typeof op.args === 'string') {
      const trimmed = op.args.trim();
      if (trimmed.startsWith('{')) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (isObj(parsed)) op = { ...op, args: parsed };
        } catch { /* leave intact for validation error */ }
      }
    }
    // (An op may name a consolidated tool, A5.3: it is kept as the v1 call, so a proposal replays the same.)
    if (isObj(op) && typeof op.tool === 'string') { const v1 = v1Call(op.tool, op.args); if (v1 && !('error' in v1)) op = { ...op, tool: v1.name, args: v1.args }; }
    if (!isObj(op) || typeof op.tool !== 'string' || !BATCHABLE.has(op.tool)) return { fail: fail(state, `op ${k}: tool is one of ${[...BATCHABLE].join(', ')}.`, { kept: 'nothing was applied' }) };
    const opId = typeof op.opId === 'string' ? op.opId : undefined, opArgs = isObj(op.args) ? op.args : {};
    if (opId && tx.applied.includes(opId)) { results.push({ op: k, opId, skipped: 'already applied' }); continue; }
    // (Through the dispatcher: a part tool may name an instance with "part", assembly tools are batchable too.)
    const r = await dispatch(cur, op.tool, opArgs, evaluate);
    if (r.isError) {
      let out: Record<string, unknown> = {};
      try { out = JSON.parse(r.content); } catch { /* plain text */ }
      const why = formatRefusalReason(out, r.content);
      return { fail: fail(state, `op ${k} (${op.tool}${opId ? ` ${opId}` : ''}) was refused: ${why} Nothing was applied.`, { failed_op: k, kept: 'nothing was applied' }) };
    }
    orders.push(idsOf(cur.doc.nodes)); cur = r.state; let did: unknown = r.summary; try { did = JSON.parse(r.content).did ?? r.summary; } catch { /* plain text */ }
    results.push({ op: k, ...(opId ? { opId } : {}), did }); kept.push({ tool: op.tool, args: opArgs, ...(opId ? { opId } : {}) });
  }
  const diff = treeDiff(state.doc, cur.doc), change = changeOf(factsOf(state.doc, state.bodies), factsOf(cur.doc, cur.bodies));
  const refs = await verifyReferences(cur.doc, cur.bodies, evaluate), broken = [...refs.problems.map(p => ({ where: p.where, name: p.name, ...(p.candidates.length ? { could_be: p.candidates } : { gone: true }) })), ...refs.changes.map(c => ({ where: c.where, name: c.was, now: c.now }))];
  return { cur, results, ops: kept, orders, diff, change, broken };
}
/** A document's feature ids in order. */
export const idsOf = (nodes: readonly ModelNode[]) => nodes.map((_, i) => featureId(nodes, i));
// Turn commands require an explicit current document revision in the MCP command call.
const scriptCommands = CHAT_COMMANDS.filter(command => command !== 'ruled-turn' && command !== 'smooth-turn');
/** The studio side of a script (A5.2): each call through the dispatcher on the working part, a concise result. */
class ScriptOn implements ScriptHost {
  readonly commands = scriptCommands;
  readonly allowAssembly: boolean;
  readonly semanticHints: ScriptSemanticHint[] = [];
  constructor(
    private readonly dispatch: PartRun,
    public cur: ChatState,
    private readonly evaluate: Evaluate,
    private readonly because: string,
    allowAssembly = true,
  ) {
    this.allowAssembly = allowAssembly;
  }
  indexOf(id: string): number { return nodeIndexOf(this.cur.doc.nodes, id); }
  idAt(index: number): string | null { return Number.isInteger(index) && this.cur.doc.nodes[index] ? featureId(this.cur.doc.nodes, index) : null; }
  /**
   * The body a feature is part of now: the one holding its faces (after holes, a union or a cut, the body it went into),
   * else the body it made (A5.5: `difference([plate, tool])` after the plate's holes; unions in a loop onto one body).
   */
  bodyOf(id: string): string {
    const i = this.indexOf(id), made = i >= 0 ? bodyKeyFor(this.cur.doc.nodes, i) : id, prefix = `${id}.`;
    const holding = this.cur.bodies.filter(b => b.mesh.faces.some(f => f.name.split('+').some(n => n.startsWith(prefix))));
    return holding.length === 1 ? holding[0].key : holding.find(b => b.key === made)?.key ?? holding[0]?.key ?? made;
  }
  private resolveMeasurePick(sel: unknown): { ok: true; body: number; pick: MeasurePick } | { ok: false; why: string } {
    const isEdgeSel = (isObj(sel) && 'between' in sel) || (typeof sel === 'string' && sel.includes('|'));
    const r = isEdgeSel
      ? resolveEdge(this.cur.doc.nodes, this.cur.bodies, sel)
      : resolveFace(this.cur.doc.nodes, this.cur.bodies, typeof sel === 'string' || isObj(sel) ? sel : String(sel));
    if (typeof r === 'string') return { ok: false, why: r };
    if (r.length !== 1) return { ok: false, why: `${JSON.stringify(sel)} matched ${r.length} entities; measurement requires exactly one.` };
    const name = r[0];
    const faceHit = resolveNames(this.cur.bodies, { faces: [name] }).selection.faces[0];
    if (faceHit) return { ok: true, body: faceHit.body, pick: { body: faceHit.body, face: faceHit.face } };
    const edgeHit = resolveNames(this.cur.bodies, { edges: [name] }).selection.edges[0];
    if (edgeHit) return { ok: true, body: edgeHit.body, pick: { body: edgeHit.body, edge: edgeHit.edge } };
    return { ok: false, why: `No face or edge named "${name}" on the part.` };
  }
  private selectBodies(targetKey: unknown): { ok: true; bodies: ChatState['bodies'] } | { ok: false; why: string } {
    if (targetKey === null || targetKey === undefined) return { ok: true, bodies: this.cur.bodies };
    const key = String(targetKey);
    const matched = this.cur.bodies.filter(b => b.key === key);
    if (!matched.length) {
      return { ok: false, why: `No body "${key}" (bodies: ${this.cur.bodies.map(b => b.key).join(', ') || 'none'}).` };
    }
    return { ok: true, bodies: matched };
  }
  async query(name: ScriptQueryName, args: readonly unknown[]): Promise<{ ok: true; value: Value } | { ok: false; why: string }> {
    switch (name) {
      case 'measure_distance':
      case 'measure_angle': {
        const a = this.resolveMeasurePick(args[0]);
        if (!a.ok) return a;
        const b = this.resolveMeasurePick(args[1]);
        if (!b.ok) return b;
        const m = measureBetween(this.cur.bodies[a.body].mesh, a.pick, this.cur.bodies[b.body].mesh, b.pick);
        if (name === 'measure_distance') {
          const d = m.normalDistance ?? m.distance;
          if (!Number.isFinite(d)) return { ok: false, why: 'Distance measurement is not finite.' };
          return { ok: true, value: r6(d) };
        }
        if (m.angle === undefined || !Number.isFinite(m.angle)) {
          return { ok: false, why: 'Angle is not defined between the selected entities.' };
        }
        return { ok: true, value: r6(m.angle) };
      }
      case 'volume': {
        const sel = this.selectBodies(args[0]);
        if (!sel.ok) return sel;
        if (!sel.bodies.length) return { ok: true, value: 0 };
        let sum = 0;
        for (const b of sel.bodies) {
          if (typeof b.volume !== 'number' || !Number.isFinite(b.volume)) {
            return { ok: false, why: `Solid volume is unavailable for body "${b.key}".` };
          }
          sum += b.volume;
        }
        return { ok: true, value: r6(sum) };
      }
      case 'mass': {
        const sel = this.selectBodies(args[0]);
        if (!sel.ok) return sel;
        if (!sel.bodies.length) return { ok: true, value: 0 };
        const rows = massProperties(this.cur.doc, sel.bodies) as Array<{ mass?: unknown }>;
        let sum = 0;
        for (const row of rows) {
          if (typeof row.mass !== 'number' || !Number.isFinite(row.mass)) {
            return { ok: false, why: 'Mass measurement is unavailable for the selected body.' };
          }
          sum += row.mass;
        }
        return { ok: true, value: r6(sum) };
      }
      case 'bbox': {
        const sel = this.selectBodies(args[0]);
        if (!sel.ok) return sel;
        if (!sel.bodies.length) return { ok: false, why: 'There is no solid body to compute bbox.' };
        const { min, max } = boundsOf(sel.bodies);
        if (!min.every(Number.isFinite) || !max.every(Number.isFinite)) {
          return { ok: false, why: 'Bounding box coordinates are not finite.' };
        }
        const width = r6(max[0] - min[0]);
        const depth = r6(max[1] - min[1]);
        const height = r6(max[2] - min[2]);
        return {
          ok: true,
          value: {
            min: [r6(min[0]), r6(min[1]), r6(min[2])],
            max: [r6(max[0]), r6(max[1]), r6(max[2])],
            width,
            depth,
            height,
            size: [width, depth, height],
          },
        };
      }
      case 'requirements_check': {
        if (!this.cur.doc.requirements?.length) {
          return {
            ok: true,
            value: { ok: true, pass: 0, fail: 0, unknown: 0, hard_failing: 0, failures: [] },
          };
        }
        const report = await checkSpec(this.cur.doc, this.cur.bodies, this.evaluate);
        return {
          ok: true,
          value: {
            ok: report.summary.fail === 0 && report.summary.unknown === 0,
            pass: report.summary.pass,
            fail: report.summary.fail,
            unknown: report.summary.unknown,
            hard_failing: report.summary.hard_failing,
            failures: report.failures.map(f => ({
              req_id: f.req_id,
              check: f.check,
              measured: typeof f.measured === 'number' && Number.isFinite(f.measured) ? f.measured : null,
              expected: f.expected,
              delta: typeof f.delta === 'number' && Number.isFinite(f.delta) ? f.delta : null,
            })),
          },
        };
      }
      case 'feature_props': {
        const id = String(args[0] ?? '');
        const idx = this.indexOf(id);
        if (idx < 0 || !this.cur.doc.nodes[idx]) return { ok: false, why: `No feature "${id}" in the part.` };
        const node = this.cur.doc.nodes[idx] as ModelNode & Record<string, unknown>;
        const bKey = this.bodyOf(id);
        const body = this.cur.bodies.find(b => b.key === bKey);
        const params: Record<string, Value> = {};
        for (const [k, raw] of Object.entries(node)) {
          if (k === 'id' || k === 'kind' || k === 'suppressed' || k === 'sigs' || k === 'rematched' || k === 'held' || k === 'made') continue;
          if (typeof raw === 'number' && Number.isFinite(raw)) params[k] = r6(raw);
          else if (typeof raw === 'boolean' || typeof raw === 'string') params[k] = raw;
          else if (isObj(raw) && typeof raw.param === 'string') {
            const resolved = dimNumber(raw as unknown as Dim, this.cur.doc.parameters);
            params[k] = Number.isFinite(resolved) ? r6(resolved) : raw.param;
          }
        }
        return {
          ok: true,
          value: {
            id,
            index: idx,
            kind: node.kind,
            suppressed: Boolean(node.suppressed),
            body: body ? body.key : null,
            volume: body && typeof body.volume === 'number' && Number.isFinite(body.volume) ? r6(body.volume) : null,
            faceCount: body ? body.mesh.faces.length : 0,
            edgeCount: body ? body.mesh.edges.length : 0,
            params,
          },
        };
      }
      case 'face_props': {
        const sel = args[0];
        const r = resolveFace(this.cur.doc.nodes, this.cur.bodies, typeof sel === 'string' || isObj(sel) ? sel : String(sel));
        if (typeof r === 'string') return { ok: false, why: r };
        if (r.length !== 1) return { ok: false, why: `face_props requires a single face, matched ${r.length}.` };
        const hit = resolveNames(this.cur.bodies, { faces: [r[0]] }).selection.faces[0];
        if (!hit) return { ok: false, why: `No face "${r[0]}" on the part.` };
        const b = this.cur.bodies[hit.body];
        const f = b.mesh.faces[hit.face];
        return {
          ok: true,
          value: {
            name: f.name,
            kind: f.kind,
            area: Number.isFinite(f.area) ? r6(f.area) : 0,
            normal: f.normal.every(Number.isFinite) ? [r6(f.normal[0]), r6(f.normal[1]), r6(f.normal[2])] : null,
            center: f.centroid.every(Number.isFinite) ? [r6(f.centroid[0]), r6(f.centroid[1]), r6(f.centroid[2])] : null,
            radius: typeof f.radius === 'number' && Number.isFinite(f.radius) ? r6(f.radius) : null,
            body: b.key,
          },
        };
      }
    }
  }
  async call(
    tool: string,
    args: Record<string, unknown>,
    meta?: { readonly line: number; readonly col: number },
  ): Promise<{ ok: true; added: string[]; did: string; part?: string } | { ok: false; why: string }> {
    const scopePart = typeof args.part === 'string' && args.part !== 'base' ? args.part : null;
    const beforeBodies = this.cur.bodies;
    const was = scopePart
      ? (this.cur.doc.instances?.find(i => i.id === scopePart)?.doc.nodes ?? [])
      : this.cur.doc.nodes;
    const before = new Set<string>();
    for (let i = 0; i < was.length; i++) before.add(featureId(was, i));
    // (Concise results and the script's reason, on the tools that take them: A9-3 refuses an argument a tool does not.)
    const v1 = v1Call(tool, args), named = v1 && !('error' in v1) ? v1.name : tool;
    const r = await this.dispatch(this.cur, tool, { ...args, ...(takesArgument(named, 'response_format') ? { response_format: 'concise' } : {}), ...(this.because && takesArgument(named, 'because') ? { because: this.because } : {}) }, this.evaluate);
    let out: Record<string, unknown> = {}; try { out = JSON.parse(r.content); } catch { /* plain text */ }
    if (r.isError) {
      const reason = formatRefusalReason(out, r.content);
      const refusalHints = detectRefusalSemanticHints({
        tool,
        args,
        line: meta?.line ?? null,
        reason,
        beforeBodies,
      });
      if (refusalHints.length > 0) this.semanticHints.push(...refusalHints);
      return { ok: false, why: reason };
    }
    this.cur = r.state;
    const stepHints = detectStepSemanticHints({
      tool,
      args,
      line: meta?.line ?? null,
      beforeBodies,
      afterBodies: r.state.bodies,
    });
    if (stepHints.length > 0) this.semanticHints.push(...stepHints);
    const now = scopePart
      ? (r.state.doc.instances?.find(i => i.id === scopePart)?.doc.nodes ?? [])
      : r.state.doc.nodes;
    const added: string[] = [];
    for (let i = 0; i < now.length; i++) if (!before.has(featureId(now, i))) added.push(featureId(now, i));
    return { ok: true, added, did: String(out.did ?? r.summary), ...(typeof out.part === 'string' ? { part: out.part } : {}) };
  }
}
/** A script run on a copy (A5.2): the part it leaves, its calls by line, the names it set; or the first problem, typed with its line (nothing applied). */
async function runScriptOn(
  dispatch: PartRun,
  state: ChatState,
  source: unknown,
  evaluate: Evaluate,
  because: string,
  allowAssembly = true,
): Promise<{ fail: ToolOutcome; semanticHints: ScriptSemanticHint[] } | { cur: ChatState; calls: ScriptRun['calls']; names: Record<string, string>; queriesUsed: ScriptRun['queriesUsed']; diff: TreeDiff; change: Record<string, unknown>; broken: Record<string, unknown>[]; semanticHints: ScriptSemanticHint[] }> {
  if (typeof source !== 'string' || !source.trim()) return { fail: fail(state, 'Pass "source": the script (its language is in the tool description).'), semanticHints: [] };
  const host = new ScriptOn(dispatch, state, rememberedEvaluate(evaluate), because, allowAssembly);
  let run: ScriptRun;
  try { run = await runScript(parse(source), host); } catch (e) {
    if (!isRefusal(e, ...SCRIPT_CODES)) throw e;
    return {
      fail: fail(state, `${e.message}${e.code === 'REFUSED' ? '' : '.'} Nothing was applied.`, { code: `script_${e.code.toLowerCase()}`, line: e.details?.line, col: e.details?.col, kept: 'nothing was applied' }),
      semanticHints: host.semanticHints,
    };
  }
  const cur = host.cur, diff = treeDiff(state.doc, cur.doc), change = changeOf(factsOf(state.doc, state.bodies), factsOf(cur.doc, cur.bodies));
  const refs = await verifyReferences(cur.doc, cur.bodies, evaluate), broken = [...refs.problems.map(p => ({ where: p.where, name: p.name, ...(p.candidates.length ? { could_be: p.candidates } : { gone: true }) })), ...refs.changes.map(c => ({ where: c.where, name: c.was, now: c.now }))];
  return { cur, calls: run.calls, names: run.names, queriesUsed: run.queriesUsed, diff, change, broken, semanticHints: host.semanticHints };
}

export interface ExecuteModelScriptOptions {
  readonly dryRun?: boolean;
  readonly allowAssembly?: boolean;
  readonly because?: string;
}

export type ExecuteModelScriptResult =
  | {
      readonly ok: true;
      readonly dryRun: boolean;
      readonly script: typeof SCRIPT_VERSION;
      readonly state: ChatState;
      /** Final evaluated state (even when `dryRun: true`, so single-pass callers can inspect bodies without re-evaluating). */
      readonly evaluatedState: ChatState;
      readonly bodyCount: number;
      readonly volumeMm3: number | null;
      readonly calls: ScriptRun['calls'];
      readonly names: Record<string, string>;
      readonly queriesUsed: readonly ScriptQueryName[];
      readonly semanticHints: readonly ScriptSemanticHint[];
      readonly diff: TreeDiff;
      readonly change: Record<string, unknown>;
      readonly broken: Record<string, unknown>[];
      readonly facts: ReturnType<typeof factsOf>;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly line: number | null;
      readonly col: number | null;
      readonly semanticHints: readonly ScriptSemanticHint[];
      readonly state: ChatState;
    };

/**
 * Programmatic entry point for executing a `barocss-cad-script-v1` script atomically
 * with full read-only query support and explicit assembly-scope boundary (#4792).
 */
export async function executeModelScript(
  dispatch: PartRun,
  state: ChatState,
  source: string,
  evaluate: Evaluate,
  options: ExecuteModelScriptOptions = {},
): Promise<ExecuteModelScriptResult> {
  const dryRun = options.dryRun === true;
  const allowAssembly = options.allowAssembly ?? false;
  const run = await runScriptOn(dispatch, state, source, evaluate, options.because ?? '', allowAssembly);
  if ('fail' in run) {
    let parsed: Record<string, unknown> = {};
    try { parsed = JSON.parse(run.fail.content) as Record<string, unknown>; } catch { /* plain text */ }
    return {
      ok: false,
      code: typeof parsed.code === 'string' ? parsed.code : 'script_refused',
      message: formatRefusalReason(parsed, run.fail.content),
      line: typeof parsed.line === 'number' ? parsed.line : null,
      col: typeof parsed.col === 'number' ? parsed.col : null,
      semanticHints: run.semanticHints,
      state,
    };
  }
  let volSum = 0;
  let hasVol = false;
  for (const b of run.cur.bodies) {
    if (typeof b.volume === 'number' && Number.isFinite(b.volume)) {
      volSum += b.volume;
      hasVol = true;
    }
  }
  return {
    ok: true,
    dryRun,
    script: SCRIPT_VERSION,
    state: dryRun ? state : run.cur,
    evaluatedState: run.cur,
    bodyCount: run.cur.bodies.length,
    volumeMm3: hasVol ? r6(volSum) : null,
    calls: run.calls,
    names: run.names,
    queriesUsed: run.queriesUsed,
    semanticHints: run.semanticHints,
    diff: run.diff,
    change: run.change,
    broken: run.broken,
    facts: factsOf(run.cur.doc, run.cur.bodies),
  };
}

/**
 * Ops made on one state replayed one at a time on another (O133): each moved first (`moveOp`: the indices it names by
 * the ids they had — `orders`, the ids in order before each op — and the ids the ops made themselves as the ones the
 * replay hands out), then run. The ops as moved, or the first that names a feature gone or is refused.
 */
export async function moveOpsWith(dispatch: PartRun, state: ChatState, ops: readonly Op[], orders: readonly (readonly string[])[], evaluate: Evaluate, ids: Map<string, string> = new Map(), made?: readonly (readonly string[])[]): Promise<{ ops: Op[]; state: ChatState } | { error: string; op: number; ops: Op[] }> {
  let cur: ChatState = { ...state, policy: undefined };
  const out: Op[] = [];
  for (let k = 0; k < ops.length; k++) {
    const before = idsOf(cur.doc.nodes), { op, missing } = moveOp(ops[k], { from: orders[k] ?? before, to: before, ids });
    // (Stopped at the first that does not apply: the rest moved as far as known, not run.)
    const rest = () => [...out, op, ...ops.slice(k + 1).map((o, j) => moveOp(o, { from: orders[k + 1 + j] ?? before, to: before, ids }).op)];
    if (missing.length) return { error: `op ${k} (${op.tool}) names ${[...new Set(missing)].join(', ')}, which the part no longer has`, op: k, ops: rest() };
    const r = await dispatch(cur, op.tool, op.args ?? {}, evaluate);
    if (r.isError) return { error: `op ${k} (${op.tool}) was refused: ${errorOf(r)}`, op: k, ops: rest() };
    // (The ids it made, in the order made, are the ones it made where it was made: what later ops name.)
    const now = idsOf(r.state.doc.nodes), had = new Set(before), madeHere = now.filter(x => !had.has(x));
    const was = new Set(orders[k] ?? []), madeThere = made?.[k] ?? (orders[k + 1] ?? []).filter(x => !was.has(x));
    madeThere.forEach((x, i) => { if (madeHere[i] && madeHere[i] !== x) ids.set(x, madeHere[i]); });
    out.push(op); cur = r.state;
  }
  return { ops: out, state: cur };
}

function formatRefusalReason(out: Record<string, unknown>, fallback: string): string {
  const err = typeof out.error === 'string' ? out.error : fallback;
  const detail = typeof out.detail === 'string' ? out.detail.trim() : '';
  if (detail && !err.includes(detail)) return `${err} Detail: ${detail.slice(0, 280)}`;
  return err;
}

export const errorOf = (o: ToolOutcome) => {
  try { return formatRefusalReason(JSON.parse(o.content), o.content); } catch { return o.content; }
};

async function applyOpsTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, _options: CallOptions, dispatch: PartRun): Promise<ToolOutcome> {
  // All or nothing: each op runs on what the one before left; one refusal and nothing is applied.
  const tx = state.tx ?? newTransactions(), dry = args.dryRun === true, run = await runOps(dispatch, state, args.ops, evaluate);
  if ('fail' in run) return run.fail;
  const { cur, results, diff, change, broken } = run;
  const body = { ...(dry ? { dryRun: true, would_apply: results } : { ok: true, applied: results }), diff, change, ...(broken.length ? { broken_references: broken } : {}) };
  if (dry) return { state, content: json(body), isError: false, changed: false, summary: `dry run: ${results.length} ops` };
  const applied = [...tx.applied, ...results.flatMap(r => typeof r.opId === 'string' && !r.skipped ? [r.opId] : [])].slice(-OP_IDS);
  // The feature diff is for display; approval and saving must cover the whole document.
  return { state: { ...cur, tx: { ...tx, applied } }, content: json({ ...body, facts: factsOf(cur.doc, cur.bodies) }), isError: false, changed: canonical(state.doc) !== canonical(cur.doc), summary: `${results.length} ops applied` };
}
const FORBIDDEN_CHECKPOINT_KEYS = new Set(['__proto__', 'constructor', 'prototype', 'current', 'best']);

async function runScriptTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions, dispatch: PartRun): Promise<ToolOutcome> {
  // (A5.2, O10: a script's commands and features as one change, all or nothing, as apply_ops.)
  const dry = args.dryRun === true;
  const allowAssembly = args.allowAssembly === undefined ? true : args.allowAssembly === true;
  const run = await runScriptOn(dispatch, state, args.source, evaluate, options.because, allowAssembly);
  if ('fail' in run) return run.fail;
  const { cur, calls, names, queriesUsed, diff, change, broken } = run;
  const body = { ...(dry ? { dryRun: true } : { ok: true }), script: SCRIPT_VERSION, calls, names, ...(queriesUsed.length ? { queries_used: queriesUsed } : {}), diff, change, ...(broken.length ? { broken_references: broken } : {}) };
  if (dry) return { state, content: json(body), isError: false, changed: false, summary: `dry run: a script of ${calls.length} calls` };
  return { state: cur, content: json({ ...body, facts: factsOf(cur.doc, cur.bodies) }), isError: false, changed: canonical(state.doc) !== canonical(cur.doc), summary: `a script of ${calls.length} calls` };
}
async function checkpointTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  const label = String(args.name ?? '');
  if (!label || FORBIDDEN_CHECKPOINT_KEYS.has(label)) {
    return fail(state, 'A checkpoint takes a valid non-reserved name.');
  }
  const tx = state.tx ?? newTransactions(), names = Object.keys(tx.checkpoints).filter(n => n !== label);
  const checkpoints = Object.create(null) as Record<string, typeof state.doc>;
  for (const n of names.slice(-(CHECKPOINTS - 1))) checkpoints[n] = tx.checkpoints[n];
  checkpoints[label] = state.doc;
  return { state: { ...state, tx: { ...tx, checkpoints } }, content: json({ ok: true, checkpoint: label, model_hash: modelHash(state.doc), checkpoints: Object.keys(checkpoints) }), isError: false, changed: false, summary: `checkpoint ${label}` };
}
async function restoreTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const label = String(args.name ?? '');
  const cps = state.tx?.checkpoints;
  const doc = cps && Object.prototype.hasOwnProperty.call(cps, label) ? cps[label] : undefined;
  if (!doc) return fail(state, `No checkpoint "${label}"; checkpoints: ${Object.keys(cps ?? {}).join(', ') || 'none'}.`);
  return accept(state, doc, evaluate, options, `restored checkpoint ${label}`, { diff: treeDiff(state.doc, doc) });
}
async function diffTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  const cps = state.tx?.checkpoints;
  const pick = (n: unknown) => {
    if (n === undefined || n === 'current') return state.doc;
    if (n === 'best') return state.policy?.best?.doc;
    const key = String(n);
    return cps && Object.prototype.hasOwnProperty.call(cps, key) ? cps[key] : undefined;
  };
  const a = pick(args.from), b = pick(args.to);
  if (!a || !b) return fail(state, `from and to are checkpoint names, "best" or "current" (checkpoints: ${Object.keys(cps ?? {}).join(', ') || 'none'}).`);
  return { state, content: json({ from: args.from ?? 'current', to: args.to ?? 'current', diff: treeDiff(a, b) }), isError: false, changed: false, summary: 'diff' };
}
async function restoreBestTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const best = state.policy?.best;
  if (!best) return fail(state, 'No checked snapshot yet: run check_spec first.');
  if (!sameRequirementSuite(best.doc, state.doc)) return fail(state, 'The requirements have changed: run check_spec before restoring the best snapshot.');
  if (sameRecoveryInputs(best.doc, state.doc)) return fail(state, 'The part is the best snapshot already.');
  const hardStatus = best.hardFulfilled === true ? 'hard requirements fulfilled' : 'hard requirements unmet or unknown';
  const next = best.doc.requirements === state.doc.requirements ? best.doc : { ...best.doc, requirements: state.doc.requirements };
  return accept(state, next, evaluate, options, `restored the best snapshot ${best.hash} (${best.pass} passing, ${hardStatus})`);
}

/** The history group's handlers, by v1 tool name (R3). */
export const HISTORY_HANDLERS: Readonly<Record<string, PartHandler>> = { apply_ops: applyOpsTool, run_script: runScriptTool, checkpoint: checkpointTool, restore: restoreTool, diff: diffTool, restore_best: restoreBestTool };
