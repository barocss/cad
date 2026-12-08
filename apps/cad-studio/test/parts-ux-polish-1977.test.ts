import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '@barocss/cad-model/app';
import { emptyDoc, starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { classifyCommandPrereq } from '../src/app/commandPrereq.ts';
import {
  loadStarterCatalogKind,
  starterCommandForPrereq,
  studioCommandAvailability,
  type StarterCatalogKind,
} from '../src/app/starterCatalogs.ts';
import { launchStudioCommand } from '../src/app/studioCommandLaunch.ts';

const cmd = (id: string) => commands.find(c => c.id === id)!;

test('#1977 Mount gates on Library table (Lib) and offers 1-click Load sample mounts before unlocking', () => {
  const base = starterDoc();
  const ev = evaluateDoc(base, 1);
  assert.ok(ev.ok);
  const topFace = ev.bodies[0].mesh.faces.findIndex(f => f.exact?.kind === 'plane' && f.exact.n[2] > 0.9);
  assert.ok(topFace >= 0);
  const faceCtx: Ctx = { doc: base, bodies: ev.bodies, selection: { faces: [{ body: 0, face: topFace }], edges: [], bodies: [] } };

  const blocked = studioCommandAvailability(cmd('mount'), faceCtx);
  assert.equal(blocked.ok, false);
  const prereq = classifyCommandPrereq(blocked.ok ? '' : blocked.reason);
  assert.equal(prereq.kind, 'library');
  assert.equal(prereq.badge, 'Lib');
  assert.equal(prereq.action, 'library');

  const notices: Array<{ title: string; action?: { label: string; run(): void } }> = [];
  const loadedKinds: StarterCatalogKind[] = [];
  const launched = launchStudioCommand(cmd('mount'), undefined, {
    model: { doc: base, evaluated: base, ctx: faceCtx, selection: faceCtx.selection, bodies: ev.bodies, unavailable: false, fresh: true, busy: false, nativeVertexReady: false, hasPlacedSelection: false },
    owner: { begin: () => 1, canChangeDocument: () => true, canUseEarlierCut: () => false, cutIntent: () => null, canStartLinkedInset: () => true },
    view: {
      closePalette: () => {},
      closeWorkspaceDrafts: () => {},
      notice: n => notices.push(n),
      clearInputNotice: () => {},
      onLoadStarterCatalog: kind => loadedKinds.push(kind),
    },
    entry: {
      derived: () => { throw new Error('unused'); },
      switchHeldCage: () => false,
      sketch: () => {},
      sketch3D: () => {},
      steps: () => {},
      cut: () => {},
      interference: () => {},
      cage: () => {},
      measureReady: () => false,
      measure: () => {},
      immediate: () => {},
      feature: () => { throw new Error('unused'); },
      select: () => {},
      activate: () => {},
    },
  });
  assert.equal(launched, false);
  assert.equal(notices.at(-1)?.action?.label, 'Load sample mounts');
  notices.at(-1)?.action?.run();
  assert.deepEqual(loadedKinds, ['mounts']);

  // After loading sample mounts, Mount unlocks on the flat face and reports Flat badge when unselected.
  const loadedRes = loadStarterCatalogKind(base, 'mounts');
  assert.ok('doc' in loadedRes);
  const readyAvail = studioCommandAvailability(cmd('mount'), { ...faceCtx, doc: loadedRes.doc });
  assert.equal(readyAvail.ok, true);
  const emptySelAvail = studioCommandAvailability(cmd('mount'), { ...faceCtx, doc: loadedRes.doc, selection: { faces: [], edges: [], bodies: [] } });
  assert.equal(emptySelAvail.ok, false);
  assert.equal(classifyCommandPrereq(emptySelAvail.ok ? '' : emptySelAvail.reason).badge, 'Flat');
});

test('#1977 Pin/Key/Retaining ring only suggest Create Shaft first when no shaft exists and reason is missing shaft', () => {
  const empty = emptyDoc();
  assert.equal(starterCommandForPrereq('pin', 'Select a shaft (from the Shaft command).', empty)?.commandId, 'shaft');
  assert.equal(starterCommandForPrereq('pin', 'The shaft has no cross hole: give it one (edit the shaft).', empty), null);
  assert.equal(starterCommandForPrereq('key', 'The shaft has no keyseat: give it one (edit the shaft).', empty), null);
  assert.equal(starterCommandForPrereq('retaining-ring', 'The shaft has no ring groove: give it one (edit the shaft).', empty), null);

  // When a shaft already exists in the doc, do not suggest creating another shaft.
  const shaftCmd = cmd('shaft');
  const shaftCtx: Ctx = { doc: empty, bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  const withShaft = shaftCmd.build!(shaftCtx, shaftCmd.defaults!(shaftCtx));
  assert.equal(starterCommandForPrereq('pin', 'Select a shaft (from the Shaft command).', withShaft), null);
  assert.equal(starterCommandForPrereq('key', 'Select a shaft (from the Shaft command).', withShaft), null);
});
