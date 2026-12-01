// Direct AI SDK adapter (#916): runs multi-provider LLMs (Anthropic, Google Gemini, OpenAI,
// OpenAI-compatible local endpoints) in-process via the `ai` v7 SDK (`streamText` + `tool` + `jsonSchema`),
// with per-intent model routing, native vision image inputs, context-scoped dynamic tool schema binding,
// and the exact same `cad-model` tool executor + `ChatServerEvent` SSE / Proposal pipeline as `cliRunner.ts`.
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  LanguageModel,
  ModelMessage,
  ToolSet,
  UserContent,
} from 'ai';

type AiSdkModule = typeof import('ai');
let cachedAiSdk: Promise<AiSdkModule> | null = null;

/**
 * Loads the installed `ai` v7 SDK via Node's native ESM loader so esbuild ESM bundles
 * (such as `scripts/test.mjs` and `scripts/chat-server.mjs`) do not inline CJS-only
 * transitive dependencies (`@vercel/oidc`) that call dynamic `require('path')`.
 */
function loadAiSdk(): Promise<AiSdkModule> {
  return cachedAiSdk ??= (async () => {
    const pkg = ['a', 'i'].join('');
    try {
      return await import(/* @vite-ignore */ pkg) as AiSdkModule;
    } catch {
      let dir = process.cwd();
      for (let i = 0; i < 6; i++) {
        try {
          const req = createRequire(join(dir, 'package.json'));
          const entry = req.resolve(pkg);
          return await import(/* @vite-ignore */ pathToFileURL(entry).href) as AiSdkModule;
        } catch {
          const parent = dirname(dir);
          if (parent === dir) break;
          dir = parent;
        }
      }
      throw new Error('Could not resolve installed "ai" SDK package.');
    }
  })();
}
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  buildDynamicToolset,
  inferWorkspaceMode,
  type DynamicToolset,
  type WorkspaceMode,
} from '@barocss/cad-model/chat/dynamicToolset';
import { TOOLSET } from '@barocss/cad-model/chat/toolset';
import type { ToolDefinition } from '@barocss/cad-model/chat/api';
import {
  createInProcessToolExecutor,
  type AgentRunnerStatus,
  type AgentTurnContext,
  type AgentTurnRequest,
  type AgentTurnRunner,
  type InProcessToolExecutionResult,
  type TurnImage,
  type TurnUsage,
} from './agentRunner';
import { MAX_TURNS } from './cliRunner';
import { ROBOT_CHECK, robotCheckListed } from './robotL3/tool';
import { SELECTED_NATIVE_CHECK, selectedNativeCheckTool } from './taskRun/nativeEvidence';
import {
  SELECTED_APPROVAL_EVIDENCE,
  SELECTED_FOLLOW_UP_REPAIR,
  selectedApprovalEvidenceTool,
  selectedFollowUpRepairTool,
} from './selectedApprovalEvidence';
import { SELECTED_FACE_DIAGNOSIS, selectedFaceDiagnosisTool } from './selectedFaceDiagnosis';

export type DirectAiProvider = 'anthropic' | 'google' | 'openai' | 'openai-compatible';
export type TurnIntent = 'simple_edit' | 'complex_design';

export interface ModelRouteDecision {
  readonly intent: TurnIntent;
  readonly provider: DirectAiProvider;
  readonly modelId: string;
  readonly reason: string;
}

export interface DirectAiRunnerOptions {
  /** Provider backend (`anthropic | google | openai | openai-compatible`). Auto-detected from env if omitted. */
  provider?: DirectAiProvider;
  /** Default model ID when intent-specific models are not overridden. */
  model?: string;
  /** Fast/lightweight model for simple parameter/value edits and read queries. */
  fastModel?: string;
  /** Frontier reasoning model for complex multi-feature/assembly/vision design synthesis. */
  complexModel?: string;
  /** API key (falls back to provider-standard environment variables). */
  apiKey?: string;
  /** Custom API base URL (required or defaulted for `openai-compatible` local endpoints). */
  baseUrl?: string;
  /** Enable context-scoped dynamic tool schema binding (default: `true`). */
  dynamicSchemas?: boolean;
  /** Explicit workspace mode override (otherwise inferred from request/document). */
  workspaceMode?: WorkspaceMode;
  /** Maximum steps per turn (default: `MAX_TURNS = 24`). */
  maxTurns?: number;
  /** Optional pre-constructed AI SDK `LanguageModel` or route-based factory (ideal for mocks & custom providers). */
  languageModel?: LanguageModel | ((route: ModelRouteDecision) => LanguageModel);
  /** Optional custom `fetch` implementation for offline provider protocol tests. */
  fetch?: typeof globalThis.fetch;
  /** Optional environment map override (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Optional hook invoked once a route + toolset is selected for a turn (useful for telemetry/benchmarks). */
  onTurnPlanned?: (info: { route: ModelRouteDecision; toolset: DynamicToolset | null; toolCount: number; schemaChars: number }) => void;
}

export interface ResolvedDirectAiConfig {
  provider: DirectAiProvider;
  model: string;
  fastModel: string;
  complexModel: string;
  apiKey?: string;
  baseUrl: string;
  dynamicSchemas: boolean;
  maxTurns: number;
  configured: boolean;
  reason?: string;
}

const DEFAULT_PROVIDER_MODELS: Record<DirectAiProvider, { fast: string; complex: string; baseUrl: string }> = {
  anthropic: {
    fast: 'claude-haiku-4-5',
    complex: 'claude-sonnet-4-5',
    baseUrl: 'https://api.anthropic.com/v1',
  },
  google: {
    fast: 'gemini-2.5-flash',
    complex: 'gemini-2.5-pro',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  },
  openai: {
    fast: 'gpt-4.1-mini',
    complex: 'gpt-4.1',
    baseUrl: 'https://api.openai.com/v1',
  },
  'openai-compatible': {
    fast: 'local-fast',
    complex: 'local-model',
    baseUrl: 'http://127.0.0.1:11434/v1',
  },
};

function isDirectProvider(v: string | undefined): v is DirectAiProvider {
  return v === 'anthropic' || v === 'google' || v === 'openai' || v === 'openai-compatible';
}

