import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import {
  evaluateStepAssemblyBodies,
  hasImportedStepAssembly,
  importStudioStepAssembly,
  parsePcbStepManifest,
} from '@barocss/cad-model/assembly';
import {
  emptyDoc,
  encodeStudioFile,
  readStudioWorkingCopy,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import { openImportedFile } from '../src/files/importedFile';
import { InstancePanel } from '../src/ui/InstancePanel';
import { StepAssemblyCheckPanel } from '../src/ui/StepAssemblyCheckPanel';

const FIXTURE_DIR = resolve(
  import.meta.dirname,
  '../../../packages/barocss-cad-model/test/fixtures/kicad-step-reference',
);

async function openStepThroughStudio(fileName: string, stepText: string) {
  let openedDoc: StudioDoc | null = null;
  let openedName: string | null = null;
  const notices: { title: string; hint: string; detail: string; documentOpen?: boolean }[] = [];

  await openImportedFile(new File([stepText], fileName, { type: 'model/step' }), {
    doc: emptyDoc(),
    ownership: { isCurrent: () => true },
    worker: {
      engine: {
        stepMeshes: async () => null,
        stepAssembly: async (step: string, name: string) => importStudioStepAssembly(step, name),
        part: async () => { throw new Error('plain part route must not run for STEP assemblies'); },
      } as never,
      nextRevision: () => 1,
    },
    mesh: {
      setStage() {},
      setMeshAsk() {},
      setRepairAsk() {},
    },
    changes: {
      onOpened(doc, name, accept) {
        openedDoc = doc;
        openedName = name;
        accept();
      },
      commitDirect() { return false; },
      fitLater() {},
    },
    onNotice(notice) {
      notices.push(notice);
    },
  });

  assert.ok(openedDoc !== null, `expected ${fileName} to open a StudioDoc`);
  return { doc: openedDoc as StudioDoc, name: openedName, notices };
}

function toInstanceMap(doc: StudioDoc) {
  const { rootBodies, instanceBodies } = evaluateStepAssemblyBodies(doc);
  const wrapped = new Map<string, { readonly bodies: typeof rootBodies }>();
  for (const [id, bodies] of instanceBodies) wrapped.set(id, { bodies });
  return { rootBodies, instanceBodies: wrapped };
}

test('Studio openImportedFile resolves XCAF names, warns Unknown without manifest, and renders StepAssemblyCheckPanel & InstancePanel across Verified, .bcad Reopen, and Missing-Model Control', async () => {
  const nominalStep = readFileSync(resolve(FIXTURE_DIR, 'ref-board-v1.step'), 'utf8');
  const missingModelStep = readFileSync(resolve(FIXTURE_DIR, 'ref-board-v1-missing-model.step'), 'utf8');
  const manifest = parsePcbStepManifest(readFileSync(resolve(FIXTURE_DIR, 'ref-board-v1.manifest.json'), 'utf8'));

  // 1. Nominal STEP open through Studio path
  const opened = await openStepThroughStudio('ref-board-v1.step', nominalStep);
  assert.equal(opened.name, 'ref-board-v1');
  assert.equal(hasImportedStepAssembly(opened.doc), true);
  assert.deepEqual(
    (opened.doc.instances ?? []).map(i => i.name),
    ['RefBoard_PCB', 'J1', 'U1', 'K1', 'K2', 'U2'],
  );
  assert.equal(opened.notices[0]?.title, 'STEP assembly opened');
  assert.match(opened.notices[0]?.hint ?? '', /6 placed parts.*unknown without a manifest/i);

  // 2. Without manifest -> StepAssemblyCheckPanel explicitly reports Unknown (미확인)
  const evalNominal = toInstanceMap(opened.doc);
  const unknownHtml = renderToStaticMarkup(createElement(StepAssemblyCheckPanel, {
    doc: opened.doc,
    rootBodies: evalNominal.rootBodies,
    instanceBodies: evalNominal.instanceBodies,
    manifest: null,
    onManifestChange() {},
    onNotice() {},
  }));
  assert.match(unknownHtml, /UNKNOWN · 미확인/);
  assert.match(unknownHtml, /Load manifest…/);
  assert.match(unknownHtml, /RefBoard_PCB/);
  assert.match(unknownHtml, /X 0\.\.50 · Y 0\.\.35 · Z 0\.\.1\.6 mm/);
  assert.match(unknownHtml, /X 10\.\.14 · Y 7\.\.9 · Z 1\.6\.\.4\.6 mm/);
  assert.match(unknownHtml, /X 38\.\.40 · Y 22\.\.26 · Z 1\.6\.\.4\.6 mm/);

  // 3. InstancePanel on K2 shows rotated world bounds + shared definition count
  const k2 = opened.doc.instances!.find(i => i.name === 'K2')!;
  const k2Bodies = [...evalNominal.instanceBodies.get(k2.id)!.bodies];
  const k2PanelHtml = renderToStaticMarkup(createElement(InstancePanel, {
    inst: k2,
    bodies: k2Bodies,
    shared: 2,
    onChange() {},
    onDuplicate() {},
    onRemove() {},
  }));
  assert.match(k2PanelHtml, /shared by 2/);
  assert.match(k2PanelHtml, /2 × 4 × 3 mm/);
  assert.match(k2PanelHtml, /X 38\.\.40 · Y 22\.\.26 · Z 1\.6\.\.4\.6/);

  // 4. With manifest -> VERIFIED (4/4 holes, no flips, shared defs OK, 5/5 populated, 1 DNP)
  const verifiedHtml = renderToStaticMarkup(createElement(StepAssemblyCheckPanel, {
    doc: opened.doc,
    rootBodies: evalNominal.rootBodies,
    instanceBodies: evalNominal.instanceBodies,
    manifest,
    onManifestChange() {},
    onNotice() {},
  }));
  assert.match(verifiedHtml, /VERIFIED/);
  assert.match(verifiedHtml, /4\/4 verified/);
  assert.match(verifiedHtml, /None detected/);
  assert.match(verifiedHtml, /Shared.*Poses OK/);
  assert.match(verifiedHtml, /5\/5 populated · 1 DNP · 0 missing STEP/);
  assert.match(verifiedHtml, /pcb-comp-U2[\s\S]*Matched/);
  assert.match(verifiedHtml, /pcb-comp-J2[\s\S]*DNP \(unpopulated\)/);

  // 5. .bcad Save and Fresh Reopen still detects imported STEP assembly & verifies identically
  const saved = encodeStudioFile(opened.doc);
  const reopened = await readStudioWorkingCopy(saved);
  assert.ok(!('error' in reopened));
  const evalReopened = toInstanceMap(reopened.doc);
  const reopenedHtml = renderToStaticMarkup(createElement(StepAssemblyCheckPanel, {
    doc: reopened.doc,
    rootBodies: evalReopened.rootBodies,
    instanceBodies: evalReopened.instanceBodies,
    manifest,
    onManifestChange() {},
    onNotice() {},
  }));
  assert.match(reopenedHtml, /VERIFIED/);
  assert.match(reopenedHtml, /4\/4 verified/);
  assert.match(reopenedHtml, /5\/5 populated · 1 DNP · 0 missing STEP/);

  // 6. Missing-model control distinguishes missing STEP model (U2) from DNP (J2)
  const openedMissing = await openStepThroughStudio('ref-board-v1-missing-model.step', missingModelStep);
  const evalMissing = toInstanceMap(openedMissing.doc);
  const missingHtml = renderToStaticMarkup(createElement(StepAssemblyCheckPanel, {
    doc: openedMissing.doc,
    rootBodies: evalMissing.rootBodies,
    instanceBodies: evalMissing.instanceBodies,
    manifest,
    onManifestChange() {},
    onNotice() {},
  }));
  assert.match(missingHtml, /INCOMPLETE · 1 MISSING MODEL/);
  assert.match(missingHtml, /4\/5 populated · 1 DNP · 1 missing STEP/);
  assert.match(missingHtml, /pcb-comp-U2[\s\S]*Missing STEP model/);
  assert.match(missingHtml, /pcb-comp-J2[\s\S]*DNP \(unpopulated\)/);
});
