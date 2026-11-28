import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart, projectBrepHiddenLines, tessellateBrep, checkBrep, evaluateCurve,
  prismaticExtrude, brepFromPrismatic, mergeBreps, transformBrep, quarterTurn,
} from '../dist/index.js';
import {
  createNativeProbeBudget, maximumNativeProbeQueries, NativeProbeInvariantError,
  NativeProbePreparationCapacity, NATIVE_PROBE_OPTIONAL_LIMITS, runNativeProbeCleanup,
} from '../dist/brep/brep-hidden-native-probe-budget.js';
import {
  createNativeMeshPreparationAccount, NativeMeshPreparationCapacity,
} from '../dist/brep/brep-hidden-native-mesh-capacity.js';

const FRONT = { toward: [0, -1, 0], up: [0, 0, 1] };
const RIGHT = { toward: [1, 0, 0], up: [0, 0, 1] };
const OPTIONS = { segmentsPerQuarter: 12 };
const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
const distance = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));
const project = (p, pr) => [dot(p, pr.right), dot(p, pr.up)];
const near = (a, b, tolerance) => assert.ok(distance(a, b) <= tolerance, `${a} differs from ${b}`);
const wire = value => JSON.stringify(value);
let original;
function loft() {
  if (!original) {
    // The existing part-model smooth-three-circle input, without a substitute operator.
    const features = [6, 10, 5].map((radius, i) => ({ id: ['a', 'b', 'c'][i], kind: 'sketch', profile: 'circle', center: [0, 0], radius }));
    features.push({ id: 'L', kind: 'loft', smooth: true, sections: [{ sketch: 'a', z: 0 }, { sketch: 'b', z: 6 }, { sketch: 'c', z: 14 }] });
    const result = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
    assert.equal(result.outputs.length, 1);
    original = result.outputs[0].brep;
    valid(original);
    assert.deepEqual([original.faces.length, original.edges.length, original.vertices.length], [6, 12, 8]);
  }
  return original;
}
function valid(body) {
  const report = checkBrep(body, { strict: true });
  assert.equal(report.valid, true, report.issues.join('\n'));
}
function roundoff(body) {
  // Same coordinate reconstruction policy as the native coefficient certificate.
  return 1024 * Number.EPSILON * Math.max(1, ...body.edges.flatMap(e => e.curve.controlPoints.flatMap(p => p.map(Math.abs))));
}
function pointsOf(curve) {
  if (curve.kind === 'line') return [curve.a, curve.b];
  assert.equal(curve.kind, 'polyline', 'This canonical side-view witness is a display polyline, not an exact native contour.');
  return curve.points;
}
function segmentDistance(p, a, b) {
  const delta = b.map((x, i) => x - a[i]), length2 = dot(delta, delta);
  const fraction = length2 ? Math.max(0, Math.min(1, dot(p.map((x, i) => x - a[i]), delta) / length2)) : 0;
  return distance(p, a.map((x, i) => x + fraction * delta[i]));
}
function chainDistance(p, chain) {
  return Math.min(...chain.slice(1).map((b, i) => segmentDistance(p, chain[i], b)));
}
function atHeight(chain, z) {
  const increasing = chain[0][1] < chain.at(-1)[1], ordered = increasing ? chain : [...chain].reverse();
  for (let i = 1; i < ordered.length; i++) {
    const a = ordered[i - 1], b = ordered[i];
    assert.ok(b[1] > a[1], 'The actual display edge stations have strictly increasing height.');
    if (z >= a[1] && z <= b[1]) return [a[0] + (b[0] - a[0]) * ((z - a[1]) / (b[1] - a[1])), z];
  }
  assert.fail(`No source display segment at height ${z}`);
}
function nativeSides(body, pr) {
  const tolerance = roundoff(body), mesh = tessellateBrep(body, OPTIONS);
  const loops = new Map(body.loops.map(loop => [loop.id, loop]));
  const faces = new Map(body.faces.map(face => [face.id, face]));
  const edges = body.edges.filter(edge => edge.curve.degree === 3 && edge.curve.controlPoints.length === 7
    && edge.curve.controlPoints.every(p => Math.abs(dot(p, pr.toward) - dot(edge.curve.controlPoints[0], pr.toward)) <= tolerance));
  assert.equal(edges.length, 2, 'Two actual native cubic meridians for this side-view frame.');
  return edges.map(edge => {
    const uses = body.coedges.filter(use => use.edge === edge.id);
    assert.equal(uses.length, 2);
    const owners = uses.map(use => faces.get(loops.get(use.loop).face));
    assert.notEqual(owners[0], owners[1]);
    assert.ok(owners.every(face => face.loops.length === 1 && loops.get(face.loops[0]).coedges.length === 4));
    const sample = mesh.edges.find(row => row.edgeId === edge.id);
    assert.ok(sample);
    const source = Array.from({ length: sample.points.length / 3 }, (_, i) => project(Array.from(sample.points.slice(i * 3, i * 3 + 3)), pr));
    const ends = [edge.curve.controlPoints[0], edge.curve.controlPoints.at(-1)];
    const matches = pr.edges.filter(row => row.kind === 'silhouette' && row.ends && (
      distance(row.ends[0], ends[0]) <= tolerance && distance(row.ends[1], ends[1]) <= tolerance
      || distance(row.ends[0], ends[1]) <= tolerance && distance(row.ends[1], ends[0]) <= tolerance));
    assert.equal(matches.length, 1, 'One actual full-endpoint silhouette, not an unrelated nearby stroke.');
    const row = matches[0];
    assert.ok(owners.some(face => row.name.startsWith((face.name ?? face.id) + '~sil')));
    return { edge, row, source, tolerance };
  });
}
function wholeVisible(side) {
  const { row, source, tolerance } = side;
  assert.equal(row.pieces.length, 1, 'No false-hidden gaps or detached end slivers.');
  assert.equal(row.pieces[0].visible, true);
  assert.notEqual(row.pieces[0].ink, false);
  const actual = pointsOf(row.pieces[0].curve);
  assert.equal(actual.length, source.length, 'Keep every original display station.');
  const ordered = distance(actual[0], source[0]) <= tolerance ? source : [...source].reverse();
  actual.forEach((point, i) => near(point, ordered[i], tolerance));
}
function stateAt(side, z, visible) {
  const point = atHeight(side.source, z), close = piece => chainDistance(point, pointsOf(piece.curve)) <= 4 * side.tolerance;
  assert.ok(side.row.pieces.some(piece => piece.ink !== false && piece.visible === visible && close(piece)), `Expected ${visible ? 'visible' : 'hidden'} actual owner at z=${z}`);
  assert.ok(!side.row.pieces.some(piece => piece.ink !== false && piece.visible !== visible && close(piece)), 'The same source station must not have contradictory ink states.');
}

