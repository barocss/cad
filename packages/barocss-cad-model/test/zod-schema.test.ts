import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AddFeaturesInputSchema,
  BodyRefSchema,
  CommandHistoryInputSchema,
  CORE_TOOL_SCHEMAS,
  coreToolJsonSchemas,
  CoreModelNodeSchema,
  dimWithParametersSchema,
  DocPlaneSchema,
  EditFeatureInputSchema,
  FilletSectionSchema,
  FrameSectionRowSchema,
  parseCoreModelNode,
  safeParseCoreModelNode,
  SetParametersInputSchema,
  StudioDocEnvelopeSchema,
  toJsonSchema,
} from '../src/schema';
import { starterDoc } from '../src/doc/graph';

test('Zod primitive schemas validate Dim, BodyRef, DocPlane, FilletSection, and FrameSectionRow', () => {
  const dim = dimWithParametersSchema({ width: 64, wall: 3 });
  assert.equal(dim.safeParse(12.5).success, true);
  assert.equal(dim.safeParse({ parameter: 'width' }).success, true);
  assert.equal(dim.safeParse({ parameter: 'missing' }).success, false);
  assert.equal(dim.safeParse(Number.NaN).success, false);
  assert.equal(dim.safeParse({ parameter: 'width', extra: 1 }).success, false);

  assert.equal(BodyRefSchema.safeParse({ node: 1, side: 'solid' }).success, true);
  assert.equal(BodyRefSchema.safeParse({ node: 0, side: 'part2' }).success, true);
  assert.equal(BodyRefSchema.safeParse({ node: -1, side: 'solid' }).success, false);
  assert.equal(BodyRefSchema.safeParse({ node: 1, side: 'bogus' }).success, false);

  assert.equal(DocPlaneSchema.safeParse({ origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }).success, true);
  assert.equal(DocPlaneSchema.safeParse({ origin: [0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }).success, false);

  assert.equal(FilletSectionSchema.safeParse({ kind: 'conic', rho: 0.5 }).success, true);
  assert.equal(FilletSectionSchema.safeParse({ kind: 'conic', rho: 1 }).success, false);
  assert.equal(FilletSectionSchema.safeParse({ kind: 'g2', tension: 0.25 }).success, true);
  assert.equal(FilletSectionSchema.safeParse({ kind: 'g2' }).success, true);

  assert.equal(FrameSectionRowSchema.safeParse({
    id: 'rhs-40',
    section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 6 },
    source: 'EN 10219',
  }).success, true);
  assert.equal(FrameSectionRowSchema.safeParse({
    id: 'rhs-40',
    section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 6 },
  }).success, false, 'requires source or estimate: true');
});

test('CoreModelNodeSchema and StudioDocEnvelopeSchema validate starterDoc and core CAD features', () => {
  const doc = starterDoc();
  assert.equal(StudioDocEnvelopeSchema.safeParse(doc).success, true);
  for (const node of doc.nodes) {
    const parsed = safeParseCoreModelNode(node);
    assert.equal(parsed.success, true, `starterDoc node ${node.kind} should parse cleanly`);
  }

  const extrude = parseCoreModelNode({ kind: 'extrude', sketch: 0, height: { parameter: 'h' }, draft: 2 });
  assert.equal(extrude.kind, 'extrude');

  const fillet = parseCoreModelNode({
    kind: 'fillet',
    parent: { node: 1, side: 'solid' },
    edges: ['n1.top|n1.side0'],
    radius: 2,
    section: { kind: 'conic', rho: 0.5 },
  });
  assert.equal(fillet.kind, 'fillet');

  // Invalid offset-face (both distance and target) is rejected.
  const badOffset = safeParseCoreModelNode({
    kind: 'offset-face',
    parent: { node: 1, side: 'solid' },
    faces: ['n1.top'],
    distance: 4,
    target: {
      body: { node: 1, side: 'solid' },
      feature: 'n1',
      face: 'n1.top',
      normal: [0, 0, 1],
      localAnchor: [0, 0, 8],
      localSupport: 8,
    },
  });
  assert.equal(badOffset.success, false);

  // Unknown feature kind is rejected.
  assert.equal(CoreModelNodeSchema.safeParse({ kind: 'unknown-feature' }).success, false);
});

test('Tool I/O Zod schemas validate inputs and auto-generate standard JSON Schema', () => {
  const validAdd = AddFeaturesInputSchema.safeParse({
    features: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30] },
      { kind: 'extrude', sketch: 0, height: 10 },
    ],
    label: 'Create base block',
  });
  assert.equal(validAdd.success, true);
  assert.equal(AddFeaturesInputSchema.safeParse({ features: [] }).success, false);

  assert.equal(EditFeatureInputSchema.safeParse({
    index: 1,
    feature: { kind: 'extrude', sketch: 0, height: 15 },
  }).success, true);

  assert.equal(SetParametersInputSchema.safeParse({ set: { width: 80 } }).success, true);
  assert.equal(SetParametersInputSchema.safeParse({}).success, false);

  const undoCmd = CommandHistoryInputSchema.parse({ action: 'undo' });
  assert.deepEqual(undoCmd, { action: 'undo', steps: 1 });

  // Automatic JSON Schema generation (draft-2020-12 and stripped MCP mode).
  const fullJson = toJsonSchema(SetParametersInputSchema);
  assert.equal(fullJson.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(fullJson.type, 'object');
  assert.equal(fullJson.additionalProperties, false);
  const props = fullJson.properties as Record<string, unknown>;
  assert.ok('set' in props && 'remove' in props);

  const mcpSchemas = coreToolJsonSchemas({ stripSchemaHeader: true });
  for (const toolName of Object.keys(CORE_TOOL_SCHEMAS) as (keyof typeof CORE_TOOL_SCHEMAS)[]) {
    const descriptor = mcpSchemas[toolName];
    assert.ok(descriptor.inputSchema && typeof descriptor.inputSchema === 'object');
    assert.equal('$schema' in descriptor.inputSchema, false, `${toolName} strips $schema for MCP`);
  }
});
