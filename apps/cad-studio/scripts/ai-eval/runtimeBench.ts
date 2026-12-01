// Runtime & Dynamic Schema Benchmark Harness (#916, #792):
// Compares `cli-static` (local `claude` CLI + static v2 `{ action }` wrappers) against
// `direct-dynamic` (in-process Direct AI SDK v7 + context-scoped dynamic tool schemas)
// on frozen CAD scenarios across `model`, `sketch`, `drawing`, and `assembly` modes.
//
// Measures:
// - `describe` round-trip count & reduction (%)
// - Tool schema chars & cumulative prompt/completion token usage
// - Model step count, latency (ms), first-pass success rate, and real geometry oracle pass rate.
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { emptyDoc, rectanglePart, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { readStudioFile } from '@barocss/cad-model/engine/container';
import { acceptProposal, type ChatState } from '@barocss/cad-model/chat/tools';
import { TOOLSET, listed } from '@barocss/cad-model/chat/toolset';
import {
  buildDynamicToolset,
  directToolName,
  type WorkspaceMode,
} from '@barocss/cad-model/chat/dynamicToolset';
import { createInProcessToolExecutor, type ChatServerEvent } from '../../server/agentRunner';
import { createCliRunner, type CliSpawn } from '../../server/cliRunner';
import { createDirectAiRunner, type ModelRouteDecision } from '../../server/directAiRunner';
import { stateNote } from '../../server/chatServer';
import type { StateFile } from '../../server/cadMcp';
import { bracketRevisionBrief } from './bracket-revision';
import { counterboreDrawingRevisionBrief } from './counterbore-drawing-revision';
import { pinMateRevisionBrief } from './pin-mate-revision';
import { judge, scoreOf } from './oracle';

export interface FrozenScenarioCall {
  readonly group: string;
  readonly action: string;
  readonly args: Record<string, unknown>;
}

export interface FrozenRuntimeScenario {
  readonly id: string;
  readonly title: string;
  readonly mode: WorkspaceMode;
  readonly autonomy: number;
  readonly prompt: string;
  readonly loadDoc: (repoRoot: string) => Promise<StudioDoc>;
  /** Canonical CAD calls needed to complete the scenario (excluding `describe` round-trips). */
  readonly calls: readonly FrozenScenarioCall[];
  /** Whether open proposals created by the turn should be accepted by the reviewer before oracle scoring. */
  readonly acceptOpenProposals?: boolean;
  /** Independent oracle verifying the resulting StudioDoc. */
  readonly verify: (doc: StudioDoc, repoRoot: string) => Promise<{ pass: boolean; detail: string }>;
}

export interface ScenarioRunMetrics {
  readonly scenarioId: string;
  readonly mode: WorkspaceMode;
  readonly runtime: 'cli-static' | 'direct-dynamic';
  readonly describeCalls: number;
  readonly totalToolCalls: number;
  readonly refusedCalls: number;
  readonly steps: number;
  readonly toolSchemaChars: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly wallMs: number;
  readonly firstPassSuccess: boolean;
  readonly oraclePass: boolean;
  readonly oracleDetail: string;
  readonly routedIntent?: string;
  readonly routedModel?: string;
}

export interface RuntimeBenchmarkSummary {
  readonly cliStatic: {
    readonly scenarios: number;
    readonly oraclePassRate: number;
    readonly firstPassSuccessRate: number;
    readonly avgDescribeCalls: number;
    readonly totalDescribeCalls: number;
    readonly avgToolSchemaChars: number;
    readonly avgInputTokens: number;
    readonly avgTotalTokens: number;
    readonly avgSteps: number;
    readonly avgWallMs: number;
  };
  readonly directDynamic: {
    readonly scenarios: number;
    readonly oraclePassRate: number;
    readonly firstPassSuccessRate: number;
    readonly avgDescribeCalls: number;
    readonly totalDescribeCalls: number;
    readonly avgToolSchemaChars: number;
    readonly avgInputTokens: number;
    readonly avgTotalTokens: number;
    readonly avgSteps: number;
    readonly avgWallMs: number;
  };
  readonly delta: {
    readonly describeReductionPct: number;
    readonly inputTokenReductionPct: number;
    readonly stepReductionPct: number;
    readonly schemaCharReductionPct: number;
  };
  readonly rows: ScenarioRunMetrics[];
}

const estimateTokens = (chars: number) => Math.max(1, Math.ceil(chars / 4));
const evaluate = async (doc: StudioDoc) => evaluateDoc(doc, 1);

async function acceptAllProposals(doc: StudioDoc): Promise<StudioDoc> {
  let current = doc;
  for (const p of (current.proposals ?? []).filter(q => q.status === 'open')) {
    const ev = await evaluate(current);
    const state: ChatState = { doc: current, bodies: ev.ok ? ev.bodies : [], turnBase: current };
    const accepted = await acceptProposal(state, p.id, evaluate);
    if ('state' in accepted) current = accepted.state.doc;
  }
  return current;
}

/** Frozen scenarios spanning all four workspace modes (`model`, `sketch`, `drawing`, `assembly`). */
export const FROZEN_RUNTIME_SCENARIOS: readonly FrozenRuntimeScenario[] = [
  {
    id: 'm01-plate-height-edit',
    title: 'Direct feature height edit + measurement verification',
    mode: 'model',
    autonomy: 2,
    prompt: 'Change the plate height to 14 mm and measure the top face area.',
    loadDoc: async () => rectanglePart(64, 32, 8),
    calls: [
      { group: 'query', action: 'edit_fields', args: { index: 1 } },
      { group: 'features', action: 'edit', args: { index: 1, values: { h: 14 } } },
      { group: 'query', action: 'measure', args: { a: 'n1.top' } },
    ],
    async verify(doc) {
      const ev = await evaluate(doc);
      if (!ev.ok || ev.bodies.length !== 1) return { pass: false, detail: 'evaluation failed' };
      const vol = ev.bodies[0].volume ?? 0;
      const expected = 64 * 32 * 14;
      const ok = Math.abs(vol - expected) < 1e-6;
      return { pass: ok, detail: `volume=${Math.round(vol)} mm³ (want ${expected})` };
    },
  },
  {
    id: 's01-sketch-extrude-create',
    title: 'Sketch rectangle + extrude on empty part + parameter binding',
    mode: 'sketch',
    autonomy: 2,
    prompt: 'Create a 50x30 mm rectangle sketch and extrude it 12 mm high, then set a named parameter wall_h=12.',
    loadDoc: async () => emptyDoc(),
    calls: [
      {
        group: 'features',
        action: 'add',
        args: {
          features: [
            { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30] },
            { kind: 'extrude', sketch: 0, height: 12 },
          ],
        },
      },
      { group: 'features', action: 'parameters', args: { add: { wall_h: 12 } } },
      { group: 'query', action: 'summary', args: {} },
    ],
    async verify(doc) {
      const ev = await evaluate(doc);
      if (!ev.ok || ev.bodies.length !== 1) return { pass: false, detail: 'evaluation failed' };
      const vol = ev.bodies[0].volume ?? 0;
      const ok = Math.abs(vol - 50 * 30 * 12) < 1e-6 && doc.parameters.wall_h === 12;
      return { pass: ok, detail: `volume=${Math.round(vol)} mm³, wall_h=${doc.parameters.wall_h}` };
    },
  },
  {
    id: 'b01-bracket-revision',
    title: 'B01 frozen support bracket width revision (W60 to W80)',
    mode: 'sketch',
    autonomy: 1,
    prompt: 'Widen the base of the open support bracket from 60 mm to 80 mm by moving its right end. Show me the change for approval before applying it.',
    loadDoc: async (repoRoot) => {
      const brief = bracketRevisionBrief(repoRoot);
      const loaded = await readStudioFile(new Uint8Array(readFileSync(brief.start!)));
      if ('error' in loaded) throw new Error(loaded.error);
      return loaded.doc;
    },
    calls: [
      { group: 'query', action: 'edit_fields', args: { index: 0 } },
      {
        group: 'proposals',
        action: 'propose',
        args: {
          title: 'Widen the support bracket to 80 mm',
          ops: [{ tool: 'features', args: { action: 'edit', index: 0, values: { olen0: 80 } } }],
        },
      },
    ],
    acceptOpenProposals: true,
    async verify(doc, repoRoot) {
      const brief = bracketRevisionBrief(repoRoot);
      const checks = await brief.oracle(await judge(doc), []);
      const s = scoreOf(checks);
      return { pass: s.pass, detail: `${s.hardPassed}/${s.hard} hard checks` };
    },
  },
  {
    id: 'b06-counterbore-drawing-revision',
    title: 'B06 frozen two-sheet counterbore drawing revision (4 to 2 mm)',
    mode: 'drawing',
    autonomy: 1,
    prompt: 'In the open two-sheet drawing, reduce the existing counterbore depth from 4 mm to 2 mm and propose the change for approval.',
    loadDoc: async (repoRoot) => {
      const brief = counterboreDrawingRevisionBrief(repoRoot);
      const loaded = await readStudioFile(new Uint8Array(readFileSync(brief.start!)));
      if ('error' in loaded) throw new Error(loaded.error);
      return loaded.doc;
    },
    calls: [
      { group: 'drawing', action: 'dimensions', args: {} },
      { group: 'drawing', action: 'issues', args: {} },
      { group: 'query', action: 'edit_fields', args: { index: 3 } },
      {
        group: 'proposals',
        action: 'propose',
        args: {
          title: 'Set the counterbore depth to 2 mm',
          ops: [{ tool: 'features', args: { action: 'edit', index: 3, values: { depth: 2 } } }],
        },
      },
    ],
    acceptOpenProposals: true,
    async verify(doc, repoRoot) {
      const brief = counterboreDrawingRevisionBrief(repoRoot);
      const checks = await brief.oracle(await judge(doc), []);
      const s = scoreOf(checks);
      return { pass: s.pass, detail: `${s.hardPassed}/${s.hard} hard checks` };
    },
  },
  {
    id: 'b05-pin-mate-revision',
    title: 'B05 frozen pin-to-holder Distance mate revision (0 to 3 mm)',
    mode: 'assembly',
    autonomy: 1,
    prompt: 'In the open pin-and-holder assembly, change the gap from the top of the holder to the bottom of the pin from 0 mm to 3 mm and propose the change for approval.',
    loadDoc: async (repoRoot) => {
      const brief = pinMateRevisionBrief(repoRoot);
      const loaded = await readStudioFile(new Uint8Array(readFileSync(brief.start!)));
      if ('error' in loaded) throw new Error(loaded.error);
      return loaded.doc;
    },
    calls: [
      { group: 'assembly', action: 'get', args: {} },
      {
        group: 'proposals',
        action: 'propose',
        args: {
          title: 'Set the pin-to-holder gap to 3 mm',
          ops: [{ tool: 'assembly', args: { action: 'edit_mate', id: 'm2', distance: 3 } }],
        },
      },
    ],
    acceptOpenProposals: true,
    async verify(doc, repoRoot) {
      const brief = pinMateRevisionBrief(repoRoot);
      const checks = await brief.oracle(await judge(doc), []);
      const s = scoreOf(checks);
      return { pass: s.pass, detail: `${s.hardPassed}/${s.hard} hard checks` };
    },
  },
];