test('smooth three-section Loft keeps both complete native-edge display chains in FRONT and RIGHT', () => {
  const body = loft(), before = wire(body), nativeIds = new Set();
  for (const view of [FRONT, RIGHT]) {
    const pr = projectBrepHiddenLines([body], view, OPTIONS);
    const sides = nativeSides(body, pr);
    for (const side of sides) {
      nativeIds.add(side.edge.id); wholeVisible(side);
      // Independent authored section/end radii. Display chords remain approximate between stations.
      const poles = side.edge.curve.controlPoints;
      near([Math.hypot(poles[0][0], poles[0][1]), poles[0][2]], [6, 0], side.tolerance);
      near([Math.hypot(poles.at(-1)[0], poles.at(-1)[1]), poles.at(-1)[2]], [5, 14], side.tolerance);
      const middle = evaluateCurve(side.edge.curve, 6 / 14);
      near([Math.hypot(middle[0], middle[1]), middle[2]], [10, 6], side.tolerance);
      for (const z of [4.58, 5.2, 5.9]) stateAt(side, z, true);
    }
    near([pr.min[1], pr.max[1]], [0, 14], roundoff(body));
  }
  assert.equal(nativeIds.size, 4, 'The two views cover four distinct native meridians.');
  assert.equal(wire(body), before);
});

