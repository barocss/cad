// Zod schemas for core ModelNode feature kinds and StudioDoc header structure.
import { z } from 'zod';
import {
  AxisSchema,
  BodyRefSchema,
  Dim2Schema,
  Dim3Schema,
  DimSchema,
  DocPlaneSchema,
  EquationCurveCloseModeSchema,
  EquationCurveRangeUnitSchema,
  FilletRadiiSchema,
  FilletSectionSchema,
  FiniteNumberSchema,
  FontSourceSchema,
  FrameAnchorSchema,
  LoopsSchema,
  MadeSchema,
  MemberSectionSchema,
  MirrorPlaneSchema,
  NodeExtrasSchema,
  NonNegativeIntSchema,
  NonZeroVec3Schema,
  OpenCapableLoopSchema,
  PatternCountSchema,
  PositiveNumberSchema,
  SignedAxisSchema,
  SweepPipeSpecRefSchema,
  SweepStepSchema,
  Vec2Schema,
  Vec3Schema,
} from './primitives';

export const SketchTextItemSchema = z.object({
  text: z.string(),
  font: FontSourceSchema,
  size: DimSchema,
  at: Dim2Schema,
  angle: FiniteNumberSchema.optional(),
  tracking: DimSchema.optional(),
  tolerance: PositiveNumberSchema,
  construction: z.literal(true).optional(),
  id: z.string().optional(),
}).strict();

export const SketchOffsetSpecSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  distance: DimSchema,
  instances: DimSchema.optional(),
  side: z.enum(['out', 'in']),
  cornerStyle: z.enum(['miter', 'round', 'bevel']).optional(),
  symmetric: z.boolean().optional(),
  tags: z.array(z.array(z.string().min(1))).optional(),
}).strict();

export const SketchProjectedTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('circle') }).strict(),
  z.object({ kind: z.literal('rectangle') }).strict(),
  z.object({
    kind: z.literal('segment'),
    loop: z.enum(['outer', 'region', 'hole', 'open']),
    loopIndex: NonNegativeIntSchema.optional(),
    segmentIndex: NonNegativeIntSchema,
  }).strict(),
  z.object({
    kind: z.literal('loop'),
    loop: z.enum(['outer', 'region', 'hole']),
    loopIndex: NonNegativeIntSchema.optional(),
  }).strict(),
]);

export const SketchProjectedRefSchema = z.object({
  id: z.string().min(1),
  mode: z.enum(['project', 'intersect']),
  sourceBody: BodyRefSchema,
  entityName: z.string().min(1),
  entityKind: z.enum(['edge', 'face']),
  target: SketchProjectedTargetSchema,
  broken: z.boolean().optional(),
}).strict();

export const SketchLinearPatternGroupSchema = z.object({
  kind: z.literal('linear'),
  id: z.string().min(1).max(40),
  sourceShapeIds: z.array(z.string().min(1)).min(1),
  count1: z.number().int().min(1).max(64),
  spacing1: FiniteNumberSchema,
  angle1Deg: FiniteNumberSchema,
  count2: z.number().int().min(1).max(64),
  spacing2: FiniteNumberSchema,
  angle2Deg: FiniteNumberSchema,
  skipIndices: z.array(z.number().int().min(1)).optional(),
  generatedShapeIds: z.array(z.string().min(1)),
}).strict();

export const SketchCircularPatternGroupSchema = z.object({
  kind: z.literal('circular'),
  id: z.string().min(1).max(40),
  sourceShapeIds: z.array(z.string().min(1)).min(1),
  center: Vec2Schema,
  count: z.number().int().min(2).max(64),
  totalAngleDeg: FiniteNumberSchema,
  equalSpacing: z.boolean(),
  stepAngleDeg: FiniteNumberSchema.optional(),
  rotateInstances: z.boolean(),
  skipIndices: z.array(z.number().int().min(1)).optional(),
  generatedShapeIds: z.array(z.string().min(1)),
}).strict();

export const SketchPatternGroupSchema = z.discriminatedUnion('kind', [
  SketchLinearPatternGroupSchema,
  SketchCircularPatternGroupSchema,
]);

const OnPlaneFields = {
  plane: DocPlaneSchema.optional(),
  planeRef: NonNegativeIntSchema.optional(),
  regions: LoopsSchema.optional(),
  holes: LoopsSchema.optional(),
  on: BodyRefSchema.optional(),
  texts: z.array(SketchTextItemSchema).optional(),
  offsets: z.array(SketchOffsetSpecSchema).max(64).optional(),
  offsetSeq: NonNegativeIntSchema.optional(),
  patterns: z.array(SketchPatternGroupSchema).max(64).optional(),
  projectedRefs: z.array(SketchProjectedRefSchema).max(256).optional(),
  sideTags: z.object({
    outer: z.array(z.string()),
    regions: z.array(z.array(z.string())).optional(),
    holes: z.array(z.array(z.string())).optional(),
  }).optional(),
};

export const SketchRectangleNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sketch'),
  profile: z.literal('rectangle'),
  min: Dim2Schema,
  max: Dim2Schema,
  ...OnPlaneFields,
});

export const SketchCircleNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sketch'),
  profile: z.literal('circle'),
  center: Dim2Schema,
  radius: DimSchema,
  ...OnPlaneFields,
});

const ThinExtrudeCurveSchema = z.object({
  degree: z.number().int().min(1).max(5),
  knots: z.array(FiniteNumberSchema).min(4),
  controlPoints: z.array(Dim3Schema).min(2).max(64),
  weights: z.array(PositiveNumberSchema).min(2).max(64),
}).strict();

export const SketchPolygonNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sketch'),
  profile: z.literal('polygon'),
  points: z.array(Dim2Schema).min(2),
  closed: z.literal(false).optional(),
  ...OnPlaneFields,
}).superRefine((v, ctx) => {
  if (v.closed !== false && v.points.length < 3) {
    ctx.addIssue({ code: 'custom', path: ['points'], message: 'Closed polygon requires at least 3 points' });
  }
});

export const SketchLoopNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sketch'),
  profile: z.literal('loop'),
  segments: OpenCapableLoopSchema,
  end: Dim2Schema.optional(),
  closed: z.literal(false).optional(),
  slot: z.object({ a: Vec2Schema, b: Vec2Schema, r: PositiveNumberSchema }).optional(),
  ...OnPlaneFields,
});

export const SketchEquationCurveNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sketch'),
  profile: z.literal('equation-curve'),
  mode: z.enum(['parametric', 'explicit']),
  xExpr: z.string().min(1).optional(),
  yExpr: z.string().min(1),
  tMin: DimSchema.optional(),
  tMax: DimSchema.optional(),
  xMin: DimSchema.optional(),
  xMax: DimSchema.optional(),
  rangeUnit: EquationCurveRangeUnitSchema.optional(),
  samples: z.number().int().min(4).max(512).optional(),
  close: EquationCurveCloseModeSchema.optional(),
  ...OnPlaneFields,
}).superRefine((v, ctx) => {
  if (v.mode === 'parametric') {
    if (!v.xExpr) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['xExpr'], message: 'Parametric equation curve requires xExpr.' });
    if (v.tMin === undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tMin'], message: 'Parametric equation curve requires tMin.' });
    if (v.tMax === undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tMax'], message: 'Parametric equation curve requires tMax.' });
  } else {
    if (v.xMin === undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['xMin'], message: 'Explicit equation curve requires xMin.' });
    if (v.xMax === undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['xMax'], message: 'Explicit equation curve requires xMax.' });
    if (v.rangeUnit === 'deg' || v.rangeUnit === 'rad') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['rangeUnit'], message: 'Explicit equation curve supports only length range units.' });
    }
  }
});

export const SketchCurveNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sketch'),
  profile: z.literal('curve'),
  curves: z.array(ThinExtrudeCurveSchema).min(1).max(64),
  closed: z.boolean().optional(),
  ...OnPlaneFields,
});

export const SketchTextNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sketch'),
  profile: z.literal('text'),
  ...OnPlaneFields,
  texts: z.array(SketchTextItemSchema).min(1),
});

export const SketchNodeSchema = z.union([
  SketchRectangleNodeSchema,
  SketchCircleNodeSchema,
  SketchPolygonNodeSchema,
  SketchLoopNodeSchema,
  SketchEquationCurveNodeSchema,
  SketchCurveNodeSchema,
  SketchTextNodeSchema,
]);

const ExtrudeThinSchema = z.object({
  wallThickness: DimSchema,
  wallSide: z.enum(['one-side', 'other-side', 'symmetric']).optional(),
  endCap: z.enum(['miter', 'round', 'square']).optional(),
}).strict();

