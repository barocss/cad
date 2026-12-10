import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, facetBrepsFromTriangles, transformBrep } from '@barocss/cad';
import { FillVisibilityError, projectFillVisibility, visibleTriangleFills, type FillTriangle, type FillVisibilityResult } from '../src/fill-visibility.js';

const blue = '#b9ddf5', red = '#eeaaaa';
const triangle = (z: number, color?: string): FillTriangle => ({ points: [[-2, -2, z], [2, -2, z], [0, 2, z]], color });
function colorsAt(result: FillVisibilityResult, x: number, y: number): string[] {
  return result.fills.filter(fill => fill.polygons.some(polygon => {
    // Match SVG nonzero path membership. Reconstructed, nominally convex
    // coordinates can contain tiny collinear-edge wiggles at one world ULP.
    let winding = 0;
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length], cross = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
      if (cross === 0 && x >= Math.min(a[0], b[0]) && x <= Math.max(a[0], b[0]) && y >= Math.min(a[1], b[1]) && y <= Math.max(a[1], b[1])) return true;
      if (a[1] <= y && b[1] > y && cross > 0) winding++;
      if (a[1] > y && b[1] <= y && cross < 0) winding--;
    }
    return winding !== 0;
  })).map(fill => fill.color);
}
function assertBudget(run: () => unknown) {
  assert.throws(run, (error: unknown) => error instanceof FillVisibilityError && error.code === 'BUDGET');
}

test('linear depth crossings split visible vector polygons inside the overlap, independent of painter order', () => {
  const sloped: FillTriangle = { points: [[-2, -2, -2], [2, -2, 2], [0, 2, 0]], color: red }, flat = triangle(0, blue);
  for (const input of [[sloped, flat], [flat, sloped]]) {
    const result = visibleTriangleFills(input);
    assert.deepEqual(colorsAt(result, -.5, 0), [blue]);
    assert.deepEqual(colorsAt(result, .5, 0), [red]);
    assert.ok(result.fills.every(fill => fill.polygons.every(polygon => polygon.length >= 3)));
  }
});

test('unselected triangles are opaque and sloped occluders hide only their nearer half', () => {
  const occluder: FillTriangle = { points: [[-2, -2, -2], [2, -2, 2], [0, 2, 0]] };
  const result = visibleTriangleFills([triangle(0, blue), occluder]);
  assert.deepEqual(colorsAt(result, -.5, 0), [blue]);
  assert.deepEqual(colorsAt(result, .5, 0), []);
  assert.deepEqual(colorsAt(visibleTriangleFills([triangle(0, blue), triangle(-1)]), .5, 0), [blue]);
  assert.deepEqual(colorsAt(visibleTriangleFills([triangle(0, blue), triangle(1)]), .5, 0), []);
});

test('a convex occluder leaves disjoint convex outside pieces rather than filling its covered center', () => {
  const blocker: FillTriangle = { points: [[-.5, -.5, 1], [.5, -.5, 1], [0, .5, 1]] };
  const result = visibleTriangleFills([triangle(0, blue), blocker]);
  assert.deepEqual(colorsAt(result, 0, 0), []);
  assert.deepEqual(colorsAt(result, -1, -1), [blue]);
  assert.deepEqual(colorsAt(result, 1, -1), [blue]);
  assert.ok(result.polygonCount >= 3);
});

test('same final colors form one compound-path union while unselected geometry still occludes each layer', () => {
  const blocker: FillTriangle = { points: [[-.5, -.5, 1], [.5, -.5, 1], [0, .5, 1]] };
  const hiddenUnion = visibleTriangleFills([triangle(0, blue), triangle(-1, blue), blocker]);
  assert.equal(hiddenUnion.fills.length, 1);
  assert.deepEqual(colorsAt(hiddenUnion, 0, 0), []);
  assert.deepEqual(colorsAt(hiddenUnion, -1, -1), [blue]);
  const nearerSameColor = visibleTriangleFills([triangle(0, blue), blocker, triangle(2, blue)]);
  assert.deepEqual(colorsAt(nearerSameColor, 0, 0), [blue]);
});

test('coplanar ownership is stable: the earlier input triangle wins, including unselected surfaces', () => {
  assert.deepEqual(colorsAt(visibleTriangleFills([triangle(0, blue), triangle(0, red)]), 0, 0), [blue]);
  assert.deepEqual(colorsAt(visibleTriangleFills([triangle(0, red), triangle(0, blue)]), 0, 0), [red]);
  assert.deepEqual(colorsAt(visibleTriangleFills([triangle(0), triangle(0, blue)]), 0, 0), []);
  assert.deepEqual(colorsAt(visibleTriangleFills([triangle(0, blue), triangle(0)]), 0, 0), [blue]);
});

