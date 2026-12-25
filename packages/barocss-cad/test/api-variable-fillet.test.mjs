import test from 'node:test';
import assert from 'node:assert/strict';
import { part, param, sketch, EdgeQuery, BarocssError } from '../dist/api/index.js';
import { CadPartError, brepMassProperties, checkBrep, evaluateCadPart, evaluateCurve, evaluateSurface, loadCadPart, massPropertiesOf, outputOf, saveCadPart } from '../dist/index.js';

// Fixed before candidate source: work/k04-variable-fillet-51a59/oracle.json.
// MMGS; the removed-volume relative comparison is the existing R10.5 1e-9 contract.
const plate = () => part('variable fillet').parameter('R', 1).parameter('E', 3).box({ w: 40, d: 30, h: 10 });
const picked = body => body.edges().along('x').where(e => e.a[1] === 0 && e.b[1] === 0 && e.a[2] === 10 && e.b[2] === 10);
const refused = (run, code, where = 'facade') => assert.throws(run, e => e instanceof BarocssError && e.code === code && e.where === where);
const removed = (r0, r1) => (1 - Math.PI / 4) * 40 * (r0 * r0 + r0 * r1 + r1 * r1) / 3;
function volume(p, r0, r1) {
  const mass = p.mass({ density: 1 }), want = removed(r0, r1), actual = 12000 - mass.volume;
  assert.ok(Math.abs(actual / want - 1) < 1e-9, `${actual} vs ${want}`);
  assert.ok(Math.abs(mass.mass - mass.volume / 1000) <= 1e-12);
  const feature = p.doc.features.at(-1), out = outputOf(evaluateCadPart(p.doc), feature.id), report = checkBrep(out.brep, { strict: true });
  assert.equal(report.valid, true, JSON.stringify(report.issues)); assert.equal(out.brep.bodies.length, 1);
  assert.equal(report.counts.shells, 1);
  return out;
}

test('public variable fillet: one straight edge stores its a/b radius direction and fixed R10.5 removed volume', () => {
  const source = plate(), before = source.doc, selected = picked(source.select()); assert.equal(selected.count, 1);
  const edge = selected.list()[0]; assert.equal(edge.names.length, 1);
  // Selected and stored endpoint direction is checked separately from the symmetric volume.
  assert.deepEqual(edge.a, [0, 0, 10]); assert.deepEqual(edge.b, [40, 0, 10]);
  const options = { radius: 1, endRadius: 3 }, optionsBefore = structuredClone(options), accepted = source.fillet(picked, options);
  const node = accepted.doc.features.at(-1); assert.equal(node.kind, 'fillet'); assert.equal(node.target, 'extrude1');
  assert.deepEqual(node.edges, edge.names); assert.equal(Object.hasOwn(node, 'radius'), false);
  assert.deepEqual(node.radii, [{ at: [0, 0, 10], radius: 1, atEnd: true }, { at: [40, 0, 10], radius: 3, atEnd: true }]);
  const evaluated = volume(accepted, 1, 3);
  assertNativeSections(evaluated, [[0, 1], [10, 1.5], [20, 2], [30, 2.5], [40, 3]], 10);
  assert.deepEqual(evaluated.filletTargets, edge.names);
  assert.ok(Object.isFrozen(evaluated.filletTargets));
  assert.deepEqual(evaluated.fillet.flatMap(report => report.edges), edge.names);
  const opposite = source.fillet(picked, { radius: 3, endRadius: 1 });
  assert.deepEqual(opposite.doc.features.at(-1).radii, [{ at: [0, 0, 10], radius: 3, atEnd: true }, { at: [40, 0, 10], radius: 1, atEnd: true }]);
  assertNativeSections(volume(opposite, 3, 1), [[0, 3], [10, 2.5], [20, 2], [30, 1.5], [40, 1]], 10);
  assert.deepEqual(source.doc, before); assert.deepEqual(options, optionsBefore);
  options.endRadius = 4; const copy = accepted.doc; copy.features.at(-1).radii[0].at[0] = 99;
  assert.deepEqual(accepted.doc.features.at(-1), node);
});

