import test from 'node:test';
import assert from 'node:assert/strict';
import { extrudeCommand } from '../src/app/profileCommands';
import { buildDraft } from '../src/app/commandsFaceAndBlendBuilders';
import type { Ctx } from '../src/app/commands';
import { rectanglePart } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { evaluateDoc } from '../src/engine/evaluate';

test('extrudeCommand handle exposes flipOnZero when extruding a sketch on a base solid', () => {
  const baseDoc = rectanglePart(64, 32, 8);
  const baseEval = evaluateDoc(baseDoc, 1);
  const topFace = baseEval.bodies[0].mesh.faces.find(f => f.normal[2] > 0.99);
  assert.ok(topFace, 'expected top face');

  // Sketch anchored on the top face of the base solid (Z = 8).
  const doc = withNode(baseDoc, {
    kind: 'sketch',
    plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    on: baseEval.bodies[0].ref!,
    profile: 'rectangle',
    min: [20, 10],
    max: [32, 22],
  });
  const eval2 = evaluateDoc(doc, 2);
  const sketchIndex = doc.nodes.length - 1;
  const ctx: Ctx = {
    doc,
    bodies: eval2.bodies,
    selection: { bodies: [], faces: [], edges: [], sketches: [sketchIndex] },
    direct: [],
  };

  const joinHandles = extrudeCommand.handles!(ctx, { h: 8, draft: 0, op: 'join', depth: 'distance' });
  assert.equal(joinHandles.length, 1);
  assert.equal(joinHandles[0].key, 'h');
  assert.ok((joinHandles[0].min ?? 0) < 0, 'join handle on base solid should allow dragging below zero');
  assert.deepEqual(joinHandles[0].flipOnZero, { key: 'op', normal: 'join', flipped: 'cut', minAbs: 0.1 });

  const cutHandles = extrudeCommand.handles!(ctx, { h: 5, draft: 0, op: 'cut', depth: 'distance' });
  assert.equal(cutHandles.length, 1);
  assert.deepEqual(cutHandles[0].dir, [0, 0, -1]);
  assert.deepEqual(cutHandles[0].flipOnZero, { key: 'op', normal: 'cut', flipped: 'join', minAbs: 0.1 });
});

test('extrudeCommand handle on standalone sketch allows negative opposite-direction drag and builds -Z solid', () => {
  const doc = {
    ...rectanglePart(20, 20, 8),
    nodes: [rectanglePart(20, 20, 8).nodes[0]],
  };
  const eval1 = evaluateDoc(doc, 1);
  const ctx: Ctx = {
    doc,
    bodies: eval1.bodies,
    selection: { bodies: [], faces: [], edges: [], sketches: [0] },
    direct: [],
  };
  const handles = extrudeCommand.handles!(ctx, { h: 8, draft: 0, depth: 'distance' });
  assert.equal(handles.length, 1);
  assert.ok((handles[0].min ?? 0) < 0, 'standalone sketch handle should allow dragging into negative opposite direction');
  assert.equal(handles[0].flipOnZero, undefined);

  const fields = extrudeCommand.fields!(ctx, { direction: 'one-side', h: -10, draft: 0, depth: 'distance' });
  const hField = fields.find(f => f.key === 'h');
  assert.ok(hField, 'expected h field');
  assert.equal(hField.min, undefined, 'one-side non-cut h field should allow negative distance');

  const negDoc = extrudeCommand.build!(ctx, { direction: 'one-side', h: -10, from: 0, draft: 0, depth: 'distance' });
  const negEval = evaluateDoc(negDoc, 2);
  assert.equal(negEval.ok, true);
  assert.equal(negEval.bodies.length, 1);
  const b = negEval.bodies[0];
  assert.ok(Math.abs(b.mesh.bounds.min[2] - (-10)) < 1e-3, `expected minZ=-10, got ${b.mesh.bounds.min[2]}`);
  assert.ok(Math.abs(b.mesh.bounds.max[2] - 0) < 1e-3, `expected maxZ=0, got ${b.mesh.bounds.max[2]}`);
  assert.ok(Math.abs((b.volume ?? 0) - 4000) < 1, `expected volume ~4000, got ${b.volume}`);
});

