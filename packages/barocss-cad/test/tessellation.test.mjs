import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compileCadModel, booleanAnalytic, transformBrep, checkBrep, tessellateBrep, revolveProfile, extrudeProfileWithHoles, buildBrep, brepMassProperties, closestPointOnSurface, triangulatePolygonWithHoles } from '../dist/index.js';
import { createBoxBrep, createCylinderBrep } from '../dist/api/primitives.js';
import { brepBounds } from '../dist/brep/brep-bounds.js';
import { edgeParameters, shallowArcSagittaTol } from '../dist/brep/tessellate-edges.js';
import { delaunayFlipPlanar, eliminatePlanarCollinearSlivers, flatPlaneNormal, orientFlatNormal, planar } from '../dist/brep/tessellate-planar-ruled.js';
import { surfaceTriangles } from '../dist/brep/tessellate-surface.js';
import { weldPositions27 } from '../dist/core/spatial-vertex-welder.js';
import { tessellateSurface } from '../dist/core/preview.js';
import { validatePreviewPacket, copyPreviewPacket } from '../dist/core/packet.js';
import { makeCwPolygon2D, makeLShapePolygon2D, makeNonFiniteValues, makeThroughHolePlate, makeUShapePolygon2D, signedPolygonArea2D } from './helpers/adversarial-fixtures.mjs';

const cylinder = {
  kind: 'surface', id: 'quarter-cylinder', degreeU: 2, degreeV: 1,
  knotsU: [0, 0, 0, 1, 1, 1], knotsV: [0, 0, 1, 1],
  controlPoints: [[[10, 0, 0], [10, 0, 30]], [[10, 10, 0], [10, 10, 30]], [[0, 10, 0], [0, 10, 30]]],
  weights: [[1, 1], [Math.SQRT1_2, Math.SQRT1_2], [1, 1]],
};
const plane = {
  kind: 'surface', id: 'asymmetric-plane', degreeU: 1, degreeV: 1,
  knotsU: [-2, -2, 3, 3], knotsV: [4, 4, 6, 6],
  controlPoints: [[[1, 2, 3], [5, 11, -2]], [[13, -7, 9], [17, 2, 4]]],
  weights: [[1, 1], [1, 1]],
};
const weightedPatch = {
  kind: 'surface', id: 'weighted-patch', degreeU: 1, degreeV: 1,
  knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
  controlPoints: [[[0, 0, 0], [1, 7, 3]], [[9, 2, 4], [12, 8, -2]]],
  weights: [[1, 2], [3, 4]],
};

const sub = (a, b) => a.map((value, axis) => value - b[axis]);
const add = (a, b) => a.map((value, axis) => value + b[axis]);
const scale = (a, factor) => a.map((value) => value * factor);
const dot = (a, b) => a.reduce((sum, value, axis) => sum + value * b[axis], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(...a);
const pointAt = (positions, index) => positions.slice(index * 3, index * 3 + 3);

function retainAudit(name, evidence) {
  const output = process.env.BAROCSS_CAD_AUDIT_EVIDENCE;
  if (output) {
    mkdirSync(output, { recursive: true });
    writeFileSync(resolve(output, `${name}.json`), `${JSON.stringify(evidence, null, 2)}\n`);
  }
  const { probeOffsets, denseOffsets, additionalNonProbeOffsets, ...summary } = evidence;
  console.log(JSON.stringify({ fixture: name, ...summary }));
}

function close(actual, expected, tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
}
function pointClose(actual, expected, tolerance = 1e-9) {
  actual.forEach((value, axis) => close(value, expected[axis], tolerance));
}

// This oracle is the analytic rational quadratic circle; it does not call CAD math.
function cylinderPoint(u, v) {
  const a = (1 - u) ** 2;
  const b = 2 * Math.SQRT1_2 * u * (1 - u);
  const c = u ** 2;
  const denominator = a + b + c;
  return [10 * (a + b) / denominator, 10 * (b + c) / denominator, 30 * v];
}

// Independent rational bilinear interpolation for the degree-one fixtures.
function bilinearPoint(surface, u, v) {
  const a = (u - surface.knotsU[1]) / (surface.knotsU[2] - surface.knotsU[1]);
  const b = (v - surface.knotsV[1]) / (surface.knotsV[2] - surface.knotsV[1]);
  const coefficients = [[(1 - a) * (1 - b), (1 - a) * b], [a * (1 - b), a * b]];
  let denominator = 0;
  const point = [0, 0, 0];
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 2; j++) {
      const factor = coefficients[i][j] * surface.weights[i][j];
      denominator += factor;
      for (let axis = 0; axis < 3; axis++) point[axis] += factor * surface.controlPoints[i][j][axis];
    }
  }
  return scale(point, 1 / denominator);
}

function distanceToSegment(point, a, b) {
  const edge = sub(b, a);
  const fraction = Math.max(0, Math.min(1, dot(sub(point, a), edge) / dot(edge, edge)));
  return norm(sub(point, add(a, scale(edge, fraction))));
}

// Orthogonal plane projection, barycentric containment, and all three edges.
// Product geometry/distance helpers are deliberately absent from this oracle.
function distanceToTriangle(point, a, b, c) {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const normal = cross(ab, ac);
  const normalSquared = dot(normal, normal);
  assert.ok(normalSquared > 0, 'Independent oracle requires a nondegenerate triangle');
  const ap = sub(point, a);
  const projected = sub(ap, scale(normal, dot(ap, normal) / normalSquared));
  const abSquared = dot(ab, ab);
  const acSquared = dot(ac, ac);
  const mixed = dot(ab, ac);
  const determinant = abSquared * acSquared - mixed ** 2;
  const alongB = (acSquared * dot(projected, ab) - mixed * dot(projected, ac)) / determinant;
  const alongC = (abSquared * dot(projected, ac) - mixed * dot(projected, ab)) / determinant;
  const edgeDistance = Math.min(distanceToSegment(point, a, b), distanceToSegment(point, b, c), distanceToSegment(point, c, a));
  if (alongB >= 0 && alongC >= 0 && alongB + alongC <= 1) {
    return Math.min(edgeDistance, Math.abs(dot(ap, normal)) / Math.sqrt(normalSquared));
  }
  return edgeDistance;
}

const probes = [[0.5, 0.5], [0.25, 0.25], [0.25, 0.75], [0.75, 0.25], [0.75, 0.75]];
function audit(result, oracle, offsets) {
  const { packet, report } = result;
  const { countU, countV } = report.grid;
  let maximum = 0;
  let count = 0;
  for (let i = 0; i < countU - 1; i++) {
    for (let j = 0; j < countV - 1; j++) {
      const indices = [i * countV + j, (i + 1) * countV + j, i * countV + j + 1, (i + 1) * countV + j + 1];
      const [a, b, c, d] = indices.map((index) => pointAt(packet.positions, index));
      const u0 = packet.parameters[indices[0] * 2];
      const u1 = packet.parameters[indices[1] * 2];
      const v0 = packet.parameters[indices[0] * 2 + 1];
      const v1 = packet.parameters[indices[2] * 2 + 1];
      for (const [offsetU, offsetV] of offsets) {
        const point = oracle(u0 + (u1 - u0) * offsetU, v0 + (v1 - v0) * offsetV);
        maximum = Math.max(maximum, Math.min(distanceToTriangle(point, a, b, c), distanceToTriangle(point, b, d, c)));
        count++;
      }
    }
  }
  return { maximum, count };
}

function checkPacket(result, surface, countU, countV, oracle) {
  const { packet, report } = result;
  const count = countU * countV;
  validatePreviewPacket(packet);
  assert.equal(packet.version, 0);
  assert.equal(packet.surfaceId, surface.id);
  assert.equal(packet.revision, 19);
  assert.equal(packet.lengthUnit, 'mm');
  assert.equal(packet.coordinateSystem, 'right-handed-z-up');
  assert.equal(packet.winding, 'ccw');
  assert.equal(packet.positions.length, count * 3);
  assert.equal(packet.normals.length, count * 3);
  assert.equal(packet.parameters.length, count * 2);
  const expectedIndices = [];
  for (let i = 0; i < countU - 1; i++) {
    for (let j = 0; j < countV - 1; j++) {
      const a = i * countV + j;
      const b = (i + 1) * countV + j;
      const c = a + 1;
      const d = b + 1;
      expectedIndices.push(a, b, c, b, d, c);
    }
  }
  assert.deepEqual(packet.indices, expectedIndices);
  const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  let analyticVertexDeviationMM = 0;
  for (let i = 0; i < countU; i++) {
    for (let j = 0; j < countV; j++) {
      const index = i * countV + j;
      const u = i === countU - 1 ? report.domain.u[1] : report.domain.u[0] + (report.domain.u[1] - report.domain.u[0]) * i / (countU - 1);
      const v = j === countV - 1 ? report.domain.v[1] : report.domain.v[0] + (report.domain.v[1] - report.domain.v[0]) * j / (countV - 1);
      pointClose(packet.parameters.slice(index * 2, index * 2 + 2), [u, v]);
      const point = pointAt(packet.positions, index);
      const expectedPoint = oracle(u, v);
      pointClose(point, expectedPoint);
      analyticVertexDeviationMM = Math.max(analyticVertexDeviationMM, norm(sub(point, expectedPoint)));
      close(norm(pointAt(packet.normals, index)), 1, 1e-12);
      for (let axis = 0; axis < 3; axis++) {
        bounds.min[axis] = Math.min(bounds.min[axis], point[axis]);
        bounds.max[axis] = Math.max(bounds.max[axis], point[axis]);
      }
    }
  }
  assert.deepEqual(packet.bounds, bounds);
  const incidentSums = Array.from({ length: count }, () => [0, 0, 0]);
  for (let triangle = 0; triangle < packet.indices.length; triangle += 3) {
    const [a, b, c] = packet.indices.slice(triangle, triangle + 3);
    const normal = cross(sub(pointAt(packet.positions, b), pointAt(packet.positions, a)), sub(pointAt(packet.positions, c), pointAt(packet.positions, a)));
    assert.ok(norm(normal) > 0);
    for (const index of [a, b, c]) {
      assert.ok(dot(normal, pointAt(packet.normals, index)) > 0);
      incidentSums[index] = add(incidentSums[index], normal);
    }
  }
  for (let index = 0; index < count; index++) {
    pointClose(pointAt(packet.normals, index), scale(incidentSums[index], 1 / norm(incidentSums[index])), 1e-12);
  }
  assert.deepEqual(report.grid, { countU, countV });
  assert.equal(report.vertexCount, count);
  assert.equal(report.triangleCount, 2 * (countU - 1) * (countV - 1));
  assert.equal(report.cellCount, (countU - 1) * (countV - 1));
  assert.equal(report.probeCount, 5 * report.cellCount);
  assert.equal(report.normalMethod, 'area-weighted-incident-triangle');
  assert.equal(report.certified, false);
  const independent = audit(result, oracle, probes);
  assert.equal(independent.count, report.probeCount);
  close(report.maxSampledDeviation, independent.maximum, 1e-10);
  return { ...independent, analyticVertexDeviationMM };
}

