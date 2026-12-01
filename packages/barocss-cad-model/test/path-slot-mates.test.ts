import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCurve } from '@barocss/cad';
import { cylinderPart, emptyDoc, rectanglePart, withNode, type PartInstance, type StudioDoc } from '../src/engine/doc';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { faceTableOf, tablesFor } from '../src/assembly/faces';
import { addMate, editMate, solveDoc } from '../src/assembly/edit';
import { BASE, pathLengthOf, projectInstanceOnPathOrSlot, solveAssembly, type FaceTable, type Mate } from '../src/assembly/mates';
import { evaluatePathAtArcLength, segmentsLength, type CurveSegment } from '../src/assembly/pathCurve';
import { rotationMatrix } from '../src/engine/placement';
import { slotSegments } from '../src/sketch/profile';
import { splineOutline } from '../src/sketch/spline';
import { assembly, part } from '../src/api';
import { jointTree } from '../src/robot/joints';

type Vec3 = [number, number, number];
const apply = (m: readonly number[], v: Vec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];
const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const inst = (id: string, doc: StudioDoc, position: Vec3 = [0, 0, 0], rotation: Vec3 = [0, 0, 0]): PartInstance =>
  ({ id, name: id, doc, position, rotation });

/** High-resolution independent composite Simpson arc-length ground truth on a cubic NURBS curve. */
function independentNurbsArcLength(
  seg: Extract<CurveSegment, { kind: 'nurbs' }>,
  tEnd = 1,
  samples = 4096,
): number {
  const curve = { kind: 'curve' as const, id: 'ref', degree: seg.degree, knots: seg.knots, controlPoints: seg.controlPoints, weights: seg.weights };
  const t0 = seg.knots[seg.degree];
  let total = 0;
  let prev = evaluateCurve(curve, t0);
  for (let i = 1; i <= samples; i++) {
    const t = t0 + (tEnd - t0) * i / samples;
    const cur = evaluateCurve(curve, t);
    total += Math.hypot(cur[0] - prev[0], cur[1] - prev[1], cur[2] - prev[2]);
    prev = cur;
  }
  return total;
}

/** Build a slotted rectangular plate (straight slot cut completely through the plate). */
function straightSlottedPlate(w = 100, d = 40, h = 8, a: [number, number] = [20, 20], b: [number, number] = [80, 20], r = 5): StudioDoc {
  let doc = rectanglePart(w, d, h);
  doc = withNode(doc, { kind: 'sketch', profile: 'loop', segments: slotSegments(a, b, r), slot: { a, b, r } });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: h + 2 });
  doc = withNode(doc, { kind: 'translate', parent: { node: 3, side: 'solid' }, offset: [0, 0, -1] });
  doc = withNode(doc, { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 4, side: 'solid' } });
  return doc;
}

/** Build a plate with a circular-arc slot cut completely through it. */
function arcSlottedPlate(w = 120, d = 120, h = 8, center: [number, number] = [60, 60], arcR = 35, slotR = 5, a0Deg = 0, a1Deg = 90): StudioDoc {
  const a0 = a0Deg * Math.PI / 180, a1 = a1Deg * Math.PI / 180;
  const rIn = arcR - slotR, rOut = arcR + slotR;
  const c0: [number, number] = [center[0] + arcR * Math.cos(a0), center[1] + arcR * Math.sin(a0)];
  const c1: [number, number] = [center[0] + arcR * Math.cos(a1), center[1] + arcR * Math.sin(a1)];
  const p0Out: [number, number] = [center[0] + rOut * Math.cos(a0), center[1] + rOut * Math.sin(a0)];
  const p1Out: [number, number] = [center[0] + rOut * Math.cos(a1), center[1] + rOut * Math.sin(a1)];
  const p1In: [number, number] = [center[0] + rIn * Math.cos(a1), center[1] + rIn * Math.sin(a1)];
  const p0In: [number, number] = [center[0] + rIn * Math.cos(a0), center[1] + rIn * Math.sin(a0)];
  const segments = [
    { kind: 'arc' as const, start: p0Out, center, direction: 'ccw' as const },
    { kind: 'arc' as const, start: p1Out, center: c1, direction: 'ccw' as const },
    { kind: 'arc' as const, start: p1In, center, direction: 'cw' as const },
    { kind: 'arc' as const, start: p0In, center: c0, direction: 'ccw' as const },
  ];
  let doc = rectanglePart(w, d, h);
  doc = withNode(doc, { kind: 'sketch', profile: 'loop', segments });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: h + 2 });
  doc = withNode(doc, { kind: 'translate', parent: { node: 3, side: 'solid' }, offset: [0, 0, -1] });
  doc = withNode(doc, { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 4, side: 'solid' } });
  return doc;
}

