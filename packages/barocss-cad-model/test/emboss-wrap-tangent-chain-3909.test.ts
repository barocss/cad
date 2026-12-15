import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkBrep } from '@barocss/cad';
import { commandById, type Ctx } from '../src/app/commands';
import { editCommand } from '../src/app/editCommand';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { fontFromBytes } from '../src/engine/font/source';
import { partSnapshot } from '../src/engine/part';
import { captureSignatures } from '../src/engine/references';
import { surfaceEmbossNodeProblem } from '../src/doc/surfaceEmboss';
import { safeParseCoreModelNode } from '../src/schema';

const solid = (node: number) => ({ node, side: 'solid' as const });
const fontsDir = resolve(import.meta.dirname, 'fixtures/fonts');

function roundedCornerDoc(): StudioDoc {
  const leg = 20, rOut = 12, rIn = 6, height = 24;
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [rIn, -leg] },
      { kind: 'line', start: [rOut, -leg] },
      { kind: 'arc', start: [rOut, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, rOut] },
      { kind: 'line', start: [-leg, rOut] },
      { kind: 'line', start: [-leg, rIn] },
      { kind: 'arc', start: [0, rIn], center: [0, 0], direction: 'cw' },
      { kind: 'line', start: [rIn, 0] },
    ],
    sideTags: { outer: ['end1', 'plane1', 'arc_fillet', 'plane2', 'end2', 'in_plane2', 'in_arc', 'in_plane1'] },
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-12, -3], max: [12, 3] });
  return doc;
}

test('#3909 [model-1]: tangentChain + wrap + offsetX/offsetY/rotationDeg save/reopen/replay determinism & default-0 serialization omission', async () => {
  const base = roundedCornerDoc();
  const baseEval = evaluateDoc(base, 1);
  assert.ok(baseEval.ok, JSON.stringify(!baseEval.ok && baseEval.error));
  const baseVol = baseEval.bodies[0].volume!;

  const filletFaceIdx = baseEval.bodies[0].mesh.faces.findIndex(f => f.name.includes('arc_fillet'));
  assert.ok(filletFaceIdx >= 0, 'expected arc_fillet mesh face');

  const cmd = commandById('surface-emboss');
  assert.ok(cmd && cmd.build);
  const ctx: Ctx = {
    doc: base,
    bodies: baseEval.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: filletFaceIdx }], edges: [], sketches: [2] },
  };

  // Default 0 placement omits offsetX/offsetY/rotationDeg from serialized node (100% backwards compatibility!)
  const defaultDoc = cmd.build(ctx, {
    source: 'sketch',
    mode: 'emboss',
    depth: 1.5,
    projection: 'wrap',
    tangentChain: 'true',
    offsetX: 0,
    offsetY: 0,
    rotationDeg: 0,
  });
  const defaultNode = defaultDoc.nodes[3] as Extract<ModelNode, { kind: 'surface-emboss' }>;
  assert.equal(defaultNode.projection, 'wrap');
  assert.equal(defaultNode.tangentChain, true);
  assert.equal('offsetX' in defaultNode, false);
  assert.equal('offsetY' in defaultNode, false);
  assert.equal('rotationDeg' in defaultNode, false);
  assert.equal(safeParseCoreModelNode(defaultNode).success, true);

  // Edit to add non-zero offsetX, offsetY, rotationDeg and verify strict B-Rep + .bcad save/reopen replay
  const edit = editCommand(3, defaultDoc.nodes);
  assert.ok(edit && edit.build);
  const placedDoc = edit.build({ ...ctx, doc: defaultDoc }, {
    mode: 'emboss',
    depth: 1.5,
    projection: 'wrap',
    tangentChain: 'true',
    offsetX: 3.5,
    offsetY: -2,
    rotationDeg: 15,
  });
  const placedNode = placedDoc.nodes[3] as Extract<ModelNode, { kind: 'surface-emboss' }>;
  assert.equal(placedNode.offsetX, 3.5);
  assert.equal(placedNode.offsetY, -2);
  assert.equal(placedNode.rotationDeg, 15);

  const placedEval = evaluateDoc(placedDoc, 2);
  assert.ok(placedEval.ok, JSON.stringify(!placedEval.ok && placedEval.error));
  assert.ok(placedEval.bodies[0].volume! > baseVol + 150);
  const partOut = partSnapshot(placedDoc);
  assert.equal(checkBrep(partOut.outputs[0].brep, { strict: true }).valid, true);

  // Save/reopen round-trip produces exact identical volume
  const encoded = encodeStudioFile(placedDoc);
  const loaded = await readStudioFile(encoded);
  assert.ok('doc' in loaded, JSON.stringify('error' in loaded && loaded.error));
  const replayEval = evaluateDoc(loaded.doc, 3);
  assert.ok(replayEval.ok, JSON.stringify(!replayEval.ok && replayEval.error));
  assert.ok(Math.abs(replayEval.bodies[0].volume! - placedEval.bodies[0].volume!) < 1e-4);
});

