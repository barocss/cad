import assert from 'node:assert/strict';
import { checkBrep, checkOutput, massPropertiesOf, brepMassProperties, transformBrep, faceGeometry, curveDomain, surfaceDomain, evaluateCurve, evaluateSurfaceD1, type Brep, type BrepFace, type Curve, type Surface, type CadPartSnapshot, type CadPartDocument, type Point } from '@barocss/cad';
const mm = 1e-8, axis = 1e-12, tau = 2 * Math.PI;
// Clone only the mass argument to avoid borrowing the live provider/cache route.
// structuredClone preserves binary64 values, including signed zero; geometry
// admission, contact ownership and rendered B-reps always use untouched originals.
const directQ12Mass = (brep: Brep) => brepMassProperties(structuredClone(brep), 1, { quadratureSegments: 12 });
const close = (a: number, b: number, tolerance = mm) => assert.ok(Number.isFinite(a) && Math.abs(a - b) <= tolerance, `${a} differs from ${b} at ${tolerance}`);
const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, k) => v - b[k]));
const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, v, k) => sum + v * b[k], 0);
const family = (name: string | undefined) => { assert.ok(name); return name.replace(/#[0-9]+$/, ''); };
export const bearingProfiles: Record<string, number[][]> = {
  'b.corner1': [[22.5, 30], [23.5, 30], [23.5, 31]],
  'b.outside': [[23.5, 31], [23.5, 43]],
  'b.corner2': [[23.5, 43], [23.5, 44], [22.5, 44]],
  'b.corner3': [[11, 44], [10, 44], [10, 43]],
  'b.bore': [[10, 43], [10, 31]],
  'b.corner4': [[10, 31], [10, 30], [11, 30]],
};
const corners: Record<string, [number, number]> = { 'b.corner1': [22.5, 31], 'b.corner2': [22.5, 43], 'b.corner3': [11, 43], 'b.corner4': [11, 31] };
interface AngularSpan { start: number; delta: number }
export function circleCertificate(curve: Curve) {
  const p = curve.controlPoints, w = curve.weights, z = p[0][2], radius = Math.hypot(p[0][0], p[0][1]);
  assert.equal(curve.degree, 2); assert.ok(radius > 0 && p.length >= 3 && p.length % 2 === 1 && w.length === p.length);
  const spans: AngularSpan[] = [];
  for (let i = 0; i + 2 < p.length; i += 2) {
    const a = p[i], b = p[i + 2], weight = Math.sqrt((1 + (a[0] * b[0] + a[1] * b[1]) / radius ** 2) / 2);
    assert.ok(weight > 0); close(Math.hypot(a[0], a[1]), radius); close(Math.hypot(b[0], b[1]), radius);
    for (const q of [a, p[i + 1], b]) close(q[2], z);
    close(w[i], 1, axis); close(w[i + 2], 1, axis); close(w[i + 1], weight, axis);
    close(p[i + 1][0], (a[0] + b[0]) / (2 * weight ** 2)); close(p[i + 1][1], (a[1] + b[1]) / (2 * weight ** 2));
    const delta = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
    assert.ok(Math.abs(delta) > 0 && Math.abs(delta) < Math.PI);
    spans.push({ start: Math.atan2(a[1], a[0]), delta });
  }
  const domain = curveDomain(curve), knots = [...new Set(curve.knots)];
  assert.equal(knots.length, (p.length + 1) / 2);
  knots.forEach((k, i) => assert.equal(curve.knots.filter(t => t === k).length, i === 0 || i === knots.length - 1 ? 3 : 2));
  return { radius, z, spans, domain };
}
function fullCoverage(spans: AngularSpan[]) {
  const intervals: number[][] = [];
  let total = 0;
  for (const s of spans) {
    const length = Math.abs(s.delta), start = ((s.start + Math.min(0, s.delta)) % tau + tau) % tau;
    total += length;
    if (start + length <= tau) intervals.push([start, start + length]);
    else intervals.push([start, tau], [0, start + length - tau]);
  }
  close(total, tau, axis);
  intervals.sort((a, b) => a[0] - b[0]); let end = 0;
  for (const [a, b] of intervals) { assert.ok(a <= end + axis, 'Uncovered angular trim interval'); end = Math.max(end, b); }
  close(end, tau, axis); return { total, intervals };
}
function coefficientMatch(actual: Curve, expected: Curve, reversed: boolean) {
  if (actual.degree !== expected.degree || actual.controlPoints.length !== expected.controlPoints.length || actual.knots.length !== expected.knots.length) return false;
  const p = reversed ? [...actual.controlPoints].reverse() : actual.controlPoints, w = reversed ? [...actual.weights].reverse() : actual.weights;
  const [a, b] = curveDomain(actual), [c, d] = curveDomain(expected);
  const knots = reversed ? [...actual.knots].reverse().map(k => a + b - k) : actual.knots;
  return p.every((q, i) => distance(q, expected.controlPoints[i]) <= mm && Math.abs(w[i] - expected.weights[i]) <= axis)
    && knots.every((k, i) => Math.abs((k - a) / (b - a) - (expected.knots[i] - c) / (d - c)) <= axis);
}
function completeIsoTrims(brep: Brep, face: BrepFace, S: Surface) {
  const uLast = S.controlPoints.length - 1, vLast = S.controlPoints[0].length - 1;
  const iso = [
    { degree: S.degreeV, knots: S.knotsV, controlPoints: S.controlPoints[0], weights: S.weights[0] },
    { degree: S.degreeV, knots: S.knotsV, controlPoints: S.controlPoints[uLast], weights: S.weights[uLast] },
    { degree: S.degreeU, knots: S.knotsU, controlPoints: S.controlPoints.map(row => row[0]), weights: S.weights.map(row => row[0]) },
    { degree: S.degreeU, knots: S.knotsU, controlPoints: S.controlPoints.map(row => row[vLast]), weights: S.weights.map(row => row[vLast]) },
  ].map((c, i): Curve => ({ kind: 'curve', id: `comparison-iso${i}`, ...c }));
  assert.equal(face.loops.length, 1); const loop = brep.loops.find(l => l.id === face.loops[0]); assert.ok(loop && loop.kind === 'outer'); assert.equal(loop.coedges.length, 4);
  const used = new Set<number>(), bindings = [];
  for (const id of loop.coedges) {
    const use = brep.coedges.find(c => c.id === id); assert.ok(use); const edge = brep.edges.find(e => e.id === use.edge); assert.ok(edge);
    const matches = iso.flatMap((c, side) => [false, true].filter(reversed => coefficientMatch(edge.curve, c, reversed)).map(reversed => ({ side, reversed })));
    assert.equal(matches.length, 1, 'Every whole native boundary must bind to exactly one complete domain iso-curve'); const match = matches[0]; assert.ok(!used.has(match.side)); used.add(match.side);
    const direction = (match.reversed ? -1 : 1) * (use.sense === 'forward' ? 1 : -1), expected = [-1, 1, 1, -1][match.side] * (face.sense === 'forward' ? 1 : -1); assert.equal(direction, expected);
    const d = curveDomain(edge.curve);
    if (use.pcurve) {
      // The PC follows the stored edge parameter, not the coedge traversal.
      const pc = use.pcurve, D = surfaceDomain(S);
      const endpoints: Point[][] = [
        [[D.u[0], D.v[0], 0], [D.u[0], D.v[1], 0]],
        [[D.u[1], D.v[0], 0], [D.u[1], D.v[1], 0]],
        [[D.u[0], D.v[0], 0], [D.u[1], D.v[0], 0]],
        [[D.u[0], D.v[1], 0], [D.u[1], D.v[1], 0]],
      ];
      const expected = match.reversed ? [...endpoints[match.side]].reverse() : endpoints[match.side];
      assert.equal(pc.degree, 1); assert.equal(pc.controlPoints.length, 2);
      assert.deepEqual(pc.knots, [d[0], d[0], d[1], d[1]]);
      assert.deepEqual(curveDomain(pc), d);
      assert.equal(pc.weights.length, 2); assert.ok(pc.weights[0] > 0);
      assert.equal(pc.weights[0], pc.weights[1]);
      pc.controlPoints.forEach((q, i) => q.forEach((v, k) => close(v, expected[i][k], axis)));
    }
    bindings.push({ use: use.id, edge: edge.id, side: match.side, edgeReversedToIso: match.reversed, useSense: use.sense, pcurve: use.pcurve });
  }
  assert.equal(used.size, 4); return bindings;
}
function tensorProfile(face: BrepFace, expected: number[][]) {
  const S = face.surface; assert.ok(S.kind === 'surface');
  assert.equal(S.degreeU, 2); assert.equal(S.degreeV, expected.length - 1); assert.equal(S.controlPoints.length, 5);
  assert.deepEqual(S.knotsU, [0, 0, 0, .5, .5, 1, 1, 1]); assert.deepEqual(S.knotsV, expected.length === 3 ? [0, 0, 0, 1, 1, 1] : [0, 0, 1, 1]);
  const angular = S.controlPoints.map(row => [row[0][0] / expected[0][0], row[0][1] / expected[0][0]]), wa = [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1];
  for (const i of [0, 2, 4]) close(Math.hypot(...angular[i]), 1, axis);
  close(angular[0][0] + angular[4][0], 0, axis); close(angular[0][1] + angular[4][1], 0, axis); close(dot(angular[0], angular[2]), 0, axis);
  for (const [i, a, b] of [[1, 0, 2], [3, 2, 4]]) for (let k = 0; k < 2; k++) close(angular[i][k], angular[a][k] + angular[b][k], axis);
  for (let i = 0; i < 5; i++) { assert.equal(S.controlPoints[i].length, expected.length); for (let j = 0; j < expected.length; j++) { const [r, z] = expected[j], p = S.controlPoints[i][j]; close(p[0], r * angular[i][0]); close(p[1], r * angular[i][1]); close(p[2], z); close(S.weights[i][j], wa[i] * (j === 1 && expected.length === 3 ? Math.SQRT1_2 : 1), axis); } }
  const start = Math.atan2(angular[0][1], angular[0][0]), middle = Math.atan2(angular[2][1], angular[2][0]);
  const delta = Math.atan2(Math.sin(middle - start), Math.cos(middle - start));
  return { S, angular, spans: [{ start, delta }, { start: middle, delta }] };
}
function capTrim(brep: Brep, face: BrepFace, z: number, low: number, high: number, normal: number) {
  const g = faceGeometry(face); assert.ok(g.kind === 'plane'); close(g.o[2], z); close(g.n[2], normal, axis); close(g.n[0], 0, axis); close(g.n[1], 0, axis);
  const circles = []; const loops = [];
  for (const loopId of face.loops) {
    const loop = brep.loops.find(l => l.id === loopId); assert.ok(loop); let previous: Point | undefined, first: Point | undefined; const radii = new Set<number>(); const vertices: Point[] = [];
    for (const id of loop.coedges) {
      const use = brep.coedges.find(c => c.id === id); assert.ok(use); const edge = brep.edges.find(e => e.id === use.edge); assert.ok(edge); const d = curveDomain(edge.curve), a = evaluateCurve(edge.curve, use.sense === 'forward' ? d[0] : d[1]), b = evaluateCurve(edge.curve, use.sense === 'forward' ? d[1] : d[0]);
      if (previous) assert.ok(distance(previous, a) <= mm); else first = a; previous = b;
      if (edge.curve.degree === 1) { assert.equal(edge.curve.controlPoints.length, 2); for (const p of edge.curve.controlPoints) { close(p[2], z); const r = Math.hypot(p[0], p[1]); assert.ok(r >= low - mm && r <= high + mm); } close(a[0] * b[1] - a[1] * b[0], 0); }
      else { const circle = circleCertificate(edge.curve); close(circle.z, z); assert.ok(Math.abs(circle.radius - low) <= mm || Math.abs(circle.radius - high) <= mm); const r = Math.abs(circle.radius - low) <= mm ? low : high; radii.add(r); circles.push({ edge: edge.id, radius: r, spans: circle.spans, loop: loop.id }); }
      for (let k = 0; k < 32; k++) vertices.push(evaluateCurve(edge.curve, use.sense === 'forward' ? d[0] + (d[1] - d[0]) * k / 32 : d[1] + (d[0] - d[1]) * k / 32));
    }
    assert.ok(previous && first && distance(previous, first) <= mm);
    const area = vertices.reduce((sum, p, i) => { const q = vertices[(i + 1) % vertices.length]; return sum + (p[0] * q[1] - q[0] * p[1]) / 2; }, 0);
    assert.ok(area * normal * (loop.kind === 'inner' ? -1 : 1) > 0); loops.push({ id: loop.id, kind: loop.kind, radii: [...radii], area });
  }
  assert.ok(circles.some(c => c.radius === high)); if (low > 0) assert.ok(circles.some(c => c.radius === low));
  if (face.loops.length === 1 && low > 0) assert.ok(loops[0].radii.includes(low) && loops[0].radii.includes(high), 'A sector must retain both material radii');
  if (face.loops.length === 2) { assert.equal(loops.filter(l => l.kind === 'outer').length, 1); assert.equal(loops.filter(l => l.kind === 'inner').length, 1); }
  return { z, low, high, normal, loops, circles };
}
const shaftPlanes: Record<string, [number, number, number, number]> = { 's.end0': [0, 0, 12.5, -1], 's.shoulder1': [30, 10, 12.5, 1], 's.groovewall1.1': [44.2, 9.5, 10, 1], 's.groovewall1.2': [45.5, 9.5, 10, -1], 's.end1': [80, 0, 10, 1] };
const shaftProfiles: Record<string, number[][]> = { 's.seat1': [[12.5, 0], [12.5, 30]], 's.seat2': [[10, 30], [10, 44.2]], 's.groove1': [[9.5, 44.2], [9.5, 45.5]], 's.seat2.2': [[10, 45.5], [10, 80]] };
export function admitGeometry(brep: Brep, role: 's' | 'h' | 'b') {
  const faces = [], coverage = new Map<string, AngularSpan[]>(); const append = (key: string, spans: AngularSpan[]) => coverage.set(key, [...(coverage.get(key) ?? []), ...spans]);
  for (const face of brep.faces) {
    const g = faceGeometry(face), f = family(face.name); let cap: ReturnType<typeof capTrim> | undefined, iso: ReturnType<typeof completeIsoTrims> | undefined;
    if (role === 'h') {
      if (g.kind === 'plane') { const z = Math.abs(g.o[2] - 28) <= mm ? 28 : 48; cap = capTrim(brep, face, z, 23.5, 35, z === 28 ? -1 : 1); for (const r of [23.5, 35]) append(`h-cap-${z}-${r}`, cap.circles.filter(c => c.radius === r).flatMap(c => c.spans)); }
      else {
        assert.ok(g.kind === 'cylinder');
        const radius = Math.abs(g.r - 35) <= mm ? 35 : 23.5;
        close(g.r, radius); close(g.c[0], 0); close(g.c[1], 0);
        close(g.a[0], 0, axis); close(g.a[1], 0, axis); close(Math.abs(g.a[2]), 1, axis);
        assert.equal(g.out, radius === 35 ? 1 : -1);
        const tensor = tensorProfile(face, [[radius, 28], [radius, 48]]);
        iso = completeIsoTrims(brep, face, tensor.S);
        append(`h-cylinder-${radius}`, tensor.spans);
        // Require a complete supplied linear PC on every actual housing boundary.
        assert.ok(iso.every(binding => binding.pcurve));
        const D = surfaceDomain(tensor.S), q = evaluateSurfaceD1(tensor.S, .37 * (D.u[1] - D.u[0]) + D.u[0], (D.v[0] + D.v[1]) / 2);
        const cross = [q.du[1] * q.dv[2] - q.du[2] * q.dv[1], q.du[2] * q.dv[0] - q.du[0] * q.dv[2], q.du[0] * q.dv[1] - q.du[1] * q.dv[0]];
        const length = Math.hypot(...cross), sign = (face.sense === 'forward' ? 1 : -1) * g.out;
        assert.ok(distance(cross.map(v => sign * v / length), [q.point[0] / radius, q.point[1] / radius, 0]) <= mm);
      }
    } else {
      const expected = role === 'b' ? bearingProfiles[f] : shaftProfiles[f];
      if (expected) {
        const tensor = tensorProfile(face, expected); iso = completeIsoTrims(brep, face, tensor.S); append(f, tensor.spans);
        const d = surfaceDomain(tensor.S);
        for (const t of [.25, .5, .75]) { const q = evaluateSurfaceD1(tensor.S, d.u[0] + (d.u[1] - d.u[0]) * .37, d.v[0] + (d.v[1] - d.v[0]) * t), r = Math.hypot(q.point[0], q.point[1]), er = [q.point[0] / r, q.point[1] / r, 0], cross = [q.du[1] * q.dv[2] - q.du[2] * q.dv[1], q.du[2] * q.dv[0] - q.du[0] * q.dv[2], q.du[0] * q.dv[1] - q.du[1] * q.dv[0]], length = Math.hypot(...cross), n = cross.map(v => v * (face.sense === 'forward' ? 1 : -1) / length), center = corners[f], outward = center ? [(r - center[0]) * er[0], (r - center[0]) * er[1], q.point[2] - center[1]] : er.map(v => v * (f === 'b.bore' ? -1 : 1)); assert.ok(distance(n, outward) <= mm); }
      } else { const plane = role === 'b' ? f === 'b.face0' ? [30, 11, 22.5, -1] : f === 'b.face1' ? [44, 11, 22.5, 1] : undefined : shaftPlanes[f]; assert.ok(plane, `Unexpected native family ${f}`); cap = capTrim(brep, face, plane[0], plane[1], plane[2], plane[3]); for (const r of [plane[1], plane[2]].filter(r => r > 0)) append(`${f}-${r}`, cap.circles.filter(c => c.radius === r).flatMap(c => c.spans)); }
    }
    faces.push({ id: face.id, key: face.name ?? face.id, family: f, carrier: g, cap, iso, loops: face.loops });
  }
  const expectedFamilies = role === 'b' ? [...Object.keys(bearingProfiles), 'b.face0', 'b.face1'] : role === 's' ? [...Object.keys(shaftProfiles), ...Object.keys(shaftPlanes)] : null;
  if (expectedFamilies) assert.deepEqual([...new Set(faces.map(f => f.family))].sort(), expectedFamilies.sort());
  const angularCoverage = [...coverage].map(([key, spans]) => ({ key, ...fullCoverage(spans) }));
  return { role, source: brep.source, actualFaces: brep.faces.length, faces, angularCoverage, allNativeEdges: brep.edges.map(e => ({ ...e, ownerIds: brep.faces.filter(f => f.loops.some(id => brep.loops.find(l => l.id === id)!.coedges.some(id => brep.coedges.find(c => c.id === id)!.edge === e.id))).map(f => f.id) })) };
}
export function verifyBearingAssembly(savedOutputs: CadPartSnapshot['outputs'], livePublicObservations: readonly { id: string; publicMass: unknown; directBrepMass: unknown }[]) {
  // Direct q12 observations below use the B-rep itself; the live provider is recorded separately.
  const snapshot = { outputs: savedOutputs };
  assert.deepEqual(snapshot.outputs.map(o => o.id), ['s', 'h', 'b']); const roles = ['s', 'h', 'b'] as const;
  const expected = [{ v: 30394.35914476687, c: [0, 0, 35.633102019933176], genus: 0 }, { v: 42270.129154050665, c: [0, 0, 38], genus: 1 }, { v: 19800.652218059236, c: [0, 0, 37], genus: 1 }];
  const outputs = snapshot.outputs.map((output, i) => { const strict = checkBrep(output.brep, { strict: true }), publicCheck = checkOutput(output), mass = directQ12Mass(output.brep), directMass = mass; assert.ok(strict.valid && publicCheck.valid); assert.equal(strict.counts.bodies, 1); assert.deepEqual(strict.topology.map(({ shells, genus }) => ({ shells, genus })), [{ shells: 1, genus: expected[i].genus }]); assert.ok(output.brep.bodies.every(b => b.kind === 'solid') && output.brep.shells.every(s => s.closed)); close(mass.volume, expected[i].v, expected[i].v * 1e-9); mass.centroid.forEach((v, k) => close(v, expected[i].c[k], 1e-7)); return { id: output.id, representation: output.representation, source: output.brep.source, strict, publicCheck, detachedQ12Mass: mass, directMass, livePublicObservation: livePublicObservations.find(row => row.id === output.id), geometry: admitGeometry(output.brep, roles[i]) }; });
  const shaft = snapshot.outputs[0].shaft, report = snapshot.outputs[2].bearing; assert.ok(shaft && report && report.seat && report.housing); assert.equal(shaft.manufacturingValidated, false); assert.deepEqual(shaft.grooves, [{ index: 1, step: 2, diameter: 19, width: 1.3, from: 44.2 }]);
  assert.deepEqual([report.row, report.designation, report.bore, report.outside, report.width, report.chamfer, report.estimate, report.source, report.notForStructuralCalculation], ['6204', '6204', 20, 47, 14, 1, false, 'B1 (D139): the NSK 6204 page', true]);
  assert.deepEqual([report.seat.step, report.seat.against, report.seat.located, report.housing.covered, report.housing.shoulder], [2, 'start', 'ring groove 1', true, null]); for (const [a, b] of [[report.seat.from, 30], [report.seat.to, 44], [report.seat.shoulder, 25], [report.seat.shoulderFillet, 0], [report.housing.bore, 47]]) close(a, b);
  assert.deepEqual(report.warnings, ['the housing has no shoulder at either face of the bearing: its outer ring is not located (a cover or a ring is not modelled)']); assert.equal(report.shaftFit, undefined); assert.equal(report.housingFit, undefined);
  const baseline = outputs[2].directMass, sourceOperationThreshold = 1e-6 * baseline.volume, nominalSeat = 1e-9 * outputs[0].directMass.volume, nominalHousing = 1e-6;
  for (const value of [report.seat.overlap, report.housing.overlap]) assert.ok(Number.isFinite(value) && value >= 0 && value <= sourceOperationThreshold);
  assert.ok(report.seat.overlap <= nominalSeat, 'Existing nominal seat regression'); assert.ok(report.housing.overlap <= nominalHousing, 'Existing nominal housing regression');
  const original = snapshot.outputs[2].brep, before = JSON.stringify(original), c = baseline.centroid, negatives = [];
  for (const [name, matrix, offset] of [['Z+.01', [1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, .01]], ['centered-X-quarter-turn', [1, 0, 0, 0, 0, -1, 0, 1, 0], [0, c[1] + c[2], c[2] - c[1]]]] as const) { const wrong = transformBrep(original, { matrix, offset }), strict = checkBrep(wrong, { strict: true }), mass = directQ12Mass(wrong); assert.ok(strict.valid); assert.ok(wrong.bodies.every(body => body.kind === 'solid') && wrong.shells.every(shell => shell.closed)); assert.deepEqual(strict.topology.map(({ shells, genus }) => ({ shells, genus })), [{ shells: 1, genus: 1 }]); close(mass.volume, baseline.volume, baseline.volume * 1e-9); mass.centroid.forEach((v, k) => close(v, c[k] + (name === 'Z+.01' && k === 2 ? .01 : 0), 1e-7)); let rejection; try { admitGeometry(wrong, 'b'); } catch (error) { rejection = (error as Error).message; } assert.ok(rejection);
    const bore = wrong.faces.find(face => family(face.name) === 'b.bore');
    const bottom = wrong.faces.find(face => family(face.name) === 'b.face0');
    assert.ok(bore && bottom);
    const boreCarrier = faceGeometry(bore), bottomCarrier = faceGeometry(bottom);
    assert.ok(boreCarrier.kind === 'cylinder' && bottomCarrier.kind === 'plane');
    const axisMatches = Math.abs(boreCarrier.a[0]) <= axis && Math.abs(boreCarrier.a[1]) <= axis && Math.abs(Math.abs(boreCarrier.a[2]) - 1) <= axis;
    const stationMatches = Math.abs(bottomCarrier.o[2] - 30) <= mm && Math.abs(bottomCarrier.n[2] + 1) <= axis;
    assert.ok(!axisMatches || !stationMatches, 'Control must violate the original admitted axis or bottom station.');
    negatives.push({ name, strict, mass, boreCarrier, bottomCarrier, axisMatches, stationMatches, volumeResidual: mass.volume - baseline.volume, centroidResidual: mass.centroid.map((v, k) => v - c[k]), rejection }); }
  assert.equal(JSON.stringify(original), before);
  return { outputs, report, shaft, overlaps: { seat: report.seat.overlap, housing: report.housing.overlap, sourceOperationThreshold, nominalSeat, nominalHousing, origins: 'bearing.ts overlap refusal; r12c-bearing.test.mjs nominal seat/housing checks. Native contact is separate from numerical subtraction.' }, contacts: nativeContacts(outputs.map(output => output.geometry)), negatives, nativeMm: mm, dimensionlessAxisWeight: axis, allThreeOpaqueBodiesRequired: true };
}

function nativeContacts(geometry: ReturnType<typeof admitGeometry>[]) {
  const [shaft, housing, bearing] = geometry;
  const named = (body: typeof shaft, name: string) => {
    const selected = body.faces.filter(face => face.family === name);
    assert.ok(selected.length > 0, `Missing admitted support ${name}`);
    return selected.map(face => ({ id: face.id, name: face.key, carrier: face.carrier, trimBindings: face.iso, cap: face.cap }));
  };
  const cylinders = (body: typeof shaft, radius: number) => {
    const selected = body.faces.filter(face => face.carrier.kind === 'cylinder' && Math.abs(face.carrier.r - radius) <= mm);
    assert.ok(selected.length > 0);
    return selected.map(face => ({ id: face.id, name: face.key, carrier: face.carrier, trimBindings: face.iso }));
  };
  // Native support certificates above prove complete angular coverage and physical
  // radial/axial material ranges. These closed intervals have disjoint interiors.
  const shaftSeat = shaftProfiles['s.seat2'], bearingBore = bearingProfiles['b.bore'];
  const radialZ = [Math.max(shaftSeat[0][1], bearingBore[1][1]), Math.min(shaftSeat[1][1], bearingBore[0][1])];
  close(shaftSeat[0][0], bearingBore[0][0]); assert.ok(radialZ[1] > radialZ[0]);
  const bearingOutside = bearingProfiles['b.outside'], housingRadius = 23.5;
  close(bearingOutside[0][0], housingRadius);
  const housingZ = [Math.max(28, bearingOutside[0][1]), Math.min(48, bearingOutside[1][1])];
  assert.ok(housingZ[1] > housingZ[0]);
  const shaftShoulder = shaftPlanes['s.shoulder1'];
  const bearingBottom = bearing.faces.filter(face => face.family === 'b.face0');
  assert.ok(bearingBottom.every(face => face.cap && Math.abs(face.cap.z - shaftShoulder[0]) <= mm));
  const axialR = [11, Math.min(22.5, shaftShoulder[2])]; assert.ok(axialR[1] > axialR[0]);
  const shaftMaximumRadius = Math.max(...Object.values(shaftProfiles).flatMap(profile => profile.map(point => point[0])));
  const radialGap = housingRadius - shaftMaximumRadius; close(radialGap, 11);
  return {
    shaftBearingRadial: { radius: shaftSeat[0][0], z: radialZ, shaft: named(shaft, 's.seat2'), bearing: named(bearing, 'b.bore'), angularCoverage: bearing.angularCoverage.filter(row => row.key === 'b.bore') },
    shaftBearingAxial: { z: shaftShoulder[0], radialInterval: axialR, shaft: named(shaft, 's.shoulder1'), bearing: named(bearing, 'b.face0') },
    housingBearingRadial: { radius: housingRadius, z: housingZ, housing: cylinders(housing, housingRadius), bearing: named(bearing, 'b.outside'), housingAngularCoverage: housing.angularCoverage.filter(row => row.key === 'h-cylinder-23.5') },
    shaftHousing: { commonZ: [28, 48], shaftMaximumRadius, housingMinimumRadius: housingRadius, minimumRadialGap: radialGap, housing: cylinders(housing, housingRadius), shaft: [...named(shaft, 's.seat1'), ...named(shaft, 's.seat2'), ...named(shaft, 's.groove1'), ...named(shaft, 's.seat2.2')] },
    conclusion: 'Fixed admitted radial/axial material ranges have no positive-volume intersection; contacts are boundary-only. This is separate from reported clamped numerical overlap.',
  };
}

/** Fixed original full assembly; no saved-file, private placement or cache dependency. */
export function verifyBearingFinal(input: CadPartDocument, final: CadPartSnapshot, authoredInputBefore: string) {
  assert.equal(JSON.stringify(input), authoredInputBefore, 'The actual authored input changed.');
  assert.deepEqual(final.document, input);
  const expected = [
    { volume: 30394.35914476687, centroid: [0, 0, 35.633102019933176] },
    { volume: 42270.129154050665, centroid: [0, 0, 38] },
    { volume: 19800.652218059236, centroid: [0, 0, 37] },
  ];
  assert.deepEqual(final.outputs.map(output => output.id), ['s', 'h', 'b']);
  const livePublicObservations = final.outputs.map((output, index) => {
    const publicMass = massPropertiesOf(output, 1), directBrepMass = directQ12Mass(output.brep);
    close(publicMass.volume, expected[index].volume, expected[index].volume * 1e-9);
    publicMass.centroid.forEach((value, axis) => close(value, expected[index].centroid[axis], 1e-7));
    return { id: output.id, publicMass, directBrepMass };
  });
  return { ...verifyBearingAssembly(final.outputs, livePublicObservations), livePublicObservations,
    directMassArgument: 'structuredClone of the actual B-rep only for direct q12 queries; original source/identity/contact admission and rendering retain the untouched actual output.',
    authoredInputUnchanged: true as const, scope: 'Fixed full three-output literal; native admission and numerical overlap are separate. No fit, load, manufacturing, STEP or all-mode certification.' };
}