/** Build a part with a native cubic NURBS S-curve in `doc.direct`. */
function sCurveDoc(pts: [Vec3, Vec3, Vec3, Vec3], withBaseBox = true): StudioDoc {
  const base = withBaseBox ? rectanglePart(140, 100, 4) : emptyDoc();
  const cpStr = pts.map(p => `[${p[0]},${p[1]},${p[2]}]`).join(',');
  const source = `@model track { version: 0; length-unit: mm; @curve #scurve { type: nurbs; degree: 3; knots: [0,0,0,0,1,1,1,1]; control-points: [${cpStr}]; weights: [1,1,1,1]; } }`;
  return {
    ...base,
    direct: {
      sources: { s0: source },
      objects: [{ id: 's_track', name: 'S-Curve Track', source: 's0', geometry: 'scurve' }],
    },
  };
}

test('Path Mate: straight B-rep edge accuracy (<= 1e-4 mm) across free, tangent, up-locked, flip, and clamping', () => {
  const rail = rectanglePart(100, 20, 10);
  const railTable = faceTableOf(rail);
  // Find a 100 mm straight edge along X on the top face (z = 10, y = 0).
  const edgeName = Object.entries(railTable).find(([, f]) =>
    f.kind === 'line' && Math.abs(f.length - 100) < 1e-6 && Math.abs(f.point[2] - 10) < 1e-6 && Math.abs(f.point[1]) < 1e-6,
  )?.[0];
  assert.ok(edgeName, 'expected 100 mm straight top edge on rail');
  const edge = railTable[edgeName] as Extract<FaceTable[string], { kind: 'line' }>;

  const slider = inst('slider', rectanglePart(12, 8, 6), [0, 0, 0], [0, 0, 35]);
  const doc: StudioDoc = { ...rail, instances: [slider] };

  // 1. Free orientation: keeps initial 35° rotation while placing origin:xy onto edge at s = 25 mm.
  const freeMate: Mate = { id: 'm1', kind: 'path', a: { part: BASE, face: edgeName }, b: { part: 'slider', face: 'origin:xy' }, pathDistance: 25, orientation: 'free' };
  const rFree = solveAssembly([slider], [freeMate], tablesFor(doc));
  assert.deepEqual(rFree.problems, []);
  const expected25: Vec3 = [edge.point[0] + edge.axis[0] * 25, edge.point[1] + edge.axis[1] * 25, edge.point[2] + edge.axis[2] * 25];
  assert.ok(dist3(rFree.instances[0].position, expected25) <= 1e-6, `got ${rFree.instances[0].position} vs ${expected25}`);
  assert.deepEqual(rFree.instances[0].rotation, [0, 0, 35], 'free orientation must keep rotation');
  assert.deepEqual(rFree.freedom.slider, { turns: 3, slides: 1 });

  // 2. Tangent orientation at u = 0.75 (s = 75 mm): +X aligns with edge.axis, +Z stays [0,0,1].
  const tanMate: Mate = { ...freeMate, pathDistance: undefined, pathRatio: 0.75, orientation: 'tangent' };
  const rTan = solveAssembly([slider], [tanMate], tablesFor(doc));
  assert.deepEqual(rTan.problems, []);
  const expected75: Vec3 = [edge.point[0] + edge.axis[0] * 75, edge.point[1] + edge.axis[1] * 75, edge.point[2] + edge.axis[2] * 75];
  assert.ok(dist3(rTan.instances[0].position, expected75) <= 1e-6);
  const R = rotationMatrix(rTan.instances[0].rotation);
  assert.ok(dist3(apply(R, [1, 0, 0]), edge.axis) <= 1e-6, 'slider +X must match edge tangent');
  assert.ok(dist3(apply(R, [0, 0, 1]), [0, 0, 1]) <= 1e-6, 'slider +Z must stay upright');
  assert.deepEqual(rTan.freedom.slider, { turns: 0, slides: 1 });

  // 3. Flip reverses tangent direction by 180°.
  const rFlip = solveAssembly([slider], [{ ...tanMate, flip: true }], tablesFor(doc));
  const Rf = rotationMatrix(rFlip.instances[0].rotation);
  assert.ok(dot3(apply(Rf, [1, 0, 0]), edge.axis) < -1 + 1e-6, 'flip must reverse tangent');

  // 4. Out-of-range s/u clamps strictly to [0, L].
  const rLo = solveAssembly([slider], [{ ...tanMate, pathRatio: -0.4 }], tablesFor(doc));
  assert.ok(dist3(rLo.instances[0].position, edge.point) <= 1e-6, 'u < 0 clamps to start');
  const endPt: Vec3 = [edge.point[0] + edge.axis[0] * 100, edge.point[1] + edge.axis[1] * 100, edge.point[2] + edge.axis[2] * 100];
  const rHi = solveAssembly([slider], [{ ...tanMate, pathDistance: 140, pathRatio: undefined }], tablesFor(doc));
  assert.ok(dist3(rHi.instances[0].position, endPt) <= 1e-6, 's > L clamps to end');
});

