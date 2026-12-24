import assert from 'node:assert/strict';
import test from 'node:test';
import { CadPartError, checkBrep, evaluateCadPart, extrudeProfileWithHoles, extrudeSurfaceSheet, faceGeometry, replaceFaceWithSheet } from '../dist/index.js';
import { makeLShapePolygon2D } from './helpers/adversarial-fixtures.mjs';
import { brepMassProperties } from '../dist/brep/solid-mass.js';
import {
  boxCapOffsetFrame, boxFaceReplacementFrame, boxWallReplacementFrame, draftedCapReplacementFrame, draftedFaceOffsetFrame, draftedWallReplacementFrame,
  offsetBoxCapIfAdmitted, replaceBoxFace, replaceBoxWall, replaceRectangularSolidFace,
} from '../dist/features/drafted-cap-offset.js';

const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const output = features => evaluateCadPart(doc(features)).outputs[0];
const box = (min = [0, 0], max = [40, 30], height = 10, from = 0) => [
  { id: 'sketch', kind: 'sketch', profile: 'rectangle', min, max },
  { id: 'b', kind: 'extrude', sketch: 'sketch', height, from },
];
const source = box(), face = 'b.side1';
const plane = { origin: [37, 60, 0], normal: [2, 0, -1] };
const replacement = { id: 'replace', kind: 'replace-face', target: 'b', face, plane };
const close = (actual, expected, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
const dot = (a, b) => a.reduce((sum, u, i) => sum + u * b[i], 0);
const sub = (a, b) => a.map((value, i) => value - b[i]);

function assertPlanesAndTopology(before, after, replaced, reference) {
  const report = checkBrep(after, { strict: true });
  assert.equal(report.valid, true, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 });
  assert.equal(report.topology[0].genus, 0);
  assert.ok(report.maximumEdgeSurfaceGap < 1e-9);
  assert.ok(report.maximumPcurveGap < 1e-9);
  assert.deepEqual(after.bodies, before.bodies);
  assert.deepEqual(after.shells, before.shells);
  assert.deepEqual(after.loops, before.loops);
  assert.deepEqual(after.vertices.map(v => v.id), before.vertices.map(v => v.id));
  assert.deepEqual(after.edges.map(e => [e.id, e.name, e.vertices, e.curve.id]), before.edges.map(e => [e.id, e.name, e.vertices, e.curve.id]));
  const useIdentity = ({ pcurve, ...use }) => [use, pcurve?.id];
  assert.deepEqual(after.coedges.map(useIdentity), before.coedges.map(useIdentity));
  assert.equal(after.coedges.filter(use => use.pcurve).length, before.coedges.filter(use => use.pcurve).length);
  assert.deepEqual(after.faces.map(f => [f.id, f.name, f.loops, f.surface.id]), before.faces.map(f => [f.id, f.name, f.loops, f.surface.id]));

  for (const actual of after.faces) {
    const previous = faceGeometry(before.faces.find(f => f.id === actual.id));
    const next = faceGeometry(actual);
    assert.equal(next.kind, 'plane');
    const wanted = actual.name === replaced ? reference : { origin: previous.o, normal: previous.n };
    const unit = wanted.normal.map(x => x / Math.hypot(...wanted.normal));
    const alignment = dot(next.n, unit);
    close(Math.abs(alignment), 1, 1e-12);
    // The source face defines outward orientation even when the reference normal points inwards.
    assert.ok(dot(previous.n, next.n) > 0);
    assert.ok(actual.surface.controlPoints.flat().every(point => Math.abs(dot(sub(point, wanted.origin), unit)) < 1e-9));
  }
}

for (const sign of [1, -1]) {
  const cap = sign === 1 ? 'b.top' : 'b.bottom', station = sign === 1 ? 30 : 0;
  test(`an exact native signed box offset keeps all six faces after moving ${cap}`, () => {
    const stock = box([0, 0], [10, 20], 30), original = output(stock).brep, saved = structuredClone(original);
    const normal = [0, 0, sign];
    assert.deepEqual(boxCapOffsetFrame(original, cap), { anchor: [5, 10, station], normal });
    assert.equal(boxCapOffsetFrame(original, face), undefined);
    assert.equal(offsetBoxCapIfAdmitted(original, face, 5), undefined);
    for (const distance of [5, -5]) {
      const z = station + sign * distance;
      const edit = { id: 'offset', kind: 'offset-face', target: 'b', face: cap, distance };
      const result = output([...stock, edit]).brep;
      assert.deepEqual(result, offsetBoxCapIfAdmitted(original, cap, distance));
      assertPlanesAndTopology(original, result, cap, { origin: [0, 0, z], normal });
      const mass = brepMassProperties(result, 1);
      close(mass.volume, 200 * (30 + distance));
      mass.centroid.forEach((value, k) => close(value, [5, 10, 15 + sign * distance / 2][k]));
      assert.deepEqual(result.vertices.map(({ point }) => point), original.vertices.map(({ point: [x, y, h] }) =>
        [x, y, h === station ? z : h]));
    }
    for (const rejected of [-30, -31]) {
      assert.throws(() => offsetBoxCapIfAdmitted(original, cap, rejected), /reach or cross the opposite cap/);
    }
    assert.deepEqual(original, saved);
  });
}

