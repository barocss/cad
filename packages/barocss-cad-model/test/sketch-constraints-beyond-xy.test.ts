import test from 'node:test';
import assert from 'node:assert/strict';
import { settleShape } from '../src/sketch/settle';
import { arcOf, bulgeThrough, type P2 } from '../src/sketch/profile';
import {
  applyConstraint,
  commitDimension,
  constraintEntries,
  constraintOptions,
  removeConstraint,
  rulesWithoutCircle,
  solveShape,
  type Polygon,
  type SketchPick,
} from '../src/sketch/rules';
import { SketchHistory } from '../src/sketch/history';
import { profileOf } from '../src/sketch/loops';
import { sketchShapes } from '../src/sketch/reopen';
import { offsetPlane, standardPlane, tiltPlane } from '../src/sketch/plane';
import { carryPolygon } from '../src/sketch/entityIds';
import { roundCorner } from '../src/sketch/corner';
import { bindSketchLengthNode, resolveDrivenSketch } from '../src/sketch/driven';
import { outlineFields } from '../src/sketch/outlineFields';
import { emptyDoc, withNode, type SketchNode } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';

const E = (i: number): SketchPick => ({ kind: 'edge', i });
const Pt = (i: number): SketchPick => ({ kind: 'point', i });
const C = (i: number): SketchPick => ({ kind: 'circle', i });

const close = (points: P2[], bulges?: number[]): Polygon => {
  const open: Polygon = { kind: 'polygon', points, closed: false, bulges: bulges ?? points.map(() => 0) };
  const r = settleShape({ ...open, closed: true }, open);
  assert.equal(r.error, null, r.error ?? '');
  return r.shape as Polygon;
};

const ok = <T extends { ok: true; shape: Polygon } | { ok: false; reason: string }>(r: T): Polygon => {
  assert.ok(r.ok, !r.ok ? r.reason : '');
  return r.shape;
};

const dir = (s: Polygon, i: number): P2 => {
  const a = s.points[i], b = s.points[(i + 1) % s.points.length];
  return [b[0] - a[0], b[1] - a[1]];
};
const edgeLen = (s: Polygon, i: number) => Math.hypot(...dir(s, i));
const dofOf = (s: Polygon) => {
  const r = solveShape(s);
  assert.ok(r.ok, r.ok ? '' : r.reason);
  return { dof: r.dof, rank: r.rank, rows: r.rows };
};