test('independent distance oracle covers face interior, edge and corner regions', () => {
  const a = [0, 0, 0];
  const b = [2, 0, 0];
  const c = [0, 2, 0];
  close(distanceToTriangle([0.5, 0.5, 3], a, b, c), 3);
  close(distanceToTriangle([3, 0, 0], a, b, c), 1);
  close(distanceToTriangle([-1, -1, 0], a, b, c), Math.SQRT2);
  close(distanceToTriangle([1, 1, 0], a, b, c), 0);
});

test('quarter-cylinder topology, analytic positions, U/V orientation and finite sampled error', () => {
  const coarse = tessellateSurface(cylinder, { countU: 5, countV: 3, revision: 19 });
  const fine = tessellateSurface(cylinder, { countU: 17, countV: 9, revision: 19 });
  const coarseAudit = checkPacket(coarse, cylinder, 5, 3, cylinderPoint);
  const fineAudit = checkPacket(fine, cylinder, 17, 9, cylinderPoint);
  assert.ok(fineAudit.maximum < coarseAudit.maximum / 10);
  for (let index = 0; index < fine.report.vertexCount; index++) {
    const [x, y] = pointAt(fine.packet.positions, index);
    const [nx, ny, nz] = pointAt(fine.packet.normals, index);
    close(Math.hypot(x, y), 10);
    close(nz, 0);
    assert.ok(x * nx + y * ny > 0, 'Increasing circle U crossed with increasing height V points radially positive');
  }
  const offsets = [];
  for (let i = 0; i <= 12; i++) for (let j = 0; j <= 12; j++) offsets.push([i / 12, j / 12]);
  const coarseDense = audit(coarse, cylinderPoint, offsets);
  const fineDense = audit(fine, cylinderPoint, offsets);
  const extraOffsets = offsets.filter(([u, v]) => !probes.some(([probeU, probeV]) => u === probeU && v === probeV));
  const coarseNonProbe = audit(coarse, cylinderPoint, extraOffsets);
  const fineNonProbe = audit(fine, cylinderPoint, extraOffsets);
  assert.ok(fineDense.maximum < coarseDense.maximum);
  assert.ok(coarseDense.maximum + 1e-12 >= coarseAudit.maximum);
  assert.ok(fineDense.maximum + 1e-12 >= fineAudit.maximum);
  retainAudit('quarter-cylinder', {
    oracle: 'analytic rational quadratic circle plus independent plane/barycentric/edge triangle distance',
    normalConvention: 'U cross V; radially positive for this open cylindrical patch, without a closed-solid claim',
    probeOffsets: probes, denseOffsets: offsets, additionalNonProbeOffsets: extraOffsets,
    coarse: { grid: coarse.report.grid, revision: coarse.packet.revision, reportMaximumMM: coarse.report.maxSampledDeviation, ...coarseAudit },
    fine: { grid: fine.report.grid, revision: fine.packet.revision, reportMaximumMM: fine.report.maxSampledDeviation, ...fineAudit },
    coarseDense, fineDense, coarseNonProbe, fineNonProbe, certified: false,
    limitations: 'Finite sampled distances and analytic fixture checks only; no certified global bound, exact derivative normals, closed solid or GPU pixel claim',
  });
});

test('asymmetric affine plane retains domain, U/V ordering, exact bounds and area-weighted normals', () => {
  const result = tessellateSurface(plane, { countU: 4, countV: 7, revision: 19 });
  const independent = checkPacket(result, plane, 4, 7, (u, v) => bilinearPoint(plane, u, v));
  assert.deepEqual(result.report.domain, { u: [-2, 3], v: [4, 6] });
  const normal = cross(sub(plane.controlPoints[1][0], plane.controlPoints[0][0]), sub(plane.controlPoints[0][1], plane.controlPoints[0][0]));
  const unitNormal = scale(normal, 1 / norm(normal));
  for (let index = 0; index < result.report.vertexCount; index++) pointClose(pointAt(result.packet.normals, index), unitNormal, 1e-12);
  assert.ok(independent.maximum < 1e-12);
  retainAudit('asymmetric-plane', { grid: result.report.grid, revision: result.packet.revision, probeOffsets: probes, reportMaximumMM: result.report.maxSampledDeviation, ...independent, certified: false });
});

test('shared asymmetric flat literal replays without a GPU or native geometry dependency', () => {
  const flat = {
    kind: 'surface', id: 'flat_patch', degreeU: 1, degreeV: 1,
    knotsU: [-2, -2, 3, 3], knotsV: [4, 4, 6, 6],
    controlPoints: [[[1, 2, 2], [2, 9, 2]], [[7, 3, 2], [8, 10, 2]]],
    weights: [[1, 1], [1, 1]],
  };
  const { packet, report } = tessellateSurface(flat, { countU: 2, countV: 2, revision: 7 });
  assert.deepEqual(packet, {
    version: 0, surfaceId: 'flat_patch', revision: 7, lengthUnit: 'mm',
    coordinateSystem: 'right-handed-z-up', winding: 'ccw',
    positions: [1, 2, 2, 2, 9, 2, 7, 3, 2, 8, 10, 2],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 2, 1, 2, 3, 1], parameters: [-2, 4, -2, 6, 3, 4, 3, 6],
    bounds: { min: [1, 2, 2], max: [8, 10, 2] },
  });
  assert.ok(report.maxSampledDeviation < 1e-12);
  validatePreviewPacket(packet);
});

test('weighted nonplanar patch retains rational weighting and independently measured triangle distance', () => {
  const result = tessellateSurface(weightedPatch, { countU: 7, countV: 6, revision: 19 });
  const independent = checkPacket(result, weightedPatch, 7, 6, (u, v) => bilinearPoint(weightedPatch, u, v));
  const nonrational = { ...weightedPatch, weights: [[1, 1], [1, 1]] };
  const midpoint = bilinearPoint(weightedPatch, 0.5, 0.5);
  const wrongMidpoint = bilinearPoint(nonrational, 0.5, 0.5);
  assert.ok(norm(sub(midpoint, wrongMidpoint)) > 1);
  // A non-unit rational-weight control must fail the analytic vertex assertion.
  const wrong = tessellateSurface(nonrational, { countU: 7, countV: 6, revision: 19 });
  assert.throws(() => checkPacket(wrong, weightedPatch, 7, 6, (u, v) => bilinearPoint(weightedPatch, u, v)), assert.AssertionError);
  assert.ok(independent.maximum > 0);
  retainAudit('weighted-nonplanar', { grid: result.report.grid, revision: result.packet.revision, probeOffsets: probes, reportMaximumMM: result.report.maxSampledDeviation, ...independent, certified: false });
});

test('deterministic JSON packets own arrays and preserve frozen input geometry', () => {
  const input = structuredClone(weightedPatch);
  const before = structuredClone(input);
  function freeze(value) {
    if (value && typeof value === 'object') {
      for (const item of Object.values(value)) freeze(item);
      Object.freeze(value);
    }
  }
  freeze(input);
  const first = tessellateSurface(input, { countU: 4, countV: 5, revision: 19 });
  const second = tessellateSurface(input, { countU: 4, countV: 5, revision: 19 });
  assert.deepEqual(first, second);
  assert.deepEqual(JSON.parse(JSON.stringify(first)), first);
  for (const key of ['positions', 'normals', 'parameters', 'indices']) assert.notEqual(first.packet[key], second.packet[key]);
  assert.notEqual(first.packet.bounds.min, second.packet.bounds.min);
  first.packet.positions[0] = 999;
  first.packet.normals[0] = 999;
  first.packet.parameters[0] = 999;
  first.packet.indices[0] = 999;
  first.packet.bounds.min[0] = 999;
  assert.deepEqual(input, before);
  assert.deepEqual(tessellateSurface(input, { countU: 4, countV: 5, revision: 19 }), second);
  const revised = tessellateSurface(input, { countU: 4, countV: 5, revision: 20 });
  assert.equal(revised.packet.revision, 20);
  assert.deepEqual(revised.packet.positions, second.packet.positions);
});

test('count, revision, malformed surface, collapsed triangles and cancelling normals reject', () => {
  for (const count of [undefined, null, 0, 1, 2.5, 65, 4096, NaN, Infinity, '3']) {
    assert.throws(() => tessellateSurface(cylinder, { countU: count, countV: 3, revision: 0 }));
    assert.throws(() => tessellateSurface(cylinder, { countU: 3, countV: count, revision: 0 }));
  }
  for (const revision of [undefined, null, -1, 0.5, 2147483648, NaN, Infinity, '1']) {
    assert.throws(() => tessellateSurface(cylinder, { countU: 3, countV: 3, revision }));
  }
  for (const surface of [null, {}, { ...cylinder, kind: 'curve' }, { ...cylinder, degreeU: 6 }, { ...cylinder, weights: [[0, 1], [1, 1], [1, 1]] }, { ...cylinder, knotsV: [0, 0, 1, Infinity] }, { ...cylinder, controlPoints: Array(17).fill([[0, 0, 0], [1, 1, 1]]) }]) {
    assert.throws(() => tessellateSurface(surface, { countU: 3, countV: 3, revision: 0 }));
  }
  const collapsed = { ...weightedPatch, controlPoints: [[[0, 0, 0], [0, 0, 0]], [[0, 0, 0], [0, 0, 0]]] };
  assert.throws(() => tessellateSurface(collapsed, { countU: 3, countV: 3, revision: 0 }));
  const cancelling = {
    kind: 'surface', id: 'fold', degreeU: 1, degreeV: 1,
    knotsU: [0, 0, 0.5, 1, 1], knotsV: [0, 0, 1, 1],
    controlPoints: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]], [[0, 0, 0], [0, 1, 0]]],
    weights: [[1, 1], [1, 1], [1, 1]],
  };
  assert.throws(() => tessellateSurface(cancelling, { countU: 3, countV: 3, revision: 0 }));
  const overCoordinate = structuredClone(weightedPatch);
  overCoordinate.controlPoints[0][0][0] = 1e6 + 1;
  assert.throws(() => tessellateSurface(overCoordinate, { countU: 3, countV: 3, revision: 0 }));
});

