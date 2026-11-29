import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, projectBrepHiddenLines, prismaticFromProfile, brepFromPrismatic, transformBrep, checkBrep } from '../dist/index.js';
import { createRectangularIsoBinder } from '../dist/brep/brep-hidden-native-iso-binding.js';
import { circleSilhouetteSupport } from '../dist/brep/brep-hidden-circle-support.js';

// Whole original native factory. The original mass/density/two-edit test remains unchanged.
const bounds = { u: [0.1, 0.4], v: [0.2, 0.7] };
const document = () => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: { Height: 10 }, features: [
  { id: 'circle', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
  { id: 'post', kind: 'extrude', sketch: 'circle', height: 30, from: -7 },
  { id: 'wrap', kind: 'cylindrical-wrap', target: 'post', faces: ['post.side0#2'], rectangle: structuredClone(bounds), height: { parameter: 'Height' } },
] });
const camera = { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] };
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = vector => { const length = Math.hypot(...vector); return vector.map(value => value / length); };
const toward = unit(camera.position.map((value, i) => value - camera.target[i])), right = unit(cross(camera.up, toward)), up = cross(toward, right);
const view = { toward: camera.position.map((value, i) => value - camera.target[i]), up: camera.up }, options = { segmentsPerQuarter: 12 };
// Frozen from the COMPLETE stored cubic coefficients before any candidate projection/image.
// Exact homogeneous derivative: one Bernstein sign variation, endpoint signs +/-, 100 rational bisections.
const expectedCurve = {"kind":"curve","id":"wrap_wa_curve19","degree":3,"knots":[0,0,0,0,1,1,1,1],"controlPoints":[[19.117264922139483,5.876238754231757,-0.9999999999999997],[17.129117225943475,12.344312602515933,-0.9999999999999997],[12.344312602515933,17.129117225943475,-0.9999999999999997],[5.876238754231757,19.117264922139483,-0.9999999999999997]],"weights":[0.9062741699796952,0.8359797974644666,0.8359797974644666,0.9062741699796952]};
const nativeFrontEnd = 0.29236670225409883, tangentPoint = [16.732370572566243, 10.955718827275518, -0.9999999999999997];
const edgeName = 'wrap.outer.c0.r0.e0', generatorName = 'wrap.outer.c0~sil0';
const project = point => [dot(point, right), dot(point, up)];
const near = (a, b, tau) => Math.hypot(...a.map((value, i) => value - b[i])) <= tau;
function sourcePoint(parameter) {
  const a = 1 - parameter, basis = [a ** 3, 3 * a * a * parameter, 3 * a * parameter * parameter, parameter ** 3];
  const terms = basis.map((value, i) => value * expectedCurve.weights[i]), denominator = terms.reduce((sum, x) => sum + x, 0);
  return [0, 1, 2].map(axis => terms.reduce((sum, value, i) => sum + value * expectedCurve.controlPoints[i][axis], 0) / denominator);
}
function original() {
  const input = document(), before = JSON.stringify(input), snapshot = evaluateCadPart(input), [out] = snapshot.outputs;
  assert.equal(JSON.stringify(input), before); assert.deepEqual(snapshot.document, input); assert.equal(snapshot.outputs.length, 1);
  const edge = out.brep.edges.find(e => e.name === edgeName); assert.deepEqual(edge.curve, expectedCurve);
  for (const flag of ['literalStoredBrepClosureCertified', 'literalStoredBrepMass', 'nativeSIAccuracy']) assert.equal(out.cylindricalWrap[flag], false);
  assert.equal(out.cylindricalWrap.massRequiresLiveProvider, true);
  return { snapshot, breps: [out.brep], edge, tolerance: edge.tolerance };
}
const visible = edge => edge.pieces.filter(piece => piece.visible && piece.ink !== false);
function verifyJoin(frame, tau) {
  const edge = frame.edges.find(e => e.name === edgeName); assert.equal(edge.kind, 'curve'); assert.equal(edge.circle, null);
  const pieces = visible(edge); assert.equal(pieces.length, 1, 'The original complete front interval must stay one continuous visible run');
  const curve = pieces[0].curve; assert.equal(curve.kind, 'polyline');
  assert.ok(near(curve.points[0], project(expectedCurve.controlPoints[0]), tau));
  assert.ok(near(curve.points.at(-1), project(tangentPoint), tau), 'Native cubic front interval reaches the source-derived tangent within unchanged edge tolerance');
  // Every ordinary q12 station strictly before the complete front target stays on the original output chain.
  for (let i = 1; i / 8 < nativeFrontEnd; i++) assert.ok(curve.points.some(p => near(p, project(sourcePoint(i / 8)), tau)));
  const generator = frame.edges.find(e => e.name === generatorName); assert.equal(generator.kind, 'silhouette');
  assert.ok(visible(generator).some(p => p.curve.kind === 'line' && [p.curve.a, p.curve.b].some(x => near(x, project(tangentPoint), tau))), 'Same source-native cubic/generator join');
}
function visibleAt(frame, point, tau) {
  return visible(frame.edges.find(e => e.name === edgeName)).some(piece => piece.curve.kind === 'polyline' && piece.curve.points.some(p => near(p, project(point), tau)));
}
test('the original cubic pad front interval reaches its generator without changing its native curve or stock support', () => {
  const f = original(), before = JSON.stringify(f.breps), frame = projectBrepHiddenLines(f.breps, view, options);
  verifyJoin(frame, f.tolerance); assert.equal(JSON.stringify(f.breps), before);
});
// Fixed from the first ORIGINAL q12 interior station, not a pixel or gap location.
const coverPoint = sourcePoint(1 / 8);
const rectangle = half => [{ kind: 'line', start: [-half, -half] }, { kind: 'line', start: [half, -half] }, { kind: 'line', start: [half, half] }, { kind: 'line', start: [-half, half] }];
function foreground(opening) {
  const local = brepFromPrismatic(prismaticFromProfile({ outer: rectangle(.6), ...(opening ? { holes: [rectangle(.2)] } : {}), height: 1, from: 0 }), { id: opening ? 'pad-window' : 'pad-cover' });
  const matrix = [0, 1, 2].flatMap(axis => [right[axis], up[axis], toward[axis]]), offset = coverPoint.map((value, axis) => value + 3 * toward[axis]);
  const placed = transformBrep(local, { matrix, offset }); assert.equal(checkBrep(placed, { strict: true }).valid, true); return placed;
}
test('a real foreign solid still covers the native pad front and its real opening still lets it through', () => {
  const f = original(), cover = foreground(false), window = foreground(true), before = JSON.stringify([...f.breps, cover, window]);
  const alone = projectBrepHiddenLines(f.breps, view, options); verifyJoin(alone, f.tolerance); assert.equal(visibleAt(alone, coverPoint, f.tolerance), true);
  assert.equal(visibleAt(projectBrepHiddenLines([...f.breps, cover], view, options), coverPoint, f.tolerance), false);
  assert.equal(visibleAt(projectBrepHiddenLines([...f.breps, window], view, options), coverPoint, f.tolerance), true);
  assert.equal(JSON.stringify([...f.breps, cover, window]), before);
});
function admission(body) {
  const edge = body.edges.find(e => e.name === edgeName), plane = body.faces.find(f => f.name === 'wrap.side.c0.r0.e0'), cylinder = body.faces.find(f => f.name === 'wrap.outer.c0');
  const bound = createRectangularIsoBinder().bindFirstRectangle(body, edge, plane, cylinder);
  return bound ? circleSilhouetteSupport(toward).cubicRim(body, edge, bound, cylinder) : null;
}
test('private complete coefficient/PC/topology admission refuses unsupported copied controls', () => {
  const f = original(), cap = f.breps[0].faces.find(face => face.name === 'wrap.side.c0.r0.e0');
  const local = circleSilhouetteSupport(toward), plane = local.cubicPlane(cap);
  assert.equal(plane?.kind, 'plane'); assert.equal(local.cubicPlane(cap), plane, 'One request-local whole-net certificate shared by caller and callee');
  // Positive weights do not excuse an off-plane pole, an unsupported span or a degenerate net.
  for (const mutate of [
    face => { face.surface.controlPoints[1][1][2] += 2 ** -40; },
    face => { face.surface.weights[1][1] = 0; },
    face => { face.surface.knotsU = [0, 0, 0, 0, 2, 2, 2, 2]; },
    face => { face.surface.controlPoints = face.surface.controlPoints.map(row => row.map(() => [0, 0, 0])); },
  ]) { const copy = structuredClone(cap); mutate(copy); assert.equal(circleSilhouetteSupport(toward).cubicPlane(copy), null); }
  const front = admission(f.breps[0]); assert.equal(typeof front, 'function');
  assert.equal(front(expectedCurve.controlPoints[0]), true); assert.equal(front(expectedCurve.controlPoints[3]), false);
  // Copied own-data mutations are private admission negatives only. Never native/provider or projection inputs.
  for (const mutate of [
    b => { b.edges.find(e => e.name === edgeName).curve.controlPoints[1][0] += .001; },
    b => { b.coedges.find(c => c.id === 'wrap_wa_coedge93').pcurve.controlPoints[1][0] = .401; },
    b => { b.coedges.find(c => c.id === 'wrap_wa_coedge93').twin = 'wrong-owner'; },
    b => { b.faces.find(f => f.name === 'wrap.outer.c0').loops.push('unproved-opening'); },
    b => { b.coedges.find(c => c.id === 'wrap_wa_coedge93').pcurve.controlPoints[1][0] += 1e-15; },
    b => { b.coedges.find(c => c.id === 'wrap_wa_coedge93').pcurve.knots = [0, 0, .99, .99]; },
    b => { b.edges.find(e => e.name === edgeName).curve.weights[1] = 0; },
    b => { b.coedges.find(c => c.id === 'wrap_wa_coedge54').pcurve = null; },
    b => { const peer = b.faces.find(f => f.name === 'wrap.side.c0.r0.e2'); b.shells[0].faces.push(peer.id); },
    b => { const peer = b.faces.find(f => f.name === 'wrap.side.c0.r0.e2'); b.shells[0].faces = b.shells[0].faces.filter(id => id !== peer.id); },
    b => { const peer = b.faces.find(f => f.name === 'wrap.side.c0.r0.e2'); peer.loops.push(peer.loops[0]); },
  ]) { const copy = structuredClone(f.breps[0]); mutate(copy); assert.equal(admission(copy), null); }
});

