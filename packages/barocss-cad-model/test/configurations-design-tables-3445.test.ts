import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, type ConfigurationDesignTable, type StudioDoc } from '../src/doc/types';
import {
  ConfigurationEvaluationCache,
  applyConfigurationToDoc,
  buildConfigurationBom,
  configurationFingerprint,
  evaluateAllConfigurations,
  evaluateConfiguration,
  exportConfigurationTableCsv,
  importConfigurationTableCsv,
  migrateLegacyConfigurations,
  parseConfigurationTableBcad,
  serializeConfigurationTableBcad,
  validateConfigurationTable,
} from '../src/engine/configurations';

function makeBracketPartDoc(): StudioDoc {
  const base = emptyDoc();
  return {
    ...base,
    nextId: 3,
    parameters: { width: 40, depth: 20, height: 10, holeR: 3 },
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'width' }, { parameter: 'depth' }] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: { parameter: 'height' } },
      { id: 'n2', kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 10], radius: { parameter: 'holeR' }, axis: 'z', side: 'max' },
    ],
    outputs: { body: { node: 2, side: 'solid' } },
    bodies: { body: { name: 'Bracket', material: 'aluminum-6061', color: '#c0c8d0' } },
    designTable: {
      version: 1,
      defaultConfigurationId: 'STD',
      activeConfigurationId: 'STD',
      rows: [
        {
          id: 'STD',
          name: 'Standard Bracket',
          partNumber: 'BRK-STD-01',
          description: 'Standard aluminum bracket with center bore',
          parameters: { width: 40, height: 10 },
          suppressedFeatures: { n2: false },
          bodyLooks: { body: { material: 'aluminum-6061', color: '#c0c8d0' } },
          properties: { finish: 'anodized', revision: 'A' },
        },
        {
          id: 'HEAVY',
          name: 'Heavy Duty Bracket',
          parentId: 'STD',
          partNumber: 'BRK-HD-02',
          parameters: { width: 60, height: 15 },
          bodyLooks: { body: { material: 'stainless-304', color: '#8a9096' } },
          properties: { revision: 'B' },
        },
        {
          id: 'BLANK',
          name: 'Undrilled Blank',
          parentId: 'STD',
          partNumber: 'BRK-BLK-03',
          suppressedFeatures: { n2: true },
          bodyLooks: { '*': { material: 'steel-a36', color: '#44484d' } },
        },
      ],
    },
  };
}

function makeFastenerPartDoc(): StudioDoc {
  const base = emptyDoc();
  return {
    ...base,
    nextId: 2,
    parameters: { radius: 1.5, length: 10 },
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'radius' } },
      { id: 'n1', kind: 'extrude', sketch: 0, height: { parameter: 'length' } },
    ],
    outputs: { screw: { node: 1, side: 'solid' } },
    bodies: { screw: { name: 'Socket Screw', material: 'stainless-304' } },
    designTable: {
      version: 1,
      defaultConfigurationId: 'M3-10',
      rows: [
        { id: 'M3-10', name: 'M3 x 10', partNumber: 'ISO4762-M3x10', parameters: { radius: 1.5, length: 10 } },
        { id: 'M3-16', name: 'M3 x 16', partNumber: 'ISO4762-M3x16', parameters: { radius: 1.5, length: 16 } },
        { id: 'M4-20', name: 'M4 x 20', partNumber: 'ISO4762-M4x20', parameters: { radius: 2.0, length: 20 } },
      ],
    },
  };
}

