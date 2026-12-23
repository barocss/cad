import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, rectanglePart, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { rotationMatrix } from '../src/engine/placement';
import { faceTableOf } from '../src/assembly/faces';
import { solveDoc } from '../src/assembly/edit';
import type { Mate, Vec3 } from '../src/assembly/mates';
import { applyTo, forwardKinematics } from '../src/robot/fk';
import { closeLoops, loopCloserOf } from '../src/robot/loop';
import { linkBodies, linkMasses, massMatrix, rnea } from '../src/robot/dynamics';
import { checkMotion, gravityRawOf, moveRawOf, partsOf, poseOf, robotViewOf, sweepOf, treeOf, withWaypoint } from '../src/robot/verbs';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

function near(actual: number, expected: number, tol: number, label = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`,
  );
}

type HoleSpec = { axis: 'x' | 'y' | 'z'; center: [number, number]; radius: number };

function blockWithHoles(w: number, d: number, h: number, holes: readonly HoleSpec[]): StudioDoc {
  const nodes: ModelNode[] = [
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] } as ModelNode,
    { kind: 'extrude', sketch: 0, height: h } as ModelNode,
  ];
  for (const hole of holes) {
    nodes.push({
      kind: 'hole',
      parent: { node: nodes.length - 1, side: 'solid' },
      center: hole.center,
      radius: hole.radius,
      ...(hole.axis !== 'z' ? { axis: hole.axis } : {}),
    } as ModelNode);
  }
  return { ...emptyDoc(), nodes };
}

/** Link carrying a cylindrical hinge hole along Z at [0, 0] and an open shallow spherical socket dish on its +Z face at [0, socketY, h + 2.2]. */
function armWithSocketCupAtY(
  socketY: number,
  hingeRadius: number,
  socketRadius: number,
): { doc: StudioDoc; cylFace: string; flatBottom: string; sphereFace: string; socketZ: number } {
  const h = 5;
  const socketZ = h + 2.2;
  const doc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [-6, -6], max: [6, socketY + 6] } as ModelNode,
      { kind: 'extrude', sketch: 0, height: h } as ModelNode,
      { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [0, 0], radius: hingeRadius } as ModelNode,
      {
        kind: 'sketch',
        plane: { origin: [0, 0, socketZ], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'loop',
        segments: [
          { kind: 'arc', start: [0, socketY - socketRadius], center: [0, socketY], direction: 'ccw' },
          { kind: 'line', start: [0, socketY + socketRadius] },
        ],
      } as ModelNode,
      { kind: 'revolve', sketch: 3, axis: 'y', angle: 360 } as ModelNode,
      { kind: 'difference', parent: { node: 2, side: 'solid' }, tool: { node: 4, side: 'solid' } } as ModelNode,
    ],
  };
  const ft = faceTableOf(doc);
  const sphereEntry = Object.entries(ft).find(([, f]) => f.kind === 'sphere');
  const cylEntry = Object.entries(ft).find(([, f]) => f.kind === 'cylinder' && Math.abs(f.radius - hingeRadius) < 1e-6);
  const flatBottomEntry = Object.entries(ft).find(
    ([, f]) => f.kind === 'plane' && Math.abs(f.normal[2] + 1) < 1e-6 && Math.abs(f.point[2]) < 1e-6,
  );
  assert.ok(sphereEntry && cylEntry && flatBottomEntry, `Missing expected socket arm faces: ${JSON.stringify(Object.keys(ft))}`);
  return { doc, cylFace: cylEntry[0], flatBottom: flatBottomEntry[0], sphereFace: sphereEntry[0], socketZ };
}

/** 3D spatial coupler rod connecting two zero-clearance spherical ball ends (radius = socketRadius) at [0, 0, 0] and [0, L, 0] via a slender stem. */
function couplerWithTwoBalls(L: number, ballRadius: number): { doc: StudioDoc; sphere0: string; sphere1: string } {
  const stemInset = ballRadius * 0.72;
  const doc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      {
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'arc', start: [0, -ballRadius], center: [0, 0], direction: 'ccw' },
          { kind: 'line', start: [0, ballRadius] },
        ],
      } as ModelNode,
      { kind: 'revolve', sketch: 0, axis: 'y', angle: 360 } as ModelNode,
      {
        kind: 'sketch',
        profile: 'rectangle',
        min: [-1.6, stemInset],
        max: [1.6, L - stemInset],
      } as ModelNode,
      { kind: 'extrude', sketch: 2, height: 3.0, symmetric: true } as ModelNode,
      { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } } as ModelNode,
      {
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'arc', start: [0, L - ballRadius], center: [0, L], direction: 'ccw' },
          { kind: 'line', start: [0, L + ballRadius] },
        ],
      } as ModelNode,
      { kind: 'revolve', sketch: 5, axis: 'y', angle: 360 } as ModelNode,
      { kind: 'union', left: { node: 4, side: 'solid' }, right: { node: 6, side: 'solid' } } as ModelNode,
    ],
  };
  const spheres = Object.entries(faceTableOf(doc)).filter(([, f]) => f.kind === 'sphere');
  assert.equal(spheres.length, 2, `Expected 2 sphere faces on coupler, got ${spheres.length}`);
  const sorted = spheres.sort((a, b) => (a[1].kind === 'sphere' && b[1].kind === 'sphere' ? a[1].point[1] - b[1].point[1] : 0));
  return { doc, sphere0: sorted[0]![0], sphere1: sorted[1]![0] };
}

/**
 * True 3D Spatial RSSR 4-bar linkage with zero-clearance ball-in-socket cups:
 * - Crank turns around world Z axis at [0, 0, 14] on grounded `hub1`, carrying a +Z-opening spherical socket A at [0, 16, 21.2].
 * - Rocker turns around orthogonal world X axis at [-29, 62, 48] on grounded `hub2` (rotated 90° about Y so its local +Z socket opens toward +X!),
 *   carrying spherical socket B on plane X = -29 + 7.2 = -21.8, swinging in YZ around [62, 48] with radius 32 mm (upper branch Z_B > 55 > 21.2).
 * - Coupler length L = 72 mm leaves both sockets cleanly along their open +Z / +X hemispheres with zero stem-to-rim clash!
 */
function buildSpatialRssrDoc() {
  const r1 = 16;
  const r4 = 32;
  const L = 72;

  const base = rectanglePart(20, 20, 6);
  const hub1 = blockWithHoles(16, 16, 8, [{ axis: 'z', center: [8, 8], radius: 3 }]);
  const hub2 = blockWithHoles(16, 16, 8, [{ axis: 'z', center: [8, 8], radius: 3 }]);

  const crankSpec = armWithSocketCupAtY(r1, 3, 5.2);
  const rockerSpec = armWithSocketCupAtY(r4, 3, 5.2);
  const couplerSpec = couplerWithTwoBalls(L, 5.2);
  const socketZ = crankSpec.socketZ;
  const hub2Origin: Vec3 = [-29 + socketZ, 62, 48];

  const mates: Mate[] = [
    { id: 'crank_conc', kind: 'concentric', a: { part: 'hub1', face: 'n2.side0' }, b: { part: 'crank', face: crankSpec.cylFace } },
    { id: 'crank_coin', kind: 'coincident', a: { part: 'hub1', face: 'n1.top' }, b: { part: 'crank', face: crankSpec.flatBottom } },
    { id: 'rocker_conc', kind: 'concentric', a: { part: 'hub2', face: 'n2.side0' }, b: { part: 'rocker', face: rockerSpec.cylFace } },
    { id: 'rocker_coin', kind: 'coincident', a: { part: 'hub2', face: 'n1.top' }, b: { part: 'rocker', face: rockerSpec.flatBottom } },
    { id: 'ball_a', kind: 'concentric', a: { part: 'crank', face: crankSpec.sphereFace }, b: { part: 'coupler', face: couplerSpec.sphere0 } },
    { id: 'ball_b', kind: 'concentric', a: { part: 'coupler', face: couplerSpec.sphere1 }, b: { part: 'rocker', face: rockerSpec.sphereFace } },
  ];

  // Start coupler and rocker intentionally displaced from closure (near upper-Z rocker branch) so solveDoc closes the 3D spatial RSSR loop!
  const doc: StudioDoc = {
    ...base,
    instances: [
      { id: 'hub1', name: 'hub1', doc: hub1, position: [-8, -8, 6], rotation: [0, 0, 0], grounded: true },
      { id: 'hub2', name: 'hub2', doc: hub2, position: [-37, 54, 56], rotation: [0, 90, 0], grounded: true },
      { id: 'crank', name: 'crank', doc: crankSpec.doc, position: [0, 0, 14], rotation: [0, 0, 0] },
      { id: 'coupler', name: 'coupler', doc: couplerSpec.doc, position: [-3, 20, 24], rotation: [32, 16, 12] },
      { id: 'rocker', name: 'rocker', doc: rockerSpec.doc, position: [-29, 62, 48], rotation: [-35, 90, 0] },
    ],
    mates,
  };

  return { doc, r1, r4, L, socketZ, hub2Origin };
}

/** Planar Grashof 4-bar linkage (L0=80, L1=24, L2=76, L3=56 mm) with heavy rocker for high-sensitivity virtual-work torque checks. */
function buildPlanarFourBarDoc(): StudioDoc {
  const L0 = 80, L1 = 24, L2 = 76, L3 = 56;
  const cosA = L2 / (2 * L3);
  const sinA = Math.sqrt(1 - cosA * cosA);
  const Jx = L1 + L2 * cosA;
  const Jy = L2 * sinA;
  const couplerDeg = (Math.atan2(Jy, Jx - L1) * 180) / Math.PI;
  const rockerDeg = (Math.atan2(Jy, Jx - L0) * 180) / Math.PI;

  const base = blockWithHoles(120, 30, 8, [
    { axis: 'z', center: [10, 15], radius: 3 },
    { axis: 'z', center: [10 + L0, 15], radius: 3 },
  ]);
  const crank = blockWithHoles(L1 + 10, 10, 6, [
    { axis: 'z', center: [5, 5], radius: 3 },
    { axis: 'z', center: [5 + L1, 5], radius: 2.5 },
  ]);
  const coupler = blockWithHoles(L2 + 10, 10, 6, [
    { axis: 'z', center: [5, 5], radius: 2.5 },
    { axis: 'z', center: [5 + L2, 5], radius: 2.5 },
  ]);
  const rocker = blockWithHoles(L3 + 16, 22, 24, [
    { axis: 'z', center: [8, 11], radius: 3 },
    { axis: 'z', center: [8 + L3, 11], radius: 2.5 },
  ]);

  const placePinAt = (wx: number, wy: number, wz: number, lx: number, ly: number, deg: number): Vec3 => {
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    return [wx - (c * lx - s * ly), wy - (s * lx + c * ly), wz];
  };

  return {
    ...base,
    instances: [
      { id: 'crank', name: 'crank', doc: crank, position: placePinAt(10, 15, 8, 5, 5, 0), rotation: [0, 0, 0] },
      { id: 'coupler', name: 'coupler', doc: coupler, position: placePinAt(10 + L1, 15, 14, 5, 5, couplerDeg), rotation: [0, 0, couplerDeg] },
      { id: 'rocker', name: 'rocker', doc: rocker, position: placePinAt(10 + L0, 15, 8, 8, 11, rockerDeg), rotation: [0, 0, rockerDeg] },
    ],
    mates: [
      { id: 'm_bc_conc', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 'crank', face: 'n2.side0' } },
      { id: 'm_bc_coin', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'crank', face: 'n1.bottom' } },
      { id: 'm_cc_conc', kind: 'concentric', a: { part: 'crank', face: 'n3.side0' }, b: { part: 'coupler', face: 'n2.side0' } },
      { id: 'm_cc_coin', kind: 'coincident', a: { part: 'crank', face: 'n1.top' }, b: { part: 'coupler', face: 'n1.bottom' } },
      { id: 'm_br_conc', kind: 'concentric', a: { part: 'base', face: 'n3.side0' }, b: { part: 'rocker', face: 'n2.side0' } },
      { id: 'm_br_coin', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'rocker', face: 'n1.bottom' } },
      { id: 'm_cr_conc', kind: 'concentric', a: { part: 'coupler', face: 'n3.side0' }, b: { part: 'rocker', face: 'n3.side0' } },
    ],
  };
}

/** Offset slider-crank with heavy piston for mixed rotational-driver / prismatic-passive virtual-work & RNEA tests. */
function buildOffsetSliderCrankDoc(e = 6): StudioDoc {
  const r = 28, L = 68;
  const dx = Math.sqrt(L * L - e * e);
  const yb = 30 + e;
  const W0x = 30 + r + dx;
  const base = blockWithHoles(220, 70, 10, [{ axis: 'z', center: [30, 30], radius: 4 }]);
  const crank = blockWithHoles(r + 10, 10, 6, [
    { axis: 'z', center: [5, 5], radius: 4 },
    { axis: 'z', center: [5 + r, 5], radius: 2.5 },
  ]);
  const rod = blockWithHoles(dx + 10, 10 + e, 6, [
    { axis: 'z', center: [5, 5], radius: 2.5 },
    { axis: 'z', center: [5 + dx, 5 + e], radius: 2.5 },
  ]);
  const piston = blockWithHoles(32, 22, 22, [
    { axis: 'z', center: [8, 11], radius: 2.5 },
    { axis: 'x', center: [11, 11], radius: 3 },
  ]);
  const guide = blockWithHoles(50, 22, 22, [{ axis: 'x', center: [11, 11], radius: 3 }]);

  return {
    ...base,
    instances: [
      { id: 'crank', name: 'crank', doc: crank, position: [25, 25, 10], rotation: [0, 0, 0] },
      { id: 'rod', name: 'rod', doc: rod, position: [25 + r, 25, 16], rotation: [0, 0, 0] },
      { id: 'piston', name: 'piston', doc: piston, position: [W0x - 8, yb - 11, 22], rotation: [0, 0, 0] },
      { id: 'guide', name: 'guide', doc: guide, position: [170, yb - 11, 22], rotation: [0, 0, 0], grounded: true },
    ],
    mates: [
      { id: 'c_conc', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 'crank', face: 'n2.side0' } },
      { id: 'c_coin', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'crank', face: 'n1.bottom' } },
      { id: 'r_conc', kind: 'concentric', a: { part: 'crank', face: 'n3.side0' }, b: { part: 'rod', face: 'n2.side0' } },
      { id: 'r_coin', kind: 'coincident', a: { part: 'crank', face: 'n1.top' }, b: { part: 'rod', face: 'n1.bottom' } },
      { id: 'bore', kind: 'concentric', a: { part: 'guide', face: 'n2.side0' }, b: { part: 'piston', face: 'n3.side0' } },
      { id: 'wrist', kind: 'concentric', a: { part: 'rod', face: 'n3.side0' }, b: { part: 'piston', face: 'n2.side0' } },
    ],
  };
}

function potentialEnergyJ(
  tree: ReturnType<typeof treeOf>,
  masses: ReturnType<typeof linkMasses>,
  qClosed: Readonly<Record<string, number>>,
  g: readonly [number, number, number],
): number {
  const fk = forwardKinematics(tree, qClosed);
  let V = 0;
  for (const l of tree.links) {
    const m = masses.get(l.id);
    if (!m || !(m.massKg > 0)) continue;
    const M = fk.motions.get(l.id);
    if (!M) continue;
    const cMm = applyTo(M, m.com);
    V += -m.massKg * (g[0] * (cMm[0] * 1e-3) + g[1] * (cMm[1] * 1e-3) + g[2] * (cMm[2] * 1e-3));
  }
  return V;
}

function kineticEnergyFromClosedManifoldJ(
  tree: ReturnType<typeof treeOf>,
  bodies: ReturnType<typeof linkBodies>,
  closer: NonNullable<ReturnType<typeof loopCloserOf>>,
  qClosed: Readonly<Record<string, number>>,
  qdDrivers: Readonly<Record<string, number>>,
): number {
  const dt = 1e-6;
  const drvPlus = Object.fromEntries(closer.drivers.map(k => [k, (qClosed[k] ?? 0) + dt * (qdDrivers[k] ?? 0)]));
  const drvMinus = Object.fromEntries(closer.drivers.map(k => [k, (qClosed[k] ?? 0) - dt * (qdDrivers[k] ?? 0)]));
  const qPlus = { ...qClosed, ...closeLoops(tree, closer, drvPlus, qClosed).q };
  const qMinus = { ...qClosed, ...closeLoops(tree, closer, drvMinus, qClosed).q };
  const fk0 = forwardKinematics(tree, qClosed);
  const fkP = forwardKinematics(tree, qPlus);
  const fkM = forwardKinematics(tree, qMinus);

  let T = 0;
  for (const l of tree.links) {
    const b = bodies.get(l.id);
    if (!b || !(b.massKg > 0)) continue;
    const M0 = fk0.motions.get(l.id)!;
    const MP = fkP.motions.get(l.id)!;
    const MM = fkM.motions.get(l.id)!;

    const cP = applyTo(MP, b.com);
    const cM = applyTo(MM, b.com);
    const vx = ((cP[0] - cM[0]) * 1e-3) / (2 * dt);
    const vy = ((cP[1] - cM[1]) * 1e-3) / (2 * dt);
    const vz = ((cP[2] - cM[2]) * 1e-3) / (2 * dt);
    const transKE = 0.5 * b.massKg * (vx * vx + vy * vy + vz * vz);

    const R0 = M0.R;
    const dR = new Float64Array(9);
    for (let i = 0; i < 9; i++) dR[i] = (MP.R[i] - MM.R[i]) / (2 * dt);
    const W = new Float64Array(9);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        W[r * 3 + c] = dR[r * 3] * R0[c * 3] + dR[r * 3 + 1] * R0[c * 3 + 1] + dR[r * 3 + 2] * R0[c * 3 + 2];
      }
    }
    const wx = 0.5 * (W[2 * 3 + 1] - W[1 * 3 + 2]);
    const wy = 0.5 * (W[0 * 3 + 2] - W[2 * 3 + 0]);
    const wz = 0.5 * (W[1 * 3 + 0] - W[0 * 3 + 1]);

    const I0 = b.I;
    const tmp = new Float64Array(9);
    const Iw = new Float64Array(9);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        tmp[r * 3 + c] = R0[r * 3] * I0[c] + R0[r * 3 + 1] * I0[3 + c] + R0[r * 3 + 2] * I0[6 + c];
      }
    }
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        Iw[r * 3 + c] = tmp[r * 3] * R0[c * 3] + tmp[r * 3 + 1] * R0[c * 3 + 1] + tmp[r * 3 + 2] * R0[c * 3 + 2];
      }
    }
    const Iwx = Iw[0] * wx + Iw[1] * wy + Iw[2] * wz;
    const Iwy = Iw[3] * wx + Iw[4] * wy + Iw[5] * wz;
    const IwZ = Iw[6] * wx + Iw[7] * wy + Iw[8] * wz;
    const rotKE = 0.5 * (wx * Iwx + wy * Iwy + wz * IwZ);
    T += transKE + rotKE;
  }
  return T;
}

test('Spatial 3D RSSR ball-joint 4-bar: solveDoc closes displaced 3D pose, prioritizes grounded crank driver, and certifies spherical sweep & collisions', async () => {
  const { doc, r1, r4, L, socketZ, hub2Origin } = buildSpatialRssrDoc();
  const solved = solveDoc(doc);
  assert.deepEqual(solved.problems, [], `Expected 0 mate problems on spatial 3D RSSR, got ${JSON.stringify(solved.problems)}`);

  const worldPt = (partId: string, local: Vec3): Vec3 => {
    const inst = solved.doc.instances!.find(i => i.id === partId)!;
    const R = rotationMatrix(inst.rotation);
    return [
      R[0] * local[0] + R[1] * local[1] + R[2] * local[2] + inst.position[0],
      R[3] * local[0] + R[4] * local[1] + R[5] * local[2] + inst.position[1],
      R[6] * local[0] + R[7] * local[1] + R[8] * local[2] + inst.position[2],
    ];
  };
  const ballACrank = worldPt('crank', [0, r1, socketZ]);
  const ballACoupler = worldPt('coupler', [0, 0, 0]);
  const ballBCoupler = worldPt('coupler', [0, L, 0]);
  const ballBRocker = worldPt('rocker', [0, r4, socketZ]);
  assert.ok(Math.hypot(...ballACrank.map((v, i) => v - ballACoupler[i])) < 1e-7, 'Ball A closed to sub-100nm');
  assert.ok(Math.hypot(...ballBCoupler.map((v, i) => v - ballBRocker[i])) < 1e-7, 'Ball B closed to sub-100nm');

  const baseEval = await evaluate(solved.doc);
  assert.ok(baseEval.ok);
  const view = await robotViewOf(solved.doc, baseEval.bodies, evaluate);
  const tree = treeOf(view);
  assert.deepEqual(tree.problems, []);
  assert.equal(tree.loops.length, 1);

  const sphereFits = (tree.fits ?? []).filter(f => f.kind === 'sphere');
  assert.equal(sphereFits.length, 2, 'Both sphere-sphere concentric ball joints recorded as spherical fits');

  const closer = loopCloserOf(solved.doc, tree)!;
  assert.ok(closer);
  assert.equal(closer.freedom, 2);
  const crankJoint = tree.joints.find(j => j.child === 'crank')!;
  assert.ok(
    closer.drivers.includes(crankJoint.key),
    `Expected grounded crank ${crankJoint.key} in canonical drivers, got ${JSON.stringify(closer.drivers)}`,
  );
  assert.ok(
    !closer.drivers.every(d => d.includes('#')),
    `Primary 1-DOF grounded joint must take priority over decomposed #0/#1/#2 ball sub-joints: ${JSON.stringify(closer.drivers)}`,
  );

  // Sweep crank across non-planar 3D motion (-35°..+45°) and verify exact 3D RSSR spatial sphere-centre invariant ||A - B|| = L!
  let prevQ: Record<string, number> = {};
  const rockerJoint = tree.joints.find(j => j.child === 'rocker')!;
  assert.ok(rockerJoint, 'Rocker revolute joint present in tree');
  const anglesSeen: number[] = [];
  for (const deg of [-35, -20, 0, 20, 35, 45]) {
    const rad = (deg * Math.PI) / 180;
    const out = closeLoops(tree, closer, { [crankJoint.key]: rad }, prevQ);
    prevQ = out.q;
    assert.ok(out.residual <= 1e-9, `Residual at ${deg}°: ${out.residual}`);
    const posed = poseOf(view, { [crankJoint.key]: rad }, tree);
    assert.ok((posed.reply.loops?.residual ?? 1) <= 1e-9);
    const fk = forwardKinematics(tree, out.q);
    const pA = applyTo(fk.motions.get('crank')!, ballACrank);
    const pB = applyTo(fk.motions.get('rocker')!, ballBRocker);
    const distAB = Math.hypot(pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2]);
    near(distAB, L, 1e-6, `3D RSSR coupler length at crank=${deg}°`);
    near(pB[0], hub2Origin[0], 1e-5, `Rocker ball X stays on YZ plane at crank=${deg}°`);
    near(Math.hypot(pB[1] - hub2Origin[1], pB[2] - hub2Origin[2]), r4, 1e-5, `Rocker ball YZ radius at crank=${deg}°`);
    anglesSeen.push(out.q[rockerJoint.key] ?? 0);
  }
  assert.ok(Math.max(...anglesSeen) - Math.min(...anglesSeen) > 0.1, 'Orthogonal X-axis rocker genuinely articulates in 3D as Z-axis crank turns');

  // Chord-closed collision sweep recognizes zero-clearance spherical ball-in-socket running fits (`clear: true`)
  const clearSweep = sweepOf(view, {}, { [crankJoint.key]: (30 * Math.PI) / 180 }, tree, { close: true });
  assert.equal(clearSweep.reply.clear, true, JSON.stringify(clearSweep.reply));
  assert.ok(
    clearSweep.reply.designed.some(d => d.why.includes('spherical fit')),
    `Expected spherical fit in designed seats, got ${JSON.stringify(clearSweep.reply.designed)}`,
  );
  assert.ok((clearSweep.reply.loops?.chords ?? 0) >= 30);

  // Timed motion checkMotion also passes cleanly, and catches a grounded obstacle placed in the 3D coupler sweep envelope!
  const docWithMotion = withWaypoint(view, {
    motion: 'spatial_sweep',
    values: { [crankJoint.key]: 35 },
    limits: { default: { velocity: 90, acceleration: 180 } },
  }, tree);
  const viewMotion = await robotViewOf(docWithMotion, baseEval.bodies, evaluate);
  const timedClear = checkMotion(viewMotion, 'spatial_sweep', treeOf(viewMotion));
  assert.equal(timedClear.clear, true, JSON.stringify(timedClear));

  // Place an obstacle block across the crank/coupler swept 3D path ([-15..-7, 8..16, 12..30])
  const obstacleDoc: StudioDoc = {
    ...docWithMotion,
    instances: [
      ...docWithMotion.instances!,
      {
        id: 'pillar',
        name: 'pillar',
        doc: rectanglePart(8, 8, 18),
        position: [-15, 8, 12],
        rotation: [0, 0, 0],
        grounded: true,
      },
    ],
  };
  const obsWithMotion = withWaypoint(
    await robotViewOf(obstacleDoc, baseEval.bodies, evaluate),
    { motion: 'hit_pillar', values: { [crankJoint.key]: 45 }, limits: { default: { velocity: 90, acceleration: 180 } } },
  );
  const obsView = await robotViewOf(obsWithMotion, baseEval.bodies, evaluate);
  const hitRes = sweepOf(obsView, {}, { [crankJoint.key]: (45 * Math.PI) / 180 }, treeOf(obsView), { close: true });
  assert.equal(hitRes.reply.clear, false, 'Expected crank/coupler to collide with obstacle pillar along closed-loop 3D sweep');
  assert.ok(hitRes.reply.contact?.links.includes('pillar'));
});