test('#3909 [model-2]: upfront finite validation rejects NaN/Infinity on offsetX, offsetY, rotationDeg', () => {
  const validNode: Extract<ModelNode, { kind: 'surface-emboss' }> = {
    kind: 'surface-emboss',
    parent: solid(1),
    faces: ['n1.arc_fillet'],
    sketch: 2,
    mode: 'emboss',
    depth: 1.5,
    projection: 'wrap',
    tangentChain: true,
    offsetX: 2,
    offsetY: -1,
    rotationDeg: 45,
  };
  assert.equal(surfaceEmbossNodeProblem(validNode), null);
  assert.match(surfaceEmbossNodeProblem({ ...validNode, offsetX: Number.NaN }) ?? '', /offsetX/);
  assert.match(surfaceEmbossNodeProblem({ ...validNode, offsetY: Infinity }) ?? '', /offsetY/);
  assert.match(surfaceEmbossNodeProblem({ ...validNode, rotationDeg: -Infinity }) ?? '', /rotationDeg/);
  assert.equal(safeParseCoreModelNode({ ...validNode, offsetX: Number.NaN }).success, false);
  // Schema parity (#1032): faces: [] is rejected for non-wrap modes, allowed for wrap mode
  assert.equal(safeParseCoreModelNode({ ...validNode, projection: 'along-direction', faces: [] }).success, false);
  assert.equal(safeParseCoreModelNode({ ...validNode, projection: 'closest-point', faces: [] }).success, false);
  assert.equal(safeParseCoreModelNode({ ...validNode, projection: 'wrap', faces: [] }).success, true);
});

test('#3909 [model-3]: multi-glyph TTF text wraps seamlessly across G1 tangent face chain with strict B-Rep', async () => {
  const font = await fontFromBytes(
    new Uint8Array(readFileSync(resolve(fontsDir, 'abeezee/ABeeZee-Regular.ttf'))),
    { filename: 'ABeeZee-Regular.ttf', source: 'Fixture font', license: 'OFL-1.1' },
  );
  const base = roundedCornerDoc();
  const baseEval = evaluateDoc(base, 1);
  assert.ok(baseEval.ok, JSON.stringify(!baseEval.ok && baseEval.error));
  const baseVol = baseEval.bodies[0].volume!;
  const filletFace = baseEval.bodies[0].mesh.faces.find(f => f.name.includes('arc_fillet'))?.name.split('+')[0];
  assert.ok(filletFace, 'expected arc_fillet face name');

  const textDoc = captureSignatures(withNode(base, {
    kind: 'surface-emboss',
    parent: solid(1),
    faces: [filletFace],
    mode: 'emboss',
    depth: 1.2,
    projection: 'wrap',
    tangentChain: true,
    offsetX: -12,
    offsetY: -4,
    text: {
      text: 'CAD',
      font,
      size: 10,
      tolerance: 0.08,
    },
  }), baseEval.bodies);
  const ev = evaluateDoc(textDoc, 2);
  assert.ok(ev.ok, JSON.stringify(!ev.ok && ev.error));
  const embBody = ev.bodies[ev.bodies.length - 1];
  assert.ok(embBody.volume! > baseVol + 40, `wrapped TTF text adds positive volume across G1 tangent chain (delta=${(embBody.volume! - baseVol).toFixed(2)})`);
  const partOut = partSnapshot(textDoc);
  const embOut = partOut.outputs[partOut.outputs.length - 1];
  assert.equal(checkBrep(embOut.brep, { strict: true }).valid, true);
  assert.equal(embOut.surfaceEmboss?.tangentChainExpanded, true);
  assert.equal(embOut.surfaceEmboss?.targetFaces.length, 3);
});
