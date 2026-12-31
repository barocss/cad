import { verifyBearingFinal } from './hardware-bearing-oracles.js';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, curveDomain, evaluateCurve, evaluateSurface, evaluateSurfaceD1, faceGeometry, surfaceDomain, type Brep, type BrepProjection, type BrepFace, type Surface, type CadPartDocument, type CadPartSnapshot, type Curve, type Point } from '@barocss/cad';
import { hardwareInput, type HardwareCaseId } from './hardware-inputs.js';

const teeth = 40, rim = 50, tip = 38, root = 42.5, height = 10;
const baseRadius = 40 * Math.cos(Math.PI / 9);
const spacePhase = Math.PI / 80 + Math.tan(Math.PI / 9) - Math.PI / 9;
const pitch = 2 * Math.PI / teeth;
const profileCriterion = .0002;
function near(actual: number, expected: number, tolerance = 1e-8, label = 'geometry') {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `Hardware geometry ${label}: ${actual} vs ${expected}, tolerance ${tolerance}`);
}
const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((value, i) => value - b[i]));
const phaseDifference = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const polarPoint = (radius: number, angle: number, z: number): Point => [radius * Math.cos(angle), radius * Math.sin(angle), z];
function spaceHalfAngle(radius: number) {
  const pressure = Math.acos(baseRadius / radius);
  return spacePhase - (Math.tan(pressure) - pressure);
}
/** Independent polar-area quadrature. This is numerical, not an exact involute mass theorem. */
function numericalVolume(intervals: number) {
  const step = (root - tip) / intervals, integrand = (radius: number) => 2 * radius * spaceHalfAngle(radius);
  let sum = integrand(tip) + integrand(root);
  for (let i = 1; i < intervals; i++) sum += (i % 2 ? 4 : 2) * integrand(tip + i * step);
  return height * (Math.PI * (rim * rim - tip * tip) - teeth * step * sum / 3);
}
/** Certify the actual rational quadratic coefficients, weights and knots of each circular span. */
function verifyCircle(curve: Curve, radius: number, z: number) {
  assert.equal(curve.degree, 2);
  assert.equal(curve.controlPoints.length % 2, 1);
  assert.equal(curve.weights.length, curve.controlPoints.length);
  for (let i = 0; i + 2 < curve.controlPoints.length; i += 2) {
    const a = curve.controlPoints[i], middle = curve.controlPoints[i + 1], b = curve.controlPoints[i + 2];
    near(Math.hypot(a[0], a[1]), radius); near(Math.hypot(b[0], b[1]), radius);
    for (const point of [a, middle, b]) near(point[2], z);
    near(curve.weights[i], 1); near(curve.weights[i + 2], 1);
    const weight = Math.sqrt((1 + (a[0] * b[0] + a[1] * b[1]) / radius ** 2) / 2);
    assert.ok(weight > 0); near(curve.weights[i + 1], weight, 1e-12);
    near(middle[0], (a[0] + b[0]) / (2 * weight ** 2));
    near(middle[1], (a[1] + b[1]) / (2 * weight ** 2));
  }
  const knots = [...new Set(curve.knots)];
  assert.equal(knots.length, (curve.controlPoints.length + 1) / 2);
  knots.forEach((knot, i) => assert.equal(curve.knots.filter(value => value === knot).length, i === 0 || i === knots.length - 1 ? 3 : 2));
}
function winding(polygon: readonly Point[], point: readonly number[]) {
  let count = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    const cross = (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
    if (a[1] <= point[1] && b[1] > point[1] && cross > 0) count++;
    if (a[1] > point[1] && b[1] <= point[1] && cross < 0) count--;
  }
  return count;
}

