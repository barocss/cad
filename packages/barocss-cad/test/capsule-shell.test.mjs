import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart, exportStep, importStep, massPropertiesOf, projectBrepHiddenLines, transformBrep } from '../dist/index.js';
import { createSphericalSeamBinder } from '../dist/brep/brep-hidden-spherical-seams.js';

const sketch = { id: 'n0', kind: 'sketch', profile: 'loop', segments: [
  { kind: 'arc', start: [0, -10], center: [0, 0], direction: 'ccw' },
  { kind: 'line', start: [10, 0] },
  { kind: 'arc', start: [10, 40], center: [0, 40], direction: 'ccw' },
  { kind: 'line', start: [0, 50] },
] };
const revolve = { id: 'n1', kind: 'revolve', sketch: 'n0', axis: { origin: [0, 0], direction: 'y' }, angle: 360 };
const shell = (thickness, open = ['n1.side2']) => ({ id: 'sh', kind: 'shell', target: 'n1', thickness, open });
const evaluate = (...features) => evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features }).outputs[0];
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`);

const importedClosedCapsule = () => importStep(exportStep(evaluate(sketch, revolve, shell(2, [])).brep));
const capsuleTop = { toward: [0, 0, 1], up: [0, 1, 0] };
const capsuleFront = { toward: [0, -1, 0], up: [0, 0, 1] };
const capOutline = (projection, side) => projection.edges.find(edge => edge.name === `n1.side${side}#2~sil0`);

test('the STEP capsule has continuous TOP silhouettes and keeps its cavity hidden', () => {
  const body = importedClosedCapsule(), frozen = structuredClone(body);
  assert.ok(checkBrep(body, { strict: true }).valid);
  for (const segmentsPerQuarter of [8, 12, 16]) {
    const top = projectBrepHiddenLines([body], capsuleTop, { segmentsPerQuarter });
    for (const [side, centre, sign] of [[0, 0, -1], [2, 40, 1]]) {
      const edge = capOutline(top, side);
      assert.ok(edge);
      assert.equal(edge.pieces.length, 1);
      const [piece] = edge.pieces;
      assert.equal(piece.visible, true);
      assert.equal(piece.curve.kind, 'polyline');
      assert.equal(piece.curve.points.length, 2 * segmentsPerQuarter + 1);
      assert.ok(piece.curve.points.some(([x, y]) => Math.abs(x) < 1e-9 && Math.abs(y - centre - sign * 10) < 1e-9));
      for (const [x, y] of piece.curve.points) close(Math.hypot(x, y - centre), 10);
    }
    const voids = top.edges.filter(edge => edge.name.startsWith('sh.in0.') && edge.pieces.length);
    assert.ok(voids.length >= 4);
    assert.ok(voids.every(edge => edge.pieces.every(piece => !piece.visible)));
  }
  assert.deepEqual(body, frozen);
});

test('real foreground geometry still hides the STEP capsule pole', () => {
  const body = importedClosedCapsule();
  const block = evaluate({ id: 'blockSketch', kind: 'sketch', profile: 'rectangle', min: [-2, -11], max: [2, -9] },
    { id: 'block', kind: 'extrude', sketch: 'blockSketch', height: 2 }).brep;
  const behind = transformBrep(block, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, -20] });
  const top = bodies => projectBrepHiddenLines(bodies, capsuleTop);
  const baseline = capOutline(top([body]), 0);
  assert.deepEqual(capOutline(top([body, behind]), 0), baseline);
  for (const bodies of [[body, block], [block, body]]) {
    const outline = capOutline(top(bodies), 0);
    const hidden = outline.pieces.find(piece => !piece.visible);
    assert.equal(hidden.curve.kind, 'polyline');
    assert.ok(hidden.curve.points.some(([x, y]) => Math.abs(x) < 1e-9 && Math.abs(y + 10) < 1e-9));
    assert.equal(outline.pieces.filter(piece => piece.visible).length, 2);
    assert.deepEqual(capOutline(top(bodies), 2), capOutline(top([body]), 2));
  }
});

