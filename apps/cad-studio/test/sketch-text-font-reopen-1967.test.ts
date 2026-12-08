import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { starterDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { createSketchTextShape, sketchTextShapeError } from '@barocss/cad-model/sketch';
import { FontUpload } from '../src/app/fontUpload.ts';
import { DEFAULT_SKETCH_FONT_NAME } from '../src/app/defaultSketchFont.ts';
import { prepareSketchLaunch, resolveReopenedFaceOutline } from '../src/sketch/sketchLaunch.ts';

const controllerSrc = readFileSync(resolve(process.cwd(), 'src/app/controllers/useStudioSessionController.ts'), 'utf8');

test('#1967 bundled default Sketch Text font loads cleanly into a valid SketchTextShape', async () => {
  const fontPath = resolve(process.cwd(), 'public/fonts', DEFAULT_SKETCH_FONT_NAME);
  const bytes = readFileSync(fontPath);
  assert.ok(bytes.byteLength > 10_000, 'expected bundled TrueType font bytes');

  const uploader = new FontUpload();
  const session = {};
  uploader.sync(session);
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const font = await uploader.load(session, {
    name: DEFAULT_SKETCH_FONT_NAME,
    size: bytes.byteLength,
    arrayBuffer: async () => arrayBuffer,
  });
  assert.ok(font);
  assert.equal(font.filename, DEFAULT_SKETCH_FONT_NAME);

  const shape = createSketchTextShape({ text: 'CAD', font, size: 12, at: [10, 10] });
  assert.equal(sketchTextShapeError(shape), null);
  uploader.sync(null);
});

test('#1967 resolveReopenedFaceOutline recovers host face outline even after downstream Extrude + Union', () => {
  const baseDoc = starterDoc();
  const evBase = evaluateDoc(baseDoc, 0);
  assert.ok(evBase.ok);
  const bodyIdx = 0;
  const topFaceIdx = evBase.bodies[bodyIdx].mesh.faces.findIndex(
    f => f.kind === 'plane' && f.normal[2] > 0.99,
  );
  assert.ok(topFaceIdx >= 0, 'expected top planar face on starterDoc');

  const launched = prepareSketchLaunch({
    command: 'sketch',
    doc: baseDoc,
    ctx: { doc: baseDoc, bodies: evBase.bodies, selection: { faces: [{ body: bodyIdx, face: topFaceIdx }], edges: [], bodies: [] } },
    hasPlacedSelection: false,
  });
  assert.ok(launched.ok);
  const hostRef = launched.sketch.base!;
  const plane = launched.sketch.plane;

  // Commit a circle sketch on that face + Extrude + Union (consuming the original host body)
  let doc: StudioDoc = withNode(baseDoc, {
    kind: 'sketch',
    profile: 'circle',
    center: [16, 16],
    radius: 5,
    plane,
    on: hostRef,
  });
  const sketchIndex = doc.nodes.length - 1;
  doc = withNode(doc, { kind: 'extrude', sketch: sketchIndex, height: 8 });
  const extIndex = doc.nodes.length - 1;
  doc = withNode(doc, { kind: 'union', left: hostRef, right: { node: extIndex, side: 'solid' } });

  const evFinal = evaluateDoc(doc, 0);
  assert.ok(evFinal.ok);
  assert.equal(evFinal.bodies.some(b => b.ref?.node === hostRef.node), false, 'host body should be consumed by union');

  const outline = resolveReopenedFaceOutline(doc, sketchIndex, hostRef, plane, evFinal.bodies);
  assert.ok(outline && outline.length >= 2, `expected outer rectangle + hole outlines on reopened face sketch, got ${outline?.length}`);
});

test('#1967 modelDims stays hidden during pendingSketchLaunch handoff', () => {
  assert.match(controllerSrc, /if \(sketch \|\| active \|\| pendingSketchLaunch \|\| drawing \|\| rendering/);
});
