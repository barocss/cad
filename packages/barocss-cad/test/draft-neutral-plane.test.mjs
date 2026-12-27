import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, reevaluate, massPropertiesOf, brepMassProperties, checkBrep, faceGeometry, saveCadPart, loadCadPart } from '../dist/index.js';
import { brepBounds } from '../dist/brep/brep-bounds.js';

// D449: nominal drafting of an ordinary 80 x 40 x 10 box, not a lifted cutting plane.
// This fixed-profile precision target is separate from the historical Draft Vrel1e-6 test.
const coordinateLimit = 1e-9, volumeRelative = 1e-9;
const right = 'n1.side[e2]';
const back = 'n1.side[e3]';
function document(options = {}) {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [60, 20], sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] } },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height: 10 },
    { id: 'n2', kind: 'draft', target: 'n1', faces: [right], angle: 10, ...options },
  ] };
}
function nominal(angle, pull = 'z', neutral = pull === '-z' ? 10 : 0) {
  const slope = Math.tan(angle * Math.PI / 180) * (pull === '-z' ? -1 : 1), intercept = 60 + slope * neutral;
  // Integrate x from -20 to intercept-slope*z, y from -20 to 20, z from 0 to 10.
  // These closed forms use no generated vertices, cutter extent or implementation lift.
  const height = 10, depth = 40;
  const volume = depth * ((intercept + 20) * height - slope * height ** 2 / 2);
  const momentX = depth / 2 * ((intercept ** 2 - 400) * height - intercept * slope * height ** 2 + slope ** 2 * height ** 3 / 3);
  const momentZ = depth * ((intercept + 20) * height ** 2 / 2 - slope * height ** 3 / 3);
  return { slope, intercept, neutral, volume, centroid: [momentX / volume, 0, momentZ / volume],
    bounds: { min: [-20, -20, 0], max: [Math.max(intercept, intercept - slope * height), 20, 10] } };
}
function close(actual, expected, limit, label) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= limit, `${label}: ${actual} vs ${expected}, limit ${limit}`);
}
function samePoint(a, b) { return a.every((x, i) => Math.abs(x - b[i]) <= coordinateLimit); }
function verify(options, reference) {
  const input = document(options), before = structuredClone(input), snapshot = evaluateCadPart(input);
  assert.deepEqual(snapshot.outputs.map(o => o.id), ['n2']);
  const output = snapshot.outputs[0], brep = output.brep, report = checkBrep(brep, { strict: true });
  assert.equal(report.valid, true, JSON.stringify(report.issues));
  assert.equal(brep.bodies.length, 1); assert.equal(brep.bodies[0].kind, 'solid');
  assert.ok(brep.shells.every(s => s.closed)); assert.equal(report.topology[0].genus, 0);
  const mass = massPropertiesOf(output, 1), bounds = brepBounds(brep);
  close(mass.volume, reference.volume, volumeRelative * Math.max(1, Math.abs(reference.volume)), 'nominal volume');
  for (let i = 0; i < 3; i++) {
    close(mass.centroid[i], reference.centroid[i], coordinateLimit, `nominal centroid ${i}`);
    for (const side of ['min', 'max']) close(bounds[side][i], reference.bounds[side][i], coordinateLimit, `nominal bounds ${side} ${i}`);
  }
  let draftedPlanes = 0;
  for (const face of brep.faces) {
    const g = faceGeometry(face);
    if (g.kind !== 'plane' || g.n[0] <= 0.9 || Math.abs(g.n[1]) > coordinateLimit) continue;
    draftedPlanes++;
    const norm = Math.hypot(1, reference.slope);
    close((g.o[0] + reference.slope * g.o[2] - reference.intercept) / norm, 0, coordinateLimit, 'nominal support plane');
    close(g.n[0], 1 / norm, coordinateLimit, 'draft normal X');
    close(g.n[2], reference.slope / norm, coordinateLimit, 'draft normal Z');
  }
  assert.ok(draftedPlanes > 0, 'actual right drafted support plane');
  assert.ok(brep.faces.some(f => f.name === 'n2.draft.bottom'), 'persistent drafted support role');
  assert.ok(brep.faces.every(f => !f.name?.startsWith('n2.draft.overlap')), 'normal overlap remains internal');
  if (reference.neutral === 0 || reference.neutral === 10) {
    const a = [60, -20, reference.neutral], b = [60, 20, reference.neutral];
    const onNeutral = brep.edges.filter(e => {
      const p = e.curve.controlPoints;
      return e.curve.degree === 1 && p.length === 2 && (samePoint(p[0], a) && samePoint(p[1], b) || samePoint(p[0], b) && samePoint(p[1], a));
    });
    assert.equal(onNeutral.length, 1, 'original neutral edge stays on the authored neutral plane');
  }
  assert.deepEqual(input, before, 'accepted caller document unchanged');
  return output;
}

test('right planar Draft keeps the default neutral edge and nominal V/C/bounds at 10 degrees', () => {
  verify({ pull: 'z' }, nominal(10));
});

test('explicit neutral zero and omitted pull/neutral retain identical native geometry', () => {
  const omitted = verify({}, nominal(10)), explicit = verify({ pull: 'z', neutral: 0 }, nominal(10));
  assert.deepEqual(omitted.brep, explicit.brep);
  assert.deepEqual(massPropertiesOf(omitted, 1), massPropertiesOf(explicit, 1));
});

test('negative angle adds the outward nominal wedge without moving its neutral edge', () => {
  verify({ angle: -10, pull: 'z', neutral: 0 }, nominal(-10));
});

test('negative Z pull fixes the authored upper neutral edge and reverses the wedge', () => {
  verify({ pull: '-z', neutral: 10 }, nominal(10, '-z', 10));
});

test('an explicit neutral below the body defines the nominal support plane without a hidden shift', () => {
  verify({ pull: 'z', neutral: -2 }, nominal(10, 'z', -2));
});

test('translated signed pulls retain exact neutral contact, strict topology and the drafted face role', () => {
  for (const [pull, angle, side] of [['-x', -10, 'e1'], ['-y', 10, 'e2'], ['-y', -10, 'e2']]) {
    const input = document({ pull, angle, faces: [`n1.side[${side}]`], target: 'm' });
    input.features.splice(2, 0, { id: 'm', kind: 'translate', target: 'n1', offset: [-13, 7, -19] });
    input.features[0].min = [0, 0]; input.features[0].max = [80, 40];
    const before = structuredClone(input), slope = Math.tan(angle * Math.PI / 180), alongX = pull === '-x';
    const length = alongX ? 80 : 40, removed = 10 * slope * length ** 2 / 2, expectedVolume = 32000 - removed;
    // Independent triangular-prism removal (negative removal adds the outward wedge).
    const removedCenter = alongX ? [67 - 2 * length / 3, 7 + slope * length / 3, -14]
      : [67 - slope * length / 3, 47 - 2 * length / 3, -14];
    const expectedCenter = removedCenter.map((c, i) => (32000 * [27, 27, -14][i] - removed * c) / expectedVolume);
    const expectedBounds = { min: [-13, alongX ? Math.min(7, 7 + slope * length) : 7, -19],
      max: [alongX ? 67 : Math.max(67, 67 - slope * length), 47, -9] };
    const output = evaluateCadPart(input).outputs[0], report = checkBrep(output.brep, { strict: true });
    assert.equal(report.valid, true, `${pull}/${angle}: ${JSON.stringify(report.issues)}`);
    const mass = massPropertiesOf(output, 1), bounds = brepBounds(output.brep);
    close(mass.volume, expectedVolume, volumeRelative * expectedVolume, `${pull}/${angle} volume`);
    for (let i = 0; i < 3; i++) {
      close(mass.centroid[i], expectedCenter[i], coordinateLimit, `${pull}/${angle} centroid ${i}`);
      for (const end of ['min', 'max']) close(bounds[end][i], expectedBounds[end][i], coordinateLimit, `${pull}/${angle} ${end} ${i}`);
    }
    assert.ok(output.brep.faces.some(f => f.name === 'n2.draft.bottom'));
    assert.ok(output.brep.faces.every(f => !f.name?.startsWith('n2.draft.overlap')));
    assert.deepEqual(input, before);
  }
});

test('existing Draft angle and face-admission refusals keep their typed boundary', () => {
  for (const angle of [0, 45, -45]) {
    const input = document({ angle }), before = structuredClone(input);
    assert.throws(() => evaluateCadPart(input), e => e.code === 'INPUT' && /angle must/.test(e.message));
    assert.deepEqual(input, before);
  }
  assert.throws(() => evaluateCadPart(document({ faces: ['n1.top'] })), e => e.code === 'CAPABILITY' && /square to the pull/.test(e.message));
});

function cornerDocument(options = {}) {
  const input = document({ faces: [right, back], ...options });
  Object.assign(input.features[0], { min: [0, 0], max: [40, 30] });
  return input;
}

