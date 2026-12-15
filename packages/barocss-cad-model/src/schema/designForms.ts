// Zod schemas for declarative JSON Design Forms embedded in `.bcad` documents (#3889).
import { z } from 'zod';
import { isValidVisibleWhenExpr } from '../doc/designFormTypes';
import { isSafeDesignFormPattern } from '../doc/designFormPatternSafety';
import { FiniteNumberSchema, NonNegativeIntSchema, PositiveIntSchema, PositiveNumberSchema } from './primitives';

const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_ARGS = new Set(['__proto__', 'constructor', 'prototype', 'kind', 'id', 'params', 'selections']);
const TrimmedIdSchema = z.string().min(1).max(80).refine(
  s => s === s.trim() && !FORBIDDEN_IDS.has(s),
  'ID must be a safe trimmed identifier',
);
const SafePluginArgSchema = z.string().min(1).max(80).refine(
  s => s === s.trim() && !FORBIDDEN_ARGS.has(s),
  'Plugin arg must be a safe trimmed name (cannot be __proto__, constructor, prototype, kind, id, params, or selections)',
);
const TrimmedTitleSchema = z.string().min(1).max(120).refine(s => s === s.trim(), 'Title must be trimmed');
const VisibleWhenSchema = z.string().min(1).max(256).refine(isValidVisibleWhenExpr, 'Invalid visibleWhen expression');

export const DesignFormFieldBindingSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('parameter'),
    parameter: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,31}$/),
  }).strict(),
  z.object({
    kind: z.literal('configuration'),
  }).strict(),
  z.object({
    kind: z.literal('pluginCommand'),
    commandId: TrimmedIdSchema.optional(),
    pluginId: TrimmedIdSchema.optional(),
    featureId: TrimmedIdSchema.optional(),
    arg: SafePluginArgSchema,
  }).strict(),
]);

export const DesignFormEnumOptionSchema = z.object({
  value: TrimmedIdSchema,
  label: TrimmedTitleSchema,
  description: z.string().optional(),
}).strict();

const FieldBaseShape = {
  id: TrimmedIdSchema,
  label: TrimmedTitleSchema,
  description: z.string().optional(),
  required: z.boolean().optional(),
  readOnly: z.boolean().optional(),
  group: TrimmedIdSchema.optional(),
  section: TrimmedIdSchema.optional(),
  visibleWhen: VisibleWhenSchema.optional(),
  binding: DesignFormFieldBindingSchema,
};

export const DesignFormNumericFieldSchema = z.object({
  ...FieldBaseShape,
  type: z.enum(['length', 'angle', 'number']),
  min: FiniteNumberSchema.optional(),
  max: FiniteNumberSchema.optional(),
  step: PositiveNumberSchema.optional(),
  unit: z.string().min(1).max(24).optional(),
  defaultValue: FiniteNumberSchema.optional(),
}).strict();

export const DesignFormEnumFieldSchema = z.object({
  ...FieldBaseShape,
  type: z.literal('enum'),
  options: z.array(DesignFormEnumOptionSchema).min(1),
  defaultValue: z.string().optional(),
}).strict();

export const DesignFormBooleanFieldSchema = z.object({
  ...FieldBaseShape,
  type: z.literal('boolean'),
  defaultValue: z.boolean().optional(),
}).strict();

export const DesignFormTextFieldSchema = z.object({
  ...FieldBaseShape,
  type: z.literal('text'),
  minLength: NonNegativeIntSchema.optional(),
  maxLength: NonNegativeIntSchema.optional(),
  pattern: z.string().max(256).refine(isSafeDesignFormPattern, 'Unsafe or invalid regex pattern').optional(),
  defaultValue: z.string().optional(),
}).strict();

export const DesignFormSelectionFieldSchema = z.object({
  ...FieldBaseShape,
  type: z.literal('selection'),
  targetKind: z.enum(['body', 'face', 'edge', 'vertex', 'sketch']),
  multiple: z.boolean().optional(),
  minCount: NonNegativeIntSchema.optional(),
  maxCount: PositiveIntSchema.optional(),
  defaultValue: z.union([z.string().min(1), z.array(z.string().min(1))]).optional(),
}).strict();

export const DesignFormFieldSchema = z.union([
  DesignFormNumericFieldSchema,
  DesignFormEnumFieldSchema,
  DesignFormBooleanFieldSchema,
  DesignFormTextFieldSchema,
  DesignFormSelectionFieldSchema,
]);

export const DesignFormLayoutSectionSchema = z.object({
  id: TrimmedIdSchema,
  kind: z.enum(['group', 'section']),
  title: TrimmedTitleSchema,
  description: z.string().optional(),
  collapsible: z.boolean().optional(),
  collapsed: z.boolean().optional(),
  visibleWhen: VisibleWhenSchema.optional(),
  fields: z.array(TrimmedIdSchema),
}).strict();

export const DesignFormTargetSchema = z.object({
  kind: z.enum(['document', 'plugin-feature']),
  pluginId: TrimmedIdSchema.optional(),
  featureKind: TrimmedIdSchema.optional(),
  featureId: TrimmedIdSchema.optional(),
  commandId: TrimmedIdSchema.optional(),
}).strict();

export const DesignFormDefinitionSchema = z.object({
  id: TrimmedIdSchema,
  title: TrimmedTitleSchema,
  description: z.string().optional(),
  version: z.literal(1),
  target: DesignFormTargetSchema.optional(),
  layout: z.array(DesignFormLayoutSectionSchema).max(32).optional(),
  fields: z.array(DesignFormFieldSchema).min(1).max(128),
}).strict();

export const DesignFormsSchema = z.array(DesignFormDefinitionSchema).max(32);