const TerminationBoundarySchema = z.object({
  plane: z.union([z.enum(['xy', 'xz', 'yz']), DocPlaneSchema]).optional(),
  planeRef: NonNegativeIntSchema.optional(),
  constructPoint: z.union([
    NonNegativeIntSchema,
    z.object({ node: NonNegativeIntSchema, point: NonNegativeIntSchema.optional() }).strict(),
    z.array(DimSchema).length(3),
  ]).optional(),
}).strict().refine(
  v => (v.plane !== undefined ? 1 : 0) + (v.planeRef !== undefined ? 1 : 0) + (v.constructPoint !== undefined ? 1 : 0) === 1,
  { message: 'Termination boundary must specify exactly one of plane, planeRef, or constructPoint' },
);

const ExtrudeToSchema = z.union([
  z.literal('next'),
  z.object({
    plane: z.union([z.enum(['xy', 'xz', 'yz']), DocPlaneSchema]).optional(),
    planeRef: NonNegativeIntSchema.optional(),
    constructPoint: z.union([
      NonNegativeIntSchema,
      z.object({ node: NonNegativeIntSchema, point: NonNegativeIntSchema.optional() }).strict(),
      z.array(DimSchema).length(3),
    ]).optional(),
    target: BodyRefSchema.optional(),
    faces: z.array(z.string().min(1)).optional(),
  }).strict().refine(
    v => (v.plane !== undefined ? 1 : 0) + (v.planeRef !== undefined ? 1 : 0) + (v.constructPoint !== undefined ? 1 : 0) + (v.target !== undefined ? 1 : 0) === 1,
    { message: 'extrude.to must specify exactly one of plane, planeRef, constructPoint, or target' },
  ),
]);

const HoleCounterboreSchema = z.object({
  diameter: DimSchema,
  depth: DimSchema,
}).strict();

const HoleFarSeatSchema = z.union([
  z.literal('same'),
  z.object({
    type: z.enum(['counterbore', 'countersink']),
    diameter: DimSchema,
    depth: DimSchema.optional(),
    angle: DimSchema.optional(),
  }).strict().refine(
    v => v.type === 'counterbore' ? v.depth !== undefined && v.angle === undefined : v.depth === undefined,
    { message: 'counterbore requires depth (no angle); countersink forbids depth' },
  ),
]);

export const ExtrudeNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('extrude'),
  sketch: NonNegativeIntSchema,
  region: NonNegativeIntSchema.optional(),
  regions: z.array(NonNegativeIntSchema).min(1).max(256).optional(),
  height: DimSchema.optional(),
  from: DimSchema.optional(),
  fromObject: TerminationBoundarySchema.optional(),
  to: ExtrudeToSchema.optional(),
  direction: z.union([z.literal(1), z.literal(-1)]).optional(),
  op: z.enum(['new', 'join', 'cut', 'intersect']).optional(),
  target: BodyRefSchema.optional(),
  draft: FiniteNumberSchema.optional(),
  thin: ExtrudeThinSchema.optional(),
  cutDepth: z.literal('through').optional(),
  made: MadeSchema.optional(),
});

const ThinExtrudeToObjectSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('body'), target: BodyRefSchema, faces: z.array(z.string().min(1)).optional(), expected: NonNegativeIntSchema.optional() }).strict(),
  z.object({ kind: z.literal('plane'), planeRef: NonNegativeIntSchema }).strict(),
  z.object({ kind: z.literal('plane-data'), plane: DocPlaneSchema }).strict(),
]);

export const ThinExtrudeNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('thin-extrude'),
  sketch: NonNegativeIntSchema.optional(),
  edgeIndices: z.array(NonNegativeIntSchema).min(1).max(256).optional(),
  curves: z.array(ThinExtrudeCurveSchema).min(1).max(64).optional(),
  path: z.array(Dim2Schema).min(2).max(1024).optional(),
  plane: DocPlaneSchema.optional(),
  planeRef: NonNegativeIntSchema.optional(),
  closed: z.boolean().optional(),
  wallThickness: DimSchema,
  wallSide: z.enum(['one-side', 'other-side', 'symmetric']).optional(),
  endCap: z.enum(['miter', 'round', 'square']).optional(),
  extent: z.enum(['blind', 'symmetric', 'two-sided', 'to-object']).optional(),
  height: DimSchema.optional(),
  height2: DimSchema.optional(),
  from: DimSchema.optional(),
  draft: FiniteNumberSchema.optional(),
  draft2: FiniteNumberSchema.optional(),
  toObject: ThinExtrudeToObjectSchema.optional(),
  op: z.enum(['new', 'join', 'cut', 'intersect']).optional(),
  target: BodyRefSchema.optional(),
  made: MadeSchema.optional(),
});

export const RevolveNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('revolve'),
  sketch: NonNegativeIntSchema,
  region: NonNegativeIntSchema.optional(),
  regions: z.array(NonNegativeIntSchema).min(1).max(256).optional(),
  axis: z.enum(['x', 'y']),
  origin: Dim2Schema.optional(),
  angle: FiniteNumberSchema.optional(),
  direction: z.union([z.enum(['one-side', 'symmetric', 'two-sided']), z.literal(1), z.literal(-1)]).optional(),
  angle2: FiniteNumberSchema.optional(),
  dir: Vec2Schema.optional(),
  fromObject: TerminationBoundarySchema.optional(),
  to: TerminationBoundarySchema.optional(),
  op: z.enum(['new', 'join', 'cut', 'intersect']).optional(),
  target: BodyRefSchema.optional(),
  made: MadeSchema.optional(),
});

const RailRevolveAxisSchema = z.union([
  z.object({
    origin: Dim2Schema,
    direction: z.union([z.enum(['x', 'y']), Vec2Schema]),
  }).strict(),
  z.object({
    origin: Dim3Schema,
    direction: Vec3Schema,
  }).strict(),
]);

export const RailRevolveNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('rail-revolve'),
  version: z.literal(1).optional(),
  profile: NonNegativeIntSchema,
  rail: NonNegativeIntSchema,
  axis: RailRevolveAxisSchema.optional(),
  scaleMode: z.enum(['radial-proportional', 'rigid-offset']).optional(),
  referenceRadius: DimSchema.optional(),
  capEnds: z.boolean().optional(),
  solid: z.boolean().optional(),
});

export const SweepNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sweep'),
  sketch: NonNegativeIntSchema,
  path: z.array(SweepStepSchema).min(1),
  spec: SweepPipeSpecRefSchema.optional(),
  parentBranch: z.object({
    sweepNode: NonNegativeIntSchema,
    stepIndex: NonNegativeIntSchema,
    branchId: z.string().min(1).optional(),
  }).strict().optional(),
});

export const LoftSectionSchema = z.union([
  z.object({ sketch: NonNegativeIntSchema, z: DimSchema }).strict(),
  z.object({ sketch: NonNegativeIntSchema, frame: DocPlaneSchema }).strict(),
  z.object({ sketch: NonNegativeIntSchema }).strict(),
]);

export const LoftNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('loft'),
  sections: z.array(LoftSectionSchema).min(2),
  smooth: z.boolean().optional(),
  closed: z.boolean().optional(),
});

export const TranslateNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('translate'),
  parent: BodyRefSchema,
  offset: Dim3Schema,
  made: MadeSchema.optional(),
});

export const RotateNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('rotate'),
  parent: BodyRefSchema,
  axis: AxisSchema,
  angle: FiniteNumberSchema,
  pivot: Dim3Schema.optional(),
  made: MadeSchema.optional(),
});

export const MirrorNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('mirror'),
  parent: BodyRefSchema,
  plane: MirrorPlaneSchema,
  keep: z.boolean().optional(),
  made: MadeSchema.optional(),
});

export const ScaleNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('scale'),
  parent: BodyRefSchema,
  factor: PositiveNumberSchema,
  pivot: Dim3Schema.optional(),
});

export const LinearPatternNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('linear-pattern'),
  parent: BodyRefSchema,
  axis: AxisSchema,
  spacing: DimSchema,
  count: PatternCountSchema,
  result: z.enum(['one', 'separate']).optional(),
});

export const CircularFeaturePatternNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('circular-feature-pattern'),
  parent: BodyRefSchema,
  source: BodyRefSchema.optional(),
  axis: AxisSchema,
  axisVector: Vec3Schema.optional(),
  pivot: Dim3Schema.optional(),
  count: PatternCountSchema,
  span: DimSchema.optional(),
  full: z.boolean().optional(),
});

