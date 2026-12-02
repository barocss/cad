import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { checkBrep, evaluateCurve } from '@barocss/cad';
import { commandById, type Ctx } from '../src/app/commands';
import { explodeTextCommand, explodeTextNodeInDoc } from '../src/app/explodeTextCommand';
import { emptyDoc, withNode, type ModelNode, type SketchNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { fontFromBytes, type FontSource } from '../src/engine/font/source';
import { pinBlobs } from '../src/engine/blobs';
import { captureSignatures } from '../src/engine/references';
import { SketchNodeSchema, StudioDocEnvelopeSchema } from '../src/schema';
import { sketchDxf } from '../src/sketch/dxf';
import {
  createSketchTextShape,
  explodeSketchDraftText,
  explodeSketchTextShape,
  textShapePreviewOutlines,
} from '../src/sketch/explodeText';
import { offsetShape } from '../src/sketch/offset';
import { profileOf } from '../src/sketch/loops';
import { xyPlane } from '../src/sketch/plane';
import { sketchShapes } from '../src/sketch/reopen';
import { trimAt } from '../src/sketch/trim';
import type { SketchShape, SketchState } from '../src/sketch/types';

const FONTS_DIR = resolve(import.meta.dirname, '../../../apps/cad-studio/test/fixtures/fonts');

async function loadFixtureFont(relPath: string, filename: string): Promise<{ font: FontSource; release: () => void }> {
  const bytes = new Uint8Array(readFileSync(resolve(FONTS_DIR, relPath)));
  const font = await fontFromBytes(bytes, { filename });
  const release = pinBlobs([font.blob]);
  return { font, release };
}

test('Explode Text preserves outer contours, inner holes (AB8O), and exact cubic NURBS curves', async t => {
  const { font, release } = await loadFixtureFont('abeezee/ABeeZee-Regular.ttf', 'ABeeZee-Regular.ttf');
  t.after(release);

  const shape = createSketchTextShape({
    text: 'AB8O',
    font,
    size: 16,
    at: [5, 10],
    tolerance: 0.01,
  });

  const exploded = explodeSketchTextShape(shape, { curveMode: 'arcs-and-lines' });
  // A: 1 outer + 1 hole; B: 1 outer + 2 holes; 8: 1 outer + 2 holes; O: 1 outer + 1 hole
  assert.equal(exploded.outerShapes.length, 4);
  assert.equal(exploded.holeShapes.length, 6);
  assert.equal(exploded.shapes.length, 10);
  assert.ok(exploded.cubicCurves.length > 0, 'emits exact quadratic-to-cubic BSpline NURBS curves');

  for (const curve of exploded.cubicCurves) {
    assert.equal(curve.degree, 3);
    assert.ok(curve.controlPoints.length >= 4 && curve.controlPoints.length <= 64);
    const p0 = evaluateCurve(curve, curve.knots[0]);
    const p1 = evaluateCurve(curve, curve.knots[curve.knots.length - 1]);
    assert.ok(Number.isFinite(p0[0]) && Number.isFinite(p0[1]));
    assert.ok(Number.isFinite(p1[0]) && Number.isFinite(p1[1]));
  }

  const preview = textShapePreviewOutlines(shape);
  assert.ok(preview);
  assert.equal(preview.outer.length, 4);
  assert.equal(preview.holes.length, 6);
});

test('Explode Text supports CJK glyphs with inner holes across Nanum fonts', async t => {
  const gothic = await loadFixtureFont('nanum-gothic/NanumGothic-Regular.ttf', 'NanumGothic-Regular.ttf');
  t.after(gothic.release);
  const myeongjo = await loadFixtureFont('nanum-myeongjo/NanumMyeongjo-Regular.ttf', 'NanumMyeongjo-Regular.ttf');
  t.after(myeongjo.release);

  for (const font of [gothic.font, myeongjo.font]) {
    const shape = createSketchTextShape({
      text: '한',
      font,
      size: 20,
      at: [0, 0],
      tolerance: 0.02,
    });
    const res = explodeSketchTextShape(shape);
    assert.ok(res.outerShapes.length >= 2, `${font.filename}: expected multiple outer contours for 한`);
    assert.ok(res.holeShapes.length >= 1, `${font.filename}: expected inner hole for ㅇ/ㅎ in 한`);
    assert.ok(res.cubicCurves.length > 0);
  }
});

test('Exploded sketch text profiles work in Extrude, Cut, Surface Emboss, Offset, Trim, and DXF export with strict B-rep', async t => {
  const { font, release } = await loadFixtureFont('abeezee/ABeeZee-Regular.ttf', 'ABeeZee-Regular.ttf');
  t.after(release);

  const textShape = createSketchTextShape({
    text: 'AB8O',
    font,
    size: 14,
    at: [8, 12],
    tolerance: 0.02,
  });

  // 1. Draft explosion inside SketchState
  const draftBefore: SketchState = {
    tool: 'text',
    shape: textShape,
    done: [],
    plane: xyPlane(),
  };
  const draftResult = explodeSketchDraftText(draftBefore);
  assert.ok(!('error' in draftResult));
  assert.equal(draftResult.explodedCount, 1);
  assert.equal(draftResult.shapes.length, 10);
  const allDraftShapes = [...(draftResult.state.done ?? []), ...(draftResult.state.shape ? [draftResult.state.shape] : [])];
  assert.equal(allDraftShapes.length, 10);

  // 2. Offset an exploded letter outer contour
  const offsetRes = offsetShape(draftResult.shapes[0], -0.2);
  assert.ok(!('error' in offsetRes), `offset failed: ${'error' in offsetRes ? offsetRes.error : ''}`);

  // 3. Trim test across an exploded contour (cut an edge with a horizontal line)
  const oOuter = draftResult.shapes.find(s => s.points.length >= 4 && !s.ids?.some(id => id.includes('h'))) ?? draftResult.shapes[0];
  const xs = oOuter.points.map(p => p[0]);
  const ys = oOuter.points.map(p => p[1]);
  const midX = (Math.min(...xs) + Math.max(...xs)) / 2;
  const midY = (Math.min(...ys) + Math.max(...ys)) / 2;
  const cutter: SketchShape = { kind: 'polygon', closed: false, points: [[Math.min(...xs) - 2, midY], [Math.max(...xs) + 2, midY]] };
  const trimTarget = oOuter.points.reduce((best, p) => (Math.abs(p[1] - midY) < Math.abs(best[1] - midY) ? p : best), oOuter.points[0]);
  const trimRes = trimAt([oOuter, cutter], [trimTarget[0], trimTarget[1]], 1.0);
  assert.ok(!('error' in trimRes), `trimAt failed: ${'error' in trimRes ? trimRes.error : ''}`);
  assert.ok(trimRes.shapes.some(s => s.kind === 'polygon' && !s.closed), 'trim opens a segment of exploded text contour');

  // 4. SketchNode (profile: 'text') validated + exploded in ONE doc mutation -> Extrude -> Cut -> strict B-rep
  const unexplodedSketch: SketchNode = {
    kind: 'sketch',
    profile: 'text',
    texts: [{ text: 'AB8O', font, size: 14, at: [8, 12], tolerance: 0.02 }],
  };
  let doc = withNode(emptyDoc(), unexplodedSketch);
  // Schema validates unexploded text sketch
  assert.ok(StudioDocEnvelopeSchema.safeParse(doc).success, 'StudioDocEnvelopeSchema accepts doc');
  assert.ok(SketchNodeSchema.safeParse(doc.nodes[0]).success, 'SketchNodeSchema accepts sketch profile: "text"');

  // Pre-explode DXF export works
  const preExplodeDxf = sketchDxf(doc.nodes[0] as SketchNode, doc.parameters);
  assert.ok(preExplodeDxf.bytes.byteLength > 100);

  // Command registration & single-mutation explode
  assert.equal(commandById('explode-text'), explodeTextCommand);
  const ctx: Ctx = { doc, bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [0] } };
  assert.equal(explodeTextCommand.available(ctx).ok, true);
  doc = explodeTextCommand.build!(ctx, explodeTextCommand.defaults!(ctx));
  assert.ok(SketchNodeSchema.safeParse(doc.nodes[0]).success, 'SketchNodeSchema accepts exploded loop sketch');

  const explodedNode = doc.nodes[0] as SketchNode;
  assert.equal(explodedNode.profile, 'loop');
  assert.ok((explodedNode.regions?.length ?? 0) === 3); // 1 main + 3 regions = 4 letters
  assert.ok((explodedNode.holes?.length ?? 0) === 6); // 6 inner holes

  // Reopening exploded sketch recovers all 10 editable closed polygons
  const reopened = sketchShapes(explodedNode, doc.parameters);
  const allReopened = [...reopened.done, ...(reopened.shape ? [reopened.shape] : [])].filter(s => s.kind === 'polygon');
  assert.equal(allReopened.length, 10);

  // Post-explode DXF export
  const postExplodeDxf = sketchDxf(explodedNode, doc.parameters);
  assert.ok(postExplodeDxf.bytes.byteLength > 200);

  // Extrude exploded text sketch directly
  const extrudeDoc = withNode(doc, { kind: 'extrude', sketch: 0, height: 4 } as ModelNode);
  const evExtrude = evaluateDoc(extrudeDoc, 0, 8, true);
  assert.equal(evExtrude.ok, true, `extrude failed: ${evExtrude.ok ? '' : evExtrude.error.hint}`);
  const brepsExtrude = partBreps(extrudeDoc);
  assert.equal(brepsExtrude.length, 1);
  const extrudeCheck = checkBrep(brepsExtrude[0].brep, { strict: true });
  assert.equal(extrudeCheck.valid, true, `strict checkBrep on extruded text failed: ${JSON.stringify(extrudeCheck)}`);

  // Cut exploded text contours into a backing plate
  const { id: _oldId, ...explodedForCut } = explodedNode as SketchNode & { id?: string };
  let cutDoc: StudioDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [70, 40] });
  cutDoc = withNode(cutDoc, { kind: 'extrude', sketch: 0, height: 10 });
  cutDoc = withNode(cutDoc, explodedForCut as SketchNode); // index 2
  cutDoc = withNode(cutDoc, { kind: 'extrude', sketch: 2, height: 5, from: 7 }); // index 3 (tool protruding past top face)
  cutDoc = withNode(cutDoc, {
    kind: 'difference',
    parent: { node: 1, side: 'solid' },
    tool: { node: 3, side: 'solid' },
  } as ModelNode);
  const evCut = evaluateDoc(cutDoc, 0, 8, true);
  assert.equal(evCut.ok, true, `cut failed: ${evCut.ok ? '' : JSON.stringify(evCut.error)}`);
  const cutBreps = partBreps(cutDoc);
  assert.equal(cutBreps.length, 1);
  const cutCheck = checkBrep(cutBreps[0].brep, { strict: true });
  assert.equal(cutCheck.valid, true, `strict checkBrep on cut text plate failed: ${JSON.stringify(cutCheck)}`);

  // Surface Emboss on cylinder using exploded letter 'O' (kept off the x=0 cylinder seam)
  const oOnly = createSketchTextShape({ text: 'O', font, size: 10, at: [2, 15], tolerance: 0.05 });
  const oExploded = explodeSketchTextShape(oOnly);
  const oBuilt = profileOf(oExploded.shapes);
  assert.ok(!('error' in oBuilt));

  let embossDoc: StudioDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 24 });
  embossDoc = withNode(embossDoc, { kind: 'extrude', sketch: 0, height: 40 });
  const evCyl = evaluateDoc(embossDoc, 0, 8, false);
  assert.equal(evCyl.ok, true);
  const wallFaces = [...new Set(
    evCyl.bodies[0].mesh.faces
      .filter(f => f.name.includes('side'))
      .map(f => f.name.split('+')[0]),
  )];
  assert.ok(wallFaces.length >= 1, 'cylinder side face present');
  embossDoc = withNode(embossDoc, {
    ...oBuilt.node,
    plane: { origin: [0, -30, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
  } as SketchNode); // index 2
  embossDoc = captureSignatures(withNode(embossDoc, {
    kind: 'surface-emboss',
    parent: { node: 1, side: 'solid' },
    faces: wallFaces,
    sketch: 2,
    mode: 'emboss',
    depth: 1.5,
    projection: 'along-direction',
    direction: [0, 1, 0],
    name: 'exploded-emboss',
  } as ModelNode), evCyl.bodies);
  const evEmboss = evaluateDoc(embossDoc, 0, 8, true);
  assert.equal(evEmboss.ok, true, `surface-emboss failed: ${evEmboss.ok ? '' : JSON.stringify(evEmboss.error)}`);
  const embossBreps = partBreps(embossDoc);
  assert.equal(embossBreps.length, 1);
  const embossCheck = checkBrep(embossBreps[0].brep, { strict: true });
  assert.equal(embossCheck.valid, true, `strict checkBrep on surface-emboss text failed: ${JSON.stringify(embossCheck)}`);
});