test('maximum grid enforces vertex, triangle, cell and probe ceilings', () => {
  const result = tessellateSurface(plane, { countU: 64, countV: 64, revision: 2147483647 });
  assert.equal(result.report.vertexCount, 4096);
  assert.equal(result.report.triangleCount, 7938);
  assert.equal(result.report.cellCount, 3969);
  assert.equal(result.report.probeCount, 19845);
  assert.equal(result.packet.revision, 2147483647);
  validatePreviewPacket(result.packet);
});

test('packet validator rejects malformed metadata, arrays, bounds, indices, winding and degeneracy', () => {
  const original = tessellateSurface(plane, { countU: 2, countV: 2, revision: 19 }).packet;
  assert.doesNotThrow(() => validatePreviewPacket(original));
  assert.throws(() => validatePreviewPacket(null));
  assert.throws(() => validatePreviewPacket({}));
  const mutations = [
    (p) => { p.version = 1; }, (p) => { p.surfaceId = 'bad id'; },
    (p) => { p.revision = -1; }, (p) => { p.revision = 2147483648; },
    (p) => { p.lengthUnit = 'cm'; }, (p) => { p.coordinateSystem = 'left-handed-y-up'; },
    (p) => { p.winding = 'cw'; }, (p) => { delete p.positions; },
    (p) => { p.positions = new Float64Array(p.positions); },
    (p) => { p.positions.pop(); }, (p) => { p.normals.pop(); }, (p) => { p.parameters.pop(); },
    (p) => { p.positions[0] = NaN; }, (p) => { p.positions[0] = 1e6 + 1; },
    (p) => { p.normals[0] = Infinity; }, (p) => { p.parameters[0] = Infinity; },
    (p) => { p.normals = p.normals.map((value) => value * 2); },
    (p) => { p.normals = p.normals.map((value) => -value); },
    (p) => { p.indices = []; }, (p) => { p.indices.pop(); },
    (p) => { p.indices[0] = -1; }, (p) => { p.indices[0] = 4; },
    (p) => { p.indices[0] = 0.5; }, (p) => { p.indices[0] = NaN; },
    (p) => { p.indices[1] = p.indices[0]; },
    (p) => { [p.indices[1], p.indices[2]] = [p.indices[2], p.indices[1]]; },
    (p) => { p.positions.splice(3, 3, ...p.positions.slice(0, 3)); },
    (p) => { p.bounds.min[0] -= 1; }, (p) => { p.bounds.max[0] += 1; },
    (p) => { delete p.bounds; }, (p) => { p.bounds.min = [0, 0]; },
    (p) => { p.positions = Array(4097 * 3).fill(0); p.normals = Array(4097 * 3).fill(0); p.parameters = Array(4097 * 2).fill(0); },
    (p) => { p.indices = Array(7939 * 3).fill(0); },
    (p) => { p.positions = Array(9).fill(0); p.normals = Array(9).fill(0); p.parameters = Array(6).fill(0); },
    (p) => { delete p.positions[0]; },
  ];
  for (const [index, mutation] of mutations.entries()) {
    const packet = structuredClone(original);
    mutation(packet);
    assert.throws(() => validatePreviewPacket(packet), `Mutation ${index} must reject`);
  }
  const before = structuredClone(original);
  validatePreviewPacket(original);
  assert.deepEqual(original, before);
});

test('committed preview sources independently match analytic positions and triangle distances', () => {
  for (const [name, countU, countV] of [['preview-flat', 2, 2], ['preview-weighted', 9, 9]]) {
    const source = readFileSync(new URL(`../../../examples/cad-nurbs/${name}.css`, import.meta.url), 'utf8');
    const compiled = compileCadModel(source,{sourceVersion:0});assert.equal(compiled.ok,true,JSON.stringify(compiled.diagnostics));const surface=compiled.model.objects[0];
    const result = tessellateSurface(surface, { countU, countV, revision: 19 });
    const independent = checkPacket(result, surface, countU, countV, (u, v) => bilinearPoint(surface, u, v));
    retainAudit(name, { grid: result.report.grid, revision: result.packet.revision, probeOffsets: probes, reportMaximumMM: result.report.maxSampledDeviation, ...independent, certified: false });
  }
});

test('defensive packet copies retain caller ownership and reject host getter data', () => {
  const original = tessellateSurface(plane, { countU: 2, countV: 2, revision: 19 }).packet;
  const before = structuredClone(original);
  const copy = copyPreviewPacket(original);
  assert.deepEqual(copy, original);
  for (const key of ['positions', 'normals', 'parameters', 'indices']) {
    assert.notEqual(copy[key], original[key]); copy[key][0] = 999;
  }
  assert.notEqual(copy.bounds, original.bounds); copy.bounds.min[0] = 999; copy.bounds.max[0] = 999;
  assert.deepEqual(original, before);
  let calls = 0;
  const accessorPacket = { ...original };
  Object.defineProperty(accessorPacket, 'positions', { enumerable: true, get() { calls++; return original.positions; } });
  assert.throws(() => copyPreviewPacket(accessorPacket));
  const accessorArray = structuredClone(original);
  Object.defineProperty(accessorArray.positions, '0', { enumerable: true, get() { calls++; return 1; } });
  assert.throws(() => copyPreviewPacket(accessorArray));
  assert.equal(calls, 0);
  assert.throws(() => copyPreviewPacket({ ...original, url: 'https://example.invalid' }));
});

test('R7 preview report uses canonical deviation in mm without an old-name alias', () => {
  const { report } = tessellateSurface(plane, { countU: 3, countV: 3, revision: 0 });
  assert.equal(Number.isFinite(report.maxSampledDeviation), true);
  assert.equal(Object.hasOwn(report, 'maxSampledDeviationMM'), false);
  assert.equal(JSON.parse(JSON.stringify(report)).maxSampledDeviation, report.maxSampledDeviation);
});

test('curved boolean strict-PASS brepBounds and multi-hole / UV-spike surfaceTriangles robustness (#5265)', () => {
  const rng = ((a) => () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  })(38651);
  const rr = (lo, hi) => lo + rng() * (hi - lo);
  const ri = (lo, hi) => Math.floor(rr(lo, hi + 1));
  const pk = (a) => a[Math.floor(rng() * a.length)];
  const mo = () => (rng() < 0.5 ? -1 : 1) * Math.pow(10, rr(-4, -2));
  const rm = () => {
    const ax = rr(-1, 1), ay = rr(-1, 1), az = rr(-1, 1), l = Math.hypot(ax, ay, az) || 1;
    const x = ax / l, y = ay / l, z = az / l, a = rr(0.05, Math.PI * 1.95), c = Math.cos(a), s = Math.sin(a), t = 1 - c;
    return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c];
  };
  const mm = (ax, m) => { const s = [ax === 0 ? -1 : 1, ax === 1 ? -1 : 1, ax === 2 ? -1 : 1]; return m.map((v, i) => v * s[Math.floor(i / 3)]); };
  const mk = (k, id) => {
    if (k === 'cyl') { const r = rr(4, 14), h = rr(10, 30); return createCylinderBrep(r, h, { center: [0, 0, -h / 2], id }); }
    if (k === 'sphere') { const r = rr(5, 14); return revolveProfile({ id, profile: [{ kind: 'line', start: [0, r] }, { kind: 'arc', start: [0, -r], center: [0, 0], direction: 'ccw' }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 }); }
    if (k === 'torus') { const R = rr(8, 16), r = rr(2, Math.min(5, R * 0.45)); return revolveProfile({ id, profile: [{ kind: 'arc', start: [R + r, 0], center: [R, 0], direction: 'ccw' }, { kind: 'arc', start: [R - r, 0], center: [R, 0], direction: 'ccw' }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 }); }
    if (k === 'revolve') { const r0 = rr(3, 8), r1 = r0 + rr(4, 9), h = rr(8, 22), ang = pk([90, 120, 180, 270, 360]); return revolveProfile({ id, profile: [{ kind: 'line', start: [r0, -h / 2] }, { kind: 'line', start: [r1, -h / 2] }, { kind: 'line', start: [r1 * 0.85, h / 2] }, { kind: 'line', start: [r0, h / 2] }], axis: { origin: [0, 0], direction: [0, 1] }, angle: ang }); }
    throw new Error(`unexpected ${k}`);
  };
  const PRIMS = ['box', 'cyl', 'cone', 'sphere', 'torus', 'revolve', 'sweep', 'loft'];
  const OPS = ['union', 'difference', 'intersection'];
  const n = ri(4, 6);
  let acc = mk(pk(PRIMS), 'p0');
  if (rng() < 0.6) {
    let m = rng() < 0.7 ? rm() : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (rng() < 0.25) m = mm(ri(0, 2), m);
    acc = transformBrep(acc, { matrix: m, offset: [mo(), mo(), mo()] });
  }
  for (let i = 1; i < n; i++) {
    const op = i === 1 ? (rng() < 0.65 ? 'union' : 'difference') : pk(OPS), k = pk(PRIMS);
    let b = mk(k, `p${i}`), m = rng() < 0.75 ? rm() : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (rng() < 0.25) m = mm(ri(0, 2), m);
    b = transformBrep(b, { matrix: m, offset: rng() < 0.45 ? [mo(), mo(), mo()] : [rr(-8, 8), rr(-8, 8), rr(-8, 8)] });
    acc = booleanAnalytic(acc, b, op, { id: `b${i}`, allowEmpty: true });
  }
  assert.equal(checkBrep(acc, { strict: true }).valid, true);
  const bnd = brepBounds(acc);
  assert.ok([...bnd.min, ...bnd.max].every(Number.isFinite));
  for (let k = 0; k < 3; k++) assert.ok(bnd.max[k] > bnd.min[k]);
  const mesh = tessellateBrep(acc);
  assert.ok(mesh.indices.length > 0);
  // Direct surfaceTriangles adversarial checks:
  // 1) Multi-hole curved patch (holes.length === 2) with exact analytic area verification.
  const cylFace = { id: 'f_multi_hole', surface: cylinder, sense: 'forward', loops: [], shell: 's0' };
  const outer = [cylinderPoint(0, 0), cylinderPoint(0.5, 0), cylinderPoint(1, 0), cylinderPoint(1, 0.5), cylinderPoint(1, 1), cylinderPoint(0.5, 1), cylinderPoint(0, 1), cylinderPoint(0, 0.5)];
  const hole1 = [cylinderPoint(0.15, 0.2), cylinderPoint(0.15, 0.4), cylinderPoint(0.35, 0.4), cylinderPoint(0.35, 0.2)];
  const hole2 = [cylinderPoint(0.6, 0.55), cylinderPoint(0.6, 0.8), cylinderPoint(0.85, 0.8), cylinderPoint(0.85, 0.55)];
  const resMulti = surfaceTriangles(cylFace, [outer, hole1, hole2], Math.PI / 16);
  assert.equal('crossingRings' in resMulti, false);
  let triArea = 0;
  for (const [a, b, c] of resMulti.tris) triArea += 0.5 * norm(cross(sub(resMulti.pts[b], resMulti.pts[a]), sub(resMulti.pts[c], resMulti.pts[a])));
  // Quarter cylinder area = (pi/2 * 10) * 30; minus two UV-rectangle holes on arc-length parameterization.
  assert.ok(triArea > 400 && triArea < 472, `unexpected multi-hole curved area ${triArea}`);
  // 2) Duplicate / hairpin UV spike compaction preserves valid triangulation.
  const spikedOuter = [cylinderPoint(0, 0), cylinderPoint(0.5, 0), cylinderPoint(0.5, 0), cylinderPoint(1, 0), cylinderPoint(1, 1), cylinderPoint(0, 1)];
  const resSpiked = surfaceTriangles(cylFace, [spikedOuter], Math.PI / 16);
  assert.equal('crossingRings' in resSpiked, false);
  assert.ok(resSpiked.tris.length >= 4);
  // 3) Hole crossing the outer boundary returns crossingRings for chord-refinement rather than throwing 'Planar face'.
  const crossingHole = [cylinderPoint(0.2, 0.2), cylinderPoint(0.2, 0.9), cylinderPoint(0.95, 0.9), cylinderPoint(0.95, 0.2)];
  const narrowOuter = [cylinderPoint(0, 0), cylinderPoint(0.8, 0), cylinderPoint(0.8, 1), cylinderPoint(0, 1)];
  const resCrossing = surfaceTriangles(cylFace, [narrowOuter, crossingHole], Math.PI / 16);
  assert.equal('crossingRings' in resCrossing, true);
});