test('a linear fillet keeps each radius on its original end after a disjoint translation along the edge', () => {
  const source = plate().fillet(picked, { radius: 1, endRadius: 3 }).doc;
  for (const offset of [-80, 80]) {
    for (const reversed of [false, true]) {
      const doc = structuredClone(source);
      const sketch = doc.features[0], fillet = doc.features.at(-1);
      if (reversed) {
        const [a, b] = fillet.radii;
        [a.at, b.at] = [b.at, a.at];
      }
      sketch.min[0] += offset;
      sketch.max[0] += offset;
      const output = outputOf(evaluateCadPart(doc), fillet.id);
      assert.deepEqual(output.filletTargets, fillet.edges);
      assertFractionalVolume(output, 12000, removed(1, 3));
      assertNativeSections(output, [[offset, reversed ? 3 : 1], [offset + 40, reversed ? 1 : 3]], 10);
    }
  }
});

test('public variable fillet: end radius binding, parameter edits and codec preserve exact stored endpoint refs', () => {
  const source = plate(), before = source.doc, options = { radius: 1, endRadius: param('E') }, optionsBefore = structuredClone(options);
  const accepted = source.fillet(picked, options), doc = accepted.doc, stored = doc.features.at(-1);
  assert.deepEqual(stored.radii, [{ at: [0, 0, 10], radius: 1, atEnd: true }, { at: [40, 0, 10], radius: { parameter: 'E' }, atEnd: true }]);
  volume(accepted, 1, 3);
  const changed = accepted.withParameters({ E: 4 }); volume(changed, 1, 4);
  assert.deepEqual(changed.doc.features, doc.features); assert.equal(changed.parameters().E, 4);
  // Stored Dim edits bypass initial authoring admission: retain the endpoint binding even at equal/near-equal values.
  for (const endRadius of [1, 1 + 5e-10]) {
    const edited = accepted.withParameters({ E: endRadius });
    assert.equal(edited.parameters().E, endRadius); assert.deepEqual(edited.doc.features, doc.features);
    assert.deepEqual(edited.doc.features.at(-1).radii, [{ at: [0, 0, 10], radius: 1, atEnd: true }, { at: [40, 0, 10], radius: { parameter: 'E' }, atEnd: true }]);
    volume(edited, 1, endRadius);
  }

  const snapshot = evaluateCadPart(doc), text = saveCadPart(snapshot), loaded = loadCadPart(text);
  assert.deepEqual(loaded.document, snapshot.document);
  assert.deepEqual(outputOf(loaded, stored.id).brep, outputOf(snapshot, stored.id).brep);
  const reopened = part('reopened variable fillet', loaded.document); volume(reopened, 1, 3); volume(reopened.withParameters({ E: 4 }), 1, 4);
  const massBefore = accepted.mass({ density: 1 });
  refused(() => accepted.withParameters({ E: 0 }), 'PARAMETER', 'evaluate');
  assert.deepEqual(accepted.doc, doc); assert.deepEqual(accepted.mass({ density: 1 }), massBefore);
  assert.deepEqual(source.doc, before); assert.deepEqual(options, optionsBefore);
});