test('spherical visibility declines an altered carrier, an unbound trim or an oblique view', () => {
  const body = importedClosedCapsule();
  const a = body.faces.find(face => face.name === 'n1.side0#1'), b = body.faces.find(face => face.name === 'n1.side0#2');
  const edge = body.edges.find(edge => edge.name === 'n1.side0#1|n1.side0#2#1');
  const bind = createSphericalSeamBinder(body, capsuleTop.toward).meridian;
  assert.ok(bind(edge, a, b));
  const edited = structuredClone(body);
  const changed = edited.faces.find(face => face.id === a.id);
  changed.surface.controlPoints[1][1][0] += 1e-4;
  assert.equal(createSphericalSeamBinder(edited, capsuleTop.toward).meridian(edge, changed, edited.faces.find(face => face.id === b.id)), undefined);
  const broken = structuredClone(body);
  broken.coedges.find(use => use.edge === edge.id).twin = null;
  assert.equal(createSphericalSeamBinder(broken, capsuleTop.toward).meridian(broken.edges.find(item => item.id === edge.id),
    broken.faces.find(face => face.id === a.id), broken.faces.find(face => face.id === b.id)), undefined);
  assert.equal(createSphericalSeamBinder(body, [1, 0, 0]).meridian(edge, a, b), undefined);
});

test('the imported capsule has one exact external circle in each axial view', () => {
  const body = importedClosedCapsule(), frozen = structuredClone(body);
  for (const [toward, y] of [[[0, -1, 0], 0], [[0, 1, 0], 40]]) {
    const projection = projectBrepHiddenLines([body], { toward, up: [0, 0, 1] });
    const visible = projection.edges.flatMap(edge => edge.pieces.filter(piece => piece.visible && piece.ink !== false));
    assert.equal(projection.edges.length, 2);
    assert.equal(visible.length, 2);
    for (const edge of projection.edges) {
      assert.equal(edge.kind, 'silhouette');
      close(edge.circle.center[1], y);
      close(edge.circle.radius, 10);
      close(edge.circle.sweep, Math.PI);
    }
    for (const { curve } of visible) {
      assert.equal(curve.kind, 'arc');
      for (const value of curve.center) close(value, 0);
      close(Math.hypot(...curve.u), 10);
      close(Math.hypot(...curve.v), 10);
      close(curve.t1 - curve.t0, Math.PI);
    }
    for (const value of projection.min) close(value, -10);
    for (const value of projection.max) close(value, 10);
  }
  assert.deepEqual(body, frozen);
});

test('an axial capsule rim keeps the real front occlusion and rejects a modified continuation', () => {
  const body = importedClosedCapsule();
  const box = evaluate({ id: 'blockSketch', kind: 'sketch', profile: 'rectangle', min: [8, -20], max: [12, -19] },
    { id: 'block', kind: 'extrude', sketch: 'blockSketch', height: 4 }).brep;
  const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const front = transformBrep(box, { matrix: identity, offset: [0, 0, -2] });
  const back = transformBrep(box, { matrix: identity, offset: [0, 80, -2] });
  const rims = bodies => projectBrepHiddenLines(bodies, capsuleFront).edges.filter(edge => edge.circle?.radius > 9);
  assert.deepEqual(rims([body, back]), rims([body]));
  for (const bodies of [[body, front], [front, body]]) {
    const ranges = rims(bodies).flatMap(edge => edge.pieces).map(({ curve, visible }) => {
      assert.equal(curve.kind, 'arc');
      return { length: curve.t1 - curve.t0, visible };
    });
    const hidden = ranges.filter(range => !range.visible).reduce((sum, range) => sum + range.length, 0);
    assert.ok(Math.abs(hidden - 2 * Math.asin(.2)) < 5e-4, `hidden angular range: ${hidden}`);
    close(ranges.reduce((sum, range) => sum + range.length, 0), 2 * Math.PI);
  }
  const edited = structuredClone(body);
  const sphere = edited.faces.find(face => face.name === 'n1.side0#1');
  const cylinder = edited.faces.find(face => face.name === 'n1.side1#1');
  const edge = edited.edges.find(edge => edge.name === 'n1.side0#1|n1.side1#1');
  const bind = createSphericalSeamBinder(edited, capsuleFront.toward).axialRim;
  assert.ok(bind(edge, sphere, cylinder));
  cylinder.surface.controlPoints[1][0][0] += 1e-4;
  assert.equal(bind(edge, sphere, cylinder), undefined);
});