function verifyCorner(input, [width, depth, length], ends, selected, expectedNormals, neutral = 0) {
  const before = structuredClone(input), base = evaluateCadPart({ ...input, features: input.features.slice(0, -1) }).outputs[0];
  const [output] = evaluateCadPart(input).outputs;
  assert.equal(output.id, 'n2');
  assert.equal(output.bodyCount, 1);
  assert.deepEqual(input, before);
  const report = checkBrep(output.brep, { strict: true });
  assert.equal(report.valid, true, JSON.stringify(report.issues));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 });
  assert.equal(report.topology[0].genus, 0);
  assert.equal(output.brep.shells[0].closed, true);
  assert.deepEqual(output.brep.faces.map(f => f.name).sort(), base.brep.faces.map(f => f.name).sort());
  assert.deepEqual(output.brep.edges.map(e => e.name).sort(), base.brep.edges.map(e => e.name).sort());
  const seeded = evaluateCadPart({ ...input, features: input.features.slice(0, -1) });
  assert.deepEqual(reevaluate(seeded, { document: input }).outputs[0].brep, output.brep);

  const radians = input.features.at(-1).angle * Math.PI / 180, t = Math.tan(radians);
  // Integrate (width - t*s)(depth - t*s), with s measured from the neutral station.
  const moment = degree => ((length - neutral) ** (degree + 1) - (-neutral) ** (degree + 1)) / (degree + 1);
  const volume = width * depth * length - (width + depth) * t * moment(1) + t ** 2 * moment(2);
  close(massPropertiesOf(output).volume, volume, 1e-7, 'two-side draft volume');
  const name = [...selected].sort().join('|'), edge = output.brep.edges.find(e => e.name === name);
  assert.ok(edge && edge.curve.degree === 1 && edge.curve.controlPoints.length === 2, 'one exact shared line');
  for (const end of ends) assert.ok(edge.curve.controlPoints.some(p => samePoint(p, end)), JSON.stringify(edge.curve));
  for (let i = 0; i < selected.length; i++) {
    const geometry = faceGeometry(output.brep.faces.find(f => f.name === selected[i]));
    assert.equal(geometry.kind, 'plane');
    const expected = expectedNormals[i].map(x => x / Math.hypot(...expectedNormals[i]));
    close(Math.hypot(...geometry.n.map((n, k) => n - expected[k])), 0, 1e-12, 'outward normal');
    for (const end of ends) close(end.reduce((d, x, k) => d + (x - geometry.o[k]) * geometry.n[k], 0), 0, coordinateLimit, 'intersection on both planes');
  }
  return output.brep;
}

test('adjacent box Draft turns two supports and preserves their shared edge, in and out', () => {
  for (const angle of [10, -10]) {
    const t = Math.tan(angle * Math.PI / 180), input = cornerDocument({ angle, neutral: 0 });
    const a = verifyCorner(input, [40, 30, 10], [[40, 30, 0], [40 - 10 * t, 30 - 10 * t, 10]], [right, back], [[1, 0, t], [0, 1, t]]);
    const reversed = evaluateCadPart(cornerDocument({ angle, faces: [back, right] })).outputs[0].brep;
    assert.deepEqual(reversed, a, 'pick order and explicit base neutral do not change the native body');
  }
});

function hexagonDocument(options = {}) {
  const input = document({ angle: Math.atan(1 / 5) * 180 / Math.PI, neutral: 5, faces: ['n1.side0', 'n1.side1'], ...options });
  input.features[0] = { id: 'n0', kind: 'sketch', profile: 'polygon', points: [[0, 0], [18, 0], [24, 8], [18, 16], [0, 16], [-6, 8]] };
  input.features[1].height = 20;
  return input;
}

test('adjacent hexagon Draft meets both turned supports and retains the three fixed corners per cap', () => {
  const stock = hexagonDocument(), base = evaluateCadPart({ ...stock, features: stock.features.slice(0, -1) }).outputs[0].brep;
  for (const [angleSign, pull] of [[1, 'z'], [-1, 'z'], [1, '-z']]) {
    const angle = stock.features[2].angle * angleSign, input = hexagonDocument({ angle, pull });
    const snapshot = evaluateCadPart(input), [output] = snapshot.outputs, { brep } = output;
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, edges: 18, vertices: 12, coedges: 36 });
    assert.equal(report.topology[0].genus, 0);
    assert.deepEqual(brep.faces.map(face => [face.id, face.name, face.surface.id, face.loops]),
      base.faces.map(face => [face.id, face.name, face.surface.id, face.loops]));
    assert.ok(brep.coedges.every((use, i) => use.pcurve && use.pcurve.id === base.coedges[i].pcurve?.id));
    const t = (pull === '-z' ? -angleSign : angleSign) / 5;
    // The area is 384 − 28s − s²/48 at s = (z − 5)t.
    const expectedVolume = 7680 - 2800 * t - 875 * t ** 2 / 36;
    close(massPropertiesOf(output).volume, expectedVolume, 1e-7, 'integrated hexagon Draft');
    for (const z of [0, 20]) {
      const s = (z - 5) * t;
      const expected = [[-3 * s / 4, s, z], [18 - s / 2, s, z], [24 - 5 * s / 8, 8 + 5 * s / 6, z],
        [18, 16, z], [0, 16, z], [-6, 8, z]];
      for (const corner of expected) assert.equal(brep.vertices.filter(vertex => samePoint(vertex.point, corner)).length, 1);
    }
    const flipped = evaluateCadPart(hexagonDocument({ angle, pull, faces: ['n1.side1', 'n1.side0'] })).outputs[0].brep;
    assert.deepEqual(flipped, brep);
    assert.deepEqual(loadCadPart(saveCadPart(snapshot)).outputs[0].brep, brep);
  }
});

test('adjacent hexagon Draft refuses a collapsed edge at either cap', () => {
  const angle = Math.atan(8 / 15) * 180 / Math.PI;
  for (const options of [{ angle }, { angle: -angle, neutral: 15 }])
    assert.throws(() => evaluateCadPart(hexagonDocument(options)),
      error => error.code === 'GEOMETRY' && /collapse or cross a wall of the hexagonal section/.test(error.message));
});

function threeHexagonWalls(options = {}) {
  const input = hexagonDocument({ angle: 10, neutral: 4, faces: ['n1.side0', 'n1.side1', 'n1.side2'], ...options });
  input.features[0].points = [[0, 0], [40, 0], [40, 20], [30, 30], [10, 30], [0, 20]];
  input.features[1].height = 40;
  return input;
}

test('three consecutive hexagon Draft walls retain both exact compound corners', () => {
  for (const [angle, pull] of [[10, 'z'], [-12, 'z'], [10, '-z']]) {
    const input = threeHexagonWalls({ angle, pull }), { outputs: [output] } = evaluateCadPart(input), { brep } = output;
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 36, edges: 18, vertices: 12 });
    assert.ok(brep.coedges.every(use => use.pcurve));
    const t = Math.tan(angle * Math.PI / 180) * (pull === '-z' ? -1 : 1);
    // The clipped polygon area is 1100 − (60 + 10√2)q + (√2 − 1/2)q², with q = (z − 4)t.
    const expected = 44000 - (60 + 10 * Math.SQRT2) * 640 * t + (Math.SQRT2 - .5) * (46720 / 3) * t ** 2;
    close(massPropertiesOf(output).volume, expected, 1e-7, 'three-side hexagon Draft volume');
    for (const [name, corner] of [
      ['n1.side0|n1.side1', (q, z) => [40 - q, q, z]],
      ['n1.side1|n1.side2', (q, z) => [40 - q, 20 + (1 - Math.SQRT2) * q, z]],
    ]) {
      const edge = brep.edges.find(candidate => candidate.name === name);
      assert.ok(edge && edge.curve.degree === 1 && edge.curve.controlPoints.length === 2);
      for (const z of [0, 40])
        assert.ok(edge.curve.controlPoints.some(point => samePoint(point, corner((z - 4) * t, z))));
    }
    const reversed = threeHexagonWalls({ angle, pull, faces: [...input.features[2].faces].reverse() });
    assert.deepEqual(evaluateCadPart(reversed).outputs[0].brep, brep);
  }
});

test('three-wall hexagon Draft admits a chain across the wrap and refuses disconnected or collapsed walls', () => {
  const wrapped = threeHexagonWalls({ faces: ['n1.side5', 'n1.side1', 'n1.side0'] });
  const [output] = evaluateCadPart(wrapped).outputs;
  assert.ok(checkBrep(output.brep, { strict: true }).valid);
  const t = Math.tan(Math.PI / 18);
  close(massPropertiesOf(output).volume, 44000 - 80 * 640 * t + (46720 / 3) * t ** 2, 1e-7, 'wrapped group volume');
  const disconnected = threeHexagonWalls({ faces: ['n1.side0', 'n1.side2', 'n1.side4'] });
  assert.throws(() => evaluateCadPart(disconnected), error => error.code === 'SELECTION' && /neutral plane/.test(error.message));
  assert.throws(() => evaluateCadPart(threeHexagonWalls({ angle: 40 })), error => error.code === 'GEOMETRY' && /collapse or cross/.test(error.message));
});

