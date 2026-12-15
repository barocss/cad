// Zod single-source primitive schemas for barocss-cad-model documents, features, and tools.
import { z } from 'zod';
import { isValidDimExpr, resolveDim } from '../doc/dim';

export const AxisSchema = z.enum(['x', 'y', 'z']);
export const SignedAxisSchema = z.enum(['x', 'y', 'z', '-x', '-y', '-z']);
export const MirrorPlaneSchema = z.enum(['xy', 'xz', 'yz']);

export const FiniteNumberSchema = z.number().finite();
export const PositiveNumberSchema = z.number().finite().positive();
export const NonNegativeIntSchema = z.number().int().nonnegative();
export const PositiveIntSchema = z.number().int().positive();
export const PatternCountSchema = z.number().int().min(2);

/** A numeric dimension in mm, linear parameter binding `{ parameter, scale?, offset? }`, or arithmetic `{ expr }`. */
export const ParameterRefSchema = z.union([
  z.object({
    parameter: z.string().min(1),
    scale: FiniteNumberSchema.refine(n => n !== 0, 'Scale must be non-zero').optional(),
    offset: FiniteNumberSchema.optional(),
  }).strict(),
  z.object({
    expr: z.string().refine(isValidDimExpr, 'Invalid dimension expression'),
  }).strict(),
]);
export const DimSchema = z.union([FiniteNumberSchema, ParameterRefSchema]);

/** Build a parameter-aware Dim schema that also verifies parameter existence and finite resolution. */
export function dimWithParametersSchema(parameters: Readonly<Record<string, number>>) {
  return z.union([
    FiniteNumberSchema,
    z.object({
      parameter: z.string().refine(name => Object.prototype.hasOwnProperty.call(parameters, name), 'Unknown parameter'),
      scale: FiniteNumberSchema.refine(n => n !== 0, 'Scale must be non-zero').optional(),
      offset: FiniteNumberSchema.optional(),
    }).strict(),
    z.object({
      expr: z.string().refine(expr => resolveDim({ expr }, parameters) !== null, 'Invalid or unresolvable expression'),
    }).strict(),
  ]);
}

export const Vec2Schema = z.tuple([FiniteNumberSchema, FiniteNumberSchema]);
export const Vec3Schema = z.tuple([FiniteNumberSchema, FiniteNumberSchema, FiniteNumberSchema]);
export const NonZeroVec3Schema = Vec3Schema.refine(
  ([x, y, zVal]) => x !== 0 || y !== 0 || zVal !== 0,
  'Vector must not be all zeros',
);

export const Dim2Schema = z.tuple([DimSchema, DimSchema]);
export const Dim3Schema = z.tuple([DimSchema, DimSchema, DimSchema]);

export const SideSchema = z.union([
  z.enum(['solid', 'negative', 'positive', 'instance1', 'instance2', 'instance3']),
  z.string().regex(/^part(0|[1-9]\d*)$/),
]);

export const BodyRefSchema = z.object({
  node: NonNegativeIntSchema,
  side: SideSchema,
}).strict();

export const DocPlaneSchema = z.object({
  origin: Vec3Schema,
  normal: Vec3Schema,
  xAxis: Vec3Schema,
}).strict();

export const LineLoopSegmentSchema = z.object({
  kind: z.literal('line'),
  start: Dim2Schema,
  end: Dim2Schema.optional(),
}).strict();

export const ArcLoopSegmentSchema = z.object({
  kind: z.literal('arc'),
  start: Dim2Schema,
  end: Dim2Schema.optional(),
  center: Dim2Schema,
  direction: z.enum(['ccw', 'cw']),
}).strict();

export const NurbsLoopSegmentSchema = z.object({
  kind: z.literal('nurbs'),
  start: Dim2Schema,
  degree: z.number().int().min(1).max(5),
  knots: z.array(FiniteNumberSchema).min(4),
  controlPoints: z.array(Dim2Schema).min(2).max(16),
  weights: z.array(PositiveNumberSchema).optional(),
}).strict();

export const EquationCurveRangeUnitSchema = z.enum(['mm', 'cm', 'm', 'in', 'ft', 'deg', 'rad']);
export const EquationCurveCloseModeSchema = z.enum(['none', 'chord', 'x-axis', 'y-axis']);

export const LoopSegmentSchema = z.discriminatedUnion('kind', [
  LineLoopSegmentSchema,
  ArcLoopSegmentSchema,
  NurbsLoopSegmentSchema,
]);

export const LoopSchema = z.array(LoopSegmentSchema).min(2);
export const OpenCapableLoopSchema = z.array(LoopSegmentSchema).min(1);
export const LoopsSchema = z.array(LoopSchema);

const OpenUnitFractionSchema = z.number().finite().gt(0).lt(1);

export const FilletSectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('conic'), rho: OpenUnitFractionSchema }).strict(),
  z.object({ kind: z.literal('g2'), tension: OpenUnitFractionSchema.optional() }).strict(),
]);

export const FilletRadiusPointSchema = z.object({
  at: Vec3Schema,
  radius: DimSchema,
  atEnd: z.literal(true).optional(),
  fraction: z.number().finite().gt(1e-9).lt(1 - 1e-9).optional(),
}).refine(
  point => point.fraction === undefined || !point.atEnd,
  'fraction cannot be combined with atEnd: true',
);

export const FilletRadiiSchema = z.array(FilletRadiusPointSchema).min(2).max(16);

export const FrameAnchorSchema = z.enum([
  'centroid', 'origin', 'bottom-left', 'bottom', 'bottom-right',
  'left', 'center', 'right', 'top-left', 'top', 'top-right',
]);

