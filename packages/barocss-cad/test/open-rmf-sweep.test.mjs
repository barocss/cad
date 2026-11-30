import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  brepMassProperties, CadPartError, checkBrep, coedgeVertices, curveDomain, evaluateCadPart,
  evaluateCurve, evaluateSurface, faceGeometry, loadCadPart, massPropertiesOf, measureBrepEdgeContinuity, reevaluate, saveCadPart, surfaceDomain, surfaceEvaluator,
} from '../dist/index.js';
import { fittedSweepIsInjective } from '../dist/brep/open-rmf-jacobian.js';
import { certifyRationalRail } from '../dist/brep/open-rmf-rational-proof.js';
import { planFittedHelixFilletContact } from '../dist/brep/fitted-helix-fillet-bindings.js';
import { straightRimCurve } from '../dist/brep/open-rmf-end-cut-bindings.js';
import { evaluateSurfaceD1 } from '../dist/core/derivatives.js';

const radiusMM = 20;
const risePerRadianMM = 4;
const turn = 2 * Math.PI;
const pitchMM = risePerRadianMM * turn;
const analyticSpeed = Math.hypot(radiusMM, risePerRadianMM);
const analyticLengthMM = turn * analyticSpeed;
const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
const expectedAreaMM2 = 4;
const edgeToleranceMM = 1e-7;
const add = (a, b) => a.map((value, axis) => value + b[axis]);
const sub = (a, b) => a.map((value, axis) => value - b[axis]);
const scale = (a, factor) => a.map(value => value * factor);
const dot = (a, b) => a.reduce((sum, value, axis) => sum + value * b[axis], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = value => Math.hypot(...value);
const unit = value => scale(value, 1 / length(value));
const distance = (a, b) => length(sub(a, b));
const mix = (a, b, t) => add(scale(a, 1 - t), scale(b, t));
const lerp = ([a, b], t) => a + t * (b - a);
const near = (actual, expected, tolerance, label) => assert.ok(Math.abs(actual - expected) <= tolerance,
  `${label}: ${actual} versus ${expected}, tolerance ${tolerance}`);

const helix = angle => [radiusMM * Math.cos(angle), radiusMM * Math.sin(angle), risePerRadianMM * angle];
const helixD1 = angle => [-radiusMM * Math.sin(angle), radiusMM * Math.cos(angle), risePerRadianMM];

function normalFrame(center, tangent, angle) {
  const normal = unit([-tangent[1], tangent[0], 0]);
  const binormal = cross(tangent, normal);
  return { center, tangent, x: add(scale(normal, Math.cos(angle)), scale(binormal, Math.sin(angle))),
    y: add(scale(normal, -Math.sin(angle)), scale(binormal, Math.cos(angle))) };
}

function analyticFrame(t) {
  const angle = turn * t;
  // Torsion per unit arc length is h / (R² + h²). The opposite rotation cancels Frenet roll.
  return normalFrame(helix(angle), scale(helixD1(angle), 1 / analyticSpeed), -risePerRadianMM * angle / analyticSpeed);
}

function helixRail(spanCount = 16, angle = turn) {
  const step = angle / spanCount;
  const spans = Array.from({ length: spanCount }, (_, i) => {
    const a = i * step, b = (i + 1) * step;
    return [helix(a), add(helix(a), scale(helixD1(a), step / 3)),
      sub(helix(b), scale(helixD1(b), step / 3)), helix(b)];
  });
  const controlPoints = [spans[0][0], ...spans.flatMap(span => span.slice(1))];
  const joins = spans.slice(1).flatMap((_, i) => Array(3).fill((i + 1) / spanCount));
  return { spans, path: { degree: 3, knots: [0, 0, 0, 0, ...joins, 1, 1, 1, 1], controlPoints,
    weights: Array(controlPoints.length).fill(1) } };
}

function bernsteinCoefficients([a, b, c, d]) {
  const d1 = [scale(sub(b, a), 3), scale(sub(c, b), 3), scale(sub(d, c), 3)];
  const d2 = [scale(sub(d1[1], d1[0]), 2), scale(sub(d1[2], d1[1]), 2)];
  return t => {
    const q = 1 - t;
    const point = add(add(scale(a, q ** 3), scale(b, 3 * q ** 2 * t)), add(scale(c, 3 * q * t ** 2), scale(d, t ** 3)));
    const velocity = add(add(scale(d1[0], q ** 2), scale(d1[1], 2 * q * t)), scale(d1[2], t ** 2));
    return { point, velocity, acceleration: mix(...d2, t) };
  };
}

function integrate(f, end = 1) {
  // Eight-point Gauss integration of a single authored cubic Bezier span.
  const nodes = [0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363];
  const weights = [0.362683783378362, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];
  return nodes.reduce((sum, x, i) => sum + weights[i] * (f(end * (1 - x) / 2) + f(end * (1 + x) / 2)), 0) * end / 2;
}

function authoredReference(spans) {
  let lengthMM = 0, roll = 0;
  const cubics = spans.map(poles => {
    const at = bernsteinCoefficients(poles);
    // In the Z-referenced tangent basis, the Frenet rotation term is Tz times the tangent azimuth rate.
    const rate = t => {
      const { velocity, acceleration } = at(t);
      const [x, y, z] = velocity;
      return -(z / length(velocity)) * (x * acceleration[1] - y * acceleration[0]) / (x * x + y * y);
    };
    const initialRoll = roll;
    roll += integrate(rate);
    lengthMM += integrate(t => length(at(t).velocity));
    return { at, initialRoll, rate };
  });
  return { lengthMM, frame(t) {
    const station = t * cubics.length, i = Math.min(Math.floor(station), cubics.length - 1);
    const span = cubics[i], local = station - i;
    const { point, velocity } = span.at(local);
    return normalFrame(point, unit(velocity), span.initialRoll + integrate(span.rate, local));
  } };
}

const start = analyticFrame(0);
const sectionPlane = { origin: start.center, normal: [0, start.tangent[1], start.tangent[2]], xAxis: start.x };
const square = { id: 's', kind: 'sketch', profile: 'rectangle', min: corners[0], max: corners[2], plane: sectionPlane };
const document = (path, section = square, sweep = {}) => ({
  format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
  features: [section, { id: 'w', kind: 'sweep-curve', sketch: 's', path, ...sweep }],
});

const sectionPoint = ({ center, x, y }, [u, v]) => add(center, add(scale(x, u), scale(y, v)));

function expectTopology(brep, startFrame, endFrame) {
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 });
  assert.equal(report.topology[0].genus, 0);
  assert.equal(brep.shells[0].closed, true);
  assert.ok(report.maximumEdgeSurfaceGap <= edgeToleranceMM);
  assert.ok(report.maximumPcurveGap <= edgeToleranceMM);

  const faces = new Map(brep.faces.map(face => [face.id, face]));
  const edges = new Map(brep.edges.map(edge => [edge.id, edge]));
  const uses = new Map(brep.coedges.map(use => [use.id, use]));
  const incidences = new Map(brep.edges.map(edge => [edge.id, []]));
  for (const loop of brep.loops) {
    assert.equal(loop.kind, 'outer');
    assert.equal(loop.coedges.length, 4);
    const { surface } = faces.get(loop.face);
    assert.equal(surface.kind, 'surface');
    for (const [i, id] of loop.coedges.entries()) {
      const use = uses.get(id), next = uses.get(use.next), twin = uses.get(use.twin);
      const edge = edges.get(use.edge), domain = curveDomain(edge.curve);
      assert.equal(use.loop, loop.id);
      assert.equal(use.next, loop.coedges[(i + 1) % 4]);
      assert.equal(next.prev, id);
      assert.equal(coedgeVertices(brep, use)[1], coedgeVertices(brep, next)[0]);
      assert.equal(twin.twin, id);
      assert.equal(twin.edge, use.edge);
      assert.notEqual(twin.loop, loop.id);
      assert.notEqual(twin.sense, use.sense);
      assert.ok(use.pcurve, id);
      assert.deepEqual(curveDomain(use.pcurve), domain);
      for (const fraction of [0, 0.173, 0.42, 0.719, 0.897, 1]) {
        const t = lerp(domain, fraction), [u, v, z] = evaluateCurve(use.pcurve, t);
        near(z, 0, edgeToleranceMM, id);
        near(distance(evaluateCurve(edge.curve, t), evaluateSurface(surface, u, v)), 0, edgeToleranceMM, id);
      }
      incidences.get(use.edge).push(loop.face);
    }
  }
  assert.ok([...incidences.values()].every(pair => pair.length === 2 && pair[0] !== pair[1]));

  const caps = brep.faces.filter(({ surface }) => surface.degreeU === 1 && surface.degreeV === 1);
  assert.equal(caps.length, 2);
  const expectedCaps = [
    { frame: startFrame, normal: scale(startFrame.tangent, -1) },
    { frame: endFrame, normal: endFrame.tangent },
  ];
  for (const { frame, normal } of expectedCaps) {
    const cap = caps.find(({ surface }) => {
      const { u, v } = surfaceDomain(surface);
      return distance(evaluateSurface(surface, lerp(u, 0.5), lerp(v, 0.5)), frame.center) < edgeToleranceMM;
    });
    assert.ok(cap, 'native cap at rail endpoint');
    const { surface } = cap, { u, v } = surfaceDomain(surface);
    for (const s of [0, 0.173, 0.5, 0.718, 1]) {
      const { point, du, dv } = evaluateSurfaceD1(surface, lerp(u, s), lerp(v, 1 - s));
      near(dot(sub(point, frame.center), normal), 0, edgeToleranceMM, 'cap plane');
      const outward = scale(unit(cross(du, dv)), cap.sense === 'forward' ? 1 : -1);
      near(distance(outward, normal), 0, edgeToleranceMM, 'cap outward normal');
    }
    for (const corner of corners) {
      const expected = sectionPoint(frame, corner);
      assert.ok(brep.vertices.some(({ point }) => distance(point, expected) < edgeToleranceMM),
        `missing cap corner at ${expected}`);
    }
  }
  const capIDs = new Set(caps.map(face => face.id));
  assert.equal([...incidences.values()].filter(pair => pair.some(face => capIDs.has(face))).length, 8);
  return brep.faces.filter(face => !capIDs.has(face.id));
}