test('extrudeCommand supports simultaneous multi-face extrude (join, cut, new) and rejects mixed curved faces', () => {
  const baseDoc = rectanglePart(64, 32, 8);
  const baseEval = evaluateDoc(baseDoc, 1);
  assert.equal(baseEval.ok, true);
  const faces = baseEval.bodies[0].mesh.faces;
  const topFace = faces.find(f => f.normal[2] > 0.99);
  const rightFace = faces.find(f => f.normal[0] > 0.99);
  assert.ok(topFace && rightFace, 'expected top (+Z) and right (+X) planar faces');

  const ctx: Ctx = {
    doc: baseDoc,
    bodies: baseEval.bodies,
    selection: {
      bodies: [],
      faces: [
        { body: 0, face: topFace.index },
        { body: 0, face: rightFace.index },
      ],
      edges: [],
    },
    direct: [],
  };

  assert.equal(extrudeCommand.available(ctx).ok, true);
  const handles = extrudeCommand.handles!(ctx, { direction: 'one-side', h: 5, from: 0, draft: 0, op: 'join', depth: 'distance' });
  assert.equal(handles.length, 1);
  assert.ok((handles[0].min ?? 0) < 0);
  assert.deepEqual(handles[0].flipOnZero, { key: 'op', normal: 'join', flipped: 'cut', minAbs: 0.1 });

  // Multi-face Join (+5 mm on top +Z and right +X)
  const joinDoc = extrudeCommand.build!(ctx, { direction: 'one-side', h: 5, from: 0, draft: 0, op: 'join', depth: 'distance' });
  const joinEval = evaluateDoc(joinDoc, 2);
  assert.equal(joinEval.ok, true);
  assert.equal(joinEval.bodies.length, 1);
  const joined = joinEval.bodies[0];
  assert.ok(Math.abs(joined.mesh.bounds.max[0] - 69) < 1e-3, `expected maxX=69, got ${joined.mesh.bounds.max[0]}`);
  assert.ok(Math.abs(joined.mesh.bounds.max[2] - 13) < 1e-3, `expected maxZ=13, got ${joined.mesh.bounds.max[2]}`);
  // Base 64*32*8 (16384) + top 64*32*5 (10240) + right 5*32*8 (1280) = 27904
  assert.ok(Math.abs((joined.volume ?? 0) - 27904) < 5, `expected volume ~27904, got ${joined.volume}`);

  // Multi-face Cut (-2 mm into top and right faces)
  const cutDoc = extrudeCommand.build!(ctx, { direction: 'one-side', h: 2, from: 0, draft: 0, op: 'cut', depth: 'distance' });
  const cutEval = evaluateDoc(cutDoc, 3);
  assert.equal(cutEval.ok, true);
  assert.equal(cutEval.bodies.length, 1);
  const cutBody = cutEval.bodies[0];
  assert.ok(Math.abs(cutBody.mesh.bounds.max[0] - 62) < 1e-3, `expected maxX=62, got ${cutBody.mesh.bounds.max[0]}`);
  assert.ok(Math.abs(cutBody.mesh.bounds.max[2] - 6) < 1e-3, `expected maxZ=6, got ${cutBody.mesh.bounds.max[2]}`);

  // Multi-face New bodies (base + 2 new solids = 3 bodies)
  const newDoc = extrudeCommand.build!(ctx, { direction: 'one-side', h: 4, from: 0, draft: 0, op: 'new', depth: 'distance' });
  const newEval = evaluateDoc(newDoc, 4);
  assert.equal(newEval.ok, true);
  assert.equal(newEval.bodies.length, 3);

  // Mixed planar + cylindrical curved face must be rejected cleanly
  const cylSketchDoc = withNode(baseDoc, {
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: 8,
  });
  const withCyl = withNode(cylSketchDoc, {
    kind: 'extrude',
    sketch: cylSketchDoc.nodes.length - 1,
    height: 10,
  });
  const cylEval = evaluateDoc(withCyl, 5);
  assert.equal(cylEval.ok, true);
  const cylBody = cylEval.bodies.find(b => b.mesh.faces.some(f => f.kind !== 'plane'));
  const cylBodyIdx = cylEval.bodies.indexOf(cylBody!);
  assert.ok(cylBody && cylBodyIdx >= 0, 'expected cylinder body');
  const planarFace = cylBody.mesh.faces.find(f => f.kind === 'plane');
  const cylFace = cylBody.mesh.faces.find(f => f.kind !== 'plane');
  assert.ok(planarFace && cylFace, 'expected planar and cylindrical faces');
  const mixedCtx: Ctx = {
    doc: withCyl,
    bodies: cylEval.bodies,
    selection: {
      bodies: [],
      faces: [
        { body: cylBodyIdx, face: planarFace.index },
        { body: cylBodyIdx, face: cylFace.index },
      ],
      edges: [],
    },
    direct: [],
  };
  assert.equal(extrudeCommand.available(mixedCtx).ok, false);
});

