// Zero-CLI in-browser Direct AI runner for BYOK (Anthropic, Google Gemini, OpenAI, OpenAI-compatible)
// and Instant Cloud Trial proxy endpoints (#929).
// Executes CAD tools directly against `@barocss/cad-model` (`runTool` + `captureOp`) using the studio's
// own evaluator and emits the exact same `TurnEvent` stream as `runServerTurn` (`text`, `reasoning`,
// `tool`, `state`, `done`), enabling instant zero-CLI 3D CAD generation and live `onPreview` updates.
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import { runTool, type ChatState, type Evaluate } from '@barocss/cad-model/chat/tools';
import { GROUPS, v1Call, v2Result } from '@barocss/cad-model/chat/groups';
import { TOOLSET } from '@barocss/cad-model/chat/toolset';
import { captureOp, type TurnOp } from '@barocss/cad-model/chat/merge';
import { isObj } from '@barocss/cad-model/util/guards';
import type { TurnEvent } from './client';
import {
  byokProviderInfo,
  effectiveByokBaseUrl,
  effectiveByokModel,
  type ByokConfig,
} from './aiRuntime';
import {
  formatStudioContextPrompt,
  studioContextRequiresProposalOnly,
  type StudioTurnContext,
} from './studioTurnContext';
import { formatViewportSnapshotNote, type ViewportSnapshot } from './viewportSnapshot';

export interface BrowserAiImage {
  media_type: string;
  data: string;
}

export interface BrowserByokTurnOptions {
  byok: ByokConfig;
  text: string;
  doc: StudioDoc;
  autonomy?: number;
  turns?: readonly string[];
  images?: readonly BrowserAiImage[];
  studioContext?: StudioTurnContext;
  viewportSnapshot?: ViewportSnapshot;
  evaluate?: Evaluate;
  maxSteps?: number;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
  onEvent(e: TurnEvent): void;
}

interface ProviderToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

interface ProviderStepResult {
  text: string;
  reasoning?: string;
  toolCalls: ProviderToolCall[];
  rawAssistantMessage: unknown;
}

const DEFAULT_MAX_STEPS = 16;

function stateNoteForBrowser(doc: StudioDoc, level: number): string {
  const open = (doc.proposals ?? []).filter(p => p.status === 'open').length;
  return `[Current part: ${doc.nodes.length} feature${doc.nodes.length === 1 ? '' : 's'}. Call query (action "summary") when you need its faces and edges. Autonomy L${level}.${open ? ` ${open} open proposal${open > 1 ? 's' : ''}.` : ''}]`;
}

function summarizeToolResult(handler: string, text: string, isError: boolean): string {
  let j: Record<string, unknown>;
  try { j = JSON.parse(text) as Record<string, unknown>; } catch { return text.slice(0, 160); }
  if (isError || j.ok === false) return String(j.error ?? text);
  if (handler === 'get_part_summary') {
    const bodies = Array.isArray(j.bodies) ? j.bodies.length : 0;
    return `${j.feature_count ?? 0} features, ${bodies} bodies`;
  }
  if (typeof j.did === 'string' && Array.isArray(j.bodies)) {
    const vol = (j.bodies as { volume?: number | null }[]).reduce((sum, b) => sum + (b.volume ?? 0), 0);
    return `${j.did} → ${j.bodies.length} bod${j.bodies.length === 1 ? 'y' : 'ies'}, ${Math.round(vol)} mm³`;
  }
  if (typeof j.did === 'string') return j.did;
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

function v1HandlerName(name: string, input: unknown): string {
  const v = v1Call(name, input);
  return v && !('error' in v) ? v.name : name;
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (isObj(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return isObj(parsed) ? parsed : {};
    } catch { return {}; }
  }
  return {};
}

function buildProviderTools() {
  return TOOLSET.tools.map(tool => ({
    name: tool.name,
    description: tool.description,
    schema: tool.input_schema,
  }));
}

async function callAnthropicStep(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  system: string;
  messages: unknown[];
  signal?: AbortSignal;
  fetchImpl: typeof globalThis.fetch;
}): Promise<ProviderStepResult> {
  const tools = buildProviderTools().map(t => ({
    name: t.name,
    description: t.description,
    input_schema: t.schema,
  }));
  const res = await params.fetchImpl(`${params.baseUrl}/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': params.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: params.model,
      max_tokens: 4096,
      system: params.system,
      messages: params.messages,
      tools,
    }),
    signal: params.signal,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Anthropic API error (${res.status}): ${errText.slice(0, 240) || res.statusText}`);
  }
  const data = await res.json() as { content?: { type: string; text?: string; thinking?: string; id?: string; name?: string; input?: unknown }[] };
  const blocks = Array.isArray(data.content) ? data.content : [];
  const text = blocks.filter(b => b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('');
  const reasoning = blocks.filter(b => b.type === 'thinking' && typeof b.thinking === 'string').map(b => b.thinking).join('');
  const toolCalls: ProviderToolCall[] = blocks
    .filter(b => b.type === 'tool_use' && typeof b.name === 'string')
    .map((b, i) => ({
      id: b.id ?? `call-${i + 1}`,
      name: b.name!,
      input: parseJsonObject(b.input),
    }));
  return {
    text,
    ...(reasoning ? { reasoning } : {}),
    toolCalls,
    rawAssistantMessage: { role: 'assistant', content: blocks },
  };
}

