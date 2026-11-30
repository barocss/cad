import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf, massPropertiesOf, checkOutput, reevaluate, saveCadPart, loadCadPart, CadPartError, evaluateSurface, checkBrep, projectBrepHiddenLines } from '../dist/index.js';
import { tessellateBrepWithEdgeParameters } from '../dist/brep/brep-tessellate.js';

// A modelled thread cut on an existing cylindrical face. Expectations from the inputs: the thread's section per
// length is the kernel's own threaded rod's (the `thread` feature, built apart), itself within 5e-4 of the ISO 68-1
// basic profile's area; a shaft is cut to a core of d/2 − 0.8·P, a hole filled and tapped.
const doc = (features, parameters = {}) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features });
const out = (features, id, parameters) => outputOf(evaluateCadPart(doc(features, parameters)), id);
const volume = (features, id, parameters) => massPropertiesOf(out(features, id, parameters)).volume;
const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(b)), `${what}: ${a} vs ${b}`);
const refused = (features, code, pattern) => assert.throws(() => evaluateCadPart(doc(features)), e => e instanceof CadPartError && (e.details?.category ?? e.code) === code && pattern.test(e.message), String(pattern));
/** The kernel's own rod: its section area (volume per length). */
const rodArea = (d, P) => volume([{ id: 'r', kind: 'thread', diameter: d, pitch: P, seat: 10, length: 10, form: 'helical' }], 'r') / 10;
/** A modelled nut's thread section (its profile 0.04 mm clear of a bolt's): the hex prism less the nut, per height. */
const nutArea = (d, P, s = 2 * d, h = 5) => (Math.sqrt(3) / 2 * s * s * h - volume([{ id: 'n', kind: 'thread', diameter: d, pitch: P, seat: 0, hex: { across: s, height: h, internal: true }, form: 'helical' }], 'n')) / h;
/** The ISO 68-1 basic profile's section area, by quadrature over a turn. */
function isoArea(d, P) {
  const H = Math.sqrt(3) / 2 * P, rMaj = d / 2, rMin = rMaj - 5 * H / 8, N = 100000;
  let sum = 0;
  for (let i = 0; i < N; i++) { let u = (i + 0.5) / N; if (u > 0.5) u -= 1; const a = Math.abs(u); const r = a <= 1 / 16 ? rMaj : a <= 1 / 16 + 0.3125 ? rMaj - (rMaj - rMin) * (a - 1 / 16) / 0.3125 : rMin; sum += r * r; }
  return Math.PI * sum / N;
}
const valid = (o) => { const c = checkOutput(o); assert.equal(c.valid, true, JSON.stringify(c.issues)); assert.equal(c.counts.bodies, 1); };
const shaft = (r = 3, h = 30) => [{ id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: r }, { id: 'sh', kind: 'extrude', sketch: 'c', height: h }];
const plate = [{ id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] }, { id: 'p', kind: 'extrude', sketch: 's', height: 10 }];
const hole = (extra = {}) => ({ id: 'h', kind: 'hole', target: 'p', center: [15, 15], radius: 2.5, ...extra });

test('face thread: narrow blind-hole termination keeps a closed q12 mesh and projects from five views', () => {
  const body = out([...plate, hole({ depth: 8 }), { id: 'th', kind: 'face-thread', target: 'h', face: 'h.side0', pitch: 1, diameter: 6, length: 6 }], 'th');
  const brep = body.brep, before = JSON.stringify(brep), options = { segmentsPerQuarter: 12 };
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  near(massPropertiesOf(body).volume, 9000 - Math.PI * 6.25 * 2 - nutArea(6, 1) * 6, 'native blind thread');
  const { mesh, edgeParameters } = tessellateBrepWithEdgeParameters(brep, options);
  const plug = brep.faces.find(face => face.name === 'th.plug.bottom');
  const trim = mesh.faces.find(face => face.faceId === plug.id);
  assert.equal(trim.kind, 'planar');
  assert.ok(trim.indexCount > 0);
  const originalEdges = new Set(brep.loops.find(loop => loop.id === plug.loops[0]).coedges
    .map(id => brep.coedges.find(coedge => coedge.id === id).edge));
  assert.equal(originalEdges.size, 6);
  const stations = brep.edges.filter(edge => originalEdges.has(edge.id)).reduce((count, edge) => count + edgeParameters.get(edge).length - 1, 0);
  assert.equal(trim.vertexCount, stations);
  assert.ok(stations > 29, 'the original crossing chords need additional native samples');

  const uses = new Map();
  const point = index => mesh.positions.subarray(3 * index, 3 * index + 3).join(',');
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = point(mesh.indices[i]), b = point(mesh.indices[i + 1]), c = point(mesh.indices[i + 2]);
    for (const [from, to] of [[a, b], [b, c], [c, a]]) {
      const key = from < to ? from + '|' + to : to + '|' + from;
      const entry = uses.get(key) ?? { count: 0, orientation: 0 };
      entry.count++;
      entry.orientation += from < to ? 1 : -1;
      uses.set(key, entry);
    }
  }
  assert.ok([...uses.values()].every(({ count, orientation }) => count === 2 && orientation === 0));

  for (const [toward, up] of [
    [[275, -420, 235], [0, 0, 1]], [[0, 0, 1], [0, 1, 0]], [[0, -1, 0], [0, 0, 1]],
    [[1, 0, 0], [0, 0, 1]], [[1, -1, 1], [0, 0, 1]],
  ]) {
    const view = projectBrepHiddenLines([brep], { toward, up }, options);
    assert.ok(view.edges.some(edge => edge.pieces.some(piece => piece.visible && piece.ink !== false)));
  }
  assert.equal(JSON.stringify(brep), before);
});
// Additional bounded port mechanics and refusal compatibility; synthetic polygons are not native-geometry certificates.
import { requestCrossingChordSplits, matchesPolygonBoundary } from '../dist/brep/brep-planar-boundary.js';
import { triangulatePolygonWithHoles } from '../dist/index.js';
const crossingRing = [[0, 0], [2, 2], [0, 2], [2, 0]];
const straightSquare = [[0, 0], [2, 0], [2, 2], [0, 2]];

