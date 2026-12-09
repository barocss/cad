import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '@barocss/cad-model/app';
import { rectanglePart } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import type { Active } from '../src/app/commandState';
import { newFilletActive, pickedFilletSelection, prepareFilletPick, replaceFilletSelection } from '../src/app/filletFamily';
import { edgePickRadius } from '../src/viewport/edgePickRadius';
import { sceneSelection } from '../src/viewport/sceneSelection';

function boxContext(): Ctx {
  const doc = rectanglePart(30, 12, 6);
  const res = evaluateDoc(doc, 0);
  assert.ok(res.ok);
  return { doc, bodies: res.bodies, selection: { faces: [], edges: [], bodies: [] } };
}

test('edgePickRadius widens hit tolerance for edge filter and active edge-finishing commands', () => {
  assert.equal(edgePickRadius('edge', true, false), 10);
  assert.equal(edgePickRadius('edge', false, false), 10);
  assert.equal(edgePickRadius('all', true, true), 9);
  assert.equal(edgePickRadius('all', false, true), 10);
  assert.equal(edgePickRadius('all', true, false), 6);
  assert.equal(edgePickRadius('all', false, false), 8);
});

test('sceneSelection enables edgePickPriority for Fillet edge mode and Chamfer', () => {
  const noop = () => {};
  const base: Parameters<typeof sceneSelection>[0] = {
    display: { selection: { faces: [], edges: [], bodies: [] }, hoverBody: null },
    actions: {
      onPick: noop, onDoubleClickInstance: noop, onPickBody: noop, onDoubleClickFace: noop,
      onPickChain: noop, onBoxSelect: noop, onLassoSelect: noop, onSelectOther: noop,
      onContextMenu: noop, onPickProfile: noop,
    },
    historyPreview: false,
    draftFace: null,
    finishEdge: undefined,
    proposedInstances: undefined,
    filter: 'all',
    command: { active: false, edgeFillet: false },
    bandRailsAvailable: false,
    meshBoxCrossing: false,
  };
  assert.equal(sceneSelection(base).edgePickPriority, false);
  assert.equal(sceneSelection({ ...base, command: { active: true, edgeFillet: true } }).edgePickPriority, true);
  assert.equal(sceneSelection({ ...base, command: { active: true, edgeFillet: false, chamfer: true } }).edgePickPriority, true);
});

test('Fillet edge mode accumulates and toggles edges without Shift', () => {
  const ctx = boxContext();
  ctx.selection.edges = [{ body: 0, edge: 0 }];
  const active = newFilletActive('edge', ctx, { radius: 1 });

  // Clicking a second edge without Shift (additive=false) adds it to the selection.
  const added = pickedFilletSelection(active, { face: null, edge: { body: 0, edge: 1 } }, false);
  assert.deepEqual(added?.edges, [{ body: 0, edge: 0 }, { body: 0, edge: 1 }]);

  // Clicking an already picked edge without Shift toggles it off.
  const toggledOff = pickedFilletSelection({ ...active, ctx: { ...active.ctx, selection: added! } }, { face: null, edge: { body: 0, edge: 0 } }, false);
  assert.deepEqual(toggledOff?.edges, [{ body: 0, edge: 1 }]);
});

test('Chamfer supports live additive edge picking without Shift and updates active selection', () => {
  const ctx = boxContext();
  ctx.selection.edges = [{ body: 0, edge: 0 }];
  const chamferCmd = commands.find(c => c.id === 'chamfer')!;
  let active: Active = {
    cmd: chamferCmd,
    ctx,
    values: { ...(chamferCmd.defaults?.(ctx) ?? {}), distance: 1 },
    preview: 'ok',
  };

  // Build chamfer preview body to prove source-body mapping works through preview geometry.
  const previewDoc = chamferCmd.build!(active.ctx, active.values);
  const previewEval = evaluateDoc(previewDoc, 1);
  assert.ok(previewEval.ok);
  const previewBody = previewEval.bodies.find(b => b.ref?.node === previewDoc.nodes.length - 1)!;
  assert.ok(previewBody);

  // Pick another unchanged edge from the chamfer preview without holding Shift.
  const targetEdgeName = ctx.bodies[0].mesh.edges[2].names;
  const previewEdgeIdx = previewBody.mesh.edges.findIndex(
    e => e.names.length === targetEdgeName.length && e.names.every((n, i) => n === targetEdgeName[i]),
  );
  assert.ok(previewEdgeIdx >= 0, 'unchanged edge exists on chamfer preview');

  let applyCleared = false;
  const nextSelection = prepareFilletPick(
    active,
    [previewBody],
    { face: null, edge: { body: 0, edge: previewEdgeIdx } },
    false,
    () => { applyCleared = true; },
  );
  assert.equal(applyCleared, true);
  assert.deepEqual(nextSelection?.edges, [{ body: 0, edge: 0 }, { body: 0, edge: 2 }]);

  let retired = false;
  replaceFilletSelection({
    current: () => active,
    context: () => ctx,
    retire: () => { retired = true; },
    clearApply: () => {},
    select: () => {},
    set: a => { active = a; },
  }, nextSelection!);
  assert.equal(retired, true);
  assert.deepEqual(active.ctx.selection.edges, [{ body: 0, edge: 0 }, { body: 0, edge: 2 }]);
  assert.equal(active.preview, 'busy');
});