test('Path Mate: circular arc path arc-length and tangent accuracy (<= 1e-4 mm)', () => {
  const R = 40;
  // Build a quarter-circle circular arc edge directly in a face table and verify exact analytic solve.
  const arcFace: FaceTable[string] = {
    kind: 'circle',
    point: [0, 0, 0],
    axis: [0, 0, 1],
    radius: R,
    ends: [[R, 0, 0], [0, R, 0]],
  };
  const expectedL = (Math.PI / 2) * R;
  assert.ok(Math.abs((pathLengthOf(arcFace) ?? 0) - expectedL) <= 1e-9);

  const tables = (p: string): FaceTable | undefined => p === BASE
    ? { arc: arcFace }
    : { 'origin:xy': { kind: 'plane', point: [0, 0, 0], normal: [0, 0, 1] } };
  const carriage = inst('c', emptyDoc());

  for (const u of [0, 0.25, 0.5, 0.75, 1]) {
    const theta = u * (Math.PI / 2);
    const mate: Mate = { id: 'm1', kind: 'path', a: { part: BASE, face: 'arc' }, b: { part: 'c', face: 'origin:xy' }, pathRatio: u, orientation: 'tangent' };
    const r = solveAssembly([carriage], [mate], tables);
    assert.deepEqual(r.problems, []);
    const pos = r.instances[0].position;
    const expPos: Vec3 = [R * Math.cos(theta), R * Math.sin(theta), 0];
    const expTan: Vec3 = [-Math.sin(theta), Math.cos(theta), 0];
    assert.ok(dist3(pos, expPos) <= 1e-4, `arc pos error at u=${u}: ${dist3(pos, expPos)}`);
    const Rm = rotationMatrix(r.instances[0].rotation);
    assert.ok(dist3(apply(Rm, [1, 0, 0]), expTan) <= 1e-4, `arc tangent error at u=${u}`);
    assert.ok(dist3(apply(Rm, [0, 0, 1]), [0, 0, 1]) <= 1e-6, `arc up error at u=${u}`);
  }
});