/** Resolves direct AI SDK provider, API credentials, endpoint, and fast/complex models from options + env. */
export function resolveDirectAiConfig(options: DirectAiRunnerOptions = {}): ResolvedDirectAiConfig {
  const env = options.env ?? process.env;
  const envProvider = env.CAD_STUDIO_AI_PROVIDER?.trim().toLowerCase();

  let provider: DirectAiProvider;
  if (options.provider) provider = options.provider;
  else if (isDirectProvider(envProvider)) provider = envProvider;
  else if (env.ANTHROPIC_API_KEY) provider = 'anthropic';
  else if (env.GEMINI_API_KEY || env.GOOGLE_GENERATIVE_AI_API_KEY) provider = 'google';
  else if (env.OPENAI_API_KEY) provider = 'openai';
  else if (env.CAD_STUDIO_OPENAI_BASE_URL || env.CAD_STUDIO_LOCAL_BASE_URL) provider = 'openai-compatible';
  else provider = 'anthropic';

  const defaults = DEFAULT_PROVIDER_MODELS[provider];
  const apiKey = options.apiKey ?? (
    provider === 'anthropic' ? env.ANTHROPIC_API_KEY
      : provider === 'google' ? (env.GEMINI_API_KEY ?? env.GOOGLE_GENERATIVE_AI_API_KEY)
        : provider === 'openai' ? env.OPENAI_API_KEY
          : (env.CAD_STUDIO_LOCAL_API_KEY ?? env.OPENAI_API_KEY)
  );
  const baseUrl = (options.baseUrl ?? (
    provider === 'anthropic' ? env.ANTHROPIC_BASE_URL
      : provider === 'google' ? env.GOOGLE_GEMINI_BASE_URL
        : provider === 'openai' ? env.OPENAI_BASE_URL
          : (env.CAD_STUDIO_OPENAI_BASE_URL ?? env.CAD_STUDIO_LOCAL_BASE_URL)
  ) ?? defaults.baseUrl).replace(/\/+$/, '');

  const baseModel = options.model ?? env.CAD_STUDIO_CHAT_MODEL ?? defaults.complex;
  const fastModel = options.fastModel ?? env.CAD_STUDIO_FAST_MODEL ?? (options.model || env.CAD_STUDIO_CHAT_MODEL ? baseModel : defaults.fast);
  const complexModel = options.complexModel ?? env.CAD_STUDIO_COMPLEX_MODEL ?? baseModel;
  const dynamicSchemas = options.dynamicSchemas ?? (env.CAD_STUDIO_DYNAMIC_TOOLS !== '0');
  const maxTurns = options.maxTurns ?? MAX_TURNS;

  const hasCustomModel = options.languageModel !== undefined;
  const configured = hasCustomModel || provider === 'openai-compatible' || Boolean(apiKey);
  const keyVar = provider === 'anthropic' ? 'ANTHROPIC_API_KEY'
    : provider === 'google' ? 'GEMINI_API_KEY'
      : 'OPENAI_API_KEY';

  return {
    provider,
    model: baseModel,
    fastModel,
    complexModel,
    ...(apiKey ? { apiKey } : {}),
    baseUrl,
    dynamicSchemas,
    maxTurns,
    configured,
    ...(configured ? {} : { reason: `Direct AI runtime (${provider}) is not configured. Set ${keyVar} or switch CAD_STUDIO_AI_RUNTIME=cli.` }),
  };
}

const COMPLEX_INTENT_RE = /\b(assembl\w*|mates?\b|kinematic\w*|robot\w*|urdf|mjcf|multi-?body|enclosure|housing|bracket|gear\w*|loft|sweep|subd|sheet\s*metal|flange|drawing\w*|tolerance\s*stack|propos\w*|design\w*|build\w*|create\s+(?:a|an)\s+|from\s+scratch|optimiz\w*|redesign\w*|manufactur\w*|printab\w*|workflow)|어셈블리|조립|메이트|도면|공차|신규\s*설계|처음부터|복합|기어|브래킷|하우징|제안/i;
const SIMPLE_EDIT_RE = /\b(change|set|update|edit|adjust|resize|increase|decrease|make\s+(?:the|it)|modify|rename|delete|remove|measure|inspect|check|summary|volume|mass|height|width|depth|radius|diameter|thickness|fillet|chamfer|parameter\w*|value\w*)\b|변경|수정|바꿔|조절|키워|줄여|높이|너비|깊이|지름|반지름|두께|파라미터|측정|질량|부피|요약/i;

/**
 * Classifies a CAD chat turn as a simple single-parameter/read edit vs complex synthesis/design.
 */
export function classifyTurnIntent(input: {
  text: string;
  doc: StudioDoc;
  imagesCount: number;
  workspaceMode: WorkspaceMode;
}): { intent: TurnIntent; reason: string } {
  const text = input.text.trim();
  if (input.imagesCount > 0) return { intent: 'complex_design', reason: 'vision image input attached' };
  if (input.doc.nodes.length === 0 && (input.doc.instances?.length ?? 0) === 0) {
    return { intent: 'complex_design', reason: 'greenfield modeling on empty document' };
  }
  if (input.workspaceMode === 'assembly' || input.workspaceMode === 'drawing') {
    if (COMPLEX_INTENT_RE.test(text) || text.length > 160) {
      return { intent: 'complex_design', reason: `${input.workspaceMode} synthesis or multi-step change` };
    }
  }
  if (COMPLEX_INTENT_RE.test(text)) {
    return { intent: 'complex_design', reason: 'complex CAD design or multi-body intent detected' };
  }
  if (text.length <= 180 && SIMPLE_EDIT_RE.test(text)) {
    return { intent: 'simple_edit', reason: 'targeted parameter/feature edit or inspection query' };
  }
  if (text.length > 220 || text.includes('\n')) {
    return { intent: 'complex_design', reason: 'multi-sentence specification' };
  }
  return { intent: 'simple_edit', reason: 'short incremental turn on existing model' };
}

/** Routes a turn to either the configured fast model or complex model based on intent. */
export function selectModelForTurn(
  config: ResolvedDirectAiConfig,
  input: { text: string; doc: StudioDoc; imagesCount: number; workspaceMode: WorkspaceMode; modelOverride?: string },
): ModelRouteDecision {
  const { intent, reason } = classifyTurnIntent(input);
  const modelId = input.modelOverride
    ?? (intent === 'simple_edit' ? config.fastModel : config.complexModel);
  return { intent, provider: config.provider, modelId, reason };
}

// ============================================================================
// Built-in lightweight AI SDK LanguageModelV3 HTTP/SSE provider adapters
// (Zero extra npm packages; full streaming, tool calling, vision, reasoning.)
// ============================================================================

type DirectLanguageModelV3 = Extract<LanguageModel, { specificationVersion: 'v3' }>;
type V3CallOptions = Parameters<DirectLanguageModelV3['doStream']>[0];
type V3StreamResult = Awaited<ReturnType<DirectLanguageModelV3['doStream']>>;
type V3GenerateResult = Awaited<ReturnType<DirectLanguageModelV3['doGenerate']>>;
type V3StreamPart = V3StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
type V3Usage = Extract<V3StreamPart, { type: 'finish' }>['usage'];
type V3FinishReason = Extract<V3StreamPart, { type: 'finish' }>['finishReason'];
type V3FunctionTool = Extract<NonNullable<V3CallOptions['tools']>[number], { type: 'function' }>;

