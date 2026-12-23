import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { addMate, editMate, solveDoc } from '../src/assembly/edit';
import { tablesFor } from '../src/assembly/faces';
import {
  bodyDocOf,
  instanceJointsOf,
  jointProblemsOf,
  poseOf as flexPoseOf,
  setInstanceJoints,
  setInstanceRigidity,
} from '../src/assembly/flexible';
import { bomViewOf } from '../src/bom/core';
import { rotationMatrix } from '../src/engine/placement';
import { isRefusal } from '../src/engine/refusal';
import { closeLoops, loopCloserOf } from '../src/robot/loop';
import { poseOf as robotPoseOf, robotViewOf, treeOf } from '../src/robot/verbs';

const DEG = Math.PI / 180;
const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

/** Build a 3D solid link plate with vertical Z pin holes at arbitrary 2D coordinates (`n2.side0`, `n3.side0`, ...). */
function linkPlate(pins: readonly (readonly [number, number])[], thickness = 6, holeRadius = 3, pad = 8): StudioDoc {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pins) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const nodes: ModelNode[] = [
    { kind: 'sketch', profile: 'rectangle', min: [minX - pad, minY - pad], max: [maxX + pad, maxY + pad] } as ModelNode,
    { kind: 'extrude', sketch: 0, height: thickness } as ModelNode,
  ];
  for (const [x, y] of pins) {
    nodes.push({
      kind: 'hole',
      parent: { node: nodes.length - 1, side: 'solid' },
      center: [x, y],
      radius: holeRadius,
    } as ModelNode);
  }
  return { ...emptyDoc(), nodes };
}

/** Exact 2D circle-circle intersection `(x, y)` choosing the branch with `cross(P - A, B - A)` matching `branchSign` (+1: left of A->B, -1: right of A->B). */
function circleIntersect2D(
  A: readonly [number, number],
  rA: number,
  B: readonly [number, number],
  rB: number,
  branchSign: 1 | -1,
): [number, number] {
  const dx = B[0] - A[0], dy = B[1] - A[1];
  const d = Math.hypot(dx, dy);
  assert.ok(d > 1e-9 && d <= rA + rB + 1e-9 && d >= Math.abs(rA - rB) - 1e-9, `No circle intersection: d=${d}, rA=${rA}, rB=${rB}`);
  const ex = dx / d, ey = dy / d;
  const a = (rA * rA - rB * rB + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, rA * rA - a * a));
  // Left normal to ex,ey is (-ey, ex): cross((P - A), (B - A)) = (a*ex + s*h*(-ey))*dy - (a*ey + s*h*ex)*dx = -s * h * d
  // So cross((B - A), (P - A)) = +s * h * d
  const s = branchSign;
  return [A[0] + a * ex - s * h * ey, A[1] + a * ey + s * h * ex];
}

function worldPointOf(inst: { position: readonly number[]; rotation: readonly number[] }, local: readonly [number, number, number]): [number, number, number] {
  const R = rotationMatrix(inst.rotation as [number, number, number]);
  return [
    R[0] * local[0] + R[1] * local[1] + R[2] * local[2] + inst.position[0],
    R[3] * local[0] + R[4] * local[1] + R[5] * local[2] + inst.position[1],
    R[6] * local[0] + R[7] * local[1] + R[8] * local[2] + inst.position[2],
  ];
}

/** Build a Grashof 4-bar linkage driven by an off-loop gear knob (`base~knob -> base~crank`, ratio 0.5). */
function buildGearDrivenFourBarDoc(): StudioDoc {
  // Ground pivots on base: knob at [-35, 0], crank O2 at [0, 0], rocker O4 at [80, 0]
  // Crank L1 = 24, Coupler L2 = 76, Rocker L3 = 56 (Grashof: 24 + 80 = 104 < 76 + 56 = 132 => full 360° crank rotation!)
  const L0 = 80, L1 = 24, L2 = 76, L3 = 56;
  const A0: [number, number] = [L1, 0]; // crank at 0 deg
  const B0 = circleIntersect2D(A0, L2, [L0, 0], L3, 1); // upper branch (+Y > 0)
  const couplerAngle0 = Math.atan2(B0[1] - A0[1], B0[0] - A0[0]) / DEG;
  const rockerAngle0 = Math.atan2(B0[1], B0[0] - L0) / DEG;

  const base = linkPlate([[-35, 0], [0, 0], [L0, 0]], 8); // n2: knob, n3: O2, n4: O4
  const knob = linkPlate([[0, 0], [14, 0]], 6);
  const crank = linkPlate([[0, 0], [L1, 0]], 6);
  const coupler = linkPlate([[0, 0], [L2, 0]], 6);
  const rocker = linkPlate([[0, 0], [L3, 0]], 6);

  return solveDoc({
    ...base,
    instances: [
      { id: 'knob', name: 'DriveKnob', doc: knob, position: [-35, 0, 8], rotation: [0, 0, 0] },
      { id: 'crank', name: 'Crank', doc: crank, position: [0, 0, 8], rotation: [0, 0, 0] },
      { id: 'coupler', name: 'Coupler', doc: coupler, position: [A0[0], A0[1], 14], rotation: [0, 0, couplerAngle0] },
      { id: 'rocker', name: 'Rocker', doc: rocker, position: [L0, 0, 8], rotation: [0, 0, rockerAngle0] },
    ],
    mates: [
      { id: 'k_c', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 'knob', face: 'n2.side0' } },
      { id: 'k_z', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'knob', face: 'n1.bottom' } },
      { id: 'c_c', kind: 'concentric', a: { part: 'base', face: 'n3.side0' }, b: { part: 'crank', face: 'n2.side0' } },
      { id: 'c_z', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'crank', face: 'n1.bottom' } },
      { id: 'ab_c', kind: 'concentric', a: { part: 'crank', face: 'n3.side0' }, b: { part: 'coupler', face: 'n2.side0' } },
      { id: 'ab_z', kind: 'coincident', a: { part: 'crank', face: 'n1.top' }, b: { part: 'coupler', face: 'n1.bottom' } },
      { id: 'r_c', kind: 'concentric', a: { part: 'base', face: 'n4.side0' }, b: { part: 'rocker', face: 'n2.side0' } },
      { id: 'r_z', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'rocker', face: 'n1.bottom' } },
      // Loop closure pin B between coupler and rocker
      { id: 'loop_b', kind: 'concentric', a: { part: 'coupler', face: 'n3.side0' }, b: { part: 'rocker', face: 'n3.side0' } },
      // Off-loop 2:1 external gear mate: turning knob by +theta turns crank by -0.5 * theta!
      { id: 'gm_knob_crank', kind: 'gear', a: { part: 'knob', face: 'n2.side0' }, b: { part: 'crank', face: 'n2.side0' }, ratio: 0.5 },
    ],
  }).doc;
}

