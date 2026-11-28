import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, curveDomain, evaluateCurve, evaluateSurface, faceGeometry, surfaceDomain, type Brep, type CadPartDocument, type CadPartSnapshot, type Curve, type Point } from '@barocss/cad';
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

export type HardwareProof<T extends HardwareCaseId> = T extends 'r12c-connector-usb-c-opening'
  ? ReturnType<typeof verifyConnectorFinal> & { authoredInputUnchanged: true }
  : ReturnType<typeof verifyInternalGearGeometry>;

export function verifyHardwareGeometry<T extends HardwareCaseId>(id: T, input: CadPartDocument, final: CadPartSnapshot, authoredInputBefore: string): HardwareProof<T> {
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
