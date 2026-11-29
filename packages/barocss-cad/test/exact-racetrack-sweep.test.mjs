import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepMassProperties, CadPartError, checkBrep, evaluateCadPart, faceGeometry, loadCadPart,
  massPropertiesOf, measureBrepEdgeContinuity, saveCadPart,
} from '../dist/index.js';
import { revolutionOf } from '../dist/nurbs/surfaces/surface-revolution.js';
import { brepQuadratureIntegrals } from '../dist/brep/brep-mass-quadrature.js';
import { evaluateCurve, evaluateSurface } from '../dist/core/math.js';
import { evaluateSurfaceD1 } from '../dist/core/derivatives.js';
import { cross, dot, sub } from '../dist/core/vec3.js';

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

function shellBody(brep, shell) {
  const faces = brep.faces.filter(face => shell.faces.includes(face.id));
  const loops = brep.loops.filter(loop => faces.some(face => face.id === loop.face));
  const coedges = brep.coedges.filter(use => loops.some(loop => loop.id === use.loop));
  const edges = brep.edges.filter(edge => coedges.some(use => use.edge === edge.id));
  const vertices = brep.vertices.filter(vertex => edges.some(edge => edge.vertices.includes(vertex.id)));
  return { ...brep, bodies: [{ ...brep.bodies[0], shells: [shell.id] }], shells: [shell], faces, loops, coedges, edges, vertices };
}

function verifyChartBindings(brep) {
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
    const degree = fixedU ? surface.degreeV : surface.degreeU;
    assert.deepEqual([edge.curve.controlPoints, edge.curve.weights, edge.curve.knots, edge.curve.degree], [boundary, weights, knots, degree]);
  }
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

  verifyChartBindings(brep);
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
  const placed = rail({ radius: 10100, length: .5,
    place: ([x, y]) => [(-x / 3 + y) / Math.SQRT2, (-x / 3 - y) / Math.SQRT2, -4 * x / (3 * Math.SQRT2)] });
  assert.ok(placed.controlPoints.flat().every(value => Math.abs(value) < 10000));
  refuse(document(placed), 'PARAMETER', /path radius must be at most 10000 mm/);
});

const hole = (radius, center = [0, 0]) => [{ kind: 'arc', center, start: [center[0], center[1] + radius], direction: 'cw' }];

test('a concentric bore uses an independent inward exact shell and retains the disk shell', () => {
  const path = rail(), tag = { sideTags: { outer: ['outer'] } };
  const [disk] = evaluateCadPart(document(path, 2, tag)).outputs;
  for (const radius of [1, 1.5, .01]) {
    const snapshot = evaluateCadPart(document(path, 2, { holes: [hole(radius)], sideTags: { outer: ['outer'], holes: [['bore']] } }));
    const [output] = snapshot.outputs, { brep } = output;
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.deepEqual(report.counts, { bodies: 1, shells: 2, faces: 16, loops: 16, coedges: 64, edges: 32, vertices: 16 });
    assert.equal(report.topology[0].genus, 2);
    verifyChartBindings(brep);
    const [outer, inner] = brep.shells.map(shell => shellBody(brep, shell));
    assert.deepEqual(outer, disk.brep);
    assert.ok(inner.faces.every(face => face.name.includes('.hole0.') && face.name.includes('[bore]')));
    const length = 60 + 20*Math.PI;
    const outerProperties = brepQuadratureIntegrals(outer, 12), innerProperties = brepQuadratureIntegrals(inner, 12);
    assert.ok(outerProperties && !outerProperties.meshed && innerProperties && !innerProperties.meshed);
    near(outerProperties.integrals[0], 4*Math.PI*length, 1e-7);
    near(innerProperties.integrals[0], -(radius**2)*Math.PI*length, 1e-7);
    const expected = (4 - radius**2)*Math.PI*length, analytic = massPropertiesOf(output), quadrature = brepMassProperties(brep, 1);
    for (const properties of [analytic, quadrature]) {
      near(properties.volume, expected, 1e-7);
      properties.centroid.forEach(value => near(value, 0));
    }
    quadrature.inertia.forEach((row, i) => row.forEach((value, j) => near(value, analytic.inertia[i][j], 1e-7)));
    for (const face of inner.faces) {
      const { point, du, dv } = evaluateSurfaceD1(face.surface, .27, .39);
      const [x, y] = point, endX = Math.max(-15,Math.min(x,15)), d = Math.hypot(x-endX,y);
      const railPoint = [endX + 10*(x-endX)/d, 10*y/d, 0];
      const sign = face.sense === 'forward' ? 1 : -1;
      near(Math.hypot(...sub(point,railPoint)), radius);
      assert.ok(sign * dot(cross(du,dv),sub(point,railPoint)) < 0);
    }
    assert.deepEqual(loadCadPart(saveCadPart(snapshot)).outputs[0].brep, brep);
  }
});