function emptyV3Usage(): V3Usage {
  return {
    inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: undefined, text: undefined, reasoning: undefined },
  };
}

function toBase64(data: unknown): string {
  if (typeof data === 'string') return data;
  if (data instanceof Uint8Array) return Buffer.from(data).toString('base64');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('base64');
  return String(data ?? '');
}

function serializeToolOutputText(output: Record<string, any>): { text: string; images: { mediaType: string; data: string }[] } {
  if (!output || typeof output !== 'object') return { text: String(output ?? ''), images: [] };
  if (output.type === 'text' || output.type === 'error-text') return { text: String(output.value ?? ''), images: [] };
  if (output.type === 'json' || output.type === 'error-json') return { text: JSON.stringify(output.value ?? null), images: [] };
  if (output.type === 'execution-denied') return { text: output.reason ?? 'Tool execution denied.', images: [] };
  if (output.type === 'content' && Array.isArray(output.value)) {
    const texts: string[] = [];
    const images: { mediaType: string; data: string }[] = [];
    for (const part of output.value) {
      if (part?.type === 'text') texts.push(String(part.text ?? ''));
      else if (part?.type === 'media' && typeof part.data === 'string') images.push({ mediaType: String(part.mediaType ?? 'image/png'), data: part.data });
      else if (part?.type === 'file-data' && typeof part.data === 'string') images.push({ mediaType: String(part.mediaType ?? 'image/png'), data: part.data });
      else if (part?.type === 'image-data' && typeof part.data === 'string') images.push({ mediaType: String(part.mediaType ?? 'image/png'), data: part.data });
      else if (part?.type === 'file' && part.data?.type === 'data') images.push({ mediaType: String(part.mediaType ?? 'image/png'), data: toBase64(part.data.data) });
    }
    return { text: texts.join('\n'), images };
  }
  return { text: JSON.stringify(output), images: [] };
}

function functionToolsOf(options: V3CallOptions): V3FunctionTool[] {
  return (options.tools ?? []).filter((t): t is V3FunctionTool => t.type === 'function');
}

const SSE_DONE_SENTINEL = `[${'DONE'}]`;

async function* readSseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event?: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep: number;
      while ((sep = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        let event: string | undefined;
        const dataLines: string[] = [];
        for (const rawLine of block.split(/\r?\n/)) {
          if (rawLine.startsWith('event:')) event = rawLine.slice(6).trim();
          else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trimStart());
        }
        if (dataLines.length > 0) yield { event, data: dataLines.join('\n') };
      }
    }
    if (buffer.trim()) {
      const dataLines = buffer.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart());
      if (dataLines.length > 0) yield { data: dataLines.join('\n') };
    }
  } finally {
    reader.releaseLock();
  }
}

async function collectGenerateFromStream(model: DirectLanguageModelV3, options: V3CallOptions): Promise<V3GenerateResult> {
  const { stream, request, response } = await model.doStream(options);
  const reader = stream.getReader();
  const content: V3GenerateResult['content'] = [];
  const textBuffers = new Map<string, string>();
  const reasoningBuffers = new Map<string, string>();
  let finishReason: V3FinishReason = { unified: 'stop', raw: undefined };
  let usage: V3Usage = emptyV3Usage();

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value.type === 'text-delta') textBuffers.set(value.id, (textBuffers.get(value.id) ?? '') + value.delta);
    else if (value.type === 'text-end') content.push({ type: 'text', text: textBuffers.get(value.id) ?? '' });
    else if (value.type === 'reasoning-delta') reasoningBuffers.set(value.id, (reasoningBuffers.get(value.id) ?? '') + value.delta);
    else if (value.type === 'reasoning-end') content.push({ type: 'reasoning', text: reasoningBuffers.get(value.id) ?? '' });
    else if (value.type === 'tool-call') content.push(value);
    else if (value.type === 'finish') {
      finishReason = value.finishReason;
      usage = value.usage;
    } else if (value.type === 'error') {
      throw value.error instanceof Error ? value.error : new Error(String(value.error));
    }
  }

  return { content, finishReason, usage, warnings: [], request, response };
}

/** Builds an Anthropic Messages API request body from an AI SDK V3 prompt + tools. */
export function buildAnthropicRequestBody(modelId: string, options: V3CallOptions, stream: boolean): Record<string, unknown> {
  const systemParts: string[] = [];
  const messages: Array<{ role: 'user' | 'assistant'; content: unknown[] }> = [];

  for (const msg of options.prompt) {
    if (msg.role === 'system') {
      systemParts.push(msg.content);
    } else if (msg.role === 'user') {
      const blocks: unknown[] = [];
      for (const part of msg.content) {
        if (part.type === 'text') blocks.push({ type: 'text', text: part.text });
        else if (part.type === 'file') {
          blocks.push({
            type: 'image',
            source: { type: 'base64', media_type: part.mediaType, data: toBase64(part.data) },
          });
        }
      }
      messages.push({ role: 'user', content: blocks });
    } else if (msg.role === 'assistant') {
      const blocks: unknown[] = [];
      for (const part of msg.content) {
        if (part.type === 'text' && part.text) blocks.push({ type: 'text', text: part.text });
        else if (part.type === 'tool-call') {
          let input: unknown = part.input;
          if (typeof input === 'string') { try { input = JSON.parse(input); } catch { input = {}; } }
          blocks.push({ type: 'tool_use', id: part.toolCallId, name: part.toolName, input });
        }
      }
      if (blocks.length > 0) messages.push({ role: 'assistant', content: blocks });
    } else if (msg.role === 'tool') {
      const blocks: unknown[] = [];
      for (const part of msg.content) {
        if (part.type !== 'tool-result') continue;
        const { text, images } = serializeToolOutputText(part.output as Record<string, any>);
        const contentBlocks: unknown[] = [{ type: 'text', text }];
        for (const img of images) {
          contentBlocks.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } });
        }
        blocks.push({
          type: 'tool_result',
          tool_use_id: part.toolCallId,
          content: images.length > 0 ? contentBlocks : text,
          ...(part.output.type === 'error-text' || part.output.type === 'error-json' ? { is_error: true } : {}),
        });
      }
      if (blocks.length > 0) messages.push({ role: 'user', content: blocks });
    }
  }

  const tools = functionToolsOf(options).map(t => ({
    name: t.name,
    description: t.description ?? '',
    input_schema: t.inputSchema,
  }));

  return {
    model: modelId,
    max_tokens: options.maxOutputTokens ?? 4096,
    ...(systemParts.length > 0 ? { system: systemParts.join('\n\n') } : {}),
    messages,
    ...(tools.length > 0 ? { tools } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    stream,
  };
}

