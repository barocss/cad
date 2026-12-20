// Closed-loop document mate solver tests (`barocss/cad#4845`):
// Verifies that `solveAssembly` and `solveDoc` route anchored closed-loop subgraphs
// (four-bar linkages, crank-sliders, parallel grippers) to `solveClosedLoopMechanism`,
// preserve user-driven crank angles across multi-step sweeps without link separation,
// report residual diagnostics on unreachable loops, and leave unanchored floating loops refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { emptyDoc, rectanglePart, type ModelNode, type PartInstance, type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { rotationMatrix, type Mat3 } from '../src/engine/placement';
import { add, len, sub, type Vec3 } from '../src/engine/vec3';
import { faceTableOf } from '../src/assembly/faces';
import { solveDoc } from '../src/assembly/edit';
import { BASE, solveAssembly, type FaceTable, type Mate } from '../src/assembly/mates';
import { treeOfDoc } from '../src/chat/robot';

type HoleSpec = { axis: 'x' | 'z'; center: [number, number]; radius: number };

function linkBlock(w: number, d: number, h: number, holes: readonly HoleSpec[]): StudioDoc {
  const nodes: ModelNode[] = [
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] } as ModelNode,
    { kind: 'extrude', sketch: 0, height: h } as ModelNode,
  ];
  for (const o of holes) {
    nodes.push({
      kind: 'hole',
      parent: { node: nodes.length - 1, side: 'solid' },
      center: o.center,
      radius: o.radius,
      ...(o.axis !== 'z' ? { axis: o.axis } : {}),
    } as ModelNode);
  }
  return { ...emptyDoc(), nodes };
}

function worldPoint(inst: PartInstance | undefined, local: Vec3): Vec3 {
  if (!inst) return local;
  const R: Mat3 = rotationMatrix(inst.rotation);
  const rotated: Vec3 = [
    R[0] * local[0] + R[1] * local[1] + R[2] * local[2],
    R[3] * local[0] + R[4] * local[1] + R[5] * local[2],
    R[6] * local[0] + R[7] * local[1] + R[8] * local[2],
  ];
  return add(rotated, inst.position);
}

function tablesForDoc(base: StudioDoc, instances: readonly PartInstance[]): (part: string) => FaceTable | undefined {
  const map = new Map<string, FaceTable>([
    [BASE, faceTableOf(base)],
    ...instances.map(i => [i.id, faceTableOf(i.doc)] as [string, FaceTable]),
  ]);
  return (part: string) => map.get(part);
}

/** Rotates a horizontal link around its local pin `localPivot` placed at `worldPivot` to yaw `deg` around +Z. */
function poseAtPinYaw(worldPivot: Vec3, localPivot: Vec3, deg: number): { position: Vec3; rotation: Vec3 } {
  const rotation: Vec3 = [0, 0, deg];
  const R = rotationMatrix(rotation);
  const rLocal: Vec3 = [
    R[0] * localPivot[0] + R[1] * localPivot[1] + R[2] * localPivot[2],
    R[3] * localPivot[0] + R[4] * localPivot[1] + R[5] * localPivot[2],
    R[6] * localPivot[0] + R[7] * localPivot[1] + R[8] * localPivot[2],
  ];
  return {
    position: sub(worldPivot, rLocal),
    rotation,
  };
}