test('a native box wall is replaced by the tilted plane and retains every topology identity', () => {
  const before = output(source).brep, saved = structuredClone(before);
  assert.deepEqual(boxWallReplacementFrame(before, face), { anchor: [40, 15, 5], normal: [1, 0, 0] });
  assert.equal(boxWallReplacementFrame(before, 'b.top'), undefined);
  assert.equal(draftedFaceOffsetFrame(before, face), undefined);
  const signature = { kind: 'plane', at: [40, 15, 5], dir: [1, 0, 0], size: 300 };
  const result = output([...source, { ...replacement, expect: { [face]: signature } }]);
  assert.equal(result.representation, 'planar');
  assert.equal(result.feature, 'replace');
  assert.deepEqual(result.brep, replaceBoxWall(before, face, plane));
  assert.deepEqual(before, saved);
  assertPlanesAndTopology(before, result.brep, face, plane);
  assert.deepEqual(result.brep.vertices.filter(v => v.point[0] > 0).map(v => v.point.join(',')).sort(), ['37,0,0', '37,30,0', '42,0,10', '42,30,10']);
  assert.equal(boxWallReplacementFrame(result.brep, face), undefined);

  // Build the same body independently from a trapezoid extruded along -Y.
  const oracle = output([
    { id: 's', kind: 'sketch', profile: 'polygon', points: [[0, 0], [37, 0], [42, 10], [0, 10]],
      plane: { origin: [0, 30, 0], xAxis: [1, 0, 0], normal: [0, -1, 0] } },
    { id: 'independent', kind: 'extrude', sketch: 's', height: 30 },
  ]);
  const independent = brepMassProperties(oracle.brep, 1), actual = brepMassProperties(result.brep, 1);
  close(independent.volume, 30 * 10 * (37 + 42) / 2);
  close(actual.volume, independent.volume);
  actual.centroid.forEach((value, axis) => close(value, independent.centroid[axis]));
});

test('a reflected Y-min wall takes the signed tilted plane with a negative cap station', () => {
  const target = box([-8, -6], [22, 34], 8, -2), before = output(target).brep, wall = 'b.side0';
  const reference = { origin: [70, -4, -2], normal: [0, 2, 1] };
  const after = output([...target, { ...replacement, face: wall, plane: reference }]).brep;
  assertPlanesAndTopology(before, after, wall, reference);
  assert.deepEqual(after.vertices.filter(v => v.point[1] < 0).map(v => v.point.join(',')).sort(), ['-8,-4,-2', '-8,-8,6', '22,-4,-2', '22,-8,6']);
  close(brepMassProperties(after, 1).volume, 30 * 8 * (38 + 42) / 2);
});

test('a plane tilted in height and width replaces all four wall corners on the same support', () => {
  const before = output(source).brep, saved = structuredClone(before);
  const reference = { origin: [48, 60, 10], normal: [-10, 1, 5] };
  const after = output([...source, { ...replacement, plane: reference }]).brep;
  assertPlanesAndTopology(before, after, face, reference);
  for (const vertex of before.vertices) {
    const [x, y, z] = vertex.point;
    const actual = after.vertices.find(v => v.id === vertex.id);
    close(actual.point[0], x === 40 ? 37 + y / 10 + z / 2 : x);
    assert.deepEqual(actual.point.slice(1), [y, z]);
  }
  const mass = brepMassProperties(after, 1);
  close(mass.volume, 12300);
  // Integrate x=0..37+y/10+z/2 over y=0..30 and z=0..10 for the first moments.
  [10103 / 492, 1245 / 82, 1255 / 246].forEach((value, axis) => close(mass.centroid[axis], value));
  assert.deepEqual(before, saved);
});