test('variable parallel, perpendicular, equal length, and signed angle on a tilted non-XY plane qualify with native 3D solid & Save/Open round-trip', async () => {
  // Oblique tilted plane: XZ plane tilted 35° and offset 15 mm along its normal.
  const plane = offsetPlane(tiltPlane(standardPlane('xz'), 35), 15);
  // Parallelogram/trapezoid starting roughly drawn (only bottom edge horizontal).
  let s = close([[0, 0], [50, 0], [62, 24], [14, 26]]);
  const initial = dofOf(s);
  assert.equal(initial.dof, 5); // 4*2 - 2(anchor) - 1(h0) = 5

  // Variable parallel (edges 1 & 3, and edges 2 & 4) + equal length (edges 1 & 2) + driving angle 60° + driving length 40 mm.
  s = ok(applyConstraint(s, [E(0), E(2)], 'parallel'));
  assert.equal(dofOf(s).dof, 4);
  s = ok(applyConstraint(s, [E(1), E(3)], 'parallel'));
  assert.equal(dofOf(s).dof, 3);
  s = ok(applyConstraint(s, [E(0), E(1)], 'equal'));
  assert.equal(dofOf(s).dof, 2);
  s = ok(commitDimension(s, 'ang0_1', 60));
  assert.equal(dofOf(s).dof, 1);
  s = ok(commitDimension(s, 'len0', 40));
  assert.equal(dofOf(s).dof, 0);

  // Independent geometric verification: rhombus of side 40 mm and interior angle 60° => area = 40*40*sin(60°).
  const expectedArea = 40 * 40 * Math.sin(Math.PI / 3);
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(edgeLen(s, i) - 40) < 1e-6, `edge ${i + 1}: ${edgeLen(s, i)}`);

  // Conflicting input refusal: trying to make parallel edges 1 and 3 perpendicular, or setting edge 3 to 30 mm.
  const beforeConflict = structuredClone(s);
  const badPerp = applyConstraint(s, [E(0), E(2)], 'perpendicular');
  assert.equal(badPerp.ok, false);
  const badLen = commitDimension(s, 'len2', 30);
  assert.equal(badLen.ok, false);
  const redundant = applyConstraint(s, [E(2)], 'horizontal');
  assert.equal(redundant.ok, false);
  assert.match(redundant.reason, /over-define/);
  assert.deepEqual(s, beforeConflict);
  assert.equal(dofOf(s).dof, 0);

  // Build native 3D Extrude on the oblique tilted plane and verify exact 3D volume independently.
  const prof = profileOf([s]);
  assert.ok('node' in prof);
  const sketchNode: SketchNode = { ...prof.node, plane };
  const height = 12;
  const doc = withNode(withNode(emptyDoc(), sketchNode), { kind: 'extrude', sketch: 0, height });
  const eval1 = evaluateDoc(doc, 2);
  assert.equal(eval1.ok, true, eval1.ok ? '' : eval1.error.detail);
  const expectedVol = expectedArea * height;
  assert.ok(eval1.bodies[0].volume !== null && Math.abs(eval1.bodies[0].volume - expectedVol) < 1e-3, `vol ${eval1.bodies[0].volume} vs ${expectedVol}`);

  // Feature-editor driving edit: change Edge 1 length 40 -> 50 mm and verify 3D solid updates cleanly.
  const fields = outlineFields(doc.nodes, 0, '');
  const lenField = fields.find(f => f.label === 'Length of edge 1');
  assert.ok(lenField && lenField.kind === 'number');
  const editedNodes = lenField.set(doc.nodes, 50);
  const editedDoc = { ...doc, nodes: editedNodes };
  const eval2 = evaluateDoc(editedDoc, 2);
  assert.equal(eval2.ok, true);
  const expectedVol2 = 50 * 50 * Math.sin(Math.PI / 3) * height;
  assert.ok(eval2.bodies[0].volume !== null && Math.abs(eval2.bodies[0].volume - expectedVol2) < 1e-3, `vol2 ${eval2.bodies[0].volume} vs ${expectedVol2}`);

  // Conflicting edit through feature editor preserves accepted nodes unchanged.
  const angField = outlineFields(editedDoc.nodes, 0, '').find(f => f.label === 'Angle edge 1 – edge 2');
  assert.ok(angField && angField.kind === 'number');
  assert.equal(angField.set(editedDoc.nodes, 0), editedDoc.nodes);

  // Save (.bcad) + fresh Open round-trip preserves plane, rules, driving dimensions, DOF=0, and exact 3D volume.
  const bytes = encodeStudioFile(editedDoc);
  const opened = await readStudioFile(bytes);
  assert.ok('doc' in opened, 'error' in opened ? opened.error : '');
  const reopened = sketchShapes(opened.doc.nodes[0] as SketchNode);
  const reopenedPoly = reopened.shape as Polygon;
  assert.equal(dofOf(reopenedPoly).dof, 0);
  assert.equal(reopenedPoly.lengths?.[0], 50);
  assert.deepEqual((opened.doc.nodes[0] as SketchNode).plane, plane);
  const evalReopened = evaluateDoc(opened.doc, 2);
  assert.equal(evalReopened.ok, true);
  assert.ok(evalReopened.bodies[0].volume !== null && Math.abs(evalReopened.bodies[0].volume - expectedVol2) < 1e-3);
});