test('surfaceTriangles prevents ping-pong bisection from collapsing interior vertices onto curved boundary edges (#5689)', () => {
  // Single curved rational degree-(2,3) patch combining a long straight leg (v in [0, 0.8]) with a
  // tight inner-belly bend (v in [0.8, 1.0]) whose 3D chord bows in XY along the u=1 boundary.
  const w1 = Math.SQRT1_2;
  const row0 = [
    [189, -212, 407], [202, -212, 407], [229, -212, 407], [255, -212, 407],
    [268, -212, 407], [276, -212, 407], [282, -206, 407], [285, -198, 407],
  ];
  const row1 = [
    [189, -192, 407], [202, -192, 407], [229, -192, 407], [255, -192, 407],
    [271.91, -192.09, 407], [271.34, -191.67, 407], [273.54, -189.52, 407], [274.16, -189.06, 407],
  ];
  const row2 = row1.map(p => [p[0], p[1], 427]);
  const surf = {
    kind: 'surface',
    id: 'pinch_s',
    degreeU: 2,
    degreeV: 3,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 0, 0, 0.2, 0.4, 0.6, 0.8, 1, 1, 1, 1],
    controlPoints: [row0, row1, row2],
    weights: [[1, 1, 1, 1, 1, 1, 1, 1], [w1, w1, w1, w1, w1, w1, w1, w1], [1, 1, 1, 1, 1, 1, 1, 1]],
  };
  const evalAt = (u, v) => {
    const faceSurf = surf;
    // Sample boundary via rational tensor-product evaluation using NURBS basis
    const findSpan = (n, p, t, U) => {
      if (t >= U[n + 1]) return n;
      let lo = p, hi = n + 1, mid = (lo + hi) >> 1;
      while (t < U[mid] || t >= U[mid + 1]) { if (t < U[mid]) hi = mid; else lo = mid; mid = (lo + hi) >> 1; }
      return mid;
    };
    const basis = (i, t, p, U) => {
      const N = new Array(p + 1).fill(0); N[0] = 1;
      const left = new Array(p + 1).fill(0), right = new Array(p + 1).fill(0);
      for (let j = 1; j <= p; j++) {
        left[j] = t - U[i + 1 - j]; right[j] = U[i + j] - t;
        let saved = 0;
        for (let r = 0; r < j; r++) {
          const tmp = N[r] / (right[r + 1] + left[j - r]);
          N[r] = saved + right[r + 1] * tmp; saved = left[j - r] * tmp;
        }
        N[j] = saved;
      }
      return N;
    };
    const nu = faceSurf.controlPoints.length - 1, nv = faceSurf.controlPoints[0].length - 1;
    const su = findSpan(nu, 2, u, faceSurf.knotsU), sv = findSpan(nv, 3, v, faceSurf.knotsV);
    const Nu = basis(su, u, 2, faceSurf.knotsU), Nv = basis(sv, v, 3, faceSurf.knotsV);
    let x = 0, y = 0, z = 0, w = 0;
    for (let a = 0; a <= 2; a++) for (let b = 0; b <= 3; b++) {
      const cp = faceSurf.controlPoints[su - 2 + a][sv - 3 + b];
      const wt = faceSurf.weights[su - 2 + a][sv - 3 + b] * Nu[a] * Nv[b];
      x += cp[0] * wt; y += cp[1] * wt; z += cp[2] * wt; w += wt;
    }
    return [x / w, y / w, z / w];
  };
  const ring = [];
  for (let i = 0; i < 4; i++) ring.push(evalAt(i / 4, 0));
  for (let j = 0; j < 20; j++) ring.push(evalAt(1, j / 20));
  for (let i = 4; i > 0; i--) ring.push(evalAt(i / 4, 1));
  for (let j = 20; j > 0; j--) ring.push(evalAt(0, j / 20));
  const res = surfaceTriangles({ id: 'pinch_f', surface: surf, sense: 'forward', loops: [], shell: 's0' }, [ring], Math.PI / 16);
  assert.equal('crossingRings' in res, false, 'surfaceTriangles must triangulate steep inner-belly patch');
  // No interior vertex (index >= boundaryCount) may collapse onto u=1/u=0/v=0/v=1
  let collapsed = 0;
  for (let i = res.boundaryCount; i < res.uv.length; i++) {
    const [u, v] = res.uv[i];
    if (u <= 1e-6 || u >= 1 - 1e-6 || v <= 1e-6 || v >= 1 - 1e-6) collapsed++;
  }
  assert.equal(collapsed, 0, `expected 0 interior vertices collapsed onto boundary iso-lines, got ${collapsed}`);
  // No triangle may have all 3 vertices on the u=1 boundary
  let flatBoundaryTris = 0;
  for (const [a, b, c] of res.tris) {
    if (res.uv[a][0] >= 1 - 1e-6 && res.uv[b][0] >= 1 - 1e-6 && res.uv[c][0] >= 1 - 1e-6) flatBoundaryTris++;
  }
  assert.equal(flatBoundaryTris, 0, `expected 0 flat boundary-overlapping triangles on u=1, got ${flatBoundaryTris}`);
});

