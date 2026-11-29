import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepMassProperties, checkBrep, curveDomain, evaluateCadPart, evaluateCurve, evaluateSurface,
  loadCadPart, measureBrepEdgeContinuity, reevaluate, saveCadPart,
} from '../dist/index.js';
import { booleanAnalyticTraced } from '../dist/brep/analytic-boolean.js';
import { bindStraightSweepEndCutBindings } from '../dist/brep/straight-sweep-end-cut-bindings.js';

const start = [13, -7, 4], end = [25, 9, 30], xAxis = [-.8, .6, 0];
const delta = end.map((coordinate, i) => coordinate - start[i]);
const length = Math.hypot(...delta), axis = delta.map(coordinate => coordinate / length);
const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const stock = [
  { id: 's', kind: 'sketch', profile: 'circle', center: [18, 21], radius: 2 },
  { id: 'w', kind: 'sweep-curve', mode: 'exact-straight', sketch: 's',
    path: { degree: 1, knots: [0, 0, 1, 1], controlPoints: [start, end], weights: [1, 1] } },
];
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 1e-7, `${actual} vs ${expected}`);

function cutter(removed, inward) {
  const offset = inward ? length + 9 : length - removed;
  const origin = start.map((value, i) => value + offset * axis[i]);
  return [
    { id: 'cutter', kind: 'sketch', profile: 'rectangle', min: [-4, -4], max: [4, 4],
      plane: { origin, normal: inward ? axis.map(value => -value) : axis, xAxis } },
    { id: 'tool', kind: 'extrude', sketch: 'cutter', height: inward ? 9 + removed : 12 },
  ];
}
const cutDoc = (removed, inward = true) => doc([...stock, ...cutter(removed, inward),
  { id: 'cut', kind: 'difference', target: 'w', tool: 'tool' }]);

function checkCut(snapshot, removed, cutterCap) {
  const [{ brep }] = snapshot.outputs, strict = checkBrep(brep, { strict: true });
  assert.ok(strict.valid, strict.issues.join('\n'));
  assert.equal(strict.topology[0].genus, 0);
  assert.deepEqual(strict.counts, { bodies: 1, shells: 1, faces: 4, loops: 4, coedges: 12, edges: 6, vertices: 4 });
  assert.deepEqual(new Set(brep.faces.map(face => face.name)), new Set(['w.start', 'w.side0#1', 'w.side0#2', cutterCap]));
  near(brepMassProperties(brep, 1).volume, Math.PI * 4 * (length - removed));
  assert.ok(strict.maximumPcurveGap < 1e-7);

  for (const edge of brep.edges) {
    const uses = brep.coedges.filter(use => use.edge === edge.id);
    assert.equal(uses.length, 2);
    assert.equal(uses[0].twin, uses[1].id);
    assert.notEqual(uses[0].sense, uses[1].sense);
    const [lo, hi] = curveDomain(edge.curve);
    for (const use of uses) {
      assert.ok(use.pcurve, use.id);
      assert.deepEqual(curveDomain(use.pcurve), [lo, hi]);
      const face = brep.faces.find(face => face.loops.includes(use.loop));
      for (const fraction of [0, .17, .5, .81, 1]) {
        const at = lo + (hi - lo) * fraction, [u, v] = evaluateCurve(use.pcurve, at);
        const point = evaluateCurve(edge.curve, at);
        near(Math.hypot(...evaluateSurface(face.surface, u, v).map((coordinate, i) => coordinate - point[i])), 0);
      }
    }
    const measure = measureBrepEdgeContinuity(brep, edge.id);
    assert.equal(measure.status, 'measured', JSON.stringify(measure));
    assert.equal(measure.sampleCount, 8);
    const angle = edge.curve.degree === 1 ? 0 : 90;
    near(measure.minimumAngleDegrees, angle);
    near(measure.maximumAngleDegrees, angle);
  }
}

test('a finite terminal box preserves six measurable straight Sweep edges through edit and reopen', () => {
  checkCut(evaluateCadPart(cutDoc(3, false)), 3, 'tool.bottom');
  const first = evaluateCadPart(cutDoc(3));
  checkCut(first, 3, 'tool.top');
  const edited = reevaluate(first, { document: cutDoc(5) });
  checkCut(edited, 5, 'tool.top');
  const reopened = loadCadPart(saveCadPart(edited));
  assert.deepEqual(reopened.outputs[0].brep, edited.outputs[0].brep);
  checkCut(reopened, 5, 'tool.top');
});

test('straight Sweep chart rebinding requires complete terminal cut ownership', () => {
  const a = evaluateCadPart(doc(stock)).outputs[0].brep;
  const b = evaluateCadPart(doc(cutter(3, true))).outputs[0].brep;
  const trace = booleanAnalyticTraced(a, b, 'difference', { id: 'cut' });
  assert.ok(trace.complete);
  const bare = { ...trace.brep, coedges: trace.brep.coedges.map(use => ({ ...use, pcurve: null })) };
  const rebound = bindStraightSweepEndCutBindings(a, b, bare, 1e-6, trace);
  assert.ok(rebound);
  assert.deepEqual({ ...rebound, coedges: bare.coedges }, bare);
  assert.deepEqual(rebound, trace.brep);
  assert.equal(bindStraightSweepEndCutBindings(a, b, bare, 1e-6, { ...trace, complete: false }), undefined);

  const cap = a.faces.find(face => face.name === 'w.end');
  const newCap = bare.faces.find(face => face.name === 'tool.top');
  const wrongSources = new Map(trace.faceSources);
  wrongSources.set(newCap.id, { complete: true, sources: [{ operand: 0, faceId: cap.id }] });
  assert.equal(bindStraightSweepEndCutBindings(a, b, bare, 1e-6, { ...trace, faceSources: wrongSources }), undefined);

  const [firstWall, secondWall] = bare.faces.filter(face => face.surface.degreeU === 2);
  const swappedWalls = new Map(trace.faceSources);
  swappedWalls.set(firstWall.id, trace.faceSources.get(secondWall.id));
  swappedWalls.set(secondWall.id, trace.faceSources.get(firstWall.id));
  assert.equal(bindStraightSweepEndCutBindings(a, b, bare, 1e-6, { ...trace, faceSources: swappedWalls }), undefined);

  const [use] = trace.brep.coedges;
  const wrongCurve = { ...use.pcurve, controlPoints: use.pcurve.controlPoints.map(([u, v, z]) => [u + 1e-9, v, z]) };
  const conflicting = { ...bare, coedges: [{ ...use, pcurve: wrongCurve }, ...bare.coedges.slice(1)] };
  assert.equal(bindStraightSweepEndCutBindings(a, b, conflicting, 1e-6, trace), undefined);

  const missed = evaluateCadPart(doc(cutter(-1, true))).outputs[0].brep;
  const disjoint = booleanAnalyticTraced(a, missed, 'difference', { id: 'cut' });
  assert.equal(bindStraightSweepEndCutBindings(a, missed, disjoint.brep, 1e-6, disjoint), undefined);
  near(brepMassProperties(disjoint.brep, 1).volume, Math.PI * 4 * length);
});
