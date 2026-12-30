import { ANALYSIS_CAE_SCHEMAS } from './schemas/analysisCaeSchemas.ts';
import { ASSEMBLY_PLUGIN_MESH_SCHEMAS } from './schemas/assemblyPluginMeshSchemas.ts';
import { buildCommandsSchemasWithTools, type CommandSchemasCatalog } from './schemas/commandsCatalog.ts';
import { DIRECT_EDIT_SCRIPT_SCHEMAS } from './schemas/directEditScriptSchemas.ts';
import { DOC_FEATURE_SCHEMAS } from './schemas/docFeatureSchemas.ts';
import { PCB_TICKET_SCHEMAS } from './schemas/pcbTicketSchemas.ts';
import { ROBOTICS_OPT_GROUPED_SCHEMAS } from './schemas/roboticsOptGroupedSchemas.ts';
import type { StructuredMcpToolSpec } from './schemas/shared.ts';
import { TRANSACTION_RENDER_SCHEMAS } from './schemas/transactionRenderSchemas.ts';

export type { StructuredMcpToolSpec } from './schemas/shared.ts';
export type { CommandSchemasCatalog } from './schemas/commandsCatalog.ts';

/** Tool catalog for `barocss-cad mcp --structured` with strict JSON `inputSchema` and `outputSchema`. */
export const STRUCTURED_MCP_TOOLS: readonly StructuredMcpToolSpec[] = [
  ...DOC_FEATURE_SCHEMAS,
  ...ANALYSIS_CAE_SCHEMAS,
  ...DIRECT_EDIT_SCRIPT_SCHEMAS,
  ...TRANSACTION_RENDER_SCHEMAS,
  ...ASSEMBLY_PLUGIN_MESH_SCHEMAS,
  ...PCB_TICKET_SCHEMAS,
  ...ROBOTICS_OPT_GROUPED_SCHEMAS,
];

export function buildCommandsSchemas(filter?: { group?: string; id?: string }): CommandSchemasCatalog {
  return buildCommandsSchemasWithTools(STRUCTURED_MCP_TOOLS, filter);
}