function orderedWalls(faces, frame) {
  const walls = faces.map(face => {
    const { surface, id } = face;
    assert.equal(surface.degreeU, 1, id);
    const { u, v } = surfaceDomain(surface);
    const at = surfaceEvaluator(surface);
    const endpoints = u.map(a => at(a, v[0]));
    const indices = endpoints.map(point => corners.findIndex(corner =>
      distance(sectionPoint(frame, corner), point) <= edgeToleranceMM));
    assert.ok(indices.every(i => i >= 0), `${id}: endpoints on start square`);
    const side = indices.find(i => indices.includes((i + 1) % corners.length));
    assert.ok(side !== undefined, `${id}: adjacent start vertices`);
    return { side, at, u, v };
  });
  walls.sort((a, b) => a.side - b.side);
  assert.deepEqual(walls.map(wall => wall.side), [0, 1, 2, 3]);
  return walls;
}

function closestWallDistance({ at, u, v }, point, parameter) {
  const distanceAt = t => {
    const station = lerp(v, t);
    const a = at(u[0], station), b = at(u[1], station);
    const ruling = sub(b, a);
    const fraction = Math.max(0, Math.min(1, dot(sub(point, a), ruling) / dot(ruling, ruling)));
    return distance(mix(a, b, fraction), point);
  };
  // Minimise along the rail independently, with exact closest points on the linear rulings.
  // Every returned distance has a witness on this native wall, even if a remote minimum is smaller.
  const ratio = (Math.sqrt(5) - 1) / 2;
  let lo = Math.max(0, parameter - 0.002), hi = Math.min(1, parameter + 0.002);
  let a = hi - ratio * (hi - lo), b = lo + ratio * (hi - lo);
  let dA = distanceAt(a), dB = distanceAt(b);
  for (let i = 0; i < 32; i++) {
    if (dA < dB) {
      hi = b;
      b = a;
      dB = dA;
      a = hi - ratio * (hi - lo);
      dA = distanceAt(a);
    } else {
      lo = a;
      a = b;
      dA = dB;
      b = lo + ratio * (hi - lo);
      dB = distanceAt(b);
    }
  }
  return Math.min(dA, dB, distanceAt(parameter));
}

