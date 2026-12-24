import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { cylinderPart, emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { resolveDirectEditInverse } from '../src/engine/inverseEditResolver';
import { applyCommand, createCommandStack, redo, undo } from '../src/history/commandStack';

function evalStrictVolume(doc: StudioDoc): { volume: number; bbox: [number, number, number, number, number, number] } {
  const ev = evaluateDoc(doc, 0);
  assert.equal(ev.ok, true, ev.ok ? '' : `${ev.error.title}: ${ev.error.detail}`);
  const breps = partBreps(doc);
  assert.ok(breps.length >= 1);
  for (const b of breps) {
    assert.equal(checkBrep(b.brep, { strict: true }).valid, true);
  }
  const mesh = ev.bodies[0].mesh;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i], y = mesh.positions[i + 1], z = mesh.positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return { volume: ev.bodies[0].volume!, bbox: [minX, minY, minZ, maxX, maxY, maxZ] };
}

describe('InverseEditResolver (#3578 Wave 2 K3)', () => {
  it('1. Class 1: Extrude top & bottom caps update extrude.height (+0 nodes, <= 1e-6 mm error, 1-step Undo)', () => {
    const doc = rectanglePart(40, 20, 10); // 40 x 20 x 10 = 8000 mm^3
    const base = evalStrictVolume(doc);
    assert.ok(Math.abs(base.volume - 8000) <= 1e-6);

    // Top cap +6 mm -> height 16 mm -> 40 * 20 * 16 = 12800 mm^3
    const resTop = resolveDirectEditInverse(doc, { face: 'n1.top' }, { delta: 6 });
    assert.equal(resTop.classification, 'EXACT_PARAMETRIC_INVERSE');
    assert.equal(resTop.nodeCountDelta, 0);
    assert.equal(resTop.doc.nodes.length, doc.nodes.length);
    assert.equal(resTop.primary.parameterKey, 'height');
    assert.equal(resTop.primary.nextValue, 16);

    const afterTop = evalStrictVolume(resTop.doc);
    assert.ok(Math.abs(afterTop.bbox[5] - 16) <= 1e-6);
    assert.ok(Math.abs(afterTop.volume - 12800) <= 1e-6);

    // Bottom cap +4 mm outward -> z in [-4, 16], height = 20 mm, top stays at 16 mm!
    const resBottom = resolveDirectEditInverse(resTop.doc, { face: 'n1.bottom' }, { delta: 4 });
    assert.equal(resBottom.classification, 'EXACT_PARAMETRIC_INVERSE');
    assert.equal(resBottom.nodeCountDelta, 0);
    const afterBottom = evalStrictVolume(resBottom.doc);
    assert.ok(Math.abs(afterBottom.bbox[2] - (-4)) <= 1e-6);
    assert.ok(Math.abs(afterBottom.bbox[5] - 16) <= 1e-6);
    assert.ok(Math.abs(afterBottom.volume - 16000) <= 1e-6);

    // 1-step Undo / Redo round-trip via CommandStack.
    let stack = createCommandStack(doc);
    stack = applyCommand(stack, { label: resTop.primary.label, apply: () => resTop.doc });
    assert.deepEqual(stack.present, resTop.doc);
    stack = undo(stack);
    assert.deepEqual(stack.present, doc);
    stack = redo(stack);
    assert.deepEqual(stack.present, resTop.doc);
  });

  it('2. Class 1: Extrude rectangle side walls update upstream sketch.min/max with exact outward sign (+0 nodes)', () => {
    const doc = rectanglePart(40, 20, 10); // min [0,0], max [40,20]
    // side0 = y = min[1] (outward -Y): pushing outward by +5 moves min.y from 0 to -5!
    const resMinY = resolveDirectEditInverse(doc, { face: 'n1.side0' }, { delta: 5 });
    assert.equal(resMinY.classification, 'EXACT_PARAMETRIC_INVERSE');
    assert.equal(resMinY.nodeCountDelta, 0);
    assert.equal(resMinY.primary.parameterKey, 'min.y');
    assert.equal(resMinY.primary.nextValue, -5);
    const vMinY = evalStrictVolume(resMinY.doc);
    assert.ok(Math.abs(vMinY.bbox[1] - (-5)) <= 1e-6);
    assert.ok(Math.abs(vMinY.volume - 40 * 25 * 10) <= 1e-6);

    // side1 = x = max[0] (outward +X): pushing outward by +10 moves max.x from 40 to 50!
    const resMaxX = resolveDirectEditInverse(resMinY.doc, { face: 'n1.side1' }, { delta: 10 });
    assert.equal(resMaxX.classification, 'EXACT_PARAMETRIC_INVERSE');
    assert.equal(resMaxX.nodeCountDelta, 0);
    assert.equal(resMaxX.primary.parameterKey, 'max.x');
    assert.equal(resMaxX.primary.nextValue, 50);
    const vMaxX = evalStrictVolume(resMaxX.doc);
    assert.ok(Math.abs(vMaxX.bbox[3] - 50) <= 1e-6);
    assert.ok(Math.abs(vMaxX.volume - 50 * 25 * 10) <= 1e-6);
  });

  it('3. Class 1: Extrude polygon side wall shifts upstream sketch.points[i, i+1] along outward normal (+0 nodes)', () => {
    // 5-vertex chamfered pentagon (CCW): (0,0) -> (30,0) -> (30,20) -> (10,30) -> (0,20)
    // Edge 1 is (30,0) -> (30,20) (vertical right wall, outward normal = (+1, 0)).
    // Edge 2 is (30,20) -> (10,30) (slanted wall, dx=-20, dy=+10, L=sqrt(500), outward normal = (+1/sqrt(5), +2/sqrt(5))).
    let doc = withNode(emptyDoc(), {
      kind: 'sketch',
      profile: 'polygon',
      points: [[0, 0], [30, 0], [30, 20], [10, 30], [0, 20]],
    });
    doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
    const evBefore = evaluateDoc(doc, 0);
    assert.equal(evBefore.ok, true);

    // Shift slanted edge 2 outward by exact delta = 5 mm along its outward normal!
    const res = resolveDirectEditInverse(doc, { face: 'n1.side2' }, { delta: 5 });
    assert.equal(res.classification, 'EXACT_PARAMETRIC_INVERSE');
    assert.equal(res.nodeCountDelta, 0);
    assert.equal(res.primary.targetNodeIndex, 0);
    assert.equal(res.primary.parameterKey, 'points[2,3]');

    const updatedSketch = res.doc.nodes[0] as { points: [number, number][] };
    const nx = 10 / Math.hypot(-20, 10);
    const ny = 20 / Math.hypot(-20, 10);
    // Perpendicular displacement of both shifted endpoints equals exactly 5.000000 mm!
    const shift2 = (updatedSketch.points[2][0] - 30) * nx + (updatedSketch.points[2][1] - 20) * ny;
    const shift3 = (updatedSketch.points[3][0] - 10) * nx + (updatedSketch.points[3][1] - 30) * ny;
    assert.ok(Math.abs(shift2 - 5) <= 1e-6);
    assert.ok(Math.abs(shift3 - 5) <= 1e-6);

    const after = evalStrictVolume(res.doc);
    assert.ok(after.volume > evBefore.bodies[0].volume!);
  });

  it('4. Class 1: Extrude circle wall updates upstream sketch.radius (+0 nodes, exact analytic volume)', () => {
    const doc = cylinderPart(10, 20); // r=10, h=20
    const res = resolveDirectEditInverse(doc, { face: 'n1.side0#1' }, { delta: 5 }); // r -> 15
    assert.equal(res.classification, 'EXACT_PARAMETRIC_INVERSE');
    assert.equal(res.nodeCountDelta, 0);
    assert.equal(res.primary.parameterKey, 'radius');
    assert.equal(res.primary.nextValue, 15);
    const after = evalStrictVolume(res.doc);
    assert.ok(Math.abs(after.volume - Math.PI * 15 * 15 * 20) <= 1e-6);
  });

  it('5. Class 1: Hole cylinder wall updates hole.radius (+0 nodes, exact analytic volume)', () => {
    let doc = rectanglePart(40, 30, 10);
    doc = withNode(doc, {
      kind: 'hole',
      parent: { node: 1, side: 'solid' },
      center: [20, 15],
      radius: 4,
      face: 'n1.top',
    });
    const res = resolveDirectEditInverse(doc, { face: 'n2.side0#1' }, { delta: 2 }); // r: 4 -> 6
    assert.equal(res.classification, 'EXACT_PARAMETRIC_INVERSE');
    assert.equal(res.nodeCountDelta, 0);
    assert.equal(res.primary.targetNodeIndex, 2);
    assert.equal(res.primary.parameterKey, 'radius');
    assert.equal(res.primary.nextValue, 6);
    const after = evalStrictVolume(res.doc);
    const expectedVol = 40 * 30 * 10 - Math.PI * 6 * 6 * 10;
    assert.ok(Math.abs(after.volume - expectedVol) <= 1e-6);
  });

  it('6. Class 1: Fillet blend face updates fillet.radius (+0 nodes, exact analytic volume)', () => {
    let doc = rectanglePart(40, 30, 12);
    doc = withNode(doc, {
      kind: 'fillet',
      parent: { node: 1, side: 'solid' },
      edges: ['n1.side0|n1.top'],
      radius: 2,
    } as never);
    const res = resolveDirectEditInverse(doc, { face: 'n2.face' }, { delta: 1.5 }); // r: 2 -> 3.5
    assert.equal(res.classification, 'EXACT_PARAMETRIC_INVERSE');
    assert.equal(res.nodeCountDelta, 0);
    assert.equal(res.primary.targetNodeIndex, 2);
    assert.equal(res.primary.parameterKey, 'radius');
    assert.equal(res.primary.nextValue, 3.5);
    const after = evalStrictVolume(res.doc);
    // Exact removed volume for 1 fillet of radius R along length L=40 is L * R^2 * (1 - pi/4).
    const expectedVol = 40 * 30 * 12 - 40 * 3.5 * 3.5 * (1 - Math.PI / 4);
    assert.ok(Math.abs(after.volume - expectedVol) <= 1e-6);
  });

  it('7. Class 1: Revolve angular end-cap updates revolve.angle (+0 nodes, exact analytic Pappus volume)', () => {
    let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 10] });
    doc = withNode(doc, { kind: 'revolve', sketch: 0, axis: 'y', angle: 90 });
    const res = resolveDirectEditInverse(doc, { face: 'n1.end' }, { delta: 90, unit: 'deg' }); // 90 -> 180 deg
    assert.equal(res.classification, 'EXACT_PARAMETRIC_INVERSE');
    assert.equal(res.nodeCountDelta, 0);
    assert.equal(res.primary.parameterKey, 'angle');
    assert.equal(res.primary.unit, 'deg');
    assert.equal(res.primary.nextValue, 180);
    const after = evalStrictVolume(res.doc);
    // Pappus: area = 10*10 = 100, centroid radius = 15, half-turn (pi rad) => 100 * 15 * pi.
    const expectedVol = 100 * 15 * Math.PI;
    assert.ok(Math.abs(after.volume - expectedVol) <= 1e-6);
  });

  it('8. Class 1: Standalone Sweep/Pipe wall updates sweep-curve section radius (+0 nodes, exact analytic volume)', () => {
    const doc: StudioDoc = {
      format: 'barocss-cad-model',
      schema: 3,
      units: 'mm',
      parameters: {},
      nextId: 2,
      nodes: [
        { id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
        {
          id: 'n1',
          kind: 'sweep-curve',
          sketch: 0,
          mode: 'exact',
          name: 'Quarter pipe',
          path: {
            degree: 2,
            knots: [0, 0, 0, 1, 1, 1],
            controlPoints: [[30, 0, 0], [30, 30, 0], [0, 30, 0]],
            weights: [1, Math.SQRT1_2, 1],
          },
        },
      ],
      outputs: { b1: { node: 1, side: 'solid' } },
    };
    const evBefore = evaluateDoc(doc, 0);
    assert.equal(evBefore.ok, true);
    const wallFace = evBefore.bodies[0].mesh.faces.find(f => f.name.startsWith('n1.') && f.kind === 'curved')?.name ?? 'n1.side0';

    const res = resolveDirectEditInverse(doc, { face: wallFace }, { delta: 2 }); // r: 5 -> 7
    assert.equal(res.classification, 'EXACT_PARAMETRIC_INVERSE');
    assert.equal(res.nodeCountDelta, 0);
    assert.equal(res.primary.targetNodeIndex, 0);
    assert.equal(res.primary.parameterKey, 'radius');
    assert.equal(res.primary.nextValue, 7);
    const after = evalStrictVolume(res.doc);
    const expectedVol = 30 * (Math.PI / 2) * Math.PI * 7 * 7;
    assert.ok(Math.abs(after.volume - expectedVol) <= 1e-6);
  });

  it('9. Class 2: MULTI_CANDIDATE_INTENT offers primary parametric (+0) + alternate Direct Offset (+1) with i18n keys', () => {
    // Case A: Sketch shared by 2 extrudes triggers Class 2 automatically.
    let sharedDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] });
    sharedDoc = withNode(sharedDoc, { kind: 'extrude', sketch: 0, height: 10 });
    sharedDoc = withNode(sharedDoc, { kind: 'extrude', sketch: 0, from: 20, height: 10 });
    const resShared = resolveDirectEditInverse(sharedDoc, { face: 'n1.side1', body: { node: 1, side: 'solid' } }, { delta: 5 });
    assert.equal(resShared.classification, 'MULTI_CANDIDATE_INTENT');
    assert.equal(resShared.candidates.length, 2);
    assert.equal(resShared.primary.kind, 'parametric');
    assert.equal(resShared.primary.nodeCountDelta, 0);
    assert.equal(resShared.primary.labelKey, 'directEdit.inverse.sketchRectEdge');
    assert.equal(resShared.candidates[1].kind, 'direct-offset');
    assert.equal(resShared.candidates[1].nodeCountDelta, 1);
    assert.equal(resShared.candidates[1].labelKey, 'directEdit.inverse.directOffsetFace');

    // Both candidates evaluate cleanly to valid manifold B-Reps!
    assert.equal(evaluateDoc(resShared.candidates[0].doc, 0).ok, true);
    assert.equal(evaluateDoc(resShared.candidates[1].doc, 0).ok, true);

    // Case B: Explicit includeDirectAlternative option on a single-body extrude top cap.
    const single = rectanglePart(30, 20, 10);
    const resDual = resolveDirectEditInverse(single, { face: 'n1.top' }, { delta: 4 }, { includeDirectAlternative: true });
    assert.equal(resDual.classification, 'MULTI_CANDIDATE_INTENT');
    assert.equal(resDual.candidates.length, 2);
    assert.equal(resDual.candidates[0].nodeCountDelta, 0);
    assert.equal(resDual.candidates[1].nodeCountDelta, 1);
  });

  it('10. Class 3: DIRECT_DELTA_FALLBACK emits safe minimal offset-face (+1 node) for expression-locked or base-feature faces', () => {
    // Expression-locked extrude height cannot be inverted cleanly -> Class 3 offset-face (+1 node).
    const exprDoc: StudioDoc = {
      ...rectanglePart(40, 20, 10),
      parameters: { baseH: 5 },
    };
    (exprDoc.nodes[1] as { height: unknown }).height = { expr: 'baseH * 2' };
    const resExpr = resolveDirectEditInverse(exprDoc, { face: 'n1.top' }, { delta: 5 });
    assert.equal(resExpr.classification, 'DIRECT_DELTA_FALLBACK');
    assert.equal(resExpr.nodeCountDelta, 1);
    assert.equal(resExpr.primary.kind, 'direct-offset');
    assert.equal(resExpr.primary.labelKey, 'directEdit.inverse.directOffsetFallback');
    assert.equal(resExpr.doc.nodes.at(-1)?.kind, 'offset-face');
    const afterExpr = evalStrictVolume(resExpr.doc);
    assert.ok(Math.abs(afterExpr.volume - 40 * 20 * 15) <= 1e-6);

    // Imported/untagged base-feature face -> Class 3 direct delta fallback (+1 node).
    const stockBrep = partBreps(rectanglePart(30, 20, 10))[0].brep;
    const baseDoc = withNode(emptyDoc(), { kind: 'base-feature', name: 'imported_block', brep: stockBrep });
    const baseEv = evaluateDoc(baseDoc, 0);
    assert.equal(baseEv.ok, true);
    const topFace = baseEv.bodies[0].mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99);
    assert.ok(topFace);
    const resBase = resolveDirectEditInverse(baseDoc, { face: topFace.name }, { delta: 4 }, { bodies: baseEv.bodies });
    assert.equal(resBase.classification, 'DIRECT_DELTA_FALLBACK');
    assert.equal(resBase.nodeCountDelta, 1);
    const afterBase = evalStrictVolume(resBase.doc);
    assert.ok(Math.abs(afterBase.volume - 30 * 20 * 14) <= 1e-6);
  });

  it('11. #5278: split-derived body bypasses upstream Sketch.max.x mutation and emits downstream offset-face (+1 node)', () => {
    const splitDoc = withNode(rectanglePart(32, 32, 16), {
      kind: 'split',
      parent: { node: 1, side: 'solid' },
      normal: [1, 0, 0],
      at: 16,
    });
    const ev = evaluateDoc(splitDoc, 0);
    assert.equal(ev.ok, true);
    const posBody = ev.bodies.find(b => b.ref?.side === 'positive');
    assert.ok(posBody?.ref, 'expected positive split body');
    const res = resolveDirectEditInverse(
      splitDoc,
      { face: 'n1.side1', body: posBody.ref },
      { delta: 5 },
      { bodies: ev.bodies },
    );
    assert.equal(res.classification, 'DIRECT_DELTA_FALLBACK');
    assert.equal(res.nodeCountDelta, 1);
    assert.equal(res.primary.kind, 'direct-offset');
    // Upstream rectangle sketch max.x must remain untouched at 32 (never corrupted to 37)
    assert.deepEqual((res.doc.nodes[0] as { max: [number, number] }).max, [32, 32]);
    assert.equal(res.doc.nodes.at(-1)?.kind, 'offset-face');
  });
});
