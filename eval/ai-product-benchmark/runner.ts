import { emptyDoc, type StudioDoc } from '../../packages/barocss-cad-model/src/engine/doc';
import { evaluatePart, type EvalResult } from '../../packages/barocss-cad-model/src/engine/evaluate';
import { acceptProposal, dispatchTool, runTool, type ChatState } from '../../packages/barocss-cad-model/src/chat/tools';
import { TOOLSET } from '../../packages/barocss-cad-model/src/chat/toolset';
import { v1Call } from '../../packages/barocss-cad-model/src/chat/groups';
import { DEFAULT_MODELS, invokeLiveModel, type LiveMessage, type LiveToolResult } from './live';
import { SCENARIOS } from './scenarios';
import { computeAggregateKpis } from './report';
import type {
  BenchmarkReport,
  BenchmarkScenario,
  RunnerOptions,
  ScenarioResult,
  TokenUsage,
  ToolCallRecord,
} from './types';

export const BENCHMARK_VERSION = '1.1.0';

function hasEvaluatedSolid(state: ChatState): boolean {
  if (state.bodies.some(b => (b.volume ?? 0) > 0 || b.mesh.indices.length > 0)) return true;
  const instances = state.doc.instances ?? [];
  return instances.some(inst => inst.doc.nodes.length > 0);
}

function assertValidV2Tool(name: string, args: Record<string, unknown>): void {
  if (name === 'describe') return;
  const translated = v1Call(name, args);
  if (!translated) {
    throw new Error(`Replay step used non-v2 tool "${name}". All benchmark calls must use barocss-cad-tools-v2.`);
  }
  if ('error' in translated) {
    throw new Error(`Invalid v2 call ${name}: ${translated.error}`);
  }
}

function actionOf(args: Record<string, unknown>): string | undefined {
  return typeof args.action === 'string' ? args.action : undefined;
}

async function acceptLatestCompliantProposal(
  state: ChatState,
  evaluate: (doc: StudioDoc) => Promise<EvalResult>,
): Promise<{ state: ChatState; error?: string }> {
  const open = (state.doc.proposals ?? []).filter(p => p.status === 'open');
  const latest = open[open.length - 1];
  if (!latest) return { state, error: 'No open proposal available to accept.' };
  const newlyFailing = latest.checks?.newly_failing ?? [];
  if (newlyFailing.length > 0) {
    return { state, error: `Refused to accept proposal ${latest.id}: newly failing requirements (${newlyFailing.join(', ')}).` };
  }
  const accepted = await acceptProposal(state, latest.id, evaluate, { by: { agent: 'user' } });
  if ('error' in accepted) {
    return { state, error: `Failed to accept proposal ${latest.id}: ${accepted.error}` };
  }
  return { state: accepted.state };
}