test('#3445: part configurations apply dimension overrides, feature suppression, material swaps, and inheritance deterministically', () => {
  const master = makeBracketPartDoc();
  const validation = validateConfigurationTable(master);
  assert.equal(validation.valid, true, `unexpected issues: ${JSON.stringify(validation.issues)}`);

  const cache = new ConfigurationEvaluationCache(16);
  const all = evaluateAllConfigurations(master, { cache, rootName: 'Bracket' });
  assert.equal(all.length, 3);

  const [std, heavy, blank] = all;
  assert.equal(std.evaluation.ok, true);
  assert.equal(heavy.evaluation.ok, true);
  assert.equal(blank.evaluation.ok, true);

  // Verify parameter & material overrides + inheritance
  assert.equal(heavy.doc.parameters.width, 60);
  assert.equal(heavy.doc.parameters.height, 15);
  assert.equal(heavy.doc.bodies?.body?.material, 'stainless-304');
  assert.deepEqual(heavy.resolvedRow?.inheritanceChain, ['STD', 'HEAVY']);
  assert.equal(heavy.resolvedRow?.properties.finish, 'anodized');
  assert.equal(heavy.resolvedRow?.properties.revision, 'B');

  // Verify feature suppression on BLANK (hole n2 suppressed -> larger volume than STD)
  assert.equal(blank.doc.nodes[2].suppressed, true);
  assert.equal(blank.doc.bodies?.body?.material, 'steel-a36');
  assert.equal(std.bom.rootPartNumber, 'BRK-STD-01');
  assert.equal(heavy.bom.rootPartNumber, 'BRK-HD-02');
  assert.equal(blank.bom.rootPartNumber, 'BRK-BLK-03');

  // Verify deterministic caching on repeat evaluation
  assert.equal(cache.stats().misses, 3);
  assert.equal(cache.stats().hits, 0);
  const cachedHeavy = evaluateConfiguration(master, 'HEAVY', { cache, rootName: 'Bracket' });
  assert.equal(cachedHeavy.cached, true);
  assert.equal(cachedHeavy.fingerprint, heavy.fingerprint);
  assert.equal(cache.stats().hits, 1);

  // Verify master document was never mutated
  assert.equal(master.parameters.width, 40);
  assert.equal(master.nodes[2].suppressed, undefined);
});

test('#3445: assembly configurations select per-occurrence child configs, open/closed poses, suppression, and roll up BOM part numbers', () => {
  const fastener = makeFastenerPartDoc();
  const bracket = makeBracketPartDoc();
  const assembly: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'brk_1', name: 'Bracket', doc: bracket, position: [0, 0, 0], rotation: [0, 0, 0], configuration: 'STD' },
      { id: 'bolt_1', name: 'Screw', doc: fastener, position: [10, 10, 10], rotation: [0, 0, 0], configuration: 'M3-10' },
      { id: 'bolt_2', name: 'Screw', doc: fastener, position: [30, 10, 10], rotation: [0, 0, 0], configuration: 'M3-10' },
      { id: 'bolt_3', name: 'Screw', doc: fastener, position: [50, 10, 10], rotation: [0, 0, 0], configuration: 'M3-16' },
    ],
    designTable: {
      version: 1,
      defaultConfigurationId: 'CLOSED',
      rows: [
        {
          id: 'CLOSED',
          name: 'Closed Standard Assembly',
          partNumber: 'ASM-CL-100',
          occurrences: {
            brk_1: { configuration: 'STD', position: [0, 0, 0] },
            bolt_1: { configuration: 'M3-10' },
            bolt_2: { configuration: 'M3-10' },
            bolt_3: { suppressed: true },
          },
        },
        {
          id: 'OPEN_HD',
          name: 'Open Heavy-Duty Assembly',
          partNumber: 'ASM-HD-200',
          occurrences: {
            brk_1: { configuration: 'HEAVY', position: [0, 0, 25] },
            bolt_1: { configuration: 'M4-20' },
            bolt_2: { configuration: 'M4-20' },
            bolt_3: { configuration: 'M3-16' },
          },
        },
      ],
    },
  };

  assert.equal(validateConfigurationTable(assembly).valid, true);

  const closedBom = buildConfigurationBom(assembly, 'CLOSED', 'BracketAsm');
  assert.equal(closedBom.rootPartNumber, 'ASM-CL-100');
  assert.equal(closedBom.totalInstances, 3);
  const closedM3 = closedBom.lines.find(l => l.partNumber === 'ISO4762-M3x10');
  assert.ok(closedM3, 'M3x10 fastener line should exist');
  assert.equal(closedM3.qty, 2);
  assert.deepEqual(closedM3.occurrenceIds, ['bolt_1', 'bolt_2']);
  assert.ok(closedBom.lines.some(l => l.partNumber === 'BRK-STD-01' && l.qty === 1));

  const openApplied = applyConfigurationToDoc(assembly, 'OPEN_HD');
  assert.equal(openApplied.doc.instances?.length, 4);
  assert.deepEqual(openApplied.doc.instances?.[0].position, [0, 0, 25]);
  assert.equal(openApplied.doc.instances?.[0].doc.parameters.width, 60);
  assert.equal(openApplied.doc.instances?.[1].doc.parameters.length, 20);

  const openBom = buildConfigurationBom(assembly, 'OPEN_HD', 'BracketAsm');
  assert.equal(openBom.rootPartNumber, 'ASM-HD-200');
  assert.equal(openBom.totalInstances, 4);
  assert.ok(openBom.lines.some(l => l.partNumber === 'BRK-HD-02' && l.qty === 1));
  assert.ok(openBom.lines.some(l => l.partNumber === 'ISO4762-M4x20' && l.qty === 2));
  assert.ok(openBom.lines.some(l => l.partNumber === 'ISO4762-M3x16' && l.qty === 1));

  // Distinct configurations produce distinct deterministic fingerprints
  assert.notEqual(
    configurationFingerprint(assembly, 'CLOSED'),
    configurationFingerprint(assembly, 'OPEN_HD'),
  );
});