test('square along an authored open helix passes independent RMF fit, mass and native bindings', t => {
  const { path, spans } = helixRail();
  const reference = authoredReference(spans);
  const doc = document(path, square, { mode: 'exact' });
  const snapshot = evaluateCadPart(doc);
  const [output] = snapshot.outputs;
  assert.equal(snapshot.outputs.length, 1);
  assert.equal(output.representation, 'curved');
  assert.deepEqual(output.brep.source, { family: 'sweep-curve', id: 'w' });
  near(reference.frame(1).center[2] - reference.frame(0).center[2], pitchMM, 1e-12, 'pitch');
  near(reference.lengthMM, analyticLengthMM, 0.0041, 'authored versus analytic rail length');

  // In an RMF tube the Jacobian is linear in the two section offsets. The square's first moments vanish.
  const volumeMM3 = expectedAreaMM2 * reference.lengthMM;
  for (const native of [massPropertiesOf(output), brepMassProperties(output.brep, 1)]) {
    assert.equal(native.method, 'quadrature');
    near(native.volume, volumeMM3, 0.005, 'native versus authored sweep volume');
  }

  const receipt = output.sweepFit;
  assert.ok(receipt && Number.isFinite(receipt.sampledDeviationMM) && receipt.sampledDeviationMM > 0);
  assert.ok(receipt.sampledDeviationMM <= receipt.fitTargetMM && receipt.fitTargetMM <= 0.01);
  const walls = orderedWalls(expectTopology(output.brep, reference.frame(0), reference.frame(1)), start);
  let maxClosestMM = 0, maxRailDifferenceMM = 0;
  const probesPerSide = 2500;
  for (let i = 0; i < probesPerSide; i++) {
    const parameter = (i + 0.5) / probesPerSide;
    const across = ((i * 1597) % probesPerSide + 0.5) / probesPerSide;
    const authored = reference.frame(parameter), analytic = analyticFrame(parameter);
    for (const wall of walls) {
      const local = mix(corners[wall.side], corners[(wall.side + 1) % corners.length], across);
      const point = sectionPoint(authored, local);
      maxRailDifferenceMM = Math.max(maxRailDifferenceMM, distance(point, sectionPoint(analytic, local)));
      maxClosestMM = Math.max(maxClosestMM, closestWallDistance(wall, point, parameter));
    }
  }
  assert.ok(maxRailDifferenceMM < 0.0015, `smooth versus authored mismatch: ${maxRailDifferenceMM} mm`);
  assert.ok(maxClosestMM <= receipt.sampledDeviationMM + 2e-7,
    `10,000 independent witnesses reach ${maxClosestMM} mm versus reported ${receipt.sampledDeviationMM} mm`);
  t.diagnostic(JSON.stringify({ pitchMM, analyticLengthMM, authoredLengthMM: reference.lengthMM, volumeMM3,
    maxRailDifferenceMM, maxClosestMM, reportedFitMM: receipt.sampledDeviationMM }));

  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.document, snapshot.document);
  assert.deepEqual(reopened.outputs[0].brep, output.brep);
  assert.deepEqual(reopened.outputs[0].sweepFit, receipt);
});

test('the same rail refuses a square whose required fit exceeds the available tolerance', () => {
  const { path } = helixRail();
  const narrow = { ...square, min: [-0.05, -0.05], max: [0.05, 0.05] };
  assert.throws(() => evaluateCadPart(document(path, narrow, { mode: 'exact' })), error =>
    error instanceof CadPartError && error.feature === 'w' && error.code === 'APPROX_TOLERANCE_NOT_MET');
});

test('fitted square Sweep publishes the existing edge picks across a section edit and reopen', () => {
  const { path } = helixRail();
  const initial = evaluateCadPart(document(path, square, { mode: 'exact' }));
  const smaller = { ...square, min: [-.9, -.9], max: [.9, .9] };
  const edited = reevaluate(initial, { document: document(path, smaller, { mode: 'exact' }) });
  const before = initial.outputs[0].brep, after = edited.outputs[0].brep;
  const names = body => body.edges.map(edge => edge.name);
  assert.deepEqual(names(before), before.edges.map(edge => edge.id));
  assert.equal(new Set(names(before)).size, 12);
  assert.equal(names(before).filter(name => name.startsWith('w_ende')).length, 4);
  assert.equal(names(before).filter(name => name.startsWith('w_starte')).length, 4);
  assert.equal(names(before).filter(name => name.startsWith('w_track')).length, 4);
  assert.deepEqual(names(after), names(before));
  assert.notDeepEqual(after.vertices, before.vertices);
  const reopened = loadCadPart(saveCadPart(edited));
  assert.deepEqual(reopened.outputs[0].brep, after);
});

function checkTerminalFilletWorkflow(edge, faceCount, volumes, walls, wall, numberOfContacts) {
  const input = JSON.parse(readFileSync(new URL('./fixtures/fitted-helix-terminal-fillet.json', import.meta.url), 'utf8'));
  const [{ brep: stock }] = evaluateCadPart(input).outputs;
  const cap = faceGeometry(stock.faces.find(face => face.name === 'w.end'));
  assert.equal(cap.kind, 'plane');
  const fillet = radius => ({ ...input, features: [...input.features,
    { id: 'f', kind: 'fillet', target: 'w', edges: [edge], radius }] });
  const check = (snapshot, radius, volume) => {
    const [output] = snapshot.outputs, { brep } = output;
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.equal(report.topology[0].genus, 0);
    assert.deepEqual(output.filletTargets, [edge]);
    near(brepMassProperties(brep, 1, { quadratureSegments: 32 }).volume, volume, 1e-6, 'retained volume');
    const faces = brep.faces.filter(face => face.name.startsWith('f.face'));
    assert.equal(faces.length, faceCount);
    const blends = new Set(faces.map(face => face.id));
    const faceByLoop = new Map(brep.loops.map(loop => [loop.id, loop.face]));
    const useById = new Map(brep.coedges.map(use => [use.id, use]));
    const adjacent = new Set(), contacts = new Map();
    for (const use of brep.coedges) {
      if (!blends.has(faceByLoop.get(use.loop))) continue;
      const other = useById.get(use.twin), peer = faceByLoop.get(other.loop);
      const peerName = brep.faces.find(face => face.id === peer).name;
      if (!blends.has(peer)) adjacent.add(peerName);
      if (peerName === wall || peerName === 'w.end') {
        assert.ok(use.pcurve && other.pcurve, use.edge);
        const measurement = measureBrepEdgeContinuity(brep, use.edge, { curvature: true });
        assert.equal(measurement.status, 'measured', JSON.stringify(measurement));
        assert.equal(measurement.sampleCount, 8);
        assert.ok(measurement.maximumAngleDegrees < 0.001, JSON.stringify(measurement));
        contacts.set(use.edge, measurement);
      } else {
        assert.equal(use.pcurve, null, peerName);
        assert.equal(other.pcurve, null, peerName);
      }
    }
    assert.deepEqual([...adjacent].sort(), ['w.end', ...walls]);
    assert.equal(contacts.size, numberOfContacts);
    if (edge === 'w_ende1' && radius === .15) {
      // The original cap trim has a small but resolvable normal angle near its end.
      // Measuring it must not silently grant a tangent or curvature classification.
      assert.ok([...contacts.values()].some(result => result.maximumAngleDegrees > 0.0001
        && result.curvature.status === 'unavailable' && result.curvature.reason === 'non-tangent'));
    }
    for (const face of faces) for (const v of [.13, .38, .62, .87]) {
      const centres = [.1, .27, .51, .69, .92].map(u => {
        const { point, du, dv } = evaluateSurfaceD1(face.surface, u, v);
        const normal = scale(unit(cross(du, dv)), face.sense === 'forward' ? 1 : -1);
        const centre = sub(point, scale(normal, radius));
        near(dot(sub(centre, cap.o), cap.n), -radius, 1e-8, 'ball centre distance to the original cap');
        return centre;
      });
      for (const centre of centres) near(distance(centre, centres[0]), 0, 1e-8, 'common centre of one circular section');
    }
  };
  const first = evaluateCadPart(fillet(.15));
  check(first, .15, volumes[0]);
  const edited = reevaluate(first, { document: fillet(.25) });
  check(edited, .25, volumes[1]);
  const reopened = loadCadPart(saveCadPart(edited));
  assert.deepEqual(reopened.outputs[0].brep, edited.outputs[0].brep);
}