test('four consecutive hexagon walls Draft about an interior neutral with the original three compound corners', () => {
  const faces = ['n1.side5', 'n1.side0', 'n1.side1', 'n1.side2'];
  const stock = threeHexagonWalls({ faces });
  const base = evaluateCadPart({ ...stock, features: stock.features.slice(0, -1) }).outputs[0].brep;
  for (const [angle, pull] of [[10, 'z'], [-12, 'z'], [12, '-z']]) {
    const input = threeHexagonWalls({ faces, angle, pull }), result = evaluateCadPart(input);
    const [output] = result.outputs, { brep } = output;
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 36, edges: 18, vertices: 12 });
    assert.deepEqual(brep.coedges.map(use => use.pcurve.id), base.coedges.map(use => use.pcurve.id));
    const t = Math.tan(angle * Math.PI / 180) * (pull === '-z' ? -1 : 1);
    // The explicit polygon has area 1100 − (80 + 10√2)s + √2s², with s = (z − 4)t.
    const expected = 44000 - (80 + 10 * Math.SQRT2) * 640 * t + Math.SQRT2 * (46720 / 3) * t ** 2;
    close(massPropertiesOf(output).volume, expected, 1e-7, 'four-side hexagon Draft volume');
    for (const [name, corner] of [
      ['n1.side0|n1.side5', (s, z) => [s, s, z]],
      ['n1.side0|n1.side1', (s, z) => [40 - s, s, z]],
      ['n1.side1|n1.side2', (s, z) => [40 - s, 20 + (1 - Math.SQRT2) * s, z]],
    ]) {
      const edge = brep.edges.find(candidate => candidate.name === name);
      assert.ok(edge && edge.curve.degree === 1 && edge.curve.controlPoints.length === 2);
      for (const z of [0, 40])
        assert.ok(edge.curve.controlPoints.some(point => samePoint(point, corner((z - 4) * t, z))));
    }
    const reversed = threeHexagonWalls({ faces: [...faces].reverse(), angle, pull });
    assert.deepEqual(evaluateCadPart(reversed).outputs[0].brep, brep);
    assert.deepEqual(loadCadPart(saveCadPart(result)).outputs[0].brep, brep);
  }

  const collapse = Math.atan(10 / 36) * 180 / Math.PI;
  for (const options of [{ angle: collapse }, { angle: -collapse, neutral: 36 }]) {
    assert.throws(() => evaluateCadPart(threeHexagonWalls({ faces, ...options })),
      error => error.code === 'GEOMETRY' && /collapse or cross/.test(error.message));
  }
  // Two separate adjacent planar pairs succeed when they do not collapse the intervening wall, and refuse collapse with DRAFT_TOPOLOGY_CHANGE:
  const twoPairsValid = threeHexagonWalls({ faces: ['n1.side0', 'n1.side1', 'n1.side3', 'n1.side4'], angle: 5 });
  assert.equal(checkBrep(evaluateCadPart(twoPairsValid).outputs[0].brep, { strict: true }).valid, true);
  const twoPairsCollapsed = threeHexagonWalls({ faces: ['n1.side0', 'n1.side1', 'n1.side3', 'n1.side4'], angle: 10 });
  assert.throws(() => evaluateCadPart(twoPairsCollapsed), error => error.code === 'GEOMETRY' && /collapse or cross/.test(error.message));
});

test('five consecutive hexagon walls keep the sixth support and four native compound corners', () => {
  const faces = ['n1.side4', 'n1.side5', 'n1.side0', 'n1.side1', 'n1.side2'];
  const input = threeHexagonWalls({ faces });
  const base = evaluateCadPart({ ...input, features: input.features.slice(0, -1) }).outputs[0].brep;
  const q = Math.SQRT2;
  for (const [angle, pull] of [[10, 'z'], [-12, 'z'], [12, '-z']]) {
    const result = evaluateCadPart(threeHexagonWalls({ faces, angle, pull }));
    const [output] = result.outputs, { brep } = output;
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 36, edges: 18, vertices: 12 });
    assert.deepEqual(brep.faces.map(face => [face.id, face.name]), base.faces.map(face => [face.id, face.name]));
    assert.deepEqual(brep.coedges.map(use => use.pcurve.id), base.coedges.map(use => use.pcurve.id));
    const fixedWall = faceGeometry(brep.faces.find(face => face.name === 'n1.side3'));
    assert.ok(samePoint(fixedWall.n, [0, 1, 0]));
    close(fixedWall.o[1], 30, 1e-9, 'undrafted wall support');
    const t = Math.tan(angle * Math.PI / 180) * (pull === '-z' ? -1 : 1);
    const expected = 44000 - (80 + 20 * q) * 640 * t + (2 * q - 1) * (46720 / 3) * t ** 2;
    close(massPropertiesOf(output).volume, expected, 1e-7, 'five-side hexagon Draft volume');
    for (const [name, corner] of [
      ['n1.side4|n1.side5', (s, z) => [s, 20 + (1 - q) * s, z]],
      ['n1.side0|n1.side5', (s, z) => [s, s, z]],
      ['n1.side0|n1.side1', (s, z) => [40 - s, s, z]],
      ['n1.side1|n1.side2', (s, z) => [40 - s, 20 + (1 - q) * s, z]],
    ]) {
      const edge = brep.edges.find(candidate => candidate.name === name);
      assert.ok(edge && edge.curve.degree === 1 && edge.curve.controlPoints.length === 2);
      for (const z of [0, 40])
        assert.ok(edge.curve.controlPoints.some(point => samePoint(point, corner((z - 4) * t, z))));
    }
    const reversed = threeHexagonWalls({ faces: [...faces].reverse(), angle, pull });
    assert.deepEqual(evaluateCadPart(reversed).outputs[0].brep, brep);
    assert.deepEqual(loadCadPart(saveCadPart(result)).outputs[0].brep, brep);
  }
  for (const angle of [12, -34]) assert.throws(() => evaluateCadPart(threeHexagonWalls({ faces, angle })),
    error => error.code === 'GEOMETRY' && /collapse or cross/.test(error.message));
});

test('all six original hexagon walls Draft around the same interior datum', () => {
  const faces = ['n1.side4', 'n1.side5', 'n1.side0', 'n1.side1', 'n1.side2', 'n1.side3'];
  const input = threeHexagonWalls({ faces });
  const base = evaluateCadPart({ ...input, features: input.features.slice(0, -1) }).outputs[0].brep;
  const q = Math.SQRT2;
  for (const [angle, pull] of [[10, 'z'], [-12, 'z'], [12, '-z']]) {
    const result = evaluateCadPart(threeHexagonWalls({ faces, angle, pull }));
    const [output] = result.outputs, { brep } = output;
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 36, edges: 18, vertices: 12 });
    assert.deepEqual(brep.faces.map(face => [face.id, face.name]), base.faces.map(face => [face.id, face.name]));
    assert.deepEqual(brep.coedges.map(use => use.pcurve.id), base.coedges.map(use => use.pcurve.id));
    const t = Math.tan(angle * Math.PI / 180) * (pull === '-z' ? -1 : 1);
    const expected = 44000 - (100 + 20 * q) * 640 * t + (4 * q - 2) * (46720 / 3) * t ** 2;
    close(massPropertiesOf(output).volume, expected, 1e-7, 'six-side hexagon Draft volume');
    for (const z of [0, 40]) {
      const s = (z - 4) * t;
      const expectedCorners = [[s, s], [40 - s, s], [40 - s, 20 + (1 - q) * s],
        [30 + (1 - q) * s, 30 - s], [10 + (q - 1) * s, 30 - s], [s, 20 + (1 - q) * s]];
      for (const [x, y] of expectedCorners) assert.equal(brep.vertices.filter(vertex => samePoint(vertex.point, [x, y, z])).length, 1);
    }
    assert.deepEqual(evaluateCadPart(threeHexagonWalls({ faces: [...faces].reverse(), angle, pull })).outputs[0].brep, brep);
    assert.deepEqual(loadCadPart(saveCadPart(result)).outputs[0].brep, brep);
  }
  assert.throws(() => evaluateCadPart(threeHexagonWalls({ faces, angle: 25 })),
    error => error.code === 'GEOMETRY' && /collapse or cross/.test(error.message));
  assert.throws(() => evaluateCadPart(threeHexagonWalls({ faces, neutral: 41 })),
    error => error.code === 'SELECTION' && /neutral plane/.test(error.message));
});