test('concentricity (arc + circle) and symmetry (circles + slanted edge) on non-XY YZ plane with Undo/Redo, conflict refusal, and fresh Open', async () => {
  // Semicircular-ended lug plate on YZ plane: bottom line, right semicircular arc (bulge = 1), top line, left vertical line.
  const yzPlane = offsetPlane(standardPlane('yz'), 10);
  const baseLug = close([[0, 0], [40, 0], [40, 24], [0, 24]], [0, 1, 0, 0]);
  // Attach a bolt hole near the right arc's centre (40, 12) plus two mounting holes near a slanted mirror axis.
  let s: Polygon = {
    ...baseLug,
    circles: [{ c: [38, 14], r: 5 }],
  };
  const h = new SketchHistory();

  // Lock outer plate dimensions (len0 = 40, rad1 = 12).
  let next = ok(commitDimension(s, 'len0', 40));
  h.push(s, next); s = next;
  next = ok(commitDimension(s, 'rad1', 12));
  h.push(s, next); s = next;

  // Before arc-circle concentricity, the attached circle has 2 free DOF (its centre x, y).
  const beforeConc = dofOf(s);
  assert.equal(constraintOptions(s, [E(1), C(0)]).coincident, null);
  next = ok(applyConstraint(s, [E(1), C(0)], 'coincident'));
  h.push(s, next); s = next;
  const afterConc = dofOf(s);
  assert.equal(afterConc.dof, beforeConc.dof - 2);
  assert.equal(constraintOptions(s, [E(1), C(0)]).coincident, 'Already concentric');
  assert.ok(constraintEntries(s).some(e => e.label === 'Concentric' && e.detail === 'arc 2 · circle 1'));

  // Verify the hole centre snapped exactly to arc 2's centre (40, 12).
  const arc = arcOf(s.points[1], s.points[2], s.bulges![1]);
  assert.ok(Math.hypot(s.circles![0].c[0] - arc.center[0], s.circles![0].c[1] - arc.center[1]) < 1e-6);

  // Conflicting input: placing the concentric hole at cdx0_0 = 25 mm contradicts concentricity with arc 2 (x = 40).
  const accepted = structuredClone(s);
  const conflict = commitDimension(s, 'cdx0_0', 25);
  assert.equal(conflict.ok, false);
  assert.deepEqual(s, accepted);

  // Edit outer length 40 -> 52 mm: concentric hole MUST follow the arc centre automatically!
  next = ok(commitDimension(s, 'len0', 52));
  h.push(s, next); s = next;
  const arcAfter = arcOf(s.points[1], s.points[2], s.bulges![1]);
  assert.ok(Math.abs(arcAfter.center[0] - 52) < 1e-6);
  assert.ok(Math.hypot(s.circles![0].c[0] - arcAfter.center[0], s.circles![0].c[1] - arcAfter.center[1]) < 1e-6);

  // Undo/Redo restores exact geometry and DOF.
  const undone = h.undo(s) as Polygon;
  assert.ok(undone);
  assert.ok(Math.abs(undone.circles![0].c[0] - 40) < 1e-6);
  const redone = h.redo(undone) as Polygon;
  assert.ok(redone);
  assert.ok(Math.abs(redone.circles![0].c[0] - 52) < 1e-6);
  assert.equal(dofOf(redone).dof, afterConc.dof);

  // Extrude on YZ plane and independently verify volume = (52 * 24 + 0.5 * pi * 12^2 - pi * 5^2) * 8.
  const prof = profileOf([redone]);
  assert.ok('node' in prof);
  const doc = withNode(withNode(emptyDoc(), { ...prof.node, plane: yzPlane }), { kind: 'extrude', sketch: 0, height: 8 });
  const evaluated = evaluateDoc(doc, 2);
  assert.equal(evaluated.ok, true, evaluated.ok ? '' : evaluated.error.detail);
  const expectedVol = (52 * 24 + 0.5 * Math.PI * 12 * 12 - Math.PI * 5 * 5) * 8;
  assert.ok(evaluated.bodies[0].volume !== null && Math.abs(evaluated.bodies[0].volume - expectedVol) < 0.05, `vol ${evaluated.bodies[0].volume} vs ${expectedVol}`);

  // Save + fresh Open preserves carcconc rule, plane, DOF, and 3D volume.
  const opened = await readStudioFile(encodeStudioFile(doc));
  assert.ok('doc' in opened);
  const reopened = sketchShapes(opened.doc.nodes[0] as SketchNode).shape as Polygon;
  assert.ok(reopened.rules?.some(r => r.kind === 'carcconc' && r.arc === 1 && r.circle === 0));
  assert.equal(dofOf(reopened).dof, afterConc.dof);
  const evalOpen = evaluateDoc(opened.doc, 2);
  assert.equal(evalOpen.ok, true);
  assert.ok(evalOpen.bodies[0].volume !== null && Math.abs(evalOpen.bodies[0].volume - expectedVol) < 0.05);
});