test('extrudeCommand supports negative distance with draft on standalone sketch', () => {
  const doc = {
    ...rectanglePart(20, 20, 8),
    nodes: [rectanglePart(20, 20, 8).nodes[0]],
  };
  const eval1 = evaluateDoc(doc, 1);
  const ctx: Ctx = {
    doc,
    bodies: eval1.bodies,
    selection: { bodies: [], faces: [], edges: [], sketches: [0] },
    direct: [],
  };
  const negDraftDoc = extrudeCommand.build!(ctx, { direction: 'one-side', h: -10, from: 0, draft: 5, depth: 'distance' });
  const negDraftEval = evaluateDoc(negDraftDoc, 2);
  assert.equal(negDraftEval.ok, true);
  assert.equal(negDraftEval.bodies.length, 1);
  const b = negDraftEval.bodies[0];
  assert.ok(Math.abs(b.mesh.bounds.min[2] - (-10)) < 1e-3, `expected minZ=-10, got ${b.mesh.bounds.min[2]}`);
  assert.ok(Math.abs(b.mesh.bounds.max[2] - 0) < 1e-3, `expected maxZ=0, got ${b.mesh.bounds.max[2]}`);
});

test('Draft succeeds on a concave step-ledge face created by 2-face Extrude (both +5 deg and -5 deg)', () => {
  const baseDoc = rectanglePart(64, 32, 8);
  const baseEval = evaluateDoc(baseDoc, 1);
  assert.equal(baseEval.ok, true);
  const faces = baseEval.bodies[0].mesh.faces;
  const topFace = faces.find(f => f.normal[2] > 0.99);
  const frontFace = faces.find(f => f.normal[1] < -0.99);
  assert.ok(topFace && frontFace, 'expected top (+Z) and front (-Y) faces');

  const multiCtx: Ctx = {
    doc: baseDoc,
    bodies: baseEval.bodies,
    selection: {
      bodies: [],
      faces: [
        { body: 0, face: topFace.index },
        { body: 0, face: frontFace.index },
      ],
      edges: [],
    },
    direct: [],
  };
  const stepDoc = extrudeCommand.build!(multiCtx, { direction: 'one-side', h: 8, from: 0, draft: 0, op: 'join', depth: 'distance' });
  const stepEval = evaluateDoc(stepDoc, 2);
  assert.equal(stepEval.ok, true);
  assert.equal(stepEval.bodies.length, 1);

  // Pick the horizontal step ledge face at Z=8 (normal +Z, Y in [-8, 0])
  const ledgeFace = stepEval.bodies[0].mesh.faces.find(
    f => f.kind === 'plane' && f.normal[2] > 0.99 && f.centroid[1] < 0,
  );
  assert.ok(ledgeFace, 'expected concave step ledge face at Z=8, Y<0');

  const draftCtx: Ctx = {
    doc: stepDoc,
    bodies: stepEval.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: ledgeFace.index }], edges: [] },
    direct: [],
  };
  const draftedPos = buildDraft(draftCtx, { pull: 'x', deg: 5 });
  const posEval = evaluateDoc(draftedPos, 3);
  assert.equal(posEval.ok, true, `expected +5 deg step-ledge draft to succeed, got: ${!posEval.ok ? posEval.error.detail : ''}`);
  assert.equal(posEval.bodies.length, 1);
  assert.ok((posEval.bodies[0].volume ?? 0) < (stepEval.bodies[0].volume ?? 0), 'inward +5 deg draft should remove material');

  const draftedNeg = buildDraft(draftCtx, { pull: 'x', deg: -5 });
  const negEval = evaluateDoc(draftedNeg, 4);
  assert.equal(negEval.ok, true, `expected -5 deg step-ledge draft to succeed, got: ${!negEval.ok ? negEval.error.detail : ''}`);
  assert.equal(negEval.bodies.length, 1);
  assert.ok((negEval.bodies[0].volume ?? 0) > (stepEval.bodies[0].volume ?? 0), 'outward -5 deg draft should add material');

  // Also verify vertical step wall (normal -Y, Z in [8, 16]) with pull='z' (+5 deg and -5 deg)
  const stepWall = stepEval.bodies[0].mesh.faces.find(
    f => f.kind === 'plane' && f.normal[1] < -0.99 && f.centroid[2] > 8,
  );
  assert.ok(stepWall, 'expected vertical step wall at Y=0, Z>8');
  const wallCtx: Ctx = {
    doc: stepDoc,
    bodies: stepEval.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: stepWall.index }], edges: [] },
    direct: [],
  };
  const wallPosEval = evaluateDoc(buildDraft(wallCtx, { pull: 'z', deg: 5 }), 5);
  assert.equal(wallPosEval.ok, true, `expected +5 deg vertical step-wall draft to succeed, got: ${!wallPosEval.ok ? wallPosEval.error.detail : ''}`);
  const wallNegEval = evaluateDoc(buildDraft(wallCtx, { pull: 'z', deg: -5 }), 6);
  assert.equal(wallNegEval.ok, true, `expected -5 deg vertical step-wall draft to succeed, got: ${!wallNegEval.ok ? wallNegEval.error.detail : ''}`);
});