test('Path Mate: cubic NURBS S-curve arc-length/tangent precision (<= 1e-4 mm) and twist-free RMF across inflection', () => {
  const cp: [Vec3, Vec3, Vec3, Vec3] = [[0, 0, 0], [40, 50, 0], [80, -50, 0], [120, 0, 0]];
  const trackDoc = sCurveDoc(cp, false);
  const table = faceTableOf(trackDoc);
  const curveFace = table['curve:s_track'];
  assert.ok(curveFace && curveFace.kind === 'curve', 'expected curve:s_track in faceTable');
  const seg = curveFace.segments[0] as Extract<CurveSegment, { kind: 'nurbs' }>;

  // Compare our exact GL8 arc length against 8192-step ground truth.
  const truthLen = independentNurbsArcLength(seg, 1, 8192);
  assert.ok(Math.abs(curveFace.length - truthLen) <= 1e-4, `S-curve length ${curveFace.length} vs truth ${truthLen}`);

  const carriage = inst('car', rectanglePart(14, 8, 6));
  const doc: StudioDoc = { ...trackDoc, instances: [carriage] };
  const curveObj = { kind: 'curve' as const, id: 'ref', degree: seg.degree, knots: seg.knots, controlPoints: seg.controlPoints, weights: seg.weights };

  const normals: Vec3[] = [];
  for (const u of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    const mate: Mate = { id: 'm1', kind: 'path', a: { part: BASE, face: 'curve:s_track' }, b: { part: 'car', face: 'origin:xy' }, pathRatio: u, orientation: 'tangent' };
    const r = solveAssembly([carriage], [mate], tablesFor(doc));
    assert.deepEqual(r.problems, []);
    const pos = r.instances[0].position;
    const Rm = rotationMatrix(r.instances[0].rotation);
    const solvedTan = apply(Rm, [1, 0, 0]);
    const solvedUp = apply(Rm, [0, 0, 1]);
    normals.push(solvedUp);

    // Independent check: verify pos lies on the NURBS curve and its cumulative arc length equals u * L within 1e-4 mm.
    const sample = evaluatePathAtArcLength([seg], u * curveFace.length, 'tangent');
    assert.ok(dist3(pos, sample.point) <= 1e-6);
    // Find parameter t on curve matching pos via bisection on X (strictly monotonic for this S-curve).
    let lo = 0, hi = 1;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) * 0.5;
      if (evaluateCurve(curveObj, mid)[0] < pos[0]) lo = mid; else hi = mid;
    }
    const tFound = (lo + hi) * 0.5;
    const exactPt = evaluateCurve(curveObj, tFound) as Vec3;
    assert.ok(dist3(pos, exactPt) <= 1e-4, `point off curve by ${dist3(pos, exactPt)} mm`);
    const sTruth = independentNurbsArcLength(seg, tFound, 4096);
    assert.ok(Math.abs(sTruth - u * truthLen) <= 1e-4, `arc length error at u=${u}: ${Math.abs(sTruth - u * truthLen)} mm`);

    // Independent central finite-difference tangent check.
    const h = 1e-6;
    const pA = evaluateCurve(curveObj, Math.max(0, tFound - h));
    const pB = evaluateCurve(curveObj, Math.min(1, tFound + h));
    const dLen = Math.hypot(pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2]);
    const fdTan: Vec3 = [(pB[0] - pA[0]) / dLen, (pB[1] - pA[1]) / dLen, (pB[2] - pA[2]) / dLen];
    assert.ok(dist3(solvedTan, fdTan) <= 1e-4, `tangent mismatch at u=${u}: ${dist3(solvedTan, fdTan)}`);
  }

  // Zero RMF flip across the inflection point at u = 0.5.
  for (let i = 1; i < normals.length; i++) {
    assert.ok(dot3(normals[i - 1], normals[i]) > 0.9999, `RMF normal flipped between stations ${i - 1} and ${i}`);
  }
});

test('Path Mate: 3D climbing S-curve up-locked orientation keeps lateral axis horizontal and +Z upward', () => {
  const cp3d: [Vec3, Vec3, Vec3, Vec3] = [[0, 0, 0], [40, 40, 15], [80, -30, 30], [120, 10, 40]];
  const trackDoc = sCurveDoc(cp3d, false);
  const carriage = inst('car', rectanglePart(14, 8, 6));
  const doc: StudioDoc = { ...trackDoc, instances: [carriage] };

  for (const u of [0.1, 0.5, 0.9]) {
    const mate: Mate = {
      id: 'm1', kind: 'path',
      a: { part: BASE, face: 'curve:s_track' },
      b: { part: 'car', face: 'origin:xy' },
      pathRatio: u,
      orientation: 'up-locked',
      upVector: [0, 0, 1],
    };
    const r = solveAssembly([carriage], [mate], tablesFor(doc));
    assert.deepEqual(r.problems, []);
    const Rm = rotationMatrix(r.instances[0].rotation);
    const xAxis = apply(Rm, [1, 0, 0]);
    const yAxis = apply(Rm, [0, 1, 0]);
    const zAxis = apply(Rm, [0, 0, 1]);
    assert.ok(xAxis[2] > 0.05, '3D climbing tangent must pitch upward in Z');
    assert.ok(Math.abs(yAxis[2]) <= 1e-6, `up-locked lateral Y must remain horizontal, got yAxis[2]=${yAxis[2]}`);
    assert.ok(zAxis[2] > 0.7, 'up-locked +Z must remain upright');
  }
});