/** Build a 2-loop 6-bar Watt II linkage sub-assembly (two 4-bar loops sharing a ternary bell-crank rocker1). */
function buildWattSixBarDoc() {
  // Loop 1: O2=[0,0], O4=[80,0], crank L1=22, coupler1 L2=74, rocker1 arm1 L3a=54
  // Ternary rocker1 also has second arm L3b=45 at +35 deg offset from arm1!
  // Loop 2: O4=[80,0], O6=[155, 10], rocker1 arm2 L3b=45, coupler2 L4=72, rocker2 L5=52
  const O2: [number, number] = [0, 0];
  const O4: [number, number] = [80, 0];
  const O6: [number, number] = [155, 10];
  const L1 = 22, L2 = 74, L3a = 54, L3b = 45, beta3 = 35 * DEG, L4 = 72, L5 = 52;

  const A0: [number, number] = [L1, 0];
  const B0 = circleIntersect2D(A0, L2, O4, L3a, 1);
  const thCoupler1 = Math.atan2(B0[1] - A0[1], B0[0] - A0[0]);
  const thRocker1 = Math.atan2(B0[1] - O4[1], B0[0] - O4[0]);
  const C0: [number, number] = [
    O4[0] + L3b * Math.cos(thRocker1 + beta3),
    O4[1] + L3b * Math.sin(thRocker1 + beta3),
  ];
  const D0 = circleIntersect2D(C0, L4, O6, L5, 1);
  const thCoupler2 = Math.atan2(D0[1] - C0[1], D0[0] - C0[0]);
  const thRocker2 = Math.atan2(D0[1] - O6[1], D0[0] - O6[0]);

  const base = linkPlate([O2, O4, O6], 8); // n2: O2, n3: O4, n4: O6
  const crank = linkPlate([[0, 0], [L1, 0]], 6);
  const coupler1 = linkPlate([[0, 0], [L2, 0]], 6);
  const cPinLocal: [number, number] = [L3b * Math.cos(beta3), L3b * Math.sin(beta3)];
  const rocker1 = linkPlate([[0, 0], [L3a, 0], cPinLocal], 6); // n2: O4, n3: B, n4: C
  const coupler2 = linkPlate([[0, 0], [L4, 0]], 6);
  const rocker2 = linkPlate([[0, 0], [L5, 0]], 6);

  const doc = solveDoc({
    ...base,
    instances: [
      { id: 'crank', name: 'Crank', doc: crank, position: [O2[0], O2[1], 8], rotation: [0, 0, 0] },
      { id: 'coupler1', name: 'Coupler1', doc: coupler1, position: [A0[0], A0[1], 14], rotation: [0, 0, thCoupler1 / DEG] },
      { id: 'rocker1', name: 'BellRocker1', doc: rocker1, position: [O4[0], O4[1], 8], rotation: [0, 0, thRocker1 / DEG] },
      { id: 'coupler2', name: 'Coupler2', doc: coupler2, position: [C0[0], C0[1], 14], rotation: [0, 0, thCoupler2 / DEG] },
      { id: 'rocker2', name: 'OutRocker2', doc: rocker2, position: [O6[0], O6[1], 8], rotation: [0, 0, thRocker2 / DEG] },
    ],
    mates: [
      { id: 'm_o2', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 'crank', face: 'n2.side0' } },
      { id: 'z_o2', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'crank', face: 'n1.bottom' } },
      { id: 'm_a', kind: 'concentric', a: { part: 'crank', face: 'n3.side0' }, b: { part: 'coupler1', face: 'n2.side0' } },
      { id: 'z_a', kind: 'coincident', a: { part: 'crank', face: 'n1.top' }, b: { part: 'coupler1', face: 'n1.bottom' } },
      { id: 'm_o4', kind: 'concentric', a: { part: 'base', face: 'n3.side0' }, b: { part: 'rocker1', face: 'n2.side0' } },
      { id: 'z_o4', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'rocker1', face: 'n1.bottom' } },
      { id: 'm_c', kind: 'concentric', a: { part: 'rocker1', face: 'n4.side0' }, b: { part: 'coupler2', face: 'n2.side0' } },
      { id: 'z_c', kind: 'coincident', a: { part: 'rocker1', face: 'n1.top' }, b: { part: 'coupler2', face: 'n1.bottom' } },
      { id: 'm_o6', kind: 'concentric', a: { part: 'base', face: 'n4.side0' }, b: { part: 'rocker2', face: 'n2.side0' } },
      { id: 'z_o6', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'rocker2', face: 'n1.bottom' } },
      // Two simultaneous loop-closing concentric pins (Loop 1 at B, Loop 2 at D)
      { id: 'loop1_b', kind: 'concentric', a: { part: 'coupler1', face: 'n3.side0' }, b: { part: 'rocker1', face: 'n3.side0' } },
      { id: 'loop2_d', kind: 'concentric', a: { part: 'coupler2', face: 'n3.side0' }, b: { part: 'rocker2', face: 'n3.side0' } },
    ],
  }).doc;

  const analyticAt = (crankDeg: number) => {
    const th1 = crankDeg * DEG;
    const A: [number, number] = [L1 * Math.cos(th1), L1 * Math.sin(th1)];
    const B = circleIntersect2D(A, L2, O4, L3a, 1);
    const thR1 = Math.atan2(B[1] - O4[1], B[0] - O4[0]);
    const C: [number, number] = [O4[0] + L3b * Math.cos(thR1 + beta3), O4[1] + L3b * Math.sin(thR1 + beta3)];
    const D = circleIntersect2D(C, L4, O6, L5, 1);
    return { A, B, C, D, thR2Deg: (Math.atan2(D[1] - O6[1], D[0] - O6[0]) - thRocker2) / DEG };
  };

  return { doc, O2, O4, O6, L1, L2, L3a, L3b, cPinLocal, L4, L5, analyticAt };
}