/** Creates an in-process AI SDK `LanguageModelV3` talking directly to the Anthropic Messages API. */
export function createAnthropicLanguageModel(opts: {
  modelId: string;
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}): DirectLanguageModelV3 {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const baseUrl = (opts.baseUrl ?? DEFAULT_PROVIDER_MODELS.anthropic.baseUrl).replace(/\/+$/, '');

  const model: DirectLanguageModelV3 = {
    specificationVersion: 'v3',
    provider: 'anthropic',
    modelId: opts.modelId,
    supportedUrls: {},
    doGenerate: options => collectGenerateFromStream(model, options),
    async doStream(options) {
      const body = buildAnthropicRequestBody(opts.modelId, options, true);
      const res = await fetchFn(`${baseUrl}/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': opts.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
        signal: options.abortSignal,
      });
      if (!res.ok || !res.body) {
        const errText = await res.text().catch(() => res.statusText);
        throw new Error(`Anthropic API error (${res.status}): ${errText.slice(0, 400)}`);
      }
      const responseBody = res.body;
      const stream = new ReadableStream<V3StreamPart>({
        async start(controller) {
          controller.enqueue({ type: 'stream-start', warnings: [] });
          const blocks = new Map<number, { type: string; id: string; toolName?: string; input: string }>();
          let inputTokens = 0, cacheRead = 0, cacheWrite = 0, outputTokens = 0;
          let finishReason: V3FinishReason = { unified: 'stop', raw: undefined };

          try {
            for await (const sse of readSseEvents(responseBody)) {
              if (!sse.data || sse.data === SSE_DONE_SENTINEL) continue;
              let payload: Record<string, any>;
              try { payload = JSON.parse(sse.data); } catch { continue; }

              if (payload.type === 'message_start' && payload.message?.usage) {
                const u = payload.message.usage;
                inputTokens = Number(u.input_tokens ?? 0);
                cacheRead = Number(u.cache_read_input_tokens ?? 0);
                cacheWrite = Number(u.cache_creation_input_tokens ?? 0);
              } else if (payload.type === 'content_block_start') {
                const idx = Number(payload.index ?? 0);
                const cb = payload.content_block ?? {};
                if (cb.type === 'text') {
                  const id = `text-${idx}`;
                  blocks.set(idx, { type: 'text', id, input: '' });
                  controller.enqueue({ type: 'text-start', id });
                } else if (cb.type === 'thinking') {
                  const id = `reasoning-${idx}`;
                  blocks.set(idx, { type: 'thinking', id, input: '' });
                  controller.enqueue({ type: 'reasoning-start', id });
                } else if (cb.type === 'tool_use') {
                  const id = String(cb.id ?? `tool-${idx}`);
                  blocks.set(idx, { type: 'tool_use', id, toolName: String(cb.name ?? ''), input: '' });
                  controller.enqueue({ type: 'tool-input-start', id, toolName: String(cb.name ?? '') });
                }
              } else if (payload.type === 'content_block_delta') {
                const idx = Number(payload.index ?? 0);
                const block = blocks.get(idx);
                const delta = payload.delta ?? {};
                if (block?.type === 'text' && delta.type === 'text_delta' && typeof delta.text === 'string') {
                  controller.enqueue({ type: 'text-delta', id: block.id, delta: delta.text });
                } else if (block?.type === 'thinking' && delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
                  controller.enqueue({ type: 'reasoning-delta', id: block.id, delta: delta.thinking });
                } else if (block?.type === 'tool_use' && delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
                  block.input += delta.partial_json;
                  controller.enqueue({ type: 'tool-input-delta', id: block.id, delta: delta.partial_json });
                }
              } else if (payload.type === 'content_block_stop') {
                const idx = Number(payload.index ?? 0);
                const block = blocks.get(idx);
                if (block?.type === 'text') controller.enqueue({ type: 'text-end', id: block.id });
                else if (block?.type === 'thinking') controller.enqueue({ type: 'reasoning-end', id: block.id });
                else if (block?.type === 'tool_use') {
                  controller.enqueue({ type: 'tool-input-end', id: block.id });
                  controller.enqueue({
                    type: 'tool-call',
                    toolCallId: block.id,
                    toolName: block.toolName ?? '',
                    input: block.input.trim() || '{}',
                  });
                }
              } else if (payload.type === 'message_delta') {
                if (payload.usage?.output_tokens !== undefined) outputTokens = Number(payload.usage.output_tokens);
                const rawStop = payload.delta?.stop_reason;
                if (rawStop) {
                  finishReason = {
                    unified: rawStop === 'tool_use' ? 'tool-calls' : rawStop === 'max_tokens' ? 'length' : 'stop',
                    raw: String(rawStop),
                  };
                }
              } else if (payload.type === 'error') {
                controller.enqueue({ type: 'error', error: new Error(payload.error?.message ?? 'Anthropic stream error') });
              }
            }

            controller.enqueue({
              type: 'finish',
              finishReason,
              usage: {
                inputTokens: { total: inputTokens + cacheRead + cacheWrite, noCache: inputTokens, cacheRead, cacheWrite },
                outputTokens: { total: outputTokens, text: outputTokens, reasoning: undefined },
              },
            });
            controller.close();
          } catch (error) {
            controller.enqueue({ type: 'error', error });
            controller.close();
          }
        },
      });
      return { stream, request: { body } };
    },
  };
  return model;
}

/** Strips JSON Schema keywords Google Gemini rejects (`additionalProperties`, `const`, `$schema`). */
function sanitizeGeminiSchema(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);
  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === 'additionalProperties' || k === '$schema' || k === 'oneOf') continue;
    if (k === 'const') {
      out.enum = [v];
      continue;
    }
    if (k === 'type' && Array.isArray(v)) {
      const nonNull = v.filter(x => x !== 'null');
      out.type = nonNull[0] ?? 'string';
      if (v.includes('null')) out.nullable = true;
      continue;
    }
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) props[pk] = sanitizeGeminiSchema(pv);
      out.properties = props;
      continue;
    }
    if (k === 'items') {
      out.items = sanitizeGeminiSchema(v);
      continue;
    }
    if (k === 'anyOf' && Array.isArray(v)) {
      // Gemini prefers a concrete type over heterogeneous anyOf for selector arrays.
      const first = v[0];
      Object.assign(out, sanitizeGeminiSchema(first));
      continue;
    }
    out[k] = v;
  }
  return out;
}

/** Builds a Google Gemini `generateContent` / `streamGenerateContent` request body from an AI SDK V3 prompt. */
export function buildGoogleGeminiRequestBody(options: V3CallOptions): Record<string, unknown> {
  const systemParts: string[] = [];
  const contents: Array<{ role: 'user' | 'model'; parts: unknown[] }> = [];

  for (const msg of options.prompt) {
    if (msg.role === 'system') {
      systemParts.push(msg.content);
    } else if (msg.role === 'user') {
      const parts: unknown[] = [];
      for (const part of msg.content) {
        if (part.type === 'text') parts.push({ text: part.text });
        else if (part.type === 'file') {
          parts.push({ inlineData: { mimeType: part.mediaType, data: toBase64(part.data) } });
        }
      }
      contents.push({ role: 'user', parts });
    } else if (msg.role === 'assistant') {
      const parts: unknown[] = [];
      for (const part of msg.content) {
        if (part.type === 'text' && part.text) parts.push({ text: part.text });
        else if (part.type === 'tool-call') {
          let args: unknown = part.input;
          if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
          parts.push({ functionCall: { name: part.toolName, args } });
        }
      }
      if (parts.length > 0) contents.push({ role: 'model', parts });
    } else if (msg.role === 'tool') {
      const parts: unknown[] = [];
      for (const part of msg.content) {
        if (part.type !== 'tool-result') continue;
        const { text, images } = serializeToolOutputText(part.output as Record<string, any>);
        let responseObj: unknown;
        try { responseObj = JSON.parse(text); } catch { responseObj = { result: text }; }
        parts.push({
          functionResponse: {
            name: part.toolName,
            response: typeof responseObj === 'object' && responseObj !== null && !Array.isArray(responseObj)
              ? responseObj
              : { result: responseObj },
          },
        });
        for (const img of images) {
          parts.push({ inlineData: { mimeType: img.mediaType, data: img.data } });
        }
      }
      if (parts.length > 0) contents.push({ role: 'user', parts });
    }
  }

  const tools = functionToolsOf(options);
  return {
    ...(systemParts.length > 0 ? { systemInstruction: { parts: [{ text: systemParts.join('\n\n') }] } } : {}),
    contents,
    ...(tools.length > 0
      ? {
          tools: [{
            functionDeclarations: tools.map(t => ({
              name: t.name,
              description: t.description ?? '',
              parameters: sanitizeGeminiSchema(t.inputSchema),
            })),
          }],
        }
      : {}),
    ...(options.temperature !== undefined || options.maxOutputTokens !== undefined
      ? {
          generationConfig: {
            ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
            ...(options.maxOutputTokens !== undefined ? { maxOutputTokens: options.maxOutputTokens } : {}),
          },
        }
      : {}),
  };
}

/** Creates an in-process AI SDK `LanguageModelV3` talking directly to Google Gemini's REST/SSE API. */
export function createGoogleGeminiLanguageModel(opts: {
  modelId: string;
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}): DirectLanguageModelV3 {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const baseUrl = (opts.baseUrl ?? DEFAULT_PROVIDER_MODELS.google.baseUrl).replace(/\/+$/, '');

  const model: DirectLanguageModelV3 = {
    specificationVersion: 'v3',
    provider: 'google',
    modelId: opts.modelId,
    supportedUrls: {},
    doGenerate: options => collectGenerateFromStream(model, options),
    async doStream(options) {
      const body = buildGoogleGeminiRequestBody(options);
      const url = `${baseUrl}/models/${encodeURIComponent(opts.modelId)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(opts.apiKey)}`;
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: options.abortSignal,
      });
      if (!res.ok || !res.body) {
        const errText = await res.text().catch(() => res.statusText);
        throw new Error(`Google Gemini API error (${res.status}): ${errText.slice(0, 400)}`);
      }
      const responseBody = res.body;
      const stream = new ReadableStream<V3StreamPart>({
        async start(controller) {
          controller.enqueue({ type: 'stream-start', warnings: [] });
          let textOpen = false;
          let sawToolCall = false;
          let toolSeq = 0;
          let inputTokens = 0, cachedTokens = 0, outputTokens = 0, reasoningTokens = 0;
          let rawReason: string | undefined;

          try {
            for await (const sse of readSseEvents(responseBody)) {
              if (!sse.data || sse.data === SSE_DONE_SENTINEL) continue;
              let payload: Record<string, any>;
              try { payload = JSON.parse(sse.data); } catch { continue; }
              if (payload.usageMetadata) {
                inputTokens = Number(payload.usageMetadata.promptTokenCount ?? inputTokens);
                cachedTokens = Number(payload.usageMetadata.cachedContentTokenCount ?? cachedTokens);
                outputTokens = Number(payload.usageMetadata.candidatesTokenCount ?? outputTokens);
                reasoningTokens = Number(payload.usageMetadata.thoughtsTokenCount ?? reasoningTokens);
              }
              const candidate = payload.candidates?.[0];
              if (candidate?.finishReason) rawReason = String(candidate.finishReason);
              for (const part of candidate?.content?.parts ?? []) {
                if (typeof part.text === 'string' && part.text) {
                  if (part.thought) {
                    const id = 'reasoning-0';
                    controller.enqueue({ type: 'reasoning-start', id });
                    controller.enqueue({ type: 'reasoning-delta', id, delta: part.text });
                    controller.enqueue({ type: 'reasoning-end', id });
                  } else {
                    if (!textOpen) {
                      controller.enqueue({ type: 'text-start', id: 'text-0' });
                      textOpen = true;
                    }
                    controller.enqueue({ type: 'text-delta', id: 'text-0', delta: part.text });
                  }
                } else if (part.functionCall) {
                  sawToolCall = true;
                  const toolCallId = `gemini-call-${++toolSeq}`;
                  const toolName = String(part.functionCall.name ?? '');
                  const input = JSON.stringify(part.functionCall.args ?? {});
                  controller.enqueue({ type: 'tool-call', toolCallId, toolName, input });
                }
              }
            }
            if (textOpen) controller.enqueue({ type: 'text-end', id: 'text-0' });
            controller.enqueue({
              type: 'finish',
              finishReason: {
                unified: sawToolCall ? 'tool-calls' : rawReason === 'MAX_TOKENS' ? 'length' : 'stop',
                raw: rawReason,
              },
              usage: {
                inputTokens: { total: inputTokens, noCache: Math.max(0, inputTokens - cachedTokens), cacheRead: cachedTokens, cacheWrite: 0 },
                outputTokens: { total: outputTokens + reasoningTokens, text: outputTokens, reasoning: reasoningTokens || undefined },
              },
            });
            controller.close();
          } catch (error) {
            controller.enqueue({ type: 'error', error });
            controller.close();
          }
        },
      });
      return { stream, request: { body } };
    },
  };
  return model;
}

/** Builds an OpenAI / OpenAI-compatible Chat Completions request body from an AI SDK V3 prompt. */
export function buildOpenAIRequestBody(modelId: string, options: V3CallOptions, stream: boolean): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [];
  for (const msg of options.prompt) {
    if (msg.role === 'system') {
      messages.push({ role: 'system', content: msg.content });
    } else if (msg.role === 'user') {
      const hasFile = msg.content.some(p => p.type === 'file');
      if (!hasFile) {
        messages.push({ role: 'user', content: msg.content.map(p => p.type === 'text' ? p.text : '').join('\n') });
      } else {
        messages.push({
          role: 'user',
          content: msg.content.map(p => p.type === 'text'
            ? { type: 'text', text: p.text }
            : { type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${toBase64(p.data)}` } }),
        });
      }
    } else if (msg.role === 'assistant') {
      const text = msg.content.filter(p => p.type === 'text').map(p => p.text).join('');
      const toolCalls = msg.content
        .filter((p): p is Extract<typeof p, { type: 'tool-call' }> => p.type === 'tool-call')
        .map(p => ({
          id: p.toolCallId,
          type: 'function',
          function: {
            name: p.toolName,
            arguments: typeof p.input === 'string' ? p.input : JSON.stringify(p.input ?? {}),
          },
        }));
      messages.push({
        role: 'assistant',
        content: text || null,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
    } else if (msg.role === 'tool') {
      for (const part of msg.content) {
        if (part.type !== 'tool-result') continue;
        const { text } = serializeToolOutputText(part.output as Record<string, any>);
        messages.push({ role: 'tool', tool_call_id: part.toolCallId, content: text });
      }
    }
  }

  const tools = functionToolsOf(options).map(t => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description ?? '',
      parameters: t.inputSchema,
    },
  }));

  return {
    model: modelId,
    messages,
    ...(tools.length > 0 ? { tools } : {}),
    ...(options.maxOutputTokens !== undefined ? { max_tokens: options.maxOutputTokens } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
  };
}