test('#4845: four-bar linkage closes from unaligned horizontal placement (DAG and directed-cycle mates) and drives crank smoothly without link separation', async () => {
  // Ground pins A=(20,20), D=(80,20) -> L0 = 60 mm.
  // Crank L1 = 20 mm, Coupler L2 = 70 mm, Rocker L3 = 50 mm (Grashof crank-rocker: 20 + 70 = 90 < 60 + 50 = 110).
  const base = linkBlock(100, 40, 10, [
    { axis: 'z', center: [20, 20], radius: 2.5 },
    { axis: 'z', center: [80, 20], radius: 2.5 },
  ]);
  const crankDoc = linkBlock(30, 10, 5, [
    { axis: 'z', center: [5, 5], radius: 2.5 },
    { axis: 'z', center: [25, 5], radius: 2.5 },
  ]);
  const couplerDoc = linkBlock(80, 10, 5, [
    { axis: 'z', center: [5, 5], radius: 2.5 },
    { axis: 'z', center: [75, 5], radius: 2.5 },
  ]);
  const rockerDoc = linkBlock(60, 10, 5, [
    { axis: 'z', center: [5, 5], radius: 2.5 },
    { axis: 'z', center: [55, 5], radius: 2.5 },
  ]);

  // Deliberately scattered horizontal initial placements (`rotation: [0, 0, 0]`) as freshly inserted in Studio.
  const initialInstances: PartInstance[] = [
    { id: 'crank', name: 'Crank', doc: crankDoc, position: [0, 0, 20], rotation: [0, 0, 0] },
    { id: 'coupler', name: 'Coupler', doc: couplerDoc, position: [40, 50, 30], rotation: [0, 0, 0] },
    { id: 'rocker', name: 'Rocker', doc: rockerDoc, position: [110, -10, 20], rotation: [0, 0, 0] },
  ];

  // Case A: DAG mate orientation (`base -> crank -> coupler -> rocker` + `base -> rocker`).
  const dagMates: Mate[] = [
    { id: 'Ac', kind: 'concentric', a: { part: BASE, face: 'n2.side0' }, b: { part: 'crank', face: 'n2.side0' } },
    { id: 'Af', kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'crank', face: 'n1.bottom' } },
    { id: 'Bc', kind: 'concentric', a: { part: 'crank', face: 'n3.side0' }, b: { part: 'coupler', face: 'n2.side0' } },
    { id: 'Bf', kind: 'coincident', a: { part: 'crank', face: 'n1.top' }, b: { part: 'coupler', face: 'n1.bottom' } },
    { id: 'Dc', kind: 'concentric', a: { part: BASE, face: 'n3.side0' }, b: { part: 'rocker', face: 'n2.side0' } },
    { id: 'Df', kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'rocker', face: 'n1.bottom' } },
    { id: 'Cc', kind: 'concentric', a: { part: 'coupler', face: 'n3.side0' }, b: { part: 'rocker', face: 'n3.side0' } },
  ];

  // Case B: Directed-cycle mate orientation (`crank -> coupler -> rocker -> crank` cycle in `waiting`!).
  const cycleMates: Mate[] = [
    dagMates[0]!,
    dagMates[1]!,
    { id: 'Bc_rev', kind: 'concentric', a: { part: 'coupler', face: 'n2.side0' }, b: { part: 'crank', face: 'n3.side0' } },
    { id: 'Bf_rev', kind: 'coincident', a: { part: 'coupler', face: 'n1.bottom' }, b: { part: 'crank', face: 'n1.top' } },
    { id: 'Cc_fwd', kind: 'concentric', a: { part: 'rocker', face: 'n3.side0' }, b: { part: 'coupler', face: 'n3.side0' } },
    dagMates[4]!,
    dagMates[5]!,
  ];

  for (const [label, mates] of [['DAG', dagMates], ['directed-cycle', cycleMates]] as const) {
    const tables = tablesForDoc(base, initialInstances);
    const res = solveAssembly(initialInstances, mates, tables);
    assert.deepEqual(res.problems, [], `${label}: expected 0 mate problems`);
    assert.equal(res.freedom.crank?.turns, 1, `${label}: crank retains 1 rotational DOF`);
    assert.equal(res.freedom.coupler?.turns, 1, `${label}: coupler retains 1 rotational DOF`);
    assert.equal(res.freedom.rocker?.turns, 1, `${label}: rocker retains 1 rotational DOF`);

    const byId = new Map(res.instances.map(i => [i.id, i]));
    const pinA_crank = worldPoint(byId.get('crank'), [5, 5, 0]);
    const pinB_crank = worldPoint(byId.get('crank'), [25, 5, 5]);
    const pinB_coupler = worldPoint(byId.get('coupler'), [5, 5, 0]);
    const pinC_coupler = worldPoint(byId.get('coupler'), [75, 5, 0]);
    const pinC_rocker = worldPoint(byId.get('rocker'), [55, 5, 5]);
    const pinD_rocker = worldPoint(byId.get('rocker'), [5, 5, 0]);

    assert.ok(len(sub(pinA_crank, [20, 20, 10])) < 1e-4, `${label}: pin A closed (${pinA_crank})`);
    assert.ok(len(sub(pinB_crank, pinB_coupler)) < 1e-4, `${label}: pin B closed (${pinB_crank} vs ${pinB_coupler})`);
    assert.ok(Math.hypot(pinC_coupler[0] - pinC_rocker[0], pinC_coupler[1] - pinC_rocker[1]) < 1e-4, `${label}: pin C coaxial`);
    assert.ok(len(sub(pinD_rocker, [80, 20, 10])) < 1e-4, `${label}: pin D closed (${pinD_rocker})`);
  }

  // Drive crank across 0° -> 15° -> 30° -> 45° -> 60° via `solveDoc(driven, prev.instances)` and verify 0 link separation.
  let prevSolved = solveDoc({ ...base, instances: initialInstances, mates: dagMates }).doc;
  for (const deg of [15, 30, 45, 60]) {
    const crankPose = poseAtPinYaw([20, 20, 10], [5, 5, 0], deg);
    const candidateDoc: StudioDoc = {
      ...prevSolved,
      instances: prevSolved.instances!.map(i => (i.id === 'crank' ? { ...i, ...crankPose } : i)),
    };
    const step = solveDoc(candidateDoc, prevSolved.instances);
    assert.deepEqual(step.problems, [], `drive ${deg}°: 0 mate problems`);
    const byId = new Map(step.doc.instances!.map(i => [i.id, i]));
    assert.ok(Math.abs(byId.get('crank')!.rotation[2] - deg) < 1e-3, `drive ${deg}°: crank angle preserved`);
    const pB1 = worldPoint(byId.get('crank'), [25, 5, 5]);
    const pB2 = worldPoint(byId.get('coupler'), [5, 5, 0]);
    const pC1 = worldPoint(byId.get('coupler'), [75, 5, 0]);
    const pC2 = worldPoint(byId.get('rocker'), [55, 5, 5]);
    assert.ok(len(sub(pB1, pB2)) < 1e-4, `drive ${deg}°: pin B stays joined`);
    assert.ok(Math.hypot(pC1[0] - pC2[0], pC1[1] - pC2[1]) < 1e-4, `drive ${deg}°: pin C stays joined`);
    prevSolved = step.doc;
  }

  // Sample file `samples/robots/four-bar.bcad` perturbed to 35° solves cleanly and builds its robot JointTree with 1 loop.
  const rawSample = readStudioDoc(
    readFileSync(join(resolve(import.meta.dirname, '..'), 'samples/robots/four-bar.bcad'), 'utf8'),
  );
  assert.ok('doc' in rawSample);
  const perturbedSample: StudioDoc = {
    ...rawSample.doc,
    instances: rawSample.doc.instances!.map(i =>
      i.id === 'crank' ? { ...i, ...poseAtPinYaw([20, 20, 10], [5, 5, 0], 35) } : i,
    ),
  };
  const solvedSample = solveDoc(perturbedSample, rawSample.doc.instances);
  assert.deepEqual(solvedSample.problems, []);
  const evBase = evaluatePart(solvedSample.doc, 1);
  assert.ok(evBase.ok);
  const tree = await treeOfDoc(solvedSample.doc, evBase.bodies, async d => evaluatePart(d, 1));
  assert.equal(tree.loops.length, 1);
  assert.deepEqual(tree.problems, []);
});