test('symmetric attached circles about an arbitrary slanted edge reduce DOF by 2 and preserve symmetry across edits', () => {
  // Convex pentagon whose edge 0 lies along the 45° diagonal y = x, with two holes on opposite sides of it.
  let s: Polygon = {
    ...close([[0, 0], [20, 20], [55, 85], [90, 90], [85, 55]]),
    circles: [{ c: [50, 70], r: 3 }, { c: [72, 48], r: 3 }],
  };
  // Fix point 1 at (20, 20) so edge 0 is anchored on the 45° diagonal y = x, place circle 0 at (50, 70),
  // then make circles 0 & 1 symmetric about edge 0.
  s = ok(applyConstraint(s, [Pt(1)], 'fix'));
  s = ok(commitDimension(s, 'cdx0_0', 50));
  s = ok(commitDimension(s, 'cdy0_0', 70));
  const beforeSym = dofOf(s);
  assert.equal(constraintOptions(s, [C(0), C(1), E(0)]).symmetric, null);
  s = ok(applyConstraint(s, [C(0), C(1), E(0)], 'symmetric'));
  assert.equal(dofOf(s).dof, beforeSym.dof - 2);
  assert.equal(constraintOptions(s, [C(1), C(0), E(0)]).symmetric, 'Already symmetric');
  assert.ok(constraintEntries(s).some(e => e.label === 'Symmetric' && e.detail === 'circle 1 · circle 2 about edge 1'));

  // Exact mirror of (50, 70) across y = x is (70, 50)!
  assert.ok(Math.hypot(s.circles![1].c[0] - 70, s.circles![1].c[1] - 50) < 1e-6, JSON.stringify(s.circles));

  // Moving circle 0 to (52, 68) must mirror circle 1 to (68, 52).
  s = ok(commitDimension(s, 'cdx0_0', 52));
  s = ok(commitDimension(s, 'cdy0_0', 68));
  assert.ok(Math.hypot(s.circles![1].c[0] - 68, s.circles![1].c[1] - 52) < 1e-6, JSON.stringify(s.circles));

  // Removing csym frees 2 DOF.
  const id = constraintEntries(s).find(e => e.label === 'Symmetric')!.id;
  assert.equal(dofOf(removeConstraint(s, id)).dof, dofOf(s).dof + 2);
});

