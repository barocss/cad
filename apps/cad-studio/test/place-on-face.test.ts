import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx, type Values } from '@barocss/cad-model/app/commands';
import { placeOnFaceCommand, placeOnFaceValuesFromHit } from '@barocss/cad-model/app/placeOnFaceCommand';
import { encodeStudioFile, readStudioFile } from '@barocss/cad-model/doc';
import { emptyDoc, withNode, type PartInstance, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import { placedDoc } from '@barocss/cad-model/engine/placedDoc';
import { dot } from '@barocss/cad-model/engine/vec3';
import { createCommandHudActions } from '../src/app/commandHudActions';
import type { Active } from '../src/app/commandState';
import { commandApplyReadiness } from '../src/state/commandApply';
import { commandBuildFailure } from '../src/state/commandBuildFailure';
import { createValueStore } from '../src/state/valueStore';
import {
  placeOnFaceIndicatorOf,
  placeOnFaceInstanceTransform,
  raycastPlaceOnFaceViewport,
} from '../src/viewport/placeOnFaceSurface';
import { boundsUnder } from '../src/viewport/instancePose';

const blank: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
function make(id: string, doc: StudioDoc, values: Values): StudioDoc {
  const cmd = commands.find(entry => entry.id === id)!;
  const ctx: Ctx = { ...blank, doc };
  return cmd.build!(ctx, { ...(cmd.defaults?.(ctx) ?? {}), ...values });
}
function bodiesOf(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : res.error.title);
  return res.bodies;
}

test('raycastPlaceOnFaceViewport skips moving body and hidden bodies while hitting wall and cylinder', () => {
  let doc = make('box', emptyDoc(), { w: 30, d: 40, h: 40, x: 0, y: 0, z: 0 });
  doc = make('box', doc, { w: 10, d: 10, h: 10, x: 50, y: 15, z: 15 });
  const bodies = bodiesOf(doc);
  const wallIdx = bodies.findIndex(b => b.mesh.bounds.max[0] <= 31);
  const partIdx = 1 - wallIdx;

  // Ray passes straight through the moving part [50..60] to reach the wall +X at x=30
  const hit = raycastPlaceOnFaceViewport({
    rayOrigin: [100, 20, 20],
    rayDir: [-1, 0, 0],
    sourceBodies: bodies,
    hiddenBodyKeys: new Set(),
    skipBodyKeys: new Set([bodies[partIdx].key]),
    skipInstanceIds: new Set(),
  });
  assert.ok(hit);
  assert.equal(hit.bodyKey, bodies[wallIdx].key);
  assert.ok(Math.abs(hit.point[0] - 30) <= 1e-4);
  assert.ok(dot(hit.normal, [1, 0, 0]) > 1 - 1e-6);

  // Hiding the wall produces null
  const hiddenHit = raycastPlaceOnFaceViewport({
    rayOrigin: [100, 20, 20],
    rayDir: [-1, 0, 0],
    sourceBodies: bodies,
    hiddenBodyKeys: new Set([bodies[wallIdx].key]),
    skipBodyKeys: new Set([bodies[partIdx].key]),
    skipInstanceIds: new Set(),
  });
  assert.equal(hiddenHit, null);
});

test('placeOnFaceIndicatorOf and placeOnFaceInstanceTransform compute live 60fps overlay and instance pose', () => {
  const wallDoc = make('box', emptyDoc(), { w: 30, d: 50, h: 40, x: 0, y: 0, z: 0 });
  const bracketDoc = make('box', emptyDoc(), { w: 10, d: 8, h: 14, x: 0, y: 0, z: 0 });
  const inst: PartInstance = { id: 'i_sensor', name: 'Sensor', doc: bracketDoc, position: [70, 0, 0], rotation: [0, 0, 0] };
  const asmDoc: StudioDoc = { ...wallDoc, instances: [inst] };
  const wallBodies = bodiesOf(wallDoc);
  const instBodies = bodiesOf(placedDoc(inst, asmDoc));

  const hit = raycastPlaceOnFaceViewport({
    rayOrigin: [100, 25, 20],
    rayDir: [-1, 0, 0],
    sourceBodies: wallBodies,
    hiddenBodyKeys: new Set(),
    skipBodyKeys: new Set(),
    skipInstanceIds: new Set([inst.id]),
    instances: [{ id: inst.id, bodies: instBodies }],
  });
  assert.ok(hit);

  const ctx: Ctx = {
    doc: asmDoc,
    bodies: wallBodies,
    selection: { faces: [], edges: [], bodies: [] },
    selectedInstance: { id: inst.id, name: inst.name, bodies: instBodies },
  };
  const values = { ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), hit), gap: 2 };
  const active: Active = { cmd: placeOnFaceCommand, values, preview: 'ok', ctx, placing: true };

  const indicator = placeOnFaceIndicatorOf(active);
  assert.ok(indicator);
  assert.equal(indicator.tracking, true);
  assert.ok(dot(indicator.normal, [1, 0, 0]) > 1 - 1e-6);

  const transforms = placeOnFaceInstanceTransform(active);
  assert.ok(transforms && transforms.has(inst.id));
  const posed = boundsUnder(instBodies[0].mesh.positions, transforms.get(inst.id)!);
  assert.ok(Math.abs(posed.min[0] - 32) <= 1e-4, `expected posed minX=32, got ${posed.min[0]}`);
  assert.ok(Math.abs(posed.max[0] - 46) <= 1e-4, `expected posed maxX=46, got ${posed.max[0]}`);
});