test('input winding, edge-on triangles, and large translations do not invent filled regions or mutate source triangles', () => {
  const selected: FillTriangle = { points: [[0, 2, 0], [2, -2, 0], [-2, -2, 0]], color: blue };
  const edgeOn: FillTriangle = { points: [[0, 0, 1], [0, 0, 2], [0, 0, 3]] }, source = JSON.stringify([selected, edgeOn]);
  const result = visibleTriangleFills([selected, edgeOn]);
  assert.deepEqual(colorsAt(result, 0, 0), [blue]);
  assert.equal(result.triangleCount, 1);
  for (const fill of result.fills) for (const polygon of fill.polygons) {
    let area = 0; for (let i = 0; i < polygon.length; i++) { const a = polygon[i], b = polygon[(i + 1) % polygon.length]; area += a[0] * b[1] - a[1] * b[0]; }
    assert.ok(area > 0, 'every emitted subpath has counter-clockwise winding for a nonzero union');
  }
  assert.equal(JSON.stringify([selected, edgeOn]), source);
  const moved: FillTriangle = { points: selected.points.map(point => [point[0] + 1e9, point[1] - 1e9, point[2] + 1e9]) as unknown as FillTriangle['points'], color: blue };
  assert.deepEqual(colorsAt(visibleTriangleFills([moved]), 1e9, -1e9), [blue]);
});

test('work limits refuse atomically and invalid coordinates or colors are explicit errors', () => {
  assertBudget(() => visibleTriangleFills([triangle(0, blue), triangle(1)], { triangles: 1 }));
  const blockers: FillTriangle[] = [
    { points: [[-1.5, -1.5, 1], [-.5, -1.5, 1], [-1, -.5, 1]] },
    { points: [[.5, -1.5, 1], [1.5, -1.5, 1], [1, -.5, 1]] },
  ];
  assertBudget(() => visibleTriangleFills([triangle(0, blue), ...blockers], { trianglePairs: 1 }));
  assertBudget(() => visibleTriangleFills([triangle(0, blue), { points: [[-.5, -.5, 1], [.5, -.5, 1], [0, .5, 1]] }], { fragments: 1 }));
  assert.throws(() => visibleTriangleFills([{ points: [[0, 0, 0], [1, 0, NaN], [0, 1, 0]], color: blue }]), FillVisibilityError);
  assert.throws(() => visibleTriangleFills([triangle(0, 'url(bad)')]), FillVisibilityError);
});

test('same-color overlap avoids quadratic candidate work and all index/query visits are bounded before filtering', () => {
  const repeated = Array.from({ length: 1000 }, () => triangle(0, blue));
  assert.equal(visibleTriangleFills(repeated, { candidateVisits: 1 }).polygonCount, 1000, 'a same-color-only scene needs no candidate queries');
  assertBudget(() => visibleTriangleFills(repeated, { indexVisits: 1 }));
  assertBudget(() => visibleTriangleFills([triangle(0, blue), triangle(-1)], { candidateVisits: 1 }));
});

function tiledOccluder(count = 20): FillTriangle[] {
  const input: FillTriangle[] = [triangle(0, blue)];
  // A tiled square with a central opening, strictly inside the rear triangle.
  // The tessellation edges have no physical effect on the final visible region.
  for (let y = 0; y < count; y++) for (let x = 0; x < count; x++) {
    if (x >= .35 * count && x < .65 * count && y >= .35 * count && y < .65 * count) continue;
    const x0 = -.6 + x * 1.2 / count, x1 = -.6 + (x + 1) * 1.2 / count, y0 = -.6 + y * 1.2 / count, y1 = -.6 + (y + 1) * 1.2 / count;
    input.push({ points: [[x0, y0, 1], [x1, y0, 1], [x1, y1, 1]] }, { points: [[x0, y0, 1], [x1, y1, 1], [x0, y1, 1]] });
  }
  return input;
}

test('a tiled coplanar occluder does not subdivide disjoint retained pieces along its internal mesh edges', () => {
  const result = visibleTriangleFills(tiledOccluder());
  assert.deepEqual(colorsAt(result, 0, 0), [blue]);
  assert.deepEqual(colorsAt(result, .4, 0), []);
  assert.deepEqual(colorsAt(result, -.8, -.8), [blue]);
  assert.ok(result.polygonCount < 2000, 'internal triangles must not create a combinatorial partition of disjoint remaining regions');
});