// Private lifecycle controls use the REAL original body/ordinary q12 mesh. They are
// admission/protocol checks, separate from the real foreign-occlusion tests above.
import { tessellateBrep } from '../dist/index.js';
import { createNativeSeamSupport } from '../dist/brep/brep-hidden-native-seam-support.js';
import { NativeProbeInvariantError, runNativeProbeCleanup } from '../dist/brep/brep-hidden-native-probe-budget.js';
function privateOwner({ count = 9, meshEdit, foreignEdge = false } = {}) {
  const f = original(), body = f.breps[0], ordinary = tessellateBrep(body, options);
  const mesh = meshEdit ? meshEdit(ordinary) : ordinary;
  const actual = mesh.edges.find(e => e.edgeId === f.edge.id), chain = Array.from({ length: actual.points.length / 3 }, (_, i) => Array.from(actual.points.slice(3 * i, 3 * i + 3)));
  const n = chain.length - 1;
  const at = s => { const i = Math.min(n - 1, Math.max(0, Math.floor(s))); return chain[i].map((x, axis) => x + (chain[i + 1][axis] - x) * (s - i)); };
  const candidate = { name: edgeName, s0: 0, s1: n, at, samples: () => Array.from({ length: count }, (_, i) => n * i / (count - 1)) };
  const sampling = Object.freeze({ kind: 'owning-polyline-samples', count, samples: candidate.samples, s0: 0, s1: n });
  const support = createNativeSeamSupport({ breps: [body], meshes: [mesh], frame: { right, up, toward }, quality: 12 });
  const circles = circleSilhouetteSupport(toward), plane = body.faces.find(f => f.name === 'wrap.side.c0.r0.e0');
  const bindContext = { candidate, sampling, brep: body, face: plane, chain, ordinaryMesh: mesh,
    nativeBoundary: { edge: foreignEdge ? { ...f.edge } : f.edge, prepare: (bound, other) => circles.cubicRim(body, f.edge, bound, other) } };
  const result = support.bind(bindContext);
  circles.queryBudget.close();
  return { support, candidate, result, f, chain, bindContext };
}
test('native cubic boundary rejects a foreign edge and a nonidentical ordinary mesh before activation', () => {
  const cases = [
    [{ foreignEdge: true }, 'foreign-native-boundary-owner'],
    [{ meshEdit: mesh => { const positions = new Float64Array(mesh.positions); positions[0] += .01; return { ...mesh, positions }; } }, 'fresh-parameterized-mesh-not-byte-identical-to-actual-ordinary-mesh'],
  ];
  for (const [input, reason] of cases) {
    const owner = privateOwner(input); assert.equal(owner.result.kind, 'declined'); assert.equal(owner.result.reason, reason);
    assert.equal(owner.support.snapshot().budget.usedQueries, 0); owner.support.close();
  }
});
test('complete native visibility plus output capacity declines before a query and leaves ordinary output active', () => {
  const owner = privateOwner({ count: 40001 }); assert.equal(owner.result.kind, 'ready');
  const activation = owner.support.activate(owner.result.descriptor, owner.candidate);
  assert.equal(activation.kind, 'declined'); assert.equal(activation.reason, 'optional-whole-visibility-and-output-capacity');
  const before = owner.support.snapshot(); assert.equal(before.budget.usedQueries, 0); assert.equal(before.budget.activeLeases, 0);
  assert.equal(owner.support.outputPoint(owner.result.descriptor, owner.candidate, 0, 'start'), undefined);
  assert.deepEqual(owner.support.snapshot(), before); owner.support.close();
});
test('actual native cubic descriptor pins at/sampler/domain and enforces activation, cut, output and close lifetimes', () => {
  const changed = privateOwner(); assert.equal(changed.result.kind, 'ready');
  changed.candidate.at = () => [0, 0, 0];
  assert.equal(changed.support.activate(changed.result.descriptor, changed.candidate).kind, 'declined');
  assert.equal(changed.support.snapshot().budget.usedQueries, 0); changed.support.close();
  const owner = privateOwner(); assert.equal(owner.result.kind, 'ready'); const { support, candidate, result } = owner;
  assert.equal(support.outputPoint(result.descriptor, candidate, 0, 'start'), undefined, 'No native output before whole activation');
  const active = support.activate(result.descriptor, candidate); assert.equal(active.kind, 'active'); assert.equal(typeof active.recordCut, 'function');
  assert.throws(() => support.activate(result.descriptor, candidate), NativeProbeInvariantError);
  assert.throws(() => support.outputPoint(result.descriptor, candidate, 0, 'start'), NativeProbeInvariantError);
  assert.ok(near(active.probe(0), expectedCurve.controlPoints[0], owner.f.tolerance));
  assert.throws(() => active.recordCut(.1, 0, .25, true), NativeProbeInvariantError, 'Only the exact original midpoint bracket is recorded');
  // Unit protocol ownership only; real foreign-visibility truth is tested above through the actual projector.
  active.recordCut(.125, 0, .25, true); active.finish();
  assert.throws(() => active.probe(0), NativeProbeInvariantError); assert.throws(() => active.recordCut(.5, 0, 1, true), NativeProbeInvariantError);
  assert.ok(near(support.outputPoint(result.descriptor, candidate, .125, 'end'), expectedCurve.controlPoints[0], owner.f.tolerance), 'Use the actual recorded visible side, never an arbitrary nearby front point');
  assert.equal(support.outputPoint(result.descriptor, candidate, 0, 'start'), undefined, 'Domain endpoints stay on original q12 output even after a native pass');
  assert.equal(support.outputPoint(result.descriptor, candidate, candidate.s1, 'end'), undefined, 'Source-back output retains original chord endpoint');
  assert.equal(support.outputPoint(result.descriptor, candidate, .125, 'start'), undefined, 'An absorbed old cut cannot change its original visible-side ownership');
  assert.equal(support.outputPoint(result.descriptor, candidate, 1, 'end'), undefined, 'An unrecorded interior endpoint has no visibility authority');
  const originalAt = candidate.at; candidate.at = () => [0, 0, 0];
  assert.throws(() => support.outputPoint(result.descriptor, candidate, 0, 'start'), NativeProbeInvariantError); candidate.at = originalAt;
  assert.equal(support.snapshot().budget.activeLeases, 0); assert.equal(support.snapshot().budget.reservedWork, 0);
  assert.throws(() => support.bind(owner.bindContext), NativeProbeInvariantError, 'No later metadata allocation after output records share the existing16MiB allowance');
  assert.ok(support.snapshot().meshCapacity.retainedLogicalBytes + support.snapshot().outputRecordBytes <= 16 * 1024 * 1024);
  support.close(); assert.throws(() => support.outputPoint(result.descriptor, candidate, 0, 'start'), NativeProbeInvariantError);
});
test('active native callback failure propagates with whole lease cleanup and no optional fallback', () => {
  const owner = privateOwner(); assert.equal(owner.result.kind, 'ready');
  const active = owner.support.activate(owner.result.descriptor, owner.candidate); assert.equal(active.kind, 'active');
  owner.candidate.samples = () => [];
  assert.throws(() => runNativeProbeCleanup(() => active.probe(0), () => active.finish(), 'cleanup failed'), NativeProbeInvariantError);
  assert.equal(owner.support.snapshot().budget.activeLeases, 0); assert.equal(owner.support.snapshot().budget.reservedWork, 0);
  owner.support.close();
});