test('Path Mate: sketch biarc spline curve extraction and traversal', () => {
  const fit: [number, number][] = [[0, 0], [30, 20], [60, -15], [90, 5]];
  const sp = splineOutline(fit, false);
  const sketchDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'polygon',
    points: sp.points,
    outline: { points: sp.points, bulges: sp.bulges, spline: { fit, closed: false } },
  });
  const t = faceTableOf(sketchDoc);
  assert.ok(t['n0.curve'] && t['n0.curve'].kind === 'curve', 'expected sketch spline n0.curve');
  const car = inst('car', rectanglePart(10, 6, 4));
  const doc: StudioDoc = { ...sketchDoc, instances: [car] };
  const r0 = solveAssembly([car], [{ id: 'm1', kind: 'path', a: { part: BASE, face: 'n0.curve' }, b: { part: 'car', face: 'origin:xy' }, pathRatio: 0, orientation: 'tangent' }], tablesFor(doc));
  const r1 = solveAssembly([car], [{ id: 'm1', kind: 'path', a: { part: BASE, face: 'n0.curve' }, b: { part: 'car', face: 'origin:xy' }, pathRatio: 1, orientation: 'tangent' }], tablesFor(doc));
  assert.ok(dist3(r0.instances[0].position, [0, 0, 0]) <= 1e-4);
  assert.ok(dist3(r1.instances[0].position, [90, 5, 0]) <= 1e-4);
});

test('Slot Mate: straight B-rep slot auto-detection, pin travel, coincident pairing, oversized refusal, and end clamping', () => {
  const plate = straightSlottedPlate(100, 40, 8, [20, 20], [80, 20], 5);
  const table = faceTableOf(plate);
  const slotEntry = Object.entries(table).find(([, f]) => f.kind === 'slot');
  assert.ok(slotEntry, `expected auto-detected straight slot in faceTable, keys=${Object.keys(table).join(', ')}`);
  const [slotName, slotFace] = slotEntry;
  assert.equal(slotFace.kind, 'slot');
  assert.equal(slotFace.slotKind, 'straight');
  assert.ok(Math.abs(slotFace.length - 60) <= 1e-4, `expected 60 mm slot length, got ${slotFace.length}`);
  assert.ok(Math.abs(slotFace.radius - 5) <= 1e-4, `expected 5 mm slot radius, got ${slotFace.radius}`);

  const pin = inst('pin', cylinderPart(4.5, 20), [50, 50, 30]);
  const doc: StudioDoc = { ...plate, instances: [pin] };
  const mates: Mate[] = [
    { id: 'm1', kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'pin', face: 'n1.bottom' } },
    { id: 'm2', kind: 'slot', a: { part: BASE, face: slotName }, b: { part: 'pin', face: 'n1.side0' }, pathRatio: 0.5 },
  ];
  const rMid = solveAssembly([pin], mates, tablesFor(doc));
  assert.deepEqual(rMid.problems, []);
  assert.ok(dist3(rMid.instances[0].position, [50, 20, 8]) <= 1e-4, `mid position ${rMid.instances[0].position}`);
  assert.deepEqual(rMid.freedom.pin, { turns: 1, slides: 1 });

  // Driven clamping beyond both ends: u = -0.5 and u = 1.5 clamp strictly to [20, 20, 8] and [80, 20, 8] (in slot order).
  const rStart = solveAssembly([pin], [mates[0], { ...mates[1], pathRatio: -0.5 }], tablesFor(doc));
  const rEnd = solveAssembly([pin], [mates[0], { ...mates[1], pathRatio: 1.5 }], tablesFor(doc));
  const xs = [rStart.instances[0].position[0], rEnd.instances[0].position[0]].sort((a, b) => a - b);
  assert.ok(Math.abs(xs[0] - 20) <= 1e-4 && Math.abs(xs[1] - 80) <= 1e-4, `clamped ends ${xs}`);
  assert.ok(Math.abs(rStart.instances[0].position[1] - 20) <= 1e-4 && Math.abs(rEnd.instances[0].position[1] - 20) <= 1e-4);

  // Free drag clamping: drag pin far past left (-100) and right (+250) ends.
  const freeSlot: Mate = { id: 'm2', kind: 'slot', a: { part: BASE, face: slotName }, b: { part: 'pin', face: 'n1.side0' } };
  const dragLeft = solveAssembly([{ ...pin, position: [-100, 99, 8] }], [mates[0], freeSlot], tablesFor(doc));
  const dragRight = solveAssembly([{ ...pin, position: [250, -40, 8] }], [mates[0], freeSlot], tablesFor(doc));
  assert.ok(dist3(dragLeft.instances[0].position, [20, 20, 8]) <= 1e-4, `free drag left clamp ${dragLeft.instances[0].position}`);
  assert.ok(dist3(dragRight.instances[0].position, [80, 20, 8]) <= 1e-4, `free drag right clamp ${dragRight.instances[0].position}`);

  // Oversized pin (radius 6 > slot half-width 5) must be refused.
  const bigPin = inst('big', cylinderPart(6, 20));
  const docBig: StudioDoc = { ...plate, instances: [bigPin] };
  const rBig = solveAssembly([bigPin], [{ id: 'm1', kind: 'slot', a: { part: BASE, face: slotName }, b: { part: 'big', face: 'n1.side0' }, pathRatio: 0.5 }], tablesFor(docBig));
  assert.equal(rBig.problems.length, 1);
  assert.match(rBig.problems[0].reason, /exceeds slot half-width/);
});

