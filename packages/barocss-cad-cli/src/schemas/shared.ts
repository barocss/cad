import type { JsonSchema, ToolAnnotations } from '@barocss/cad-agent/schemas';

export interface StructuredMcpToolSpec {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  annotations: ToolAnnotations;
}

export const DISK_META_SCHEMA: JsonSchema = Object.freeze({
  type: 'object',
  properties: {
    path: { type: 'string' },
    sizeBytes: { type: 'integer', minimum: 0 },
    mtimeMs: { type: 'number' },
  },
  required: ['path', 'sizeBytes', 'mtimeMs'],
  additionalProperties: false,
});

export const REFUSAL_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    code: { type: 'string' },
    message: { type: 'string' },
    hint: { type: 'string' },
    details: { type: 'object' },
  },
  required: ['code', 'message'],
  additionalProperties: true,
};

export const wrapOutput = (properties: Record<string, JsonSchema>, required: string[] = []): Record<string, unknown> => ({
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    ...properties,
    refusal: REFUSAL_SCHEMA,
  },
  required: ['ok', ...required],
  additionalProperties: true,
});

