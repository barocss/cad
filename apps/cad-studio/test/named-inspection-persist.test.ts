import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { emptyDoc, withNode, type InspectionView, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { encodeStudioFile, readStudioFile } from '@barocss/cad-model/engine/container';
import { defaultRender } from '@barocss/cad-model/engine/render';
import { withInspectionViews } from '@barocss/cad-model/engine/inspectionViews';
import { allocateInspectionId, copyInspectionCamera, maxInspectionSerial, resolveInspectionView, sameInspectionCamera, type InspectionBody } from '../src/app/namedInspection';
import { drawingRevisionPrint } from '../src/ui/drawing/revisionPrint';
import type { useNamedInspection as Hook } from '../src/state/useNamedInspection';

const { build } = createRequire(resolve('package.json'))('esbuild') as typeof import('esbuild');
const holder = globalThis as typeof globalThis & { __inspectionHooks?: { useState(v: unknown): unknown; useRef(v: unknown): unknown } };

function twoBoxDoc(): StudioDoc {
  let doc = withNode(emptyDoc(), { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [10, 10] });
  doc = withNode(doc, { kind: 'extrude', id: 'n1', sketch: 0, height: 10 });
  doc = withNode(doc, { kind: 'sketch', id: 'n2', profile: 'rectangle', min: [30, 0], max: [40, 10] });
  doc = withNode(doc, { kind: 'extrude', id: 'n3', sketch: 2, height: 10 });
  return {
    ...doc,
    bodies: { b1: { name: 'Box A' }, b3: { name: 'Box B' } },
    render: { ...defaultRender(), camera: { target: [15, 5, 5], distance: 120, yaw: -0.4, pitch: 0.3, fovY: 0.56, ortho: false } },
    assemblySteps: [{ id: 'step1', name: 'Base check', add: [] }],
    history: [{ id: 'h1', at: '2026-12-01T00:00:00Z', kind: 'prompt', by: { agent: 'chat' }, prompt: 'two boxes' }],
  };
}

test('resolveInspectionView diagnoses missing/design-hidden bodies strictly by stable key and copyInspectionCamera canonicalizes -0', () => {
  const cam = copyInspectionCamera({ target: [-0, 5, -0], distance: 40, yaw: -0, pitch: 0.5, fovY: 0.56, ortho: true })!;
  assert.equal(Object.is(cam.target[0], 0), true);
  assert.equal(Object.is(cam.yaw, 0), true);
  assert.equal(sameInspectionCamera(cam, JSON.parse(JSON.stringify(cam))), true);

  const bodies: InspectionBody[] = [
    { key: 'b1', mesh: {}, hidden: false },
    { key: 'b3', mesh: {}, hidden: true },
  ];
  assert.deepEqual(resolveInspectionView({ visibleKeys: ['b1'] }, bodies), {
    stale: false, visibleKeys: ['b1'], missingKeys: [], hiddenKeys: [],
  });

  const hiddenRes = resolveInspectionView({ visibleKeys: ['b1', 'b3'] }, bodies);
  assert.equal(hiddenRes.stale, true);
  assert.deepEqual(hiddenRes.hiddenKeys, ['b3']);
  assert.deepEqual(hiddenRes.missingKeys, []);
  assert.match(hiddenRes.reason!, /Hidden in model: b3/);

  // Replacement body at index 1 with a different key ('b5') must never satisfy missing key 'b3'.
  const missingRes = resolveInspectionView({ visibleKeys: ['b1', 'b3'] }, [
    { key: 'b1', mesh: {}, hidden: false },
    { key: 'b5', mesh: {}, hidden: false },
  ]);
  assert.equal(missingRes.stale, true);
  assert.deepEqual(missingRes.missingKeys, ['b3']);
  assert.deepEqual(missingRes.hiddenKeys, []);
  assert.match(missingRes.reason!, /Missing body: b3/);

  assert.equal(maxInspectionSerial([{ id: 'view-custom' }, { id: 'inspection-4' }, { id: 'inspection-2' }]), 4);
  assert.deepEqual(allocateInspectionId([{ id: 'inspection-2' }], 0), { id: 'inspection-3', nextSerial: 3 });
  assert.deepEqual(allocateInspectionId([{ id: 'inspection-1' }], 2), { id: 'inspection-3', nextSerial: 3 });
});

test('persisted named inspection views survive Save/fresh Open, Apply/Update/Rename/Restore, stale bodies, and late-callback races', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'cad-inspection-persist-')), old = holder.__inspectionHooks;
  try {
    const file = join(temp, 'hook.mjs');
    await build({
      entryPoints: [resolve('src/state/useNamedInspection.ts')],
      outfile: file,
      bundle: true,
      platform: 'node',
      format: 'esm',
      logLevel: 'silent',
      plugins: [{
        name: 'hooks',
        setup(b) {
          b.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'hooks' }));
          b.onLoad({ filter: /.*/, namespace: 'hooks' }, () => ({
            contents: 'export const useState=v=>globalThis.__inspectionHooks.useState(v),useRef=v=>globalThis.__inspectionHooks.useRef(v);',
          }));
        },
      }],
    });
    const { useNamedInspection } = await import(pathToFileURL(file).href) as { useNamedInspection: typeof Hook };
    const slots: unknown[] = [];
    let cursor = 0, dirty = false;
    holder.__inspectionHooks = {
      useState(v) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = typeof v === 'function' ? v() : v;
        return [slots[i], (next: unknown) => { slots[i] = next; dirty = true; }];
      },
      useRef(v) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: v };
        return slots[i];
      },
    };

    let doc = twoBoxDoc();
    const initialDrawingPrint = drawingRevisionPrint(doc);
    const originalRenderCamera = structuredClone(doc.render!.camera);
    const originalSteps = structuredClone(doc.assemblySteps);
    const originalHistory = structuredClone(doc.history);
    let camera = { target: [20, 5, 5] as [number, number, number], distance: 90, yaw: 0.78, pitch: 0.52, fovY: 0.56, ortho: false };
    let cameraReads = 0;
    let cameraClaims = 0;
    let allowCommit = true;
    let isCurrentFlag = true;
    const meshA = {}, meshB = {};
    let owner = {};
    let bodies: InspectionBody[] = [
      { key: 'b1', mesh: meshA, hidden: false },
      { key: 'b3', mesh: meshB, hidden: false },
    ];
    let reason: string | undefined;

    const render = () => {
      const views = doc.inspectionViews ?? [];
      for (let i = 0; i < 6; i++) {
        cursor = 0;
        dirty = false;
        const value = useNamedInspection({
          owner,
          bodies,
          reason,
          isCurrent: () => isCurrentFlag,
          getCamera: () => { cameraReads++; return camera; },
          onClaimCamera: () => { cameraClaims++; },
          persist: {
            views,
            commit(next) {
              if (!allowCommit) return false;
              doc = withInspectionViews(doc, next as InspectionView[]);
              return true;
            },
          },
        });
        if (!dirty) return value;
      }
      throw Error('unsettled');
    };

    // 1. Capture two views with stable IDs and body keys.
    const camAll = structuredClone(camera);
    assert.equal(render().capture('All oblique'), true);
    camera = { target: [5, 5, 5], distance: 35, yaw: 0, pitch: 1.56, fovY: 0.56, ortho: true };
    const camA = structuredClone(camera);
    assert.equal(render().capture('Box A top', ['b1']), true);
    assert.equal(render().canCapture, false);
    assert.deepEqual(doc.inspectionViews?.map(v => [v.id, v.name, v.visibleKeys]), [
      ['inspection-1', 'All oblique', ['b1', 'b3']],
      ['inspection-2', 'Box A top', ['b1']],
    ]);
    assert.equal(drawingRevisionPrint(doc), initialDrawingPrint, 'inspectionViews do not affect drawing revision print');
    assert.deepEqual(doc.render!.camera, originalRenderCamera);
    assert.deepEqual(doc.assemblySteps, originalSteps);
    assert.deepEqual(doc.history, originalHistory);

    // 2. Actual .bcad Save and fresh Open into a new session owner.
    const savedBytes = encodeStudioFile(doc);
    const reopened = await readStudioFile(savedBytes);
    assert.ok('doc' in reopened, JSON.stringify(reopened));
    assert.deepEqual(reopened.notes, []);
    doc = reopened.doc;
    owner = {}; // fresh Open resets session owner and display state
    bodies = [{ key: 'b1', mesh: {}, hidden: false }, { key: 'b3', mesh: {}, hidden: false }];
    assert.equal(render().transaction, null);
    assert.equal(render().canRestore, false);
    assert.deepEqual(render().rows.map(r => [r.id, r.name, r.stale]), [
      ['inspection-1', 'All oblique', false],
      ['inspection-2', 'Box A top', false],
    ]);

    // 3. Apply, Rename, Update, Restore after fresh Open.
    camera = { target: [15, 5, 5], distance: 105, yaw: -0.3, pitch: 0.4, fovY: 0.56, ortho: false };
    const firstBeforeApply = structuredClone(camera);
    const claimsBefore = cameraClaims;
    assert.equal(render().apply('inspection-2'), true);
    assert.equal(cameraClaims, claimsBefore + 1, 'Apply claims camera against delayed post-Open fit');
    assert.deepEqual(render().transaction!.camera, camA);
    assert.deepEqual(render().visibleKeys, ['b1']);
    render().observeCamera(camA);
    assert.equal(render().rows[1].active, true);

    // Rename active view: never reads camera, preserves stable ID, order, active state, and Restore camera.
    const readsBeforeRename = cameraReads;
    const txBeforeRename = render().transaction;
    assert.equal(render().rename('inspection-2', '  Box A inspect  '), true);
    assert.equal(cameraReads, readsBeforeRename);
    assert.equal(render().transaction, txBeforeRename);
    assert.equal(render().rows[1].id, 'inspection-2');
    assert.equal(render().rows[1].name, 'Box A inspect');
    assert.equal(render().rows[1].active, true);
    assert.equal(doc.inspectionViews![1].id, 'inspection-2');
    assert.equal(doc.inspectionViews![1].name, 'Box A inspect');

    // Update View 1 while View 2 is active: preserves stable ID, name, order, active View 2, and first Restore camera.
    camera = { target: [8, 4, 5], distance: 62, yaw: 0.25, pitch: 0.7, fovY: 0.56, ortho: false };
    const updatedCam = structuredClone(camera);
    assert.equal(render().update('inspection-1'), true);
    assert.equal(render().rows[0].id, 'inspection-1');
    assert.equal(render().rows[0].name, 'All oblique');
    assert.equal(render().rows[1].active, true);
    assert.equal(render().transaction, txBeforeRename);
    assert.deepEqual(doc.inspectionViews![0].camera, updatedCam);
    assert.deepEqual(doc.inspectionViews![0].visibleKeys, ['b1'], 'Update captures currently shown subset');

    // Apply updated View 1, then Restore returns to firstBeforeApply and clears mask.
    assert.equal(render().apply('inspection-1'), true);
    assert.deepEqual(render().transaction!.camera, updatedCam);
    assert.equal(render().restore(), true);
    assert.deepEqual(render().transaction!.camera, firstBeforeApply);
    assert.equal(render().visibleKeys, null);
    assert.equal(render().canRestore, false);

    // Re-update View 1 with both bodies visible so we can test stale/missing/design-hidden bodies next.
    camera = camAll;
    assert.equal(render().update('inspection-1'), true);
    assert.deepEqual(doc.inspectionViews![0].visibleKeys, ['b1', 'b3']);

    // 4. Stale / missing / design-hidden body handling.
    // 4a. Renaming a body's display name keeps stable key 'b1' valid (NOT stale!).
    doc = { ...doc, bodies: { ...doc.bodies, b1: { name: 'Left Bracket Renamed' } } };
    assert.equal(render().rows[0].stale, false);
    assert.equal(render().rows[1].stale, false);

    // 4b. Design-hiding 'b3' clears active display overlay, flags View 1 as stale, refuses Apply without revealing 'b3',
    //     while View 2 (['b1']) stays valid and applicable!
    assert.equal(render().apply('inspection-1'), true);
    bodies = [bodies[0], { ...bodies[1], hidden: true }];
    assert.equal(render().transaction, null, 'authored visibility change clears active overlay');
    assert.equal(render().rows[0].stale, true);
    assert.deepEqual(render().rows[0].hiddenKeys, ['b3']);
    assert.equal(render().rows[1].stale, false);
    assert.equal(render().apply('inspection-1'), false, 'cannot apply view referencing design-hidden body');
    assert.equal(render().transaction, null);
    assert.equal(render().apply('inspection-2'), true, 'unaffected view still applies without revealing b3');
    assert.deepEqual(render().visibleKeys, ['b1']);

    // Unhiding 'b3' restores View 1 cleanly with original ID, camera, and visibleKeys!
    bodies = [bodies[0], { ...bodies[1], hidden: false }];
    assert.equal(render().rows[0].stale, false);
    assert.equal(render().apply('inspection-1'), true);

    // 4c. Deleting 'b3' and adding replacement body 'b5' with same display name: never reconnects by name/index!
    bodies = [bodies[0], { key: 'b5', mesh: {}, hidden: false }];
    assert.equal(render().transaction, null);
    assert.equal(render().rows[0].stale, true);
    assert.deepEqual(render().rows[0].missingKeys, ['b3']);
    assert.equal(render().apply('inspection-1'), false, 'missing body key refuses Apply without moving camera');
    // Explicit Update recovers stale View 1 while keeping its stable ID 'inspection-1' and name.
    assert.equal(render().update('inspection-1'), true);
    assert.equal(render().rows[0].id, 'inspection-1');
    assert.equal(render().rows[0].stale, false);
    assert.deepEqual(doc.inspectionViews![0].visibleKeys, ['b1', 'b5']);
    assert.equal(render().apply('inspection-1'), true);

    // 5. In-flight display conflicts & late-callback checks from #220.
    const staleApply = render().apply;
    const staleRename = render().rename;
    const staleUpdate = render().update;
    reason = 'Section active';
    assert.equal(render().transaction, null, 'blocking mode clears active display overlay');
    assert.equal(render().canRestore, false);
    assert.equal(render().rows.length, 2, 'blocking mode preserves persisted views');
    assert.equal(staleApply('inspection-1'), false);
    assert.equal(staleRename('inspection-1', 'Late rename'), false);
    assert.equal(staleUpdate('inspection-1'), false);
    reason = undefined;
    assert.equal(render().transaction, null, 'exiting blocking mode never auto-restores old camera');

    // Failed persist.commit is atomic.
    allowCommit = false;
    const beforeFailedEdit = structuredClone(doc.inspectionViews);
    assert.equal(render().rename('inspection-1', 'Must not save'), false);
    assert.equal(render().update('inspection-1'), false);
    render().remove('inspection-1');
    assert.deepEqual(doc.inspectionViews, beforeFailedEdit);
    allowCommit = true;

    // Pending Open intent (isCurrent() === false) blocks every callback atomically.
    const capturedBeforeOpen = render();
    isCurrentFlag = false;
    assert.equal(capturedBeforeOpen.apply('inspection-1'), false);
    assert.equal(capturedBeforeOpen.rename('inspection-1', 'Stale open'), false);
    assert.equal(capturedBeforeOpen.update('inspection-1'), false);
    assert.equal(capturedBeforeOpen.capture('Stale capture'), false);
    isCurrentFlag = true;

    // Delete removes view without moving camera or implicit Restore, and next Capture allocates inspection-3.
    assert.equal(render().apply('inspection-2'), true);
    const activeTx = render().transaction;
    render().remove('inspection-2');
    assert.equal(render().transaction, activeTx, 'Delete does not implicitly Restore or move camera');
    assert.equal(render().rows.length, 1);
    assert.equal(render().capture('Third view'), true);
    assert.equal(render().rows[1].id, 'inspection-3', 'new capture never collides with retired or saved IDs');

    // Save -> fresh Open one final time and confirm Render camera, assembly steps, history, and geometry untouched.
    const finalRead = await readStudioFile(encodeStudioFile(doc));
    assert.ok('doc' in finalRead);
    assert.deepEqual(finalRead.doc.inspectionViews?.map(v => v.id), ['inspection-1', 'inspection-3']);
    assert.deepEqual(finalRead.doc.render!.camera, originalRenderCamera);
    assert.deepEqual(finalRead.doc.assemblySteps, originalSteps);
    assert.deepEqual(finalRead.doc.history, originalHistory);
  } finally {
    holder.__inspectionHooks = old;
    await rm(temp, { recursive: true, force: true });
  }
});