test('#3445: .bcad JSON serialization, CSV Design Table round-trip, legacy migration, and validation diagnostics', () => {
  const master = makeBracketPartDoc();
  const bcadJson = serializeConfigurationTableBcad(master.designTable!);
  const reparsedBcad = parseConfigurationTableBcad(bcadJson);
  assert.deepEqual(reparsedBcad, master.designTable);

  const csv = exportConfigurationTableCsv(master.designTable!);
  assert.match(csv, /\$param:width/);
  assert.match(csv, /\$suppress:n2/);
  assert.match(csv, /\$material:body/);

  const importedFromCsv = importConfigurationTableCsv(csv);
  assert.equal(importedFromCsv.rows.length, 3);
  assert.equal(importedFromCsv.rows[1].partNumber, 'BRK-HD-02');
  assert.equal(importedFromCsv.rows[1].parameters?.width, 60);
  assert.equal(importedFromCsv.rows[2].suppressedFeatures?.n2, true);
  assert.equal(importedFromCsv.rows[1].bodyLooks?.body?.material, 'stainless-304');

  // Legacy parameter-only configurations migration
  const legacyDoc: StudioDoc = {
    ...emptyDoc(),
    configurations: { Small: { w: 10 }, Large: { w: 50 } },
  };
  const migrated = migrateLegacyConfigurations(legacyDoc);
  assert.equal(migrated.rows.length, 2);
  assert.equal(migrated.rows[0].id, 'Large');
  assert.equal(migrated.rows[1].parameters?.w, 10);

  // Validation catches inheritance cycles, unknown features, and non-finite overrides
  const badTable: ConfigurationDesignTable = {
    version: 1,
    rows: [
      { id: 'A', name: 'A', parentId: 'B', parameters: { width: Number.NaN }, suppressedFeatures: { n99: true } },
      { id: 'B', name: 'B', parentId: 'A' },
    ],
  };
  const invalid = validateConfigurationTable(master, badTable);
  assert.equal(invalid.valid, false);
  const codes = new Set(invalid.issues.map(i => i.code));
  assert.ok(codes.has('CONFIG_INHERITANCE_CYCLE'));
  assert.ok(codes.has('CONFIG_INVALID_PARAMETER'));
  assert.ok(codes.has('CONFIG_UNKNOWN_FEATURE'));
});