/** Build a 2-loop 6-bar Stephenson III linkage sub-assembly (Loop 2 driven off floating ternary coupler1). */
function buildStephensonSixBarDoc() {
  const O2: [number, number] = [0, 0];
  const O4: [number, number] = [78, 0];
  const O6: [number, number] = [45, 92];
  const L1 = 20, L2 = 72, L3 = 52;
  const couplerTernaryLocal: [number, number] = [36, 20]; // point P on floating coupler1
  const L4 = 58, L5 = 48;

  const A0: [number, number] = [L1, 0];
  const B0 = circleIntersect2D(A0, L2, O4, L3, 1);
  const thC1 = Math.atan2(B0[1] - A0[1], B0[0] - A0[0]);
  const thR1 = Math.atan2(B0[1] - O4[1], B0[0] - O4[0]);
  const P0: [number, number] = [
    A0[0] + couplerTernaryLocal[0] * Math.cos(thC1) - couplerTernaryLocal[1] * Math.sin(thC1),
    A0[1] + couplerTernaryLocal[0] * Math.sin(thC1) + couplerTernaryLocal[1] * Math.cos(thC1),
  ];
  const Q0 = circleIntersect2D(P0, L4, O6, L5, -1);
  const thLink4 = Math.atan2(Q0[1] - P0[1], Q0[0] - P0[0]);
  const thR2 = Math.atan2(Q0[1] - O6[1], Q0[0] - O6[0]);

  const base = linkPlate([O2, O4, O6], 8);
  const crank = linkPlate([[0, 0], [L1, 0]], 6);
  const coupler1 = linkPlate([[0, 0], [L2, 0], couplerTernaryLocal], 6); // n2: A, n3: B, n4: P
  const rocker1 = linkPlate([[0, 0], [L3, 0]], 6);
  const dyadLink = linkPlate([[0, 0], [L4, 0]], 6);
  const rocker2 = linkPlate([[0, 0], [L5, 0]], 6);

  const doc = solveDoc({
    ...base,
    instances: [
      { id: 'crank', name: 'Crank', doc: crank, position: [O2[0], O2[1], 8], rotation: [0, 0, 0] },
      { id: 'coupler1', name: 'TernaryCoupler', doc: coupler1, position: [A0[0], A0[1], 14], rotation: [0, 0, thC1 / DEG] },
      { id: 'rocker1', name: 'Rocker1', doc: rocker1, position: [O4[0], O4[1], 8], rotation: [0, 0, thR1 / DEG] },
      { id: 'dyad', name: 'DyadLink', doc: dyadLink, position: [P0[0], P0[1], 20], rotation: [0, 0, thLink4 / DEG] },
      { id: 'rocker2', name: 'UpperRocker2', doc: rocker2, position: [O6[0], O6[1], 14], rotation: [0, 0, thR2 / DEG] },
    ],
    mates: [
      { id: 'm_o2', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 'crank', face: 'n2.side0' } },
      { id: 'z_o2', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'crank', face: 'n1.bottom' } },
      { id: 'm_a', kind: 'concentric', a: { part: 'crank', face: 'n3.side0' }, b: { part: 'coupler1', face: 'n2.side0' } },
      { id: 'z_a', kind: 'coincident', a: { part: 'crank', face: 'n1.top' }, b: { part: 'coupler1', face: 'n1.bottom' } },
      { id: 'm_o4', kind: 'concentric', a: { part: 'base', face: 'n3.side0' }, b: { part: 'rocker1', face: 'n2.side0' } },
      { id: 'z_o4', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'rocker1', face: 'n1.bottom' } },
      { id: 'm_p', kind: 'concentric', a: { part: 'coupler1', face: 'n4.side0' }, b: { part: 'dyad', face: 'n2.side0' } },
      { id: 'z_p', kind: 'coincident', a: { part: 'coupler1', face: 'n1.top' }, b: { part: 'dyad', face: 'n1.bottom' } },
      { id: 'm_o6', kind: 'concentric', a: { part: 'base', face: 'n4.side0' }, b: { part: 'rocker2', face: 'n2.side0' } },
      { id: 'z_o6', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'rocker2', face: 'n1.bottom' } },
      { id: 'loop1_b', kind: 'concentric', a: { part: 'coupler1', face: 'n3.side0' }, b: { part: 'rocker1', face: 'n3.side0' } },
      { id: 'loop2_q', kind: 'concentric', a: { part: 'dyad', face: 'n3.side0' }, b: { part: 'rocker2', face: 'n3.side0' } },
    ],
  }).doc;

  return { doc, O2, O4, O6, L1, L2, L3, couplerTernaryLocal, L4, L5 };
}