/** Creates an in-process AI SDK `LanguageModelV3` talking to OpenAI or any OpenAI-compatible local endpoint. */
export function createOpenAICompatibleLanguageModel(opts: {
  provider: 'openai' | 'openai-compatible';
  modelId: string;
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}): DirectLanguageModelV3 {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const baseUrl = (opts.baseUrl ?? DEFAULT_PROVIDER_MODELS[opts.provider].baseUrl).replace(/\/+$/, '');

  const model: DirectLanguageModelV3 = {
    specificationVersion: 'v3',
    provider: opts.provider,
    modelId: opts.modelId,
    supportedUrls: {},
    doGenerate: options => collectGenerateFromStream(model, options),
    async doStream(options) {
      const body = buildOpenAIRequestBody(opts.modelId, options, true);
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
      const res = await fetchFn(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: options.abortSignal,
      });
      if (!res.ok || !res.body) {
        const errText = await res.text().catch(() => res.statusText);
        throw new Error(`${opts.provider} API error (${res.status}): ${errText.slice(0, 400)}`);
      }
      const responseBody = res.body;
      const stream = new ReadableStream<V3StreamPart>({
        async start(controller) {
          controller.enqueue({ type: 'stream-start', warnings: [] });
          let textOpen = false;
          let reasoningOpen = false;
          const pendingCalls = new Map<number, { id: string; name: string; args: string }>();
          let inputTokens: number | undefined, outputTokens: number | undefined, cacheRead: number | undefined;
          let finishReason: V3FinishReason = { unified: 'stop', raw: undefined };

          try {
            for await (const sse of readSseEvents(responseBody)) {
              if (!sse.data || sse.data === SSE_DONE_SENTINEL) continue;
              let payload: Record<string, any>;
              try { payload = JSON.parse(sse.data); } catch { continue; }
              if (payload.usage) {
                inputTokens = Number(payload.usage.prompt_tokens ?? inputTokens ?? 0);
                outputTokens = Number(payload.usage.completion_tokens ?? outputTokens ?? 0);
                cacheRead = payload.usage.prompt_tokens_details?.cached_tokens;
              }
              const choice = payload.choices?.[0];
              if (!choice) continue;
              const delta = choice.delta ?? {};
              if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
                if (!reasoningOpen) {
                  controller.enqueue({ type: 'reasoning-start', id: 'reasoning-0' });
                  reasoningOpen = true;
                }
                controller.enqueue({ type: 'reasoning-delta', id: 'reasoning-0', delta: delta.reasoning_content });
              }
              if (typeof delta.content === 'string' && delta.content) {
                if (reasoningOpen) {
                  controller.enqueue({ type: 'reasoning-end', id: 'reasoning-0' });
                  reasoningOpen = false;
                }
                if (!textOpen) {
                  controller.enqueue({ type: 'text-start', id: 'text-0' });
                  textOpen = true;
                }
                controller.enqueue({ type: 'text-delta', id: 'text-0', delta: delta.content });
              }
              if (Array.isArray(delta.tool_calls)) {
                for (const tc of delta.tool_calls) {
                  const idx = Number(tc.index ?? 0);
                  let entry = pendingCalls.get(idx);
                  if (!entry) {
                    entry = { id: String(tc.id ?? `call-${idx}`), name: String(tc.function?.name ?? ''), args: '' };
                    pendingCalls.set(idx, entry);
                    controller.enqueue({ type: 'tool-input-start', id: entry.id, toolName: entry.name });
                  } else {
                    if (tc.id) entry.id = String(tc.id);
                    if (tc.function?.name) entry.name += String(tc.function.name);
                  }
                  if (typeof tc.function?.arguments === 'string' && tc.function.arguments) {
                    entry.args += tc.function.arguments;
                    controller.enqueue({ type: 'tool-input-delta', id: entry.id, delta: tc.function.arguments });
                  }
                }
              }
              if (choice.finish_reason) {
                const raw = String(choice.finish_reason);
                finishReason = {
                  unified: raw === 'tool_calls' ? 'tool-calls' : raw === 'length' ? 'length' : raw === 'content_filter' ? 'content-filter' : 'stop',
                  raw,
                };
              }
            }

            if (reasoningOpen) controller.enqueue({ type: 'reasoning-end', id: 'reasoning-0' });
            if (textOpen) controller.enqueue({ type: 'text-end', id: 'text-0' });
            for (const entry of pendingCalls.values()) {
              controller.enqueue({ type: 'tool-input-end', id: entry.id });
              controller.enqueue({
                type: 'tool-call',
                toolCallId: entry.id,
                toolName: entry.name,
                input: entry.args.trim() || '{}',
              });
            }
            if (pendingCalls.size > 0 && finishReason.unified === 'stop') {
              finishReason = { unified: 'tool-calls', raw: finishReason.raw ?? 'tool_calls' };
            }
            controller.enqueue({
              type: 'finish',
              finishReason,
              usage: {
                inputTokens: { total: inputTokens, noCache: inputTokens !== undefined && cacheRead !== undefined ? Math.max(0, inputTokens - cacheRead) : inputTokens, cacheRead, cacheWrite: undefined },
                outputTokens: { total: outputTokens, text: outputTokens, reasoning: undefined },
              },
            });
            controller.close();
          } catch (error) {
            controller.enqueue({ type: 'error', error });
            controller.close();
          }
        },
      });
      return { stream, request: { body } };
    },
  };
  return model;
}

