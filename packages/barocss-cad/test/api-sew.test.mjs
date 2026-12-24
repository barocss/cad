import test from 'node:test';
import assert from 'node:assert/strict';
import { part, param, sewSpec, BarocssError, Location } from '../dist/api/index.js';
import { evaluateCadPart, checkBrep, outputOf, saveCadPart, loadCadPart, surfaceAreaOf, tessellateBrep, brepMassProperties, sewBreps, sewSolid, unstitchSurfaceSheet, reverseSurfaceSheet, extrudeSurfaceSheet, extendSurfaceSheet, trimSurfaceSheet, lineCurve } from '../dist/index.js';

// Independent asymmetric 40 × 30 × 12 box; mixed authored orientations and nonunit domains.
const points = [
  [[[10,-6,3],[50,-6,3]],[[10,24,3],[50,24,3]]],
  [[[10,-6,15],[50,-6,15]],[[10,24,15],[50,24,15]]],
  [[[10,-6,3],[10,-6,15]],[[50,-6,3],[50,-6,15]]],
  [[[10,24,3],[10,24,15]],[[50,24,3],[50,24,15]]],
  [[[10,-6,3],[10,-6,15]],[[10,24,3],[10,24,15]]],
  [[[50,-6,3],[50,-6,15]],[[50,24,3],[50,24,15]]],
];
function boxSurfaces() { return points.map(controlPoints => ({ degreeU: 1, degreeV: 1, knotsU: [-2,-2,6,6], knotsV: [1,1,7,7], controlPoints: structuredClone(controlPoints), weights: [[1,1],[1,1]] })); }
const refused = (run, code, where = 'facade') => assert.throws(run, e => e instanceof BarocssError && e.code === code && e.where === where);
const near = (actual, expected, tolerance = 1e-7) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} expected ${expected}`);
const namesOf = p => outputOf(evaluateCadPart(p.doc), p.doc.features.find(f => f.kind === 'sew').id).brep.faces.map(f => f.name);
function faceArea(mesh, faceId) {
  const face = mesh.faces.find(f => f.faceId === faceId), p = mesh.positions, ix = mesh.indices;
  let area = 0;
  for (let i = face.indexOffset; i < face.indexOffset + face.indexCount; i += 3) {
    const a = 3 * ix[i], b = 3 * ix[i+1], c = 3 * ix[i+2];
    const u = [p[b]-p[a],p[b+1]-p[a+1],p[b+2]-p[a+2]], v = [p[c]-p[a],p[c+1]-p[a+1],p[c+2]-p[a+2]];
    area += Math.hypot(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]) / 2;
  }
  return area;
}
function qualifiedBox(p, order = [0,1,2,3,4,5]) {
  const mass = p.mass({ density: 1 }); near(mass.volume, 14400, 1e-6);
  for (let k = 0; k < 3; k++) near(mass.centroid[k], [30,9,9][k]);
  const feature = p.doc.features.find(f => f.kind === 'sew'), brep = outputOf(evaluateCadPart(p.doc), feature.id).brep;
  assert.equal(checkBrep(brep).valid, true); assert.equal(brep.bodies.length, 1);
  assert.equal(brep.bodies[0].kind, 'solid'); assert.equal(brep.bodies[0].shells.length, 1); assert.equal(brep.shells.find(s => s.id === brep.bodies[0].shells[0]).closed, true);
  assert.equal(brep.vertices.length, 8); assert.equal(brep.edges.length, 12); assert.equal(brep.faces.length, 6);
  for (let k = 0; k < 3; k++) {
    near(Math.min(...brep.vertices.map(v => v.point[k])), [10,-6,3][k]);
    near(Math.max(...brep.vertices.map(v => v.point[k])), [50,24,15][k]);
  }
  const expectedCentroids = [[30,9,3],[30,9,15],[30,-6,9],[30,24,9],[10,9,9],[50,9,9]];
  const expectedNormals = [[0,0,-1],[0,0,1],[0,-1,0],[0,1,0],[-1,0,0],[1,0,0]];
  const faces = p.select().faces().list(), mesh = tessellateBrep(brep); near(surfaceAreaOf(outputOf(evaluateCadPart(p.doc), feature.id)), 4080, 1e-6);
  for (let i = 0; i < 6; i++) {
    const name = `${feature.id}.surface${i}`, face = faces.find(f => f.name === name); assert.ok(face, name);
    near(faceArea(mesh, brep.faces.find(f => f.name === name).id), [1200,1200,480,480,360,360][order[i]], 1e-6);
    for (let k = 0; k < 3; k++) { near(face.centroid[k], expectedCentroids[order[i]][k]); near(face.normal[k], expectedNormals[order[i]][k]); }
    assert.deepEqual(feature.surfaces[i], boxSurfaces()[order[i]]);
  }
  assert.deepEqual(namesOf(p), Array.from({ length: 6 }, (_, i) => `${feature.id}.surface${i}`));
}

test('public sew: ordered natural surfaces create the independent closed box for explicit and automatic tolerances', () => {
  for (const options of [undefined, {}, { tol: 0 }, { tol: 0.01 }, { tol: 0.02 }, { tol: 1 }]) {
    const source = part('sewn box'), before = source.doc, surfaces = boxSurfaces(), original = structuredClone(surfaces), originalOptions = structuredClone(options);
    const accepted = source.sew(surfaces, options); qualifiedBox(accepted);
    assert.deepEqual(accepted.bodies(), ['sew1']); assert.deepEqual(source.doc, before);
    const feature = accepted.doc.features[0]; assert.deepEqual(feature.surfaces, original);
    assert.equal(Object.hasOwn(feature, 'tolerance'), !!options?.tol);
    const brep = outputOf(evaluateCadPart(accepted.doc), feature.id).brep;
    // Exact zero-gap seams clamp entity tolerance to 1e-5 mm instead of stamping the search window (#4381).
    for (const entity of [...brep.vertices, ...brep.edges]) near(entity.tolerance, Math.min(options?.tol || 40 * 1e-3, 1e-5));
    if (options?.tol) assert.equal(feature.tolerance, options.tol);
    assert.deepEqual(surfaces, original); assert.deepEqual(options, originalOptions);
    surfaces[0].controlPoints[0][0][0] = 900; surfaces.reverse();
    const copy = accepted.doc; copy.features[0].surfaces.reverse();
    assert.deepEqual(accepted.doc.features[0], feature);
  }
});

test('public sew: reordered snapshots keep their authored surface-to-name relation', () => {
  qualifiedBox(part().sew(boxSurfaces().reverse(), { tol: 0.01 }), [5,4,3,2,1,0]);
});

test('public sew: spec captures strict outer and inner data without accessors and preserves order', () => {
  const surfaces = boxSurfaces(), original = structuredClone(surfaces), options = { tol: 0.01 }, spec = sewSpec(surfaces, options);
  assert.deepEqual(spec.surfaces, original); assert.equal(spec.values.tol, 0.01);
  surfaces.reverse(); surfaces[0].weights[0][0] = 4; options.tol = 0.5;
  assert.deepEqual(spec.surfaces, original); assert.equal(spec.values.tol, 0.01);
  assert.deepEqual(sewSpec(original).values, { tol: 0 });
  const reversed = sewSpec([...original].reverse()); assert.deepEqual(reversed.surfaces, [...original].reverse());
  const invalid = [null, {}, [], original.slice(0,1), Array(65).fill(original[0]), new Set(original), Object.assign(Object.create({}), original)];
  const sparse = boxSurfaces(); delete sparse[4]; invalid.push(sparse);
  const extra = boxSurfaces(); extra.metadata = true; invalid.push(extra);
  const symbol = boxSurfaces(); symbol[Symbol('source')] = true; invalid.push(symbol);
  const foreign = boxSurfaces(); Object.setPrototypeOf(foreign, { ...Array.prototype }); invalid.push(foreign);
  let reads = 0;
  const accessor = boxSurfaces(); Object.defineProperty(accessor, '5', { get() { reads++; throw Error('getter'); } }); invalid.push(accessor);
  const inner = boxSurfaces(); Object.defineProperty(inner[5], 'degreeU', { get() { reads++; throw Error('getter'); } }); invalid.push(inner);
  for (const list of invalid) refused(() => sewSpec(list), 'VALUE');
  assert.equal(reads, 0);
  for (const mutate of [s => { s.trims = []; }, s => { s.knotsU[0] = Infinity; }, s => { delete s.controlPoints[0][0][1]; }, s => { s.weights[0][0] = 0; }]) {
    const list = boxSurfaces(); mutate(list[5]); refused(() => sewSpec(list), 'VALUE');
  }
  const wide = boxSurfaces(); wide[0].controlPoints[0][0][0] = 1e6; assert.equal(sewSpec(wide).surfaces[0].controlPoints[0][0][0], 1e6);
  assert.equal(sewSpec(Array(64).fill(original[0])).surfaces.length, 64);
  const degree5 = { degreeU: 5, degreeV: 1, knotsU: [...Array(6).fill(-2), ...Array(6).fill(6)], knotsV: [1,1,7,7], controlPoints: [], weights: [] };
  for (let u = 0; u < 6; u++) { degree5.controlPoints.push([[u,0,0],[u,1,0]]); degree5.weights.push([1e6,1e6]); }
  assert.equal(sewSpec([degree5, original[0]]).surfaces[0].degreeU, 5);
});

test('public sew: numeric tolerance admission and existing parameter boundaries refuse without mutation', () => {
  const source = part().parameter('T', 0.01), before = source.doc;
  for (const tol of [-1, NaN, Infinity, -Infinity, 1.000001, '0.01', null, {}, []]) refused(() => source.sew(boxSurfaces(), { tol }), 'VALUE');
  refused(() => source.sew(boxSurfaces(), { tol: param('T') }), 'PARAMETER_UNBINDABLE');
  refused(() => source.sew(boxSurfaces(), { tol: param('missing') }), 'PARAMETER_UNKNOWN');
  assert.deepEqual(source.doc, before);
});

test('public sew: constructor preserves the witness focus and Boolean tool focus follows the new body', () => {
  const witness = part().box({ w: 12, d: 7, h: 5, x: 80, y: -3, z: 1 }).body('extrude1'), before = witness.doc;
  const names = witness.select().faces().names(), mass = witness.mass({ density: 1 }), pair = witness.sew(boxSurfaces(), { tol: 0.01 });
  assert.deepEqual(pair.bodies(), ['extrude1', 'sew1']); assert.deepEqual(pair.select().faces().names(), names);
  assert.deepEqual(pair.mass({ density: 1 }), mass); near(mass.volume, 420); for (let k = 0; k < 3; k++) near(mass.centroid[k], [86,0.5,3.5][k]);
  qualifiedBox(pair.body('sew1')); assert.deepEqual(witness.doc, before);
  const stock = part().box({ w: 80, d: 60, h: 30, x: -10, y: -20, z: -5 }), stockDoc = stock.doc;
  const cut = stock.subtract(p => p.sew(boxSurfaces()).moved(Location.at([0,0,1])));
  assert.deepEqual(cut.bodies(), ['difference1']); near(cut.mass({ density: 1 }).volume, 144000 - 14400, 1e-6);
  assert.equal(cut.doc.features.find(f => f.kind === 'translate').target, 'sew1'); assert.deepEqual(stock.doc, stockDoc);
});

test('public sew: native closure refusals leave source inputs and accepted document unchanged', () => {
  const source = part().box({ w: 12, d: 7, h: 5, x: 80 }), before = source.doc, surfaces = boxSurfaces(), original = structuredClone(surfaces);
  const disconnected = [...surfaces, ...surfaces.map(s => ({ ...s, controlPoints: s.controlPoints.map(row => row.map(([x,y,z]) => [x+100,y,z])) }))];
  for (const invalid of [surfaces.slice(1), [...surfaces, surfaces[0]], disconnected]) {
    assert.throws(() => source.sew(invalid, { tol: 0.01 }), e => e instanceof BarocssError && e.where === 'evaluate' && e.code === 'GEOMETRY' && e.details?.kernelCode === 'GEOMETRY' && /close|surfaces|disconnect|connected/i.test(e.message));
    assert.deepEqual(source.doc, before); assert.deepEqual(surfaces, original);
  }
});

test('public sew: native save/read retains recipe order, numeric tolerance and names', () => {
  for (const tol of [0.01, 0.02, 0]) {
    const accepted = part().sew(boxSurfaces(), { tol }), snapshot = evaluateCadPart(accepted.doc), loaded = loadCadPart(saveCadPart(snapshot));
    assert.deepEqual(loaded.document, snapshot.document);
    assert.deepEqual(outputOf(loaded, 'sew1').brep, outputOf(snapshot, 'sew1').brep);
    const reopened = part('reopened', loaded.document); qualifiedBox(reopened); assert.deepEqual(namesOf(reopened), namesOf(accepted));
  }
});

test('sewBreps & part sew targets restore exact watertight solid after unstitching a holed planar face (#4158, #4159)', () => {
  // 1. Direct sewBreps round-trip on Box (64x32x8) with through-hole Ø8 -> unstitch Top -> sew
  const baseSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] },
      { id: 'ex1', kind: 'extrude', sketch: 'sk0', height: 8 },
      { id: 'h2', kind: 'hole', target: 'ex1', center: [32, 16], radius: 4, axis: 'z' },
    ],
  });
  const baseBrep = baseSnap.outputs[0].brep;
  const expectedVol = 64 * 32 * 8 - Math.PI * 16 * 8;
  near(brepMassProperties(baseBrep, 1).volume, expectedVol, 1e-2);

  const unstitched = unstitchSurfaceSheet({ id: 'u1', brep: baseBrep, faces: ['ex1.top'] });
  assert.equal(unstitched.breps.length, 2);

  // Re-sew verbatim -> exact watertight solid with identical volume and strict B-Rep validity
  const resewn = sewBreps({ id: 's1', breps: unstitched.breps });
  assert.equal(resewn.bodies[0].kind, 'solid');
  assert.equal(resewn.shells[0].closed, true);
  assert.equal(checkBrep(resewn, { strict: true }).valid, true);
  near(brepMassProperties(resewn, 1).volume, expectedVol, 1e-2);

  // Re-sew after flipping the detached holed top face -> still orients outward and restores exact volume
  // Test BOTH orderings: flipped face second AND flipped face FIRST (sewBreps anchors flip[0]=0 and must invert whole shell when breps[0] is inward!)
  const flippedTop = reverseSurfaceSheet({ id: 'r1', brep: unstitched.breps[1] }).brep;
  for (const [label, ordered] of [['flipped-second', [unstitched.breps[0], flippedTop]], ['flipped-first', [flippedTop, unstitched.breps[0]]]]) {
    const resewnFlipped = sewBreps({ id: `s2_${label}`, breps: ordered });
    assert.equal(checkBrep(resewnFlipped, { strict: true }).valid, true, label);
    near(brepMassProperties(resewnFlipped, 1).volume, expectedVol, 1e-2);
  }

  // 2. Declarative part-model pipeline: Box + Hole -> unstitch-surface -> sew (targets) consumes both sheets -> 1 solid
  const docSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] },
      { id: 'ex1', kind: 'extrude', sketch: 'sk0', height: 8 },
      { id: 'h2', kind: 'hole', target: 'ex1', center: [32, 16], radius: 4, axis: 'z' },
      { id: 'u3', kind: 'unstitch-surface', target: 'h2', faces: ['ex1.top'] },
      { id: 's4', kind: 'sew', targets: ['u3/0', 'u3/1'] },
    ],
  });
  assert.equal(docSnap.outputs.length, 1, 'sew with targets must consume the two input open sheets and output 1 solid');
  const outBrep = docSnap.outputs[0].brep;
  assert.equal(outBrep.bodies[0].kind, 'solid');
  assert.equal(checkBrep(outBrep, { strict: true }).valid, true);
  near(brepMassProperties(outBrep, 1).volume, expectedVol, 1e-2);

  // 3. Unmatched open edges still refuse with SEW_UNMATCHED_EDGES
  const allExploded = unstitchSurfaceSheet({ id: 'uAll', brep: baseBrep }).breps;
  assert.throws(
    () => sewBreps({ id: 'sOpen', breps: allExploded.slice(1) }),
    e => /SEW_UNMATCHED_EDGES/.test(e?.details?.diagnostic?.diagnosticCode ?? '') || /do not close/.test(e?.message ?? ''),
  );
});

test('sewBreps restores strict-valid watertight solid on large thickened 3-pt open polyline -> unstitch (8 faces) -> reverse -> sew (#4176)', () => {
  // 1. Large 3-pt open polyline (span > 120 mm) -> surface-extrude -> thicken 2 mm (8 faces incl. 2 non-quad 6-gon caps)
  const thSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk0', kind: 'sketch', profile: 'polygon', points: [[-40, -10], [10, -10], [50, 30]], closed: false },
      { id: 'se1', kind: 'surface-extrude', sketch: 'sk0', distance: 40 },
      { id: 'th2', kind: 'thicken', target: 'se1', thickness: 2, side: 'normal' },
    ],
  });
  const thBrep = thSnap.outputs[0].brep;
  assert.equal(thBrep.faces.length, 8);
  const expectedVol = brepMassProperties(thBrep, 1).volume;
  assert.ok(expectedVol > 4000, `expected thickened volume > 4000 mm^3, got ${expectedVol}`);

  const unstitched = unstitchSurfaceSheet({ id: 'u4176', brep: thBrep }).breps;
  assert.equal(unstitched.length, 8);

  // Flip the first sheet and reverse the sheet order so breps[0] is inward-oriented
  const flippedFirst = reverseSurfaceSheet({ id: 'rev0', brep: unstitched[0] }).brep;
  const reordered = [flippedFirst, ...unstitched.slice(1).reverse()];
  const sewn = sewBreps({ id: 'sew4176', breps: reordered });
  assert.equal(sewn.bodies[0].kind, 'solid');
  assert.equal(sewn.shells[0].closed, true);
  const strict = checkBrep(sewn, { strict: true });
  assert.equal(strict.valid, true, `strict checkBrep failed: ${JSON.stringify(strict.issues)}`);
  near(brepMassProperties(sewn, 1).volume, expectedVol, 1e-2);

  // Zero-volume double-sheet (identical copy paired with itself) still refuses cleanly
  assert.throws(
    () => sewBreps({ id: 'sewZero', breps: [unstitched[0], unstitched[0]] }),
    e => /encloses no volume/i.test(e?.message ?? ''),
  );
});

test('sewBreps & sewSolid with allowOpenShell stitch adjacent extended/trimmed open sheets and chain to Thicken (#5286)', () => {
  // 1. Extended open sheet + adjacent extruded open sheet meeting at X = 67.3 mm
  const s1 = extrudeSurfaceSheet({
    id: 'se1',
    curves: [lineCurve('l1', [4.9, 0, 0], [45.5, 0, 0])],
    axis: [0, 0, 1],
    distance: 20,
  }).brep;
  // Find the right-hand open boundary edge at X = 45.5 mm to extend by 21.8 mm -> X = 67.3 mm
  const rightEdge = s1.edges.find(e => {
    const v0 = s1.vertices.find(v => v.id === e.vertices[0]).point;
    const v1 = s1.vertices.find(v => v.id === e.vertices[1]).point;
    return Math.abs(v0[0] - 45.5) < 1e-3 && Math.abs(v1[0] - 45.5) < 1e-3;
  });
  assert.ok(rightEdge, 'expected right-hand boundary edge at X=45.5');
  const ext1 = extendSurfaceSheet({ id: 'ext1', brep: s1, edges: [rightEdge.id], distance: 21.8, mode: 'linear' }).brep;
  const s2 = extrudeSurfaceSheet({
    id: 'se2',
    curves: [lineCurve('l2', [67.3, 0, 0], [100, 0, 0])],
    axis: [0, 0, 1],
    distance: 20,
  }).brep;

  // Default allowOpenShell=false still refuses open sheet sewing with SEW_UNMATCHED_EDGES
  assert.throws(
    () => sewBreps({ id: 'sew_closed_refuse', breps: [ext1, s2], tolerance: 0.5 }),
    e => /SEW_UNMATCHED_EDGES/.test(e?.details?.diagnostic?.diagnosticCode ?? '') || /do not close/.test(e?.message ?? ''),
  );

  // allowOpenShell=true stitches the shared seam at X=67.3 mm into a valid 3-face open sheet
  const sewnOpen = sewBreps({ id: 'sew_open_ext', breps: [ext1, s2], tolerance: 0.5, allowOpenShell: true });
  assert.equal(sewnOpen.bodies[0].kind, 'sheet');
  assert.equal(sewnOpen.shells[0].closed, false);
  assert.equal(sewnOpen.faces.length, 3);
  const chkOpen = checkBrep(sewnOpen, { strict: true });
  assert.equal(chkOpen.valid, true, `open sewn sheet strict check failed: ${JSON.stringify(chkOpen.issues)}`);
  // Total area = (40.6 + 21.8 + 32.7) * 20 = 95.1 * 20 = 1902 mm^2
  near(surfaceAreaOf({ kind: 'brep', brep: sewnOpen }), 1902, 1e-2);

  // 2. End-to-end hybrid workflow: Trim (X-crossing sheets -> L-corner) -> Sew (allowOpenShell)
  const wallA = extrudeSurfaceSheet({
    id: 'wA',
    curves: [lineCurve('cA', [-20, 0, 0], [30, 0, 0])],
    axis: [0, 1, 0],
    distance: 40,
  }).brep;
  const wallB = extrudeSurfaceSheet({
    id: 'wB',
    curves: [lineCurve('cB', [0, 0, -20], [0, 0, 30])],
    axis: [0, 1, 0],
    distance: 40,
  }).brep;
  const trimmedA = trimSurfaceSheet({ id: 'tA', target: wallA, tool: { kind: 'brep', brep: wallB }, keep: { point: [15, 20, 0] } }).brep;
  const trimmedB = trimSurfaceSheet({ id: 'tB', target: wallB, tool: { kind: 'brep', brep: wallA }, keep: { point: [0, 20, 15] } }).brep;
  const sewnL = sewBreps({ id: 'sewL', breps: [trimmedA, trimmedB], tolerance: 0.1, allowOpenShell: true });
  assert.equal(sewnL.bodies[0].kind, 'sheet');
  assert.equal(sewnL.faces.length, 2);
  assert.equal(checkBrep(sewnL, { strict: true }).valid, true);
  // 30*40 + 30*40 = 2400 mm^2
  near(surfaceAreaOf({ kind: 'brep', brep: sewnL }), 2400, 1e-1);

  // 3. Disjoint sheets with 0 matched edges still refuse even with allowOpenShell=true
  const farSheet = extrudeSurfaceSheet({
    id: 'far',
    curves: [lineCurve('cf', [200, 0, 0], [230, 0, 0])],
    axis: [0, 0, 1],
    distance: 20,
  }).brep;
  assert.throws(
    () => sewBreps({ id: 'sew_disjoint', breps: [s1, farSheet], tolerance: 0.5, allowOpenShell: true }),
    e => /SEW_UNMATCHED_EDGES/.test(e?.details?.diagnostic?.diagnosticCode ?? '') || /do not close/.test(e?.message ?? ''),
  );

  // 4. sewSolid with allowOpenShell=true stitches 3 adjacent faces of a box into a valid open sheet
  const openBoxSurfaces = boxSurfaces().slice(0, 3).map((s, i) => ({ kind: 'surface', id: `bs${i}`, ...s }));
  const openBox3 = sewSolid({ id: 'open_box3', surfaces: openBoxSurfaces, tolerance: 0.01, allowOpenShell: true });
  assert.equal(openBox3.bodies[0].kind, 'sheet');
  assert.equal(openBox3.shells[0].closed, false);
  assert.equal(openBox3.faces.length, 3);
  assert.equal(checkBrep(openBox3, { strict: true }).valid, true);

  // 5. evaluateCadPart sew feature forwards allowOpenShell=true and chains directly to Thicken
  const partOut = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk1', kind: 'sketch', profile: 'polygon', points: [[0, 0], [30, 0]], closed: false },
      { id: 'sk2', kind: 'sketch', profile: 'polygon', points: [[30, 0], [30, 30]], closed: false },
      { id: 'sh1', kind: 'surface-extrude', sketch: 'sk1', distance: 20 },
      { id: 'sh2', kind: 'surface-extrude', sketch: 'sk2', distance: 20 },
      { id: 'sw', kind: 'sew', targets: ['sh1', 'sh2'], tolerance: 0.1, allowOpenShell: true },
    ],
  }).outputs[0].brep;
  assert.equal(partOut.bodies[0].kind, 'sheet');
  assert.equal(partOut.faces.length, 2);
  assert.equal(checkBrep(partOut, { strict: true }).valid, true);
  near(surfaceAreaOf({ kind: 'brep', brep: partOut }), 1200, 1e-2);

  const thickenedOut = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk1', kind: 'sketch', profile: 'polygon', points: [[0, 0], [30, 0]], closed: false },
      { id: 'sk2', kind: 'sketch', profile: 'polygon', points: [[30, 0], [30, 30]], closed: false },
      { id: 'sh1', kind: 'surface-extrude', sketch: 'sk1', distance: 20 },
      { id: 'sh2', kind: 'surface-extrude', sketch: 'sk2', distance: 20 },
      { id: 'sw', kind: 'sew', targets: ['sh1', 'sh2'], tolerance: 0.1, allowOpenShell: true },
      { id: 'th', kind: 'thicken', target: 'sw', thickness: 2, side: 'both' },
    ],
  }).outputs[0].brep;
  assert.equal(thickenedOut.bodies[0].kind, 'solid');
  assert.equal(checkBrep(thickenedOut, { strict: true }).valid, true);
  const thVol = brepMassProperties(thickenedOut, 1).volume;
  assert.ok(thVol > 2300 && thVol < 2500, `expected thickened sewn L-sheet volume ~2400 mm^3, got ${thVol}`);
});