test('a racetrack bore refuses an eccentric centre, additional holes, a subminimum bore and insufficient wall', () => {
  for (const [holes, code, message] of [
    [[hole(1,[.01,0])], 'GEOMETRY', /bore concentric/],
    [[hole(1),hole(.25)], 'CAPABILITY', /at most one circular hole/],
    [[hole(.009)], 'PARAMETER', /hole radius of at least 0.01 mm/],
    [[hole(2)], 'GEOMETRY', /strictly positive wall clearance/],
    [[hole(2 - .5e-6)], 'GEOMETRY', /strictly positive wall clearance/],
  ]) {
    assert.throws(() => evaluateCadPart(document(rail(), 2, { holes })), error => error instanceof CadPartError
      && error.feature === 'w' && error.code === code && message.test(error.message));
  }
});

function rectangleDocument(path, radial = 2, axial = 1, xAxis = [0, 1, 0], radialX = true) {
  const [x, y] = radialX ? [radial, axial] : [axial, radial];
  return document(path, 2, { profile: 'rectangle', min: [4 - x, 7 - y], max: [4 + x, 7 + y],
    plane: { origin: [3, 2, 1], normal: [1, 0, 0], xAxis },
    sideTags: { outer: ['low', 'right', 'high', 'left'] } });
}

test('a filled rectangular racetrack has outward cylinders, trimmed planes and exact edge bindings', () => {
  const snapshot = evaluateCadPart(rectangleDocument(rail())), { brep } = snapshot.outputs[0];
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 16, loops: 16, coedges: 64, edges: 32, vertices: 16 });
  assert.equal(report.topology[0].genus, 1);
  const geometry = brep.faces.map(face => faceGeometry(face));
  assert.equal(geometry.filter(face => face.kind === 'plane').length, 12);
  const cylinders = geometry.filter(face => face.kind === 'cylinder').sort((a, b) => a.r - b.r);
  assert.equal(cylinders.length, 4);
  cylinders.forEach(({ r, out }, i) => {
    near(r, i < 2 ? 8 : 12);
    assert.equal(out, i < 2 ? -1 : 1);
  });
  for (const side of ['low', 'right', 'high', 'left'])
    assert.equal(brep.faces.filter(face => face.name.endsWith(`side[${side}]`)).length, 4);
  for (const use of brep.coedges) {
    const edge = brep.edges.find(edge => edge.id === use.edge), { surface } = brep.faces.find(face => face.loops.includes(use.loop));
    assert.ok(use.pcurve);
    if (use.pcurve.degree === 2) {
      assert.deepEqual(use.pcurve.knots, edge.curve.knots);
      assert.deepEqual(use.pcurve.weights, edge.curve.weights);
      use.pcurve.controlPoints.forEach(([u, v], index) =>
        near(Math.hypot(...sub(evaluateSurface(surface, u, v), edge.curve.controlPoints[index])), 0));
    }
    for (const t of [0, .17, .5, .83, 1]) {
      const [u, v] = evaluateCurve(use.pcurve, t);
      const actual = evaluateSurface(surface, u, v);
      near(Math.hypot(...sub(actual, evaluateCurve(edge.curve, t))), 0);
    }
  }
  for (const edge of brep.edges) {
    const result = measureBrepEdgeContinuity(brep, edge.id);
    const smooth = edge.id.includes('_section');
    assert.equal(result.status, 'measured');
    near(result.maximumAngleDegrees, smooth ? 0 : 90);
  }
  assert.deepEqual(loadCadPart(saveCadPart(snapshot)).outputs[0].brep, brep);
  const { brep: independent } = evaluateCadPart(rectangleDocument(rail())).outputs[0];
  for (const [i, edge] of brep.edges.entries()) {
    assert.notEqual(edge.curve.knots, independent.edges[i].curve.knots);
    assert.notEqual(edge.curve.weights, independent.edges[i].curve.weights);
  }
});