test('a named fitted Sweep end edge accepts an editable circular fillet', () => {
  checkTerminalFilletWorkflow('w_ende2', 4, [512.5842946064523, 512.567514155136], ['w.side1', 'w.side2', 'w.side3'], 'w.side2', 7);
});

test('the first fitted Sweep end edge keeps the shared cut through edit and reopen', () => {
  checkTerminalFilletWorkflow('w_ende0', 4, [512.5840823699546, 512.5665470435083], ['w.side0', 'w.side1', 'w.side3'], 'w.side0', 7);
});

test('the second fitted Sweep end edge keeps its finite contact through edit and reopen', () => {
  checkTerminalFilletWorkflow('w_ende1', 5, [512.5842214930221, 512.5671867024307], ['w.side0', 'w.side1', 'w.side2'], 'w.side1', 8);
});

test('the fourth fitted Sweep end edge retains its contact measurements through edit and reopen', () => {
  checkTerminalFilletWorkflow('w_ende3', 4, [512.5841486220731, 512.5668498919949], ['w.side0', 'w.side2', 'w.side3'], 'w.side3', 7);
});

test('a fitted Fillet contact requires the original finite rim use', () => {
  const input = JSON.parse(readFileSync(new URL('./fixtures/fitted-helix-terminal-fillet.json', import.meta.url), 'utf8'));
  const [{ brep }] = evaluateCadPart(input).outputs;
  const edge = brep.edges.find(e => e.name === 'w_ende0');
  const plan = planFittedHelixFilletContact(brep, edge);
  assert.ok(plan);
  assert.equal(planFittedHelixFilletContact(brep, { ...edge }), undefined);
  const changedTrim = { ...brep, coedges: brep.coedges.map(use => use.edge === edge.id && plan.wall.loops.includes(use.loop)
    ? { ...use, pcurve: null } : use) };
  assert.equal(planFittedHelixFilletContact(changedTrim, edge), undefined);
});

function dSection(radius = 1, plane = sectionPlane) {
  return { id: 's', kind: 'sketch', profile: 'loop', plane, segments: [
    { kind: 'line', start: [0, radius] },
    { kind: 'arc', start: [0, -radius], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [radius, 0], center: [0, 0], direction: 'ccw' },
  ], sideTags: { outer: ['diameter', 'lower', 'upper'] } };
}

const dPoles = [
  [[0, 1], [0, -1]],
  [[0, -1], [1, -1], [1, 0]],
  [[1, 0], [1, 1], [0, 1]],
];
const dTags = ['diameter', 'lower', 'upper'];
const dCenter = 4 / (3 * Math.PI);

function dBoundary(side, t) {
  const points = dPoles[side];
  if (side === 0) return mix(...points, t);
  const factors = [(1 - t) ** 2, 2 * t * (1 - t) * Math.SQRT1_2, t ** 2];
  const weight = factors.reduce((sum, factor) => sum + factor, 0);
  return scale(points.reduce((sum, p, k) => add(sum, scale(p, factors[k])), [0, 0]), 1 / weight);
}

const rationalRail = { degree: 3, knots: [2, 2, 2, 2, 5, 5, 5, 5],
  controlPoints: [[0, 0, 0], [14, 0, 0], [29, 6, 0], [45, 9, 6]], weights: [1, 3 / 4, 5 / 4, 1] };
const joinedRationalRail = { degree: 3, knots: [2, 2, 2, 2, 5, 5, 5, 11, 11, 11, 11],
  controlPoints: [[0, 0, 0], [10, 0, 0], [20, 2, 0], [30, 4, 2], [50, 8, 6], [70, 12, 18], [91, 19, 25]],
  weights: [3 / 4, 1, 1, 1, 1, 1, 5 / 4] };
const rationalPlane = { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] };

function rationalReference(path) {
  const homogeneous = path.controlPoints.map((pole, i) => [...scale(pole, path.weights[i]), path.weights[i]]);
  const derivatives = poles => poles.slice(1).map((pole, i) => scale(sub(pole, poles[i]), poles.length - 1));
  const d1 = derivatives(homogeneous), d2 = derivatives(d1);
  const casteljau = (poles, t) => poles.length === 1 ? poles[0] : casteljau(poles.slice(1).map((pole, i) => mix(poles[i], pole, t)), t);
  const at = t => {
    const h = casteljau(homogeneous, t), v = casteljau(d1, t), a = casteljau(d2, t);
    const center = scale(h.slice(0, 3), 1 / h[3]);
    const velocity = scale(sub(v.slice(0, 3), scale(center, v[3])), 1 / h[3]);
    const acceleration = scale(sub(sub(a.slice(0, 3), scale(center, a[3])), scale(velocity, 2 * v[3])), 1 / h[3]);
    const speed = length(velocity), tangent = scale(velocity, 1 / speed);
    return { center, speed, tangent, turn: scale(sub(acceleration, scale(tangent, dot(tangent, acceleration))), 1 / speed) };
  };
  return { at, rate: (t, x) => { const { tangent, turn } = at(t); return scale(tangent, -dot(turn, x)); } };
}

// Integrate the Bishop equation independently of the production double-reflection transport.
function referenceFrameStep(rate, t, x, step) {
  const a = rate(t, x), b = rate(t + step / 2, add(x, scale(a, step / 2)));
  const c = rate(t + step / 2, add(x, scale(b, step / 2))), d = rate(t + step, add(x, scale(c, step)));
  return unit(add(x, scale(add(add(a, d), scale(add(b, c), 2)), step / 6)));
}