test('a placed original hexagon keeps world datum and native owners through a complete Draft', () => {
  const faces = ['n1.side4', 'n1.side5', 'n1.side0', 'n1.side1', 'n1.side2', 'n1.side3'];
  const document = (options = {}, axis = 'z') => {
    const input = threeHexagonWalls({ faces, ...options, target: 'placed', neutral: 9 });
    input.features.splice(2, 0, { id: 'turned', kind: 'rotate', target: 'n1', axis, angle: 30 },
      { id: 'placed', kind: 'translate', target: 'turned', offset: [12, -7, 5] });
    return input;
  };
  const stock = document(), before = evaluateCadPart({ ...stock, features: stock.features.slice(0, -1) }).outputs[0].brep;
  const referenceIdentity = brep => ({
    faces: brep.faces.map(face => [face.id, face.name, face.surface.id]),
    edges: brep.edges.map(edge => [edge.id, edge.name, edge.curve.id]),
    vertices: brep.vertices.map(vertex => vertex.id),
    trims: brep.coedges.map(use => [use.id, use.pcurve.id]),
  });
  for (const [angle, pull] of [[10, 'z'], [-12, 'z'], [12, '-z']]) {
    const result = evaluateCadPart(document({ angle, pull }));
    const [output] = result.outputs, { brep } = output;
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.deepEqual(referenceIdentity(brep), referenceIdentity(before));
    const negative = angle < 0 || pull === '-z', mass = massPropertiesOf(output);
    close(mass.volume, negative ? 64024.29568805197 : 31293.839674981245, 1e-7, 'placed section volume');
    assert.ok(samePoint(mass.centroid, negative ? [22.49815526939235, 14.81666168766552, 27.71185647232532]
      : [22.26833532661146, 15.21472150515459, 21.76499377396309]));
    assert.deepEqual([...new Set(brep.vertices.map(vertex => vertex.point[2]))].sort((a, b) => a - b), [5, 45]);
    assert.deepEqual(loadCadPart(saveCadPart(result)).outputs[0].brep, brep);
  }
  assert.throws(() => evaluateCadPart(document({ angle: 25 })), error => error.code === 'GEOMETRY' && /collapse or cross/.test(error.message));
  assert.throws(() => evaluateCadPart(document({}, 'x')), error => error.code === 'CAPABILITY' && /square to the pull/.test(error.message));
});

test('adjacent box Draft locates the neutral edge at the translated negative-pull base', () => {
  const input = cornerDocument({ target: 'm', faces: [back, 'n1.top'], pull: '-x', neutral: 33 });
  input.features.splice(2, 0, { id: 'm', kind: 'translate', target: 'n1', offset: [-7, 11, -3] });
  const t = Math.tan(10 * Math.PI / 180);
  verifyCorner(input, [30, 10, 40], [[33, 41, 7], [-7, 41 - 40 * t, 7 - 40 * t]], [back, 'n1.top'], [[-t, 1, 0], [-t, 0, 1]]);
});

test('adjacent box Draft keeps plane charts within the modeling bounds', () => {
  const input = cornerDocument({ target: 'm', faces: ['n1.side[e1]', 'n1.bottom'], pull: 'x', neutral: 9970 });
  input.features[0].max = [30, 30];
  input.features[1].height = 30;
  input.features.splice(2, 0, { id: 'm', kind: 'translate', target: 'n1', offset: [9970, 9970, 9970] });
  const t = Math.tan(10 * Math.PI / 180);
  const brep = verifyCorner(input, [30, 30, 30], [[9970, 9970, 9970], [10000, 9970 + 30 * t, 9970 + 30 * t]],
    ['n1.side[e1]', 'n1.bottom'], [[t, -1, 0], [t, 0, -1]]);
  assert.ok(brep.faces.every(face => face.surface.controlPoints.flat().every(point => point.every(value => Math.abs(value) <= 10000))));
  input.features.at(-1).faces = [back, 'n1.top'];
  input.features.at(-1).angle = -10;
  assert.throws(() => evaluateCadPart(input), e => e.code === 'PARAMETER' && /modeling coordinate range/.test(e.message));
});