export interface HardwareTipWitness { tooth: number; face: string; edge: string; world: Point }
/** Fixed-case native proof, adapted from the accepted independent internal-gear proof. */
export function verifyHardwareBrep(brep: Brep) {
  assert.deepEqual(brep.source, { family: 'gear', id: 'r' });
  const names = brep.faces.map(face => face.name);
  assert.equal(brep.faces.length, 164); assert.equal(new Set(names).size, 164);
  const coedges = new Map(brep.coedges.map(use => [use.id, use]));
  const loops = new Map(brep.loops.map(loop => [loop.id, loop]));
  const edges = new Map(brep.edges.map(edge => [edge.id, edge]));
  const circles: { face: string; radius: number; out: number }[] = [];
  const tips: HardwareTipWitness[] = [];
  let sampledFlanks = 0, worstSampleDistance = 0;
  for (const face of brep.faces) {
    const match = /^r\.(tip|root|flankL|flankR|rim)#(\d+)$/.exec(face.name ?? '');
    if (!match) continue;
    const role = match[1], tooth = Number(match[2]), angle = (tooth - 1) * pitch;
    assert.ok(tooth >= 1 && tooth <= (role === 'rim' ? 2 : teeth));
    const surface = face.surface;
    assert.equal(surface.kind, 'surface');
    if (surface.kind !== 'surface') throw new Error('Hardware geometry requires the actual native surface.');
    assert.equal(surface.degreeV, 1); assert.deepEqual(surface.knotsV, [0, 0, 1, 1]);
    assert.equal(face.sense, 'forward');
    surface.controlPoints.forEach((column, i) => {
      assert.equal(column.length, 2); near(column[0][2], 0); near(column[1][2], height);
      near(column[0][0], column[1][0]); near(column[0][1], column[1][1]);
      near(surface.weights[i][0], surface.weights[i][1], 1e-14); assert.ok(surface.weights[i][0] > 0);
    });
    const bottom: Curve = { kind: 'curve', id: surface.id, degree: surface.degreeU, knots: surface.knotsU,
      weights: surface.weights.map(column => column[0]), controlPoints: surface.controlPoints.map(column => column[0]) };
    const top: Curve = { ...bottom, controlPoints: surface.controlPoints.map(column => column[1]) };
    const [start, end] = curveDomain(bottom), middle = evaluateCurve(bottom, (start + end) / 2);
    if (role === 'tip' || role === 'root' || role === 'rim') {
      const radius = role === 'tip' ? tip : role === 'root' ? root : rim;
      verifyCircle(bottom, radius, 0); verifyCircle(top, radius, height);
      const carrier = faceGeometry(face);
      assert.equal(carrier.kind, 'cylinder');
      if (carrier.kind !== 'cylinder') throw new Error('Hardware geometry requires the actual cylindrical carrier.');
      near(carrier.r, radius); near(Math.hypot(carrier.c[0], carrier.c[1]), 0);
      near(Math.abs(carrier.a[2]), 1); near(Math.hypot(carrier.a[0], carrier.a[1]), 0);
      assert.equal(carrier.out, role === 'rim' ? 1 : -1);
      if (role !== 'rim') {
        near(phaseDifference(Math.atan2(middle[1], middle[0]), role === 'tip' ? angle : angle - pitch / 2), 0, 1e-10, `${role} phase #${tooth}`);
        const a = evaluateCurve(bottom, start), b = evaluateCurve(bottom, end);
        const width = role === 'tip' ? pitch - 2 * spaceHalfAngle(tip) : 2 * spaceHalfAngle(root);
        near(Math.abs(phaseDifference(Math.atan2(b[1], b[0]), Math.atan2(a[1], a[0]))), width, 1e-10);
      }
      circles.push({ face: face.name!, radius, out: carrier.out });
      if (role === 'tip') {
        const loop = loops.get(face.loops[0]); assert.ok(loop);
        const topEdge = loop.coedges.map(id => { const use = coedges.get(id); assert.ok(use); const edge = edges.get(use.edge); assert.ok(edge); return edge; })
          .find(edge => edge.curve.controlPoints.every(point => Math.abs(point[2] - height) < 1e-10));
        assert.ok(topEdge); verifyCircle(topEdge.curve, tip, height);
        tips.push({ tooth, face: face.name!, edge: topEdge.id, world: polarPoint(tip, angle, height) });
      }
    } else {
      assert.equal(surface.degreeU, 3); assert.equal(surface.controlPoints.length, 7);
      assert.ok(bottom.weights.every(weight => weight === 1));
      const domain = surfaceDomain(surface);
      for (let i = 0; i <= 128; i++) {
        const u = start + (end - start) * i / 128, point = evaluateCurve(bottom, u), radius = Math.hypot(point[0], point[1]);
        assert.ok(radius >= tip - 1e-8 && radius <= root + 1e-8);
        const phase = role === 'flankL' ? angle - pitch / 2 + spaceHalfAngle(radius) : angle + pitch / 2 - spaceHalfAngle(radius);
        const error = distance(point, polarPoint(radius, phase, 0));
        assert.ok(error <= profileCriterion, `Hardware geometry ${face.name} sampled involute distance ${error}`);
        worstSampleDistance = Math.max(worstSampleDistance, error); sampledFlanks++;
        near(distance(evaluateSurface(surface, u, domain.v[1]), [point[0], point[1], height]), 0);
      }
    }
  }
  for (const role of ['tip', 'root', 'flankL', 'flankR']) for (let tooth = 1; tooth <= teeth; tooth++) assert.ok(names.includes(`r.${role}#${tooth}`));
  assert.equal(circles.length, 82); assert.equal(tips.length, teeth);
  const caps = [];
  for (const z of [0, height]) {
    const face = brep.faces.find(candidate => candidate.name === `r.face${z ? 1 : 0}`); assert.ok(face);
    const carrier = faceGeometry(face); assert.equal(carrier.kind, 'plane');
    if (carrier.kind !== 'plane') throw new Error('Hardware geometry requires the actual cap plane.');
    near(carrier.o[2], z); near(carrier.n[0], 0); near(carrier.n[1], 0); near(carrier.n[2], z ? 1 : -1);
    assert.equal(face.loops.length, 2);
    const capLoops = [];
    for (const id of face.loops) {
      const loop = loops.get(id); assert.ok(loop); assert.equal(loop.coedges.length, loop.kind === 'inner' ? 160 : 2);
      const polygon: Point[] = [], edgeIds: string[] = [];
      let previous: Point | undefined, first: Point | undefined;
      for (const id of loop.coedges) {
        const use = coedges.get(id); assert.ok(use); const edge = edges.get(use.edge); assert.ok(edge);
        const [a, b] = curveDomain(edge.curve), forward = use.sense === 'forward';
        const start = evaluateCurve(edge.curve, forward ? a : b), end = evaluateCurve(edge.curve, forward ? b : a);
        if (previous) near(distance(previous, start), 0); else first = start;
        previous = end; edgeIds.push(edge.id);
        for (let i = 0; i < 32; i++) {
          const point = evaluateCurve(edge.curve, forward ? a + (b - a) * i / 32 : b + (a - b) * i / 32);
          near(point[2], z); const radius = Math.hypot(point[0], point[1]); assert.ok(radius >= tip - 1e-8 && radius <= rim + 1e-8);
          polygon.push(point);
        }
      }
      assert.ok(previous && first); near(distance(previous, first), 0);
      const area = polygon.reduce((sum, point, i) => { const next = polygon[(i + 1) % polygon.length]; return sum + (point[0] * next[1] - point[1] * next[0]) / 2; }, 0);
      assert.ok(area * (z ? 1 : -1) * (loop.kind === 'outer' ? 1 : -1) > 0);
      const axisWinding = winding(polygon, [0, 0]), materialWinding = winding(polygon, [46, 0]);
      assert.notEqual(axisWinding, 0); assert.equal(materialWinding, loop.kind === 'inner' ? 0 : axisWinding);
      if (z === height && loop.kind === 'inner') for (const witness of tips) assert.ok(edgeIds.includes(witness.edge));
      capLoops.push({ kind: loop.kind, edgeCount: edgeIds.length, sampledSignedArea: area, axisWinding, materialWinding });
    }
    caps.push({ face: face.name!, z, normal: carrier.n, loops: capLoops });
  }
  return { circles, tips: tips.sort((a, b) => a.tooth - b.tooth), caps,
    flanks: { faceCount: 80, samples: sampledFlanks, worstSampleDistance, criterion: profileCriterion,
      limit: 'Finite same-radius cubic/involute samples; no uniform analytic equality or global error theorem.' } };
}