test('public variable fillet: equal numeric radii retain constant behavior and invalid options or selections refuse atomically', () => {
  const source = plate(), before = source.doc, constant = source.fillet(picked, { radius: 1 });
  const equal = source.fillet(picked, { radius: 1, endRadius: 1 }); assert.deepEqual(equal.doc, constant.doc);
  assert.deepEqual(equal.mass({ density: 1 }), constant.mass({ density: 1 }));
  const boundConstant = source.fillet(picked, { radius: param('R') });
  assert.deepEqual(boundConstant.doc.features.at(-1).radius, { parameter: 'R' });
  for (const endRadius of [0, -1, NaN, Infinity, 0.05, 1 + 5e-10]) {
    const options = { radius: 1, endRadius }, saved = structuredClone(options);
    refused(() => source.fillet(picked, options), 'VALUE'); assert.deepEqual(options, saved);
  }
  refused(() => source.fillet(picked, { radius: 0.05, endRadius: 3 }), 'VALUE');
  refused(() => source.fillet(picked, { radius: param('R'), endRadius: 3 }), 'PARAMETER_UNBINDABLE');
  refused(() => source.withParameters({ E: 1 }).fillet(picked, { radius: 1, endRadius: param('E') }), 'PARAMETER_UNBINDABLE');
  refused(() => source.fillet(b => b.edges().along('x'), { radius: 1, endRadius: 3 }), 'SELECTION_ONE');
  refused(() => source.fillet(b => b.edges().where(() => false), { radius: 1, endRadius: 3 }), 'SELECTION_EMPTY');
  const curved = part('curved selection').cylinder({ r: 8, h: 10 }), curvedBefore = curved.doc;
  refused(() => curved.fillet(b => b.edges().curved().first(), { radius: 1, endRadius: 3 }), 'VALUE'); assert.deepEqual(curved.doc, curvedBefore);
  // Two actual bodies are distinct from several edges on one body. Explicit focus changes only that body.
  const pair = source.box({ w: 40, d: 30, h: 10, x: 60 }), pairBefore = pair.doc; assert.equal(pair.bodies().length, 2);
  refused(() => pair.fillet(picked, { radius: 1, endRadius: 3 }), 'BODY_AMBIGUOUS');
  const focused = pair.body('extrude1').fillet(picked, { radius: 1, endRadius: 3 });
  assert.equal(focused.doc.features.at(-1).target, 'extrude1');
  assert.deepEqual(focused.body('extrude2').mass({ density: 1 }), pair.body('extrude2').mass({ density: 1 }));
  assert.deepEqual(pair.doc, pairBefore); assert.deepEqual(source.doc, before);
});

test('public variable fillet: one native quarter rim preserves endpoint order and the end binding', () => {
  const sector = (tip = [0, 8]) => sketch().moveTo([0, 0]).lineTo([8, 0]).arcTo(tip, { center: [0, 0] }).close();
  const rim = b => b.edges().curved().where(e => e.a[2] === 10 && e.b[2] === 10);
  const source = part('sector').extrude(sector(), { h: 10 }).parameter('End', 1.2), before = source.doc;
  const [edge] = rim(source.select()).list();
  const made = source.fillet(rim, { radius: 0.6, endRadius: param('End') });
  const feature = made.doc.features.at(-1);
  assert.deepEqual(feature.edges, edge.names);
  assert.deepEqual(feature.radii, [
    { at: edge.a, radius: 0.6, atEnd: true }, { at: edge.b, radius: { parameter: 'End' }, atEnd: true },
  ]);
  for (const [radius, expected] of [[1.2, 500.4505310301965], [1.5, 499.60278298167606]]) {
    const edited = made.withParameters({ End: radius });
    assert.ok(Math.abs(edited.mass({ density: 1 }).volume - expected) < 2e-6);
    assert.deepEqual(edited.doc.features.at(-1), feature);
  }
  assert.deepEqual(source.fillet(rim, { radius: 0.6, endRadius: 0.6 }).doc, source.fillet(rim, { radius: 0.6 }).doc);
  const nonQuarter = part('60 degree sector').extrude(sector([4, 4 * Math.sqrt(3)]), { h: 10 });
  refused(() => nonQuarter.fillet(rim, { radius: 0.6, endRadius: 1.2 }), 'VALUE');
  refused(() => source.fillet(() => new EdgeQuery([{ ...edge, a: edge.b, b: edge.a }]), { radius: 0.6, endRadius: 1.2 }), 'VALUE');
  assert.deepEqual(source.doc, before);
});

