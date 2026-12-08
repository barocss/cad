import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { commands, type Ctx } from '@barocss/cad-model/app/commands';
import { classifyCommandPrereq } from '../src/app/commandPrereq';
import {
  catalogKindForCommand,
  loadAllStarterCatalogs,
  loadStarterCatalogKind,
  missingStarterCatalogKinds,
  starterCommandForPrereq,
  type StarterCatalogKind,
} from '../src/app/starterCatalogs';
import { launchStudioCommand } from '../src/app/studioCommandLaunch';

const cmd = (id: string) => commands.find(c => c.id === id)!;

test('#1947 every starter catalog kind validates cleanly and unlocks ribbon commands', () => {
  const allKinds: StarterCatalogKind[] = ['fastener-sizes', 'mounts', 'bearings', 'orings', 'drives', 'connectors', 'rings'];
  assert.deepEqual(missingStarterCatalogKinds(emptyDoc()), allKinds);

  for (const kind of allKinds) {
    const res = loadStarterCatalogKind(emptyDoc(), kind);
    assert.ok('doc' in res, `loadStarterCatalogKind(${kind}) failed: ${'error' in res ? res.error : ''}`);
  }

  const base = starterDoc();
  const loaded = loadAllStarterCatalogs(base);
  assert.ok('doc' in loaded, `loadAllStarterCatalogs failed: ${'error' in loaded ? loaded.error : ''}`);
  assert.equal(loaded.loaded.length, 7);
  assert.deepEqual(missingStarterCatalogKinds(loaded.doc), []);

  const ev = evaluateDoc(loaded.doc, 0);
  assert.ok(ev.ok);
  const topFace = ev.bodies[0].mesh.faces.findIndex(f => f.exact?.kind === 'plane' && f.exact.n[2] > 0.9);
  const faceCtx: Ctx = { doc: loaded.doc, bodies: ev.bodies, selection: { faces: [{ body: 0, face: topFace }], edges: [], bodies: [] } };

  for (const id of ['pulley', 'sprocket', 'coupling', 'fastener', 'oring-gland', 'connector']) {
    const avail = cmd(id).available(faceCtx);
    assert.equal(avail.ok, true, `${id} should be available after loading starter catalogs: ${avail.ok ? '' : avail.reason}`);
  }
});

test('#1947 classifyCommandPrereq recognizes fastener sizes as library prerequisite and maps commands', () => {
  const fastenerAvail = cmd('fastener').available({ doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } });
  assert.equal(fastenerAvail.ok, false);
  const prereq = classifyCommandPrereq(fastenerAvail.ok ? '' : fastenerAvail.reason);
  assert.equal(prereq.kind, 'library');
  assert.equal(prereq.badge, 'Lib');
  assert.equal(catalogKindForCommand('fastener'), 'fastener-sizes');
  assert.equal(catalogKindForCommand('pulley'), 'drives');
  assert.equal(catalogKindForCommand('oring-gland'), 'orings');
  assert.equal(catalogKindForCommand('connector'), 'connectors');
  assert.equal(catalogKindForCommand('bearing'), 'bearings');
});

test('#1947 launchStudioCommand offers 1-click starter catalog load and cross-domain starter actions', () => {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [] } };

  const notices: Array<{ title: string; action?: { label: string; run(): void } }> = [];
  const loadedKinds: StarterCatalogKind[] = [];
  const launchedStarters: string[] = [];

  const runBlocked = (id: string) =>
    launchStudioCommand(cmd(id), undefined, {
      model: { doc, evaluated: doc, ctx, selection: ctx.selection, bodies: ev.bodies, unavailable: false, fresh: true, busy: false, nativeVertexReady: false, hasPlacedSelection: false },
      owner: { begin: () => 1, canChangeDocument: () => true, canUseEarlierCut: () => false, cutIntent: () => null, canStartLinkedInset: () => true },
      view: {
        closePalette: () => {},
        closeWorkspaceDrafts: () => {},
        notice: n => notices.push(n),
        clearInputNotice: () => {},
        onStartSketch: () => launchedStarters.push('sketch'),
        onOpenLibrary: () => launchedStarters.push('library'),
        onLoadStarterCatalog: kind => loadedKinds.push(kind),
        onStartCommandId: nextId => launchedStarters.push(nextId),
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

  // 1. Pulley on empty doc -> 1-click "Load sample drives"
  assert.equal(runBlocked('pulley'), false);
  assert.equal(notices.at(-1)?.action?.label, 'Load sample drives');
  notices.at(-1)?.action?.run();
  assert.deepEqual(loadedKinds, ['drives']);

  // 2. Sheet flange on non-sheet solid -> 1-click "Create Sheet profile"
  assert.equal(runBlocked('sheet-flange'), false);
  assert.equal(notices.at(-1)?.action?.label, 'Create Sheet profile');
  notices.at(-1)?.action?.run();
  assert.equal(launchedStarters.at(-1), 'sheet-profile');

  // 3. SubD Edit cage on non-SubD solid -> 1-click "Create SubD box"
  assert.equal(runBlocked('subd-edit'), false);
  assert.equal(notices.at(-1)?.action?.label, 'Create SubD box');
  notices.at(-1)?.action?.run();
  assert.equal(launchedStarters.at(-1), 'subd-box');

  // 4. Fill with a lattice before hollow -> 1-click "Hollow part first"
  assert.equal(runBlocked('lattice'), false);
  assert.equal(notices.at(-1)?.action?.label, 'Hollow part first');
  notices.at(-1)?.action?.run();
  assert.equal(launchedStarters.at(-1), 'hollow');

  // 5. Gusset with no frame -> 1-click "Create Frame first"
  assert.equal(starterCommandForPrereq('gusset', 'Pick the two members of a frame the gusset joins.')?.commandId, 'frame');
});