function makePlateWithHole(r: number): StudioDoc {
  let doc = make('box', emptyDoc(), { w: 40, d: 40, h: 5, x: 0, y: 0, z: 0 });
  const plateNode = doc.nodes.length - 1;
  const skIdx = doc.nodes.length;
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [20, 20], radius: r });
  const cylIdx = doc.nodes.length;
  doc = withNode(doc, { kind: 'extrude', sketch: skIdx, height: 9, from: -2 });
  return withNode(doc, { kind: 'difference', parent: { node: plateNode, side: 'solid' }, tool: { node: cylIdx, side: 'solid' } });
}

test('Place on Face (#1230): desktop preview indicator, instance transform, Apply, and .bcad reopen agree on holed plate', async () => {
  const plateDoc = makePlateWithHole(8);
  const blockDoc = make('box', emptyDoc(), { w: 8, d: 8, h: 4, x: 0, y: 0, z: 0 });
  const inst: PartInstance = { id: 'i_block', name: 'Block', doc: blockDoc, position: [70, 0, 0], rotation: [0, 0, 0] };
  const asmDoc: StudioDoc = { ...plateDoc, instances: [inst] };
  const plateBodies = bodiesOf(plateDoc);
  const instBodies = bodiesOf(placedDoc(inst, asmDoc));

  // Sample down along -Z at (29, 20) — 1 mm outside the R=8 hole
  const hit = raycastPlaceOnFaceViewport({
    rayOrigin: [29, 20, 25],
    rayDir: [0, 0, -1],
    sourceBodies: plateBodies,
    hiddenBodyKeys: new Set(),
    skipBodyKeys: new Set(),
    skipInstanceIds: new Set([inst.id]),
    instances: [{ id: inst.id, bodies: instBodies }],
  });
  assert.ok(hit);

  const ctx: Ctx = {
    doc: asmDoc,
    bodies: plateBodies,
    selection: { faces: [], edges: [], bodies: [] },
    selectedInstance: { id: inst.id, name: inst.name, bodies: instBodies },
  };

  // Off mode allows overhang at (29, 20, 5)
  const offValues = { ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), hit), clampToFace: 'no' };
  const offActive: Active = { cmd: placeOnFaceCommand, values: offValues, preview: 'ok', ctx, placing: false };
  const offIndicator = placeOnFaceIndicatorOf(offActive);
  assert.ok(offIndicator);
  assert.ok(Math.abs(offIndicator.point[0] - 29) <= 1e-4);

  // Inside face clamps preview indicator AND live instance transform to (32, 20, 5)
  const onValues = { ...offValues, clampToFace: 'yes' };
  const onActive: Active = { cmd: placeOnFaceCommand, values: onValues, preview: 'ok', ctx, placing: false };
  const onIndicator = placeOnFaceIndicatorOf(onActive);
  assert.ok(onIndicator);
  assert.ok(Math.abs(onIndicator.point[0] - 32) <= 1e-4, `expected clamped indicator X=32, got ${onIndicator.point[0]}`);
  assert.ok(Math.abs(onIndicator.point[1] - 20) <= 1e-4);
  assert.ok(Math.abs(onIndicator.point[2] - 5) <= 1e-4);

  const transforms = placeOnFaceInstanceTransform(onActive);
  assert.ok(transforms && transforms.has(inst.id));
  const previewBounds = boundsUnder(instBodies[0].mesh.positions, transforms.get(inst.id)!);
  assert.ok(Math.abs(previewBounds.min[0] - 28) <= 1e-4);
  assert.ok(Math.abs(previewBounds.max[0] - 36) <= 1e-4);
  assert.ok(Math.abs(previewBounds.min[1] - 16) <= 1e-4);
  assert.ok(Math.abs(previewBounds.max[1] - 24) <= 1e-4);
  assert.ok(Math.abs(previewBounds.min[2] - 5) <= 1e-4);

  // Apply readiness is ready, Apply builds the same placement, and native .bcad reopen agrees
  const ready = commandApplyReadiness(onActive, {
    commandDoc: asmDoc,
    modelCurrent: true,
    bearingRootCurrent: true,
    canChangeDocument: () => true,
  });
  assert.equal(ready.kind, 'ready');
  const appliedDoc = placeOnFaceCommand.build!(ctx, onValues);
  const reopened = await readStudioFile(encodeStudioFile(appliedDoc));
  assert.ok('doc' in reopened, 'error' in reopened ? reopened.error : '');
  const reopenedInst = reopened.doc.instances![0];
  const evaluatedInst = bodiesOf(placedDoc(reopenedInst, reopened.doc))[0];
  assert.ok(Math.abs(evaluatedInst.mesh.bounds.min[0] - 28) <= 1e-4);
  assert.ok(Math.abs(evaluatedInst.mesh.bounds.max[0] - 36) <= 1e-4);
  assert.ok(Math.abs(evaluatedInst.mesh.bounds.min[1] - 16) <= 1e-4);
  assert.ok(Math.abs(evaluatedInst.mesh.bounds.max[1] - 24) <= 1e-4);
  assert.ok(Math.abs(evaluatedInst.mesh.bounds.min[2] - 5) <= 1e-4);
});