function fractionalFillet() {
  const source = plate(), doc = source.doc;
  const [{ names }] = picked(source.select()).list();
  return { doc, feature: { id: 'f', kind: 'fillet', target: 'extrude1', edges: names, radii: [
    { at: [0, 0, 10], radius: 1.25, atEnd: true },
    { at: [10, 0, 10], radius: 3, fraction: 0.25 },
    { at: [25, 0, 10], radius: 1, fraction: 0.625 },
    { at: [40, 0, 10], radius: 2.5, atEnd: true },
  ] } };
}

function assertFractionalVolume(output, base, removedVolume) {
  const check = checkBrep(output.brep, { strict: true });
  assert.equal(check.valid, true, JSON.stringify(check.issues));
  assert.equal(check.counts.bodies, 1);
  assert.equal(check.counts.shells, 1);
  const removed = base - massPropertiesOf(output).volume;
  assert.ok(Math.abs(removed / removedVolume - 1) < 1e-9, `${removed} vs ${removedVolume}`);
}

function assertNativeSections(output, samples, height) {
  const surfaces = output.brep.faces.filter(face => face.name?.startsWith(`${output.feature}.face`)).map(face => face.surface);
  for (const [x, radius] of samples) {
    let seen = 0;
    for (const surface of surfaces) {
      assert.equal(surface.kind, 'surface');
      const u0 = surface.knotsU[surface.degreeU], u1 = surface.knotsU[surface.controlPoints.length], um = (u0 + u1) / 2;
      const v0 = surface.knotsV[surface.degreeV], v1 = surface.knotsV[surface.controlPoints[0].length];
      const x0 = evaluateSurface(surface, um, v0)[0], x1 = evaluateSurface(surface, um, v1)[0];
      if (x < Math.min(x0, x1) - 1e-9 || x > Math.max(x0, x1) + 1e-9) continue;
      seen++;
      let lo = v0, hi = v1;
      for (let i = 0; i < 60; i++) {
        const mid = (lo + hi) / 2;
        if ((evaluateSurface(surface, um, mid)[0] < x) === (x0 < x1)) lo = mid;
        else hi = mid;
      }
      const points = [u0, um, u1].map(u => evaluateSurface(surface, u, (lo + hi) / 2)).sort((a, b) => a[1] - b[1]);
      const diag = radius * (1 - 1 / Math.sqrt(2));
      const expected = [[x, 0, height - radius], [x, diag, height - diag], [x, radius, height]];
      for (const [i, point] of points.entries()) {
        const residual = Math.hypot(...point.map((value, axis) => value - expected[i][axis]));
        assert.ok(residual <= 1e-6, `X=${x} radius=${radius}: ${JSON.stringify(point)} vs ${expected[i]}`);
      }
    }
    assert.ok(seen > 0, `No native fillet section at X=${x}`);
  }
}

test('fractional kernel fillet: two stations give the native peak and trough while retaining the authored direction', () => {
  const { doc, feature } = fractionalFillet();
  const circularArea = 1 - Math.PI / 4;
  const removal = circularArea * 27731 / 168;
  // Independently expanded Hermite cubics have local midspan values 75/32, 2 and 25/16.
  const samples = [[0, 1.25], [5, 75 / 32], [10, 3], [17.5, 2], [25, 1], [32.5, 25 / 16], [40, 2.5]];
  const snapshot = evaluateCadPart({ ...doc, features: [...doc.features, feature] });
  const output = outputOf(snapshot, feature.id);
  assert.deepEqual(output.filletTargets, feature.edges);
  assertFractionalVolume(output, 12000, removal);
  assertNativeSections(output, samples, 10);

  const opposite = structuredClone(feature);
  for (const station of opposite.radii) station.at[0] = 40 - station.at[0];
  const reversed = outputOf(evaluateCadPart({ ...doc, features: [...doc.features, opposite] }), feature.id);
  assertFractionalVolume(reversed, 12000, removal);
  assertNativeSections(reversed, samples.map(([x, radius]) => [40 - x, radius]), 10);

  const loaded = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(loaded.document, snapshot.document);
  assert.deepEqual(outputOf(loaded, feature.id).brep, output.brep);
});