function verifyInternalGearGeometry(id: 'r12b-internal-m2-z40', input: CadPartDocument, final: CadPartSnapshot, authoredInputBefore: string) {
  assert.equal(id, 'r12b-internal-m2-z40');
  assert.equal(JSON.stringify(input), authoredInputBefore, 'The actual authored input changed.');
  assert.deepEqual(input, hardwareInput(id)); assert.deepEqual(final.document, input);
  assert.equal(final.outputs.length, 1);
  const output = final.outputs[0], brep = output.brep;
  assert.equal(output.id, 'r'); assert.equal(output.feature, 'r'); assert.equal(output.representation, 'curved'); assert.equal(output.bodyCount, 1);
  const topology = checkBrep(brep, { strict: true }), mass = brepMassProperties(brep, 1);
  assert.equal(topology.valid, true, topology.issues.join('; ')); assert.equal(topology.counts.bodies, 1);
  assert.deepEqual(topology.topology.map(({ shells, genus }) => ({ shells, genus })), [{ shells: 1, genus: 1 }]);
  assert.ok(brep.bodies.every(body => body.kind === 'solid')); assert.ok(brep.shells.every(shell => shell.closed));
  near(mass.volume, 28083.5838, 28083.5838 * 2e-5, 'source numerical volume');
  mass.centroid.forEach((value, axis) => near(value, [0, 0, 5][axis], 1e-6, 'independent centroid'));
  const coarse = numericalVolume(10000), fine = numericalVolume(20000);
  near(coarse, fine, 1e-7, 'independent N/2N numerical convergence');
  near(fine, 28083.5838, 28083.5838 * 2e-5, 'independent/source numerical reference');
  near(mass.volume, fine, Math.abs(fine) * 2e-5, 'native/independent numerical volume');
  const report = output.internalGear; assert.ok(report);
  assert.equal(report.generator, 'internal-gear@0'); assert.equal(report.rootPolicy, 'schematic-corner');
  assert.equal(report.manufacturingValidated, false); assert.equal(report.profileTolerance, profileCriterion); assert.equal(report.flankPieces, 2);
  assert.ok(Number.isFinite(report.profileDeviation) && report.profileDeviation >= 0 && report.profileDeviation <= report.profileTolerance);
  assert.ok(report.diagnostics.some(item => item.code === 'ROOT_TRANSITION_UNVALIDATED' && item.severity === 'warning'));
  assert.equal(report.dimensions.tipDiameter, 76); assert.equal(report.dimensions.rootDiameter, 85); assert.equal(report.dimensions.rimDiameter, 100);
  assert.deepEqual(output.internalGearPlacement, { spec: { module: 2, teeth, faceWidth: height, rimDiameter: 100, toothThicknessReduction: 0 }, center: [0, 0], from: 0, rotation: 0 });
  return { id, topology, mass, nativeSource: brep.source, authoredInputUnchanged: true as const, report,
    numerical: { kind: 'Independent numerical polar-area Simpson quadrature, not exact', coarseN: 10000, fineN: 20000,
      coarseVolume: coarse, fineVolume: fine, convergence: Math.abs(fine - coarse), convergenceTolerance: 1e-7,
      nativeRelativeError: Math.abs(mass.volume - fine) / fine, relativeTolerance: 2e-5,
      centroidDerivation: '40-fold XY symmetry and straight extrusion z in [0,10].' },
    geometry: verifyHardwareBrep(brep) };
}


// Fixed connector literal: certified semicircle extrema, not carrier poles or vertex-only bounds.
const connectorEps = 1e-8;
const connectorClose = (a: number, b: number) => assert.ok(Number.isFinite(a) && Math.abs(a - b) <= connectorEps, `${a} differs from ${b}`);
const connectorDistance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((value, axis) => value - b[axis]));

export function verifyConnectorBrep(brep: Brep, insert: boolean) {
  const radius = insert ? 1.2 : 1.28;
  const centers = insert ? [17.075, 22.925] : [17.11, 22.89];
  const cylinders: {
    id: string;
    name: string | undefined;
    g: Extract<ReturnType<typeof faceGeometry>, { kind: 'cylinder' }>;
    loops: readonly string[];
  }[] = [];
  const planes: {
    id: string;
    name: string | undefined;
    g: Extract<ReturnType<typeof faceGeometry>, { kind: 'plane' }>;
    loops: readonly string[];
  }[] = [];
  const circles: {
    id: string;
    name: string | undefined;
    center: Point;
    radius: number;
    curve: Curve;
    midpoint: Point;
  }[] = [];

  for (const face of brep.faces) {
    const g = faceGeometry(face);
    assert.notEqual(g.kind, 'other', 'Unexpected non-plane/cylinder support');
    if (g.kind === 'cylinder') {
      connectorClose(g.r, radius);
      connectorClose(Math.abs(g.a[2]), 1);
      connectorClose(g.c[1], 10);
      assert.ok(centers.some(x => Math.abs(g.c[0] - x) <= connectorEps), 'Wrong stadium axis or center');
      assert.equal(g.out, insert ? 1 : -1);
      cylinders.push({ id: face.id, name: face.name, g, loops: face.loops });
    } else {
      assert.ok(g.kind === 'plane');
      planes.push({ id: face.id, name: face.name, g, loops: face.loops });
    }
  }
  assert.ok(cylinders.length >= 2);
  for (const x of centers) assert.ok(cylinders.some(face => Math.abs(face.g.c[0] - x) <= connectorEps));

  for (const edge of brep.edges) {
    const curve = edge.curve;
    if (curve.degree === 1) continue;
    assert.equal(curve.degree, 2);
    const points = curve.controlPoints, weights = curve.weights;
    assert.ok(weights && weights.length === points.length && points.length >= 3 && points.length % 2 === 1);
    const domain = curveDomain(curve);
    const internal = curve.knots.filter(k => k > domain[0] && k < domain[1]);
    assert.equal(internal.length, points.length - 3);
    assert.ok(internal.every((k, i) => k === internal[i % 2 ? i - 1 : i + 1]));

    const z = points[0][2];
    const cx = centers.find(x => Math.abs(Math.hypot(points[0][0] - x, points[0][1] - 10) - radius) <= connectorEps);
    assert.notEqual(cx, undefined);
    const center: Point = [cx!, 10, z];
    assert.ok((insert ? [3.8, 10.31] : [3.8, 10]).some(station => Math.abs(station - z) <= connectorEps));
    for (let i = 0; i < points.length; i += 2) {
      connectorClose(connectorDistance(points[i], center), radius);
      connectorClose(weights[i], 1);
      connectorClose(points[i][2], z);
    }
    for (let i = 0; i + 2 < points.length; i += 2) {
      const a = points[i].map((value, axis) => value - center[axis]);
      const b = points[i + 2].map((value, axis) => value - center[axis]);
      const dot = a.reduce((sum, value, axis) => sum + value * b[axis], 0);
      const weight = Math.sqrt((1 + dot / radius ** 2) / 2);
      assert.ok(weight > 0);
      connectorClose(weights[i + 1], weight);
      const expectedPole = center.map((value, axis) => value + (a[axis] + b[axis]) / (2 * weight ** 2));
      assert.ok(connectorDistance(points[i + 1], expectedPole) <= connectorEps);
    }
    for (let k = 0; k <= 16; k++) {
      const point = evaluateCurve(curve, domain[0] + (domain[1] - domain[0]) * k / 16);
      connectorClose(Math.hypot(point[0] - cx!, point[1] - 10), radius);
      assert.ok(cx! < 20 ? point[0] <= cx! + connectorEps : point[0] >= cx! - connectorEps, 'Wrong physical semicircle phase');
    }
    const midpoint = evaluateCurve(curve, (domain[0] + domain[1]) / 2);
    const side = cx! < 20 ? -1 : 1;
    assert.ok(connectorDistance(midpoint, [cx! + side * radius, 10, z]) <= connectorEps, 'Certified fixture semicircle midpoint must be its physical X extremum');
    circles.push({ id: edge.id, name: edge.name, center, radius, curve, midpoint });
  }
  assert.ok(circles.length >= 4);
  const vertices = [...brep.vertices.map(vertex => vertex.point), ...circles.map(circle => circle.midpoint)];
  const ranges = [0, 1, 2].map(axis => [Math.min(...vertices.map(point => point[axis])), Math.max(...vertices.map(point => point[axis]))]);
  const expected = insert ? [[15.875, 24.125], [8.8, 11.2], [3.8, 10.31]] : [[0, 40], [0, 20], [0, 10]];
  ranges.forEach((range, axis) => range.forEach((value, bound) => connectorClose(value, expected[axis][bound])));

  const horizontal = planes.filter(face => Math.abs(face.g.n[2]) > 1 - connectorEps);
  assert.ok(horizontal.some(face => Math.abs(face.g.o[2] - 3.8) <= connectorEps), 'Actual pocket floor/insert bottom must exist');
  if (!insert) {
    assert.ok(horizontal.some(face => Math.abs(face.g.o[2] - 10) <= connectorEps && face.loops.length === 2), 'Panel top must retain outer trim and stadium pocket loop');
    assert.ok(horizontal.some(face => Math.abs(face.g.o[2] - 3.8) <= connectorEps && face.g.n[2] > 0), 'Pocket floor must face upward');
  }
  return { cylinders, planes, circles, ranges, modelTolerance: connectorEps };
}

