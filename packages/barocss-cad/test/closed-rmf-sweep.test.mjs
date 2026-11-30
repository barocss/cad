import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep, evaluateCadPart, evaluateCurve, evaluateSurface, loadCadPart, massPropertiesOf, measureBrepEdgeContinuity, saveCadPart, surfaceDomain,
} from '../dist/index.js';
import { evaluateCurveD1, evaluateSurfaceD1 } from '../dist/core/derivatives.js';

// Four C2 cubics from the cyclic control vertices [240,0,0], [0,120,120], [-60,0,-30], [0,-90,90].
const controlPoints = [[160,5,35], [160,40,40], [80,80,80], [30,80,75], [-20,80,70], [-40,40,20], [-40,5,15],
  [-40,-30,10], [-20,-60,50], [30,-60,55], [80,-60,60], [160,-30,30], [160,5,35]];
const rail = { degree: 3, knots: [0,0,0,0,1,1,1,2,2,2,3,3,3,4,4,4,4], controlPoints, weights: Array(13).fill(1) };
const authored = (path = rail, half = 1) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
  { id: 's', kind: 'sketch', profile: 'rectangle', min: [-half, -half], max: [half, half],
    plane: { origin: [160,5,35], normal: [0,35,5], xAxis: [1,0,0] } },
  { id: 'w', kind: 'sweep-curve', sketch: 's', mode: 'exact', path },
] });
const distance = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));

test('closed cubic Sweep corrects the frame by rail length and sews a smooth native ring', () => {
  const doc = authored(), snapshot = evaluateCadPart(doc), [output] = snapshot.outputs;
  const { brep, sweepFit } = output, check = checkBrep(brep, { strict: true });
  assert.ok(check.valid, check.issues.join(', '));
  assert.deepEqual(check.topology.map(({ genus, shells }) => [genus, shells]), [[1, 1]]);
  assert.equal(check.maximumVertexGap, 0);
  assert.equal(check.maximumEdgeSurfaceGap, 0);
  assert.equal(check.counts.faces, 4 * sweepFit.spanCount);
  assert.ok(sweepFit.sampledDeviationMM <= sweepFit.fitTargetMM);
  // Independent tangent-connection quadrature and RK4 transport on the original cubic coefficients.
  assert.ok(Math.abs(sweepFit.closure.railLengthMM - 571.0629078891185) < 2e-6);
  assert.ok(Math.abs(sweepFit.closure.correctionRadians - 0.09857029030693135) < 2e-9);
  assert.ok(Math.abs(massPropertiesOf(output, 1).volume - 4 * 571.0629078891185) < 1);
  const wall = brep.faces.filter(face => face.name.startsWith('w.side0#'));
  for (const [t, x] of [[1, [-0.03427056917767103, 0.9388175205607505, 0.34270569177707516]],
    [2, [-0.9243145580127621, 0.05397084358168113, -0.3777959050714472]],
    [3, [-0.015759530728306385, -0.9873780209796842, 0.15759530728250187]]]) {
    const surface = wall.find(face => surfaceDomain(face.surface).v[1] === t).surface;
    const a = evaluateSurface(surface, 0, t), b = evaluateSurface(surface, 1, t);
    assert.ok(distance(a.map((v, i) => (b[i] - v) / 2), x) < 2e-8);
  }
  for (let i = 0; i < wall.length; i++) {
    const a = wall[i].surface, b = wall[(i + 1) % wall.length].surface;
    for (const u of [0, 0.25, 0.5, 1]) {
      const left = evaluateSurfaceD1(a, u, surfaceDomain(a).v[1]), right = evaluateSurfaceD1(b, u, surfaceDomain(b).v[0]);
      assert.ok(distance(left.point, right.point) < 1e-12);
      assert.ok(distance(left.dv, right.dv) < 2e-11);
    }
  }
  const closure = brep.edges.filter(edge => edge.id.startsWith('w_segment' + sweepFit.spanCount + '_ende'));
  assert.equal(closure.length, 4);
  for (const edge of closure) {
    const continuity = measureBrepEdgeContinuity(brep, edge.id);
    assert.equal(continuity.status, 'measured');
    assert.ok(continuity.maximumAngleDegrees < 2e-6);
  }
  const reopened = loadCadPart(saveCadPart(snapshot)).outputs[0];
  assert.deepEqual(reopened.brep, brep);
  assert.deepEqual(reopened.sweepFit, sweepFit);
});