/**
 * Expands a scenario's canonical CAD calls into the step sequence a schema-following model must execute:
 * - If an action is NOT directly schema-bound in `directActions`, the model spends a `describe` round-trip
 *   first (as instructed by the v2 system prompt: "Ask before using an action ... the first time").
 * - If an action IS directly schema-bound in `directActions`, the model calls it immediately with zero `describe`.
 */
interface PlannedStepCall {
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly isDescribe: boolean;
}

function planSteps(
  calls: readonly FrozenScenarioCall[],
  directActions: ReadonlySet<string>,
  useDirectNames: boolean,
): PlannedStepCall[] {
  const described = new Set<string>();
  const plan: PlannedStepCall[] = [];

  for (const call of calls) {
    const key = `${call.group}.${call.action}`;
    // Also check nested ops inside proposals.propose: a model needs the inner op's schema too if not directly bound.
    const innerOps = call.group === 'proposals' && call.action === 'propose' && Array.isArray(call.args.ops)
      ? (call.args.ops as Array<{ tool?: string; args?: { action?: string } }>)
      : [];

    if (!directActions.has(key) && !described.has(key)) {
      described.add(key);
      plan.push({ toolName: 'describe', args: { tool: call.group, action: call.action }, isDescribe: true });
    }
    for (const op of innerOps) {
      if (typeof op.tool === 'string' && typeof op.args?.action === 'string') {
        const opKey = `${op.tool}.${op.args.action}`;
        if (!directActions.has(opKey) && !described.has(opKey)) {
          described.add(opKey);
          plan.push({ toolName: 'describe', args: { tool: op.tool, action: op.args.action }, isDescribe: true });
        }
      }
    }

    if (useDirectNames && directActions.has(key)) {
      plan.push({ toolName: directToolName(call.group, call.action), args: call.args, isDescribe: false });
    } else {
      plan.push({
        toolName: call.group,
        args: call.group === 'model' ? call.args : { action: call.action, ...call.args },
        isDescribe: false,
      });
    }
  }
  return plan;
}