/**
 * Build a 2-loop symmetric gear-coupled parallel-linkage gripper sub-assembly:
 * - Left parallelogram 4-bar: base pivots [-20, 0] (armL1) and [-20, 24] (armL2), length L = 40 mm, pointing at 120 deg (+Y, -X);
 *   jawL has pins [0, 0] and [0, 24], keeping jawL strictly vertical (0 deg rotation!) as armL1 swings!
 * - Right parallelogram 4-bar: base pivots [+20, 0] (armR1) and [+20, 24] (armR2), length L = 40 mm, pointing at 60 deg (+Y, +X);
 *   jawR has pins [0, 0] and [0, 24], keeping jawR strictly vertical (0 deg rotation!) as armR1 swings!
 * - Equal-ratio gear mate `armL1 <-> armR1` (`ratio: 1`) synchronizes both 4-bar loops into a single 1-DOF parallel gripper!
 */
function buildParallelGripperSubDoc() {
  const L = 40;
  const thL0 = 120 * DEG; // x = -20 + 40*cos(120°) = -40, y = 40*sin(120°) = 34.641016
  const thR0 = 60 * DEG;  // x = +20 + 40*cos(60°)  = +40, y = 40*sin(60°)  = 34.641016

  // Base pins: n2=[-20,0], n3=[-20,24], n4=[20,0], n5=[20,24]
  const base = linkPlate([[-20, 0], [-20, 24], [20, 0], [20, 24]], 8, 3, 10);
  const arm = linkPlate([[0, 0], [L, 0]], 6, 3, 6);
  // Jaw: pins at [0, 0] and [0, 24] with pad=6 => rectangle X spans [-6, +6], so inner face of jawL is X = +6 (normal +X), inner face of jawR is X = -6 (normal -X)!
  const jaw = linkPlate([[0, 0], [0, 24]], 10, 3, 6);

  const axL = -20 + L * Math.cos(thL0), ayL = L * Math.sin(thL0);
  const axR = 20 + L * Math.cos(thR0), ayR = L * Math.sin(thR0);

  const doc = solveDoc({
    ...base,
    robot: {
      version: 1,
      joints: {
        'base~armL1': { lower: -45, upper: 25 },
      },
    },
    instances: [
      { id: 'armL1', name: 'ArmL_Inner', doc: arm, position: [-20, 0, 8], rotation: [0, 0, 120] },
      { id: 'armL2', name: 'ArmL_Outer', doc: arm, position: [-20, 24, 8], rotation: [0, 0, 120] },
      { id: 'jawL', name: 'JawLeft', doc: jaw, position: [axL, ayL, 14], rotation: [0, 0, 0] },
      { id: 'armR1', name: 'ArmR_Inner', doc: arm, position: [20, 0, 8], rotation: [0, 0, 60] },
      { id: 'armR2', name: 'ArmR_Outer', doc: arm, position: [20, 24, 8], rotation: [0, 0, 60] },
      { id: 'jawR', name: 'JawRight', doc: jaw, position: [axR, ayR, 14], rotation: [0, 0, 0] },
    ],
    mates: [
      { id: 'l1_c', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 'armL1', face: 'n2.side0' } },
      { id: 'l1_z', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'armL1', face: 'n1.bottom' } },
      { id: 'l2_c', kind: 'concentric', a: { part: 'base', face: 'n3.side0' }, b: { part: 'armL2', face: 'n2.side0' } },
      { id: 'l2_z', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'armL2', face: 'n1.bottom' } },
      { id: 'jl_c', kind: 'concentric', a: { part: 'armL1', face: 'n3.side0' }, b: { part: 'jawL', face: 'n2.side0' } },
      { id: 'jl_z', kind: 'coincident', a: { part: 'armL1', face: 'n1.top' }, b: { part: 'jawL', face: 'n1.bottom' } },
      { id: 'loop_l', kind: 'concentric', a: { part: 'armL2', face: 'n3.side0' }, b: { part: 'jawL', face: 'n3.side0' } },

      { id: 'r1_c', kind: 'concentric', a: { part: 'base', face: 'n4.side0' }, b: { part: 'armR1', face: 'n2.side0' } },
      { id: 'r1_z', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'armR1', face: 'n1.bottom' } },
      { id: 'r2_c', kind: 'concentric', a: { part: 'base', face: 'n5.side0' }, b: { part: 'armR2', face: 'n2.side0' } },
      { id: 'r2_z', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'armR2', face: 'n1.bottom' } },
      { id: 'jr_c', kind: 'concentric', a: { part: 'armR1', face: 'n3.side0' }, b: { part: 'jawR', face: 'n2.side0' } },
      { id: 'jr_z', kind: 'coincident', a: { part: 'armR1', face: 'n1.top' }, b: { part: 'jawR', face: 'n1.bottom' } },
      { id: 'loop_r', kind: 'concentric', a: { part: 'armR2', face: 'n3.side0' }, b: { part: 'jawR', face: 'n3.side0' } },

      // Synchronizing gear mate: turning armL1 by -delta (closing inward toward X=0) turns armR1 by +delta (closing inward toward X=0)!
      { id: 'sync_gear', kind: 'gear', a: { part: 'armL1', face: 'n2.side0' }, b: { part: 'armR1', face: 'n2.side0' }, ratio: 1 },
    ],
  }).doc;

  return { doc, jaw, L };
}