for (const [opened, kept] of [['side2', 'side0'], ['side0', 'side2']]) {
  test(`an exact capsule opened at ${opened} retains the original barrel and the other hemisphere`, () => {
    const source = evaluate(sketch, revolve);
    const frozen = structuredClone(source.brep);
    for (const thickness of [1, 1.2, 2]) {
      const result = evaluate(sketch, revolve, shell(thickness, [`n1.${opened}`])), { brep } = result;
      const report = checkBrep(brep, { strict: true, pcurveSamples: 13 });
      assert.ok(report.valid, report.issues.join('\n'));
      assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 10, loops: 10, coedges: 36, edges: 18, vertices: 10 });
      assert.equal(report.topology[0].genus, 0);
      const retainedName = name => name.startsWith('n1.side1#') || name.startsWith(`n1.${kept}#`);
      const retainedFaces = solid => Object.fromEntries(solid.faces.filter(face => retainedName(face.name))
        .map(face => {
          const { id, ...surface } = face.surface;
          assert.ok(id);
          return [face.name, surface];
        }));
      assert.deepEqual(retainedFaces(brep), retainedFaces(frozen));
      assert.deepEqual(brep.source, { family: 'shell', id: 'sh' });
      const sameNames = new Set(brep.edges.map(edge => edge.name));
      const retainedEdges = frozen.edges.filter(edge => edge.name.split('|').every(retainedName));
      assert.ok(retainedEdges.length > 0);
      for (const edge of retainedEdges) {
        assert.ok(sameNames.has(edge.name), edge.name);
        const retained = brep.edges.find(item => item.name === edge.name);
        assert.deepEqual(retained.curve.controlPoints, edge.curve.controlPoints);
      }
      const radius = 10 - thickness;
      const expectedVolume = Math.PI * (40 * (100 - radius ** 2) + 2 * (1000 - radius ** 3) / 3);
      const upperOpeningY = Math.PI * (800 * (100 - radius ** 2) - (10000 - radius ** 4) / 4) / expectedVolume;
      const expectedY = opened === 'side0' ? 40 - upperOpeningY : upperOpeningY;
      const closedForm = massPropertiesOf(result, 1);
      assert.equal(closedForm.method, 'closed-form');
      for (const mass of [closedForm, brepMassProperties(brep, 1)]) {
        close(mass.volume, expectedVolume);
        close(mass.centroid[0], 0);
        close(mass.centroid[1], expectedY);
        close(mass.centroid[2], 0);
      }
    }
    assert.deepEqual(source.brep, frozen);
  });
}