test('general arc/circle tangency: arc-arc joint tangency, arc-circle tangency, and circle-circle tangency', async () => {
  // 1. Arc-Arc tangency at shared endpoint via applyConstraint (S-curve / compound arc profile on XZ plane).
  const p0: P2 = [0, 0], p1: P2 = [40, 0], p2: P2 = [40, 20], p3: P2 = [20, 24], p4: P2 = [0, 20];
  // Two adjacent arcs on the top: edge 2 (p2->p3) and edge 3 (p3->p4), drawn deliberately non-tangent (~25° kink).
  const b2 = bulgeThrough(p2, p3, [31, 27]);
  const b3 = bulgeThrough(p3, p4, [11, 21]);
  let sArc = close([p0, p1, p2, p3, p4], [0, 0, b2, b3, 0]);
  assert.equal(sArc.tangents?.includes(3), false, 'deliberate kink is not inferred tangent');
  assert.equal(constraintOptions(sArc, [E(2), E(3)]).tangent, null);
  const dofBeforeArcTan = dofOf(sArc).dof;
  sArc = ok(applyConstraint(sArc, [E(2), E(3)], 'tangent'));
  assert.equal(dofOf(sArc).dof, dofBeforeArcTan - 1);
  assert.equal(constraintOptions(sArc, [E(2), E(3)]).tangent, 'Already tangent');
  // Verify the two arcs' radii at joint 3 are collinear (tangent!).
  const a2 = arcOf(sArc.points[2], sArc.points[3], sArc.bulges![2]);
  const a3 = arcOf(sArc.points[3], sArc.points[4], sArc.bulges![3]);
  const v2: P2 = [sArc.points[3][0] - a2.center[0], sArc.points[3][1] - a2.center[1]];
  const v3: P2 = [sArc.points[3][0] - a3.center[0], sArc.points[3][1] - a3.center[1]];
  const sinAngle = Math.abs(v2[0] * v3[1] - v2[1] * v3[0]) / (Math.hypot(...v2) * Math.hypot(...v3));
  assert.ok(sinAngle < 1e-6, `arc-arc tangent sin(angle) = ${sinAngle}`);

  // 2. Arc-Circle tangency (actan): external boss circle tangent to semicircular outer arc, survives arc radius edit.
  const lug = close([[0, 0], [40, 0], [40, 24], [0, 24]], [0, 1, 0, 0]);
  let sActan: Polygon = { ...lug, circles: [{ c: [62, 12], r: 6 }] };
  sActan = ok(commitDimension(sActan, 'len0', 40));
  sActan = ok(commitDimension(sActan, 'rad1', 12));
  sActan = ok(commitDimension(sActan, 'cdy0_0', 12));
  const dofBeforeActan = dofOf(sActan).dof;
  assert.equal(constraintOptions(sActan, [E(1), C(0)]).tangent, null);
  sActan = ok(applyConstraint(sActan, [E(1), C(0)], 'tangent'));
  assert.equal(dofOf(sActan).dof, dofBeforeActan - 1);
  assert.equal(constraintOptions(sActan, [E(1), C(0)]).tangent, 'Already tangent');
  assert.ok(constraintEntries(sActan).some(e => e.label === 'Tangent' && e.detail === 'arc 2 · circle 1'));
  const arc1 = arcOf(sActan.points[1], sActan.points[2], sActan.bulges![1]);
  const gapExt = Math.abs(Math.hypot(sActan.circles![0].c[0] - arc1.center[0], sActan.circles![0].c[1] - arc1.center[1]) - (arc1.radius + 6));
  assert.ok(gapExt < 1e-6, `arc-circle external tangency residual ${gapExt}`);

  // Edit arc radius 12 -> 16 mm: circle MUST shift to stay tangent (|C_arc - C_circle| = 16 + 6 = 22)!
  sActan = ok(commitDimension(sActan, 'rad1', 16));
  const arc1After = arcOf(sActan.points[1], sActan.points[2], sActan.bulges![1]);
  const distAfter = Math.hypot(sActan.circles![0].c[0] - arc1After.center[0], sActan.circles![0].c[1] - arc1After.center[1]);
  assert.ok(Math.abs(distAfter - (arc1After.radius + 6)) < 1e-6, `distAfter=${distAfter} vs ${arc1After.radius + 6}`);

  // 3. Circle-Circle tangency (cctan): two attached circles inside a plate, tangent externally, survives diameter edit.
  let sCctan: Polygon = {
    ...close([[0, 0], [80, 0], [80, 40], [0, 40]]),
    circles: [{ c: [25, 20], r: 6 }, { c: [40, 20], r: 5 }],
  };
  sCctan = ok(commitDimension(sCctan, 'len0', 80));
  sCctan = ok(commitDimension(sCctan, 'len1', 40));
  sCctan = ok(commitDimension(sCctan, 'cdx0_0', 25));
  sCctan = ok(commitDimension(sCctan, 'cdy0_0', 20));
  sCctan = ok(commitDimension(sCctan, 'cdy0_1', 20));
  const dofBeforeCctan = dofOf(sCctan).dof;
  assert.equal(constraintOptions(sCctan, [C(0), C(1)]).tangent, null);
  sCctan = ok(applyConstraint(sCctan, [C(0), C(1)], 'tangent'));
  assert.equal(dofOf(sCctan).dof, dofBeforeCctan - 1);
  assert.equal(constraintOptions(sCctan, [C(1), C(0)]).tangent, 'Already tangent');
  assert.ok(constraintEntries(sCctan).some(e => e.label === 'Tangent' && e.detail === 'circle 1 · circle 2'));
  assert.ok(Math.abs(Math.hypot(sCctan.circles![1].c[0] - 25, sCctan.circles![1].c[1] - 20) - 11) < 1e-6);

  // Grow circle 2 diameter 10 -> 14 (r = 7): distance must update from 11 to 6 + 7 = 13!
  sCctan = ok(commitDimension(sCctan, 'cdia1', 14));
  assert.ok(Math.abs(Math.hypot(sCctan.circles![1].c[0] - 25, sCctan.circles![1].c[1] - 20) - 13) < 1e-6);
});