export const InlineSectionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('rect-tube'),
    width: DimSchema,
    height: DimSchema,
    wall: DimSchema,
    outerRadius: DimSchema,
    innerRadius: DimSchema.optional(),
  }).strict(),
  z.object({
    kind: z.literal('round-tube'),
    diameter: DimSchema,
    wall: DimSchema,
  }).strict(),
  z.object({
    kind: z.literal('angle'),
    legX: DimSchema,
    legY: DimSchema,
    thickness: DimSchema,
    rootRadius: DimSchema,
    toeRadius: DimSchema,
  }).strict(),
  z.object({
    kind: z.literal('channel'),
    height: DimSchema,
    width: DimSchema,
    web: DimSchema,
    flange: DimSchema,
    rootRadius: DimSchema,
    toeRadius: DimSchema.optional(),
    flangeSlope: DimSchema.optional(),
  }).strict(),
  z.object({
    kind: z.literal('i-beam'),
    height: DimSchema,
    width: DimSchema,
    web: DimSchema,
    flange: DimSchema,
    rootRadius: DimSchema,
    toeRadius: DimSchema,
    flangeSlope: DimSchema,
  }).strict(),
  z.object({
    kind: z.literal('tslot'),
    size: DimSchema,
    cells: z.union([z.literal(1), z.literal(2)]),
    openSlots: FiniteNumberSchema.optional(),
    opening: DimSchema,
    lip: DimSchema,
    undercut: DimSchema,
    depth: DimSchema,
    bore: DimSchema,
  }).strict(),
]);

export const MemberSectionSchema = z.union([
  InlineSectionSchema,
  z.object({ kind: z.literal('sketch'), sketch: NonNegativeIntSchema }).strict(),
  z.object({ kind: z.literal('library'), id: z.string().min(1) }).strict(),
]);

export const FrameSectionRowSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().optional(),
  section: InlineSectionSchema,
  source: z.string().optional(),
  estimate: z.literal(true).optional(),
}).strict().refine(
  row => (typeof row.source === 'string' && row.source.trim().length > 0) || row.estimate === true,
  'Section row requires a non-empty source or estimate: true',
);

export const SweepPipeSpecRefSchema = z.object({
  specId: z.string().min(1).optional(),
  dn: PositiveNumberSchema.optional(),
  schedule: z.string().min(1).optional(),
}).strict();

export const SweepStepFittingSchema = z.enum(['elbow', 'tee', 'flange', 'none']);

export const SweepBranchMetaSchema = z.object({
  branchId: z.string().min(1).optional(),
  atRatio: FiniteNumberSchema.refine(n => n > 0 && n < 1, 'atRatio must be in (0, 1)'),
  toward: z.enum(['x', '-x', 'y', '-y']),
  angleDeg: FiniteNumberSchema.optional(),
  fitting: z.enum(['tee', 'wye']).optional(),
  spec: SweepPipeSpecRefSchema.optional(),
  childSweepNode: NonNegativeIntSchema.optional(),
  stubLength: DimSchema.optional(),
}).strict();

export const SweepStepSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('straight'),
    length: DimSchema,
    fitting: SweepStepFittingSchema.optional(),
    spec: SweepPipeSpecRefSchema.optional(),
    branch: SweepBranchMetaSchema.optional(),
  }).strict(),
  z.object({
    kind: z.literal('bend'),
    radius: DimSchema,
    angle: FiniteNumberSchema,
    toward: z.enum(['x', '-x', 'y', '-y']),
    fitting: SweepStepFittingSchema.optional(),
    spec: SweepPipeSpecRefSchema.optional(),
    radiusOverride: z.boolean().optional(),
  }).strict(),
]);

export const FontSourceSchema = z.union([
  z.object({
    blob: z.string().regex(/^[a-f0-9]{64}$/),
    filename: z.string().max(256).refine(s => s.trim().length > 0 && !s.includes('\0')),
    source: z.string().max(4096).refine(s => !s.includes('\0')).optional(),
    license: z.string().max(65536).refine(s => !s.includes('\0')).optional(),
  }).strict(),
  z.object({ kind: z.literal('bundled'), family: z.string().min(1), style: z.string().optional() }),
  z.object({ kind: z.literal('inline'), name: z.string().min(1), base64: z.string().min(1) }),
  z.object({ kind: z.literal('blob'), name: z.string().min(1), hash: z.string().min(1) }),
]);

export const MadeSchema = z.object({
  command: z.string().min(1),
  values: z.record(z.string(), z.union([FiniteNumberSchema, z.string()])),
  nodes: NonNegativeIntSchema.optional(),
}).strict();

export const NodeExtrasSchema = z.object({
  suppressed: z.literal(true).optional(),
  id: z.string().min(1).optional(),
  rematched: z.record(z.string(), z.string()).optional(),
  sigs: z.record(z.string(), z.unknown()).optional(),
  held: z.string().optional(),
  bought: z.boolean().optional(),
});

export type AxisValue = z.infer<typeof AxisSchema>;
export type DimValue = z.infer<typeof DimSchema>;
export type BodyRefValue = z.infer<typeof BodyRefSchema>;
export type DocPlaneValue = z.infer<typeof DocPlaneSchema>;
export type MemberSectionValue = z.infer<typeof MemberSectionSchema>;
export type FrameSectionRowValue = z.infer<typeof FrameSectionRowSchema>;
export type FilletSectionValue = z.infer<typeof FilletSectionSchema>;