test('adjacent Draft refuses a collapsed box, unsupported neutral planes and non-box solids', () => {
  const collapsed = cornerDocument({ angle: 20 });
  collapsed.features[0].max = [3, 30];
  const before = structuredClone(collapsed);
  assert.throws(() => evaluateCadPart(collapsed), e => e.code === 'GEOMETRY' && /closes a box wall/.test(e.message));
  assert.deepEqual(collapsed, before);
  assert.throws(() => evaluateCadPart(cornerDocument({ neutral: -2 })), e => e.code === 'CAPABILITY' && /neutral plane at the start/.test(e.message));
  // Four box sides at body-end neutral and holed-box adjacent walls now succeed via surface-turning Draft:
  const fourAtBase = evaluateCadPart(cornerDocument({ faces: ['n1.side[e1]', right, back, 'n1.side[e4]'] })).outputs[0];
  assert.equal(checkBrep(fourAtBase.brep, { strict: true }).valid, true);
  assert.throws(() => evaluateCadPart(cornerDocument({ faces: [right, right, back] })), e => e.code === 'CAPABILITY' && /meet along an edge/.test(e.message));
  assert.throws(() => evaluateCadPart(cornerDocument({ faces: [right, back, 'n1.top'] })), e => e.code === 'CAPABILITY' && /square to the pull/.test(e.message));
  const holed = cornerDocument({ target: 'h' });
  holed.features.splice(2, 0, { id: 'h', kind: 'hole', target: 'n1', center: [20, 15], radius: 2 });
  const holedOut = evaluateCadPart(holed).outputs[0];
  assert.equal(checkBrep(holedOut.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(holedOut.brep, { strict: true }).topology[0].genus, 1);
});

test('adjacent box Draft turns both caps around an interior neutral with unchanged shared incidence', () => {
  for (const angle of [10, -10]) {
    const slope = Math.tan(angle * Math.PI / 180);
    const input = cornerDocument({ angle, neutral: 4 });
    const ends = [[40 + 4 * slope, 30 + 4 * slope, 0], [40 - 6 * slope, 30 - 6 * slope, 10]];
    const normals = [[1, 0, slope], [0, 1, slope]];
    const brep = verifyCorner(input, [40, 30, 10], ends, [right, back], normals, 4);
    const corners = brep.vertices.map(vertex => vertex.point);
    for (const z of [0, 10]) for (const x of [0, 40 - slope * (z - 4)]) for (const y of [0, 30 - slope * (z - 4)])
      assert.ok(corners.some(point => samePoint(point, [x, y, z])));
    const [low, high] = ends;
    assert.ok(samePoint(low.map((value, axis) => value + (high[axis] - value) * 0.4), [40, 30, 4]));
    const mirrored = cornerDocument({ angle, neutral: 6, pull: '-z' });
    const mirrorEnds = ends.map(([x, y, z]) => [x, y, 10 - z]);
    verifyCorner(mirrored, [40, 30, 10], mirrorEnds, [right, back], [[1, 0, -slope], [0, 1, -slope]], 4);
  }
});

test('adjacent box Draft rejects a collapsed section or out-of-range corner at either end', () => {
  for (const [angle, neutral] of [[40, 4], [-40, 6]]) {
    const input = cornerDocument({ angle, neutral });
    input.features[0].max = [4, 30];
    assert.throws(() => evaluateCadPart(input), error => error.code === 'GEOMETRY' && /closes a box wall/.test(error.message));
  }
  for (const angle of [10, -10]) {
    const input = cornerDocument({ target: 'm', angle, neutral: 4 });
    input.features.splice(2, 0, { id: 'm', kind: 'translate', target: 'n1', offset: [9960, 9970, 0] });
    assert.throws(() => evaluateCadPart(input), error => error.code === 'PARAMETER' && /modeling coordinate range/.test(error.message));
  }
});

const front = 'n1.side[e1]';

test('Draft about a named box edge keeps its full native curve and identity for signed turns', () => {
  for (const [pull, face, fixedFace, hingeLength, thickness, pullSpan, normal] of [
    ['z', right, 'n1.bottom', 40, 80, 10, t => [1, 0, t]],
    ['-z', right, 'n1.top', 40, 80, 10, t => [1, 0, -t]],
    ['-x', front, right, 10, 40, 80, t => [-t, -1, 0]],
    ['y', right, front, 10, 80, 40, t => [1, t, 0]],
  ]) {
    const input = document({ target: 'm', faces: [face], pull, hingeEdge: [face, fixedFace].sort().join('|') });
    input.features.splice(2, 0, { id: 'm', kind: 'translate', target: 'n1', offset: [-7, 11, -3] });
    const source = evaluateCadPart({ ...input, features: input.features.slice(0, -1) });
    const original = source.outputs[0].brep, recipe = input.features.at(-1);
    const hinge = original.edges.find(edge => edge.name === recipe.hingeEdge);
    const incident = brep => brep.coedges.filter(use => use.edge === hinge.id).map(use => brep.loops.find(loop => loop.id === use.loop).face).sort();
    assert.ok(hinge, recipe.hingeEdge);

    for (const angle of [10, -10]) {
      recipe.angle = angle;
      const before = structuredClone(input), snapshot = evaluateCadPart(input), [output] = snapshot.outputs;
      const { brep } = output, check = checkBrep(brep, { strict: true });
      assert.deepEqual(input, before);
      assert.equal(check.valid, true, JSON.stringify(check.issues));
      assert.deepEqual(check.counts, { bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 });
      assert.equal(brep.shells[0].closed, true);
      assert.equal(check.topology[0].genus, 0);
      assert.deepEqual(brep.edges.filter(edge => edge.name === recipe.hingeEdge), [hinge]);
      assert.deepEqual(incident(brep), incident(original));
      for (const id of hinge.vertices) assert.deepEqual(brep.vertices.find(vertex => vertex.id === id), original.vertices.find(vertex => vertex.id === id));

      const slope = Math.tan(angle * Math.PI / 180);
      // The change is a triangular prism of depth pullSpan times the slope at the far end.
      const expectedVolume = hingeLength * pullSpan * (thickness - pullSpan * slope / 2);
      close(massPropertiesOf(output).volume, expectedVolume, 1e-7, 'signed edge draft volume');
      const support = faceGeometry(brep.faces.find(candidate => candidate.name === face));
      const expectedNormal = normal(slope).map(value => value / Math.hypot(1, slope));
      assert.equal(support.kind, 'plane');
      close(Math.hypot(...support.n.map((value, i) => value - expectedNormal[i])), 0, coordinateLimit, 'turned face normal');
      assert.deepEqual(reevaluate(source, { document: input }).outputs[0].brep, brep);
      assert.deepEqual(loadCadPart(saveCadPart(snapshot)).outputs[0].brep, brep);
    }
  }
});

test('Draft about an edge refuses bad ownership, direction, input and wall collapse', () => {
  const hingeEdge = ['n1.bottom', right].join('|');
  const valid = { hingeEdge, pull: 'z' };
  for (const options of [{ pull: undefined }, { neutral: 0 }, { faces: [front, right] }, { hingeEdge: '' }])
    assert.throws(() => evaluateCadPart(document({ ...valid, ...options })), error => error.code === 'INPUT' && /needs one edge/.test(error.message));
  for (const options of [{ pull: '-z' }, { faces: [front] }, { hingeEdge: [front, right].sort().join('|') }])
    assert.throws(() => evaluateCadPart(document({ ...valid, ...options })), error => error.code === 'SELECTION' && /start face/.test(error.message));
  assert.throws(() => evaluateCadPart(document({ ...valid, hingeEdge: 'missing' })), error => error.code === 'REFERENCE' && /missing or ambiguous/.test(error.message));

  const hole = document({ ...valid, target: 'h' });
  hole.features.splice(2, 0, { id: 'h', kind: 'hole', target: 'n1', center: [0, 0], radius: 2 });
  assert.throws(() => evaluateCadPart(hole), error => error.code === 'CAPABILITY' && /original rectangular extrusion/.test(error.message));

  const collapsed = document({ ...valid, angle: 30 });
  collapsed.features[0].max[0] = -16;
  const before = structuredClone(collapsed);
  assert.throws(() => evaluateCadPart(collapsed), error => error.code === 'GEOMETRY' && /closes a box wall/.test(error.message));
  assert.deepEqual(collapsed, before);
});

const threeSides = [right, front, back];
function threeSideBox(angle, pull = 'z') {
  const doc = cornerDocument({ angle, pull, faces: threeSides });
  doc.features[1].height = 40;
  return doc;
}
test('three box sides retain both shared native corners and agree with independent signed-pull mass', () => {
  const H = 40, W = 40, D = 30;
  for (const [angle, pull, neutral] of [
    [10, 'z', 0], [-12, 'z', 0], [10, '-z', 0],
    [10, 'z', 4], [-12, 'z', 4], [10, '-z', 4], [-12, '-z', 4],
  ]) {
    const sign = pull === 'z' ? 1 : -1, start = sign > 0 ? 0 : H;
    const input = threeSideBox(angle, pull);
    input.features.at(-1).neutral = start + sign * neutral;
    const before = structuredClone(input);
    const removeDraft = { ...input, features: input.features.slice(0, -1) };
    const source = evaluateCadPart(removeDraft), old = source.outputs[0].brep;
    const [out] = evaluateCadPart(input).outputs, brep = out.brep;
    assert.deepEqual(input, before);
    const strict = checkBrep(brep, { strict: true });
    assert.equal(strict.valid, true, strict.issues.join(String.fromCharCode(10)));
    assert.deepEqual(strict.counts, { bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 });
    assert.equal(strict.topology[0].genus, 0);
    assert.deepEqual(brep.faces.map(f => f.name).sort(), old.faces.map(f => f.name).sort());
    assert.deepEqual(brep.edges.map(e => e.name).sort(), old.edges.map(e => e.name).sort());
    const reversed = structuredClone(input); reversed.features.at(-1).faces.reverse();
    assert.deepEqual(evaluateCadPart(reversed).outputs[0].brep, brep);
    assert.deepEqual(reevaluate(source, { document: input }).outputs[0].brep, brep);

    const slope = Math.tan(angle * Math.PI / 180);
    const integral = degree => ((H - neutral) ** (degree + 1) - (-neutral) ** (degree + 1)) / (degree + 1);
    const volume = W * D * H - (2 * W + D) * slope * integral(1) + 2 * slope ** 2 * integral(2);
    const centre = (W * D * integral(1) - (2 * W + D) * slope * integral(2) + 2 * slope ** 2 * integral(3)) / volume;
    const mass = massPropertiesOf(out);
    close(mass.volume, volume, 1e-7, 'three-side draft volume');
    [(W - slope * centre) / 2, D / 2, start + sign * (neutral + centre)].forEach((value, i) =>
      close(mass.centroid[i], value, coordinateLimit, 'three-side centroid'));
    for (const [name, normal] of [[right, [1, 0, sign * slope]], [front, [0, -1, sign * slope]], [back, [0, 1, sign * slope]]]) {
      const plane = faceGeometry(brep.faces.find(f => f.name === name));
      assert.equal(plane.kind, 'plane');
      plane.n.forEach((value, i) => close(value, normal[i] / Math.hypot(...normal), coordinateLimit, 'turned normal'));
    }
    for (const [face, yAt] of [[front, t => slope * t], [back, t => D - slope * t]]) {
      const key = [right, face].sort().join('|');
      const edge = brep.edges.find(e => e.name === key);
      assert.ok(edge && edge.curve.degree === 1 && edge.curve.controlPoints.length === 2);
      for (const station of [0, H]) {
        const offset = station - neutral;
        const point = [W - slope * offset, yAt(offset), start + sign * station];
        assert.ok(edge.curve.controlPoints.some(value => samePoint(value, point)));
        for (const name of [right, face]) {
          const plane = faceGeometry(brep.faces.find(f => f.name === name));
          assert.equal(plane.kind, 'plane');
          close(point.reduce((d, x, i) => d + (x - plane.o[i]) * plane.n[i], 0), 0, coordinateLimit, 'shared endpoint on native support');
        }
      }
      const neutralPoint = [W, yAt(0), start + sign * neutral];
      for (const name of [right, face]) {
        const plane = faceGeometry(brep.faces.find(f => f.name === name));
        close(neutralPoint.reduce((distance, value, axis) => distance + (value - plane.o[axis]) * plane.n[axis], 0),
          0, coordinateLimit, 'neutral corner on both supports');
      }
    }
  }
});
test('three box sides refuse a collapsed depth or an out-of-range neutral plane', () => {
  const exactLimit = Math.atan(15 / 40) * 180 / Math.PI;
  assert.doesNotThrow(() => evaluateCadPart(threeSideBox(exactLimit - 0.01)));
  for (const angle of [exactLimit, exactLimit + 0.01]) {
    const input = threeSideBox(angle), retained = structuredClone(input);
    assert.throws(() => evaluateCadPart(input), e => e.code === 'GEOMETRY' && /closes a box wall/.test(e.message));
    assert.deepEqual(input, retained);
  }
  for (const neutral of [-1, 40, 41]) {
    const input = threeSideBox(10); input.features.at(-1).neutral = neutral;
    assert.throws(() => evaluateCadPart(input), e => ['CAPABILITY', 'SELECTION'].includes(e.code));
  }
});

test('opposing drafted walls keep a positive depth at both sides of an interior neutral', () => {
  const limit = Math.atan(15 / 36) * 180 / Math.PI;
  for (const [neutral, sign] of [[4, 1], [36, -1]]) {
    for (const delta of [-0.01, 0, 0.01]) {
      const input = threeSideBox(sign * (limit + delta));
      input.features.at(-1).neutral = neutral;
      if (delta < 0) assert.doesNotThrow(() => evaluateCadPart(input));
      else assert.throws(() => evaluateCadPart(input), e => e.code === 'GEOMETRY' && /closes a box wall/.test(e.message));
    }
  }
});

const left = 'n1.side[e4]';
const fourSides = [front, right, back, left];
function fourSideBox(angle = 10, pull = 'z', neutral = pull === 'z' ? 4 : 36) {
  const input = threeSideBox(angle, pull);
  Object.assign(input.features.at(-1), { faces: [...fourSides], neutral });
  return input;
}
function draftIncidence(brep) {
  return { bodies: brep.bodies, shells: brep.shells, loops: brep.loops,
    faces: brep.faces.map(({ surface: _surface, ...face }) => face), coedges: brep.coedges,
    edges: brep.edges.map(({ curve: _curve, ...edge }) => edge), vertices: brep.vertices.map(({ point: _point, ...vertex }) => vertex) };
}

test('four original box sides turn around one strict interior neutral with native identity and signed-pull mass', () => {
  const W = 40, D = 30, H = 40, N = 4, byPull = new Map();
  for (const pull of ['z', '-z']) for (const angle of [10, -10]) {
    const sign = pull === 'z' ? 1 : -1, start = sign === 1 ? 0 : H;
    const input = fourSideBox(angle, pull), before = structuredClone(input);
    const source = evaluateCadPart({ ...input, features: input.features.slice(0, -1) });
    const snapshot = evaluateCadPart(input), out = snapshot.outputs[0], brep = out.brep;
    assert.deepEqual(input, before); assert.equal(snapshot.outputs.length, 1); assert.equal(out.id, 'n2');
    const report = checkBrep(brep, { strict: true });
    assert.equal(report.valid, true, report.issues.join('\n'));
    assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 });
    assert.equal(report.topology.length, 1); assert.equal(report.topology[0].genus, 0);
    assert.ok(brep.coedges.every(use => use.pcurve === null));
    assert.deepEqual(brep.faces.map(face => face.name).sort(), source.outputs[0].brep.faces.map(face => face.name).sort());
    assert.deepEqual(brep.edges.map(edge => edge.name).sort(), source.outputs[0].brep.edges.map(edge => edge.name).sort());
    if (byPull.has(pull)) assert.deepEqual(draftIncidence(brep), byPull.get(pull));
    else byPull.set(pull, draftIncidence(brep));
    const reversed = structuredClone(input); reversed.features.at(-1).faces.reverse();
    assert.deepEqual(evaluateCadPart(reversed).outputs[0].brep, brep);
    assert.deepEqual(reevaluate(source, { document: input }).outputs[0].brep, brep);

    // Integrate the independent rectangular slices: (W-2*k*s)*(D-2*k*s), s in [-N,H-N].
    const k = Math.tan(angle * Math.PI / 180), integral = degree => ((H - N) ** (degree + 1) - (-N) ** (degree + 1)) / (degree + 1);
    const volume = W * D * H - 2 * (W + D) * k * integral(1) + 4 * k * k * integral(2);
    const centre = N + (W * D * integral(1) - 2 * (W + D) * k * integral(2) + 4 * k * k * integral(3)) / volume;
    for (const mass of [massPropertiesOf(out), brepMassProperties(brep, 1)]) {
      close(mass.volume, volume, 1e-7, 'four-side independent volume');
      [W / 2, D / 2, start + sign * centre].forEach((value, i) => close(mass.centroid[i], value, coordinateLimit, 'four-side centroid'));
    }
    for (const station of [0, H]) {
      const inset = k * (station - N), z = start + sign * station;
      for (const x of [inset, W - inset]) for (const y of [inset, D - inset])
        assert.ok(brep.vertices.some(vertex => samePoint(vertex.point, [x, y, z])));
    }
    for (const [name, normal] of [[left, [-1, 0, sign * k]], [right, [1, 0, sign * k]],
      [front, [0, -1, sign * k]], [back, [0, 1, sign * k]]]) {
      const plane = faceGeometry(brep.faces.find(face => face.name === name));
      assert.equal(plane.kind, 'plane');
      plane.n.forEach((value, i) => close(value, normal[i] / Math.hypot(...normal), coordinateLimit, 'four-side support normal'));
    }
    for (const [xFace, xAt, xNeutral] of [[left, q => q, 0], [right, q => W - q, W]]) {
      for (const [yFace, yAt, yNeutral] of [[front, q => q, 0], [back, q => D - q, D]]) {
        const edge = brep.edges.find(candidate => candidate.name === [xFace, yFace].sort().join('|'));
        assert.ok(edge && edge.curve.degree === 1 && edge.curve.controlPoints.length === 2);
        const endpoints = [0, H].map(station => {
          const q = k * (station - N), point = [xAt(q), yAt(q), start + sign * station];
          assert.ok(edge.curve.controlPoints.some(pole => samePoint(pole, point)));
          return point;
        });
        const neutral = [xNeutral, yNeutral, start + sign * N];
        const onEdge = endpoints[0].map((value, axis) => value + (endpoints[1][axis] - value) * N / H);
        assert.ok(samePoint(onEdge, neutral));
        for (const name of [xFace, yFace]) {
          const plane = faceGeometry(brep.faces.find(face => face.name === name));
          for (const point of [...endpoints, neutral]) close(point.reduce((sum, value, axis) => sum + (value - plane.o[axis]) * plane.n[axis], 0),
            0, coordinateLimit, 'shared line and neutral point on both supports');
        }
      }
    }
    if (pull === 'z' && angle === 10) {
      const reopened = loadCadPart(saveCadPart(snapshot));
      assert.deepEqual(reopened.document, snapshot.document); assert.deepEqual(reopened.outputs[0].brep, brep);
      const edited = reevaluate(reopened, { document: fourSideBox(-10) });
      assert.deepEqual(draftIncidence(edited.outputs[0].brep), draftIncidence(brep));
      assert.deepEqual(reevaluate(edited, { document: input }).outputs[0].brep, brep);
    }
  }
});

