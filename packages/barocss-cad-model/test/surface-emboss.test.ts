import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { commandById, type Ctx } from '../src/app/commands';
import { editCommand } from '../src/app/editCommand';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, featureLabel, leafBodies, parentsOf, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { fontFromBytes, type FontSource } from '../src/engine/font/source';
import { readStudioDoc } from '../src/engine/migrate';
import { toPartDocument } from '../src/engine/part';
import { captureSignatures } from '../src/engine/references';
import { safeParseCoreModelNode } from '../src/schema';

const solid = (node: number) => ({ node, side: 'solid' as const });
const fontsDir = resolve(import.meta.dirname, '../../../apps/cad-studio/test/fixtures/fonts');

async function realFont(file = 'abeezee/ABeeZee-Regular.ttf'): Promise<FontSource> {
  return fontFromBytes(
    new Uint8Array(readFileSync(resolve(fontsDir, file))),
    { filename: file.split('/').at(-1)!, source: 'Fixture font', license: 'OFL-1.1' },
  );
}

function torusSubdCage(R = 24, r = 10, nu = 8, nv = 8) {
  const positions: number[] = [];
  const faces: number[][] = [];
  for (let i = 0; i < nu; i++) {
    const u = (2 * Math.PI * i) / nu, cu = Math.cos(u), su = Math.sin(u);
    for (let j = 0; j < nv; j++) {
      const v = (2 * Math.PI * j) / nv, rr = R + r * Math.cos(v);
      positions.push(rr * cu, rr * su, r * Math.sin(v));
    }
  }
  for (let i = 0; i < nu; i++) {
    const i1 = (i + 1) % nu;
    for (let j = 0; j < nv; j++) {
      const j1 = (j + 1) % nv;
      faces.push([i * nv + j, i1 * nv + j, i1 * nv + j1, i * nv + j1]);
    }
  }
  return { positions, faces };
}

function sphereDoc(): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [0, -25] },
      { kind: 'arc', start: [0, 25], center: [0, 0], direction: 'cw' },
    ],
  });
  doc = withNode(doc, { kind: 'revolve', sketch: 0, axis: 'y', angle: 360 });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: 5.5,
    plane: { origin: [0, 0, 35], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  return doc;
}

test('surface-emboss on sphere: schema, lowering, emboss/deboss/split-face, and .bcad round-trip', async () => {
  const base = sphereDoc();
  const baseEval = evaluateDoc(base, 1);
  assert.ok(baseEval.ok, JSON.stringify(!baseEval.ok && baseEval.error));
  const baseVol = baseEval.bodies[0].volume!;
  const sphFaces = [...new Set(baseEval.bodies[0].mesh.faces.flatMap(f => f.name.split('+')))];
  assert.ok(sphFaces.length >= 1);

  const candidate: ModelNode = {
    kind: 'surface-emboss',
    parent: solid(1),
    faces: sphFaces,
    sketch: 2,
    mode: 'emboss',
    depth: 3,
    projection: 'along-direction',
    name: 'Polar boss',
  };
  assert.equal(safeParseCoreModelNode(candidate).success, true);

  const embDoc = captureSignatures(withNode(base, candidate), baseEval.bodies);
  assert.equal(leafBodies(embDoc.nodes).length, 1, 'modifies parent body in place');
  assert.deepEqual(parentsOf(embDoc.nodes[3]), [1, 2]);
  assert.match(featureLabel(embDoc.nodes[3], 3, embDoc.nodes), /Surface emboss · Polar boss/);

  const embEval = evaluateDoc(embDoc, 2);
  assert.ok(embEval.ok, JSON.stringify(!embEval.ok && embEval.error));
  assert.equal(embEval.bodies.length, 1);
  assert.ok(embEval.bodies[0].volume! > baseVol + 100);

  // .bcad save/open round-trip
  const encoded = encodeStudioFile(embDoc);
  const loaded = await readStudioFile(encoded);
  assert.ok('doc' in loaded, JSON.stringify('error' in loaded && loaded.error));
  const rtEval = evaluateDoc(loaded.doc, 3);
  assert.ok(rtEval.ok, JSON.stringify(!rtEval.ok && rtEval.error));
  assert.ok(Math.abs(rtEval.bodies[0].volume! - embEval.bodies[0].volume!) < 1e-2);

  // Deboss and split-face
  const debDoc = captureSignatures(withNode(base, {
    kind: 'surface-emboss',
    parent: solid(1),
    faces: sphFaces,
    sketch: 2,
    mode: 'deboss',
    depth: 2,
    projection: 'closest-point',
  }), baseEval.bodies);
  const debEval = evaluateDoc(debDoc, 4);
  assert.ok(debEval.ok, JSON.stringify(!debEval.ok && debEval.error));
  assert.ok(debEval.bodies[0].volume! < baseVol - 30);

  const splDoc = captureSignatures(withNode(base, {
    kind: 'surface-emboss',
    parent: solid(1),
    faces: sphFaces,
    sketch: 2,
    mode: 'split-face',
    projection: 'along-direction',
  }), baseEval.bodies);
  const splEval = evaluateDoc(splDoc, 5);
  assert.ok(splEval.ok, JSON.stringify(!splEval.ok && splEval.error));
  assert.ok(Math.abs(splEval.bodies[0].volume! - baseVol) < 1e-2);

  // Malformed saved node refused on .bcad read
  const bad = JSON.parse(JSON.stringify(embDoc)) as StudioDoc;
  (bad.nodes[3] as { faces: string[] }).faces = [];
  const badRead = readStudioDoc(JSON.stringify(bad));
  assert.ok('error' in badRead);
});

