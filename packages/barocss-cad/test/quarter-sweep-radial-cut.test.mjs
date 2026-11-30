import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepMassProperties, checkBrep, curveDomain, evaluateCadPart, evaluateCurve, evaluateSurface,
  loadCadPart, measureBrepEdgeContinuity, reevaluate, saveCadPart,
} from '../dist/index.js';
import { booleanAnalyticTraced } from '../dist/brep/analytic-boolean.js';
import { bindQuarterSweepRadialCutBindings } from '../dist/brep/quarter-sweep-radial-cut-bindings.js';

const rail = { degree: 2, knots: [0, 0, 0, 1, 1, 1],
  controlPoints: [[20, 0, 0], [20, 0, 20], [0, 0, 20]], weights: [1, .707106781, 1] };
const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const stock = radius => [
  { id: 's', kind: 'sketch', profile: 'circle', center: [7, 8], radius },
  { id: 'w', kind: 'sweep-curve', sketch: 's', mode: 'exact', path: rail },
];
function cutter(turn, minWidth = -10) {
  return [
    { id: 'clip', kind: 'sketch', profile: 'rectangle', min: [minWidth, -5], max: [10, 35],
      plane: { origin: [0, 0, 0], normal: [-Math.sin(turn), 0, Math.cos(turn)], xAxis: [0, -1, 0] } },
    { id: 'tool', kind: 'extrude', sketch: 'clip', height: 50 },
  ];
}
const cutDoc = (radius, turn) => doc([...stock(radius), ...cutter(turn),
  { id: 'cut', kind: 'difference', target: 'w', tool: 'tool' }]);
const near = (actual, expected, tolerance = 1e-7) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} vs ${expected}`);
const pointGap = (left, right) => Math.hypot(...left.map((coordinate, i) => coordinate - right[i]));

function checkCut(snapshot, radius, turn) {
  const [{ brep }] = snapshot.outputs, strict = checkBrep(brep, { strict: true });
  assert.ok(strict.valid, strict.issues.join('\n'));
  assert.equal(strict.topology[0].genus, 0);
  assert.deepEqual(strict.counts, { bodies: 1, shells: 1, faces: 4, loops: 4, coedges: 12, edges: 6, vertices: 4 });
  assert.deepEqual(new Set(brep.faces.map(face => face.name)), new Set(['w.start', 'w.side0', 'w.side1', 'tool.bottom']));
  near(brepMassProperties(brep, 1).volume, 20 * turn * Math.PI * radius ** 2);
  assert.ok(strict.maximumPcurveGap < 1e-8);

  let seams = 0;
  for (const edge of brep.edges) {
    const isSeam = edge.name.includes('w.side0|w.side1'), [lo, hi] = curveDomain(edge.curve);
    const uses = brep.coedges.filter(use => use.edge === edge.id);
    assert.equal(uses.length, 2);
    assert.equal(uses[0].twin, uses[1].id);
    assert.notEqual(uses[0].sense, uses[1].sense);
    if (isSeam) seams++;
    for (const use of uses) {
      assert.ok(use.pcurve, use.id);
      assert.deepEqual(curveDomain(use.pcurve), [lo, hi]);
      const face = brep.faces.find(face => face.loops.includes(use.loop));
      for (const fraction of [0, .17, .5, .81, 1]) {
        const at = lo + (hi - lo) * fraction, [u, v] = evaluateCurve(use.pcurve, at);
        near(pointGap(evaluateSurface(face.surface, u, v), evaluateCurve(edge.curve, at)), 0, 1e-8);
      }
      if (isSeam) {
        assert.equal(use.pcurve.degree, 1);
        assert.notEqual(use.pcurve.weights[0], use.pcurve.weights[1], 'seam needs a rational native parameter map');
      }
    }
    const measurement = measureBrepEdgeContinuity(brep, edge.id);
    assert.equal(measurement.status, 'measured', JSON.stringify(measurement));
    assert.equal(measurement.sampleCount, 8);
    near(measurement.minimumAngleDegrees, isSeam ? 0 : 90, 1e-6);
    near(measurement.maximumAngleDegrees, isSeam ? 0 : 90, 1e-6);
  }
  assert.equal(seams, 2);
}

test('radial terminal subtraction restores quarter Sweep rims and rational seams after a radius edit', () => {
  const first = evaluateCadPart(cutDoc(2, Math.PI / 4));
  checkCut(first, 2, Math.PI / 4);
  const changed = reevaluate(first, { document: cutDoc(2.5, Math.PI / 4) });
  checkCut(changed, 2.5, Math.PI / 4);
  const reopened = loadCadPart(saveCadPart(changed));
  assert.deepEqual(reopened.outputs[0].brep, changed.outputs[0].brep);
  checkCut(reopened, 2.5, Math.PI / 4);
  checkCut(evaluateCadPart(cutDoc(2, Math.PI / 3)), 2, Math.PI / 3);
});

test('radial chart repair requires a complete finite box, unchanged walls and single-source ancestry', () => {
  const a = evaluateCadPart(doc(stock(2))).outputs[0].brep;
  const b = evaluateCadPart(doc(cutter(Math.PI / 4))).outputs[0].brep;
  const trace = booleanAnalyticTraced(a, b, 'difference', { id: 'cut' });
  const bare = { ...trace.brep, coedges: trace.brep.coedges.map(use => ({ ...use, pcurve: null })) };
  const rebound = bindQuarterSweepRadialCutBindings(a, b, bare, 1e-6, trace);
  assert.deepEqual(rebound, trace.brep);
  assert.ok(rebound.coedges.every(use => use.pcurve));
  assert.deepEqual({ ...rebound, coedges: bare.coedges }, bare);
  assert.equal(bindQuarterSweepRadialCutBindings(a, b, bare, 1e-6, { ...trace, complete: false }), undefined);

  const walls = bare.faces.filter(face => face.name.startsWith('w.side'));
  const swapped = new Map(trace.faceSources);
  swapped.set(walls[0].id, trace.faceSources.get(walls[1].id));
  swapped.set(walls[1].id, trace.faceSources.get(walls[0].id));
  assert.equal(bindQuarterSweepRadialCutBindings(a, b, bare, 1e-6, { ...trace, faceSources: swapped }), undefined);

  const partial = evaluateCadPart(doc(cutter(Math.PI / 4, -.5))).outputs[0].brep;
  assert.equal(bindQuarterSweepRadialCutBindings(a, partial, bare, 1e-6, trace), undefined);
});