test('a width-only tilt leaves the extrusion caps on their original planes', () => {
  const before = output(source).brep;
  const reference = { origin: [36, 0, 70], normal: [5, -1, 0] };
  const after = output([...source, { ...replacement, plane: reference }]).brep;
  assertPlanesAndTopology(before, after, face, reference);
  const expected = new Map([[0, 36], [30, 42]]);
  for (const vertex of after.vertices.filter(v => v.point[0] > 0)) close(vertex.point[0], expected.get(vertex.point[1]));
  close(brepMassProperties(after, 1).volume, 11700);
});

test('either box cap can take the same reflected two-direction tilt with all native identities', () => {
  const before = output(source).brep, saved = structuredClone(before);
  for (const upper of [true, false]) {
    const name = upper ? 'b.top' : 'b.bottom', station = upper ? 10 : 0;
    const reference = upper ? { origin: [0, 60, 20], normal: [-1, -2, 10] }
      : { origin: [0, 60, -10], normal: [-1, -2, -10] };
    assert.deepEqual(boxFaceReplacementFrame(before, name),
      { anchor: [20, 15, station], normal: [0, 0, upper ? 1 : -1] });
    assert.equal(boxWallReplacementFrame(before, name), undefined);
    const after = output([...source, { ...replacement, face: name, plane: reference }]).brep;
    assert.deepEqual(after, replaceBoxFace(before, name, reference));
    const reversed = { ...reference, normal: reference.normal.map(value => -value) };
    assert.deepEqual(after, replaceBoxFace(before, name, reversed));
    assertPlanesAndTopology(before, after, name, reference);
    for (const vertex of before.vertices) {
      const [x, y, z] = vertex.point, actual = after.vertices.find(v => v.id === vertex.id);
      const height = 8 + x / 10 + y / 5;
      assert.deepEqual(actual.point.slice(0, 2), [x, y]);
      close(actual.point[2], z !== station ? z : upper ? height : 10 - height);
    }
    const mass = brepMassProperties(after, 1);
    close(mass.volume, 15600);
    // Integrate h=8+x/10+y/5 over the footprint. The underside case reflects Z about 5 mm.
    [820 / 39, 210 / 13, upper ? 20 / 3 : 10 / 3].forEach((value, axis) => close(mass.centroid[axis], value));
  }
  assert.deepEqual(before, saved);
});

test('cap replacement refuses perpendicular and parallel references and one-corner collapse without touching the box', () => {
  const before = output(source).brep, saved = structuredClone(before);
  for (const [candidate, error] of [
    [{ origin: [0, 60, 10], normal: [1, 0, 0] }, /perpendicular to the selected cap/],
    [{ origin: [0, 60, 10], normal: [1, 0, 1e-16] }, /perpendicular to the selected cap/],
    [{ origin: [0, 60, 10], normal: [0, 0, 1] }, /tilt is too small for this cap/],
    [{ origin: [0, 60, 10], normal: [1e-10, 0, 1] }, /tilt is too small for this cap/],
    // Moving the plane down 8 or 9 mm closes or crosses only its minimum corner.
    [{ origin: [0, 60, 12], normal: [-1, -2, 10] }, /opposite cap at one corner/],
    [{ origin: [0, 60, 11], normal: [-1, -2, 10] }, /opposite cap at one corner/],
  ]) {
    assert.throws(() => replaceBoxFace(before, 'b.top', candidate), error);
    assert.deepEqual(before, saved);
  }
});

const tapered = [source[0], { ...source[1], draft: Math.atan(0.1) * 180 / Math.PI }];