test('a rational open cubic keeps its authored parameter and carries the mixed section in a Bishop frame', t => {
  const authored = document(rationalRail, dSection(1, rationalPlane), { mode: 'exact' });
  const snapshot = evaluateCadPart(authored), [{ brep, sweepFit: fit }] = snapshot.outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 5, loops: 5, coedges: 18, edges: 9, vertices: 6 });
  assert.equal(report.topology[0].genus, 0);
  assert.ok(report.maximumPcurveGap <= edgeToleranceMM && report.maximumEdgeSurfaceGap <= edgeToleranceMM);
  const walls = dTags.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]`).surface);
  assert.ok(walls.every(surface => surfaceDomain(surface).v.join(',') === '2,5'));
  const evaluateWalls = walls.map(surfaceEvaluator);
  const { at, rate } = rationalReference(rationalRail);
  const intervals = 1024, step = 1 / intervals;
  let x = rationalPlane.xAxis, maxDeviationMM = 0, lengthMM = 0;
  for (let i = 0; i <= intervals; i++) {
    const s = i * step, { speed, ...local } = at(s);
    const frame = { ...local, x, y: cross(local.tangent, x) };
    lengthMM += speed * (i === 0 || i === intervals ? 1 : i % 2 ? 4 : 2);
    for (const [side, wall] of evaluateWalls.entries()) {
      const u = ((i * 607) % 997 + 0.5) / 997;
      const [px, py] = dBoundary(side, u);
      const native = wall(u, 2 + 3 * s);
      maxDeviationMM = Math.max(maxDeviationMM, distance(native, sectionPoint(frame, [px - dCenter, py])));
      if (i === 0 || i === intervals) near(dot(sub(native, frame.center), frame.tangent), 0, edgeToleranceMM, 'native end plane');
    }
    if (i === intervals) break;
    x = referenceFrameStep(rate, s, x, step);
  }
  assert.ok(maxDeviationMM <= fit.fitTargetMM, JSON.stringify({ maxDeviationMM, fit }));
  const volume = brepMassProperties(brep, 1).volume;
  near(volume, lengthMM * step / 3 * Math.PI / 2, 0.005, 'rational D section volume');
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.document, snapshot.document);
  assert.deepEqual(reopened.outputs[0].brep, brep);
  assert.deepEqual(reopened.outputs[0].sweepFit, fit);
  t.diagnostic(JSON.stringify({ lengthMM: lengthMM * step / 3, volume, maxDeviationMM, fit }));
});

test('a rational cubic refuses an initial physical fold and an uncertified return', () => {
  const fold = dSection(45, rationalPlane);
  assert.throws(() => evaluateCadPart(document(rationalRail, fold, { mode: 'exact' })),
    error => error instanceof CadPartError && error.code === 'SWEEP_SELF_INTERSECTS');
  const returning = { ...rationalRail, controlPoints: [[0, 0, 0], [14, 0, 0], [-21, 6, 0], [4, 9, 6]] };
  assert.throws(() => evaluateCadPart(document(returning, dSection(1, rationalPlane), { mode: 'exact' })),
    error => error instanceof CadPartError && /OPEN_SWEEP_CLEARANCE/.test(error.message));
  const { path } = helixRail(2, Math.PI);
  path.weights[1] = 3 / 4;
  assert.throws(() => evaluateCadPart(document(path, dSection(), { mode: 'exact' })),
    error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_RAIL');
});

test('two rational cubics carry one section through their join at the unequal authored knot widths', t => {
  const path = joinedRationalRail, authored = document(path, dSection(1, rationalPlane), { mode: 'exact' });
  const snapshot = evaluateCadPart(authored), [{ brep, sweepFit: fit }] = snapshot.outputs;
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 5, loops: 5, coedges: 18, edges: 9, vertices: 6 });
  assert.equal(fit.sampleCount, 129);
  const walls = dTags.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]`).surface);
  assert.ok(walls.every(wall => surfaceDomain(wall).v.join(',') === '2,11'));
  const evaluators = walls.map(surfaceEvaluator);
  const spans = [
    { start: 2, width: 3, first: 0 },
    { start: 5, width: 6, first: 3 },
  ].map(({ start, width, first }) => ({ start, width,
    ...rationalReference({ controlPoints: path.controlPoints.slice(first, first + 4), weights: path.weights.slice(first, first + 4) }) }));
  const joinLeft = spans[0].at(1), joinRight = spans[1].at(0);
  assert.deepEqual(joinLeft.center, joinRight.center);
  near(distance(scale(joinLeft.tangent, joinLeft.speed / 3), scale(joinRight.tangent, joinRight.speed / 6)), 0, 1e-13, 'authored D1 at join');
  const intervals = 1024, step = 1 / intervals;
  let x = rationalPlane.xAxis, lengthMM = 0, maxDeviation = 0, joinDeviation = 0;
  for (const { start, width, at, rate } of spans) {
    for (let i = 0; i <= intervals; i++) {
      const s = i * step, { speed, ...local } = at(s), v = start + width * s;
      const frame = { ...local, x, y: cross(local.tangent, x) };
      lengthMM += speed * step / 3 * (i === 0 || i === intervals ? 1 : i % 2 ? 4 : 2);
      for (const [side, wall] of evaluators.entries()) {
        const u = ((i * 607) % 997 + 0.5) / 997;
        const [px, py] = dBoundary(side, u);
        const deviation = distance(wall(u, v), sectionPoint(frame, [px - dCenter, py]));
        maxDeviation = Math.max(maxDeviation, deviation);
        if (v === 5) joinDeviation = Math.max(joinDeviation, deviation);
      }
      if (i === intervals) break;
      x = referenceFrameStep(rate, s, x, step);
    }
  }
  const volume = brepMassProperties(brep, 1).volume, expectedVolume = lengthMM * Math.PI / 2;
  assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, joinDeviation, fit }));
  near(volume, expectedVolume, 0.005, 'two-span volume');
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.document, snapshot.document);
  assert.deepEqual(reopened.outputs[0].brep, brep);
  t.diagnostic(JSON.stringify({ lengthMM, volume, expectedVolume, maxDeviation, joinDeviation, fit }));
});

test('the rational join refuses matching tangent direction at a different authored velocity', () => {
  const cases = [
    { ...joinedRationalRail, weights: [3 / 4, 1, 1, 1, 3 / 4, 1, 5 / 4] },
    { ...joinedRationalRail, knots: [2, 2, 2, 2, 5, 5, 5, 8, 8, 8, 8] },
  ];
  for (const path of cases) {
    assert.throws(() => evaluateCadPart(document(path, dSection(1, rationalPlane), { mode: 'exact' })),
      error => error instanceof CadPartError && error.code === 'OPEN_SWEEP_RAIL' && /same velocity/.test(error.message));
  }
});

test('two locally clear rational cubics still require whole-rail section separation', () => {
  const path = { ...joinedRationalRail,
    controlPoints: [[0, 0, 0], [10, 0, 0], [20, 10, 0], [25, 30, 2], [35, 70, 6], [20, 90, 13], [-10, 106, 16]] };
  assert.equal(certifyRationalRail(path.controlPoints.slice(0, 4), path.weights.slice(0, 4), [2, 5], 2), 'clear');
  assert.equal(certifyRationalRail(path.controlPoints.slice(3), path.weights.slice(3), [5, 11], 2), 'clear');
  assert.throws(() => evaluateCadPart(document(path, dSection(1, rationalPlane), { mode: 'exact' })),
    error => error instanceof CadPartError && /OPEN_SWEEP_CLEARANCE/.test(error.message));
});