test('closed cubic Sweep refuses an unmatched seam tangent and an oversized square', () => {
  const broken = structuredClone(rail);
  broken.controlPoints.at(-2)[2] += 1;
  assert.throws(() => evaluateCadPart(authored(broken)), err => err.code === 'OPEN_SWEEP_RAIL' && /matching velocity and acceleration/.test(err.message));
  assert.throws(() => evaluateCadPart(authored(rail, 50)), err => err.code === 'OPEN_SWEEP_CLEARANCE');
});

const guideCurve = (xOffset, zOffset) => ({ ...rail,
  controlPoints: controlPoints.map(([x, y, z]) => [x + xOffset + y / 16, y, z + zOffset + x / 8]),
});
const guided = guide => {
  const doc = authored();
  return { ...doc, features: [doc.features[0], { ...doc.features[1], guide }] };
};

test('matched closed cubic guides orient the section and retain fitted references on replacement', () => {
  const path = { ...rail, kind: 'curve', id: 'rail' };
  const guides = [guideCurve(8, 20), guideCurve(-18, 30)];
  const outputs = guides.map(guide => {
    const snapshot = evaluateCadPart(guided(guide)), [output] = snapshot.outputs;
    const curve = { ...guide, kind: 'curve', id: 'guide' };
    const { brep, sweepFit } = output, check = checkBrep(brep, { strict: true });
    assert.ok(check.valid);
    assert.equal(check.topology[0].genus, 1);
    assert.equal(check.maximumEdgeSurfaceGap, 0);
    assert.ok(sweepFit.closure.guideMinimumTransverseMM > 6);
    const wall = brep.faces.filter(face => face.name.startsWith('w.side0#'));
    for (const t of [0, 0.25, 1, 1.75, 2, 2.25, 3, 4]) {
      const point = evaluateCurve(path, t);
      const derivative = t > 0 && t < 4 && Number.isInteger(t)
        ? controlPoints[t * 3 + 1].map((x, i) => 3 * (x - point[i])) : evaluateCurveD1(path, t).derivative;
      const toward = evaluateCurve(curve, t).map((x, i) => x - point[i]);
      const axial = toward.reduce((sum, x, i) => sum + x * derivative[i], 0) / Math.hypot(...derivative) ** 2;
      const transverse = toward.map((x, i) => x - axial * derivative[i]);
      const expected = transverse.map(x => x / Math.hypot(...transverse));
      const { surface } = t === 0 ? wall[0] : wall.find(face => surfaceDomain(face.surface).v[1] === t);
      const a = evaluateSurface(surface, 0, t), b = evaluateSurface(surface, 1, t);
      assert.ok(distance(a.map((v, i) => (b[i] - v) / 2), expected) < 1e-10);
    }
    const first = evaluateSurfaceD1(wall[0].surface, 0.5, 0), last = evaluateSurfaceD1(wall.at(-1).surface, 0.5, 4);
    assert.deepEqual(first.point, last.point);
    assert.ok(distance(first.dv, last.dv) < 2e-11);
    const reopened = loadCadPart(saveCadPart(snapshot));
    assert.deepEqual(reopened.document.features[1].guide, guide);
    assert.deepEqual(reopened.outputs[0].brep, brep);
    return brep;
  });
  assert.deepEqual(outputs[0].faces.map(f => [f.name, surfaceDomain(f.surface)]), outputs[1].faces.map(f => [f.name, surfaceDomain(f.surface)]));
  assert.deepEqual(outputs[0].edges.map(e => e.name), outputs[1].edges.map(e => e.name));
  assert.notDeepEqual(outputs[0].vertices, outputs[1].vertices);
});

test('guide refuses a tangent between stations and incompatible closed guide joins', () => {
  const { derivative } = evaluateCurveD1({ ...rail, kind: 'curve', id: 'rail' }, 0.413);
  const tangent = { ...rail, controlPoints: controlPoints.map(p => p.map((x, i) => x + derivative[i] / 16)) };
  assert.throws(() => evaluateCadPart(guided(tangent)), error => error.code === 'SWEEP_GUIDE' && /nonzero transverse/.test(error.message));
  const broken = guideCurve(8, 20);
  broken.controlPoints.at(-2)[2] += 1;
  assert.throws(() => evaluateCadPart(guided(broken)), error => error.code === 'SWEEP_GUIDE' && /matching velocity/.test(error.message));
});