test('Flexible Multi-Loop Torture 1: Off-loop gear-driven 4-bar linkage resolves upstream mimic leader in loopCloserOf, closeLoops, robotPoseOf & flexible occurrence', async () => {
  const gearFourBar = buildGearDrivenFourBarDoc();
  const bodies = evaluatePart(gearFourBar, 1);
  assert.equal(bodies.ok, true);
  const view = await robotViewOf(gearFourBar, bodies.ok ? bodies.bodies : [], evaluate);
  const tree = treeOf(view);

  assert.equal(tree.loops.length, 1);
  const closer = loopCloserOf(gearFourBar, tree)!;
  assert.ok(closer);
  assert.equal(closer.freedom, 1, `Expected freedom=1 with off-loop gear leader, got ${closer.freedom}`);
  assert.ok(closer.free.includes('base~knob'), `Expected off-loop gear leader base~knob in closer.free: ${JSON.stringify(closer.free)}`);
  assert.ok(closer.all.includes('base~crank'), 'Mimic loop crank base~crank must remain in closer.all');
  assert.deepEqual(closer.drivers, ['base~knob'], 'Grounded off-loop gear leader base~knob must be selected as canonical driver');

  // Driving the mimic follower directly MUST throw JOINT_MIMIC; driving 2 free joints MUST throw LOOP_PASSIVE
  assert.throws(
    () => closeLoops(tree, closer, { 'base~crank': 0.2 }),
    (e: unknown) => isRefusal(e, 'JOINT_MIMIC'),
  );
  assert.throws(
    () => closeLoops(tree, closer, { 'base~knob': 0.2, 'base~rocker': 0.1 }),
    (e: unknown) => isRefusal(e, 'LOOP_PASSIVE'),
  );

  // Sweep knob across full [-180 deg .. +180 deg] (crank [-90 deg .. +90 deg]) and verify < 1e-9 mm closure & exact 4-bar trigonometry
  const L0 = 80, L1 = 24, L2 = 76, L3 = 56;
  for (const knobDeg of [-180, -135, -90, -45, 0, 30, 60, 120, 180]) {
    const posed = robotPoseOf(view, { 'base~knob': knobDeg * DEG }, tree);
    assert.ok((posed.reply.loops?.residual ?? 1) <= 1e-9, `Expected <= 1e-9 mm loop residual at knob=${knobDeg} deg`);
    const crankRad = -0.5 * knobDeg * DEG;
    assert.ok(Math.abs(posed.reply.values['base~crank'] - crankRad) < 1e-12);

    const expectedA: [number, number] = [L1 * Math.cos(crankRad), L1 * Math.sin(crankRad)];
    const expectedB = circleIntersect2D(expectedA, L2, [L0, 0], L3, 1);

    // Also verify as a flexible sub-assembly occurrence inside a parent assembly!
    let parent: StudioDoc = {
      ...emptyDoc(),
      instances: [{ id: 'mech1', name: 'GearedFourBar', doc: gearFourBar, position: [100, 50, 0], rotation: [0, 0, 0], flexible: true }],
    };
    const info0 = instanceJointsOf(parent, 'mech1');
    assert.equal(info0.problem, undefined);
    assert.deepEqual(info0.joints.map(j => j.key), ['base~knob']);

    parent = setInstanceJoints(parent, { part: 'mech1', joints: { 'base~knob': knobDeg } }).doc;
    const subDoc = bodyDocOf(parent.instances![0]);
    const couplerInst = subDoc.instances!.find(i => i.id === 'coupler')!;
    const rockerInst = subDoc.instances!.find(i => i.id === 'rocker')!;
    const pinBonCoupler = worldPointOf(couplerInst, [L2, 0, 0]);
    const pinBonRocker = worldPointOf(rockerInst, [L3, 0, 0]);
    const pinGap = Math.hypot(pinBonCoupler[0] - pinBonRocker[0], pinBonCoupler[1] - pinBonRocker[1]);
    assert.ok(pinGap < 1e-8, `Flexible occurrence 4-bar pin gap must be < 1e-8 mm, got ${pinGap}`);
    assert.ok(Math.hypot(pinBonCoupler[0] - expectedB[0], pinBonCoupler[1] - expectedB[1]) < 1e-6);
  }
});