test('#4845: crank-slider closes from displaced placements, matches closed-form piston travel, and reports 1 sliding DOF on piston', () => {
  const r = 25;
  const L = 65;
  const base = linkBlock(220, 70, 10, [{ axis: 'z', center: [30, 30], radius: 3.5 }]);
  const crankDoc = linkBlock(35, 10, 5, [
    { axis: 'z', center: [5, 5], radius: 3.5 },
    { axis: 'z', center: [5 + r, 5], radius: 2.5 },
  ]);
  const rodDoc = linkBlock(L + 10, 10, 5, [
    { axis: 'z', center: [5, 5], radius: 2.5 },
    { axis: 'z', center: [5 + L, 5], radius: 2 },
  ]);
  const pistonDoc = linkBlock(20, 20, 20, [
    { axis: 'z', center: [10, 10], radius: 2 },
    { axis: 'x', center: [10, 10], radius: 3 },
  ]);
  const cylinderDoc = linkBlock(40, 20, 20, [{ axis: 'x', center: [10, 10], radius: 3 }]);

  // Start with piston and rod displaced far from closed configuration.
  const instances: PartInstance[] = [
    { id: 'crank', name: 'Crank', doc: crankDoc, position: [25, 25, 10], rotation: [0, 0, 0] },
    { id: 'rod', name: 'Rod', doc: rodDoc, position: [80, 5, 15], rotation: [0, 0, 12] },
    { id: 'piston', name: 'Piston', doc: pistonDoc, position: [165, 42, 20], rotation: [0, 0, 0] },
    { id: 'cylinder', name: 'Cylinder', doc: cylinderDoc, position: [180, 20, 20], rotation: [0, 0, 0], grounded: true },
  ];
  const mates: Mate[] = [
    { id: 'mainc', kind: 'concentric', a: { part: BASE, face: 'n2.side0' }, b: { part: 'crank', face: 'n2.side0' } },
    { id: 'mainf', kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'crank', face: 'n1.bottom' } },
    { id: 'pinc', kind: 'concentric', a: { part: 'crank', face: 'n3.side0' }, b: { part: 'rod', face: 'n2.side0' } },
    { id: 'pinf', kind: 'coincident', a: { part: 'crank', face: 'n1.top' }, b: { part: 'rod', face: 'n1.bottom' } },
    { id: 'wrist', kind: 'concentric', a: { part: 'rod', face: 'n3.side0' }, b: { part: 'piston', face: 'n2.side0' } },
    { id: 'bore', kind: 'concentric', a: { part: 'cylinder', face: 'n2.side0' }, b: { part: 'piston', face: 'n3.side0' } },
  ];

  const tables = tablesForDoc(base, instances);
  const initial = solveAssembly(instances, mates, tables);
  assert.deepEqual(initial.problems, []);
  assert.deepEqual(initial.freedom.piston, { turns: 0, slides: 1 });

  let prevDoc: StudioDoc = { ...base, instances: initial.instances, mates };
  for (const deg of [0, 30, 60, 90]) {
    const rad = (deg * Math.PI) / 180;
    const crankPose = poseAtPinYaw([30, 30, 10], [5, 5, 0], deg);
    const nextInput: StudioDoc = {
      ...prevDoc,
      instances: prevDoc.instances!.map(i => (i.id === 'crank' ? { ...i, ...crankPose } : i)),
    };
    const step = solveDoc(nextInput, prevDoc.instances);
    assert.deepEqual(step.problems, [], `crank ${deg}°: 0 mate problems`);
    const piston = step.doc.instances!.find(i => i.id === 'piston')!;
    const wristWorld = worldPoint(piston, [10, 10, 0]);
    const expectedWristX = 30 + r * Math.cos(rad) + Math.sqrt(L * L - (r * Math.sin(rad)) ** 2);
    assert.ok(
      Math.abs(wristWorld[0] - expectedWristX) < 1e-3,
      `crank ${deg}°: wrist X ${wristWorld[0]} vs expected ${expectedWristX}`,
    );
    assert.ok(Math.abs(wristWorld[1] - 30) < 1e-3, `crank ${deg}°: wrist Y ${wristWorld[1]} stays on bore centerline 30`);
    prevDoc = step.doc;
  }
});