test('Slot Mate: circular arc B-rep slot auto-detection, arc tracking, and end clamping', () => {
  const arcR = 35, slotR = 5;
  const plate = arcSlottedPlate(120, 120, 8, [60, 60], arcR, slotR, 0, 90);
  const table = faceTableOf(plate);
  const slotEntry = Object.entries(table).find(([, f]) => f.kind === 'slot');
  assert.ok(slotEntry, `expected auto-detected arc slot, keys=${Object.keys(table).join(', ')}`);
  const [slotName, slotFace] = slotEntry;
  assert.equal(slotFace.kind, 'slot');
  assert.equal(slotFace.slotKind, 'arc');
  assert.ok(Math.abs(slotFace.length - (Math.PI / 2) * arcR) <= 1e-3, `arc slot length ${slotFace.length}`);

  const pin = inst('pin', cylinderPart(4, 20));
  const doc: StudioDoc = { ...plate, instances: [pin] };
  for (const u of [0, 0.5, 1]) {
    const r = solveAssembly([pin], [
      { id: 'm1', kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'pin', face: 'n1.bottom' } },
      { id: 'm2', kind: 'slot', a: { part: BASE, face: slotName }, b: { part: 'pin', face: 'n1.side0' }, pathRatio: u },
    ], tablesFor(doc));
    assert.deepEqual(r.problems, []);
    const p = r.instances[0].position;
    const rad = Math.hypot(p[0] - 60, p[1] - 60);
    assert.ok(Math.abs(rad - arcR) <= 1e-4, `pin off arc centerline at u=${u}: r=${rad}`);
    assert.ok(Math.abs(p[2] - 8) <= 1e-6);
  }
  // Free drag past the 0° end (to [130, -50, 8]) clamps strictly to the 0° end [95, 60, 8].
  const rClamp0 = solveAssembly([{ ...pin, position: [130, -50, 8] }], [
    { id: 'm1', kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'pin', face: 'n1.bottom' } },
    { id: 'm2', kind: 'slot', a: { part: BASE, face: slotName }, b: { part: 'pin', face: 'n1.side0' } },
  ], tablesFor(doc));
  assert.ok(dist3(rClamp0.instances[0].position, [95, 60, 8]) <= 1e-4, `arc clamp 0° got ${rClamp0.instances[0].position}`);
});