export async function runScenario(
  scenario: BenchmarkScenario,
  options: RunnerOptions,
): Promise<ScenarioResult> {
  const t0 = performance.now();
  const evaluate = async (doc: StudioDoc): Promise<EvalResult> => evaluatePart(doc, 1);
  const executeTool = scenario.useAutonomyGate ? runTool : dispatchTool;

  let state: ChatState = { doc: emptyDoc(), bodies: [], turnBase: emptyDoc(), turns: [] };
  const toolTrace: ToolCallRecord[] = [];
  let describeCalls = 0;
  let toolCalls = 0;
  let encounteredRefusal = false;
  let ttfeMs: number | null = null;
  let tokens: TokenUsage = { input: 0, output: 0, total: 0 };
  let runtimeError: string | null = null;
  let executedTurns = 0;

  try {
    if (options.mode === 'replay') {
      for (let tIdx = 0; tIdx < scenario.turns.length; tIdx++) {
        const turn = scenario.turns[tIdx];
        executedTurns++;
        state = {
          ...state,
          turnBase: state.doc,
          turns: [...(state.turns ?? []), turn.prompt],
        };

        for (const step of turn.steps) {
          assertValidV2Tool(step.tool, step.args);
          const stepStart = performance.now();
          const outcome = await executeTool(state, step.tool, step.args, evaluate);
          const durationMs = Math.round((performance.now() - stepStart) * 100) / 100;

          toolCalls++;
          if (step.tool === 'describe') describeCalls++;

          toolTrace.push({
            turn: tIdx + 1,
            tool: step.tool,
            action: actionOf(step.args),
            isError: outcome.isError,
            summary: outcome.summary,
            content: outcome.content,
            durationMs,
          });

          if (outcome.isError) {
            encounteredRefusal = true;
            if (!step.expectRefusal) {
              runtimeError = `Turn ${tIdx + 1} unexpected refusal in ${step.tool}.${actionOf(step.args) ?? ''}: ${outcome.content.slice(0, 240)}`;
              break;
            }
            // Expected refusal: keep previous state and continue to recovery turn/step.
            continue;
          }

          if (step.expectRefusal) {
            runtimeError = `Turn ${tIdx + 1} expected kernel refusal on ${step.tool}.${actionOf(step.args) ?? ''}, but call succeeded.`;
            break;
          }

          state = outcome.state;
          if (ttfeMs === null && hasEvaluatedSolid(state)) {
            ttfeMs = Math.round((performance.now() - t0) * 100) / 100;
          }

          if (step.userAcceptLatestProposal) {
            const accepted = await acceptLatestCompliantProposal(state, evaluate);
            if (accepted.error) {
              runtimeError = accepted.error;
              break;
            }
            state = accepted.state;
          }
        }
        if (runtimeError) break;
      }
    } else {
      const provider = options.provider ?? 'anthropic';
      const model = options.model ?? DEFAULT_MODELS[provider];
      const maxStepsPerTurn = options.maxLiveStepsPerTurn ?? 16;
      const messages: LiveMessage[] = [];
      const systemPrompt = `${TOOLSET.prompt}\n\nYou are running in a headless CAD product benchmark. Complete all geometric, requirement, and analysis steps accurately using the v2 tools.`;

      for (let tIdx = 0; tIdx < scenario.turns.length; tIdx++) {
        const turn = scenario.turns[tIdx];
        executedTurns++;
        state = {
          ...state,
          turnBase: state.doc,
          turns: [...(state.turns ?? []), turn.prompt],
        };
        messages.push({ role: 'user', text: turn.prompt });

        for (let stepIdx = 0; stepIdx < maxStepsPerTurn; stepIdx++) {
          const response = await invokeLiveModel({ provider, model }, systemPrompt, TOOLSET.tools, messages);
          tokens = {
            input: tokens.input + response.usage.input,
            output: tokens.output + response.usage.output,
            total: tokens.total + response.usage.total,
          };
          messages.push({ role: 'assistant', text: response.text, toolCalls: response.toolCalls });

          if (!response.toolCalls.length) break;

          const results: LiveToolResult[] = [];
          for (const tc of response.toolCalls) {
            const stepStart = performance.now();
            const outcome = await executeTool(state, tc.name, tc.args, evaluate);
            const durationMs = Math.round((performance.now() - stepStart) * 100) / 100;

            toolCalls++;
            if (tc.name === 'describe') describeCalls++;
            if (outcome.isError) encounteredRefusal = true;
            else state = outcome.state;

            if (ttfeMs === null && hasEvaluatedSolid(state)) {
              ttfeMs = Math.round((performance.now() - t0) * 100) / 100;
            }

            toolTrace.push({
              turn: tIdx + 1,
              tool: tc.name,
              action: actionOf(tc.args),
              isError: outcome.isError,
              summary: outcome.summary,
              content: outcome.content,
              durationMs,
            });
            results.push({
              id: tc.id,
              name: tc.name,
              content: outcome.content,
              isError: outcome.isError,
            });
          }
          messages.push({ role: 'tool_results', results });
        }

        if (scenario.acceptCompliantProposalInLive) {
          const open = (state.doc.proposals ?? []).filter(p => p.status === 'open');
          const compliant = [...open].reverse().find(p => (p.checks?.newly_failing?.length ?? 0) === 0);
          if (compliant) {
            const accepted = await acceptProposal(state, compliant.id, evaluate, { by: { agent: 'user' } });
            if (!('error' in accepted)) state = accepted.state;
          }
        }
      }
    }
  } catch (err) {
    runtimeError = err instanceof Error ? err.message : String(err);
  }

  const finalEval = await evaluate(state.doc);
  const finalBodies = finalEval.ok ? finalEval.bodies : [];

  let verification: Awaited<ReturnType<BenchmarkScenario['verify']>>;
  try {
    verification = await scenario.verify({
      state,
      doc: state.doc,
      bodies: finalBodies,
      evaluate,
      toolTrace,
    });
  } catch (err) {
    verification = {
      specPass: false,
      checks: [{ id: 'verify-exception', pass: false, detail: err instanceof Error ? err.message : String(err) }],
      artifacts: [],
    };
    if (!runtimeError) runtimeError = `Verification error: ${err instanceof Error ? err.message : String(err)}`;
  }

  const artifactsValid = scenario.expectedArtifacts.every(kind =>
    verification.artifacts.some(a => a.kind === kind && a.valid),
  );
  const passed = runtimeError === null && verification.specPass && artifactsValid;
  const firstPassSuccess = passed && !encounteredRefusal;
  const recoveredFromRefusal = passed && encounteredRefusal;
  const wallClockMs = Math.round((performance.now() - t0) * 100) / 100;

  return {
    id: scenario.id,
    alignedWith: scenario.alignedWith,
    category: scenario.category,
    title: scenario.title,
    passed,
    firstPassSuccess,
    encounteredRefusal,
    recoveredFromRefusal,
    turns: executedTurns,
    describeCalls,
    toolCalls,
    wallClockMs,
    ttfeMs,
    tokens,
    artifactsValid,
    artifacts: verification.artifacts,
    specPass: verification.specPass,
    wvdsReady: passed && verification.specPass && artifactsValid,
    checks: verification.checks,
    error: runtimeError,
  };
}