test('#4845: parallel gripper parallelogram linkage keeps jaw horizontal across actuation sweep', () => {
  // Ground pivots at (20, 20) and (50, 20) -> 30 mm spacing.
  // Left & right arms L = 40 mm, Gripper jaw coupler L = 30 mm -> exact parallelogram linkage.
  const base = linkBlock(80, 40, 10, [
    { axis: 'z', center: [20, 20], radius: 2.5 },
    { axis: 'z', center: [50, 20], radius: 2.5 },
  ]);
  const armDoc = linkBlock(50, 10, 5, [
    { axis: 'z', center: [5, 5], radius: 2.5 },
    { axis: 'z', center: [45, 5], radius: 2.5 },
  ]);
  const jawDoc = linkBlock(40, 12, 6, [
    { axis: 'z', center: [5, 6], radius: 2.5 },
    { axis: 'z', center: [35, 6], radius: 2.5 },
  ]);

  const startLeft = poseAtPinYaw([20, 20, 10], [5, 5, 0], 60);
  const startRight = poseAtPinYaw([50, 20, 10], [5, 5, 0], 55);
  const instances: PartInstance[] = [
    { id: 'leftArm', name: 'Left Arm', doc: armDoc, ...startLeft },
    { id: 'rightArm', name: 'Right Arm', doc: armDoc, ...startRight },
    { id: 'jaw', name: 'Gripper Jaw', doc: jawDoc, position: [30, 50, 15], rotation: [0, 0, 5] },
  ];
  const mates: Mate[] = [
    { id: 'L0c', kind: 'concentric', a: { part: BASE, face: 'n2.side0' }, b: { part: 'leftArm', face: 'n2.side0' } },
    { id: 'L0f', kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'leftArm', face: 'n1.bottom' } },
    { id: 'R0c', kind: 'concentric', a: { part: BASE, face: 'n3.side0' }, b: { part: 'rightArm', face: 'n2.side0' } },
    { id: 'R0f', kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'rightArm', face: 'n1.bottom' } },
    { id: 'JLc', kind: 'concentric', a: { part: 'leftArm', face: 'n3.side0' }, b: { part: 'jaw', face: 'n2.side0' } },
    { id: 'JLf', kind: 'coincident', a: { part: 'leftArm', face: 'n1.top' }, b: { part: 'jaw', face: 'n1.bottom' } },
    { id: 'JRc', kind: 'concentric', a: { part: 'jaw', face: 'n3.side0' }, b: { part: 'rightArm', face: 'n3.side0' } },
  ];

  let doc = solveDoc({ ...base, instances, mates }).doc;
  for (const deg of [75, 90, 110]) {
    const drivenLeft = poseAtPinYaw([20, 20, 10], [5, 5, 0], deg);
    const step = solveDoc(
      {
        ...doc,
        instances: doc.instances!.map(i => (i.id === 'leftArm' ? { ...i, ...drivenLeft } : i)),
      },
      doc.instances,
    );
    assert.deepEqual(step.problems, [], `gripper ${deg}°: 0 mate problems`);
    const jaw = step.doc.instances!.find(i => i.id === 'jaw')!;
    const rightArm = step.doc.instances!.find(i => i.id === 'rightArm')!;
    assert.ok(Math.abs(jaw.rotation[2]) < 1e-2, `gripper ${deg}°: jaw stays parallel/horizontal (got ${jaw.rotation[2]}°)`);
    assert.ok(Math.abs(rightArm.rotation[2] - deg) < 1e-2, `gripper ${deg}°: right arm tracks ${deg}° (got ${rightArm.rotation[2]}°)`);
    doc = step.doc;
  }
});