test('Path & Slot Mates: .bcad save/open roundtrip, editMate, Assembly facade, and robot jointTree guard', async () => {
  const plate = straightSlottedPlate(100, 40, 8, [20, 20], [80, 20], 5);
  const track = sCurveDoc([[0, 0, 12], [35, 30, 12], [70, -25, 12], [100, 5, 12]], false);
  const baseDoc: StudioDoc = { ...plate, direct: track.direct };
  const slotName = Object.keys(faceTableOf(baseDoc)).find(k => faceTableOf(baseDoc)[k].kind === 'slot')!;

  const pin = inst('pin', cylinderPart(4, 20));
  const car = inst('car', rectanglePart(12, 8, 6));
  let doc: StudioDoc = { ...baseDoc, instances: [pin, car] };

  // Add both Slot Mate and Path Mate via edit.ts `addMate` and edit via `editMate`.
  const addedSlot = addMate(doc, { kind: 'slot', a: { part: BASE, face: slotName }, b: { part: 'pin', face: 'n1.side0' }, pathRatio: 0.25 });
  doc = addedSlot.doc;
  const addedPath = addMate(doc, { kind: 'path', a: { part: BASE, face: 'curve:s_track' }, b: { part: 'car', face: 'origin:xy' }, pathRatio: 0.5, orientation: 'up-locked', upVector: [0, 0, 1] });
  doc = addedPath.doc;

  // Edit path mate from ratio to exact arc-length distance and verify switching clears the old parameter.
  const edited = editMate(doc, { id: addedPath.mate.id, pathDistance: 30, orientation: 'tangent' });
  doc = edited.doc;
  assert.equal(edited.mate.pathDistance, 30);
  assert.equal(edited.mate.pathRatio, undefined);
  assert.equal(edited.mate.orientation, 'tangent');

  // Verify projection helper matches driven s = 30 mm.
  const proj = projectInstanceOnPathOrSlot(
    doc.instances!.find(i => i.id === 'car')!,
    edited.mate,
    faceTableOf(doc)['curve:s_track'],
    faceTableOf(car.doc)['origin:xy'],
  );
  assert.ok(proj && Math.abs(proj.s - 30) <= 1e-4, `projected s=${proj?.s}`);

  // .bcad save and fresh open roundtrip.
  const bytes = encodeStudioFile(doc);
  const reopened = await readStudioFile(bytes);
  assert.ok(!('error' in reopened), 'error' in reopened ? reopened.error : '');
  assert.deepEqual(reopened.doc.mates, doc.mates);
  const resolvedAgain = solveDoc(reopened.doc);
  assert.deepEqual(resolvedAgain.problems, []);
  for (let i = 0; i < doc.instances!.length; i++) {
    assert.ok(dist3(resolvedAgain.doc.instances![i].position, doc.instances![i].position) <= 1e-6);
    assert.ok(dist3(resolvedAgain.doc.instances![i].rotation, doc.instances![i].rotation) <= 1e-6);
  }

  // Validation refusals: both pathDistance & pathRatio, NaN, invalid orientation, forbidden distance.
  assert.throws(() => addMate(doc, { kind: 'path', a: { part: BASE, face: 'curve:s_track' }, b: { part: 'car', face: 'origin:xy' }, pathDistance: 10, pathRatio: 0.5 }), /VALUE/);
  assert.throws(() => editMate(doc, { id: addedPath.mate.id, orientation: 'bad' as never }), /VALUE/);
  assert.throws(() => editMate(doc, { id: addedSlot.mate.id, distance: 5 }), /VALUE/);

  // Assembly facade works cleanly for path & slot mates.
  const asm = assembly('demo', part('base', baseDoc))
    .addPart('pin', part('pin', cylinderPart(4, 20)))
    .addMate('slot', { part: 'base', face: slotName }, { part: 'pin', face: 'n1.side0' }, { pathRatio: 0.75 });
  assert.deepEqual(asm.problems(), []);

  // Robot jointTree must not crash on assemblies with path/slot mates.
  const tree = jointTree({ instances: doc.instances!, mates: doc.mates!, tables: tablesFor(doc) });
  assert.ok(tree.problems.some(p => p.code === 'MOTION_UNSUPPORTED'));
});
