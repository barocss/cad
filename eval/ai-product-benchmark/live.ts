import type { ToolDefinition } from '../../packages/barocss-cad-model/src/chat/api';
import type { LiveProvider, TokenUsage } from './types';

export interface LiveToolCall {
  readonly id: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
}

export interface LiveToolResult {
  readonly id: string;
  readonly name: string;
  readonly content: string;
  readonly isError: boolean;
}

export type LiveMessage =
  | { readonly role: 'user'; readonly text: string }
  | { readonly role: 'assistant'; readonly text: string; readonly toolCalls: readonly LiveToolCall[] }
  | { readonly role: 'tool_results'; readonly results: readonly LiveToolResult[] };

export interface LiveStepResponse {
  readonly text: string;
  readonly toolCalls: readonly LiveToolCall[];
  readonly usage: TokenUsage;
}

export interface LiveAdapterConfig {
  readonly provider: LiveProvider;
  readonly model: string;
  readonly apiKey?: string;
}

export const DEFAULT_MODELS: Record<LiveProvider, string> = {
  anthropic: 'claude-sonnet-4-5',
  openai: 'gpt-4.1',
  gemini: 'gemini-2.5-flash',
};

const ENV_KEY: Record<LiveProvider, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
};

export function resolveApiKey(provider: LiveProvider, explicit?: string): string {
  const key = explicit ?? process.env[ENV_KEY[provider]];
  if (!key || !key.trim()) {
    throw new Error(`Missing API key for provider "${provider}": set ${ENV_KEY[provider]} in the environment.`);
  }
  return key.trim();
}

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/** Strips JSON Schema keywords Gemini's OpenAPI subset rejects (like additionalProperties). */
function sanitizeGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k === 'additionalProperties' || k === '$schema') continue;
    out[k] = sanitizeGeminiSchema(v);
  }
  return out;
}

async function callAnthropic(
  apiKey: string,
  model: string,
  systemPrompt: string,
  tools: readonly ToolDefinition[],
  messages: readonly LiveMessage[],
): Promise<LiveStepResponse> {
  const apiMessages = messages.map(m => {
    if (m.role === 'user') return { role: 'user', content: m.text };
    if (m.role === 'assistant') {
      const blocks: Record<string, unknown>[] = [];
      if (m.text) blocks.push({ type: 'text', text: m.text });
      for (const tc of m.toolCalls) {
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.args });
      }
      return { role: 'assistant', content: blocks.length ? blocks : [{ type: 'text', text: '' }] };
    }
    return {
      role: 'user',
      content: m.results.map(r => ({
        type: 'tool_result',
        tool_use_id: r.id,
        content: r.content,
        is_error: r.isError,
      })),
    };
  });

  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      system: systemPrompt,
      tools: tools.map(t => ({ name: t.name, description: t.description, input_schema: t.input_schema })),
      messages: apiMessages,
    }),
  });
  if (!resp.ok) {
    throw new Error(`Anthropic API error (${resp.status}): ${(await resp.text()).slice(0, 400)}`);
  }
  const data = (await resp.json()) as {
    content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: unknown }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const blocks = data.content ?? [];
  const text = blocks.filter(b => b.type === 'text' && b.text).map(b => b.text).join('\n');
  const toolCalls: LiveToolCall[] = blocks
    .filter(b => b.type === 'tool_use' && typeof b.name === 'string')
    .map((b, i) => ({ id: b.id ?? `call_${i}`, name: b.name!, args: asObject(b.input) }));
  const input = data.usage?.input_tokens ?? 0;
  const output = data.usage?.output_tokens ?? 0;
  return { text, toolCalls, usage: { input, output, total: input + output } };
}