test('a large tangent acceleration does not create a false rational initial fold', () => {
  const path = { ...rationalRail, controlPoints: [[0, 0, 0], [1.1e-6, 3.3e-7, 0], [0, 10, 0], [0, 0, 10]],
    weights: [1e-6, 1e6, 100, 1] };
  const tangent = unit(path.controlPoints[1]), normal = [-tangent[1], tangent[0], 0];
  const half = 1460.4992390106993;
  const initialSpeed = 3 * path.weights[1] / path.weights[0] * length(path.controlPoints[1]);
  const curvature = 6 * path.weights[2] / path.weights[0] * dot(path.controlPoints[2], normal) / initialSpeed ** 2;
  assert.ok(curvature * half * Math.SQRT2 < 1, 'the initial section lies inside the curvature radius');
  const profile = { ...square, min: [-half, -half], max: [half, half], plane: {
    origin: [0, 0, 0], normal: tangent, xAxis: scale(sub(normal, [0, 0, 1]), Math.SQRT1_2),
  } };
  assert.throws(() => evaluateCadPart(document(path, profile, { mode: 'exact' })),
    error => error instanceof CadPartError && /OPEN_SWEEP_CLEARANCE/.test(error.message));
});

test('a mixed D section carries rational quarter arcs through a full open cubic turn', t => {
  const { path, spans } = helixRail(), reference = authoredReference(spans);
  const snapshot = evaluateCadPart(document(path, dSection(), { mode: 'exact' }));
  const [output] = snapshot.outputs, { brep, sweepFit: fit } = output;
  const strict = checkBrep(brep, { strict: true });
  assert.ok(strict.valid, strict.issues.join('\n'));
  assert.deepEqual(strict.counts, { bodies: 1, shells: 1, faces: 5, loops: 5, coedges: 18, edges: 9, vertices: 6 });
  assert.equal(strict.topology[0].genus, 0);
  assert.ok(strict.maximumPcurveGap <= edgeToleranceMM && strict.maximumEdgeSurfaceGap <= edgeToleranceMM);
  assert.ok(fit.sampledDeviationMM > 0 && fit.sampledDeviationMM <= fit.fitTargetMM && fit.fitTargetMM <= 0.01);
  for (const use of brep.coedges) {
    const loop = brep.loops.find(loop => loop.id === use.loop);
    const surface = brep.faces.find(face => face.id === loop.face).surface;
    const curve = brep.edges.find(edge => edge.id === use.edge).curve;
    const twin = brep.coedges.find(twin => twin.id === use.twin);
    assert.ok(use.pcurve);
    assert.deepEqual(curveDomain(use.pcurve), curveDomain(curve));
    assert.equal(twin.twin, use.id);
    assert.notEqual(twin.sense, use.sense);
    for (const q of [0, 0.173, 0.42, 0.719, 0.897, 1]) {
      const parameter = lerp(curveDomain(curve), q), [u, v] = evaluateCurve(use.pcurve, parameter);
      near(distance(evaluateSurface(surface, u, v), evaluateCurve(curve, parameter)), 0, edgeToleranceMM, use.id);
    }
  }
  const walls = dTags.map((tag, side) => {
    const { surface } = brep.faces.find(face => face.name === `w.side[${tag}]`);
    assert.equal(surface.degreeU, side ? 2 : 1);
    assert.equal(surface.degreeV, 5);
    assert.deepEqual(surface.weights.map(row => row[0]), side ? [1, Math.SQRT1_2, 1] : [1, 1]);
    return { at: surfaceEvaluator(surface), domain: surfaceDomain(surface) };
  });
  let maxDeviationMM = 0;
  for (let i = 0; i < 3500; i++) {
    const parameter = (i + 0.5) / 3500, across = (((i * 1597) % 3500) + 0.5) / 3500;
    const frame = reference.frame(parameter);
    for (const [side, { at, domain }] of walls.entries()) {
      const [x, y] = dBoundary(side, across);
      const actual = at(lerp(domain.u, across), lerp(domain.v, parameter));
      maxDeviationMM = Math.max(maxDeviationMM, distance(actual, sectionPoint(frame, [x - dCenter, y])));
    }
  }
  assert.ok(maxDeviationMM <= fit.fitTargetMM + 2e-7);
  for (const t of [0, 1]) {
    const frame = reference.frame(t), center = sectionPoint(frame, [-dCenter, 0]);
    for (const { at, domain } of walls.slice(1)) for (const q of [0.23, 0.61, 0.87]) {
      const point = at(lerp(domain.u, q), lerp(domain.v, t));
      near(dot(sub(point, frame.center), frame.tangent), 0, edgeToleranceMM, 'cap plane');
      near(distance(point, center), 1, edgeToleranceMM, 'native cap arc radius');
    }
  }
  const expectedVolume = (Math.PI / 2) * reference.lengthMM, mass = brepMassProperties(brep, 1);
  near(mass.volume, expectedVolume, 0.005, 'D section volume');
  const expectedCentroid = [0.0003002164489441816, -0.0015607723355431512, 12.563304950508849];
  near(distance(mass.centroid, expectedCentroid), 0, 0.005, 'D section mass center');
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.document, snapshot.document);
  assert.deepEqual(reopened.outputs[0].brep, brep);
  assert.deepEqual(reopened.outputs[0].sweepFit, fit);
  const section = dSection();
  const semicircle = { ...section, segments: section.segments.slice(0, 2), sideTags: { outer: ['diameter', 'round'] } };
  const [joined] = evaluateCadPart(document(path, semicircle, { mode: 'exact' })).outputs;
  const round = joined.brep.faces.find(face => face.name === 'w.side[round]').surface;
  assert.deepEqual(round.knotsU, [0, 0, 0, 0.5, 0.5, 1, 1, 1]);
  assert.deepEqual(round.weights.map(row => row[0]), [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1]);
  assert.ok(checkBrep(joined.brep, { strict: true }).valid);
  near(brepMassProperties(joined.brep, 1).volume, mass.volume, 1e-7, 'one authored arc retains the same volume');
  t.diagnostic(JSON.stringify({ expectedVolume, nativeVolume: mass.volume, maxDeviationMM, fit }));
});