export const CircularPatternNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('circular-pattern'),
  parent: BodyRefSchema,
  axis: AxisSchema,
  angle: FiniteNumberSchema,
  count: PatternCountSchema,
  span: FiniteNumberSchema.optional(),
  pivot: Dim3Schema.optional(),
  result: z.enum(['one', 'separate']).optional(),
});

export const CurveBodyPatternNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('curve-body-pattern'),
  parent: BodyRefSchema,
  path: z.unknown(),
  spacingMode: z.enum(['count', 'spacing', 'ratios']),
  count: z.number().int().min(1).max(64).optional(),
  spacing: DimSchema.optional(),
  ratios: z.array(FiniteNumberSchema).min(1).max(64).optional(),
  startOffset: DimSchema.optional(),
  endOffset: DimSchema.optional(),
  orientation: z.enum(['follow-tangent', 'keep-orientation', 'surface-normal']),
  bankDeg: FiniteNumberSchema.optional(),
  anchor: z.enum(['center', 'origin', 'relative']).optional(),
  result: z.enum(['one', 'separate']).optional(),
});

export const UnionNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('union'),
  left: BodyRefSchema,
  right: BodyRefSchema,
  made: MadeSchema.optional(),
  bossPattern: z.literal(true).optional(),
});

export const IntersectNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('intersect'),
  left: BodyRefSchema,
  right: BodyRefSchema,
});

export const DifferenceNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('difference'),
  parent: BodyRefSchema,
  tool: BodyRefSchema,
  keepTool: z.boolean().optional(),
  offset: DimSchema.optional(),
  offsetFaces: z.enum(['all', 'selected']).optional(),
  facesToOffset: z.array(z.string().min(1)).optional(),
  offsetEdges: z.enum(['sharp', 'round']).optional(),
  roundRadius: DimSchema.optional(),
  made: MadeSchema.optional(),
});

export const HoleNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('hole'),
  parent: BodyRefSchema,
  center: Dim2Schema,
  radius: DimSchema,
  axis: AxisSchema.optional(),
  side: z.enum(['min', 'max']).optional(),
  depth: DimSchema.optional(),
  counterbore: HoleCounterboreSchema.optional(),
  countersink: FiniteNumberSchema.optional(),
  countersinkAngle: FiniteNumberSchema.optional(),
  face: z.string().min(1).optional(),
  plane: DocPlaneSchema.optional(),
  planeRef: NonNegativeIntSchema.optional(),
  fromObject: TerminationBoundarySchema.optional(),
  to: z.union([z.literal('through'), TerminationBoundarySchema]).optional(),
  far: HoleFarSeatSchema.optional(),
});

export const BlindDrillHoleNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('blind-drill-hole'),
  parent: BodyRefSchema,
  center: Dim2Schema,
  radius: DimSchema,
  depth: DimSchema,
  face: z.string().min(1),
  pointAngle: FiniteNumberSchema.optional(),
});

export const FilletNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('fillet'),
  parent: BodyRefSchema,
  edges: z.array(z.string().min(1)).min(1),
  radius: DimSchema.optional(),
  edgeRadii: z.array(DimSchema).min(1).optional(),
  radii: FilletRadiiSchema.optional(),
  continuity: z.enum(['tangent', 'g1', 'curvature', 'g2']).optional(),
  corner: z.enum(['ball', 'g2']).optional(),
  cornerSolution: z.enum(['hollow', 'raised']).optional(),
  setback: DimSchema.optional(),
  section: FilletSectionSchema.optional(),
  keepTopEdge: z.boolean().optional(),
  rollOver: z.boolean().optional(),
  overflow: z.enum(['auto', 'none']).optional(),
}).refine(
  node => node.radius !== undefined || node.radii !== undefined || node.edgeRadii !== undefined,
  { message: 'Fillet requires radius, edgeRadii, or radii.' },
);

export const ChamferNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('chamfer'),
  parent: BodyRefSchema,
  edges: z.array(z.string().min(1)).min(1),
  distance: DimSchema,
  distance2: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  flip: z.boolean().optional(),
  overflow: z.enum(['auto', 'none']).optional(),
});

export const ShellNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('shell'),
  parent: BodyRefSchema,
  thickness: DimSchema,
  open: z.array(z.string().min(1)),
  join: z.enum(['sharp', 'arc']).optional(),
  floorThickness: PositiveNumberSchema.optional(),
  ceilingThickness: PositiveNumberSchema.optional(),
});

export const ShellCornerNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('shell-corner'),
  version: z.literal(1),
  parent: BodyRefSchema,
  thickness: DimSchema,
  open: z.array(z.string().min(1)),
  join: z.enum(['sharp', 'arc']),
  floorThickness: PositiveNumberSchema.optional(),
  ceilingThickness: PositiveNumberSchema.optional(),
});

export const ShellWallsNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('shell-walls'),
  version: z.literal(2).optional(),
  parent: BodyRefSchema,
  opening: z.string().min(1).nullable().optional(),
  secondOpening: z.string().min(1).optional(),
  thirdOpening: z.string().min(1).optional(),
  fourthOpening: z.string().min(1).optional(),
  open: z.array(z.string().min(1)).optional(),
  walls: z.record(z.string().min(1), PositiveNumberSchema),
  join: z.enum(['sharp', 'arc']).optional(),
});

export const DraftNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('draft'),
  parent: BodyRefSchema,
  faces: z.array(z.string().min(1)).min(1),
  angle: FiniteNumberSchema,
  pull: z.union([SignedAxisSchema, NonZeroVec3Schema]).optional(),
  neutral: DimSchema.optional(),
  hingeEdge: z.string().min(1).optional(),
});

export const SplitNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('split'),
  parent: BodyRefSchema,
  at: DimSchema,
  axis: AxisSchema,
  normal: Vec3Schema.optional(),
  outputSide: z.enum(['negative', 'positive']).optional(),
});

export const RibNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('rib'),
  parent: BodyRefSchema,
  min: Dim3Schema,
  max: Dim3Schema,
  from: Dim3Schema.optional(),
  to: Dim3Schema.optional(),
  thickness: DimSchema.optional(),
  height: DimSchema.optional(),
  normal: Vec3Schema.optional(),
});

export const RectangularReliefNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('rectangular-relief'),
  parent: BodyRefSchema,
  min: Dim2Schema,
  max: Dim2Schema,
  depth: DimSchema,
  mode: z.enum(['emboss', 'engrave']),
});

export const TextNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('text'),
  text: z.string(),
  font: FontSourceSchema,
  size: DimSchema,
  height: DimSchema,
  tolerance: FiniteNumberSchema,
  tracking: DimSchema.optional(),
  plane: DocPlaneSchema.optional(),
});

export const TextReliefNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('text-relief'),
  parent: BodyRefSchema,
  faces: z.tuple([z.string().min(1)]),
  text: z.string(),
  font: FontSourceSchema,
  size: DimSchema,
  at: Dim2Schema,
  depth: DimSchema,
  mode: z.enum(['emboss', 'engrave']),
  tolerance: FiniteNumberSchema,
  tracking: DimSchema.optional(),
});

export const ProfileReliefNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('profile-relief'),
  parent: BodyRefSchema,
  faces: z.tuple([z.string().min(1)]),
  sketches: z.array(NonNegativeIntSchema).min(1).max(64),
  depth: DimSchema,
  mode: z.enum(['emboss', 'engrave']),
  clearance: FiniteNumberSchema.nonnegative().optional(),
});

export const WeldBeadNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('weld-bead'),
  frame: NonNegativeIntSchema,
  on: z.union([
    z.object({ member: NonNegativeIntSchema, end: z.enum(['start', 'end']) }).strict(),
    z.object({ gusset: NonNegativeIntSchema }).strict(),
    z.object({ cap: NonNegativeIntSchema }).strict(),
  ]),
  leg: DimSchema,
  inner: z.boolean().optional(),
});

export const SurfaceEmbossTextSpecSchema = z.object({
  text: z.string().min(1),
  font: FontSourceSchema,
  size: DimSchema,
  at: Dim2Schema.optional(),
  tracking: DimSchema.optional(),
  tolerance: FiniteNumberSchema,
  plane: DocPlaneSchema.optional(),
}).strict();

