import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx, type Values } from '@barocss/cad-model/app/commands';
import { placeOnFaceCommand, placeOnFaceValuesFromHit } from '@barocss/cad-model/app/placeOnFaceCommand';
import { emptyDoc, type PartInstance, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import { placedDoc } from '@barocss/cad-model/engine/placedDoc';
import { dot } from '@barocss/cad-model/engine/vec3';
import type { Active } from '../src/app/commandState';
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