function shortHelixCurvature() {
  const halfAngle = Math.PI / 16;
  const short = helixRail(1, 2 * halfAngle);
  // After rotating the span midpoint onto the X axis, its cubic has the form
  // [constant + b*q², c*q + d*q³, z0 + e*q] for q in [-1,1].
  const b = -radiusMM * halfAngle * Math.sin(halfAngle) / 2;
  const c = radiusMM * (3 * Math.sin(halfAngle) - halfAngle * Math.cos(halfAngle)) / 2;
  const d = radiusMM * (halfAngle * Math.cos(halfAngle) - Math.sin(halfAngle)) / 2;
  const e = risePerRadianMM * halfAngle;
  // With s=q², curvature squared is W(s)/S(s)³.
  const S = s => 4 * b * b * s + (c + 3 * d * s) ** 2 + e * e;
  const W = s => 36 * d * d * e * e * s + 4 * b * b * (e * e + (3 * d * s - c) ** 2);
  const minS = (c + 3 * d) ** 2 + e * e;
  const minWPrime = 36 * d * d * e * e - 24 * b * b * d * c;
  const maxSPrime = 4 * b * b + 6 * d * (c + 3 * d);
  assert.ok(d < 0 && c + 3 * d > 0 && minWPrime > 0);
  assert.ok(minWPrime * minS > 3 * W(1) * Math.max(0, maxSPrime), 'curvature increases with s');
  const minRadiusMM = Math.sqrt(S(1) ** 3 / W(1));
  const { velocity, acceleration } = bernsteinCoefficients(short.spans[0])(0);
  const tangent = unit(velocity);
  const normal = unit(sub(acceleration, scale(tangent, dot(acceleration, tangent))));
  const binormal = cross(tangent, normal);
  near(length(velocity) ** 3 / length(cross(velocity, acceleration)), minRadiusMM, 1e-10, 'curvature radius');
  const plane = { origin: start.center, normal: tangent, xAxis: scale(sub(normal, binormal), Math.SQRT1_2) };
  return { path: short.path, minRadiusMM, plane };
}

test('a mixed D section refuses a real fold at the rounded tip', () => {
  const { path, minRadiusMM, plane } = shortHelixCurvature();
  const { velocity, acceleration } = bernsteinCoefficients(path.controlPoints)(0);
  const tangent = unit(velocity), normal = unit(sub(acceleration, scale(tangent, dot(acceleration, tangent))));
  const radius = minRadiusMM * (1 + 1e-6) / (1 - dCenter);
  const section = dSection(radius, { ...plane, xAxis: normal });
  const semicircle = { ...section, segments: section.segments.slice(0, 2), sideTags: { outer: ['diameter', 'round'] } };
  assert.ok(1 - (1 - dCenter) * radius / minRadiusMM < 0);
  assert.ok(1 + dCenter * radius / minRadiusMM > 0);
  for (const profile of [section, semicircle])
    assert.throws(() => evaluateCadPart(document(path, profile, { mode: 'exact' })), error =>
      error instanceof CadPartError && error.feature === 'w' && error.code === 'SWEEP_SELF_INTERSECTS');
});

test('a short authored helix distinguishes the two sides of its local cusp radius', t => {
  const { path, minRadiusMM, plane } = shortHelixCurvature();
  const makeSection = radialReach => {
    const half = radialReach * Math.SQRT1_2;
    return { ...square, plane, min: [-half, -half], max: [half, half] };
  };
  // With this initial frame the positive square corner points along the osculating normal.
  const below = minRadiusMM - 1e-6, above = minRadiusMM + 1e-6;
  assert.ok(1 - below / minRadiusMM > 0);
  assert.ok(1 - above / minRadiusMM < 0);
  const sweep = section => evaluateCadPart(document(path, section, { mode: 'exact' }));
  assert.throws(() => sweep(makeSection(above)), error =>
    error instanceof CadPartError && error.feature === 'w' && error.code === 'SWEEP_SELF_INTERSECTS');
  assert.throws(() => sweep(makeSection(minRadiusMM - 0.5 * edgeToleranceMM)), error =>
    error instanceof CadPartError && error.feature === 'w' && error.code === 'OPEN_SWEEP_CLEARANCE');

  const snapshot = sweep(makeSection(below)), [output] = snapshot.outputs;
  const check = checkBrep(output.brep, { strict: true });
  assert.ok(check.valid, check.issues.join('\n'));
  assert.deepEqual(check.counts, { bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 });
  assert.equal(check.topology[0].genus, 0);
  assert.ok(check.maximumPcurveGap <= edgeToleranceMM && output.brep.coedges.every(use => use.pcurve));
  const reference = authoredReference([path.controlPoints]);
  const expectedVolume = 2 * below ** 2 * reference.lengthMM;
  const nativeVolume = brepMassProperties(output.brep, 1).volume;
  near(nativeVolume, expectedVolume, 0.001, 'near-limit native volume');
  assert.ok(output.sweepFit?.sampledDeviationMM <= output.sweepFit?.fitTargetMM);
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.document, snapshot.document);
  assert.deepEqual(reopened.outputs[0].brep, output.brep);
  assert.deepEqual(reopened.outputs[0].sweepFit, output.sweepFit);
  t.diagnostic(JSON.stringify({ minRadiusMM, belowMM: below, aboveMM: above, nativeVolume, expectedVolume, fit: output.sweepFit }));
});

test('the fitted volume proof requires every principal minor and a strictly regular chart', () => {
  const chart = (a, b) => [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => ({
    degree: 5, knots: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1], weights: [1, 1, 1, 1, 1, 1],
    controlPoints: a.map((c, i) => [c * u - b[i] * v, b[i] * u + c * v, i / 8]),
  }));
  const zero = [0, 0, 0, 0, 0, 0], reversed = [1, 1, 0.5, -0.5, -1, -1];
  assert.equal(fittedSweepIsInjective(chart([1, 1, 1, 1, 1, 1], zero)), true);
  // The section collapses to a point at t = 1/2.
  assert.equal(fittedSweepIsInjective(chart(reversed, zero)), false);
  // The added rotation keeps the determinant positive everywhere, but two principal minors end negative.
  assert.equal(fittedSweepIsInjective(chart(reversed, [0, 1, 1, 1, 1, 0])), false);
});

function terminalCutDocument(shift = 0) {
  const input = document(helixRail().path, square, { mode: 'exact' });
  // The plane is the original fitted section at t = 0.95. The other five box planes clear the terminal hull.
  const normal = [0.3030306868984191, 0.9325815446834592, 0.19612257726657906];
  const origin = add([19.020314730889226, -6.180032543340597, 23.876104167282428], scale(normal, shift));
  const xAxis = [-0.3146574890147327, 0.29217092682695045, -0.9031205977741976];
  return { ...input, features: [...input.features,
    { id: 'cutter', kind: 'sketch', profile: 'rectangle', min: [-4, -4], max: [4, 4], plane: { origin, normal, xAxis } },
    { id: 'tool', kind: 'extrude', sketch: 'cutter', height: 12 },
    { id: 'cut', kind: 'difference', target: 'w', tool: 'tool' },
  ] };
}