function cover(id, y0, y1) {
  const corners = [[8, y0], [12, y0], [12, y1], [8, y1]];
  const ring = corners.map((a, i) => ({ kind: 'line', a, b: corners[(i + 1) % corners.length] }));
  const box = brepFromPrismatic(prismaticExtrude([ring], 4, 8), { id });
  valid(box);
  assert.deepEqual([box.faces.length, box.edges.length, box.vertices.length], [6, 12, 8]);
  assert.deepEqual(box.vertices.map(v => v.point.join(',')).sort(), corners.flatMap(([x, y]) => [[x, y, 4].join(','), [x, y, 8].join(',')]).sort());
  return box;
}

test('native seam probes retain real foreground, rear, swapped and merged-two-body occlusion', () => {
  const body = loft(), front = cover('native_seam_front', -4, -2), rear = cover('native_seam_rear', 2, 4);
  const merged = mergeBreps([body, front], { family: 'native-seam-regression', id: 'two-bodies' });
  assert.equal(merged.bodies.length, 2); valid(merged);
  const cases = [[body, front], [body, rear], [front, body], [merged]];
  for (const [index, scene] of cases.entries()) {
    const before = wire(scene), pr = projectBrepHiddenLines(scene, FRONT, OPTIONS);
    const sides = nativeSides(body, pr), positive = sides.find(side => side.source[0][0] > 0), negative = sides.find(side => side.source[0][0] < 0);
    assert.ok(positive && negative);
    const nativeMiddle = evaluateCurve(positive.edge.curve, 6 / 14);
    near(nativeMiddle, [10, 0, 6], positive.tolerance);
    // The real ray (10,-mu,6) crosses the foreground box for mu in[2,4].
    // The rear box has mu in[-4,-2]. Both hits are two units inside the x/z trims.
    const covered = index !== 1;
    assert.ok(nativeMiddle[0] > 8 && nativeMiddle[0] < 12 && nativeMiddle[2] > 4 && nativeMiddle[2] < 8);
    for (const z of [2, 12]) stateAt(positive, z, true); // Outside the full box z slab for every ray parameter.
    stateAt(positive, 6, !covered);
    if (!covered) wholeVisible(positive);
    wholeVisible(negative);
    // Every cut is on the source display approximant, including hidden pieces and cover intersections.
    for (const piece of positive.row.pieces) for (const point of pointsOf(piece.curve)) assert.ok(chainDistance(point, positive.source) <= 4 * positive.tolerance);
    const spans = positive.row.pieces.map(piece => { const pts = pointsOf(piece.curve); return [Math.min(...pts.map(p => p[1])), Math.max(...pts.map(p => p[1]))]; }).sort((a, b) => a[0] - b[0]);
    near([spans[0][0], spans.at(-1)[1]], [0, 14], positive.tolerance);
    for (let i = 1; i < spans.length; i++) assert.ok(Math.abs(spans[i][0] - spans[i - 1][1]) <= positive.tolerance, 'Visible and hidden runs still cover the whole source chain.');
    assert.equal(wire(scene), before);
  }
});

test('same-object mesh-cache calls and a structured clone keep the complete projection', () => {
  const body = loft(), before = wire(body);
  for (const view of [FRONT, RIGHT]) {
    const first = projectBrepHiddenLines([body], view, OPTIONS);
    assert.deepEqual(projectBrepHiddenLines([body], view, OPTIONS), first);
    const clone = structuredClone(body); valid(clone);
    assert.deepEqual(projectBrepHiddenLines([clone], view, OPTIONS), first);
    nativeSides(body, first).forEach(wholeVisible);
  }
  assert.equal(wire(body), before);
});