test('shallow-arc revolved domes & menisci subdivide smoothly without cone collapse (#6052)', () => {
  const arcCenterBelow = (r1, z1, r2, z2, R) => {
    const dx = r2 - r1, dz = z2 - z1, d = Math.hypot(dx, dz);
    const h = Math.sqrt(R * R - (d / 2) ** 2);
    const mx = (r1 + r2) / 2, mz = (z1 + z2) / 2;
    const ux = -dz / d, uz = dx / d;
    const c1 = [mx + ux * h, mz + uz * h], c2 = [mx - ux * h, mz - uz * h];
    return c1[1] < c2[1] ? c1 : c2;
  };
  const auditManifoldAndSag = (brep, spq, axis = [0, 1, 0], origin = [0, 0, 0], roundScale = 1) => {
    assert.equal(checkBrep(brep, { strict: true }).valid, true);
    const mesh = tessellateBrep(brep, { stepsPerQuarter: spq });
    const pos = mesh.positions, nrm = mesh.normals, idx = mesh.indices;
    const nVerts = pos.length / 3, nTris = idx.length / 3;
    const axL = Math.hypot(...axis);
    const ax = axis.map(v => v / axL);
    const radii = new Set();
    for (let i = 0; i < nVerts; i++) {
      const dx = pos[i * 3] - origin[0], dy = pos[i * 3 + 1] - origin[1], dz = pos[i * 3 + 2] - origin[2];
      const along = dx * ax[0] + dy * ax[1] + dz * ax[2];
      const r = Math.hypot(dx - along * ax[0], dy - along * ax[1], dz - along * ax[2]) / roundScale;
      radii.add(Number(r.toFixed(3)));
    }
    // 27-neighbor spatial welding manifold & orientation check (Pillar 3)
    const welded = weldPositions27(pos, 1e-5);
    const dirEdges = new Map(), undirEdges = new Map();
    let minNormalDot = 1, meshVol = 0;
    for (let t = 0; t < nTris; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      const wa = welded.remap[a], wb = welded.remap[b], wc = welded.remap[c];
      for (const [u, v] of [[wa, wb], [wb, wc], [wc, wa]]) {
        if (u === v) continue;
        dirEdges.set(`${u}>${v}`, (dirEdges.get(`${u}>${v}`) ?? 0) + 1);
        const uk = u < v ? `${u}|${v}` : `${v}|${u}`;
        undirEdges.set(uk, (undirEdges.get(uk) ?? 0) + 1);
      }
      const ax0 = pos[a * 3], ay0 = pos[a * 3 + 1], az0 = pos[a * 3 + 2];
      const bx0 = pos[b * 3], by0 = pos[b * 3 + 1], bz0 = pos[b * 3 + 2];
      const cx0 = pos[c * 3], cy0 = pos[c * 3 + 1], cz0 = pos[c * 3 + 2];
      meshVol += (ax0 * (by0 * cz0 - bz0 * cy0) - ay0 * (bx0 * cz0 - bz0 * cx0) + az0 * (bx0 * cy0 - by0 * cx0)) / 6;
      const ux = bx0 - ax0, uy = by0 - ay0, uz = bz0 - az0;
      const vx = cx0 - ax0, vy = cy0 - ay0, vz = cz0 - az0;
      const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx;
      const gl = Math.hypot(gx, gy, gz);
      if (gl > 1e-12) {
        for (const vi of [a, b, c]) {
          const d = (gx * nrm[vi * 3] + gy * nrm[vi * 3 + 1] + gz * nrm[vi * 3 + 2]) / gl;
          if (d < minNormalDot) minNormalDot = d;
        }
      }
    }
    let boundary = 0, nonManifold = 0, orientMismatch = 0;
    for (const [uk, cnt] of undirEdges) {
      if (cnt === 1) boundary++;
      else if (cnt > 2) nonManifold++;
      else {
        const [u, v] = uk.split('|');
        if ((dirEdges.get(`${u}>${v}`) ?? 0) !== 1 || (dirEdges.get(`${v}>${u}`) ?? 0) !== 1) orientMismatch++;
      }
    }
    let maxSag = 0;
    const faceById = new Map(brep.faces.map(f => [f.id, f]));
    for (const r of mesh.faces) {
      const f = faceById.get(r.faceId);
      if (!f || f.surface.kind !== 'surface' || r.kind === 'planar' || r.kind === 'ruled') continue;
      const t0 = r.indexOffset / 3, tc = r.indexCount / 3;
      for (let t = t0; t < t0 + tc; t++) {
        const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
        const pa = pointAt(pos, a), pb = pointAt(pos, b), pc = pointAt(pos, c);
        for (const pt of [
          [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2],
          [(pb[0] + pc[0]) / 2, (pb[1] + pc[1]) / 2, (pb[2] + pc[2]) / 2],
          [(pc[0] + pa[0]) / 2, (pc[1] + pa[1]) / 2, (pc[2] + pa[2]) / 2],
          [(pa[0] + pb[0] + pc[0]) / 3, (pa[1] + pb[1] + pc[1]) / 3, (pa[2] + pb[2] + pc[2]) / 3],
        ]) {
          const hit = closestPointOnSurface(f.surface, pt);
          if (hit && hit.distance > maxSag) maxSag = hit.distance;
        }
      }
    }
    return { tris: nTris, distinctRadii: radii.size, boundary, nonManifold, orientMismatch, maxSag, minNormalDot, meshVol, exactVol: brepMassProperties(brep, 1).volume };
  };

  // 1) Watch sapphire crystal (revolve of R=105/112 mm shallow arcs, r=18.1 mm, angle=9.93° < 11.25°)
  const cBot = arcCenterBelow(0, 12.1, 18.1, 10.6, 112.0);
  const cTop = arcCenterBelow(18.1, 11.2, 0, 12.8, 105.0);
  const sapphire = revolveProfile({
    id: 'sapphire',
    profile: [
      { kind: 'arc', start: [0, 12.1], center: cBot, direction: 'cw' },
      { kind: 'line', start: [18.1, 10.6] },
      { kind: 'arc', start: [18.1, 11.2], center: cTop, direction: 'ccw' },
      { kind: 'line', start: [0, 12.8] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const mSapphire = auditManifoldAndSag(sapphire, 8);
  assert.ok(mSapphire.distinctRadii >= 6, `sapphire distinctRadii=${mSapphire.distinctRadii} < 6`);
  assert.ok(mSapphire.maxSag < 0.03, `sapphire maxSag=${mSapphire.maxSag} >= 0.03 mm`);
  assert.equal(mSapphire.boundary, 0);
  assert.equal(mSapphire.nonManifold, 0);
  assert.equal(mSapphire.orientMismatch, 0);
  assert.ok(mSapphire.minNormalDot > 0.99, `signed normal dot=${mSapphire.minNormalDot}`);
  assert.ok(Math.abs(mSapphire.meshVol - mSapphire.exactVol) / mSapphire.exactVol < 0.01);

  // 2) Shallow hollow spherical dome (r=18.1, h=2.0, wall=0.7)
  const rOut = 18.1, hOut = 2.0, wall = 0.7;
  const Rdom = (rOut * rOut + hOut * hOut) / (2 * hOut);
  const czDom = hOut - Rdom;
  const Rin = Rdom - wall;
  const rIn = Math.sqrt(Rin * Rin - czDom * czDom);
  const dome = revolveProfile({
    id: 'shallow_dome',
    profile: [
      { kind: 'line', start: [rIn, 0] },
      { kind: 'arc', start: [rOut, 0], center: [0, czDom], direction: 'ccw' },
      { kind: 'line', start: [0, hOut] },
      { kind: 'arc', start: [0, hOut - wall], center: [0, czDom], direction: 'cw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const mDome = auditManifoldAndSag(dome, 8);
  assert.ok(mDome.distinctRadii >= 8, `dome distinctRadii=${mDome.distinctRadii} < 8`);
  assert.ok(mDome.maxSag < 0.03, `dome maxSag=${mDome.maxSag} >= 0.03 mm`);
  assert.equal(mDome.boundary, 0);
  assert.equal(mDome.nonManifold, 0);
  assert.equal(mDome.orientMismatch, 0);
  assert.ok(mDome.minNormalDot > 0.99);

  // 3) Hollow annular shallow meniscus (no polar vertex, r=5..18.1 mm)
  const cBotAnn = arcCenterBelow(5.0, 12.0, 18.1, 10.6, 112.0);
  const cTopAnn = arcCenterBelow(18.1, 11.2, 5.0, 12.6, 105.0);
  const annular = revolveProfile({
    id: 'annular_meniscus',
    profile: [
      { kind: 'arc', start: [5.0, 12.0], center: cBotAnn, direction: 'cw' },
      { kind: 'line', start: [18.1, 10.6] },
      { kind: 'arc', start: [18.1, 11.2], center: cTopAnn, direction: 'ccw' },
      { kind: 'line', start: [5.0, 12.6] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const mAnn = auditManifoldAndSag(annular, 8);
  assert.ok(mAnn.distinctRadii >= 6, `annular distinctRadii=${mAnn.distinctRadii} < 6`);
  assert.ok(mAnn.maxSag < 0.03, `annular maxSag=${mAnn.maxSag} >= 0.03 mm`);
  assert.equal(mAnn.boundary, 0);
  assert.equal(mAnn.nonManifold, 0);
  assert.equal(mAnn.orientMismatch, 0);

  // 4) Scale invariance (10x) & tilted off-origin affine frame (Pillar 2 & 3)
  const sapphire10x = transformBrep(sapphire, { matrix: [10, 0, 0, 0, 10, 0, 0, 0, 10], offset: [0, 0, 0] });
  const m10x = auditManifoldAndSag(sapphire10x, 8, [0, 1, 0], [0, 0, 0], 10);
  assert.equal(m10x.tris, mSapphire.tris);
  assert.equal(m10x.distinctRadii, mSapphire.distinctRadii);
  assert.ok(Math.abs(m10x.maxSag - mSapphire.maxSag * 10) < 1e-4);

  // Rotate +Y axis into [-0.8, 0.6, 0] (tilted off-origin frame)
  const tilted = transformBrep(sapphire, { matrix: [0.6, -0.8, 0, 0.8, 0.6, 0, 0, 0, 1], offset: [50, -30, 20] });
  const mTilted = auditManifoldAndSag(tilted, 8, [-0.8, 0.6, 0], [50, -30, 20]);
  assert.ok(mTilted.distinctRadii >= 6);
  assert.ok(mTilted.maxSag < 0.03);
  assert.equal(mTilted.boundary, 0);
  assert.equal(mTilted.nonManifold, 0);

  // 5) Regular 90° hemisphere, cylinder, and torus must NOT bloat from shallow-arc refinement
  const hemi = revolveProfile({
    id: 'hemi90',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'arc', start: [20, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, 20] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  let refinedOnRegular = 0;
  for (const e of hemi.edges) edgeParameters(e.curve, 8, undefined, e.id, 40, () => { refinedOnRegular++; });
  assert.equal(refinedOnRegular, 0, '90° hemisphere arcs must not trigger shallow-arc refinement');
  const cyl = createCylinderBrep(20, 40, { id: 'cyl_nobloat' });
  for (const e of cyl.edges) edgeParameters(e.curve, 8, undefined, e.id, 56, () => { refinedOnRegular++; });
  assert.equal(refinedOnRegular, 0, 'cylinder arcs must not trigger shallow-arc refinement');

  // 6) Direct helper coverage: non-finite guards + transposed u-shallow & direct polar surfaceTriangles (Pillar 4)
  for (const bad of makeNonFiniteValues()) {
    assert.ok(shallowArcSagittaTol(bad, 8) > 0 && Number.isFinite(shallowArcSagittaTol(bad, 8)));
    assert.ok(shallowArcSagittaTol(40, bad) > 0 && Number.isFinite(shallowArcSagittaTol(40, bad)));
  }
  assert.ok(shallowArcSagittaTol(-10, 0) > 0);
  let refinedFlag = 0;
  for (const e of sapphire.edges) edgeParameters(e.curve, 8, undefined, e.id, 36.3, () => { refinedFlag++; });
  assert.ok(refinedFlag >= 4, `expected >= 4 refined meridian arcs on sapphire crystal, got ${refinedFlag}`);
  // Exercise direct surfaceTriangles(face, rings, step) with default shallowSagittaTol=0 on a polar face
  // AND on a transposed u-shallow surface (degreeU >= 2, turnU < pi/2).
  const domeFace = sapphire.faces.find(f => f.surface.kind === 'surface' && f.surface.degreeV >= 2);
  assert.ok(domeFace);
  const S0 = domeFace.surface;
  const transposedSurf = {
    ...S0,
    id: 'transposed_shallow',
    degreeU: S0.degreeV,
    degreeV: S0.degreeU,
    knotsU: [...S0.knotsV],
    knotsV: [...S0.knotsU],
    controlPoints: S0.controlPoints[0].map((_, j) => S0.controlPoints.map(row => row[j])),
    weights: S0.weights[0].map((_, j) => S0.weights.map(row => row[j])),
  };
  const evalS = (surf, u, v) => {
    const findSpan = (n, p, t, U) => {
      if (t >= U[n + 1]) return n;
      let lo = p, hi = n + 1, mid = (lo + hi) >> 1;
      while (t < U[mid] || t >= U[mid + 1]) { if (t < U[mid]) hi = mid; else lo = mid; mid = (lo + hi) >> 1; }
      return mid;
    };
    const basis = (i, t, p, U) => {
      const N = new Array(p + 1).fill(0); N[0] = 1;
      const left = new Array(p + 1).fill(0), right = new Array(p + 1).fill(0);
      for (let j = 1; j <= p; j++) {
        left[j] = t - U[i + 1 - j]; right[j] = U[i + j] - t;
        let saved = 0;
        for (let r = 0; r < j; r++) {
          const tmp = N[r] / (right[r + 1] + left[j - r]);
          N[r] = saved + right[r + 1] * tmp; saved = left[j - r] * tmp;
        }
        N[j] = saved;
      }
      return N;
    };
    const nu = surf.controlPoints.length - 1, nv = surf.controlPoints[0].length - 1;
    const su = findSpan(nu, surf.degreeU, u, surf.knotsU), sv = findSpan(nv, surf.degreeV, v, surf.knotsV);
    const Nu = basis(su, u, surf.degreeU, surf.knotsU), Nv = basis(sv, v, surf.degreeV, surf.knotsV);
    let x = 0, y = 0, z = 0, w = 0;
    for (let a = 0; a <= surf.degreeU; a++) for (let b = 0; b <= surf.degreeV; b++) {
      const cp = surf.controlPoints[su - surf.degreeU + a][sv - surf.degreeV + b];
      const wt = surf.weights[su - surf.degreeU + a][sv - surf.degreeV + b] * Nu[a] * Nv[b];
      x += cp[0] * wt; y += cp[1] * wt; z += cp[2] * wt; w += wt;
    }
    return [x / w, y / w, z / w];
  };
  const ringT = [];
  for (let i = 0; i < 8; i++) ringT.push(evalS(transposedSurf, i / 8, 0));
  for (let j = 0; j < 12; j++) ringT.push(evalS(transposedSurf, 1, j / 12));
  for (let i = 8; i > 0; i--) ringT.push(evalS(transposedSurf, i / 8, 1));
  const resT = surfaceTriangles({ ...domeFace, id: 'f_transposed', surface: transposedSurf }, [ringT], Math.PI / 16);
  assert.equal('crossingRings' in resT, false);
  assert.ok(resT.tris.length >= 60, `transposed polar shallow dome must subdivide smoothly, got ${resT.tris.length} tris`);
});

test('planar multi-hole Constrained Delaunay edge-flip & strict analytic plane normals (#6115)', () => {
  const auditPlanarMesh = (brep, spq = 8) => {
    assert.equal(checkBrep(brep, { strict: true }).valid, true);
    const mesh = tessellateBrep(brep, { segmentsPerQuarter: spq });
    const pos = mesh.positions, nrm = mesh.normals, idx = mesh.indices;
    const welded = weldPositions27(pos, 1e-5);
    const dirEdges = new Map(), undirEdges = new Map();
    let meshVol = 0;
    for (let t = 0; t < idx.length / 3; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      const wa = welded.remap[a], wb = welded.remap[b], wc = welded.remap[c];
      for (const [u, v] of [[wa, wb], [wb, wc], [wc, wa]]) {
        if (u === v) continue;
        dirEdges.set(`${u}>${v}`, (dirEdges.get(`${u}>${v}`) ?? 0) + 1);
        const uk = u < v ? `${u}|${v}` : `${v}|${u}`;
        undirEdges.set(uk, (undirEdges.get(uk) ?? 0) + 1);
      }
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
      const bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2];
      const cx = pos[c * 3], cy = pos[c * 3 + 1], cz = pos[c * 3 + 2];
      meshVol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    }
    let boundary = 0, nonManifold = 0, orientMismatch = 0;
    for (const [uk, cnt] of undirEdges) {
      if (cnt === 1) boundary++;
      else if (cnt > 2) nonManifold++;
      else {
        const [u, v] = uk.split('|');
        if ((dirEdges.get(`${u}>${v}`) ?? 0) !== 1 || (dirEdges.get(`${v}>${u}`) ?? 0) !== 1) orientMismatch++;
      }
    }
    assert.equal(boundary, 0, `expected 0 open boundary edges, got ${boundary}`);
    assert.equal(nonManifold, 0, `expected 0 non-manifold edges, got ${nonManifold}`);
    assert.equal(orientMismatch, 0, `expected 0 orientation mismatches, got ${orientMismatch}`);
    const faceById = new Map(brep.faces.map(f => [f.id, f]));
    const planarStats = [];
    for (const mf of mesh.faces) {
      const f = faceById.get(mf.faceId);
      const pl = f?.surface.kind === 'surface' ? planar(f.surface) : null;
      if (!pl) continue;
      const sgn = f.sense === 'reversed' ? -1 : 1;
      const expN = scale(pl.normal, sgn);
      const e1 = pl.e1, e2 = cross(expN, e1);
      let minAng = 180, maxAspect = 0, minArea = Infinity, signedArea = 0, minNDot = 1;
      const localTris = [];
      const uvByVert = new Map();
      for (let t = 0; t < mf.indexCount / 3; t++) {
        const o = mf.indexOffset + t * 3;
        const a = idx[o], b = idx[o + 1], c = idx[o + 2];
        localTris.push([a, b, c]);
        for (const vi of [a, b, c]) {
          if (!uvByVert.has(vi)) {
            const p = pointAt(pos, vi), d = sub(p, pl.origin);
            uvByVert.set(vi, [dot(d, e1), dot(d, e2)]);
          }
          const vn = pointAt(nrm, vi);
          const nd = dot(vn, expN);
          if (nd < minNDot) minNDot = nd;
        }
        const pa = pointAt(pos, a), pb = pointAt(pos, b), pc = pointAt(pos, c);
        const ab = sub(pb, pa), bc = sub(pc, pb), ca = sub(pa, pc), ac = sub(pc, pa);
        const lab = norm(ab), lbc = norm(bc), lca = norm(ca);
        const g = cross(ab, ac), area2 = norm(g), sArea = 0.5 * dot(g, expN);
        signedArea += sArea;
        if (sArea < minArea) minArea = sArea;
        const maxE = Math.max(lab, lbc, lca);
        const alt = maxE > 0 ? area2 / maxE : 0;
        const aspect = alt > 0 ? maxE / alt : Infinity;
        if (aspect > maxAspect) maxAspect = aspect;
        const ang = (u, v) => Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (norm(u) * norm(v))))) * 180 / Math.PI;
        const triMin = Math.min(ang(ab, ac), ang(scale(ab, -1), bc), ang(ca, scale(bc, -1)));
        if (triMin < minAng) minAng = triMin;
      }
      // Verify 0 remaining strictly Delaunay-violating non-constrained interior edges
      const eMap = new Map();
      for (let t = 0; t < localTris.length; t++) {
        const [a, b, c] = localTris[t];
        for (const [u, v, w] of [[a, b, c], [b, c, a], [c, a, b]]) eMap.set(`${u}>${v}`, w);
      }
      let delaunayViolations = 0;
      for (const [a, b, c] of localTris) {
        for (const [x, y, opp] of [[a, b, c], [b, c, a], [c, a, b]]) {
          const d = eMap.get(`${y}>${x}`);
          if (d === undefined || d === opp) continue;
          if (eMap.has(`${opp}>${d}`) || eMap.has(`${d}>${opp}`)) continue;
          const px = uvByVert.get(x), py = uvByVert.get(y), pc = uvByVert.get(opp), pd = uvByVert.get(d);
          const o2 = (p0, p1, p2) => (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
          if (o2(pc, px, pd) <= 1e-9 || o2(pd, py, pc) <= 1e-9) continue;
          const r0x = px[0] - pd[0], r0y = px[1] - pd[1], r1x = py[0] - pd[0], r1y = py[1] - pd[1], r2x = pc[0] - pd[0], r2y = pc[1] - pd[1];
          const r0_2 = r0x * r0x + r0y * r0y, r1_2 = r1x * r1x + r1y * r1y, r2_2 = r2x * r2x + r2y * r2y;
          const inc = r0_2 * (r1x * r2y - r1y * r2x) + r1_2 * (r2x * r0y - r2y * r0x) + r2_2 * (r0x * r1y - r0y * r1x);
          if (inc > 1e-8 * (r0_2 * r1_2 + r1_2 * r2_2 + r2_2 * r0_2)) delaunayViolations++;
        }
      }
      assert.ok(minArea > 0, `planar face ${mf.faceId} has non-positive triangle area ${minArea}`);
      assert.ok(minNDot >= 1 - 1e-12, `planar face ${mf.faceId} vertex normal signed dot ${minNDot} < 1 - 1e-12`);
      assert.equal(delaunayViolations, 0, `planar face ${mf.faceId} has ${delaunayViolations} Delaunay violations`);
      planarStats.push({ faceId: mf.faceId, loops: f.loops.length, expN, minAng, maxAspect, signedArea, nTris: localTris.length });
    }
    return { mesh, meshVol, exactVol: brepMassProperties(brep, 1).volume, planarStats };
  };

  // 1) Exact #6115 front_panel_streaks chassis (rounded rect extrude + 5 circular holes on -Y front panel)
  const w = 150, h = 80, r = 3.4, hw = w / 2, hh = h / 2;
  const roundedRect = [
    { kind: 'line', start: [-hw + r, -hh] },
    { kind: 'arc', start: [hw - r, -hh], center: [hw - r, -hh + r], direction: 'ccw' },
    { kind: 'line', start: [hw, -hh + r] },
    { kind: 'arc', start: [hw, hh - r], center: [hw - r, hh - r], direction: 'ccw' },
    { kind: 'line', start: [hw - r, hh] },
    { kind: 'arc', start: [-hw + r, hh], center: [-hw + r, hh - r], direction: 'ccw' },
    { kind: 'line', start: [-hw, hh - r] },
    { kind: 'arc', start: [-hw, -hh + r], center: [-hw + r, -hh + r], direction: 'ccw' },
  ];
  let chassis = transformBrep(
    extrudeProfileWithHoles({ id: 'chassis_6115', outer: roundedRect, height: 180 }),
    { matrix: [0, 0, 1, 1, 0, 0, 0, 1, 0], offset: [-90, 0, 45] },
  );
  const rotY = [1, 0, 0, 0, 0, -1, 0, 1, 0];
  for (const [id, cr, ch, cx, cy, cz] of [
    ['vu_cut', 21, 14, -57, -71, 59],
    ['h1', 3.3, 14, -70, -71, 23],
    ['h2', 3.3, 14, -44, -71, 23],
    ['h3', 3.3, 14, -18, -71, 23],
    ['vol_cut', 19, 6, 51, -74, 39.5],
  ]) {
    const cyl = transformBrep(createCylinderBrep(cr, ch, { center: [0, 0, -ch / 2], id }), { matrix: rotY, offset: [cx, cy, cz] });
    chassis = booleanAnalytic(chassis, cyl, 'difference', { id: `sub_${id}` });
  }
  const res6115 = auditPlanarMesh(chassis);
  const frontFace = res6115.planarStats.find(s => s.loops === 6);
  assert.ok(frontFace, 'expected 6-loop -Y front panel face');
  assert.ok(frontFace.minAng >= 0.05, `front panel minAng=${frontFace.minAng} deg < 0.05 deg`);
  assert.ok(frontFace.maxAspect <= 1000, `front panel maxAspect=${frontFace.maxAspect} > 1000`);
  const analyticFrontArea = 180 * (80 - 2 * 3.4) - Math.PI * (21 ** 2 + 3 * 3.3 ** 2 + 19 ** 2);
  assert.ok(Math.abs(frontFace.signedArea - analyticFrontArea) / analyticFrontArea < 0.005, `front area mismatch: ${frontFace.signedArea} vs ${analyticFrontArea}`);
  const sideFace = res6115.planarStats.find(s => s.loops === 1 && s.expN[0] > 0.99);
  assert.ok(sideFace && sideFace.minAng >= 2.0 && sideFace.maxAspect <= 30, `side face quality regression: ${JSON.stringify(sideFace)}`);

  // 2) Non-convex L-shape & U-shape planar faces with multiple holes + makeThroughHolePlate (Pillar 1 & 2)
  const polyToProfile = (pts) => pts.map(p => ({ kind: 'line', start: p }));
  const lPlate0 = extrudeProfileWithHoles({ id: 'l_plate', outer: polyToProfile(makeLShapePolygon2D()), height: 10 });
  const lPlate1 = booleanAnalytic(lPlate0, createCylinderBrep(2.5, 16, { center: [5, 25, -3], id: 'lh1' }), 'difference', { id: 'l_sub1' });
  const lPlate = booleanAnalytic(lPlate1, createCylinderBrep(2.5, 16, { center: [25, 5, -3], id: 'lh2' }), 'difference', { id: 'l_sub2' });
  const resL = auditPlanarMesh(lPlate);
  const lTop = resL.planarStats.find(s => s.loops === 3 && s.expN[2] > 0.99);
  assert.ok(lTop && Math.abs(lTop.signedArea - (signedPolygonArea2D(makeLShapePolygon2D()) - 2 * Math.PI * 6.25)) < 0.5);

  const uPlate0 = extrudeProfileWithHoles({ id: 'u_plate', outer: polyToProfile(makeUShapePolygon2D()), height: 10 });
  const uPlate1 = booleanAnalytic(uPlate0, createCylinderBrep(2.5, 16, { center: [5, 25, -3], id: 'uh1' }), 'difference', { id: 'u_sub1' });
  const uPlate = booleanAnalytic(uPlate1, createCylinderBrep(2.5, 16, { center: [55, 25, -3], id: 'uh2' }), 'difference', { id: 'u_sub2' });
  const resU = auditPlanarMesh(uPlate);
  const uTop = resU.planarStats.find(s => s.loops === 3 && s.expN[2] > 0.99);
  assert.ok(uTop && Math.abs(uTop.signedArea - (signedPolygonArea2D(makeUShapePolygon2D()) - 2 * Math.PI * 6.25)) < 0.5);

  const thPlate = makeThroughHolePlate();
  const resTH = auditPlanarMesh(thPlate);
  assert.ok(Math.abs(resTH.meshVol - resTH.exactVol) / resTH.exactVol < 0.005);

  // 3) Tilted SE(3) off-origin multi-hole planar face (rot=[25,-35,15], at=[100,-50,30]) & scale invariance (Pillar 2 & 3)
  const d2r = Math.PI / 180;
  const rx = 25 * d2r, ry = -35 * d2r, rz = 15 * d2r;
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
  const R = [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
  const tiltedL = transformBrep(lPlate, { matrix: R, offset: [100, -50, 30] });
  const resTilted = auditPlanarMesh(tiltedL);
  const expTiltedTopN = [R[2], R[5], R[8]];
  const tiltedTop = resTilted.planarStats.find(s => s.loops === 3 && dot(s.expN, expTiltedTopN) > 0.999999);
  assert.ok(tiltedTop, 'tilted SE(3) multi-hole planar face must preserve exact rotated outward normal');
  close(tiltedTop.signedArea, lTop.signedArea, 0.05);
  assert.ok(tiltedTop.minAng > 0.05, `tilted multi-hole minAng=${tiltedTop.minAng}`);
  const scaledL = transformBrep(lPlate, { matrix: [10, 0, 0, 0, 10, 0, 0, 0, 10], offset: [0, 0, 0] });
  const resScaled = auditPlanarMesh(scaledL);
  const scaledTop = resScaled.planarStats.find(s => s.loops === 3 && s.expN[2] > 0.99);
  assert.ok(scaledTop);
  close(scaledTop.minAng, lTop.minAng, 1e-6);
  close(scaledTop.maxAspect, lTop.maxAspect, 1e-4);

  // 4) Concentric thin annular ring (r_in=19.8, r_out=20.0) & closely spaced holes (0.3 mm web) (Pillar 1 & 2)
  const ringTube = booleanAnalytic(
    createCylinderBrep(20.0, 10, { center: [0, 0, 0], id: 'ann_out' }),
    createCylinderBrep(19.8, 14, { center: [0, 0, -2], id: 'ann_in' }),
    'difference',
    { id: 'ann_thin' },
  );
  const resAnn = auditPlanarMesh(ringTube);
  const annTop = resAnn.planarStats.find(s => s.loops === 2 && s.expN[2] > 0.99);
  const expAnnArea = Math.PI * (20.0 ** 2 - 19.8 ** 2);
  assert.ok(annTop && Math.abs(annTop.signedArea - expAnnArea) / expAnnArea < 0.01);

  const webBase = createBoxBrep(40, 24, 6, { origin: [-20, -12, 0], id: 'web_box' });
  const web1 = booleanAnalytic(webBase, createCylinderBrep(5, 10, { center: [-5.15, 0, -2], id: 'wh1' }), 'difference', { id: 'web_s1' });
  const web2 = booleanAnalytic(web1, createCylinderBrep(5, 10, { center: [5.15, 0, -2], id: 'wh2' }), 'difference', { id: 'web_s2' });
  const resWeb = auditPlanarMesh(web2);
  const webTop = resWeb.planarStats.find(s => s.loops === 3 && s.expN[2] > 0.99);
  const exact32HoleArea = 16 * 25 * Math.sin(Math.PI / 16);
  assert.ok(webTop && Math.abs(webTop.signedArea - (40 * 24 - 2 * exact32HoleArea)) < 1e-6, `webTop area ${webTop?.signedArea} vs ${40 * 24 - 2 * exact32HoleArea}`);

  // 5) Direct delaunayFlipPlanar CW winding, touching-ring, collinear slivers, non-finite guards & flat NURBS normals (Pillar 2, 3, 4)
  const cwOuter = makeCwPolygon2D([[0, 0], [40, 0], [40, 20], [0, 20]]);
  const ccwHole = [[12, 8], [18, 8], [18, 12], [12, 12]];
  // Flip both to test CW triangulation preservation (signed area strictly conserved)
  const ccwOuter = [[0, 0], [40, 0], [40, 20], [0, 20]];
  const cwHole = [[12, 8], [12, 12], [18, 12], [18, 8]];
  const trisCCW = triangulatePolygonWithHoles(ccwOuter, [cwHole]);
  const ptsCCW = [...ccwOuter, ...cwHole];
  const trisCW = trisCCW.map(([a, b, c]) => [a, c, b]);
  const areaOf = (pts2, ts) => ts.reduce((s, [a, b, c]) => s + 0.5 * ((pts2[b][0] - pts2[a][0]) * (pts2[c][1] - pts2[a][1]) - (pts2[b][1] - pts2[a][1]) * (pts2[c][0] - pts2[a][0])), 0);
  const origAreaCCW = areaOf(ptsCCW, trisCCW);
  delaunayFlipPlanar(ptsCCW, trisCCW, [ccwOuter.length, cwHole.length]);
  delaunayFlipPlanar(ptsCCW, trisCW, [ccwOuter.length, cwHole.length]);
  close(areaOf(ptsCCW, trisCCW), origAreaCCW, 1e-9);
  close(areaOf(ptsCCW, trisCW), -origAreaCCW, 1e-9);
  assert.equal(cwOuter.length, 4);
  assert.equal(ccwHole.length, 4);

  // Collinear boundary sliver elimination & non-finite safety
  const colPts = [[0, 0], [10, 0], [20, 0], [20, 10], [0, 10]];
  const colTris = [[0, 1, 2], [0, 2, 3], [0, 3, 4]];
  eliminatePlanarCollinearSlivers(colPts, colTris);
  assert.ok(colTris.every(([a, b, c]) => (colPts[b][0] - colPts[a][0]) * (colPts[c][1] - colPts[a][1]) - (colPts[b][1] - colPts[a][1]) * (colPts[c][0] - colPts[a][0]) > 1));
  for (const bad of makeNonFiniteValues()) {
    const badPts = [[0, 0], [10, 0], [10, bad], [0, 10]];
    const badTris = [[0, 1, 2], [0, 2, 3]];
    assert.doesNotThrow(() => delaunayFlipPlanar(badPts, badTris, [4]));
  }

  // Higher-degree flat NURBS faces routed through BOTH 'ruled' and 'trimmed' (surfaceTriangles) lock strictly to exact unit plane normal
  const flatDeg2Ruled = {
    kind: 'surface', id: 'flat_deg2_ruled', degreeU: 2, degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1], knotsV: [0, 0, 1, 1],
    controlPoints: [[[0, 0, 5], [0, 20, 5]], [[15, 0, 5], [15, 20, 5]], [[30, 0, 5], [30, 20, 5]]],
    weights: [[1, 1], [1, 1], [1, 1]],
  };
  const flatDeg2Trimmed = {
    kind: 'surface', id: 'flat_deg2_trimmed', degreeU: 2, degreeV: 2,
    knotsU: [0, 0, 0, 1, 1, 1], knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints: [
      [[0, 0, 5], [0, 10, 5], [0, 20, 5]],
      [[15, 0, 5], [15, 10, 5], [15, 20, 5]],
      [[30, 0, 5], [30, 10, 5], [30, 20, 5]],
    ],
    weights: [[1, 1, 1], [1, 1, 1], [1, 1, 1]],
  };
  const unitN = flatPlaneNormal(flatDeg2Ruled);
  assert.ok(unitN && Math.abs(Math.abs(unitN[2]) - 1) < 1e-12);
  assert.equal(flatPlaneNormal(cylinder), null);
  const orientedUp = orientFlatNormal([0, 0, -1], [[0, 0, 5], [10, 0, 5], [0, 10, 5]], [[0, 1, 2]]);
  pointClose(orientedUp, [0, 0, 1], 1e-12);

  const lineCurve = (id, a, b) => ({ kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [a, b], weights: [1, 1] });
  const makeFlatFaceBrep = (id, surf, sense, fiveSided) => {
    const pts5 = fiveSided
      ? [[0, 0, 5], [30, 0, 5], [30, 12, 5], [20, 20, 5], [0, 20, 5]]
      : [[0, 0, 5], [30, 0, 5], [30, 20, 5], [0, 20, 5]];
    const verts = pts5.map((p, i) => ({ id: `${id}_v${i}`, point: p, tolerance: 1e-6 }));
    const edges = pts5.map((p, i) => {
      const ni = (i + 1) % pts5.length;
      return { id: `${id}_e${i}`, curve: lineCurve(`${id}_c${i}`, p, pts5[ni]), vertices: [verts[i].id, verts[ni].id], tolerance: 1e-6 };
    });
    const uses = sense === 'forward'
      ? edges.map(e => ({ edge: e.id, sense: 'forward' }))
      : [...edges].reverse().map(e => ({ edge: e.id, sense: 'reversed' }));
    return buildBrep({
      source: { family: 'test', id },
      vertices: verts,
      edges,
      bodies: [{ id: `${id}_b`, kind: 'sheet', shells: [{ id: `${id}_s`, closed: false, faces: [{ id: `${id}_f`, surface: surf, sense, loops: [{ kind: 'outer', uses }] }] }] }],
      tolerance: 1e-5,
    });
  };
  for (const [id, surf, fiveSided, expectedKind] of [
    ['flat_ruled_fwd', flatDeg2Ruled, false, 'ruled'],
    ['flat_ruled_rev', flatDeg2Ruled, false, 'ruled'],
    ['flat_trim_fwd', flatDeg2Trimmed, true, 'trimmed'],
    ['flat_trim_rev', flatDeg2Trimmed, true, 'trimmed'],
  ]) {
    const sense = id.endsWith('_rev') ? 'reversed' : 'forward';
    const b = makeFlatFaceBrep(id, surf, sense, fiveSided);
    const m = tessellateBrep(b);
    assert.equal(m.faces[0].kind, expectedKind);
    const expN = sense === 'forward' ? [0, 0, 1] : [0, 0, -1];
    for (let v = 0; v < m.normals.length / 3; v++) {
      assert.ok(dot(pointAt(m.normals, v), expN) >= 1 - 1e-12, `${id}: expected exact normal ${expN}, got ${pointAt(m.normals, v)}`);
    }
  }
});

test('curved-meridian revolved glass silhouettes refine to >= 64 circumferential segments without affecting low-q or polygon revolves (#5841)', () => {
  const tube = revolveProfile({
    id: 'glass_tube_5841',
    profile: [
      { kind: 'line', start: [0, 0], end: [11, 0] },
      { kind: 'line', start: [11, 0], end: [11, 30] },
      { kind: 'nurbs', start: [11, 30], end: [0, 46], degree: 3, controlPoints: [[11, 30], [11, 41], [4.5, 45.5], [0, 46]], knots: [0, 0, 0, 0, 1, 1, 1, 1], weights: [1, 1, 1, 1] },
      { kind: 'line', start: [0, 46], end: [0, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });

  const measureRing = (mesh, axisDir, origin) => {
    const a = axisDir;
    const up = Math.abs(a[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const ux = a[1] * up[2] - a[2] * up[1], uy = a[2] * up[0] - a[0] * up[2], uz = a[0] * up[1] - a[1] * up[0];
    const uLen = Math.hypot(ux, uy, uz);
    const e1 = [ux / uLen, uy / uLen, uz / uLen];
    const e2 = [a[1] * e1[2] - a[2] * e1[1], a[2] * e1[0] - a[0] * e1[2], a[0] * e1[1] - a[1] * e1[0]];
    const anglesSet = new Set();
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const dx = mesh.positions[i] - origin[0], dy = mesh.positions[i + 1] - origin[1], dz = mesh.positions[i + 2] - origin[2];
      const h = dx * a[0] + dy * a[1] + dz * a[2];
      const c1 = dx * e1[0] + dy * e1[1] + dz * e1[2];
      const c2 = dx * e2[0] + dy * e2[1] + dz * e2[2];
      if (h >= -0.1 && h <= 30.1 && Math.hypot(c1, c2) > 10.5) {
        anglesSet.add(Math.round(Math.atan2(c2, c1) * 1e4) / 1e4);
      }
    }
    const angles = [...anglesSet].sort((p, q) => p - q);
    let maxGap = 0;
    for (let i = 0; i < angles.length; i++) {
      const gap = i + 1 < angles.length ? angles[i + 1] - angles[i] : (angles[0] + 2 * Math.PI) - angles[i];
      if (gap > maxGap) maxGap = gap;
    }
    const edgeCounts = new Map();
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const tri = [mesh.indices[i], mesh.indices[i + 1], mesh.indices[i + 2]];
      for (let e = 0; e < 3; e++) {
        const pa = pointAt(mesh.positions, tri[e]), pb = pointAt(mesh.positions, tri[(e + 1) % 3]);
        const ka = `${Math.round(pa[0] * 1e5)},${Math.round(pa[1] * 1e5)},${Math.round(pa[2] * 1e5)}`;
        const kb = `${Math.round(pb[0] * 1e5)},${Math.round(pb[1] * 1e5)},${Math.round(pb[2] * 1e5)}`;
        const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        edgeCounts.set(k, (edgeCounts.get(k) ?? 0) + 1);
      }
    }
    let boundary = 0, nonManifold = 0;
    for (const c of edgeCounts.values()) {
      if (c === 1) boundary++;
      else if (c > 2) nonManifold++;
    }
    return { count: angles.length, maxGapDeg: (maxGap * 180) / Math.PI, chordSagMm: 11 * (1 - Math.cos(maxGap / 2)), boundary, nonManifold };
  };

  // Default q=8 upgrades curved-meridian revolve to >= 64 circumferential segments (<= 0.015 mm chordal sagitta)
  const mDef = tessellateBrep(tube);
  const sDef = measureRing(mDef, [0, 1, 0], [0, 0, 0]);
  assert.ok(sDef.count >= 64, `expected >= 64 circumferential angles, got ${sDef.count}`);
  assert.ok(sDef.maxGapDeg <= 5.7, `expected angular gap <= 5.7 deg, got ${sDef.maxGapDeg}`);
  assert.ok(sDef.chordSagMm <= 0.015, `expected chordal sagitta <= 0.015 mm, got ${sDef.chordSagMm}`);
  assert.equal(sDef.boundary, 0);
  assert.equal(sDef.nonManifold, 0);

  // Tilted off-origin affine frame preserves smooth refinement & watertightness (Pillar 2)
  const tilted = transformBrep(tube, { matrix: [0.6, -0.8, 0, 0.8, 0.6, 0, 0, 0, 1], offset: [25, -15, 40] });
  const sTilted = measureRing(tessellateBrep(tilted), [-0.8, 0.6, 0], [25, -15, 40]);
  assert.ok(sTilted.count >= 64);
  assert.equal(sTilted.boundary, 0);
  assert.equal(sTilted.nonManifold, 0);

  // Explicit coarse q=4 (used by section/healing) stays coarse (16 segments), NOT auto-upgraded
  const sLow = measureRing(tessellateBrep(tube, { segmentsPerQuarter: 4 }), [0, 1, 0], [0, 0, 0]);
  assert.equal(sLow.count, 16);

  // Polygon-only hourglass revolve (no degree>=3 curved meridian) stays at 32 segments for canonical q=8
  const hourglass = revolveProfile({
    id: 'poly_hourglass_5841',
    profile: [
      { kind: 'line', start: [4, 0], end: [11, 0] },
      { kind: 'line', start: [11, 0], end: [11, 30] },
      { kind: 'line', start: [11, 30], end: [4, 30] },
      { kind: 'line', start: [4, 30], end: [4, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const sPoly = measureRing(tessellateBrep(hourglass), [0, 1, 0], [0, 0, 0]);
  assert.equal(sPoly.count, 32);
});