async function callOpenAiStep(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  system: string;
  messages: unknown[];
  signal?: AbortSignal;
  fetchImpl: typeof globalThis.fetch;
}): Promise<ProviderStepResult> {
  const tools = buildProviderTools().map(t => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.schema,
    },
  }));
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (params.apiKey.trim()) headers.authorization = `Bearer ${params.apiKey.trim()}`;
  const res = await params.fetchImpl(`${params.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: params.model,
      messages: [{ role: 'system', content: params.system }, ...params.messages],
      tools,
    }),
    signal: params.signal,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenAI-compatible API error (${res.status}): ${errText.slice(0, 240) || res.statusText}`);
  }
  const data = await res.json() as {
    choices?: {
      message?: {
        role?: string;
        content?: string | null;
        reasoning_content?: string | null;
        tool_calls?: { id?: string; type?: string; function?: { name?: string; arguments?: string } }[];
      };
    }[];
  };
  const msg = data.choices?.[0]?.message ?? {};
  const text = typeof msg.content === 'string' ? msg.content : '';
  const reasoning = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : undefined;
  const toolCalls: ProviderToolCall[] = (msg.tool_calls ?? [])
    .filter(tc => typeof tc.function?.name === 'string')
    .map((tc, i) => ({
      id: tc.id ?? `call-${i + 1}`,
      name: tc.function!.name!,
      input: parseJsonObject(tc.function!.arguments),
    }));
  return {
    text,
    ...(reasoning ? { reasoning } : {}),
    toolCalls,
    rawAssistantMessage: {
      role: 'assistant',
      content: text || null,
      ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}),
    },
  };
}

function sanitizeGeminiSchema(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k === 'additionalProperties' || k === '$schema') continue;
    out[k] = sanitizeGeminiSchema(v);
  }
  return out;
}