export const SurfaceEmbossNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('surface-emboss'),
  parent: BodyRefSchema,
  faces: z.array(z.string().min(1)).max(64),
  sketch: NonNegativeIntSchema.optional(),
  sketches: z.array(NonNegativeIntSchema).min(1).optional(),
  text: SurfaceEmbossTextSpecSchema.optional(),
  mode: z.enum(['emboss', 'deboss', 'split-face']),
  depth: DimSchema.optional(),
  projection: z.enum(['along-direction', 'closest-point', 'wrap']).optional(),
  direction: Vec3Schema.optional(),
  tolerance: PositiveNumberSchema.optional(),
  tangentChain: z.boolean().optional(),
  offsetX: FiniteNumberSchema.optional(),
  offsetY: FiniteNumberSchema.optional(),
  rotationDeg: FiniteNumberSchema.optional(),
  name: z.string().min(1).optional(),
}).superRefine((node, ctx) => {
  if (node.projection !== 'wrap' && node.faces.length < 1) {
    ctx.addIssue({
      code: 'custom',
      path: ['faces'],
      message: 'faces must contain at least 1 face name unless projection is "wrap".',
    });
  }
});

export const OffsetPlaneRefSchema = z.object({
  body: BodyRefSchema,
  feature: z.string().min(1),
  face: z.string().min(1),
  normal: Vec3Schema,
  localAnchor: Vec3Schema,
  localSupport: FiniteNumberSchema,
}).strict();

export const OffsetFaceNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('offset-face'),
  parent: BodyRefSchema,
  faces: z.tuple([z.string().min(1)]),
  distance: FiniteNumberSchema.optional(),
  target: OffsetPlaneRefSchema.optional(),
}).refine(
  node => (node.distance !== undefined) !== (node.target !== undefined),
  'offset-face requires either distance or target, not both',
);

export const ReplaceFaceNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('replace-face'),
  parent: BodyRefSchema,
  faces: z.tuple([z.string().min(1)]),
  target: OffsetPlaneRefSchema.optional(),
  sheet: BodyRefSchema.optional(),
}).refine(
  node => (node.target !== undefined) !== (node.sheet !== undefined),
  'replace-face requires either target plane or sheet body, not both',
);

export const DeleteFaceNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('delete-face'),
  parent: BodyRefSchema,
  faces: z.tuple([z.string().min(1)]),
});

export const DefeatureNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('defeature'),
  parent: BodyRefSchema,
  removeHoles: z.union([z.boolean(), z.object({ maxDiameter: FiniteNumberSchema.optional() })]).optional(),
  removeFillets: z.union([z.boolean(), z.object({ maxRadius: FiniteNumberSchema.optional() })]).optional(),
  removeChamfers: z.union([z.boolean(), z.object({ maxWidth: FiniteNumberSchema.optional() })]).optional(),
  removePockets: z.union([z.boolean(), z.object({ maxDepth: FiniteNumberSchema.optional() })]).optional(),
  removeBosses: z.union([z.boolean(), z.object({ maxDiameter: FiniteNumberSchema.optional() })]).optional(),
  keepFaces: z.array(z.string().min(1)).optional(),
});
export const SplitLineNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('split-line'),
  parent: BodyRefSchema,
  faces: z.array(z.string().min(1)).min(1),
  mode: z.enum(['intersection', 'silhouette', 'projection']),
  planeAxis: z.enum(['x', 'y', 'z']).optional(),
  planeOffset: DimSchema.optional(),
  pullAxis: z.enum(['x', 'y', 'z']).optional(),
  sketch: z.number().int().nonnegative().optional(),
});

export const TransformFaceNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('transform-face'),
  parent: BodyRefSchema,
  faces: z.array(z.string().min(1)).min(1),
  mode: z.enum(['translate', 'rotate', 'normal-offset', 'resize-cylinder']),
  distance: DimSchema.optional(),
  offset: Dim3Schema.optional(),
  pivot: Dim3Schema.optional(),
  axis: z.union([Dim3Schema, AxisSchema]).optional(),
  angle: DimSchema.optional(),
  radius: DimSchema.optional(),
}).refine(
  node => node.mode === 'normal-offset'
    ? node.distance !== undefined && node.faces.length === 2
    : node.mode === 'resize-cylinder'
      ? node.radius !== undefined
      : node.mode === 'translate'
        ? node.offset !== undefined
        : (node.axis !== undefined && node.angle !== undefined),
  { message: 'Transform face needs a translation vector, a rotation axis and angle, two faces and a normal distance, or a positive cylinder radius.' },
);

export const DirectMoveEdgeNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('direct-move-edge'),
  parent: BodyRefSchema,
  edges: z.array(z.string().min(1)).min(1),
  mode: z.enum(['translate', 'slide', 'tilt', 'fillet', 'chamfer']),
  offset: Dim3Schema.optional(),
  distance: DimSchema.optional(),
  distance2: DimSchema.optional(),
  angle: DimSchema.optional(),
  radius: DimSchema.optional(),
  targetFace: z.string().min(1).optional(),
  along: Dim3Schema.optional(),
  pivot: Dim3Schema.optional(),
  axis: Dim3Schema.optional(),
  propagation: z.enum(['none', 'tangent-chain', 'face-loop']).optional(),
  autoReblend: z.boolean().optional(),
  shape: z.object({ kind: z.literal('g2'), tension: z.number().optional() }).optional(),
});

export const SheetBaseNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-base'),
  sketch: NonNegativeIntSchema,
  thickness: DimSchema,
  bendRadius: DimSchema,
  kFactor: FiniteNumberSchema.optional(),
  bendTable: z.unknown().optional(),
  reverse: z.boolean().optional(),
});

const PathSegmentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('line'), start: Dim2Schema, end: Dim2Schema.optional() }).strict(),
  z.object({
    kind: z.literal('arc'),
    start: Dim2Schema,
    end: Dim2Schema.optional(),
    center: Dim2Schema,
    direction: z.enum(['ccw', 'cw']),
  }).strict(),
]);

export const SheetFlangeNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-flange'),
  parent: BodyRefSchema,
  edges: z.tuple([z.string().min(1)]),
  length: DimSchema,
  angle: FiniteNumberSchema.optional(),
  angleDegrees: FiniteNumberSchema.optional(),
  bendRadius: DimSchema.optional(),
  measure: z.enum(['outer', 'inner', 'tangent']).optional(),
  position: z.enum(['material-inside', 'material-outside', 'bend-outside']).optional(),
  offsets: Dim2Schema.optional(),
  relief: z.unknown().optional(),
  cornerOverlap: z.enum(['butt', 'partial', 'full']).optional(),
  cornerGap: DimSchema.optional(),
  gap: DimSchema.optional(),
  overlapRatio: FiniteNumberSchema.optional(),
  flip: z.boolean().optional(),
});

export const SheetHemNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-hem'),
  parent: BodyRefSchema,
  edges: z.tuple([z.string().min(1)]),
  hemType: z.enum(['open', 'closed', 'teardrop', 'rolled']).optional(),
  length: DimSchema.optional(),
  gap: DimSchema.optional(),
  radius: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  offsets: Dim2Schema.optional(),
  flip: z.boolean().optional(),
});

export const SheetJogNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-jog'),
  parent: BodyRefSchema,
  edges: z.tuple([z.string().min(1)]),
  offset: DimSchema.optional(),
  length: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  bendRadius: DimSchema.optional(),
  offsets: Dim2Schema.optional(),
  flip: z.boolean().optional(),
});

export const SheetBendNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-bend'),
  parent: BodyRefSchema,
  edges: z.tuple([z.string().min(1)]),
  distance: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  bendRadius: DimSchema.optional(),
  offsets: Dim2Schema.optional(),
  flip: z.boolean().optional(),
});

export const SheetPathFlangeNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-path-flange'),
  parent: BodyRefSchema.optional(),
  edges: z.array(z.string().min(1)).min(1).optional(),
  sketch: NonNegativeIntSchema.optional(),
  segments: z.array(PathSegmentSchema).min(1).optional(),
  path: z.array(Dim2Schema).min(2).optional(),
  closed: z.boolean().optional(),
  plane: DocPlaneSchema.optional(),
  side: z.enum(['left', 'right']).optional(),
  direction: z.enum(['up', 'down']).optional(),
  width: DimSchema.optional(),
  height: DimSchema.optional(),
  length: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  angleDegrees: FiniteNumberSchema.optional(),
  thickness: DimSchema.optional(),
  bendRadius: DimSchema.optional(),
  kFactor: FiniteNumberSchema.optional(),
  bendTable: z.unknown().optional(),
  measure: z.enum(['outer', 'inner', 'tangent']).optional(),
  position: z.enum(['material-inside', 'material-outside', 'bend-outside']).optional(),
});

export const SheetBeadNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-bead'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  sketch: NonNegativeIntSchema.optional(),
  segments: z.array(PathSegmentSchema).min(1).optional(),
  path: z.array(Dim2Schema).min(2).optional(),
  closed: z.boolean().optional(),
  width: DimSchema,
  depth: DimSchema,
  draftAngle: FiniteNumberSchema.optional(),
  filletRadius: DimSchema.optional(),
  endCondition: z.enum(['rounded', 'lance', 'flat']).optional(),
  direction: z.enum(['up', 'down']).optional(),
});