/** Instantiates the AI SDK `LanguageModel` for a resolved provider route. */
export function createProviderLanguageModel(
  config: ResolvedDirectAiConfig,
  route: ModelRouteDecision,
  options: DirectAiRunnerOptions = {},
): LanguageModel {
  if (typeof options.languageModel === 'function') return options.languageModel(route);
  if (options.languageModel) return options.languageModel;
  if (route.provider === 'anthropic') {
    if (!config.apiKey) throw new Error('ANTHROPIC_API_KEY is required for the Anthropic direct runtime.');
    return createAnthropicLanguageModel({ modelId: route.modelId, apiKey: config.apiKey, baseUrl: config.baseUrl, fetch: options.fetch });
  }
  if (route.provider === 'google') {
    if (!config.apiKey) throw new Error('GEMINI_API_KEY is required for the Google Gemini direct runtime.');
    return createGoogleGeminiLanguageModel({ modelId: route.modelId, apiKey: config.apiKey, baseUrl: config.baseUrl, fetch: options.fetch });
  }
  return createOpenAICompatibleLanguageModel({
    provider: route.provider,
    modelId: route.modelId,
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    fetch: options.fetch,
  });
}

/** Builds a multimodal AI SDK `ModelMessage` for one user turn (images first, then text). */
export function buildUserModelMessage(prompt: string, images: TurnImage[] = []): ModelMessage {
  if (images.length === 0) return { role: 'user', content: prompt };
  const content: UserContent = [
    ...images.map(img => ({
      type: 'file' as const,
      data: img.data,
      mediaType: img.media_type,
    })),
    { type: 'text' as const, text: prompt },
  ];
  return { role: 'user', content };
}