test('four-side Draft refuses opposing X or Y collapse at either end and end-coordinate overflow', () => {
  for (const [width, depth] of [[40, 30], [20, 30]]) {
    const boundary = Math.atan(Math.min(width, depth) / (2 * 36)) * 180 / Math.PI;
    for (const [neutral, sign] of [[4, 1], [36, -1]]) for (const delta of [-0.01, 0, 0.01]) {
      const input = fourSideBox(sign * (boundary + delta), 'z', neutral);
      input.features[0].max = [width, depth];
      const before = structuredClone(input);
      if (delta < 0) assert.doesNotThrow(() => evaluateCadPart(input));
      else assert.throws(() => evaluateCadPart(input), error => error.code === 'GEOMETRY' && /closes a box wall/.test(error.message));
      assert.deepEqual(input, before);
    }
  }
  for (const angle of [10, -10]) {
    const input = fourSideBox(angle);
    input.features.splice(2, 0, { id: 'm', kind: 'translate', target: 'n1', offset: [9960, 9970, 0] });
    input.features.at(-1).target = 'm';
    assert.throws(() => evaluateCadPart(input), error => error.code === 'PARAMETER' && /modeling coordinate range/.test(error.message));
  }
});

test('four-side native Draft preserves out-of-range neutral, duplicate/cap refusals, and admits body-end and holed prisms', () => {
  const rejects = input => {
    const before = structuredClone(input);
    assert.throws(() => evaluateCadPart(input), error => ['CAPABILITY', 'SELECTION'].includes(error.code));
    assert.deepEqual(input, before);
  };
  for (const pull of ['z', '-z']) {
    const automatic = fourSideBox(10, pull); delete automatic.features.at(-1).neutral;
    assert.equal(checkBrep(evaluateCadPart(automatic).outputs[0].brep, { strict: true }).valid, true);
    const atEnd = pull === 'z' ? 40 : 0;
    for (const neutral of [-1, atEnd, 41]) rejects(fourSideBox(10, pull, neutral));
  }
  const duplicate = fourSideBox(); duplicate.features.at(-1).faces = [front, right, back, right]; rejects(duplicate);
  const cap = fourSideBox(); cap.features.at(-1).faces = [front, right, back, 'n1.top']; rejects(cap);
  const holed = fourSideBox();
  holed.features.splice(2, 0, { id: 'h', kind: 'hole', target: 'n1', center: [20, 15], radius: 2 });
  holed.features.at(-1).target = 'h';
  const holedOut = evaluateCadPart(holed).outputs[0];
  assert.equal(checkBrep(holedOut.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(holedOut.brep, { strict: true }).topology[0].genus, 1);
});

test('#5347: single-wall Draft sign flip (+12° -> +18° -> -8° -> -15°) preserves TNP edge identity for downstream Fillet, Chamfer, and Shell', () => {
  const buildChain = angle => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
      { id: 'n1', kind: 'extrude', sketch: 'n0', height: 30 },
      { id: 'n2', kind: 'draft', target: 'n1', faces: ['n1.side0'], angle, pull: 'z', neutral: 0 },
      { id: 'n3', kind: 'fillet', target: 'n2', edges: ['n1.top|n2.draft.bottom'], radius: 4 },
      { id: 'n4', kind: 'chamfer', target: 'n3', edges: ['n1.side2|n1.top'], distance: 3, distance2: 6 },
      { id: 'n5', kind: 'shell', target: 'n4', thickness: 2.5, open: ['n1.top'] },
    ],
  });
  for (const angle of [12, 18, -8, -15]) {
    const out = buildChain(angle).outputs[0];
    const report = checkBrep(out.brep, { strict: true });
    assert.equal(report.valid, true, `angle ${angle}° invalid: ${report.issues.join('; ')}`);
    const vol = massPropertiesOf(out).volume;
    assert.ok(vol > 15000 && vol < 20000, `angle ${angle}° unexpected shell volume ${vol}`);
  }
  // Draft alone at -8° must keep exact unfragmented 6-face topology & exact edge name n1.top|n2.draft.bottom
  const negDraft = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
      { id: 'n1', kind: 'extrude', sketch: 'n0', height: 30 },
      { id: 'n2', kind: 'draft', target: 'n1', faces: ['n1.side0'], angle: -8, pull: 'z', neutral: 0 },
    ],
  }).outputs[0];
  assert.equal(negDraft.brep.faces.length, 6, 'negative draft must not fragment neighbor faces');
  assert.ok(negDraft.brep.edges.some(e => e.name === 'n1.top|n2.draft.bottom'), 'exact TNP edge n1.top|n2.draft.bottom must survive sign flip');
  assert.equal(negDraft.brep.edges.some(e => e.name === 'n1.top#1|n1.top#2'), false, 'no self-adjacent coplanar seam edge');
});