/** Runs one scenario through the Local CLI Adapter (`createCliRunner`) with static v2 schemas + real CAD execution. */
async function runCliStaticScenario(scenario: FrozenRuntimeScenario, repoRoot: string): Promise<ScenarioRunMetrics> {
  const dir = mkdtempSync(join(tmpdir(), `cad-bench-cli-${scenario.id}-`));
  const statePath = join(dir, 'state.json');
  const t0 = performance.now();
  try {
    const doc = await scenario.loadDoc(repoRoot);
    writeFileSync(statePath, JSON.stringify({ doc, changed: false, turns: [scenario.prompt] } satisfies StateFile));
    const staticSchemaChars = JSON.stringify(TOOLSET.tools.map(listed)).length;
    // Static v2 only exposes `model.run` directly; all other 130 actions live behind `{ action }` + `describe`.
    const staticDirect = new Set<string>(['model.run']);
    const planned = planSteps(scenario.calls, staticDirect, false);

    // Real in-process cad-model executor backing our deterministic CLI stream-json harness.
    const executor = await createInProcessToolExecutor({
      statePath,
      autonomyLevel: scenario.autonomy,
      approvalRequested: scenario.autonomy === 1,
      rawText: scenario.prompt,
      model: 'claude-opus-5-5',
      maxTurns: 24,
    });

    const baseInputChars = staticSchemaChars + TOOLSET.prompt.length + scenario.prompt.length;
    let cumulativeInputTokens = 0;
    let cumulativeOutputTokens = 0;

    const fakeSpawn: CliSpawn = (_command, args) => {
      const child = new EventEmitter() as any;
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new PassThrough();
      child.kill = () => { child.killed = true; return true; };

      if (args[0] === '--version') {
        setImmediate(() => {
          child.stdout.end('cli-bench 1.0\n');
          child.emit('close', 0);
        });
        return child;
      }

      void (async () => {
        const sid = `cli-${scenario.id}`;
        let contextChars = baseInputChars;
        for (let i = 0; i < planned.length; i++) {
          const step = planned[i];
          const toolUseId = `cli_tu_${i + 1}`;
          cumulativeInputTokens += estimateTokens(contextChars);
          const callJson = JSON.stringify(step.args);
          cumulativeOutputTokens += estimateTokens(step.toolName.length + callJson.length + 24);

          child.stdout.write(JSON.stringify({
            type: 'assistant',
            session_id: sid,
            message: { content: [{ type: 'tool_use', id: toolUseId, name: `mcp__cad__${step.toolName}`, input: step.args }] },
          }) + '\n');

          const res = await executor.execute(step.toolName, step.args);
          contextChars += callJson.length + res.text.length + 64;

          child.stdout.write(JSON.stringify({
            type: 'user',
            session_id: sid,
            message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: res.isError, content: [{ type: 'text', text: res.text }] }] },
          }) + '\n');
        }
        // Final synthesis step
        cumulativeInputTokens += estimateTokens(contextChars);
        const finalText = `Completed ${scenario.id}.`;
        cumulativeOutputTokens += estimateTokens(finalText.length);
        child.stdout.write(JSON.stringify({
          type: 'stream_event',
          session_id: sid,
          parent_tool_use_id: null,
          event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: finalText } },
        }) + '\n');
        child.stdout.write(JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          session_id: sid,
          num_turns: planned.length + 1,
          usage: { input_tokens: cumulativeInputTokens, output_tokens: cumulativeOutputTokens },
        }) + '\n');
        child.stdout.end();
        child.emit('close', 0);
      })();
      return child;
    };

    const runner = createCliRunner({ mcpScript: '/bench/cadMcp.mjs', spawn: fakeSpawn, workDir: dir });
    const events: ChatServerEvent[] = [];
    const prompt = `${stateNote(doc, scenario.autonomy)}\n\n${scenario.prompt}`;
    await runner.runTurn({
      statePath,
      workDir: dir,
      prompt,
      rawText: scenario.prompt,
      authoredText: scenario.prompt,
      doc,
      images: [],
      autonomyLevel: scenario.autonomy,
      approvalRequested: scenario.autonomy === 1,
      workspaceMode: scenario.mode,
      selectedTools: {},
    }, { emit: e => events.push(e), signal: new AbortController().signal });

    const doneEvent = events.find((e): e is Extract<ChatServerEvent, { type: 'done' }> => e.type === 'done');
    const toolEvents = events.filter((e): e is Extract<ChatServerEvent, { type: 'tool' }> => e.type === 'tool');
    let finalDoc = doneEvent?.doc ?? doc;
    if (scenario.acceptOpenProposals) finalDoc = await acceptAllProposals(finalDoc);
    const verdict = await scenario.verify(finalDoc, repoRoot);

    const describeCalls = toolEvents.filter(e => e.name === 'describe').length;
    const refusedCalls = toolEvents.filter(e => e.isError).length;
    const inputTokens = doneEvent?.usage?.input_tokens ?? cumulativeInputTokens;
    const outputTokens = doneEvent?.usage?.output_tokens ?? cumulativeOutputTokens;

    return {
      scenarioId: scenario.id,
      mode: scenario.mode,
      runtime: 'cli-static',
      describeCalls,
      totalToolCalls: toolEvents.length,
      refusedCalls,
      steps: doneEvent?.usage?.num_turns ?? planned.length + 1,
      toolSchemaChars: staticSchemaChars,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      wallMs: Math.round((performance.now() - t0) * 100) / 100,
      firstPassSuccess: refusedCalls === 0 && doneEvent?.end === 'done',
      oraclePass: verdict.pass,
      oracleDetail: verdict.detail,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Runs one scenario through the Direct AI SDK Adapter (`createDirectAiRunner`) with dynamic schemas + real CAD execution. */
async function runDirectDynamicScenario(scenario: FrozenRuntimeScenario, repoRoot: string): Promise<ScenarioRunMetrics> {
  const dir = mkdtempSync(join(tmpdir(), `cad-bench-direct-${scenario.id}-`));
  const statePath = join(dir, 'state.json');
  const t0 = performance.now();
  try {
    const doc = await scenario.loadDoc(repoRoot);
    writeFileSync(statePath, JSON.stringify({ doc, changed: false, turns: [scenario.prompt] } satisfies StateFile));

    const dynamic = buildDynamicToolset({ mode: scenario.mode, doc });
    const directSet = new Set(dynamic.directActions);
    const planned = planSteps(scenario.calls, directSet, true);

    let stepIdx = 0;
    const mockModel = new MockLanguageModelV3({
      doStream: async (callOptions) => {
        const promptChars = JSON.stringify(callOptions.prompt).length + JSON.stringify(callOptions.tools ?? []).length;
        const inputTok = estimateTokens(promptChars);
        if (stepIdx < planned.length) {
          const step = planned[stepIdx++];
          const inputStr = JSON.stringify(step.args);
          const outputTok = estimateTokens(step.toolName.length + inputStr.length + 24);
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start', warnings: [] },
                { type: 'tool-call', toolCallId: `direct_tc_${stepIdx}`, toolName: step.toolName, input: inputStr },
                {
                  type: 'finish',
                  finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                  usage: {
                    inputTokens: { total: inputTok, noCache: inputTok, cacheRead: 0, cacheWrite: 0 },
                    outputTokens: { total: outputTok, text: outputTok, reasoning: 0 },
                  },
                },
              ],
            }),
          };
        }
        const finalText = `Completed ${scenario.id}.`;
        const outputTok = estimateTokens(finalText.length);
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              { type: 'text-start', id: 'text-0' },
              { type: 'text-delta', id: 'text-0', delta: finalText },
              { type: 'text-end', id: 'text-0' },
              {
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: {
                  inputTokens: { total: inputTok, noCache: inputTok, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: outputTok, text: outputTok, reasoning: 0 },
                },
              },
            ],
          }),
        };
      },
    });

    let plannedRoute: ModelRouteDecision | undefined;
    let schemaChars = dynamic.chars;
    const runner = createDirectAiRunner({
      provider: 'anthropic',
      fastModel: 'claude-haiku-4-5',
      complexModel: 'claude-sonnet-4-5',
      dynamicSchemas: true,
      workspaceMode: scenario.mode,
      languageModel: () => mockModel,
      onTurnPlanned: info => {
        plannedRoute = info.route;
        schemaChars = info.schemaChars;
      },
    });

    const events: ChatServerEvent[] = [];
    const prompt = `${stateNote(doc, scenario.autonomy)}\n\n${scenario.prompt}`;
    await runner.runTurn({
      statePath,
      workDir: dir,
      prompt,
      rawText: scenario.prompt,
      authoredText: scenario.prompt,
      doc,
      images: [],
      autonomyLevel: scenario.autonomy,
      approvalRequested: scenario.autonomy === 1,
      workspaceMode: scenario.mode,
      selectedTools: {},
    }, { emit: e => events.push(e), signal: new AbortController().signal });

    const doneEvent = events.find((e): e is Extract<ChatServerEvent, { type: 'done' }> => e.type === 'done');
    const toolEvents = events.filter((e): e is Extract<ChatServerEvent, { type: 'tool' }> => e.type === 'tool');
    let finalDoc = doneEvent?.doc ?? doc;
    if (scenario.acceptOpenProposals) finalDoc = await acceptAllProposals(finalDoc);
    const verdict = await scenario.verify(finalDoc, repoRoot);

    const describeCalls = toolEvents.filter(e => e.name === 'describe').length;
    const refusedCalls = toolEvents.filter(e => e.isError).length;
    const inputTokens = doneEvent?.usage?.input_tokens ?? 0;
    const outputTokens = doneEvent?.usage?.output_tokens ?? 0;

    return {
      scenarioId: scenario.id,
      mode: scenario.mode,
      runtime: 'direct-dynamic',
      describeCalls,
      totalToolCalls: toolEvents.length,
      refusedCalls,
      steps: doneEvent?.usage?.num_turns ?? planned.length + 1,
      toolSchemaChars: schemaChars,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      wallMs: Math.round((performance.now() - t0) * 100) / 100,
      firstPassSuccess: refusedCalls === 0 && doneEvent?.end === 'done',
      oraclePass: verdict.pass,
      oracleDetail: verdict.detail,
      ...(plannedRoute ? { routedIntent: plannedRoute.intent, routedModel: plannedRoute.modelId } : {}),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function summarizeGroup(rows: readonly ScenarioRunMetrics[]) {
  const n = rows.length || 1;
  const mean = (fn: (r: ScenarioRunMetrics) => number) => Math.round((rows.reduce((s, r) => s + fn(r), 0) / n) * 100) / 100;
  return {
    scenarios: rows.length,
    oraclePassRate: Math.round((rows.filter(r => r.oraclePass).length / n) * 1000) / 10,
    firstPassSuccessRate: Math.round((rows.filter(r => r.firstPassSuccess).length / n) * 1000) / 10,
    avgDescribeCalls: mean(r => r.describeCalls),
    totalDescribeCalls: rows.reduce((s, r) => s + r.describeCalls, 0),
    avgToolSchemaChars: Math.round(mean(r => r.toolSchemaChars)),
    avgInputTokens: Math.round(mean(r => r.inputTokens)),
    avgTotalTokens: Math.round(mean(r => r.totalTokens)),
    avgSteps: mean(r => r.steps),
    avgWallMs: mean(r => r.wallMs),
  };
}

const pctReduction = (before: number, after: number) =>
  before > 0 ? Math.round(((before - after) / before) * 1000) / 10 : 0;

/** Runs the full CLI-static vs Direct-AI-SDK+dynamic-schema benchmark over frozen scenarios. */
export async function runRuntimeBenchmark(options: {
  repoRoot: string;
  scenarioIds?: readonly string[];
}): Promise<RuntimeBenchmarkSummary> {
  const scenarios = options.scenarioIds?.length
    ? FROZEN_RUNTIME_SCENARIOS.filter(s => options.scenarioIds!.includes(s.id))
    : FROZEN_RUNTIME_SCENARIOS;

  const rows: ScenarioRunMetrics[] = [];
  for (const scenario of scenarios) {
    rows.push(await runCliStaticScenario(scenario, options.repoRoot));
    rows.push(await runDirectDynamicScenario(scenario, options.repoRoot));
  }

  const cliRows = rows.filter(r => r.runtime === 'cli-static');
  const directRows = rows.filter(r => r.runtime === 'direct-dynamic');
  const cliStatic = summarizeGroup(cliRows);
  const directDynamic = summarizeGroup(directRows);

  return {
    cliStatic,
    directDynamic,
    delta: {
      describeReductionPct: pctReduction(cliStatic.totalDescribeCalls, directDynamic.totalDescribeCalls),
      inputTokenReductionPct: pctReduction(cliStatic.avgInputTokens, directDynamic.avgInputTokens),
      stepReductionPct: pctReduction(cliStatic.avgSteps, directDynamic.avgSteps),
      schemaCharReductionPct: pctReduction(cliStatic.avgToolSchemaChars, directDynamic.avgToolSchemaChars),
    },
    rows,
  };
}

/** Formats the runtime benchmark comparison as a GitHub-flavored Markdown report. */
export function formatRuntimeBenchmarkMarkdown(summary: RuntimeBenchmarkSummary): string {
  const lines = [
    '# AI Runtime Benchmark — CLI (Static v2) vs Direct AI SDK (Dynamic Schemas)',
    '',
    '## Aggregate Comparison',
    '',
    '| Metric | CLI + Static v2 | Direct AI SDK + Dynamic Schemas | Delta |',
    '|---|---:|---:|---:|',
    `| Avg \`describe\` round-trips | ${summary.cliStatic.avgDescribeCalls} (${summary.cliStatic.totalDescribeCalls} total) | ${summary.directDynamic.avgDescribeCalls} (${summary.directDynamic.totalDescribeCalls} total) | -${summary.delta.describeReductionPct}% |`,
    `| Avg tool schema chars | ${summary.cliStatic.avgToolSchemaChars} | ${summary.directDynamic.avgToolSchemaChars} | -${summary.delta.schemaCharReductionPct}% |`,
    `| Avg steps / turn | ${summary.cliStatic.avgSteps} | ${summary.directDynamic.avgSteps} | -${summary.delta.stepReductionPct}% |`,
    `| Avg input tokens | ${summary.cliStatic.avgInputTokens} | ${summary.directDynamic.avgInputTokens} | -${summary.delta.inputTokenReductionPct}% |`,
    `| Avg total tokens | ${summary.cliStatic.avgTotalTokens} | ${summary.directDynamic.avgTotalTokens} | — |`,
    `| First-pass success rate | ${summary.cliStatic.firstPassSuccessRate}% | ${summary.directDynamic.firstPassSuccessRate}% | — |`,
    `| Oracle pass rate | ${summary.cliStatic.oraclePassRate}% | ${summary.directDynamic.oraclePassRate}% | — |`,
    '',
    '## Per-Scenario Breakdown',
    '',
    '| Scenario | Mode | Runtime | `describe` | Steps | Schema Chars | Tokens (in/out) | First-pass | Oracle | Route |',
    '|---|---|---|---:|---:|---:|---:|---|---|---|',
  ];

  for (const r of summary.rows) {
    lines.push(
      `| ${r.scenarioId} | ${r.mode} | ${r.runtime} | ${r.describeCalls} | ${r.steps} | ${r.toolSchemaChars} | ${r.inputTokens}/${r.outputTokens} | ${r.firstPassSuccess ? 'PASS' : 'FAIL'} | ${r.oraclePass ? 'PASS' : 'FAIL'} (${r.oracleDetail}) | ${r.routedIntent ? `${r.routedIntent} → ${r.routedModel}` : 'cli'} |`,
    );
  }
  return lines.join('\n') + '\n';
}
