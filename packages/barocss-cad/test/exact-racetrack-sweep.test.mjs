import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepMassProperties, CadPartError, checkBrep, evaluateCadPart, faceGeometry, loadCadPart,
  massPropertiesOf, measureBrepEdgeContinuity, saveCadPart,
} from '../dist/index.js';
import { revolutionOf } from '../dist/nurbs/surfaces/surface-revolution.js';

const near = (a, b, tol = 1e-8) => assert.ok(Math.abs(a - b) <= tol, `${a} differs from ${b}`);

function rail({ length = 30, radius = 10, offset = 0, backwards = false, place = p => p, gauge = 1 } = {}) {
  const a = length / 2, r = radius, w = Math.SQRT1_2;
  const spans = [
    [[-a, -r, 0], [0, -r, 0], [a, -r, 0], 1],
    [[a, -r, 0], [a + r, -r, 0], [a + r, 0, 0], w],
    [[a + r, 0, 0], [a + r, r, 0], [a, r, 0], w],
    [[a, r, 0], [0, r, 0], [-a, r, 0], 1],
    [[-a, r, 0], [-a - r, r, 0], [-a - r, 0, 0], w],
    [[-a - r, 0, 0], [-a - r, -r, 0], [-a, -r, 0], w],
  ];
  const ordered = [...spans.slice(offset), ...spans.slice(0, offset)];
  if (backwards) ordered.reverse().forEach(span => { [span[0], span[2]] = [span[2], span[0]]; });
  return { degree: 2, knots: [-2, -2, -2, -1, -1, .2, .2, .7, .7, 2, 2, 4, 4, 7, 7, 7],
    controlPoints: [...ordered.flatMap(span => span.slice(0, 2)), ordered.at(-1)[2]].map(place),
    weights: [...ordered.flatMap(span => [gauge, gauge * span[3]]), gauge] };
}

function document(path, radius = 2, section = {}) {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 'disk', kind: 'sketch', profile: 'circle', center: [0, 0], radius, ...section },
    { id: 'w', kind: 'sweep-curve', sketch: 'disk', path, mode: 'exact' },
  ] };
}

test('a closed racetrack produces a native cap-free tube with exact shared chart boundaries', () => {
  const snapshot = evaluateCadPart(document(rail(), 2, { sideTags: { outer: ['tube'] } }));
  const [output] = snapshot.outputs, { brep } = output;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.equal(report.topology[0].genus, 1);
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 32, edges: 16, vertices: 8 });
  assert.ok(brep.faces.every(face => face.name.includes('side[tube]')));
  const cylinders = brep.faces.map(face => faceGeometry(face)).filter(face => face.kind === 'cylinder');
  assert.equal(cylinders.length, 4);
  for (const face of cylinders) {
    near(face.r, 2);
    near(Math.abs(face.a[0]), 1);
    assert.equal(face.out, 1);
  }
  const toroids = brep.faces.map(face => revolutionOf(face.surface, 50)).filter(rev => rev?.profile.kind === 'arc');
  assert.equal(toroids.length, 4);
  for (const rev of toroids) {
    near(rev.profile.c[0], 10);
    near(rev.profile.r, 2);
    near(rev.patch.span, Math.PI);
  }

  for (const use of brep.coedges) {
    const edge = brep.edges.find(edge => edge.id === use.edge);
    const owner = brep.faces.find(face => face.loops.includes(use.loop)), { surface } = owner;
    const twin = brep.coedges.find(peer => peer.id === use.twin);
    assert.deepEqual([twin.twin, twin.edge], [use.id, edge.id]);
    assert.notEqual(twin.sense, use.sense);
    assert.notEqual(twin.loop, use.loop);
    assert.ok(use.pcurve);
    const [a, b] = use.pcurve.controlPoints;
    const fixedU = a[0] === b[0], fixed = fixedU ? a[0] : a[1];
    const index = fixed === 0 ? 0 : (fixedU ? surface.controlPoints.length : surface.controlPoints[0].length) - 1;
    const boundary = fixedU ? surface.controlPoints[index] : surface.controlPoints.map(row => row[index]);
    const weights = fixedU ? surface.weights[index] : surface.weights.map(row => row[index]);
    const knots = fixedU ? surface.knotsV : surface.knotsU;
    assert.deepEqual([edge.curve.controlPoints, edge.curve.weights, edge.curve.knots], [boundary, weights, knots]);
  }
  const transverse = brep.edges.filter(edge => edge.id.includes('_section'));
  assert.equal(transverse.length, 8);
  assert.equal(transverse.filter(edge => edge.name.includes('span4') && edge.name.includes('span1')).length, 2);
  for (const edge of brep.edges) {
    const result = measureBrepEdgeContinuity(brep, edge.id, { curvature: true });
    assert.equal(result.status, 'measured');
    near(result.maximumAngleDegrees, 0);
    assert.equal(result.curvature.status, 'measured');
    if (transverse.includes(edge)) assert.ok(result.curvature.maximumDifference > .1);
    else near(result.curvature.maximumDifference, 0);
  }
  assert.deepEqual(loadCadPart(saveCadPart(snapshot)).outputs[0].brep, brep);
});