test('both drafted caps re-intersect the four fixed inclined wall supports', () => {
  const before = output(tapered).brep, saved = structuredClone(before);
  const cases = [
    { name: 'b.top', direction: 1, station: 10, z: [800 / 97, 400 / 33, 1800 / 103, 1400 / 101],
      volume: 14397.372877113554, centroid: [20.831182003594446, 15.892207818082822, 6.4373939209218785] },
    { name: 'b.bottom', direction: -1, station: 0, z: [200 / 103, -200 / 101, -800 / 97, -400 / 99],
      volume: 15042.506704412142, centroid: [21.13660116152962, 16.291190469235328, 3.1184577347508458] },
  ];
  const footprint = [[0, 0], [40, 0], [40, 30], [0, 30]];
  for (const { name, direction, station, z, volume, centroid } of cases) {
    const reference = { origin: [0, 60, direction === 1 ? 20 : -10], normal: [-1, -2, 10 * direction] };
    assert.deepEqual(draftedCapReplacementFrame(before, name), { anchor: [20, 15, station], normal: [0, 0, direction] });
    assert.equal(draftedCapReplacementFrame(before, 'b.side1'), undefined);
    assert.equal(boxFaceReplacementFrame(before, name), undefined);
    const after = output([...tapered, { ...replacement, face: name, plane: reference }]).brep;
    assert.deepEqual(after, replaceRectangularSolidFace(before, name, reference));
    assertPlanesAndTopology(before, after, name, reference);
    for (const vertex of before.vertices) {
      const [x, y, oldZ] = vertex.point, actual = after.vertices.find(v => v.id === vertex.id);
      if (oldZ !== station) {
        assert.deepEqual(actual, vertex);
        continue;
      }
      const corner = footprint.findIndex(([u, v]) => (x < 20) === (u === 0) && (y < 15) === (v === 0));
      const [u, v] = footprint[corner], h = z[corner];
      [u + (u === 0 ? h : -h) / 10, v + (v === 0 ? h : -h) / 10, h]
        .forEach((value, axis) => close(actual.point[axis], value));
    }
    const mass = brepMassProperties(after, 1);
    close(mass.volume, volume);
    mass.centroid.forEach((value, axis) => close(value, centroid[axis]));
  }
  assert.deepEqual(before, saved);
});

test('drafted cap replacement refuses corner turnover, opposite contact and crossed side supports', () => {
  const before = output(tapered).brep, saved = structuredClone(before);
  for (const [candidate, message] of [
    [{ origin: [0, 0, 8], normal: [-5, -5, 1] }, /parallel to a corner rail/],
    [{ origin: [0, 0, 8], normal: [-6, -6, 1] }, /would turn it over/],
    [{ origin: [0, 0, 0], normal: [-1, -2, 10] }, /opposite cap at one corner/],
    [{ origin: [0, 0, 148], normal: [-1, 0, 10] }, /close or cross a side wall/],
  ]) {
    assert.throws(() => replaceRectangularSolidFace(before, 'b.top', candidate), message);
    assert.deepEqual(before, saved);
  }
});

test('an authored drafted wall follows the donor and retains all five fixed supports', () => {
  const before = output(tapered).brep, saved = structuredClone(before);
  const reference = { origin: [48, 60, 10], normal: [-10, 1, 5] };
  const frame = draftedWallReplacementFrame(before, face);
  assert.ok(frame);
  assert.equal(draftedWallReplacementFrame(before, 'b.top'), undefined);
  const expect = { [face]: { kind: 'plane', at: frame.anchor, dir: frame.normal, size: 290 } };
  const after = output([...tapered, { ...replacement, plane: reference, expect }]).brep;
  assertPlanesAndTopology(before, after, face, reference);
  for (const vertex of before.vertices) {
    const [x, y, z] = vertex.point, actual = after.vertices.find(v => v.id === vertex.id);
    [x > 20 ? 37 + y / 10 + z / 2 : x, y, z].forEach((value, axis) => close(actual.point[axis], value));
  }
  const mass = brepMassProperties(after, 1);
  // Integrate A(z)=(30−0.2z)(38.5+0.4z) and the independent first moments.
  close(mass.volume, 35215 / 3);
  [29251159 / 1408600, 1068659 / 70430, 35390 / 7043].forEach((value, axis) => close(mass.centroid[axis], value));
  assert.deepEqual(before, saved);
  assert.throws(() => output([...tapered, { ...replacement, plane: reference,
    expect: { [face]: { ...expect[face], dir: [0, 1, 0] } } }]), /REFERENCE_MOVED/);

  // Rotate the solid and donor to a Y-min wall using (x,y,z) ↦ (y,40−x,z).
  const rotated = [{ ...tapered[0], max: [30, 40] }, tapered[1]];
  const yMin = 'b.side0', turned = { origin: [60, -8, 10], normal: [1, 10, 5] };
  const other = output([...rotated, { ...replacement, face: yMin, plane: turned }]).brep;
  assertPlanesAndTopology(output(rotated).brep, other, yMin, turned);
  const rotatedMass = brepMassProperties(other, 1);
  close(rotatedMass.volume, mass.volume);
  [mass.centroid[1], 40 - mass.centroid[0], mass.centroid[2]].forEach((value, axis) => close(rotatedMass.centroid[axis], value));
});

