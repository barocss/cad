import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { emptyDoc, rectanglePart, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { DYNAMIC_TOOL_BUDGET_CHARS } from '@barocss/cad-model/chat/dynamicToolset';
import { createChatServer, stateNote } from '../server/chatServer';
import type { ChatServerEvent } from '../server/agentRunner';
import {
  buildAnthropicRequestBody,
  buildGoogleGeminiRequestBody,
  buildOpenAIRequestBody,
  classifyTurnIntent,
  createAnthropicLanguageModel,
  createDirectAiRunner,
  createGoogleGeminiLanguageModel,
  createOpenAICompatibleLanguageModel,
  resolveDirectAiConfig,
  selectModelForTurn,
  type ModelRouteDecision,
} from '../server/directAiRunner';
import { eventParser, type TurnEvent } from '../src/chat/client';
import { TurnChunker } from '../src/chat/transport';
import type { StateFile } from '../server/cadMcp';

const STUDIO_HEADERS = { origin: 'http://127.0.0.1:52020', 'content-type': 'application/json' };
const scratch = () => mkdtempSync(join(tmpdir(), 'cad-runner-test-'));

async function serve(handler: ReturnType<typeof createChatServer>) {
  const server = createServer((req, res) => { void handler(req, res); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/api/chat`,
    close: () => new Promise<void>(r => server.close(() => r())),
  };
}

function sseResponse(events: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of events) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

test('DirectAiRunner executes multi-step CAD tools with dynamic schemas, emits unified SSE events, and routes by intent', async () => {
  const plate = rectanglePart(64, 32, 8);
  const work = scratch();
  const observedRoutes: ModelRouteDecision[] = [];
  const observedSchemaChars: number[] = [];
  let callStep = 0;

  const mockModel = new MockLanguageModelV3({
    doStream: async (opts) => {
      const toolNames = (opts.tools ?? []).map(t => t.name);
      assert.ok(toolNames.includes('features__edit'), 'dynamic features__edit directly bound');
      assert.ok(toolNames.includes('query__measure'), 'dynamic query__measure directly bound');
      callStep++;
      if (callStep === 1) {
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              { type: 'reasoning-start', id: 'r1' },
              { type: 'reasoning-delta', id: 'r1', delta: 'Editing feature 1 height to 16 mm.' },
              { type: 'reasoning-end', id: 'r1' },
              { type: 'tool-call', toolCallId: 'tc_1', toolName: 'features__edit', input: JSON.stringify({ index: 1, values: { h: 16 } }) },
              {
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: 'tool_use' },
                usage: {
                  inputTokens: { total: 400, noCache: 400, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 40, text: 40, reasoning: 0 },
                },
              },
            ],
          }),
        };
      }
      if (callStep === 2) {
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              { type: 'tool-call', toolCallId: 'tc_2', toolName: 'query__measure', input: JSON.stringify({ a: 'n1.top' }) },
              {
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: 'tool_use' },
                usage: {
                  inputTokens: { total: 500, noCache: 500, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 30, text: 30, reasoning: 0 },
                },
              },
            ],
          }),
        };
      }
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't1' },
            { type: 'text-delta', id: 't1', delta: 'Updated height to 16 mm.' },
            { type: 'text-end', id: 't1' },
            {
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'end_turn' },
              usage: {
                inputTokens: { total: 600, noCache: 600, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 20, text: 20, reasoning: 0 },
              },
            },
          ],
        }),
      };
    },
  });

  const srv = await serve(createChatServer({
    mcpScript: '/unused/cadMcp.mjs',
    workDir: work,
    runtime: 'direct',
    direct: {
      provider: 'anthropic',
      fastModel: 'claude-haiku-4-5',
      complexModel: 'claude-sonnet-4-5',
      languageModel: () => mockModel,
      onTurnPlanned: info => {
        observedRoutes.push(info.route);
        observedSchemaChars.push(info.schemaChars);
      },
    },
  }));

  try {
    const status = await (await fetch(`${srv.url}/status`, { headers: { origin: STUDIO_HEADERS.origin } })).json();
    assert.equal(status.enabled, true);
    assert.equal(status.runtime, 'direct');
    assert.equal(status.provider, 'anthropic');

    const res = await fetch(`${srv.url}/turn`, {
      method: 'POST',
      headers: STUDIO_HEADERS,
      body: JSON.stringify({ text: 'Change the height to 16 mm and measure top face', doc: plate, autonomy: 2, mode: 'model' }),
    });
    assert.equal(res.status, 200);
    const events: TurnEvent[] = [];
    eventParser(e => events.push(e))(await res.text());

    assert.deepEqual(events.map(e => e.type), ['reasoning', 'tool', 'state', 'tool', 'text', 'done']);
    // Direct tool call (`features__edit`) normalizes to canonical v2 group event (`features`, `{ action: 'edit', ... }`).
    const editEv = events[1] as Extract<TurnEvent, { type: 'tool' }>;
    assert.equal(editEv.name, 'features');
    assert.deepEqual(editEv.input, { action: 'edit', index: 1, values: { h: 16 } });
    assert.equal(editEv.isError, false);

    // State emitted ONLY once (after edit), NOT after read-only measure (PERF3 A3).
    const stateEv = events[2] as Extract<TurnEvent, { type: 'state' }>;
    assert.equal((stateEv.doc.nodes[1] as any).height, 16);
    assert.equal(stateEv.ops?.length, 1);

    // Done event carries updated doc, session, usage, and passes through TurnChunker cleanly.
    const doneEv = events[5] as Extract<ChatServerEvent, { type: 'done' }>;
    assert.equal(doneEv.end, 'done');
    assert.ok(doneEv.session?.startsWith('direct-'));
    assert.equal(doneEv.usage?.num_turns, 3);
    assert.equal(doneEv.usage?.input_tokens, 1500);

    const chunker = new TurnChunker();
    const chunks = [
      ...events.slice(0, -1).flatMap(e => chunker.chunks(e as Exclude<TurnEvent, Extract<TurnEvent, { type: 'done' }>>)),
      ...chunker.end(events[5] as Extract<TurnEvent, { type: 'done' }>),
    ];
    assert.equal(chunks.at(-1)?.type, 'finish');

    // Simple edit routed to fastModel and respected 15k schema budget.
    assert.equal(observedRoutes[0].intent, 'simple_edit');
    assert.equal(observedRoutes[0].modelId, 'claude-haiku-4-5');
    assert.ok(observedSchemaChars[0] <= DYNAMIC_TOOL_BUDGET_CHARS);
  } finally {
    await srv.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test('DirectAiRunner enforces L2/L1 Proposal pipeline identically to CLI + MCP', async () => {
  const plate = rectanglePart(64, 32, 8);
  const work = scratch();
  const statePath = join(work, 'state.json');
  writeFileSync(statePath, JSON.stringify({ doc: plate, changed: false, turns: ['Add a cylinder peg'] } satisfies StateFile));

  let step = 0;
  const mockModel = new MockLanguageModelV3({
    doStream: async () => {
      step++;
      if (step === 1) {
        // Attempt direct addition at L2 -> must be refused with needs_proposal!
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              { type: 'tool-call', toolCallId: 'tc_1', toolName: 'features__command', input: JSON.stringify({ command: 'cylinder', values: { r: 2, h: 5, x: 90, y: 0 } }) },
              { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: { inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 20, text: 20, reasoning: 0 } } },
            ],
          }),
        };
      }
      if (step === 2) {
        // Propose the same addition via proposals__propose -> succeeds and leaves an open proposal.
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              {
                type: 'tool-call',
                toolCallId: 'tc_2',
                toolName: 'proposals__propose',
                input: JSON.stringify({
                  title: 'Add peg',
                  ops: [{ tool: 'features', args: { action: 'command', command: 'cylinder', values: { r: 2, h: 5, x: 90, y: 0 } } }],
                }),
              },
              { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: { inputTokens: { total: 120, noCache: 120, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 25, text: 25, reasoning: 0 } } },
            ],
          }),
        };
      }
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't1' },
            { type: 'text-delta', id: 't1', delta: 'Proposed the peg for approval.' },
            { type: 'text-end', id: 't1' },
            { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 140, noCache: 140, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 15, text: 15, reasoning: 0 } } },
          ],
        }),
      };
    },
  });

  const runner = createDirectAiRunner({ languageModel: mockModel });
  const events: ChatServerEvent[] = [];
  try {
    await runner.runTurn({
      statePath,
      workDir: work,
      prompt: `${stateNote(plate, 2)}\n\nAdd a cylinder peg`,
      rawText: 'Add a cylinder peg',
      authoredText: 'Add a cylinder peg',
      doc: plate,
      images: [],
      autonomyLevel: 2,
      approvalRequested: false,
      workspaceMode: 'model',
      selectedTools: {},
    }, { emit: e => events.push(e), signal: new AbortController().signal });

    const tools = events.filter((e): e is Extract<ChatServerEvent, { type: 'tool' }> => e.type === 'tool');
    assert.equal(tools.length, 2);
    assert.equal(tools[0].isError, true, 'L2 refuses direct addition on built part');
    assert.equal(tools[1].isError, false, 'proposals.propose succeeds');
    const done = events.find((e): e is Extract<ChatServerEvent, { type: 'done' }> => e.type === 'done')!;
    assert.equal(done.end, 'done');
    assert.equal(done.doc?.proposals?.length, 1);
    assert.equal(done.doc?.proposals?.[0].status, 'open');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('DirectAiRunner forwards native vision images to the model and resumes multi-turn sessions', async () => {
  const plate = rectanglePart(20, 20, 10);
  const work = scratch();
  const seenPrompts: unknown[] = [];
  const seenRoutes: ModelRouteDecision[] = [];

  const mockModel = new MockLanguageModelV3({
    doStream: async (opts) => {
      seenPrompts.push(opts.prompt);
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't1' },
            { type: 'text-delta', id: 't1', delta: `Turn ${seenPrompts.length} ok.` },
            { type: 'text-end', id: 't1' },
            { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } } },
          ],
        }),
      };
    },
  });

  const runner = createDirectAiRunner({
    provider: 'google',
    fastModel: 'gemini-2.5-flash',
    complexModel: 'gemini-2.5-pro',
    languageModel: () => mockModel,
    onTurnPlanned: info => seenRoutes.push(info.route),
  });

  try {
    const state1 = join(work, 'state1.json');
    writeFileSync(state1, JSON.stringify({ doc: plate, changed: false } satisfies StateFile));
    const pngBase64 = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
    const events1: ChatServerEvent[] = [];
    await runner.runTurn({
      statePath: state1,
      workDir: work,
      prompt: 'Inspect this screenshot and redesign the bracket',
      rawText: 'Inspect this screenshot and redesign the bracket',
      authoredText: 'Inspect this screenshot and redesign the bracket',
      doc: plate,
      images: [{ media_type: 'image/png', data: pngBase64 }],
      autonomyLevel: 2,
      approvalRequested: false,
      selectedTools: {},
    }, { emit: e => events1.push(e), signal: new AbortController().signal });

    // Vision image routed to complexModel and passed as a file/image part to the provider.
    assert.equal(seenRoutes[0].intent, 'complex_design');
    assert.equal(seenRoutes[0].modelId, 'gemini-2.5-pro');
    const firstPrompt = seenPrompts[0] as Array<{ role: string; content: unknown }>;
    const userMsg1 = firstPrompt.find(m => m.role === 'user')!;
    assert.ok(Array.isArray(userMsg1.content));
    assert.ok((userMsg1.content as Array<{ type: string; mediaType?: string }>).some(p => p.type === 'file' && p.mediaType === 'image/png'));

    const sessionId = (events1.find(e => e.type === 'done') as Extract<ChatServerEvent, { type: 'done' }>).session!;
    const state2 = join(work, 'state2.json');
    writeFileSync(state2, JSON.stringify({ doc: plate, changed: false } satisfies StateFile));
    const events2: ChatServerEvent[] = [];
    await runner.runTurn({
      statePath: state2,
      workDir: work,
      prompt: 'Change height to 12 mm',
      rawText: 'Change height to 12 mm',
      authoredText: 'Change height to 12 mm',
      doc: plate,
      images: [],
      session: sessionId,
      autonomyLevel: 2,
      approvalRequested: false,
      selectedTools: {},
    }, { emit: e => events2.push(e), signal: new AbortController().signal });

    // Turn 2 kept prior session messages and routed simple edit to fastModel.
    assert.equal(seenRoutes[1].intent, 'simple_edit');
    assert.equal(seenRoutes[1].modelId, 'gemini-2.5-flash');
    const secondPrompt = seenPrompts[1] as Array<{ role: string }>;
    assert.ok(secondPrompt.filter(m => m.role === 'user').length >= 2, 'resumed session retains prior user turns');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('intent routing and multi-provider env resolution cover Anthropic, Gemini, OpenAI, and OpenAI-compatible local', () => {
  const plate = rectanglePart(30, 20, 10);
  assert.equal(classifyTurnIntent({ text: 'Change thickness to 5 mm', doc: plate, imagesCount: 0, workspaceMode: 'model' }).intent, 'simple_edit');
  assert.equal(classifyTurnIntent({ text: 'Build a multi-body gear housing assembly with mates', doc: plate, imagesCount: 0, workspaceMode: 'assembly' }).intent, 'complex_design');
  assert.equal(classifyTurnIntent({ text: 'Make a box', doc: emptyDoc(), imagesCount: 0, workspaceMode: 'model' }).intent, 'complex_design');
  assert.equal(classifyTurnIntent({ text: 'Fix this corner', doc: plate, imagesCount: 1, workspaceMode: 'model' }).intent, 'complex_design');

  const anthropicCfg = resolveDirectAiConfig({ env: { ANTHROPIC_API_KEY: 'sk-ant-test' } });
  assert.equal(anthropicCfg.provider, 'anthropic');
  assert.equal(anthropicCfg.configured, true);
  assert.equal(selectModelForTurn(anthropicCfg, { text: 'Edit height to 10', doc: plate, imagesCount: 0, workspaceMode: 'model' }).modelId, 'claude-haiku-4-5');
  assert.equal(selectModelForTurn(anthropicCfg, { text: 'Create a 3-part assembly', doc: plate, imagesCount: 0, workspaceMode: 'assembly' }).modelId, 'claude-sonnet-4-5');

  const geminiCfg = resolveDirectAiConfig({ env: { GEMINI_API_KEY: 'gm-test' } });
  assert.equal(geminiCfg.provider, 'google');
  assert.equal(geminiCfg.configured, true);

  const openaiCfg = resolveDirectAiConfig({ env: { OPENAI_API_KEY: 'sk-oai-test' } });
  assert.equal(openaiCfg.provider, 'openai');
  assert.equal(openaiCfg.configured, true);

  const localCfg = resolveDirectAiConfig({ env: { CAD_STUDIO_LOCAL_BASE_URL: 'http://127.0.0.1:11434/v1', CAD_STUDIO_CHAT_MODEL: 'qwen2.5-coder:32b' } });
  assert.equal(localCfg.provider, 'openai-compatible');
  assert.equal(localCfg.configured, true);
  assert.equal(localCfg.baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(localCfg.model, 'qwen2.5-coder:32b');

  const unconfigured = resolveDirectAiConfig({ env: {} });
  assert.equal(unconfigured.configured, false);
  assert.match(unconfigured.reason ?? '', /ANTHROPIC_API_KEY/);
});

test('built-in HTTP/SSE provider adapters (Anthropic, Gemini, OpenAI-compatible) stream text, reasoning, tool calls, and vision offline', async () => {
  const samplePng = new Uint8Array([137, 80, 78, 71]);
  const baseCallOpts = {
    prompt: [
      { role: 'system' as const, content: 'You are a CAD assistant.' },
      {
        role: 'user' as const,
        content: [
          { type: 'file' as const, data: samplePng, mediaType: 'image/png' },
          { type: 'text' as const, text: 'Measure top face' },
        ],
      },
    ],
    tools: [{
      type: 'function' as const,
      name: 'query__measure',
      description: 'Measure a face',
      inputSchema: { type: 'object' as const, properties: { a: { type: 'string' as const } }, required: ['a'], additionalProperties: false },
    }],
  };

  // 1. Anthropic adapter
  const antReq = buildAnthropicRequestBody('claude-sonnet-4-5', baseCallOpts, true);
  assert.equal(antReq.system, 'You are a CAD assistant.');
  assert.equal(((antReq.messages as any[])[0].content[0]).type, 'image');
  const antModel = createAnthropicLanguageModel({
    modelId: 'claude-sonnet-4-5',
    apiKey: 'test-ant',
    fetch: async () => sseResponse([
      `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 120, cache_read_input_tokens: 30 } } })}\n\n`,
      `data: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } })}\n\n`,
      `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Plan...' } })}\n\n`,
      `data: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`,
      `data: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'query__measure' } })}\n\n`,
      `data: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"a":"n1.top"}' } })}\n\n`,
      `data: ${JSON.stringify({ type: 'content_block_stop', index: 1 })}\n\n`,
      `data: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 18 } })}\n\n`,
    ]),
  });
  const antGen = await antModel.doGenerate(baseCallOpts);
  assert.equal(antGen.finishReason.unified, 'tool-calls');
  assert.ok(antGen.content.some(c => c.type === 'reasoning' && c.text === 'Plan...'));
  assert.ok(antGen.content.some(c => c.type === 'tool-call' && c.toolName === 'query__measure' && c.input === '{"a":"n1.top"}'));
  assert.equal(antGen.usage.inputTokens.cacheRead, 30);

  // 2. Google Gemini adapter
  const gemReq = buildGoogleGeminiRequestBody(baseCallOpts);
  assert.ok(gemReq.systemInstruction);
  assert.equal(((gemReq.contents as any[])[0].parts[0]).inlineData.mimeType, 'image/png');
  const gemModel = createGoogleGeminiLanguageModel({
    modelId: 'gemini-2.5-pro',
    apiKey: 'test-gem',
    fetch: async () => sseResponse([
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { name: 'query__measure', args: { a: 'n1.top' } } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 15 } })}\n\n`,
    ]),
  });
  const gemGen = await gemModel.doGenerate(baseCallOpts);
  assert.equal(gemGen.finishReason.unified, 'tool-calls');
  assert.ok(gemGen.content.some(c => c.type === 'tool-call' && c.toolName === 'query__measure'));
  assert.equal(gemGen.usage.inputTokens.total, 100);

  // 3. OpenAI / OpenAI-compatible local adapter
  const oaiReq = buildOpenAIRequestBody('qwen2.5-coder:32b', baseCallOpts, true);
  assert.match((((oaiReq.messages as any[])[1].content[0]).image_url.url), /^data:image\/png;base64,/);
  const oaiModel = createOpenAICompatibleLanguageModel({
    provider: 'openai-compatible',
    modelId: 'qwen2.5-coder:32b',
    baseUrl: 'http://127.0.0.1:11434/v1',
    fetch: async () => sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 90, completion_tokens: 8 } })}\n\n`,
      `data: [DONE]\n\n`,
    ]),
  });
  const oaiGen = await oaiModel.doGenerate(baseCallOpts);
  assert.equal(oaiGen.finishReason.unified, 'stop');
  assert.ok(oaiGen.content.some(c => c.type === 'text' && c.text === 'Done.'));
  assert.equal(oaiGen.usage.inputTokens.total, 90);
});