test('Flexible Multi-Loop Torture 2: 2-Loop 6-Bar Watt II & Stephenson III flexible sub-assemblies across independent occurrences, BOM invariance, .bcad roundtrip & toggle refusals', () => {
  const watt = buildWattSixBarDoc();
  const steph = buildStephensonSixBarDoc();

  let parentDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'wattA', name: 'Watt_StationA', doc: watt.doc, position: [0, 0, 0], rotation: [0, 0, 0], flexible: true, grounded: true },
      { id: 'wattB', name: 'Watt_StationB', doc: watt.doc, position: [250, 0, 0], rotation: [0, 0, 0], flexible: true, grounded: true },
      { id: 'stephC', name: 'Stephenson_StationC', doc: steph.doc, position: [0, 200, 0], rotation: [0, 0, 0], flexible: true, grounded: true },
    ],
  };

  // 2A. Each 2-loop 6-bar exposes exactly 1 independent driver ('base~crank') and 0 problems
  for (const id of ['wattA', 'wattB', 'stephC']) {
    const ij = instanceJointsOf(parentDoc, id);
    assert.equal(ij.problem, undefined, `Unexpected problem on ${id}: ${ij.problem}`);
    assert.deepEqual(ij.joints.map(j => j.key), ['base~crank'], `Expected single driver base~crank on 2-loop 6-bar ${id}`);
  }

  // 2B. Refuses setting any of the 4 passive loop joints directly
  for (const passiveKey of ['crank~coupler1', 'base~rocker1', 'rocker1~coupler2', 'base~rocker2']) {
    assert.throws(
      () => setInstanceJoints(parentDoc, { part: 'wattA', joints: { [passiveKey]: 10 } }),
      /passive loop joint/,
    );
  }

  // 2C. Pose wattA at -35 deg, wattB at +45 deg, and stephC at +30 deg independently!
  const bomBefore = bomViewOf(parentDoc, d => evaluatePart(d, 1));
  parentDoc = setInstanceJoints(parentDoc, { part: 'wattA', joints: { 'base~crank': -35 } }).doc;
  parentDoc = setInstanceJoints(parentDoc, { part: 'wattB', joints: { 'base~crank': 45 } }).doc;
  parentDoc = setInstanceJoints(parentDoc, { part: 'stephC', joints: { 'base~crank': 30 } }).doc;
  assert.deepEqual(jointProblemsOf(parentDoc), []);

  for (const [id, angleDeg] of [['wattA', -35], ['wattB', 45]] as const) {
    const occ = parentDoc.instances!.find(i => i.id === id)!;
    const posedSub = bodyDocOf(occ);
    const c1 = posedSub.instances!.find(i => i.id === 'coupler1')!;
    const r1 = posedSub.instances!.find(i => i.id === 'rocker1')!;
    const c2 = posedSub.instances!.find(i => i.id === 'coupler2')!;
    const r2 = posedSub.instances!.find(i => i.id === 'rocker2')!;

    const bOnC1 = worldPointOf(c1, [watt.L2, 0, 0]);
    const bOnR1 = worldPointOf(r1, [watt.L3a, 0, 0]);
    const dOnC2 = worldPointOf(c2, [watt.L4, 0, 0]);
    const dOnR2 = worldPointOf(r2, [watt.L5, 0, 0]);

    assert.ok(Math.hypot(bOnC1[0] - bOnR1[0], bOnC1[1] - bOnR1[1]) < 1e-8, `${id} Loop 1 pin B must close to < 1e-8 mm`);
    assert.ok(Math.hypot(dOnC2[0] - dOnR2[0], dOnC2[1] - dOnR2[1]) < 1e-8, `${id} Loop 2 pin D must close to < 1e-8 mm`);

    const exact = watt.analyticAt(angleDeg);
    assert.ok(Math.hypot(bOnC1[0] - exact.B[0], bOnC1[1] - exact.B[1]) < 1e-6, `${id} Loop 1 pin B matches closed-form`);
    assert.ok(Math.hypot(dOnC2[0] - exact.D[0], dOnC2[1] - exact.D[1]) < 1e-6, `${id} Loop 2 pin D matches closed-form`);
  }

  // Verify Stephenson III simultaneous 2-loop closure (< 1e-8 mm on BOTH floating coupler loop & upper dyad loop!)
  {
    const occS = parentDoc.instances!.find(i => i.id === 'stephC')!;
    const posedS = bodyDocOf(occS);
    const c1 = posedS.instances!.find(i => i.id === 'coupler1')!;
    const r1 = posedS.instances!.find(i => i.id === 'rocker1')!;
    const dyad = posedS.instances!.find(i => i.id === 'dyad')!;
    const r2 = posedS.instances!.find(i => i.id === 'rocker2')!;

    const bOnC1 = worldPointOf(c1, [steph.L2, 0, 0]);
    const bOnR1 = worldPointOf(r1, [steph.L3, 0, 0]);
    const qOnDyad = worldPointOf(dyad, [steph.L4, 0, 0]);
    const qOnR2 = worldPointOf(r2, [steph.L5, 0, 0]);
    assert.ok(Math.hypot(bOnC1[0] - bOnR1[0], bOnC1[1] - bOnR1[1]) < 1e-8, 'Stephenson Loop 1 pin B must close < 1e-8 mm');
    assert.ok(Math.hypot(qOnDyad[0] - qOnR2[0], qOnDyad[1] - qOnR2[1]) < 1e-8, 'Stephenson Loop 2 pin Q must close < 1e-8 mm');
  }

  // 2D. Full 3D B-Rep evaluation + BOM mass invariance + .bcad JSON round-trip
  const ev = evaluateDoc(parentDoc, 1);
  assert.equal(ev.ok, true);
  const bomAfter = bomViewOf(parentDoc, d => evaluatePart(d, 1));
  assert.deepEqual(
    bomAfter.parts.map(pt => [pt.id, Math.round(pt.mass * 1e6)]),
    bomBefore.parts.map(pt => [pt.id, Math.round(pt.mass * 1e6)]),
    'Multi-loop flexible articulation must preserve BOM part counts and masses',
  );
  assert.ok(bomAfter.parts.length > 0 && bomAfter.parts[0].mass > 0);

  const reloaded = readStudioDoc(JSON.stringify(parentDoc));
  assert.ok('doc' in reloaded);
  assert.ok(Math.abs(instanceJointsOf(reloaded.doc, 'wattA').joints[0].value - (-35)) < 1e-9);
  assert.ok(Math.abs(instanceJointsOf(reloaded.doc, 'wattB').joints[0].value - 45) < 1e-9);
  assert.ok(Math.abs(instanceJointsOf(reloaded.doc, 'stephC').joints[0].value - 30) < 1e-9);

  // 2E. Non-Grashof toggle 4-bar refusal: crank=50, ground=80, coupler=45, rocker=50 cannot reach crank=160 deg!
  const toggleB0 = circleIntersect2D([50, 0], 45, [80, 0], 50, 1);
  const toggleSub = solveDoc({
    ...linkPlate([[0, 0], [80, 0]], 8),
    instances: [
      { id: 'crank', name: 'Crank', doc: linkPlate([[0, 0], [50, 0]], 6), position: [0, 0, 8], rotation: [0, 0, 0] },
      { id: 'coupler', name: 'Coupler', doc: linkPlate([[0, 0], [45, 0]], 6), position: [50, 0, 14], rotation: [0, 0, Math.atan2(toggleB0[1], toggleB0[0] - 50) / DEG] },
      { id: 'rocker', name: 'Rocker', doc: linkPlate([[0, 0], [50, 0]], 6), position: [80, 0, 8], rotation: [0, 0, Math.atan2(toggleB0[1], toggleB0[0] - 80) / DEG] },
    ],
    mates: [
      { id: 'c1', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 'crank', face: 'n2.side0' } },
      { id: 'z1', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'crank', face: 'n1.bottom' } },
      { id: 'c2', kind: 'concentric', a: { part: 'crank', face: 'n3.side0' }, b: { part: 'coupler', face: 'n2.side0' } },
      { id: 'z2', kind: 'coincident', a: { part: 'crank', face: 'n1.top' }, b: { part: 'coupler', face: 'n1.bottom' } },
      { id: 'c3', kind: 'concentric', a: { part: 'base', face: 'n3.side0' }, b: { part: 'rocker', face: 'n2.side0' } },
      { id: 'z3', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'rocker', face: 'n1.bottom' } },
      { id: 'loop', kind: 'concentric', a: { part: 'coupler', face: 'n3.side0' }, b: { part: 'rocker', face: 'n3.side0' } },
    ],
  }).doc;
  const toggleParent: StudioDoc = {
    ...emptyDoc(),
    instances: [{ id: 'tog', name: 'ToggleLinkage', doc: toggleSub, position: [0, 0, 0], rotation: [0, 0, 0], flexible: true }],
  };
  assert.throws(
    () => setInstanceJoints(toggleParent, { part: 'tog', joints: { 'base~crank': 160 } }),
    /does not close|dead point/,
  );
  // Stale out-of-reach value folds rigid cleanly and reports problem via flexPoseOf & instanceJointsOf
  const corruptedOcc = { ...toggleParent.instances![0], joints: { 'base~crank': 160 * DEG } };
  assert.equal(bodyDocOf(corruptedOcc), toggleSub);
  assert.match(flexPoseOf(corruptedOcc).problem ?? '', /does not close|dead point/);
});