test('a steep drafted wall replacement keeps the selected outward side and safely refuses degeneracies', () => {
  const before = output(tapered).brep, saved = structuredClone(before);
  const steep = { origin: [37, 0, 0], normal: [1, 0, -12] };
  const moved = replaceRectangularSolidFace(before, face, steep);
  assert.deepEqual(moved, replaceRectangularSolidFace(before, face, { ...steep, normal: [-1, 0, 12] }));
  const geometry = faceGeometry(moved.faces.find(f => f.name === face));
  assert.equal(geometry.kind, 'plane');
  assert.ok(geometry.n[0] > 0);
  const report = checkBrep(moved, { strict: true });
  assert.equal(report.valid, true, report.issues.join('\n'));
  close(brepMassProperties(moved, 1).volume, 11100 + 349.6 * 50 - 2.38 * 1000 / 3);
  for (const [candidate, message] of [
    [{ origin: [42, 0, 0], normal: [10, 0, 1] }, /tilt is too small/],
    [{ origin: [42, 0, 0], normal: [10, 1e-10, 1] }, /tilt is too small/],
    [{ origin: [42, 0, 0], normal: [0, 0, 1] }, /too close to perpendicular/],
    [{ origin: [0, 0, 0], normal: [-10, 1, 5] }, /opposite wall at one corner/],
    [{ origin: [-1, 0, 0], normal: [-10, 1, 5] }, /opposite wall at one corner/],
  ]) assert.throws(() => replaceRectangularSolidFace(before, face, candidate), message);
  assert.deepEqual(before, saved);
});

test('Replace face refuses corner collapse, unsupported slope and stale picks', () => {
  const before = output(source).brep, saved = structuredClone(before);
  const refuses = (params, category, message) => assert.throws(() => output([...source, { ...replacement, ...params }]),
    error => error instanceof CadPartError && error.details.category === category && message.test(error.message));
  for (const bad of [
    { origin: [0, 60, 0], normal: [2, 0, -1] },
    { origin: [5, 60, 0], normal: [2, 0, 1] },
    // Only the minimum y/z corner closes or crosses. The affine integral is still positive.
    { origin: [11, 60, 10], normal: [-10, 1, 5] },
    { origin: [10, 60, 10], normal: [-10, 1, 5] },
  ]) {
    refuses({ plane: bad }, 'GEOMETRY', /reach or cross the opposite wall/);
    assert.throws(() => replaceBoxWall(before, face, bad), /reach or cross the opposite wall/);
    assert.deepEqual(before, saved);
  }
  for (const normal of [[0, 0, 1], [0, 1, 0], [1e-16, 1, 0]]) refuses({ plane: { ...plane, normal } }, 'GEOMETRY', /too close to perpendicular/);
  for (const normal of [[1, 0, 0], [1, 0, 1e-10]]) refuses({ plane: { ...plane, normal } }, 'GEOMETRY', /tilt is too small/);
  refuses({ plane: { ...plane, normal: [0, 0, 0] } }, 'INPUT', /finite nonzero length/);
  refuses({ plane: { ...plane, origin: [10000, 60, 0] } }, 'GEOMETRY', /modeling coordinate range/);
  assert.throws(() => replaceBoxWall(before, 'b.top', plane), /upright wall/);
  refuses({ face: 'b.side1#1' }, 'REFERENCE', /missing or ambiguous/);
  refuses({ expect: { [face]: { kind: 'plane', at: [40, 15, 5], dir: [0, 1, 0], size: 300 } } }, 'REFERENCE', /REFERENCE_MOVED/);

  assert.equal(offsetBoxCapIfAdmitted(before, face, 2), undefined, 'the existing cap helper does not admit wall offsets');
});