test('dense retained-piece indexing stays within a tight unchanged work cap and matches an independent coverage oracle', () => {
  const input = tiledOccluder(40), result = visibleTriangleFills(input, { vertices: 200000 });
  for (let y = -8; y <= 8; y++) for (let x = -8; x <= 8; x++) {
    const px = (x + .37) / 10, py = (y + .23) / 10;
    const inTriangle = py > -2 && py < 2 && Math.abs(px) < (2 - py) / 2;
    const inSquare = Math.abs(px) < .6 && Math.abs(py) < .6, inOpening = Math.abs(px) < .18 && Math.abs(py) < .18;
    assert.deepEqual(colorsAt(result, px, py), inTriangle && (!inSquare || inOpening) ? [blue] : [], `independent sample ${px},${py}`);
  }
  assert.throws(() => visibleTriangleFills(input, { candidateVisits: 10000 }), (error: unknown) => error instanceof FillVisibilityError && error.code === 'BUDGET' && /retained-piece/.test(error.message));
  // Find this input's peak reference requirement without baking in an index layout.
  // Two identical selected targets must reuse that capacity, not accumulate it.
  let low = 1, high = 10000;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    try { visibleTriangleFills(input, { gridReferences: middle }); high = middle; }
    catch (error) { if (!(error instanceof FillVisibilityError) || error.code !== 'BUDGET') throw error; low = middle + 1; }
  }
  assert.throws(() => visibleTriangleFills(input, { gridReferences: low - 1 }), (error: unknown) => error instanceof FillVisibilityError && error.code === 'BUDGET' && /resident spatial-grid/.test(error.message), 'live piece and global occluder references share one storage cap');
  const twoTargets = visibleTriangleFills([...input, triangle(0, blue)], { gridReferences: low });
  assert.deepEqual(colorsAt(twoTargets, -.8, -.8), [blue], 'disposing the first target must release its live index references');
});

test('prepared native faces share the existing tessellation and unselected front faces hide a selected rear face', () => {
  const result = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [2, 2] }, { id: 'e', kind: 'extrude', sketch: 's', height: 1 },
  ] });
  const body = result.outputs[0].brep, basis = { right: [1, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number], toward: [0, 0, 1] as [number, number, number] };
  const top = body.faces.find(face => face.name === 'e.top')!, bottom = body.faces.find(face => face.name === 'e.bottom')!;
  assert.ok(top && bottom);
  assert.deepEqual(colorsAt(projectFillVisibility([body], basis, [new Map([[top.id, blue]])]), 1, 1), [blue]);
  assert.deepEqual(colorsAt(projectFillVisibility([body], basis, [new Map([[bottom.id, blue]])]), 1, 1), []);
  const all = new Map(body.faces.map(face => [face.id, blue]));
  const frontOnly = projectFillVisibility([body], basis, [all]);
  assert.equal(frontOnly.triangleCount, 4, 'back triangles are retained as opaque input geometry');
  assert.equal(frontOnly.polygonCount, 2, 'verified closed native rear targets need no clipping or duplicate color ink');
  const mirrored = transformBrep(body, { matrix: [-1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [2, 0, 0] });
  const reflected = projectFillVisibility([mirrored], basis, [all]);
  assert.equal(reflected.polygonCount, 2, 'native reflection reverses face senses/loops to keep outward winding');
  assert.deepEqual(colorsAt(reflected, 1, 1), [blue]);
  const leftHanded = { ...basis, right: [-1, 0, 0] as [number, number, number] };
  assert.deepEqual(colorsAt(projectFillVisibility([body], leftHanded, [new Map([[top.id, blue]])]), -1, 1), [blue], 'a finite left-handed basis keeps the ordinary two-sided depth path');
  assert.throws(() => projectFillVisibility([body], basis, [new Map([['missing', blue]])]), FillVisibilityError);
});

test('open reversed-winding sheets and independent triangles remain two-sided; disabled targets remain opaque', () => {
  const basis = { right: [1, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number], toward: [0, 0, 1] as [number, number, number] };
  const sheets = facetBrepsFromTriangles([0, 0, 0, 2, 0, 0, 0, 2, 0], [0, 2, 1], { id: 'open_reversed', open: true });
  const colors = sheets.map(body => new Map(body.faces.map(face => [face.id, blue])));
  assert.deepEqual(colorsAt(projectFillVisibility(sheets, basis, colors), .5, .5), [blue]);
  assert.deepEqual(colorsAt(visibleTriangleFills([{ points: [[0, 0, 0], [0, 2, 0], [2, 0, 0]], color: blue }]), .5, .5), [blue]);
  assert.deepEqual(colorsAt(visibleTriangleFills([triangle(0, blue), { ...triangle(1, red), target: false }]), 0, 0), [], 'a target-only optimization cannot remove an opaque occluder');
});