test('fractional kernel fillet: station edits follow a resized edge and the three-record mode remains valid', () => {
  const { doc, feature } = fractionalFillet();
  const updated = structuredClone(feature);
  updated.radii[2].fraction = 0.7;
  updated.radii[2].radius = 1.5;
  const circularArea = 1 - Math.PI / 4;
  const editedRemoval = circularArea * 32939 / 168;
  const edited = outputOf(evaluateCadPart({ ...doc, features: [...doc.features, updated] }), feature.id);
  assertFractionalVolume(edited, 12000, editedRemoval);
  assertNativeSections(edited, [[10, 3], [28, 1.5]], 10);

  const resized = structuredClone(doc);
  const [sketch, extrusion] = resized.features;
  sketch.max[0] = 60;
  extrusion.height = 12;
  resized.features.push(updated);
  const output = outputOf(evaluateCadPart(resized), feature.id);
  assertFractionalVolume(output, 21600, 1.5 * editedRemoval);
  assertNativeSections(output, [[15, 3], [42, 1.5]], 12);

  const previous = { ...feature, radii: [
    { ...feature.radii[0], radius: 1 },
    { ...feature.radii[1], radius: 2 },
    { ...feature.radii[3], radius: 4 },
  ] };
  const legacy = outputOf(evaluateCadPart({ ...doc, features: [...doc.features, previous] }), feature.id);
  assertFractionalVolume(legacy, 12000, circularArea * 8393 / 27);
  assertNativeSections(legacy, [[0, 1], [10, 2], [40, 4]], 10);
});

test('fractional kernel fillet: malformed records and changed edge direction fail without modifying the source', () => {
  const { doc, feature } = fractionalFillet();
  for (const [mutate, code, message] of [
    [f => { f.radii[1].fraction = 0; }, 'INPUT', /strictly between/],
    [f => { f.radii[2].fraction = 1; }, 'INPUT', /strictly between/],
    [f => { f.radii[1].fraction = Infinity; }, 'INPUT', /strictly between/],
    [f => { f.radii[2].fraction = 0.25; }, 'INPUT', /increase/],
    [f => { f.radii[2].fraction = 0.25 + 5e-10; }, 'INPUT', /increase/],
    [f => { [f.radii[1], f.radii[2]] = [f.radii[2], f.radii[1]]; }, 'INPUT', /increase/],
    [f => { delete f.radii[2].fraction; }, 'SELECTION', /each interior/],
    [f => { f.radii.splice(3, 0, { at: [30, 0, 10], radius: 1.75, fraction: 0.75 }); }, 'SELECTION', /one straight edge/],
    [f => { f.radii[3].at = [0, 30, 10]; }, 'SELECTION', /direction changed/],
  ]) {
    const candidate = structuredClone(feature);
    mutate(candidate);
    const input = { ...doc, features: [...doc.features, candidate] }, before = structuredClone(input);
    assert.throws(() => evaluateCadPart(input), error => error instanceof CadPartError && error.code === code && message.test(error.message));
    assert.deepEqual(input, before);
  }

  const step = [...doc.features,
    { id: 'step', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 15] },
    { id: 'upper', kind: 'extrude', sketch: 'step', height: 10, from: 10 },
    { id: 'union', kind: 'union', target: 'extrude1', tool: 'upper' },
  ];
  const body = outputOf(evaluateCadPart({ ...doc, features: step }), 'union').brep;
  const concave = body.edges.find(edge => edge.curve.degree === 1 && edge.curve.controlPoints.every(point => point[1] === 15 && point[2] === 10));
  assert.ok(concave);
  const cutter = { ...feature, target: 'union', edges: [concave.name] };
  assert.throws(() => evaluateCadPart({ ...doc, features: [...step, cutter] }), error => error instanceof CadPartError && error.code === 'SELECTION' && /need a convex edge/.test(error.message));
});