test('Closed-loop virtual-work static gravity torques match exact -dV/dq_driver (< 1e-7 N·m) on planar 4-bar, offset slider-crank, and spatial 3D RSSR', async () => {
  const fourBarDoc = solveDoc(buildPlanarFourBarDoc()).doc;
  const fbEval = await evaluate(fourBarDoc);
  assert.ok(fbEval.ok);
  const fbView = await robotViewOf(fourBarDoc, fbEval.bodies, evaluate);
  const fbTree = treeOf(fbView);
  const fbCloser = loopCloserOf(fourBarDoc, fbTree)!;
  const fbMasses = linkMasses(fbTree, partsOf(fbView));
  const fbDriver = fbCloser.drivers[0]!;
  assert.equal(fbDriver, 'base~crank');

  const g3d: [number, number, number] = [1.75, -9.80665, -2.1];
  const eps = 1e-6;
  for (const deg of [-35, 0, 30, 65]) {
    const qd = (deg * Math.PI) / 180;
    const grav = gravityRawOf(fbView, { [fbDriver]: qd }, g3d, fbTree);
    assert.deepEqual(Object.keys(grav.generalized), [fbDriver]);

    const c0 = closeLoops(fbTree, fbCloser, { [fbDriver]: qd }).q;
    const cPlus = closeLoops(fbTree, fbCloser, { [fbDriver]: qd + eps }, c0).q;
    const cMinus = closeLoops(fbTree, fbCloser, { [fbDriver]: qd - eps }, c0).q;
    const dVdq = (potentialEnergyJ(fbTree, fbMasses, cPlus, g3d) - potentialEnergyJ(fbTree, fbMasses, cMinus, g3d)) / (2 * eps);
    near(grav.generalized[fbDriver]!, dVdq, 1e-7, `Planar 4-bar virtual-work gravity torque at ${deg}°`);
  }

  const scDoc = solveDoc(buildOffsetSliderCrankDoc(6)).doc;
  const scEval = await evaluate(scDoc);
  assert.ok(scEval.ok);
  const scView = await robotViewOf(scDoc, scEval.bodies, evaluate);
  const scTree = treeOf(scView);
  const scCloser = loopCloserOf(scDoc, scTree)!;
  const scMasses = linkMasses(scTree, partsOf(scView));
  const scDriver = scTree.joints.find(j => j.child === 'crank')!.key;
  assert.deepEqual(scCloser.drivers, [scDriver]);

  const gAxialTrans: [number, number, number] = [-6.4, -7.8, 1.2];
  for (const deg of [-50, 0, 40, 110]) {
    const qd = (deg * Math.PI) / 180;
    const grav = gravityRawOf(scView, { [scDriver]: qd }, gAxialTrans, scTree);
    assert.deepEqual(Object.keys(grav.generalized), [scDriver]);

    const c0 = closeLoops(scTree, scCloser, { [scDriver]: qd }).q;
    const cPlus = closeLoops(scTree, scCloser, { [scDriver]: qd + eps }, c0).q;
    const cMinus = closeLoops(scTree, scCloser, { [scDriver]: qd - eps }, c0).q;
    const dVdq = (potentialEnergyJ(scTree, scMasses, cPlus, gAxialTrans) - potentialEnergyJ(scTree, scMasses, cMinus, gAxialTrans)) / (2 * eps);
    near(grav.generalized[scDriver]!, dVdq, 1e-7, `Offset slider-crank virtual-work gravity torque at ${deg}°`);
  }

  const rssrDoc = solveDoc(buildSpatialRssrDoc().doc).doc;
  const rsEval = await evaluate(rssrDoc);
  assert.ok(rsEval.ok);
  const rsView = await robotViewOf(rssrDoc, rsEval.bodies, evaluate);
  const rsTree = treeOf(rsView);
  const rsCloser = loopCloserOf(rssrDoc, rsTree)!;
  const rsMasses = linkMasses(rsTree, partsOf(rsView));
  const rsCrank = rsTree.joints.find(j => j.child === 'crank')!.key;
  const rsSpin = rsCloser.drivers.find(k => k !== rsCrank)!;

  const qCrank = (25 * Math.PI) / 180;
  const rsGrav = gravityRawOf(rsView, { [rsCrank]: qCrank, [rsSpin]: 0 }, g3d, rsTree);
  assert.deepEqual(Object.keys(rsGrav.generalized).sort(), [...rsCloser.drivers].sort());
  const rc0 = closeLoops(rsTree, rsCloser, { [rsCrank]: qCrank, [rsSpin]: 0 }).q;
  const rcP = closeLoops(rsTree, rsCloser, { [rsCrank]: qCrank + eps, [rsSpin]: 0 }, rc0).q;
  const rcM = closeLoops(rsTree, rsCloser, { [rsCrank]: qCrank - eps, [rsSpin]: 0 }, rc0).q;
  const dVdqRssr = (potentialEnergyJ(rsTree, rsMasses, rcP, g3d) - potentialEnergyJ(rsTree, rsMasses, rcM, g3d)) / (2 * eps);
  near(rsGrav.generalized[rsCrank]!, dVdqRssr, 1e-6, 'Spatial 3D RSSR crank virtual-work gravity torque');
});