test('the swept volume and centre hold across travel, seam, placement and short straights', () => {
  const center = [13, -7, 4];
  const place = ([x, y]) => [13 + .6 * x - .48 * y, -7 + .8 * x + .36 * y, 4 + .8 * y];
  const placements = Array.from({ length: 6 }, (_, offset) => [false, true].map(backwards =>
    [{ offset, backwards, gauge: 3, place }, center])).flat();
  for (const [options, expectedCenter] of [[{}, [0, 0, 0]], ...placements, [{ offset: 4, length: .5 }, [0, 0, 0]]]) {
    const [output] = evaluateCadPart(document(rail(options))).outputs;
    const expected = 4 * Math.PI * (2 * (options.length ?? 30) + 20 * Math.PI);
    const analytic = massPropertiesOf(output), independent = brepMassProperties(output.brep, 1);
    for (const mass of [analytic, independent]) {
      near(mass.volume, expected, 1e-7);
      mass.centroid.forEach((value, axis) => near(value, expectedCenter[axis]));
      mass.inertia.forEach((row, i) => row.forEach((value, j) => near(value, analytic.inertia[i][j], 1e-7)));
    }
  }
  const [large] = evaluateCadPart(document(rail({ radius: 8000, length: .5, place }))).outputs;
  near(massPropertiesOf(large).volume, 4*Math.PI*(1+16000*Math.PI), 1e-6);
  assert.ok(checkBrep(large.brep, { strict: true }).valid);
});

test('a racetrack refuses an open seam, wrong quarter, reversed handle, skew and zero clearance', () => {
  function refuse(doc, code, detail) {
    assert.throws(() => evaluateCadPart(doc), error => error instanceof CadPartError && error.feature === 'w'
      && error.code === code && detail.test(error.message));
  }
  for (const mutate of [path => { path.controlPoints[12][0] += .01; }, path => { path.weights[3] = .72; },
    path => { path.controlPoints[1][0] = -16; }, path => { path.controlPoints[9][2] += .01; },
    path => { path.controlPoints[6][0] += .01; }]) {
    const path = rail();
    mutate(path);
    refuse(document(path), 'GEOMETRY', /equal parallel lines.*forward tangents/);
  }
  refuse(document(rail(), 10), 'PARAMETER', /positive radial clearance/);
  refuse(document(rail(), 2, { holes: [[{ kind: 'arc', center: [0, 0], start: [1, 0], direction: 'ccw' }]] }),
    'CAPABILITY', /one circular disk without holes/);
  const placed = rail({ radius: 10100, length: .5,
    place: ([x, y]) => [(-x / 3 + y) / Math.SQRT2, (-x / 3 - y) / Math.SQRT2, -4 * x / (3 * Math.SQRT2)] });
  assert.ok(placed.controlPoints.flat().every(value => Math.abs(value) < 10000));
  refuse(document(placed), 'PARAMETER', /path radius must be at most 10000 mm/);
});
