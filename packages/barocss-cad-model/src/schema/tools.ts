// Zod schemas for CAD command parameters, MCP/chat tool inputs & outputs, and JSON Schema auto-generation.
import { z } from 'zod';
import { CoreModelNodeSchema } from './nodes';
import { FiniteNumberSchema, NonNegativeIntSchema } from './primitives';

/** Parameters for adding one or more parametric features to a StudioDoc. */
export const AddFeaturesInputSchema = z.object({
  features: z.array(CoreModelNodeSchema).min(1).describe('Ordered feature nodes to append to the document.'),
  label: z.string().min(1).optional().describe('Optional human-readable history label for undo/redo.'),
}).strict();

/** Parameters for replacing/editing an existing feature node by index. */
export const EditFeatureInputSchema = z.object({
  index: NonNegativeIntSchema.describe('Zero-based index of the feature node to update.'),
  feature: CoreModelNodeSchema.describe('Replacement feature node definition.'),
  label: z.string().min(1).optional().describe('Optional human-readable history label.'),
}).strict();

/** Parameters for deleting a feature node by index. */
export const DeleteFeatureInputSchema = z.object({
  index: NonNegativeIntSchema.describe('Zero-based index of the feature node to delete.'),
  deleteOrphanSketches: z.boolean().optional().describe('Also delete sketches referenced only by this feature.'),
}).strict();

/** Parameters for setting or removing named document parameters. */
export const SetParametersInputSchema = z.object({
  set: z.record(z.string().min(1), FiniteNumberSchema).optional().describe('Parameter name -> numeric mm value pairs to assign.'),
  remove: z.array(z.string().min(1)).optional().describe('Parameter names to remove.'),
}).strict().refine(
  input => (input.set && Object.keys(input.set).length > 0) || (input.remove && input.remove.length > 0),
  'Provide at least one parameter to set or remove.',
);

/** Parameters for inspecting part geometry, features, or edit fields. */
export const InspectTargetSchema = z.enum(['summary', 'features', 'parameters', 'bodies', 'edges', 'faces', 'edit-fields']);
export const InspectPartInputSchema = z.object({
  target: InspectTargetSchema.default('summary').describe('Inspection aspect to query.'),
  featureIndex: NonNegativeIntSchema.optional().describe('Optional feature index filter (for edit-fields).'),
  bodyKey: z.string().min(1).optional().describe('Optional body key filter.'),
}).strict();

/** Parameters for document-level undo/redo/transaction history commands. */
export const CommandHistoryInputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('undo'), steps: z.number().int().positive().default(1) }).strict(),
  z.object({ action: z.literal('redo'), steps: z.number().int().positive().default(1) }).strict(),
  z.object({ action: z.literal('status') }).strict(),
  z.object({ action: z.literal('prune'), maxDepth: NonNegativeIntSchema }).strict(),
]);

/** Structured tool execution result envelope for CAD mutations. */
export const ToolErrorSchema = z.object({
  ok: z.literal(false),
  code: z.string().min(1),
  message: z.string().min(1),
  field: z.string().optional(),
}).strict();

export const FeatureMutationOutputSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    nodeCount: NonNegativeIntSchema,
    outputs: z.array(z.string()),
    revision: NonNegativeIntSchema.optional(),
    label: z.string().optional(),
  }).strict(),
  ToolErrorSchema,
]);

export const CommandHistoryOutputSchema = z.object({
  revision: NonNegativeIntSchema,
  canUndo: z.boolean(),
  canRedo: z.boolean(),
  undoLabel: z.string().optional(),
  redoLabel: z.string().optional(),
  undoDepth: NonNegativeIntSchema,
  redoDepth: NonNegativeIntSchema,
  inTransaction: z.boolean(),
}).strict();

/** Registry of core CAD tool schemas (single source for validation + JSON Schema export). */
export const CORE_TOOL_SCHEMAS = {
  add_features: { input: AddFeaturesInputSchema, output: FeatureMutationOutputSchema },
  edit_feature: { input: EditFeatureInputSchema, output: FeatureMutationOutputSchema },
  delete_feature: { input: DeleteFeatureInputSchema, output: FeatureMutationOutputSchema },
  set_parameters: { input: SetParametersInputSchema, output: FeatureMutationOutputSchema },
  inspect_part: { input: InspectPartInputSchema },
  command_history: { input: CommandHistoryInputSchema, output: CommandHistoryOutputSchema },
} as const;

export type CoreToolName = keyof typeof CORE_TOOL_SCHEMAS;

export interface JsonSchemaOptions {
  /** Target JSON Schema draft (default: 'draft-2020-12'). */
  readonly target?: 'draft-2020-12' | 'draft-7' | 'draft-4';
  /** Strip top-level `$schema` header (useful for MCP tool `inputSchema` objects). */
  readonly stripSchemaHeader?: boolean;
}

/**
 * Automatically generate a standard JSON Schema object from any Zod schema.
 * Eliminates hand-maintained JSON Schema drift across MCP tools, CLI, and Studio.
 */
export function toJsonSchema(schema: z.ZodType, options: JsonSchemaOptions = {}): Record<string, unknown> {
  const generated = z.toJSONSchema(schema, {
    target: options.target ?? 'draft-2020-12',
    unrepresentable: 'any',
  }) as Record<string, unknown>;
  if (options.stripSchemaHeader) {
    const { $schema: _omit, ...rest } = generated;
    void _omit;
    return rest;
  }
  return generated;
}

/** Generate MCP-ready `{ inputSchema, outputSchema? }` descriptors for every registered core tool. */
export function coreToolJsonSchemas(options: JsonSchemaOptions = { stripSchemaHeader: true }): Record<CoreToolName, {
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema?: Record<string, unknown>;
}> {
  const entries = (Object.keys(CORE_TOOL_SCHEMAS) as CoreToolName[]).map(name => {
    const def = CORE_TOOL_SCHEMAS[name];
    return [name, {
      inputSchema: toJsonSchema(def.input, options),
      ...('output' in def ? { outputSchema: toJsonSchema(def.output, options) } : {}),
    }] as const;
  });
  return Object.fromEntries(entries) as Record<CoreToolName, {
    readonly inputSchema: Record<string, unknown>;
    readonly outputSchema?: Record<string, unknown>;
  }>;
}

export type AddFeaturesInput = z.infer<typeof AddFeaturesInputSchema>;
export type EditFeatureInput = z.infer<typeof EditFeatureInputSchema>;
export type DeleteFeatureInput = z.infer<typeof DeleteFeatureInputSchema>;
export type SetParametersInput = z.infer<typeof SetParametersInputSchema>;
export type InspectPartInput = z.infer<typeof InspectPartInputSchema>;
export type CommandHistoryInput = z.infer<typeof CommandHistoryInputSchema>;
export type FeatureMutationOutput = z.infer<typeof FeatureMutationOutputSchema>;
export type CommandHistoryOutput = z.infer<typeof CommandHistoryOutputSchema>;