export const SheetLouverNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-louver'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  length: DimSchema,
  width: DimSchema,
  height: DimSchema,
  count: NonNegativeIntSchema.optional(),
  spacing: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  direction: z.enum(['up', 'down']).optional(),
});

export const SheetExtrudedHoleNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-extruded-hole'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  innerDiameter: DimSchema,
  height: DimSchema,
  wallThickness: DimSchema.optional(),
  flare: DimSchema.optional(),
  count: NonNegativeIntSchema.optional(),
  spacing: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  direction: z.enum(['up', 'down']).optional(),
});

export const SheetBridgeLanceNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-bridge-lance'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  length: DimSchema,
  width: DimSchema,
  height: DimSchema,
  legAngle: FiniteNumberSchema.optional(),
  count: NonNegativeIntSchema.optional(),
  spacing: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  direction: z.enum(['up', 'down']).optional(),
});

export const SheetKnockoutNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-knockout'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  diameter: DimSchema,
  outerDiameter: DimSchema.optional(),
  kerfWidth: DimSchema.optional(),
  tabCount: NonNegativeIntSchema.optional(),
  tabWidth: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  depth: DimSchema.optional(),
});

export const SheetCardGuideNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-card-guide'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  style: z.enum(['lanced', 'embossed']).optional(),
  length: DimSchema,
  slotWidth: DimSchema,
  railHeight: DimSchema,
  railWidth: DimSchema.optional(),
  leadIn: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
});

export const SheetHalfShearNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-half-shear'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  shape: z.enum(['round', 'obround']).optional(),
  diameter: DimSchema,
  slotLength: DimSchema.optional(),
  depth: DimSchema,
  chamfer: DimSchema.optional(),
  recess: z.boolean().optional(),
  direction: z.enum(['up', 'down']).optional(),
  angle: FiniteNumberSchema.optional(),
});

export const SheetLanceTabNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-lance-tab'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  length: DimSchema,
  width: DimSchema,
  bendAngle: FiniteNumberSchema.optional(),
  holeDiameter: DimSchema.optional(),
  direction: z.enum(['up', 'down']).optional(),
  angle: FiniteNumberSchema.optional(),
});

export const SheetFlatCutNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-flat-cut'),
  parent: BodyRefSchema,
  shape: z.enum(['circle', 'rectangle', 'slot']),
  center: Dim2Schema,
  diameter: DimSchema.optional(),
  width: DimSchema.optional(),
  height: DimSchema.optional(),
  length: DimSchema.optional(),
  angleDeg: FiniteNumberSchema.optional(),
  fixedFace: z.string().min(1).optional(),
});

export const SheetDimpleNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-dimple'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  shape: z.enum(['round', 'rectangle', 'hex']).optional(),
  size: DimSchema,
  length: DimSchema.optional(),
  depth: DimSchema,
  draftAngle: FiniteNumberSchema.optional(),
  holeDiameter: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  direction: z.enum(['up', 'down']).optional(),
});

export const SheetConvertNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-convert'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  thickness: DimSchema.optional(),
  bendRadius: DimSchema,
  kFactor: FiniteNumberSchema.optional(),
  bendTable: z.unknown().optional(),
});

export const SheetGussetNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-gusset'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  width: DimSchema,
  leg1: DimSchema,
  leg2: DimSchema.optional(),
  profile: z.enum(['triangular', 'flat']).optional(),
  stamped: z.boolean().optional(),
  count: NonNegativeIntSchema.optional(),
  spacing: DimSchema.optional(),
  offset: DimSchema.optional(),
});

export const SheetLoftedFlangeNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-lofted-flange'),
  sketchA: NonNegativeIntSchema,
  sketchB: NonNegativeIntSchema,
  thickness: DimSchema,
  bendRadius: DimSchema,
  kFactor: FiniteNumberSchema.optional(),
  bendTable: z.unknown().optional(),
  forming: z.enum(['bent', 'formed']).optional(),
  facetsPerQuarter: NonNegativeIntSchema.optional(),
  side: z.enum(['outside', 'inside', 'midplane']).optional(),
  seamGap: DimSchema.optional(),
});

export const SheetPerforateNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('sheet-perforate'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  boundarySketch: NonNegativeIntSchema.optional(),
  sketch: NonNegativeIntSchema.optional(),
  profiles: z.array(z.array(PathSegmentSchema).min(1)).min(1).optional(),
  plane: DocPlaneSchema.optional(),
  pattern: z.enum(['hex', 'round', 'square', 'slotted']),
  holeSize: DimSchema,
  slotLength: DimSchema.optional(),
  pitch: DimSchema,
  pitchY: DimSchema.optional(),
  margin: DimSchema.optional(),
  bendMargin: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  angleDegrees: FiniteNumberSchema.optional(),
});

export const TabAndSlotNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('tab-and-slot'),
  plateA: BodyRefSchema,
  edges: z.tuple([z.string().min(1)]),
  plateB: BodyRefSchema,
  faces: z.tuple([z.string().min(1)]),
  length: DimSchema,
  height: DimSchema,
  count: z.number().int().min(1).optional(),
  pitch: DimSchema.optional(),
  edgeOffset: DimSchema.optional(),
  clearance: DimSchema.optional(),
  through: z.boolean().optional(),
  slotDepth: DimSchema.optional(),
});

export const FingerJointNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('finger-joint'),
  plateA: BodyRefSchema,
  plateB: BodyRefSchema,
  fingerCount: z.number().int().min(2).optional(),
  fingerWidth: DimSchema.optional(),
  clearance: DimSchema.optional(),
  startWithTab: z.boolean().optional(),
});

export const DogboneNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('dogbone'),
  parent: BodyRefSchema,
  edges: z.array(z.string().min(1)).optional(),
  faces: z.array(z.string().min(1)).optional(),
  bitDiameter: DimSchema,
  style: z.enum(['classic-dogbone', 't-bone', 'minimal']).optional(),
  flip: z.boolean().optional(),
});

export const SkeletonNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('skeleton'),
  points: z.array(Dim3Schema).min(2).max(1024),
  segments: z.array(z.tuple([NonNegativeIntSchema, NonNegativeIntSchema])).min(1),
  name: z.string().optional(),
  constraints: z.array(z.unknown()).optional(),
});

export const FrameMemberNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('frame-member'),
  section: MemberSectionSchema,
  start: Dim3Schema,
  end: Dim3Schema,
  anchor: FrameAnchorSchema.optional(),
  offset: Dim2Schema.optional(),
  roll: FiniteNumberSchema.optional(),
  up: NonZeroVec3Schema.optional(),
});

export const MountingBossNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('mounting-boss'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  outerDiameter: DimSchema,
  height: DimSchema,
  holeDiameter: DimSchema.optional(),
  holeDepth: DimSchema.optional(),
  draft: FiniteNumberSchema.optional(),
  ribCount: NonNegativeIntSchema.optional(),
  ribThickness: DimSchema.optional(),
  ribHeight: DimSchema.optional(),
  ribLength: DimSchema.optional(),
  ribAngle: FiniteNumberSchema.optional(),
});

export const LipGrooveNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('lip-groove'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  lipHeight: DimSchema,
  lipThickness: DimSchema,
  clearance: DimSchema.optional(),
  side: z.enum(['outer', 'inner']).optional(),
  mode: z.enum(['lip', 'groove']).optional(),
});

export const SnapFitNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('snap-fit'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  position: Dim2Schema,
  direction: FiniteNumberSchema.optional(),
  baseThickness: DimSchema,
  tipThickness: DimSchema,
  beamLength: DimSchema,
  width: DimSchema,
  hookUndercut: DimSchema,
  entryAngle: FiniteNumberSchema.optional(),
  retentionAngle: FiniteNumberSchema.optional(),
});

export const ConvertMeshToCadNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('convert-mesh-to-cad'),
  parent: BodyRefSchema,
  planarAngle: PositiveNumberSchema.max(45).optional(),
  smoothAngle: PositiveNumberSchema.max(179).optional(),
  residualTolerance: PositiveNumberSchema.optional(),
  keepUnrecognizedFacets: z.boolean().optional(),
});

export const FitMeshSectionNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('fit-mesh-section'),
  target: BodyRefSchema,
  plane: z.union([z.literal('xy'), z.literal('xz'), z.literal('yz'), DocPlaneSchema]).optional(),
  planeRef: NonNegativeIntSchema.optional(),
  offset: DimSchema.optional(),
  lineTolerance: PositiveNumberSchema.optional(),
  arcTolerance: PositiveNumberSchema.optional(),
  minCircleVertices: NonNegativeIntSchema.optional(),
});