test('fractional kernel fillet: both inclined ends trim the drafted top rim at 8 and 12 degrees', () => {
  const { doc, feature } = fractionalFillet();
  for (const [draft, expectedVolume] of [[8, 11018.889660840565], [12, 10553.214670395955]]) {
    const theta = draft * Math.PI / 180, slope = Math.tan(theta), inset = 10 * slope, span = 40 - 2 * inset;
    const setback = Math.tan((Math.PI / 2 - theta) / 2);
    const [sketch, extrusion] = doc.features;
    const rim = { ...feature, radii: feature.radii.map(({ at, ...control }) => ({ ...control, at: [inset + at[0] / 40 * span, inset, 10] })) };
    const output = outputOf(evaluateCadPart({ ...doc, features: [sketch, { ...extrusion, draft }, rim] }), rim.id);
    const { brep } = output;
    const check = checkBrep(brep, { strict: true });
    assert.equal(check.valid, true, check.issues.join('\n'));
    assert.equal(check.counts.bodies, 1);
    assert.equal(check.counts.shells, 1);
    // The volume reference integrates the circular corner along X and includes the wedges beyond the cap endpoints.
    const volume = massPropertiesOf(output).volume;
    assert.ok(Math.abs(volume - expectedVolume) < 1e-6, `${draft}°: ${volume} vs ${expectedVolume} mm³`);

    for (const [side, planeX, endpoint, endRadius, endRate] of [
      ['side1', z => 40 - slope * z, 40 - inset, 2.5, 1.5 / (0.375 * span)],
      ['side3', z => slope * z, inset, 1.25, 1.75 / (0.25 * span)],
    ]) {
      const trims = brep.edges.filter(edge => edge.name?.startsWith(`${extrusion.id}.${side}|f.face`));
      assert.ok(trims.length > 0, `${draft}° ${side}: missing native end trim`);
      let cap = false, wall = false;
      for (const { curve } of trims) {
        const start = curve.knots[curve.degree], end = curve.knots[curve.controlPoints.length];
        for (const fraction of [0, 0.2, 0.5, 0.8, 1]) {
          const [x, y, z] = evaluateCurve(curve, start + (end - start) * fraction);
          const radius = endRadius + endRate * (x - endpoint);
          const radial = Math.hypot(y - inset - radius * setback, z - 10 + radius);
          assert.ok(Math.abs(x - planeX(z)) < 1e-5, `${draft}° ${side}: trim leaves its plane`);
          assert.ok(Math.abs(radial - radius) < 1e-5, `${draft}° ${side}: trim leaves its rolling circle`);
          cap ||= Math.abs(z - 10) < 1e-6 && Math.abs(y - inset - endRadius * setback) < 1e-6;
          wall ||= Math.abs(y - slope * z) < 1e-6 && Math.abs(z - 10 + radius * (1 - Math.sin(theta))) < 1e-6;
        }
      }
      assert.ok(cap && wall, `${draft}° ${side}: trim must meet both support contacts`);
    }
  }
});

