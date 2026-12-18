// Unified Agent & MCP Tool Contract / JSON Schema Catalog (`@barocss/cad-agent/schemas`).
import {
  annotationsOf,
  outputSchemaOf,
  type JsonSchema,
  type ToolAnnotations,
} from '@barocss/cad-model/chat/contract';
import { TOOLS } from '@barocss/cad-model/chat/toolDefinitions';
import { TOOLS_V2 } from '@barocss/cad-model/chat/toolset';

export * from '@barocss/cad-model/chat/contract';
export { coreToolJsonSchemas } from '@barocss/cad-model/schema/tools';
export { TOOLS } from '@barocss/cad-model/chat/toolDefinitions';
export { TOOLS_V2 } from '@barocss/cad-model/chat/toolset';
export { CHAT_COMMANDS, COMMAND_DOCS } from '@barocss/cad-model/chat/part/features';

export interface UnifiedAgentToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
  readonly outputSchema?: JsonSchema;
  readonly annotations: ToolAnnotations;
}

/**
 * Returns the canonical v2 CAD agent tool descriptors shared across
 * `@barocss/cad-cli` MCP servers and Studio `cadMcp` browser/worker hosts.
 */
export function listUnifiedAgentTools(mode: 'v2' | 'all' = 'v2'): readonly UnifiedAgentToolDescriptor[] {
  const source = mode === 'all' ? TOOLS : TOOLS_V2;
  return source.map((tool) => {
    const output = outputSchemaOf(tool.name);
    return Object.freeze({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.input_schema,
      ...(output ? { outputSchema: output } : {}),
      annotations: annotationsOf(tool.name),
    });
  });
}