test('a proper quarter-turn and matching camera keep native seam ownership and full display chains', () => {
  const body = loft(), matrix = quarterTurn('x', 90), offset = [16, -8, 4];
  const moved = transformBrep(body, { matrix, offset }); valid(moved);
  const vector = v => [dot(matrix.slice(0, 3), v), dot(matrix.slice(3, 6), v), dot(matrix.slice(6, 9), v)];
  for (const view of [FRONT, RIGHT]) {
    const base = projectBrepHiddenLines([body], view, OPTIONS);
    const rotatedView = { toward: vector(view.toward), up: vector(view.up) };
    const rotated = projectBrepHiddenLines([moved], rotatedView, OPTIONS);
    nativeSides(moved, rotated).forEach(wholeVisible);
    assert.deepEqual(rotated.edges.map(e => [e.name, e.kind]).sort(), base.edges.map(e => [e.name, e.kind]).sort());
    const shift = project(offset, rotated), tolerance = roundoff(moved);
    near(rotated.min, base.min.map((x, i) => x + shift[i]), tolerance);
    near(rotated.max, base.max.map((x, i) => x + shift[i]), tolerance);
  }
});

test('a valid long native identifier declines optional preparation and retains the sampled route', () => {
  const body = structuredClone(loft()), oldId = body.edges[0].id, longId = 'valid_edge_' + 'x'.repeat(257);
  body.edges[0].id = longId;
  for (const use of body.coedges) if (use.edge === oldId) use.edge = longId;
  valid(body); // Valid CAD is not rejected by an optional native-probe identifier limit.
  const mesh = tessellateBrep(body, OPTIONS), account = createNativeMeshPreparationAccount(() => {});
  assert.throws(() => account.prepare(body, mesh, 12), NativeMeshPreparationCapacity);
  assert.equal(account.snapshot().workingLogicalBytes, 0); account.close();
  const before = wire(body), oldRoute = projectBrepHiddenLines([body], FRONT, OPTIONS);
  const normal = projectBrepHiddenLines([loft()], FRONT, OPTIONS);
  const sides = nativeSides(body, oldRoute);
  for (const side of sides) {
    stateAt(side, 2, true); stateAt(side, 5.2, false); stateAt(side, 12, true);
    for (const piece of side.row.pieces) for (const point of pointsOf(piece.curve)) assert.ok(chainDistance(point, side.source) <= 4 * side.tolerance);
  }
  assert.deepEqual(oldRoute.min, normal.min); assert.deepEqual(oldRoute.max, normal.max);
  assert.deepEqual(oldRoute.edges.filter(e => e.kind !== 'silhouette'), normal.edges.filter(e => e.kind !== 'silhouette'));
  assert.equal(wire(body), before);
});

test('whole-candidate native query leases preserve consumed work and reject stale or excessive use', () => {
  for (const N of [2, 3, 7, 21]) assert.equal(maximumNativeProbeQueries(N), 31 * N - 30);
  for (const N of [NaN, Infinity, -1, 0, 1, 2.5, Number.MAX_SAFE_INTEGER]) assert.equal(maximumNativeProbeQueries(N), undefined);
  const budget = createNativeProbeBudget();
  assert.equal(budget.reserveVisibility(Number.MAX_SAFE_INTEGER), undefined);
  const lease = budget.reserveVisibility(21); assert.ok(lease);
  assert.throws(() => budget.reserveVisibility(2), NativeProbeInvariantError);
  assert.throws(() => budget.chargePreparation(1), NativeProbeInvariantError);
  lease.consume(); lease.finish();
  assert.deepEqual(budget.snapshot(), { usedWork: 64, usedQueries: 1, reservedWork: 0, reservedQueries: 0, activeLeases: 0 });
  assert.throws(() => lease.consume(), NativeProbeInvariantError); assert.throws(() => lease.finish(), NativeProbeInvariantError);
  const full = createNativeProbeBudget(), fullLease = full.reserveVisibility(2); assert.ok(fullLease);
  for (let i = 0; i < fullLease.maximumQueries; i++) fullLease.consume();
  assert.throws(() => fullLease.consume(), NativeProbeInvariantError); fullLease.finish();
  assert.equal(full.snapshot().usedQueries, 32); assert.equal(full.snapshot().activeLeases, 0);
  const exhausted = createNativeProbeBudget(); exhausted.chargePreparation(NATIVE_PROBE_OPTIONAL_LIMITS.work);
  const before = exhausted.snapshot();
  assert.equal(exhausted.reserveVisibility(2), undefined);
  assert.throws(() => exhausted.chargePreparation(1), NativeProbePreparationCapacity);
  assert.deepEqual(exhausted.snapshot(), before, 'Refusal neither raises the cap nor partly reserves a candidate.');
});