test('terminal box subtraction keeps the native fitted walls and measures all four straight cut edges', () => {
  const doc = terminalCutDocument(), source = evaluateCadPart({ ...doc, features: doc.features.slice(0, 2) }).outputs[0].brep;
  const snapshot = evaluateCadPart(doc), [{ brep }] = snapshot.outputs;
  const strict = checkBrep(brep, { strict: true });
  assert.ok(strict.valid, strict.issues.join('\n'));
  assert.deepEqual(strict.counts, { bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 });
  assert.equal(strict.topology[0].genus, 0);
  assert.ok(strict.maximumPcurveGap <= edgeToleranceMM);
  // Integral of the original native four-track chart up to t = 0.95, evaluated by exact rational arithmetic.
  near(brepMassProperties(brep, 1).volume, 486.96354239033985, 2e-6, 'retained native volume');

  const retained = brep.faces.filter(face => face.name.startsWith('w.'));
  assert.deepEqual(retained.map(face => face.name).sort(), ['w.side0', 'w.side1', 'w.side2', 'w.side3', 'w.start']);
  for (const face of retained) {
    const expected = source.faces.find(original => original.name === face.name).surface;
    assert.deepEqual(face.surface, { ...expected, id: face.surface.id });
  }
  for (const use of brep.coedges) {
    assert.ok(use.pcurve);
    const edge = brep.edges.find(edge => edge.id === use.edge);
    const loop = brep.loops.find(loop => loop.id === use.loop);
    const face = brep.faces.find(face => face.id === loop.face);
    assert.deepEqual(curveDomain(use.pcurve), curveDomain(edge.curve));
    for (const q of [0, 0.171, 0.412, 0.729, 0.897, 1]) {
      const parameter = lerp(curveDomain(edge.curve), q);
      const [u, v] = evaluateCurve(use.pcurve, parameter);
      near(distance(evaluateSurface(face.surface, u, v), evaluateCurve(edge.curve, parameter)), 0, edgeToleranceMM, use.id);
    }
  }
  let cutEdges = 0;
  for (const edge of brep.edges) {
    const continuity = measureBrepEdgeContinuity(brep, edge.id);
    assert.equal(continuity.status, 'measured');
    near(continuity.maximumAngleDegrees, 90, 0.02, edge.name);
    if (edge.name.includes('tool.bottom')) {
      cutEdges++;
      assert.equal(edge.curve.degree, 1);
      assert.deepEqual(edge.curve.controlPoints, edge.vertices.map(id => brep.vertices.find(v => v.id === id).point));
      assert.equal(continuity.sampleCount, 8);
    }
  }
  assert.equal(cutEdges, 4);
  assert.deepEqual(loadCadPart(saveCadPart(snapshot)).outputs[0].brep, brep);
});

test('straight rim qualification rejects a bowed curve and a collinear backtrack', () => {
  const a = [0, 0, 0], b = [2, 0, 0];
  const curve = { kind: 'curve', id: 'rim', degree: 3, weights: [1, 1, 1, 1], knots: [2, 2, 2, 2, 5, 5, 5, 5],
    controlPoints: [a, [0.5, 1e-10, 0], [1.5, 0, 0], b] };
  const qualify = candidate => straightRimCurve(candidate, a, b, edgeToleranceMM / 8, 1e-12);
  assert.deepEqual(qualify(curve), { ...curve, degree: 1, knots: [2, 2, 5, 5], controlPoints: [a, b], weights: [1, 1] });
  assert.equal(qualify({ ...curve, controlPoints: [a, [0.5, 1e-5, 0], [1.5, 0, 0], b] }), undefined);
  const backtrack = { ...curve, knots: [2, 2, 2, 2, 3, 3, 3, 5, 5, 5, 5], weights: Array(7).fill(1),
    controlPoints: [a, [0.2, 0, 0], [0.9, 0, 0], [1, 0, 0], [0.9, 0, 0], [0.5, 0, 0], b] };
  assert.ok(evaluateCurve(backtrack, 3.1)[0] < evaluateCurve(backtrack, 3)[0]);
  assert.equal(qualify(backtrack), undefined);
  assert.equal(qualify({ ...curve, weights: [1, 2, 1, 1] }), undefined);
});

test('an off-section cutter keeps the valid Boolean without assigning fixed-section pcurves', () => {
  const [{ brep }] = evaluateCadPart(terminalCutDocument(0.05)).outputs;
  assert.ok(checkBrep(brep, { strict: true }).valid);
  near(brepMassProperties(brep, 1).volume, 487.16354453783333, 2e-6, 'off-section retained volume');
  assert.equal(brep.coedges.filter(use => use.pcurve).length, 0);
  const cut = brep.edges.filter(edge => edge.name.includes('tool.bottom'));
  assert.equal(cut.length, 4);
  assert.ok(cut.every(edge => edge.curve.degree === 3));
});

test('analytic straight and planar-arc circles keep strict topology and physical oracles', () => {
  const r = 2, rBend = 20, straightLength = 15;
  const circle = { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: r };
  const line = { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [0, 0, straightLength]], weights: [1, 1] };
  const arc = { degree: 2, knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[rBend, 0, 0], [rBend, rBend, 0], [0, rBend, 0]], weights: [1, Math.SQRT1_2, 1] };
  const straight = evaluateCadPart(document(line, circle, { mode: 'exact-straight' })).outputs[0];
  const bend = evaluateCadPart(document(arc, circle, { mode: 'exact' })).outputs[0];
  for (const output of [straight, bend]) {
    const check = checkBrep(output.brep, { strict: true });
    assert.ok(check.valid, check.issues.join('\n'));
    assert.equal(output.sweepFit, undefined);
  }
  const cylinders = straight.brep.faces.map(face => faceGeometry(face)).filter(geometry => geometry.kind === 'cylinder');
  assert.equal(cylinders.length, 2);
  for (const cylinder of cylinders) {
    near(cylinder.r, r, 1e-9, 'cylinder radius');
    near(Math.abs(cylinder.a[2]), 1, 1e-9, 'cylinder axis');
  }
  near(brepMassProperties(straight.brep, 1).volume, Math.PI * r * r * straightLength, 1e-7, 'straight volume');
  const bentMass = brepMassProperties(bend.brep, 1);
  near(bentMass.volume, Math.PI * r * r * (Math.PI * rBend / 2), 1e-7, 'Pappus volume');
  const radialMoment = (rBend + r * r / (4 * rBend)) * 2 / Math.PI;
  near(distance(bentMass.centroid, [radialMoment, radialMoment, 0]), 0, 1e-7, 'Pappus centroid');
});
