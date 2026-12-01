import test from 'node:test';
import assert from 'node:assert/strict';
import { rectanglePart, starterDoc } from '@barocss/cad-model/engine/doc';
import { runBrowserByokTurn } from '../src/chat/browserAiRunner';
import type { TurnEvent } from '../src/chat/client';
import type { StudioTurnContext } from '../src/chat/studioTurnContext';

const PNG_MAGIC = [137, 80, 78, 71, 13, 10, 26, 10];

function makeContext(mode: StudioTurnContext['mode']): StudioTurnContext {
  return {
    version: 1,
    mode,
    selection: { faces: [], edges: [], vertices: [], bodies: [], instances: [], direct: [] },
  };
}

function assertNoForbiddenGeminiKeywords(node: unknown, path = '$'): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((item, idx) => assertNoForbiddenGeminiKeywords(item, `${path}[${idx}]`));
    return;
  }
  const obj = node as Record<string, unknown>;
  for (const forbidden of ['additionalProperties', '$schema', 'oneOf', 'const', 'anyOf', 'uniqueItems', 'exclusiveMinimum']) {
    assert.equal(forbidden in obj, false, `${path} must not contain Gemini-unsupported keyword "${forbidden}"`);
  }
  if ('type' in obj) {
    assert.equal(Array.isArray(obj.type), false, `${path}.type must not be an array for Gemini`);
  }
  for (const [k, v] of Object.entries(obj)) {
    assertNoForbiddenGeminiKeywords(v, `${path}.${k}`);
  }
}