test('DirectAiRunner aborts cleanly when client AbortSignal fires', async () => {
  const plate = rectanglePart(10, 10, 10);
  const work = scratch();
  const statePath = join(work, 'state.json');
  writeFileSync(statePath, JSON.stringify({ doc: plate, changed: false } satisfies StateFile));

  const controller = new AbortController();
  controller.abort();

  const runner = createDirectAiRunner({
    languageModel: new MockLanguageModelV3({
      doStream: async () => { throw new Error('should not be called when already aborted'); },
    }),
  });
  const events: ChatServerEvent[] = [];
  try {
    await runner.runTurn({
      statePath,
      workDir: work,
      prompt: 'hi',
      rawText: 'hi',
      authoredText: 'hi',
      doc: plate,
      images: [],
      autonomyLevel: 2,
      approvalRequested: false,
      selectedTools: {},
    }, { emit: e => events.push(e), signal: controller.signal });

    const done = events.find((e): e is Extract<ChatServerEvent, { type: 'done' }> => e.type === 'done')!;
    assert.equal(done.end, 'aborted');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('DirectAiRunner persists real geometry edits verifiable by cad-model evaluateDoc', async () => {
  const plate = rectanglePart(40, 20, 10);
  const work = scratch();
  const statePath = join(work, 'state.json');
  writeFileSync(statePath, JSON.stringify({ doc: plate, changed: false } satisfies StateFile));

  let step = 0;
  const runner = createDirectAiRunner({
    languageModel: new MockLanguageModelV3({
      doStream: async () => {
        step++;
        if (step === 1) {
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start', warnings: [] },
                { type: 'tool-call', toolCallId: 'tc_1', toolName: 'features__edit', input: JSON.stringify({ index: 1, values: { h: 25 } }) },
                { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: { inputTokens: { total: 80, noCache: 80, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } } },
              ],
            }),
          };
        }
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              { type: 'text-start', id: 't1' },
              { type: 'text-delta', id: 't1', delta: 'Height is now 25 mm.' },
              { type: 'text-end', id: 't1' },
              { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 90, noCache: 90, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 8, text: 8, reasoning: 0 } } },
            ],
          }),
        };
      },
    }),
  });

  const events: ChatServerEvent[] = [];
  try {
    await runner.runTurn({
      statePath,
      workDir: work,
      prompt: 'Set height to 25 mm',
      rawText: 'Set height to 25 mm',
      authoredText: 'Set height to 25 mm',
      doc: plate,
      images: [],
      autonomyLevel: 2,
      approvalRequested: false,
      workspaceMode: 'model',
      selectedTools: {},
    }, { emit: e => events.push(e), signal: new AbortController().signal });

    const done = events.find((e): e is Extract<ChatServerEvent, { type: 'done' }> => e.type === 'done')!;
    assert.equal(done.end, 'done');
    assert.ok(done.doc);
    const ev = evaluateDoc(done.doc as StudioDoc, 1);
    assert.ok(ev.ok);
    assert.ok(Math.abs((ev.bodies[0].volume ?? 0) - 40 * 20 * 25) < 1e-6);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