export async function runBenchmark(options: RunnerOptions): Promise<BenchmarkReport> {
  const filter = options.scenarioIds?.length ? options.scenarioIds : null;
  const selected = filter
    ? SCENARIOS.filter(s => filter.includes(s.id))
    : SCENARIOS;

  if (filter && selected.length !== filter.length) {
    const known = new Set(SCENARIOS.map(s => s.id));
    const missing = filter.filter(id => !known.has(id));
    throw new Error(`Unknown scenario id(s): ${missing.join(', ')}. Valid IDs: ${SCENARIOS.map(s => s.id).join(', ')}`);
  }

  const results: ScenarioResult[] = [];
  for (const scenario of selected) {
    const res = await runScenario(scenario, options);
    results.push(res);
    options.log?.(
      `[${res.passed ? 'PASS' : 'FAIL'}] ${res.id} (${res.category}) — ${res.title} | turns=${res.turns} calls=${res.toolCalls} ttfe=${res.ttfeMs ?? 'n/a'}ms total=${res.wallClockMs}ms${res.recoveredFromRefusal ? ' [RECOVERED]' : ''}${res.error ? ` | ERR: ${res.error}` : ''}`,
    );
  }

  const provider = options.mode === 'live' ? (options.provider ?? 'anthropic') : 'scripted-replay';
  const model = options.mode === 'live' ? (options.model ?? DEFAULT_MODELS[options.provider ?? 'anthropic']) : 'deterministic-v2-replay';

  return {
    metadata: {
      benchmarkVersion: BENCHMARK_VERSION,
      toolContractVersion: TOOLSET.version,
      mode: options.mode,
      provider,
      model,
      timestamp: new Date().toISOString(),
      nodeVersion: process.version,
      scenarioFilter: filter,
    },
    kpis: computeAggregateKpis(results),
    scenarios: results,
  };
}