test('#5396: multi-step joined solids draft adjacent planar walls (inset boss, all 8 stepped walls, flush boss, circular boss)', () => {
  const angleDeg = 4;
  const slope = Math.tan(angleDeg * Math.PI / 180);
  const frustumVol = (w0, d0, h, t0, t1) => {
    const a0 = (w0 - 2 * t0) * (d0 - 2 * t0);
    const a1 = (w0 - 2 * t1) * (d0 - 2 * t1);
    return (h / 3) * (a0 + a1 + Math.sqrt(a0 * a1));
  };

  // 1. Inset rectangular boss on base: draft all 4 outer base walls
  const insetOut = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-24, -24], max: [24, 24] },
      { id: 'n1', kind: 'extrude', sketch: 'n0', height: 14 },
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20], plane: { origin: [0, 0, 14], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'n3', kind: 'extrude', sketch: 'n2', height: 10, op: 'join', target: 'n1' },
      { id: 'n4', kind: 'draft', target: 'n3', faces: ['n1.side0', 'n1.side1', 'n1.side2', 'n1.side3'], angle: angleDeg, pull: 'z' },
    ],
  }).outputs[0];
  assert.equal(checkBrep(insetOut.brep, { strict: true }).valid, true);
  close(massPropertiesOf(insetOut).volume, frustumVol(48, 48, 14, 0, 14 * slope) + 40 * 40 * 10, 1e-3, 'inset boss base draft volume');

  // 2. Inset rectangular boss on base: draft ALL 8 stepped walls simultaneously via adjacent planar wedge subtraction
  const allEightOut = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-24, -24], max: [24, 24] },
      { id: 'n1', kind: 'extrude', sketch: 'n0', height: 14 },
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20], plane: { origin: [0, 0, 14], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'n3', kind: 'extrude', sketch: 'n2', height: 10, op: 'join', target: 'n1' },
      { id: 'n4', kind: 'draft', target: 'n3', faces: ['n1.side0', 'n1.side1', 'n1.side2', 'n1.side3', 'n3.side0', 'n3.side1', 'n3.side2', 'n3.side3'], angle: angleDeg, pull: 'z' },
    ],
  }).outputs[0];
  assert.equal(checkBrep(allEightOut.brep, { strict: true }).valid, true);
  const expectedEightVol = frustumVol(48, 48, 14, 0, 14 * slope) + frustumVol(40, 40, 10, 14 * slope, 24 * slope);
  close(massPropertiesOf(allEightOut).volume, expectedEightVol, 1e-2, 'all 8 stepped walls draft volume');

  // 3. Flush-side joined boss (stepped 6-edge side wall): draft all 4 base walls
  const flushOut = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-24, -24], max: [24, 24] },
      { id: 'n1', kind: 'extrude', sketch: 'n0', height: 14 },
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [-24, -20], max: [20, 20], plane: { origin: [0, 0, 14], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'n3', kind: 'extrude', sketch: 'n2', height: 10, op: 'join', target: 'n1' },
      { id: 'n4', kind: 'draft', target: 'n3', faces: ['n1.side0', 'n1.side1', 'n1.side2', 'n1.side3'], angle: angleDeg, pull: 'z' },
    ],
  }).outputs[0];
  assert.equal(checkBrep(flushOut.brep, { strict: true }).valid, true);
  const flushUndraftedVol = 48 * 48 * 14 + 44 * 40 * 10;
  assert.ok(massPropertiesOf(flushOut).volume < flushUndraftedVol - 1000 && massPropertiesOf(flushOut).volume > flushUndraftedVol - 3000);

  // 4. Circular boss joined onto rectangular base: draft all 4 planar base walls without circular-stock hijack
  const circBossOut = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-24, -24], max: [24, 24] },
      { id: 'n1', kind: 'extrude', sketch: 'n0', height: 14 },
      { id: 'n2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15, plane: { origin: [0, 0, 14], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'n3', kind: 'extrude', sketch: 'n2', height: 10, op: 'join', target: 'n1' },
      { id: 'n4', kind: 'draft', target: 'n3', faces: ['n1.side0', 'n1.side1', 'n1.side2', 'n1.side3'], angle: angleDeg, pull: 'z' },
    ],
  }).outputs[0];
  assert.equal(checkBrep(circBossOut.brep, { strict: true }).valid, true);
  close(massPropertiesOf(circBossOut).volume, frustumVol(48, 48, 14, 0, 14 * slope) + Math.PI * 15 * 15 * 10, 1, 'circular boss base draft volume');
});