test('#5302: equal-radius cylinder intersection (±30 deg & 90 deg Steinmetz Saddle) supports constant & variable fillets without false TANGENT_FACES refusal', () => {
  const skB = { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [-40, -45], max: [40, 45] };
  const bx = { id: 'bx', kind: 'extrude', sketch: 'skB', height: 50 };
  const skC = { id: 'skC', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 };
  const c1raw = { id: 'c1raw', kind: 'extrude', sketch: 'skC', height: 90, from: -45 };
  const c2raw = { id: 'c2raw', kind: 'extrude', sketch: 'skC', height: 90, from: -45 };
  const c1r = { id: 'c1r', kind: 'rotate', target: 'c1raw', axis: 'y', angle: 30 };
  const c2r = { id: 'c2r', kind: 'rotate', target: 'c2raw', axis: 'y', angle: -30 };
  const c1 = { id: 'c1', kind: 'translate', target: 'c1r', offset: [0, 0, 25] };
  const c2 = { id: 'c2', kind: 'translate', target: 'c2r', offset: [0, 0, 25] };
  const d1 = { id: 'd1', kind: 'difference', target: 'bx', tool: 'c1' };
  const d2 = { id: 'd2', kind: 'difference', target: 'd1', tool: 'c2' };
  const base = [skB, bx, skC, c1raw, c2raw, c1r, c2r, c1, c2, d1, d2];

  const baseSnap = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: base });
  const baseVol = brepMassProperties(outputOf(baseSnap, 'd2').brep, 1).volume;
  assert.ok(Math.abs(baseVol - 318404.3) < 1.0, `expected Steinmetz base volume ~318404.3, got ${baseVol}`);

  const r1Snap = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...base, { id: 'fil1', kind: 'fillet', target: 'd2', edges: ['c1raw.side0#1|c2raw.side0#1#1'], radius: 1 }],
  });
  const b1 = outputOf(r1Snap, 'fil1').brep;
  assert.equal(checkBrep(b1, { strict: true }).valid, true);
  const dV1 = baseVol - brepMassProperties(b1, 1).volume;
  assert.ok(dV1 > 0.5 && dV1 < 2.0, `expected positive removed volume for R=1, got ${dV1}`);

  const r2Snap = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...base, { id: 'fil2', kind: 'fillet', target: 'd2', edges: ['c1raw.side0#1|c2raw.side0#1#1'], radius: 2 }],
  });
  const b2 = outputOf(r2Snap, 'fil2').brep;
  assert.equal(checkBrep(b2, { strict: true }).valid, true);
  const dV2 = baseVol - brepMassProperties(b2, 1).volume;
  assert.ok(Math.abs(dV2 / dV1 - 4.0) < 0.25, `expected quadratic R^2 scaling (~4x), got ${(dV2 / dV1).toFixed(3)}`);

  const xMid = -12 / Math.cos(Math.PI / 6);
  const varSnap = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...base, {
      id: 'filV', kind: 'fillet', target: 'd2',
      edges: ['c1raw.side0#1|c2raw.side0#1#1'],
      radii: [
        { at: [0, -12, 25], radius: 0.8 },
        { at: [xMid, 0, 25], radius: 2.0 },
        { at: [0, 12, 25], radius: 0.8 },
      ],
    }],
  });
  const bVar = outputOf(varSnap, 'filV').brep;
  assert.equal(checkBrep(bVar, { strict: true }).valid, true);
  const dVVar = baseVol - brepMassProperties(bVar, 1).volume;
  assert.ok(dVVar > dV1 && dVVar < dV2, `expected variable fillet delta ${dVVar} between R=1 (${dV1}) and R=2 (${dV2})`);

  const c90r1 = { id: 'c90r1', kind: 'rotate', target: 'c1raw', axis: 'y', angle: 45 };
  const c90r2 = { id: 'c90r2', kind: 'rotate', target: 'c2raw', axis: 'y', angle: -45 };
  const c90t1 = { id: 'c90t1', kind: 'translate', target: 'c90r1', offset: [0, 0, 25] };
  const c90t2 = { id: 'c90t2', kind: 'translate', target: 'c90r2', offset: [0, 0, 25] };
  const d90_1 = { id: 'd90_1', kind: 'difference', target: 'bx', tool: 'c90t1' };
  const d90_2 = { id: 'd90_2', kind: 'difference', target: 'd90_1', tool: 'c90t2' };
  const base90 = [skB, bx, skC, c1raw, c2raw, c90r1, c90r2, c90t1, c90t2, d90_1, d90_2];
  const snap90 = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: base90 });
  const vol90 = brepMassProperties(outputOf(snap90, 'd90_2').brep, 1).volume;
  const edge90 = outputOf(snap90, 'd90_2').brep.edges.find(e => e.name?.includes('c1raw') && e.name?.includes('c2raw'));
  assert.ok(edge90, 'expected 90-deg Steinmetz saddle edge');
  const fil90Snap = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [...base90, { id: 'fil90', kind: 'fillet', target: 'd90_2', edges: [edge90.name], radius: 1.5 }],
  });
  const b90 = outputOf(fil90Snap, 'fil90').brep;
  assert.equal(checkBrep(b90, { strict: true }).valid, true);
  assert.ok(vol90 - brepMassProperties(b90, 1).volume > 3.0);
});

