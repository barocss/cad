import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { exportStudioStep } from '@barocss/cad-model/engine/evaluate';
import { importStudioStepAssembly } from '@barocss/cad-model/engine/stepAssembly';
import { openImportedFile } from '../src/files/importedFile';
import { createStepPreparation, type StepOwner, type StepPreview } from '../src/files/stepExportPreparation';
import type { EngineClient } from '../src/engine/client';

function boltDoc(): StudioDoc {
  let d = emptyDoc();
  d = withNode(d, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3 });
  d = withNode(d, { kind: 'extrude', sketch: 0, height: 18 });
  return d;
}

function twoLevelThreeBoltAssembly(): StudioDoc {
  const bolt = boltDoc();
  const shared = { id: 'M6_Bolt', rev: 'A', source: 'M6 Bolt' };
  const sub: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'bolt_left', name: 'Bolt Left', doc: bolt, position: [-12, 8, 0], rotation: [0, -60, 0], part: shared },
      { id: 'bolt_right', name: 'Bolt Right', doc: bolt, position: [12, -8, 10], rotation: [-35, 20, -135], part: shared },
    ],
  };
  return {
    ...emptyDoc(),
    instances: [
      { id: 'bolt_top', name: 'Bolt Top', doc: bolt, position: [15, 20, 30], rotation: [45, 15, 30], part: shared },
      { id: 'fastener_cluster', name: 'Fastener Cluster', doc: sub, position: [50, -10, 5], rotation: [25, 0, 90], part: { id: 'Fastener_Sub', rev: 'B', source: 'Fastener Sub' } },
    ],
  };
}

test('Studio openImportedFile opens a multi-level STEP assembly as an editable multi-level StudioDoc without flattening', async () => {
  const exported = exportStudioStep(twoLevelThreeBoltAssembly(), { name: 'Bracket_Assembly', timestamp: '2026-12-01T00:00:00' });
  const file = new File([exported.text], 'Bracket_Assembly.step', { type: 'model/step' });

  let openedDoc: StudioDoc | null = null;
  let openedName = '';
  const notices: { title: string; hint: string }[] = [];
  let partCalls = 0;

  const fakeEngine = {
    stepMeshes: async () => null,
    stepAssembly: async (step: string, name: string) => importStudioStepAssembly(step, name),
    part: async () => { partCalls++; throw new Error('plain part route must not run for STEP assemblies'); },
  } as unknown as EngineClient;

  await openImportedFile(file, {
    doc: emptyDoc(),
    ownership: { isCurrent: () => true },
    worker: { engine: fakeEngine, nextRevision: () => 1 },
    mesh: { setStage: () => {}, setRepairAsk: () => {}, setMeshAsk: () => {} },
    changes: {
      onOpened: (next, name, onAccepted) => { openedDoc = next; openedName = name; onAccepted(); },
      commitDirect: () => true,
      fitLater: () => {},
    },
    onNotice: n => notices.push({ title: n.title, hint: n.hint }),
  });

  assert.equal(partCalls, 0);
  assert.equal(openedName, 'Bracket_Assembly');
  assert.ok(openedDoc !== null);
  const doc = openedDoc as StudioDoc;
  assert.deepEqual((doc.instances ?? []).map(i => i.id), ['bolt_top', 'fastener_cluster']);
  const subInsts = doc.instances![1].doc.instances ?? [];
  assert.deepEqual(subInsts.map(i => i.id), ['bolt_left', 'bolt_right']);
  assert.equal(doc.instances![0].doc, subInsts[0].doc);
  assert.equal(subInsts[0].doc, subInsts[1].doc);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].title, 'STEP assembly opened');
  assert.match(notices[0].hint, /3 placed parts \(1 definition\), AP214/);
  assert.match(notices[0].hint, /Assembly hierarchy, shared definitions and placements preserved/);
});

test('StepExportPanel preparation profile labels AP214 and AP242 STEP assemblies accurately', async () => {
  const doc = emptyDoc();
  const owner: StepOwner = { doc, shown: doc, evaluated: doc, name: 'Bracket_Assembly', fresh: true, hasBody: true, hasMeshes: false, hasVisibleMeshes: false };
  let preview = null as StepPreview | null;
  for (const [schema, expected] of [
    ["FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }')); #1=NEXT_ASSEMBLY_USAGE_OCCURRENCE();", 'STEP AP214 · B-rep assembly · mm'],
    ["FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }')); #1=NEXT_ASSEMBLY_USAGE_OCCURRENCE();", 'STEP AP242 · assembly · mm'],
  ] as const) {
    const control = createStepPreparation({
      current: () => owner,
      step: async () => ({ text: schema }),
      changed: v => { preview = v; },
      notice: () => {},
      download: () => {},
    });
    await control.prepare();
    assert.equal(preview?.stage, 'ready');
    assert.equal(preview?.profile, expected);
  }
});