test('actual request and lease cleanup preserves values, thrown undefined and original error identities', () => {
  const resultObject = { completed: true }, primary = new Error('primary'), cleanupError = new Error('cleanup');
  const runs = [
    { id: 'value', throws: false, value: resultObject },
    { id: 'undefined', throws: false, value: undefined },
    { id: 'error', throws: true, value: primary },
    { id: 'thrown-undefined', throws: true, value: undefined },
  ];
  const cleanups = [
    { id: 'absent', present: false, throws: false },
    { id: 'success', present: true, throws: false },
    { id: 'error', present: true, throws: true, value: cleanupError },
    { id: 'thrown-undefined', present: true, throws: true, value: undefined },
  ];
  for (const run of runs) for (const cleanup of cleanups) {
    let runCalls = 0, cleanupCalls = 0, didThrow = false, observed, returned;
    const order = [], message = `both failed: ${run.id}/${cleanup.id}`;
    try {
      returned = runNativeProbeCleanup(() => {
        runCalls++; order.push('run');
        if (run.throws) throw run.value;
        return run.value;
      }, cleanup.present ? () => {
        cleanupCalls++; order.push('cleanup');
        if (cleanup.throws) throw cleanup.value;
      } : undefined, message);
    } catch (error) { didThrow = true; observed = error; }
    assert.equal(runCalls, 1);
    assert.equal(cleanupCalls, cleanup.present ? 1 : 0);
    assert.deepEqual(order, cleanup.present ? ['run', 'cleanup'] : ['run']);
    assert.equal(didThrow, run.throws || cleanup.throws, message);
    if (run.throws && cleanup.throws) {
      assert.ok(observed instanceof AggregateError);
      assert.equal(observed.message, message);
      assert.equal(observed.errors.length, 2);
      assert.equal(observed.errors[0], run.value);
      assert.equal(observed.errors[1], cleanup.value);
      assert.equal(Object.hasOwn(observed, 'cause'), true, 'A thrown undefined still has an explicit primary cause.');
      assert.equal(observed.cause, run.value);
    } else if (run.throws || cleanup.throws) {
      assert.equal(observed, run.throws ? run.value : cleanup.value);
    } else {
      assert.equal(returned, run.value, 'Successful undefined is distinct from throwing undefined.');
    }
  }
});

test('owning metadata guards distinguish optional capacity from broken lifetime and release their booking', () => {
  const body = cover('native_seam_account', -4, -2), mesh = tessellateBrep(body, OPTIONS), budget = createNativeProbeBudget();
  const account = createNativeMeshPreparationAccount(count => budget.chargePreparation(count));
  const preparation = account.prepare(body, mesh, 12), faceId = mesh.faces[0].faceId;
  assert.ok(preparation.bookedLogicalBytes > 0);
  preparation.guard.check('face-points', faceId, 0);
  assert.throws(() => preparation.guard.check('face-points', faceId, Number.MAX_SAFE_INTEGER), error => error instanceof NativeMeshPreparationCapacity && error instanceof NativeProbePreparationCapacity);
  assert.throws(() => preparation.guard.check('face-points', 'not-an-owner', 0), NativeProbeInvariantError);
  assert.throws(() => account.close(), NativeProbeInvariantError);
  preparation.finish(true);
  assert.equal(account.snapshot().workingLogicalBytes, 0); assert.ok(account.snapshot().retainedLogicalBytes > 0);
  assert.throws(() => preparation.guard.check('face-points', faceId, 0), NativeProbeInvariantError);
  assert.throws(() => preparation.finish(false), NativeProbeInvariantError);
  account.close(); assert.equal(account.snapshot().retainedLogicalBytes, 0);
  assert.equal(budget.snapshot().activeLeases, 0); assert.equal(budget.snapshot().reservedWork, 0);
});