function verifyConnectorFinal(input: CadPartDocument, final: CadPartSnapshot) {
  assert.equal(final.outputs.length, 2);
  assert.deepEqual(final.outputs.map(output => output.id), ['o', 'b']);
  const expected = [
    { v: 7876.347290497422, c: [20, 10, 4.970171433611321] },
    { v: 120.85094617181214, c: [20, 10, 7.055] },
  ];
  const proofs = final.outputs.map((output, index) => {
    const check = checkBrep(output.brep, { strict: true });
    assert.equal(check.valid, true);
    assert.deepEqual(check.topology.map(({ shells, genus }) => ({ shells, genus })), [{ shells: 1, genus: 0 }]);
    const mass = brepMassProperties(output.brep, 1);
    assert.ok(Math.abs(mass.volume - expected[index].v) <= expected[index].v * 1e-10);
    mass.centroid.forEach((value, axis) => assert.ok(Math.abs(value - expected[index].c[axis]) <= 1e-7));
    assert.ok(output.brep.bodies.every(body => body.kind === 'solid') && output.brep.shells.every(shell => shell.closed));
    return { id: output.id, check, geometry: verifyConnectorBrep(output.brep, index === 1), mass: brepMassProperties(output.brep, 1) };
  });
  const report = final.outputs[0].connector, body = final.outputs[1].connectorBody;
  assert.ok(report && body);
  const opening = input.features.find(feature => feature.id === 'o');
  assert.ok(opening && opening.kind === 'connector-opening');
  assert.equal(report.generator, 'connector@0');
  assert.equal(report.row, 'usb-c');
  assert.equal(report.estimate, false);
  assert.equal(report.envelopeOnly, true);
  assert.equal(report.source, opening.row.source);
  assert.deepEqual(report.frame, { origin: [20, 10, 10], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] });
  for (const key of ['width', 'height', 'depth'] as const) connectorClose(report.opening[key], { width: 8.34, height: 2.56, depth: 6.2 }[key]);
  connectorClose(report.body!.gapWidth, .045);
  connectorClose(report.body!.gapHeight, .08);
  connectorClose(report.body!.standsOut, .31);
  for (const [actual, expectedVector] of [
    [report.keepOut!.frame.origin, [14.875, 7.8, 10.31]],
    [report.keepOut!.size, [10.25, 4.4, 15]],
  ] as const) {
    assert.ok(Array.isArray(actual));
    assert.equal(actual.length, 3);
    actual.forEach((value: number, axis: number) => connectorClose(value, expectedVector[axis]));
  }
  connectorClose(report.keepOut!.clearance, 0);
  assert.equal(body.row, 'usb-c');
  connectorClose(body.overlap, 0);
  return { proofs, report, body, scope: 'Fixed literal only; no cached operand, STEP, fit, electrical, or manufacturing certification.' };
}