test('planar trim refinement maps crossed chords to their specific directed coedge intervals', () => {
  const edges = new Map([['a', { curve: { degree: 4 } }], ['b', { curve: { degree: 2 } }]]);
  const parameters = new Map([['a', [0, 0.5, 1]], ['b', [0, 0.25, 1]]]);
  const boundary = [{ edge: 'a', sense: 'forward' }, { edge: 'b', sense: 'reversed' }], splits = new Map();
  assert.equal(requestCrossingChordSplits(crossingRing, boundary, edges, parameters, new Set(), splits), 'split');
  assert.deepEqual([...splits.get('a')], [0]);
  assert.deepEqual([...splits.get('b')], [1]);
  assert.deepEqual(parameters.get('a'), [0, 0.5, 1]);
  assert.deepEqual(parameters.get('b'), [0, 0.25, 1]);
  const repeated = new Map();
  assert.equal(requestCrossingChordSplits(crossingRing, [{ edge: 'a', sense: 'forward' }, { edge: 'a', sense: 'reversed' }], edges, parameters, new Set(), repeated), 'split');
  assert.deepEqual([...repeated.get('a')].sort(), [0, 1]);
});

test('planar trim refinement never adds stations on facet-bound or linear edges', () => {
  const edges = new Map(['a', 'b', 'c', 'd'].map(id => [id, { curve: { degree: 4 } }]));
  const parameters = new Map([...edges.keys()].map(id => [id, [0, 1]]));
  const boundary = [...edges.keys()].map(edge => ({ edge, sense: 'forward' }));
  const facet = new Map();
  assert.equal(requestCrossingChordSplits(crossingRing, boundary, edges, parameters, new Set(edges.keys()), facet), 'blocked');
  assert.equal(facet.size, 0);
  const lines = new Map([...edges.keys()].map(id => [id, { curve: { degree: 1 } }])), blocked = new Map();
  assert.equal(requestCrossingChordSplits(crossingRing, boundary, lines, parameters, new Set(), blocked), 'blocked');
  assert.equal(blocked.size, 0);
});

test('planar trim refinement leaves clear rings and endpoint touches unsplit and refuses rounded-away midpoints', () => {
  const edges = new Map(['a', 'b', 'c', 'd'].map(id => [id, { curve: { degree: 4 } }]));
  const boundary = [...edges.keys()].map(edge => ({ edge, sense: 'forward' }));
  const parameters = new Map([...edges.keys()].map(id => [id, [0, 1]]));
  for (const ring of [straightSquare, [[0, 0], [1, 1], [0, 1], [1, 1]]]) {
    const splits = new Map();
    assert.equal(requestCrossingChordSplits(ring, boundary, edges, parameters, new Set(), splits), 'clear');
    assert.equal(splits.size, 0);
  }
  const saturated = new Map([...edges.keys()].map(id => [id, [1, 1.0000000000000002]])), splits = new Map();
  assert.equal(requestCrossingChordSplits(crossingRing, boundary, edges, saturated, new Set(), splits), 'blocked');
  assert.equal(splits.size, 0);
});

test('planar retry accepts only a complete directed triangulated boundary', () => {
  assert.equal(matchesPolygonBoundary(straightSquare, [], [[0, 1, 2], [0, 2, 3]]), true);
  for (const triangles of [[], [[0, 1, 2]], [[0, 1, 2], [0, 1, 2]], [[0, 2, 1], [0, 2, 3]]]) {
    assert.equal(matchesPolygonBoundary(straightSquare, [], triangles), false);
  }
});

test('public polygon triangulation preserves capacity and ear-cost reasons without nullable conversion', () => {
  for (const reason of [undefined, null, false, 0, '']) {
    let seen = false;
    try { triangulatePolygonWithHoles(straightSquare, [], undefined, { check() { throw reason; } }, 'original-owner'); }
    catch (caught) { seen = true; assert.equal(caught, reason); }
    assert.equal(seen, true);
    seen = false;
    try { triangulatePolygonWithHoles(straightSquare, [], () => { throw reason; }); }
    catch (caught) { seen = true; assert.equal(caught, reason); }
    assert.equal(seen, true);
  }
});