test('explodeTextNodeInDoc converts standalone TextNode (with downstream parent shift) and mixed SketchNode with texts', async t => {
  const { font, release } = await loadFixtureFont('abeezee/ABeeZee-Regular.ttf', 'ABeeZee-Regular.ttf');
  t.after(release);

  // Mixed sketch: rectangle enclosing a holeless glyph 'L'
  const mixedSketch: SketchNode = {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [60, 40],
    texts: [{ text: 'L', font, size: 12, at: [20, 14], tolerance: 0.02 }],
  };
  const mixedDoc = withNode(emptyDoc(), mixedSketch);
  const mixedExploded = explodeTextNodeInDoc(mixedDoc, 0);
  const mixedOut = mixedExploded.doc.nodes[0] as SketchNode;
  assert.equal(mixedOut.profile, 'loop');
  assert.equal(mixedOut.texts, undefined);
  assert.ok((mixedOut.holes?.length ?? 0) >= 1, 'L becomes a hole inside the enclosing rectangle');
  const mixedExtruded = withNode(mixedExploded.doc, { kind: 'extrude', sketch: 0, height: 5 });
  assert.equal(evaluateDoc(mixedExtruded, 0, 8, true).ok, true);

  // Standalone TextNode + downstream union -> shifts indices properly
  let solidTextDoc = withNode(emptyDoc(), {
    kind: 'text',
    text: 'A',
    font,
    size: 12,
    height: 4,
    tolerance: 0.02,
  } as ModelNode); // index 0
  solidTextDoc = withNode(solidTextDoc, { kind: 'sketch', profile: 'rectangle', min: [-5, -5], max: [20, 20] }); // index 1
  solidTextDoc = withNode(solidTextDoc, { kind: 'extrude', sketch: 1, height: 3, from: -1 }); // index 2 (overlaps z=0..2)
  solidTextDoc = withNode(solidTextDoc, {
    kind: 'union',
    left: { node: 2, side: 'solid' },
    right: { node: 0, side: 'solid' },
  } as ModelNode); // index 3

  const converted = explodeTextNodeInDoc(solidTextDoc, 0);
  assert.equal(converted.sketchIndex, 0);
  assert.equal(converted.extrudeIndex, 1);
  assert.equal(converted.doc.nodes[0].kind, 'sketch');
  assert.equal(converted.doc.nodes[1].kind, 'extrude');
  const shiftedUnion = converted.doc.nodes[4] as Extract<ModelNode, { kind: 'union' }>;
  assert.equal(shiftedUnion.left.node, 3); // shifted +1 from 2
  assert.equal(shiftedUnion.right.node, 1); // remapped from replaced TextNode (0) -> new ExtrudeNode (1)
  const evConverted = evaluateDoc(converted.doc, 0, 8, true);
  assert.equal(evConverted.ok, true, `converted doc failed: ${evConverted.ok ? '' : JSON.stringify(evConverted.error)}`);
});