test('Replace face with independent open curved surface sheet (analytic arc extrusion & NURBS freeform) (#5296)', () => {
  // 1. Exact #5296 repro: 40x40x20 mm box + extruded open 3-pt arc (R=30.4 mm, 50 mm symmetric)
  const box40 = extrudeProfileWithHoles({
    id: 'box40',
    outer: [
      { kind: 'line', start: [-20, -20] },
      { kind: 'line', start: [20, -20] },
      { kind: 'line', start: [20, 20] },
      { kind: 'line', start: [-20, 20] },
    ],
    from: 0,
    height: 20,
  });
  const R = 30.4, cz = 5;
  const a0 = Math.atan2(22.58 - cz, -24.8), a1 = Math.atan2(22.58 - cz, 24.8);
  const dTheta = a1 - a0, count = 2, d = dTheta / count, w = Math.cos(d / 2), rMid = R / w;
  const pts = [], wts = [], knots = [0, 0, 0];
  const at = (ang, rr) => [rr * Math.cos(ang), 0, cz + rr * Math.sin(ang)];
  pts.push(at(a0, R)); wts.push(1);
  for (let k = 0; k < count; k++) {
    const ta = a0 + d * k, tb = ta + d, tm = (ta + tb) / 2;
    pts.push(at(tm, rMid), at(tb, R));
    wts.push(w, 1);
    knots.push(...(k === count - 1 ? [1, 1, 1] : [0.5, 0.5]));
  }
  const arcCurve = { kind: 'curve', id: 'arc1', degree: 2, knots, controlPoints: pts, weights: wts };
  const archSheet = extrudeSurfaceSheet({ id: 'arch_sheet', curves: [arcCurve], axis: [0, 1, 0], direction: 'symmetric', distance: 50 }).brep;
  assert.equal(archSheet.bodies[0].kind, 'sheet');

  const topFaceObj = box40.faces.find(f => {
    const g = faceGeometry(f);
    return g.kind === 'plane' && g.n[2] > 0.99 && Math.abs(g.o[2] - 20) < 1e-6;
  });
  const topFace = topFaceObj?.name ?? topFaceObj?.id;
  assert.ok(topFace);
  const replaced = replaceFaceWithSheet(box40, topFace, archSheet, { id: 'rf_arch' });
  assert.equal(checkBrep(replaced, { strict: true }).valid, true);
  assert.ok(replaced.faces.some(f => f.analytic?.kind === 'cylinder'), 'analytic cylindrical arch face preserved');
  const exactVol = 40 * (5 * 40 + 20 * Math.sqrt(R * R - 400) + R * R * Math.asin(20 / R));
  close(brepMassProperties(replaced, 1).volume, exactVol, 0.05);

  // 2. NURBS freeform curved sheet (cubic S-wave curve extruded into an open NURBS sheet)
  const waveCurve = {
    kind: 'curve', id: 'wave1', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [[-26, 0, 22], [-8, 0, 32], [8, 0, 14], [26, 0, 26]],
    weights: [1, 1, 1, 1],
  };
  const waveSheet = extrudeSurfaceSheet({ id: 'wave_sheet', curves: [waveCurve], axis: [0, 1, 0], direction: 'symmetric', distance: 50 }).brep;
  const waveReplaced = replaceFaceWithSheet(box40, topFace, waveSheet, { id: 'rf_wave' });
  assert.equal(checkBrep(waveReplaced, { strict: true }).valid, true);
  assert.ok(brepMassProperties(waveReplaced, 1).volume > 25000);

  // 3. Non-convex L-shape solid replaced with open curved sheet (Pillar 2)
  const lPts = makeLShapePolygon2D().map(([x, y]) => [x - 20, y - 20]);
  const lSolid = extrudeProfileWithHoles({
    id: 'l_solid',
    outer: lPts.map(start => ({ kind: 'line', start })),
    from: 0,
    height: 18,
  });
  const lTopObj = lSolid.faces.find(f => {
    const g = faceGeometry(f);
    return g.kind === 'plane' && g.n[2] > 0.99 && Math.abs(g.o[2] - 18) < 1e-6;
  });
  const lTop = lTopObj?.name ?? lTopObj?.id;
  assert.ok(lTop);
  const lReplaced = replaceFaceWithSheet(lSolid, lTop, archSheet, { id: 'rf_l' });
  assert.equal(checkBrep(lReplaced, { strict: true }).valid, true);
  assert.ok(brepMassProperties(lReplaced, 1).volume > 300 * 18);

  // 4. Adversarial refusals: under-coverage sheet, opposite-crossing sheet, non-sheet solid
  const narrowSheet = extrudeSurfaceSheet({ id: 'narrow', curves: [arcCurve], axis: [0, 1, 0], direction: 'symmetric', distance: 10 }).brep;
  assert.throws(() => replaceFaceWithSheet(box40, topFace, narrowSheet), /does not completely cover/);

  const lowArcCurve = { ...arcCurve, controlPoints: arcCurve.controlPoints.map(([x, y, z]) => [x, y, z - 40]) };
  const lowSheet = extrudeSurfaceSheet({ id: 'low', curves: [lowArcCurve], axis: [0, 1, 0], direction: 'symmetric', distance: 50 }).brep;
  assert.throws(() => replaceFaceWithSheet(box40, topFace, lowSheet), /opposite side/);

  assert.throws(() => replaceFaceWithSheet(box40, topFace, box40), /open surface sheet/);
});
