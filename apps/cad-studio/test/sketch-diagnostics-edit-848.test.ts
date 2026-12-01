import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { commitDimension, solveShape, xyPlane, type EditRefusalClassification, type Polygon, type SketchPick, type SketchShape, type SketchState } from '@barocss/cad-model/sketch';
import {
  concentricCircleDistanceConflict,
  concentricVsDistanceConflict,
  equalArcRadiusConflict,
  equalRadiusApplyConflict,
  tangentPerpendicularJointConflict,
} from '../src/sketch/constraintList';
import { SketchRefusalDiagnostic, SketchSolverDiagnostics } from '../src/ui/sketchPresentation';
import { studioSketchViewportActions } from '../src/viewport/studioSketchViewportActions';

const E = (i: number): SketchPick => ({ kind: 'edge', i });
const C = (i: number): SketchPick => ({ kind: 'circle', i });

function mixedTwoArc(): Polygon {
  const r = 6, b = Math.tan(Math.PI / 8);
  return {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [60, 0], [60, 30], [54, 36], [6, 36], [0, 30]],
    bulges: [0, 0, b, 0, b, 0],
    hv: { h: [0, 3], v: [1, 5] },
    lengths: { 0: 60 },
    radii: { 2: r },
    tangents: [2, 3, 4, 5],
    equalRadii: [[2, 4]],
  };
}

function harness(source: Polygon) {
  const sketch: SketchState = { shape: source, tool: 'select', plane: xyPlane() };
  const shapes: (SketchShape | null)[] = [];
  const errors: { reason: string; classification?: EditRefusalClassification }[] = [];
  const conflicts: { reason: string; shape: Polygon; ids: readonly string[] }[] = [];
  const actions = studioSketchViewportActions({
    liveShape: { current: source },
    sketch,
    currentSketchSource: () => undefined,
    updateShape: shape => { shapes.push(shape); },
    setSketch: () => undefined,
    clearOutlinePickIssue: () => undefined,
    updateCircleDiameter: () => undefined,
    trimSketch: () => undefined,
    setSketchError: (reason, classification) => { errors.push({ reason, classification }); },
    setConstraintConflict: (reason, shape, ids) => { conflicts.push({ reason, shape, ids }); },
  });
  return { actions, shapes, errors, conflicts };
}

test('mixed-profile conflict attribution identifies exact IDs for equal-radius, concentric-distance, and tangent-perpendicular conflicts', () => {
  const shape = mixedTwoArc();

  // Equal-radius conflict: editing rad4 to 10 contradicts eqr:2_4 and rad:2 = 6.
  assert.deepEqual(equalArcRadiusConflict(shape, 'rad4', 10), {
    ids: ['eqr:2_4', 'rad:2'],
    otherArc: 2,
    radius: 6,
  });
  // Tolerance boundary: within 6e-7 of 6 mm is NOT claimed as a proven conflict.
  assert.equal(equalArcRadiusConflict(shape, 'rad4', 6 + 5e-7), undefined);
  assert.equal(equalArcRadiusConflict(shape, 'rad4', 6), undefined);

  // Equal-radius apply conflict when both arcs already have incompatible locked radii.
  const dualRadii: Polygon = { ...shape, equalRadii: [], radii: { 2: 6, 4: 8 } };
  assert.deepEqual(equalRadiusApplyConflict(dualRadii, [E(2), E(4)], 'equal')?.ids, ['rad:2', 'rad:4']);
  assert.equal(equalRadiusApplyConflict({ ...dualRadii, radii: { 2: 6, 4: 6 } }, [E(2), E(4)], 'equal'), undefined);

  // Tangent + perpendicular shared-endpoint conflict in either direction.
  assert.deepEqual(tangentPerpendicularJointConflict(shape, [E(1), E(2)], 'perpendicular')?.ids, ['tan:2']);
  const withPerp: Polygon = { ...shape, tangents: [3, 4, 5], rules: [{ kind: 'perpendicular', a: 1, b: 2, at: 'shared-endpoint' }] };
  assert.deepEqual(tangentPerpendicularJointConflict(withPerp, [E(1), E(2)], 'tangent')?.ids, ['rule:0']);

  // Concentric circles + positive distance conflict in either direction.
  const concentricCircles: Polygon = {
    kind: 'polygon', closed: true, points: [[0, 0], [60, 0], [60, 30], [0, 30]],
    hv: { h: [0, 2], v: [1, 3] },
    circles: [{ c: [20, 15], r: 5 }, { c: [20, 15], r: 3 }],
    rules: [{ kind: 'cconc', a: 0, b: 1 }],
  };
  assert.deepEqual(concentricCircleDistanceConflict(concentricCircles, 'ccdist0_1', 10), { ids: ['rule:0'], a: 0, b: 1 });
  assert.equal(concentricCircleDistanceConflict(concentricCircles, 'ccdist0_1', 0), undefined);

  const spacedCircles: Polygon = {
    ...concentricCircles,
    circles: [{ c: [15, 15], r: 4 }, { c: [35, 15], r: 4 }],
    rules: [{ kind: 'ccdx', a: 0, b: 1, value: 20 }],
  };
  assert.deepEqual(concentricVsDistanceConflict(spacedCircles, [C(0), C(1)], 'coincident')?.ids, ['rule:0']);
});

