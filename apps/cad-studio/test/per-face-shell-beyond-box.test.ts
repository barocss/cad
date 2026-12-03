import assert from 'node:assert/strict';
import test from 'node:test';
import { commandById } from '@barocss/cad-model/app';
import { encodeStudioFile, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { perFaceWallKey } from '@barocss/cad-model/engine/shellWalls';
import { readDocumentFile } from '../src/files/documentFile';
import { commandNumberRule, featureNumberInvalid, historyNumberRule } from '../src/app/featureNumberInput';
import { iconFor } from '../src/ui/featureIcon';

const placedCapsule: StudioDoc = {
  format: 'barocss-cad-model',
  schema: 3,
  units: 'mm',
  parameters: {},
  outputs: {},
  nextId: 4,
  nodes: [
    {
      id: 'n0',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'arc', start: [0, -10], center: [0, 0], direction: 'ccw' },
        { kind: 'line', start: [10, 0] },
        { kind: 'arc', start: [10, 40], center: [0, 40], direction: 'ccw' },
        { kind: 'line', start: [0, 50] },
      ],
    },
    { id: 'n1', kind: 'revolve', sketch: 0, origin: [0, 0], axis: 'y', angle: 360 },
    { id: 'n2', kind: 'translate', parent: { node: 1, side: 'solid' }, offset: [30, -15, 25] },
    { id: 'n3', kind: 'rotate', parent: { node: 2, side: 'solid' }, axis: 'z', angle: 35, pivot: [30, -15, 25] },
  ],
};

const shellCommand = commandById('shell')!;

test('Studio icons, numeric input validation, and BCAD container round-trip support v2 per-face shell-walls', async () => {
  const evalStock = evaluateDoc(placedCapsule, 1);
  assert.ok(evalStock.ok);
  const topIdx = evalStock.bodies[0]!.mesh.faces.findIndex(f =>
    f.name.split('+').some(m => m.replace(/#\d+$/, '') === 'n1.side2'));
  assert.ok(topIdx >= 0);

  const ctx = { doc: placedCapsule, bodies: evalStock.bodies, selection: { bodies: [], faces: [{ body: 0, face: topIdx }], edges: [] } };
  const built = shellCommand.build!(ctx, {
    wallMode: 'per-face',
    [perFaceWallKey('n1.side0')]: 4,
    [perFaceWallKey('n1.side1')]: 2,
  });
  const node = built.nodes[4]!;
  assert.equal(node.kind, 'shell-walls');
  assert.equal(iconFor(node), 'cad-shell');

  const cmdRule = commandNumberRule('shell', perFaceWallKey('n1.side0'));
  assert.equal(cmdRule, 'positive');
  assert.equal(featureNumberInvalid(0, cmdRule!), true);
  assert.equal(featureNumberInvalid(2.5, cmdRule!), false);

  const histRule = historyNumberRule(built.nodes, 4, perFaceWallKey('n1.side0'));
  assert.equal(histRule, 'positive');
  assert.equal(featureNumberInvalid(-1, histRule!), true);
  assert.equal(featureNumberInvalid(4, histRule!), false);

  // BCADPACK container Save -> Open round-trip preserves v2 shell-walls with zero notes.
  const bytes = encodeStudioFile(built);
  const file = new File([Buffer.from(bytes)], 'placed-capsule-per-face.bcad', { type: 'application/octet-stream' });
  const opened = await readDocumentFile(file, () => true);
  assert.ok(opened && 'doc' in opened);
  assert.deepEqual(opened.notes, []);
  assert.deepEqual(opened.doc.nodes, built.nodes);

  // Unsupported version or corrupted v2 fields fail cleanly on file open.
  const badBytes = new TextEncoder().encode(JSON.stringify({
    ...built,
    nodes: [...built.nodes.slice(0, 4), { ...node, version: 99 }],
  }));
  const badFile = new File([Buffer.from(badBytes)], 'bad-shell-v99.bcad', { type: 'application/json' });
  const refused = await readDocumentFile(badFile, () => true);
  assert.ok(refused && 'error' in refused);
  assert.match(refused.error, /unsupported version/i);
});
