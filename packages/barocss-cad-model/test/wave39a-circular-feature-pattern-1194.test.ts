import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { commands, type Ctx } from '../src/app/commands';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { editFields } from '../src/app/editFields';
import type { StudioDoc } from '../src/doc/types';

const circFeatPatCmd = commands.find(c => c.id === 'circular-feature-pattern')!;

test('#1194: circular-feature-pattern of a hole (count 6, span 360, Z-axis) around a cylinder flange produces exact 6x volume decrease and valid B-Rep', () => {
  const flangeBase: StudioDoc = {
    parameters: {},
    nodes: [
      { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 40 },
      { kind: 'extrude', sketch: 0, height: 10 },
    ],
  };
  const baseEv = evaluateDoc(flangeBase, 1);
  assert.equal(baseEv.ok, true);
  const baseVol = baseEv.bodies[0].volume!;

  const oneHoleDoc: StudioDoc = {
    parameters: {},
    nodes: [
      ...flangeBase.nodes,
      { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [28, 0], radius: 4 },
    ],
  };
  const oneHoleEv = evaluateDoc(oneHoleDoc, 1);
  assert.equal(oneHoleEv.ok, true, oneHoleEv.ok ? '' : oneHoleEv.error.detail);
  const singleHoleVol = baseVol - oneHoleEv.bodies[0].volume!;
  const expectedSingle = Math.PI * 16 * 10;
  assert.ok(Math.abs(singleHoleVol - expectedSingle) < 1e-2, `single hole vol ${singleHoleVol} vs ${expectedSingle}`);

  const patternedDoc: StudioDoc = {
    parameters: {},
    nodes: [
      ...oneHoleDoc.nodes,
      {
        kind: 'circular-feature-pattern',
        parent: { node: 2, side: 'solid' },
        axis: 'z',
        pivot: [0, 0, 0],
        count: 6,
        span: 360,
        full: true,
      },
    ],
  };
  const patEv = evaluateDoc(patternedDoc, 1);
  assert.equal(patEv.ok, true, patEv.ok ? '' : patEv.error.detail);
  const totalRemoved = baseVol - patEv.bodies[0].volume!;
  assert.ok(
    Math.abs(totalRemoved - 6 * singleHoleVol) < 1e-1,
    `expected 6x single hole volume (${6 * singleHoleVol}), got ${totalRemoved}`,
  );
  const breps = partBreps(patternedDoc);
  assert.ok(breps.length > 0 && breps[0].brep, 'expected B-Rep on evaluated patterned body');
  const rep = checkBrep(breps[0].brep, { strict: true });
  assert.equal(rep.valid, true, rep.issues.join('; '));
});