test('filled rectangular racetrack mass agrees with an independent inertia integral for each signed roll and seam', () => {
  const length = 30, radius = 10, radial = 2, axial = 1;
  const volume = 8 * radial * axial * (length + Math.PI * radius), ab = radial * axial;
  const qy = 8 * ab * length * (radius**2 + radial**2 / 3) + 4 * Math.PI * ab * radius * (radius**2 + radial**2);
  const qx = (2/3) * ab * length**3 + 2 * Math.PI * ab * radius * length**2
    + 16 * ab * length * (radius**2 + radial**2 / 3) + 4 * Math.PI * ab * radius * (radius**2 + radial**2);
  const qz = volume * axial**2 / 3;
  const expected = [qy + qz, qx + qz, qx + qy].map(value => value * .001);
  for (const axis of [[0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    for (const backwards of [false, true]) {
      for (let offset = 0; offset < 6; offset++) {
        const [output] = evaluateCadPart(rectangleDocument(rail({ offset, backwards, gauge: 3 }), radial, axial, axis, axis[2] === 0)).outputs;
        const integrals = brepQuadratureIntegrals(output.brep, 12);
        assert.ok(integrals && !integrals.meshed);
        near(integrals.integrals[0], volume, 1e-7);
        for (const mass of [massPropertiesOf(output), brepMassProperties(output.brep, 1)]) {
          near(mass.volume, volume, 1e-7);
          mass.centroid.forEach(value => near(value, 0));
          mass.inertia.forEach((row, i) => row.forEach((value, j) => near(value, i === j ? expected[i] : 0, 1e-7)));
        }
      }
    }
  }
  const place = ([x, y]) => [13 + .6 * x - .48 * y, -7 + .8 * x + .36 * y, 4 + .8 * y];
  const oblique = rectangleDocument(rail({ place }), radial, 12, [-.48, .36, .8]);
  oblique.features[0].plane.normal = [.6, .8, 0];
  const [tall] = evaluateCadPart(oblique).outputs;
  const integrals = brepQuadratureIntegrals(tall.brep, 12);
  assert.ok(integrals && !integrals.meshed);
  near(integrals.integrals[0], volume * 12, 1e-6);
  massPropertiesOf(tall).centroid.forEach((value, i) => near(value, [13, -7, 4][i]));
});

test('a filled rectangular racetrack refuses insufficient radial clearance, skew roll and a cavity', () => {
  const path = rail();
  const refusal = (doc, code, message) => assert.throws(() => evaluateCadPart(doc),
    error => error instanceof CadPartError && error.feature === 'w' && error.code === code && message.test(error.message));
  for (const a of [10, 11]) refusal(rectangleDocument(path, a), 'PARAMETER', /radial half-width smaller than the path radius/);
  refusal(rectangleDocument(path, 2, 1, [0, Math.SQRT1_2, Math.SQRT1_2]), 'CAPABILITY', /original axes aligned/);
  const doc = rectangleDocument(path);
  doc.features[0].holes = [[{ kind: 'arc', center: [4, 7], start: [4.5, 7], direction: 'cw' }]];
  doc.features[0].sideTags.holes = [['bore']];
  refusal(doc, 'CAPABILITY', /filled bend-aligned rectangle/);
});