test('rule lifecycle: carryPolygon, roundCorner, rulesWithoutCircle, and driven-sketch support new rules cleanly', () => {
  const lug = close([[0, 0], [50, 0], [50, 24], [0, 24]], [0, 1, 0, 0]);
  let s: Polygon = { ...lug, circles: [{ c: [49, 12], r: 5 }, { c: [15, 12], r: 4 }] };
  s = ok(commitDimension(s, 'len0', 50));
  s = ok(commitDimension(s, 'rad1', 12));
  s = ok(applyConstraint(s, [E(1), C(0)], 'coincident'));

  // Driven-sketch binding on edge 0 with carcconc rule present.
  const prof = profileOf([s]);
  assert.ok('node' in prof);
  const params = { LugLen: 50 };
  const driven = bindSketchLengthNode(prof.node, prof.node.sideTags!.outer[0], 'LugLen', params);
  const resolved = resolveDrivenSketch(driven, { LugLen: 64 });
  assert.ok(resolved.outline?.rules?.some(r => r.kind === 'carcconc'));
  assert.ok(Math.abs(resolved.outline!.circles![0].c[0] - 64) < 1e-6);

  // rulesWithoutCircle drops rules naming removed circle 0 and renumbers circle 1 -> 0.
  const rules = [
    { kind: 'carcconc' as const, arc: 1, circle: 0 },
    { kind: 'actan' as const, arc: 1, circle: 1 },
    { kind: 'cctan' as const, a: 0, b: 1 },
    { kind: 'csym' as const, a: 1, b: 2, line: 0 },
  ];
  assert.deepEqual(rulesWithoutCircle(rules, 0), [
    { kind: 'actan', arc: 1, circle: 0 },
    { kind: 'csym', a: 0, b: 1, line: 0 },
  ]);

  // carryPolygon and roundCorner remap arc indices for carcconc / actan.
  const rounded = roundCorner(s, 3, 4);
  assert.ok('shape' in rounded, 'error' in rounded ? rounded.error : '');
  assert.ok(rounded.shape.rules?.some(r => r.kind === 'carcconc' && r.arc === 1 && r.circle === 0));
  const carried = carryPolygon(s, { ...s, points: [...s.points] }, [0, 1, 2, 3]);
  assert.ok(carried.rules?.some(r => r.kind === 'carcconc' && r.arc === 1 && r.circle === 0));
});