test('#5441: equal-radius ±30 deg Steinmetz Saddle supports constant-radius R1 & R2 fillets across 2-, 3-, and 4-edge equatorial selections without R10.3b or planar setback refusal', () => {
  const skB = { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [-40, -45], max: [40, 45] };
  const bx = { id: 'bx', kind: 'extrude', sketch: 'skB', height: 50 };
  const skC = { id: 'skC', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 };
  const c1raw = { id: 'c1raw', kind: 'extrude', sketch: 'skC', height: 90, from: -45 };
  const c2raw = { id: 'c2raw', kind: 'extrude', sketch: 'skC', height: 90, from: -45 };
  const c1r = { id: 'c1r', kind: 'rotate', target: 'c1raw', axis: 'y', angle: 30 };
  const c2r = { id: 'c2r', kind: 'rotate', target: 'c2raw', axis: 'y', angle: -30 };
  const c1 = { id: 'c1', kind: 'translate', target: 'c1r', offset: [0, 0, 25] };
  const c2 = { id: 'c2', kind: 'translate', target: 'c2r', offset: [0, 0, 25] };
  const d1 = { id: 'd1', kind: 'difference', target: 'bx', tool: 'c1' };
  const d2 = { id: 'd2', kind: 'difference', target: 'd1', tool: 'c2' };
  const base = [skB, bx, skC, c1raw, c2raw, c1r, c2r, c1, c2, d1, d2];
  const baseVol = brepMassProperties(outputOf(evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: base }), 'd2').brep, 1).volume;

  const selections = [
    ['single #2 seam-crossing arc', ['c1raw.side0#2|c2raw.side0#2#2'], [0.7, 1.0], [3.0, 3.8]],
    ['2 opposite arcs at equatorial vertex', ['c1raw.side0#3|c2raw.side0#1#1', 'c1raw.side0#1|c2raw.side0#3#1'], [5.5, 7.0], [14.0, 18.0]],
    ['4 equatorial saddle arcs', ['c1raw.side0#3|c2raw.side0#1#1', 'c1raw.side0#1|c2raw.side0#1#2', 'c1raw.side0#1|c2raw.side0#3#1', 'c1raw.side0#3|c2raw.side0#3#1'], [7.0, 9.0], [20.0, 26.0]],
  ];

  for (const [label, edges, [lo1, hi1], [lo2, hi2]] of selections) {
    const s1 = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [...base, { id: 'f1', kind: 'fillet', target: 'd2', edges, radius: 1 }] });
    const b1 = outputOf(s1, 'f1').brep;
    assert.equal(checkBrep(b1, { strict: true }).valid, true, `${label} R=1 strict B-Rep`);
    const dV1 = baseVol - brepMassProperties(b1, 1).volume;
    assert.ok(dV1 >= lo1 && dV1 <= hi1, `${label} R=1 dV=${dV1.toFixed(3)} not in [${lo1}, ${hi1}]`);

    const s2 = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [...base, { id: 'f2', kind: 'fillet', target: 'd2', edges, radius: 2 }] });
    const b2 = outputOf(s2, 'f2').brep;
    assert.equal(checkBrep(b2, { strict: true }).valid, true, `${label} R=2 strict B-Rep`);
    const dV2 = baseVol - brepMassProperties(b2, 1).volume;
    assert.ok(dV2 >= lo2 && dV2 <= hi2, `${label} R=2 dV=${dV2.toFixed(3)} not in [${lo2}, ${hi2}]`);
    assert.ok(dV2 > dV1 * 2.2, `${label}: expected R=2 removed volume (${dV2.toFixed(3)}) > 2.2x R=1 (${dV1.toFixed(3)})`);
  }
});