export const PointCloudNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('point-cloud'),
  name: z.string().min(1),
  format: z.enum(['ply', 'xyz', 'pts', 'e57']),
  unit: z.string().min(1),
  pointCount: NonNegativeIntSchema,
  bounds: z.object({ min: Vec3Schema, max: Vec3Schema }).strict(),
}).passthrough();

export const VentNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('vent'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  sketch: NonNegativeIntSchema.optional(),
  boundary: z.enum(['rectangle', 'circle']).optional(),
  center: Dim2Schema.optional(),
  width: DimSchema.optional(),
  height: DimSchema.optional(),
  pattern: z.enum(['linear', 'honeycomb', 'radial', 'grid']),
  rimWidth: DimSchema.optional(),
  sparWidth: DimSchema,
  slotWidth: DimSchema,
  depth: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  spokeCount: NonNegativeIntSchema.optional(),
});

export const WebNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('web'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  pattern: z.enum(['grid', 'cross', 'diagonal', 'radial']),
  rows: NonNegativeIntSchema.optional(),
  columns: NonNegativeIntSchema.optional(),
  spokeCount: NonNegativeIntSchema.optional(),
  ribThickness: DimSchema,
  height: DimSchema,
  draft: FiniteNumberSchema.optional(),
  margin: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
});

export const PlasticRestNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('plastic-rest'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  shape: z.enum(['rectangle', 'stadium', 'circle']).optional(),
  mode: z.enum(['raised', 'recessed', 'stepped']).optional(),
  width: DimSchema,
  length: DimSchema.optional(),
  height: DimSchema,
  cornerRadius: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  draft: FiniteNumberSchema.optional(),
  rimWidth: DimSchema.optional(),
  recessDepth: DimSchema.optional(),
});

export const LivingHingeNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('living-hinge'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  pattern: z.enum(['staggered', 'straight', 'lattice']).optional(),
  hingeLength: DimSchema,
  hingeWidth: DimSchema,
  slitWidth: DimSchema,
  slitPitch: DimSchema,
  bridgeWidth: DimSchema,
  depth: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
});

export const SnapGrooveNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('snap-groove'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  style: z.enum(['pocket', 'window', 'loop']).optional(),
  width: DimSchema,
  height: DimSchema,
  depth: DimSchema.optional(),
  wallThickness: DimSchema.optional(),
  leadIn: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
});

export const KeyholeSlotNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('keyhole-slot'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  style: z.enum(['through', 'stepped']).optional(),
  headDiameter: DimSchema,
  neckWidth: DimSchema,
  slotLength: DimSchema,
  depth: DimSchema.optional(),
  ledgeThickness: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
});

export const CaptiveNutSlotNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('captive-nut-slot'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  entry: z.enum(['top', 'side']).optional(),
  acrossFlats: DimSchema,
  nutDepth: DimSchema,
  boltDiameter: DimSchema.optional(),
  seatDepth: DimSchema.optional(),
  slotLength: DimSchema.optional(),
  depth: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
});

export const PanelCutoutNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('panel-cutout'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  style: z.enum(['double-d', 'd-flat', 'keyed']).optional(),
  diameter: DimSchema,
  flatSpan: DimSchema.optional(),
  keyWidth: DimSchema.optional(),
  keyDepth: DimSchema.optional(),
  mountHoleDiameter: DimSchema.optional(),
  mountHoleSpacing: DimSchema.optional(),
  depth: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
});

export const CableGrommetNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('cable-grommet'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  style: z.enum(['round', 'slot', 'twin']).optional(),
  boreDiameter: DimSchema,
  span: DimSchema.optional(),
  flangeDiameter: DimSchema.optional(),
  flangeDepth: DimSchema.optional(),
  collarHeight: DimSchema.optional(),
  collarWall: DimSchema.optional(),
  depth: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
});

export const FrameBasePlateNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('frame-base-plate'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  width: DimSchema,
  length: DimSchema,
  thickness: DimSchema,
  cornerRadius: DimSchema.optional(),
  boltPattern: z.enum(['4-bolt', '2-bolt', 'none']).optional(),
  boltHoleDiameter: DimSchema.optional(),
  boltMargin: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  join: z.boolean().optional(),
});

export const FrameLugNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('frame-lug'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  style: z.enum(['single', 'clevis']).optional(),
  width: DimSchema,
  height: DimSchema,
  thickness: DimSchema,
  holeDiameter: DimSchema,
  clevisGap: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  join: z.boolean().optional(),
});

export const FrameClampNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('frame-clamp'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  style: z.enum(['u-strap', 'p-clip']).optional(),
  tubeDiameter: DimSchema,
  bandWidth: DimSchema,
  thickness: DimSchema,
  earLength: DimSchema,
  boltHoleDiameter: DimSchema.optional(),
  standoff: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  join: z.boolean().optional(),
});

export const FrameSpliceNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('frame-splice'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  center: Dim2Schema,
  length: DimSchema,
  width: DimSchema,
  thickness: DimSchema,
  chamfer: DimSchema.optional(),
  boltDiameter: DimSchema,
  boltsPerSide: z.number().int().min(1).max(4).optional(),
  boltRows: z.union([z.literal(1), z.literal(2)]).optional(),
  seamSpan: DimSchema.optional(),
  boltPitch: DimSchema.optional(),
  rowGauge: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  join: z.boolean().optional(),
});

export const PipeFlangeNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('pipe-flange'),
  style: z.enum(['slip-on', 'weld-neck', 'blind']).optional(),
  outerDiameter: DimSchema,
  flangeThickness: DimSchema,
  boreDiameter: DimSchema.optional(),
  boltCircleDiameter: DimSchema,
  boltCount: z.number().int().min(3).max(16).optional(),
  boltHoleDiameter: DimSchema,
  raisedFaceDiameter: DimSchema.optional(),
  raisedFaceHeight: DimSchema.optional(),
  hubDiameter: DimSchema.optional(),
  hubHeight: DimSchema.optional(),
  neckDiameter: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});

export const LobedKnobNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('lobed-knob'),
  outerDiameter: DimSchema,
  gripHeight: DimSchema,
  lobeCount: z.number().int().min(3).max(8).optional(),
  scallopRadius: DimSchema.optional(),
  scallopDepth: DimSchema.optional(),
  hubDiameter: DimSchema.optional(),
  hubHeight: DimSchema.optional(),
  boreDiameter: DimSchema.optional(),
  boreDepth: DimSchema.optional(),
  pocketSide: z.enum(['top', 'bottom', 'none']).optional(),
  hexAcrossFlats: DimSchema.optional(),
  hexDepth: DimSchema.optional(),
  topChamfer: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});

export const RatchetWheelNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('ratchet-wheel'),
  outerDiameter: DimSchema,
  toothCount: z.number().int().min(6).max(60).optional(),
  toothDepth: DimSchema,
  thickness: DimSchema,
  tipLand: DimSchema.optional(),
  rakeAngle: FiniteNumberSchema.optional(),
  hand: z.enum(['ccw', 'cw']).optional(),
  hubDiameter: DimSchema.optional(),
  hubHeight: DimSchema.optional(),
  boreDiameter: DimSchema.optional(),
  keywayWidth: DimSchema.optional(),
  keywayDepth: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
})

export const GenevaWheelNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('geneva-wheel'),
  slotCount: z.number().int().min(3).max(12),
  centerDistance: DimSchema,
  pinDiameter: DimSchema,
  slotClearance: DimSchema.optional(),
  thickness: DimSchema,
  lockingRadius: DimSchema.optional(),
  hubDiameter: DimSchema.optional(),
  hubHeight: DimSchema.optional(),
  boreDiameter: DimSchema.optional(),
  keywayWidth: DimSchema.optional(),
  keywayDepth: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});

export const HandwheelNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('handwheel'),
  outerDiameter: DimSchema,
  rimDiameter: DimSchema.optional(),
  spokeCount: z.number().int().min(2).max(6).optional(),
  spokeWidth: DimSchema.optional(),
  spokeThickness: DimSchema.optional(),
  hubDiameter: DimSchema.optional(),
  hubHeight: DimSchema.optional(),
  boreDiameter: DimSchema.optional(),
  keywayWidth: DimSchema.optional(),
  keywayDepth: DimSchema.optional(),
  handleHeight: DimSchema.optional(),
  handleDiameter: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});

