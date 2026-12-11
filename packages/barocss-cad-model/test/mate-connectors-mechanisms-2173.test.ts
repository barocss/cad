import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, type PartInstance, type StudioDoc } from '../src/doc/types';
import {
  addPartMateConnector,
  connectorFrameFromResolved,
  diagnoseMechanismDof,
  faceTableFrom,
  MATE_CONNECTOR_PREFIX,
  removePartMateConnector,
  resolvePartMateConnectors,
  solveAssembly,
  solveClosedLoopMechanism,
  sweepMechanismMotion,
  withPartMateConnectorsInFaceTable,
  type MechanismBody,
  type MechanismJoint,
} from '../src/assembly';
import { snapshotOf } from '../src/engine';

function makeBlockPart(w = 40, d = 30, h = 20): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: h },
    ],
    outputs: { block: { node: 1, side: 'solid' } },
    nextId: 2,
  };
}

describe('Part-Level Mate Connectors & Closed-Loop Mechanism Solver (#2173 Part 8)', () => {
  it('authors explicit, entity-anchored, and between-entities Part Mate Connectors and mates via FaceTable', () => {
    let basePart = makeBlockPart(40, 30, 20);
    // 1. Entity-anchored connector on top face with local offset [5, 0, 0] and 90 deg turn
    basePart = addPartMateConnector(basePart, {
      id: 'top_mount',
      name: 'Top Mount',
      anchor: { kind: 'entity', ref: 'n1.top', point: 'centre' },
      offset: [5, 0, 0],
      turnDeg: 90,
    });
    // 2. Between-entities midpoint connector centered exactly between bottom and top faces -> (20, 15, 10)
    basePart = addPartMateConnector(basePart, {
      id: 'mid_body',
      name: 'Body Midpoint',
      anchor: { kind: 'between', refA: 'n1.bottom', refB: 'n1.top' },
    });

    let lidPart = makeBlockPart(20, 20, 10);
    lidPart = addPartMateConnector(lidPart, {
      id: 'bottom_mount',
      name: 'Lid Bottom Mount',
      anchor: { kind: 'entity', ref: 'n1.bottom', point: 'centre' },
      flipZ: true,
    });

    const baseTable = withPartMateConnectorsInFaceTable(basePart, faceTableFrom(snapshotOf(basePart).outputs));
    const lidTable = withPartMateConnectorsInFaceTable(lidPart, faceTableFrom(snapshotOf(lidPart).outputs));

    const resolvedBase = resolvePartMateConnectors(basePart, baseTable);
    assert.equal(resolvedBase.unresolved.length, 0);
    assert.equal(resolvedBase.resolved.length, 2);

    const midConn = resolvedBase.resolved.find(c => c.id === 'mid_body')!;
    assert.ok(Math.hypot(midConn.origin[0] - 20, midConn.origin[1] - 15, midConn.origin[2] - 10) < 1e-5);

    // Mate lidPart onto basePart using ONLY their authored part-level connector:* names!
    const instances: PartInstance[] = [
      { id: 'base', name: 'Base', doc: basePart, position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
      { id: 'lid', name: 'Lid', doc: lidPart, position: [100, 100, 100], rotation: [0, 0, 0] },
    ];
    const tables = new Map([['base', baseTable], ['lid', lidTable]]);
    const solved = solveAssembly(
      instances,
      [{
        id: 'm1',
        kind: 'fastened',
        a: { part: 'base', face: `${MATE_CONNECTOR_PREFIX}top_mount` },
        b: { part: 'lid', face: `${MATE_CONNECTOR_PREFIX}bottom_mount` },
      }],
      p => tables.get(p),
    );
    assert.equal(solved.problems.length, 0, `unexpected mate problems: ${JSON.stringify(solved.problems)}`);
    const placedLid = solved.instances.find(i => i.id === 'lid')!;
    // Base top_mount is at (20, 15, 20) + rotated local X offset [5, 0, 0] -> since turnDeg=90, local X is +Y -> (20, 20, 20)
    // Lid bottom_mount is at lid local (10, 10, 0) rotated 90 deg -> lid bottom sits at z = 20!
    assert.ok(Math.abs(placedLid.position[2] - 20) < 1e-4, `lid Z should sit flush at 20 mm, got ${placedLid.position[2]}`);

    // Verify removePartMateConnector cleans up cleanly
    const stripped = removePartMateConnector(removePartMateConnector(basePart, 'top_mount'), 'mid_body');
    assert.equal(stripped.mateConnectors, undefined);
    // Also verify explicit connector frame helper
    const expDoc = addPartMateConnector(emptyDoc(), {
      id: 'origin_c', name: 'Origin', anchor: { kind: 'explicit', origin: [1, 2, 3], zAxis: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    const expFrame = connectorFrameFromResolved(resolvePartMateConnectors(expDoc).resolved[0]);
    assert.deepEqual(expFrame.origin, [1, 2, 3]);
  });

  it('solves closed-loop Grashof 4-Bar Linkage over full 360 deg sweep with exact Jacobian DOF diagnostics', () => {
    // Planar 4-bar in XY (Z axis revolute hinges):
    // Ground O2=(0,0,0) to O4=(100,0,0), Crank a=30, Coupler b=90, Rocker c=70
    const a = 30, b = 90, c = 70, d = 100;
    const bodies: MechanismBody[] = [
      { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'crank', position: [0, 0, 0], rotation: [0, 0, 45] },
      { id: 'coupler', position: [21, 21, 0], rotation: [0, 0, 20] },
      { id: 'rocker', position: [100, 0, 0], rotation: [0, 0, 110] },
    ];
    const zFrame = (x: number, y: number) => ({ origin: [x, y, 0] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number], zAxis: [0, 0, 1] as [number, number, number] });

    const freeJoints: MechanismJoint[] = [
      { id: 'J1_crank', kind: 'revolute', bodyA: 'ground', bodyB: 'crank', frameA: zFrame(0, 0), frameB: zFrame(0, 0) },
      { id: 'J2_pin', kind: 'revolute', bodyA: 'crank', bodyB: 'coupler', frameA: zFrame(a, 0), frameB: zFrame(0, 0) },
      { id: 'J3_pin', kind: 'revolute', bodyA: 'coupler', bodyB: 'rocker', frameA: zFrame(b, 0), frameB: zFrame(c, 0) },
      { id: 'J4_rocker', kind: 'revolute', bodyA: 'ground', bodyB: 'rocker', frameA: zFrame(d, 0), frameB: zFrame(0, 0) },
    ];

    // Solve assembled pose at crank = 45 deg first
    const drivenJoints: MechanismJoint[] = freeJoints.map(j => (j.id === 'J1_crank' ? { ...j, angleDeg: 45 } : j));
    const initSolve = solveClosedLoopMechanism(bodies, drivenJoints);
    assert.equal(initSolve.converged, true, `4-bar failed to converge: maxRes=${initSolve.maxResidual}`);
    assert.ok(initSolve.maxResidual < 1e-6);

    // Diagnose DOF at converged pose:
    // - Undriven 4-bar in 3D: 3 free bodies (18 vars), 4 revolute joints (20 eqs), 3 redundant out-of-plane constraints -> rank 17 -> actualDof = 1!
    const solvedBodies: MechanismBody[] = bodies.map(body => {
      const p = initSolve.poses.find(x => x.id === body.id)!;
      return { ...body, position: p.position, rotation: p.rotation };
    });
    const diagFree = diagnoseMechanismDof(solvedBodies, freeJoints);
    assert.equal(diagFree.closedLoops.length, 1, '4-bar has 1 fundamental closed loop');
    assert.equal(diagFree.actualDof, 1, `expected 1 actual DOF for undriven 4-bar, got ${diagFree.actualDof}`);
    assert.equal(diagFree.planarGrueblerDof, 1);
    assert.equal(diagFree.redundantConstraints, 3, '3 redundant planar constraints in 3D');

    // Driven 4-bar -> actualDof = 0!
    const diagDriven = diagnoseMechanismDof(solvedBodies, drivenJoints);
    assert.equal(diagDriven.actualDof, 0, 'driven 4-bar must have 0 free DOF');

    // Full 360-degree warm-started motion sweep (36 steps) + coupler midpoint path trace!
    const sweep = sweepMechanismMotion({
      bodies: solvedBodies,
      joints: drivenJoints,
      drivers: [{ jointId: 'J1_crank', parameter: 'angleDeg', start: 45, end: 405 }],
      steps: 36,
      tracePoints: [{ id: 'coupler_mid', bodyId: 'coupler', localPoint: [b / 2, 15, 0] }],
    });
    assert.equal(sweep.allConverged, true, `4-bar 360 sweep failed: maxRes=${sweep.maxResidualAcrossSweep}`);
    assert.ok(sweep.maxResidualAcrossSweep < 1e-5);
    // Start and end coupler point after 360 deg full revolution must close back onto itself!
    const pStart = sweep.steps[0].tracedPoints.coupler_mid;
    const pEnd = sweep.steps[sweep.steps.length - 1].tracedPoints.coupler_mid;
    assert.ok(Math.hypot(pEnd[0] - pStart[0], pEnd[1] - pStart[1], pEnd[2] - pStart[2]) < 1e-3, '360 deg coupler curve must close smoothly');
  });

  it('solves closed-loop Crank-Slider mechanism to exact analytical piston kinematics and detects joint limits', () => {
    // Crank r = 25 mm about Z at origin, Connecting Rod L = 80 mm, Piston slides along +X!
    const r = 25, L = 80;
    const bodies: MechanismBody[] = [
      { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'crank', position: [0, 0, 0], rotation: [0, 0, 30] },
      { id: 'rod', position: [21, 12, 0], rotation: [0, 0, -9] },
      { id: 'piston', position: [100, 0, 0], rotation: [0, 0, 0] },
    ];
    const zFrame = (x: number, y: number) => ({ origin: [x, y, 0] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number], zAxis: [0, 0, 1] as [number, number, number] });
    // Slider axis along +X: zAxis = [1, 0, 0], xAxis = [0, 1, 0]
    const xSlideFrame = { origin: [0, 0, 0] as [number, number, number], xAxis: [0, 1, 0] as [number, number, number], zAxis: [1, 0, 0] as [number, number, number] };

    const joints: MechanismJoint[] = [
      { id: 'crank_rev', kind: 'revolute', bodyA: 'ground', bodyB: 'crank', frameA: zFrame(0, 0), frameB: zFrame(0, 0), angleDeg: 0 },
      { id: 'crank_pin', kind: 'revolute', bodyA: 'crank', bodyB: 'rod', frameA: zFrame(r, 0), frameB: zFrame(0, 0) },
      { id: 'wrist_pin', kind: 'revolute', bodyA: 'rod', bodyB: 'piston', frameA: zFrame(L, 0), frameB: zFrame(0, 0) },
      { id: 'piston_slide', kind: 'slider', bodyA: 'ground', bodyB: 'piston', frameA: xSlideFrame, frameB: xSlideFrame, positionLimitsMm: [60, 105] },
    ];

    const sweep = sweepMechanismMotion({
      bodies,
      joints,
      drivers: [{ jointId: 'crank_rev', parameter: 'angleDeg', start: 0, end: 180 }],
      steps: 18,
    });
    assert.equal(sweep.allConverged, true, `crank-slider sweep failed: maxRes=${sweep.maxResidualAcrossSweep}`);
    assert.ok(sweep.maxResidualAcrossSweep < 1e-5);

    // Check exact analytical piston position x(theta) = r*cos(theta) + sqrt(L^2 - r^2*sin^2(theta)) at every step!
    for (const step of sweep.steps) {
      const deg = step.driverValues.crank_rev;
      const rad = (deg * Math.PI) / 180;
      const expectedX = r * Math.cos(rad) + Math.sqrt(L * L - (r * Math.sin(rad)) ** 2);
      const pistonPose = step.poses.find(p => p.id === 'piston')!;
      assert.ok(
        Math.abs(pistonPose.position[0] - expectedX) < 1e-4,
        `at ${deg} deg: piston X = ${pistonPose.position[0]} vs analytical ${expectedX}`,
      );
    }

    // BDC is at x = 80 - 25 = 55 mm which violates positionLimitsMm: [60, 105] -> must be flagged!
    assert.equal(sweep.anyLimitViolations, true, 'BDC 55 mm must trigger [60, 105] mm slider limit diagnostic');
  });
});