test('surface-emboss with TTF text outline on curved loft body + round-trip', async () => {
  const font = await realFont();
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 24 });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 30 });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 });
  doc = withNode(doc, {
    kind: 'loft',
    sections: [
      { sketch: 0, z: 0 },
      { sketch: 1, z: 22 },
      { sketch: 2, z: 44 },
    ],
    smooth: true,
  });
  const baseEval = evaluateDoc(doc, 1);
  assert.ok(baseEval.ok, JSON.stringify(!baseEval.ok && baseEval.error));
  const baseVol = baseEval.bodies[0].volume!;
  const sideFaces = [...new Set(
    baseEval.bodies[0].mesh.faces
      .filter(f => f.name.includes('side'))
      .map(f => f.name.split('+')[0]),
  )];
  assert.ok(sideFaces.length >= 2);

  const textDoc = captureSignatures(withNode(doc, {
    kind: 'surface-emboss',
    parent: solid(3),
    faces: sideFaces,
    mode: 'emboss',
    depth: 1.5,
    projection: 'along-direction',
    direction: [0, 1, 0],
    text: {
      text: 'HI',
      font,
      size: 11,
      at: [-7, 17],
      tolerance: 0.05,
      plane: { origin: [0, -40, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
  }), baseEval.bodies);

  const textEval = evaluateDoc(textDoc, 2);
  assert.ok(textEval.ok, JSON.stringify(!textEval.ok && textEval.error));
  assert.ok(textEval.bodies[0].volume! > baseVol + 15);
  assert.ok(toPartDocument(textDoc).features.length >= 5);

  const encoded = encodeStudioFile(textDoc);
  const decoded = await readStudioFile(encoded);
  assert.ok('doc' in decoded, JSON.stringify('error' in decoded && decoded.error));
  const rtEval = evaluateDoc(decoded.doc, 3);
  assert.ok(rtEval.ok, JSON.stringify(!rtEval.ok && rtEval.error));
  assert.ok(Math.abs(rtEval.bodies[0].volume! - textEval.bodies[0].volume!) < 1e-2);
});

test('surface-emboss command + history editCommand on SubD curved torus', () => {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'subd', name: 'ring', cage: torusSubdCage(24, 10, 8, 8) });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    center: [24, 0],
    radius: 4.5,
    plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  const baseEval = evaluateDoc(doc, 1);
  assert.ok(baseEval.ok, JSON.stringify(!baseEval.ok && baseEval.error));
  const baseVol = baseEval.bodies[0].volume!;
  const topFaceIndices = baseEval.bodies[0].mesh.faces
    .map((f, idx) => ({ idx, centroid: f.centroid }))
    .filter(x => x.centroid[2] > 1)
    .map(x => ({ body: 0, face: x.idx }));
  assert.ok(topFaceIndices.length >= 2);

  const cmd = commandById('surface-emboss');
  assert.ok(cmd && cmd.build);
  const ctx: Ctx = {
    doc,
    bodies: baseEval.bodies,
    selection: { bodies: [], faces: topFaceIndices, edges: [], sketches: [1] },
  };
  assert.equal(cmd.available(ctx).ok, true);

  const embDoc = cmd.build(ctx, { mode: 'emboss', depth: 1.8, projection: 'along-direction', dx: 0, dy: 0, dz: -1 });
  const embEval = evaluateDoc(embDoc, 2);
  assert.ok(embEval.ok, JSON.stringify(!embEval.ok && embEval.error));
  assert.ok(embEval.bodies[0].volume! > baseVol + 50);

  // History edit switches emboss -> deboss
  const edit = editCommand(2, embDoc.nodes);
  assert.ok(edit && edit.build);
  const debDoc = edit.build({ ...ctx, doc: embDoc }, { mode: 'deboss', depth: 1.5, projection: 'closest-point', dx: 0, dy: 0, dz: 0 });
  const debEval = evaluateDoc(debDoc, 3);
  assert.ok(debEval.ok, JSON.stringify(!debEval.ok && debEval.error));
  assert.ok(debEval.bodies[0].volume! < baseVol - 15, `expected deboss vol (${debEval.bodies[0].volume}) < base (${baseVol}) - 15`);
});