/** Builds the AI SDK `ToolSet` bound to either dynamic context-scoped schemas or static v2 schemas. */
function buildAiSdkTools(
  aiSdk: AiSdkModule,
  toolDefs: readonly ToolDefinition[],
  executeAndEmit: (toolName: string, input: unknown) => Promise<InProcessToolExecutionResult>,
): ToolSet {
  const out: ToolSet = {};
  for (const def of toolDefs) {
    out[def.name] = aiSdk.tool({
      description: def.description,
      inputSchema: aiSdk.jsonSchema<Record<string, unknown>>(def.input_schema as Parameters<AiSdkModule['jsonSchema']>[0]),
      execute: async (input): Promise<InProcessToolExecutionResult> => executeAndEmit(def.name, input),
      toModelOutput: ({ output }) => {
        if (output.images?.length) {
          return {
            type: 'content',
            value: [
              { type: 'text', text: output.text },
              ...output.images.map(img => ({
                type: 'file' as const,
                data: { type: 'data' as const, data: img.data },
                mediaType: img.mediaType,
              })),
            ],
          };
        }
        return output.isError
          ? { type: 'error-text', value: output.text }
          : { type: 'text', value: output.text };
      },
    });
  }
  return out;
}

const MAX_SESSIONS = 16;

/** Creates the Direct AI SDK `AgentTurnRunner` adapter using `ai` v7 `streamText` in-process. */
export function createDirectAiRunner(options: DirectAiRunnerOptions = {}): AgentTurnRunner {
  const config = resolveDirectAiConfig(options);
  const sessions = new Map<string, { messages: ModelMessage[]; updatedAt: number }>();

  const loadSession = (id: string): ModelMessage[] => {
    const entry = sessions.get(id);
    if (!entry) return [];
    entry.updatedAt = Date.now();
    return [...entry.messages];
  };

  const saveSession = (id: string, messages: ModelMessage[]) => {
    sessions.set(id, { messages: messages.slice(-80), updatedAt: Date.now() });
    while (sessions.size > MAX_SESSIONS) {
      const oldest = [...sessions.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)[0];
      if (oldest) sessions.delete(oldest[0]);
      else break;
    }
  };

  return {
    runtime: 'direct',

    async status(): Promise<AgentRunnerStatus> {
      if (!config.configured) {
        return {
          enabled: false,
          model: config.model,
          reason: config.reason,
          runtime: 'direct',
          provider: config.provider,
        };
      }
      const modeLabel = config.dynamicSchemas ? 'dynamic-schemas' : 'static-v2';
      return {
        enabled: true,
        model: config.model,
        via: `ai-sdk (${config.provider}, ${modeLabel})`,
        runtime: 'direct',
        provider: config.provider,
      };
    },

    async runTurn(request: AgentTurnRequest, ctx: AgentTurnContext): Promise<void> {
      const sessionId = request.session ?? `direct-${randomUUID()}`;
      const turnConfig = request.byok
        ? resolveDirectAiConfig({
            ...options,
            provider: request.byok.provider,
            ...(request.byok.model ? { model: request.byok.model, fastModel: request.byok.model, complexModel: request.byok.model } : {}),
            apiKey: request.byok.apiKey,
            ...(request.byok.baseUrl ? { baseUrl: request.byok.baseUrl } : {}),
            env: {},
          })
        : config;
      const workspaceMode = inferWorkspaceMode(request.doc, request.workspaceMode ?? options.workspaceMode);
      const route = selectModelForTurn(turnConfig, {
        text: request.authoredText || request.rawText,
        doc: request.doc,
        imagesCount: request.images.length,
        workspaceMode,
        modelOverride: request.byok?.model ?? request.model,
      });
      const maxTurns = request.maxTurns ?? turnConfig.maxTurns;

      const dynamicToolset = turnConfig.dynamicSchemas ? buildDynamicToolset({ mode: workspaceMode, doc: request.doc }) : null;
      const baseTools: ToolDefinition[] = dynamicToolset ? dynamicToolset.tools : [...TOOLSET.tools];

      const executor = await createInProcessToolExecutor({
        statePath: request.statePath,
        autonomyLevel: request.autonomyLevel,
        approvalRequested: request.approvalRequested,
        rawText: request.rawText,
        model: route.modelId,
        maxTurns,
        taskRunDir: request.taskRunDir,
        teamDir: request.teamDir,
      });

      const specialTools: ToolDefinition[] = [];
      if (executor.enabledSpecialTools.robotCheck) {
        const rc = robotCheckListed();
        specialTools.push({ name: ROBOT_CHECK, description: rc.description, input_schema: rc.inputSchema });
      }
      if (executor.enabledSpecialTools.selectedNativeCheck) {
        specialTools.push({ name: SELECTED_NATIVE_CHECK, description: selectedNativeCheckTool.description, input_schema: selectedNativeCheckTool.inputSchema });
      }
      if (executor.enabledSpecialTools.selectedApproval) {
        specialTools.push({ name: SELECTED_APPROVAL_EVIDENCE, description: selectedApprovalEvidenceTool.description, input_schema: selectedApprovalEvidenceTool.inputSchema });
      }
      if (executor.enabledSpecialTools.selectedFollowUpRepair) {
        specialTools.push({ name: SELECTED_FOLLOW_UP_REPAIR, description: selectedFollowUpRepairTool.description, input_schema: selectedFollowUpRepairTool.inputSchema });
      }
      if (executor.enabledSpecialTools.selectedFaceDiagnosis) {
        specialTools.push({ name: SELECTED_FACE_DIAGNOSIS, description: selectedFaceDiagnosisTool.description, input_schema: selectedFaceDiagnosisTool.inputSchema });
      }

      const activeToolDefs = [...baseTools, ...specialTools];
      options.onTurnPlanned?.({
        route,
        toolset: dynamicToolset,
        toolCount: activeToolDefs.length,
        schemaChars: JSON.stringify(activeToolDefs).length,
      });

      let sentVersion = 0;
      const executeAndEmit = async (toolName: string, input: unknown): Promise<InProcessToolExecutionResult> => {
        const res = await executor.execute(toolName, input);
        ctx.emit({
          type: 'tool',
          name: res.canonicalName,
          input: res.canonicalInput,
          summary: res.summary,
          isError: res.isError,
          ...(res.proposalRef ? { proposalRef: res.proposalRef } : {}),
          ...(res.taskRunOffer ? { taskRunOffer: res.taskRunOffer } : {}),
        });
        if (res.changed && res.version > sentVersion) {
          sentVersion = res.version;
          ctx.emit({
            type: 'state',
            doc: res.doc,
            ...(res.newOps.length ? { ops: res.newOps } : {}),
          });
        }
        return res;
      };

      const aiSdk = await loadAiSdk();
      const tools = buildAiSdkTools(aiSdk, activeToolDefs, executeAndEmit);
      const system = dynamicToolset ? `${TOOLSET.prompt}\n\n${dynamicToolset.promptAddendum}` : TOOLSET.prompt;
      const priorMessages = loadSession(sessionId);
      const userMsg = buildUserModelMessage(request.prompt, request.images);
      const messages: ModelMessage[] = [...priorMessages, userMsg];

      let model: LanguageModel;
      try {
        model = createProviderLanguageModel(turnConfig, route, options);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.emit({ type: 'done', session: sessionId, end: 'error', error: message });
        return;
      }

      let aborted = ctx.signal.aborted;
      let failure: string | undefined;
      let usage: TurnUsage | undefined;
      let stepCount = 0;
      let lastFinishReason: string | undefined;

      if (!aborted) {
        try {
          const result = aiSdk.streamText({
            model,
            system,
            messages,
            tools,
            stopWhen: aiSdk.stepCountIs(maxTurns),
            abortSignal: ctx.signal,
          });

          for await (const part of result.fullStream) {
            if (ctx.signal.aborted) {
              aborted = true;
              break;
            }
            if (part.type === 'text-delta' && part.text) {
              ctx.emit({ type: 'text', delta: part.text });
            } else if (part.type === 'reasoning-delta' && part.text) {
              ctx.emit({ type: 'reasoning', delta: part.text });
            } else if (part.type === 'finish-step') {
              stepCount++;
              lastFinishReason = part.finishReason;
            } else if (part.type === 'finish') {
              const u = part.totalUsage;
              usage = {
                ...(u.inputTokens !== undefined ? { input_tokens: u.inputTokens } : {}),
                ...(u.outputTokens !== undefined ? { output_tokens: u.outputTokens } : {}),
                ...(u.inputTokenDetails?.cacheReadTokens !== undefined ? { cache_read_input_tokens: u.inputTokenDetails.cacheReadTokens } : {}),
                ...(u.inputTokenDetails?.cacheWriteTokens !== undefined ? { cache_creation_input_tokens: u.inputTokenDetails.cacheWriteTokens } : {}),
                num_turns: stepCount || 1,
              };
            } else if (part.type === 'abort') {
              aborted = true;
            } else if (part.type === 'error') {
              const err = part.error;
              failure = err instanceof Error ? err.message : String(err);
            }
          }

          if (!aborted && !failure && stepCount >= maxTurns && lastFinishReason === 'tool-calls') {
            failure = `Stopped after ${maxTurns} steps.`;
          }

          if (!aborted && !failure) {
            try {
              const response = await result.response;
              const responseMsgs = (response.messages ?? []) as ModelMessage[];
              saveSession(sessionId, [...messages, ...responseMsgs]);
            } catch {
              saveSession(sessionId, messages);
            }
          }
        } catch (error) {
          if (ctx.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
            aborted = true;
          } else {
            console.error('[cad-studio chat] Direct AI SDK turn failed:', error);
            failure = error instanceof Error ? error.message : String(error);
          }
        }
      }

      const snap = executor.snapshot();
      ctx.emit({
        type: 'done',
        ...(snap.changed ? { doc: snap.doc } : {}),
        ...(snap.remainingOps.length ? { ops: snap.remainingOps } : {}),
        ...(snap.versionsChanged && snap.versions ? { versions: snap.versions } : {}),
        ...(snap.versionsWanted?.length ? { versionsWanted: snap.versionsWanted } : {}),
        ...(snap.selection ? { selection: snap.selection } : {}),
        session: sessionId,
        end: aborted ? 'aborted' : failure ? 'error' : 'done',
        ...(failure ? { error: failure } : {}),
        ...(usage ? { usage } : {}),
      });
    },
  };
}