test('Place on Face (#1230): unplaceable Inside face refusal clears stale preview/indicator/transform and blocks Apply', () => {
  const plateDoc = makePlateWithHole(17);
  const blockDoc = make('box', emptyDoc(), { w: 8, d: 8, h: 4, x: 0, y: 0, z: 0 });
  const inst: PartInstance = { id: 'i_block', name: 'Block', doc: blockDoc, position: [70, 0, 0], rotation: [0, 0, 0] };
  const asmDoc: StudioDoc = { ...plateDoc, instances: [inst] };
  const plateBodies = bodiesOf(plateDoc);
  const instBodies = bodiesOf(placedDoc(inst, asmDoc));
  const hit = raycastPlaceOnFaceViewport({
    rayOrigin: [2, 2, 25],
    rayDir: [0, 0, -1],
    sourceBodies: plateBodies,
    hiddenBodyKeys: new Set(),
    skipBodyKeys: new Set(),
    skipInstanceIds: new Set([inst.id]),
  })!;
  const ctx: Ctx = {
    doc: asmDoc,
    bodies: plateBodies,
    selection: { faces: [], edges: [], bodies: [] },
    selectedInstance: { id: inst.id, name: inst.name, bodies: instBodies },
  };
  const offValues = { ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), hit), clampToFace: 'no' };
  const activeStore = createValueStore<Active | null>({
    cmd: placeOnFaceCommand,
    values: offValues,
    preview: 'ok',
    ctx,
    placing: false,
  });

  let retired = 0;
  let clearedApply = 0;
  const hudActions = createCommandHudActions({
    commandDoc: asmDoc,
    activeStore,
    preview: { retire: () => { retired++; }, typed: () => {}, publishValues: () => {} },
    pending: { clearApply: () => { clearedApply++; }, clearRepeat: () => {} },
    canChangeDocument: () => true,
    apply: () => {},
    onNotice: () => {},
  });

  // Switching Clamp to face -> Inside face retires any prior Off preview immediately
  hudActions.changeHudValue('clampToFace', 'yes');
  assert.equal(retired, 1);
  assert.equal(clearedApply, 1);

  const clampedValues = activeStore.get()!.values;
  let caught: unknown = null;
  try {
    placeOnFaceCommand.build!(ctx, clampedValues);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, 'expected refusal when 8x8 block cannot fit on R=17 holed plate');
  const friendly = commandBuildFailure(placeOnFaceCommand.id, caught, ctx);
  assert.equal(friendly.title, 'Footprint does not fit inside target face');

  const refusedActive: Active = { cmd: placeOnFaceCommand, values: clampedValues, preview: 'error', error: friendly, ctx, placing: false };
  assert.equal(placeOnFaceIndicatorOf(refusedActive), null);
  assert.equal(placeOnFaceInstanceTransform(refusedActive), null);
  const readiness = commandApplyReadiness(refusedActive, {
    commandDoc: asmDoc,
    modelCurrent: true,
    bearingRootCurrent: true,
    canChangeDocument: () => true,
  });
  assert.equal(readiness.kind, 'blocked');
});