test('the lower opening follows tagged, cycled and reversed capsule meridians', () => {
  const tagged = { ...sketch, sideTags: { outer: ['lower', 'barrel', 'upper', 'axis'] } };
  const rotated = list => [...list.slice(1), list[0]];
  const reversed = tagged.segments.map((segment, i) => ({
    ...segment, start: tagged.segments[(i + 1) % tagged.segments.length].start,
    ...(segment.kind === 'arc' ? { direction: 'cw' } : {}),
  })).reverse();
  const variants = [
    tagged,
    { ...tagged, segments: rotated(tagged.segments), sideTags: { outer: rotated(tagged.sideTags.outer) } },
    { ...tagged, segments: reversed, sideTags: { outer: [...tagged.sideTags.outer].reverse() } },
  ];
  for (const variant of variants) {
    const result = evaluate(variant, revolve, shell(1, ['n1.side[lower]']));
    const report = checkBrep(result.brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    const outerNames = result.brep.faces.map(face => face.name).filter(name => name.startsWith('n1.')).sort();
    assert.deepEqual(outerNames, ['n1.side[barrel]#1', 'n1.side[barrel]#2', 'n1.side[upper]#1', 'n1.side[upper]#2']);
    close(massPropertiesOf(result, 1).centroid[1], 24.755226789510985);
  }
});

test('an open capsule refuses an axis collapse or a partial native chart selection', () => {
  for (const opening of ['n1.side0', 'n1.side2']) {
    assert.throws(() => evaluate(sketch, revolve, shell(10, [opening])), error => error.code === 'PARAMETER');
    assert.throws(() => evaluate(sketch, revolve, shell(1, [opening + '#1'])), error => error.code === 'CAPABILITY');
  }
  assert.throws(() => evaluate(sketch, { ...revolve, angle: 180 }, shell(1)), error => error.code === 'CAPABILITY' && /full turn/.test(error.message));
  const distinctArc = { ...sketch, segments: [{ ...sketch.segments[0], center: [1, -1] }, ...sketch.segments.slice(1)] };
  assert.throws(() => evaluate(distinctArc, revolve, shell(1)), error => error.code === 'CAPABILITY' && /straight walls/.test(error.message));
});

test('opening the two original capsule hemispheres retains the exact barrel as a through Shell', () => {
  const source = evaluate(sketch, revolve).brep;
  const barrelCurves = brep => {
    const barrelLoops = new Set(brep.faces.filter(face => face.name.startsWith('n1.side1#')).flatMap(face => face.loops));
    const uses = new Set(brep.loops.filter(loop => barrelLoops.has(loop.id)).flatMap(loop => loop.coedges));
    const edges = new Set(brep.coedges.filter(use => uses.has(use.id)).map(use => use.edge));
    return brep.edges.filter(edge => edges.has(edge.id)).map(edge => {
      const { id, ...curve } = edge.curve;
      assert.ok(id);
      return JSON.stringify(curve);
    }).sort();
  };
  const ends = ['n1.side0', 'n1.side2'];
  let first;
  for (const open of [ends, [...ends].reverse()]) {
    const output = evaluate(sketch, revolve, shell(1.2, open)), { brep } = output;
    if (first) assert.deepEqual(brep, first);
    first = brep;
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 32, edges: 16, vertices: 8 });
    assert.equal(report.topology[0].genus, 1);
    assert.deepEqual(barrelCurves(brep), barrelCurves(source));
    assert.deepEqual(brep.faces.map(face => face.name).sort(), [
      'n1.side1#1', 'n1.side1#2', 'sh.in.n1.side1#1', 'sh.in.n1.side1#2',
      'sh.rim.lower#1', 'sh.rim.lower#2', 'sh.rim.upper#1', 'sh.rim.upper#2',
    ]);
    const volume = Math.PI * 40 * (100 - 8.8 ** 2);
    const exact = massPropertiesOf(output, 1);
    assert.equal(exact.method, 'closed-form');
    for (const mass of [exact, brepMassProperties(brep, 1)]) {
      close(mass.volume, volume);
      mass.centroid.forEach((value, axis) => close(value, [0, 20, 0][axis]));
    }
  }
  assert.throws(() => evaluate(sketch, revolve, shell(10, ends)), error => error.code === 'PARAMETER');
  for (const open of [['n1.side0', 'n1.side2#1'], ['n1.side0', 'n1.side1'], ['n1.side0', 'n1.side0']]) {
    assert.throws(() => evaluate(sketch, revolve, shell(1, open)), error => error.code === 'CAPABILITY');
  }
});