export const EyeBoltNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('eye-bolt'),
  style: z.enum(['bolt', 'nut']).optional(),
  eyeInnerDiameter: DimSchema,
  ringDiameter: DimSchema,
  shoulderDiameter: DimSchema,
  shoulderHeight: DimSchema,
  shankDiameter: DimSchema.optional(),
  shankLength: DimSchema.optional(),
  boreDiameter: DimSchema.optional(),
  boreDepth: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});

export const ShaftCollarNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('shaft-collar'),
  style: z.enum(['set-screw', 'split-clamp']).optional(),
  boreDiameter: DimSchema,
  outerDiameter: DimSchema,
  width: DimSchema,
  chamfer: DimSchema.optional(),
  screwDiameter: DimSchema.optional(),
  screwCount: z.number().int().min(1).max(2).optional(),
  slitWidth: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});

export const BellcrankNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('bellcrank'),
  armAngle: FiniteNumberSchema.optional(),
  arm1Length: DimSchema,
  arm2Length: DimSchema,
  thickness: DimSchema,
  pivotOuterDiameter: DimSchema.optional(),
  pivotBoreDiameter: DimSchema.optional(),
  endOuterDiameter: DimSchema.optional(),
  endBoreDiameter: DimSchema.optional(),
  hubHeight: DimSchema.optional(),
  slotLength: DimSchema.optional(),
  slotWidth: DimSchema.optional(),
  keywayWidth: DimSchema.optional(),
  keywayDepth: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});

export const TSlotNutNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('t-slot-nut'),
  style: z.enum(['din-508', 'extrusion']).optional(),
  flangeWidth: DimSchema,
  flangeThickness: DimSchema,
  neckWidth: DimSchema,
  neckHeight: DimSchema,
  length: DimSchema,
  boreDiameter: DimSchema.optional(),
  boreDepth: DimSchema.optional(),
  neckBevel: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});

export const ClevisForkNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('clevis-fork'),
  forkLength: DimSchema,
  forkWidth: DimSchema,
  forkHeight: DimSchema,
  slotWidth: DimSchema,
  slotDepth: DimSchema,
  pinBoreDiameter: DimSchema.optional(),
  shankDiameter: DimSchema.optional(),
  shankLength: DimSchema.optional(),
  rodBoreDiameter: DimSchema.optional(),
  rodBoreDepth: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});

export const TurnbuckleNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('turnbuckle'),
  style: z.enum(['open-body', 'hex-body']).optional(),
  bodyLength: DimSchema,
  bodyWidth: DimSchema,
  bodyHeight: DimSchema.optional(),
  windowLength: DimSchema.optional(),
  windowWidth: DimSchema.optional(),
  bossDiameter: DimSchema.optional(),
  bossLength: DimSchema.optional(),
  boreDiameter: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});

export const JawCouplingNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('jaw-coupling'),
  outerDiameter: DimSchema,
  hubLength: DimSchema,
  jawHeight: DimSchema,
  jawCount: z.number().int().min(2).max(6).optional(),
  jawInnerDiameter: DimSchema.optional(),
  jawFillRatio: FiniteNumberSchema.optional(),
  boreDiameter: DimSchema.optional(),
  keywayWidth: DimSchema.optional(),
  keywayDepth: DimSchema.optional(),
  setScrewDiameter: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});

export const PillowBlockNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('pillow-block'),
  boreDiameter: DimSchema,
  housingOuterDiameter: DimSchema,
  centerHeight: DimSchema,
  housingWidth: DimSchema,
  baseLength: DimSchema,
  baseWidth: DimSchema,
  baseThickness: DimSchema,
  boltSpacing: DimSchema.optional(),
  boltHoleDiameter: DimSchema.optional(),
  boltSlotLength: DimSchema.optional(),
  greaseBossHeight: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});

export const FrameCornerBracketNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('frame-corner-bracket'),
  gussetStyle: z.enum(['twin-side', 'center', 'none']).optional(),
  legLength: DimSchema,
  legHeight: DimSchema,
  width: DimSchema,
  wallThickness: DimSchema,
  gussetThickness: DimSchema.optional(),
  boltDiameter: DimSchema.optional(),
  slotLength: DimSchema.optional(),
  holesPerLeg: z.union([z.literal(1), z.literal(2)]).optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});

export const WingNutNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('wing-nut'),
  boreDiameter: DimSchema.optional(),
  boreDepth: DimSchema.optional(),
  hubDiameter: DimSchema,
  hubHeight: DimSchema,
  flangeDiameter: DimSchema.optional(),
  flangeHeight: DimSchema.optional(),
  wingSpan: DimSchema,
  wingHeight: DimSchema,
  wingThickness: DimSchema,
  wingTipRadius: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});
export const RodEndNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('rod-end'),
  shankStyle: z.enum(['male', 'female']).optional(),
  boreDiameter: DimSchema,
  ballWidth: DimSchema,
  headDiameter: DimSchema,
  headThickness: DimSchema,
  centerToEnd: DimSchema,
  shankDiameter: DimSchema,
  shankBoreDiameter: DimSchema.optional(),
  shankBoreDepth: DimSchema.optional(),
  wrenchFlat: DimSchema.optional(),
  center: Dim2Schema.optional(),
  from: DimSchema.optional(),
  rotation: FiniteNumberSchema.optional(),
});

export const BaseFeatureNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('base-feature'),
  name: z.string(),
  brep: z.object({
    format: z.literal('barocss-brep'),
    version: z.literal(0),
    lengthUnit: z.literal('mm'),
    source: z.object({ family: z.string(), id: z.string() }),
    bodies: z.array(z.unknown()).min(1),
    shells: z.array(z.unknown()).min(1),
    faces: z.array(z.unknown()).min(1),
    loops: z.array(z.unknown()),
    coedges: z.array(z.unknown()),
    edges: z.array(z.unknown()),
    vertices: z.array(z.unknown()),
  }).passthrough(),
  units: z.literal('mm').optional(),
});

export const CellGridNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('cell-grid'),
  parent: BodyRefSchema,
  face: z.string().min(1),
  mode: z.enum(['raised', 'cut']),
  cellShape: z.enum(['diamond', 'hex', 'square', 'circle', 'sketch']),
  cellSketch: NonNegativeIntSchema.optional(),
  pitch: DimSchema.optional(),
  pitchX: DimSchema.optional(),
  pitchY: DimSchema.optional(),
  cellSize: DimSchema.optional(),
  wallWidth: DimSchema.optional(),
  ribWidth: DimSchema.optional(),
  web: DimSchema.optional(),
  stagger: FiniteNumberSchema.optional(),
  cellAngle: FiniteNumberSchema.optional(),
  flip: z.boolean().optional(),
  cellOrigin: Dim2Schema.optional(),
  clip: z.enum(['whole', 'free']).optional(),
  minClippedAreaRatio: FiniteNumberSchema.optional(),
  depth: DimSchema.optional(),
  through: z.boolean().optional(),
  draft: FiniteNumberSchema.optional(),
  margin: DimSchema.optional(),
  angle: FiniteNumberSchema.optional(),
  sketch: NonNegativeIntSchema.optional(),
  boundary: z.enum(['rectangle', 'circle']).optional(),
  center: Dim2Schema.optional(),
  width: DimSchema.optional(),
  height: DimSchema.optional(),
  maxCells: NonNegativeIntSchema.optional(),
});

