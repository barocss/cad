import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
import { MEMBER_SECTIONS, ON_PLANE, PROFILE, SPECS } from '../src/doc/featureSpecs';
import { NODE_EXTRA_FIELDS, type ModelNode } from '../src/doc/nodeTypes';
import { checkNode } from '../src/chat/features';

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

test('Permanent CI gate (#5410): FEATURE_SPECS stays in 1:1 mechanical parity with CoreModelNodeSchema, migrate KINDS, and checkNode', () => {
  const extra = new Set<string>([...NODE_EXTRA_FIELDS, 'kind']);
  const fileOrSketchKinds = new Set(['sketch', 'import', 'mesh', 'point-cloud']);

  type ZodLike = {
    shape?: Record<string, ZodLike>;
    options?: ZodLike[];
    value?: unknown;
    _def?: { type?: string; options?: ZodLike[]; schema?: ZodLike; in?: ZodLike; innerType?: ZodLike; value?: unknown; entries?: Record<string, unknown> };
    def?: { type?: string; options?: ZodLike[]; in?: ZodLike; innerType?: ZodLike; values?: unknown[]; entries?: Record<string, unknown> };
  };

  const collectObjects = (s: ZodLike | undefined, out: ZodLike[] = []): ZodLike[] => {
    if (!s) return out;
    const t = s._def?.type ?? s.def?.type;
    if (t === 'object') { out.push(s); return out; }
    if (t === 'union' || t === 'discriminatedUnion') {
      for (const o of (s.options ?? s._def?.options ?? s.def?.options ?? [])) collectObjects(o, out);
    } else if (t === 'effects' || t === 'pipe') {
      collectObjects(s._def?.schema ?? s.def?.in ?? s._def?.in, out);
    }
    return out;
  };

  const unwrapOptional = (s: ZodLike | undefined): ZodLike | undefined => {
    let cur = s;
    while (cur) {
      const t = cur._def?.type ?? cur.def?.type;
      if (t === 'optional' || t === 'nullable' || t === 'default') cur = cur._def?.innerType ?? cur.def?.innerType;
      else break;
    }
    return cur;
  };

  const enumValues = (s: ZodLike | undefined): string[] | null => {
    const inner = unwrapOptional(s);
    const t = inner?._def?.type ?? inner?.def?.type;
    if (t === 'enum') {
      const vals = inner?.options ?? Object.values(inner?._def?.entries ?? inner?.def?.entries ?? {});
      return Array.isArray(vals) ? vals.map(String) : null;
    }
    return null;
  };

  // 1. Every CoreModelNodeSchema kind, field, and enum value must be accepted by SPECS.
  const objects = collectObjects(CoreModelNodeSchema as unknown as ZodLike);
  assert.ok(objects.length >= 100, `expected >= 100 CoreModelNodeSchema leaf objects, got ${objects.length}`);

  const missingKinds: string[] = [];
  const missingFields: string[] = [];
  const enumMismatches: string[] = [];

  for (const obj of objects) {
    const shape = obj.shape;
    if (!shape?.kind) continue;
    const kindVal = String(shape.kind.value ?? shape.kind._def?.value ?? shape.kind.def?.values?.[0] ?? '');
    if (!kindVal || fileOrSketchKinds.has(kindVal)) continue;

    const spec = SPECS[kindVal];
    if (!spec) {
      missingKinds.push(kindVal);
      continue;
    }
    const specKeys = new Set(Object.keys(spec).map(k => k.replace(/\?$/, '')));
    for (const zKey of Object.keys(shape)) {
      if (extra.has(zKey)) continue;
      if (!specKeys.has(zKey)) missingFields.push(`${kindVal}.${zKey}`);
    }
    for (const [specKey, specType] of Object.entries(spec)) {
      if (!specType.startsWith('enum:')) continue;
      const field = specKey.replace(/\?$/, '');
      const zVals = enumValues(shape[field]);
      if (!zVals) continue;
      const sVals = new Set(specType.slice(5).split('|'));
      const missing = zVals.filter(v => !sVals.has(v));
      if (missing.length > 0) {
        enumMismatches.push(`${kindVal}.${field} missing [${missing.join(', ')}]`);
      }
    }
  }

  assert.deepEqual(missingKinds, [], `CoreModelNodeSchema kinds missing from SPECS: ${missingKinds.join(', ')}`);
  assert.deepEqual(missingFields, [], `CoreModelNodeSchema fields missing from SPECS: ${missingFields.join(', ')}`);
  assert.deepEqual(enumMismatches, [], `SPECS enum drift vs CoreModelNodeSchema: ${enumMismatches.join('; ')}`);

  // 2. Every migrate.ts KINDS entry (except sketch/import/mesh/point-cloud) must exist in SPECS.
  const migrateSrc = readFileSync(join(import.meta.dirname, '..', 'src', 'engine', 'migrate.ts'), 'utf8');
  const m = migrateSrc.match(/const KINDS = new Set\(\[([^\]]+)\]\)/);
  assert.ok(m, 'migrate.ts KINDS set must be parseable');
  const migrateKinds = [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]);
  const missingMigrateKinds = migrateKinds.filter(k => !fileOrSketchKinds.has(k) && !SPECS[k]);
  assert.deepEqual(
    missingMigrateKinds,
    [],
    `migrate.ts KINDS missing from SPECS: ${missingMigrateKinds.join(', ')}`,
  );

  // 3. Every type token in SPECS, MEMBER_SECTIONS, PROFILE, and ON_PLANE must be handled by checkValue.
  const featuresSrc = readFileSync(join(import.meta.dirname, '..', 'src', 'chat', 'features.ts'), 'utf8');
  const handledTypes = new Set([...featuresSrc.matchAll(/case '([^']+)':/g)].map(x => x[1]));
  const unknownTypes: string[] = [];
  for (const [groupName, table] of [
    ['SPECS', SPECS],
    ['MEMBER_SECTIONS', MEMBER_SECTIONS],
    ['PROFILE', PROFILE],
    ['ON_PLANE', { '*': ON_PLANE }],
  ] as const) {
    for (const [kind, spec] of Object.entries(table)) {
      for (const [field, type] of Object.entries(spec)) {
        if (type.startsWith('enum:')) continue;
        if (!handledTypes.has(type)) unknownTypes.push(`${groupName}.${kind}.${field}=${type}`);
      }
    }
  }
  assert.deepEqual(unknownTypes, [], `Unchecked SPECS type tokens: ${unknownTypes.join(', ')}`);

  // 4. Concrete UI-authored nodes from #5410 must pass checkNode without rejection.
  const baseNodes: ModelNode[] = [
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { kind: 'extrude', sketch: 0, height: 10 },
    { kind: 'sketch', profile: 'circle', center: [30, 20], radius: 5 },
  ];
  const ref = { node: 1, side: 'solid' as const };
  const validUiNodes: unknown[] = [
    {
      kind: 'surface-emboss',
      parent: ref,
      faces: [],
      sketch: 2,
      mode: 'emboss',
      depth: 1.5,
      projection: 'wrap',
      tangentChain: true,
      offsetX: 2,
      offsetY: -1,
      rotationDeg: 15,
    },
    { kind: 'sheet-flange', parent: ref, edges: ['n1.top|n1.side0'], length: 20, angle: 60 },
    { kind: 'sheet-perforate', parent: ref, face: 'n1.top', pattern: 'round', holeSize: 4, pitch: 10, angle: 30 },
    { kind: 'sheet-extruded-hole', parent: ref, face: 'n1.top', center: [30, 20], innerDiameter: 8, height: 4 },
    { kind: 'extrude', sketch: 2, height: 6, op: 'join', target: ref, direction: 1, regions: [0] },
    { kind: 'revolve', sketch: 2, axis: 'x', angle: 90, angle2: 45, direction: 'two-sided', op: 'new' },
    { kind: 'hole', parent: ref, center: [20, 20], radius: 3, counterbore: { diameter: 10, depth: 3 }, countersinkAngle: 90 },
    { kind: 'fillet', parent: ref, edges: ['n1.top|n1.side0'], edgeRadii: [2], continuity: 'g2', corner: 'g2', setback: 1 },
    { kind: 'split', parent: ref, at: 5, axis: 'z', normal: [0, 0, 1], outputSide: 'positive' },
    { kind: 'offset-plane', name: 'P1', source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } }, offset: 15, flip: false },
  ];
  for (const node of validUiNodes) {
    const err = checkNode(node, baseNodes, {});
    assert.equal(err, null, `checkNode rejected valid ${(node as { kind: string }).kind}: ${err}`);
  }
});