test('Flexible Multi-Loop Torture 3: 2-Loop gear-coupled parallel-linkage gripper flexible sub-assembly articulates LIVE under parent-assembly mates', () => {
  const { doc: gripperSub, jaw, L } = buildParallelGripperSubDoc();
  const jawFaces = tablesFor(jaw)('base')!;
  // Inner clamping face of jawL has outward normal [+1, 0, 0] (at local x = +6 mm)
  const jawInnerPlusXFace = Object.entries(jawFaces).find(
    ([name, f]) => name.startsWith('n1.side') && f.kind === 'plane' && f.normal[0] > 0.99,
  )![0];

  // Calibration gauge block centered at X = 0, spanning X in [-15, +15] (half-width = 15 mm, total width = 30 mm):
  // Its left face (-X normal, at world X = -15) opposes jawL's inner +X face (which starts at home world X = -40 + 6 = -34 mm)!
  // Closing jawL's inner face from X = -34 mm to X = -15 mm requires jawL pin X = -21 mm => -20 + 40*cos(120° + delta) = -21 => cos(120° + delta) = -1/40 => 120° + delta = 91.4326° => delta = -28.5674 deg!
  const gaugeBlock = linkPlate([[-9, 25], [9, 25]], 20, 2, 6); // X spans [-15, +15], Y spans [19, 31]
  const gaugeFaces = tablesFor(gaugeBlock)('base')!;
  const gaugeLeftMinusXFace = Object.entries(gaugeFaces).find(
    ([name, f]) => name.startsWith('n1.side') && f.kind === 'plane' && f.normal[0] < -0.99,
  )![0];

  let workcell: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'gauge', name: 'Gauge30mm', doc: gaugeBlock, position: [0, 15, 14], rotation: [0, 0, 0], grounded: true },
      { id: 'grip', name: 'ParallelGripper', doc: gripperSub, position: [0, 0, 0], rotation: [0, 0, 0], grounded: true, rigidity: 'rigid', flexible: false },
    ],
  };

  // Switch gripper occurrence to Flexible and verify 1-DOF synchronized parallel driver 'base~armL1'
  workcell = setInstanceRigidity(workcell, { part: 'grip', rigidity: 'flexible' }).doc;
  const gripJoints0 = instanceJointsOf(workcell, 'grip');
  assert.equal(gripJoints0.flexible, true);
  assert.equal(gripJoints0.problem, undefined);
  assert.deepEqual(gripJoints0.joints.map(j => j.key), ['base~armL1']);

  // 3A. Add LIVE parent-assembly coincident mate between fixed gauge (-X face at X = -15) and 'grip/jawL' (+X face)!
  const clamped = addMate(workcell, {
    kind: 'distance',
    distance: 0,
    a: { part: 'gauge', face: gaugeLeftMinusXFace },
    b: { part: 'grip/jawL', face: jawInnerPlusXFace },
  });
  assert.deepEqual(clamped.problems, [], `Expected 0 parent mate problems, got ${JSON.stringify(clamped.problems)}`);

  const expectedDeltaDeg = (Math.acos(-1 / L) - 120 * DEG) / DEG; // -28.567395 deg
  const solvedDeltaDeg = instanceJointsOf(clamped.doc, 'grip').joints[0].value;
  assert.ok(
    Math.abs(solvedDeltaDeg - expectedDeltaDeg) < 0.02,
    `Expected live parent mate to articulate 2-loop gripper to ${expectedDeltaDeg.toFixed(4)} deg, got ${solvedDeltaDeg.toFixed(4)} deg`,
  );

  // Verify BOTH parallel jaws stayed strictly vertical (0 deg rotation!), symmetric (+21 mm vs -21 mm), AND both 4-bar loops closed < 1e-8 mm!
  const gripOcc = clamped.doc.instances!.find(i => i.id === 'grip')!;
  const posedGrip = bodyDocOf(gripOcc);
  const armL2 = posedGrip.instances!.find(i => i.id === 'armL2')!;
  const jawL = posedGrip.instances!.find(i => i.id === 'jawL')!;
  const armR2 = posedGrip.instances!.find(i => i.id === 'armR2')!;
  const jawR = posedGrip.instances!.find(i => i.id === 'jawR')!;

  assert.ok(Math.abs(jawL.position[0] - (-21)) < 1e-3, `Expected jawL pin at X=-21 mm, got ${jawL.position[0]}`);
  assert.ok(Math.abs(jawR.position[0] - (+21)) < 1e-3, `Expected symmetric geared jawR pin at X=+21 mm, got ${jawR.position[0]}`);
  assert.ok(Math.hypot(jawL.rotation[0], jawL.rotation[1], jawL.rotation[2]) < 1e-5, `Expected 0 deg parallel jawL tilt, got ${JSON.stringify(jawL.rotation)}`);
  assert.ok(Math.hypot(jawR.rotation[0], jawR.rotation[1], jawR.rotation[2]) < 1e-5, `Expected 0 deg parallel jawR tilt, got ${JSON.stringify(jawR.rotation)}`);

  const loopLPinArm = worldPointOf(armL2, [L, 0, 0]);
  const loopLPinJaw = worldPointOf(jawL, [0, 24, 0]);
  const loopRPinArm = worldPointOf(armR2, [L, 0, 0]);
  const loopRPinJaw = worldPointOf(jawR, [0, 24, 0]);
  assert.ok(Math.hypot(loopLPinArm[0] - loopLPinJaw[0], loopLPinArm[1] - loopLPinJaw[1]) < 1e-8, 'Left parallelogram loop pin must stay closed < 1e-8 mm');
  assert.ok(Math.hypot(loopRPinArm[0] - loopRPinJaw[0], loopRPinArm[1] - loopRPinJaw[1]) < 1e-8, 'Right parallelogram loop pin must stay closed < 1e-8 mm');

  // 3B. Edit parent mate from coincident to 8 mm standoff distance (jawL inner face at X = -23 mm => jawL pin at X = -29 mm)!
  const mateId = clamped.mate.id;
  const backedOff = editMate(clamped.doc, { id: mateId, distance: 8 });
  assert.deepEqual(backedOff.problems, []);
  const expectedBackoffDeg = (Math.acos(-9 / L) - 120 * DEG) / DEG; // cos(120° + delta) = -9/40 => -17.018 deg
  const solvedBackoffDeg = instanceJointsOf(backedOff.doc, 'grip').joints[0].value;
  assert.ok(
    Math.abs(solvedBackoffDeg - expectedBackoffDeg) < 0.02,
    `Expected distance=8 mm parent mate to solve ${expectedBackoffDeg.toFixed(4)} deg, got ${solvedBackoffDeg.toFixed(4)} deg`,
  );

  // 3C. Unreachable parent distance (distance: 150 mm, beyond L=40 mm linkage reach & joint limits) reports clean mate conflict without breaking loop closure!
  const unreachable = solveDoc({
    ...backedOff.doc,
    mates: backedOff.doc.mates!.map(m => (m.id === mateId ? { ...m, distance: 150 } : m)),
  });
  assert.equal(unreachable.problems.length, 1);
  assert.ok(Math.abs(instanceJointsOf(unreachable.doc, 'grip').joints[0].value - solvedBackoffDeg) < 1e-6, 'Prior valid closed-loop joint state preserved on unreachable parent mate');
});
