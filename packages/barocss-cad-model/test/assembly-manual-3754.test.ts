import test from 'node:test';
import assert from 'node:assert/strict';
import type { PartInstance, StudioDoc } from '../src/doc/types';
import {
  buildAssemblyManual,
  exportAssemblyManualHtml,
  generateAssemblyManualHtml,
} from '../src/assembly/manual';

const makeInstance = (id: string, name: string): PartInstance =>
  ({
    id,
    name,
    doc: { version: 1, nodes: [] },
  }) as unknown as PartInstance;

const SAMPLE_DOC = {
  version: 1,
  nodes: [],
  instances: [
    makeInstance('base-plate', 'Base Plate'),
    makeInstance('bolt-1', 'M4 Socket Bolt'),
    makeInstance('bolt-2', 'M4 Socket Bolt'),
    makeInstance('bracket-a', 'Side Bracket'),
    makeInstance('spare-clip', 'Spare Clip'),
  ],
  assemblySteps: [
    {
      id: 'step-1',
      name: 'Install Base & Bolts',
      note: 'Fasten the base plate using two M4 socket bolts.',
      add: ['base-plate', 'bolt-1', 'bolt-2'],
      explode: 0.5,
      view: { eye: [100, -80, 70], target: [0, 0, 10], up: [0, 0, 1] },
    },
    {
      id: 'step-2',
      name: 'Attach Side Bracket',
      note: 'Mount side bracket and check alignment.',
      add: ['bracket-a', 'deleted-shim'],
      explode: 1,
    },
  ],
} as unknown as Pick<StudioDoc, 'instances' | 'assemblySteps'>;

test('buildAssemblyManual creates per-step Delta BOM, full BOM, and explicit unassigned/missing reports', () => {
  const manual = buildAssemblyManual(SAMPLE_DOC, {
    title: 'Sample Fixture Manual',
    subtitle: 'Rev A',
    generatedAt: '2026-12-17',
  });

  assert.equal(manual.summary.stepCount, 2);
  assert.equal(manual.summary.totalUnits, 5);
  assert.equal(manual.summary.assignedCount, 4);
  assert.equal(manual.summary.unassignedCount, 1);
  assert.equal(manual.summary.missingCount, 1);
  assert.ok(manual.summary.problemCount >= 2);

  // Step 1 aggregates identical bolts into qty=2
  assert.equal(manual.steps[0].number, 1);
  assert.equal(manual.steps[0].explode, 0.5);
  assert.deepEqual(manual.steps[0].deltaParts.map((p) => [p.name, p.qty]), [
    ['Base Plate', 1],
    ['M4 Socket Bolt', 2],
  ]);

  // Step 2 keeps missing reference explicitly
  assert.equal(manual.steps[1].number, 2);
  assert.deepEqual(manual.steps[1].unresolvedIds, ['deleted-shim']);
  assert.equal(manual.missingReferences.length, 1);
  assert.equal(manual.missingReferences[0].partId, 'deleted-shim');

  // Unassigned part is reported, never silently dropped
  assert.deepEqual(manual.unassignedParts.flatMap((p) => p.occurrenceIds), ['spare-clip']);

  // Full BOM covers all 5 placed occurrences
  const totalQty = manual.totalBom.reduce((sum, line) => sum + line.qty, 0);
  assert.equal(totalQty, 5);
});

test('exportAssemblyManualHtml renders one print page per step plus cover BOM and completeness report', () => {
  const { html } = generateAssemblyManualHtml(SAMPLE_DOC, {
    title: 'Sample <Fixture> Manual',
  });

  // Proper HTML escaping
  assert.ok(html.includes('Sample &lt;Fixture&gt; Manual'));
  assert.ok(!html.includes('Sample <Fixture> Manual'));

  // Cover page + 2 step pages
  assert.ok(html.includes('data-cover-page="true"'));
  assert.equal((html.match(/data-step-page="/g) ?? []).length, 2);
  assert.ok(html.includes('data-step-id="step-1"'));
  assert.ok(html.includes('data-step-id="step-2"'));

  // Reports unassigned part and missing reference visibly
  assert.ok(html.includes('spare-clip'));
  assert.ok(html.includes('deleted-shim'));
  assert.ok(html.includes('Completeness Report'));
  assert.ok(html.includes('Parts Added in Step 1 (Delta BOM)'));
  assert.ok(html.includes('Parts Added in Step 2 (Delta BOM)'));
});

test('exportAssemblyManualHtml handles document with zero steps and reports all placed parts unassigned', () => {
  const emptyStepsDoc = {
    version: 1,
    nodes: [],
    instances: [makeInstance('p1', 'Single Block')],
    assemblySteps: [],
  } as unknown as Pick<StudioDoc, 'instances' | 'assemblySteps'>;

  const manual = buildAssemblyManual(emptyStepsDoc);
  const html = exportAssemblyManualHtml(manual);

  assert.equal(manual.summary.stepCount, 0);
  assert.equal(manual.summary.unassignedCount, 1);
  assert.equal((html.match(/data-step-page="/g) ?? []).length, 0);
  assert.ok(html.includes('Single Block'));
  assert.ok(html.includes('p1'));
});