test('#5647: shell -> draft on open-top and through-open planar prisms stays clean, exact, and boolean-ready across 5 pillars', () => {
  const ev = (features) => evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features }).outputs.at(-1);
  const rf = (w, d, h, s) => {
    const w1 = w - 2 * s * h;
    const d1 = d - 2 * s * h;
    return (h / 6) * (w * d + (w + w1) * (d + d1) + w1 * d1);
  };
  const sideNames = (brep, pullIdx = 2) =>
    brep.faces.filter((f) => { const g = faceGeometry(f); return g.kind === 'plane' && Math.abs(g.n[pullIdx]) < 0.1; }).map((f) => f.name);

  // 1. Non-crossing & crossing open-top box shell -> draft (closed-form volume, exact face counts, signed outward normals)
  for (const [angleDeg, wall, expectedFaces] of [
    [1, 1.5, 11], [1, 2.5, 11], [2, 2.5, 11],
    [2, 1.5, 10], [5, 1.5, 10], [30, 1.5, 6],
  ]) {
    const base = [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [40, 30] },
      { id: 'e', kind: 'extrude', sketch: 's', height: 30 },
      { id: 'sh', kind: 'shell', target: 'e', thickness: wall, open: ['e.top'] },
    ];
    const sh = ev(base).brep;
    const faces = sideNames(sh, 2);
    const out = ev([...base, { id: 'dr', kind: 'draft', target: 'sh', faces, angle: angleDeg, pull: 'z' }]);
    const dr = out.brep;
    assert.equal(checkBrep(dr, { strict: true }).valid, true, `a=${angleDeg} w=${wall} strict valid`);
    assert.equal(dr.faces.length, expectedFaces, `a=${angleDeg} w=${wall} face count`);
    const s = Math.tan((angleDeg * Math.PI) / 180);
    const hEff = Math.min(30, wall / (2 * s));
    const expVol = hEff > wall
      ? rf(80, 60, hEff, s) - rf(80 - 2 * wall + 2 * wall * s, 60 - 2 * wall + 2 * wall * s, hEff - wall, -s)
      : rf(80, 60, Math.min(wall, 30), s);
    close(brepMassProperties(dr, 1).volume, expVol, 1e-6, `a=${angleDeg} w=${wall} closed-form volume`);

    // Signed outward normals (no Math.abs!) on outer wall & floor
    const bot = faceGeometry(dr.faces.find((f) => f.name === 'e.bottom'));
    assert.ok(bot.kind === 'plane' && bot.n[2] <= -1 + 1e-9, `a=${angleDeg} w=${wall} bottom outward normal`);
    if (expectedFaces >= 10) {
      const flr = faceGeometry(dr.faces.find((f) => f.name === 'sh.floor'));
      assert.ok(flr.kind === 'plane' && flr.n[2] >= 1 - 1e-9, `a=${angleDeg} w=${wall} floor outward normal`);
      const side0 = faceGeometry(dr.faces.find((f) => f.name === 'e.side0'));
      assert.ok(side0.kind === 'plane' && side0.n[1] <= -Math.cos((angleDeg * Math.PI) / 180) + 1e-6 && side0.n[2] >= Math.sin((angleDeg * Math.PI) / 180) - 1e-6, `a=${angleDeg} w=${wall} side0 signed normal`);
    }
    if (expectedFaces === 11) {
      const top = faceGeometry(dr.faces.find((f) => f.name === 'e.top'));
      assert.ok(top.kind === 'plane' && top.n[2] >= 1 - 1e-9, `a=${angleDeg} w=${wall} top outward normal`);
      // Follow-up rib/boss boolean directly against drafted shell must succeed cleanly
      const postRib = ev([
        ...base,
        { id: 'dr', kind: 'draft', target: 'sh', faces, angle: angleDeg, pull: 'z' },
        { id: 'rs', kind: 'sketch', profile: 'rectangle', min: [-25, -1], max: [25, 1], plane: { origin: [0, 0, wall], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
        { id: 'rb', kind: 'extrude', sketch: 'rs', height: 8, op: 'join', target: 'dr' },
      ]);
      assert.equal(checkBrep(postRib.brep, { strict: true }).valid, true, `a=${angleDeg} w=${wall} post-draft rib valid`);
      assert.ok(brepMassProperties(postRib.brep, 1).volume > expVol + 700, `a=${angleDeg} w=${wall} post-draft rib adds volume`);
    }
  }

  // 2. Order invariance (outer-first, inner-first, interleaved)
  {
    const base = [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [40, 30] },
      { id: 'e', kind: 'extrude', sketch: 's', height: 30 },
      { id: 'sh', kind: 'shell', target: 'e', thickness: 1.5, open: ['e.top'] },
    ];
    const f = sideNames(ev(base).brep, 2);
    const vols = [f, [...f].reverse(), [f[0], f[4], f[1], f[5], f[2], f[6], f[3], f[7]]].map((perm) =>
      brepMassProperties(ev([...base, { id: 'dr', kind: 'draft', target: 'sh', faces: perm, angle: 1, pull: 'z' }]).brep, 1).volume,
    );
    close(vols[1], vols[0], 1e-8, 'inner-first == outer-first');
    close(vols[2], vols[0], 1e-8, 'interleaved == outer-first');
  }

  // 3. Through-open hollow tube & slender 10:1 enclosure
  {
    const tubeBase = [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [40, 30] },
      { id: 'e', kind: 'extrude', sketch: 's', height: 30 },
      { id: 'sh', kind: 'shell', target: 'e', thickness: 2.5, open: ['e.top', 'e.bottom'] },
    ];
    const tubeDr = ev([...tubeBase, { id: 'dr', kind: 'draft', target: 'sh', faces: sideNames(ev(tubeBase).brep, 2), angle: 1, pull: 'z' }]).brep;
    assert.equal(checkBrep(tubeDr, { strict: true }).valid, true);
    assert.equal(tubeDr.faces.length, 10);
    const s1 = Math.tan(Math.PI / 180);
    close(brepMassProperties(tubeDr, 1).volume, rf(80, 60, 30, s1) - rf(75, 55, 30, -s1), 1e-6, 'through-open tube volume');

    const slBase = [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 10] },
      { id: 'e', kind: 'extrude', sketch: 's', height: 20 },
      { id: 'sh', kind: 'shell', target: 'e', thickness: 1.5, open: ['e.top'] },
    ];
    const slDr = ev([...slBase, { id: 'dr', kind: 'draft', target: 'sh', faces: sideNames(ev(slBase).brep, 2), angle: 2, pull: 'z' }]).brep;
    assert.equal(checkBrep(slDr, { strict: true }).valid, true);
    assert.equal(slDr.faces.length, 11);
    const s2 = Math.tan((2 * Math.PI) / 180);
    close(brepMassProperties(slDr, 1).volume, rf(100, 10, 20, s2) - rf(97 + 3 * s2, 7 + 3 * s2, 18.5, -s2), 1e-6, 'slender 10:1 volume');
  }

  // 4. Non-convex L-shape & U-shape sharp-walled cavities (CCW == CW)
  const L_OUT = [[0, 0], [60, 0], [60, 20], [20, 20], [20, 60], [0, 60]];
  const L_IN = [[3, 3], [57, 3], [57, 17], [17, 17], [17, 57], [3, 57]];
  const U_OUT = [[0, 0], [60, 0], [60, 50], [45, 50], [45, 15], [15, 15], [15, 50], [0, 50]];
  const U_IN = [[3, 3], [57, 3], [57, 47], [48, 47], [48, 12], [12, 12], [12, 47], [3, 47]];
  for (const [label, outerPts, innerPts, expectedFaces] of [
    ['L', L_OUT, L_IN, 15],
    ['U', U_OUT, U_IN, 19],
  ]) {
    const run = (o, i) => {
      const base = [
        { id: 'so', kind: 'sketch', profile: 'polygon', points: o },
        { id: 'eo', kind: 'extrude', sketch: 'so', height: 25 },
        { id: 'si', kind: 'sketch', profile: 'polygon', points: i, plane: { origin: [0, 0, 25], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
        { id: 'p', kind: 'extrude', sketch: 'si', height: -20, op: 'cut', target: 'eo' },
      ];
      const dr = ev([...base, { id: 'dr', kind: 'draft', target: 'p', faces: sideNames(ev(base).brep, 2), angle: 1.5, pull: 'z' }]).brep;
      assert.equal(checkBrep(dr, { strict: true }).valid, true, `${label} strict`);
      assert.equal(dr.faces.length, expectedFaces, `${label} faces`);
      return brepMassProperties(dr, 1).volume;
    };
    const vCcw = run(outerPts, innerPts);
    const vCw = run([...outerPts].reverse(), [...innerPts].reverse());
    close(vCw, vCcw, 1e-6, `${label} CW == CCW`);
  }

  // 5. All remaining cardinal pull axes (-z, x, -x, y, -y) + 2-cavity double-pocket solid
  for (const [pull, open, min, max, plane, h, pIdx] of [
    ['-z', 'e.bottom', [-40, -30], [40, 30], { origin: [0, 0, -15], normal: [0, 0, 1], xAxis: [1, 0, 0] }, 30, 2],
    ['x', 'e.top', [-30, -15], [30, 15], { origin: [-40, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] }, 80, 0],
    ['-x', 'e.bottom', [-30, -15], [30, 15], { origin: [-40, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] }, 80, 0],
    ['y', 'e.top', [-15, -40], [15, 40], { origin: [0, -30, 0], normal: [0, 1, 0], xAxis: [0, 0, 1] }, 60, 1],
    ['-y', 'e.bottom', [-15, -40], [15, 40], { origin: [0, -30, 0], normal: [0, 1, 0], xAxis: [0, 0, 1] }, 60, 1],
  ]) {
    const base = [
      { id: 's', kind: 'sketch', profile: 'rectangle', min, max, plane },
      { id: 'e', kind: 'extrude', sketch: 's', height: h },
      { id: 'sh', kind: 'shell', target: 'e', thickness: 2.5, open: [open] },
    ];
    const dr = ev([...base, { id: 'dr', kind: 'draft', target: 'sh', faces: sideNames(ev(base).brep, pIdx), angle: 1, pull }]).brep;
    assert.equal(checkBrep(dr, { strict: true }).valid, true, `pull=${pull} strict`);
  }

  const dpBase = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 20 },
    { id: 'p1s', kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [35, 35], plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'p1', kind: 'extrude', sketch: 'p1s', height: -15, op: 'cut', target: 'e' },
    { id: 'p2s', kind: 'sketch', profile: 'rectangle', min: [45, 5], max: [75, 35], plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'p2', kind: 'extrude', sketch: 'p2s', height: -12, op: 'cut', target: 'p1' },
  ];
  const dpDr = ev([...dpBase, { id: 'dr', kind: 'draft', target: 'p2', faces: sideNames(ev(dpBase).brep, 2), angle: 1.5, pull: 'z' }]).brep;
  assert.equal(checkBrep(dpDr, { strict: true }).valid, true);
  assert.equal(dpDr.faces.length, 16);
  const s15 = Math.tan((1.5 * Math.PI) / 180);
  close(
    brepMassProperties(dpDr, 1).volume,
    rf(80, 40, 20, s15) - rf(30 + 10 * s15, 30 + 10 * s15, 15, -s15) - rf(30 + 16 * s15, 30 + 16 * s15, 12, -s15),
    1e-6,
    'double-pocket exact volume',
  );
});