test('studioSketchViewportActions routes mixed-profile equal-radius conflict and redundant refusal cleanly without mutating source', () => {
  const source = mixedTwoArc();
  const snapshot = structuredClone(source);
  const { actions, shapes, errors, conflicts } = harness(source);

  // Conflicting radius edit via panel -> attributed to ['eqr:2_4', 'rad:2'] with zero state mutation.
  assert.equal(actions.recoverPanelDimension(source, 'radii', 4, 10), true);
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0].ids, ['eqr:2_4', 'rad:2']);
  assert.match(conflicts[0].reason, /equal-radius arc 3 locked at R6 mm/);
  assert.deepEqual(shapes, []);
  assert.deepEqual(source, snapshot);

  // Redundant radius edit via inline dimension -> classified as 'redundant' with zero state mutation.
  actions.onDimCommit?.('rad4', 6, source);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].classification, 'redundant');
  assert.match(errors[0].reason, /already implied/);
  assert.deepEqual(shapes, []);
  assert.deepEqual(source, snapshot);
});

test('SketchSolverDiagnostics and SketchRefusalDiagnostic render explicit rank, DOF, residuals, tolerances, and classification', () => {
  const shape = mixedTwoArc();
  const solved = solveShape(shape);
  assert.ok(solved.ok && solved.diagnostics);

  const diagHtml = renderToStaticMarkup(createElement(SketchSolverDiagnostics, {
    rank: solved.rank,
    dof: solved.dof,
    rows: solved.rows,
    diagnostics: solved.diagnostics,
  }));
  assert.match(diagHtml, /<details[^>]*><summary>Solver diagnostics<\/summary>/);
  assert.match(diagHtml, new RegExp(`rank ${solved.rank} · ${solved.dof} DOF`));
  assert.match(diagHtml, /bounded-length-angle-v1/);
  assert.match(diagHtml, /lin 1e-7 mm · ang 1e-9 rad · rank 1e-10/);
  assert.match(diagHtml, /Max residual/);

  const redundantRes = commitDimension(shape, 'rad4', 6);
  assert.ok(!redundantRes.ok && redundantRes.classification === 'redundant');
  const redHtml = renderToStaticMarkup(createElement(SketchRefusalDiagnostic, {
    refusal: { classification: 'redundant', reason: redundantRes.reason, redundantRows: 1 },
  }));
  assert.match(redHtml, /data-refusal-kind="redundant"/);
  assert.match(redHtml, /Redundant \(consistent\)/);
  assert.match(redHtml, /\+1 redundant eq/);

  const conflictHtml = renderToStaticMarkup(createElement(SketchRefusalDiagnostic, {
    refusal: { classification: 'inconsistent', reason: 'Conflict', conflictIds: ['eqr:2_4', 'rad:2'] },
  }));
  assert.match(conflictHtml, /data-refusal-kind="inconsistent"/);
  assert.match(conflictHtml, /Inconsistent \(conflict\)/);
  assert.match(conflictHtml, /IDs: eqr:2_4, rad:2/);
});