test('browserAiRunner binds dynamic toolsets for model, drawing, and sketch modes and dispatches flattened calls', async () => {
  // 1. Model mode: exposes direct dynamic tools (features__edit, query__render, proposals__propose) & dispatches features__edit.
  const modelBodies: Record<string, any>[] = [];
  let modelStep = 0;
  const modelEvents: TurnEvent[] = [];
  const modelDone = await runBrowserByokTurn({
    byok: { provider: 'anthropic', apiKey: 'sk-ant-test' },
    text: 'Raise plate height to 14 mm',
    doc: rectanglePart(40, 20, 8),
    turnContext: makeContext('model'),
    fetch: (async (_url, init) => {
      modelStep++;
      modelBodies.push(JSON.parse(String(init?.body ?? '{}')));
      if (modelStep === 1) {
        return new Response(JSON.stringify({
          content: [{
            type: 'tool_use',
            id: 'tu-edit',
            name: 'features__edit',
            input: { index: 1, values: { h: 14 } },
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        content: [{ type: 'text', text: 'Height updated to 14 mm.' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
    onEvent: e => modelEvents.push(e),
  });

  assert.equal(modelDone.end, 'done');
  assert.ok(modelDone.doc);
  assert.equal((modelDone.doc.nodes[1] as { height?: number }).height, 14);
  const firstAnthropicReq = modelBodies[0];
  assert.match(firstAnthropicReq.system, /Dynamic tool schemas active for "model" mode/);
  const modelToolNames = (firstAnthropicReq.tools as { name: string }[]).map(t => t.name);
  assert.ok(modelToolNames.includes('features__edit'));
  assert.ok(modelToolNames.includes('query__render'));
  assert.ok(modelToolNames.includes('proposals__propose'));
  const renderDef = (firstAnthropicReq.tools as { name: string; input_schema: { properties?: Record<string, unknown> } }[]).find(t => t.name === 'query__render')!;
  assert.ok('labels' in (renderDef.input_schema.properties ?? {}));
  assert.ok('explode' in (renderDef.input_schema.properties ?? {}));
  assert.ok('diff' in (renderDef.input_schema.properties ?? {}));
  // Tool event reports canonical v2 group name/input for UI compatibility.
  assert.ok(modelEvents.some(e => e.type === 'tool' && e.name === 'features' && (e.input as { action?: string }).action === 'edit' && !e.isError));

  // 2. Drawing mode: binds drawing__dimensions and drawing__issues directly.
  let drawingReq: Record<string, any> = {};
  const drawingDone = await runBrowserByokTurn({
    byok: { provider: 'openai', apiKey: 'sk-openai-test' },
    text: 'Check drawing dimensions',
    doc: starterDoc(),
    studioContext: makeContext('drawing'),
    fetch: (async (_url, init) => {
      drawingReq = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Ready to inspect drawing.' } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
    onEvent: () => {},
  });
  assert.equal(drawingDone.end, 'done');
  const drawingToolNames = (drawingReq.tools as { function: { name: string } }[]).map(t => t.function.name);
  assert.ok(drawingToolNames.includes('drawing__dimensions'));
  assert.ok(drawingToolNames.includes('drawing__issues'));
  assert.ok(drawingToolNames.includes('query__render'));
  assert.match(drawingReq.messages[0].content, /Dynamic tool schemas active for "drawing" mode/);

  // 3. Sketch mode on Gemini: binds sketch core tools and sanitizes every JSON schema for Gemini.
  let geminiReq: Record<string, any> = {};
  const sketchDone = await runBrowserByokTurn({
    byok: { provider: 'google', apiKey: 'AIza-test' },
    text: 'Inspect sketch',
    doc: starterDoc(),
    turnContext: makeContext('sketch'),
    fetch: (async (_url, init) => {
      geminiReq = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: 'Sketch mode ready.' }] } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
    onEvent: () => {},
  });
  assert.equal(sketchDone.end, 'done');
  const decls = geminiReq.tools[0].functionDeclarations as { name: string; parameters: unknown }[];
  const geminiNames = decls.map(d => d.name);
  assert.ok(geminiNames.includes('features__add'));
  assert.ok(geminiNames.includes('proposals__propose'));
  assert.match(geminiReq.systemInstruction.parts[0].text, /Dynamic tool schemas active for "sketch" mode/);
  for (const decl of decls) {
    assertNoForbiddenGeminiKeywords(decl.parameters, decl.name);
  }
});

test('browserAiRunner forwards multimodal tool-result images for Anthropic, Gemini, and OpenAI with bounded cap', async () => {
  const part = rectanglePart(40, 20, 8);

  // 1. Anthropic: tool_result.content contains text + base64 PNG image block.
  const anthropicReqs: Record<string, any>[] = [];
  let anthropicStep = 0;
  const anthropicDone = await runBrowserByokTurn({
    byok: { provider: 'anthropic', apiKey: 'sk-ant-test' },
    text: 'Render views with edge labels',
    doc: part,
    fetch: (async (_url, init) => {
      anthropicStep++;
      anthropicReqs.push(JSON.parse(String(init?.body ?? '{}')));
      if (anthropicStep === 1) {
        return new Response(JSON.stringify({
          content: [{ type: 'tool_use', id: 'tu-render', name: 'query__render', input: { labels: 'both' } }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        content: [{ type: 'text', text: 'Verified geometry visually.' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
    onEvent: () => {},
  });
  assert.equal(anthropicDone.end, 'done');
  const anthropicToolMsg = anthropicReqs[1].messages.at(-1);
  assert.equal(anthropicToolMsg.role, 'user');
  const toolResultBlock = anthropicToolMsg.content[0];
  assert.equal(toolResultBlock.type, 'tool_result');
  assert.equal(toolResultBlock.tool_use_id, 'tu-render');
  assert.ok(Array.isArray(toolResultBlock.content));
  assert.equal(toolResultBlock.content[0].type, 'text');
  assert.equal(toolResultBlock.content[1].type, 'image');
  assert.equal(toolResultBlock.content[1].source.type, 'base64');
  assert.equal(toolResultBlock.content[1].source.media_type, 'image/png');
  assert.deepEqual([...Buffer.from(toolResultBlock.content[1].source.data, 'base64').subarray(0, 8)], PNG_MAGIC);

  // 2. Google Gemini: role 'user' turn includes both functionResponse and inlineData image part.
  const geminiReqs: Record<string, any>[] = [];
  let geminiStep = 0;
  const geminiDone = await runBrowserByokTurn({
    byok: { provider: 'google', apiKey: 'AIza-test' },
    text: 'Render views',
    doc: part,
    fetch: (async (_url, init) => {
      geminiStep++;
      geminiReqs.push(JSON.parse(String(init?.body ?? '{}')));
      if (geminiStep === 1) {
        return new Response(JSON.stringify({
          candidates: [{
            content: {
              role: 'model',
              parts: [{ functionCall: { name: 'query__render', args: { labels: 'faces' } } }],
            },
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: 'Looks good in Gemini.' }] } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
    onEvent: () => {},
  });
  assert.equal(geminiDone.end, 'done');
  const geminiToolTurn = geminiReqs[1].contents.at(-1);
  assert.equal(geminiToolTurn.role, 'user');
  assert.equal(geminiToolTurn.parts[0].functionResponse.name, 'query__render');
  assert.equal(geminiToolTurn.parts[1].inlineData.mimeType, 'image/png');
  assert.deepEqual([...Buffer.from(geminiToolTurn.parts[1].inlineData.data, 'base64').subarray(0, 8)], PNG_MAGIC);

  // 3. OpenAI: role 'tool' text message followed by role 'user' multimodal image_url message.
  const openaiReqs: Record<string, any>[] = [];
  let openaiStep = 0;
  const openaiDone = await runBrowserByokTurn({
    byok: { provider: 'openai', apiKey: 'sk-openai-test' },
    text: 'Render views',
    doc: part,
    fetch: (async (_url, init) => {
      openaiStep++;
      openaiReqs.push(JSON.parse(String(init?.body ?? '{}')));
      if (openaiStep === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{
                id: 'call-render-1',
                type: 'function',
                function: { name: 'query__render', arguments: JSON.stringify({ labels: 'faces' }) },
              }],
            },
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Verified in OpenAI.' } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
    onEvent: () => {},
  });
  assert.equal(openaiDone.end, 'done');
  const openaiMsgs = openaiReqs[1].messages as Record<string, any>[];
  const toolMsg = openaiMsgs.at(-2)!;
  const imageMsg = openaiMsgs.at(-1)!;
  assert.equal(toolMsg.role, 'tool');
  assert.equal(toolMsg.tool_call_id, 'call-render-1');
  assert.equal(imageMsg.role, 'user');
  assert.equal(imageMsg.content[0].type, 'text');
  assert.equal(imageMsg.content[1].type, 'image_url');
  assert.match(imageMsg.content[1].image_url.url, /^data:image\/png;base64,/);
  const decodedOpenAi = Buffer.from(imageMsg.content[1].image_url.url.replace(/^data:image\/png;base64,/, ''), 'base64');
  assert.deepEqual([...decodedOpenAi.subarray(0, 8)], PNG_MAGIC);

  // 4. Bounded per-turn image budget: cap at maxToolImages=2 across 3 render calls.
  const cappedReqs: Record<string, any>[] = [];
  let capStep = 0;
  const capDone = await runBrowserByokTurn({
    byok: { provider: 'anthropic', apiKey: 'sk-ant-test' },
    text: 'Render three times',
    doc: part,
    maxToolImages: 2,
    fetch: (async (_url, init) => {
      capStep++;
      cappedReqs.push(JSON.parse(String(init?.body ?? '{}')));
      if (capStep <= 3) {
        return new Response(JSON.stringify({
          content: [{ type: 'tool_use', id: `tu-${capStep}`, name: 'query__render', input: { labels: 'faces' } }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        content: [{ type: 'text', text: 'Done.' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
    onEvent: () => {},
  });
  assert.equal(capDone.end, 'done');
  const finalMsgs = cappedReqs[3].messages as { role: string; content: unknown }[];
  const toolResultBlocks = finalMsgs
    .filter(m => m.role === 'user' && Array.isArray(m.content))
    .flatMap(m => (m.content as { type: string; content?: unknown }[]).filter(b => b.type === 'tool_result'));
  assert.equal(toolResultBlocks.length, 3);
  assert.ok(Array.isArray(toolResultBlocks[0].content), '1st render includes image');
  assert.ok(Array.isArray(toolResultBlocks[1].content), '2nd render includes image');
  assert.equal(typeof toolResultBlocks[2].content, 'string', '3rd render capped to text-only by maxToolImages=2');
});

test('browserAiRunner emits proposalRef on tool events when a proposal is created', async () => {
  const events: TurnEvent[] = [];
  let step = 0;
  const done = await runBrowserByokTurn({
    byok: { provider: 'anthropic', apiKey: 'sk-ant-test' },
    text: 'Propose adding a cylinder boss',
    doc: rectanglePart(40, 20, 8),
    fetch: (async () => {
      step++;
      if (step === 1) {
        return new Response(JSON.stringify({
          content: [{
            type: 'tool_use',
            id: 'tu-prop',
            name: 'proposals__propose',
            input: {
              title: 'Add cylinder boss',
              ops: [{ tool: 'features', args: { action: 'command', command: 'cylinder', values: { r: 5, h: 12, x: 20, y: 10, z: 8 } } }],
            },
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        content: [{ type: 'text', text: 'Proposal P1 is ready for review.' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
    onEvent: e => events.push(e),
  });

  assert.equal(done.end, 'done');
  assert.ok(done.doc?.proposals?.length === 1);
  const created = done.doc!.proposals![0];
  const toolEvt = events.find((e): e is Extract<TurnEvent, { type: 'tool' }> => e.type === 'tool');
  assert.ok(toolEvt, 'tool event emitted');
  assert.equal(toolEvt.name, 'proposals');
  assert.equal((toolEvt.input as { action?: string }).action, 'propose');
  assert.equal(toolEvt.isError, false);
  assert.match(toolEvt.summary, /\bP1\b/);
  assert.deepEqual(toolEvt.proposalRef, { id: created.id, at: created.at });
});