test('#4845: unreachable closed-loop link lengths report residual diagnostic while unanchored floating cycles keep LOOP_REASON', () => {
  // 1. Anchored 4-bar with impossible coupler length (L_coupler = 240 > L_base 60 + L_crank 20 + L_rocker 50 = 130).
  const base = linkBlock(100, 40, 10, [
    { axis: 'z', center: [20, 20], radius: 2.5 },
    { axis: 'z', center: [80, 20], radius: 2.5 },
  ]);
  const crankDoc = linkBlock(30, 10, 5, [
    { axis: 'z', center: [5, 5], radius: 2.5 },
    { axis: 'z', center: [25, 5], radius: 2.5 },
  ]);
  const impossibleCouplerDoc = linkBlock(250, 10, 5, [
    { axis: 'z', center: [5, 5], radius: 2.5 },
    { axis: 'z', center: [245, 5], radius: 2.5 },
  ]);
  const rockerDoc = linkBlock(60, 10, 5, [
    { axis: 'z', center: [5, 5], radius: 2.5 },
    { axis: 'z', center: [55, 5], radius: 2.5 },
  ]);
  const instances: PartInstance[] = [
    { id: 'crank', name: 'Crank', doc: crankDoc, position: [15, 15, 10], rotation: [0, 0, 0] },
    { id: 'coupler', name: 'Coupler', doc: impossibleCouplerDoc, position: [35, 15, 15], rotation: [0, 0, 0] },
    { id: 'rocker', name: 'Rocker', doc: rockerDoc, position: [75, 15, 10], rotation: [0, 0, 0] },
  ];
  const cycleMates: Mate[] = [
    { id: 'Ac', kind: 'concentric', a: { part: BASE, face: 'n2.side0' }, b: { part: 'crank', face: 'n2.side0' } },
    { id: 'Af', kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'crank', face: 'n1.bottom' } },
    { id: 'Bc_rev', kind: 'concentric', a: { part: 'coupler', face: 'n2.side0' }, b: { part: 'crank', face: 'n3.side0' } },
    { id: 'Cc_fwd', kind: 'concentric', a: { part: 'rocker', face: 'n3.side0' }, b: { part: 'coupler', face: 'n3.side0' } },
    { id: 'Dc', kind: 'concentric', a: { part: BASE, face: 'n3.side0' }, b: { part: 'rocker', face: 'n2.side0' } },
    { id: 'Df', kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'rocker', face: 'n1.bottom' } },
  ];
  const badRes = solveAssembly(instances, cycleMates, tablesForDoc(base, instances));
  assert.ok(badRes.problems.length > 0, 'impossible 4-bar must report mate problems');
  assert.ok(
    badRes.problems.some(p => /cannot close \(residual .* mm/i.test(p.reason)),
    `expected residual mm diagnostic, got: ${JSON.stringify(badRes.problems)}`,
  );

  // 2. Unanchored floating 2-body cycle keeps exact LOOP_REASON refusal.
  const a: PartInstance = { id: 'a', name: 'a', doc: rectanglePart(20, 20, 4), position: [0, 0, 30], rotation: [0, 0, 0] };
  const b: PartInstance = { id: 'b', name: 'b', doc: rectanglePart(10, 10, 4), position: [0, 0, 60], rotation: [0, 0, 0] };
  const floatingMates: Mate[] = [
    { id: 'm1', kind: 'coincident', a: { part: 'a', face: 'n1.top' }, b: { part: 'b', face: 'n1.bottom' } },
    { id: 'm2', kind: 'coincident', a: { part: 'b', face: 'n1.top' }, b: { part: 'a', face: 'n1.bottom' } },
  ];
  const floatRes = solveAssembly([a, b], floatingMates, tablesForDoc(base, [a, b]));
  assert.equal(floatRes.problems.length, 2);
  assert.ok(floatRes.problems.every(p => p.reason.startsWith('It closes a loop') && !p.reason.includes('cannot close')));
});