test('Closed-loop massMatrix kinetic energy & convective-acceleration RNEA satisfy Lagrangian power balance d(T+V)/dt = tau · qd', async () => {
  for (const [label, rawDoc] of [
    ['planar-4bar', buildPlanarFourBarDoc()],
    ['offset-slider-crank', buildOffsetSliderCrankDoc(6)],
  ] as const) {
    const doc = solveDoc(rawDoc).doc;
    const ev = await evaluate(doc);
    assert.ok(ev.ok);
    const view = await robotViewOf(doc, ev.bodies, evaluate);
    const tree = treeOf(view);
    const closer = loopCloserOf(doc, tree)!;
    const bodies = linkBodies(tree, partsOf(view));
    const masses = linkMasses(tree, partsOf(view));
    const driver = closer.drivers[0]!;
    const g: [number, number, number] = [1.2, -9.80665, -0.8];

    const q0 = (38 * Math.PI) / 180;
    const qd0 = 3.4;
    const qdd0 = -5.2;
    const c0 = closeLoops(tree, closer, { [driver]: q0 }).q;

    const mm = massMatrix(tree, bodies, c0, closer);
    assert.deepEqual(mm.keys, [driver], `${label}: massMatrix keys must contain only independent driver`);
    const keFromMassMatrix = 0.5 * mm.M[0]![0]! * qd0 * qd0;
    const keExact = kineticEnergyFromClosedManifoldJ(tree, bodies, closer, c0, { [driver]: qd0 });
    near(keFromMassMatrix, keExact, 1e-8, `${label}: closed-loop massMatrix kinetic energy vs exact 3D manifold KE`);

    const tau = rnea(tree, bodies, c0, { [driver]: qd0 }, { [driver]: qdd0 }, g, closer, c0);
    const mechPowerW = tau[driver]! * qd0;

    const dt = 1e-5;
    const qPlus = q0 + qd0 * dt + 0.5 * qdd0 * dt * dt;
    const qMinus = q0 - qd0 * dt + 0.5 * qdd0 * dt * dt;
    const qdPlus = qd0 + qdd0 * dt;
    const qdMinus = qd0 - qdd0 * dt;

    const cPlus = closeLoops(tree, closer, { [driver]: qPlus }, c0).q;
    const cMinus = closeLoops(tree, closer, { [driver]: qMinus }, c0).q;
    const ePlus =
      0.5 * massMatrix(tree, bodies, cPlus, closer).M[0]![0]! * qdPlus * qdPlus +
      potentialEnergyJ(tree, masses, cPlus, g);
    const eMinus =
      0.5 * massMatrix(tree, bodies, cMinus, closer).M[0]![0]! * qdMinus * qdMinus +
      potentialEnergyJ(tree, masses, cMinus, g);
    const dEdt = (ePlus - eMinus) / (2 * dt);
    near(mechPowerW, dEdt, 1e-5, `${label}: Lagrangian power conservation tau*qd == d(T+V)/dt (proving convective G_dot*qd_d term)`);

    for (const profile of ['trapezoid', 's-curve'] as const) {
      const mv = moveRawOf(
        view,
        {
          from: { [driver]: -0.35 },
          to: { [driver]: 0.75 },
          profile,
          limits: () => ({ velocity: 4.0, acceleration: 12.0, jerk: 60.0 }),
        },
        tree,
        g,
      );
      assert.deepEqual(Object.keys(mv.joints), [driver]);
      assert.ok(mv.duration > 0 && mv.joints[driver]!.peak > 0 && mv.joints[driver]!.rms > 0);
      assert.ok(mv.joints[driver]!.peak >= mv.joints[driver]!.rms);
    }
  }
});