async function callOpenAI(
  apiKey: string,
  model: string,
  systemPrompt: string,
  tools: readonly ToolDefinition[],
  messages: readonly LiveMessage[],
): Promise<LiveStepResponse> {
  const apiMessages: Record<string, unknown>[] = [{ role: 'system', content: systemPrompt }];
  for (const m of messages) {
    if (m.role === 'user') {
      apiMessages.push({ role: 'user', content: m.text });
    } else if (m.role === 'assistant') {
      apiMessages.push({
        role: 'assistant',
        content: m.text || null,
        ...(m.toolCalls.length
          ? {
              tool_calls: m.toolCalls.map(tc => ({
                id: tc.id,
                type: 'function',
                function: { name: tc.name, arguments: JSON.stringify(tc.args) },
              })),
            }
          : {}),
      });
    } else {
      for (const r of m.results) {
        apiMessages.push({ role: 'tool', tool_call_id: r.id, content: r.content });
      }
    }
  }

  const resp = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: apiMessages,
      tools: tools.map(t => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.input_schema },
      })),
    }),
  });
  if (!resp.ok) {
    throw new Error(`OpenAI API error (${resp.status}): ${(await resp.text()).slice(0, 400)}`);
  }
  const data = (await resp.json()) as {
    choices?: Array<{
      message?: {
        content?: string | null;
        tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
      };
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  const msg = data.choices?.[0]?.message;
  const toolCalls: LiveToolCall[] = (msg?.tool_calls ?? [])
    .filter(tc => typeof tc.function?.name === 'string')
    .map((tc, i) => {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = asObject(JSON.parse(tc.function?.arguments ?? '{}'));
      } catch {
        parsed = {};
      }
      return { id: tc.id ?? `call_${i}`, name: tc.function!.name!, args: parsed };
    });
  const input = data.usage?.prompt_tokens ?? 0;
  const output = data.usage?.completion_tokens ?? 0;
  return {
    text: msg?.content ?? '',
    toolCalls,
    usage: { input, output, total: data.usage?.total_tokens ?? input + output },
  };
}

async function callGemini(
  apiKey: string,
  model: string,
  systemPrompt: string,
  tools: readonly ToolDefinition[],
  messages: readonly LiveMessage[],
): Promise<LiveStepResponse> {
  const contents: Record<string, unknown>[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: m.text }] });
    } else if (m.role === 'assistant') {
      const parts: Record<string, unknown>[] = [];
      if (m.text) parts.push({ text: m.text });
      for (const tc of m.toolCalls) {
        parts.push({ functionCall: { name: tc.name, args: tc.args } });
      }
      contents.push({ role: 'model', parts: parts.length ? parts : [{ text: '' }] });
    } else {
      contents.push({
        role: 'user',
        parts: m.results.map(r => {
          let responsePayload: Record<string, unknown>;
          try {
            responsePayload = asObject(JSON.parse(r.content));
          } catch {
            responsePayload = { content: r.content, isError: r.isError };
          }
          return { functionResponse: { name: r.name, response: responsePayload } };
        }),
      });
    }
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      tools: [
        {
          functionDeclarations: tools.map(t => ({
            name: t.name,
            description: t.description,
            parameters: sanitizeGeminiSchema(t.input_schema),
          })),
        },
      ],
    }),
  });
  if (!resp.ok) {
    throw new Error(`Gemini API error (${resp.status}): ${(await resp.text()).slice(0, 400)}`);
  }
  const data = (await resp.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: string; functionCall?: { name?: string; args?: unknown } }>;
      };
    }>;
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
  };
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const text = parts.filter(p => typeof p.text === 'string').map(p => p.text!).join('\n');
  const toolCalls: LiveToolCall[] = parts
    .filter(p => typeof p.functionCall?.name === 'string')
    .map((p, i) => ({
      id: `gemini_${Date.now()}_${i}`,
      name: p.functionCall!.name!,
      args: asObject(p.functionCall!.args),
    }));
  const input = data.usageMetadata?.promptTokenCount ?? 0;
  const output = data.usageMetadata?.candidatesTokenCount ?? 0;
  return {
    text,
    toolCalls,
    usage: { input, output, total: data.usageMetadata?.totalTokenCount ?? input + output },
  };
}

export async function invokeLiveModel(
  config: LiveAdapterConfig,
  systemPrompt: string,
  tools: readonly ToolDefinition[],
  messages: readonly LiveMessage[],
): Promise<LiveStepResponse> {
  const apiKey = resolveApiKey(config.provider, config.apiKey);
  if (config.provider === 'anthropic') {
    return callAnthropic(apiKey, config.model, systemPrompt, tools, messages);
  }
  if (config.provider === 'openai') {
    return callOpenAI(apiKey, config.model, systemPrompt, tools, messages);
  }
  return callGemini(apiKey, config.model, systemPrompt, tools, messages);
}
