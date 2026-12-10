import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf, checkBrep, brepMassProperties } from '@barocss/cad';
import {
  flatPattern,
  buildSheetBendTree,
  mapFlatPointToFolded,
  mapFoldedPointToFlat,
  applyFlatCutToFoldedSheet,
  registerCadSheetOperations,
} from '../src/index.ts';

registerCadSheetOperations();

function rectSketch(w, h) {
  return {
    kind: 'sketch',
    profile: 'polygon',
    points: [[0, 0], [w, 0], [w, h], [0, h]],
  };
}

function evalSolid(features, outputId) {
  const res = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  const out = outputOf(res, outputId);
  assert.ok(out, `evaluateCadPart failed for ${outputId}`);
  assert.ok(out.brep, 'expected brep output');
  assert.ok(out.sheet, 'expected sheet report');
  return out;
}

test('Simultaneous Sheet Bend Tree: exact bidirectional 3D <-> 2D mapping on planar flanges and cylindrical bends', () => {
  const W = 80, H = 50, T = 2, R = 2, K = 0.4;
  const out = evalSolid([
    { id: 'sk', ...rectSketch(W, H) },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, kFactor: K },
    { id: 'fl', kind: 'sheet-flange', target: 'base', edge: 'base.side1|base.top', length: 30, angle: 90, position: 'bend-outside' },
  ], 'fl');

  const tree = buildSheetBendTree(out.brep, out.sheet);
  assert.equal(tree.bends.length, 1);
  const planeNodes = tree.nodes.filter(n => n.kind === 'plane');
  const bendNodes = tree.nodes.filter(n => n.kind === 'bend');
  assert.equal(planeNodes.length, 2, 'expected 2 planar skin faces (base + flange)');
  assert.equal(bendNodes.length, 1, 'expected 1 cylindrical bend face');

  // Round-trip a point on the bent 90 deg flange (depth 2)
  const flangeNode = planeNodes.find(n => n.depth > 0);
  assert.ok(flangeNode, 'expected non-root flange node');
  const midFlange2D = [
    (flangeNode.flatBox.min[0] + flangeNode.flatBox.max[0]) / 2,
    (flangeNode.flatBox.min[1] + flangeNode.flatBox.max[1]) / 2,
  ];
  const locFlange = mapFlatPointToFolded(tree, midFlange2D);
  assert.ok(locFlange && locFlange.kind === 'plane');
  const backFlange2D = mapFoldedPointToFlat(tree, locFlange.faceName, locFlange.point3);
  assert.ok(backFlange2D);
  assert.ok(Math.hypot(backFlange2D[0] - midFlange2D[0], backFlange2D[1] - midFlange2D[1]) < 1e-6);

  // Round-trip a point in the middle of the 90 deg cylindrical bend!
  const bendNode = bendNodes[0];
  const midBend2D = [
    (bendNode.flatBox.min[0] + bendNode.flatBox.max[0]) / 2,
    (bendNode.flatBox.min[1] + bendNode.flatBox.max[1]) / 2,
  ];
  const locBend = mapFlatPointToFolded(tree, midBend2D);
  assert.ok(locBend && locBend.kind === 'bend');
  assert.ok(Math.abs(locBend.thetaRad - Math.PI / 4) < 1e-3, `mid-bend angle ${locBend.thetaRad} vs pi/4`);
  const backBend2D = mapFoldedPointToFlat(tree, locBend.faceName, locBend.point3);
  assert.ok(backBend2D);
  assert.ok(Math.hypot(backBend2D[0] - midBend2D[0], backBend2D[1] - midBend2D[1]) < 1e-6);
});

test('Unfold -> Flat Cut -> Refold: single-flange circle/slot round-trips identically, and cross-bend relief slot cuts through bend', () => {
  const W = 80, H = 50, T = 2, R = 2, K = 0.4;
  const folded = evalSolid([
    { id: 'sk', ...rectSketch(W, H) },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, kFactor: K },
    { id: 'fl', kind: 'sheet-flange', target: 'base', edge: 'base.side1|base.top', length: 30, angle: 90, position: 'bend-outside' },
  ], 'fl');

  const tree = buildSheetBendTree(folded.brep, folded.sheet);
  const flangeNode = tree.nodes.find(n => n.kind === 'plane' && n.depth > 0);
  const cx = (flangeNode.flatBox.min[0] + flangeNode.flatBox.max[0]) / 2;
  const cy = (flangeNode.flatBox.min[1] + flangeNode.flatBox.max[1]) / 2;
  const holeR = 4;

  // 1. Place a circular hole directly in flat-pattern coordinates on the vertical 90 deg flange
  const cutViaFeature = evalSolid([
    { id: 'sk', ...rectSketch(W, H) },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, kFactor: K },
    { id: 'fl', kind: 'sheet-flange', target: 'base', edge: 'base.side1|base.top', length: 30, angle: 90, position: 'bend-outside' },
    { id: 'fc1', kind: 'sheet-flat-cut', target: 'fl', cut: { kind: 'circle', center: [cx, cy], radius: holeR } },
  ], 'fc1');
  assert.equal(checkBrep(cutViaFeature.brep).valid, true, 'refolded flange circle cut must be valid');

  // Re-unfold and confirm exact hole area and center position!
  const flatAfter = flatPattern(cutViaFeature.brep, { thickness: T, kFactor: K, fixedFace: cutViaFeature.sheet.fixedFace });
  const holes = flatAfter.loops.filter(l => !l.outer);
  assert.equal(holes.length, 1, 'flat pattern must contain the 1 refolded circular hole');
  assert.ok(Math.abs(Math.abs(holes[0].area) - Math.PI * holeR * holeR) < 1e-3, `hole area ${Math.abs(holes[0].area)} vs ${Math.PI * holeR * holeR}`);
  const arcSeg = holes[0].segments.find(s => s.kind === 'arc');
  assert.ok(arcSeg, 'circular hole must remain an exact analytic arc after unfold->cut->refold->unfold');
  assert.ok(Math.hypot(arcSeg.center[0] - cx, arcSeg.center[1] - cy) < 1e-4, `hole center ${arcSeg.center} vs [${cx}, ${cy}]`);

  // 2. Cross-bend relief rectangle straddling the bend line in flat coordinates!
  const bendNode = tree.nodes.find(n => n.kind === 'bend');
  const bx = (bendNode.flatBox.min[0] + bendNode.flatBox.max[0]) / 2;
  const by = (bendNode.flatBox.min[1] + bendNode.flatBox.max[1]) / 2;
  const volBefore = brepMassProperties(folded.brep, 1).volume;
  const crossRes = applyFlatCutToFoldedSheet({
    brep: folded.brep,
    sheet: folded.sheet,
    id: 'cross_relief',
    cut: { kind: 'rectangle', center: [bx, by], width: 14, height: 10 },
  });
  assert.equal(crossRes.spansBend, true, 'cross-bend relief must detect bend traversal');
  assert.ok(crossRes.affectedFaces.length >= 3, `expected >= 3 affected faces (base + bend + flange), got ${crossRes.affectedFaces.length}`);
  assert.equal(crossRes.valid, true, 'cross-bend refolded B-rep must be valid');
  const volAfter = brepMassProperties(crossRes.brep, 1).volume;
  assert.ok(volBefore - volAfter > 100, `expected meaningful volume removal across bend, got ${volBefore - volAfter}`);
});