/** Discriminated union of core non-sketch parametric feature node schemas (O(1) dispatch & fast TS inference). */
export const NonSketchFeatureNodeSchema = z.discriminatedUnion('kind', [
  BaseFeatureNodeSchema,
  ExtrudeNodeSchema,
  ThinExtrudeNodeSchema,
  RevolveNodeSchema,
  RailRevolveNodeSchema,
  SweepNodeSchema,
  LoftNodeSchema,
  TranslateNodeSchema,
  RotateNodeSchema,
  MirrorNodeSchema,
  ScaleNodeSchema,
  LinearPatternNodeSchema,
  CircularFeaturePatternNodeSchema,
  CircularPatternNodeSchema,
  CurveBodyPatternNodeSchema,
  UnionNodeSchema,
  IntersectNodeSchema,
  DifferenceNodeSchema,
  HoleNodeSchema,
  BlindDrillHoleNodeSchema,
  FilletNodeSchema,
  ChamferNodeSchema,
  ShellNodeSchema,
  ShellCornerNodeSchema,
  ShellWallsNodeSchema,
  DraftNodeSchema,
  SplitNodeSchema,
  RibNodeSchema,
  RectangularReliefNodeSchema,
  MountingBossNodeSchema,
  LipGrooveNodeSchema,
  SnapFitNodeSchema,
  VentNodeSchema,
  WebNodeSchema,
  PlasticRestNodeSchema,
  LivingHingeNodeSchema,
  SnapGrooveNodeSchema,
  KeyholeSlotNodeSchema,
  CaptiveNutSlotNodeSchema,
  PanelCutoutNodeSchema,
  CableGrommetNodeSchema,
  CellGridNodeSchema,
  TextNodeSchema,
  TextReliefNodeSchema,
  ProfileReliefNodeSchema,
  WeldBeadNodeSchema,
  FrameBasePlateNodeSchema,
  FrameLugNodeSchema,
  FrameClampNodeSchema,
  FrameSpliceNodeSchema,
  PipeFlangeNodeSchema,
  LobedKnobNodeSchema,
  RatchetWheelNodeSchema,
  GenevaWheelNodeSchema,
  HandwheelNodeSchema,
  EyeBoltNodeSchema,
  ShaftCollarNodeSchema,
  BellcrankNodeSchema,
  TSlotNutNodeSchema,
  ClevisForkNodeSchema,
  TurnbuckleNodeSchema,
  JawCouplingNodeSchema,
  PillowBlockNodeSchema,
  FrameCornerBracketNodeSchema,
  WingNutNodeSchema,
  RodEndNodeSchema,
  ReplaceFaceNodeSchema,
  DeleteFaceNodeSchema,
  DefeatureNodeSchema,
  SplitLineNodeSchema,
  TransformFaceNodeSchema,
  DirectMoveEdgeNodeSchema,
  SheetBaseNodeSchema,
  SheetFlangeNodeSchema,
  SheetHemNodeSchema,
  SheetJogNodeSchema,
  SheetBendNodeSchema,
  SheetPathFlangeNodeSchema,
  SheetBeadNodeSchema,
  SheetLouverNodeSchema,
  SheetBridgeLanceNodeSchema,
  SheetExtrudedHoleNodeSchema,
  SheetKnockoutNodeSchema,
  SheetCardGuideNodeSchema,
  SheetHalfShearNodeSchema,
  SheetLanceTabNodeSchema,
  SheetFlatCutNodeSchema,
  SheetDimpleNodeSchema,
  SheetConvertNodeSchema,
  SheetGussetNodeSchema,
  SheetLoftedFlangeNodeSchema,
  SheetPerforateNodeSchema,
  TabAndSlotNodeSchema,
  FingerJointNodeSchema,
  DogboneNodeSchema,
  SkeletonNodeSchema,
  FrameMemberNodeSchema,
  ConvertMeshToCadNodeSchema,
  FitMeshSectionNodeSchema,
  PointCloudNodeSchema,
]);

const RawNurbsCurveSchema = z.object({
  degree: z.number().int().min(1).max(5),
  knots: z.array(FiniteNumberSchema).min(4),
  controlPoints: z.array(Vec3Schema).min(2).max(64),
  weights: z.array(PositiveNumberSchema).min(2).max(64),
}).strict();

export const PlaneAlongPathSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('curve'), curve: RawNurbsCurveSchema }).strict(),
  z.object({ kind: z.literal('direct'), objectId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('sketch'), sketch: NonNegativeIntSchema, segment: NonNegativeIntSchema.optional() }).strict(),
  z.object({ kind: z.literal('skeleton'), skeleton: NonNegativeIntSchema, segment: NonNegativeIntSchema.optional() }).strict(),
  z.object({ kind: z.literal('edge'), parent: BodyRefSchema, edge: z.string().min(1) }).strict(),
]);

export const PlaneAlongPathNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('plane-along-path'),
  name: z.string().optional(),
  source: PlaneAlongPathSourceSchema,
  t: FiniteNumberSchema.min(0).max(1).optional(),
  distanceMm: DimSchema.optional(),
  fromEnd: z.boolean().optional(),
  flip: z.boolean().optional(),
}).refine(
  node => (node.t !== undefined) !== (node.distanceMm !== undefined),
  'plane-along-path requires either t or distanceMm, not both',
);

export const CurvedFaceSourceSchema = z.object({
  parent: BodyRefSchema,
  faces: z.array(z.string().min(1)).min(1),
}).strict();

export const PlanarFaceOrPlaneSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('face'), parent: BodyRefSchema, faces: z.array(z.string().min(1)).min(1) }).strict(),
  z.object({ kind: z.literal('plane'), plane: DocPlaneSchema }).strict(),
  z.object({ kind: z.literal('plane-ref'), planeRef: NonNegativeIntSchema }).strict(),
]);

export const PlaneAxisSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('datum'), axis: AxisSchema }).strict(),
  z.object({ kind: z.literal('edge'), parent: BodyRefSchema, edge: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('sketch'), sketch: NonNegativeIntSchema, segment: NonNegativeIntSchema }).strict(),
  z.object({ kind: z.literal('skeleton'), skeleton: NonNegativeIntSchema, segment: NonNegativeIntSchema }).strict(),
  z.object({ kind: z.literal('line'), origin: Dim3Schema, direction: Dim3Schema }).strict(),
]);

export const PlanePointSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('point'), point: Dim3Schema }).strict(),
  z.object({ kind: z.literal('vertex'), parent: BodyRefSchema, vertex: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('edge-end'), parent: BodyRefSchema, edge: z.string().min(1), end: z.enum(['start', 'end', 'mid']).optional() }).strict(),
  z.object({ kind: z.literal('sketch-point'), sketch: NonNegativeIntSchema, point: NonNegativeIntSchema }).strict(),
  z.object({ kind: z.literal('skeleton-point'), skeleton: NonNegativeIntSchema, point: NonNegativeIntSchema }).strict(),
]);

export const TangentPlaneNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('tangent-plane'),
  name: z.string().optional(),
  source: CurvedFaceSourceSchema,
  angleDeg: DimSchema.optional(),
  elevationDeg: DimSchema.optional(),
  referencePoint: PlanePointSourceSchema.optional(),
  parallelPlane: PlanarFaceOrPlaneSourceSchema.optional(),
  flip: z.boolean().optional(),
});

export const PlaneAtAngleNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('plane-at-angle'),
  name: z.string().optional(),
  axis: PlaneAxisSourceSchema,
  angleDeg: DimSchema,
  referencePlane: PlanarFaceOrPlaneSourceSchema.optional(),
  flip: z.boolean().optional(),
});

export const ThreePointPlaneNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('three-point-plane'),
  name: z.string().optional(),
  points: z.tuple([PlanePointSourceSchema, PlanePointSourceSchema, PlanePointSourceSchema]),
  flip: z.boolean().optional(),
});

export const MidplaneNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('midplane'),
  name: z.string().optional(),
  a: PlanarFaceOrPlaneSourceSchema,
  b: PlanarFaceOrPlaneSourceSchema,
  alternate: z.boolean().optional(),
  flip: z.boolean().optional(),
});

export const OffsetPlaneNodeSchema = NodeExtrasSchema.extend({
  kind: z.literal('offset-plane'),
  name: z.string().optional(),
  source: PlanarFaceOrPlaneSourceSchema,
  offset: DimSchema,
  flip: z.boolean().optional(),
});

/** Union of all core parametric feature node schemas. */
export const CoreModelNodeSchema = z.union([
  SketchNodeSchema,
  OffsetFaceNodeSchema,
  SurfaceEmbossNodeSchema,
  PlaneAlongPathNodeSchema,
  TangentPlaneNodeSchema,
  PlaneAtAngleNodeSchema,
  ThreePointPlaneNodeSchema,
  MidplaneNodeSchema,
  OffsetPlaneNodeSchema,
  NonSketchFeatureNodeSchema,
]);

/** Minimal structural validation for a StudioDoc envelope (schema v3 or v4). */
export const StudioDocEnvelopeSchema = z.object({
  format: z.literal('barocss-cad-model'),
  schema: z.union([z.literal(3), z.literal(4)]),
  units: z.literal('mm'),
  nextId: NonNegativeIntSchema.optional(),
  parameters: z.record(z.string(), FiniteNumberSchema),
  nodes: z.array(z.object({ kind: z.string().min(1) }).passthrough()),
  outputs: z.record(z.string(), BodyRefSchema),
}).passthrough();

export type CoreModelNode = z.infer<typeof CoreModelNodeSchema>;
export type StudioDocEnvelope = z.infer<typeof StudioDocEnvelopeSchema>;

/** Parse an unknown value against `CoreModelNodeSchema`, throwing a ZodError on mismatch. */
export function parseCoreModelNode(input: unknown): CoreModelNode {
  return CoreModelNodeSchema.parse(input);
}

/** Safely validate an unknown value against `CoreModelNodeSchema`. */
export function safeParseCoreModelNode(input: unknown) {
  return CoreModelNodeSchema.safeParse(input);
}