test('#1194: circular-feature-pattern of a non-rectangular extrude-cut slot (count 4, span 270, custom pivot) evaluates cleanly', () => {
  const pivot: [number, number, number] = [50, 20, 0];
  const baseDoc: StudioDoc = {
    parameters: {},
    nodes: [
      { kind: 'sketch', profile: 'circle', center: [pivot[0], pivot[1]], radius: 45 },
      { kind: 'extrude', sketch: 0, height: 12 },
    ],
  };
  const baseEv = evaluateDoc(baseDoc, 1);
  assert.equal(baseEv.ok, true);
  const baseVol = baseEv.bodies[0].volume!;

  // Non-rectangular stadium / rounded slot cut offset radially from pivot
  const cutDoc: StudioDoc = {
    parameters: {},
    nodes: [
      ...baseDoc.nodes,
      {
        kind: 'sketch',
        profile: 'polygon',
        points: [
          [pivot[0] + 22, pivot[1] - 3],
          [pivot[0] + 34, pivot[1] - 4],
          [pivot[0] + 34, pivot[1] + 4],
          [pivot[0] + 22, pivot[1] + 3],
        ],
      },
      { kind: 'extrude', sketch: 2, height: 14, from: -1 },
      { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } },
    ],
  };
  const cutEv = evaluateDoc(cutDoc, 1);
  assert.equal(cutEv.ok, true, cutEv.ok ? '' : cutEv.error.detail);
  const singleSlotVol = baseVol - cutEv.bodies[0].volume!;
  assert.ok(singleSlotVol > 500);

  const patDoc: StudioDoc = {
    parameters: {},
    nodes: [
      ...cutDoc.nodes,
      {
        kind: 'circular-feature-pattern',
        parent: { node: 4, side: 'solid' },
        axis: 'z',
        axisVector: [0, 0, 1],
        pivot,
        count: 4,
        span: 270,
        full: false,
      },
    ],
  };
  const patEv = evaluateDoc(patDoc, 1);
  assert.equal(patEv.ok, true, patEv.ok ? '' : patEv.error.detail);
  const totalRemoved = baseVol - patEv.bodies[0].volume!;
  assert.ok(
    Math.abs(totalRemoved - 4 * singleSlotVol) < 1e-1,
    `expected 4x slot cut volume (${4 * singleSlotVol}), got ${totalRemoved}`,
  );
  const breps = partBreps(patDoc);
  assert.ok(breps.length > 0 && breps[0].brep, 'expected B-Rep on evaluated slot pattern body');
  const rep = checkBrep(breps[0].brep, { strict: true });
  assert.equal(rep.valid, true, rep.issues.join('; '));
});

test('#1194: circular-feature-pattern command available, build, and History re-edit', () => {
  assert.ok(circFeatPatCmd, 'circular-feature-pattern command must be registered');
  const oneHoleDoc: StudioDoc = {
    parameters: {},
    nodes: [
      { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 36 },
      { kind: 'extrude', sketch: 0, height: 8 },
      { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [24, 0], radius: 3 },
    ],
  };
  const ev = evaluateDoc(oneHoleDoc, 1);
  assert.equal(ev.ok, true);
  const ctx: Ctx = {
    doc: oneHoleDoc,
    bodies: ev.bodies,
    selection: { faces: [], edges: [], bodies: [0] },
  };
  assert.deepEqual(circFeatPatCmd.available(ctx), { ok: true });

  const defaults = circFeatPatCmd.defaults!(ctx);
  const builtDoc = circFeatPatCmd.build!(ctx, { ...defaults, axis: 'z', count: 5, span: 360, px: 0, py: 0, pz: 0 });
  const patNode = builtDoc.nodes[builtDoc.nodes.length - 1];
  assert.equal(patNode.kind, 'circular-feature-pattern');
  assert.equal(patNode.count, 5);

  const builtEv = evaluateDoc(builtDoc, 1);
  assert.equal(builtEv.ok, true, builtEv.ok ? '' : builtEv.error.detail);

  // History re-edit: change count from 5 -> 8 and span from 360 -> 180
  const idx = builtDoc.nodes.length - 1;
  const fields = editFields(builtDoc.nodes, idx);
  const countField = fields.find(f => f.key === 'count' && f.kind === 'number');
  const spanField = fields.find(f => f.key === 'span' && f.kind === 'number');
  assert.ok(countField && countField.kind === 'number');
  assert.ok(spanField && spanField.kind === 'number');

  const editedCountNodes = countField.set(builtDoc.nodes, 8);
  const editedBothNodes = spanField.set(editedCountNodes, 180);
  const editedNode = editedBothNodes[idx];
  assert.equal(editedNode.kind, 'circular-feature-pattern');
  assert.equal(editedNode.count, 8);
  assert.equal(editedNode.span, 180);
  assert.equal(editedNode.full, false);

  const reEv = evaluateDoc({ ...builtDoc, nodes: editedBothNodes }, 1);
  assert.equal(reEv.ok, true, reEv.ok ? '' : reEv.error.detail);
  assert.ok(reEv.bodies[0].volume! < builtEv.bodies[0].volume!, '8 holes must remove more volume than 5 holes');
});