// Exact fixed-literal shaft native checks.
const shaftMm = 1e-8, shaftAxisTolerance = 1e-12;
const shaftNear = (a: number, b: number, t = shaftMm) => assert.ok(Number.isFinite(a) && Math.abs(a - b) <= t, `${a} differs from ${b} at ${t}`);
const shaftDistance = (a: number[], b: number[]) => Math.hypot(...a.map((v, k) => v - b[k]));
const shaftNames = ['end0', 'chamfer0', 'seat1', 'shoulder1', 'fillet1', 'seat2', 'fillet2', 'shoulder2', 'seat3', 'chamfer1', 'end1'];
const shaftFamily = (name: string | undefined) => { assert.ok(name); return name.replace(/#\d+$/, '').replace(/^sh\./, ''); };
const shaftProfiles: Record<string, number[][]> = { chamfer0: [[11.5, 0], [12.5, 1]], seat1: [[12.5, 1], [12.5, 30]], fillet1: [[11, 30], [10, 30], [10, 31]], seat2: [[10, 31], [10, 68.5]], fillet2: [[10, 68.5], [10, 70], [11.5, 70]], seat3: [[15, 70], [15, 79.5]], chamfer1: [[15, 79.5], [14.5, 80]] };
export function shaftRadius(z: number) {
  if (z <= 1)
    return 11.5 + z;
  if (z <= 30)
    return 12.5;
  if (z <= 31)
    return 11 - Math.sqrt(1 - (z - 31) ** 2);
  if (z <= 68.5)
    return 10;
  if (z <= 70)
    return 11.5 - Math.sqrt(2.25 - (z - 68.5) ** 2);
  if (z <= 79.5)
    return 15;
  return 15 - (z - 79.5);
}
// Meridional radius at each fixed fixture station, not a replacement B-rep.
function shaftBoundary(q: number[], f: string) {
  const r = Math.hypot(q[0], q[1]), z = q[2];
  if (f === 'end0' || f === 'end1' || f.startsWith('shoulder')) {
    const data: Record<string, number[]> = { end0: [0, 0, 11.5], end1: [80, 0, 14.5], shoulder1: [30, 11, 12.5], shoulder2: [70, 11.5, 15] };
    const [a, lo, hi] = data[f];
    shaftNear(z, a);
    assert.ok(r >= lo - shaftMm && r <= hi + shaftMm);
    return;
  }
  const p = shaftProfiles[f];
  assert.ok(p);
  const lo = Math.min(p[0][1], p.at(-1)![1]), hi = Math.max(p[0][1], p.at(-1)![1]);
  assert.ok(z >= lo - shaftMm && z <= hi + shaftMm);
  const station = Math.min(hi, Math.max(lo, z));
  const expected = f.startsWith('seat') ? p[0][0] : f === 'chamfer0' ? 11.5 + station : f === 'chamfer1' ? 15 - (station - 79.5) : f === 'fillet1' ? 11 - Math.sqrt(Math.max(0, 1 - (station - 31) ** 2)) : 11.5 - Math.sqrt(Math.max(0, 2.25 - (station - 68.5) ** 2));
  shaftNear(r, expected);
}
function shaftSensedNormal(surface: Surface, sense: BrepFace['sense'], u: number, v: number) { const d = evaluateSurfaceD1(surface, u, v), a = d.du, b = d.dv, n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], length = Math.hypot(...n), sign = sense === 'forward' ? 1 : -1; return { point: d.point, normal: n.map(x => x * sign / length) }; }
export function verifyShaftBrep(brep: Brep) {
  assert.deepEqual([...new Set(brep.faces.map(f => shaftFamily(f.name)))].sort(), [...shaftNames].sort());
  const inventory = [];
  for (const face of brep.faces) {
    const f = shaftFamily(face.name), S = face.surface;
    assert.ok(S.kind === 'surface');
    const geom = faceGeometry(face), profile = shaftProfiles[f];
    let angularHalf: {
      start: Point;
      middle: Point;
      end: Point;
    } | undefined;
    if (!profile) {
      assert.ok(geom.kind === 'plane');
      const z = f === 'end0' ? 0 : f === 'end1' ? 80 : f === 'shoulder1' ? 30 : 70, sign = f === 'end0' || f === 'shoulder2' ? -1 : 1;
      shaftNear(geom.o[2], z);
      shaftNear(geom.n[0], 0, shaftAxisTolerance);
      shaftNear(geom.n[1], 0, shaftAxisTolerance);
      shaftNear(geom.n[2], sign, shaftAxisTolerance);
      for (const row of S.controlPoints)
        for (const p of row)
          shaftNear(p[2], z);
    }
    else {
      assert.equal(S.degreeU, 2);
      assert.equal(S.degreeV, profile.length - 1);
      assert.equal(S.controlPoints.length, 5);
      assert.deepEqual(S.knotsU, [0, 0, 0, .5, .5, 1, 1, 1]);
      assert.deepEqual(S.knotsV, profile.length === 3 ? [0, 0, 0, 1, 1, 1] : [0, 0, 1, 1]);
      const angular = S.controlPoints.map(row => [row[0][0] / profile[0][0], row[0][1] / profile[0][0]]), wa = [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1];
      angularHalf = { start: [angular[0][0], angular[0][1], 0], middle: [angular[2][0], angular[2][1], 0], end: [angular[4][0], angular[4][1], 0] };
      for (const i of [0, 2, 4])
        shaftNear(Math.hypot(...angular[i]), 1, shaftAxisTolerance);
      shaftNear(angular[0][0] + angular[4][0], 0, shaftAxisTolerance);
      shaftNear(angular[0][1] + angular[4][1], 0, shaftAxisTolerance);
      shaftNear(angular[0][0] * angular[2][0] + angular[0][1] * angular[2][1], 0, shaftAxisTolerance);
      for (const [i, a, b] of [[1, 0, 2], [3, 2, 4]])
        for (let k = 0; k < 2; k++)
          shaftNear(angular[i][k], angular[a][k] + angular[b][k], shaftAxisTolerance);
      for (let i = 0; i < 5; i++) {
        assert.equal(S.controlPoints[i].length, profile.length);
        for (let j = 0; j < profile.length; j++) {
          const [r, z] = profile[j], q = S.controlPoints[i][j];
          shaftNear(q[0], r * angular[i][0]);
          shaftNear(q[1], r * angular[i][1]);
          shaftNear(q[2], z);
          shaftNear(S.weights[i][j], wa[i] * (profile.length === 3 && j === 1 ? Math.SQRT1_2 : 1), shaftAxisTolerance);
        }
      }
      if (f.startsWith('seat')) {
        assert.ok(geom.kind === 'cylinder');
        shaftNear(geom.r, profile[0][0]);
        shaftNear(geom.c[0], 0);
        shaftNear(geom.c[1], 0);
        shaftNear(Math.abs(geom.a[2]), 1, shaftAxisTolerance);
        assert.equal(geom.out, 1);
      }
      const domain = surfaceDomain(S);
      for (const t of [.25, .5, .75]) {
        const s = shaftSensedNormal(S, face.sense, domain.u[0] + (domain.u[1] - domain.u[0]) * .37, domain.v[0] + (domain.v[1] - domain.v[0]) * t), q = s.point, r = Math.hypot(q[0], q[1]), er = [q[0] / r, q[1] / r, 0];
        shaftBoundary(q, f);
        let n: number[];
        if (f.startsWith('fillet')) {
          const R = f === 'fillet1' ? 11 : 11.5, zc = f === 'fillet1' ? 31 : 68.5, rho = f === 'fillet1' ? 1 : 1.5;
          n = [(R - r) * er[0] / rho, (R - r) * er[1] / rho, (zc - q[2]) / rho];
        }
        else if (f.startsWith('chamfer'))
          n = [er[0] * Math.SQRT1_2, er[1] * Math.SQRT1_2, (f === 'chamfer0' ? -1 : 1) * Math.SQRT1_2];
        else
          n = er;
        assert.ok(shaftDistance(s.normal, n) <= shaftMm, 'Actual sensed normal differs from physical outward meridian normal');
      }
    }
    for (const loopId of face.loops) {
      const loop = brep.loops.find(l => l.id === loopId);
      assert.ok(loop);
      for (const id of loop.coedges) {
        const use = brep.coedges.find(c => c.id === id);
        assert.ok(use);
        const edge = brep.edges.find(e => e.id === use.edge);
        assert.ok(edge);
        const d = curveDomain(edge.curve);
        for (let k = 0; k <= 16; k++)
          shaftBoundary(evaluateCurve(edge.curve, d[0] + (d[1] - d[0]) * k / 16), f);
      }
    }
    inventory.push({ id: face.id, name: face.name, family: f, angularHalf, sense: face.sense, loops: face.loops, carrier: geom, degree: [S.degreeU, S.degreeV], net: [S.controlPoints.length, S.controlPoints[0].length] });
  }
  return { semanticFamilies: shaftNames, actualFaceCount: brep.faces.length, inventory, nativeMm: shaftMm, dimensionlessAxisWeight: shaftAxisTolerance, actualEdges: brep.edges.map(e => ({ id: e.id, name: e.name, tolerance: e.tolerance, curve: e.curve, ownerIds: brep.faces.filter(face => face.loops.some(loopId => brep.loops.find(loop => loop.id === loopId)?.coedges.some(useId => brep.coedges.find(use => use.id === useId)?.edge === e.id))).map(face => face.id) })) };
}
function verifyShaftFinal(input: CadPartDocument, final: CadPartSnapshot) {
  assert.equal(final.outputs.length, 1);
  const output = final.outputs[0], brep = output.brep;
  const topology = checkBrep(brep, { strict: true }), mass = brepMassProperties(brep, 1);
  assert.equal(topology.valid, true);
  assert.equal(topology.counts.bodies, 1);
  assert.deepEqual(topology.topology.map(({ shells, genus }) => ({ shells, genus })), [{ shells: 1, genus: 0 }]);
  assert.ok(brep.bodies.every(body => body.kind === 'solid') && brep.shells.every(shell => shell.closed));
  shaftNear(mass.volume, 34356.43700341109, 34356.43700341109 * 1e-8);
  mass.centroid.forEach((value, axis) => shaftNear(value, [0, 0, 40.196651745497945][axis], 1e-6));
  const geometry = verifyShaftBrep(brep), report = output.shaft;
  assert.ok(report);
  assert.equal(report.generator, 'shaft@0');
  shaftNear(report.length, 80);
  assert.equal(report.manufacturingValidated, false);
  assert.deepEqual(report.steps, [{ index: 1, diameter: 25, from: 0, to: 30 }, { index: 2, diameter: 20, from: 30, to: 70 }, { index: 3, diameter: 30, from: 70, to: 80 }]);
  assert.deepEqual(report.keyseats, []);
  assert.deepEqual(report.grooves, []);
  assert.deepEqual(report.holes, []);
  assert.deepEqual(report.shoulders, [{ index: 1, at: 30, before: 25, after: 20, fillet: 1 }, { index: 2, at: 70, before: 20, after: 30, fillet: 1.5 }]);
  const feature = input.features[0];
  assert.equal(feature.id, 'sh');
  assert.equal(feature.kind, 'shaft');
  assert.equal('center' in feature ? feature.center : undefined, undefined);
  assert.equal('from' in feature ? feature.from : undefined, undefined);
  assert.equal('rotation' in feature ? feature.rotation : undefined, undefined);
  return { id: 'r12c-shaft-steps-fillets' as const, topology, mass, geometry, report, nativeSource: brep.source, publicOutputKeys: Object.keys(output), authoredInputUnchanged: true as const,
    reference: 'Source numerical Pappus/Simpson 200000 intervals per piece; not a new exact oracle.',
    limits: ['Actual native axis/stations/senses prove authored placement; no private placement field is required.', 'Sampled RIGHT silhouette quality is measured separately; exact continuity is unqualified.', 'No optional machining, STEP or manufacturing certification.'] };
}
/** Fixed RIGHT sample quality, separate from the unchanged native 1e-8 predicates. */
export function verifyShaftRightQuality(native: ReturnType<typeof verifyShaftBrep>, projection: BrepProjection) {
  assert.deepEqual(projection.toward, [1, 0, 0]);
  assert.deepEqual(projection.right, [0, 1, 0]);
  assert.deepEqual(projection.up, [0, 0, 1]);
  const physical = {
    chamfer0: { from: 0, to: 1, limit: .01736930 },
    fillet1: { major: 11, zc: 31, rho: 1, low: -Math.PI, high: -Math.PI / 2, limit: .00237529 },
    fillet2: { major: 11.5, zc: 68.5, rho: 1.5, low: Math.PI / 2, high: Math.PI, limit: .00356355 },
    chamfer1: { from: 79.5, to: 80, limit: .02120460 },
  } as const;
  type SampleFamily = keyof typeof physical;
  const nativeOwners = new Map(native.inventory.map(face => [face.name, face]));
  assert.equal(nativeOwners.size, native.inventory.length);
  const nativeById = new Map(native.inventory.map(face => [face.id, face]));
  assert.equal(nativeById.size, native.inventory.length);
  const expectedCylinders = native.inventory.filter(face => face.family.startsWith('seat') && face.carrier.kind === 'cylinder');
  const creasePairs = new Set(['chamfer0|end0', 'chamfer0|seat1', 'seat1|shoulder1', 'seat3|shoulder2', 'chamfer1|seat3', 'chamfer1|end1']);
  const expectedCreases = native.actualEdges.filter(edge => {
    const owners = edge.ownerIds.map(id => { const face = nativeById.get(id); assert.ok(face); return face.family; });
    return owners.length === 2 && creasePairs.has(owners.sort().join('|'));
  });
  const creaseByKey = new Map(expectedCreases.map(edge => [edge.name ?? edge.id, edge]));
  assert.equal(creaseByKey.size, expectedCreases.length);
  const sampledIds = new Set<string>(), cylinderIds = new Set<string>(), creaseIds = new Set<string>();
  const visibleInkInventory: {
    owner: string;
    kind: 'native-crease' | 'native-cylinder' | 'sampled-profile';
    nativeId: string;
  }[] = [];
  const physicalSide = (face: typeof native.inventory[number]) => {
    const half = face.angularHalf;
    assert.ok(half, 'A sampled/cylinder owner needs an admitted angular half');
    const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, value, axis) => sum + value * b[axis], 0);
    shaftNear(dot(half.start, projection.right), 0, shaftAxisTolerance);
    shaftNear(dot(half.end, projection.right), 0, shaftAxisTolerance);
    shaftNear(dot(half.middle, projection.toward), 0, shaftAxisTolerance);
    const side = dot(half.middle, projection.right);
    shaftNear(Math.abs(side), 1, shaftAxisTolerance);
    return Math.sign(side);
  };
  const rows = [];
  for (const edge of projection.edges) {
    const visible = edge.pieces.filter(piece => piece.visible && piece.ink !== false);
    if (!visible.length)
      continue;
    assert.ok(!edge.faceGuide && !edge.tangent, 'Unexpected visible guide/tangent ink is outside the fixed inventory');
    if (edge.cylinder) {
      const source = edge.cylinder, face = nativeOwners.get(source.face);
      assert.ok(face && expectedCylinders.some(expected => expected.id === face.id), 'Unknown native cylinder source owner');
      assert.ok(!cylinderIds.has(face.id), 'Duplicate native cylinder owner');
      assert.equal(edge.kind, 'silhouette');
      assert.ok(edge.name.startsWith(source.face) && /^~sil[0-9]+$/.test(edge.name.slice(source.face.length)));
      assert.equal(visible.length, 1, 'A cylinder has exactly one visible line');
      const line = visible[0].curve;
      assert.ok(line.kind === 'line');
      const carrier = face.carrier;
      assert.ok(carrier.kind === 'cylinder');
      shaftNear(source.radius, carrier.r);
      source.origin.forEach((value, axis) => shaftNear(value, carrier.c[axis]));
      source.axis.forEach((value, axis) => shaftNear(value, carrier.a[axis], shaftAxisTolerance));
      const side = physicalSide(face), profile = shaftProfiles[face.family];
      assert.ok(profile);
      for (const point of [line.a, line.b])
        shaftNear(point[0], side * carrier.r);
      shaftNear(Math.min(line.a[1], line.b[1]), profile[0][1]);
      shaftNear(Math.max(line.a[1], line.b[1]), profile.at(-1)![1]);
      cylinderIds.add(face.id);
      visibleInkInventory.push({ owner: edge.name, kind: 'native-cylinder', nativeId: face.id });
      continue;
    }
    const crease = creaseByKey.get(edge.name);
    if (crease) {
      assert.ok(!creaseIds.has(crease.id), 'Duplicate native crease owner');
      assert.equal(edge.kind, 'circle');
      assert.ok(edge.circle);
      assert.equal(visible.length, 1, 'A native crease half-circle has one projected line');
      const line = visible[0].curve;
      assert.ok(line.kind === 'line');
      const curve = crease.curve, radius = Math.hypot(curve.controlPoints[0][0], curve.controlPoints[0][1]), z = curve.controlPoints[0][2];
      verifyCircle(curve, radius, z);
      assert.equal(curve.controlPoints.length, 5);
      shaftNear(edge.circle.radius, radius);
      shaftNear(edge.circle.center[0], 0);
      shaftNear(edge.circle.center[1], 0);
      shaftNear(edge.circle.center[2], z);
      shaftNear(edge.circle.normal[0], 0, shaftAxisTolerance);
      shaftNear(edge.circle.normal[1], 0, shaftAxisTolerance);
      shaftNear(Math.abs(edge.circle.normal[2]), 1, shaftAxisTolerance);
      const domain = curveDomain(curve), knot = curve.knots.find(value => value > domain[0] && value < domain[1]);
      assert.notEqual(knot, undefined);
      const extrema = [evaluateCurve(curve, domain[0]), evaluateCurve(curve, knot!), evaluateCurve(curve, domain[1])];
      const angularOwner = crease.ownerIds.map(id => nativeById.get(id)!).find(face => face.angularHalf);
      assert.ok(angularOwner);
      const side = physicalSide(angularOwner);
      shaftNear(extrema[1][1], side * radius);
      const y = extrema.map(point => point[1]);
      shaftNear(Math.min(line.a[0], line.b[0]), Math.min(...y));
      shaftNear(Math.max(line.a[0], line.b[0]), Math.max(...y));
      shaftNear(line.a[1], z);
      shaftNear(line.b[1], z);
      creaseIds.add(crease.id);
      visibleInkInventory.push({ owner: edge.name, kind: 'native-crease', nativeId: crease.id });
      continue;
    }
    assert.equal(edge.kind, 'silhouette', 'Unrecognized visible ink owner');
    const nativeName = edge.name.replace(/~sil[0-9]+$/, '');
    const face = nativeOwners.get(nativeName);
    assert.ok(nativeName !== edge.name && face, 'Every sampled owner must bind to a unique admitted native face');
    assert.ok(Object.hasOwn(physical, face.family), 'No unrelated sampled seam owner is admitted');
    assert.ok(!sampledIds.has(face.id), 'Duplicate sampled native owner');
    assert.equal(visible.length, 1, 'A sampled owner has exactly one complete visible polyline and no extra ink');
    const family = face.family as SampleFamily, shape = physical[family];
    const curve = visible[0].curve;
    const isCone = !('rho' in shape);
    assert.ok(curve.kind === 'polyline' || (isCone && curve.kind === 'line'), 'A sampled owner cannot add or replace ink with a line/arc');
    const P = curve.kind === 'line' ? [curve.a, curve.b] : curve.points;
    assert.ok(P.length >= 2);
    const sign = physicalSide(face);
    assert.ok(P.every(point => Math.sign(point[0]) === sign), 'Sampled chain physical side must match its admitted native half');
    sampledIds.add(face.id);
    visibleInkInventory.push({ owner: edge.name, kind: 'sampled-profile', nativeId: face.id });
    const Q: [
      number,
      number
    ][] = [];
    const angles: number[] = [];
    for (const point of P) {
      assert.ok(point.every(Number.isFinite));
      if ('rho' in shape) {
        let angle = Math.atan2(point[1] - shape.zc, sign * point[0] - shape.major);
        if (family === 'fillet1' && angle > 0)
          angle -= 2 * Math.PI;
        if (family === 'fillet2' && angle < 0)
          angle += 2 * Math.PI;
        angle = Math.max(shape.low, Math.min(shape.high, angle));
        angles.push(angle);
        Q.push([sign * (shape.major + shape.rho * Math.cos(angle)), shape.zc + shape.rho * Math.sin(angle)]);
      }
      else {
        assert.ok(point[1] >= shape.from - shaftMm && point[1] <= shape.to + shaftMm);
        const z = Math.max(shape.from, Math.min(shape.to, point[1]));
        Q.push([sign * shaftRadius(z), z]);
      }
    }
    const residuals = P.map((point, i) => Math.hypot(point[0] - Q[i][0], point[1] - Q[i][1]));
    const vertexCorrectionMaxMm = Math.max(...residuals);
    let circleSagMaxMm = 0, missingTrimTailLengthMm = 0;
    const backtracks: {
      index: number;
      lengthMm: number;
    }[] = [];
    if ('rho' in shape) {
      const direction = angles.at(-1)! >= angles[0] ? 1 : -1;
      for (let i = 1; i < angles.length; i++) {
        const delta = angles[i] - angles[i - 1];
        circleSagMaxMm = Math.max(circleSagMaxMm, shape.rho * (1 - Math.cos(Math.abs(delta) / 2)));
        if (delta * direction < 0)
          backtracks.push({ index: i, lengthMm: Math.abs(delta) * shape.rho });
      }
      // Consecutive closed intervals share endpoints even when a terminal interval backtracks.
      // Their union covers [min(angle),max(angle)]; only the two terminal tails can be missing.
      missingTrimTailLengthMm = shape.rho * (Math.max(0, Math.min(...angles) - shape.low) + Math.max(0, shape.high - Math.max(...angles)));
    }
    else {
      const z = Q.map(point => point[1]), direction = z.at(-1)! >= z[0] ? 1 : -1;
      assert.ok(z.every((value, i) => !i || (value - z[i - 1]) * direction >= 0), 'Native comparison for the cone must cover its line in order');
      missingTrimTailLengthMm = Math.SQRT2 * (Math.max(0, Math.min(...z) - shape.from) + Math.max(0, shape.to - Math.max(...z)));
    }
    const envelopeMm = vertexCorrectionMaxMm + circleSagMaxMm + missingTrimTailLengthMm + shaftMm;
    assert.ok(envelopeMm <= shape.limit, `${edge.name}: measured full-chain envelope exceeds the reviewed fixed-case regression bound`);
    const nativeJoins: [
      number,
      number
    ][] = 'rho' in shape
      ? [shape.low, shape.high].map(angle => [sign * (shape.major + shape.rho * Math.cos(angle)), shape.zc + shape.rho * Math.sin(angle)])
      : [[sign * shaftRadius(shape.from), shape.from], [sign * shaftRadius(shape.to), shape.to]];
    const joins = nativeJoins.map(point => ({
      native: point,
      nearestVertexGapMm: Math.min(...P.map(p => Math.hypot(p[0] - point[0], p[1] - point[1]))),
      nearestEndpointGapMm: Math.min(...[P[0], P.at(-1)!].map(p => Math.hypot(p[0] - point[0], p[1] - point[1]))),
    }));
    rows.push({ owner: edge.name, nativeId: face.id, family, sign, P, Q, residuals, vertexCorrectionMaxMm,
      circleSagMaxMm, missingTrimTailLengthMm, backtracks, joins, nativeReferenceAllowanceMm: shaftMm,
      envelopeMm, reviewedRegressionLimitMm: shape.limit, exactContinuity: false as const });
  }
  assert.equal(rows.length, 8);
  assert.equal(sampledIds.size, 8);
  assert.equal(cylinderIds.size, expectedCylinders.length);
  assert.equal(creaseIds.size, expectedCreases.length);
  assert.equal(expectedCylinders.length, 6);
  assert.equal(expectedCreases.length, 12);
  for (const family of Object.keys(physical))
    for (const sign of [-1, 1])
      assert.equal(rows.filter(row => row.family === family && row.sign === sign).length, 1);
  return { contract: 'POLYLINE_APPROXIMATION' as const, visibleInkInventory, rows, maximumEnvelopeMm: Math.max(...rows.map(row => row.envelopeMm)),
    exactNativePredicatesUnchanged: true, exactRightContinuityQualified: false, rasterFootprintPx: 1.3,
    limits: ['Measured fixed-case envelope, not a universal kernel accuracy guarantee.',
      'Chamfer corner spurs, fillet-seat microgaps and terminal backtrack remain explicit.',
      'Small upper-chamfer CPU probes prove aggregate ink only; distinct SVG/native owners remain separate.',
      'Custom-camera torus contour completeness and exact analytic silhouettes remain unqualified.'] };
}
export type HardwareProof<T extends HardwareCaseId> = T extends 'r12c-bearing-6204-seat' ? ReturnType<typeof verifyBearingFinal> : T extends 'r12c-shaft-steps-fillets' ? ReturnType<typeof verifyShaftFinal> : T extends 'r12c-connector-usb-c-opening' ? ReturnType<typeof verifyConnectorFinal> & {
  authoredInputUnchanged: true;
} : ReturnType<typeof verifyInternalGearGeometry>;
export function verifyHardwareGeometry<T extends HardwareCaseId>(id: T, input: CadPartDocument, final: CadPartSnapshot, authoredInputBefore: string): HardwareProof<T> {
  if (id === 'r12c-bearing-6204-seat') {
    assert.deepEqual(input, hardwareInput(id));
    return verifyBearingFinal(input, final, authoredInputBefore) as HardwareProof<T>;
  }
  if (id === 'r12c-shaft-steps-fillets') {
    assert.equal(JSON.stringify(input), authoredInputBefore, 'The actual authored input changed.');
    assert.deepEqual(input, hardwareInput(id));
    assert.deepEqual(final.document, input);
    return verifyShaftFinal(input, final) as HardwareProof<T>;
  }
  if (id === 'r12c-connector-usb-c-opening') {
    assert.equal(JSON.stringify(input), authoredInputBefore, 'The actual authored input changed.');
    assert.deepEqual(input, hardwareInput(id));
    assert.deepEqual(final.document, input);
    return { ...verifyConnectorFinal(input, final), authoredInputUnchanged: true } as HardwareProof<T>;
  }
  assert.equal(id, 'r12b-internal-m2-z40');
  return verifyInternalGearGeometry('r12b-internal-m2-z40', input, final, authoredInputBefore) as HardwareProof<T>;
}
export type HardwareNativeProof = HardwareProof<HardwareCaseId>;