async function callGeminiStep(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  system: string;
  contents: unknown[];
  signal?: AbortSignal;
  fetchImpl: typeof globalThis.fetch;
}): Promise<ProviderStepResult> {
  const functionDeclarations = buildProviderTools().map(t => ({
    name: t.name,
    description: t.description,
    parameters: sanitizeGeminiSchema(t.schema),
  }));
  const url = `${params.baseUrl}/models/${encodeURIComponent(params.model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`;
  const res = await params.fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: params.system }] },
      contents: params.contents,
      tools: [{ functionDeclarations }],
    }),
    signal: params.signal,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 240) || res.statusText}`);
  }
  const data = await res.json() as {
    candidates?: {
      content?: {
        role?: string;
        parts?: { text?: string; thought?: boolean; functionCall?: { name?: string; args?: unknown } }[];
      };
    }[];
  };
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const text = parts.filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('');
  const reasoning = parts.filter(p => p.thought && typeof p.text === 'string').map(p => p.text).join('');
  const toolCalls: ProviderToolCall[] = parts
    .filter(p => typeof p.functionCall?.name === 'string')
    .map((p, i) => ({
      id: `gemini-call-${i + 1}`,
      name: p.functionCall!.name!,
      input: parseJsonObject(p.functionCall!.args),
    }));
  return {
    text,
    ...(reasoning ? { reasoning } : {}),
    toolCalls,
    rawAssistantMessage: { role: 'model', parts },
  };
}

let browserEvalRev = 1;

/**
 * Runs a multi-step BYOK CAD chat turn directly inside the browser without any local CLI or chatServer.
 * Tool calls mutate a working `StudioDoc`, run through the Studio evaluator, and emit live `state`
 * previews plus final `done` events compatible with `StudioTransport` and `useStudioChat`.
 */
export async function runBrowserByokTurn(options: BrowserByokTurnOptions): Promise<Extract<TurnEvent, { type: 'done' }>> {
  const { byok, onEvent, signal } = options;
  const provider = byok.provider;
  const info = byokProviderInfo(provider);
  const apiKey = byok.apiKey.trim();
  const baseUrl = effectiveByokBaseUrl(byok);
  const model = effectiveByokModel(byok);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  if (!apiKey && provider !== 'openai-compatible') {
    return { type: 'done', end: 'error', error: `Missing ${info.label} API key. Open AI Runtime settings to configure BYOK.` };
  }

  const evaluate: Evaluate = options.evaluate ?? (async (doc, screwWinding) =>
    evaluateDoc(doc, browserEvalRev++, 8, false, screwWinding));

  const modeProposalOnly = studioContextRequiresProposalOnly(options.studioContext);
  const autonomyLevel = modeProposalOnly ? 1 : (options.autonomy ?? 2);
  const contextBlock = options.studioContext ? `\n\n${formatStudioContextPrompt(options.studioContext)}` : '';
  const snapshotNote = options.viewportSnapshot ? formatViewportSnapshotNote(options.viewportSnapshot) : '';
  const turnImages: BrowserAiImage[] = options.viewportSnapshot
    ? [{ media_type: options.viewportSnapshot.media_type, data: options.viewportSnapshot.data }, ...(options.images ?? [])]
    : [...(options.images ?? [])];
  const prompt = `${stateNoteForBrowser(options.doc, autonomyLevel)}${contextBlock}\n\n${options.text}${snapshotNote}`;

  let firstEval: EvalResult | null;
  try {
    firstEval = await evaluate(options.doc);
  } catch (error) {
    return { type: 'done', end: 'error', error: error instanceof Error ? error.message : String(error) };
  }

  let state: ChatState = {
    doc: options.doc,
    turnBase: options.doc,
    bodies: firstEval?.ok ? firstEval.bodies : [],
    ...(options.turns ? { turns: [...options.turns] } : {}),
    ...(modeProposalOnly ? { approvalRequired: true } : {}),
  };
  let changed = false;
  const ops: TurnOp[] = [];
  let sentOps = 0;

  const takeNewOps = (): TurnOp[] => {
    const slice = ops.slice(sentOps);
    sentOps = ops.length;
    return slice;
  };

  // Build provider-specific initial conversation payload.
  const messages: unknown[] = [];
  if (provider === 'anthropic') {
    messages.push({
      role: 'user',
      content: [
        ...turnImages.map(img => ({
          type: 'image',
          source: { type: 'base64', media_type: img.media_type, data: img.data },
        })),
        { type: 'text', text: prompt },
      ],
    });
  } else if (provider === 'google') {
    messages.push({
      role: 'user',
      parts: [
        ...turnImages.map(img => ({ inlineData: { mimeType: img.media_type, data: img.data } })),
        { text: prompt },
      ],
    });
  } else {
    messages.push({
      role: 'user',
      content: turnImages.length
        ? [
            ...turnImages.map(img => ({ type: 'image_url', image_url: { url: `data:${img.media_type};base64,${img.data}` } })),
            { type: 'text', text: prompt },
          ]
        : prompt,
    });
  }

  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;

  try {
    for (let step = 0; step < maxSteps; step++) {
      if (signal?.aborted) {
        return {
          type: 'done',
          end: 'aborted',
          ...(changed ? { doc: state.doc } : {}),
          ...(ops.length > sentOps ? { ops: takeNewOps() } : {}),
        };
      }

      const result = provider === 'anthropic'
        ? await callAnthropicStep({ baseUrl, apiKey, model, system: TOOLSET.prompt, messages, signal, fetchImpl })
        : provider === 'google'
          ? await callGeminiStep({ baseUrl, apiKey, model, system: TOOLSET.prompt, contents: messages, signal, fetchImpl })
          : await callOpenAiStep({ baseUrl, apiKey, model, system: TOOLSET.prompt, messages, signal, fetchImpl });

      if (result.reasoning) onEvent({ type: 'reasoning', delta: result.reasoning });
      if (result.text) onEvent({ type: 'text', delta: result.text });

      if (!result.toolCalls.length) {
        return {
          type: 'done',
          end: 'done',
          ...(changed ? { doc: state.doc } : {}),
          ...(state.selection ? { selection: state.selection } : {}),
          ...(ops.length > sentOps ? { ops: takeNewOps() } : {}),
        };
      }

      messages.push(result.rawAssistantMessage);

      const anthropicResults: unknown[] = [];
      const geminiResults: unknown[] = [];

      for (const call of result.toolCalls) {
        if (signal?.aborted) {
          return {
            type: 'done',
            end: 'aborted',
            ...(changed ? { doc: state.doc } : {}),
            ...(ops.length > sentOps ? { ops: takeNewOps() } : {}),
          };
        }

        let toolText: string;
        let isError: boolean;
        const handler = v1HandlerName(call.name, call.input);
        const beforeDoc = state.doc;

        if (!(call.name in GROUPS)) {
          toolText = JSON.stringify({ ok: false, error: `Unknown tool: ${call.name}. Available: ${Object.keys(GROUPS).join(', ')}.` });
          isError = true;
        } else {
          const out = await runTool(state, call.name, call.input, evaluate);
          if (out.changed) {
            const v1 = v1Call(call.name, call.input);
            ops.push(captureOp(
              beforeDoc,
              out.state.doc,
              v1 && !('error' in v1) ? v1.name : call.name,
              v1 && !('error' in v1) ? v1.args : call.input,
            ));
          }
          state = out.state;
          changed ||= out.changed;
          toolText = v2Result(out.content, handler);
          isError = out.isError || /"ok":false/.test(toolText);
        }

        const summary = summarizeToolResult(handler, toolText, isError);
        onEvent({
          type: 'tool',
          name: call.name,
          input: call.input,
          summary,
          isError,
        });

        if (changed && ops.length > sentOps) {
          onEvent({ type: 'state', doc: state.doc, ops: takeNewOps() });
        }

        if (provider === 'anthropic') {
          anthropicResults.push({
            type: 'tool_result',
            tool_use_id: call.id,
            content: toolText,
            ...(isError ? { is_error: true } : {}),
          });
        } else if (provider === 'google') {
          let parsedResp: Record<string, unknown>;
          try {
            const parsed = JSON.parse(toolText);
            parsedResp = isObj(parsed) ? parsed : { result: parsed };
          } catch {
            parsedResp = { result: toolText };
          }
          geminiResults.push({
            functionResponse: {
              name: call.name,
              response: parsedResp,
            },
          });
        } else {
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: toolText,
          });
        }
      }

      if (provider === 'anthropic') {
        messages.push({ role: 'user', content: anthropicResults });
      } else if (provider === 'google') {
        messages.push({ role: 'user', parts: geminiResults });
      }
    }

    return {
      type: 'done',
      end: 'error',
      error: `Stopped after ${maxSteps} steps.`,
      ...(changed ? { doc: state.doc } : {}),
      ...(ops.length > sentOps ? { ops: takeNewOps() } : {}),
    };
  } catch (error) {
    if (signal?.aborted) {
      return {
        type: 'done',
        end: 'aborted',
        ...(changed ? { doc: state.doc } : {}),
        ...(ops.length > sentOps ? { ops: takeNewOps() } : {}),
      };
    }
    return {
      type: 'done',
      end: 'error',
      error: error instanceof Error ? error.message : String(error),
      ...(changed ? { doc: state.doc } : {}),
      ...(ops.length > sentOps ? { ops: takeNewOps() } : {}),
    };
  }
}
